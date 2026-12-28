/**
 * Gate V6 (plan 2026-11-10 §2): the canvas engine (testkit runModel = the live loop) and the state-machine X-Bridges
 * interpreter (testkit runEmbedded) give the same numbers on the same model. rel 1e-12 / abs 1e-12, NaN equals NaN.
 *
 * Time alignment (analytic case Constant 1 -> Integrator IC 0, y = t; see testkit/embedded.ts): canvas sample k is the
 * value at t_k = k*dt. For sources / feed-through blocks embedded tick k holds the same instant (WaveformGen tick k =
 * A sin(2 pi f k dt + phi)); so embedded tick k <-> canvas sample k. The embedded Integrator, however, reports its
 * state AFTER the tick's update (tick k holds y(t_{k+1})) - that is the pinned parity gap, not part of the mapping.
 */
import { describe, expect, it } from 'vitest';
import { BLOCK_LIBRARY } from '../../engine/xbridges/BlockDefinitions';
import {
  buildModel, runModel, runEmbedded, randomGraph, DEFAULT_RANDOM_GRAPH_TYPES, withinTolerance,
  EMBEDDED_STEP_FOR_CANVAS_SAMPLE, seedRange, seedsFromEnv,
  type ModelSpec, type EmbeddedSolver,
} from '../../engine/xbridges/testkit';
import { XB_CAPABILITIES } from './xbCapabilities';


/**
 * Pinned parity gaps (it.fails: they flip red when fixed). Provisional ids XBV-083..414; XBV-067 / XBV-068 are existing ledger ids.
 * Each cause was settled against an oracle (closed form / Simulink definition) where one exists; 'unresolved' means none.
 */
