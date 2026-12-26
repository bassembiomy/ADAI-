/**
 * Fixed-point expressions for the MATLAB script. Every probe is one expression over constant data, stored in double, in
 * fixdt(1,32,12) and in fixdt(1,16,6), with the values ADIA computes. Reproducible: a fixed seed. It is not the seed of the
 * 1060 expressions from which the rule was found (tests/fixtures/stateflow), so the comparison is a new one. The last 160
 * combine two fractions around the point where the operand with the coarser one no longer fits 32 bit.
 */
import { L, M, S, V, simulate } from '../../src/utils/stateMachine/smChartTestKit';

export interface Probe { a: [string, number]; b: [string, number]; c: [string, number]; text: string }

const type = (bits: number, signed: boolean, f: number): string => (f === 0 ? `${signed ? '' : 'u'}int${bits}` : `fixdt(${signed ? 1 : 0},${bits},${f})`);

export const probes = (() => {
  let seed = 55443322;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const operand = (nonZero = false): [string, number] => {
    const bits = [8, 16, 32][next(3)]; const signed = next(3) > 0;
    const f = next(5) === 0 ? 0 : 1 + next(bits === 8 ? 6 : bits === 16 ? 12 : 18);
    const range = 2 ** (bits - (signed ? 1 : 0));
    // Mostly small values; some near the end of the range, where the word length of the result shows.
    const large = next(4) === 0;
    let stored = large ? Math.floor(range * 0.6) + next(Math.floor(range * 0.39)) : 1 + next(Math.min(range - 1, 40 * 2 ** f));
    if (signed && next(2)) stored = -stored;
    if (nonZero && stored === 0) stored = 1;
    return [type(bits, signed, f), stored / 2 ** f];
  };
  const forms = ['a + b', 'a - b', 'a * b', 'a / b', 'a + b', 'a + b / 16', 'a + b / 4', 'a * b + c', 'a + b * c', 'a * b / c', 'a / b + c', 'a + b + c', 'a * 3 + b', 'a * 4', 'a / 3', '3 / b', 'a + 5',
    'max(a, b)', 'min(a, b) + c', 'abs(a) + b', '-a + b', 'a < b', 'a == b', '(a + b) * c', '(a - b) / c'];
  const random = Array.from({ length: 300 }, (_, k): Probe => ({ a: operand(), b: operand(true), c: operand(true), text: forms[k % forms.length] }));
  const choices = Array.from({ length: 160 }, (_, k): Probe => {
    const [coarse, fine] = [[8, 16, 32][k % 3], [8, 16, 32][next(3)]];
    const [coarseSigned, fineSigned] = [next(3) > 0, next(3) > 0];
    const coarseFraction = next(4);
    // From three bits too few to eight too many.
    const f = Math.min(31, Math.max(coarseFraction + 1, 31 - coarse + coarseFraction - 3 + next(12)));
    const value = (bits: number, signed: boolean, fraction: number): [string, number] => {
      const limit = Math.min(2 ** (bits - (signed ? 1 : 0)) - 1, 60 * 2 ** fraction);
      const stored = 1 + next(limit);
      return [type(bits, signed, fraction), (signed && next(3) === 0 ? -stored : stored) / 2 ** fraction];
    };
    return { a: value(coarse, coarseSigned, coarseFraction), b: value(fine, fineSigned, f), c: ['int8', 1], text: ['min(a, b)', 'max(b, a)', 'a + b', 'b - a', 'a < b', 'min(a * 3, b)', '(b - a) / 3', 'max(a, b) + b'][k % 8] };
  });
  return [...random, ...choices];
})();

/** What ADIA stores for every probe: in double, fixdt(1,32,12) and fixdt(1,16,6); a comparison as 0 or 1. */
export const probeValues = (): number[][] => probes.map((probe) => {
  const compares = /<|==/.test(probe.text);
  const declare = (name: string, [text, value]: [string, number]) => {
    const fixdt = /fixdt\((\d),(\d+),(\d+)\)/.exec(text);
    return fixdt === null ? V(name, text, String(value))
      : V(name, `${fixdt[1] === '1' ? '' : 'u'}int${fixdt[2]}`, String(value), { fractionLength: Number(fixdt[3]) });
  };
  const targets = compares ? [V('y', 'bool', 'false')]
    : [V('y', 'double'), V('p', 'int32', '0', { fractionLength: 12 }), V('r', 'int16', '0', { fractionLength: 6 })];
  // Without fixed-point data the chart would keep the arithmetic of plain integers.
  const chart = M([S('A', { autostart: true, during: (compares ? ['y'] : ['y', 'p', 'r']).map((name) => `${name} = ${probe.text};`).join(' ') })], [],
    [declare('a', probe.a), declare('b', probe.b), declare('c', probe.c), ...targets, V('q', 'int16', '0', { fractionLength: 4 })],
    [L('root', null, 'OR', ['A'])]);
  const frame = simulate(chart, ['tick']).at(-1)!;
  if (frame.fault) throw new Error(`the probe '${probe.text}' faults: ${JSON.stringify(probe)}`);
  const values = frame.values as Record<string, number | boolean>;
  return compares ? [1, 2, 3].map(() => Number(values.y)) : [Number(values.y), Number(values.p), Number(values.r)];
});
