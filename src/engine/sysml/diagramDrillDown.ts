import type { ConnectorUsage, ModelDiagramDefinition, SysmlRepository } from './model';
import { connectorEndKey, connectorEndOf, findBlockProperty, resolveConnectorEnd, valuePropertiesOfBlock } from './connectorEnds';
import { structuralPropertiesOf } from '../../features/sysml/ibdNestedParts';

/**
 * Double-click drill-down on a diagram symbol (Cameo practice, SysML 1.6 §8.3.1.2): a Block opens its
 * IBD (a Block without one opens its Specification: no diagram is created on double-click), an IBD part opens the IBD of the Block that types it, a Package / Requirement opens the diagram it
 * owns. Pure functions: the editor dispatches the decision; nothing here mutates the repository.
 */
export type DrillDownDecision =
  | { kind: 'open'; diagramId: string }
  | { kind: 'choose'; diagramIds: string[] }
  /** The Block has no IBD: Cameo opens the element's Specification; no diagram is created. */
  | { kind: 'openSpecification'; elementId: string }
  | { kind: 'none'; reason: string };

export interface DrillDownRequest {
  diagramKind: string;
  symbolId: string;
  /** The IBD context Block (the current layer) when the symbol is on an IBD. */
  contextElementId?: string;
  /** The diagram the user is on; a use case never "drills" into it. */
  currentDiagramId?: string;
  /** Presentations per diagram, used to find the Use Case diagrams that show a use case. */
  diagramPresentations?: Record<string, { elementIds?: string[] } | undefined>;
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

/** A Block with a diagram opens it; one without opens its Specification (`specificationId`), creating nothing. */
function blockDecision(repo: SysmlRepository, blockId: string, specificationId: string = blockId): DrillDownDecision {
  return toDecision(explicitReferenceTargets(repo, blockId))
    ?? toDecision(blockIbdDiagramIds(repo, blockId))
    ?? { kind: 'openSpecification', elementId: specificationId };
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

/**
 * A Use Case opens what belongs to it (Cameo): explicit diagram references, then the diagrams of the scenarios
 * (Interactions / Activities) it owns, then diagrams it owns directly, then (off a Use Case diagram) the Use Case
 * diagrams that present it. The diagram the user is on is never a target. One opens, several choose, none opens
 * the Specification.
 */
function useCaseDecision(repo: SysmlRepository, request: DrillDownRequest): DrillDownDecision {
  const { symbolId, diagramKind, currentDiagramId, diagramPresentations } = request;
  const notCurrent = (ids: string[]) => ids.filter(id => id !== currentDiagramId);
  const scenarioIds = new Set(Object.values(repo.definitions)
    .filter(definition => definition.ownerId === symbolId && (definition.kind === 'interaction' || definition.kind === 'activity'))
    .map(definition => definition.id));
  const scenarioDiagrams = Object.values(repo.diagrams)
    .filter(diagram => diagram.ownerId && scenarioIds.has(diagram.ownerId))
    .sort(byNameThenId).map(diagram => diagram.id);
  const presenting = diagramKind === 'useCase' || diagramKind === 'tree'
    ? []
    : Object.values(repo.diagrams)
      .filter(diagram => diagram.diagramKind === 'useCase' && diagramPresentations?.[diagram.id]?.elementIds?.includes(symbolId))
      .sort(byNameThenId).map(diagram => diagram.id);
  const own = [...new Set(notCurrent([
    ...explicitReferenceTargets(repo, symbolId), ...scenarioDiagrams, ...ownedDiagramIds(repo, symbolId),
  ]))];
  // A single scenario opens straight away; the Use Case diagrams that show the use case are offered when there is
  // a choice to make anyway, or when nothing else belongs to it.
  const candidates = own.length === 1 ? own : [...new Set([...own, ...notCurrent(presenting)])];
  return toDecision(candidates) ?? { kind: 'openSpecification', elementId: symbolId };
}

export function resolveSymbolDrillDown(repo: SysmlRepository, request: DrillDownRequest): DrillDownDecision {
  const { diagramKind, symbolId, contextElementId } = request;
  if (diagramKind !== 'ibd' && repo.useCases?.[symbolId] && !repo.definitions[symbolId]) return useCaseDecision(repo, request);
  if (diagramKind === 'ibd') {
    if (!contextElementId || symbolId === contextElementId) return { kind: 'none', reason: 'The IBD frame has no next layer.' };
    if (repo.connectors[symbolId]) return { kind: 'none', reason: 'A connector has no next layer.' };
    const typeId = blockAtPath(repo, contextElementId, symbolId);
    if (!typeId) return { kind: 'none', reason: `'${symbolId}' is not a part of the context Block.` };
    if (typeId === contextElementId) return { kind: 'none', reason: 'The part is typed by the context Block itself.' };
    return blockDecision(repo, typeId, symbolId);
  }
  const definition = repo.definitions[symbolId];
  if (definition?.kind === 'block') return blockDecision(repo, symbolId);
  const known = Boolean(definition || repo.packages[symbolId] || repo.requirements?.[symbolId]);
  if (!known) return { kind: 'none', reason: `Unknown symbol '${symbolId}'.` };
  return toDecision(explicitReferenceTargets(repo, symbolId))
    ?? toDecision(ownedDiagramIds(repo, symbolId))
    ?? (repo.requirements?.[symbolId] ? { kind: 'openSpecification', elementId: symbolId } as DrillDownDecision : undefined)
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