const PIN_CAUSE: Record<string, string> = {
  'XBV-174': 'embedded continuous STATE_SPACE holds its state when sampleTime > 0; the canvas (XBV-171, Simulink) integrates it; embedded wrong',
  'XBV-167': 'embedded KALMAN_FILTER predicts before the first update (P[0|-1] = A P0 A\' + Q); Simulink and the canvas update first from x0, P0; embedded wrong',
  'XBV-168': 'embedded PID_BASIC / PID_CONTROLLER output 0 while reset is active; Simulink (and the canvas since XBV-077) keep the proportional action Kp e; embedded wrong',
  'XBV-163': 'embedded RELAY uses the previous tick input (switches one sample late); canvas (direct feedthrough since WP-21 E2) matches the Simulink relay; embedded wrong',
  'XBV-164': 'Step during the rk4 stages: both paths evaluate it at the stage time (Simulink R2026b, adia_xb_accuracy.m); no pin left',
  'XBV-161': 'embedded ShiftLeft/ShiftRight mask the shift count to 5 bits (& 31); Simulink (and the canvas since XBV-057) gives 0 / sign fill for counts >= 32 and the opposite shift for a negative count; embedded wrong',
  'XBV-154': 'embedded Mean (mean of all elements) and SubMatrix (zero-based indices) follow the pre-WP-21 canvas rules; the canvas now gives MATLAB/Simulink column means and one-based indices (WP-21 batch D), embedded wrong',
  'XBV-018': 'canvas executes stateful blocks whose output depends on the current input before their sources (non-feedthrough default), so they read the previous input; canvas wrong (engine batch E2)',
  'XBV-095': 'parity gap: the canvas factory default mode \'PID\' makes buildXBSemanticModel throw \'Invalid PID mode: PID\' (xbPidContract.ts:18) instead of returning a diagnostic; invalid parameters must yield a diagnostic, embedded builder wrong',
  'XBV-083': 'embedded Sum ignores the signs parameter and always adds (xbInterpreter.ts:530); Simulink Sum +- subtracts, canvas right',
  'XBV-084': 'mixed time base inside one embedded tick: Clock, WaveformGen and UNIT_DELAY are evaluated at t_k while Integrator/RATE_LIMITER outputs are post-update and Step uses t_(k+1) (the generated C and the state-machine timers share this convention); the canvas uses t_k throughout. The convention is an open decision (D9); this test asserts the t_k convention',
  'XBV-MULTI': 'XBV-084 (mixed time base) or another embedded cause; the seed is not bisected. XBV-083 (Sum signs) was fixed in WP-21 batch B and the 38 seeds it alone explained were unpinned',
  'XBV-041': 'canvas Clock is a square wave, Simulink Clock outputs simulation time (embedded outputs t); canvas wrong (BlockDefinitions.ts:2094)',
  'XBV-086': 'out of domain input: IEEE/C99 inverse trig gives NaN, canvas NaN right, embedded emits 0',
  'XBV-087': 'negative input: canvas int32 (-1) vs embedded uint32 (4294967295); no oracle (Simulink bitwise needs integer types, double input not defined), unresolved',
  'XBV-088': 'canvas and embedded use different PRNG streams, not comparable by value; no deterministic oracle, unresolved',
  'XBV-065': 'canvas returns a non-numeric result for a vector input, embedded is element-wise like Simulink; canvas wrong',
  'XBV-068': 'canvas starts with window filled with the first sample (0.7), zero-initial sliding mean is 0.07 = embedded; canvas wrong',
  'XBV-090': 'canvas thresholds Hall inputs at > 0.5, embedded uses nonzero = true (Simulink double to boolean conversion); canvas deviates',
  'XBV-067': 'rk4 stage sees the post-step input (relay switches one step early under rk4 only, euler equal); canvas wrong',
  'XBV-092': 'canvas x_hat/kg non-numeric and y_hat differs from embedded; no closed form computed, unresolved',
  'XBV-093': 'capabilities mismatch: the registry marks the block codegen-capable but the embedded validator refuses the default model (continuous STATE_SPACE: XB_DISCRETE_REPRESENTATION_REQUIRED; DISCRETE_TRANSFER_FUNCTION default state: XB_STATE_INITIAL_VALUE_INVALID) that the canvas runs',
  'XBV-094': 'parity gap: embedded refuses scalar inputs (XB_SHAPE_MISMATCH) while XB_CAPABILITIES lists scalar; canvas runs',
  'XBV-091': 'canvas y(0)=0 then explicit-Euler instability (|y| exceeds the closed-form bound amp=1.3 from step 3), embedded stays bounded but one tick ahead; filter discretisation differs, neither exact, unresolved',
};
const PINS: Record<string, string> = {
  // XBV-174: since XBV-171 (WP-21 E3) the canvas integrates a continuous STATE_SPACE whatever its sampleTime; the embedded path (F2) still holds the state when sampleTime > 0.
  // XBV-167: embedded KALMAN_FILTER still predicts first; the canvas follows the Simulink order (update with x[0|-1] = x0, then predict) since WP-21 batch G.
  // XBV-168: during reset the canvas PID outputs Kp e (XBV-077, WP-21 batch G); the embedded PID outputs 0. The harness drives reset with 0.7.
  // XBV-163: the embedded Relay reads the previous tick's input (one sample late); the canvas switches on at u(0.3) = 1.016 >= 1 (Simulink).
  // XBV-161: embedded shifts mask the count to 5 bits; the canvas (WP-21 batch D, XBV-057) shifts every bit out at >= 32 and shifts the other way for a negative count.
  // WP-21 round 5: the remaining XBV-018 / XBV-068 pins were other gaps, recorded as XBV-190 (canvas LOW_PASS_FILTER,
  // HIGH_PASS_FILTER and MOVING_AVERAGE are not element-wise on a vector input) and XBV-191 (canvas RATE_LIMITER first
  // output at t = 0 is 0; D12 gives clamp(0.7, 0 +/- 0.1) = 0.1). Unpinned as the acceptance of batch D2.
};
const CORPUS_PINS: Record<string, string> = {
};

const pinTitle = (pin: string, title: string) => `${pin.split(' ')[0]}: ${title} - ${PIN_CAUSE[pin.split(' ')[0]]}${pin.includes(' ') ? ` ${pin.slice(pin.indexOf(' ') + 1)}` : ''}`;

const DT = 0.05;
const STEPS = 40;
const TOL = { rel: 1e-12, abs: 1e-12 };
const SOLVERS: EmbeddedSolver[] = ['euler', 'rk4', 'discrete'];

const flat = (v: unknown): number[] => {
  if (typeof v === 'number') return [v];
  if (typeof v === 'boolean') return [v ? 1 : 0];
  if (Array.isArray(v)) return v.flatMap(flat);
  if (v === undefined || v === null) return [];
  return [Number.NaN];
};

type Outcome =
  | { kind: 'equal' }
  | { kind: 'both-refused'; detail: string }
  | { kind: 'gap'; side: 'canvas' | 'embedded'; code: string; detail: string }
  | { kind: 'differ'; detail: string };

