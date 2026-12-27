/**
 * Planner-owned acceptance tests - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-stateflow-remaining-features.md (WP-4).
 * The model's optional `functions`:
 *  graphical:  { id, name, kind: 'graphical', inputs: [{ name, type }], output: { name, type }, locals?: [{ name, type, initialValue }],
 *                junctions, transitions } - junctions and transitions as in a chart; the flow starts at the `autostart` junction and
 *                uses the WP-2 rules (guards and condition actions only); it ends at a junction where nothing further is possible.
 *  truthTable: { id, name, kind: 'truthTable', inputs, output, locals?, conditions: [{ expression, description? }],
 *                decisions: [{ entries: ('T' | 'F' | '-')[], action, description? }] } - the first matching decision runs.
 *  - Inputs are passed by value and coerced like a store; output and locals start at 0 / their initial value on every call.
 *  - A function reads chart data but writes only its own output and locals. So a call in an expression has no side effect.
 *  - No recursion: a call cycle is refused with its path. A fault in a function latches; the caller stores nothing.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import {
  F, J, L, M, S, T, TT, V, comparable, execute, front, functionChart, generate, misraFindings, runGeneratedTests, simulate, type Frame, type Op,
} from './smChartTestKit';
import { requiredFeaturesOf } from './smFeatures';
import { checkTruthTable } from './smTruthTable';

let workspace: GeneratedCodeTestWorkspace;
let serial = 0;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('stateflow-functions'); });
afterAll(() => workspace.cleanup());

const runBoth = (model: unknown, ops: readonly Op[]): Frame[] => {
  const simulated = simulate(model, ops);
  expect(comparable(execute(join(workspace.directory, `c${serial++}`), model, ops))).toEqual(comparable(simulated));
  return simulated;
};
const using = (during: string, functions: unknown[], condition = 'false', variables: unknown[] = [V('x'), V('y'), V('n')]) => M(
  [S('A', { autostart: true, during }), S('B', { priority: 2 })], [T('t', 'A', 'B', { condition })], variables,
  [L('root', null, 'OR', ['A', 'B'])], [], { functions });
const refused = (model: unknown, text: RegExp) => {
  const { errors, files } = generate(model);
  expect(errors.map((e) => e.message).join('\n')).toMatch(text);
  expect(files).toEqual([]);
  expect(front(model).ir).toBeUndefined();
};
const start = J('a', 'junction', { autostart: true });
const twice = (type = 'int32') => F('twice', [['u', type]], ['r', type], [start, J('b')], [T('1', 'a', 'b', { conditionAction: 'r = u * 2;' })]);
const sum = F('sum', [['k', 'int32']], ['r', 'int32'], [start, J('b')],
  [T('0', 'a', 'a', { condition: 'i < k', conditionAction: 'i = i + 1; r = r + i;' }), T('1', 'a', 'b', { order: 2 })], [['i', 'int32', '0']]);

describe('GF-1 graphical functions', () => {
  it('a call in an action, in a guard and nested', () => {
    const frames = runBoth(using('y = twice(twice(x) + 1);', [twice()], 'twice(y) > 20'), [{ x: 2 }, { x: 3 }, 'tick']);
    expect(frames.map((f) => [f.active, f.values.y])).toEqual([['A', 0], ['A', 10], ['A', 14], ['B', 14]]);
  }, 60_000);
  it('a loop; output and locals start again on every call', () => {
    expect(runBoth(using('y = sum(x);', [sum]), [{ x: 4 }, 'tick', { x: 0 }]).map((f) => f.values.y)).toEqual([0, 10, 10, 0]);
  }, 60_000);
  it('branches in order; chart data is read', () => {
    const clip = F('clip', [['u', 'int32']], ['r', 'int32'], [start, J('b')],
      [T('1', 'a', 'b', { condition: 'u > n', conditionAction: 'r = n;' }), T('2', 'a', 'b', { order: 2, condition: 'u < 0', conditionAction: 'r = -1;' }),
        T('3', 'a', 'b', { order: 3, conditionAction: 'r = u;' })]);
    expect(runBoth(using('y = clip(x);', [clip], 'false', [V('x'), V('y'), V('n', 'int32', '5')]), [{ x: 9 }, { x: 3 }, { x: -8 }]).map((f) => f.values.y)).toEqual([0, 5, 3, -1]);
  }, 60_000);
  it('arguments and result are coerced to their types', () => {
    expect(runBoth(using('y = twice(x);', [twice('uint8')]), [{ x: 300 }, { x: -4 }, { x: 100 }, { x: 130 }]).map((f) => f.values.y)).toEqual([0, 255, 0, 200, 255]);
    expect(runBoth(using('y = twice(x / 4.0) * 10;', [twice('double')]), [{ x: 5 }])[1].values.y).toBe(25);
  }, 60_000);
  it('a function calls another one', () => {
    const quad = F('quad', [['u', 'int32']], ['r', 'int32'], [start, J('b')], [T('1', 'a', 'b', { conditionAction: 'r = twice(twice(u));' })]);
    expect(runBoth(using('y = quad(x);', [quad, twice()]), [{ x: 3 }])[1].values.y).toBe(12);
  }, 60_000);
  it('a fault inside latches and the caller stores nothing; && does not call the right side', () => {
    const inverse = F('inverse', [['u', 'int32']], ['r', 'int32'], [start, J('b')], [T('1', 'a', 'b', { conditionAction: 'r = 100 / u;' })]);
    const frames = runBoth(using('y = inverse(x); n = n + 1;', [inverse], 'x != 0 && inverse(x) > 60'), [{ x: 4 }, { x: 0 }]);
    expect(frames.map((f) => [f.values.y, f.values.n, f.fault])).toEqual([[0, 0, false], [25, 1, false], [25, 1, true]]);
  }, 60_000);
  it('a loop without end latches the flow limit', () => {
    const endless = F('endless', [['u', 'int32']], ['r', 'int32'], [start], [T('0', 'a', 'a', { condition: 'u > 0' })]);
    expect(runBoth(using('y = endless(x);', [endless]), ['tick', { x: 1 }]).map((f) => f.fault)).toEqual([false, false, true]);
  }, 60_000);
});

describe('GF-2 refused functions', () => {
  const one = (transition: object, extra: Record<string, unknown> = {}) => using('y = f(x);', [{ ...F('f', [['u', 'int32']], ['r', 'int32'], [start, J('b')], [T('q', 'a', 'b', transition as never)]), ...extra }]);
  it('recursion, with the path', () => {
    const f = (name: string, calls: string) => F(name, [['u', 'int32']], ['r', 'int32'], [start, J('b')], [T('1', 'a', 'b', { conditionAction: `r = ${calls}(u);` })]);
    refused(using('y = f(x);', [f('f', 'g'), f('g', 'h'), f('h', 'f')]), /f\W+g\W+h\W+f/);
    refused(using('', [f('f', 'f')]), /f\W+f/);
  });
  it.each([
    [{ conditionAction: 'y = u;' }, /y/], [{ conditionAction: 'u = 2;' }, /u/], [{ action: 'r = 2;' }, /action/i], [{ condition: 'after(2, tick)' }, /after/],
    [{ condition: 'in(A)' }, /in/], [{ condition: 'hasChanged(x)' }, /hasChanged/], [{ type: 'after', afterTicks: 2 }, /f/], [{ trigger: { kind: 'signal', signalId: 'E' } }, /f/],
    [{ conditionAction: 'r = nothing;' }, /nothing/],
  ])('content %j', (transition, text) => refused(one(transition), text));
  it('names, arguments, start', () => {
    refused(using('y = twice(x, 1);', [twice()]), /twice/);
    refused(using('y = twice();', [twice()]), /twice/);
    refused(using('y = missing(x);', [twice()]), /missing/);
    refused(one({}, { name: 'x' }), /x/);
    refused(one({}, { name: 'max' }), /max/);
    refused(one({}, { name: 'while' }), /while/);
    refused(using('', [twice(), twice()]), /twice/);
    refused(using('', [F('f', [['u', 'int32'], ['u', 'int32']], ['r', 'int32'], [start], [])]), /u/);
    refused(using('', [F('f', [['u', 'int32']], ['r', 'int32'], [J('a')], [])]), /f/);
  });
});

const table = (decisions: Array<[string, string]>, conditions = ['u > 10', 'w == 1']) => TT('pick', [['u', 'int32'], ['w', 'int32']], ['r', 'int32'], conditions, decisions);
const full: Array<[string, string]> = [['TT', 'r = 1;'], ['TF', 'r = 2;'], ['F-', 'r = u + 3;']];

describe('TT-1 truth tables', () => {
  it('the decision whose column matches', () => {
    expect(runBoth(using('y = pick(x, n);', [table(full)]), [{ x: 11, n: 1 }, { n: 0 }, { x: 10 }, { n: 1 }]).map((f) => f.values.y)).toEqual([0, 1, 2, 13, 13]);
  }, 60_000);
  it('the first match wins and a last column of dashes is the default', () => {
    expect(runBoth(using('y = pick(x, n);', [table([['T-', 'r = 7;'], ['-T', 'r = 8;'], ['--', 'r = 9;']])]), [{ x: 11, n: 1 }, { x: 1 }, { n: 0 }]).map((f) => f.values.y)).toEqual([0, 7, 8, 9]);
  }, 60_000);
  it('one branch per decision, traceable', () => {
    const c = generate(using('y = pick(x, n);', [table(full)])).files.filter((f) => /^production\/.*\.c$/.test(f.name)).map((f) => f.content).join('\n');
    for (const id of ['D1', 'D2', 'D3']) expect(c).toMatch(new RegExp(`pick[^\\n]*${id}\\b|${id}\\b[^\\n]*pick`));
  });
});

describe('TT-2 the check of a table', () => {
  const check = (decisions: Array<[string, string]>, conditions?: string[]) => checkTruthTable(table(decisions, conditions) as never);
  it('missing combinations are named', () => {
    expect(check(full)).toEqual({ missing: [], unreachable: [], overlapping: [] });
    expect(check(full.slice(0, 2)).missing.sort()).toEqual(['FF', 'FT']);
    refused(using('', [table(full.slice(0, 2))]), /pick.*(FF|FT)/s);
  });
  it('a decision that can never run is refused; an overlap of two decisions is reported, not the default column', () => {
    expect(check([['T-', ''], ['F-', ''], ['-T', '']])).toMatchObject({ unreachable: [3] });
    refused(using('', [table([['T-', 'r = 1;'], ['F-', 'r = 2;'], ['-T', 'r = 3;']])]), /pick.*D?3/s);
    expect(check([['T-', ''], ['-T', ''], ['--', '']])).toEqual({ missing: [], unreachable: [], overlapping: [[1, 2]] });
  });
  it('wrong tables are refused', () => {
    refused(using('', [table([['T', 'r = 1;'], ['--', 'r = 2;']])]), /pick/);
    refused(using('', [table([['TX', 'r = 1;'], ['--', 'r = 2;']])]), /pick/);
    refused(using('', [table([['--', 'r = 1;']], ['u >', 'w == 1'])]), /pick/);
    refused(using('', [table([['--', 'y = 1;']])]), /y/);
    refused(using('', [table([], [])]), /pick/);
    refused(using('', [TT('pick', [['u', 'int32']], ['r', 'int32'], Array.from({ length: 13 }, (_, i) => `u > ${i}`), [['-'.repeat(13), 'r = 1;']])]), /pick/);
  });
});

describe('FN-1 file and export', () => {
  it('needs the features it uses', () => {
    expect(requiredFeaturesOf(functionChart() as never)).toEqual(expect.arrayContaining(['graphical-functions', 'truth-tables']));
    expect(requiredFeaturesOf(using('', []) as never)).toEqual([]);
  });
  it('a function nothing calls gives no unused C code', () => {
    expect(generate(using('y = x;', [twice()])).files.filter((f) => f.name.startsWith('production/')).map((f) => f.content).join('\n')).not.toMatch(/twice\s*\(/);
  });
  it('simulation and C agree, also as C90', () => {
    const ops: Op[] = [{ x: 3 }, 'tick', { x: 14 }, 'tick', { x: 25 }, 'tick', { x: 5 }, 'tick', { x: 28 }, 'tick', 'tick', 'tick', { x: 40 }, 'tick', { x: 0 }, 'tick', { x: 9 }];
    const frames = runBoth(functionChart(), ops);
    expect(new Set(frames.map((f) => f.active)).size).toBeGreaterThan(2);
    expect(comparable(execute(join(workspace.directory, 'c90'), { ...functionChart(), verification: { cStandard: 'c90' } }, ops, 'c90'))).toEqual(comparable(frames));
  }, 60_000);
  it('generated unit tests pass, no MISRA finding', () => {
    const directory = join(workspace.directory, 'export');
    expect(runGeneratedTests(directory, functionChart())).toMatch(/Summary: [1-9]\d* passed, 0 failed/);
    expect(misraFindings(directory)).toEqual([]);
  }, 120_000);
});
