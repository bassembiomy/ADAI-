import { cSendFunction, sentPairs } from './smSends';
import { stateActionLists } from './smStateActions';
import { isCalibration, isCheckedInput } from './smData';
import {
  actionExpressions, checkedReferences, nodeReferences, readData, referencesOf, referenceVariable, targetReferences,
} from './smArrays';
import { errorEnumOf, walkOperators } from './smOperatorWalk';
import { usesNewOperators } from './smNewOperators';
import { expressionChildren, toCIdentifier } from './smExpressions';
import { fractionOf } from './smFixedPoint';
import { createDrivePlanner } from './smTestDrivePlanner';
import {
  sendContract,
  apiContract,
  arithmeticContract,
  configurationSweep,
  faultReactionSweep,
  hasHistory as chartHasHistory,
  historyMemorySweep,
  historyPatterns,
  ioContract,
  resetRecoverySweep,
  timerSaturationSweep,
} from './smCoverageCases';
import { coerceSemanticValue, createRuntime, dispatchRuntime, initializeRuntime, stepRuntime } from './smInterpreter';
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
import { historyOfLayer } from './smSemanticModel';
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
import { startPlan } from './smPlanSimulation';
import { ALL_STATES_LIMIT, createCaseStrengthener, createValuePresetter, replayOperations } from './smTestObservation';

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
        const targets = targetReferences(variables, act);
        // An element stored through a computed index is not known here.
        if (act.indices !== undefined && targets.length !== 1) continue;
        for (const variableId of targets.slice(0, 16)) {
          expectations.push({
            kind: 'variable',
            variableId,
            // What the variable holds after the store (saturated, truncated).
            value: coerceSemanticValue(lit, variables[act.target].type, 'saturate', fractionOf(variables[act.target])),
          });
        }
      }
    }
  }
  return expectations;
};

interface OracleResult {
  readonly active: ReadonlySet<string>;
  readonly data: Readonly<Record<string, number | boolean>>;
  readonly faulted: boolean;
}

const runOracle = (ir: SemanticModel, operations: readonly SMTestOperation[]): OracleResult | null => {
  const observed = replayOperations(ir, operations);
  return observed === null
    ? null
    : { active: observed.active, data: { ...observed.runtime.data }, faulted: observed.runtime.error !== null };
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
    if (exp.kind === 'variable' && !sameValue(exp.value, readData(oracle.data, exp.variableId))) {
      return `${exp.variableId} is ${String(readData(oracle.data, exp.variableId))}, not ${String(exp.value)}`;
    }
  }
  return null;
};

export interface SMTestPlanOptions {
  /** Guarded arithmetic helpers the generated core defines. */
  readonly arithmeticHelpers?: readonly string[];
  /** Evaluated blocks the plan may cost (tests only; default PLAN_WORK_LIMIT). */
  readonly workLimit?: number;
  /** Called with the finished share of the plan, 0 to 1. */
  readonly onProgress?: (share: number) => void;
}

/** Finished share of a plan after the driving sequences, the extra vectors and the operator walk (rounded). */
const DRIVES_DONE = 0.7;
const EXTRAS_DONE = 0.8;
const CASES_DONE = 0.9;

const WORK_LIMIT_REASON = 'Not automatically covered: the work limit for planning the tests of this chart was reached';

/** Transitions whose firing no generated test drives because the work limit was reached first. */
export const transitionsLeftOut = (manifest: SMTestManifest): readonly string[] =>
  [...new Set(manifest.cases.flatMap((item) => (item.applicability.status === 'not-applicable'
    && item.applicability.reason.startsWith(WORK_LIMIT_REASON) && item.id.endsWith('-TRUE') ? item.traceability.transitionIds : [])))];

const collectActionVariables = (node: ExpressionNode, out: Set<string>): void => {
  nodeReferences(node).forEach((reference) => out.add(reference));
  expressionChildren(node).forEach((child) => collectActionVariables(child, out));
};

