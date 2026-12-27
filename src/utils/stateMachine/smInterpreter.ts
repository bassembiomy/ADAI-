import { applyFunction, divideValues, expressionChildren, type ActionNode, type AssignNode, type ExpressionNode, type SendNode, type TemporalNode } from './smExpressions';
import type { VariableType } from '../../types/sm_types';
import type {
  SemanticLayer,
  SemanticModel,
  SemanticState,
  SemanticTransition,
  SemanticTransitionRoute,
} from './smSemanticModel';
import { historyOfLayer } from './smSemanticModel';
import type { SemanticTraceFrame, XBridgesTraceValue } from './smTrace';
import { xBridgesTraceAction } from './smTrace';
import {
  createXBRuntime,
  enterXBState,
  resetXBState,
  stepXBState,
  type XBRuntime,
} from './xbInterpreter';
import { normalizeLogicalTick } from './smTiming';
import {
  byFlowOrder, completesPath, flowLoops, segmentsOfJunction, SM_FLOW_LIMIT, usesFlowEvaluation,
} from './smFlow';
import { coerceTypedValue } from './smTypedValue';
import { functionModel } from './smFunctions';
import { sentEventEnum } from './smSends';
import { isCheckedInput, isRangeChecked, outOfRange } from './smData';
import {
  compareExact, exactOf, fixedKindOf, floorTo, fractionOf, kindOf, negatedSigned, operateExact, realOf, saturate,
  usesFixedPoint, type Exact, type TypedExact,
} from './smFixedPoint';
import { getTypeBounds } from './smTypedValue';

export interface SemanticRuntimeError {
  code:
    | 'FLOW_LIMIT'
    | 'INDEX'
    | 'RANGE'
    | 'INVALID_ELAPSED_MS'
    | 'RUNTIME_EVALUATION_ERROR'
    | 'SAFETY_VIOLATION'
    | 'TIMING'
    | 'XBRIDGES_NUMERIC';
  message: string;
}

export interface SemanticRuntime {
  readonly ir: SemanticModel;
  data: Record<string, number | boolean>;
  activeSlots: Array<string | null>;
  stateActive: boolean[];
  stateTimersMs: number[];
  /** Time since the start of the chart: the time of Step, Clock and WaveformGen in a diagram with held block states. */
  chartTimeMs: number;
  historySlots: Array<string | null>;
  deepHistory: Record<string, string[]>;
  xBridgesByStateId: Record<string, XBRuntime>;
  error: SemanticRuntimeError | null;
  traceSequence: number;
  /** Event of the current event wake-up (enumerator name); null on ticks. */
  currentEvent: string | null;
  /** Set while the fault reaction runs: its exit and safe-state actions run although an error is latched, sends too. */
  faultReaction?: boolean;
  changePrev: boolean[];
  changeEdge: boolean[];
  /** Phase of every `every` counter of the model (ir.everyCounters): 0 on entry, wraps at its period. */
  everyPhases: number[];
  /** Watched variables (ir.watchedVariables) at the start of the previous and of the current wake-up. */
  watchedPrevious: Record<string, number | boolean>;
  watchedCurrent: Record<string, number | boolean>;
  /** Lowered by the unit-test planner to reach the limit of a loop no input makes endless; absent: SM_FLOW_LIMIT. */
  flowLimit?: number;
  /** Test support: called where the generated code calls its trace sink after an action. */
  afterAction?: () => void;
  /** Set by the unit-test planner, which reads only the actions of a frame: the rest of the frame stays empty. */
  actionsOnly?: boolean;
  /** Set by the unit-test planner, whose work is limited: every evaluated operation counts. */
  work?: { spent: number };
}

/** One evaluated operation in the work of a plan, as a share of one evaluated X-Bridges block. */
const OPERATION_WORK = 0.125;

interface StepContext {
  runtime: SemanticRuntime;
  actions: string[];
}

/** A value outside the range of its variable, or an input that holds no literal of its enumeration. */
class RangeFaultError extends Error {}

/** An index outside its array, or not finite. */
class IndexFaultError extends Error {}

/** An input that must not be used: checked at the start of a wake-up, before anything runs. */
const invalidInput = (runtime: SemanticRuntime): string | undefined =>
  Object.values(runtime.ir.variables).find((variable) => {
    if (!isCheckedInput(variable)) return false;
    // As C holds it: a float input is single precision.
    const asHeld = (held: number): number =>
      (variable.type === 'float' || variable.type === 'single' ? Math.fround(held) : held);
    if (variable.dimensions !== undefined) {
      return (runtime.data[variable.id] as unknown as number[]).some((item) => outOfRange(asHeld(Number(item)), variable));
    }
    const value = asHeld(Number(runtime.data[variable.id]));
    if (outOfRange(value, variable)) return true;
    return variable.enumType !== undefined && !(runtime.ir.enumTypes ?? [])
      .find((type) => type.name === variable.enumType)!.literals.some((literal) => literal.value === value);
  })?.name;

/** Fixed-point data hold representable values only: what an application wrote is what the stored integer can take. */
const quantize = (runtime: SemanticRuntime): void => {
  if (!usesFixedPoint(runtime.ir)) return;
  for (const variable of Object.values(runtime.ir.variables)) {
    if (fractionOf(variable) === 0) continue;
    const held = (value: number): number => (Number.isFinite(value)
      ? coerceSemanticValue(value, variable.type, 'saturate', fractionOf(variable)) as number : value);
    const value = runtime.data[variable.id] as unknown;
    if (Array.isArray(value)) {
      if (value.some((item) => held(Number(item)) !== Number(item))) {
        runtime.data[variable.id] = value.map((item) => held(Number(item))) as unknown as number;
      }
    } else {
      runtime.data[variable.id] = held(Number(value));
    }
  }
};

/** A loop of a flow chart that did not end. */
class FlowLimitError extends Error {}

/** Where the path evaluation of one source ended. */
type FlowOutcome =
  | { kind: 'none' }
  /** At a junction without outgoing transitions: nothing else of the source is tried. */
  | { kind: 'stop' }
  | { kind: 'path'; ids: string[] };

interface SelectedTransition {
  transition: SemanticTransition;
  route: SemanticTransitionRoute;
}

// The semantic model is immutable (smSemanticBuilder freezes it), so each order is computed once per model; the
// interpreter asks for it at every step.
const memoByRecord = <K extends object, V>(compute: (record: K) => V): ((record: K) => V) => {
  const cache = new WeakMap<K, V>();
  return (record) => {
    let value = cache.get(record);
    if (value === undefined) {
      value = compute(record);
      cache.set(record, value);
    }
    return value;
  };
};

const statesInOrder = memoByRecord((states: SemanticModel['states']): readonly SemanticState[] =>
  Object.values(states).sort(
    (left, right) =>
      left.activityIndex - right.activityIndex || left.id.localeCompare(right.id),
  ));
const orderedStates = (ir: SemanticModel): readonly SemanticState[] => statesInOrder(ir.states);

const layersInOrder = memoByRecord((layers: SemanticModel['layers']): readonly SemanticLayer[] =>
  Object.values(layers).sort((left, right) => {
    const leftSlot = left.activeSlot ?? Number.MAX_SAFE_INTEGER;
    const rightSlot = right.activeSlot ?? Number.MAX_SAFE_INTEGER;
    return leftSlot - rightSlot || left.id.localeCompare(right.id);
  }));
const orderedLayers = (ir: SemanticModel): readonly SemanticLayer[] => layersInOrder(ir.layers);

const variableIdsInOrder = memoByRecord((variables: SemanticModel['variables']): readonly string[] =>
  Object.keys(variables).sort((left, right) => left.localeCompare(right)));

const stateActionLabel = (state: SemanticState): string =>
  state.enumName.replace(/^SM_ST_/, '');

const eventActionLabel = (state: SemanticState, eventEnum: string): string =>
  `on:${stateActionLabel(state)}:${eventEnum.replace(/^SM_EVT_SIG_/, '')}`;

const UINT32_MAX = 4294967295;

