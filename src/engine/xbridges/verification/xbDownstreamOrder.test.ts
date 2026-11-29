/**
 * XBV-441 acceptance: blocks downstream of an algebraic loop must run in dependency order, not model order (Simulink sorts
 * every block by its direct-feedthrough dependencies). Found by the XBV-440 verifier; present before XBV-440.
 *
 * Model: loop P = u + 0.5 P (Constant u, Sum P '++', Gain b 0.5), then d1 = 2 P and d2 = 3 d1, with d2 DECLARED BEFORE d1.
 * Oracles (hand): u = 10: P = 20, d1 = 40, d2 = 120.  u = 10 + t (Clock): P = 2 (10 + t), d2 = 12 (10 + t), and an
 * Integrator of d2 gives x(0.3) = 12 (10 * 0.3 + 0.3^2 / 2) = 36.54.  Tolerance algTol (1e-6) relative.
 */
import { describe, expect, it } from 'vitest';
import { XbridgesEngine } from '../XbridgesEngine';
import { buildModel, runModel, type ModelSpec } from '../testkit';

const TOL = 1e-6;
const model = (order: 'd2-first' | 'd1-first', clock = false, integrate = false): ModelSpec => {
  const d1 = { id: 'd1', type: 'GAIN', params: { gain: 2 } };
  const d2 = { id: 'd2', type: 'GAIN', params: { gain: 3 } };
  const src = clock
    ? [{ id: 'clk', type: 'Clock' }, { id: 'ten', type: 'Constant', params: { value: 10 } }, { id: 'u', type: 'Sum', params: { signs: '++' } }]
    : [{ id: 'u', type: 'Constant', params: { value: 10 } }];
  const uOut = clock ? 'u.out' : 'u.out';
  return {
    blocks: [
      ...(order === 'd2-first' ? [d2, d1] : [d1, d2]),
      ...src,
      { id: 'P', type: 'Sum', params: { signs: '++' } }, { id: 'b', type: 'GAIN', params: { gain: 0.5 } },
      ...(integrate ? [{ id: 'x', type: 'Integrator' }] : []),
    ],
    wires: [
      ...(clock ? ['clk.clk -> u.in1', 'ten.out -> u.in2'] : []),
      `${uOut} -> P.in1`, 'P.out -> b.u', 'b.y -> P.in2', 'P.out -> d1.u', 'd1.y -> d2.u',
      ...(integrate ? ['d2.y -> x.in'] : []),
    ],
  };
};

describe('XBV-441: blocks behind an algebraic loop run in dependency order', () => {
  for (const order of ['d2-first', 'd1-first'] as const) {
    it(`${order}: a single output evaluation gives d1 = 40 and d2 = 120`, () => {
      const e = new XbridgesEngine(buildModel(model(order)));
      e.options = { solver: 'rk4', fixedStep: 0.1, startTime: 0, stopTime: 1 } as never;
      e.compile(0);
      e.computeOutputs(0);
      expect(Math.abs(Number(e.getSignalValue('d1', 'y')) - 40)).toBeLessThanOrEqual(TOL * 41);
      expect(Math.abs(Number(e.getSignalValue('d2', 'y')) - 120)).toBeLessThanOrEqual(TOL * 121);
    });
    for (const solver of ['euler', 'rk4', 'ode45'] as const) {
      it(`${order}, ${solver}: d2 = 12 (10 + t) at every step, and its integral is 36.54 at t = 0.3`, () => {
        const r = runModel(buildModel(model(order, true, true)), { solver, dt: 0.01, stopTime: 0.3, probes: ['d2.y', 'x.out'] });
        expect(r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code)).toEqual([]);
        r.t.forEach((t, i) => expect(Math.abs(Number(r.signals['d2.y'][i]) - 12 * (10 + t)), `t ${t}`).toBeLessThanOrEqual(TOL * 12 * (11 + t)));
        // the integral of an affine signal: euler errs by 12 dt T / 2 = 0.018; rk4 / ode45 integrate it exactly, so what is left is
        // the loop solved to algTol: |d2 error| <= TOL * 12 * 11.3 over T = 0.3 -> 4.1e-5. A stale d2 (one step behind) is off by
        // 12 * 0.01 * 0.3 = 0.036, far outside both bounds.
        const xEnd = Number(r.signals['x.out'].at(-1));
        expect(Math.abs(xEnd - 36.54)).toBeLessThanOrEqual(solver === 'euler' ? 12 * 0.01 * 0.3 / 2 + 1e-9 + 4.1e-5 : 4.1e-5);
      });
    }
  }
});
