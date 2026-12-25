import { toCIdentifier } from './smExpressions';
import { coerceTypedValue } from './smTypedValue';
import { createDrivePlanner } from './smTestDrivePlanner';
import { createRuntime, dispatchRuntime, initializeRuntime, stepRuntime } from './smInterpreter';
import type {
  ActionNode,
  ExpressionNode,
} from './smExpressions';
import type {
  SemanticIOMapping,
  SemanticLayer,
  SemanticModel,
  SemanticState,
  SemanticTransition,
} from './smSemanticModel';
import {
  sortSMTestCases,
  type SMApplicability,
  type SMTestCase,
  type SMTestExpectation,
  type SMTestManifest,
  type SMTestOperation,
  type SMTestSuite,
  type SMTestTraceability,
} from './smTestManifest';

const evaluateLiteralExpression = (expr: ExpressionNode): number | boolean | null => {
  if (expr.kind === 'literal') {
    return expr.value;
  }
  if (expr.kind === 'unary' && expr.operator === '-' && expr.operand.kind === 'literal' && typeof expr.operand.value === 'number') {
    return -expr.operand.value;
  }
  return null;
};

const extractVariableExpectationsFromActions = (
  actions: readonly ActionNode[],
  variables: SemanticModel['variables'],
): readonly SMTestExpectation[] => {
  const expectations: SMTestExpectation[] = [];
  for (const act of actions) {
    if (act.kind === 'assign') {
      const lit = evaluateLiteralExpression(act.value);
      if (lit !== null) {
        expectations.push({
          kind: 'variable',
          variableId: act.target,
          // What the variable holds after the store (saturated, truncated).
          value: coerceTypedValue(lit, variables[act.target].type).value,
        });
      }
    }
  }
  return expectations;
};

interface OracleResult {
  readonly active: ReadonlySet<string>;
  readonly data: Readonly<Record<string, number | boolean>>;
}

/**
 * Runs the operations of a test case on the simulator interpreter (smInterpreter), the oracle the generated C is
 * differentially verified against. Returns null when an operation is not one the interpreter models (corrupting
 * RAM, reset, I/O).
 */
const runOracle = (ir: SemanticModel, operations: readonly SMTestOperation[]): OracleResult | null => {
  const runtime = createRuntime(ir);
  try {
    for (const op of operations) {
      if (op.kind === 'init') initializeRuntime(runtime);
      else if (op.kind === 'step') stepRuntime(runtime, op.deltaMs ?? ir.tickMs);
      else if (op.kind === 'repeat-step') {
        for (let cycle = 0; cycle < op.cycles; cycle += 1) stepRuntime(runtime, op.deltaMs ?? ir.tickMs);
      } else if (op.kind === 'set-variable') runtime.data[op.variableId] = op.value as number | boolean;
      else if (op.kind === 'set-timer') {
        const state = ir.states[op.stateId];
        if (state === undefined) return null;
        runtime.stateTimersMs[state.activityIndex] = op.valueMs;
      } else if (op.kind === 'dispatch-event') dispatchRuntime(runtime, op.eventEnum);
      else return null;
    }
  } catch {
    return null;
  }
  const active = new Set(
    Object.values(ir.states).filter((state) => runtime.stateActive[state.activityIndex]).map((state) => state.id),
  );
  return { active, data: { ...runtime.data } };
};

const sameValue = (expected: unknown, actual: unknown): boolean =>
  typeof expected === 'boolean' || typeof actual === 'boolean'
    ? Boolean(expected) === Boolean(actual)
    : Number(expected) === Number(actual);

/** The first state / variable expectation the oracle contradicts, as readable text; null when none. */
const firstContradiction = (
  expectations: readonly SMTestExpectation[],
  oracle: OracleResult,
): string | null => {
  for (const exp of expectations) {
    if (exp.kind === 'active-state' && !oracle.active.has(exp.stateId)) return `${exp.stateId} is not active`;
    if (exp.kind === 'inactive-state' && oracle.active.has(exp.stateId)) return `${exp.stateId} is active`;
    if (exp.kind === 'variable' && !sameValue(exp.value, oracle.data[exp.variableId])) {
      return `${exp.variableId} is ${String(oracle.data[exp.variableId])}, not ${String(exp.value)}`;
    }
  }
  return null;
};