/** `stateId` is the state whose timer a temporal operator reads. */
const evaluateTemporal = (runtime: SemanticRuntime, node: TemporalNode, stateId: string | undefined): number | boolean => {
  const state = stateId === undefined ? undefined : runtime.ir.states[stateId];
  if (state === undefined) throw new Error('a temporal operator needs an active state');
  // The C timer saturates at the 32-bit maximum.
  const timerMs = Math.min(runtime.stateTimersMs[state.activityIndex], UINT32_MAX);
  switch (node.operator) {
    case 'before': return timerMs < node.limitMs!;
    case 'after': return timerMs >= node.limitMs!;
    case 'every': return everyElapsed(runtime, state.id, node.limitMs! / runtime.ir.tickMs, node.inSentEvents === true);
    case 'elapsed': return timerMs / 1000;
    case 'count': return node.unit === 'msec' ? timerMs
      : Math.floor(timerMs / (node.unit === 'sec' ? 1000 : runtime.ir.tickMs));
  }
};

/** True only in the tick in which the counter reaches its period; `inSentEvents`: also while a sent event is handled in it. */
const everyElapsed = (runtime: SemanticRuntime, stateId: string, ticks: number, inSentEvents: boolean): boolean => {
  const index = (runtime.ir.everyCounters ?? []).findIndex((counter) => counter.stateId === stateId && counter.ticks === ticks);
  return (inSentEvents || runtime.currentEvent === null) && index >= 0 && runtime.everyPhases[index] === ticks;
};

/** The flat position of an element; each index is evaluated, truncated and checked in the order written. */
const elementPosition = (
  runtime: SemanticRuntime,
  name: string,
  indices: readonly ExpressionNode[],
  stateId?: string,
): number => {
  const { dimensions, name: title } = runtime.ir.variables[name];
  return indices.reduce((position, node, at) => {
    const value = Number(evaluateExpression(runtime, node, stateId));
    const index = Math.trunc(value);
    if (!(index >= 0 && index < dimensions![at])) {
      throw new IndexFaultError(`index ${value} of '${title}' is outside 0 .. ${dimensions![at] - 1}`);
    }
    return position * dimensions![at] + index;
  }, 0);
};

/** Also used by the unit-test planner to evaluate the conditions of a guard. */
export const evaluateExpression = (
  runtime: SemanticRuntime,
  expression: ExpressionNode,
  stateId?: string,
): number | boolean => {
  if (expression.kind === 'literal') return expression.value;
  if (runtime.work !== undefined) runtime.work.spent += OPERATION_WORK;
  if (usesFixedPoint(runtime.ir) && (expression.kind === 'binary' || expression.kind === 'unary' || expression.kind === 'call')) {
    const inIntegers = evaluateInIntegers(runtime, expression, stateId);
    if (inIntegers !== undefined) return inIntegers;
  }
  if (expression.kind === 'variable') {
    if (!Object.prototype.hasOwnProperty.call(runtime.data, expression.name)) {
      throw new Error(`variable '${expression.name}' is not present in runtime data`);
    }
    return runtime.data[expression.name];
  }
  if (expression.kind === 'element') {
    const at = elementPosition(runtime, expression.name, expression.indices, stateId);
    const value = (runtime.data[expression.name] as unknown as number[])[at];
    return runtime.ir.variables[expression.name].type === 'bool' ? Boolean(value) : value;
  }
  if (expression.kind === 'unary') {
    const operand = evaluateExpression(runtime, expression.operand, stateId);
    if (expression.operator === '!') return !operand;
    if (expression.operator === '+') return +operand;
    return -Number(operand);
  }

  if (expression.kind === 'call') {
    return applyFunction(
      expression.functionName,
      expressionChildren(expression).map((argument) => Number(evaluateExpression(runtime, argument, stateId))),
    );
  }

  if (expression.kind === 'temporal') return evaluateTemporal(runtime, expression, stateId);

  if (expression.kind === 'userCall') {
    const item = runtime.ir.functions![expression.name];
    return callFunction(runtime, expression.name, expression.args.map((argument, at) => (usesFixedPoint(runtime.ir)
      // Coerced to the input as a store coerces: the fraction is rounded from the exact value.
      ? fixedStored(runtime, expression.name, item.variables[item.inputs[at]], argument, stateId)
      : evaluateExpression(runtime, argument, stateId))));
  }

  if (expression.kind === 'stateActive') {
    return runtime.stateActive[runtime.ir.states[expression.stateId].activityIndex];
  }

  if (expression.kind === 'changed') {
    const previous = runtime.watchedPrevious[expression.name];
    const current = runtime.watchedCurrent[expression.name];
    if (previous === current) return false;
    const operand = expression.from ?? expression.to;
    if (operand === undefined) return true;
    const sample = Number(expression.from !== undefined ? previous : current);
    const { variables } = runtime.ir;
    if (usesFixedPoint(runtime.ir)) {
      // The same comparison as `==` of the data and the value.
      const watched = kindOf({ kind: 'variable', name: expression.name, cName: expression.cName }, variables);
      if (watched.kind === 'fixed' && ['fixed', 'bool'].includes(kindOf(operand, variables).kind)) {
        return compareExact('==', { value: exactOf(sample, watched.f), kind: watched }, typedExact(runtime, operand, stateId));
      }
    }
    return sample === Number(evaluateExpression(runtime, operand, stateId));
  }

  if (expression.kind === 'binary') {
    if (expression.operator === '&&') {
      return Boolean(evaluateExpression(runtime, expression.left, stateId))
        && Boolean(evaluateExpression(runtime, expression.right, stateId));
    }
    if (expression.operator === '||') {
      return Boolean(evaluateExpression(runtime, expression.left, stateId))
        || Boolean(evaluateExpression(runtime, expression.right, stateId));
    }

    const left = evaluateExpression(runtime, expression.left, stateId);
    const right = evaluateExpression(runtime, expression.right, stateId);
    switch (expression.operator) {
      case '==': return left === right;
      case '!=': return left !== right;
      case '<': return left < right;
      case '<=': return left <= right;
      case '>': return left > right;
      case '>=': return left >= right;
      case '+': return Number(left) + Number(right);
      case '-': return Number(left) - Number(right);
      case '*': return Number(left) * Number(right);
      case '/':
      case '%':
        return divideValues(expression.operator, Number(left), Number(right), expression.integerDivision);
    }
  }

  throw new Error(`unhandled expression kind '${(expression as ExpressionNode).kind}'`);
};

const COMPARISON_OPERATORS: ReadonlySet<string> = new Set(['<', '<=', '>', '>=', '==', '!=']);

/**
 * Charts with fixed-point data: an operation or comparison of integers and fixed-point values is computed in the types of
 * Stateflow's fixed point, as the generated C computes it. Undefined: the node is not one of them (an operand is a double, or it is boolean).
 */
const evaluateInIntegers = (
  runtime: SemanticRuntime, node: ExpressionNode, stateId: string | undefined,
): number | boolean | undefined => {
  const { variables } = runtime.ir;
  if (node.kind === 'binary' && COMPARISON_OPERATORS.has(node.operator)) {
    const exact = [node.left, node.right].every((side) => ['fixed', 'bool'].includes(kindOf(side, variables).kind));
    return exact ? compareExact(node.operator, typedExact(runtime, node.left, stateId),
      typedExact(runtime, node.right, stateId)) : undefined;
  }
  return kindOf(node, variables).kind === 'fixed' ? realOf(evaluateExact(runtime, node, stateId)) : undefined;
};

const typedExact = (runtime: SemanticRuntime, node: ExpressionNode, stateId: string | undefined): TypedExact =>
  ({ value: evaluateExact(runtime, node, stateId), kind: fixedKindOf(node, runtime.ir.variables) });

/** The stored integer and fraction of an integer, fixed-point or boolean expression. */
const evaluateExact = (runtime: SemanticRuntime, node: ExpressionNode, stateId: string | undefined): Exact => {
  if (runtime.work !== undefined) runtime.work.spent += OPERATION_WORK;
  const kind = kindOf(node, runtime.ir.variables);
  const of = (child: ExpressionNode): TypedExact => typedExact(runtime, child, stateId);
  if (kind.kind === 'fixed') {
    if (node.kind === 'literal') return { s: BigInt(node.value), f: 0 };
    if (node.kind === 'unary') {
      const { value: operand, kind: type } = of(node.operand);
      return node.operator === '-' ? { s: saturate(-operand.s, negatedSigned(type)), f: operand.f } : operand;
    }
    if (node.kind === 'binary') {
      const [a, b] = [of(node.left), of(node.right)];
      if ((node.operator === '/' || node.operator === '%') && b.value.s === 0n) {
        throw new Error(node.operator === '/' ? 'division by zero' : 'remainder by zero');
      }
      return operateExact(node.operator, a, b);
    }
    if (node.kind === 'call') {
      const [a, b] = expressionChildren(node).map(of);
      if (node.functionName !== 'abs') return operateExact(node.functionName, a, b);
      return { s: saturate(a.value.s < 0n ? -a.value.s : a.value.s, a.kind.signed, a.kind.width), f: a.value.f };
    }
  }
  const value = evaluateExpression(runtime, node, stateId);
  return exactOf(Number(value), kind.kind === 'fixed' ? kind.f : 0);
};

