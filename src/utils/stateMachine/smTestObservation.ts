import { allStateActions } from './smStateActions';
import { variableValue } from './smOperatorWalk';
/**
 * Full observation of a driven test case: after its last operation everything the reference interpreter knows is
 * compared (configuration, state timers, variables, latched fault and, in SM_TRACE_ENABLED builds, the actions of the
 * last wake-up), so that a lost action, a timer that does not restart or a lost fault reaction fails a test.
 */
import { checkedReferences, readData, referenceVariable, targetReferences, writeData } from './smArrays';
import {
  createRuntime,
  dispatchRuntime,
  initializeRuntime,
  stepRuntime,
  type SemanticRuntime,
  configureRuntime,
  forceStateTimer,
  runStateAction,
} from './smInterpreter';
import type { SemanticModel } from './smSemanticModel';
import { variablesOf } from './smTestDrivePlanner';
import type { SMTestCase, SMTestExpectation, SMTestOperation } from './smTestManifest';

/** Largest chart whose every state and variable is compared; above it, the ones the last operation concerns. */
export const ALL_STATES_LIMIT = 64;

export interface SMObserved {
  readonly runtime: SemanticRuntime;
  readonly active: ReadonlySet<string>;
  /** Configuration before the last operation. */
  readonly previous: ReadonlySet<string>;
  readonly previousData: Readonly<Record<string, number | boolean>>;
  /** Action labels of the last wake-up; null when the last operation is not a wake-up. */
  readonly actions: readonly string[] | null;
}

/**
 * Runs the operations of a test case on the simulator interpreter (smInterpreter), the oracle the generated C is
 * differentially verified against. Returns null when an operation is not one the interpreter models (corrupting
 * RAM, reset, I/O).
 */
export const replayOperations = (ir: SemanticModel, operations: readonly SMTestOperation[]): SMObserved | null => {
  // The plan asks about the same sequence several times; a replay of a big chart is not cheap.
  let byOperations = replayed.get(ir);
  if (byOperations === undefined) {
    byOperations = new WeakMap();
    replayed.set(ir, byOperations);
  }
  let observed = byOperations.get(operations);
  if (observed === undefined) {
    observed = replay(ir, operations);
    byOperations.set(operations, observed);
  }
  return observed;
};

const replayed = new WeakMap<SemanticModel, WeakMap<readonly SMTestOperation[], SMObserved | null>>();

const replay = (ir: SemanticModel, operations: readonly SMTestOperation[]): SMObserved | null => {
  const runtime = createRuntime(ir);
  const activeNow = () => new Set(
    Object.values(ir.states).filter((state) => runtime.stateActive[state.activityIndex]).map((state) => state.id),
  );
  let previous: ReadonlySet<string> = new Set();
  let previousData: Record<string, number | boolean> = {};
  let actions: readonly string[] | null = null;
  try {
    for (let index = 0; index < operations.length; index += 1) {
      const op = operations[index];
      if (index === operations.length - 1) {
        previous = activeNow();
        previousData = { ...runtime.data };
      }
      actions = null;
      if (op.kind === 'init') initializeRuntime(runtime);
      else if (op.kind === 'step') actions = stepRuntime(runtime, op.deltaMs ?? ir.tickMs).actions;
      else if (op.kind === 'repeat-step') {
        for (let cycle = 0; cycle < op.cycles; cycle += 1) actions = stepRuntime(runtime, op.deltaMs ?? ir.tickMs).actions;
      } else if (op.kind === 'set-variable') writeData(runtime.data, op.variableId, variableValue(op.value));
      else if (op.kind === 'set-flow-limit') runtime.flowLimit = op.limit;
      else if (op.kind === 'set-timer') {
        const state = ir.states[op.stateId];
        if (state === undefined) return null;
        forceStateTimer(runtime, state.id, op.valueMs);
      } else if (op.kind === 'configure') configureRuntime(runtime, op.stateIds);
      else if (op.kind === 'call-action') actions = runStateAction(runtime, op.stateId, op.suffix);
      else if (op.kind === 'dispatch-event') actions = dispatchRuntime(runtime, op.eventEnum).actions;
      else if (op.kind === 'set-history') runtime.historySlots[op.slot] = op.stateId;
      else if (op.kind === 'set-deep-history') {
        const remembered = new Set(runtime.deepHistory[op.layerId] ?? []);
        if (op.active) remembered.add(op.stateId);
        else remembered.delete(op.stateId);
        runtime.deepHistory[op.layerId] = [...remembered];
      } else return null;
    }
  } catch {
    return null;
  }
  return { runtime, active: activeNow(), previous, previousData, actions };
};

const MAX_REPLAYED_CYCLES = 20000;

