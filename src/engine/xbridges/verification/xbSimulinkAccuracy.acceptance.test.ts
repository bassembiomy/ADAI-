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
  }, 60_000); // Simulates all cases again; a loaded CI runner needs more than the default 5 s.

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

  // Printed by Simulink R2026b Update 2 in the first three runs of the script (2026-12-27), 12 digits.
  it.each([
    ['SaturationInside', 'sum', [0.08, 0.1, 0.12, 0.34], [0.0584157916535, 0.0844157916535, 0.110415791654, 0.388329496661]],
    ['DeadzoneInside', 'sum', [0.02, 0.04, 0.06, 0.8], [0.000125457217316, 0.00481863962271, 0.0156868966375, 0.177521748603]],
    ['SwitchInside', 'sum', [0.04, 0.06, 0.08, 0.8], [-0.025, -0.005, 0.015, -0.555]],
    ['StepInside_ode14x', 'state', [0.02, 0.04, 0.06, 0.12], [0.417635106082, 0.348838163664, 0.291374126975, 0.228342494294]],
    ['StepInside_newton2', 'state', [0.12, 0.14, 0.16], [0.228342494297, 0.520187259329, 0.763956498136]],
    ['LightlyDamped', 'resonance', [0.12, 0.16, 0.2, 0.88], [0.0598642782824, 0.155019569858, 0.199563887031, 0.195857676715]],
    ['LightlyDamped', 'poles', [0.12, 0.16, 0.2], [0.2582640288, 0.38816779916, 0.476539096972]],
    ['PidContinuousLoop', 'plant', [0.24, 0.32, 0.4, 3.44], [0.000193914719816, 0.00456132965311, 0.0190323564522, 1.0817364331]],
    ['PidContinuousLoop', 'control', [0.96, 1.04, 1.12, 3.52], [2.76119386407, 2.36070821481, 1.86954520502, 2.37184409729]],
    ['InductionMotor', 'torque', [0.256, 0.264, 0.272], [-15.628211176, 14.0902506592, 40.7741062698]],
    ['InductionMotorPhases', 'ib', [0.008, 0.016, 0.024], [-64.7842260964, 47.8046570448, -60.0789206021]],
    ['InductionMotorPhases', 'ic', [0.008, 0.016, 0.024], [-28.350502238, -47.5098529579, 48.6260500975]],
  ])('%s.%s has the values Simulink printed', (name, output, times, expected) => {
    const item = cases.find((entry) => entry.name === name)!;
    times.forEach((t, k) => expect(Math.abs(signal(name, output)[Math.round(t / item.dt / item.every)] / expected[k] - 1)).toBeLessThan(5e-11));
  });

  // Printed by Simulink R2026b Update 2 in the run of 2026-12-28; row by row, from 0.2 s on.
  it.each([
    ['SingularInverse', [-Infinity, Infinity, Infinity, -Infinity]],
    ['SingularInversePivot', [Infinity, -Infinity, -Infinity, Infinity]],
    ['ZeroInverse', [NaN, NaN, NaN, Infinity]],
  ])('%s: Inf and NaN where Simulink has them', (name, expected) => {
    values.get(name)!.get('inverse')!.samples.slice(4).forEach((sample) => expect(sample).toEqual(expected));
  });

  it('special values: a lowered transfer function, a PID without its filter, a bus as a vector', () => {
    const wave = (amp: number, hertz: number, offset: number) => (t: number) => offset + amp * Math.sin(2 * Math.PI * hertz * t);
    timesOf('TransferLeadingZero').forEach((t, k) => expect(signal('TransferLeadingZero', 'static')[k]).toBeCloseTo(1.5 * wave(2, 1.3, 0.3)(t), 12));
    const w = 2 * Math.PI * 1.3; // u = 1.2 e + 2 times the integral of e; ode4 with a step of 0.05 s
    timesOf('PidFilter').forEach((t, k) => expect(signal('PidFilter', 'zero')[k]).toBeCloseTo(1.2 * wave(1, 1.3, 0.3)(t) + 2 * (0.3 * t + (1 - Math.cos(w * t)) / w), 5));
    values.get('BusIntoGain')!.get('double')!.samples.forEach((sample, k) => {
      const t = k * 0.05; expect(sample).toEqual([2 * wave(2, 1.3, 0.3)(t), 2 * wave(1, 2.1, 0.5)(t)].map((v) => expect.closeTo(v, 12)));
    });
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