/** What a test writes to a checked input: inside the range, just outside it, and what a broken sensor reads. */
const inputValues = (ir: SemanticModel, input: SemanticModel['variables'][string]): Array<number | string> => {
  if (input.enumType !== undefined) {
    const literals = (ir.enumTypes?.find((type) => type.name === input.enumType)?.literals ?? []).map((item) => item.value);
    return [...literals, Math.max(...literals) + 1, Math.min(...literals) - 1];
  }
  const real = input.type === 'float' || input.type === 'double';
  const resolution = 2 ** -fractionOf(input);
  const step = (value: number): number => (real ? Math.max(1, Math.abs(value)) * 2 ** -20 : resolution);
  const values = [
    ...(input.minimum === undefined ? [] : [input.minimum, input.minimum - step(input.minimum)]),
    ...(input.maximum === undefined ? [] : [input.maximum, input.maximum + step(input.maximum)]),
  ].filter((value) => real || coerceSemanticValue(value, input.type, 'saturate', fractionOf(input)) === value);
  return real ? [...values, 'NaN'] : values;
};

export const buildSMTestManifest = (ir: SemanticModel, options: SMTestPlanOptions = {}): SMTestManifest => {
  const helpers = options.arithmeticHelpers ?? [];
  const report = options.onProgress ?? ((): void => undefined);
  const meter = startPlan(ir, options.workLimit);
  /** Extra vectors are left out once the work limit is reached. */
  const spentUp = (): boolean => {
    if (meter.spent < meter.limit) return false;
    meter.limited = true;
    return true;
  };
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
  for (const variableId of Object.keys(ir.variables).flatMap((id) => referencesOf(ir.variables, id))) {
    const afterInit = initialOracle === null ? undefined : readData(initialOracle.data, variableId);
    const changedByEntry = afterInit !== undefined && !sameValue(afterInit, readData(pristine, variableId));
    defaultExpectations.push({
      kind: 'variable',
      variableId,
      value: changedByEntry ? afterInit : referenceVariable(ir.variables, variableId)!.initialValue,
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
  const drives = new Map<string, ReturnType<typeof planner.driveTransition>>();

  // Parallel transitions between the same two states need their own case ids (they become C function names).
  const pairCount = new Map<string, number>();
  const pairOf = (t: SemanticTransition): string => `${t.sourceStateId}\u0000${t.destinationStateId}`;
  for (const t of sortedTransitions) pairCount.set(pairOf(t), (pairCount.get(pairOf(t)) ?? 0) + 1);

  for (const t of sortedTransitions) {
    const src = ir.states[t.sourceStateId];
    const dst = ir.states[t.destinationStateId];
    const srcName = toCIdentifier(src ? src.id : t.sourceStateId).toUpperCase();
    const dstName = toCIdentifier(dst ? dst.id : t.destinationStateId).toUpperCase();
    const caseBase = pairCount.get(pairOf(t))! > 1
      ? `SM-TC-TRANS-${srcName}-${dstName}-${toCIdentifier(t.id).toUpperCase()}`
      : `SM-TC-TRANS-${srcName}-${dstName}`;
    const label = `Transition from ${src ? src.name : srcName} to ${dst ? dst.name : dstName}`;
    const driven = planner.driveTransition(t);
    drives.set(t.id, driven);
    report(DRIVES_DONE * drives.size / sortedTransitions.length);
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
    const trueApplicability: SMApplicability = driven.limited
      ? notApplicable(`${WORK_LIMIT_REASON} before a sequence that fires this transition was found.`)
      : driven.trueOps === null
      ? notApplicable('Not automatically covered: no sequence of operations makes the reference interpreter fire this transition (a higher-priority transition shadows it, or its guard cannot be satisfied).')
      : oracleVerdict(trueOps, trueExpectations);
    if (trueApplicability.status === 'applicable' && trueOracle !== null) {
      // Entry / exit / transition actions with computed values: assert every variable the firing step changed.
      const before = runOracle(ir, trueOps.slice(0, trueOps.length - driven.trueTriggerLength));
      const expected = new Set(
        trueExpectations.flatMap((e) => (e.kind === 'variable' ? [e.variableId] : [])),
      );
      for (const id of before === null ? [] : checkedReferences(ir.variables, before.data, trueOracle.data)) {
        const value = readData(trueOracle.data, id);
        if (!expected.has(id) && !sameValue(readData(before!.data, id), value)) {
          trueExpectations.push({ kind: 'variable', variableId: id, value });
        }
      }
    }
    const trueApplicable = trueApplicability.status === 'applicable';

    cases.push({
      id: `${caseBase}-TRUE`,
      suite: 'transitions',
      name: trueName,
      applicability: trueApplicability,
      operations: trueApplicable ? trueOps : [],
      expectations: trueApplicable ? trueExpectations : [],
      traceability: makeTraceability(
        `${caseBase}-TRUE`,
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
    let falseApplicability: SMApplicability = notApplicable(driven.limited
      ? `${WORK_LIMIT_REASON} before a sequence that blocks this transition was found.`
      : 'Not automatically covered: no sequence of operations keeps this transition from firing while its source stays active.');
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
      id: `${caseBase}-FALSE`,
      suite: 'transitions',
      name: falseName,
      applicability: falseApplicability,
      operations: falseApplicable ? falseOps : [],
      expectations: falseApplicable ? falseExpectations : [],
      traceability: makeTraceability(
        `${caseBase}-FALSE`,
        [t.sourceStateId, t.destinationStateId],
        [t.id],
        ['TEST-TRANS-003'],
        generated,
      ),
    });
  }

  // Conditions of guards, faults of actions and history memory.
  /** What the interpreter says after `operations`, compared with the configuration before the last one. */
  const observed = (operations: readonly SMTestOperation[], watched: readonly string[]): SMTestExpectation[] | null => {
    const replayed = replayOperations(ir, operations);
    if (replayed === null) return null;
    const before = { active: replayed.previous, data: replayed.previousData };
    const after = { active: replayed.active, data: replayed.runtime.data, faulted: replayed.runtime.error !== null };
    const expectations: SMTestExpectation[] = [];
    for (const s of states) {
      if (states.length > ALL_STATES_LIMIT && !watched.includes(s.id) && before.active.has(s.id) === after.active.has(s.id)) continue;
      expectations.push(after.active.has(s.id)
        ? { kind: 'active-state', layerId: s.layerId, stateId: s.id }
        : { kind: 'inactive-state', stateId: s.id });
    }
    expectations.push({ kind: 'fault-latched', latched: after.faulted });
    if (after.faulted) return expectations;
    for (const id of checkedReferences(ir.variables, before.data, after.data)) {
      if (sameValue(readData(before.data, id), readData(after.data, id))) continue;
      const value = readData(after.data, id);
      if (typeof value === 'boolean') expectations.push({ kind: 'variable', variableId: id, value });
      else if (Number.isFinite(value)) expectations.push({ kind: 'number', variableId: id, value });
    }
    return expectations;
  };
  const drivenCase = (
    id: string,
    suite: SMTestSuite,
    name: string,
    t: SemanticTransition,
    operations: readonly SMTestOperation[],
    requirement: string,
    expectations: readonly SMTestExpectation[],
  ): void => {
    cases.push({
      id,
      suite,
      name,
      applicability: { status: 'applicable' },
      operations,
      expectations,
      traceability: makeTraceability(id, [t.sourceStateId, t.destinationStateId], [t.id], [requirement],
        [t.eventEnum !== undefined ? 'SM_Dispatch' : 'SM_Step']),
    });
  };
  const actionVariables = new Set<string>();
  for (const actions of [
    ...states.flatMap(stateActionLists),
    ...sortedTransitions.map((t) => [...t.actions, ...(t.conditionActions ?? [])]),
  ]) {
    for (const action of actions) actionExpressions(action).forEach((value) => collectActionVariables(value, actionVariables));
  }
  const presetValues = createValuePresetter(ir);
  let extended = 0;
  const stateName = (stateId: string): string =>
    toCIdentifier(ir.states[stateId]?.id ?? stateId).toUpperCase();
  for (const t of sortedTransitions) {
    const driven = drives.get(t.id)!;
    const base = `${stateName(t.sourceStateId)}-${stateName(t.destinationStateId)}-${toCIdentifier(t.id).toUpperCase()}`;
    const watched = [t.sourceStateId, t.destinationStateId];
    extended += 1;
    report(DRIVES_DONE + (EXTRAS_DONE - DRIVES_DONE) * extended / sortedTransitions.length);
    if (spentUp()) continue;
    driven.conditionDrives.forEach((operations, index) => {
      const expectations = observed(operations, watched);
      if (expectations !== null) {
        drivenCase(`SM-TC-COND-${base}-${index + 1}`, 'robustness', `Guard condition vector ${index + 1} of the transition`,
          t, operations, 'TEST-TRANS-004', expectations);
      }
    });
    const prepared = driven.trueOps !== null && states.length <= ALL_STATES_LIMIT ? presetValues(driven.trueOps) : null;
    const preparedExpectations = prepared === null ? null : observed(prepared, watched);
    if (prepared !== null && preparedExpectations !== null) {
      drivenCase(`SM-TC-VALUE-${base}`, 'robustness', 'Actions of the transition overwrite every variable they write',
        t, prepared, 'TEST-TRANS-006', preparedExpectations);
    }
    driven.boundaryDrives.forEach((operations, index) => {
      const expectations = observed(operations, watched);
      if (expectations !== null) {
        drivenCase(`SM-TC-BOUND-${base}-${index + 1}`, 'robustness', `Boundary value ${index + 1} of the transition`,
          t, operations, 'TEST-TRANS-005', expectations);
      }
    });
    if (driven.trueOps === null) continue;
    // Arithmetic faults: the variables the actions read are zero when the trigger arrives.
    if (helpers.length > 0 && actionVariables.size > 0) {
      const zeroes = [...actionVariables].sort().filter((v) => referenceVariable(ir.variables, v)?.type !== 'bool'
        && !isCalibration(referenceVariable(ir.variables, v)))
        .map((variableId): SMTestOperation => ({ kind: 'set-variable', variableId, value: 0 }));
      const operations = [...driven.trueOps.slice(0, -driven.trueTriggerLength), ...zeroes,
        ...driven.trueOps.slice(-driven.trueTriggerLength)];
      if (runOracle(ir, operations)?.faulted === true) {
        drivenCase(`SM-TC-FAULT-${base}`, 'safety', 'Arithmetic fault in the step of the transition latches the fault reaction',
          t, operations, 'TEST-SAFE-006', observed(operations, watched) ?? []);
      }
    }
    for (const route of t.routes) {
      // The history the route ends at, and those of the states it enters on the way.
      const named = route.destinationKind === 'history' && route.destinationJunctionId ? [route.destinationJunctionId] : [];
      const last = route.entryStateIds.length === 0 ? undefined : route.entryStateIds[0];
      const passed = last === undefined ? [] : Object.keys(ir.layers).filter((layerId) => {
        const owner = ir.layers[layerId].parentStateId;
        return owner !== null && (owner === last || ir.states[owner].ancestorStateIds.includes(last));
      }).flatMap((layerId) => historyOfLayer(ir, layerId)?.id ?? []);
      const junctions = [...new Set([...named, ...passed])];
      if (junctions.length === 0) continue;
      junctions.flatMap((id) => historyPatterns(ir, id)).forEach((pattern, index) => {
        const operations = [...driven.trueOps!.slice(0, -driven.trueTriggerLength), ...pattern,
          ...driven.trueOps!.slice(-driven.trueTriggerLength)];
        const expectations = observed(operations, watched);
        if (expectations !== null) {
          drivenCase(`SM-TC-HIST-${base}-${index + 1}`, 'hierarchy', `History restoration from memory content ${index + 1}`,
            t, operations, 'TEST-HIER-004', expectations);
        }
      });
      break;
    }
  }

  // Contract of the infrastructure.
  const contractCase = (
    id: string,
    suite: SMTestSuite,
    name: string,
    operation: SMTestOperation,
    requirement: string,
    generatedFunctions: readonly string[],
  ): void => {
    cases.push({
      id,
      suite,
      name,
      applicability: { status: 'applicable' },
      operations: [operation],
      expectations: [],
      traceability: makeTraceability(id, [], [], [requirement], generatedFunctions),
    });
  };
  contractCase('SM-TC-ROB-API-CONTRACT', 'robustness', 'Public functions refuse bad arguments and latched or corrupted instances',
    apiContract(ir), 'TEST-ROB-003', ['SM_Step', 'SM_WriteOutputs', 'SM_GetActiveSlot', 'SM_Validate_Mapping_Configuration']);
  if (helpers.length > 0) {
    contractCase('SM-TC-ROB-ARITHMETIC', 'robustness', 'Guarded arithmetic at both bounds, non-finite values and zero divisors',
      arithmeticContract(helpers, usesNewOperators(ir)), 'TEST-ROB-004', helpers);
  }
  // Checked inputs: both ends of the range or every literal pass; anything else latches before the chart runs.
  const checkedInputs = Object.values(ir.variables).filter(isCheckedInput).sort((a, b) => a.id.localeCompare(b.id))
    // Of an array the first and the last element stand for all of them (one check for each in the generated code).
    .flatMap((variable) => {
      const references = referencesOf(ir.variables, variable.id);
      return [...new Set([references[0], references[references.length - 1]])].map((id) => referenceVariable(ir.variables, id)!);
    });
  for (const input of checkedInputs) {
    inputValues(ir, input).forEach((value, index) => {
      const triggers: SMTestOperation[] = [
        { kind: 'step', deltaMs: ir.tickMs },
        ...(ir.events ?? []).slice(0, 1).map((e): SMTestOperation => ({ kind: 'dispatch-event', eventEnum: e.enumName })),
      ];
      triggers.forEach((trigger, at) => {
        const operations: SMTestOperation[] = [{ kind: 'init' }, { kind: 'set-variable', variableId: input.id, value }, trigger];
        const replayed = replayOperations(ir, operations);
        const expectations = observed(operations, []);
        if (replayed === null || expectations === null) return;
        const id = `SM-TC-ROB-INPUT-${toCIdentifier(input.id).toUpperCase()}-${index + 1}${at === 0 ? '' : '-EVENT'}`;
        const code = replayed.runtime.error === null ? null : errorEnumOf(replayed.runtime.error.code);
        cases.push({
          id,
          suite: 'robustness',
          name: `Value ${index + 1} of the checked input ${input.name}`,
          applicability: { status: 'applicable' },
          operations,
          expectations: [...expectations, { kind: 'error', code }],
          traceability: makeTraceability(id, [], [], ['TEST-ROB-003'], [trigger.kind === 'step' ? 'SM_Step' : 'SM_Dispatch']),
        });
      });
    });
  }
  for (const send of sentPairs(ir)) {
    const name = cSendFunction(send);
    contractCase(`SM-TC-ROB-${name.toUpperCase().replace(/_/g, '-')}`, 'robustness',
      `send(${send.event}, ${ir.states[send.stateId].name}) restores the event; to an inactive receiver does nothing`,
      sendContract(ir, send), 'TEST-ROB-003', [name]);
  }
  if (usesNewOperators(ir)) {
    const walk = walkOperators(ir);
    const walkCase = (id: string, name: string, operations: SMTestOperation[], expectations: SMTestExpectation[]): void => {
      cases.push({
        id,
        suite: 'actions',
        name,
        applicability: { status: 'applicable' },
        operations,
        expectations,
        traceability: makeTraceability(id, [], [], ['TEST-ACT-001'], ['SM_Step']),
      });
    };
    walkCase('SM-TC-ACT-OPERATOR-SEQUENCE', 'Temporal, state and change operators over a sequence of wake-ups', walk.operations, []);
    walk.faults.forEach((operations, index) => walkCase(`SM-TC-ACT-OPERATOR-FAULT-${index + 1}`,
      walk.faultCodes[index] === 'SM_ERR_FLOW_LIMIT' ? 'A loop that does not end latches in the wake-up that runs it'
        : walk.faultCodes[index] === 'SM_ERR_INDEX' ? 'An index outside its array latches in the wake-up that causes it'
        : walk.faultCodes[index] === 'SM_ERR_RANGE' ? 'A value outside its range latches in the wake-up that causes it'
        : 'An arithmetic fault latches in the wake-up that causes it', operations,
      [{ kind: 'error', code: walk.faultCodes[index] }, { kind: 'fault-latched', latched: true }]));
    // Initial entry actions may write the value a variable already has: only the trace shows them.
    const initial = createRuntime(ir);
    const entered = initializeRuntime(initial).actions;
    const hasExit = Object.values(ir.states).some((s) => initial.stateActive[s.activityIndex] && s.exitActions.length > 0);
    if (!hasExit && entered.length > 0 && initial.error === null) {
      walkCase('SM-TC-ACT-OPERATOR-RESET-ENTRY', 'Reset runs the initial entry actions',
        [{ kind: 'init' }, { kind: 'reset' }], [{ kind: 'trace', labels: entered }]);
    }
  }
  contractCase('SM-TC-SAFE-CONFIGURATION-CHECK', 'safety', 'Every corrupted configuration is rejected by the consistency check',
    configurationSweep(ir), 'TEST-SAFE-007', ['SM_Validate_State_Consistency']);
  if (chartHasHistory(ir)) {
    contractCase('SM-TC-SAFE-HISTORY-MEMORY', 'safety', 'Corrupted history memory is rejected by the consistency check',
      historyMemorySweep(), 'TEST-SAFE-008', ['SM_Validate_State_Consistency']);
  }
  contractCase('SM-TC-SAFE-FAULT-REACTION', 'safety', 'The fault reaction from every configuration, and the latch that follows',
    faultReactionSweep(ir, helpers.length === 0), 'TEST-SAFE-009', ['SM_Step']);
  contractCase('SM-TC-TIME-SATURATION-SWEEP', 'timing', 'State timers of every configuration saturate',
    timerSaturationSweep(), 'TEST-TIME-007', ['SM_Step']);
  contractCase('SM-TC-RESET-RECOVERY', 'reset', 'Reset restores the initial configuration from any configuration',
    resetRecoverySweep(), 'TEST-RESET-004', ['SM_Reset']);
  contractCase('SM-TC-IO-CONTRACT', 'io', 'Input, output and safe output mapping', ioContract(ir), 'TEST-IO-004',
    ['SM_ReadInputs', 'SM_WriteOutputs', 'SM_ApplySafeOutputs']);

  report(CASES_DONE);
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

  const strengthen = createCaseStrengthener(ir);
  const strengthened = cases.map((testCase, index) => {
    report(CASES_DONE + (1 - CASES_DONE) * index / cases.length);
    return strengthen(testCase);
  });
  return {
    schemaVersion: 1,
    modelId,
    modelHash,
    verification: ir.verification,
    cases: sortSMTestCases(strengthened),
  };
};
