/**
 * Embedded code-parity findings XBV-442, XBV-443, XBV-444, XBV-447 (ledger, found by the XBV-434 verifier 2026-11-28).
 *
 *  - XBV-442 (S2): PID_BASIC with Kd != 0: interpreter = generated C = canvas engine on every tick (float64 within 1e-12 relative,
 *    float32 interpreter = C at 0 ULP). Canvas = reference (BlockDefinitions PID_BASIC / PID_CONTROLLER execute, testkit runModel).
 *  - XBV-443 (S3): the generated C of every PID_BASIC / PID_CONTROLLER method compiles under STRICT_PARITY_FLAGS, gcc and clang.
 *  - XBV-444 (S4): the Gauss-Jordan pivot rule of the Kalman S^-1 is the same in the interpreter and the C:
 *    fail when maxVal <= max(1e-6, 1e-9 * row_scale). The canvas uses math.inv (no pivot threshold), so the C rule is the reference.
 *  - XBV-447 (S4): WHITE_NOISE / BAND_LIMITED_NOISE C compiles with clang -Wfloat-conversion -Werror, float64 and float32.
 */
import { describe, expect, it } from 'vitest';
import {
  buildModel, runModel, buildParityIr, compileAndRunParity, generateParitySources, interpretIr, renderParityHarness, parseParityOutput,
  ulpDistance, toEmbeddedModel, EMBEDDED_TARGET, PARITY_STATE_ID, STRICT_PARITY_FLAGS,
  type EmbeddedSolver, type ModelSpec, type ParityBuild, type PerTick,
} from '../../engine/xbridges/testkit';
import { buildSemanticModel } from './smSemanticBuilder';
import { hybridXBridgesFixture } from './smFixtures';
import { buildXBSemanticModel } from './xbSemanticBuilder';
import { validateXBModel } from './xbSemanticValidator';
import type { SemanticModel } from './smSemanticModel';

type Precision = 'float32' | 'float64';
const DT = 0.05;
const STEPS = 40;

/** buildParityIr with every port typed `precision` (the testkit always writes float64); same construction as xbCodeParityB. */
function buildTyped(spec: ModelSpec, o: { solver: EmbeddedSolver; dt: number; portDimensions?: Record<string, number[]> }, precision: Precision): ParityBuild {
  if (precision === 'float64') return buildParityIr(spec, { ...o, probes: [] });
  try {
    const xb = toEmbeddedModel(spec, o);
    for (const node of xb.nodes as unknown as { parameters: { inputs: { dataType: string }[]; outputs: { dataType: string }[] } }[]) {
      for (const p of [...node.parameters.inputs, ...node.parameters.outputs]) p.dataType = precision;
    }
    (xb as { policy: unknown }).policy = { memory: 'reset', numericFault: 'signal-only' };
    const sm = hybridXBridgesFixture();
    sm.tickMs = Math.round(o.dt * 1000);
    sm.states[0].autostart = false;
    sm.states.find((s) => s.id === PARITY_STATE_ID)!.autostart = true;
    const shell = buildSemanticModel(sm);
    if (!shell.ir) return { ok: false, diagnostics: shell.diagnostics.map((d) => ({ severity: String(d.severity), code: d.code, message: d.message })) };
    const diagnostics: ParityBuild['diagnostics'] = [];
    const push = (ds: readonly { severity?: unknown; code?: string; message?: string }[]) => {
      for (const d of ds) diagnostics.push({ severity: String(d.severity), code: d.code, message: d.message });
    };
    push(validateXBModel(xb, {}, EMBEDDED_TARGET));
    if (diagnostics.some((d) => d.severity === 'error')) return { ok: false, diagnostics };
    const built = buildXBSemanticModel({ stateId: PARITY_STATE_ID, ownerState: shell.stateSymbols?.get(PARITY_STATE_ID), model: xb, variables: {}, target: EMBEDDED_TARGET, baseTickMs: sm.tickMs });
    push(built.diagnostics);
    if (!built.ir || diagnostics.some((d) => d.severity === 'error')) return { ok: false, diagnostics };
    const ir: SemanticModel = { ...shell.ir, states: { ...shell.ir.states, [PARITY_STATE_ID]: { ...shell.ir.states[PARITY_STATE_ID], xBridges: built.ir } } };
    return { ok: true, diagnostics, ir };
  } catch (err) {
    return { ok: false, diagnostics: [{ severity: 'error', code: 'PARITY_THROW', message: err instanceof Error ? err.message : String(err) }] };
  }
}

