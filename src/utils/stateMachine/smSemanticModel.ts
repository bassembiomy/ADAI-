import type {
  EnumTypeDef, TransitionTrigger, VariableOverflowPolicy, VariableScope, VariableType,
} from '../../types/sm_types';
import type { ActionNode, AssignNode, ExpressionNode } from './smExpressions';
import type {
  ModelDiagnostic,
  SMCStandard,
  SMInvalidInputPolicy,
  SMTimerPolicy,
  StateDecomposition,
} from './smModel';
import type { XBSemanticModel } from './xbSemanticModel';

export type SemanticType =
  | 'boolean'
  | 'int8'
  | 'uint8'
  | 'int16'
  | 'uint16'
  | 'int32'
  | 'uint32'
  | 'float32'
  | 'float64';

export interface SemanticVariableSymbol {
  readonly id: string;
  readonly modelName: string;
  readonly cIdentifier: string;
  readonly semanticType: SemanticType;
  readonly cType: string;
}

export interface XBOwnerState {
  readonly stateId: string;
  readonly stateName: string;
  readonly cIndexSymbol: string;
  readonly numericIndex: number;
}


export interface SemanticState {
  id: string;
  name: string;
  entrySource: string;
  duringSource: string;
  exitSource: string;
  enumName: string;
  parentStateId: string | null;
  layerId: string;
  depth: number;
  priority: number;
  activeSlot: number;
  activityIndex: number;
  terminal: boolean;
  ancestorStateIds: string[];
  childLayerIds: string[];
  internalTransitionIds: string[];
  entryActions: ActionNode[];
  duringActions: ActionNode[];
  exitActions: ActionNode[];
  xBridges: XBSemanticModel | null;
  /** `on Event:` actions in the order written; absent when the state has none (older charts keep their model hash). */
  eventActions?: SemanticEventAction[];
}

export interface SemanticEventAction {
  eventEnum: string;
  actionSource: string;
  actions: ActionNode[];
}

export interface SemanticLayer {
  id: string;
  name: string;
  parentStateId: string | null;
  decomposition: StateDecomposition;
  children: string[];
  transitionIds: string[];
  junctionIds: string[];
  activeSlot: number | null;
  defaultEntryId: string | null;
  defaultEntryKind: 'state' | 'junction' | null;
}

export interface SemanticTransition {
  id: string;
  guardSource: string;
  actionSource: string;
  sourceStateId: string;
  destinationStateId: string;
  kind: 'outer' | 'inner' | 'internal-action' | 'external-self';
  transitionKind: 'external' | 'internal' | 'local';
  lcaStateId: string | null;
  priority: number;
  triggerMode: 'condition' | 'after' | 'and' | 'or';
  afterTicks: number | null;
  temporalThresholdMs: number | null;
  sourceKind: 'state' | 'junction';
  destinationKind: 'state' | 'junction';
  guard: ExpressionNode;
  actions: ActionNode[];
  /** Condition actions; absent when the segment has none (older charts keep their model hash). */
  conditionActions?: ActionNode[];
  conditionActionSource?: string;
  exitStateIds: string[];
  entryStateIds: string[];
  routes: SemanticTransitionRoute[];
  /** UML 2.5.1 §14.2.3.8 Transition::trigger, when the transition has one (absent: completion / guard-only). */
  trigger?: TransitionTrigger;
  /** C enumerator of the signal / call event this transition reacts to (absent: any wake-up). */
  eventEnum?: string;
  /** Index into `SemanticModel.changeTriggers` of the change trigger of this transition. */
  changeIndex?: number;
  /** `ge` (default): state time >= threshold (`after`); `eq`: state time == threshold (`at`). */
  /** `lt`: state time < threshold (`before`); `every`: the period counter of the source state has wrapped. */
  temporalComparison?: 'ge' | 'eq' | 'lt' | 'every';
  /** `after(n, tick)` as the trigger, in a model with events: true in the tick only, not while an event is handled. */
  onTickOnly?: true;
}

/** Phase counter of one `every` period of one state. */
export interface SemanticEveryCounter {
  stateId: string;
  ticks: number;
}

export interface SemanticEvent {
  enumName: string;
  kind: 'signal' | 'call';
  sourceName: string;
}

export interface SemanticChangeTrigger {
  transitionId: string;
  expression: ExpressionNode;
}

export interface SemanticTransitionRoute {
  transitionIds: string[];
  destinationKind: 'state' | 'history';
  destinationStateId: string | null;
  destinationJunctionId: string | null;
  exitStateIds: string[];
  entryStateIds: string[];
}

export interface SemanticVariable {
  id: string;
  name: string;
  cName: string;
  type: VariableType;
  overflowPolicy?: VariableOverflowPolicy;
  initialValue: number | boolean;
  /** The data settings are absent when the variable has none, so older charts keep their model hash. */
  scope?: VariableScope;
  minimum?: number;
  maximum?: number;
  unit?: string;
  description?: string;
  enumType?: string;
  /** Fixed point: the stored integer is the value times 2^fractionLength; absent for a plain integer. */
  fractionLength?: number;
  /** An array: [n] or [r, c]; absent for a scalar. Its elements are stored row by row. */
  dimensions?: number[];
  /** The initial value of every element of an array (`initialValue` is the first). */
  initialElements?: Array<number | boolean>;
  /** Data of a function: a parameter or local variable in C. */
  local?: boolean;
}

