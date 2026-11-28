/**
 * XBV-440 acceptance: two algebraic loops of one strongly connected set joined by a feed-forward path that lies outside
 * the cycle blocks (loop P -> Saturation -> Gain -> loop Q). Every block of that path must be computed in each loop
 * iteration (Simulink solves the loops with their dependency chain), so Q sees the current value of the path, not a stale 0.
 *
 * Model (values derived by hand, never from the engine):
 *   P = uP + bP P                     (Constant uP -> Sum(+ +) with Gain bP in the feedback)  => P = uP / (1 - bP)
 *   m = sat(P; lo, hi)                (Saturation)
 *   j = g m                           (Gain gj)
 *   Q = c + j + bQ Q                  (Sum(+ + +): Constant c, gj, Gain bQ in the feedback)    => Q = (c + g m) / (1 - bQ)
 * Base values: uP = 10, bP = 0.5 -> P = 20. g = 5, c = 1, bQ = 0.4.
 *   saturation inactive (lo -50, hi 50): m = 20, j = 100, Q = 101 / 0.6 = 168.3333...   (stale j = 0 gives 1 / 0.6 = 5/3)
 *   saturation active   (lo -50, hi  8): m =  8, j =  40, Q =  41 / 0.6 =  68.3333...   (stale gives 5/3)
 *   lower saturation    (lo  25, hi 50): m = 25, j = 125, Q = 126 / 0.6 = 210
 * Opposite direction: the same circuit with the downstream loop declared first in the model (and, in one case, the loops
 * named the other way round), so the block order of the model lists the downstream loop before the upstream one.
 * Control: two independent loops (no path between them): P = 20 and Q = 1 / 0.6 = 5/3 exactly.
 */
import { describe, expect, it } from 'vitest';
import { XbridgesEngine } from '../XbridgesEngine';
import { buildModel, runModel, type ModelSpec } from '../testkit';

type Blk = ModelSpec['blocks'][number];
interface Cfg { lo: number; hi: number; order?: number[]; reverseDeclaration?: boolean; ids?: { p: string; q: string } }

const build = (cfg: Cfg): { spec: ModelSpec; p: string; q: string } => {
  const ids = cfg.ids ?? { p: 'Lx', q: 's' };
  const P = ids.p, Q = ids.q;
  const upstream: Blk[] = [
    { id: 'uP', type: 'Constant', params: { value: 10 } }, { id: P, type: 'Sum', params: { signs: '++' } }, { id: 'bP', type: 'GAIN', params: { gain: 0.5 } },
  ];
  const path: Blk[] = [
    { id: 'sat', type: 'SATURATION', params: { lowerLimit: cfg.lo, upperLimit: cfg.hi } }, { id: 'gj', type: 'GAIN', params: { gain: 5 } },
  ];
  const downstream: Blk[] = [
    { id: 'c', type: 'Constant', params: { value: 1 } }, { id: Q, type: 'Sum', params: { signs: '+++' } }, { id: 'bQ', type: 'GAIN', params: { gain: 0.4 } },
  ];
  const all = cfg.reverseDeclaration ? [...downstream, ...path, ...upstream] : [...upstream, ...path, ...downstream];
  const order = cfg.order ?? all.map((_, i) => i);
  return {
    p: P, q: Q,
    spec: {
      blocks: order.map((i) => all[i]),
      wires: [
        `uP.out -> ${P}.in1`, `${P}.out -> bP.u`, `bP.y -> ${P}.in2`,
        `${P}.out -> sat.u`, 'sat.y -> gj.u',
        `c.out -> ${Q}.in1`, `gj.y -> ${Q}.in2`, `${Q}.out -> bQ.u`, `bQ.y -> ${Q}.in3`,
      ],
    },
  };
};

const independent = (): ModelSpec => ({
  blocks: [
    { id: 'uP', type: 'Constant', params: { value: 10 } }, { id: 'Lx', type: 'Sum', params: { signs: '++' } }, { id: 'bP', type: 'GAIN', params: { gain: 0.5 } },
    { id: 'c', type: 'Constant', params: { value: 1 } }, { id: 's', type: 'Sum', params: { signs: '++' } }, { id: 'bQ', type: 'GAIN', params: { gain: 0.4 } },
  ],
  wires: ['uP.out -> Lx.in1', 'Lx.out -> bP.u', 'bP.y -> Lx.in2', 'c.out -> s.in1', 's.out -> bQ.u', 'bQ.y -> s.in2'],
});

