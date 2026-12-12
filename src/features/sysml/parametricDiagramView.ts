/**
 * Parametric Diagram projection (SysML 1.6 Clause 10 "Constraint Blocks", Annex A `par`).
 *
 * Pure: repository + diagram presentation in, positioned notation out. The workspace component only renders this
 * and dispatches gateway commands.
 *
 *  - the frame is the context Block (`par [Block] Car [name]`);
 *  - a constraint property is a rounded rectangle «constraint» `name : ConstraintBlock` with the constraint
 *    expression(s) in braces `{ F = m * a }`; its parameters are small squares on its border, labelled with the
 *    parameter name (the side follows the symbol the parameter is bound to unless the user placed it);
 *  - a value property is a rectangle `name : Type`; a nested one carries its dotted path (`engine.engineMass`);
 *  - a binding connector is a solid line between two ends (value property or constraint parameter).
 */
import type { ConnectorUsage, ParametricEnd, SysmlRepository } from '../../engine/sysml/model';
import type { DiagramPresentation } from '../../engine/sysml/presentationState';
import { constraintPropertiesOf, isParametricBinding, isParametricEnd } from '../../engine/sysml/parametric';
import { findBlockProperty, valuePropertyOfSymbolId } from '../../engine/sysml/connectorEnds';
import { valuePropertySymbolsOf } from '../../engine/sysml/diagramDrillDown';
import { buildCreateParametricBindingCommand, type CreateParametricBindingPlan } from '../../services/sysmlParametricCommands';
import type { SysmlEditorCommand } from '../../services/sysmlCommandGateway';
import { diagramFrameRect } from './diagramFrame';
import { sysmlObjectLabel } from './sysmlDisplayLabel';

export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; width: number; height: number }

export const PARAMETER_SIZE = 12;
export const CONSTRAINT_WIDTH = 240;
export const CONSTRAINT_HEADER_HEIGHT = 40;
export const CONSTRAINT_EXPRESSION_HEIGHT = 16;
export const CONSTRAINT_MIN_HEIGHT = 80;
export const PARAMETER_SPACING = 26;
export const VALUE_WIDTH = 170;
export const VALUE_HEIGHT = 32;
const VALUE_COLUMN_X = 40;
const CONSTRAINT_COLUMN_X = 340;
const TOP_Y = 80;
const GAP = 30;

export type ParametricSide = 'left' | 'right' | 'top' | 'bottom';

export interface ParametricParameterView {
  /** Id of the end for clicks and bindings: `<constraint property id>::<parameter id>`. */
  endId: string;
  parameterId: string;
  name: string;
  typeLabel?: string;
  side: ParametricSide;
  /** The small square on the border of the constraint symbol. */
  bounds: Rect;
  center: Point;
}

export interface ParametricConstraintView {
  /** Presentation id: the id of the constraint property. */
  id: string;
  propertyId: string;
  name: string;
  constraintBlockId: string;
  constraintBlockLabel: string;
  /** `name : ConstraintBlock`. */
  label: string;
  /** Each constraint expression, in braces. */
  expressions: string[];
  bounds: Rect;
  parameters: ParametricParameterView[];
  placed: boolean;
}

export interface ParametricValueView {
  /** Presentation id: the property id, or `<part path>/<property id>` for a nested value property. */
  id: string;
  propertyId: string;
  /** The part properties from the context Block to the Block owning the property; empty for the context's own. */
  propertyPath: string[];
  /** Dotted path of the notation: `engine.engineMass`. */
  displayName: string;
  typeLabel?: string;
  /** `engine.engineMass : Real`. */
  label: string;
  bounds: Rect;
  placed: boolean;
}

export interface ParametricBindingView {
  id: string;
  /** End ids (a value symbol id, or a parameter end id) that the line joins. */
  sourceEndId: string;
  targetEndId: string;
  start: Point;
  end: Point;
}

export interface ParametricDiagramView {
  contextId?: string;
  contextKind?: 'block' | 'constraintBlock';
  contextLabel: string;
  constraints: ParametricConstraintView[];
  values: ParametricValueView[];
  bindings: ParametricBindingView[];
  /** Presented ids that no longer resolve (deleted or retyped elements). */
  missingElementIds: string[];
  /** Constraint properties of the context that the diagram does not show yet. */
  hiddenConstraintIds: string[];
  /** Binding connectors of the context that are not presented although both their ends are shown. */
  pendingBindingIds: string[];
  /** Frame rectangle around the content. */
  frame: Rect;
}

