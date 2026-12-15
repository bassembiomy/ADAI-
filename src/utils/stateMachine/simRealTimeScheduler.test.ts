/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-13-sm250-scenario.md § "Real-time simulation".
 *
 * The real-time scheduler is a pure module (no React, no timers): the app's run loop calls `frame(now)` once per
 * animation frame with `performance.now()`, runs the returned number of ticks one by one in the engine, then renders
 * once. Simulated time = ticks run × tickMs, which tracks wall time; the sub-tick remainder is carried to the next
 * frame. A frame never runs more than `maxTicksPerFrame` ticks; wall time beyond that is not simulated (no tick is
 * skipped or merged: simulated time only advances by ticks really run) and the frame reports
 * `slowerThanRealTime` so the UI can say so. All tests use a fake clock.
 *
 * Contract (module `src/utils/stateMachine/simRealTimeScheduler.ts`):
 *   SIM_FRAME_SIM_BUDGET_MS = 200        most simulated time one frame may cover
 *   SIM_MAX_TICKS_PER_FRAME = 1000       absolute tick cap per frame
 *   SIM_SLOW_HOLD_MS = 1000              "slower than real time" stays shown this long after the last capped frame
 *   maxTicksPerFrameFor(tickMs) = clamp(floor(200 / tickMs), 1, 1000)
 *   createSimRealTimeScheduler({ tickMs, maxTicksPerFrame?, slowHoldMs? }) -> {
 *     tickMs, maxTicksPerFrame, start(nowMs), frame(nowMs) -> { ticks, slowerThanRealTime, droppedMs },
 *     ticksScheduled(), lagMs() }
 */
import { describe, expect, it } from 'vitest';
import {
  SIM_FRAME_SIM_BUDGET_MS,
  SIM_MAX_TICKS_PER_FRAME,
  SIM_SLOW_HOLD_MS,
  createSimRealTimeScheduler,
  maxTicksPerFrameFor,
} from './simRealTimeScheduler';

/** Deterministic PRNG (mulberry32) for jittered frame intervals. */
const rng = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Runs frames at the given times; returns the ticks per frame. */
const runFrames = (tickMs: number, times: number[], options: { maxTicksPerFrame?: number } = {}) => {
  const s = createSimRealTimeScheduler({ tickMs, ...options });
  s.start(times[0]);
  const frames = times.slice(1).map(t => s.frame(t));
  return { s, frames };
};

describe('constants and the per-frame cap', () => {
  it('exposes the budget, the absolute cap and the slow-indication hold', () => {
    expect(SIM_FRAME_SIM_BUDGET_MS).toBe(200);
    expect(SIM_MAX_TICKS_PER_FRAME).toBe(1000);
    expect(SIM_SLOW_HOLD_MS).toBe(1000);
  });

  it('caps a frame at 200 ms of simulated time, at least 1 and at most 1000 ticks', () => {
    expect(maxTicksPerFrameFor(10)).toBe(20);
    expect(maxTicksPerFrameFor(1)).toBe(200);
    expect(maxTicksPerFrameFor(3)).toBe(66);
    expect(maxTicksPerFrameFor(100)).toBe(2);
    expect(maxTicksPerFrameFor(200)).toBe(1);
    expect(maxTicksPerFrameFor(500)).toBe(1);
    expect(maxTicksPerFrameFor(0.1)).toBe(1000);
    expect(maxTicksPerFrameFor(0.01)).toBe(1000);
    expect(createSimRealTimeScheduler({ tickMs: 10 }).maxTicksPerFrame).toBe(20);
    expect(createSimRealTimeScheduler({ tickMs: 10, maxTicksPerFrame: 5 }).maxTicksPerFrame).toBe(5);
  });

  it('rejects a tick that is not a positive finite number', () => {
    for (const tickMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createSimRealTimeScheduler({ tickMs }), String(tickMs)).toThrow(RangeError);
    }
  });

  it('refuses frame() before start()', () => {
    expect(() => createSimRealTimeScheduler({ tickMs: 10 }).frame(16)).toThrow();
  });
});

