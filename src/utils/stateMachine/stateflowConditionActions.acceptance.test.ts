/**
 * Planner-owned acceptance tests - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-stateflow-remaining-features.md (WP-2).
 * `[guard]{condition action}/transition action`. Expected values are written by hand from the Stateflow semantics:
 *  - segments are tried in order; `{}` runs as soon as its segment is true, before the destination is known;
 *  - it is not undone when the path fails further on; then the next segment (of the junction, then of the source) is tried;
 *  - transition actions run only for a complete path, in path order, after the exit actions, before the entry actions;
 *  - a junction without outgoing transitions ends the evaluation: no state change, nothing else is tried, the source goes on
 *    with its during actions and substates;
 *  - a junction loop that does not end is a run-time error.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import {
  J, L, M, S, T, V, comparable, execute, flowChart, generate, misraFindings, runGeneratedTests, simulate, type Frame, type Op,
} from './smChartTestKit';
import { requiredFeaturesOf } from './smFeatures';
import { formatTransitionLabel } from './transitionView';

let workspace: GeneratedCodeTestWorkspace;
let serial = 0;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('stateflow-condition-actions'); });
afterAll(() => workspace.cleanup());

const runBoth = (model: unknown, ops: readonly Op[]): Frame[] => {
  const simulated = simulate(model, ops);
  expect(comparable(execute(join(workspace.directory, `c${serial++}`), model, ops))).toEqual(comparable(simulated));
  return simulated;
};
const flat = (states: unknown[], transitions: unknown[], variables: string[], junctions: unknown[] = []) => M(
  states, transitions, variables.map((name) => V(name)),
  [L('root', null, 'OR', states.map((s) => (s as { id: string }).id), junctions.map((j) => (j as { id: string }).id))], junctions);

describe('CA-1 order in one transition', () => {
  it('condition action, exit, transition action, entry', () => {
    const model = flat([S('A', { autostart: true, exit: 'o = o * 10 + 2;' }), S('B', { entry: 'o = o * 10 + 4;' })],
      [T('t', 'A', 'B', { condition: 'x == 1', conditionAction: 'o = o * 10 + 1;', action: 'o = o * 10 + 3;' })], ['x', 'o']);
    const frames = runBoth(model, ['tick', { x: 1 }]);
    expect(frames[1].values.o).toBe(0);
    expect(frames[2]).toMatchObject({ active: 'B', values: { o: 1234 }, fault: false });
  }, 60_000);
});

describe('CA-2 paths over junctions', () => {
  it('the effect of a failed path stays and the next transition of the state sees it', () => {
    const model = flat([S('A', { autostart: true }), S('B'), S('C')],
      [T('a', 'A', 'j', { condition: 'x == 1', conditionAction: 'c = c + 1;', action: 'd = 99;' }), T('b', 'j', 'B', { condition: 'y == 1' }),
        T('n', 'A', 'C', { condition: 'c == 1', order: 2 })], ['x', 'y', 'c', 'd'], [J('j')]);
    expect(runBoth(model, [{ x: 1 }])[1]).toMatchObject({ active: 'C', values: { c: 1, d: 0 } });
  }, 60_000);

  it('backtracking: the condition actions of the dead branch have run, its transition actions have not', () => {
    const model = flat([S('A', { autostart: true }), S('B'), S('C')],
      [T('a', 'A', 'j', { conditionAction: 'u = u * 10 + 1;', action: 't = t * 10 + 1;' }),
        T('b', 'j', 'k', { conditionAction: 'u = u * 10 + 2;', action: 't = t * 10 + 2;' }), T('c', 'k', 'B', { condition: 'x == 9' }),
        T('d', 'j', 'C', { order: 2, conditionAction: 'u = u * 10 + 3;', action: 't = t * 10 + 3;' })],
      ['x', 'u', 't'], [J('j'), J('k')]);
    expect(runBoth(model, ['tick'])[1]).toMatchObject({ active: 'C', values: { u: 123, t: 13 } });
  }, 60_000);

  it('a later segment sees what an earlier one wrote', () => {
    const model = flat([S('A', { autostart: true }), S('B')],
      [T('a', 'A', 'j', { conditionAction: 'x = x + 1;' }), T('b', 'j', 'B', { condition: 'x == 2' })], ['x'], [J('j')]);
    const frames = runBoth(model, ['tick', 'tick']);
    expect(frames.map((f) => f.active)).toEqual(['A', 'A', 'B']);
  }, 60_000);

  it('a junction without outgoing transitions stops the evaluation; the state goes on', () => {
    const model = flat([S('A', { autostart: true, during: 'n = n + 1;' }), S('B')],
      [T('a', 'A', 'j', { conditionAction: 'c = c + 1;' }), T('b', 'A', 'B', { order: 2 })], ['n', 'c'], [J('j')]);
    expect(runBoth(model, ['tick', 'tick'])[2]).toMatchObject({ active: 'A', values: { n: 2, c: 2 }, fault: false });
  }, 60_000);
});

describe('CA-3 loops', () => {
  const loop = (condition: string) => flat([S('A', { autostart: true }), S('B')],
    [T('a', 'A', 'j', { condition: 'x == 1', conditionAction: 'i = 0;' }),
      T('l', 'j', 'j', { condition, conditionAction: 'i = i + 1; s = s + i;' }), T('b', 'j', 'B', { order: 2 })], ['x', 'i', 's'], [J('j')]);

  it('a counted loop runs in one wake-up', () => {
    expect(runBoth(loop('i < 5'), [{ x: 1 }])[1]).toMatchObject({ active: 'B', values: { i: 5, s: 15 }, fault: false });
  }, 60_000);

  it('a loop that never ends latches an error at the same count in simulation and C', () => {
    const frames = runBoth(loop('i >= 0'), ['tick', { x: 1 }]);
    expect(frames.map((f) => f.fault)).toEqual([false, false, true]);
    const { files } = generate(loop('i >= 0'));
    expect(files.find((f) => f.name.endsWith('sm_config.h'))!.content).toMatch(/SM_ERR_FLOW_LIMIT/);
  }, 60_000);
});

describe('CA-4 where condition actions can stand', () => {
  it('default path', () => {
    const model = flat([S('A', { entry: 'e = c;' }), S('B')],
      [T('d', 'j', 'B', { condition: 'x == 1', conditionAction: 'c = 1;' }), T('f', 'j', 'A', { order: 2, conditionAction: 'c = c + 5;' })],
      ['x', 'c', 'e'], [J('j', 'junction', { autostart: true })]);
    expect(runBoth(model, ['tick'])[0]).toMatchObject({ active: 'A', values: { c: 5, e: 5 } });
  }, 60_000);

  it('an inner flow chart: the state stays and its substate still runs', () => {
    const model = M([S('P', { autostart: true }), S('A', { parentId: 'P', autostart: true, during: 'm = m + 1;' })],
      [T('i', 'P', 'j', { isInternal: true, condition: 'every(2, tick)', conditionAction: 'n = n + 1;' })], [V('n'), V('m')],
      [L('root', null, 'OR', ['P']), L('lp', 'P', 'OR', ['A'], ['j'])], [J('j', 'junction', { parentId: 'P' })]);
    expect(runBoth(model, ['tick', 'tick', 'tick', 'tick'])[4]).toMatchObject({ active: 'A,P', values: { n: 2, m: 4 } });
  }, 60_000);

  it('only on its event, and with the time of the source state', () => {
    const model = flat([S('A', { autostart: true }), S('B')],
      [T('t', 'A', 'B', { trigger: { kind: 'signal', signalId: 'E' }, conditionAction: 'k = temporalCount(tick);' })], ['k']);
    const frames = runBoth(model, ['tick', 'tick', { event: 'E' }]);
    expect(frames[2].values.k).toBe(0);
    expect(frames[3]).toMatchObject({ active: 'B', values: { k: 2 } });
  }, 60_000);

  it('an error in a condition action latches the fault, no later action runs', () => {
    const model = flat([S('A', { autostart: true }), S('B')],
      [T('t', 'A', 'B', { condition: 'x == 1', conditionAction: 'c = 1 / z; c = 7;', action: 'c = 8;' })], ['x', 'z', 'c']);
    expect(runBoth(model, [{ x: 1 }])[1]).toMatchObject({ fault: true, values: { c: 0 } });
  }, 60_000);
});

describe('CA-5 label, file and refusal', () => {
  it('Stateflow notation; the old label does not change', () => {
    const base = { type: 'condition' as const, afterTicks: null, condition: 'x > 1', action: 'y = 2;' };
    expect(formatTransitionLabel(base)).toEqual(['[x > 1]', '/y = 2;']);
    expect(formatTransitionLabel({ ...base, conditionAction: 'c = 1;' } as never)).toEqual(['[x > 1]', '{c = 1;}', '/y = 2;']);
  });
  it('needs the feature only when the text is not empty', () => {
    const with_ = (conditionAction?: string) => flat([S('A', { autostart: true }), S('B')], [T('t', 'A', 'B', { condition: 'x == 1', conditionAction })], ['x']);
    expect(requiredFeaturesOf(with_('x = 2;') as never)).toEqual(['condition-actions']);
    expect(requiredFeaturesOf(with_('  ') as never)).toEqual([]);
    expect(generate(with_('  ')).files.map((f) => f.content)).toEqual(generate(with_(undefined)).files.map((f) => f.content));
  });
  it('a syntax error names the transition', () => {
    const { errors, files } = generate(flat([S('A', { autostart: true }), S('B')], [T('t7', 'A', 'B', { conditionAction: 'x = ;' })], ['x']));
    expect(errors.map((e) => e.message).join()).toMatch(/t7/);
    expect(files).toEqual([]);
  });
});

describe('CA-6 export', () => {
  const chart = flowChart;

  it('simulation and C agree, also as C90', () => {
    const ops: Op[] = [0, 1, 2, 3, 3, 0, 2, 2, 2, 2, 0, 4, 0, 1, 1, 1, 1, 1].map((x) => ({ x }));
    const frames = runBoth(chart(), ops);
    expect(new Set(frames.map((f) => f.active)).size).toBe(3);
    expect(comparable(execute(join(workspace.directory, 'c90'), { ...chart(), verification: { cStandard: 'c90' } }, ops, 'c90'))).toEqual(comparable(frames));
  }, 60_000);

  it('generated unit tests pass, no MISRA finding, no goto and no recursion', () => {
    const directory = join(workspace.directory, 'export');
    expect(runGeneratedTests(directory, chart())).toMatch(/Summary: [1-9]\d* passed, 0 failed/);
    expect(misraFindings(directory)).toEqual([]);
    expect(generate(chart()).files.filter((f) => f.name.startsWith('production/')).map((f) => f.content).join('\n')).not.toMatch(/\bgoto\b/);
  }, 120_000);
});