export const parameterEndId = (constraintPropertyId: string, parameterId: string): string => `${constraintPropertyId}::${parameterId}`;

const center = (rect: Rect): Point => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

/** Context of the parametric diagram: its context element, falling back to its owner (SysML 1.6 §10.2). */
export function parametricContextOf(repo: SysmlRepository, diagramId: string): string | undefined {
  const diagram = repo.diagrams[diagramId];
  if (diagram?.diagramKind !== 'parametric') return undefined;
  return diagram.contextElementId ?? diagram.ownerId;
}

/** The end ids a connector joins on this diagram: a value symbol id or a parameter end id. */
export function bindingEndIds(connector: ConnectorUsage): [string, string] | undefined {
  if (!isParametricBinding(connector) || !isParametricEnd(connector.sourceEnd) || !isParametricEnd(connector.targetEnd)) return undefined;
  const idOf = (end: ParametricEnd) => end.parameterId
    ? parameterEndId(end.propertyId, end.parameterId)
    : [...(end.propertyPath ?? []), end.propertyId].join('/');
  return [idOf(connector.sourceEnd), idOf(connector.targetEnd)];
}

function constraintHeight(expressionCount: number, parameterCountPerSide: number): number {
  return Math.max(
    CONSTRAINT_MIN_HEIGHT,
    CONSTRAINT_HEADER_HEIGHT + expressionCount * CONSTRAINT_EXPRESSION_HEIGHT + 16,
    CONSTRAINT_HEADER_HEIGHT + parameterCountPerSide * PARAMETER_SPACING + 8,
  );
}

function valueOwnerLabel(repo: SysmlRepository, contextId: string, symbolId: string) {
  const resolved = valuePropertyOfSymbolId(repo, contextId, symbolId);
  if (!resolved) return undefined;
  const pathNames = resolved.end.path.map(segment => {
    for (const block of Object.values(repo.definitions)) {
      if (block.kind !== 'block') continue;
      const property = block.properties.find(candidate => candidate.id === segment);
      if (property) return property.name;
    }
    return segment;
  });
  return { resolved, displayName: [...pathNames, resolved.property.name].join('.') };
}

/** Where a parameter sits on its constraint symbol: the stored layout, else the side that faces the bound symbol. */
function sideOf(preferred: ParametricSide | undefined, partnerX: number | undefined, constraintCenterX: number): ParametricSide {
  if (preferred) return preferred;
  if (partnerX === undefined) return 'left';
  return partnerX < constraintCenterX ? 'left' : 'right';
}

function parameterRect(bounds: Rect, side: ParametricSide, index: number, count: number, offset?: number): Rect {
  const half = PARAMETER_SIZE / 2;
  if (side === 'left' || side === 'right') {
    const top = bounds.y + CONSTRAINT_HEADER_HEIGHT;
    const span = Math.max(PARAMETER_SPACING, bounds.height - CONSTRAINT_HEADER_HEIGHT - 8);
    const cy = offset !== undefined ? bounds.y + offset * bounds.height : top + (span * (index + 0.5)) / count;
    const cx = side === 'left' ? bounds.x : bounds.x + bounds.width;
    return { x: cx - half, y: cy - half, width: PARAMETER_SIZE, height: PARAMETER_SIZE };
  }
  const cx = offset !== undefined ? bounds.x + offset * bounds.width : bounds.x + (bounds.width * (index + 1)) / (count + 1);
  const cy = side === 'top' ? bounds.y : bounds.y + bounds.height;
  return { x: cx - half, y: cy - half, width: PARAMETER_SIZE, height: PARAMETER_SIZE };
}

/** The point of a value symbol a line to `toward` leaves from: the middle of the facing vertical edge. */
export function valueAnchor(bounds: Rect, toward: Point): Point {
  const c = center(bounds);
  return toward.x >= c.x ? { x: bounds.x + bounds.width, y: c.y } : { x: bounds.x, y: c.y };
}