describe('accumulator: ticks due from elapsed wall time, remainder carried', () => {
  it('runs the ticks due since start, carrying the sub-tick remainder', () => {
    const s = createSimRealTimeScheduler({ tickMs: 10 });
    s.start(1000);
    expect(s.frame(1000).ticks).toBe(0);
    expect(s.frame(1016).ticks).toBe(1); // 16 ms: 1 tick, 6 ms carried
    expect(s.frame(1033).ticks).toBe(2); // 33 ms: 3 ticks in all
    expect(s.frame(1039).ticks).toBe(0);
    expect(s.frame(1040).ticks).toBe(1); // exactly 4 ticks at 40 ms
    expect(s.ticksScheduled()).toBe(4);
    expect(s.lagMs()).toBe(0);
  });

  it('frames shorter than a tick lose nothing: 7 ms frames for 10 s give exactly 1000 ticks of 10 ms', () => {
    const times = Array.from({ length: Math.floor(10_000 / 7) + 2 }, (_, i) => Math.min(i * 7, 10_000));
    const { s, frames } = runFrames(10, times);
    expect(frames.every(f => f.ticks === 0 || f.ticks === 1)).toBe(true);
    expect(s.ticksScheduled()).toBe(1000);
    expect(frames.some(f => f.slowerThanRealTime)).toBe(false);
  });

  it('1 ms ticks at 60 fps: 16 or 17 ticks per frame, exactly 60 000 ticks in 60 s', () => {
    const times = Array.from({ length: 3601 }, (_, i) => (i * 1000) / 60);
    const { s, frames } = runFrames(1, times);
    expect(frames.every(f => f.ticks === 16 || f.ticks === 17)).toBe(true);
    expect(s.ticksScheduled()).toBe(60_000);
    expect(s.lagMs()).toBe(0);
  });

  it('a tick longer than a frame: 1000 ms ticks at 60 fps run once per second', () => {
    const times = Array.from({ length: 601 }, (_, i) => (i * 1000) / 60);
    const { s, frames } = runFrames(1000, times);
    expect(s.ticksScheduled()).toBe(10);
    expect(frames.filter(f => f.ticks === 1)).toHaveLength(10);
    expect(frames.every(f => f.ticks <= 1)).toBe(true);
  });

  it('non-integer ticks (12.5 ms, 0.1 ms) have no rounding loss', () => {
    const a = createSimRealTimeScheduler({ tickMs: 12.5, maxTicksPerFrame: 1000 });
    a.start(0);
    expect(a.frame(25).ticks).toBe(2);
    expect(a.frame(37.5).ticks).toBe(1);
    expect(a.frame(1000).ticks).toBe(77);
    expect(a.ticksScheduled()).toBe(80);

    const b = createSimRealTimeScheduler({ tickMs: 0.1, maxTicksPerFrame: 1000 });
    b.start(0);
    expect(b.frame(0.3).ticks).toBe(3); // 0.3 / 0.1 = 2.9999999999999996 in floating point
    for (let i = 1; i <= 1000; i++) b.frame((3 + 17 * i) / 10); // frames of 1.7 ms
    expect(b.ticksScheduled()).toBe(3 + 17 * 1000);
  });

  it('no tick loss over a 1-hour jittered run (3 ms ticks, frames of 1..40 ms)', () => {
    const r = rng(42);
    const s = createSimRealTimeScheduler({ tickMs: 3 });
    const t0 = 12_345.678;
    s.start(t0);
    let now = t0;
    let maxPerFrame = 0;
    while (now - t0 < 3_600_000) {
      now += 1 + r() * 39;
      const f = s.frame(now);
      maxPerFrame = Math.max(maxPerFrame, f.ticks);
      expect(f.slowerThanRealTime).toBe(false);
    }
    expect(maxPerFrame).toBeLessThanOrEqual(14);
    expect(s.ticksScheduled()).toBe(Math.floor((now - t0) / 3 + 1e-9));
    expect(s.lagMs()).toBe(0);
  });

  it('a clock that goes backwards runs nothing and loses nothing', () => {
    const s = createSimRealTimeScheduler({ tickMs: 10 });
    s.start(100);
    expect(s.frame(150).ticks).toBe(5);
    expect(s.frame(140).ticks).toBe(0);
    expect(s.frame(160).ticks).toBe(1);
    expect(s.ticksScheduled()).toBe(6);
  });

  it('start() re-anchors: counters, lag and the slow indication are cleared', () => {
    const s = createSimRealTimeScheduler({ tickMs: 10 });
    s.start(0);
    s.frame(5000);
    expect(s.lagMs()).toBeGreaterThan(0);
    s.start(9000);
    expect(s.ticksScheduled()).toBe(0);
    expect(s.lagMs()).toBe(0);
    const f = s.frame(9000);
    expect(f).toEqual({ ticks: 0, slowerThanRealTime: false, droppedMs: 0 });
    expect(s.frame(9025).ticks).toBe(2);
  });
});