export interface SemanticIOMapping {
  id: string;
  variableId: string;
  channelId: string;
  channelDataType: string;
  direction: 'read' | 'write';
  conversionExpression: ExpressionNode | null;
  safeValue: number | boolean | null;
  /** Range of the mapped channel (finite values only); the AUTOSAR `clamp` input policy clamps to it. */
  channelRangeMin?: number;
  channelRangeMax?: number;
}

export interface SemanticJunction {
  id: string;
  layerId: string;
  kind: 'junction' | 'history' | 'deep-history';
  outgoingTransitionIds: string[];
}

export interface TraceableElement {
  id: string;
  kind: 'state' | 'transition' | 'guard' | 'entry-action' | 'exit-action' | 'transition-action' | 'event' | 'xbridge';
  requirementIds: string[];
  modelPath: string;
  traceId: string;
}

export interface ResolvedSMVerificationConfig {
  readonly cStandard: SMCStandard;
  readonly tickToleranceMs: number;
  readonly timerPolicy: SMTimerPolicy;
  readonly resetPolicy: 'always-authorized' | 'condition-required';
  readonly watchdogAfterCriticalFault: 'service' | 'do-not-service';
  readonly statementCoverageTarget: number;
  readonly branchCoverageTarget: number;
  readonly requireMcdc: boolean;
  readonly repeatedExecutionCycles: number;
  readonly staticAnalysisToolId: string | null;
  readonly misraToolId: string | null;
  readonly targetId: string | null;
  readonly invalidInputPolicies: Readonly<Record<string, SMInvalidInputPolicy>>;
}

export interface SemanticModel {
  tickMs: number;
  safetyMode: boolean;
  safeStateId: string | null;
  rootLayerId: string;
  states: Record<string, SemanticState>;
  layers: Record<string, SemanticLayer>;
  junctions: Record<string, SemanticJunction>;
  transitions: Record<string, SemanticTransition>;
  transitionsBySource: Record<string, string[]>;
  variables: Record<string, SemanticVariable>;
  ioMappings: SemanticIOMapping[];
  activeSlotCount: number;
  traceableElements: TraceableElement[];
  modelHash?: string;
  /** Distinct signal / call events of the chart, sorted by enumerator (absent when the chart has none). */
  events?: SemanticEvent[];
  /** Change triggers `when(expr)` in transition order (absent when the chart has none). */
  changeTriggers?: SemanticChangeTrigger[];
  /** `every` counters by state and period (absent when the chart has none). */
  everyCounters?: SemanticEveryCounter[];
  /** Some `every` is also true while a sent event is handled: an event from outside, in which no tick passes, ends it. */
  everyInSentEvents?: true;
  /** Enumeration types of the chart (absent when it has none). */
  enumTypes?: EnumTypeDef[];
  /** Ids of the variables hasChanged... watches (absent when the chart has none). */
  watchedVariables?: string[];
  /** Graphical functions and truth tables by name (absent when the chart has none). */
  functions?: Record<string, SemanticFunction>;
  verification: ResolvedSMVerificationConfig;
}

export interface SemanticFunction {
  name: string;
  kind: 'graphical' | 'truthTable';
  /** Ids in `variables`. */
  inputs: string[];
  output: string;
  locals: string[];
  /** The inputs, output and locals; chart data is read from the chart's variables. */
  variables: Record<string, SemanticVariable>;
  /** Graphical function: the start junction, the junctions and their segments. */
  start: string | null;
  junctions: Record<string, SemanticJunction>;
  transitions: Record<string, SemanticTransition>;
  transitionsBySource: Record<string, string[]>;
  /** Truth table: the conditions some decision tests, each stored in a boolean of `variables`. */
  conditions: AssignNode[];
  decisions: Array<{ terms: Array<{ variable: string; value: boolean }>; actions: AssignNode[] }>;
}

export interface SemanticBuildResult {
  ir?: SemanticModel;
  diagnostics: ModelDiagnostic[];
  variableSymbols?: ReadonlyMap<string, SemanticVariableSymbol>;
  stateSymbols?: ReadonlyMap<string, XBOwnerState>;
}

export function toSysmlTransitionRelationship(
  transition: SemanticTransition,
  ownerId?: string | null
): {
  id: string;
  name?: string;
  metaclass: 'Transition';
  ownerId?: string | null;
  sourceId: string;
  targetId: string;
  customProperties?: Record<string, unknown>;
} {
  return {
    id: transition.id,
    name: transition.guardSource || transition.actionSource || undefined,
    metaclass: 'Transition',
    ownerId: ownerId ?? null,
    sourceId: transition.sourceStateId,
    targetId: transition.destinationStateId,
    customProperties: {
      guard: transition.guardSource,
      action: transition.actionSource,
      transitionKind: transition.transitionKind,
      triggerMode: transition.triggerMode,
      afterTicks: transition.afterTicks,
      priority: transition.priority,
    },
  };
}

