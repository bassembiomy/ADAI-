/**
 * Planner-owned acceptance tests - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-stateflow-remaining-features.md (WP-1).
 * Expected values are written by hand from the Stateflow semantics. Tick = 10 ms; the count of a state is 0 on entry and
 * 1 in the first tick after it. An event wake-up does not advance time.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import {
  J, L, M, S, T, V, comparable, execute, front, generate, misraFindings, runGeneratedTests, simulate, temporalChart, type Frame, type Op,
} from './smChartTestKit';
import { formatTransitionLabel } from './transitionView';

let workspace: GeneratedCodeTestWorkspace;
let serial = 0;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('stateflow-temporal'); });
afterAll(() => workspace.cleanup());

const runBoth = (model: unknown, ops: readonly Op[]): Frame[] => {
  const simulated = simulate(model, ops);
  expect(comparable(execute(join(workspace.directory, `c${serial++}`), model, ops))).toEqual(comparable(simulated));
  return simulated;
};
const ticks = (n: number): Op[] => Array.from({ length: n }, () => 'tick' as const);
const column = (frames: readonly Frame[], name: string): number[] => frames.map((frame) => frame.values[name]);
const active = (frames: readonly Frame[]): string => frames.map((frame) => frame.active).join(' ');

/** A -> B with the given transition fields; x is an input. */
const pair = (transition: Record<string, unknown>, variables: unknown[] = [V('x')]) => M(
  [S('A', { autostart: true }), S('B')], [T('t', 'A', 'B', transition)], variables, [L('root', null, 'OR', ['A', 'B'])]);
/** One state that runs `during` in every tick. */
const during = (action: string, variables: unknown[], extra: Record<string, unknown> = {}) => M(
  [S('A', { autostart: true, during: action, ...extra })], [], variables, [L('root', null, 'OR', ['A'])]);

describe('TP-1 before / after as part of a condition', () => {
  it('before(3, tick) is true in ticks 1 and 2 only', () => {
    const model = pair({ condition: 'before(3, tick) && x == 1' });
    expect(active(runBoth(model, ['tick', { x: 1 }]))).toBe('A A B');
    expect(active(runBoth(model, ['tick', 'tick', { x: 1 }, 'tick']))).toBe('A A A A A');
  }, 60_000);

  it('after(3, tick) in a condition is true from tick 3 on', () => {
    expect(active(runBoth(pair({ condition: 'after(3, tick) && x == 0' }), ticks(4)))).toBe('A A A B B');
  }, 60_000);

  it('milliseconds and seconds', () => {
    expect(active(runBoth(pair({ condition: 'after(20, msec)' }), ticks(3)))).toBe('A A B B');
    expect(active(runBoth(pair({ condition: 'after(0.02, sec)' }), ticks(3)))).toBe('A A B B');
    expect(active(runBoth(pair({ condition: '!before(30, msec)' }), ticks(3)))).toBe('A A A B');
  }, 60_000);
});

describe('TP-2 every', () => {
  const counting = (n = 3) => M([S('A', { autostart: true, internalTransitions: `[every(${n}, tick)] / n = n + 1` }), S('B')],
    [T('self', 'A', 'A', { condition: 'x == 1' })], [V('n'), V('x')], [L('root', null, 'OR', ['A', 'B'])]);

  it('fires in ticks 3 and 6, not on entry', () => {
    expect(column(runBoth(counting(), ticks(7)), 'n')).toEqual([0, 0, 0, 1, 1, 1, 2, 2]);
  }, 60_000);

  it('counts again from the entry of the state', () => {
    // tick 2 leaves and enters A again: the next one is 3 ticks after that.
    expect(column(runBoth(counting(), ['tick', { x: 1 }, { x: 0 }, 'tick', 'tick', 'tick']), 'n')).toEqual([0, 0, 0, 0, 0, 1, 1]);
  }, 60_000);

  it('keeps its period when the state timer has reached its maximum (49 days)', () => {
    expect(column(runBoth(counting(), ['tick', 'tick', { saturate: 'A' }, 'tick', 'tick', 'tick', 'tick']), 'n'))
      .toEqual([0, 0, 0, 1, 1, 1, 2]);
  }, 60_000);

  it('does not fire again in an event wake-up of the same tick', () => {
    const model = M([S('A', { autostart: true, internalTransitions: '[every(2, tick)] / n = n + 1' }), S('B')],
      [T('go', 'A', 'B', { trigger: { kind: 'signal', signalId: 'E' }, condition: 'x == 9' })],
      [V('n'), V('x')], [L('root', null, 'OR', ['A', 'B'])]);
    expect(column(runBoth(model, ['tick', 'tick', { event: 'E' }, { event: 'E' }, 'tick', 'tick']), 'n')).toEqual([0, 0, 1, 1, 1, 1, 2]);
  }, 60_000);

  it('two periods of one state are independent', () => {
    const model = during('', [V('n'), V('m')], { internalTransitions: '[every(2, tick)] / n = n + 1' });
    (model.states[0] as { during: string }).during = '';
    const second = M([S('P', { autostart: true }), S('A', { parentId: 'P', internalTransitions: '[every(2, tick)] / n = n + 1' }),
      S('B', { parentId: 'P', priority: 2, internalTransitions: '[every(3, tick)] / m = m + 1' })], [], [V('n'), V('m')],
    [L('root', null, 'OR', ['P']), L('lp', 'P', 'AND', ['A', 'B'])]);
    const frames = runBoth(second, ticks(6));
    expect([column(frames, 'n').at(-1), column(frames, 'm').at(-1)]).toEqual([3, 2]);
  }, 60_000);
});