/** What an integer target with `fraction` bits holds after an exact value: rounded down, then saturated or a fault. */
const storeExact = (
  name: string, target: SemanticModel['variables'][string], value: Exact,
): number => {
  const fraction = fractionOf(target);
  const bounds = getTypeBounds(target.type)!;
  let stored = floorTo(value, fraction);
  const [low, high] = [BigInt(bounds.min), BigInt(bounds.max)];
  if (stored < low || stored > high) {
    if (target.overflowPolicy === 'error') {
      throw new Error(`action '${name}' overflows variable type '${target.type}'.`);
    }
    stored = stored < low ? low : high;
  }
  const result = Number(stored) / 2 ** fraction;
  if (isRangeChecked(target) && outOfRange(result, target)) {
    throw new RangeFaultError(`action '${name}' stores a value outside the range of '${target.name}'`);
  }
  return result;
};

/** The value a target holds after a store of the expression, in a chart with fixed-point data. */
const fixedStored = (
  runtime: SemanticRuntime, name: string, target: SemanticModel['variables'][string],
  node: ExpressionNode, stateId: string | undefined,
): number | boolean => {
  const kind = kindOf(node, runtime.ir.variables);
  if (target.type !== 'bool' && getTypeBounds(target.type) !== null) {
    if (kind.kind === 'fixed' || kind.kind === 'bool') return storeExact(name, target, evaluateExact(runtime, node, stateId));
  }
  return storedValue(name, target, evaluateExpression(runtime, node, stateId));
};

/**
 * A function call: inputs by value, coerced like a store; output and locals start again. The body runs on a copy of the
 * data, so a call has no side effect. A fault throws: the caller stores nothing.
 */
const callFunction = (
  runtime: SemanticRuntime,
  name: string,
  values: ReadonlyArray<number | boolean>,
): number | boolean => {
  const item = runtime.ir.functions![name];
  const ir = functionModel(runtime.ir, name);
  const data = { ...runtime.data };
  item.inputs.forEach((id, index) => {
    const value = values[index];
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new Error(`function '${name}' was called with a non-finite value`);
    }
    data[id] = coerceSemanticValue(value, item.variables[id].type, 'saturate', fractionOf(item.variables[id]));
  });
  for (const id of [item.output, ...item.locals]) data[id] = item.variables[id].initialValue;
  const context: StepContext = { runtime: { ...runtime, ir, data }, actions: [] };
  if (item.kind === 'graphical') {
    walkFlow(context, segmentsOfJunction(ir, item.start!, true), undefined);
  } else {
    runActions(context, item.conditions, name);
    const decision = item.decisions.find((entry) => entry.terms.every((term) => Boolean(data[term.variable]) === term.value));
    runActions(context, decision?.actions ?? [], name);
  }
  return data[item.output];
};

export const coerceSemanticValue = (
  value: number | boolean,
  type: VariableType,
  policy: 'saturate' | 'error' = 'saturate',
  fraction = 0,
): number | boolean => {
  // A double in fixed point is truncated toward zero at the target's fraction, as a double in an integer is.
  const scale = type === 'bool' ? 1 : 2 ** fraction;
  const result = coerceTypedValue(scale === 1 ? value : Number(value) * scale, type, policy);
  if (result.error !== undefined) throw new Error(result.error);
  return scale === 1 ? result.value : Number(result.value) / scale;
};

/** What the target holds after a store of `value`; throws when nothing may be stored. */
const storedValue = (
  name: string,
  target: SemanticModel['variables'][string],
  value: number | boolean,
): number | boolean => {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`action '${name}' produced a non-finite value`);
  }
  const stored = coerceSemanticValue(value, target.type, target.overflowPolicy, fractionOf(target));
  // The target keeps its value and nothing later runs.
  if (isRangeChecked(target) && outOfRange(Number(stored), target)) {
    throw new RangeFaultError(`action '${name}' stores a value outside the range of '${target.name}'`);
  }
  return stored;
};

/** One element, or the whole array (a copy, or one value for all). All of it is stored, or nothing. */
const storeInArray = (
  runtime: SemanticRuntime,
  action: AssignNode,
  target: SemanticModel['variables'][string],
  stateId?: string,
): void => {
  const held = runtime.data[action.target] as unknown as number[];
  const store = (node: ExpressionNode): number | boolean => (usesFixedPoint(runtime.ir)
    ? fixedStored(runtime, action.target, target, node, stateId)
    : storedValue(action.target, target, evaluateExpression(runtime, node, stateId)));
  // Never in place: traces and snapshots may hold the list.
  let next: number[];
  if (action.indices !== undefined) {
    const at = elementPosition(runtime, action.target, action.indices, stateId);
    const value = store(action.value);
    next = [...held];
    next[at] = Number(value);
  } else if (action.value.kind === 'variable' && runtime.ir.variables[action.value.name]?.dimensions !== undefined) {
    const source = runtime.ir.variables[action.value.name];
    // Integer elements are rounded down to the target's fraction; a double element is truncated, as a double value is.
    const exact = usesFixedPoint(runtime.ir) && getTypeBounds(source.type) !== null
      && target.type !== 'bool' && getTypeBounds(target.type) !== null;
    next = (runtime.data[action.value.name] as unknown as number[]).map((value) => Number(exact
      ? storeExact(action.target, target, exactOf(value, fractionOf(source)))
      : storedValue(action.target, target, value)));
  } else {
    const value = Number(store(action.value));
    next = held.map(() => value);
  }
  runtime.data[action.target] = next as unknown as number;
};

const runActions = (
  context: StepContext,
  actions: readonly ActionNode[],
  traceLabel: string,
  stateId?: string,
): void => {
  if (actions.length === 0) return;
  for (const action of actions) {
    if (action.kind === 'send') {
      deliverSend(context, action);
      continue;
    }
    const target = context.runtime.ir.variables[action.target];
    if (target === undefined) {
      throw new Error(`action target '${action.target}' is absent from semantic IR`);
    }
    if (target.dimensions !== undefined) {
      storeInArray(context.runtime, action, target, stateId);
      continue;
    }
    context.runtime.data[action.target] = usesFixedPoint(context.runtime.ir)
      ? fixedStored(context.runtime, action.target, target, action.value, stateId)
      : storedValue(action.target, target, evaluateExpression(context.runtime, action.value, stateId));
  }
  context.actions.push(traceLabel);
  context.runtime.afterAction?.();
};

/**
 * The receiver handles the event as an event wake-up handles that state; then the event (or tick) of the sender is back.
 * An inactive receiver gets nothing. A fault in it is thrown through the sender.
 */
const deliverSend = (context: StepContext, send: SendNode): void => {
  const { runtime } = context;
  if (!runtime.stateActive[runtime.ir.states[send.stateId].activityIndex]) return;
  const event = runtime.currentEvent;
  const latched = runtime.error;
  // As in C: an error of the step ends it; the fault reaction runs with the error set aside.
  if (latched !== null && runtime.faultReaction !== true) return;
  runtime.error = null;
  runtime.currentEvent = sentEventEnum(send);
  try {
    executeState(context, send.stateId);
  } finally {
    runtime.currentEvent = event;
    if (latched !== null) runtime.error = latched;
  }
};

const restoreDataDefaults = (runtime: SemanticRuntime): void => {
  const defaults: Record<string, number | boolean> = {};
  for (const id of variableIdsInOrder(runtime.ir.variables)) {
    const { initialElements, initialValue } = runtime.ir.variables[id];
    defaults[id] = initialElements === undefined ? initialValue : initialElements.map(Number) as unknown as number;
  }
  runtime.data = defaults;
};

const clearConfiguration = (runtime: SemanticRuntime): void => {
  runtime.activeSlots.fill(null);
  runtime.stateActive.fill(false);
  runtime.stateTimersMs.fill(0);
};

const saturatingAdd = (value: number, delta: number): number =>
  Math.min(Number.MAX_SAFE_INTEGER, value + delta);