export function buildParametricDiagramView(
  repo: SysmlRepository,
  diagramId: string,
  presentation: DiagramPresentation | undefined,
): ParametricDiagramView {
  const contextId = parametricContextOf(repo, diagramId);
  const context = contextId ? repo.definitions[contextId] : undefined;
  const empty: ParametricDiagramView = {
    contextLabel: '', constraints: [], values: [], bindings: [], missingElementIds: [], hiddenConstraintIds: [], pendingBindingIds: [],
    frame: diagramFrameRect([]),
  };
  if (!contextId || (context?.kind !== 'block' && context?.kind !== 'constraintBlock')) return empty;
  const contextLabel = sysmlObjectLabel(context, context.kind === 'block' ? 'Block' : 'Constraint Block');
  if (context.kind === 'constraintBlock') return { ...empty, contextId, contextKind: 'constraintBlock', contextLabel };

  const presentedIds = presentation?.elementIds ?? [];
  const constraintProperties = new Map(constraintPropertiesOf(repo, contextId).map(property => [property.id, property]));
  const missingElementIds: string[] = [];
  const presentedConstraintIds: string[] = [];
  const presentedValueIds: string[] = [];
  const presentedBindingIds: string[] = [];
  for (const id of presentedIds) {
    const connector = repo.connectors[id];
    if (constraintProperties.has(id) && repo.definitions[constraintProperties.get(id)!.typeId]?.kind === 'constraintBlock') presentedConstraintIds.push(id);
    else if (connector && isParametricBinding(connector) && connector.ownerId === contextId) presentedBindingIds.push(id);
    else if (valuePropertyOfSymbolId(repo, contextId, id)) presentedValueIds.push(id);
    else missingElementIds.push(id);
  }

  const boundsOf = (id: string): Partial<Rect> => presentation?.presentations?.[id]?.bounds ?? {};
  const isPlaced = (b: Partial<Rect>) => b.x !== undefined && b.y !== undefined && (b.width ?? 0) > 0;

  // Value symbols: auto-placed in a column on the left.
  let freeValue = 0;
  const values: ParametricValueView[] = presentedValueIds.map(id => {
    const labelled = valueOwnerLabel(repo, contextId, id)!;
    const stored = boundsOf(id);
    const placed = isPlaced(stored);
    const slot = placed ? 0 : freeValue++;
    const typeLabel = labelled.resolved.property.typeId ? (repo.definitions[labelled.resolved.property.typeId]?.name ?? labelled.resolved.property.typeId) : undefined;
    return {
      id,
      propertyId: labelled.resolved.property.id,
      propertyPath: [...labelled.resolved.end.path],
      displayName: labelled.displayName,
      ...(typeLabel ? { typeLabel } : {}),
      label: typeLabel ? `${labelled.displayName} : ${typeLabel}` : labelled.displayName,
      bounds: placed
        ? { x: stored.x!, y: stored.y!, width: stored.width!, height: stored.height || VALUE_HEIGHT }
        : { x: VALUE_COLUMN_X, y: TOP_Y + slot * (VALUE_HEIGHT + GAP), width: VALUE_WIDTH, height: VALUE_HEIGHT },
      placed,
    };
  });
  const valueById = new Map(values.map(value => [value.id, value]));

  // Constraint symbols (without parameter squares yet): auto-placed in a column, stacked by their height.
  interface Draft { id: string; propertyId: string; name: string; blockId: string; bounds: Rect; placed: boolean; expressions: string[] }
  const drafts: Draft[] = [];
  let freeY = TOP_Y;
  for (const id of presentedConstraintIds) {
    const property = constraintProperties.get(id)!;
    const block = repo.definitions[property.typeId];
    if (block?.kind !== 'constraintBlock') continue;
    const expressions = (block.constraints ?? []).map(text => `{ ${text.trim()} }`);
    const stored = boundsOf(id);
    const placed = isPlaced(stored);
    const height = constraintHeight(expressions.length, Math.ceil(block.parameters.length / 2));
    let bounds: Rect;
    if (placed) bounds = { x: stored.x!, y: stored.y!, width: stored.width!, height: Math.max(stored.height ?? 0, height) };
    else {
      bounds = { x: CONSTRAINT_COLUMN_X, y: freeY, width: CONSTRAINT_WIDTH, height };
      freeY += height + GAP;
    }
    drafts.push({ id, propertyId: property.id, name: property.name, blockId: block.id, bounds, placed, expressions });
  }
  const draftById = new Map(drafts.map(draft => [draft.id, draft]));

  // Bindings of the context: the partner of each end decides the side of a parameter.
  const bindingRecords = Object.values(repo.connectors).filter(connector => connector.ownerId === contextId && isParametricBinding(connector));
  const partnerX = new Map<string, number[]>();
  const centerOfEnd = (endId: string): Point | undefined => {
    const value = valueById.get(endId);
    if (value) return center(value.bounds);
    const constraintId = endId.split('::')[0];
    const draft = draftById.get(constraintId);
    return draft ? center(draft.bounds) : undefined;
  };
  for (const connector of bindingRecords) {
    const ends = bindingEndIds(connector);
    if (!ends) continue;
    const [a, b] = ends;
    const ca = centerOfEnd(a);
    const cb = centerOfEnd(b);
    if (ca && cb) {
      partnerX.set(a, [...(partnerX.get(a) ?? []), cb.x]);
      partnerX.set(b, [...(partnerX.get(b) ?? []), ca.x]);
    }
  }

  const constraints: ParametricConstraintView[] = drafts.map(draft => {
    const block = repo.definitions[draft.blockId];
    const parameters = block?.kind === 'constraintBlock' ? block.parameters : [];
    const layouts = presentation?.presentations?.[draft.id]?.portLayouts ?? {};
    const centerX = center(draft.bounds).x;
    const sides = parameters.map(parameter => {
      const stored = layouts[parameter.id]?.side;
      const xs = partnerX.get(parameterEndId(draft.id, parameter.id)) ?? [];
      const mean = xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : undefined;
      return sideOf(stored, mean, centerX);
    });
    const counts: Record<ParametricSide, number> = { left: 0, right: 0, top: 0, bottom: 0 };
    sides.forEach(side => { counts[side] += 1; });
    // Grow the symbol when one side holds more squares than its height allows.
    const need = constraintHeight(draft.expressions.length, Math.max(counts.left, counts.right));
    const bounds = draft.bounds.height >= need ? draft.bounds : { ...draft.bounds, height: need };
    const seen: Record<ParametricSide, number> = { left: 0, right: 0, top: 0, bottom: 0 };
    const parameterViews: ParametricParameterView[] = parameters.map((parameter, index) => {
      const side = sides[index];
      const slot = seen[side]++;
      const rect = parameterRect(bounds, side, slot, counts[side], layouts[parameter.id]?.offset);
      const typeLabel = parameter.typeId ? (repo.definitions[parameter.typeId]?.name ?? parameter.typeId) : undefined;
      return {
        endId: parameterEndId(draft.id, parameter.id),
        parameterId: parameter.id,
        name: parameter.name,
        ...(typeLabel ? { typeLabel } : {}),
        side,
        bounds: rect,
        center: center(rect),
      };
    });
    return {
      id: draft.id,
      propertyId: draft.propertyId,
      name: draft.name,
      constraintBlockId: draft.blockId,
      constraintBlockLabel: sysmlObjectLabel(block, 'ConstraintBlock'),
      label: `${draft.name} : ${sysmlObjectLabel(block, 'ConstraintBlock')}`,
      expressions: draft.expressions,
      bounds,
      parameters: parameterViews,
      placed: draft.placed,
    };
  });

  const endCenter = new Map<string, Point>();
  const endRect = new Map<string, Rect>();
  for (const constraint of constraints) {
    for (const parameter of constraint.parameters) { endCenter.set(parameter.endId, parameter.center); endRect.set(parameter.endId, parameter.bounds); }
  }
  for (const value of values) { endCenter.set(value.id, center(value.bounds)); endRect.set(value.id, value.bounds); }

  const bindings: ParametricBindingView[] = [];
  const pendingBindingIds: string[] = [];
  const presentedBindingSet = new Set(presentedBindingIds);
  for (const connector of bindingRecords) {
    const ends = bindingEndIds(connector);
    if (!ends) continue;
    const [sourceEndId, targetEndId] = ends;
    const bothShown = endCenter.has(sourceEndId) && endCenter.has(targetEndId);
    if (!bothShown) continue;
    if (!presentedBindingSet.has(connector.id)) { pendingBindingIds.push(connector.id); continue; }
    const sourceCenter = endCenter.get(sourceEndId)!;
    const targetCenter = endCenter.get(targetEndId)!;
    const anchor = (endId: string, toward: Point): Point => valueById.has(endId) ? valueAnchor(valueById.get(endId)!.bounds, toward) : endCenter.get(endId)!;
    bindings.push({ id: connector.id, sourceEndId, targetEndId, start: anchor(sourceEndId, targetCenter), end: anchor(targetEndId, sourceCenter) });
  }
  for (const id of presentedBindingIds) {
    const connector = repo.connectors[id];
    const ends = connector ? bindingEndIds(connector) : undefined;
    if (!ends || !endCenter.has(ends[0]) || !endCenter.has(ends[1])) missingElementIds.push(id);
  }

  const hiddenConstraintIds = [...constraintProperties.values()]
    .filter(property => repo.definitions[property.typeId]?.kind === 'constraintBlock' && !presentedConstraintIds.includes(property.id))
    .map(property => property.id);

  const contentRects = [...constraints.map(c => c.bounds), ...values.map(v => v.bounds)];
  return {
    contextId, contextKind: 'block', contextLabel, constraints, values, bindings,
    missingElementIds: [...new Set(missingElementIds)], hiddenConstraintIds, pendingBindingIds,
    frame: diagramFrameRect(contentRects),
  };
}