const must = (b: ParityBuild): SemanticModel => {
  if (!b.ok || !b.ir) throw new Error(`build refused: ${JSON.stringify(b.diagnostics.filter((d) => d.severity === 'error').slice(0, 3))}`);
  return b.ir;
};

interface Triple { interpreter: number[]; c: number[]; canvas: number[] }
const scalarTrace = (t: PerTick, probe: string): number[] => (t[probe] ?? []).map((v) => v[0] ?? Number.NaN);

/** interpreter, generated C (gcc, DEFAULT flags) and canvas (float64 only) of one probe. */
async function runTriple(spec: ModelSpec, probe: string, precision: Precision, canvas: boolean): Promise<Triple> {
  const ir = must(buildTyped(spec, { solver: 'discrete', dt: DT }, precision));
  const interp = interpretIr(ir, STEPS, [probe]);
  expect(interp.error).toBeUndefined();
  const sources = generateParitySources(ir);
  const out = await compileAndRunParity(sources, renderParityHarness(ir, sources, STEPS, [probe]));
  expect(out.ok, out.log).toBe(true);
  const c = parseParityOutput(ir, sources, [probe], out.stdout);
  const cv = canvas ? runModel(buildModel(spec), { solver: 'discrete', dt: DT, stopTime: (STEPS - 1) * DT, probes: [probe] }) : undefined;
  return {
    interpreter: scalarTrace(interp.signals, probe),
    c: scalarTrace(c, probe),
    canvas: cv === undefined ? [] : (cv.signals[probe] as unknown[]).map((v) => Number(Array.isArray(v) ? v[0] : v)),
  };
}

// ------------------------------------------------------------------ XBV-442 / XBV-443 models
const SINE = { type: 'WaveformGen', params: { type: 'Sine', amp: 1.3, freq: 0.37, phase: 0.2 } };
const GAINS = { Kp: 1.37, Ki: 0.731, Kd: 0.0913, N: 10, sampleTime: DT, min: -1e9, max: 1e9 };
const BLOCKS = ['PID_BASIC', 'PID_CONTROLLER'] as const;
// The canvas refuses 'trapezoidal' (PARAMETER_OPTION_INVALID: forward_euler, backward_euler, tustin) and the embedded builder refuses
// it for both PID_CONTROLLER and PID_BASIC (XBV-448), so 'trapezoidal' has no parity case; see the XBV-448 refusal block below.
const METHODS = ['forward_euler', 'backward_euler', 'tustin'];
const CASES = BLOCKS.flatMap((type) => METHODS.map((method) => ({ type, method })));

const pidSpec = (type: (typeof BLOCKS)[number], method: string): ModelSpec => type === 'PID_BASIC'
  ? {
    blocks: [{ id: 'r', ...SINE }, { id: 'en', type: 'Constant', params: { value: 1 } }, { id: 'rs', type: 'Constant', params: { value: 0 } }, { id: 'p', type: 'PID_BASIC', params: { ...GAINS, method } }],
    wires: ['r.out -> p.e', 'en.out -> p.enable', 'rs.out -> p.reset'],
  }
  : {
    blocks: [{ id: 'r', ...SINE }, { id: 'f', type: 'Constant', params: { value: 0.2 } }, { id: 'en', type: 'Constant', params: { value: 1 } }, { id: 'rs', type: 'Constant', params: { value: 0 } }, { id: 'p', type: 'PID_CONTROLLER', params: { ...GAINS, method } }],
    wires: ['r.out -> p.r', 'f.out -> p.y', 'en.out -> p.enable', 'rs.out -> p.reset'],
  };