/** The phase of every counter of the state after `ticks` ticks in it: 0 on entry, then 1..period. */
const setEveryPhases = (runtime: SemanticRuntime, stateId: string, ticks: number): void => {
  (runtime.ir.everyCounters ?? []).forEach((counter, index) => {
    if (counter.stateId === stateId) runtime.everyPhases[index] = ticks === 0 ? 0 : ((ticks - 1) % counter.ticks) + 1;
  });
};

/** A forced state timer (unit tests): the `every` counters stand where that many ticks would have put them. */
export const forceStateTimer = (runtime: SemanticRuntime, stateId: string, timerMs: number): void => {
  runtime.stateTimersMs[runtime.ir.states[stateId].activityIndex] = timerMs;
  setEveryPhases(runtime, stateId, Math.floor(timerMs / runtime.ir.tickMs));
};

/** A numeric fault of a diagram in the wake-up that enters its state. */
class XBridgesNumericError extends Error {
  constructor() { super('X-Bridges numeric fault'); }
}

const markStateEntered = (
  context: StepContext,
  stateId: string,
): void => {
  const state = context.runtime.ir.states[stateId];
  context.runtime.stateActive[state.activityIndex] = true;
  context.runtime.stateTimersMs[state.activityIndex] = 0;
  setEveryPhases(context.runtime, stateId, 0);
  if (state.activeSlot >= 0) {
    context.runtime.activeSlots[state.activeSlot] = state.id;
  }
  const xBridges = context.runtime.xBridgesByStateId[stateId];
  if (xBridges !== undefined) enterXBState(xBridges);
  runActions(
    context,
    state.entryActions,
    `entry:${stateActionLabel(state)}`,
    stateId,
  );
  // Stateflow runs a Simulink based state already in the wake-up that enters it.
  if (!state.terminal && !stepDiagram(context, state)) throw new XBridgesNumericError();
};

/** One step of the X-Bridges diagram of a state (none: nothing to do); false when a numeric fault stops the chart. */
const stepDiagram = (context: StepContext, state: SemanticState): boolean => {
  const xBridges = context.runtime.xBridgesByStateId[state.id];
  if (xBridges === undefined) return true;
  const faults = stepXBState(xBridges, context.runtime.data, context.runtime.chartTimeMs / 1000);
  if (faults.length > 0 && xBridges.ir.policy.numericFault === 'escalate') {
    context.runtime.error = {
      code: 'XBRIDGES_NUMERIC',
      message: 'X-Bridges numeric fault',
    };
    return false;
  }
  context.actions.push(xBridgesTraceAction(stateActionLabel(state)));
  context.runtime.afterAction?.();
  return true;
};

const collectActiveStateConfiguration = (
  runtime: SemanticRuntime,
  stateId: string,
  stateIds: string[],
): void => {
  const state = runtime.ir.states[stateId];
  if (!runtime.stateActive[state.activityIndex]) return;
  stateIds.push(stateId);
  for (const childLayerId of state.childLayerIds) {
    for (const childId of runtime.ir.layers[childLayerId].children) {
      collectActiveStateConfiguration(runtime, childId, stateIds);
    }
  }
};

const snapshotDescendantConfiguration = (
  runtime: SemanticRuntime,
  layerId: string,
): string[] => {
  const stateIds: string[] = [];
  for (const childId of runtime.ir.layers[layerId].children) {
    collectActiveStateConfiguration(runtime, childId, stateIds);
  }
  return stateIds;
};

const recordLayerHistory = (
  runtime: SemanticRuntime,
  layerId: string,
): void => {
  const layer = runtime.ir.layers[layerId];
  if (layer.activeSlot !== null) {
    runtime.historySlots[layer.activeSlot] =
      runtime.activeSlots[layer.activeSlot];
  }
  runtime.deepHistory[layerId] =
    snapshotDescendantConfiguration(runtime, layerId);
};

function exitLayerConfiguration(
  context: StepContext,
  layerId: string,
): void {
  const { runtime } = context;
  const layer = runtime.ir.layers[layerId];
  recordLayerHistory(runtime, layerId);
  if (layer.decomposition === 'OR') {
    const childId = layer.activeSlot === null
      ? null
      : runtime.activeSlots[layer.activeSlot];
    if (childId !== null) exitState(context, childId, false);
    return;
  }
  for (const childId of [...layer.children].reverse()) {
    exitState(context, childId, false);
  }
}

const exitState = (
  context: StepContext,
  stateId: string,
  recordContainingLayer = true,
): void => {
  const { runtime } = context;
  const state = runtime.ir.states[stateId];
  if (!state || !runtime.stateActive[state.activityIndex]) return;
  if (recordContainingLayer) recordLayerHistory(runtime, state.layerId);

  for (const childLayerId of [...state.childLayerIds].reverse()) {
    exitLayerConfiguration(context, childLayerId);
  }

  runActions(
    context,
    state.exitActions,
    `exit:${stateActionLabel(state)}`,
    stateId,
  );
  runtime.stateActive[state.activityIndex] = false;
  runtime.stateTimersMs[state.activityIndex] = 0;
  if (
    state.activeSlot >= 0
    && runtime.activeSlots[state.activeSlot] === state.id
  ) {
    runtime.activeSlots[state.activeSlot] = null;
  }
};

const transitionIsEnabled = (
  context: StepContext,
  transition: SemanticTransition,
  timerStateId: string,
): boolean => {
  const guard = (): boolean => Boolean(evaluateExpression(context.runtime, transition.guard, timerStateId));
  const timerState = context.runtime.ir.states[timerStateId];
  const timerMs = timerState === undefined
    ? 0
    : context.runtime.stateTimersMs[timerState.activityIndex];
  if (
    transition.eventEnum !== undefined
    && transition.eventEnum !== context.runtime.currentEvent
  ) return false;
  if (
    transition.changeIndex !== undefined
    && context.runtime.changeEdge[transition.changeIndex] !== true
  ) return false;
  if (transition.onTickOnly === true && context.runtime.currentEvent !== null) return false;
  const threshold = transition.temporalThresholdMs;
  const temporal = threshold !== null
    && (transition.temporalComparison === 'eq' ? timerMs === threshold
      : transition.temporalComparison === 'lt' ? timerMs < threshold
        : transition.temporalComparison === 'every' ? everyElapsed(context.runtime, timerStateId, threshold / context.runtime.ir.tickMs,
          context.runtime.ir.everyInSentEvents === true && transition.triggerMode === 'or')
          : timerMs >= threshold);
  switch (transition.triggerMode) {
    case 'condition': return guard();
    case 'after': return temporal;
    case 'and': return guard() && temporal;
    case 'or': return guard() || temporal;
  }
};

const routeIsEnabled = (
  context: StepContext,
  route: SemanticTransitionRoute,
  timerStateId: string,
): boolean => route.transitionIds.every((transitionId) =>
  transitionIsEnabled(
    context,
    context.runtime.ir.transitions[transitionId],
    timerStateId,
  ));

const sortedTransitionIds = (
  ir: SemanticModel,
  transitionIds: readonly string[],
): string[] => [...transitionIds].sort((leftId, rightId) => {
  const left = ir.transitions[leftId];
  const right = ir.transitions[rightId];
  return left.priority - right.priority || left.id.localeCompare(right.id);
});

const selectTransitionPath = (
  context: StepContext,
  stateId: string,
  phase: 'outer' | 'inner',
): SelectedTransition | null => {
  const allowedKinds = phase === 'outer'
    ? new Set<SemanticTransition['kind']>(['outer', 'external-self'])
    : new Set<SemanticTransition['kind']>(['inner', 'internal-action']);
  const transitionIds = sortedTransitionIds(
    context.runtime.ir,
    context.runtime.ir.transitionsBySource[stateId] ?? [],
  );

  for (const transitionId of transitionIds) {
    const transition = context.runtime.ir.transitions[transitionId];
    if (!allowedKinds.has(transition.kind)) continue;
    for (const route of transition.routes) {
      if (routeIsEnabled(context, route, stateId)) {
        return { transition, route };
      }
    }
  }
  return null;
};

/**
 * Path evaluation of a chart with condition actions: segments in order, a condition action at once, backtracking over
 * junctions. `timerStateId` is the source state (undefined for a default path, whose segments start at their junction).
 */