describe('TP-3 temporalCount and elapsed', () => {
  it('value on entry and in each tick', () => {
    const model = during('n = temporalCount(tick); m = temporalCount(msec); t = elapsed(sec);',
      [V('n'), V('m'), V('t', 'double'), V('e', 'int32', '7')], { entry: 'e = temporalCount(tick);' });
    const frames = runBoth(model, ticks(3));
    expect(column(frames, 'e')).toEqual([0, 0, 0, 0]);
    expect(column(frames, 'n')).toEqual([0, 1, 2, 3]);
    expect(column(frames, 'm')).toEqual([0, 10, 20, 30]);
    expect(column(frames, 't')).toEqual([0, 0.01, 0.02, 0.03]);
  }, 60_000);

  it('temporalCount is an integer: its quotient truncates', () => {
    expect(column(runBoth(during('n = 10 * (temporalCount(tick) / 2);', [V('n')]), ticks(3)), 'n')).toEqual([0, 0, 10, 10]);
  }, 60_000);

  it('a segment after a junction counts the time of the source state', () => {
    const model = M([S('A', { autostart: true }), S('B')], [T('a', 'A', 'j'), T('b', 'j', 'B', { condition: 'temporalCount(tick) == 2' })],
      [V('x')], [L('root', null, 'OR', ['A', 'B'], ['j'])], [J('j')]);
    expect(active(runBoth(model, ticks(3)))).toBe('A A B B');
  }, 60_000);
});

describe('TP-4 the panel fields', () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['after without the new fields stays in ticks', { type: 'after', afterTicks: 2 }, 'A A B B'],
    ['after 20 msec', { type: 'after', afterTicks: 20, temporalUnit: 'msec' }, 'A A B B'],
    ['after 0.03 sec', { type: 'after', afterTicks: 0.03, temporalUnit: 'sec' }, 'A A A B'],
    ['every 2 ticks', { type: 'after', afterTicks: 2, temporalOperator: 'every' }, 'A A B B'],
    ['before 3 ticks', { type: 'after', afterTicks: 3, temporalOperator: 'before' }, 'A B B B'],
  ];
  it.each(cases)('%s', (_name, fields, expected) => {
    expect(active(runBoth(pair(fields), ticks(3)))).toBe(expected);
  }, 60_000);

  it('before AND a condition', () => {
    const model = pair({ type: 'and', afterTicks: 3, temporalOperator: 'before', condition: 'x == 1' });
    expect(active(runBoth(model, ['tick', 'tick', { x: 1 }]))).toBe('A A A A');
    expect(active(runBoth(model, ['tick', { x: 1 }, 'tick']))).toBe('A A B B');
  }, 60_000);

  it('the label names operator and unit; the old label does not change', () => {
    const label = (extra: Record<string, unknown>) => formatTransitionLabel({ type: 'after', afterTicks: 5, ...extra } as never);
    expect(label({})).toEqual(['after(5)']);
    expect(label({ temporalOperator: 'every' })).toEqual(['every(5, tick)']);
    expect(label({ temporalUnit: 'msec', afterTicks: 20 })).toEqual(['after(20, msec)']);
    expect(label({ type: 'and', temporalOperator: 'before', condition: 'x > 1' })).toEqual(['before(5, tick)[x > 1]']);
  });
});

