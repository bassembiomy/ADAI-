/**
 * Additional unit-test cases of the verification command (`npm run verify:sm:codegen`). The cases of an export start
 * from the initial configuration; these start in every state, with chosen data and state times, so that a transition a
 * drive from the start does not reach, and every condition of its guard, is still run against the interpreter.
 * Three kinds: a wake-up from a set configuration, a call of one action function, and a fault injected in the middle of
 * a wake-up (through the trace sink) or before an action function is called.
 *
 * An export never contains them: Generate C/H and its files do not depend on this module.
 */
import { cStateActionSymbol } from './smCIdentifierPolicy';
import { actionExpressions, readData, referenceVariable, writeData } from './smArrays';
import { faultConfiguration } from './smCoverageCases';
import { isCalibration, isCheckedInput, outOfRange } from './smData';
import { expressionNodes, type ActionNode, type ExpressionNode } from './smExpressions';
import { fractionOf } from './smFixedPoint';
import { completesPath, segmentsOfJunction, usesFlowEvaluation } from './smFlow';
import { calledFunctions, functionExpressions } from './smFunctions';
import {
  coerceSemanticValue, configureRuntime, createRuntime, dispatchRuntime, evaluateExpression, forceStateTimer, initializeRuntime, runStateAction,
  stepRuntime, type SemanticRuntime, type StateActionSuffix,
} from './smInterpreter';
import { errorEnumOf, variableValue } from './smOperatorWalk';
import type { SemanticModel, SemanticState, SemanticTransition } from './smSemanticModel';
import { cloneRuntime, variablesOf } from './smTestDrivePlanner';
import type { SMTestCase, SMTestOperation, SMTestSuite } from './smTestManifest';

const TOTAL_CASES = 1500;
const MIN_PER_STATE = 4;
const MAX_PER_STATE = 60;
const TOTAL_TRIALS = 24000;
const MIN_TRIALS_PER_STATE = 40;
const MAX_TRIALS_PER_STATE = 700;
const MIN_RANDOM_TRIALS = 200;
const MAX_VARIABLES = 12;
const MAX_VALUES = 14;
const INJECTIONS_PER_TRIAL = 6;
const MAX_GUARD_COMBINATIONS = 256;
const MORE_LATCHED = 12;

type Value = number | boolean;
interface Trial { readonly data: ReadonlyArray<readonly [string, Value]>; readonly timerMs: number; readonly event: string | null; readonly before: Trial | null }

/** All states of a configuration that contains `target`: other regions stand in their default state. */
export const configurationWith = (ir: SemanticModel, target: string): string[] => {
  const path = new Set([target, ...ir.states[target].ancestorStateIds]);
  const active: string[] = [];
  const visit = (layerId: string): void => {
    const layer = ir.layers[layerId];
    if (layer.children.length === 0) return;
    const chosen = layer.decomposition === 'AND' ? layer.children : [
      layer.children.find((id) => path.has(id))
      ?? (layer.defaultEntryId !== null && ir.states[layer.defaultEntryId] !== undefined ? layer.defaultEntryId : layer.children[0]),
    ];
    for (const id of chosen) {
      active.push(id);
      ir.states[id].childLayerIds.forEach(visit);
    }
  };
  visit(ir.rootLayerId);
  return active.sort();
};

const atomsOf = (node: ExpressionNode): ExpressionNode[] => {
  if (node.kind === 'binary' && (node.operator === '&&' || node.operator === '||')) return [...atomsOf(node.left), ...atomsOf(node.right)];
  if (node.kind === 'unary' && node.operator === '!') return atomsOf(node.operand);
  return node.kind === 'literal' ? [] : [node];
};

/** The transitions a wake-up can try in the state itself, with the segments behind their junctions. */
const transitionsFrom = (ir: SemanticModel, state: SemanticState): SemanticTransition[] => {
  const found = new Map<string, SemanticTransition>();
  const pending = [...new Set([...(ir.transitionsBySource[state.id] ?? []), ...state.internalTransitionIds])].map((id) => ir.transitions[id]);
  while (pending.length > 0) {
    const transition = pending.pop()!;
    if (transition === undefined || found.has(transition.id)) continue;
    found.set(transition.id, transition);
    if (!completesPath(ir, transition)) pending.push(...segmentsOfJunction(ir, transition.destinationStateId, false));
  }
  return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
};

