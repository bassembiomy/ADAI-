/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-13-sm250-scenario.md § "Real-time simulation".
 *
 * Real-time pacing must not change results: SM250_Scenario.adia driven through the app adapter by the real-time
 * scheduler (fake clock, jittered frames, a long frame that hits the cap, events clicked while running) is in exactly
 * the state of the same model stepped tick by tick — same active states, same variables — with every queued event
 * dispatched before the tick it was raised for, in click order (the app's SimulationEventQueue). Each engine step is
 * one tick of tickMs: ticks are never merged into one longer step.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadCanonicalSysmlProject } from '../../services/sysmlCommandGateway';
import { projectStateEndpoints } from '../../engine/sysml/workers/projectIoPayload';
import { createSimulationEventQueue } from '../../components/statemachine/simulationEventQueue';
import {
  createAppSimulationSession,
  dispatchAppSimulationEvent,
  stepAppSimulationSession,
  type AppSimulationSession,
} from './smAppAdapter';
import { createSimRealTimeScheduler } from './simRealTimeScheduler';

const FILE = resolve(__dirname, '../../..', 'SM250_Scenario.adia');
const project = JSON.parse(readFileSync(FILE, 'utf8'));
const repo = loadCanonicalSysmlProject(project, { externalEndpoints: projectStateEndpoints(project.states) }).repository;
const signalNames = new Map(
  Object.values(repo.definitions).filter((d: any) => d.kind === 'signal').map((d: any) => [d.id, d.name] as [string, string]),
);
const TICK_MS: number = project.tickMs;
const newSession = () => createAppSimulationSession(project as never, [], { signalNames });

/** Events clicked while running, at wall times (ms after Start), in click order. */
const CLICKS: { at: number; name: string }[] = [
  { at: 803.4, name: 'SM_EVT_SIG_IGNITIONON' },
  { at: 803.9, name: 'SM_EVT_SIG_DOORBUTTON' }, // same frame as the previous one: click order kept
  { at: 2_410, name: 'SM_EVT_SIG_DRIVEREQUEST' },
  { at: 6_000.2, name: 'SM_EVT_SIG_HORNPRESSED' },
  { at: 9_120, name: 'SM_EVT_SIG_FAULTDETECTED' },
  { at: 9_121, name: 'SM_EVT_SIG_FAULTCLEARED' },
  { at: 12_500, name: 'SM_EVT_CALL_REQUESTRECALIBRATION' },
  { at: 15_007, name: 'SM_EVT_SIG_PARKREQUEST' },
  { at: 17_333, name: 'SM_EVT_SIG_CHARGERPLUGGED' },
  { at: 19_990, name: 'SM_EVT_CALL_REQUESTSHUTDOWN' },
];

const rng = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Frame times (ms after Start) for 20 s of wall time: 5..40 ms frames, optionally one 900 ms stall. */
const frameTimes = (seed: number, stallAt?: number): number[] => {
  const r = rng(seed);
  const times: number[] = [];
  let now = 0;
  while (now < 20_000) {
    now += stallAt !== undefined && now < stallAt && now + 40 >= stallAt ? 900 : 5 + r() * 35;
    times.push(now);
  }
  return times;
};

interface Snapshot { ticks: number; active: string[]; data: string }
const snap = (s: AppSimulationSession, ticks: number, active: readonly string[]): Snapshot => ({
  ticks, active: [...active].sort(), data: JSON.stringify(s.runtime.data),
});

/** The run loop the app must perform each frame: ticks due → for each tick, queued events then one step. */
const realTimeRun = (times: number[]) => {
  const session = newSession();
  const scheduler = createSimRealTimeScheduler({ tickMs: TICK_MS });
  const queue = createSimulationEventQueue();
  queue.start();
  scheduler.start(0);
  let ticks = 0;
  let active: readonly string[] = session.initialFrame.activeStateIds;
  const elapsedArgs = new Set<number>();
  const dispatched: { beforeTick: number; name: string }[] = [];
  const snapshots: Snapshot[] = [];
  let prev = 0;
  let slowFrames = 0;
  for (const now of times) {
    for (const c of CLICKS) if (c.at > prev && c.at <= now) expect(queue.raise(c.name, true)).toEqual([]);
    prev = now;
    const frame = scheduler.frame(now);
    if (frame.slowerThanRealTime) slowFrames++;
    for (let k = 0; k < frame.ticks; k++) {
      for (const name of queue.takeBeforeTick()) {
        const f = dispatchAppSimulationEvent(session, name);
        expect(f.error, name).toBeFalsy();
        active = f.activeStateIds;
        dispatched.push({ beforeTick: ticks, name });
      }
      elapsedArgs.add(TICK_MS);
      const f = stepAppSimulationSession(session, TICK_MS);
      expect(f.error).toBeFalsy();
      active = f.activeStateIds;
      ticks++;
    }
    snapshots.push(snap(session, ticks, active)); // what the frame renders
  }
  return { ticks, dispatched, snapshots, elapsedArgs, slowFrames, lag: scheduler.lagMs() };
};

