import { fractionOf } from './smFixedPoint';
import { getTypeBounds } from './smTypedValue';
import { allStateActions } from './smStateActions';
import { usesDataFeatures, isCalibration, isCheckedInput, isRangeChecked, outOfRange } from './smData';
import {
  actionExpressions, checkedReferences, dataReferences, indexReferences, readData, referencesOf, referenceVariable, targetReferences,
  usesArrays, writeData,
} from './smArrays';
import { expressionNodes, type ExpressionNode } from './smExpressions';
import {
  coerceSemanticValue,
  createRuntime,
  forceStateTimer,
  initializeRuntime,
  type SemanticRuntime,
} from './smInterpreter';
import { SM_FLOW_LIMIT, usesFlowEvaluation } from './smFlow';
import type { SemanticModel } from './smSemanticModel';
import { calledFunctions, functionExpressions, functionsCanLoop } from './smFunctions';
import type { SMTestExpectation, SMTestOperation } from './smTestManifest';
import { cloneRuntime, planDispatch, planMeterOf, planRuntime, planStep } from './smPlanSimulation';
import { variablesOf } from './smTestDrivePlanner';

/**
 * Test sequences for charts with the newer operators: what they depend on is history (how long a state has been
 * active, the phase of a counter, what changed since the last wake-up), which one guard assignment does not reach.
 * The reference interpreter walks the chart, always preferring a move that shows something not seen before; the walk
 * and every expected value are deterministic.
 */

const MAX_STEPS = 400;
const MAX_IDLE_STEPS = 80;
/** Share of the work of a plan (PLAN_WORK_LIMIT). */
const WALK_SHARE = 0.2;
const MAX_INPUTS = 16;
const MAX_VALUES = 6;
const MAX_FAULT_CASES = 12;

export interface OperatorWalk {
  /** `init`, then moves, each followed by the checks of its result. */
  readonly operations: SMTestOperation[];
  /** Sequences whose last move latches a fault. */
  readonly faults: SMTestOperation[][];
  /** The error each of those sequences latches. */
  readonly faultCodes: string[];
}

type Value = number | boolean;

/** The value of a `set-variable` operation; non-finite numbers are stored as text. */
export const variableValue = (value: unknown): Value => (typeof value === 'string' ? Number(value) : value as Value);

const chartExpressions = (ir: SemanticModel): ExpressionNode[] => [
  ...Object.values(ir.states).flatMap(allStateActions).flatMap(actionExpressions),
  ...Object.values(ir.transitions).flatMap((t) => [t.guard, ...[...t.actions, ...(t.conditionActions ?? [])].flatMap(actionExpressions)]),
  ...(ir.changeTriggers ?? []).map((c) => c.expression),
  ...calledFunctions(ir).flatMap(functionExpressions),
];

/** A function hides its thresholds behind a call: more of them are tried, the largest among them. */
const MAX_FUNCTION_VALUES = 40;

