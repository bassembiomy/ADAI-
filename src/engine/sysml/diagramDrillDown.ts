import type { ConnectorUsage, ModelDiagramDefinition, SysmlRepository } from './model';
import { connectorEndKey, connectorEndOf, findBlockProperty, resolveConnectorEnd, valuePropertiesOfBlock } from './connectorEnds';
import { structuralPropertiesOf } from '../../features/sysml/ibdNestedParts';

/**
 * Double-click drill-down on a diagram symbol (Cameo practice, SysML 1.6 §8.3.1.2): a Block opens its
 * IBD, an IBD part opens the IBD of the Block that types it, a Package / Requirement opens the diagram it
 * owns. Pure functions: the editor dispatches the decision; nothing here mutates the repository.
 */
export type DrillDownDecision =
  | { kind: 'open'; diagramId: string }
  | { kind: 'choose'; diagramIds: string[] }
  | { kind: 'createIbd'; blockId: string }
  | { kind: 'none'; reason: string };

export interface DrillDownRequest {
  diagramKind: string;
  symbolId: string;
  /** The IBD context Block (the current layer) when the symbol is on an IBD. */
  contextElementId?: string;
}

const byNameThenId = (a: ModelDiagramDefinition, b: ModelDiagramDefinition) =>
  (a.name ?? '').localeCompare(b.name ?? '') || a.id.localeCompare(b.id);

/** IBDs whose context is the Block (or, with no context, that the Block owns), sorted by name then id. */
export function blockIbdDiagramIds(repo: SysmlRepository, blockId: string): string[] {
  return Object.values(repo.diagrams)
    .filter(diagram => diagram.diagramKind === 'ibd'
      && (diagram.contextElementId ? diagram.contextElementId === blockId : diagram.ownerId === blockId))
    .sort(byNameThenId)
    .map(diagram => diagram.id);
}

const toDecision = (diagramIds: string[]): DrillDownDecision | undefined =>
  diagramIds.length === 1 ? { kind: 'open', diagramId: diagramIds[0] }
    : diagramIds.length > 1 ? { kind: 'choose', diagramIds }
      : undefined;

function explicitReferenceTargets(repo: SysmlRepository, symbolId: string): string[] {
  const ids = Object.values(repo.diagramReferences ?? {})
    .filter(reference => reference.sourceElementId === symbolId && repo.diagrams[reference.diagramId])
    .map(reference => reference.diagramId);
  return [...new Set(ids)];
}

function ownedDiagramIds(repo: SysmlRepository, ownerId: string): string[] {
  return Object.values(repo.diagrams).filter(diagram => diagram.ownerId === ownerId).sort(byNameThenId).map(diagram => diagram.id);
}

function blockDecision(repo: SysmlRepository, blockId: string): DrillDownDecision {
  return toDecision(explicitReferenceTargets(repo, blockId))
    ?? toDecision(blockIbdDiagramIds(repo, blockId))
    ?? { kind: 'createIbd', blockId };
}

/** The Block at the end of a `/`-separated property path walked from the context Block. */
function blockAtPath(repo: SysmlRepository, contextId: string, symbolId: string): string | undefined {
  let typeId = contextId;
  for (const segment of symbolId.split('/')) {
    const property = findBlockProperty(repo, typeId, segment);
    if (!property || (property.kind !== 'part' && property.kind !== 'reference')) return undefined;
    if (repo.definitions[property.typeId]?.kind !== 'block') return undefined;
    typeId = property.typeId;
  }
  return typeId;
}

export function resolveSymbolDrillDown(repo: SysmlRepository, request: DrillDownRequest): DrillDownDecision {
  const { diagramKind, symbolId, contextElementId } = request;
  if (diagramKind === 'ibd') {
    if (!contextElementId || symbolId === contextElementId) return { kind: 'none', reason: 'The IBD frame has no next layer.' };
    if (repo.connectors[symbolId]) return { kind: 'none', reason: 'A connector has no next layer.' };
    const typeId = blockAtPath(repo, contextElementId, symbolId);
    if (!typeId) return { kind: 'none', reason: `'${symbolId}' is not a part of the context Block.` };
    if (typeId === contextElementId) return { kind: 'none', reason: 'The part is typed by the context Block itself.' };
    return blockDecision(repo, typeId);
  }
  const definition = repo.definitions[symbolId];
  if (definition?.kind === 'block') return blockDecision(repo, symbolId);
  const known = Boolean(definition || repo.packages[symbolId] || repo.requirements?.[symbolId]);
  if (!known) return { kind: 'none', reason: `Unknown symbol '${symbolId}'.` };
  return toDecision(explicitReferenceTargets(repo, symbolId))
    ?? toDecision(ownedDiagramIds(repo, symbolId))
    ?? { kind: 'none', reason: 'The symbol has no diagram to open.' };
}

// ---------------------------------------------------------------------------
// IBD creation plan
// ---------------------------------------------------------------------------

export type BlockIbdPlan =
  | { ok: true; diagramId: string; command: { type: 'batch'; commands: unknown[] } }
  | { ok: false; reason: string };

