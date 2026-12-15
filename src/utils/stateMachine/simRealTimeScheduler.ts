/**
 * Real-time scheduler for the simulators: a pure accumulator (no React, no timers).
 * The run loop calls `frame(now)` once per animation frame, runs the returned number of ticks one by one and
 * renders once. Simulated time = ticks run x tickMs. No tick is skipped or merged; when more than the per-frame cap
 * is due, the excess whole ticks of wall time are not simulated (reported as `droppedMs` / `lagMs`).
 */
export const SIM_FRAME_SIM_BUDGET_MS = 200;
export const SIM_MAX_TICKS_PER_FRAME = 1000;
export const SIM_SLOW_HOLD_MS = 1000;

/** Float guard: 0.3 / 0.1 = 2.9999999999999996 must count as 3 ticks. */
const EPS = 1e-9;

export const maxTicksPerFrameFor = (tickMs: number): number =>
  Math.min(SIM_MAX_TICKS_PER_FRAME, Math.max(1, Math.floor(SIM_FRAME_SIM_BUDGET_MS / tickMs + EPS)));

export interface SimRealTimeSchedulerOptions {
  tickMs: number;
  maxTicksPerFrame?: number;
  slowHoldMs?: number;
}

export interface SimRealTimeFrame {
  ticks: number;
  slowerThanRealTime: boolean;
  droppedMs: number;
}

export interface SimRealTimeScheduler {
  tickMs: number;
  maxTicksPerFrame: number;
  start(nowMs: number): void;
  frame(nowMs: number): SimRealTimeFrame;
  ticksScheduled(): number;
  lagMs(): number;
}

export function createSimRealTimeScheduler(options: SimRealTimeSchedulerOptions): SimRealTimeScheduler {
  const { tickMs } = options;
  if (typeof tickMs !== 'number' || !Number.isFinite(tickMs) || tickMs <= 0) {
    throw new RangeError(`tickMs must be a positive finite number, got ${tickMs}`);
  }
  const maxTicksPerFrame = options.maxTicksPerFrame ?? maxTicksPerFrameFor(tickMs);
  const slowHoldMs = options.slowHoldMs ?? SIM_SLOW_HOLD_MS;
  let started = false;
  let startMs = 0;
  let droppedTicks = 0;
  let handed = 0;
  let slowUntil = -Infinity;

  return {
    tickMs,
    maxTicksPerFrame,
    start(nowMs: number) {
      started = true;
      startMs = nowMs;
      droppedTicks = 0;
      handed = 0;
      slowUntil = -Infinity;
    },
    frame(nowMs: number): SimRealTimeFrame {
      if (!started) throw new Error('SimRealTimeScheduler.frame() called before start()');
      const elapsedTicks = Math.floor((nowMs - startMs) / tickMs + EPS);
      const due = elapsedTicks - droppedTicks - handed;
      if (due <= 0) return { ticks: 0, slowerThanRealTime: nowMs < slowUntil, droppedMs: 0 };
      let ticks = due;
      let droppedMs = 0;
      if (due > maxTicksPerFrame) {
        ticks = maxTicksPerFrame;
        const drop = due - maxTicksPerFrame;
        droppedTicks += drop;
        droppedMs = drop * tickMs;
        slowUntil = nowMs + slowHoldMs;
      }
      handed += ticks;
      return { ticks, slowerThanRealTime: droppedMs > 0 || nowMs < slowUntil, droppedMs };
    },
    ticksScheduled: () => handed,
    lagMs: () => droppedTicks * tickMs,
  };
}