const compareSpec = (
  label: string, spec: ModelSpec, solver: EmbeddedSolver, probes: string[], dims?: Record<string, number[]>, steps = STEPS,
): Outcome => {
  const canvas = runModel(buildModel(spec), { solver, dt: DT, stopTime: (steps - 1) * DT, probes });
  const emb = runEmbedded(spec, { solver, dt: DT, steps, probes, portDimensions: dims });
  const cErr = canvas.diagnostics.find((d) => d.severity === 'error');
  const eErr = emb.diagnostics.find((d) => d.severity === 'error');
  if (cErr && eErr) return { kind: 'both-refused', detail: `${label}: canvas ${cErr.code}, embedded ${eErr.code}` };
  if (cErr) return { kind: 'gap', side: 'canvas', code: String(cErr.code), detail: `${label}: canvas refuses (${cErr.code}: ${cErr.message}), embedded runs` };
  if (eErr) return { kind: 'gap', side: 'embedded', code: String(eErr.code), detail: `${label}: embedded refuses (${eErr.stage ?? ''} ${eErr.code}: ${eErr.message}), canvas runs` };
  if (canvas.t.length < steps) return { kind: 'differ', detail: `${label}: canvas stopped after ${canvas.t.length} samples (embedded ${steps})` };
  for (let k = 0; k < steps; k++) {
    const e = EMBEDDED_STEP_FOR_CANVAS_SAMPLE(k);
    for (const p of probes) {
      const a = flat(canvas.signals[p][k]);
      const b = emb.signals[p][e] ?? [];
      if (a.length !== b.length) return { kind: 'differ', detail: `${label}: step ${k} ${p}: canvas ${JSON.stringify(a)} vs embedded ${JSON.stringify(b)} (length)` };
      for (let i = 0; i < a.length; i++) {
        if (!withinTolerance(b[i], a[i], TOL)) return { kind: 'differ', detail: `${label}: step ${k} t=${k * DT} ${p}[${i}]: canvas ${a[i]} vs embedded ${b[i]}` };
      }
    }
  }
  return { kind: 'equal' };
};

// ---------------------------------------------------------------- per-block cases
const isCodegen = (t: string) => XB_CAPABILITIES[t]?.codegen === true;
const SKIP = new Set(['Inport', 'Outport', 'Subsystem']); // Inport: XBV-039 (canvas overrides); Outport/Subsystem need structure
const TYPES = Object.keys(BLOCK_LIBRARY).filter((t) => isCodegen(t) && !SKIP.has(t) && typeof BLOCK_LIBRARY[t] === 'function').sort();

const SINE_A = { type: 'Sine', amp: 1.3, freq: 0.37, phase: 0.2 };
const SINE_B = { type: 'Sine', amp: 0.8, freq: 0.91, phase: 1.1, offset: 0.1 };

const shapesOf = (t: string, dir: 'in' | 'out') => {
  const c = XB_CAPABILITIES[t];
  return (dir === 'in' ? c.inputShapes : c.outputShapes) ?? c.shapes;
};

interface Scenario { name: string; spec: ModelSpec; probes: string[]; dims?: Record<string, number[]> }