type Bounds = { x: number; y: number; width: number; height: number };
type DiagramPresentations = Record<string, { elementIds?: string[]; presentations?: Record<string, { bounds?: Bounds }> } | undefined>;

const FRAME_X = 40;
const FRAME_Y = 40;
const MIN_FRAME_WIDTH = 660;
const MIN_FRAME_HEIGHT = 360;
const PART_WIDTH = 200;
const PART_HEIGHT = 120;
const GAP = 40;
const PADDING = 60;
const HEADER = 70;

function idTaken(repo: SysmlRepository, presentations: DiagramPresentations, id: string): boolean {
  if (id in presentations) return true;
  return Object.values(repo as unknown as Record<string, unknown>).some(collection =>
    typeof collection === 'object' && collection !== null && !Array.isArray(collection) && id in (collection as Record<string, unknown>));
}

const VALUE_PROPERTY_WIDTH = 150;
const VALUE_PROPERTY_HEIGHT = 28;
const VALUE_PROPERTY_GAP = 6;

export interface ValuePropertySymbol {
  /** Presentation id: `sysSpeed` for the context, `motor/speed` for a part. */
  id: string;
  /** The part path the symbol sits in; empty for the frame. */
  path: string[];
  propertyId: string;
  /** Cameo notation `name : Type`. */
  label: string;
}

/** Cameo notation `name : Type`; an untyped value property is just its name. */
export function valuePropertyLabel(repo: SysmlRepository, property: { name: string; typeId?: string }): string {
  const typeName = property.typeId ? (repo.definitions[property.typeId]?.name ?? property.typeId) : '';
  return typeName ? `${property.name} : ${typeName}` : property.name;
}

/**
 * The value property symbols an IBD can show inside the frame (`symbolPath` empty: the value properties of the
 * context Block) or inside the part the path leads to (the value properties of its type), inherited ones included.
 */
export function valuePropertySymbolsOf(repo: SysmlRepository, contextId: string, symbolPath: string[]): ValuePropertySymbol[] {
  let typeId = contextId;
  for (const segment of symbolPath) {
    const property = findBlockProperty(repo, typeId, segment);
    if (!property || (property.kind !== 'part' && property.kind !== 'reference')) return [];
    typeId = property.typeId;
  }
  if (repo.definitions[typeId]?.kind !== 'block') return [];
  return valuePropertiesOfBlock(repo, typeId).map(property => ({
    id: connectorEndKey({ path: symbolPath, propertyId: property.id }),
    path: [...symbolPath],
    propertyId: property.id,
    label: valuePropertyLabel(repo, property),
  }));
}

export type ShowValuePropertiesPlan =
  | { ok: true; command: { type: 'addToDiagram'; diagramId: string; elementIds: string[]; coordinates?: Record<string, Bounds> } }
  | { ok: false; reason: string };

/** "Show value properties" on the frame (empty path) or on a part symbol: presents the ones not yet on the IBD. */
export function planShowValueProperties(
  repo: SysmlRepository,
  diagramPresentations: Record<string, { elementIds?: string[] } | undefined>,
  diagramId: string,
  symbolPath: string[],
): ShowValuePropertiesPlan {
  const diagram = repo.diagrams[diagramId];
  const contextId = diagram?.diagramKind === 'ibd' ? (diagram.contextElementId ?? diagram.ownerId) : undefined;
  if (!contextId || repo.definitions[contextId]?.kind !== 'block') return { ok: false, reason: `'${diagramId}' is not the IBD of a Block.` };
  if (symbolPath.length > 0) {
    const part = resolveConnectorEnd(repo, contextId, { path: symbolPath }).resolved;
    if (!part) return { ok: false, reason: `'${symbolPath.join('/')}' is not a part of ${contextId}.` };
  }
  const symbols = valuePropertySymbolsOf(repo, contextId, symbolPath);
  if (symbols.length === 0) return { ok: false, reason: 'There are no value properties to show.' };
  const shown = new Set(diagramPresentations[diagramId]?.elementIds ?? []);
  const missing = symbols.filter(symbol => !shown.has(symbol.id));
  if (missing.length === 0) return { ok: false, reason: 'All value properties are already shown.' };
  return { ok: true, command: { type: 'addToDiagram', diagramId, elementIds: missing.map(symbol => symbol.id) } };
}

/** Presentation ids of the value properties that end a connector. */
function valuePropertyEndsOf(connector: ConnectorUsage): string[] {
  return (['source', 'target'] as const)
    .map(side => connectorEndOf(connector, side))
    .filter(end => Boolean(end?.propertyId))
    .map(end => connectorEndKey(end!));
}

function connectorShown(connector: ConnectorUsage, shownParts: ReadonlySet<string>): boolean {
  const source = connectorEndOf(connector, 'source');
  const target = connectorEndOf(connector, 'target');
  if (!source || !target) return false;
  return [source, target].every(end => end.path.length === 0 || shownParts.has(end.path[0]));
}

