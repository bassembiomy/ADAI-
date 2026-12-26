/**
 * Planner-owned acceptance tests - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-stateflow-remaining-features.md (WP-7).
 * Variables (also function inputs, outputs, locals and array elements) of type int8/uint8/int16/uint16/int32/uint32 with an optional
 * `fractionLength` 1..31 are fixed point: fixdt(signed, bits, fractionLength). The simulation shows and stores real-world values, C
 * the stored integer. Rules, from the R2026b reference run (docs/state-machine/stateflow-reference-R2026b.md):
 *  - integers and integer literals are fixed point with fraction 0; + - * and unary minus are exact;
 *  - a / b is the quotient of the two stored integers truncated toward zero, with fraction fa - fb; a zero divisor faults;
 *  - comparison, min, max and abs are exact;
 *  - a store rounds toward minus infinity to the target's fraction (also into an integer), then saturates or faults (overflowPolicy);
 *  - as soon as one operand is float/double or a decimal literal, or a function works on doubles, that operation is in double; a double
 *    stored in fixed point is truncated toward zero at the target's fraction (as a double stored in an integer today);
 *  - an intermediate result that may need more than 64 bits is refused with the expression; int64/uint64 do not mix with fixed point.
 * The oracle below is exact BigInt arithmetic written from these rules, not ADIA code.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import {
  F, J, L, M, S, T, V, comparable, execute, fixedChart, front, generate, misraFindings, runGeneratedTests, simulate, type Frame, type Op,
} from './smChartTestKit';
import { requiredFeaturesOf } from './smFeatures';

let workspace: GeneratedCodeTestWorkspace;
let serial = 0;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('stateflow-fixed-point'); });
afterAll(() => workspace.cleanup());

const runBoth = (model: unknown, ops: readonly Op[]): Frame[] => {
  const simulated = simulate(model, ops);
  expect(comparable(execute(join(workspace.directory, `c${serial++}`), model, ops))).toEqual(comparable(simulated));
  return simulated;
};
const Q = (name: string, type: string, fractionLength: number, initial = '0', extra = {}) => V(name, type, initial, { fractionLength, ...extra });
const pair = (variables: unknown[], during: string, condition = 'false', extra: object = {}) => M(
  [S('A', { autostart: true, during }), S('B', { priority: 2 })], [T('t', 'A', 'B', { condition })], variables,
  [L('root', null, 'OR', ['A', 'B'])], [], extra as never);
const refused = (model: unknown, text: RegExp) => {
  const { errors, files } = generate(model);
  expect(errors.map((e) => e.message).join('\n')).toMatch(text);
  expect(files).toEqual([]);
  expect(front(model).ir).toBeUndefined();
};
const one = (variables: unknown[], during: string, ops: Op[] = ['tick']) => runBoth(pair(variables, during), ops).at(-1)!;

describe('FP-1 the values measured in Stateflow R2026b', () => {
  const a = Q('a', 'int16', 8, '3.30078125'); const b = Q('b', 'int16', 8, '-1.69921875');
  const c = Q('c', 'int16', 4, '-5.1875'); const d = Q('d', 'int16', 10, '2.7177734375');
  it.each([
    ['a + b', [a, b], ['int16', 8], 1.6015625], ['a - b', [a, b], ['int16', 8], 5], ['a * b', [a, b], ['int16', 8], -5.609375], ['a / b', [a, b], ['int16', 8], -1],
    ['c + d', [c, d], ['int16', 6], -2.484375], ['c * d', [c, d], ['int32', 12], -14.0986328125], ['d', [d], ['int8', 3], 2.625], ['c', [c], ['int16', 0], -6],
    ['p + q', [Q('p', 'int16', 8, '120.5'), Q('q', 'int16', 8, '100.25')], ['int16', 8], 127.99609375],
    ['p * q', [Q('p', 'int16', 8, '120.5'), Q('q', 'int16', 8, '100.25')], ['int16', 8], 127.99609375],
    ['q - p', [Q('p', 'int16', 8, '120.5'), Q('q', 'int16', 8, '-100')], ['uint16', 8], 0],
  ] as Array<[string, unknown[], [string, number], number]>)('%s', (text, variables, [type, fraction], expected) => {
    expect(one([...variables, fraction === 0 ? V('r', type) : Q('r', type, fraction)], `r = ${text};`).values.r).toBe(expected);
  }, 60_000);
  it('comparison keeps the finer scaling', () => {
    expect(runBoth(pair([Q('a', 'int16', 4, '1.5'), Q('b', 'int16', 12, '1.500244140625')], '', 'a < b'), ['tick'])[1].active).toBe('B');
    expect(runBoth(pair([Q('a', 'int16', 4, '1.5'), Q('b', 'int16', 12, '1.5')], '', 'a == b && !(a < b)'), ['tick'])[1].active).toBe('B');
  }, 60_000);
  it('comparison with a decimal and with an integer literal', () => {
    const flag = (name: string) => V(name, 'bool', 'false');
    expect(one([Q('a', 'int16', 4, '1.5'), Q('b', 'int16', 12, '1.500244140625'), flag('p'), flag('r'), flag('w')],
      'p = a < b; r = a == 1.5; w = a > 1;').values).toMatchObject({ p: 1, r: 1, w: 1 });
  }, 60_000);
});

/**
 * The rule of Stateflow's fixed point, written a second time from the 300 measured expressions (FP-7): a value has a
 * stored integer, a type (signed, width) and a fraction; an operation is 32 bit and saturates.
 */