/** Variables the chart reads and never writes, or decides on, with the values worth holding on each. */
const inputMoves = (ir: SemanticModel): Array<[string, Value | string]> => {
  const expressions = chartExpressions(ir);
  const written = new Set([
    ...Object.values(ir.states).flatMap(allStateActions),
    ...Object.values(ir.transitions).flatMap((t) => [...t.actions, ...(t.conditionActions ?? [])]),
  ].flatMap((a) => targetReferences(ir.variables, a)));
  const decides = new Set<string>();
  for (const t of Object.values(ir.transitions)) variablesOf(t.guard, decides);
  for (const c of ir.changeTriggers ?? []) variablesOf(c.expression, decides);
  const read = new Set<string>();
  expressions.forEach((e) => variablesOf(e, read));
  // What an index reads decides as a guard does, and the sizes of the arrays are where its values turn.
  const indices = usesArrays(ir) ? indexReferences(expressions, [
    ...Object.values(ir.states).flatMap(allStateActions),
    ...Object.values(ir.transitions).flatMap((t) => [...t.actions, ...(t.conditionActions ?? [])]),
  ]) : new Set<string>();
  indices.forEach((id) => { decides.add(id); read.add(id); });
  const extents = Object.values(ir.variables).flatMap((variable) => variable.dimensions ?? []);
  const literals = [...new Set([...expressions.flatMap((e) => expressionNodes(e))
    .flatMap((n) => (n.kind === 'literal' && typeof n.value === 'number' ? [n.value] : [])), ...extents])].sort((a, b) => a - b);
  const variableOf = (id: string) => referenceVariable(ir.variables, id)!;
  return [...read].filter((id) => referenceVariable(ir.variables, id) !== undefined && !isCalibration(variableOf(id))
    && (decides.has(id) || !written.has(id) || variableOf(id).type === 'float' || variableOf(id).type === 'double'))
    .sort()
    .slice(0, MAX_INPUTS)
    .flatMap((id): Array<[string, Value | string]> => {
      const variable = variableOf(id);
      if (variable.type === 'bool') return [[id, true], [id, false]];
      if (variable.enumType !== undefined) {
        const literals = (ir.enumTypes?.find((type) => type.name === variable.enumType)?.literals ?? []).map((item) => item.value);
        // An input can also hold a number that is no literal of its type.
        const foreign = isCheckedInput(variable) ? [Math.max(...literals) + 1] : [];
        return [...literals, ...foreign].map((value): [string, Value] => [id, value]);
      }
      // What a broken sensor writes: spelled as text so that the manifest keeps it.
      const nonFinite: Array<[string, Value | string]> = variable.type === 'float' || variable.type === 'double'
        ? [[id, 'NaN'], [id, 'Infinity'], [id, '-Infinity']] : [];
      if (!decides.has(id) && written.has(id)) return nonFinite;
      const real = variable.type === 'float' || variable.type === 'double';
      const fraction = fractionOf(variable);
      const scale = 2 ** fraction;
      const holds = (v: number): boolean => real || coerceSemanticValue(v, variable.type, 'saturate', fraction) === v;
      const raw = [0, 1, -1, ...(real ? [2.5, -2.5] : []), ...literals.flatMap((v) => [v, v + 1, v - 1]),
        // Fixed point: one step below, at and above what one step is, and both ends of the type.
        ...(fraction > 0 ? [1 / scale, -1 / scale, getTypeBounds(variable.type)!.min / scale, getTypeBounds(variable.type)!.max / scale] : [])];
      const values = [...new Set(raw.map((v) => (real ? v : Math.round(v * scale) / scale)))].filter(holds);
      // Only a value beyond the segment limit makes a counted loop of a flow chart run into it.
      const beyondLimit = 2 * SM_FLOW_LIMIT;
      const long: Array<[string, Value]> = (usesFlowEvaluation(ir) || functionsCanLoop(ir)) && decides.has(id)
        && holds(beyondLimit) ? [[id, beyondLimit]] : [];
      // A range: its ends, and for a checked input the values just outside it.
      const bounds = [variable.minimum, variable.maximum].filter((v): v is number => v !== undefined);
      const outside = isCheckedInput(variable)
        ? [variable.minimum === undefined ? undefined : variable.minimum - 1, variable.maximum === undefined ? undefined : variable.maximum + 1]
          .filter((v): v is number => v !== undefined && holds(v))
        : [];
      // Fixed point: the ends of the type are among the first, so that saturation is reached.
      const most = calledFunctions(ir).length > 0 || indices.has(id) || fraction > 0 ? MAX_FUNCTION_VALUES : MAX_VALUES;
      const held = [...new Set([...bounds, ...values.filter((v) => !outOfRange(v, variable))])].slice(0, most + bounds.length);
      return [...[...held, ...outside].map((v): [string, Value] => [id, v]), ...long, ...nonFinite];
    });
};

const boundMoves = (ir: SemanticModel): Array<[string, number]> => Object.values(ir.variables)
  .filter((variable) => isRangeChecked(variable) && variable.scope !== 'input')
  .sort((a, b) => a.id.localeCompare(b.id))
  .flatMap((variable) => [variable.minimum, variable.maximum]
    .filter((value): value is number => value !== undefined)
    .flatMap((value): Array<[string, number]> => {
      const references = referencesOf(ir.variables, variable.id);
      return [...new Set([references[0], references[references.length - 1]])].map((id) => [id, value]);
    }));