export function planBlockIbd(repo: SysmlRepository, diagramPresentations: DiagramPresentations, blockId: string): BlockIbdPlan {
  const block = repo.definitions[blockId];
  if (block?.kind !== 'block') return { ok: false, reason: `'${blockId}' is not a Block.` };

  let diagramId = `ibd-${blockId}`;
  for (let n = 2; idTaken(repo, diagramPresentations, diagramId); n += 1) diagramId = `ibd-${blockId}-${n}`;

  const parts = structuralPropertiesOf(repo, blockId);
  const legacy = diagramPresentations[blockId]?.presentations ?? {};
  const legacyBounds = parts.map(part => legacy[part.id]?.bounds);
  const reuse = parts.length > 0 && legacyBounds.every(Boolean);

  const coordinates: Record<string, Bounds> = {};
  let frameWidth = MIN_FRAME_WIDTH;
  let frameHeight = MIN_FRAME_HEIGHT;
  if (reuse) {
    parts.forEach((part, index) => { coordinates[part.id] = { ...legacyBounds[index]! }; });
    const right = Math.max(...Object.values(coordinates).map(b => b.x + b.width));
    const bottom = Math.max(...Object.values(coordinates).map(b => b.y + b.height));
    frameWidth = Math.max(frameWidth, right - FRAME_X + PADDING);
    frameHeight = Math.max(frameHeight, bottom - FRAME_Y + PADDING);
    const left = Math.min(...Object.values(coordinates).map(b => b.x));
    const top = Math.min(...Object.values(coordinates).map(b => b.y));
    if (left < FRAME_X + PADDING || top < FRAME_Y + HEADER) {
      const dx = Math.max(0, FRAME_X + PADDING - left);
      const dy = Math.max(0, FRAME_Y + HEADER - top);
      for (const b of Object.values(coordinates)) { b.x += dx; b.y += dy; }
      frameWidth += dx;
      frameHeight += dy;
    }
  } else if (parts.length > 0) {
    const columns = Math.max(1, Math.ceil(Math.sqrt(parts.length * 1.6)));
    const rows = Math.ceil(parts.length / columns);
    parts.forEach((part, index) => {
      coordinates[part.id] = {
        x: FRAME_X + PADDING + (index % columns) * (PART_WIDTH + GAP),
        y: FRAME_Y + HEADER + Math.floor(index / columns) * (PART_HEIGHT + GAP),
        width: PART_WIDTH,
        height: PART_HEIGHT,
      };
    });
    frameWidth = Math.max(frameWidth, PADDING * 2 + columns * PART_WIDTH + (columns - 1) * GAP);
    frameHeight = Math.max(frameHeight, HEADER + rows * PART_HEIGHT + (rows - 1) * GAP + PADDING);
  }
  coordinates[blockId] = { x: FRAME_X, y: FRAME_Y, width: frameWidth, height: frameHeight };

  const shownParts = new Set(parts.map(part => part.id));
  const connectorIds = Object.values(repo.connectors)
    .filter(connector => connector.ownerId === blockId && connectorShown(connector, shownParts)
      && (connector.kind !== 'binding' || valuePropertyEndsOf(connector).length > 0))
    .map(connector => connector.id);
  // Value properties that end the context's connectors are presented with them (Cameo "Display Parts/Ports").
  const valueIds = [...new Set(connectorIds.flatMap(id => valuePropertyEndsOf(repo.connectors[id])))];
  const frame = coordinates[blockId];
  const frameValues = valueIds.filter(id => !id.includes('/'));
  frameValues.forEach((id, index) => {
    coordinates[id] = {
      x: frame.x + 20 + index * (VALUE_PROPERTY_WIDTH + VALUE_PROPERTY_GAP),
      y: frame.y + frame.height - VALUE_PROPERTY_HEIGHT - 12,
      width: VALUE_PROPERTY_WIDTH, height: VALUE_PROPERTY_HEIGHT,
    };
  });
  const perPart = new Map<string, number>();
  for (const id of valueIds.filter(entry => entry.includes('/'))) {
    const owner = id.slice(0, id.lastIndexOf('/'));
    const box = coordinates[owner];
    const index = perPart.get(owner) ?? 0;
    perPart.set(owner, index + 1);
    if (!box) continue;
    coordinates[id] = {
      x: box.x + 10, y: box.y + box.height - (index + 1) * (VALUE_PROPERTY_HEIGHT + VALUE_PROPERTY_GAP) - 6,
      width: Math.min(VALUE_PROPERTY_WIDTH, box.width - 20), height: VALUE_PROPERTY_HEIGHT,
    };
  }

  return {
    ok: true,
    diagramId,
    command: {
      type: 'batch',
      commands: [
        {
          type: 'createDiagram',
          diagram: {
            id: diagramId, kind: 'diagram', name: `IBD - ${block.name}`, diagramKind: 'ibd',
            ownerId: blockId, contextElementId: blockId, namespace: [],
          },
        },
        { type: 'addToDiagram', diagramId, elementIds: [blockId, ...parts.map(part => part.id), ...valueIds, ...connectorIds], coordinates },
      ],
    },
  };
}
