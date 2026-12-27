/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-13-sm-event-triggers.md, §8 "Simulator parity" (SIM2 follow-up, verifier
 * defects D1 and D2).
 *
 * D1 — events raised while the simulation runs are queued and must be dispatched exactly once, in click order,
 *      before the next tick. Start and Reset discard pending events (they belong to the old run). Pause FLUSHES
 *      them: the events the user raised before pausing are dispatched at pause, in click order (they are not lost
 *      and do not leak into a later Step). A raise while paused is dispatched at once, never before older queued
 *      events.
 * D2 — the simulator event list is derived from the chart and the repository signal names, without a simulation
 *      session: the buttons are there before the first Run / Step, and follow every chart or signal edit.
 *
 * Required module: src/components/statemachine/simulationEventQueue.ts (pure, no React), exporting
 *
 *   createSimulationEventQueue(): {
 *     raise(enumName: string, running: boolean): string[];  // events to dispatch NOW, in order
 *                                                           //   running: [] (event queued)
 *                                                           //   paused:  older pending events, then enumName
 *     takeBeforeTick(): string[];   // drains the queue (FIFO); a second call returns []
 *     pause(): string[];            // drains the queue for dispatch at pause (flush)
 *     start(): void;                // discards pending events
 *     reset(): void;                // discards pending events (also used when the chart changes)
 *     pending(): readonly string[]; // snapshot of the queue
 *   }
 *   listChartSimulationEvents(model, { signalNames? }): { enumName; kind: 'signal' | 'call'; sourceName }[]
 *     — the same list listAppSimulationEvents(session) gives for that chart; [] for trigger-less charts; never throws.
 *
 * App.tsx must use both (source-level checks below). The module is loaded dynamically so that a missing module
 * fails these tests, not the whole file.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { StateData, TransitionData, VariableDef } from '../../types/sm_types';
import * as adapter from '../../utils/stateMachine/smAppAdapter';
import { CURRENT_SM_SCHEMA_VERSION, defaultSMVerificationConfig, type StateMachineModelV5 } from '../../utils/stateMachine/smModel';

type SimEvent = { enumName: string; kind: 'signal' | 'call'; sourceName: string };
interface SimulationEventQueue {
  raise(enumName: string, running: boolean): string[];
  takeBeforeTick(): string[];
  pause(): string[];
  start(): void;
  reset(): void;
  pending(): readonly string[];
}
interface QueueModule {
  createSimulationEventQueue: () => SimulationEventQueue;
  listChartSimulationEvents: (model: unknown, options?: { signalNames?: ReadonlyMap<string, string> }) => SimEvent[];
}

const MODULE = './simulationEventQueue';
const load = async (): Promise<QueueModule> => {
  const module = await import(/* @vite-ignore */ MODULE) as Partial<QueueModule>;
  if (typeof module.createSimulationEventQueue !== 'function') throw new Error('D1 missing: createSimulationEventQueue export');
  if (typeof module.listChartSimulationEvents !== 'function') throw new Error('D2 missing: listChartSimulationEvents export');
  return module as QueueModule;
};

// ---------------------------------------------------------------------------------------------------------------
// Charts (only what the state machine editor can create)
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
const variables = (): VariableDef[] => [{ id: 'go', name: 'go', type: 'bool', initialValue: 'false', currentValue: false, visibleInScope: true }];

const flatChart = (transitions: TransitionData[]): StateMachineModelV5 => ({
  schemaVersion: CURRENT_SM_SCHEMA_VERSION,
  tickMs: 10,
  states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
  junctions: [],
  transitions,
  variables: variables(),
  layers: [{ id: 'root', name: 'root', parentStateId: null, decomposition: 'OR', stateIds: ['A', 'B', 'C'], transitionIds: transitions.map((t) => t.id), junctionIds: [] }],
  safetyMode: false,
  verification: defaultSMVerificationConfig(),
});