/** What a configuration shows: active states, counter phases, what changed, the actions of the wake-up, value signs. */
const itemsOf = (ir: SemanticModel, rt: SemanticRuntime, actions: readonly string[]): string[] => {
  const active = Object.values(ir.states).filter((s) => rt.stateActive[s.activityIndex]).map((s) => s.id).join('|');
  const changed = Object.keys(rt.watchedCurrent).map((id) => (rt.watchedCurrent[id] === rt.watchedPrevious[id] ? 0 : 1)).join('');
  const signs = dataReferences(ir.variables).map((id) => Math.sign(Number(readData(rt.data, id)))).join('');
  return [
    `c:${active}:${changed}`,
    `a:${active}>${actions.join()}`,
    ...rt.everyPhases.map((phase, index) => `e:${index}:${phase}:${changed}`),
    `s:${active}:${signs}`,
  ];
};

const checksOf = (ir: SemanticModel, rt: SemanticRuntime): SMTestOperation[] => {
  const inputs = new Set(ir.ioMappings.filter((m) => m.direction === 'read').map((m) => m.variableId));
  const expectations: SMTestExpectation[] = [];
  for (const s of Object.values(ir.states)) {
    expectations.push(rt.stateActive[s.activityIndex]
      ? { kind: 'active-state', layerId: s.layerId, stateId: s.id }
      : { kind: 'inactive-state', stateId: s.id });
    expectations.push({ kind: 'timer', stateId: s.id, expectedMs: rt.stateTimersMs[s.activityIndex] });
  }
  for (const id of checkedReferences(ir.variables, rt.data)) {
    const value = readData(rt.data, id);
    if (inputs.has(id)) continue;
    if (typeof value === 'boolean') expectations.push({ kind: 'variable', variableId: id, value });
    else if (Number.isFinite(value)) expectations.push({ kind: 'number', variableId: id, value });
  }
  return expectations.map((expectation) => ({ kind: 'expect', expectation }));
};

/** The SM_Error_t enumerator of a fault a chart's own values can latch. */
export const errorEnumOf = (code: string): string =>
  (code === 'FLOW_LIMIT' ? 'SM_ERR_FLOW_LIMIT' : code === 'RANGE' ? 'SM_ERR_RANGE'
    : code === 'INDEX' ? 'SM_ERR_INDEX' : 'SM_ERR_ARITHMETIC');

