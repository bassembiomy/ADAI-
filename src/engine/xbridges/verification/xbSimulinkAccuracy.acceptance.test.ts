/**
 * scripts/matlab/adia_xb_accuracy.m compares the hardest blocks of every group with Simulink in double precision. Here:
 * the stored values are the ones the engine computes today, the cases exercise what they claim, and a few of them are
 * checked against closed forms that need neither MATLAB nor the engine.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { accuracyScript, runCase } from '../../../../scripts/lib/xbAccuracyMatlab';
import { cases } from '../../../../scripts/lib/xbAccuracySpec';
import { BLOCK_LIBRARY } from '../BlockDefinitions';

const values = new Map(cases.map((item) => [item.name, runCase(item)]));
const signal = (name: string, output: string): number[] => values.get(name)!.get(output)!.samples.map(([value]) => value);
const timesOf = (name: string): number[] => { const item = cases.find((entry) => entry.name === name)!; return signal(name, item.outs[0]).map((_, k) => k * item.every * item.dt); };

describe('X-Bridges accuracy script for Simulink', () => {
  it('the script in the repository holds the values of the engine (npx tsx scripts/build_xb_accuracy.ts)', () => {
    expect(readFileSync(resolve(__dirname, '../../../../scripts/matlab/adia_xb_accuracy.m'), 'utf8') === accuracyScript()).toBe(true);
  });

  it('uses only blocks of the X-Bridges library, each case with its own name', () => {
    expect(cases.flatMap((item) => item.blocks.map((block) => block.type)).filter((type) => !(type in BLOCK_LIBRARY))).toEqual([]);
    expect(new Set(cases.map((item) => item.name)).size).toBe(cases.length);
  });

  it('every output moves, so an equal value says something', () => {
    const still = cases.flatMap((item) => [...values.get(item.name)!].filter(([, { samples }]) => samples.every((sample) => sample.every((value, k) => value === samples[0][k]))).map(([name]) => `${item.name}.${name}`));
    expect(still).toEqual([]);
  });

  it('the cases reach their hard points: poles, limits, extrapolation, overflow', () => {
    expect(Math.max(...signal('TrigonometryPoles', 'tan'))).toBeGreaterThan(1000);
    for (const name of ['PidDiscreteLoop', 'PidContinuousLoop']) {
      const { max, min } = cases.find((item) => item.name === name)!.blocks.find((block) => block.id === 'Pid')!.params as { max: number; min: number };
      expect(signal(name, 'control').some((value) => value === max || value === min)).toBe(true);
    }
    expect(new Set(signal('FlipFlops', 'count'))).toEqual(new Set([0, 1, 2, 3]));
    expect(new Set(signal('FramesModulation', 'sector')).size).toBe(6);
    expect(signal('FramesModulation', 't0').some((value) => value === 0)).toBe(true);
    expect(Math.min(...signal('LookupND', 'fraction'))).toBeLessThan(0);
    expect(Math.max(...signal('LookupND', 'fraction'))).toBeGreaterThan(1);
    expect(signal('IntegerConversion', 'limit').includes(5)).toBe(true);
  });

  it('closed forms: algebraic loop, integral of a sine, determinant, power', () => {
    timesOf('AlgebraicLoop').forEach((t, k) => { const y = signal('AlgebraicLoop', 'loop')[k]; expect(Math.abs(y + 3 * Math.tanh(y) - 4 * Math.sin(2 * Math.PI * 1.3 * t) - 0.2)).toBeLessThan(1e-6); }); // the tolerance of the loop solver
    timesOf('StateSpace').forEach((t, k) => { const w = 2 * Math.PI * 3.1; expect(Math.abs(signal('StateSpace', 'area')[k] - (-0.75 + 0.1 * t + 0.5 / w * (1 - Math.cos(w * t))))).toBeLessThan(1e-7); }); // the error of ode5 itself
    timesOf('MovingMatrix').forEach((t, k) => { // a circulant matrix: a^3 + b^3 + c^3 - 3 a b c
      const a = Math.sin(2 * Math.PI * t); const c = 1.0001 + Math.sin(2 * Math.PI * t + 0.4);
      expect(Math.abs(signal('MovingMatrix', 'determinant')[k] - (a ** 3 + 8 + c ** 3 - 6 * a * c))).toBeLessThan(1e-12);
    });
    timesOf('PowerDivide').forEach((t, k) => { const base = 1 + 0.995 * Math.sin(2 * Math.PI * 0.7 * t); const power = Math.exp(3.5 * Math.sin(2 * Math.PI * 1.3 * t) * Math.log(base));
      expect(Math.abs(signal('PowerDivide', 'power')[k] / power - 1)).toBeLessThan(1e-10); });
  });
});