const walkFlow = (
  context: StepContext,
  roots: readonly SemanticTransition[],
  timerStateId: string | undefined,
): FlowOutcome => {
  const { ir } = context.runtime;
  const frames: Array<{ segments: readonly SemanticTransition[]; next: number }> = [{ segments: roots, next: 0 }];
  const ids: string[] = [];
  const loops = flowLoops(ir, roots, timerStateId === undefined);
  let taken = 0;
  while (frames.length > 0) {
    const frame = frames[frames.length - 1];
    const segment = frame.segments[frame.next];
    if (segment === undefined) {
      frames.pop();
      ids.pop();
      continue;
    }
    frame.next += 1;
    const timer = timerStateId ?? segment.sourceStateId;
    if (!transitionIsEnabled(context, segment, timer)) continue;
    if (loops.checked.has(segment.id) && taken >= (context.runtime.flowLimit ?? SM_FLOW_LIMIT)) {
      throw new FlowLimitError(`a junction loop ran more than ${SM_FLOW_LIMIT} segments in one evaluation`);
    }
    if (loops.counted.has(segment.id)) taken += 1;
    runActions(context, segment.conditionActions ?? [], `condition:${segment.id}`, timerStateId);
    ids.push(segment.id);
    if (completesPath(ir, segment)) return { kind: 'path', ids };
    const next = segmentsOfJunction(ir, segment.destinationStateId, timerStateId === undefined);
    if (next.length === 0) return { kind: 'stop' };
    frames.push({ segments: next, next: 0 });
  }
  return { kind: 'none' };
};

const selectFlow = (
  context: StepContext,
  stateId: string,
  phase: 'outer' | 'inner',
): { selected: SelectedTransition | null; stopped: boolean } => {
  if (!usesFlowEvaluation(context.runtime.ir)) {
    return { selected: selectTransitionPath(context, stateId, phase), stopped: false };
  }
  const { ir } = context.runtime;
  const kinds = phase === 'outer' ? ['outer', 'external-self'] : ['inner', 'internal-action'];
  const roots = (ir.transitionsBySource[stateId] ?? []).map((id) => ir.transitions[id])
    .filter((transition) => kinds.includes(transition.kind)).sort(byFlowOrder);
  const outcome = walkFlow(context, roots, stateId);
  if (outcome.kind !== 'path') return { selected: null, stopped: outcome.kind === 'stop' };
  // Exit and entry lists depend on the source and the final destination only.
  const transition = ir.transitions[outcome.ids[0]];
  const last = outcome.ids[outcome.ids.length - 1];
  const route = transition.routes.find((item) => item.transitionIds[item.transitionIds.length - 1] === last)!;
  return { selected: { transition, route: { ...route, transitionIds: outcome.ids } }, stopped: false };
};

const exitConflictingConfiguration = (
  context: StepContext,
  entryStateIds: readonly string[],
  inner: boolean,
): void => {
  // An inner transition exits the active substate of its source, also when it is the one entered again.
  if (inner && entryStateIds.length > 0) {
    const first = context.runtime.ir.states[entryStateIds[0]];
    const activeStateId = first.activeSlot < 0 ? first.id : context.runtime.activeSlots[first.activeSlot];
    if (activeStateId !== null) exitState(context, activeStateId);
  }
  for (const stateId of entryStateIds) {
    const state = context.runtime.ir.states[stateId];
    if (state.activeSlot < 0) continue;
    const activeStateId = context.runtime.activeSlots[state.activeSlot];
    if (activeStateId !== null && activeStateId !== stateId) {
      exitState(context, activeStateId);
    }
  }
};

const selectJunctionPath = (
  context: StepContext,
  junctionId: string,
  visited = new Set<string>(),
): string[] | null => {
  if (visited.has(junctionId)) return null;
  const nextVisited = new Set(visited);
  nextVisited.add(junctionId);
  const transitionIds = sortedTransitionIds(
    context.runtime.ir,
    context.runtime.ir.transitionsBySource[junctionId] ?? [],
  );
  for (const transitionId of transitionIds) {
    const transition = context.runtime.ir.transitions[transitionId];
    if (!transitionIsEnabled(context, transition, transition.sourceStateId)) {
      continue;
    }
    if (transition.destinationKind === 'state') return [transitionId];
    const destination = context.runtime.ir.junctions[
      transition.destinationStateId
    ];
    if (destination?.kind !== 'junction') continue;
    const suffix = selectJunctionPath(
      context,
      transition.destinationStateId,
      nextVisited,
    );
    if (suffix !== null) return [transitionId, ...suffix];
  }
  return null;
};

const enterLayerDefault = (
  context: StepContext,
  layerId: string,
): void => {
  const layer = context.runtime.ir.layers[layerId];
  if (layer.decomposition === 'AND') {
    for (const childId of layer.children) enterStateDeep(context, childId);
    return;
  }
  if (layer.defaultEntryId === null) return;
  if (layer.defaultEntryKind === 'state') {
    enterStateDeep(context, layer.defaultEntryId);
    return;
  }

  let transitionIds: string[] | null;
  if (usesFlowEvaluation(context.runtime.ir)) {
    const outcome = walkFlow(context, segmentsOfJunction(context.runtime.ir, layer.defaultEntryId, true), undefined);
    transitionIds = outcome.kind === 'path' ? outcome.ids : null;
  } else {
    transitionIds = selectJunctionPath(context, layer.defaultEntryId);
  }
  if (transitionIds === null || transitionIds.length === 0) {
    throw new Error(`default junction '${layer.defaultEntryId}' has no enabled path`);
  }
  for (const transitionId of transitionIds) {
    const transition = context.runtime.ir.transitions[transitionId];
    runActions(
      context,
      transition.actions,
      `transition:${transition.id}`,
    );
  }
  const finalTransition = context.runtime.ir.transitions[
    transitionIds[transitionIds.length - 1]
  ];
  enterStateDeep(context, finalTransition.destinationStateId);
};

/** Entry of a layer without a named substate: by its history junction, or by its default entry. */
const enterLayer = (context: StepContext, layerId: string): void => {
  const junction = historyOfLayer(context.runtime.ir, layerId);
  if (junction === undefined) {
    enterLayerDefault(context, layerId);
    return;
  }
  const { activeSlot } = context.runtime.ir.layers[layerId];
  restoreLayerHistory(context, layerId, junction.kind === 'deep-history',
    activeSlot === null ? null : context.runtime.historySlots[activeSlot], [...(context.runtime.deepHistory[layerId] ?? [])]);
};

const enterChildLayers = (
  context: StepContext,
  stateId: string,
  excludedLayerId: string | null = null,
): void => {
  for (const childLayerId of context.runtime.ir.states[stateId].childLayerIds) {
    if (childLayerId === excludedLayerId) continue;
    enterLayer(context, childLayerId);
  }
};

function enterStateDeep(
  context: StepContext,
  stateId: string,
): void {
  markStateEntered(context, stateId);
  enterChildLayers(context, stateId);
}

const enterStateAlongPath = (
  context: StepContext,
  stateIds: readonly string[],
  index: number,
  excludedFinalLayerId: string | null,
): void => {
  const stateId = stateIds[index];
  markStateEntered(context, stateId);
  const nextStateId = stateIds[index + 1];
  if (nextStateId === undefined) {
    enterChildLayers(context, stateId, excludedFinalLayerId);
    return;
  }

  const selectedLayerId = context.runtime.ir.states[nextStateId].layerId;
  for (const childLayerId of context.runtime.ir.states[stateId].childLayerIds) {
    if (childLayerId === selectedLayerId) {
      enterLayerAlongPath(
        context,
        childLayerId,
        stateIds,
        index + 1,
        excludedFinalLayerId,
      );
    } else {
      enterLayer(context, childLayerId);
    }
  }
};

const enterLayerAlongPath = (
  context: StepContext,
  layerId: string,
  stateIds: readonly string[],
  index: number,
  excludedFinalLayerId: string | null,
): void => {
  const layer = context.runtime.ir.layers[layerId];
  const selectedStateId = stateIds[index];
  if (layer.decomposition === 'OR') {
    enterStateAlongPath(
      context,
      stateIds,
      index,
      excludedFinalLayerId,
    );
    return;
  }

  const hasActiveSibling = layer.children.some((childId) => {
    const child = context.runtime.ir.states[childId];
    return context.runtime.stateActive[child.activityIndex];
  });
  if (hasActiveSibling) {
    enterStateAlongPath(
      context,
      stateIds,
      index,
      excludedFinalLayerId,
    );
    return;
  }

  for (const childId of layer.children) {
    if (childId === selectedStateId) {
      enterStateAlongPath(
        context,
        stateIds,
        index,
        excludedFinalLayerId,
      );
    } else {
      enterStateDeep(context, childId);
    }
  }
};