// algTol (1e-6) on the solution: the canvas engine computes in double (D26 is the embedded path only); measured errors
// are <= 5e-8 relative.
const TOL = 1e-6;
const cases: { name: string; cfg: Cfg; q: number }[] = [
  { name: 'saturation inactive', cfg: { lo: -50, hi: 50 }, q: 101 / 0.6 },
  { name: 'saturation active (upper)', cfg: { lo: -50, hi: 8 }, q: 41 / 0.6 },
  { name: 'saturation active (lower)', cfg: { lo: 25, hi: 50 }, q: 126 / 0.6 },
  { name: 'block order shuffled (1)', cfg: { lo: -50, hi: 50, order: [7, 3, 0, 6, 1, 5, 2, 4] }, q: 101 / 0.6 },
  { name: 'block order shuffled (2)', cfg: { lo: -50, hi: 50, order: [4, 5, 6, 7, 0, 1, 2, 3] }, q: 101 / 0.6 },
  { name: 'block order shuffled (3), saturation active', cfg: { lo: -50, hi: 8, order: [6, 2, 5, 0, 7, 3, 4, 1] }, q: 41 / 0.6 },
  { name: 'opposite declaration order (downstream loop declared first)', cfg: { lo: -50, hi: 50, reverseDeclaration: true }, q: 101 / 0.6 },
  { name: 'opposite direction: loops named the other way round, declared reversed', cfg: { lo: -50, hi: 50, reverseDeclaration: true, ids: { p: 's', q: 'Lx' } }, q: 101 / 0.6 },
];

describe('XBV-440: loops joined by a feed-forward path outside the cycle blocks', () => {
  for (const c of cases) {
    const { spec, p, q } = build(c.cfg);
    describe(c.name, () => {
      it('single compile + computeOutputs: Q = (c + g m) / (1 - bQ), P = 20, no error diagnostic', () => {
        const e = new XbridgesEngine(buildModel(spec));
        e.options = { solver: 'rk4', fixedStep: 0.1, startTime: 0, stopTime: 0.2 } as never;
        const compile = e.compile(0);
        e.computeOutputs(0);
        expect([...compile, ...e.diagnostics].filter((d) => d.severity === 'error')).toEqual([]);
        expect(Math.abs(Number(e.getSignalValue(p, 'out')) - 20)).toBeLessThanOrEqual(TOL * 21);
        expect(Math.abs(Number(e.getSignalValue(q, 'out')) - c.q)).toBeLessThanOrEqual(TOL * (1 + c.q));
      });
      for (const solver of ['rk4', 'ode45']) {
        it(`${solver} run (live step): Q holds the value at every sample`, () => {
          const run = runModel(buildModel(spec), { solver, dt: 0.1, stopTime: 0.4, probes: [`${q}.out`, `${p}.out`, 'gj.y'] });
          expect(run.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
          expect(run.t.length).toBeGreaterThan(1);
          for (const v of run.signals[`${q}.out`]) expect(Math.abs(Number(v) - c.q), `Q = ${v}`).toBeLessThanOrEqual(TOL * (1 + c.q));
          for (const v of run.signals[`${p}.out`]) expect(Math.abs(Number(v) - 20)).toBeLessThanOrEqual(TOL * 21);
          for (const v of run.signals['gj.y']) expect(Math.abs(Number(v) - (c.q * 0.6 - 1)), `gj = ${v}`).toBeLessThanOrEqual(TOL * 200);
        });
      }
    });
  }

  describe('control: independent loops', () => {
    it('P = 20 and Q = 5/3 as before (single step, rk4, ode45)', () => {
      const e = new XbridgesEngine(buildModel(independent()));
      e.options = { solver: 'rk4', fixedStep: 0.1, startTime: 0, stopTime: 0.2 } as never;
      e.compile(0);
      e.computeOutputs(0);
      expect(Math.abs(Number(e.getSignalValue('Lx', 'out')) - 20)).toBeLessThanOrEqual(TOL * 21);
      expect(Math.abs(Number(e.getSignalValue('s', 'out')) - 5 / 3)).toBeLessThanOrEqual(TOL * (1 + 5 / 3));
      for (const solver of ['rk4', 'ode45']) {
        const run = runModel(buildModel(independent()), { solver, dt: 0.1, stopTime: 0.4, probes: ['Lx.out', 's.out'] });
        expect(run.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
        for (const v of run.signals['Lx.out']) expect(Math.abs(Number(v) - 20)).toBeLessThanOrEqual(TOL * 21);
        for (const v of run.signals['s.out']) expect(Math.abs(Number(v) - 5 / 3)).toBeLessThanOrEqual(TOL * (1 + 5 / 3));
      }
    });
  });
});