export const createCaseStrengthener = (ir: SemanticModel) => {
  const states = Object.values(ir.states).sort((a, b) => a.activityIndex - b.activityIndex);
    const inputs = new Set(ir.ioMappings.filter((m) => m.direction === 'read').map((m) => m.variableId));
  const large = states.length > ALL_STATES_LIMIT;
  const blockOutputs = new Set(states.flatMap((s) => (s.xBridges?.mappings ?? [])
    .flatMap((mapping) => (mapping.direction === 'out' ? [mapping.variableId] : []))));

  return (testCase: SMTestCase): SMTestCase => {
    if (testCase.applicability.status !== 'applicable' || testCase.operations[0]?.kind !== 'init') return testCase;
    // A very long run (timer saturation) keeps its own checks: replaying it would dominate the generation time.
    const cycles = testCase.operations.reduce((n, op) => n + (op.kind === 'repeat-step' ? op.cycles : 0), 0);
    if (cycles > MAX_REPLAYED_CYCLES) return testCase;
    let operations = testCase.operations;
    const last = operations[operations.length - 1];
    // The actions of the last wake-up are traced, so a run of cycles ends in a single step.
    if (last.kind === 'repeat-step' && last.cycles > 1) {
      operations = [...operations.slice(0, -1), { ...last, cycles: last.cycles - 1 }, { kind: 'step', deltaMs: last.deltaMs }];
    }
    const expectations = testCase.expectations;
    const observed = replayOperations(ir, operations);
    if (observed === null) return testCase;
    const { runtime, active, previous } = observed;
    const faulted = runtime.error !== null;
    const has = (predicate: (e: SMTestExpectation) => boolean): boolean => expectations.some(predicate);
    const added: SMTestExpectation[] = [];
    for (const s of states) {
      if (large && active.has(s.id) === previous.has(s.id) && !testCase.traceability.stateIds.includes(s.id)) continue;
      if (!has((e) => (e.kind === 'active-state' || e.kind === 'inactive-state') && e.stateId === s.id)) {
        added.push(active.has(s.id)
          ? { kind: 'active-state', layerId: s.layerId, stateId: s.id }
          : { kind: 'inactive-state', stateId: s.id });
      }
      if (!has((e) => e.kind === 'timer' && e.stateId === s.id)) {
        added.push({ kind: 'timer', stateId: s.id, expectedMs: runtime.stateTimersMs[s.activityIndex] });
      }
    }
    if (!has((e) => e.kind === 'fault-latched')) added.push({ kind: 'fault-latched', latched: faulted });
    if (!faulted) {
      const set = new Set(operations.flatMap((op) => (op.kind === 'set-variable' ? [op.variableId] : [])));
      const forced = operations.some((op) => op.kind === 'set-timer');
      for (const variableId of checkedReferences(ir.variables, observed.previousData, runtime.data)) {
        const value = readData(runtime.data, variableId);
        // An input the test never drives holds whatever the I/O layer reads, which the interpreter does not model.
        if (inputs.has(variableId) && !set.has(variableId)) continue;
        // Forcing a state timer does not move the clock of an X-Bridges block, so its outputs are not predicted.
        if (forced && blockOutputs.has(variableId)) continue;
        if (large && !set.has(variableId) && readData(observed.previousData, variableId) === value) continue;
        if (has((e) => (e.kind === 'variable' || e.kind === 'number') && e.variableId === variableId)) continue;
        if (typeof value === 'boolean') added.push({ kind: 'variable', variableId, value });
        else if (Number.isFinite(value)) added.push({ kind: 'number', variableId, value });
      }
      if (observed.actions !== null) added.push({ kind: 'trace', labels: observed.actions });
    }
    return { ...testCase, operations, expectations: [...expectations, ...added] };
  };
};

/**
 * A wake-up with every variable the actions write (and no guard or input reads) on a value other than the result, so
 * that a lost action shows in the value without a trace sink; null when the interpreter then takes another route.
 */
export const createValuePresetter = (ir: SemanticModel) => {
  const guards = new Set<string>();
  for (const t of Object.values(ir.transitions)) variablesOf(t.guard, guards);
  for (const c of ir.changeTriggers ?? []) variablesOf(c.expression, guards);
  const inputs = new Set(ir.ioMappings.filter((m) => m.direction === 'read').map((m) => m.variableId));
  const targets = [...new Set([
    ...Object.values(ir.states).flatMap(allStateActions),
    ...Object.values(ir.transitions).flatMap((t) => [...t.actions, ...(t.conditionActions ?? [])]),
  ].flatMap((action) => targetReferences(ir.variables, action).slice(0, 16)))]
    .filter((id) => referenceVariable(ir.variables, id) !== undefined && !guards.has(id) && !inputs.has(id))
    .sort();

  return (operations: readonly SMTestOperation[]): readonly SMTestOperation[] | null => {
    const plain = replayOperations(ir, operations);
    if (plain === null || targets.length === 0) return null;
    const sets = targets.map((variableId): SMTestOperation => {
      const result = readData(plain.runtime.data, variableId);
      const value = referenceVariable(ir.variables, variableId)!.type === 'bool' ? !result : Number(result) === 1 ? 0 : 1;
      return { kind: 'set-variable', variableId, value };
    });
    const candidate = [...operations.slice(0, -1), ...sets, operations[operations.length - 1]];
    const after = replayOperations(ir, candidate);
    const same = after !== null && (after.runtime.error === null) === (plain.runtime.error === null)
      && Object.values(ir.states).every((s) => after.active.has(s.id) === plain.active.has(s.id))
      && (after.actions ?? []).join() === (plain.actions ?? []).join();
    return same ? candidate : null;
  };
};