const scenariosFor = (type: string): Scenario[] => {
  const params: Record<string, unknown> = {};
  const proto = BLOCK_LIBRARY[type]('b', {});
  for (const k of ['sampleTime', 'sample_time']) if (k in (proto.params as object)) params[k] = 0.1;
  const ins = proto.inputs.map((p: any) => p.id as string);
  const outs = proto.outputs.map((p: any) => p.id as string);
  const probes = outs.map((o: string) => `b.${o}`);
  const out: Scenario[] = [];
  // Blocks whose port shapes differ per port are wired with explicit dimensions (everything else: all ports share one shape).
  const KV = { type: 'Constant', params: { value: [0.5, -1.25] } };
  if (type === 'IdentityMatrix') {
    return [{ name: 'matrix', spec: { blocks: [{ id: 'b', type, params }], wires: [] }, probes, dims: { 'b.out': [3, 3] } }];
  }
  if (type === 'MUX') {
    const W = { type: 'WaveformGen', params: SINE_A };
    const spec: ModelSpec = { blocks: [{ id: 'b', type, params }, { id: 's0', type: 'Constant', params: { value: 0.7 } }, { id: 's1', ...W }], wires: ['s0.out -> b.in1', 's1.out -> b.in2'] };
    return [{ name: 'scalar-pair', spec, probes, dims: { 'b.y': [2] } }];
  }
  if (type === 'DEMUX') {
    const spec: ModelSpec = { blocks: [{ id: 'b', type, params }, { id: 's0', ...KV }], wires: ['s0.out -> b.u'] };
    return [{ name: 'vector2', spec, probes, dims: { 's0.out': [2], 'b.u': [2] } }];
  }
  if (type === 'MatrixSolve') {
    const spec: ModelSpec = {
      blocks: [{ id: 'b', type, params }, { id: 's0', type: 'Constant', params: { value: [[2, 1], [1, 3]] } }, { id: 's1', ...KV }],
      wires: ['s0.out -> b.in1', 's1.out -> b.in2'],
    };
    return [{ name: 'A2x2,b2', spec, probes, dims: { 's0.out': [2, 2], 'b.in1': [2, 2], 's1.out': [2], 'b.in2': [2], 'b.out': [2] } }];
  }
  if (ins.length === 0) {
    out.push({ name: 'no-input', spec: { blocks: [{ id: 'b', type, params }], wires: [] }, probes });
    return out;
  }
  // XBV-152 (WP-21 round 4): the PID blocks get a real stimulus - reference and measurement from two different sines,
  // enable 1 and reset 0 - so the per-block case exercises the controller (r = y would give e = 0).
  if (type === 'PID_CONTROLLER' || type === 'PID_BASIC') {
    const src: Record<string, { type: string; params: Record<string, unknown> }> = {
      r: { type: 'WaveformGen', params: SINE_A }, e: { type: 'WaveformGen', params: SINE_A },
      y: { type: 'WaveformGen', params: SINE_B },
      enable: { type: 'Constant', params: { value: 1 } }, reset: { type: 'Constant', params: { value: 0 } },
    };
    const spec: ModelSpec = {
      blocks: [{ id: 'b', type, params }, ...ins.map((p: string, i: number) => ({ id: `s${i}`, ...src[p] }))],
      wires: ins.map((p: string, i: number) => `s${i}.out -> b.${p}`),
    };
    return [{ name: 'r/y sines, enabled', spec, probes }];
  }
  // Bitwise blocks take integers (a floating-point signal is a data type error in Simulink and on the canvas).
  if (type.startsWith('Bitwise')) {
    const whole = (sources: { type: string; params: Record<string, unknown> }[]): ModelSpec => ({
      blocks: [{ id: 'b', type, params }, ...ins.flatMap((_, i) => [{ id: `s${i}`, ...sources[i] }, { id: `c${i}`, type: 'DATA_TYPE_CONVERSION', params: { output_type: 'int32' } }])],
      wires: ins.flatMap((p, i) => [`s${i}.out -> c${i}.u`, `c${i}.y -> b.${p}`]),
    });
    const sine = (amp: number, freq: number) => ({ type: 'WaveformGen', params: { type: 'Sine', amp, freq, offset: 0, phase: 0 } });
    return [{ name: 'constants 6 and 3', spec: whole([{ type: 'Constant', params: { value: 6 } }, { type: 'Constant', params: { value: 3 } }]), probes },
      { name: 'sines as int32', spec: whole([sine(100, 1.3), sine(50, 0.7)]), probes }];
  }
  const drive = (srcs: { type: string; params: Record<string, unknown> }[]): ModelSpec => ({
    blocks: [{ id: 'b', type, params }, ...ins.map((_, i) => ({ id: `s${i}`, ...srcs[Math.min(i, srcs.length - 1)] }))],
    wires: ins.map((p, i) => `s${i}.out -> b.${p}`),
  });
  const K = { type: 'Constant', params: { value: 0.7 } };
  const WA = { type: 'WaveformGen', params: SINE_A };
  const WB = { type: 'WaveformGen', params: SINE_B };
  const scalarIn = shapesOf(type, 'in').includes('scalar');
  if (scalarIn) out.push({ name: 'const0.7', spec: drive([K]), probes });
  if (scalarIn) out.push({ name: 'sine', spec: drive([WA]), probes });
  if (scalarIn && ins.length >= 2) out.push({ name: 'sine+sine2', spec: drive([WA, WB, K]), probes });
  if (type === 'Sum' || type === 'SUM_JUNCTION') out.push({ name: 'sine+sine2 signs +-', spec: { ...drive([WA, WB]), blocks: [{ id: 'b', type, params: { ...params, signs: '+-' } }, ...drive([WA, WB]).blocks.slice(1)] }, probes });
  const dimsFor = (d: number[]) => {
    const m: Record<string, number[]> = {};
    for (const p of ins) m[`b.${p}`] = d;
    const os = shapesOf(type, 'out');
    const same = d.length === 1 ? os.includes('vector') : os.includes('matrix');
    // Blocks whose output shape differs from the input shape by definition (defaults of the canvas factory).
    const shaped: Record<string, (x: number[]) => number[] | undefined> = {
      SubMatrix: () => [1, 1], // default rowEnd = colEnd = 0
      MatrixConcat: (x) => [x[0] * 2, x[1]], // axis 0, two inputs
      MatrixDiag: (x) => (x.length === 1 ? [x[0], x[0]] : [x[0]]),
    };
    const forced = shaped[type]?.(d);
    for (const o of outs) m[`b.${o}`] = forced ?? (same ? d : []);
    ins.forEach((_, i) => { m[`s${i}.out`] = d; });
    return m;
  };
  const is = shapesOf(type, 'in');
  if (is.includes('vector')) {
    const vector = drive([{ type: 'Constant', params: { value: [0.5, -1.25, 2] } }]);
    // The input of a state space has one element for each column of B.
    if (type === 'STATE_SPACE') vector.blocks[0].params = { ...params, B: [[1, 2, 3]], D: [[0, 0.5, 0]] };
    out.push({ name: 'vector', spec: vector, probes, dims: dimsFor([3]) });
  }
  if (is.includes('matrix')) out.push({ name: 'matrix', spec: drive([{ type: 'Constant', params: { value: [[1, 2], [3, 4.5]] } }]), probes, dims: dimsFor([2, 2]) });
  return out;
};