const stateActions = (state: SemanticState): Array<{ suffix: StateActionSuffix; actions: readonly ActionNode[] }> => [
  { suffix: 'Entry' as const, actions: state.entryActions },
  { suffix: 'During' as const, actions: state.terminal ? [] : state.duringActions },
  { suffix: 'Exit' as const, actions: state.exitActions },
  ...(state.eventActions ?? []).map((item, at) => ({ suffix: `On_${at + 1}` as const, actions: item.actions })),
].filter((item) => item.actions.length > 0);

const literalsOf = (expressions: readonly ExpressionNode[]): number[] => [...new Set(expressions.flatMap((e) => expressionNodes(e))
  .flatMap((node) => (node.kind === 'literal' && typeof node.value === 'number' ? [node.value] : [])))];

/** Values worth holding on a variable: both sides of every number it can meet, its range and large magnitudes. */
const valuesOf = (ir: SemanticModel, reference: string, literals: readonly number[]): Value[] => {
  const variable = referenceVariable(ir.variables, reference)!;
  if (variable.type === 'bool') return [false, true];
  if (variable.enumType !== undefined) {
    return (ir.enumTypes?.find((type) => type.name === variable.enumType)?.literals ?? []).map((item) => item.value);
  }
  const real = variable.type === 'float' || variable.type === 'double';
  const fraction = fractionOf(variable);
  const scale = 2 ** fraction;
  const calibrated = Object.values(ir.variables).filter((v) => isCalibration(v)).flatMap((v) => (v.initialElements ?? [v.initialValue]).map(Number));
  const raw = [
    ...(variable.minimum === undefined ? [] : [variable.minimum]), ...(variable.maximum === undefined ? [] : [variable.maximum]),
    ...[...literals, ...calibrated].flatMap((v) => [v, v + 1, v - 1]), 0, 1, -1, 100, -100, 30000, -30000,
  ].map((v) => (real ? v : Math.round(v * scale) / scale));
  return [...new Set(raw)]
    .filter((v) => Number.isFinite(v) && (real || coerceSemanticValue(v, variable.type, 'saturate', fraction) === v))
    .filter((v) => !(isCheckedInput(variable) && outOfRange(v, variable)))
    .slice(0, MAX_VALUES);
};