describe('XBV-442 PID with Kd != 0: interpreter = C = canvas', () => {
  for (const { type, method } of CASES) {
    it(`${type} ${method} float64: interpreter = C${method === 'trapezoidal' ? '' : ' = canvas'} on every tick (1e-12 relative)`, async () => {
      const withCanvas = method !== 'trapezoidal';
      const t = await runTriple(pidSpec(type, method), 'p.u', 'float64', withCanvas);
      if (!withCanvas) t.canvas = t.c;
      expect(t.canvas.length).toBe(STEPS);
      const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(1, Math.abs(a), Math.abs(b));
      const worst = (x: number[], y: number[]) => x.reduce((m, v, k) => Math.max(m, rel(v, y[k])), 0);
      expect(worst(t.interpreter, t.canvas), 'interpreter vs canvas').toBeLessThanOrEqual(1e-12);
      expect(worst(t.c, t.canvas), 'C vs canvas').toBeLessThanOrEqual(1e-12);
      expect(worst(t.interpreter, t.c), 'interpreter vs C').toBeLessThanOrEqual(1e-12);
    }, 120_000);
    it(`${type} ${method} float32: interpreter = C at 0 ULP on every tick`, async () => {
      const t = await runTriple(pidSpec(type, method), 'p.u', 'float32', false);
      expect(t.interpreter.length).toBe(STEPS);
      const ulps = t.interpreter.map((v, k) => ulpDistance(v, t.c[k], 'float32'));
      expect(Math.max(...ulps)).toBe(0);
    }, 120_000);
  }
});

// ------------------------------------------------------------------ XBV-448 trapezoidal refused like the canvas and PID_CONTROLLER
describe('XBV-448 PID method trapezoidal is refused by the embedded builder (PID_BASIC as PID_CONTROLLER)', () => {
  const refusalOf = (b: ParityBuild) => b.diagnostics.filter((d) => d.severity === 'error' && d.code === 'XB_PARAMETER_INVALID');
  for (const precision of ['float64', 'float32'] as Precision[]) {
    it(`PID_BASIC trapezoidal ${precision}: XB_PARAMETER_INVALID error, model not built`, () => {
      const b = buildTyped(pidSpec('PID_BASIC', 'trapezoidal'), { solver: 'discrete', dt: DT }, precision);
      expect(b.ok).toBe(false);
      expect(b.ir).toBeUndefined();
      expect(refusalOf(b).map((d) => d.message)).toEqual([
        "PID_BASIC 'p': method 'trapezoidal' is not one of the allowed values: forward_euler, backward_euler, tustin.",
      ]);
    });
  }
  it('PID_BASIC trapezoidal refusal message is the PID_CONTROLLER message with the block name swapped', () => {
    const basic = refusalOf(buildTyped(pidSpec('PID_BASIC', 'trapezoidal'), { solver: 'discrete', dt: DT }, 'float64'));
    const ctrl = refusalOf(buildTyped(pidSpec('PID_CONTROLLER', 'trapezoidal'), { solver: 'discrete', dt: DT }, 'float64'));
    expect(ctrl.map((d) => d.code)).toEqual(basic.map((d) => d.code));
    expect(basic[0]?.message).toBe(ctrl[0]?.message?.replace("PID_CONTROLLER 'p'", "PID_BASIC 'p'"));
  });
  for (const method of ['forward_euler', 'backward_euler', 'tustin']) {
    it(`PID_BASIC ${method} still builds`, () => {
      const b = buildTyped(pidSpec('PID_BASIC', method), { solver: 'discrete', dt: DT }, 'float64');
      expect(b.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(b.ok).toBe(true);
      expect(b.ir).toBeDefined();
    });
  }
});

// ------------------------------------------------------------------ compile helpers
const COMPILERS = ['gcc', 'clang'] as const;
async function compileOnly(spec: ModelSpec, probe: string, precision: Precision, compiler: string, flags: string[]) {
  const ir = must(buildTyped(spec, { solver: 'discrete', dt: DT }, precision));
  const sources = generateParitySources(ir);
  return compileAndRunParity(sources, renderParityHarness(ir, sources, 3, [probe]), { compiler, flags });
}

describe('XBV-443 PID generated C compiles under STRICT_PARITY_FLAGS (gcc, clang)', () => {
  for (const compiler of COMPILERS) for (const { type, method } of CASES) for (const precision of ['float64', 'float32'] as Precision[]) {
    it(`${type} ${method} ${precision} ${compiler}`, async () => {
      const r = await compileOnly(pidSpec(type, method), 'p.u', precision, compiler, STRICT_PARITY_FLAGS);
      expect(r.log).not.toContain('error');
      expect(r.stage).toBe('done');
    }, 120_000);
  }
});

// ------------------------------------------------------------------ XBV-447
const noiseSpec = (type: 'WHITE_NOISE' | 'BAND_LIMITED_NOISE'): ModelSpec => ({
  blocks: [{ id: 'n', type, params: type === 'WHITE_NOISE' ? { mean: 0.5, variance: 2, seed: 12345 } : { mean: 0.5, variance: 2, seed: 12345, fc: 5, sampleTime: DT } }],
  wires: [],
});

describe('XBV-447 noise generated C compiles with clang -Wfloat-conversion -Werror', () => {
  const FLAGS = ['-std=c99', '-Wall', '-Wextra', '-Werror', '-pedantic', '-Wfloat-conversion'];
  for (const type of ['WHITE_NOISE', 'BAND_LIMITED_NOISE'] as const) for (const precision of ['float64', 'float32'] as Precision[]) {
    it(`${type} ${precision}`, async () => {
      const r = await compileOnly(noiseSpec(type), 'n.y', precision, 'clang', FLAGS);
      expect(r.log).not.toContain('error');
      expect(r.stage).toBe('done');
    }, 120_000);
  }
});

// ------------------------------------------------------------------ XBV-444
/**
 * 3 states, C = I, P0 = I, Q = 0, A = I, so S = I + R at the first tick. R is a symmetric, nearly rank-1 matrix of order 1e5..1e7
 * (found by search: with a row swap, the pivot of column 1 is 1.2e-5 relative to a row scale 1.9e5, so
 * maxVal <= 1e-9 * row_scale: the C rule reports a singular S, the interpreter rule maxVal < 1e-6 inverts it).
 */
const KF_S = [
  [6111.333964202496, 33943.38031237363, -102981.18076868872],
  [33943.38031237363, 188527.2632422385, -571974.8669885595],
  [-102981.18076868872, -571974.8669885595, 14369671.336760746],
];
// P0 = I and C = I give S = P0 + R, so R = S - I (a zero P0 would make the gain K = P C' S^-1 zero whatever S^-1 is).
const KF_R = KF_S.map((row, i) => row.map((v, j) => (i === j ? v - 1 : v)));
const kalmanSpec = (): { spec: ModelSpec; dims: Record<string, number[]> } => ({
  spec: {
    blocks: [
      { id: 'b', type: 'KALMAN_FILTER', params: { A: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], B: [[0], [0], [0]], C: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], Q: [[0, 0, 0], [0, 0, 0], [0, 0, 0]], R: KF_R, P0: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] } as unknown as Record<string, unknown> },
      { id: 'su', type: 'WaveformGen', params: SINE.params },
      { id: 'sy', type: 'Constant', params: { value: [0.4, -0.7, 1.1] } },
    ],
    wires: ['su.out -> b.u', 'sy.out -> b.y_meas'],
  },
  dims: { 'b.x_hat': [3], 'b.kg': [3, 3], 'b.y_hat': [3], 'b.innovation': [3], 'sy.out': [3], 'b.y_meas': [3] },
});