describe('TP-5 in(State)', () => {
  const parallel = (query: string, extra: unknown[] = []) => M(
    [S('P', { autostart: true }), S('A', { parentId: 'P' }), S('B', { parentId: 'P', priority: 2 }),
      S('A1', { parentId: 'A', autostart: true }), S('A2', { parentId: 'A', priority: 2 }),
      S('B1', { parentId: 'B', autostart: true }), S('B2', { parentId: 'B', priority: 2 }), ...extra],
    [T('ta', 'A1', 'A2', { condition: 'x == 1' }), T('tb', 'B1', 'B2', { condition: query })], [V('x')],
    [L('root', null, 'OR', ['P', ...extra.map((s) => (s as { id: string }).id)]), L('lp', 'P', 'AND', ['A', 'B']),
      L('la', 'A', 'OR', ['A1', 'A2']), L('lb', 'B', 'OR', ['B1', 'B2'])]);

  it.each(['in(A2)', 'in(A.A2)', 'in(P.A.A2)'])('%s sees the sibling that ran before it in the same tick', (query) => {
    const frames = runBoth(parallel(query), ['tick', { x: 1 }]);
    expect(frames[1].active).toBe('A,A1,B,B1,P');
    expect(frames[2].active).toBe('A,A2,B,B2,P');
  }, 60_000);

  it('an unknown state and an ambiguous name are refused by name; a path makes it unique', () => {
    expect(front(parallel('in(Nowhere)')).errors.map((e) => e.message).join()).toMatch(/Nowhere/);
    const twin = S('X9', { name: 'A2', priority: 3 });
    expect(front(parallel('in(A2)', [twin])).errors.map((e) => e.message).join()).toMatch(/A2.*(ambiguous|more than one)|(ambiguous|more than one).*A2/i);
    expect(front(parallel('in(A.A2)', [twin])).errors).toEqual([]);
  });
});

describe('TP-6 change detection between the starts of two wake-ups', () => {
  it('hasChanged, hasChangedFrom, hasChangedTo of an input', () => {
    const model = during('c = hasChanged(x); f = hasChangedFrom(x, 1); t = hasChangedTo(x, 2);',
      [V('x'), V('c', 'bool', 'false'), V('f', 'bool', 'false'), V('t', 'bool', 'false')]);
    const frames = runBoth(model, ['tick', { x: 1 }, 'tick', { x: 2 }, 'tick', { x: 0 }]);
    expect(column(frames, 'c')).toEqual([0, 0, 1, 0, 1, 0, 1]);
    expect(column(frames, 'f')).toEqual([0, 0, 0, 0, 1, 0, 0]);
    expect(column(frames, 't')).toEqual([0, 0, 0, 0, 1, 0, 0]);
  }, 60_000);

  it('a value the chart writes is seen in the next wake-up', () => {
    const frames = runBoth(during('y = y + 1; c = hasChanged(y);', [V('y'), V('c', 'bool', 'false')]), ticks(2));
    expect(column(frames, 'c')).toEqual([0, 0, 1]);
  }, 60_000);
});

describe('TP-7 functions', () => {
  const values: Array<[string, string, number]> = [
    ['min(3, 2)', 'double', 2], ['max(3, 2.5)', 'double', 3], ['pow(2, 10)', 'double', 1024], ['atan2(0, 1)', 'double', 0],
    ['floor(-1.5)', 'double', -2], ['ceil(-1.5)', 'double', -1], ['round(2.5)', 'double', 3], ['round(-2.5)', 'double', -3],
    ['tan(0)', 'double', 0], ['log(1)', 'double', 0], ['min(7, 9) / 2', 'double', 3], ['max(1, 2) + min(3, 4) * 2', 'double', 8],
  ];
  it.each(values)('%s', (expression, type, expected) => {
    const frames = runBoth(during(`r = ${expression};`, [V('r', type, '99')]), ['tick']);
    expect(frames[1].values.r + 0).toBe(expected);
    expect(frames[1].fault).toBe(false);
  }, 60_000);

  it.each(['log(x)', 'pow(x, -1)', 'log(x - 1)'])('%s of x = 0 faults in both', (expression) => {
    expect(runBoth(during(`r = ${expression};`, [V('r', 'double'), V('x')]), ['tick'])[1].fault).toBe(true);
  }, 60_000);

  it('the new words stay usable as variable names', () => {
    const names = ['min', 'round', 'before', 'every', 'elapsed', 'log', 'hasChanged'];
    const frames = runBoth(during(names.map((name) => `${name} = ${name} + 1;`).join(' '), names.map((name) => V(name))), ['tick']);
    expect(Object.values(frames[1].values)).toEqual(names.map(() => 1));
  }, 60_000);
});