const enterStatePath = (
  context: StepContext,
  stateIds: readonly string[],
  excludedFinalLayerId: string | null = null,
): void => {
  const firstStateId = stateIds[0];
  if (firstStateId === undefined) return;
  enterLayerAlongPath(
    context,
    context.runtime.ir.states[firstStateId].layerId,
    stateIds,
    0,
    excludedFinalLayerId,
  );
};

const restoreStateFromSnapshot = (
  context: StepContext,
  stateId: string,
  snapshot: ReadonlySet<string>,
): void => {
  markStateEntered(context, stateId);
  const state = context.runtime.ir.states[stateId];
  for (const childLayerId of state.childLayerIds) {
    const childLayer = context.runtime.ir.layers[childLayerId];
    const hasSavedChild = childLayer.children.some((childId) =>
      snapshot.has(childId));
    if (!hasSavedChild) {
      enterLayer(context, childLayerId);
      continue;
    }
    if (childLayer.decomposition === 'OR') {
      const childId = childLayer.children.find((id) => snapshot.has(id));
      if (childId !== undefined) {
        restoreStateFromSnapshot(context, childId, snapshot);
      }
      continue;
    }
    for (const childId of childLayer.children) {
      if (snapshot.has(childId)) {
        restoreStateFromSnapshot(context, childId, snapshot);
      } else {
        enterStateDeep(context, childId);
      }
    }
  }
};

const restoreLayerHistory = (
  context: StepContext,
  layerId: string,
  deep: boolean,
  savedShallowStateId: string | null,
  savedDeepStateIds: readonly string[] | null,
): void => {
  const layer = context.runtime.ir.layers[layerId];
  if (deep && savedDeepStateIds !== null && savedDeepStateIds.length > 0) {
    const snapshot = new Set(savedDeepStateIds);
    if (layer.decomposition === 'OR') {
      const stateId = layer.children.find((id) => snapshot.has(id));
      if (stateId !== undefined) {
        restoreStateFromSnapshot(context, stateId, snapshot);
        return;
      }
    } else {
      for (const childId of layer.children) {
        if (snapshot.has(childId)) {
          restoreStateFromSnapshot(context, childId, snapshot);
        } else {
          enterStateDeep(context, childId);
        }
      }
      return;
    }
  }
  if (
    !deep
    && layer.decomposition === 'OR'
    && savedShallowStateId !== null
    && layer.children.includes(savedShallowStateId)
  ) {
    enterStateDeep(context, savedShallowStateId);
    return;
  }
  enterLayerDefault(context, layerId);
};

const topmostExitStateIds = (
  ir: SemanticModel,
  stateIds: readonly string[],
): string[] => {
  const exits = new Set(stateIds);
  return stateIds.filter((stateId) =>
    !ir.states[stateId].ancestorStateIds.some((ancestorId) =>
      exits.has(ancestorId)));
};

const commitTransition = (
  context: StepContext,
  selected: SelectedTransition,
): void => {
  const { transition, route } = selected;
  const historyJunction = route.destinationJunctionId === null
    ? null
    : context.runtime.ir.junctions[route.destinationJunctionId];
  const historyLayer = historyJunction === null
    ? null
    : context.runtime.ir.layers[historyJunction.layerId];
  if (transition.kind !== 'internal-action') {
    for (
      const stateId of topmostExitStateIds(
        context.runtime.ir,
        route.exitStateIds,
      )
    ) {
      exitState(context, stateId);
    }
    exitConflictingConfiguration(context, route.entryStateIds, transition.kind === 'inner');
    // A history route that stays inside the history owner leaves its active child first, which records it.
    if (
      route.destinationKind === 'history'
      && historyLayer !== null
      && route.entryStateIds.length === 0
      && historyLayer.parentStateId !== null
      && historyLayer.children.some((childId) =>
        context.runtime.stateActive[context.runtime.ir.states[childId].activityIndex])
    ) {
      exitLayerConfiguration(context, historyLayer.id);
    }
    // To the containing state: its parallel substates that are still active leave before the default entry.
    if (route.destinationKind === 'state' && route.entryStateIds.length === 0 && route.destinationStateId !== null) {
      for (const layerId of [...context.runtime.ir.states[route.destinationStateId].childLayerIds].reverse()) {
        if (context.runtime.ir.layers[layerId].children.some((childId) =>
          context.runtime.stateActive[context.runtime.ir.states[childId].activityIndex])) {
          exitLayerConfiguration(context, layerId);
        }
      }
    }
  }
  const savedShallowStateId = historyLayer?.activeSlot === null
    || historyLayer?.activeSlot === undefined
    ? null
    : context.runtime.historySlots[historyLayer.activeSlot];
  const savedDeepStateIds = historyLayer === null
    ? null
    : [...(context.runtime.deepHistory[historyLayer.id] ?? [])];
  for (const transitionId of route.transitionIds) {
    const pathTransition = context.runtime.ir.transitions[transitionId];
    runActions(
      context,
      pathTransition.actions,
      `transition:${pathTransition.id}`,
      transition.sourceStateId,
    );
  }
  if (transition.kind !== 'internal-action') {
    if (
      route.destinationKind === 'history'
      && historyJunction !== null
      && historyLayer !== null
    ) {
      enterStatePath(context, route.entryStateIds, historyLayer.id);
      restoreLayerHistory(
        context,
        historyLayer.id,
        historyJunction.kind === 'deep-history',
        savedShallowStateId,
        savedDeepStateIds,
      );
      return;
    }
    if (route.entryStateIds.length > 0) {
      enterStatePath(context, route.entryStateIds);
    } else if (route.destinationStateId !== null) {
      const destination = context.runtime.ir.states[route.destinationStateId];
      if (context.runtime.stateActive[destination.activityIndex]) {
        enterChildLayers(context, destination.id);
      }
    }
  }
};

const executeState = (
  context: StepContext,
  stateId: string,
): boolean => {
  const state = context.runtime.ir.states[stateId];
  if (context.runtime.error !== null) return false;
  if (state.terminal) return false;

  const { selected: outer, stopped } = selectFlow(context, stateId, 'outer');
  if (outer !== null) {
    commitTransition(context, outer);
    return true;
  }

  runActions(
    context,
    state.duringActions,
    `during:${stateActionLabel(state)}`,
    stateId,
  );
  for (const item of state.eventActions ?? []) {
    if (item.eventEnum !== context.runtime.currentEvent) continue;
    runActions(context, item.actions, eventActionLabel(state, item.eventEnum), stateId);
  }

  if (context.runtime.currentEvent === null && !stepDiagram(context, state)) return false;

  const inner = stopped ? null : selectFlow(context, stateId, 'inner').selected;
  let transitioned = false;
  if (inner !== null) {
    commitTransition(context, inner);
    // An internal action does not leave the state, so its substates still execute.
    if (inner.transition.kind !== 'internal-action') return true;
    transitioned = true;
  }

  for (const layerId of state.childLayerIds) {
    transitioned = executeLayer(context, layerId) || transitioned;
    if (!context.runtime.stateActive[state.activityIndex]) break;
  }
  return transitioned;
};

function executeLayer(
  context: StepContext,
  layerId: string,
): boolean {
  const layer = context.runtime.ir.layers[layerId];
  if (layer.decomposition === 'OR') {
    if (layer.activeSlot === null) return false;
    const activeStateId = context.runtime.activeSlots[layer.activeSlot];
    return activeStateId === null
      ? false
      : executeState(context, activeStateId);
  }
  let transitioned = false;
  const orderedChildIds = [...layer.children].sort((leftId, rightId) => {
    const left = context.runtime.ir.states[leftId];
    const right = context.runtime.ir.states[rightId];
    return left.priority - right.priority || left.id.localeCompare(right.id);
  });
  for (const childId of orderedChildIds) {
    const child = context.runtime.ir.states[childId];
    if (!context.runtime.stateActive[child.activityIndex]) continue;
    transitioned = executeState(context, childId) || transitioned;
    if (
      layer.parentStateId !== null
      && !context.runtime.stateActive[
        context.runtime.ir.states[layer.parentStateId].activityIndex
      ]
    ) {
      break;
    }
  }
  return transitioned;
}