describe('XBV-444 Kalman Gauss-Jordan pivot rule: interpreter = C (maxVal <= max(1e-6, 1e-9 * row_scale))', () => {
  for (const precision of ['float64', 'float32'] as Precision[]) {
    it(`near-singular scaled S ${precision}: both sides report the singular S the same way (kg, x_hat equal bit for bit)`, async () => {
      const { spec, dims } = kalmanSpec();
      const probes = ['b.kg', 'b.x_hat'];
      const ir = must(buildTyped(spec, { solver: 'discrete', dt: DT, portDimensions: dims }, precision));
      const interp = interpretIr(ir, 6, probes);
      expect(interp.error).toBeUndefined();
      const sources = generateParitySources(ir);
      const out = await compileAndRunParity(sources, renderParityHarness(ir, sources, 6, probes));
      expect(out.ok, out.log).toBe(true);
      const c = parseParityOutput(ir, sources, probes, out.stdout);
      for (const p of probes) {
        for (let k = 0; k < 6; k++) {
          const a = interp.signals[p][k];
          const b = c[p][k];
          expect(a.length, `${p}[${k}] width`).toBe(b.length);
          a.forEach((v, j) => {
            const same = (Number.isNaN(v) && Number.isNaN(b[j])) || ulpDistance(v, b[j], precision) === 0;
            expect(same, `${p}[${k}][${j}] interpreter ${v} C ${b[j]}`).toBe(true);
          });
        }
      }
    }, 120_000);
  }
});