interface Fx { s: bigint; f: number; signed: boolean; width: number }
const TYPES: Record<string, [bigint, bigint]> = {
  int8: [-128n, 127n], uint8: [0n, 255n], int16: [-32768n, 32767n], uint16: [0n, 65535n], int32: [-2147483648n, 2147483647n], uint32: [0n, 4294967295n],
};
const input = (s: bigint, type: string, f: number): Fx => ({ s, f, signed: !type.startsWith('u'), width: Number(type.replace(/\D/g, '')) });
const limit = (v: bigint, type: string): bigint => { const [low, high] = TYPES[type]; return v < low ? low : v > high ? high : v; };
const as32 = (v: bigint, signed: boolean): bigint => limit(v, signed ? 'int32' : 'uint32');
const wideUnsigned = (v: Fx): boolean => v.width === 32 && !v.signed;
const floorAt = ({ s, f }: Fx, to: number): bigint => (to >= f ? s << BigInt(to - f) : s >> BigInt(f - to));
const store = (v: Fx, type: string, fraction: number): number => Number(limit(floorAt(v, fraction), type)) / 2 ** fraction;
const result = (s: bigint, signed: boolean, f: number): Fx => ({ s: as32(s, signed), signed, width: 32, f });
const aligned = (a: Fx, b: Fx): { x: bigint; y: bigint; f: number; signed: boolean } => {
  let f = a.f; let signed = !wideUnsigned(a) && !wideUnsigned(b);
  if (a.f !== b.f) {
    const [low, high] = a.f < b.f ? [a, b] : [b, a];
    // The bits above the point that the operand with the coarser fraction can use; the rest of 32 is for the fraction.
    const whole = low.width - Number(low.signed) - low.f;
    const room = wideUnsigned(high) ? 32 : 31;
    if (whole + high.f <= room) { f = high.f; signed = !wideUnsigned(high); } else { signed = low.signed; f = Math.min(high.f, 32 - Number(signed) - whole); }
  }
  return { x: as32(floorAt(a, f), signed), y: as32(floorAt(b, f), signed), f, signed };
};
const literal = (n: number): Fx => ({ s: BigInt(n), f: 0, signed: true, width: Math.max(8, n.toString(2).length + 1) });
type Tree = { text: string; value: (env: Record<string, Fx>) => Fx | null };