describe('cap and "slower than real time"', () => {
  it('a long frame runs at most the cap, carries the remainder and reports the wall time not simulated', () => {
    const s = createSimRealTimeScheduler({ tickMs: 10 }); // cap 20
    s.start(0);
    const f = s.frame(1005); // 100.5 ticks due
    expect(f.ticks).toBe(20);
    expect(f.slowerThanRealTime).toBe(true);
    expect(f.droppedMs).toBe(800); // 80 whole ticks of wall time not simulated; the 0.5 tick is carried
    expect(s.lagMs()).toBe(800);
    expect(s.frame(1010).ticks).toBe(1); // carried 5 ms + 5 ms
    expect(s.ticksScheduled()).toBe(21);
  });

  it('exactly the cap is still real time', () => {
    const s = createSimRealTimeScheduler({ tickMs: 10 });
    s.start(0);
    const f = s.frame(200);
    expect(f).toEqual({ ticks: 20, slowerThanRealTime: false, droppedMs: 0 });
  });

  it('the indication holds for SIM_SLOW_HOLD_MS after the last capped frame, then clears', () => {
    const s = createSimRealTimeScheduler({ tickMs: 10 });
    s.start(0);
    expect(s.frame(1000).slowerThanRealTime).toBe(true);
    let now = 1000;
    const seen: boolean[] = [];
    while (now < 2500) { now += 16; seen.push(s.frame(now).slowerThanRealTime); }
    expect(seen.slice(0, Math.floor((SIM_SLOW_HOLD_MS - 16) / 16))).not.toContain(false);
    expect(seen[seen.length - 1]).toBe(false);
    const noHold = createSimRealTimeScheduler({ tickMs: 10, slowHoldMs: 0 });
    noHold.start(0);
    expect(noHold.frame(1000).slowerThanRealTime).toBe(true);
    expect(noHold.frame(1016).slowerThanRealTime).toBe(false);
  });

  it('sustained overload: every frame runs the cap, simulated time falls behind, no tick is skipped', () => {
    const r = rng(7);
    const s = createSimRealTimeScheduler({ tickMs: 10 });
    s.start(0);
    let now = 0;
    let frames = 0;
    while (now < 60_000) {
      now += 450 + r() * 100;
      const f = s.frame(now);
      frames++;
      expect(f.ticks).toBe(20);
      expect(f.slowerThanRealTime).toBe(true);
    }
    expect(s.ticksScheduled()).toBe(frames * 20);
    // Invariant: wall time = simulated + not simulated + carried remainder (< 1 tick).
    const simulated = s.ticksScheduled() * 10;
    expect(simulated + s.lagMs()).toBeLessThanOrEqual(now + 1e-6);
    expect(now - simulated - s.lagMs()).toBeLessThan(10);
  });

  it('never more than the cap in any frame, whatever the gaps (1 ms ticks, explicit cap 50)', () => {
    const r = rng(99);
    const s = createSimRealTimeScheduler({ tickMs: 1, maxTicksPerFrame: 50 });
    s.start(0);
    let now = 0;
    for (let i = 0; i < 5000; i++) {
      now += r() < 0.05 ? 500 * r() : 16;
      const f = s.frame(now);
      expect(f.ticks).toBeGreaterThanOrEqual(0);
      expect(f.ticks).toBeLessThanOrEqual(50);
      expect(Number.isInteger(f.ticks)).toBe(true);
    }
    expect(s.ticksScheduled() + s.lagMs()).toBeLessThanOrEqual(now + 1e-6);
    expect(now - s.ticksScheduled() - s.lagMs()).toBeLessThan(1);
  });
});
