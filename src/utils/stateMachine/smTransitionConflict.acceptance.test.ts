/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Defect: Validate (src/App.tsx, "Conflicting transitions from '<state>'") groups the transitions of one source by
 * `${type}|${condition}|${afterTicks}` and ignores Transition::trigger (UML / SysML v1.6 Transition::trigger, Stateflow
 * event). Two transitions from one state on different Signals (or a Signal and a CallEvent, or different when() /
 * after() / at() expressions) with the same guard are not in conflict: at most one of their events occurs per
 * dispatch. Two with the same trigger and the same guard still are.
 *
 * Required (production code, by the executor):
 *   src/utils/stateMachine/smTransitionConflictKey.ts exporting
 *     transitionConflictKey(t: Pick<TransitionData, 'type' | 'condition' | 'afterTicks' | 'trigger'>): string
 *   — equal keys exactly when type, condition, afterTicks and the trigger (kind + signalId / operationId / expression,
 *     whitespace-trimmed) are equal; a missing trigger is its own value.
 *   src/App.tsx Validate uses that helper for the conflict grouping (no inline type|condition|afterTicks key left).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TransitionData, TransitionTrigger } from '../../types/sm_types';

const ROOT = resolve(__dirname, '../../..');
const HELPER = resolve(ROOT, 'src/utils/stateMachine/smTransitionConflictKey.ts');

type Keyed = Pick<TransitionData, 'type' | 'condition' | 'afterTicks' | 'trigger'>;
const load = async (): Promise<(t: Keyed) => string> => {
  expect(existsSync(HELPER), 'src/utils/stateMachine/smTransitionConflictKey.ts must exist').toBe(true);
  const mod = (await import(/* @vite-ignore */ HELPER)) as { transitionConflictKey?: (t: Keyed) => string };
  expect(typeof mod.transitionConflictKey, 'transitionConflictKey export').toBe('function');
  return mod.transitionConflictKey!;
};
const t = (trigger?: TransitionTrigger, condition = '', type: TransitionData['type'] = 'condition', afterTicks: number | null = null): Keyed =>
  ({ type, condition, afterTicks, ...(trigger ? { trigger } : {}) });
const sig = (signalId: string): TransitionTrigger => ({ kind: 'signal', signalId });

describe('Validate transition conflict key includes the trigger', () => {
  it('different signals, same (empty) guard: not conflicting', async () => {
    const key = await load();
    expect(key(t(sig('sig_IgnitionOn')))).not.toBe(key(t(sig('sig_ParkRequest'))));
  });

  it('signal vs call, call vs call on different operations, trigger vs no trigger: not conflicting', async () => {
    const key = await load();
    expect(key(t(sig('sig_FaultDetected')))).not.toBe(key(t({ kind: 'call', operationId: 'requestShutdown' })));
    expect(key(t({ kind: 'call', operationId: 'a' }))).not.toBe(key(t({ kind: 'call', operationId: 'b' })));
    expect(key(t(sig('sig_X')))).not.toBe(key(t()));
  });

  it('different when() / after() / at() expressions, or change vs time with the same text: not conflicting', async () => {
    const key = await load();
    expect(key(t({ kind: 'change', expression: 'when(x > 1)' }))).not.toBe(key(t({ kind: 'change', expression: 'when(x > 2)' })));
    expect(key(t({ kind: 'time', expression: 'after(1 s)' }))).not.toBe(key(t({ kind: 'time', expression: 'at(1 s)' })));
    expect(key(t({ kind: 'time', expression: 'after(1 s)' }))).not.toBe(key(t({ kind: 'change', expression: 'after(1 s)' })));
  });

  it('same trigger and same guard: still conflicting (whitespace around the expression does not matter)', async () => {
    const key = await load();
    expect(key(t(sig('sig_A'), 'v > 0'))).toBe(key(t(sig('sig_A'), 'v > 0')));
    expect(key(t({ kind: 'call', operationId: 'op' }))).toBe(key(t({ kind: 'call', operationId: 'op' })));
    expect(key(t({ kind: 'change', expression: 'when(x > 1)' }))).toBe(key(t({ kind: 'change', expression: '  when(x > 1) ' })));
    expect(key(t(undefined, 'a == 1'))).toBe(key(t(undefined, 'a == 1')));
    expect(key(t(undefined, '', 'after', 5))).toBe(key(t(undefined, '', 'after', 5)));
  });

  it('same trigger, different guard / type / afterTicks: not conflicting (the existing rule is kept)', async () => {
    const key = await load();
    expect(key(t(sig('sig_A'), 'v > 0'))).not.toBe(key(t(sig('sig_A'), 'v == 0')));
    expect(key(t(undefined, '', 'after', 5))).not.toBe(key(t(undefined, '', 'after', 6)));
    expect(key(t(undefined, 'c', 'condition'))).not.toBe(key(t(undefined, 'c', 'and')));
  });

  it('App.tsx Validate groups conflicts with transitionConflictKey, not the trigger-blind inline key', () => {
    const app = readFileSync(resolve(ROOT, 'src/App.tsx'), 'utf8');
    expect(app).toMatch(/import\s*\{[^}]*\btransitionConflictKey\b[^}]*\}\s*from\s*['"]\.\/utils\/stateMachine\/smTransitionConflictKey['"]/);
    expect(app).not.toContain('`${t.type}|${t.condition}|${t.afterTicks}`');
    const validate = app.slice(app.indexOf('const conditions = new Map<string, TransitionData[]>()'));
    expect(validate.slice(0, 600)).toMatch(/transitionConflictKey\(\s*t\s*\)/);
  });
});