/** Same view with some symbols moved (drag preview). */
export function withBoundsOverrides(
  presentation: DiagramPresentation | undefined,
  overrides: Record<string, Rect>,
  diagramId: string,
): DiagramPresentation {
  const base: DiagramPresentation = presentation ?? { elementIds: [], presentations: {} };
  const presentations = { ...base.presentations };
  for (const [id, rect] of Object.entries(overrides)) {
    const existing = presentations[id];
    presentations[id] = { ...(existing ?? { id: `drag:${id}`, diagramId, semanticElementId: id }), bounds: { ...rect } };
  }
  return { ...base, presentations };
}

/** A value symbol the user can show: own value properties of the context and nested ones, to `maxDepth` parts deep. */
export interface ParametricValueOption { id: string; label: string; path: string[]; propertyId: string }

export function parametricValueOptions(
  repo: SysmlRepository,
  contextId: string,
  shownIds: ReadonlySet<string>,
  maxDepth = 3,
): ParametricValueOption[] {
  if (repo.definitions[contextId]?.kind !== 'block') return [];
  const options: ParametricValueOption[] = [];
  const visit = (path: string[], depth: number, namePath: string[]) => {
    for (const symbol of valuePropertySymbolsOf(repo, contextId, path)) {
      if (shownIds.has(symbol.id)) continue;
      const property = findBlockProperty(repo, parentTypeOf(repo, contextId, path), symbol.propertyId);
      const name = property?.name ?? symbol.propertyId;
      const display = [...namePath, name].join('.');
      options.push({ id: symbol.id, path: symbol.path, propertyId: symbol.propertyId, label: symbol.label.includes(' : ') ? `${display} : ${symbol.label.split(' : ').slice(1).join(' : ')}` : display });
    }
    if (depth >= maxDepth) return;
    let typeId = contextId;
    for (const segment of path) typeId = findBlockProperty(repo, typeId, segment)?.typeId ?? typeId;
    const holder = repo.definitions[typeId];
    if (holder?.kind !== 'block') return;
    const parts = new Map<string, string>();
    const seenBlocks = new Set<string>();
    const collect = (blockId: string) => {
      if (seenBlocks.has(blockId)) return;
      seenBlocks.add(blockId);
      const block = repo.definitions[blockId];
      if (block?.kind !== 'block') return;
      for (const property of block.properties) if ((property.kind === 'part' || property.kind === 'reference') && !parts.has(property.id)) parts.set(property.id, property.name);
      for (const supertypeId of block.supertypeIds ?? []) collect(supertypeId);
    };
    collect(typeId);
    for (const [partId, partName] of parts) {
      if (path.includes(partId)) continue;
      visit([...path, partId], depth + 1, [...namePath, partName]);
    }
  };
  visit([], 0, []);
  return options;
}