describe('TP-8 what cannot be executed is refused, with the text in the message', () => {
  const refused = (model: unknown, text: RegExp) => {
    const { errors, files } = generate(model);
    expect(errors.map((e) => e.message).join('\n')).toMatch(text);
    expect(files).toEqual([]);
    expect(front(model).ir).toBeUndefined();
  };
  const conditions: Array<[string, RegExp]> = [
    ['before(0, tick)', /before/], ['every(1.5, tick)', /every/], ['after(15, msec)', /after.*tick|tick.*after/is],
    ['after(x, tick)', /after/], ['after(3, week)', /week/], ['after(3)', /after/], ['hasChanged(x + 1)', /hasChanged/],
    ['after(5000000, sec)', /after/], ['min(x)', /min/], ['atan2(x)', /atan2/], ['temporalCount(3)', /temporalCount/],
  ];
  it.each(conditions)('condition %s', (condition, text) => refused(pair({ condition }), text));

  it('a temporal operator where no state is active: default path, transition action, change trigger', () => {
    refused(M([S('A'), S('B')], [T('d', 'j', 'A', { condition: 'after(1, tick)' }), T('e', 'j', 'B', { order: 2 })], [V('x')],
      [L('root', null, 'OR', ['A', 'B'], ['j'])], [J('j', 'junction', { autostart: true })]), /after/);
    refused(pair({ condition: 'x == 1', action: 'x = temporalCount(tick);' }), /temporalCount/);
    refused(pair({ trigger: { kind: 'change', expression: 'when(after(2, tick))' } }), /after/);
  });
});

describe('TP-9 the export of a chart with every new operator', () => {
  const chart = temporalChart;

  it('simulation and C agree over 40 ticks, also as C90', () => {
    const ops: Op[] = Array.from({ length: 40 }, (_, k) => (k % 9 === 2 ? { x: 1 } : k % 9 === 5 ? { x: 0 } : 'tick'));
    const frames = runBoth(chart(), ops);
    expect(new Set(frames.map((frame) => frame.active)).size).toBeGreaterThan(2);
    const c90 = { ...chart(), verification: { cStandard: 'c90' } };
    expect(comparable(execute(join(workspace.directory, 'c90'), c90, ops, 'c90'))).toEqual(comparable(frames));
  }, 60_000);

  it('its generated unit tests pass and cppcheck reports no MISRA finding', () => {
    const directory = join(workspace.directory, 'export');
    expect(runGeneratedTests(directory, chart())).toMatch(/Summary: [1-9]\d* passed, 0 failed/);
    expect(misraFindings(directory)).toEqual([]);
  }, 120_000);
});

describe('TP-10 a non-finite input latches the arithmetic fault, in the simulation and in C', () => {
  const chart = (type: string, value: string, extra = {}) => M([S('A', { autostart: true, during: `y = ${value};` }), S('B', { priority: 2 })],
    [T('t', 'A', 'B', { condition: 'before(2, tick) && x < -5' })], [V('x', 'double'), V('y', type, '0', extra)],
    [L('root', null, 'OR', ['A', 'B'])]);
  const targets = ['int16', 'uint8', 'double', 'single'];
  const stores = ['x + 1', 'min(x, 100)', 'max(x, 0)', 'round(x)', 'floor(x)', 'abs(x)', 'x * 2'];
  it.each(targets.flatMap((type) => [NaN, Infinity, -Infinity].map((bad) => [type, bad] as const)))('%s target, input %s', (type, bad) => {
    for (const value of stores) {
      const model = chart(type, value);
      const ops: Op[] = [{ x: 3 }, 'tick', { x: bad }];
      const simulated = simulate(model, ops);
      const latched = comparable(execute(join(workspace.directory, `nf-${type}-${String(bad)}-${stores.indexOf(value)}`), model, ops));
      expect(latched.map((frame) => frame.fault), value).toEqual(simulated.map((frame) => frame.fault));
      expect(latched.at(-1)!.values.y, value).toEqual(simulated.at(-1)!.values.y);
    }
  }, 120_000);
});