const randomTree = (r: (n: number) => number, names: string[], depth: number): Tree => {
  if (depth === 0 || r(5) === 0) {
    if (r(6) === 0) { const n = 1 + r(9); return { text: `${n}`, value: () => literal(n) }; }
    const name = names[r(names.length)];
    return { text: name, value: (env) => env[name] };
  }
  const left = randomTree(r, names, depth - 1); const right = randomTree(r, names, depth - 1);
  const both = (operation: (a: Fx, b: Fx) => Fx | null) => (env: Record<string, Fx>) => {
    const [a, b] = [left.value(env), right.value(env)];
    return a === null || b === null ? null : operation(a, b);
  };
  const common = (operation: (a: bigint, b: bigint) => bigint) => both((a, b) => { const { x, y, f, signed } = aligned(a, b); return result(operation(x, y), signed, f); });
  const product = (operation: (a: bigint, b: bigint) => bigint | null, sign: 1 | -1) => both((a, b) => {
    const signed = !wideUnsigned(a) && !wideUnsigned(b);
    const s = operation(as32(a.s, signed), sign < 0 ? b.s : as32(b.s, signed));
    return s === null ? null : result(s, signed, a.f + sign * b.f);
  });
  switch (r(7)) {
    case 0: case 1: return { text: `(${left.text} + ${right.text})`, value: common((a, b) => a + b) };
    case 2: return { text: `(${left.text} - ${right.text})`, value: common((a, b) => a - b) };
    case 3: return { text: `(${left.text} * ${right.text})`, value: product((a, b) => a * b, 1) };
    case 4: return { text: `(${left.text} / ${right.text})`, value: product((a, b) => (b === 0n ? null : a / b), -1) };
    case 5: return { text: `min(${left.text}, ${right.text})`, value: common((a, b) => (a < b ? a : b)) };
    default: return { text: `(-${left.text})`, value: (env) => { const a = left.value(env); return a && result(-a.s, !wideUnsigned(a), a.f); } };
  }
};

describe('FP-2 random expressions against the measured rule', () => {
  it.each([1, 2, 3, 4])('set %s', (set) => {
    let state = 7919 * set;
    const r = (n: number): number => { state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff; return (state >> 8) % n; };
    const kinds = Object.keys(TYPES);
    let accepted = 0; let compared = 0;
    while (accepted < 8) {
      const inputs = Array.from({ length: 4 }, (_, i) => ({ name: `v${i}`, type: kinds[r(kinds.length)], fraction: r(4) === 0 ? 0 : 1 + r(12) }));
      const trees = Array.from({ length: 6 }, () => ({ tree: randomTree(r, inputs.map((i) => i.name), 1 + r(2)), type: kinds[r(kinds.length)], fraction: r(4) === 0 ? 0 : 1 + r(14) }));
      const declare = (name: string, type: string, fraction: number) => (fraction === 0 ? V(name, type) : Q(name, type, fraction));
      const model = pair([...inputs.map((i) => declare(i.name, i.type, i.fraction)), ...trees.map((t, i) => declare(`r${i}`, t.type, t.fraction))],
        trees.map((t, i) => `r${i} = ${t.tree.text};`).join(' '));
      accepted += 1;
      const vectors = Array.from({ length: 14 }, (_, k) => inputs.map(({ type }) => {
        const [low, high] = TYPES[type];
        if (k < 3) return k === 0 ? low : k === 1 ? high : 1n;
        const span = high - low + 1n;
        const value = low + (BigInt(r(1 << 20)) * BigInt(1 + r(1 << 20))) % span;
        return value === 0n ? 1n : value;
      }));
      const good = vectors.filter((raw) => trees.every(({ tree }) =>
        tree.value(Object.fromEntries(inputs.map((i, k) => [i.name, input(raw[k], i.type, i.fraction)]))) !== null));
      if (good.length === 0) continue;
      const frames = runBoth(model, good.map((raw) => Object.fromEntries(inputs.map((i, k) => [i.name, Number(raw[k]) / 2 ** i.fraction]))));
      good.forEach((raw, k) => {
        const env = Object.fromEntries(inputs.map((i, at) => [i.name, input(raw[at], i.type, i.fraction)]));
        trees.forEach(({ tree, type, fraction }, i) => {
          const wanted = store(tree.value(env)!, type, fraction);
          expect(frames[k + 1].values[`r${i}`] + 0, `${tree.text} -> ${type} Q${fraction}, ${raw.join(', ')} of ${inputs.map((x) => `${x.type} Q${x.fraction}`).join(', ')}`).toBe(wanted + 0);
          compared += 1;
        });
      });
    }
    expect(compared).toBeGreaterThan(200);
  }, 240_000);
});

