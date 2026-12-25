/**
 * Planner-owned acceptance tests - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-stateflow-remaining-features.md (WP-5).
 * Variables: optional `size` ([n] or [rows, columns]; absent = scalar). Zero-based access as in the C action language: a[i], m[r][c].
 *  - `initialValue`: one value for all elements, or '[1 2 3]' / '[1 2; 3 4]' (rows by ';').
 *  - The index is truncated like a store in an integer; outside the array (or not finite) latches SM_ERR_INDEX. The index of the
 *    target is evaluated before the value. After a fault nothing is stored.
 *  - `a = b;` copies arrays of the same size element by element, `a = 0;` sets every element. No other use of a whole array.
 *  - Semantic variables carry `dimensions` ([n] or [r, c]); runtime data of an array is a flat row-major list.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import {
  F, J, L, M, S, T, V, arrayChart, comparable, execute, front, generate, misraFindings, runGeneratedTests, simulate, type Frame, type Op,
} from './smChartTestKit';
import { requiredFeaturesOf } from './smFeatures';

let workspace: GeneratedCodeTestWorkspace;
let serial = 0;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('stateflow-arrays'); });
afterAll(() => workspace.cleanup());

const runBoth = (model: unknown, ops: readonly Op[]): Frame[] => {
  const simulated = simulate(model, ops);
  expect(comparable(execute(join(workspace.directory, `c${serial++}`), model, ops))).toEqual(comparable(simulated));
  return simulated;
};
const A = (name: string, size: number[], initial = '0', type = 'int32', extra = {}) => V(name, type, initial, { size, ...extra });
const pair = (variables: unknown[], during: string, condition = 'false', extra: object = {}) => M(
  [S('A', { autostart: true, during }), S('B', { priority: 2 })], [T('t', 'A', 'B', { condition })], variables,
  [L('root', null, 'OR', ['A', 'B'])], [], extra as never);
const refused = (model: unknown, text: RegExp) => {
  const { errors, files } = generate(model);
  expect(errors.map((e) => e.message).join('\n')).toMatch(text);
  expect(files).toEqual([]);
  expect(front(model).ir).toBeUndefined();
};
const row = (frame: Frame, name: string, n: number): number[] => Array.from({ length: n }, (_, i) => frame.values[`${name}[${i}]`]);

describe('AR-1 elements', () => {
  it('initial values, read and write, in actions and guards', () => {
    const frames = runBoth(pair([A('a', [3], '[4 5 6]'), V('i'), V('s')], 'a[i] = a[2 - i] * 10; s = a[0] + a[1] + a[2]; i = i + 1;', 'a[1] >= 50 && i == 2'), ['tick', 'tick', 'tick']);
    expect(row(frames[0], 'a', 3)).toEqual([4, 5, 6]);
    expect(row(frames[1], 'a', 3)).toEqual([60, 5, 6]);
    expect(row(frames[2], 'a', 3)).toEqual([60, 50, 6]);
    expect(frames[3]).toMatchObject({ active: 'B', values: { s: 116 } });
  }, 60_000);
  it('two dimensions, one initial value for all, element types saturate', () => {
    const frames = runBoth(pair([A('m', [2, 3], '7', 'uint8'), A('k', [2, 2], '[1 2; 3 4]', 'double'), V('r')], 'm[r][2] = 300; m[1][r] = k[r][1] * 2; r = 1;'), ['tick', 'tick']);
    expect(row(frames[0], 'm', 6)).toEqual([7, 7, 7, 7, 7, 7]);
    expect(row(frames[0], 'k', 4)).toEqual([1, 2, 3, 4]);
    expect(row(frames[2], 'm', 6)).toEqual([7, 7, 255, 4, 8, 255]);
  }, 60_000);
  it('an index may be an element, and is truncated', () => {
    expect(row(runBoth(pair([A('p', [3], '[2 0 1]'), A('a', [3]), V('x', 'double', '1.9')], 'a[p[0]] = 5; a[x] = 6; a[p[p[0]]] = 7;'), ['tick'])[1], 'a', 3)).toEqual([0, 7, 5]);
  }, 60_000);
});

describe('AR-2 index out of range', () => {
  it.each([[2, false], [-0.5, false], [-1, true], [3, true], [1e12, true], [NaN, true], [Infinity, true]])('index %s: fault %s, read and write', (x, fault) => {
    for (const during of ['n = n + 1; a[x] = 9; n = n + 1;', 'n = n + 1; y = a[x]; n = n + 1;']) {
      const frame = runBoth(pair([A('a', [3], '[1 2 3]'), V('x', 'double'), V('y'), V('n')], during), [{ x }])[1];
      expect([frame.fault, frame.values.n]).toEqual([fault, fault ? 1 : 2]);
      if (fault) expect(row(frame, 'a', 3)).toEqual([1, 2, 3]);
    }
  }, 60_000);
  it('each dimension is checked by itself; in a guard too; && protects', () => {
    expect(runBoth(pair([A('m', [2, 3]), V('c')], 'm[0][c] = 1; c = c + 1;'), ['tick', 'tick', 'tick', 'tick'])[4].fault).toBe(true);
    expect(runBoth(pair([A('a', [2]), V('i')], 'i = i + 1;', 'a[i] == 1'), ['tick', 'tick', 'tick']).map((f) => f.fault)).toEqual([false, false, false, true]);
    expect(runBoth(pair([A('a', [2]), V('i')], 'i = i + 1;', 'i < 2 && a[i] == 1'), ['tick', 'tick', 'tick', 'tick'])[4].fault).toBe(false);
  }, 60_000);
  it('the error has its own name and a constant index needs no check', () => {
    const c = (during: string) => generate(pair([A('a', [3]), V('i')], during)).files.filter((f) => f.name.startsWith('production/')).map((f) => f.content).join('\n');
    expect(c('a[i] = 1;')).toMatch(/SM_ERR_INDEX/);
    expect(c('a[2] = 1;')).not.toMatch(/SM_Index|SM_ERR_INDEX/);
  });
});

describe('AR-3 whole arrays', () => {
  it('copy with coercion, and one value for all', () => {
    const frames = runBoth(pair([A('a', [3], '[1 300 -5]'), A('b', [3], '9', 'uint8'), V('n')], 'b = a; a = n + 2;'), ['tick', 'tick']);
    expect(row(frames[1], 'b', 3)).toEqual([1, 255, 0]);
    expect(row(frames[1], 'a', 3)).toEqual([2, 2, 2]);
  }, 60_000);
  it('a fault in the value stores nothing', () => {
    expect(row(runBoth(pair([A('a', [2], '4'), V('z')], 'a = 1 / z;'), ['tick'])[1], 'a', 2)).toEqual([4, 4]);
  }, 60_000);
});

describe('AR-4 with scope, range, functions and loops', () => {
  it('a constant lookup table read by a graphical function', () => {
    const find = F('find', [['u', 'int32']], ['r', 'int32'], [J('a', 'junction', { autostart: true }), J('b')],
      [T('0', 'a', 'a', { condition: 'i < 3 && table[i] < u', conditionAction: 'i = i + 1;' }), T('1', 'a', 'b', { order: 2, conditionAction: 'r = i;' })], [['i', 'int32', '0']]);
    const model = pair([A('table', [4], '[10 20 30 40]', 'int32', { scope: 'constant' }), V('x'), V('y')], 'y = find(x);', 'false', { functions: [find] });
    expect(runBoth(model, [{ x: 5 }, { x: 25 }, { x: 99 }]).map((f) => f.values.y)).toEqual([0, 0, 2, 3]);
    refused(pair([A('table', [4], '1', 'int32', { scope: 'constant' })], 'table[1] = 2;'), /table/);
  }, 60_000);
  it('the range holds for every element', () => {
    const frames = runBoth(pair([A('a', [2], '1', 'int32', { maximum: 5 }), V('n')], 'a[1] = n; n = n + 3;'), ['tick', 'tick', 'tick']);
    expect(frames.map((f) => f.fault)).toEqual([false, false, false, true]);
    refused(pair([A('a', [2], '[1 6]', 'int32', { maximum: 5 })], ''), /a/);
  }, 60_000);
});

describe('AR-5 refused', () => {
  const v = () => [A('a', [3]), A('b', [2]), A('m', [2, 2]), V('x')];
  it.each(['x = a;', 'a = b;', 'x = a + 1;', 'a = a + 1;', 'x = a[0][1];', 'x = m[0];', 'm[0] = 1;', 'x[0] = 1;', 'x = x[0];', 'a[3] = 1;', 'x = a[-1];', 'x = max(a, 1);', 'x = m[1][2];'])('%s', (during) => {
    refused(pair(v(), during), /a|b|m|x/);
  });
  it('conditions and sizes', () => {
    refused(pair(v(), '', 'a == b'), /a/);
    refused(pair(v(), '', 'hasChanged(a)'), /a/);
    for (const size of [[0], [2.5], [-1], [2, 2, 2], [], [5000]]) refused(pair([A('q', size as number[])], ''), /q/);
    for (const text of ['[1 2]', '[1 2 3 4]', '[1 x 3]', '[1 2; 3]']) refused(pair([A('q', [3], text)], ''), /q/);
  });
  it('needs the feature it uses', () => {
    expect(requiredFeaturesOf(arrayChart() as never)).toContain('arrays');
    expect(requiredFeaturesOf(pair([V('x')], '') as never)).toEqual([]);
  });
});

describe('AR-6 export', () => {
  it('simulation and C agree, also as C90', () => {
    const ops: Op[] = [...[3, 8, 1, 9, 9, 4, 12, 0, 2].map((x) => ({ x })), 'tick', 'tick', { x: -30 }, 'tick'];
    const frames = runBoth(arrayChart(), ops);
    expect(new Set(frames.map((f) => f.active)).size).toBeGreaterThan(1);
    expect(comparable(execute(join(workspace.directory, 'c90'), { ...arrayChart(), verification: { cStandard: 'c90' } }, ops, 'c90'))).toEqual(comparable(frames));
  }, 60_000);
  it('generated unit tests pass, no MISRA finding', () => {
    const directory = join(workspace.directory, 'export');
    expect(runGeneratedTests(directory, arrayChart())).toMatch(/Summary: [1-9]\d* passed, 0 failed/);
    expect(misraFindings(directory)).toEqual([]);
  }, 120_000);
});
