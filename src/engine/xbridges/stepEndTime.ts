import type { XbridgesEngine } from './XbridgesEngine';

/** Time of the last stage: the start time of the next step as the product Simulink uses, not t + dt with its rounding. */
export function stepEndTime(engine: XbridgesEngine, t: number, dt: number): number {
  const start = engine.options?.startTime ?? 0;
  const n = Math.round((t - start) / dt);
  return Math.abs(start + n * dt - t) <= 1e-9 * dt ? start + (n + 1) * dt : t + dt;
}
