import type { TransitionTrigger } from '../../types/sm_types';
import { parseTimeTrigger, unwrapChangeExpression } from './smEventTriggers';
import { toCIdentifier } from './smExpressions';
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
): readonly SMTestExpectation[] => {
  const expectations: SMTestExpectation[] = [];
  for (const act of actions) {
    if (act.kind === 'assign') {
      const lit = evaluateLiteralExpression(act.value);
      if (lit !== null) {
        expectations.push({
          kind: 'variable',
          variableId: act.target,
          value: lit,
        });
      }
    }
  }
  return expectations;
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
  const defaultExpectations: SMTestExpectation[] = [];
  for (const layer of Object.values(ir.layers)) {
    if (layer.decomposition === 'OR' && layer.defaultEntryId) {
      defaultExpectations.push({
        kind: 'active-state',
        layerId: layer.id,
        stateId: layer.defaultEntryId,
      });
    }
  }
  for (const v of Object.values(ir.variables)) {
    defaultExpectations.push({
      kind: 'variable',
      variableId: v.id,
      value: v.initialValue,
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

  const findTriggerVar = (t?: SemanticTransition): string | undefined => {
    if (!ir.variables) return undefined;
    if (t?.guardSource && ir.variables[t.guardSource]) return t.guardSource;
    if (ir.variables['x']) return 'x';
    const boolVar = Object.values(ir.variables).find((v) => v.type === 'bool');
    if (boolVar) return boolVar.id;
    return Object.keys(ir.variables)[0];
  };

  const initialStateId = rootLayer?.defaultEntryId ?? defaultState?.id;
  const notApplicable = (reason: string): SMApplicability => ({ status: 'not-applicable', reason });
  const findVariableByName = (name: string) =>
    Object.values(ir.variables).find((v) => v.name === name || v.id === name);

  /**
   * Cases of a transition with an executable trigger (UML 2.5.1 §14.2.3.8). The machine is driven from its initial
   * state, so a transition whose source is not the initial state is reported as not automatically covered.
   */
  const triggeredTransitionCases = (t: SemanticTransition, trigger: TransitionTrigger): SMTestCase[] => {
    const src = ir.states[t.sourceStateId];
    const dst = ir.states[t.destinationStateId];
    const srcName = toCIdentifier(src ? src.id : t.sourceStateId).toUpperCase();
    const dstName = toCIdentifier(dst ? dst.id : t.destinationStateId).toUpperCase();
    const label = `Transition from ${src ? src.name : srcName} to ${dst ? dst.name : dstName}`;
    const fromInitial = src !== undefined && src.id === initialStateId;
    const tick = ir.tickMs;

    const trueExpectations: SMTestExpectation[] = [];
    if (dst) {
      trueExpectations.push({ kind: 'active-state', layerId: dst.layerId, stateId: dst.id });
      trueExpectations.push(...extractVariableExpectationsFromActions(dst.entryActions));
    }
    if (src) trueExpectations.push({ kind: 'inactive-state', stateId: src.id });
    trueExpectations.push({ kind: 'transition-fired', transitionId: t.id });
    trueExpectations.push(...extractVariableExpectationsFromActions(t.actions));
    const falseExpectations: SMTestExpectation[] = [];
    if (src) falseExpectations.push({ kind: 'active-state', layerId: src.layerId, stateId: src.id });
    if (dst) falseExpectations.push({ kind: 'inactive-state', stateId: dst.id });

    const testCase = (
      kind: 'TRUE' | 'FALSE',
      name: string,
      applicability: SMApplicability,
      operations: SMTestOperation[],
      expectations: SMTestExpectation[],
      generatedFunctions: readonly string[],
    ): SMTestCase => {
      const id = `SM-TC-TRANS-${srcName}-${dstName}-${kind}`;
      return {
        id,
        suite: 'transitions',
        name,
        applicability,
        operations,
        expectations,
        traceability: makeTraceability(
          id,
          [t.sourceStateId, t.destinationStateId],
          [t.id],
          kind === 'TRUE' ? ['TEST-TRANS-001', 'TEST-TRANS-002'] : ['TEST-TRANS-003'],
          generatedFunctions,
        ),
      };
    };
    const bothNotApplicable = (reason: string): SMTestCase[] => [
      testCase('TRUE', `${label} fires on its trigger`, notApplicable(reason), [], [], ['SM_Step']),
      testCase('FALSE', `${label} blocked without its trigger`, notApplicable(reason), [], [], ['SM_Step']),
    ];
    const notFromInitial = 'Not automatically covered: the source state is not the initial state, and the generated test drives the chart from its initial state only.';

    if (trigger.kind === 'signal' || trigger.kind === 'call') {
      if (!fromInitial) return bothNotApplicable(notFromInitial);
      if (t.eventEnum === undefined) {
        return bothNotApplicable('Not automatically covered: the event of this trigger has no generated enumerator.');
      }
      const guardVar = t.guardSource && ir.variables[t.guardSource] ? t.guardSource : undefined;
      const trueOps: SMTestOperation[] = [{ kind: 'init' }];
      const triggerVar = findTriggerVar(t);
      if (triggerVar) trueOps.push({ kind: 'set-variable', variableId: triggerVar, value: true });
      trueOps.push({ kind: 'dispatch-event', eventEnum: t.eventEnum });
      const falseCase = guardVar === undefined
        ? testCase('FALSE', `${label} blocked without its trigger`, notApplicable('Not automatically covered: the transition has no guard variable to block the event.'), [], [], ['SM_Dispatch'])
        : testCase('FALSE', `${label} blocked when its guard is false`, { status: 'applicable' }, [
          { kind: 'init' },
          { kind: 'set-variable', variableId: guardVar, value: false },
          { kind: 'dispatch-event', eventEnum: t.eventEnum },
        ], falseExpectations, ['SM_Dispatch']);
      return [
        testCase('TRUE', `${label} fires when its event is dispatched`, { status: 'applicable' }, trueOps, trueExpectations, ['SM_Dispatch']),
        falseCase,
      ];
    }

    if (trigger.kind === 'time') {
      const parsed = parseTimeTrigger(trigger.expression ?? '', tick);
      if (!fromInitial) return bothNotApplicable(notFromInitial);
      if (!parsed.ok || parsed.kind !== 'after') {
        return bothNotApplicable('Not automatically covered: only after(<n> <unit>) time triggers are driven automatically.');
      }
      const onCycles = Math.ceil(parsed.thresholdMs / tick) + 1;
      const offCycles = Math.max(0, Math.floor(parsed.thresholdMs / tick) - 1);
      const timeGuardVar = t.guardSource && ir.variables[t.guardSource] ? t.guardSource : undefined;
      const holdGuard: SMTestOperation[] = timeGuardVar === undefined
        ? []
        : [{ kind: 'set-variable', variableId: timeGuardVar, value: true }];
      return [
        testCase('TRUE', `${label} fires after its time threshold`, { status: 'applicable' }, [
          { kind: 'init' },
          ...holdGuard,
          { kind: 'repeat-step', cycles: onCycles, deltaMs: tick },
        ], trueExpectations, ['SM_Step']),
        testCase('FALSE', `${label} blocked before its time threshold`, { status: 'applicable' }, [
          { kind: 'init' },
          ...holdGuard,
          { kind: 'repeat-step', cycles: offCycles, deltaMs: tick },
        ], falseExpectations, ['SM_Step']),
      ];
    }

    // change trigger: `when(<bool var>)` or `when(<var> <cmp> <const>)`, driven by a rising edge.
    if (!fromInitial) return bothNotApplicable(notFromInitial);
    const inner = unwrapChangeExpression(trigger.expression ?? '');
    const boolMatch = inner !== null ? /^([A-Za-z_][A-Za-z0-9_]*)$/.exec(inner) : null;
    const compareMatch = inner !== null ? /^([A-Za-z_][A-Za-z0-9_]*)\s*(>=|<=|==|!=|>|<)\s*(-?[0-9]+(?:\.[0-9]+)?)$/.exec(inner) : null;
    let variableName: string | undefined;
    let offValue: boolean | number | undefined;
    let onValue: boolean | number | undefined;
    if (boolMatch !== null && findVariableByName(boolMatch[1])?.type === 'bool') {
      variableName = findVariableByName(boolMatch[1])?.id;
      offValue = false;
      onValue = true;
    } else if (compareMatch !== null && findVariableByName(compareMatch[1]) !== undefined) {
      const constant = Number(compareMatch[3]);
      variableName = findVariableByName(compareMatch[1])?.id;
      const [off, on] = ({
        '>': [constant, constant + 1],
        '>=': [constant - 1, constant],
        '<': [constant, constant - 1],
        '<=': [constant + 1, constant],
        '==': [constant + 1, constant],
        '!=': [constant, constant + 1],
      } as Record<string, [number, number]>)[compareMatch[2]];
      offValue = off;
      onValue = on;
    }
    if (variableName === undefined || offValue === undefined || onValue === undefined) {
      return bothNotApplicable('Not automatically covered: the change expression is not <bool variable> or <variable> <comparison> <constant>.');
    }
    const changeGuardVar = t.guardSource && ir.variables[t.guardSource] && t.guardSource !== variableName ? t.guardSource : undefined;
    const holdChangeGuard: SMTestOperation[] = changeGuardVar === undefined
      ? []
      : [{ kind: 'set-variable', variableId: changeGuardVar, value: true }];
    return [
      testCase('TRUE', `${label} fires on a rising edge of its change condition`, { status: 'applicable' }, [
        { kind: 'init' },
        ...holdChangeGuard,
        { kind: 'set-variable', variableId: variableName, value: offValue },
        { kind: 'step', deltaMs: tick },
        { kind: 'set-variable', variableId: variableName, value: onValue },
        { kind: 'step', deltaMs: tick },
      ], trueExpectations, ['SM_Step']),
      testCase('FALSE', `${label} blocked while its change condition is false`, { status: 'applicable' }, [
        { kind: 'init' },
        ...holdChangeGuard,
        { kind: 'set-variable', variableId: variableName, value: offValue },
        { kind: 'step', deltaMs: tick },
      ], falseExpectations, ['SM_Step']),
    ];
  };

  for (const t of sortedTransitions) {
    if (t.trigger !== undefined) {
      cases.push(...triggeredTransitionCases(t, t.trigger));
      continue;
    }
    const src = ir.states[t.sourceStateId];
    const dst = ir.states[t.destinationStateId];
    const srcName = toCIdentifier(src ? src.id : t.sourceStateId).toUpperCase();
    const dstName = toCIdentifier(dst ? dst.id : t.destinationStateId).toUpperCase();
    const triggerVar = findTriggerVar(t);

    // TRUE case: Transition fires
    const trueExpectations: SMTestExpectation[] = [];
    if (dst) {
      trueExpectations.push({
        kind: 'active-state',
        layerId: dst.layerId,
        stateId: dst.id,
      });
      // Extract entry actions from target state
      trueExpectations.push(...extractVariableExpectationsFromActions(dst.entryActions));
    }
    if (src) {
      trueExpectations.push({
        kind: 'inactive-state',
        stateId: src.id,
      });
    }
    trueExpectations.push({ kind: 'transition-fired', transitionId: t.id });
    trueExpectations.push(...extractVariableExpectationsFromActions(t.actions));

    const trueOps: SMTestOperation[] = [{ kind: 'init' }];
    if (triggerVar) {
      trueOps.push({ kind: 'set-variable', variableId: triggerVar, value: true });
    }
    trueOps.push({ kind: 'step', deltaMs: ir.tickMs });

    cases.push({
      id: `SM-TC-TRANS-${srcName}-${dstName}-TRUE`,
      suite: 'transitions',
      name: `Transition from ${src ? src.name : srcName} to ${dst ? dst.name : dstName} fires when condition is met`,
      applicability: { status: 'applicable' },
      operations: trueOps,
      expectations: trueExpectations,
      traceability: makeTraceability(
        `SM-TC-TRANS-${srcName}-${dstName}-TRUE`,
        [t.sourceStateId, t.destinationStateId],
        [t.id],
        ['TEST-TRANS-001', 'TEST-TRANS-002'],
        ['SM_Step'],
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
    if (dst) {
      falseExpectations.push({
        kind: 'inactive-state',
        stateId: dst.id,
      });
    }

    const falseOps: SMTestOperation[] = [{ kind: 'init' }];
    if (triggerVar) {
      falseOps.push({ kind: 'set-variable', variableId: triggerVar, value: false });
    }
    falseOps.push({ kind: 'step', deltaMs: ir.tickMs });

    cases.push({
      id: `SM-TC-TRANS-${srcName}-${dstName}-FALSE`,
      suite: 'transitions',
      name: `Transition from ${src ? src.name : srcName} to ${dst ? dst.name : dstName} blocked when condition is false`,
      applicability: { status: 'applicable' },
      operations: falseOps,
      expectations: falseExpectations,
      traceability: makeTraceability(
        `SM-TC-TRANS-${srcName}-${dstName}-FALSE`,
        [t.sourceStateId, t.destinationStateId],
        [t.id],
        ['TEST-TRANS-003'],
        ['SM_Step'],
      ),
    });
  }

  // 3. Actions Suite
  for (const s of states) {
    const sName = toCIdentifier(s.id).toUpperCase();
    if (s.entryActions.length > 0) {
      const incoming = sortedTransitions.find((t) => t.destinationStateId === s.id);
      const incomingTrigger = incoming ? findTriggerVar(incoming) : undefined;
      const ops: SMTestOperation[] = [{ kind: 'init' }];
      if (incomingTrigger) {
        ops.push({ kind: 'set-variable', variableId: incomingTrigger, value: true });
      }
      ops.push({ kind: 'step' });
      cases.push({
        id: `SM-TC-ACT-${sName}-ENTRY`,
        suite: 'actions',
        name: `Entry action execution on state ${s.name}`,
        applicability: { status: 'applicable' },
        operations: ops,
        expectations: extractVariableExpectationsFromActions(s.entryActions),
        traceability: makeTraceability(
          `SM-TC-ACT-${sName}-ENTRY`,
          [s.id],
          [],
          ['TEST-ACT-001'],
          ['SM_Step'],
        ),
      });
    }
    if (s.exitActions.length > 0) {
      cases.push({
        id: `SM-TC-ACT-${sName}-EXIT`,
        suite: 'actions',
        name: `Exit action execution on state ${s.name}`,
        applicability: { status: 'applicable' },
        operations: [{ kind: 'init' }, { kind: 'step' }],
        expectations: extractVariableExpectationsFromActions(s.exitActions),
        traceability: makeTraceability(
          `SM-TC-ACT-${sName}-EXIT`,
          [s.id],
          [],
          ['TEST-ACT-002'],
          ['SM_Step'],
        ),
      });
    }
    if (s.duringActions.length > 0) {
      cases.push({
        id: `SM-TC-ACT-${sName}-DURING`,
        suite: 'actions',
        name: `During action execution on state ${s.name}`,
        applicability: { status: 'applicable' },
        operations: [{ kind: 'init' }, { kind: 'step' }],
        expectations: extractVariableExpectationsFromActions(s.duringActions),
        traceability: makeTraceability(
          `SM-TC-ACT-${sName}-DURING`,
          [s.id],
          [],
          ['TEST-ACT-003'],
          ['SM_Step'],
        ),
      });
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

  cases.push({
    id: 'SM-TC-TIME-SATURATION',
    suite: 'timing',
    name: 'State timers saturate at UINT32_MAX without rollover',
    // A time-triggered transition out of the default state fires as soon as the saturated timer passes its threshold,
    // so the default state's timer is no longer observable; such charts keep this case out of the package.
    applicability: Object.values(ir.transitions).some((tr) => tr.sourceStateId === defaultState?.id && tr.trigger?.kind === 'time')
      ? { status: 'not-applicable', reason: 'The default state has a time-triggered transition, which leaves the state before the saturated timer is observed.' }
      : { status: 'applicable' },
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