export function fromSysmlTransitionRelationship(
  rel: {
    id: string;
    name?: string;
    sourceId: string;
    targetId: string;
    customProperties?: Record<string, unknown>;
  }
): Partial<SemanticTransition> {
  const custom = rel.customProperties || {};
  return {
    id: rel.id,
    sourceStateId: rel.sourceId,
    destinationStateId: rel.targetId,
    guardSource: typeof custom.guard === 'string' ? custom.guard : (rel.name || ''),
    actionSource: typeof custom.action === 'string' ? custom.action : '',
    transitionKind: (custom.transitionKind as any) || 'external',
    triggerMode: (custom.triggerMode as any) || 'condition',
    afterTicks: typeof custom.afterTicks === 'number' ? custom.afterTicks : null,
    priority: typeof custom.priority === 'number' ? custom.priority : 0,
  };
}


/**
 * The history junction of a layer inside a state. As in Stateflow, every entry of the state that names no substate uses it:
 * not only a transition that ends at the state, also a default transition, the history of the parent and a parallel region.
 */
export const historyOfLayer = (ir: SemanticModel, layerId: string): SemanticJunction | undefined => {
  if (ir.layers[layerId].parentStateId === null) return undefined;
  return Object.values(ir.junctions).find((junction) => junction.layerId === layerId
    && (junction.kind === 'history' || junction.kind === 'deep-history'));
};

/**
 * The layers that something else than the start of the chart can enter without naming a substate. The history of the others is
 * always empty at such an entry, so their code has only the default entry.
 */
export const layersEnteredAgain = (ir: SemanticModel): ReadonlySet<string> => {
  const result = new Set<string>();
  const addState = (stateId: string): void => ir.states[stateId].childLayerIds.forEach(addLayer);
  function addLayer(layerId: string): void {
    if (result.has(layerId)) return;
    result.add(layerId);
    ir.layers[layerId].children.forEach(addState);
  }
  const addPath = (path: readonly string[], historyLayerId: string | null): void => path.forEach((stateId, at) => {
    const named = path[at + 1] === undefined ? null : ir.states[path[at + 1]].layerId;
    ir.states[stateId].childLayerIds.filter((id) => id !== named && id !== historyLayerId).forEach(addLayer);
    const layer = ir.layers[ir.states[stateId].layerId];
    if (layer.decomposition === 'AND') layer.children.filter((id) => id !== stateId).forEach(addState);
  });
  for (const transition of Object.values(ir.transitions)) {
    if (transition.kind === 'internal-action') continue;
    for (const route of transition.routes) {
      const layerId = route.destinationKind === 'history' && route.destinationJunctionId !== null
        ? ir.junctions[route.destinationJunctionId].layerId : null;
      addPath(route.entryStateIds, layerId);
      if (layerId !== null) ir.layers[layerId].children.forEach(addState);
      else if (route.entryStateIds.length === 0 && route.destinationStateId !== null) addState(route.destinationStateId);
    }
  }
  if (ir.safetyMode && ir.safeStateId !== null) {
    addPath([...[...ir.states[ir.safeStateId].ancestorStateIds].reverse(), ir.safeStateId], null);
  }
  return result;
};

/** History is stored, and observable, only in a chart that has a history junction. */
export const hasHistoryJunction = (ir: SemanticModel): boolean => Object.values(ir.junctions)
  .some((junction) => junction.kind === 'history' || junction.kind === 'deep-history');

/** One remembered bit: whether a state was active when the layer with the deep history junction was last left. */
export interface DeepHistoryEntry {
  readonly layerId: string;
  readonly stateId: string;
}

/**
 * The deep history memory of a chart, in storage order: only layers with a deep history junction remember, and each
 * remembers the states of the layer and below it. A state is followed by everything below it, so the entries of a
 * subtree have the same distance to the entry of its top state in every layer that remembers it.
 */
export const deepHistoryEntries = (ir: SemanticModel): readonly DeepHistoryEntry[] => {
  const layerIds = [...new Set(Object.values(ir.junctions)
    .filter((junction) => junction.kind === 'deep-history').map((junction) => junction.layerId))].sort();
  return layerIds.flatMap((layerId) => statesBelowLayer(ir, layerId).map((stateId) => ({ layerId, stateId })));
};

/** The states of a layer and below it, each followed by its own substates. */
export const statesBelowLayer = (ir: SemanticModel, layerId: string): string[] =>
  ir.layers[layerId].children.flatMap((stateId) => [stateId, ...statesBelowState(ir, stateId)]);

export const statesBelowState = (ir: SemanticModel, stateId: string): string[] =>
  ir.states[stateId].childLayerIds.flatMap((layerId) => statesBelowLayer(ir, layerId));