const incrementActiveTimers = (
  runtime: SemanticRuntime,
  elapsedMs: number,
): void => {
  runtime.chartTimeMs += elapsedMs;
  for (const state of orderedStates(runtime.ir)) {
    if (!runtime.stateActive[state.activityIndex]) continue;
    runtime.stateTimersMs[state.activityIndex] = saturatingAdd(
      runtime.stateTimersMs[state.activityIndex],
      elapsedMs,
    );
  }
  (runtime.ir.everyCounters ?? []).forEach((counter, index) => {
    if (!runtime.stateActive[runtime.ir.states[counter.stateId].activityIndex]) return;
    runtime.everyPhases[index] = runtime.everyPhases[index] >= counter.ticks ? 1 : runtime.everyPhases[index] + 1;
  });
};

const watchedData = (runtime: SemanticRuntime): Record<string, number | boolean> =>
  Object.fromEntries((runtime.ir.watchedVariables ?? []).map((id) => [id, runtime.data[id]]));

/** Start of a wake-up: the watched values of the previous one and the present ones. */
const sampleWatched = (runtime: SemanticRuntime): void => {
  if (runtime.ir.watchedVariables === undefined) return;
  runtime.watchedPrevious = runtime.watchedCurrent;
  runtime.watchedCurrent = watchedData(runtime);
};

/** Initialisation: nothing has changed yet. */
const initializeWatched = (runtime: SemanticRuntime): void => {
  runtime.watchedCurrent = watchedData(runtime);
  runtime.watchedPrevious = runtime.watchedCurrent;
};

const errorText = (error: SemanticRuntimeError | null): string | null =>
  error === null ? null : `${error.code}: ${error.message}`;

const compareTraceIds = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const shapedTraceValue = (
  values: readonly (number | boolean)[],
  shape: { kind: 'scalar' } | { kind: 'vector'; length: number }
    | { kind: 'matrix'; rows: number; columns: number },
): XBridgesTraceValue => {
  if (shape.kind === 'scalar') return values[0] ?? 0;
  if (shape.kind === 'vector') return [...values];
  return Array.from({ length: shape.rows }, (_, row) =>
    values.slice(row * shape.columns, (row + 1) * shape.columns));
};

const createTraceFrame = (
  context: StepContext,
  elapsedMs: number,
): SemanticTraceFrame => {
  const { runtime } = context;
  if (runtime.actionsOnly === true) {
    return {
      sequence: runtime.traceSequence++, elapsedMs, activeStateIds: [], actions: [...context.actions], data: {},
      stateTimersMs: {}, history: {}, xBridges: {}, error: errorText(runtime.error), mappedOutputs: {},
      ioEffects: { safeOutputsApplied: 0, watchdogKicks: 0 },
    };
  }
  const activeStateIds = orderedStates(runtime.ir)
    .filter((state) => runtime.stateActive[state.activityIndex])
    .map((state) => state.id);
  const data: Record<string, number | boolean> = {};
  for (const id of variableIdsInOrder(runtime.ir.variables)) {
    const value = runtime.data[id];
    data[id] = Array.isArray(value) ? [...value] as unknown as number : value;
  }
  const stateTimersMs: Record<string, number> = {};
  for (const state of orderedStates(runtime.ir)) {
    stateTimersMs[state.id] = runtime.stateTimersMs[state.activityIndex];
  }
  const history: Record<string, string | null> = {};
  for (const layer of orderedLayers(runtime.ir)) {
    if (layer.activeSlot !== null) {
      history[layer.id] = runtime.historySlots[layer.activeSlot];
    }
    const deepSnapshot = runtime.deepHistory[layer.id];
    if (layer.children.length > 0 && deepSnapshot !== undefined) {
      history[`${layer.id}:deep`] = JSON.stringify(deepSnapshot);
    }
  }
  const xBridges = Object.fromEntries(
    Object.keys(runtime.xBridgesByStateId)
      .sort(compareTraceIds)
      .map((stateId) => {
        const xbRuntime = runtime.xBridgesByStateId[stateId];
        const signals = Object.fromEntries(
          Object.keys(xbRuntime.ir.signals)
            .sort(compareTraceIds)
            .map((signalId) => [
              signalId,
              shapedTraceValue(
                xbRuntime.signals[signalId],
                xbRuntime.ir.signals[signalId].shape,
              ),
            ]),
        );
        const blockState: Record<string, Record<string, XBridgesTraceValue>> = {};
        const operationIds = [...xbRuntime.ir.executionOrder]
          .sort(compareTraceIds);
        for (const operationId of operationIds) {
          const operation = xbRuntime.ir.operations[operationId];
          const slots = operation.state?.slots ?? [];
          if (slots.length === 0) continue;
          blockState[operationId] = Object.fromEntries(
            [...slots]
              .sort((left, right) => compareTraceIds(left.role, right.role))
              .map((slot) => [
                slot.role,
                shapedTraceValue(xbRuntime.stateSlots[slot.id], slot.shape),
              ]),
          );
        }
        return [stateId, {
          signals,
          blockState,
          faults: operationIds.filter((operationId) =>
            xbRuntime.operationFaults[operationId]?.active === true),
        }];
      }),
  );

  return Object.freeze({
    sequence: runtime.traceSequence++,
    elapsedMs,
    activeStateIds: Object.freeze(activeStateIds),
    actions: Object.freeze([...context.actions]),
    data: Object.freeze(data),
    stateTimersMs: Object.freeze(stateTimersMs),
    history: Object.freeze(history),
    mappedOutputs: Object.freeze({}),
    ioEffects: Object.freeze({
      safeOutputsApplied: 0,
      watchdogKicks: 0,
    }),
    xBridges: Object.freeze(xBridges),
    error: errorText(runtime.error),
  }) as SemanticTraceFrame;
};

const latchEvaluationError = (
  runtime: SemanticRuntime,
  error: unknown,
): void => {
  runtime.error = {
    code: error instanceof FlowLimitError ? 'FLOW_LIMIT'
      : error instanceof XBridgesNumericError ? 'XBRIDGES_NUMERIC'
      : error instanceof RangeFaultError ? 'RANGE'
        : error instanceof IndexFaultError ? 'INDEX' : 'RUNTIME_EVALUATION_ERROR',
    message: error instanceof Error ? error.message : String(error),
  };
};

/** A latched evaluation error is a fault: every state is exited and, in safety mode, the safe state is entered. */
const latchAndEnterFault = (context: StepContext, error: unknown): void => {
  latchEvaluationError(context.runtime, error);
  try {
    enterFaultConfiguration(context);
  } catch {
    // a second error in an exit or safe-state action keeps the first
  }
};

/** The interpreter side of the `configure` operation: exactly these states are active, all timers restart. */
export const configureRuntime = (runtime: SemanticRuntime, stateIds: readonly string[]): void => {
  runtime.activeSlots.fill(null);
  runtime.stateActive.fill(false);
  runtime.stateTimersMs.fill(0);
  runtime.everyPhases.fill(0);
  for (const id of stateIds) {
    const state = runtime.ir.states[id];
    runtime.stateActive[state.activityIndex] = true;
    const slot = runtime.ir.layers[state.layerId].activeSlot;
    if (slot !== null) runtime.activeSlots[slot] = id;
  }
};

export type StateActionSuffix = 'Entry' | 'During' | 'Exit' | `On_${number}`;

/** Runs one action function of a state by itself, as a generated test calls it. An evaluation error is thrown. */
export const runStateAction = (runtime: SemanticRuntime, stateId: string, suffix: StateActionSuffix): string[] => {
  const context: StepContext = { runtime, actions: [] };
  const state = runtime.ir.states[stateId];
  if (suffix === 'Entry') runActions(context, state.entryActions, `entry:${stateActionLabel(state)}`, stateId);
  else if (suffix === 'During') runActions(context, state.duringActions, `during:${stateActionLabel(state)}`, stateId);
  else if (suffix === 'Exit') runActions(context, state.exitActions, `exit:${stateActionLabel(state)}`, stateId);
  else {
    const item = state.eventActions![Number(suffix.slice(3)) - 1];
    runActions(context, item.actions, eventActionLabel(state, item.eventEnum), stateId);
  }
  return context.actions;
};

export const faultOnEvaluationError = (runtime: SemanticRuntime, error: unknown): void =>
  latchAndEnterFault({ runtime, actions: [] }, error);

const enterFaultConfiguration = (context: StepContext): void => {
  context.runtime.faultReaction = true;
  try {
    runFaultReaction(context);
  } finally {
    context.runtime.faultReaction = false;
  }
};