const hasContinuous = (type: string) => typeof (BLOCK_LIBRARY[type]('b', {}) as any).evaluateDerivatives === 'function';

const runBlockCase = (type: string, solver: EmbeddedSolver): Outcome => {
  const results: Outcome[] = [];
  for (const sc of scenariosFor(type)) {
    const r = compareSpec(`${type}/${solver}/${sc.name}`, sc.spec, solver, sc.probes, sc.dims);
    // Sources are Constant / WaveformGen (stateless), so continuous state only comes from the block under test.
    results.push(r);
    if (r.kind === 'differ') return r;
  }
  const gap = results.find((r) => r.kind === 'gap');
  if (gap) return gap;
  const refused = results.find((r) => r.kind === 'both-refused');
  if (refused && results.every((r) => r.kind !== 'equal')) return refused;
  return { kind: 'equal' };
};

export const SUMMARY = { compared: 0, equal: 0, pinned: 0, skippedDiscrete: 0 };
const REPORT: Record<string, string> = {};

const assertOutcome = (o: Outcome) => {
  if (o.kind === 'equal') return;
  expect.fail(o.detail);
};

describe('V6 per-block parity: canvas = embedded, every codegen-capable BLOCK_LIBRARY type', () => {
  it('lists the types programmatically', () => {
    expect(TYPES.length).toBe(Object.keys(XB_CAPABILITIES).filter((t) => isCodegen(t) && !SKIP.has(t) && typeof BLOCK_LIBRARY[t] === 'function').length);
    expect(TYPES.length).toBeGreaterThan(90);
  });
  for (const type of TYPES) {
    for (const solver of SOLVERS) {
      if (solver === 'discrete' && hasContinuous(type)) continue; // continuous state: discrete solver not applicable
      const key = `${type}|${solver}`;
      const title = `${type} ${solver}: canvas = embedded`;
      const pin = PINS[key];
      const body = () => {
        const o = runBlockCase(type, solver);
        SUMMARY.compared++;
        if (process.env.XBTRI_REPORT) REPORT[key] = o.kind === 'equal' ? 'equal' : `${o.kind}: ${o.kind === 'both-refused' || o.kind === 'differ' ? o.detail : `${o.code} ${o.detail}`}`;
        assertOutcome(o);
      };
      if (pin) it.fails(pinTitle(pin, title), body); else it(title, body);
    }
  }
});

// ---------------------------------------------------------------- graph corpus
const scalarCodegen = (types: string[]) => types.filter((t) => isCodegen(t) && typeof BLOCK_LIBRARY[t] === 'function');
const CORPUS_TYPES = scalarCodegen([...DEFAULT_RANDOM_GRAPH_TYPES, 'WaveformGen', 'Step']);
const CORPUS_NO_STEP = CORPUS_TYPES.filter((t) => t !== 'Step');
const CORPUS_NO_STEP_NO_INTEGRATOR = CORPUS_NO_STEP.filter((t) => t !== 'Integrator');

const corpus = (name: string, types: string[]) => {
  describe(`V6 graph corpus ${name}: 30 seeds x {euler, rk4}, 30 steps, every block output`, () => {
    for (const solver of ['euler', 'rk4'] as const) {
      for (const seed of seedsFromEnv(seedRange(1, 30))) {
        const key = `${name}|${solver}|${seed}`;
        const pin = CORPUS_PINS[key];
        const title = `seed ${seed} ${solver}: canvas = embedded`;
        const body = () => {
          const spec = randomGraph(seed, { blocks: 10, types });
          const probes: string[] = [];
          for (const b of spec.blocks) for (const o of BLOCK_LIBRARY[b.type](b.id, b.params ?? {}).outputs) probes.push(`${b.id}.${o.id}`);
          const o = compareSpec(`corpus ${name} seed ${seed}`, spec, solver, probes, undefined, 30);
          if (process.env.XBTRI_REPORT) REPORT[key] = o.kind === 'equal' ? 'equal' : `${o.kind}: ${(o as any).detail}`;
          assertOutcome(o);
        };
        if (pin) it.fails(pinTitle(pin, title), body); else it(title, body);
      }
    }
  });
};
corpus('all', CORPUS_TYPES);
corpus('no-step', CORPUS_NO_STEP);
corpus('steady', CORPUS_NO_STEP_NO_INTEGRATOR);