const triggeredTransitions = (): TransitionData[] => [
  tr('t_go', 'A', 'B', { trigger: { kind: 'signal', signalId: 'sig-go' } }),
  tr('t_back', 'B', 'A', { trigger: { kind: 'signal', signalId: 'sig-back' } }),
  tr('t_start', 'A', 'C', { trigger: { kind: 'call', operationId: 'start' }, order: 2 }),
];
const triggeredChart = () => flatChart(triggeredTransitions());
const SIGNALS = new Map([['sig-go', 'Go'], ['sig-back', 'Back']]);

const sessionEvents = (model: StateMachineModelV5, signalNames?: ReadonlyMap<string, string>): SimEvent[] => {
  const session = (adapter.createAppSimulationSession as unknown as (m: unknown, mappings?: unknown, options?: unknown) => adapter.AppSimulationSession)(
    JSON.parse(JSON.stringify(model)), undefined, signalNames === undefined ? undefined : { signalNames });
  return [...adapter.listAppSimulationEvents(session)];
};

// ---------------------------------------------------------------------------------------------------------------
// D1 — queue semantics
// ---------------------------------------------------------------------------------------------------------------

describe('simulation event queue (D1)', () => {
  it('while running: events are queued, then dispatched FIFO exactly once before the next tick', async () => {
    const { createSimulationEventQueue } = await load();
    const queue = createSimulationEventQueue();
    expect(queue.raise('SM_EVT_SIG_GO', true)).toEqual([]);
    expect(queue.raise('SM_EVT_SIG_BACK', true)).toEqual([]);
    expect(queue.raise('SM_EVT_SIG_GO', true)).toEqual([]);
    expect(queue.pending()).toEqual(['SM_EVT_SIG_GO', 'SM_EVT_SIG_BACK', 'SM_EVT_SIG_GO']);
    expect(queue.takeBeforeTick()).toEqual(['SM_EVT_SIG_GO', 'SM_EVT_SIG_BACK', 'SM_EVT_SIG_GO']);
    expect(queue.takeBeforeTick()).toEqual([]);
    expect(queue.pending()).toEqual([]);
  });

  it('an event raised after the queue was taken for a tick goes to the next tick (not lost, not duplicated)', async () => {
    const { createSimulationEventQueue } = await load();
    const queue = createSimulationEventQueue();
    queue.raise('SM_EVT_SIG_GO', true);
    expect(queue.takeBeforeTick()).toEqual(['SM_EVT_SIG_GO']);
    queue.raise('SM_EVT_SIG_BACK', true);
    expect(queue.takeBeforeTick()).toEqual(['SM_EVT_SIG_BACK']);
    expect(queue.takeBeforeTick()).toEqual([]);
  });

  it('pending() is a snapshot: mutating it does not change the queue', async () => {
    const { createSimulationEventQueue } = await load();
    const queue = createSimulationEventQueue();
    queue.raise('SM_EVT_SIG_GO', true);
    const snapshot = queue.pending() as string[];
    try { snapshot.push('SM_EVT_SIG_BACK'); } catch { /* frozen is fine */ }
    expect(queue.takeBeforeTick()).toEqual(['SM_EVT_SIG_GO']);
  });

  it('start discards events of the previous run', async () => {
    const { createSimulationEventQueue } = await load();
    const queue = createSimulationEventQueue();
    queue.raise('SM_EVT_SIG_GO', true);
    queue.start();
    expect(queue.pending()).toEqual([]);
    expect(queue.takeBeforeTick()).toEqual([]);
  });

  it('reset discards pending events', async () => {
    const { createSimulationEventQueue } = await load();
    const queue = createSimulationEventQueue();
    queue.raise('SM_EVT_SIG_GO', true);
    queue.raise('SM_EVT_SIG_BACK', true);
    queue.reset();
    expect(queue.pending()).toEqual([]);
    expect(queue.takeBeforeTick()).toEqual([]);
  });

  it('pause flushes pending events (FIFO) for dispatch at pause; nothing leaks into a later step', async () => {
    const { createSimulationEventQueue } = await load();
    const queue = createSimulationEventQueue();
    queue.raise('SM_EVT_SIG_GO', true);
    queue.raise('SM_EVT_SIG_BACK', true);
    expect(queue.pause()).toEqual(['SM_EVT_SIG_GO', 'SM_EVT_SIG_BACK']);
    expect(queue.pause()).toEqual([]);
    expect(queue.takeBeforeTick()).toEqual([]);
  });

  it('a paused raise is dispatched at once, never before older queued events', async () => {
    const { createSimulationEventQueue } = await load();
    const queue = createSimulationEventQueue();
    expect(queue.raise('SM_EVT_SIG_GO', false)).toEqual(['SM_EVT_SIG_GO']);
    expect(queue.pending()).toEqual([]);
    // an event still queued from the run (e.g. the pause flush could not run) goes first
    queue.raise('SM_EVT_SIG_BACK', true);
    expect(queue.raise('SM_EVT_CALL_START', false)).toEqual(['SM_EVT_SIG_BACK', 'SM_EVT_CALL_START']);
    expect(queue.pending()).toEqual([]);
    expect(queue.takeBeforeTick()).toEqual([]);
  });

  it('queues are independent', async () => {
    const { createSimulationEventQueue } = await load();
    const first = createSimulationEventQueue();
    const second = createSimulationEventQueue();
    first.raise('SM_EVT_SIG_GO', true);
    expect(second.pending()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// D2 — event list from the chart, without a session
// ---------------------------------------------------------------------------------------------------------------

describe('simulation event list from the chart (D2)', () => {
  it('equals the session event list (enumerator, kind, source name, order)', async () => {
    const { listChartSimulationEvents } = await load();
    const expected = sessionEvents(triggeredChart(), SIGNALS);
    expect(expected).toEqual([
      { enumName: 'SM_EVT_SIG_BACK', kind: 'signal', sourceName: 'Back' },
      { enumName: 'SM_EVT_SIG_GO', kind: 'signal', sourceName: 'Go' },
      { enumName: 'SM_EVT_CALL_START', kind: 'call', sourceName: 'start' },
    ]);
    expect(listChartSimulationEvents(triggeredChart(), { signalNames: SIGNALS })).toEqual(expected);
  });

  it('is empty for a trigger-less chart and for a chart with only change / time triggers', async () => {
    const { listChartSimulationEvents } = await load();
    expect(listChartSimulationEvents(flatChart([tr('t', 'A', 'B', { condition: 'go' })]), { signalNames: SIGNALS })).toEqual([]);
    expect(listChartSimulationEvents(flatChart([
      tr('t_change', 'A', 'B', { trigger: { kind: 'change', expression: 'when(go)' } }),
      tr('t_time', 'B', 'A', { trigger: { kind: 'time', expression: 'after(30 ms)' } }),
    ]))).toEqual([]);
  });

  it('follows chart edits: adding and removing a triggered transition', async () => {
    const { listChartSimulationEvents } = await load();
    const base = [tr('t_go', 'A', 'B', { trigger: { kind: 'signal', signalId: 'sig-go' } })];
    expect(listChartSimulationEvents(flatChart(base), { signalNames: SIGNALS }).map((e) => e.enumName)).toEqual(['SM_EVT_SIG_GO']);
    const added = [...base, tr('t_stop', 'B', 'C', { trigger: { kind: 'call', operationId: 'stop' } })];
    expect(listChartSimulationEvents(flatChart(added), { signalNames: SIGNALS }).map((e) => e.enumName)).toEqual(['SM_EVT_SIG_GO', 'SM_EVT_CALL_STOP']);
    expect(listChartSimulationEvents(flatChart([]), { signalNames: SIGNALS })).toEqual([]);
  });

  it('follows signal edits: a renamed repository signal renames the event', async () => {
    const { listChartSimulationEvents } = await load();
    const renamed = new Map([['sig-go', 'Launch'], ['sig-back', 'Back']]);
    const events = listChartSimulationEvents(triggeredChart(), { signalNames: renamed });
    expect(events).toEqual(sessionEvents(triggeredChart(), renamed));
    expect(events.map((e) => e.sourceName)).toContain('Launch');
    expect(events.map((e) => e.enumName)).toContain('SM_EVT_SIG_LAUNCH');
    expect(events.map((e) => e.enumName)).not.toContain('SM_EVT_SIG_GO');
  });

  it('never throws, even for a chart the simulator would reject', async () => {
    const { listChartSimulationEvents } = await load();
    const broken = flatChart([tr('t', 'A', 'B', { trigger: { kind: 'signal', signalId: '6f1c-uuid' } })]);
    expect(() => listChartSimulationEvents(broken)).not.toThrow();
    expect(() => listChartSimulationEvents({ ...flatChart([]), states: [] })).not.toThrow();
  });

  it('does not mutate the chart', async () => {
    const { listChartSimulationEvents } = await load();
    const model = triggeredChart();
    const before = JSON.stringify(model);
    listChartSimulationEvents(model, { signalNames: SIGNALS });
    expect(JSON.stringify(model)).toBe(before);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// App wiring (App.tsx cannot be rendered in tests: source-level checks)
// ---------------------------------------------------------------------------------------------------------------

const appSource = (): string => readFileSync(join(__dirname, '..', '..', 'App.tsx'), 'utf8');

/** Body of `const <name> = useCallback(` up to the next top-level `const` of the component. */
const callbackBody = (app: string, name: string): string => {
  const start = app.indexOf(`const ${name} = useCallback(`);
  expect(start, `App.tsx declares ${name}`).toBeGreaterThanOrEqual(0);
  const end = app.indexOf('\n  const ', start + 1);
  return app.slice(start, end < 0 ? undefined : end);
};

describe('App uses the event queue and the chart event list', () => {
  it('imports both from the module', () => {
    const app = appSource();
    expect(app).toMatch(/import \{[^}]*\bcreateSimulationEventQueue\b[^}]*\} from '\.\/components\/statemachine\/simulationEventQueue'/);
    expect(app).toMatch(/import \{[^}]*\blistChartSimulationEvents\b[^}]*\} from '\.\/components\/statemachine\/simulationEventQueue'/);
  });

  it('keeps no ad-hoc pending-event array', () => {
    expect(appSource()).not.toMatch(/pendingSimulationEventsRef/);
  });

  it('start and reset discard pending events; pause flushes them; ticks take them first; raise goes through the queue', () => {
    const app = appSource();
    expect(callbackBody(app, 'startSimulation')).toMatch(/\.start\(\)/);
    expect(callbackBody(app, 'resetSimulation')).toMatch(/\.reset\(\)/);
    const pause = callbackBody(app, 'pauseSimulation');
    expect(pause).toMatch(/\.pause\(\)/);
    expect(pause).toMatch(/dispatchAppSimulationEvent\(/);
    const step = callbackBody(app, 'simulationStep');
    expect(step).toMatch(/\.takeBeforeTick\(\)/);
    expect(step.indexOf('.takeBeforeTick()')).toBeLessThan(step.indexOf('runAppSimulationTick('));
    expect(callbackBody(app, 'raiseSimulationEvent')).toMatch(/\.raise\(\s*enumName\s*,\s*isRunning\s*\)/);
  });

  it('the event list is derived from the chart and the signal names, not from a session', () => {
    const app = appSource();
    expect(app).toMatch(/useMemo\(\s*\(\)\s*=>\s*listChartSimulationEvents\(/);
    const memo = app.slice(app.search(/useMemo\(\s*\(\)\s*=>\s*listChartSimulationEvents\(/));
    expect(memo.slice(0, 600)).toMatch(/\bsignalNames\b/);
    expect(app).not.toMatch(/setSimulationEvents\(/);
    expect(app).toMatch(/<SimulationEventControls\b[^>]*\bevents=\{simulationEvents\}/);
  });
});
