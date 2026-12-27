/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-13-sm-event-triggers.md, §8 "Simulator parity" (work package SIM1).
 *
 * User requirement: "Make the simulator use the triggers — the simulation and code generation must have the same
 * behaviour." The in-app simulator (smAppAdapter -> smInterpreter) must execute UML transition triggers with the
 * semantics of §3 that the generated C code already implements.
 *
 * DIFFERENTIAL tests: every chart of the corpus is driven by one input script (ticks, dispatched events, variable
 * writes, resets) through (a) the simulator API the app uses and (b) the generated C (flat production files),
 * compiled with the host gcc and run; after initialisation and after every step the active-state configuration,
 * every chart variable and the state time of every active state must be identical.
 *
 * Simulator API under test (SIM1, see §8.3):
 *   createAppSimulationSession(model, mappings?, { signalNames? })  — rejects trigger errors (§3.5)
 *   dispatchAppSimulationEvent(session, 'SM_EVT_...')               — event wake-up, returns the trace frame
 *   listAppSimulationEvents(session)                                — the chart's SM_EVT_* events (IR order)
 *   stepAppSimulationSession(session, tickMs)                       — tick wake-up (unchanged)
 *   resetRuntime(session.runtime)                                   — SM_Reset
 *
 * Trigger-less charts: the simulator must behave exactly as at the baseline commit (trace hashes captured from the
 * unmodified interpreter in __fixtures__/smSimulator.triggerless-baseline.json; never regenerate it).
 */
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import type { JunctionData, StateData, TransitionData, TransitionTrigger, VariableDef } from '../../types/sm_types';
import { createGeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import * as adapter from './smAppAdapter';
import { triggerlessCorpus } from './smEventTriggersAcceptanceCorpus';
import { historyFixture } from './smFixtures';
import { resetRuntime } from './smInterpreter';
import {
  CURRENT_SM_SCHEMA_VERSION,
  defaultSMVerificationConfig,
  type AnyStateMachineModel,
  type StateMachineLayerV4,
  type StateMachineModelV5,
} from './smModel';
import type { SemanticTraceFrame } from './smTrace';

// ---------------------------------------------------------------------------------------------------------------
// Simulator API (SIM1). Accessed dynamically so that a missing export fails the test, not the file.
// ---------------------------------------------------------------------------------------------------------------

type Session = adapter.AppSimulationSession;
type SignalNames = ReadonlyMap<string, string>;

const createSession = (model: AnyStateMachineModel, signalNames?: SignalNames): Session =>
  (adapter.createAppSimulationSession as unknown as (m: unknown, mappings?: unknown, options?: { signalNames?: SignalNames }) => Session)(
    JSON.parse(JSON.stringify(model)),
    undefined,
    signalNames === undefined ? undefined : { signalNames },
  );

const dispatchEvent = (session: Session, event: string): SemanticTraceFrame => {
  const fn = (adapter as unknown as Record<string, unknown>).dispatchAppSimulationEvent as
    | ((s: Session, e: string) => SemanticTraceFrame)
    | undefined;
  if (typeof fn !== 'function') throw new Error('SIM1 missing: smAppAdapter.dispatchAppSimulationEvent is not exported');
  return fn(session, event);
};

const listEvents = (session: Session): Array<{ enumName: string; kind: 'signal' | 'call'; sourceName: string }> => {
  const fn = (adapter as unknown as Record<string, unknown>).listAppSimulationEvents as
    | ((s: Session) => Array<{ enumName: string; kind: 'signal' | 'call'; sourceName: string }>)
    | undefined;
  if (typeof fn !== 'function') throw new Error('SIM1 missing: smAppAdapter.listAppSimulationEvents is not exported');
  return [...fn(session)];
};

// ---------------------------------------------------------------------------------------------------------------
// Chart construction (only what the ADIA state machine editor can create) — same shapes as the C acceptance tests
// ---------------------------------------------------------------------------------------------------------------

const st = (id: string, overrides: Partial<StateData> = {}): StateData => ({
  id, name: id, x: 0, y: 0, width: 100, height: 60, entry: '', during: '', exit: '', isActive: false,
  color: '#000000', parentId: null, children: [], priority: 1, isParallel: false, regionId: null, autostart: false,
  ...overrides,
});

const tr = (id: string, sourceId: string, targetId: string, overrides: Partial<TransitionData> = {}): TransitionData => ({
  id, sourceId, targetId, condition: '', action: '', afterTicks: null, type: 'condition', hasControlPoint: false, order: 1,
  ...overrides,
});

const signal = (signalId: string): TransitionTrigger => ({ kind: 'signal', signalId });
const call = (operationId: string): TransitionTrigger => ({ kind: 'call', operationId });
const change = (expression: string): TransitionTrigger => ({ kind: 'change', expression });
const time = (expression: string): TransitionTrigger => ({ kind: 'time', expression });

const boolVar = (id: string, initialValue = 'false'): VariableDef => ({
  id, name: id, type: 'bool', initialValue, currentValue: initialValue === 'true', visibleInScope: true,
});
const realVar = (id: string, initialValue = '0'): VariableDef => ({
  id, name: id, type: 'double', initialValue, currentValue: Number(initialValue), visibleInScope: true,
});
const floatVar = (id: string, initialValue = '0'): VariableDef => ({
  id, name: id, type: 'float', initialValue, currentValue: Number(initialValue), visibleInScope: true,
});
const defaultVariables = (): VariableDef[] => [boolVar('go'), realVar('total'), realVar('count'), realVar('x')];

const chart = (spec: {
  states: StateData[];
  transitions: TransitionData[];
  junctions?: JunctionData[];
  variables?: VariableDef[];
  andParents?: string[];
  tickMs?: number;
}): StateMachineModelV5 => {
  const junctions = spec.junctions ?? [];
  const layerIdOf = (parentId: string | null): string => (parentId === null ? 'root' : `L_${parentId}`);
  const layers = new Map<string, StateMachineLayerV4>();
  const ensure = (parentId: string | null): StateMachineLayerV4 => {
    const id = layerIdOf(parentId);
    if (!layers.has(id)) {
      layers.set(id, {
        id, name: id, parentStateId: parentId,
        decomposition: parentId !== null && (spec.andParents ?? []).includes(parentId) ? 'AND' : 'OR',
        stateIds: [], transitionIds: [], junctionIds: [],
      });
    }
    return layers.get(id)!;
  };
  ensure(null);
  for (const state of spec.states) ensure(state.parentId).stateIds.push(state.id);
  for (const item of junctions) ensure(item.parentId).junctionIds.push(item.id);
  for (const transition of spec.transitions) {
    const source = spec.states.find((state) => state.id === transition.sourceId);
    const junctionSource = junctions.find((item) => item.id === transition.sourceId);
    ensure(source !== undefined ? source.parentId : junctionSource!.parentId).transitionIds.push(transition.id);
  }
  for (const state of spec.states) state.children = spec.states.filter((child) => child.parentId === state.id).map((child) => child.id);
  return {
    schemaVersion: CURRENT_SM_SCHEMA_VERSION,
    tickMs: spec.tickMs ?? 10,
    states: spec.states,
    junctions,
    transitions: spec.transitions,
    variables: spec.variables ?? defaultVariables(),
    layers: [...layers.values()],
    safetyMode: false,
    verification: defaultSMVerificationConfig(),
  };
};

const junction = (id: string, parentId: string | null): JunctionData => ({ id, x: 0, y: 0, name: id, color: '#000000', parentId });

// ---------------------------------------------------------------------------------------------------------------
// Input scripts
// ---------------------------------------------------------------------------------------------------------------

type Step =
  | { kind: 'tick' }
  | { kind: 'event'; event: string }
  | { kind: 'set'; variable: string; value: number | boolean }
  | { kind: 'reset' };

const T: Step = { kind: 'tick' };
const E = (event: string): Step => ({ kind: 'event', event });
const S = (variable: string, value: number | boolean): Step => ({ kind: 'set', variable, value });
const R: Step = { kind: 'reset' };
const ticks = (n: number): Step[] => Array.from({ length: n }, () => T);

interface ParityCase {
  name: string;
  model: StateMachineModelV5;
  signalNames?: SignalNames;
  script: Step[];
}

/** A -[Go]-> B -[Back]-> A, A -[call start]-> C; A.during counts wake-ups; actions count firings. */
const signalChart = () => chart({
  states: [st('A', { autostart: true, during: 'count = count + 1;' }), st('B', { priority: 2 }), st('C', { priority: 3 })],
  transitions: [
    tr('t_go', 'A', 'B', { trigger: signal('sig-go'), action: 'total = total + 1;' }),
    tr('t_back', 'B', 'A', { trigger: signal('sig-back') }),
    tr('t_start', 'A', 'C', { trigger: call('start'), order: 2 }),
  ],
});
const SIGNALS: SignalNames = new Map([['sig-go', 'Go'], ['sig-back', 'Back']]);

const historyViaEvents = (kind: 'shallow' | 'deep'): StateMachineModelV5 => {
  const model = historyFixture(kind);
  const leave = model.transitions.find((t) => t.id === 'leave_workspace')!;
  leave.condition = '';
  leave.trigger = signal('Leave');
  const restore = model.transitions.find((t) => t.id === 'restore_workspace')!;
  restore.condition = '';
  restore.trigger = signal('Back');
  return model;
};

const historyScript = (viaEvents: boolean): Step[] => [
  S('select_a', true), T, S('select_a', false),
  S('advance_nested', true), T, S('advance_nested', false),
  S('advance_left', true), T, S('advance_left', false),
  S('advance_right', true), T, S('advance_right', false),
  ...(viaEvents
    ? [S('leave', true), T, E('SM_EVT_SIG_LEAVE'), S('leave', false), S('go', true), T, E('SM_EVT_SIG_BACK'), S('go', false)]
    : [S('leave', true), T, S('leave', false), S('go', true), T, S('go', false)]),
  T, T,
];

const xbChart = () => chart({
  states: [
    st('IDLE', { autostart: true }),
    st('CTRL', {
      priority: 2,
      isXBridges: true,
      xBridgesModel: {
        schemaVersion: 1,
        nodes: [{
          id: 'integrator',
          type: 'INTEGRATOR_DISCRETE',
          parameters: {
            initialValue: 3,
            inputs: [{ id: 'u', direction: 'input', shape: 'scalar', dataType: 'float32' }],
            outputs: [{ id: 'y', direction: 'output', shape: 'scalar', dataType: 'float32' }],
          },
        }],
        edges: [],
        mappings: [
          { smVarId: 'u', blockId: 'integrator', portId: 'u', direction: 'in' },
          { smVarId: 'y', blockId: 'integrator', portId: 'y', direction: 'out' },
        ],
        solver: { kind: 'euler', stepSeconds: 0.002 },
        policy: { memory: 'reset', numericFault: 'escalate' },
      },
    } as Partial<StateData>),
  ],
  transitions: [
    tr('t_start', 'IDLE', 'CTRL', { trigger: signal('Start') }),
    tr('t_stop', 'CTRL', 'IDLE', { trigger: signal('Stop') }),
  ],
  variables: [boolVar('go'), floatVar('u', '7'), floatVar('y', '0')],
});

const triggerlessSignalChart = () => {
  const model = signalChart();
  model.transitions[0].condition = 'go';
  model.transitions[1].condition = '!go';
  model.transitions[2].condition = 'x > 5';
  for (const transition of model.transitions) delete transition.trigger;
  return model;
};

const PARITY_CORPUS = (): ParityCase[] => [
  {
    name: 'signal and call events (repository signal names), during on every wake-up, timers on ticks only',
    model: signalChart(),
    signalNames: SIGNALS,
    script: [T, T, E('SM_EVT_SIG_BACK'), E('SM_EVT_SIG_GO'), E('SM_EVT_SIG_GO'), T, E('SM_EVT_SIG_BACK'), T, E('SM_EVT_CALL_START'), T, E('SM_EVT_SIG_GO')],
  },
  {
    name: 'a tick never fires a signal/call transition, even with a true guard',
    model: chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
      transitions: [
        tr('t_go', 'A', 'B', { trigger: signal('Go'), condition: 'go' }),
        tr('t_call', 'A', 'C', { trigger: call('start'), order: 2 }),
      ],
      variables: [boolVar('go', 'true'), realVar('total'), realVar('count'), realVar('x')],
    }),
    script: [...ticks(5), E('SM_EVT_CALL_START'), T],
  },
  {
    name: 'trigger and guard combine',
    model: chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t_go', 'A', 'B', { trigger: signal('Go'), condition: 'go' })],
    }),
    script: [E('SM_EVT_SIG_GO'), S('go', true), T, E('SM_EVT_SIG_GO'), T],
  },
  {
    name: 'trigger-less transitions are eligible on event wake-ups; one transition per wake-up',
    model: chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
      transitions: [tr('t_plain', 'A', 'B', { condition: 'go' }), tr('t_sig', 'B', 'C', { trigger: signal('Next') })],
    }),
    script: [S('go', true), E('SM_EVT_SIG_NEXT'), E('SM_EVT_SIG_NEXT'), T],
  },
  {
    name: 'transitions of one state on the same event by order',
    model: chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
      transitions: [
        tr('t_late', 'A', 'B', { trigger: signal('Go'), order: 2, action: 'total = 2;' }),
        tr('t_early', 'A', 'C', { trigger: signal('Go'), order: 1, action: 'total = 1;' }),
      ],
    }),
    script: [T, E('SM_EVT_SIG_GO'), T],
  },
  {
    name: 'the trigger of the first segment gates a junction route',
    model: chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
      junctions: [junction('J', null)],
      transitions: [
        tr('t_in', 'A', 'J', { trigger: signal('Go') }),
        tr('t_b', 'J', 'B', { condition: 'go', order: 1 }),
        tr('t_c', 'J', 'C', { order: 2 }),
      ],
    }),
    script: [S('go', true), T, E('SM_EVT_SIG_GO'), R, S('go', false), E('SM_EVT_SIG_GO')],
  },
  {
    name: 'change trigger when(x > 10): rising edge only',
    model: chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t_change', 'A', 'B', { trigger: change('when(x > 10)') }), tr('t_back', 'B', 'A', { condition: 'go' })],
    }),
    script: [T, S('x', 11), T, S('go', true), T, S('go', false), T, T, S('x', 0), T, S('x', 12), T],
  },
  {
    name: 'change trigger already true at initialisation is not an edge (also after reset)',
    model: chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t_change', 'A', 'B', { trigger: change('x > 10') })],
      variables: [boolVar('go'), realVar('total'), realVar('count'), realVar('x', '20')],
    }),
    script: [T, T, S('x', 5), T, S('x', 15), T, R, T],
  },
  {
    name: 'change edge sampled on event wake-ups; an edge not consumed is lost',
    model: chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
      transitions: [
        tr('t_change', 'A', 'B', { trigger: change('when(x > 10)') }),
        tr('t_sig', 'B', 'C', { trigger: signal('Go') }),
        tr('t_change2', 'C', 'A', { trigger: change('when(x > 10)') }),
      ],
    }),
    script: [S('x', 11), E('SM_EVT_SIG_GO'), E('SM_EVT_SIG_GO'), T, S('x', 0), T, S('x', 11), T],
  },
  ...([['after(30 ms)', 10], ['after(3 tick)', 10], ['after(1 sec)', 250], ['after(2 s)', 500]] as const).map(([expression, tickMs]) => ({
    name: `time trigger ${expression} at tick ${tickMs} ms`,
    model: chart({
      tickMs,
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t_time', 'A', 'B', { trigger: time(expression) }), tr('t_back', 'B', 'A', { condition: 'go' })],
    }),
    script: [...ticks(5), S('go', true), T, S('go', false), ...ticks(4)],
  })),
  {
    name: 'event wake-ups do not advance time',
    model: chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t_time', 'A', 'B', { trigger: time('after(30 ms)') }), tr('t_unused', 'B', 'A', { trigger: signal('Poke') })],
    }),
    script: [...Array.from({ length: 10 }, () => E('SM_EVT_SIG_POKE')), T, T, T, E('SM_EVT_SIG_POKE'), T],
  },
  {
    name: 'at(20 ms) fires only when the state time equals the threshold, combined with the guard',
    model: chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t_at', 'A', 'B', { trigger: time('at(20 ms)'), condition: 'go' })],
    }),
    script: [T, T, S('go', true), ...ticks(5), R, S('go', true), T, T, T],
  },
  {
    name: 'guarded after() (legacy and-mode) on a trigger with a guard',
    model: chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t_time', 'A', 'B', { trigger: time('after(20 ms)'), condition: 'go' })],
    }),
    script: [...ticks(4), S('go', true), T],
  },
  {
    name: 'outer (parent) transitions before inner (child) ones',
    model: chart({
      states: [
        st('P', { autostart: true, entry: 'count = count + 1;', during: 'x = x + 1;' }),
        st('Q', { priority: 2 }),
        st('C', { parentId: 'P', autostart: true, during: 'x = x + 10;' }),
        st('D', { parentId: 'P', priority: 2 }),
      ],
      transitions: [
        tr('t_parent', 'P', 'Q', { trigger: signal('Go'), action: 'total = 1;' }),
        tr('t_child', 'C', 'D', { trigger: signal('Go'), action: 'total = 2;' }),
        tr('t_child_only', 'C', 'D', { trigger: signal('Inner'), action: 'total = 3;', order: 2 }),
      ],
    }),
    script: [T, E('SM_EVT_SIG_INNER'), T, R, E('SM_EVT_SIG_GO'), T],
  },
  {
    name: 'multi-level exit innermost-first and entry outermost-first on an event',
    model: chart({
      states: [
        st('TOP1', { autostart: true, exit: 'total = total * 10 + 3;' }),
        st('TOP2', { priority: 2, entry: 'total = total * 10 + 4;' }),
        st('MID1', { parentId: 'TOP1', autostart: true, exit: 'total = total * 10 + 2;' }),
        st('LEAF1', { parentId: 'MID1', autostart: true, exit: 'total = total * 10 + 1;' }),
        st('MID2', { parentId: 'TOP2', autostart: true, entry: 'total = total * 10 + 5;' }),
        st('LEAF2A', { parentId: 'MID2', autostart: true, entry: 'total = total * 10 + 7;' }),
        st('LEAF2B', { parentId: 'MID2', priority: 2, entry: 'total = total * 10 + 6;' }),
      ],
      transitions: [tr('t_cross', 'LEAF1', 'LEAF2B', { trigger: signal('Go'), action: 'total = total * 10 + 9;' })],
    }),
    script: [T, E('SM_EVT_SIG_GO'), T],
  },
  {
    name: 'an event is broadcast to every parallel region in execution order',
    model: chart({
      states: [
        st('P', { autostart: true }),
        st('R1', { parentId: 'P', priority: 1 }),
        st('R2', { parentId: 'P', priority: 2 }),
        st('A1', { parentId: 'R1', autostart: true, during: 'count = count + 1;' }),
        st('B1', { parentId: 'R1', priority: 2 }),
        st('A2', { parentId: 'R2', autostart: true, during: 'count = count + 10;' }),
        st('B2', { parentId: 'R2', priority: 2 }),
      ],
      andParents: ['P'],
      transitions: [
        tr('t_r2', 'A2', 'B2', { trigger: signal('Go'), action: 'total = total * 10 + 2;' }),
        tr('t_r1', 'A1', 'B1', { trigger: signal('Go'), action: 'total = total * 10 + 1;' }),
        tr('t_r1_only', 'B1', 'A1', { trigger: signal('Left') }),
      ],
    }),
    script: [T, E('SM_EVT_SIG_LEFT'), E('SM_EVT_SIG_GO'), E('SM_EVT_SIG_LEFT'), T, E('SM_EVT_SIG_GO')],
  },
  {
    name: 'internal vs external self-transition on events',
    model: chart({
      states: [st('S', { autostart: true, entry: 'count = count + 1;', exit: 'x = x + 1;', during: 'total = total + 1000;' })],
      transitions: [
        tr('t_internal', 'S', 'S', { trigger: signal('Ping'), isInternal: true, type: 'internal', action: 'total = total + 1;' }),
        tr('t_external', 'S', 'S', { trigger: signal('Pong'), order: 2, action: 'total = total + 100;' }),
      ],
    }),
    script: [T, T, E('SM_EVT_SIG_PING'), T, E('SM_EVT_SIG_PONG'), T, E('SM_EVT_SIG_PING')],
  },
  { name: 'shallow history through event-triggered exit and re-entry', model: historyViaEvents('shallow'), script: historyScript(true) },
  { name: 'deep history through event-triggered exit and re-entry', model: historyViaEvents('deep'), script: historyScript(true) },
  {
    name: 'X-Bridges state: entered by an event, dataflow on ticks only, memory reset on re-entry',
    model: xbChart(),
    script: [T, E('SM_EVT_SIG_START'), T, T, E('SM_EVT_SIG_START'), E('SM_EVT_SIG_STOP'), E('SM_EVT_SIG_START'), T],
  },
  // Trigger-less charts: parity must hold before and after SIM1 (controls).
  {
    name: 'control: trigger-less guards',
    model: triggerlessSignalChart(),
    script: [T, S('go', true), T, T, S('go', false), T, S('x', 6), T, T],
  },
  { name: 'control: trigger-less deep history', model: historyFixture('deep'), script: historyScript(false) },
  { name: 'control: trigger-less shallow history', model: historyFixture('shallow'), script: historyScript(false) },
];