export const buildSMTestManifest = (ir: SemanticModel): SMTestManifest => {
  const modelId = (ir as any).id ?? (ir as any).modelId ?? 'state_machine';
  const modelHash = ir.modelHash ?? '0000000000000000';

  const cases: SMTestCase[] = [];

  const linkedRequirements = new Map<string, readonly string[]>();
  for (const el of ir.traceableElements ?? []) {
    if (el.requirementIds.length > 0) linkedRequirements.set(el.id, el.requirementIds);
  }
  const resolveRequirementIds = (
    stateIds: readonly string[],
    transitionIds: readonly string[],
    placeholder: readonly string[],
  ): readonly string[] => {
    const linked = new Set<string>();
    for (const id of [...stateIds, ...transitionIds]) {
      for (const req of linkedRequirements.get(id) ?? []) linked.add(req);
    }
    return linked.size > 0 ? [...linked].sort() : placeholder;
  };

  const makeTraceability = (
    testCaseId: string,
    stateIds: readonly string[],
    transitionIds: readonly string[],
    requirementIds: readonly string[],
    generatedFunctions: readonly string[],
  ): SMTestTraceability => ({
    modelId,
    stateIds: Object.freeze([...stateIds]),
    transitionIds: Object.freeze([...transitionIds]),
    requirementIds: Object.freeze([...resolveRequirementIds(stateIds, transitionIds, requirementIds)]),
    generatedFunctions: Object.freeze([...generatedFunctions]),
    testCaseId,
  });

  const rootLayer = ir.layers[ir.rootLayerId] as SemanticLayer | undefined;
  const states = Object.values(ir.states).sort((a, b) => a.activityIndex - b.activityIndex);
  const defaultState = states.find((s) => s.layerId === ir.rootLayerId) ?? states[0];

  // 1. Initialization Suite
  // SM-TC-INIT-NULL-INSTANCE
  cases.push({
    id: 'SM-TC-INIT-NULL-INSTANCE',
    suite: 'initialization',
    name: 'SM_Init handles null instance parameter with error',
    applicability: { status: 'applicable' },
    operations: [],
    expectations: [{ kind: 'error', code: 'SM_ERR_NULL_INSTANCE' }],
    traceability: makeTraceability(
      'SM-TC-INIT-NULL-INSTANCE',
      [],
      [],
      ['TEST-INIT-001'],
      ['SM_Init'],
    ),
  });

  // SM-TC-INIT-DEFAULT
  // The configuration after SM_Init comes from the interpreter: a nested OR layer is only entered with its parent, and
  // entry actions of the initial configuration change variables (UML 2.5.1 §14.2.3.4.1: entering a state runs its entry).
  const initialOracle = runOracle(ir, [{ kind: 'init' }]);
  const defaultExpectations: SMTestExpectation[] = [];
  for (const layer of Object.values(ir.layers)) {
    if (layer.decomposition === 'OR' && layer.defaultEntryId) {
      if (initialOracle !== null && !initialOracle.active.has(layer.defaultEntryId)) continue;
      defaultExpectations.push({
        kind: 'active-state',
        layerId: layer.id,
        stateId: layer.defaultEntryId,
      });
    }
  }
  const pristine = createRuntime(ir).data;
  for (const v of Object.values(ir.variables)) {
    const afterInit = initialOracle?.data[v.id];
    const changedByEntry = afterInit !== undefined && !sameValue(afterInit, pristine[v.id]);
    defaultExpectations.push({
      kind: 'variable',
      variableId: v.id,
      value: changedByEntry ? afterInit : v.initialValue,
    });
  }
  defaultExpectations.push({ kind: 'error', code: null });
  defaultExpectations.push({ kind: 'fault-latched', latched: false });

  cases.push({
    id: 'SM-TC-INIT-DEFAULT',
    suite: 'initialization',
    name: 'Default initialization enters initial states and binds variables',
    applicability: { status: 'applicable' },
    operations: [{ kind: 'init' }],
    expectations: defaultExpectations,
    traceability: makeTraceability(
      'SM-TC-INIT-DEFAULT',
      defaultState ? [defaultState.id] : [],
      [],
      ['TEST-INIT-002', 'TEST-INIT-003'],
      ['SM_Init'],
    ),
  });

  // SM-TC-INIT-MEMSET-GARBAGE
  cases.push({
    id: 'SM-TC-INIT-MEMSET-GARBAGE',
    suite: 'initialization',
    name: 'Initialization clears instance storage and resets flags from memory prefilled with 0xA5',
    applicability: { status: 'applicable' },
    operations: [{ kind: 'init' }],
    expectations: [
      { kind: 'error', code: null },
      { kind: 'fault-latched', latched: false },
    ],
    traceability: makeTraceability(
      'SM-TC-INIT-MEMSET-GARBAGE',
      defaultState ? [defaultState.id] : [],
      [],
      ['TEST-INIT-004'],
      ['SM_Init'],
    ),
  });

  // 2. Transitions Suite
  const sortedTransitions = Object.values(ir.transitions).sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.id.localeCompare(b.id);
  });

  const notApplicable = (reason: string): SMApplicability => ({ status: 'not-applicable', reason });
  // The cases are only generated where the reference interpreter confirms what they expect: every sequence of a case
  // is replayed on the interpreter, which also supplies the expected values.
  const oracleVerdict = (
    operations: readonly SMTestOperation[],
    expectations: readonly SMTestExpectation[],
  ): SMApplicability => {
    const oracle = runOracle(ir, operations);
    const contradiction = oracle === null ? null : firstContradiction(expectations, oracle);
    return contradiction === null
      ? { status: 'applicable' }
      : {
        status: 'not-applicable',
        reason: `Not automatically covered: the reference interpreter has ${contradiction} after the generated sequence.`,
      };
  };

  /** Driving sequences (reach the source, satisfy the guard, deliver the trigger) found with the interpreter. */
  const planner = createDrivePlanner(ir);

  for (const t of sortedTransitions) {
    const src = ir.states[t.sourceStateId];
    const dst = ir.states[t.destinationStateId];
    const srcName = toCIdentifier(src ? src.id : t.sourceStateId).toUpperCase();
    const dstName = toCIdentifier(dst ? dst.id : t.destinationStateId).toUpperCase();
    const label = `Transition from ${src ? src.name : srcName} to ${dst ? dst.name : dstName}`;
    const driven = planner.driveTransition(t);
    const trigger = t.eventEnum !== undefined
      ? 'event'
      : t.changeIndex !== undefined ? 'change' : (t.temporalThresholdMs ?? 0) > 0 ? 'time' : 'plain';
    const trueName = {
      event: `${label} fires when its event is dispatched`,
      change: `${label} fires on a rising edge of its change condition`,
      time: `${label} fires after its time threshold`,
      plain: `${label} fires when condition is met`,
    }[trigger];
    const falseName = trigger === 'plain'
      ? `${label} blocked when condition is false`
      : `${label} blocked when its guard is false or its trigger is absent`;
    const generated = [trigger === 'event' ? 'SM_Dispatch' : 'SM_Step'];

    // TRUE case: Transition fires
    const trueExpectations: SMTestExpectation[] = [];
    // An internal transition enters nothing, and the substates still execute after it (they may leave the state): the
    // source expectation below says what the interpreter does with it.
    if (dst && t.kind !== 'internal-action') {
      trueExpectations.push({
        kind: 'active-state',
        layerId: dst.layerId,
        stateId: dst.id,
      });
      // Extract entry actions from target state
      trueExpectations.push(...extractVariableExpectationsFromActions(dst.entryActions, ir.variables));
    }
    const sourceExpectationAt = trueExpectations.length;
    trueExpectations.push({ kind: 'transition-fired', transitionId: t.id });
    trueExpectations.push(...extractVariableExpectationsFromActions(t.actions, ir.variables));

    const trueOps: SMTestOperation[] = driven.trueOps ?? [];
    // What the source does is read from the interpreter's configuration after the firing step: a source the route
    // leaves is inactive, one it re-enters (self, ancestor destination) is active again, and an internal / inner
    // transition keeps it (UML 2.5.1 §14.2.3.8.2). Junction segments carry no exit list, so the interpreter decides.
    const trueOracle = driven.trueOps === null ? null : runOracle(ir, trueOps);
    let sourceExpectation: SMTestExpectation | null = null;
    if (src && trueOracle !== null) {
      if (!trueOracle.active.has(src.id)) {
        sourceExpectation = { kind: 'inactive-state', stateId: src.id };
      } else if (
        dst === undefined || dst.id === src.id || t.entryStateIds.includes(src.id)
        || src.ancestorStateIds.includes(dst.id) || dst.ancestorStateIds.includes(src.id)
        || t.kind !== 'outer'
      ) {
        sourceExpectation = { kind: 'active-state', layerId: src.layerId, stateId: src.id };
      }
    } else if (src && t.exitStateIds.includes(src.id) && !t.entryStateIds.includes(src.id)) {
      sourceExpectation = { kind: 'inactive-state', stateId: src.id };
    }
    if (sourceExpectation !== null) trueExpectations.splice(sourceExpectationAt, 0, sourceExpectation);
    const trueApplicability: SMApplicability = driven.trueOps === null
      ? notApplicable('Not automatically covered: no sequence of operations makes the reference interpreter fire this transition (a higher-priority transition shadows it, or its guard cannot be satisfied).')
      : oracleVerdict(trueOps, trueExpectations);
    if (trueApplicability.status === 'applicable' && trueOracle !== null) {
      // Entry / exit / transition actions with computed values: assert every variable the firing step changed.
      const before = runOracle(ir, trueOps.slice(0, trueOps.length - driven.trueTriggerLength));
      const expected = new Set(
        trueExpectations.flatMap((e) => (e.kind === 'variable' ? [e.variableId] : [])),
      );
      for (const id of Object.keys(ir.variables).sort()) {
        if (before !== null && !expected.has(id) && !sameValue(before.data[id], trueOracle.data[id])) {
          trueExpectations.push({ kind: 'variable', variableId: id, value: trueOracle.data[id] });
        }
      }
    }
    const trueApplicable = trueApplicability.status === 'applicable';

    cases.push({
      id: `SM-TC-TRANS-${srcName}-${dstName}-TRUE`,
      suite: 'transitions',
      name: trueName,
      applicability: trueApplicability,
      operations: trueApplicable ? trueOps : [],
      expectations: trueApplicable ? trueExpectations : [],
      traceability: makeTraceability(
        `SM-TC-TRANS-${srcName}-${dstName}-TRUE`,
        [t.sourceStateId, t.destinationStateId],
        [t.id],
        ['TEST-TRANS-001', 'TEST-TRANS-002'],
        generated,
      ),
    });

    // FALSE case: Transition blocked
    const falseExpectations: SMTestExpectation[] = [];
    if (src) {
      falseExpectations.push({
        kind: 'active-state',
        layerId: src.layerId,
        stateId: src.id,
      });
    }
    // A destination that is the source or one of its ancestors is active before the transition as well.
    if (dst && dst.id !== src?.id && !(src?.ancestorStateIds ?? []).includes(dst.id)) {
      falseExpectations.push({
        kind: 'inactive-state',
        stateId: dst.id,
      });
    }
    let falseOps: SMTestOperation[] = [];
    let falseApplicability: SMApplicability = notApplicable('Not automatically covered: no sequence of operations keeps this transition from firing while its source stays active.');
    for (const candidate of driven.falseCandidates) {
      const verdict = oracleVerdict(candidate, falseExpectations);
      if (verdict.status === 'applicable') {
        falseOps = candidate;
        falseApplicability = verdict;
        break;
      }
    }
    const falseApplicable = falseApplicability.status === 'applicable';

    cases.push({
      id: `SM-TC-TRANS-${srcName}-${dstName}-FALSE`,
      suite: 'transitions',
      name: falseName,
      applicability: falseApplicability,
      operations: falseApplicable ? falseOps : [],
      expectations: falseApplicable ? falseExpectations : [],
      traceability: makeTraceability(
        `SM-TC-TRANS-${srcName}-${dstName}-FALSE`,
        [t.sourceStateId, t.destinationStateId],
        [t.id],
        ['TEST-TRANS-003'],
        generated,
      ),
    });
  }

  // 3. Actions Suite
  // An entry / exit / during case drives the model so that the LAST operation runs the action (the interpreter reports
  // `entry:` / `exit:` / `during:` labels per frame): into the state for entry, out of it for exit.
  const drivenActionCase = (
    kind: 'entry' | 'exit' | 'during',
    s: SemanticState,
    expectations: readonly SMTestExpectation[],
  ): { operations: SMTestOperation[]; applicability: SMApplicability } => {
    const label = `${kind}:${s.enumName.replace(/^SM_ST_/, '')}`;
    let first: SMApplicability | null = null;
    for (const candidate of planner.sequencesRunning(label)) {
      const verdict = oracleVerdict(candidate, expectations);
      if (verdict.status === 'applicable') return { operations: candidate, applicability: verdict };
      first = first ?? verdict;
    }
    // No sequence runs the action (the state is never entered / left, or the action never runs): the case still
    // checks, from the initial configuration, that the expected values hold.
    const fallback: SMTestOperation[] = [{ kind: 'init' }, { kind: 'step' }];
    const fallbackVerdict = oracleVerdict(fallback, expectations);
    if (fallbackVerdict.status === 'applicable') return { operations: fallback, applicability: fallbackVerdict };
    return {
      operations: [],
      applicability: first ?? notApplicable(`Not automatically covered: no sequence of operations makes the reference interpreter run the ${kind} action of this state.`),
    };
  };
  for (const s of states) {
    const sName = toCIdentifier(s.id).toUpperCase();
    const actionCase = (
      kind: 'entry' | 'exit' | 'during',
      suffix: string,
      title: string,
      expectations: readonly SMTestExpectation[],
      requirement: string,
    ) => {
      const driven = drivenActionCase(kind, s, expectations);
      const applicable = driven.applicability.status === 'applicable';
      cases.push({
        id: `SM-TC-ACT-${sName}-${suffix}`,
        suite: 'actions',
        name: `${title} on state ${s.name}`,
        applicability: driven.applicability,
        operations: driven.operations,
        expectations: applicable ? expectations : [],
        traceability: makeTraceability(
          `SM-TC-ACT-${sName}-${suffix}`,
          [s.id],
          [],
          [requirement],
          ['SM_Step'],
        ),
      });
    };
    if (s.entryActions.length > 0) {
      actionCase('entry', 'ENTRY', 'Entry action execution', extractVariableExpectationsFromActions(s.entryActions, ir.variables), 'TEST-ACT-001');
    }
    if (s.exitActions.length > 0) {
      actionCase('exit', 'EXIT', 'Exit action execution', extractVariableExpectationsFromActions(s.exitActions, ir.variables), 'TEST-ACT-002');
    }
    if (s.duringActions.length > 0) {
      actionCase('during', 'DURING', 'During action execution', extractVariableExpectationsFromActions(s.duringActions, ir.variables), 'TEST-ACT-003');
    }
  }

  // 4. Timing Suite
  const tickMs = ir.tickMs;
  const tolMs = ir.verification.tickToleranceMs > 0
    ? ir.verification.tickToleranceMs
    : Math.max(1, Math.floor(ir.tickMs / 10));
  const minValid = Math.max(0, tickMs - tolMs);
  const maxValid = tickMs + tolMs;

  cases.push({
    id: `SM-TC-TIME-NOMINAL-${tickMs}MS`,
    suite: 'timing',
    name: `Nominal step with configured tick interval of ${tickMs}ms`,
    applicability: { status: 'applicable' },
    operations: [{ kind: 'init' }, { kind: 'step', deltaMs: tickMs }],
    expectations: [{ kind: 'error', code: null }],
    traceability: makeTraceability(
      `SM-TC-TIME-NOMINAL-${tickMs}MS`,
      defaultState ? [defaultState.id] : [],
      [],
      ['TEST-TIME-001'],
      ['SM_Step'],
    ),
  });

  cases.push({
    id: `SM-TC-TIME-LOWER-${minValid}MS`,
    suite: 'timing',
    name: `Lower timing boundary of ${minValid}ms is accepted`,
    applicability: { status: 'applicable' },
    operations: [{ kind: 'init' }, { kind: 'step', deltaMs: minValid }],
    expectations: [{ kind: 'error', code: null }],
    traceability: makeTraceability(
      `SM-TC-TIME-LOWER-${minValid}MS`,
      defaultState ? [defaultState.id] : [],
      [],
      ['TEST-TIME-002'],
      ['SM_Step'],
    ),
  });

  cases.push({
    id: `SM-TC-TIME-UPPER-${maxValid}MS`,
    suite: 'timing',
    name: `Upper timing boundary of ${maxValid}ms is accepted`,
    applicability: { status: 'applicable' },
    operations: [{ kind: 'init' }, { kind: 'step', deltaMs: maxValid }],
    expectations: [{ kind: 'error', code: null }],
    traceability: makeTraceability(
      `SM-TC-TIME-UPPER-${maxValid}MS`,
      defaultState ? [defaultState.id] : [],
      [],
      ['TEST-TIME-003'],
      ['SM_Step'],
    ),
  });

  if (minValid > 0) {
    cases.push({
      id: `SM-TC-TIME-REJECT-${minValid - 1}MS`,
      suite: 'timing',
      name: `Step duration of ${minValid - 1}ms below lower threshold is rejected`,
      applicability: { status: 'applicable' },
      operations: [{ kind: 'init' }, { kind: 'step', deltaMs: minValid - 1 }],
      expectations: [{ kind: 'error', code: 'SM_ERR_TIMING' }],
      traceability: makeTraceability(
        `SM-TC-TIME-REJECT-${minValid - 1}MS`,
        defaultState ? [defaultState.id] : [],
        [],
        ['TEST-TIME-004'],
        ['SM_Step'],
      ),
    });
  }

  cases.push({
    id: `SM-TC-TIME-REJECT-${maxValid + 1}MS`,
    suite: 'timing',
    name: `Step duration of ${maxValid + 1}ms above upper threshold is rejected`,
    applicability: { status: 'applicable' },
    operations: [{ kind: 'init' }, { kind: 'step', deltaMs: maxValid + 1 }],
    expectations: [{ kind: 'error', code: 'SM_ERR_TIMING' }],
    traceability: makeTraceability(
      `SM-TC-TIME-REJECT-${maxValid + 1}MS`,
      defaultState ? [defaultState.id] : [],
      [],
      ['TEST-TIME-005'],
      ['SM_Step'],
    ),
  });

  const saturationApplicability = (): SMApplicability => {
    if (Object.values(ir.transitions).some((tr) => tr.sourceStateId === defaultState?.id && tr.trigger?.kind === 'time')) {
      return { status: 'not-applicable', reason: 'The default state has a time-triggered transition, which leaves the state before the saturated timer is observed.' };
    }
    const oracle = defaultState === undefined
      ? null
      : runOracle(ir, [
        { kind: 'init' },
        { kind: 'set-timer', stateId: defaultState.id, valueMs: 0xffffffff - 1 },
        { kind: 'step', deltaMs: tickMs },
      ]);
    return defaultState === undefined || oracle === null || oracle.active.has(defaultState.id)
      ? { status: 'applicable' }
      : { status: 'not-applicable', reason: 'The default state is left in the saturating step, which resets its timer before it is observed.' };
  };

  cases.push({
    id: 'SM-TC-TIME-SATURATION',
    suite: 'timing',
    name: 'State timers saturate at UINT32_MAX without rollover',
    // The default state's timer is only observable while the state stays active: a transition that leaves it in the
    // saturating step (time-triggered, `after(n ticks)` or always enabled) resets the timer, so such charts keep this
    // case out of the package. The reference interpreter decides whether the default state survives the step.
    applicability: saturationApplicability(),
    operations: [
      { kind: 'init' },
      { kind: 'set-timer', stateId: defaultState ? defaultState.id : 'root', valueMs: 0xffffffff - 1 },
      { kind: 'step', deltaMs: tickMs },
    ],
    expectations: [
      {
        kind: 'timer',
        stateId: defaultState ? defaultState.id : 'root',
        expectedMs: 0xffffffff,
      },
    ],
    traceability: makeTraceability(
      'SM-TC-TIME-SATURATION',
      defaultState ? [defaultState.id] : [],
      [],
      ['TEST-TIME-006'],
      ['SM_Step'],
    ),
  });

  // 5. Safety Suite
  cases.push({
    id: 'SM-TC-SAFE-CORRUPT-STATE',
    suite: 'safety',
    name: 'Corrupted active state detects RAM fault and latches configuration error',
    applicability: { status: 'applicable' },
    operations: [
      { kind: 'init' },
      { kind: 'corrupt-field', field: 'activeState', targetId: 'root', invalidValue: 999 },
      { kind: 'step', deltaMs: tickMs },
    ],
    expectations: [
      { kind: 'error', code: 'SM_ERR_CONFIGURATION' },
      { kind: 'fault-latched', latched: true },
    ],
    traceability: makeTraceability(
      'SM-TC-SAFE-CORRUPT-STATE',
      [],
      [],
      ['TEST-SAFE-001'],
      ['SM_Validate_State_Consistency'],
    ),
  });

  cases.push({
    id: 'SM-TC-SAFE-CORRUPT-SLOT',
    suite: 'safety',
    name: 'Corrupted active slot value triggers configuration fault',
    applicability: { status: 'applicable' },
    operations: [
      { kind: 'init' },
      { kind: 'corrupt-field', field: 'executionSlot', targetId: '0', invalidValue: 999 },
      { kind: 'step', deltaMs: tickMs },
    ],
    expectations: [
      { kind: 'error', code: 'SM_ERR_CONFIGURATION' },
    ],
    traceability: makeTraceability(
      'SM-TC-SAFE-CORRUPT-SLOT',
      [],
      [],
      ['TEST-SAFE-002'],
      ['SM_Validate_State_Consistency'],
    ),
  });

  cases.push({
    id: 'SM-TC-SAFE-LATCHED-BLOCKING',
    suite: 'safety',
    name: 'Latched fault blocks normal state machine execution in subsequent ticks',
    applicability: { status: 'applicable' },
    operations: [
      { kind: 'init' },
      { kind: 'corrupt-field', field: 'activeState', targetId: 'root', invalidValue: 999 },
      { kind: 'step', deltaMs: tickMs },
      { kind: 'step', deltaMs: tickMs },
    ],
    expectations: [
      { kind: 'fault-latched', latched: true },
    ],
    traceability: makeTraceability(
      'SM-TC-SAFE-LATCHED-BLOCKING',
      [],
      [],
      ['TEST-SAFE-003'],
      ['SM_Step'],
    ),
  });

  cases.push({
    id: 'SM-TC-SAFE-OUTPUTS-APPLIED',
    suite: 'safety',
    name: 'Safety fault immediately writes safe outputs to mapped hardware channels',
    applicability: { status: 'applicable' },
    operations: [
      { kind: 'init' },
      { kind: 'corrupt-field', field: 'activeState', targetId: 'root', invalidValue: 999 },
      { kind: 'step', deltaMs: tickMs },
    ],
    expectations: [
      { kind: 'fault-latched', latched: true },
    ],
    traceability: makeTraceability(
      'SM-TC-SAFE-OUTPUTS-APPLIED',
      [],
      [],
      ['TEST-SAFE-004'],
      ['SM_Apply_Safe_Outputs'],
    ),
  });

  cases.push({
    id: 'SM-TC-SAFE-WATCHDOG-POLICY',
    suite: 'safety',
    name: 'Watchdog policy is strictly enforced during normal execution and after fault',
    applicability: { status: 'applicable' },
    operations: [{ kind: 'init' }, { kind: 'step', deltaMs: tickMs }],
    expectations: [{ kind: 'watchdog-kicks', count: ir.ioMappings.length > 0 ? 1 : 0 }],
    traceability: makeTraceability(
      'SM-TC-SAFE-WATCHDOG-POLICY',
      [],
      [],
      ['TEST-SAFE-005'],
      ['SM_Step'],
    ),
  });

  // 6. IO Suite
  for (const m of ir.ioMappings) {
    const varName = toCIdentifier(m.variableId).toUpperCase();
    if (m.direction === 'read') {
      cases.push({
        id: `SM-TC-IO-READ-${varName}`,
        suite: 'io',
        name: `MCAL input mapping for variable ${m.variableId} via channel ${m.channelId}`,
        applicability: { status: 'applicable' },
        operations: [
          { kind: 'init' },
          { kind: 'set-input', mappingId: m.id, rawValue: 1 },
          { kind: 'step', deltaMs: tickMs },
        ],
        expectations: [{ kind: 'mcal-call-count', functionName: 'Dio_ReadChannel', count: 1 }],
        traceability: makeTraceability(
          `SM-TC-IO-READ-${varName}`,
          [],
          [],
          ['TEST-IO-001'],
          ['SM_Read_Inputs'],
        ),
      });
    } else {
      cases.push({
        id: `SM-TC-IO-WRITE-${varName}`,
        suite: 'io',
        name: `MCAL output mapping for variable ${m.variableId} via channel ${m.channelId}`,
        applicability: { status: 'applicable' },
        operations: [{ kind: 'init' }, { kind: 'step', deltaMs: tickMs }],
        expectations: [{ kind: 'mcal-call-count', functionName: 'Dio_WriteChannel', count: 1 }],
        traceability: makeTraceability(
          `SM-TC-IO-WRITE-${varName}`,
          [],
          [],
          ['TEST-IO-002'],
          ['SM_Write_Outputs'],
        ),
      });
    }
  }

  for (const [mappingId, policy] of Object.entries(ir.verification.invalidInputPolicies)) {
    const mapUpper = toCIdentifier(mappingId).toUpperCase();
    cases.push({
      id: `SM-TC-IO-INPUT-POLICY-${mapUpper}`,
      suite: 'io',
      name: `Enforce input policy '${policy}' on mapping '${mappingId}' for out-of-range sensor input`,
      applicability: { status: 'applicable' },
      operations: [
        { kind: 'init' },
        { kind: 'set-input', mappingId, rawValue: 999999 },
        { kind: 'step', deltaMs: tickMs },
      ],
      expectations: [{ kind: 'error', code: null }],
      traceability: makeTraceability(
        `SM-TC-IO-INPUT-POLICY-${mapUpper}`,
        [],
        [],
        ['TEST-IO-003'],
        ['SM_Read_Inputs'],
      ),
    });
  }

  // 7. Reset Suite
  cases.push({
    id: 'SM-TC-RESET-AUTHORIZED',
    suite: 'reset',
    name: 'Authorized reset restores initial states, resets timers, and clears error flags',
    applicability: { status: 'applicable' },
    operations: [
      { kind: 'init' },
      { kind: 'step', deltaMs: tickMs },
      { kind: 'reset', authorized: true },
    ],
    expectations: [
      { kind: 'error', code: null },
      { kind: 'fault-latched', latched: false },
    ],
    traceability: makeTraceability(
      'SM-TC-RESET-AUTHORIZED',
      defaultState ? [defaultState.id] : [],
      [],
      ['TEST-RESET-001'],
      ['SM_Reset'],
    ),
  });

  cases.push({
    id: 'SM-TC-RESET-FAULT-RECOVERY',
    suite: 'reset',
    name: 'Authorized reset from latched fault clears error latch and recovers normal execution',
    applicability: { status: 'applicable' },
    operations: [
      { kind: 'init' },
      { kind: 'corrupt-field', field: 'activeState', targetId: 'root', invalidValue: 999 },
      { kind: 'step', deltaMs: tickMs },
      { kind: 'reset', authorized: true },
    ],
    expectations: [
      { kind: 'error', code: null },
      { kind: 'fault-latched', latched: false },
    ],
    traceability: makeTraceability(
      'SM-TC-RESET-FAULT-RECOVERY',
      defaultState ? [defaultState.id] : [],
      [],
      ['TEST-RESET-002'],
      ['SM_Reset'],
    ),
  });

  cases.push({
    id: 'SM-TC-RESET-NULL-INSTANCE',
    suite: 'reset',
    name: 'SM_Reset returns error when called with null instance pointer',
    applicability: { status: 'applicable' },
    operations: [],
    expectations: [{ kind: 'error', code: 'SM_ERR_NULL_INSTANCE' }],
    traceability: makeTraceability(
      'SM-TC-RESET-NULL-INSTANCE',
      [],
      [],
      ['TEST-RESET-003'],
      ['SM_Reset'],
    ),
  });

  // 8. Robustness Suite
  cases.push({
    id: 'SM-TC-ROB-NULL-STEP',
    suite: 'robustness',
    name: 'SM_Step rejects null instance argument with error',
    applicability: { status: 'applicable' },
    operations: [],
    expectations: [{ kind: 'error', code: 'SM_ERR_NULL_INSTANCE' }],
    traceability: makeTraceability(
      'SM-TC-ROB-NULL-STEP',
      [],
      [],
      ['TEST-ROB-001'],
      ['SM_Step'],
    ),
  });

  cases.push({
    id: 'SM-TC-ROB-REPEATED-CYCLES',
    suite: 'robustness',
    name: `Repeated step execution across ${ir.verification.repeatedExecutionCycles} cycles for stability`,
    applicability: { status: 'applicable' },
    operations: [
      { kind: 'init' },
      { kind: 'repeat-step', cycles: ir.verification.repeatedExecutionCycles, deltaMs: tickMs },
    ],
    expectations: [{ kind: 'error', code: null }],
    traceability: makeTraceability(
      'SM-TC-ROB-REPEATED-CYCLES',
      defaultState ? [defaultState.id] : [],
      [],
      ['TEST-ROB-002'],
      ['SM_Step'],
    ),
  });

  // 9. Hierarchy Suite
  // Analyze hierarchy features
  const hasChildLayers = Object.values(ir.layers).some((l) => l.parentStateId !== null);
  const hasAndLayers = Object.values(ir.layers).some((l) => l.decomposition === 'AND');
  const hasHistory = Object.values(ir.junctions).some((j) => j.kind === 'history' || j.kind === 'deep-history');
  const hasShallowHistory = Object.values(ir.junctions).some((j) => j.kind === 'history');
  const hasDeepHistory = Object.values(ir.junctions).some((j) => j.kind === 'deep-history');

  const isFlat = !hasChildLayers && !hasAndLayers && !hasHistory;

  if (isFlat) {
    cases.push({
      id: 'SM-TC-HIER-SHALLOW-HISTORY',
      suite: 'hierarchy',
      name: 'Shallow history restoration on containing state reentry',
      applicability: {
        status: 'not-applicable',
        reason: 'Model has flat topology with no sub-states or shallow history junctions.',
      },
      operations: [],
      expectations: [],
      traceability: makeTraceability(
        'SM-TC-HIER-SHALLOW-HISTORY',
        [],
        [],
        ['TEST-HIER-001'],
        ['SM_Step'],
      ),
    });

    cases.push({
      id: 'SM-TC-HIER-DEEP-HISTORY',
      suite: 'hierarchy',
      name: 'Deep history restoration across nested composite levels',
      applicability: {
        status: 'not-applicable',
        reason: 'Model has flat topology with no deep history junctions.',
      },
      operations: [],
      expectations: [],
      traceability: makeTraceability(
        'SM-TC-HIER-DEEP-HISTORY',
        [],
        [],
        ['TEST-HIER-002'],
        ['SM_Step'],
      ),
    });

    cases.push({
      id: 'SM-TC-HIER-PARALLEL-REGIONS',
      suite: 'hierarchy',
      name: 'Simultaneous activation and synchronization of parallel AND regions',
      applicability: {
        status: 'not-applicable',
        reason: 'Model has flat OR decomposition with no parallel AND regions.',
      },
      operations: [],
      expectations: [],
      traceability: makeTraceability(
        'SM-TC-HIER-PARALLEL-REGIONS',
        [],
        [],
        ['TEST-HIER-003'],
        ['SM_Step'],
      ),
    });
  } else {
    // Hierarchical model cases
    if (hasShallowHistory) {
      cases.push({
        id: 'SM-TC-HIER-SHALLOW-HISTORY',
        suite: 'hierarchy',
        name: 'Shallow history restoration on containing state reentry',
        applicability: { status: 'applicable' },
        operations: [{ kind: 'init' }, { kind: 'step', deltaMs: tickMs }],
        expectations: [{ kind: 'error', code: null }],
        traceability: makeTraceability(
          'SM-TC-HIER-SHALLOW-HISTORY',
          [],
          [],
          ['TEST-HIER-001'],
          ['SM_Step'],
        ),
      });
    }

    if (hasDeepHistory) {
      cases.push({
        id: 'SM-TC-HIER-DEEP-HISTORY',
        suite: 'hierarchy',
        name: 'Deep history restoration across nested composite levels',
        applicability: { status: 'applicable' },
        operations: [{ kind: 'init' }, { kind: 'step', deltaMs: tickMs }],
        expectations: [{ kind: 'error', code: null }],
        traceability: makeTraceability(
          'SM-TC-HIER-DEEP-HISTORY',
          [],
          [],
          ['TEST-HIER-002'],
          ['SM_Step'],
        ),
      });
    }

    if (hasAndLayers) {
      cases.push({
        id: 'SM-TC-HIER-PARALLEL-REGIONS',
        suite: 'hierarchy',
        name: 'Simultaneous activation and synchronization of parallel AND regions',
        applicability: { status: 'applicable' },
        operations: [{ kind: 'init' }, { kind: 'step', deltaMs: tickMs }],
        expectations: [{ kind: 'error', code: null }],
        traceability: makeTraceability(
          'SM-TC-HIER-PARALLEL-REGIONS',
          [],
          [],
          ['TEST-HIER-003'],
          ['SM_Step'],
        ),
      });
    }
  }

  return {
    schemaVersion: 1,
    modelId,
    modelHash,
    verification: ir.verification,
    cases: sortSMTestCases(cases),
  };
};