function parentTypeOf(repo: SysmlRepository, contextId: string, path: string[]): string {
  let typeId = contextId;
  for (const segment of path) typeId = findBlockProperty(repo, typeId, segment)?.typeId ?? typeId;
  return typeId;
}

/** An end the user picked on the canvas: a value symbol (no parameter) or a constraint property with a parameter. */
export interface ParametricPickedEnd { symbolId: string; parameterId?: string }

export function parametricEndOf(repo: SysmlRepository, contextId: string, picked: ParametricPickedEnd): ParametricEnd | undefined {
  if (picked.parameterId) return { propertyId: picked.symbolId, parameterId: picked.parameterId };
  const value = valuePropertyOfSymbolId(repo, contextId, picked.symbolId);
  // A constraint property picked without a parameter reaches the planner, which names the missing parameter.
  if (!value) return constraintPropertiesOf(repo, contextId).some(property => property.id === picked.symbolId) ? { propertyId: picked.symbolId } : undefined;
  return { propertyId: value.property.id, ...(value.end.path.length ? { propertyPath: [...value.end.path] } : {}) };
}

export interface ParametricBindingPlan extends CreateParametricBindingPlan {
  /** The gateway command that creates the binding and shows it on the diagram in one step. */
  presented?: SysmlEditorCommand;
}

