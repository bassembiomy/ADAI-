/**
 * Planner-owned acceptance tests - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-stateflow-remaining-features.md (WP-3).
 * Variables: optional `scope` ('input' | 'output' | 'constant' | 'parameter', absent = local), `minimum`, `maximum`, `unit`,
 * `description`, `enumType` (name of a type in the model's `enumTypes`; the variable's `type` is then 'int32').
 *  - A chart never writes an input, a constant or a parameter.
 *  - A value outside minimum..maximum latches SM_ERR_RANGE: stores after coercion (the target keeps its value), inputs at the
 *    start of a wake-up (nothing runs). The same for an enumeration input that holds no literal of its type.
 *  - Enumerations are compared for equality and assigned, nothing else; literals are written Type.Literal.
 *  - C: constants are members of `const SM_Constants_t SM_Constants`, parameters of `const SM_Parameters_t SM_Parameters`.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import {
  L, M, S, T, V, comparable, dataChart, execute, front, generate, misraFindings, runGeneratedTests, simulate, type Frame, type Op,
} from './smChartTestKit';
import { requiredFeaturesOf } from './smFeatures';

let workspace: GeneratedCodeTestWorkspace;
let serial = 0;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('stateflow-data-scope'); });
afterAll(() => workspace.cleanup());

const runBoth = (model: unknown, ops: readonly Op[]): Frame[] => {
  const simulated = simulate(model, ops);
  expect(comparable(execute(join(workspace.directory, `c${serial++}`), model, ops))).toEqual(comparable(simulated));
  return simulated;
};
const Mode = { name: 'Mode', literals: [{ name: 'Off', value: 0 }, { name: 'Heat', value: 5 }, { name: 'Cool', value: -2 }] };
const pair = (variables: unknown[], during: string, condition = 'false', extra: Record<string, unknown> = {}, action = '') => M(
  [S('A', { autostart: true, during }), S('B', { priority: 2 })], [T('t', 'A', 'B', { condition, action })], variables,
  [L('root', null, 'OR', ['A', 'B'])], [], extra);
const refused = (model: unknown, text: RegExp) => {
  const { errors, files } = generate(model);
  expect(errors.map((e) => e.message).join('\n')).toMatch(text);
  expect(files).toEqual([]);
  expect(front(model).ir).toBeUndefined();
};
const file = (model: unknown, name: RegExp) => generate(model).files.filter((f) => name.test(f.name)).map((f) => f.content).join('\n');

describe('DS-1 scope', () => {
  const chart = () => pair([V('u', 'int16', '0', { scope: 'input' }), V('y', 'int32', '0', { scope: 'output' }), V('K', 'int32', '7', { scope: 'constant' }),
    V('gain', 'double', '1.5', { scope: 'parameter' }), V('n')], 'n = n + 1; y = u * gain + K;', 'n >= 3');
  it('runs the same in simulation and C', () => {
    expect(runBoth(chart(), [{ u: 4 }, 'tick', { u: -10 }]).map((f) => f.values.y)).toEqual([0, 13, 13, -8]);
  }, 60_000);
  it('constants and parameters are const data outside the instance', () => {
    const headers = file(chart(), /^production\/.*\.h$/);
    const data = /typedef struct[^}]*}\s*SM_Data_t;/.exec(headers)?.[0] ?? '';
    expect(data).toMatch(/\bu;/);
    expect(data).not.toMatch(/\bK;|\bgain;/);
    expect(headers).toMatch(/extern const SM_Constants_t SM_Constants;/);
    expect(headers).toMatch(/extern const SM_Parameters_t SM_Parameters;/);
  });
  it.each(['input', 'constant', 'parameter'])('a write to an %s is refused', (scope) => {
    const v = [V('q', 'int32', '1', { scope }), V('n')];
    refused(pair(v, 'q = 2;'), new RegExp(`q.*${scope}|${scope}.*q`, 'is'));
    refused(pair(v, '', 'true', {}, 'q = 2;'), /q/);
    refused(M([S('A', { autostart: true }), S('B')], [T('t', 'A', 'B', { condition: 'n > 1', conditionAction: 'q = 2;' })], v,
      [L('root', null, 'OR', ['A', 'B'])]), /q/);
  });
  it('unit and description are documentation: they change no behaviour and appear in the C comment', () => {
    const with_ = pair([V('n', 'int32', '0', { unit: 'rpm', description: 'Shaft speed */ x' })], 'n = n + 1;');
    expect(requiredFeaturesOf(with_ as never)).toEqual([]);
    const headers = file(with_, /^production\/.*\.h$/);
    expect(headers).toMatch(/rpm/);
    expect(headers).toMatch(/Shaft speed/);
    expect(headers).not.toMatch(/Shaft speed \*\/ x/);
    expect(runBoth(with_, ['tick'])[1].values.n).toBe(1);
  }, 60_000);
});

