import { expressionNodes, type ExpressionNode } from './smExpressions';
import {
  coerceSemanticValue,
  createRuntime,
  dispatchRuntime,
  forceStateTimer,
  initializeRuntime,
  stepRuntime,
  type SemanticRuntime,
} from './smInterpreter';
import { SM_FLOW_LIMIT, usesFlowEvaluation } from './smFlow';
import type { SemanticModel } from './smSemanticModel';
import type { SMTestExpectation, SMTestOperation } from './smTestManifest';
import { cloneRuntime, variablesOf } from './smTestDrivePlanner';

/**
 * Test sequences for charts with the newer operators: what they depend on is history (how long a state has been
 * active, the phase of a counter, what changed since the last wake-up), which one guard assignment does not reach.
 * The reference interpreter walks the chart, always preferring a move that shows something not seen before; the walk
 * and every expected value are deterministic.
 */

const MAX_STEPS = 400;
const MAX_IDLE_STEPS = 80;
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
  ...Object.values(ir.states).flatMap((s) => [...s.entryActions, ...s.duringActions, ...s.exitActions]).map((a) => a.value),
  ...Object.values(ir.transitions).flatMap((t) => [t.guard, ...[...t.actions, ...(t.conditionActions ?? [])].map((a) => a.value)]),
  ...(ir.changeTriggers ?? []).map((c) => c.expression),
];

/** Variables the chart reads and never writes, or decides on, with the values worth holding on each. */
const inputMoves = (ir: SemanticModel): Array<[string, Value | string]> => {
  const expressions = chartExpressions(ir);
  const written = new Set([
    ...Object.values(ir.states).flatMap((s) => [...s.entryActions, ...s.duringActions, ...s.exitActions]),
    ...Object.values(ir.transitions).flatMap((t) => [...t.actions, ...(t.conditionActions ?? [])]),
  ].map((a) => a.target));
  const decides = new Set<string>();
  for (const t of Object.values(ir.transitions)) variablesOf(t.guard, decides);
  for (const c of ir.changeTriggers ?? []) variablesOf(c.expression, decides);
  const read = new Set<string>();
  expressions.forEach((e) => variablesOf(e, read));
  const literals = [...new Set(expressions.flatMap((e) => expressionNodes(e))
    .flatMap((n) => (n.kind === 'literal' && typeof n.value === 'number' ? [n.value] : [])))].sort((a, b) => a - b);
  return [...read].filter((id) => ir.variables[id] !== undefined
    && (decides.has(id) || !written.has(id) || ir.variables[id].type === 'float' || ir.variables[id].type === 'double'))
    .sort()
    .slice(0, MAX_INPUTS)
    .flatMap((id): Array<[string, Value | string]> => {
      const variable = ir.variables[id];
      if (variable.type === 'bool') return [[id, true], [id, false]];
      // What a broken sensor writes: spelled as text so that the manifest keeps it.
      const nonFinite: Array<[string, Value | string]> = variable.type === 'float' || variable.type === 'double'
        ? [[id, 'NaN'], [id, 'Infinity'], [id, '-Infinity']] : [];
      if (!decides.has(id) && written.has(id)) return nonFinite;
      const real = variable.type === 'float' || variable.type === 'double';
      const raw = [0, 1, -1, ...(real ? [2.5, -2.5] : []), ...literals.flatMap((v) => [v, v + 1, v - 1])];
      const values = [...new Set(raw.map((v) => (real ? v : Math.round(v))))]
        .filter((v) => real || coerceSemanticValue(v, variable.type, 'saturate') === v);
      // Only a value beyond the segment limit makes a counted loop of a flow chart run into it.
      const beyondLimit = 2 * SM_FLOW_LIMIT;
      const long: Array<[string, Value]> = usesFlowEvaluation(ir) && decides.has(id)
        && (real || coerceSemanticValue(beyondLimit, variable.type, 'saturate') === beyondLimit) ? [[id, beyondLimit]] : [];
      return [...values.slice(0, MAX_VALUES).map((v): [string, Value] => [id, v]), ...long, ...nonFinite];
    });
};

/** What a configuration shows: active states, counter phases, what changed, the actions of the wake-up, value signs. */
const itemsOf = (ir: SemanticModel, rt: SemanticRuntime, actions: readonly string[]): string[] => {
  const active = Object.values(ir.states).filter((s) => rt.stateActive[s.activityIndex]).map((s) => s.id).join('|');
  const changed = Object.keys(rt.watchedCurrent).map((id) => (rt.watchedCurrent[id] === rt.watchedPrevious[id] ? 0 : 1)).join('');
  const signs = Object.keys(ir.variables).sort().map((id) => Math.sign(Number(rt.data[id]))).join('');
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
  for (const id of Object.keys(ir.variables).sort()) {
    const value = rt.data[id];
    if (inputs.has(id)) continue;
    if (typeof value === 'boolean') expectations.push({ kind: 'variable', variableId: id, value });
    else if (Number.isFinite(value)) expectations.push({ kind: 'number', variableId: id, value });
  }
  return expectations.map((expectation) => ({ kind: 'expect', expectation }));
};

export const walkOperators = (ir: SemanticModel): OperatorWalk => {
  const step: SMTestOperation = { kind: 'step', deltaMs: ir.tickMs };
  const moves: SMTestOperation[][] = [
    [step],
    ...inputMoves(ir).map(([variableId, value]): SMTestOperation[] => [{ kind: 'set-variable', variableId, value }, step]),
    ...(ir.events ?? []).map((e): SMTestOperation[] => [{ kind: 'dispatch-event', eventEnum: e.enumName }]),
  ];
  const apply = (rt: SemanticRuntime, move: readonly SMTestOperation[]): string[] => {
    let actions: string[] = [];
    for (const op of move) {
      if (op.kind === 'set-variable') rt.data[op.variableId] = variableValue(op.value);
      else if (op.kind === 'step') actions = stepRuntime(rt, ir.tickMs).actions;
      else if (op.kind === 'dispatch-event') actions = dispatchRuntime(rt, op.eventEnum).actions;
    }
    return actions;
  };
  let runtime = createRuntime(ir);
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
  let kept = operations.length;
  let idle = 0;
  for (let count = 0; count < MAX_STEPS && idle < MAX_IDLE_STEPS; count += 1) {
    const trials = moves.flatMap((move) => {
      const rt = cloneRuntime(runtime);
      let actions: string[];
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
          faultCodes.push(rt.error.code === 'FLOW_LIMIT' ? 'SM_ERR_FLOW_LIMIT' : 'SM_ERR_ARITHMETIC');
        }
        return [];
      }
      const items = itemsOf(ir, rt, actions);
      return [{ move, rt, items, gain: items.filter((item) => !seen.has(item)).length }];
    });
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