/** Plans a binding between two picked ends; a refused plan carries the planner's diagnostics (never reaches the gateway). */
export function planParametricBindingBetween(
  repo: SysmlRepository,
  diagramId: string,
  source: ParametricPickedEnd,
  target: ParametricPickedEnd,
  connectorId?: string,
): ParametricBindingPlan {
  const contextId = parametricContextOf(repo, diagramId);
  const refuse = (code: string, message: string): ParametricBindingPlan => ({ ok: false, diagnostics: [{ code, severity: 'error', message }] });
  if (!contextId) return refuse('INVALID_PARAMETRIC_CONTEXT', 'This is not a Parametric Diagram.');
  const sourceEnd = parametricEndOf(repo, contextId, source);
  const targetEnd = parametricEndOf(repo, contextId, target);
  if (!sourceEnd || !targetEnd) return refuse('INVALID_PARAMETRIC_END', 'A binding connects value properties and constraint parameters.');
  const plan = buildCreateParametricBindingCommand(repo, { contextId, source: sourceEnd, target: targetEnd, ...(connectorId ? { connectorId } : {}) });
  if (!plan.ok || !plan.connector) return plan;
  return {
    ...plan,
    presented: { type: 'createAndPresent', element: plan.connector, diagramId, presentation: { x: 0, y: 0, width: 0, height: 0 } },
  };
}

/** Free slot below the symbols of a column, for a symbol the user adds. */
export function nextConstraintPosition(view: Pick<ParametricDiagramView, 'constraints'>): Point {
  const bottom = view.constraints.length ? Math.max(...view.constraints.map(c => c.bounds.y + c.bounds.height)) : TOP_Y - GAP;
  return { x: view.constraints.length ? Math.min(...view.constraints.map(c => c.bounds.x)) : CONSTRAINT_COLUMN_X, y: bottom + GAP };
}

export function nextValuePosition(view: Pick<ParametricDiagramView, 'values'>): Point {
  const bottom = view.values.length ? Math.max(...view.values.map(v => v.bounds.y + v.bounds.height)) : TOP_Y - GAP;
  return { x: view.values.length ? Math.min(...view.values.map(v => v.bounds.x)) : VALUE_COLUMN_X, y: bottom + GAP };
}

/** `Newton` -> `newton`; numbered when the Block already has a feature of that name. */
export function suggestConstraintPropertyName(repo: SysmlRepository, contextId: string, constraintBlockName: string): string {
  const block = repo.definitions[contextId];
  const taken = new Set(block?.kind === 'block' ? [...block.properties.map(p => p.name), ...block.ports.map(p => p.name)] : []);
  const words = constraintBlockName.trim().split(/[^A-Za-z0-9]+/).filter(Boolean);
  const base = words.length ? words.map((word, i) => (i === 0 ? word.charAt(0).toLowerCase() + word.slice(1) : word.charAt(0).toUpperCase() + word.slice(1))).join('') : 'constraint';
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base}${n}`;
  return name;
}

/** Binding connectors of the context that become drawable once `additions` are shown (both ends visible, not yet presented). */
export function bindingsShownWith(
  repo: SysmlRepository,
  diagramId: string,
  presentation: DiagramPresentation | undefined,
  additions: Record<string, Rect>,
): string[] {
  const base: DiagramPresentation = presentation ?? { elementIds: [], presentations: {} };
  const next: DiagramPresentation = {
    ...base,
    elementIds: [...new Set([...base.elementIds, ...Object.keys(additions)])],
    presentations: { ...base.presentations },
  };
  for (const [id, rect] of Object.entries(additions)) {
    next.presentations[id] = { id: `pending:${id}`, diagramId, semanticElementId: id, bounds: { ...rect } };
  }
  return buildParametricDiagramView(repo, diagramId, next).pendingBindingIds;
}