describe('DS-2 range', () => {
  const bounded = (type: string, extra: Record<string, unknown>, during: string) => pair([V('u', 'double', '0', { scope: 'input' }), V('y', type, '1', extra), V('n')], `${during} n = n + 1;`);
  it('a store outside the range latches; the target keeps its value and nothing later runs', () => {
    const frames = runBoth(bounded('int32', { minimum: -3, maximum: 10 }, 'y = u;'), [{ u: 10.9 }, { u: -3 }, { u: 11 }, 'tick']);
    expect(frames.map((f) => [f.values.y, f.values.n, f.fault])).toEqual([[1, 0, false], [10, 1, false], [-3, 2, false], [-3, 2, true], [-3, 2, true]]);
  }, 60_000);
  it('one bound alone, double, and a saturated value is checked after saturation', () => {
    expect(runBoth(bounded('double', { maximum: 2.5 }, 'y = u;'), [{ u: 2.5 }, { u: -1e9 }, { u: 2.50001 }]).map((f) => f.fault)).toEqual([false, false, false, true]);
    expect(runBoth(bounded('uint8', { maximum: 254 }, 'y = u;'), [{ u: 254.9 }, { u: 9000 }]).map((f) => f.fault)).toEqual([false, false, true]);
  }, 60_000);
  it.each([[6, false], [6.5, true], [NaN, true], [-Infinity, true]])('input %s with maximum 6, minimum 0: fault %s', (value, fault) => {
    const model = pair([V('u', 'double', '0', { scope: 'input', minimum: 0, maximum: 6 }), V('n')], 'n = n + 1;');
    expect(runBoth(model, ['tick', { u: value }])[2]).toMatchObject({ fault, values: { n: fault ? 1 : 2 } });
  }, 60_000);
  it('the error has its own name', () => {
    expect(file(bounded('int32', { maximum: 3 }, 'y = u;'), /sm_config\.h$/)).toMatch(/SM_ERR_RANGE/);
    expect(file(pair([V('n')], 'n = n + 1;'), /^production\//)).not.toMatch(/SM_ERR_RANGE/);
  });
  it('wrong bounds are refused', () => {
    refused(pair([V('n', 'int32', '5', { maximum: 4 })], ''), /n/);
    refused(pair([V('n', 'int32', '0', { minimum: 4, maximum: 1 })], ''), /n/);
    refused(pair([V('n', 'uint8', '0', { maximum: 300 })], ''), /n/);
    refused(pair([V('n', 'bool', '0', { maximum: 1 })], ''), /n/);
  });
});

describe('DS-3 enumerations', () => {
  const E = (name: string, initial = 'Mode.Off', extra = {}) => V(name, 'int32', initial, { enumType: 'Mode', ...extra });
  const model = (during: string, condition = 'false', extra: object[] = []) => pair([E('m', 'Mode.Off', { scope: 'input' }), E('o'), V('n'), ...extra], during, condition, { enumTypes: [Mode] });
  it('compare and assign', () => {
    const frames = runBoth(model('o = m; n = n + 1;', 'm == Mode.Cool && o != Mode.Off'), ['tick', { m: 5 }, { m: -2 }]);
    expect(frames.map((f) => [f.active, f.values.o])).toEqual([['A', 0], ['A', 0], ['A', 5], ['B', 5]]);
  }, 60_000);
  it('the chart `enumeration` of the Stateflow reference run', () => {
    const chart = M(
      [S('A', { autostart: true, during: 'm = Mode.Heat; h = m == Mode.Heat;' }), S('B', { priority: 2, entry: 'm = Mode.Cool; q = 1;' })],
      [T('t', 'A', 'B', { condition: 'm == Mode.Heat && x == 1' })],
      [V('x', 'int32', '0', { scope: 'input' }), E('m', 'Mode.Heat'), V('q'), V('h', 'bool', 'false')],
      [L('root', null, 'OR', ['A', 'B'])], [], { enumTypes: [Mode] });
    const frames = runBoth(chart, [{ x: 1 }, { x: 1 }]);
    expect(frames.map((f) => [f.values.q, f.values.h])).toEqual([[0, 0], [1, 0], [1, 0]]);
  }, 60_000);
  it('an input with no literal of the type latches the range error before anything runs', () => {
    expect(runBoth(model('n = n + 1;'), ['tick', { m: 1 }])[2]).toMatchObject({ fault: true, values: { n: 1 } });
  }, 60_000);
  it('C has the type with an explicit value for each literal', () => {
    const headers = file(model('o = Mode.Heat;'), /^production\/.*\.h$/);
    expect(headers).toMatch(/typedef enum[^}]*Off = 0[^}]*Heat = 5[^}]*Cool = -2[^}]*}\s*\w*Mode\w*;/);
  });
  it.each(['n = m + 1;', 'n = m;', 'o = 5;', 'o = n;', 'n = Mode.Heat;', 'o = Mode.Nothing;', 'o = Other.Off;'])('refused: %s', (text) => refused(model(text), /Mode|enum|Other/i));
  it.each(['m > Mode.Off', 'm == 5', 'm', '!m', 'm == n', 'max(m, o) == Mode.Off'])('refused condition: %s', (text) => refused(model('', text), /Mode|enum/i));
  it('a comparison of two types is refused', () => {
    refused(pair([E('m'), V('g', 'int32', 'Gear.P', { enumType: 'Gear' })], '', 'm == g', { enumTypes: [Mode, { name: 'Gear', literals: [{ name: 'P', value: 0 }] }] }), /Mode|Gear/);
  });
  it('wrong types are refused', () => {
    const one = (literals: object[], name = 'Mode') => pair([V('n')], '', 'false', { enumTypes: [{ name, literals }] });
    refused(one([{ name: 'A', value: 1 }, { name: 'B', value: 1 }]), /A|B/);
    refused(one([{ name: 'A', value: 1 }, { name: 'A', value: 2 }]), /A/);
    refused(one([]), /Mode/);
    refused(one([{ name: 'A', value: 1.5 }]), /A/);
    refused(one([{ name: 'A', value: 3e9 }]), /A/);
    refused(one([{ name: 'int', value: 1 }]), /int/);
    refused(pair([V('m', 'int32', 'Mode.No', { enumType: 'Mode' })], '', 'false', { enumTypes: [Mode] }), /No/);
    refused(pair([V('m', 'int32', 'Mode.Off', { enumType: 'Gone' })], '', 'false', { enumTypes: [Mode] }), /Gone/);
  });
});

