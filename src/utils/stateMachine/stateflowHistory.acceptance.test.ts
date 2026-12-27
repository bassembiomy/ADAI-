/**
 * Planner-owned acceptance tests - executors must not edit.
 * A history junction is used in every entry of its state that names no substate, as in Stateflow (user decision 2026-12-26); and the
 * warnings for the loops at a junction that Stateflow does not accept.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import {
  J, L, M, S, T, V, comparable, execute, front, historyChart, misraFindings, runGeneratedTests, simulate, type Frame, type Op,
} from './smChartTestKit';

let workspace: GeneratedCodeTestWorkspace;
let serial = 0;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('stateflow-history'); });
afterAll(() => workspace.cleanup());
const runBoth = (model: unknown, ops: readonly Op[]): Frame[] => {
  const simulated = simulate(model, ops);
  expect(comparable(execute(join(workspace.directory, `c${serial++}`), model, ops))).toEqual(comparable(simulated));
  return simulated;
};
const last = (model: unknown, ops: readonly Op[]): string => runBoth(model, ops).at(-1)!.active;

const LEAVE_AND_RETURN: Op[] = [{ x: 1 }, { x: 2 }, { x: 3 }];

describe('HI-1 a state with history that is entered through its parent', () => {
  it('starts with its default substate the first time', () => {
    expect(last(historyChart('history'), ['tick'])).toBe('A,A1,Work');
    expect(last(historyChart('deep-history'), ['tick'])).toBe('A,A1,Work');
  }, 60_000);
  it.each([
    ['by the default entry of the parent', historyChart('history'), 'A,A2,Work'],
    ['by the history of the parent', historyChart('history', { work: 'history' }), 'A,A2,Work'],
    ['as a parallel region', historyChart('history', { and: true }), 'A,A2,B,Work'],
    ['when another parallel region is the target', historyChart('history', { and: true, back: 'B' }), 'A,A2,B,Work'],
    ['only its own level is remembered', historyChart('history', { deeper: true }), 'A,A2,A2a,Work'],
    ['deep history remembers every level', historyChart('deep-history', { deeper: true }), 'A,A2,A2b,Work'],
    ['a transition to a substate names it', historyChart('history', { back: 'A1' }), 'A,A1,Work'],
  ])('%s', (_label, model, expected) => {
    expect(last(model, LEAVE_AND_RETURN)).toBe(expected);
  }, 60_000);
  it('its history is older than the last exit of the parent', () => {
    expect(last(historyChart('history'), [{ x: 1 }, { x: 4 }, { x: 2 }, { x: 3 }])).toBe('A,A2,Work');
  }, 60_000);
  it('generated unit tests pass, no MISRA finding', () => {
    for (const kind of ['history', 'deep-history'] as const) {
      const directory = join(workspace.directory, `export-${kind}`);
      expect(runGeneratedTests(directory, historyChart(kind, { deeper: true }))).toMatch(/Summary: [1-9]\d* passed, 0 failed/);
      expect(misraFindings(directory)).toEqual([]);
    }
  }, 120_000);
});

describe('HI-2 warnings for loops that Stateflow does not accept', () => {
  const loop = (over: { into?: object; loop?: object; out?: object } = {}, end = 'B') => M(
    [S('A', { autostart: true }), S('B', { priority: 2 })],
    [T('into', 'A', 'j', { conditionAction: 'i = 0;', ...over.into }), T('loop', 'j', 'j', { condition: 'i < 3', conditionAction: 'i = i + 1;', ...over.loop }),
      T('out', 'j', end, { order: 2, ...over.out })],
    [V('i'), V('n')], [L('root', null, 'OR', ['A', 'B'], ['j', 'e'])], [J('j'), J('e')]);
  const warnings = (model: unknown): string => front(model).warnings.join('\n');
  it('none for a loop that Stateflow accepts', () => {
    expect(warnings(loop())).not.toMatch(/loop/i);
    expect(warnings(loop({}, 'e'))).not.toMatch(/loop/i);
    expect(warnings(loop({ out: { action: 'n = 1;' } }))).not.toMatch(/loop/i);
  });
  it('a transition action in the loop or before it', () => {
    expect(warnings(loop({ loop: { action: 'n = n + 1;' } }))).toMatch(/Transition 'loop'.*condition action/);
    expect(warnings(loop({ into: { action: 'n = 1;' } }))).toMatch(/Transition 'into'.*condition action/);
  });
  it('no unconditional way out; the chart still runs', () => {
    const model = loop({ out: { condition: 'i > 2' } });
    expect(warnings(model)).toMatch(/Junction 'j'.*way out/);
    expect(last(model, ['tick'])).toBe('B');
  }, 60_000);
});