describe('FP-3 faults, policies, mixtures', () => {
  it('a zero divisor latches; the policy error latches instead of saturating', () => {
    expect(one([Q('a', 'int16', 8, '1'), Q('z', 'int16', 4), Q('r', 'int16', 8, '2')], 'r = a / z;')).toMatchObject({ fault: true, values: { r: 2 } });
    expect(one([Q('a', 'int16', 8, '100'), Q('r', 'int16', 8, '2', { overflowPolicy: 'error' })], 'r = a * 2;')).toMatchObject({ fault: true, values: { r: 2 } });
  }, 60_000);
  it('with a double or a decimal literal the operation is in double, and the store truncates', () => {
    expect(one([Q('a', 'int16', 4, '-1.0625'), Q('r', 'int16', 4)], 'r = a * 1.5;').values.r).toBe(-1.5625);
    expect(one([Q('a', 'int16', 4, '3'), V('d', 'double', '0.1'), V('y', 'double')], 'y = a * d;').values.y).toBe(3 * 0.1);
    expect(one([Q('a', 'int16', 8, '2'), Q('r', 'int16', 12)], 'r = sqrt(a);').values.r).toBe(Math.trunc(Math.SQRT2 * 4096) / 4096);
    expect(one([V('d', 'double', '1e9'), Q('r', 'int16', 12)], 'r = d;').values.r).toBe(32767 / 4096);
  }, 60_000);
  it('a broken input latches', () => {
    expect(runBoth(pair([V('d', 'double'), Q('r', 'int16', 12)], 'r = d;'), [{ d: 1 }, { d: NaN }])[2].fault).toBe(true);
  }, 60_000);
  it('integer charts keep their arithmetic when another variable is fixed point', () => {
    expect(one([Q('a', 'int16', 8, '1.5'), V('i', 'int32', '7'), V('j'), V('k')], 'j = i / 2; k = a;').values).toMatchObject({ j: 3, k: 1 });
  }, 60_000);
  it('constants, parameters, ranges, arrays and functions', () => {
    const half = { ...F('half', [['u', 'int16']], ['h', 'int16'], [J('a', 'junction', { autostart: true }), J('b')], [T('1', 'a', 'b', { conditionAction: 'h = u * HALF;' })]) };
    half.inputs = [{ name: 'u', type: 'int16', fractionLength: 6 }] as never;
    half.output = { name: 'h', type: 'int16', fractionLength: 6 } as never;
    const model = pair([Q('HALF', 'uint8', 8, '0.5', { scope: 'constant' }), Q('t', 'int16', 6, '[1.5 -3.25]', { size: [2] }), Q('r', 'int16', 6, '0', { minimum: -2, maximum: 1 }), V('i')], 'r = half(t[i]); i = i + 1;', 'false', { functions: [half] });
    expect(runBoth(model, ['tick', 'tick']).map((f) => f.values.r)).toEqual([0, 0.75, -1.625]);
  }, 60_000);
});

describe('FP-3b a fault inside a call', () => {
  it('stores nothing, also when the value is the call alone', () => {
    const inverse = F('inverse', [['u', 'int32']], ['h', 'int32'], [J('a', 'junction', { autostart: true }), J('b')], [T('1', 'a', 'b', { conditionAction: 'h = 7; h = h / u;' })]);
    const last = runBoth(pair([Q('q', 'int16', 8, '1.5'), V('z', 'int32', '4'), V('n')], 'z = inverse(n);', 'false', { functions: [inverse] }), ['tick', 'tick']).at(-1)!;
    expect([last.fault, last.values.z]).toEqual([true, 4]);
  }, 60_000);
});