// ---------------------------------------------------------------------------------------------------------------
// Observation: one snapshot after init and after every step
// ---------------------------------------------------------------------------------------------------------------

interface Snapshot {
  active: string[];
  data: Record<string, number>;
  timers: Record<string, number>;
}

const describeStep = (step: Step | undefined): string => {
  if (step === undefined) return 'init';
  switch (step.kind) {
    case 'tick': return 'tick';
    case 'event': return step.event;
    case 'set': return `${step.variable}=${String(step.value)}`;
    case 'reset': return 'reset';
  }
};

const runSimulator = (testCase: ParityCase): Snapshot[] => {
  const session = createSession(testCase.model, testCase.signalNames);
  const snapshot = (frame: SemanticTraceFrame): Snapshot => {
    expect(frame.error, 'simulator error').toBeNull();
    const data: Record<string, number> = {};
    for (const variable of testCase.model.variables) data[variable.name] = Number(frame.data[variable.id]);
    const timers: Record<string, number> = {};
    for (const id of frame.activeStateIds) timers[id] = frame.stateTimersMs[id];
    return { active: [...frame.activeStateIds].sort(), data, timers };
  };
  const out: Snapshot[] = [snapshot(session.initialFrame)];
  let last = session.initialFrame;
  for (const step of testCase.script) {
    switch (step.kind) {
      case 'tick': last = adapter.stepAppSimulationSession(session, session.ir.tickMs); break;
      case 'event': last = dispatchEvent(session, step.event); break;
      case 'reset': last = resetRuntime(session.runtime); break;
      case 'set': {
        adapter.setSessionVariableValue(session, step.variable, step.value);
        last = { ...last, data: { ...last.data, [step.variable]: session.runtime.data[step.variable] } };
        break;
      }
    }
    out.push(snapshot(last));
  }
  return out;
};