import { afterAll } from 'vitest';
import { writeFileSync } from 'node:fs';
afterAll(() => {
  if (process.env.XBTRI_REPORT) writeFileSync(process.env.XBTRI_REPORT, JSON.stringify(REPORT, null, 1));
});

// ---------------------------------------------------------------- WP-21 batch F acceptance (controller)
// XBV-150 / XBV-152: the per-block PID case above drives r and y from related sources and enable/reset from the same
// constant, so it cannot show the PID semantics. Here r and y are two different sines, enable = 1 and reset = 0, and
// every PID output is compared, including 'error' (= r - y on the canvas, a signal, not the fault flag).
// Oracle: the canvas PID_CONTROLLER (Simulink PID, parallel form with setpoint weights b, c and derivative filter N).
describe('WP-21 batch F acceptance: embedded PID, Delay 0, Product divide equal the canvas', () => {
  const pidSpec = (params: Record<string, unknown>): ModelSpec => ({
    blocks: [
      { id: 'b', type: 'PID_CONTROLLER', params },
      { id: 'r', type: 'WaveformGen', params: SINE_A },
      { id: 'y', type: 'WaveformGen', params: SINE_B },
      { id: 'en', type: 'Constant', params: { value: 1 } },
      { id: 'rs', type: 'Constant', params: { value: 0 } },
    ],
    wires: ['r.out -> b.r', 'y.out -> b.y', 'en.out -> b.enable', 'rs.out -> b.reset'],
  });
  const PID_PROBES = ['b.u', 'b.error', 'b.p_term', 'b.i_term', 'b.d_term'];
  const variants: [string, Record<string, unknown>][] = [
    ['factory defaults (beta 1, gamma 0, forward_euler, inherited sample time)', {}],
    ['setpoint weights beta 0.6, gamma 0.4', { beta: 0.6, gamma: 0.4 }],
    ['backward_euler', { method: 'backward_euler' }],
    ['sample time 0.1', { sampleTime: 0.1 }],
    ['sample time 0 (continuous on the canvas)', { sampleTime: 0 }],
  ];
  for (const solver of ['euler', 'rk4'] as const) {
    for (const [name, params] of variants) {
      // pinned to XBV-018 until the canvas sorts PID_CONTROLLER as direct feedthrough (engine batch E2); the continuous-form
      // PID (sample time <= 0, i.e. every variant but 'sample time 0.1') under rk4 is also XBV-159 (embedded integrates i/d with
      // forward Euler whatever the solver).
      it(`XBV-150 / XBV-159: PID_CONTROLLER ${name}, ${solver}: canvas = embedded on u, error, p_term, i_term, d_term`, () => {
        assertOutcome(compareSpec(`PID ${name} ${solver}`, pidSpec(params), solver, PID_PROBES));
      });
    }
    it(`XBV-150: PID_CONTROLLER method 'trapezoidal' is refused by both paths (${solver})`, () => {
      const o = compareSpec(`PID trapezoidal ${solver}`, pidSpec({ method: 'trapezoidal' }), solver, PID_PROBES);
      expect(o.kind, (o as { detail?: string }).detail).toBe('both-refused');
    });
  }
  for (const solver of ['euler', 'rk4', 'discrete'] as const) {
    it(`XBV-151: DELAY delay_length 0 is direct feedthrough y = u in both paths (${solver})`, () => {
      const spec: ModelSpec = {
        blocks: [{ id: 'b', type: 'DELAY', params: { delay_length: 0, sampleTime: 0.1 } }, { id: 's', type: 'WaveformGen', params: SINE_A }],
        wires: ['s.out -> b.u'],
      };
      assertOutcome(compareSpec(`DELAY 0 ${solver}`, spec, solver, ['b.y']));
    });
    it(`XBV-107: PRODUCT operation 'divide' runs in the embedded path and equals the canvas (${solver})`, () => {
      const spec: ModelSpec = {
        blocks: [
          { id: 'b', type: 'PRODUCT', params: { numInputs: 2, operation: 'divide' } },
          { id: 'a', type: 'WaveformGen', params: SINE_A },
          { id: 'k', type: 'Constant', params: { value: 0.7 } },
        ],
        wires: ['a.out -> b.in1', 'k.out -> b.in2'],
      };
      assertOutcome(compareSpec(`PRODUCT divide ${solver}`, spec, solver, ['b.y']));
    });
  }
});