const runFaultReaction = (context: StepContext): void => {
  exitLayerConfiguration(context, context.runtime.ir.rootLayerId);
  const safeStateId = context.runtime.ir.safeStateId;
  if (context.runtime.ir.safetyMode && safeStateId !== null) {
    enterStatePath(context, [
      ...[...context.runtime.ir.states[safeStateId].ancestorStateIds].reverse(),
      safeStateId,
    ]);
  }
};

export const createRuntime = (ir: SemanticModel): SemanticRuntime => {
  const stateCount = orderedStates(ir).reduce(
    (count, state) => Math.max(count, state.activityIndex + 1),
    0,
  );
  const runtime: SemanticRuntime = {
    ir,
    data: {},
    activeSlots: Array.from({ length: ir.activeSlotCount }, () => null),
    stateActive: Array.from({ length: stateCount }, () => false),
    stateTimersMs: Array.from({ length: stateCount }, () => 0),
    chartTimeMs: 0,
    historySlots: Array.from({ length: ir.activeSlotCount }, () => null),
    deepHistory: {},
    xBridgesByStateId: Object.fromEntries(
      orderedStates(ir)
        .filter((state) => state.xBridges !== null)
        .map((state) => [state.id, createXBRuntime(state.xBridges!)]),
    ),
    error: null,
    traceSequence: 0,
    currentEvent: null,
    changePrev: (ir.changeTriggers ?? []).map(() => false),
    changeEdge: (ir.changeTriggers ?? []).map(() => false),
    everyPhases: (ir.everyCounters ?? []).map(() => 0),
    watchedPrevious: {},
    watchedCurrent: {},
  };
  restoreDataDefaults(runtime);
  return runtime;
};

const initializeChangeTriggers = (runtime: SemanticRuntime): void => {
  const triggers = runtime.ir.changeTriggers ?? [];
  runtime.changePrev = triggers.map(() => false);
  runtime.changeEdge = triggers.map(() => false);
  runtime.currentEvent = null;
  try {
    triggers.forEach((trigger, index) => {
      runtime.changePrev[index] = Boolean(evaluateExpression(runtime, trigger.expression));
    });
  } catch {
    // an evaluation error here surfaces on the first wake-up
  }
};

const sampleChangeTriggers = (runtime: SemanticRuntime): void => {
  const triggers = runtime.ir.changeTriggers ?? [];
  triggers.forEach((trigger, index) => {
    const current = Boolean(evaluateExpression(runtime, trigger.expression));
    runtime.changeEdge[index] = current && !runtime.changePrev[index];
    runtime.changePrev[index] = current;
  });
};

export const initializeRuntime = (
  runtime: SemanticRuntime,
): SemanticTraceFrame => {
  restoreDataDefaults(runtime);
  clearConfiguration(runtime);
  runtime.historySlots.fill(null);
  runtime.deepHistory = {};
  runtime.chartTimeMs = 0;
  for (const xBridges of Object.values(runtime.xBridgesByStateId)) {
    resetXBState(xBridges);
  }
  runtime.error = null;
  runtime.traceSequence = 0;
  runtime.everyPhases.fill(0);
  runtime.changeEdge.fill(false);
  initializeWatched(runtime);
  const context: StepContext = { runtime, actions: [] };
  try {
    enterLayerDefault(context, runtime.ir.rootLayerId);
  } catch (error) {
    latchAndEnterFault(context, error);
  }
  initializeWatched(runtime);
  initializeChangeTriggers(runtime);
  return createTraceFrame(context, 0);
};

export const stepRuntime = (
  runtime: SemanticRuntime,
  elapsedMs: number,
): SemanticTraceFrame => {
  const context: StepContext = { runtime, actions: [] };
  if (runtime.error !== null) return createTraceFrame(context, elapsedMs);
  const timing = normalizeLogicalTick(runtime.ir.tickMs, elapsedMs);
  if (timing.kind === 'invalid') {
    runtime.error = {
      code: 'INVALID_ELAPSED_MS',
      message: `elapsed time must be finite and non-negative; received ${elapsedMs}`,
    };
    return createTraceFrame(context, elapsedMs);
  }
  if (timing.kind === 'out-of-tolerance') {
    runtime.error = {
      code: 'TIMING',
      message: `observed ${elapsedMs} ms outside ${runtime.ir.tickMs} ms tick tolerance`,
    };
    enterFaultConfiguration(context);
    return createTraceFrame(context, elapsedMs);
  }

  quantize(runtime);
  const invalid = invalidInput(runtime);
  if (invalid !== undefined) {
    latchAndEnterFault(context, new RangeFaultError(`input '${invalid}' is outside its range`));
    return createTraceFrame(context, elapsedMs);
  }

  try {
    incrementActiveTimers(runtime, timing.logicalMs);
    sampleWatched(runtime);
    sampleChangeTriggers(runtime);
    executeLayer(context, runtime.ir.rootLayerId);
    if ((runtime.error as SemanticRuntimeError | null)?.code === 'XBRIDGES_NUMERIC') {
      enterFaultConfiguration(context);
    }
  } catch (error) {
    latchAndEnterFault(context, error);
  }
  return createTraceFrame(context, elapsedMs);
};

export const dispatchRuntime = (
  runtime: SemanticRuntime,
  enumName: string,
): SemanticTraceFrame => {
  if (!(runtime.ir.events ?? []).some((event) => event.enumName === enumName)) {
    throw new RangeError(`unknown simulation event '${enumName}'`);
  }
  const context: StepContext = { runtime, actions: [] };
  if (runtime.error !== null) return createTraceFrame(context, 0);
  quantize(runtime);
  const invalid = invalidInput(runtime);
  if (invalid !== undefined) {
    latchAndEnterFault(context, new RangeFaultError(`input '${invalid}' is outside its range`));
    return createTraceFrame(context, 0);
  }
  if (runtime.ir.everyInSentEvents === true) {
    // The tick in which a period ended is over; the next tick counts from one again, as it would have.
    runtime.ir.everyCounters!.forEach((counter, index) => {
      if (runtime.everyPhases[index] >= counter.ticks) runtime.everyPhases[index] = 0;
    });
  }
  runtime.currentEvent = enumName;
  try {
    sampleWatched(runtime);
    sampleChangeTriggers(runtime);
    executeLayer(context, runtime.ir.rootLayerId);
    if ((runtime.error as SemanticRuntimeError | null)?.code === 'XBRIDGES_NUMERIC') {
      enterFaultConfiguration(context);
    }
  } catch (error) {
    latchAndEnterFault(context, error);
  } finally {
    runtime.currentEvent = null;
  }
  return createTraceFrame(context, 0);
};

export const snapshotRuntime = (runtime: SemanticRuntime): SemanticTraceFrame =>
  createTraceFrame({ runtime, actions: [] }, 0);

export const resetRuntime = (
  runtime: SemanticRuntime,
): SemanticTraceFrame => {
  const context: StepContext = { runtime, actions: [] };
  try {
    const rootLayer = runtime.ir.layers[runtime.ir.rootLayerId];
    if (rootLayer.decomposition === 'OR' && rootLayer.activeSlot !== null) {
      const rootStateId = runtime.activeSlots[rootLayer.activeSlot];
      if (rootStateId !== null) exitState(context, rootStateId);
    } else {
      exitLayerConfiguration(context, rootLayer.id);
    }
  } catch {
    // Reset must still restore a complete default configuration.
  }

  restoreDataDefaults(runtime);
  clearConfiguration(runtime);
  runtime.historySlots.fill(null);
  runtime.deepHistory = {};
  runtime.chartTimeMs = 0;
  for (const xBridges of Object.values(runtime.xBridgesByStateId)) {
    resetXBState(xBridges);
  }
  runtime.error = null;
  runtime.changeEdge.fill(false);
  initializeWatched(runtime);
  try {
    enterLayerDefault(context, runtime.ir.rootLayerId);
  } catch (error) {
    latchAndEnterFault(context, error);
  }
  initializeWatched(runtime);
  initializeChangeTriggers(runtime);
  return createTraceFrame(context, 0);
};

export const faultRuntime = (
  runtime: SemanticRuntime,
): SemanticTraceFrame => {
  const context: StepContext = { runtime, actions: [] };
  try {
    enterFaultConfiguration(context);
  } catch (error) {
    latchEvaluationError(runtime, error);
    return createTraceFrame(context, 0);
  }
  runtime.error = {
    code: 'SAFETY_VIOLATION',
    message: 'safety violation',
  };
  return createTraceFrame(context, 0);
};