describe('FP-4 refused, file and C', () => {
  it('declarations', () => {
    for (const [type, f] of [['double', 4], ['bool', 2], ['int64', 4], ['int16', 32], ['int16', -1], ['int16', 1.5]] as const) refused(pair([Q('q', type, f)], ''), /q/);
    refused(pair([Q('q', 'int16', 8, '200')], ''), /q/);
    refused(pair([Q('q', 'int16', 8), V('w', 'int64')], 'q = q + w;'), /q|w/);
    refused(pair([Q('q', 'int16', 8)], 'q = q % 2;'), /%/);
  });
  it('an initial value is rounded to the nearest representable one', () => {
    expect(one([Q('q', 'int16', 4, '0.1')], '').values.q).toBe(0.125);
  }, 60_000);
  it('integer code: no double, no shift of a signed value; the scaling stands next to the data', () => {
    const files = generate(fixedChart()).files.filter((f) => f.name.startsWith('production/') && /\.[ch]$/.test(f.name));
    const code = files.map((f) => f.content.replace(/\/\*[\s\S]*?\*\//g, '')).join('\n');
    expect(code).not.toMatch(/\bdouble\b|<math\.h>/);
    expect(code).not.toMatch(/>>/);
    expect(files.map((f) => f.content).join('\n')).toMatch(/fixdt\(1, ?16, ?8\)/);
  });
  it('a comparison the types decide has a warning', () => {
    const warned = (condition: string) => front(pair([Q('q', 'uint8', 11), Q('r', 'int8', 4)], '', condition)).warnings.join('\n');
    expect(warned('q >= 3')).toMatch(/'q >= 3' is always false/);
    expect(warned('r < 8 && q > 0')).toMatch(/'r < 8' is always true/);
    expect(warned('q != 1')).toMatch(/is always true/);
    for (const fine of ['q > 0', 'q == 0', 'r < 7', 'q < r', 'q >= 0.1']) expect(warned(fine), fine).not.toMatch(/always/);
  });
  it('needs the feature', () => {
    expect(requiredFeaturesOf(fixedChart() as never)).toContain('fixed-point');
    expect(requiredFeaturesOf(pair([V('q', 'int16', '0', { fractionLength: 0 })], '') as never)).toEqual([]);
  });
});

describe('FP-5 export', () => {
  it('simulation and C agree, also as C90', () => {
    const ops: Op[] = [20, 21.5, 24, 30, 22.0625, 18, 12, 5, 21, 40, 40, 19.9375].map((x) => ({ temp: x }));
    const frames = runBoth(fixedChart(), ops);
    expect(new Set(frames.map((f) => f.active)).size).toBeGreaterThan(1);
    expect(comparable(execute(join(workspace.directory, 'c90'), { ...fixedChart(), verification: { cStandard: 'c90' } }, ops, 'c90'))).toEqual(comparable(frames));
  }, 60_000);
  it('generated unit tests pass, no MISRA finding', () => {
    const directory = join(workspace.directory, 'export');
    expect(runGeneratedTests(directory, fixedChart())).toMatch(/Summary: [1-9]\d* passed, 0 failed/);
    expect(misraFindings(directory)).toEqual([]);
  }, 120_000);
});

describe('FP-6 random expressions: the simulation and the C agree', () => {
  const COUNT = Number(process.env.SM_RANDOM_CHARTS ?? 12);
  const TYPES = [['int8', 8], ['uint8', 8], ['int16', 16], ['uint16', 16], ['int32', 32], ['uint32', 32]] as const;
  it('stores, operations, comparisons and mixed doubles', () => {
    let state = Number(process.env.SM_RANDOM_SEED ?? 4711);
    const next = (n: number): number => { state = (state * 48271) % 2147483647; return state % n; };
    let compared = 0;
    for (let chart = 0; chart < COUNT; chart += 1) {
      const variables: unknown[] = []; const names: string[] = [];
      for (let at = 0; at < 6; at += 1) {
        const [type, bits] = TYPES[next(TYPES.length)];
        const f = [0, 1, 4, 7, bits - 1, bits + 3][next(6)] % 32;
        const raw = Math.min(next(2) === 0 ? next(200) : next(2 ** Math.min(bits - 1, 30)), 2 ** (bits - 1) - 1);
        const value = (type.startsWith('u') || next(2) === 0 ? raw : -raw) / 2 ** f;
        names.push(`x${at}`);
        variables.push(Q(`x${at}`, type, f, String(value), next(4) === 0 ? { overflowPolicy: 'error' } : {}));
      }
      variables.push(V('d', 'double', '1.375')); names.push('d');
      const leaf = (): string => (next(4) === 0 ? ['2', '3', '0.5', '7', '1.25'][next(5)] : names[next(names.length)]);
      const term = (depth: number): string => {
        if (depth === 0 || next(4) === 0) return leaf();
        const kind = next(9);
        if (kind === 0) return `abs(${term(depth - 1)})`;
        if (kind === 1) return `${['min', 'max'][next(2)]}(${term(depth - 1)}, ${term(depth - 1)})`;
        if (kind === 2) return `(-${term(depth - 1)})`;
        return `(${term(depth - 1)} ${['+', '-', '*', '/', '+', '-'][next(6)]} ${term(depth - 1)})`;
      };
      const lines: string[] = [];
      for (let tries = 0; tries < 24 && lines.length < 8; tries += 1) {
        const line = `${names[next(names.length)]} = ${term(2)};`;
        // What is refused with a message is left out here.
        if (generate(pair(variables, line)).errors.length === 0) lines.push(line);
      }
      const condition = `${term(1)} ${['<', '<=', '>', '>=', '==', '!='][next(6)]} ${term(1)}`;
      // A comparison the types decide has a warning in ADIA and in a strict C compiler: left out too.
      const guard = generate(pair(variables, '', condition)).errors.length === 0
        && !front(pair(variables, '', condition)).warnings.join().includes('is always') ? condition : 'true';
      compared += lines.length;
      try {
        runBoth(pair(variables, lines.join(' '), guard), ['tick', 'tick', 'tick', 'tick']);
      } catch (problem) {
        throw new Error(`chart ${chart}: ${JSON.stringify(variables)}\n${lines.join('\n')}\n[${guard}]\n${(problem as Error).message}`);
      }
    }
    expect(compared).toBeGreaterThan(COUNT * 4);
  }, 1_800_000);
});

describe('FP-7 the 1060 expressions measured in Stateflow R2026b', () => {
  type Measured = { a: [string, number]; b: [string, number]; c: [string, number]; text: string; measured: [number, number, number] };
  const measured = JSON.parse(readFileSync(new URL('../../../tests/fixtures/stateflow/fixed-point-R2026b.json', import.meta.url), 'utf8')) as Measured[];
  const declare = (name: string, [type, value]: [string, number]): unknown => {
    const fixdt = /fixdt\((\d),(\d+),(\d+)\)/.exec(type);
    return fixdt === null ? V(name, type, String(value)) : Q(name, `${fixdt[1] === '1' ? '' : 'u'}int${fixdt[2]}`, Number(fixdt[3]), String(value));
  };
  it.each(Array.from({ length: 22 }, (_, k) => k * 50))('from %s: a double, fixdt(1,32,12) and fixdt(1,16,6) hold the value of Stateflow', (from) => {
    const rows = measured.slice(from, from + 50);
    // ADIA does not store a comparison in a number: it goes to a boolean.
    const compares = (row: Measured): boolean => /<|==/.test(row.text);
    const variables = rows.flatMap((row, k) => [declare(`a${k}`, row.a), declare(`b${k}`, row.b), declare(`c${k}`, row.c), V(`p${k}`, 'bool', 'false'),
      V(`d${k}`, 'double'), Q(`l${k}`, 'int32', 12), Q(`s${k}`, 'int16', 6)]);
    const text = rows.map((row, k) => {
      const value = row.text.replace(/\b[abc]\b/g, (name) => `${name}${k}`);
      return compares(row) ? `p${k} = ${value};` : `d${k} = ${value}; l${k} = ${value}; s${k} = ${value};`;
    }).join(' ');
    const { values } = one(variables, text);
    rows.forEach((row, k) => expect(
      compares(row) ? Array(3).fill(values[`p${k}`]) : [values[`d${k}`], values[`l${k}`], values[`s${k}`]], JSON.stringify(row)).toEqual(row.measured));
  }, 60_000);
});