// ---------------------------------------------------------------- WP-21 round 4 acceptance (controller)
describe('WP-21 round 4: embedded division by zero and embedded limits', () => {
  // XBV-160 / D11: VectorDiv by zero gives IEEE Inf (and the numeric fault) on every path, like the canvas and PRODUCT.
  for (const solver of ['euler', 'rk4', 'discrete'] as const) {
    it(`XBV-160: VectorDiv [1 2] ./ [0 1] = [Inf 2] in both paths (${solver})`, () => {
      const spec: ModelSpec = {
        blocks: [
          { id: 'b', type: 'VectorDiv' },
          { id: 'a', type: 'Constant', params: { value: [1, 2] } },
          { id: 'z', type: 'Constant', params: { value: [0, 1] } },
        ],
        wires: ['a.out -> b.in1', 'z.out -> b.in2'],
      };
      const dims = { 'a.out': [2], 'z.out': [2], 'b.in1': [2], 'b.in2': [2], 'b.out': [2] };
      const emb = runEmbedded(spec, { solver, dt: DT, steps: 3, probes: ['b.out'], portDimensions: dims });
      expect(emb.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(emb.signals['b.out'][0]).toEqual([Infinity, 2]);
    });
  }
  // XBV-168: while reset is active the PID output keeps its proportional action Kp e (Simulink; canvas since XBV-077).
  for (const [type, ports] of [['PID_CONTROLLER', ['r', 'y', 'enable', 'reset']], ['PID_BASIC', ['e', 'enable', 'reset']]] as const) {
    for (const solver of ['euler', 'rk4'] as const) {
      it(`XBV-168: ${type} with reset = 1: canvas = embedded on every output (${solver})`, () => {
        const src: Record<string, Record<string, unknown>> = {
          r: { type: 'WaveformGen', params: SINE_A }, e: { type: 'WaveformGen', params: SINE_A }, y: { type: 'WaveformGen', params: SINE_B },
          enable: { type: 'Constant', params: { value: 1 } }, reset: { type: 'Constant', params: { value: 1 } },
        };
        const proto = BLOCK_LIBRARY[type]('b', {});
        const spec: ModelSpec = {
          // PID_BASIC is discrete-only in the embedded path: sample time 0.1 as in the per-block cases.
          blocks: [{ id: 'b', type, params: type === 'PID_BASIC' ? { sampleTime: 0.1 } : {} }, ...ports.map((p, i) => ({ id: `s${i}`, ...(src[p] as { type: string; params: Record<string, unknown> }) }))],
          wires: ports.map((p, i) => `s${i}.out -> b.${p}`),
        };
        assertOutcome(compareSpec(`${type} reset ${solver}`, spec, solver, proto.outputs.map((o: { id: string }) => `b.${o.id}`)));
      });
    }
  }
  // XBV-010: the embedded limits hold on both sides of each boundary (docs/XBRIDGES_EMBEDDED_CODEGEN.md: vector 16,
  // matrix 8x8, fixed-step euler/rk4/discrete, no algebraic loops).
  // VectorAdd is registered for vector and matrix shapes in the embedded path (GAIN is scalar-only there).
  const gainOf = (dims: number[]) => runEmbedded(
    { blocks: [{ id: 'k', type: 'Constant', params: { value: dims.length === 1 ? new Array(dims[0]).fill(1) : new Array(dims[0]).fill(0).map(() => new Array(dims[1]).fill(1)) } }, { id: 'g', type: 'VectorAdd' }], wires: ['k.out -> g.in1', 'k.out -> g.in2'] },
    { solver: 'discrete', dt: DT, steps: 2, probes: ['g.out'], portDimensions: { 'k.out': dims, 'g.in1': dims, 'g.in2': dims, 'g.out': dims } },
  );
  const refused = (r: ReturnType<typeof runEmbedded>) => r.diagnostics.some((d) => d.severity === 'error');
  it('XBV-010: vector width 16 is accepted, 17 is refused with an error diagnostic', () => {
    expect(refused(gainOf([16]))).toBe(false);
    expect(refused(gainOf([17]))).toBe(true);
  });
  it('XBV-010: matrix 8x8 is accepted, 9x9 is refused with an error diagnostic', () => {
    expect(refused(gainOf([8, 8]))).toBe(false);
    expect(refused(gainOf([9, 9]))).toBe(true);
  });
  it('XBV-010: an algebraic loop is refused, the same loop broken by a Unit Delay is accepted', () => {
    const loop = (withDelay: boolean): ModelSpec => ({
      blocks: [{ id: 'k', type: 'Constant', params: { value: 1 } }, { id: 's', type: 'Sum' }, { id: 'g', type: 'GAIN', params: { gain: 0.5 } },
        ...(withDelay ? [{ id: 'd', type: 'UNIT_DELAY', params: { sampleTime: DT } }] : [])],
      wires: withDelay ? ['k.out -> s.in1', 's.out -> g.u', 'g.y -> d.u', 'd.y -> s.in2'] : ['k.out -> s.in1', 's.out -> g.u', 'g.y -> s.in2'],
    });
    expect(refused(runEmbedded(loop(false), { solver: 'discrete', dt: DT, steps: 2, probes: ['s.out'] }))).toBe(true);
    expect(refused(runEmbedded(loop(true), { solver: 'discrete', dt: DT, steps: 2, probes: ['s.out'] }))).toBe(false);
  });
  it('XBV-010: euler, rk4 and discrete are accepted; ode45 is refused for code generation', () => {
    const spec: ModelSpec = { blocks: [{ id: 'k', type: 'Constant', params: { value: 1 } }, { id: 'i', type: 'Integrator' }], wires: ['k.out -> i.in'] };
    for (const solver of ['euler', 'rk4'] as const) expect(refused(runEmbedded(spec, { solver, dt: DT, steps: 2, probes: ['i.out'] })), solver).toBe(false);
    expect(refused(runEmbedded(spec, { solver: 'ode45' as never, dt: DT, steps: 2, probes: ['i.out'] }))).toBe(true);
  });
});

// ---------------------------------------------------------------- WP-21 batch F3 acceptance (controller)
// XBV-172: a non-finite operand of a shift block is refused by the canvas (block error) and raises the embedded numeric
// fault (D11; never published as ToInt32(Inf) = 0). Rework after the F3 verifier: the fault goes through the normal
// numeric-fault path (NaN result, fault recorded), not a thrown evaluation error.
describe('WP-21 F3: non-finite shift operands', () => {
  for (const type of ['ShiftLeft', 'ShiftRight'] as const) {
    for (const solver of ['euler', 'discrete'] as const) {
      it(`XBV-172: ${type} with an Inf operand is refused by both paths (${solver})`, () => {
        const proto = BLOCK_LIBRARY[type]('b', {});
        const ins = proto.inputs.map((p: { id: string }) => p.id);
        const spec: ModelSpec = {
          blocks: [{ id: 'b', type }, ...ins.map((p: string, i: number) => ({ id: `s${i}`, type: 'Constant', params: { value: i === 0 ? 'inf' : 1 } }))],
          wires: ins.map((p: string, i: number) => `s${i}.out -> b.${p}`),
        };
        const probes = proto.outputs.map((x: { id: string }) => `b.${x.id}`);
        const canvas = runModel(buildModel(spec), { solver, dt: DT, stopTime: (STEPS - 1) * DT, probes });
        expect(canvas.diagnostics.some((d) => d.severity === 'error'), 'canvas refuses').toBe(true);
        const emb = runEmbedded(spec, { solver, dt: DT, steps: STEPS, probes });
        expect(emb.diagnostics.map((d) => d.code)).toContain('XBRIDGES_NUMERIC');
        expect(emb.diagnostics.filter((d) => d.code === 'EMBEDDED_THROW')).toEqual([]);
        for (const p of probes) expect(emb.signals[p][0]?.every((v) => Number.isNaN(v)), `${p} is NaN, not ToInt32(Inf)`).toBe(true);
      });
    }
  }
});


// Simulink R2026b (adia_xb_accuracy.m, LogicNan): NaN is not equal to 0, so it is true. xbCodeParity.test.ts checks the generated C.
describe('NaN in the logic blocks counts as true on the canvas and in the interpreter', () => {
  it.each([['AND', 1, 1], ['OR', 0, 1], ['NAND', 1, 0], ['NOR', 0, 0], ['XOR', 1, 0], ['NOT', null, 0]] as const)('%s', (type, other, expected) => {
    const spec: ModelSpec = {
      blocks: [{ id: 'k', type: 'Constant', params: { value: 2 } }, { id: 'nan', type: 'ASIN' }, { id: 'o', type: 'Constant', params: { value: other ?? 0 } }, { id: 'b', type }],
      wires: ['k.out -> nan.u', ...(other === null ? ['nan.y -> b.in'] : ['nan.y -> b.in1', 'o.out -> b.in2'])],
    };
    const canvas = runModel(buildModel(spec), { solver: 'discrete', dt: DT, stopTime: (STEPS - 1) * DT, probes: ['b.out'] });
    const embedded = runEmbedded(spec, { solver: 'discrete', dt: DT, steps: STEPS, probes: ['b.out'] });
    expect(canvas.signals['b.out'].map(Number)).toEqual(Array(STEPS).fill(expected));
    expect(embedded.signals['b.out'].map((value) => Number([value].flat()[0]))).toEqual(Array(STEPS).fill(expected));
  });
});
