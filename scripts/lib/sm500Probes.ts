/**
 * Fixed-point probes for the MATLAB script: the type Stateflow gives an intermediate result. Every probe is one expression
 * over constant data, stored in double, in fixdt(1,32,12) and in fixdt(1,16,6). Reproducible: a fixed seed.
 */
export interface Probe { a: [string, number]; b: [string, number]; c: [string, number]; text: string }

const type = (bits: number, signed: boolean, f: number): string => (f === 0 ? `${signed ? '' : 'u'}int${bits}` : `fixdt(${signed ? 1 : 0},${bits},${f})`);

export const probes = (() => {
  let seed = 918273;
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
  return Array.from({ length: 300 }, (_, k): Probe => ({ a: operand(), b: operand(true), c: operand(true), text: forms[k % forms.length] }));
})();