describe('DS-4 file', () => {
  it('needs the features it uses', () => {
    expect(requiredFeaturesOf(dataChart() as never)).toEqual(['data-scope', 'enumerations', 'math-functions']);
    expect(requiredFeaturesOf(pair([V('n', 'int32', '0', { maximum: 3 })], '') as never)).toEqual(['data-scope']);
    expect(requiredFeaturesOf(pair([V('n')], '', 'false', { enumTypes: [] }) as never)).toEqual([]);
  });
});

describe('DS-5 export', () => {
  it('simulation and C agree, also as C90', () => {
    const ops: Op[] = [{ m: 5, u: 3 }, { u: 9 }, 'tick', { m: -2, u: 20 }, 'tick', { m: 0 }, 'tick', { m: 5, u: 8 }, 'tick', { u: 101 }, 'tick'];
    const frames = runBoth(dataChart(), ops);
    expect(new Set(frames.map((f) => f.active)).size).toBeGreaterThan(3);
    expect(frames.at(-1)!.fault).toBe(true);
    expect(comparable(execute(join(workspace.directory, 'c90'), { ...dataChart(), verification: { cStandard: 'c90' } }, ops, 'c90'))).toEqual(comparable(frames));
  }, 60_000);
  it('generated unit tests pass, no MISRA finding', () => {
    const directory = join(workspace.directory, 'export');
    expect(runGeneratedTests(directory, dataChart())).toMatch(/Summary: [1-9]\d* passed, 0 failed/);
    expect(misraFindings(directory)).toEqual([]);
  }, 120_000);
});