/** The same model stepped tick by tick, dispatching each event before the given tick index. */
const plainRun = (dispatchBefore: { beforeTick: number; name: string }[], checkpoints: number[]) => {
  const session = newSession();
  let active: readonly string[] = session.initialFrame.activeStateIds;
  const byTick = new Map<number, number>(checkpoints.map((t, i) => [t, i]));
  const out: Snapshot[] = [];
  const last = Math.max(0, ...checkpoints);
  let d = 0;
  for (let tick = 0; ; tick++) {
    if (byTick.has(tick)) out.push(snap(session, tick, active));
    if (tick === last) break;
    while (d < dispatchBefore.length && dispatchBefore[d].beforeTick === tick) {
      active = dispatchAppSimulationEvent(session, dispatchBefore[d++].name).activeStateIds;
    }
    active = stepAppSimulationSession(session, TICK_MS).activeStateIds;
  }
  return out;
};

describe('real-time scheduler + app adapter on SM250_Scenario.adia (fake clock)', () => {
  it('jittered frames, keeping up: same states and variables as plain ticks, events before the tick they were raised for', () => {
    const times = frameTimes(2026);
    const run = realTimeRun(times);

    // Real time: ticks run = floor(wall / tickMs) at every frame; never slower than real time here.
    expect(run.slowFrames).toBe(0);
    expect(run.lag).toBe(0);
    run.snapshots.forEach((s, i) => expect(s.ticks).toBe(Math.floor(times[i] / TICK_MS + 1e-9)));
    expect(run.ticks).toBeGreaterThanOrEqual(2000);

    // Each event is dispatched before the first tick of the first frame after its click, in click order.
    const expected = CLICKS.map(c => {
      const prevFrame = [0, ...times].filter(t => t < c.at).pop()!;
      return { beforeTick: Math.floor(prevFrame / TICK_MS + 1e-9), name: c.name };
    });
    expect(run.dispatched).toEqual(expected);

    // Never merged: every engine step was exactly one tick.
    expect([...run.elapsedArgs]).toEqual([TICK_MS]);

    // Identical to plain tick-by-tick stepping at every rendered frame.
    const checkpoints = [...new Set(run.snapshots.map(s => s.ticks))];
    const plain = plainRun(expected, checkpoints);
    const rendered = new Map(run.snapshots.map(s => [s.ticks, s]));
    plain.forEach(p => expect(rendered.get(p.ticks), `tick ${p.ticks}`).toEqual(p));
  }, 120_000);

  it('a 900 ms stall hits the cap: slower than real time, but no tick skipped or merged and the same results', () => {
    const times = frameTimes(7, 5_000);
    const run = realTimeRun(times);
    expect(run.slowFrames).toBeGreaterThan(0);
    expect(run.lag).toBeGreaterThan(0);
    expect([...run.elapsedArgs]).toEqual([TICK_MS]);
    // Simulated + not simulated wall time accounts for all of it (remainder < 1 tick).
    const wall = times[times.length - 1];
    expect(run.ticks * TICK_MS + run.lag).toBeLessThanOrEqual(wall + 1e-6);
    expect(wall - run.ticks * TICK_MS - run.lag).toBeLessThan(TICK_MS);
    expect(run.dispatched.map(d => d.name)).toEqual(CLICKS.map(c => c.name));

    const checkpoints = [...new Set(run.snapshots.map(s => s.ticks))];
    const plain = plainRun(run.dispatched, checkpoints);
    const rendered = new Map(run.snapshots.map(s => [s.ticks, s]));
    plain.forEach(p => expect(rendered.get(p.ticks), `tick ${p.ticks}`).toEqual(p));
  }, 120_000);
});
