import type {
  XBLegacyXBridgesModel,
  XBPersistedModelV1,
} from '../utils/stateMachine/xbModel';

export type VariableType = 'bool' | 'int' | 'uint' | 'int8' | 'uint8' | 'int16' | 'uint16' | 'int32' | 'uint32' | 'int64' | 'uint64' | 'float' | 'single' | 'double';
export type VariableOverflowPolicy = 'saturate' | 'error';

export interface VariableDef {
  id: string;
  name: string;
  type: VariableType;
  overflowPolicy?: VariableOverflowPolicy;
  initialValue: string;
  currentValue: number | boolean;
  visibleInScope: boolean;
  /** Absent: local data. A chart never writes an input, a constant or a parameter. */
  scope?: VariableScope;
  /** A value outside minimum..maximum latches SM_ERR_RANGE. */
  minimum?: number;
  maximum?: number;
  /** Documentation only. */
  unit?: string;
  description?: string;
  /** Name of an enumeration type of the model; `type` is then 'int32'. */
  enumType?: string;
  /** Fixed point: 1..31 on an integer of 8, 16 or 32 bit; absent for a plain integer (smFixedPoint). */
  fractionLength?: number;
  /** An array: [n] or [rows, columns]; absent for a scalar. */
  size?: number[];
}

export type VariableScope = 'input' | 'output' | 'constant' | 'parameter';

export interface EnumLiteral {
  name: string;
  value: number;
}

export interface EnumTypeDef {
  name: string;
  literals: EnumLiteral[];
}

export interface ErrorItem {
  id: string;
  type: 'error' | 'warning' | 'info';
  message: string;
  timestamp: Date;
  source?: string;
  elementId?: string;
  canAutoFix?: boolean;
}

export interface Point {
  x: number;
  y: number;
}

export interface StateData {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  entry: string;
  during: string;
  exit: string;
  isActive: boolean;
  color: string;
  parentId: string | null;
  children: string[];
  priority: number;
  /** @deprecated Migration-only legacy decomposition metadata. */
  isParallel: boolean;
  regionId: string | null;
  autostart: boolean;
  historyType?: 'none' | 'shallow' | 'deep';
  internalTransitions?: string;
  /** `on Event: action`; absent when the state has none. `signalId` is a Signal of the repository or an event name. */
  eventActions?: Array<{ signalId: string; action: string }>;
  isSafeState?: boolean;
  isTerminalState?: boolean;
  isTerminal?: boolean;
  isXBridges?: boolean;
  /**
   * Legacy UI data is accepted only at the persistence boundary. Task 3 must
   * normalize it to `XBPersistedModelV1` before semantic validation or codegen.
   */
  xBridgesModel?: XBPersistedModelV1 | XBLegacyXBridgesModel;
}

export type PseudostateKind =
  | 'initial'
  | 'final'
  | 'junction'
  | 'choice'
  | 'fork'
  | 'join'
  | 'history'
  | 'deep-history'
  | 'entry-point'
  | 'exit-point'
  | 'terminate';

export interface StateMachineDiagramData {
  id: string;
  name: string;
  ownerId: string;
  contextRegionId: string;
}

export interface JunctionData {
  id: string;
  x: number;
  y: number;
  name: string;
  color: string;
  parentId: string | null;
  type?: PseudostateKind;
  autostart?: boolean;
}

/**
 * UML 2.5.1 §14.2.3.8 Transition::trigger. The event that fires a transition, separate from its guard
 * (`condition`) and its effect (`action`): a signal reception, an operation call, a change of a Boolean expression
 * or a time (after / at) event. Absent = a completion transition / the legacy guard-only form.
 */
export interface TransitionTrigger {
  kind: 'signal' | 'call' | 'change' | 'time';
  /** SysML Signal (SignalEvent) the transition reacts to. */
  signalId?: string;
  /** Operation (CallEvent) the transition reacts to. */
  operationId?: string;
  /** ChangeEvent condition (`when(expr)`) or TimeEvent expression (`after(expr)` / `at(expr)`). */
  expression?: string;
}

export type BorderSide = 'top' | 'right' | 'bottom' | 'left';

/** Position on a state's border: t in [0,1], left->right on top/bottom, top->bottom on left/right. */
export interface BorderAnchor {
  side: BorderSide;
  t: number;
}

export interface TransitionData {
  id: string;
  /** NamedElement::name (UML 2.5.1 §7.4); never the guard. Optional: older files have no names on transitions. */
  name?: string;
  /** Transition::trigger (UML 2.5.1 §14.2.3.8). */
  trigger?: TransitionTrigger;
  sourceId: string;
  targetId: string;
  condition: string;
  action: string;
  /** `{...}`: runs as soon as this segment is true, even if the path does not complete; absent when empty. */
  conditionAction?: string;
  afterTicks: number | null;
  /** Operator of the timer; absent means `after`. */
  temporalOperator?: 'after' | 'before' | 'every';
  /** Unit of `afterTicks`; absent means ticks. */
  temporalUnit?: 'tick' | 'msec' | 'sec';
  type: 'condition' | 'after' | 'and' | 'or' | 'internal';
  controlPoint?: Point;
  hasControlPoint: boolean;
  order: number;
  isInternal?: boolean;
  /** Label position relative to the curve midpoint (draggable label). */
  labelOffset?: Point;
  /** Fixed attachment on the source / target state border (otherwise automatic). */
  sourceAnchor?: BorderAnchor;
  targetAnchor?: BorderAnchor;
}

export interface Layer {
  id: string;
  name: string;
  parentStateId: string | null;
  stateIds: string[];
  transitionIds: string[];
  junctionIds: string[];
}

/** A typed input or output of a chart function (WP-4). */
export interface SMFunctionData {
  name: string;
  type: VariableType;
  /** Fixed point, as on a variable. */
  fractionLength?: number;
}

export interface SMFunctionLocal extends SMFunctionData {
  initialValue: string;
}

interface SMFunctionBase {
  id: string;
  name: string;
  inputs: SMFunctionData[];
  output: SMFunctionData;
  locals?: SMFunctionLocal[];
}

/** A flow chart of junctions; it starts at the `autostart` junction. */
export interface GraphicalFunctionDef extends SMFunctionBase {
  kind: 'graphical';
  junctions: JunctionData[];
  transitions: TransitionData[];
}

export interface TruthTableDef extends SMFunctionBase {
  kind: 'truthTable';
  conditions: Array<{ expression: string; description?: string }>;
  decisions: Array<{ entries: Array<'T' | 'F' | '-'>; action: string; description?: string }>;
}

export type SMFunctionDef = GraphicalFunctionDef | TruthTableDef;