const gccAvailable = (() => {
  try {
    execFileSync('gcc', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();

const workspaces: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  while (workspaces.length > 0) workspaces.pop()!.cleanup();
});

type GeneratedFile = { name: string; content: string };
type GenerateResult = { files: GeneratedFile[]; errors: Array<{ id: string; message: string }> };
const generate = generateMISRACCode as unknown as (chart: unknown, options?: { signalNames?: SignalNames }) => GenerateResult;

const runGeneratedC = (testCase: ParityCase, label: string): Snapshot[] => {
  const result = generate(JSON.parse(JSON.stringify(testCase.model)), testCase.signalNames ? { signalNames: testCase.signalNames } : undefined);
  expect(result.errors.map((error) => `${error.id}: ${error.message}`)).toEqual([]);
  const flat = result.files.filter((file) => !file.name.includes('/') && /\.(c|h)$/.test(file.name));
  const config = flat.find((file) => file.name === 'sm_config.h')!.content;
  const enumByStateId = new Map<string, string>();
  for (const match of config.matchAll(/Model ID: (\S+) \| C enum: (SM_ST_\w+)/g)) enumByStateId.set(match[1], match[2]);
  const stateIds = testCase.model.states.map((state) => state.id);
  for (const id of stateIds) expect(enumByStateId.has(id), `C enum of state ${id}`).toBe(true);
  const dump = [
    'static void dump(const ADIA_Instance_t *inst)',
    '{',
    '    printf("SNAP");',
    ...stateIds.map((id) => {
      const name = enumByStateId.get(id)!;
      return `    printf("|S:${id}=%d:%lu", SM_IsStateActive(inst, ${name}) ? 1 : 0, (unsigned long)inst->state_timers[${name}_IDX]);`;
    }),
    ...testCase.model.variables.map((variable) => `    printf("|D:${variable.name}=%.9g", (double)inst->data.${variable.name});`),
    '    printf("|E:%d\\n", (int)SM_GetError(inst));',
    '}',
  ].join('\n');
  const body = testCase.script.map((step) => {
    switch (step.kind) {
      case 'tick': return '    (void)SM_Step(&inst, SM_TICK_MS);\n    dump(&inst);';
      case 'event': return `    (void)SM_Dispatch(&inst, ${step.event});\n    dump(&inst);`;
      case 'reset': return '    (void)SM_Reset(&inst);\n    dump(&inst);';
      case 'set': {
        const value = typeof step.value === 'boolean' ? (step.value ? 'true' : 'false') : `${step.value}`;
        return `    inst.data.${step.variable} = ${value};\n    dump(&inst);`;
      }
    }
  }).join('\n');
  const harness = `#include <stdio.h>
#include <stdbool.h>
#include "sm_core.h"

${dump}

int main(void)
{
    ADIA_Instance_t inst;
    (void)SM_Init(&inst);
    dump(&inst);
${body}
    return 0;
}
`;
  const workspace = createGeneratedCodeTestWorkspace(`simparity-${label}`);
  workspaces.push(workspace);
  for (const file of flat) writeFileSync(join(workspace.directory, file.name), file.content);
  writeFileSync(join(workspace.directory, 'harness.c'), harness);
  const sources = flat
    .filter((file) => file.name.endsWith('.c'))
    .filter((file) => file.name !== 'sm_host_test.c' && file.name !== 'mcal_dio_test_stubs.c')
    .map((file) => file.name);
  const exe = join(workspace.directory, 'harness.out');
  try {
    execFileSync('gcc', ['-std=c99', '-Wall', '-Wextra', '-I.', ...sources, 'harness.c', '-o', exe, '-lm'], { cwd: workspace.directory, stdio: 'pipe' });
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? String(error);
    throw new Error(`[${label}] compilation failed:\n${stderr.slice(0, 4000)}`);
  }
  const output = execFileSync(exe, [], { cwd: workspace.directory, stdio: 'pipe' }).toString();
  return output.split(/\r?\n/).filter((line) => line.startsWith('SNAP')).map((line) => {
    const snap: Snapshot = { active: [], data: {}, timers: {} };
    for (const field of line.split('|').slice(1)) {
      const [tag, rest] = [field.slice(0, 2), field.slice(2)];
      if (tag === 'S:') {
        const [id, values] = rest.split('=');
        const [active, timer] = values.split(':');
        if (active === '1') {
          snap.active.push(id);
          snap.timers[id] = Number(timer);
        }
      } else if (tag === 'D:') {
        const [name, value] = rest.split('=');
        snap.data[name] = Number(value);
      } else if (tag === 'E:') {
        expect(rest, 'generated C error code').toBe('0');
      }
    }
    snap.active.sort();
    return snap;
  });
};

const close = (left: number, right: number): boolean =>
  left === right || Math.abs(left - right) <= 1e-6 + 1e-5 * Math.max(Math.abs(left), Math.abs(right));

const compareRuns = (testCase: ParityCase, sim: Snapshot[], c: Snapshot[]): string[] => {
  const differences: string[] = [];
  expect(c.length, 'C snapshots').toBe(testCase.script.length + 1);
  expect(sim.length, 'simulator snapshots').toBe(testCase.script.length + 1);
  for (let i = 0; i < c.length; i += 1) {
    const where = `after step ${i} (${describeStep(testCase.script[i - 1])})`;
    if (JSON.stringify(sim[i].active) !== JSON.stringify(c[i].active)) {
      differences.push(`${where}: active sim=[${sim[i].active.join(',')}] C=[${c[i].active.join(',')}]`);
    }
    for (const name of Object.keys(c[i].data)) {
      if (!close(sim[i].data[name], c[i].data[name])) differences.push(`${where}: ${name} sim=${sim[i].data[name]} C=${c[i].data[name]}`);
    }
    for (const id of c[i].active) {
      if (sim[i].timers[id] !== undefined && sim[i].timers[id] !== c[i].timers[id]) {
        differences.push(`${where}: timer ${id} sim=${sim[i].timers[id]} C=${c[i].timers[id]}`);
      }
    }
  }
  return differences;
};

// ---------------------------------------------------------------------------------------------------------------
// 1. Differential parity: simulator == generated C
// ---------------------------------------------------------------------------------------------------------------

describe('simulator parity — simulator and generated C behave identically (differential)', () => {
  PARITY_CORPUS().forEach((testCase, index) => {
    it.skipIf(!gccAvailable)(testCase.name, () => {
      const c = runGeneratedC(testCase, `case${index}`);
      const sim = runSimulator(testCase);
      expect(compareRuns(testCase, sim, c)).toEqual([]);
    }, 60_000);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 2. Simulator event API
// ---------------------------------------------------------------------------------------------------------------

describe('simulator parity — event API of the simulation session', () => {
  it('lists the chart events with their C enumerator, kind and source name (sorted as in sm_config.h)', () => {
    const session = createSession(signalChart(), SIGNALS);
    expect(listEvents(session)).toEqual([
      { enumName: 'SM_EVT_SIG_BACK', kind: 'signal', sourceName: 'Back' },
      { enumName: 'SM_EVT_SIG_GO', kind: 'signal', sourceName: 'Go' },
      { enumName: 'SM_EVT_CALL_START', kind: 'call', sourceName: 'start' },
    ]);
  });

  it('lists no events for a trigger-less chart and for a chart with only change / time triggers', () => {
    expect(listEvents(createSession(triggerlessSignalChart()))).toEqual([]);
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t_change', 'A', 'B', { trigger: change('when(x > 10)') }), tr('t_time', 'B', 'A', { trigger: time('after(30 ms)') })],
    });
    expect(listEvents(createSession(model))).toEqual([]);
  });

  it('rejects an unknown event or SM_EVT_NONE without changing the configuration or latching an error', () => {
    const session = createSession(signalChart(), SIGNALS);
    expect(() => dispatchEvent(session, 'SM_EVT_SIG_NOPE')).toThrow();
    expect(() => dispatchEvent(session, 'SM_EVT_NONE')).toThrow();
    expect(session.runtime.error).toBeNull();
    expect(session.runtime.data.count).toBe(0);
    const frame = dispatchEvent(session, 'SM_EVT_SIG_GO');
    expect(frame.activeStateIds).toEqual(['B']);
  });

  it('an event wake-up records the fired transition in the trace frame (as a tick does) and does not advance time', () => {
    const session = createSession(signalChart(), SIGNALS);
    adapter.stepAppSimulationSession(session, session.ir.tickMs);
    const frame = dispatchEvent(session, 'SM_EVT_SIG_GO');
    expect(frame.actions).toContain('transition:t_go');
    expect(frame.elapsedMs).toBe(0);
    const update = adapter.traceFrameToAppUpdate(frame, session.ir);
    expect(update.traceEvents.map((event) => event.transitionId)).toEqual(['t_go']);
  });

  it('a latched error is reported, not cleared, by an event wake-up', () => {
    const session = createSession(signalChart(), SIGNALS);
    adapter.stepAppSimulationSession(session, -1);
    expect(session.runtime.error).not.toBeNull();
    const frame = dispatchEvent(session, 'SM_EVT_SIG_GO');
    expect(frame.error).not.toBeNull();
    expect(frame.activeStateIds).not.toContain('B');
  });

  it('refuses to simulate a chart whose triggers the generator rejects (same validator, same signal names)', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t', 'A', 'B', { trigger: signal('6f1c-uuid') })],
    });
    expect(() => createSession(model)).toThrow(/TRIGGER_SIGNAL_UNRESOLVED/);
    expect(() => createSession(model, new Map([['6f1c-uuid', 'Go']]))).not.toThrow();
    const bad = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t', 'A', 'B', { trigger: time('after(15 ms)') })],
    });
    expect(() => createSession(bad)).toThrow(/TRIGGER_TIME_NOT_TICK_MULTIPLE/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 3. Trigger-less charts: simulator behaviour unchanged vs. the baseline interpreter
// ---------------------------------------------------------------------------------------------------------------

const BASELINE_PATH = join(__dirname, '__fixtures__', 'smSimulator.triggerless-baseline.json');
const BASELINE_STEPS = 40;

/** Deterministic script: before tick k, boolean variable i (sorted by id) is set to ((k + i) % 4 < 2). */
const triggerlessTrace = (model: AnyStateMachineModel): string[] => {
  let session: Session;
  try {
    session = createSession(model);
  } catch (error) {
    return [`throws:${error instanceof Error ? error.message : String(error)}`];
  }
  const boolIds = Object.values(session.ir.variables)
    .filter((variable) => typeof session.runtime.data[variable.id] === 'boolean')
    .map((variable) => variable.id)
    .sort();
  const hash = (frame: SemanticTraceFrame): string => createHash('sha256').update(JSON.stringify({
    active: frame.activeStateIds,
    actions: frame.actions,
    data: frame.data,
    timers: frame.stateTimersMs,
    history: frame.history,
    xBridges: frame.xBridges,
    error: frame.error,
  })).digest('hex').slice(0, 16);
  const hashes = [hash(session.initialFrame)];
  for (let k = 0; k < BASELINE_STEPS; k += 1) {
    boolIds.forEach((id, i) => adapter.setSessionVariableValue(session, id, (k + i) % 4 < 2));
    hashes.push(hash(adapter.stepAppSimulationSession(session, session.ir.tickMs)));
  }
  hashes.push(hash(resetRuntime(session.runtime)));
  return hashes;
};

describe('simulator parity — trigger-less charts are unchanged', () => {
  it('produces the baseline trace (hash per step) for every trigger-less corpus chart', () => {
    const current = Object.fromEntries(triggerlessCorpus().map(({ name, model }) => [name, triggerlessTrace(model)]));
    if (process.env.ADIA_WRITE_SIM_BASELINE === '1' && !existsSync(BASELINE_PATH)) {
      writeFileSync(BASELINE_PATH, `${JSON.stringify({
        note: 'Captured from the unmodified simulator (smAppAdapter/smInterpreter) before SIM1; never regenerate.',
        steps: BASELINE_STEPS,
        entries: current,
      }, null, 1)}\n`);
    }
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as { entries: Record<string, string[]> };
    expect(Object.keys(current).sort()).toEqual(Object.keys(baseline.entries).sort());
    const mismatches: string[] = [];
    for (const [name, hashes] of Object.entries(baseline.entries)) {
      const index = hashes.findIndex((value, i) => current[name][i] !== value);
      if (index >= 0 || hashes.length !== current[name].length) mismatches.push(`${name} first differs at step ${index}`);
    }
    expect(mismatches).toEqual([]);
  }, 120_000);
});