/** Members of the chart data an action function writes only after a test that no fault is latched. */
export const guardedStores = (source: string): Map<string, string[]> => {
  const result = new Map<string, string[]>();
  for (const match of source.matchAll(/^void (SM_\w+)\(ADIA_Instance_t \*instance\)\n\{\n([\s\S]*?)^\}/gm)) {
    const [, name, body] = match;
    const guarded = new Set<string>();
    const open = new Set<string>();
    const depth: boolean[] = [];
    for (const row of body.split('\n')) {
      const text = row.trim();
      if (text.startsWith('}')) depth.pop();
      const store = /^instance->data\.(\w+) (?:[-+*/]?=)/.exec(text);
      if (store !== null) (depth.some(Boolean) ? guarded : open).add(store[1]);
      if (text.endsWith('{')) depth.push(/^if \(instance->error_status == SM_ERR_NONE\) \{$/.test(text));
    }
    result.set(name, /\bSM_Send_/.test(body) ? [] : [...guarded].filter((member) => !open.has(member)).sort());
  }
  return result;
};

export interface DirectedSources {
  readonly userLogic: string;
  readonly core: string;
}

export const directedCases = (ir: SemanticModel, modelId: string, sources: DirectedSources): SMTestCase[] => {
  const states = Object.values(ir.states).sort((a, b) => a.activityIndex - b.activityIndex);
  const perState = Math.min(MAX_PER_STATE, Math.max(MIN_PER_STATE, Math.floor(TOTAL_CASES / Math.max(1, states.length))));
  const trialsPerState = Math.min(MAX_TRIALS_PER_STATE, Math.max(MIN_TRIALS_PER_STATE, Math.floor(TOTAL_TRIALS / Math.max(1, states.length))));
  const functions = calledFunctions(ir).flatMap(functionExpressions);
  // A chart that cannot latch a fault while it runs has no test for one behind the wake-up.
  const reactsToFaults = /SM_Execute_Layer_\d+\(instance\);\n\s*if \(instance->error_status != SM_ERR_NONE\)/.test(sources.core);
  const traced = sources.core.includes('void SM_SetTraceSink(');
  // A chart without any action has a trace sink, but nothing that writes to it.
  const emits = sources.core.includes('void SM_Trace_Emit(');
  const afterFault = faultConfiguration(ir);
  const stores = guardedStores(sources.userLogic);
  const cases: SMTestCase[] = [];
  const add = (
    id: string, suite: SMTestSuite, name: string, operations: SMTestOperation[], state: SemanticState | null, calls: string,
    expectations: SMTestCase['expectations'] = [],
  ): void => {
    cases.push({
      id, suite, name: name.replace(/[\r\n"\\*/]/g, ' '), applicability: { status: 'applicable' }, operations, expectations,
      traceability: {
        modelId, stateIds: state === null ? [] : [state.id], transitionIds: [], requirementIds: ['TEST-DIRECTED-001'],
        generatedFunctions: [calls], testCaseId: id,
      },
    });
  };
  // The same sequence on every run.
  let seed = 7;
  const next = (bound: number): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % bound;
  };
  const injectedAt = new Set<string>();

  for (const state of states) {
    const configuration = configurationWith(ir, state.id);
    // The memory of X-Bridges blocks belongs to a state that was entered; it cannot be set from outside.
    if (configuration.some((id) => ir.states[id].xBridges !== null)) continue;
    const transitions = transitionsFrom(ir, state);
    const actions = stateActions(state);
    const guards = transitions.map((t) => t.guard);
    const inner = transitions.flatMap((t) => [...t.actions, ...(t.conditionActions ?? [])]).flatMap(actionExpressions);
    const own = actions.flatMap((item) => item.actions).flatMap(actionExpressions);
    const decides = new Set<string>();
    guards.forEach((guard) => variablesOf(guard, decides));
    const reads = new Set(decides);
    [...own, ...inner].forEach((expression) => variablesOf(expression, reads));
    const usable = (id: string): boolean => {
      const variable = referenceVariable(ir.variables, id);
      return variable !== undefined && !isCalibration(variable);
    };
    const variables = [...[...decides].sort(), ...[...reads].filter((id) => !decides.has(id)).sort()]
      .filter(usable).slice(0, Math.max(MAX_VARIABLES, decides.size));
    const literals = literalsOf([...guards, ...own, ...inner, ...functions]);
    const values = new Map(variables.map((id) => [id, valuesOf(ir, id, literals)] as const));
    const thresholds = transitions.flatMap((t) => [
      ...(t.temporalThresholdMs === null ? [] : [t.temporalThresholdMs]),
      ...expressionNodes(t.guard).flatMap((node) => (node.kind === 'literal' && typeof node.value === 'number' && node.value > 0
        && expressionNodes(t.guard).some((other) => other.kind === 'temporal') ? [node.value, node.value * ir.tickMs, node.value * 1000] : [])),
    ]);
    const timers = [...new Set([0, ...thresholds.flatMap((ms) => [ms - 2 * ir.tickMs, ms - ir.tickMs, ms])
      .map((ms) => Math.floor(ms / ir.tickMs) * ir.tickMs)])].filter((ms) => ms >= 0 && ms < 2 ** 31).slice(0, 16);
    const events: Array<string | null> = [null, ...new Set([
      ...transitions.flatMap((t) => (t.eventEnum === undefined ? [] : [t.eventEnum])),
      ...(state.eventActions ?? []).map((item) => item.eventEnum),
    ])];
    const base = createRuntime(ir);
    initializeRuntime(base);

    const plain = (data: Trial['data'], timerMs = 0, event: string | null = null, before: Trial | null = null): Trial =>
      ({ data, timerMs, event, before });
    const trials: Trial[] = [];
    for (const event of events) for (const timerMs of timers) trials.push(plain([], timerMs, event));
    for (const id of variables) for (const value of values.get(id)!) {
      trials.push(plain([[id, value]]));
      if (timers.length > 1) trials.push(plain([[id, value]], timers[timers.length - 1]));
    }
    // Every guard by itself, with all combinations of what it reads: a conjunction is rarely true by chance.
    for (const guard of guards) {
      const read = new Set<string>();
      variablesOf(guard, read);
      const ids = [...read].filter((id) => values.has(id)).sort();
      const numbers = literalsOf([guard]);
      const near = [...numbers, ...numbers.flatMap((v) => [v - 1, v + 1]), 0, 1];
      const options = ids.map((id) => {
        const all = valuesOf(ir, id, numbers);
        const close = all.filter((v) => typeof v === 'boolean' || near.includes(Number(v)));
        return (close.length > 0 ? close : all).slice(0, 5);
      });
      const size = options.reduce((product, list) => product * list.length, 1);
      if (ids.length < 2 || size > MAX_GUARD_COMBINATIONS) continue;
      for (let at = 0; at < size; at += 1) {
        let rest = at;
        const data = ids.map((id, position) => {
          const list = options[position];
          const value = list[rest % list.length];
          rest = Math.floor(rest / list.length);
          return [id, value] as const;
        });
        trials.push(plain(data, timers[timers.length - 1]));
        for (const event of events.slice(1)) trials.push(plain(data, 0, event));
      }
    }
    const random = (): Trial => plain(variables.map((id) => {
      const options = values.get(id)!;
      return [id, options[next(options.length)]] as const;
    }), timers[next(timers.length)], events[next(events.length)]);
    const combinations = variables.length === 0 ? 0 : Math.max(Math.min(MIN_RANDOM_TRIALS, trialsPerState), trialsPerState - trials.length);
    for (let count = 0; count < combinations; count += 1) {
      const trial = random();
      // What changed since the last wake-up needs one: the same configuration with other data first.
      trials.push((ir.watchedVariables?.length ?? 0) > 0 && next(2) === 0 ? { ...trial, before: random() } : trial);
    }

    const operationsOf = (trial: Trial): SMTestOperation[] => [
      ...(trial.before === null ? [{ kind: 'init' } as const] : [...operationsOf({ ...trial.before, event: null }), { kind: 'step', deltaMs: ir.tickMs } as const]),
      { kind: 'configure', stateIds: configuration },
      ...trial.data.map(([variableId, value]): SMTestOperation => ({ kind: 'set-variable', variableId, value })),
      ...(trial.timerMs === 0 ? [] : [{ kind: 'set-timer', stateId: state.id, valueMs: trial.timerMs } as const]),
    ];
    const prepare = (trial: Trial): SemanticRuntime | null => {
      const rt = cloneRuntime(base);
      for (const op of operationsOf(trial)) {
        if (op.kind === 'configure') configureRuntime(rt, op.stateIds);
        else if (op.kind === 'set-variable') writeData(rt.data, op.variableId, variableValue(op.value));
        else if (op.kind === 'set-timer') forceStateTimer(rt, op.stateId, op.valueMs);
        else if (op.kind === 'step') stepRuntime(rt, ir.tickMs);
      }
      return rt.error === null ? rt : null;
    };
    const wake = (trial: Trial): SMTestOperation => (trial.event === null
      ? { kind: 'step', deltaMs: ir.tickMs } : { kind: 'dispatch-event', eventEnum: trial.event });

    // 1. Wake-ups: a trial is kept when it shows a combination of conditions, a route or a result not seen before.
    const seen = new Set<string>();
    const kept: Array<{ trial: Trial; labels: readonly string[] }> = [];
    const evaluate = (trial: Trial): { labels: readonly string[]; items: string[]; code: string | null } | null => {
      const rt = prepare(trial);
      if (rt === null) return null;
      const probe = cloneRuntime(rt);
      let labels: readonly string[];
      try {
        labels = (trial.event === null ? stepRuntime(rt, ir.tickMs) : dispatchRuntime(rt, trial.event)).actions;
      } catch {
        return null;
      }
      if (trial.event === null) forceStateTimer(probe, state.id, trial.timerMs + ir.tickMs);
      probe.watchedPrevious = rt.watchedPrevious;
      probe.watchedCurrent = rt.watchedCurrent;
      probe.currentEvent = trial.event;
      const items = [`${trial.event}>${labels.join()}>${rt.stateActive.map(Number).join('')}>${rt.error?.code ?? ''}`];
      // A transition behind the one that fired was not tried.
      const outgoing = ir.transitionsBySource[state.id] ?? [];
      const fired = outgoing.findIndex((id) => labels.includes(`transition:${id}`));
      const untried = new Set(fired < 0 ? [] : outgoing.slice(fired + 1));
      for (const t of transitions) {
        if (untried.has(t.id)) continue;
        try {
          items.push(`${t.id}:${atomsOf(t.guard).map((atom) => Number(Boolean(evaluateExpression(probe, atom, state.id)))).join('')}`);
        } catch {
          items.push(`${t.id}:fault`);
        }
      }
      return { labels, items, code: rt.error === null ? null : errorEnumOf(rt.error.code) };
    };
    // First the routes, then guards that hold or fail in one condition, then the rest: the number of cases is limited.
    const results = trials.flatMap((trial) => {
      const result = evaluate(trial);
      return result === null ? [] : [{ trial, ...result }];
    });
    const taken = new Set<Trial>();
    for (const [{ trial, labels, items, code }, pass] of [1, 2, 3].flatMap((number) => results.map((item) => [item, number] as const))) {
      if (kept.length >= (pass === 3 ? perState : 3 * perState)) break;
      if (taken.has(trial)) continue;
      if (pass === 1 && seen.has(items[0])) continue;
      const counted = pass === 2 ? items.filter((item) => (item.split(':').pop()!.match(/0/g) ?? []).length <= 1) : items;
      if (counted.every((item) => seen.has(item))) continue;
      items.forEach((item) => seen.add(item));
      taken.add(trial);
      kept.push({ trial, labels });
      const id = `SM-TC-DIR-WAKE-${state.activityIndex}-${kept.length}`;
      add(id, 'transitions', `Wake-up ${kept.length} from state ${state.name} set directly`, [...operationsOf(trial), wake(trial)], state,
        trial.event === null ? 'SM_Step' : 'SM_Dispatch',
        code === null ? [] : [{ kind: 'error', code }, { kind: 'fault-latched', latched: true }]);
      // 2. A fault behind each action of that wake-up: nothing after it may keep the chart running.
      if (!traced || !reactsToFaults || afterFault === null || code !== null) continue;
      labels.slice(0, INJECTIONS_PER_TRIAL).forEach((label, position) => {
        const key = `${state.id}:${label}>${labels[position + 1] ?? ''}`;
        if (injectedAt.has(key)) return;
        injectedAt.add(key);
        const assert = (rows: string[]): SMTestOperation => ({ kind: 'c-code', helpers: ['inject'], lines: rows });
        add(`SM-TC-DIR-FAULT-${state.activityIndex}-${kept.length}-${position + 1}`, 'robustness',
          `A fault after action ${position + 1} of a wake-up from state ${state.name} ends in the fault reaction`, [
            assert(['ADIA_Instance_t instance;']),
            ...operationsOf(trial),
            assert([
              '#ifdef SM_TRACE_ENABLED',
              `ADIA_InjectFault(&instance, ${position}U);`,
              trial.event === null ? '(void)SM_Step(&instance, SM_TICK_MS);' : `(void)SM_Dispatch(&instance, ${trial.event});`,
              'ADIA_AssertU32((uint32_t)SM_ERR_INVALID_ARGUMENT, (uint32_t)SM_GetError(&instance), "error after an injected fault", __FILE__, (unsigned long)__LINE__);',
              'ADIA_AssertBool(true, instance.fault_latched, "latched after an injected fault", __FILE__, (unsigned long)__LINE__);',
              ...states.map((s) => `ADIA_AssertBool(${afterFault.includes(s.enumName)}, SM_IsStateActive(&instance, ${s.enumName}), "configuration after an injected fault", __FILE__, (unsigned long)__LINE__);`),
              '#endif',
            ]),
          ], state, 'SM_Step');
      });
    }

    // A loop of the flow chart whose data never advance runs into the segment limit.
    if (traced && usesFlowEvaluation(ir)) {
      for (const trial of trials) {
        const rt = prepare(trial);
        if (rt === null) continue;
        const held = { ...rt.data };
        rt.afterAction = () => { rt.data = { ...held }; };
        try {
          if (trial.event === null) stepRuntime(rt, ir.tickMs);
          else dispatchRuntime(rt, trial.event);
        } catch {
          continue;
        }
        if (rt.error === null || errorEnumOf(rt.error.code) !== 'SM_ERR_FLOW_LIMIT') continue;
        add(`SM-TC-DIR-FLOW-LIMIT-${state.activityIndex}`, 'robustness', `A loop from state ${state.name} that does not advance ends at the segment limit`, [
          { kind: 'c-code', helpers: ['hold'], lines: ['ADIA_Instance_t instance;'] },
          ...operationsOf(trial),
          { kind: 'c-code', helpers: ['hold'], lines: [
            '#ifdef SM_TRACE_ENABLED',
            'ADIA_HoldData(&instance);',
            trial.event === null ? '(void)SM_Step(&instance, SM_TICK_MS);' : `(void)SM_Dispatch(&instance, ${trial.event});`,
            'ADIA_AssertU32((uint32_t)SM_ERR_FLOW_LIMIT, (uint32_t)SM_GetError(&instance), "error at the segment limit", __FILE__, (unsigned long)__LINE__);',
            'ADIA_AssertBool(true, instance.fault_latched, "latched at the segment limit", __FILE__, (unsigned long)__LINE__);',
            '#endif',
          ] },
        ], state, 'SM_Step');
        break;
      }
    }

    // 3. The action functions by themselves, without and with a latched fault.
    for (const { suffix, actions: list } of actions) {
      const symbol = cStateActionSymbol(state.enumName, suffix);
      if (!stores.has(symbol) || list.some((action) => action.kind === 'send')) continue;
      const results = new Map<string, Set<string>>();
      let count = 0;
      for (const trial of trials) {
        if (count >= perState || trial.event !== null || trial.before !== null) continue;
        const rt = prepare(trial);
        if (rt === null) continue;
        try {
          runStateAction(rt, state.id, suffix);
        } catch {
          continue;
        }
        let gain = count === 0;
        for (const action of list) {
          if (action.kind === 'send') continue;
          const result = JSON.stringify(readData(rt.data, action.target));
          const known = results.get(action.target) ?? new Set<string>();
          if (!known.has(result) && known.size < 8) {
            known.add(result);
            results.set(action.target, known);
            gain = true;
          }
        }
        if (!gain) continue;
        count += 1;
        const id = `${state.activityIndex}-${suffix.toUpperCase().replace('_', '-')}-${count}`;
        add(`SM-TC-DIR-ACTION-${id}`, 'actions', `${suffix} function of state ${state.name}, data ${count}`,
          [...operationsOf(trial), { kind: 'call-action', stateId: state.id, suffix }], state, symbol);
        add(`SM-TC-DIR-LATCHED-${id}`, 'robustness', `${suffix} function of state ${state.name} with a latched fault, data ${count}`,
          [{ kind: 'c-code', lines: ['ADIA_Instance_t instance;', 'ADIA_Instance_t before;'] }, ...operationsOf(trial),
            latchedCall(symbol, stores.get(symbol)!)], state, symbol);
      }
      // What a called function does with a latched fault does not show in the results: some more data.
      if (functions.length > 0) {
        trials.filter((trial) => trial.event === null && trial.before === null && trial.data.length === variables.length)
          .slice(-MORE_LATCHED).forEach((trial, index) => {
            add(`SM-TC-DIR-LATCHED-${state.activityIndex}-${suffix.toUpperCase().replace('_', '-')}-MORE-${index + 1}`, 'robustness',
              `${suffix} function of state ${state.name} with a latched fault, more data ${index + 1}`,
              [{ kind: 'c-code', lines: ['ADIA_Instance_t instance;', 'ADIA_Instance_t before;'] }, ...operationsOf(trial),
                latchedCall(symbol, stores.get(symbol)!)], state, symbol);
          });
      }
    }
  }
  // Condition actions have no state of their own.
  [...stores].filter(([name]) => name.startsWith('SM_CA_')).forEach(([name, members], index) => {
    add(`SM-TC-DIR-LATCHED-CONDITION-${index + 1}`, 'robustness', `Condition action ${index + 1} with a latched fault`, [
      { kind: 'c-code', lines: ['ADIA_Instance_t instance;', 'ADIA_Instance_t before;'] }, { kind: 'init' }, latchedCall(name, members),
    ], null, name);
  });
  const latching = [
    ['SM_Coerce_Integer', '2.0, 0.0, 1.0, true'], ['SM_Coerce_Real', '1.0e300, true, true'],
  ].find(([name]) => new RegExp(`^double ${name}\\(ADIA_Instance_t`, 'm').test(sources.core));
  if (latching !== undefined) {
    add('SM-TC-DIR-FIRST-FAULT', 'robustness', 'A second fault does not replace the first', [{
      kind: 'c-code',
      lines: [
        'ADIA_Instance_t instance;', '(void)SM_Init(&instance);', 'instance.error_status = SM_ERR_TIMING;',
        `(void)${latching[0]}(&instance, ${latching[1]});`,
        'ADIA_AssertU32((uint32_t)SM_ERR_TIMING, (uint32_t)SM_GetError(&instance), "the first fault is kept", __FILE__, (unsigned long)__LINE__);',
      ],
    }], null, latching[0]);
  }
  if (traced) {
    const endsAtFault = /trace_sink != NULL\) && \(instance->error_status == SM_ERR_NONE\)/.test(sources.core);
    add('SM-TC-DIR-TRACE-CONTRACT', 'robustness', 'The trace functions accept a missing instance and a missing sink', [{
      kind: 'c-code',
      ...(endsAtFault ? { helpers: ['inject' as const] } : {}),
      lines: [
        'ADIA_Instance_t instance;', '(void)SM_Init(&instance);', '#ifdef SM_TRACE_ENABLED', 'SM_SetTraceSink(NULL, NULL);',
        'SM_SetTraceSink(&instance, NULL);',
        ...(emits ? ['SM_Trace_Emit(NULL, "none");', 'SM_Trace_Emit(&instance, "none");'] : []),
        'ADIA_AssertU32((uint32_t)SM_ERR_NONE, (uint32_t)SM_GetError(&instance), "error after tracing", __FILE__, (unsigned long)__LINE__);',
        // A latched fault ends the trace: the sink, which would replace the error, is not called.
        ...(endsAtFault ? [
          'ADIA_InjectFault(&instance, 0U);', 'instance.error_status = SM_ERR_TIMING;', 'SM_Trace_Emit(&instance, "none");',
          'ADIA_AssertU32((uint32_t)SM_ERR_TIMING, (uint32_t)SM_GetError(&instance), "no trace after a fault", __FILE__, (unsigned long)__LINE__);',
        ] : []),
        '#endif',
      ],
    }], null, emits ? 'SM_Trace_Emit' : 'SM_SetTraceSink');
  }
  return cases;
};

const latchedCall = (symbol: string, members: readonly string[]): SMTestOperation => ({
  kind: 'c-code',
  lines: [
    'instance.error_status = SM_ERR_TIMING;',
    'before = instance;',
    `${symbol}(&instance);`,
    'ADIA_AssertU32((uint32_t)before.error_status, (uint32_t)instance.error_status, "the first fault is kept", __FILE__, (unsigned long)__LINE__);',
    ...members.map((member) => `ADIA_AssertBool(true, before.data.${member} == instance.data.${member}, "${member} after a latched fault", __FILE__, (unsigned long)__LINE__);`),
  ],
});