export const walkOperators = (ir: SemanticModel): OperatorWalk => {
  const step: SMTestOperation = { kind: 'step', deltaMs: ir.tickMs };
  const moves: SMTestOperation[][] = [
    [step],
    ...inputMoves(ir).map(([variableId, value]): SMTestOperation[] => [{ kind: 'set-variable', variableId, value }, step]),
    ...(ir.events ?? []).map((e): SMTestOperation[] => [{ kind: 'dispatch-event', eventEnum: e.enumName }]),
    // A written variable with a range starts from its ends: the next store beyond one latches.
    ...boundMoves(ir).map(([variableId, value]): SMTestOperation[] => [{ kind: 'set-variable', variableId, value }, step]),
    // Data can lead into a state nothing leaves (a supervision that trips): a restart reaches the rest of the chart.
    ...(usesDataFeatures(ir) ? [[{ kind: 'reset' }] satisfies SMTestOperation[]] : []),
  ];
  const apply = (rt: SemanticRuntime, move: readonly SMTestOperation[]): readonly string[] => {
    let actions: readonly string[] = [];
    for (const op of move) {
      if (op.kind === 'set-variable') writeData(rt.data, op.variableId, variableValue(op.value));
      else if (op.kind === 'step') actions = planStep(rt, ir.tickMs);
      else if (op.kind === 'dispatch-event') actions = planDispatch(rt, op.eventEnum);
      else if (op.kind === 'reset') {
        Object.assign(rt, planRuntime(ir));
        actions = initializeRuntime(rt).actions;
      }
    }
    return actions;
  };
  let runtime = planRuntime(ir);
  initializeRuntime(runtime);
  const path: SMTestOperation[] = [{ kind: 'init' }];
  const operations: SMTestOperation[] = [{ kind: 'init' }, ...checksOf(ir, runtime)];
  const seen = new Set<string>();
  const faults: SMTestOperation[][] = [];
  const faultCodes: string[] = [];
  const faultKeys = new Set<string>();
  // Linear congruential sequence with a fixed seed: ties and dead ends, the same on every generation.
  let seed = 1;
  const next = (bound: number): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % bound;
  };
  // A loop in a function can be bounded by what the function computes, so that no input makes it endless: the limit
  // is then lowered (test hook) to run its reaction. One case for each limit that reaches it.
  const limits = functionsCanLoop(ir) ? [0, 1] : [];
  const injectLimit = (): void => {
    for (const limit of [...limits]) {
      for (const move of moves) {
        const rt = cloneRuntime(runtime);
        rt.flowLimit = limit;
        try {
          apply(rt, move);
        } catch {
          continue;
        }
        if (rt.error?.code !== 'FLOW_LIMIT') continue;
        faults.push([...path, { kind: 'set-flow-limit', limit }, ...move]);
        faultCodes.push(errorEnumOf(rt.error.code));
        limits.splice(limits.indexOf(limit), 1);
        break;
      }
    }
  };
  // In a chart with diagrams the walk ends when its share of the work is spent; what it has shown until then is kept.
  const meter = planMeterOf(ir);
  const allowance = meter.spent + meter.limit * WALK_SHARE;
  let kept = operations.length;
  let idle = 0;
  for (let count = 0; count < MAX_STEPS && idle < MAX_IDLE_STEPS; count += 1) {
    if (meter.spent > allowance) break;
    const trials = moves.flatMap((move) => {
      const rt = cloneRuntime(runtime);
      let actions: readonly string[];
      try {
        actions = apply(rt, move);
      } catch {
        return [];
      }
      if (rt.error !== null) {
        const key = `${itemsOf(ir, runtime, [])[0]}>${actions.join()}>${rt.error.message}`;
        if (faults.length < MAX_FAULT_CASES && !faultKeys.has(key)) {
          faultKeys.add(key);
          faults.push([...path, ...move]);
          faultCodes.push(errorEnumOf(rt.error.code));
        }
        return [];
      }
      const items = itemsOf(ir, rt, actions);
      return [{ move, rt, items, gain: items.filter((item) => !seen.has(item)).length }];
    });
    injectLimit();
    if (trials.length === 0) break;
    const best = Math.max(...trials.map((trial) => trial.gain));
    // Without anything new in reach, mostly let time pass: counters and timers only move that way.
    const pool = best > 0 ? trials.filter((trial) => trial.gain === best) : trials;
    const chosen = best === 0 && next(2) === 0 ? pool[0] : pool[next(pool.length)];
    runtime = chosen.rt;
    chosen.items.forEach((item) => seen.add(item));
    path.push(...chosen.move);
    operations.push(...chosen.move, ...checksOf(ir, runtime));
    idle = best > 0 ? 0 : idle + 1;
    if (best > 0) kept = operations.length;
  }
  return { operations: operations.slice(0, kept), faults, faultCodes };
};

/** `SM_Test_SetStateTimer` leaves every counter of the state where the interpreter's forced timer puts it. */
export const counterSetterRows = (ir: SemanticModel): string[] => {
  const counters = ir.everyCounters ?? [];
  // A state that owns no counter, or else not all of them: its timer is set without touching the others.
  const others = counters.length === 0 ? [] : Object.values(ir.states)
    .filter((s) => counters.some((counter) => counter.stateId !== s.id))
    .slice(0, 2)
    .map((s) => `(void)SM_Test_SetStateTimer(&instance, ${s.enumName}, 0U);`);
  return others.concat(counters.flatMap((counter, slot) => [0, 1, counter.ticks, counter.ticks + 1].flatMap((ticks) => {
    const runtime = createRuntime(ir);
    forceStateTimer(runtime, counter.stateId, ticks * ir.tickMs);
    const node = ir.states[counter.stateId].enumName;
    return [
      `(void)SM_Test_SetStateTimer(&instance, ${node}, ${ticks * ir.tickMs}U);`,
      `ADIA_AssertU32(${runtime.everyPhases[slot]}U, instance.every_phase[${slot}U], "every counter of a forced timer", __FILE__, (unsigned long)__LINE__);`,
    ];
  })));
};
