/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-13-sm250-scenario.md § "Real-time simulation".
 *
 * Source checks: the app's run loops are paced by the real-time scheduler, not by "wait tickMs after each tick".
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../../..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('state machine simulator run loop (src/App.tsx)', () => {
  const app = read('src/App.tsx');

  it('imports and creates the real-time scheduler', () => {
    expect(/import\s*\{[^}]*\bcreateSimRealTimeScheduler\b[^}]*\}\s*from\s*'\.\/utils\/stateMachine\/simRealTimeScheduler'/.test(app), String(/import\s*\{[^}]*\bcreateSimRealTimeScheduler\b[^}]*\}\s*from\s*'\.\/utils\/stateMachine\/simRealTimeScheduler'/)).toBe(true);
    expect(/createSimRealTimeScheduler\(\s*\{\s*tickMs/.test(app), String(/createSimRealTimeScheduler\(\s*\{\s*tickMs/)).toBe(true);
  });

  it('runs one batch of ticks per animation frame, no longer one tick per setTimeout(tickMs)', () => {
    expect(/setTimeout\(\s*runLoop\s*,\s*tickMs\s*\)/.test(app), String(/setTimeout\(\s*runLoop\s*,\s*tickMs\s*\)/)).toBe(false);
    expect(/setTimeout\([^)]*,\s*tickMs\s*\)/.test(app), String(/setTimeout\([^)]*,\s*tickMs\s*\)/)).toBe(false);
    expect(/requestAnimationFrame\(/.test(app), String(/requestAnimationFrame\(/)).toBe(true);
    expect(/\.frame\(\s*performance\.now\(\)\s*\)/.test(app), String(/\.frame\(\s*performance\.now\(\)\s*\)/)).toBe(true);
  });

  it('shows the tick count and a "slower than real time" indication in the toolbar', () => {
    expect(/data-testid="sim-time"/.test(app), String(/data-testid="sim-time"/)).toBe(true);
    expect(/data-sim-ticks=\{/.test(app), String(/data-sim-ticks=\{/)).toBe(true);
    expect(/data-testid="sim-slower-than-real-time"/.test(app), String(/data-testid="sim-slower-than-real-time"/)).toBe(true);
  });
});

describe('X-Bridges canvas run loop (src/components/xbridges/XbridgesWorkspace.tsx)', () => {
  const ws = read('src/components/xbridges/XbridgesWorkspace.tsx');

  it('paces RUN ENGINE with the same scheduler (fixed steps due from wall time, capped per frame)', () => {
    expect(/import\s*\{[^}]*\bcreateSimRealTimeScheduler\b[^}]*\}\s*from\s*'[./]*utils\/stateMachine\/simRealTimeScheduler'/.test(ws), String(/import\s*\{[^}]*\bcreateSimRealTimeScheduler\b[^}]*\}\s*from\s*'[./]*utils\/stateMachine\/simRealTimeScheduler'/)).toBe(true);
    expect(/createSimRealTimeScheduler\(/.test(ws), String(/createSimRealTimeScheduler\(/)).toBe(true);
    expect(/data-testid="xb-slower-than-real-time"/.test(ws), String(/data-testid="xb-slower-than-real-time"/)).toBe(true);
  });
});
