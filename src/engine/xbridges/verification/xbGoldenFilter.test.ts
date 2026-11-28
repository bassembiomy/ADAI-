/**
 * WP-M0 (plan 2026-11-25 Part 3, decision D26 rule 2): ADIA's embedded interpreter, in float32, for the Discrete Transfer
 * Fcn 0.0001 / (z - 0.9999) (Numerator [0.0001], Denominator [1 -0.9999], sample time 0.01 s) against a Simulink golden that
 * runs the same filter on a single input (a step 0 -> 1000, and 1000 + sin(2*pi*0.5*t)). D26 rule 2 says Simulink accumulates
 * a filter in single when its signal is single; the golden decides it.
 *
 * GOLDENS come from `scripts/xbridges-verification/goldens/filter_single.m`, run by the user in MATLAB R2024b:
 *   docs/xbridges-verification/goldens/filter_single_<step|sine>.csv  (+ .meta.json, about 2 MB each)
 * Columns (by name, '#' lines are the header): t,u,y,ref_double,ref_single. The folder can be overridden with XB_GOLDEN_DIR.
 *
 * SCALE. Every tolerance and margin here is measured in float32 ULPs of the output: ulp(x) = 2^(floor(log2|x|) - 23) at the
 * largest output magnitude of the trace (about 950 for both inputs, so 1 ULP = 2^-14 = 6.1e-5).
 *
 * ALWAYS RUN (no golden needed): DISCRIMINATION. The two reference recurrences, computed here from the same input, are
 *   ref_single: every operation in float32 (Math.fround after the coefficient product, after the sum, and on the input)
 *   ref_double: the recurrence in double, rounded to float32 only at the output
 * and their largest difference must be at least 1000 ULPs for each input. At these parameters the measured margins are
 * about 1340 ULPs (sine) and 4390 ULPs (step) for all-single against all-double; this is the margin the golden can
 * decide with. Most of it is the single-precision coefficient (0.9999 is not exact in float32): with double coefficients
 * and single accumulation alone the sine difference is about 280 ULPs. So a golden that matches ref_single separates
 * "single arithmetic in the filter" from "double arithmetic", and cannot on its own separate single accumulation from
 * single coefficients. If this check ever fails the parameters have to change, not the threshold.
 *
 * RULES, per input, when the golden is present:
 *   ADIA vs Simulink    -> the interpreter, fed the same u (rounded to float32), reproduces y at every sample within 4 ULPs.
 *   classification      -> Simulink's y is within 4 ULPs of ref_single, or of ref_double. The test passes only when exactly one
 *                          of the two matches; the verdict ('single' or 'double') is printed as D26_FILTER_SINGLE.
 *   no CSV              -> it.skip by name, with the matlab command. A skip is not a pass.
 * One test always runs: the script file exists.
 *
 * The interpreter is driven the way src/utils/stateMachine/xbInterpreter.test.ts drives it (createXBRuntime / stepXBState).
 * The filter is given as numerator and denominator, as the user types it in Simulink, so the interpreter's own synthesis
 * into state space is part of what is compared.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { XBNumericType } from '../../../utils/stateMachine/xbNumeric';
import type { XBSemanticModel, XBSemanticOperation, XBSemanticSignal } from '../../../utils/stateMachine/xbSemanticModel';
import { createXBRuntime, stepXBState } from '../../../utils/stateMachine/xbInterpreter';

const GOLDEN_DIR = process.env.XB_GOLDEN_DIR ?? join(process.cwd(), 'docs', 'xbridges-verification', 'goldens');
const COMMAND = `matlab -batch "run('scripts/xbridges-verification/goldens/filter_single.m')"`;
const INPUTS = ['step', 'sine'] as const;
type Input = (typeof INPUTS)[number];

const B = 0.0001;      // numerator
const A = 0.9999;      // -denominator(2): den = [1 -A]
const SAMPLE_TIME = 0.01;
const STOP_TIME = 200;
const SAMPLES = Math.round(STOP_TIME / SAMPLE_TIME) + 1;   // 20001, t = 0 .. 200
const MARGIN_ULPS = 1000;
const MATCH_ULPS = 4;

const FLOAT32: XBNumericType = { kind: 'float32' } as const;
const SCALAR = { kind: 'scalar' } as const;
const f32 = Math.fround;

/** The input as Simulink's Step and Sine Wave produce it (Step at t = 0 gives 'After' from the first sample). */
const inputSignal = (input: Input): number[] => Array.from({ length: SAMPLES }, (_, k) => {
  const t = k * SAMPLE_TIME;
  return input === 'step' ? 1000 : 1000 + Math.sin(2 * Math.PI * 0.5 * t);
});

/** Largest float32 ULP of the output trace: 2^(floor(log2|x|) - 23) at the largest |x|. */
const ulpAt = (x: number): number => Math.pow(2, Math.floor(Math.log2(Math.abs(x))) - 23);
const maxAbs = (a: readonly number[]): number => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const maxDiff = (a: readonly number[], b: readonly number[]): number => {
  let worst = 0;
  for (let k = 0; k < a.length; k++) worst = Math.max(worst, Math.abs(a[k] - b[k]));
  return worst;
};

/** ref_single: every operation rounded to float32, in the same order as the MATLAB script (product, product, sum). */
const referenceSingle = (u: readonly number[]): number[] => {
  const aS = f32(A);
  const bS = f32(B);
  const y = [0];
  for (let k = 1; k < u.length; k++) y.push(f32(f32(aS * y[k - 1]) + f32(bS * f32(u[k - 1]))));
  return y;
};

/** ref_double: the recurrence in double; the caller rounds at the output. */
const referenceDouble = (u: readonly number[]): number[] => {
  const y = [0];
  for (let k = 1; k < u.length; k++) y.push(A * y[k - 1] + B * f32(u[k - 1]));
  return y;
};

interface Golden { u: number[]; y: number[]; refDouble: number[]; refSingle: number[] }

/** Reads filter_single_<input>.csv by column name. Returns null when the file is absent: the caller skips, never passes. */
const readGolden = (input: Input): Golden | null => {
  const path = join(GOLDEN_DIR, `filter_single_${input}.csv`);
  if (!existsSync(path)) return null;
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '' && !l.startsWith('#'));
  const header = lines[0].split(',');
  const column = (name: string): number => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`${path}: no column '${name}' in the header`);
    return index;
  };
  const iU = column('u');
  const iY = column('y');
  const iDouble = column('ref_double');
  const iSingle = column('ref_single');
  const rows = lines.slice(1).map((line) => line.split(','));
  return {
    u: rows.map((r) => Number(r[iU])),
    y: rows.map((r) => Number(r[iY])),
    refDouble: rows.map((r) => Number(r[iDouble])),
    refSingle: rows.map((r) => Number(r[iSingle])),
  };
};

const signal = (id: string, direction: 'input' | 'output'): XBSemanticSignal => {
  const separator = id.indexOf(':');
  return {
    id,
    nodeId: id.slice(0, separator),
    portId: id.slice(separator + 1),
    direction,
    sourceSignalId: null,
    shape: SCALAR,
    dimensions: [],
    elementCount: 1,
    layout: 'scalar',
    numericType: FLOAT32,
    storage: 'native',
  };
};

/**
 * One Discrete Transfer Fcn operation in float32, with the same state contract the interpreter test uses for its
 * DISCRETE_TRANSFER_FUNCTION: the output y is read before the state x is updated (no direct feedthrough).
 */
const filterModel = (): XBSemanticModel => {
  const tf: XBSemanticOperation = {
    id: 'tf',
    type: 'DISCRETE_TRANSFER_FUNCTION',
    inputSignalIds: ['tf:u'],
    outputSignalIds: ['tf:y', 'tf:x'],
    parameters: { numerator: [B], denominator: [1, -A] },
    directFeedthrough: false,
    stateful: true,
    conversion: null,
    state: {
      outputPhase: 'read-before-update',
      updatePhase: 'after-direct-feedthrough',
      slots: [{
        id: 'tf:x$state',
        role: 'x',
        signalId: 'tf:x',
        numericType: FLOAT32,
        shape: SCALAR,
        initialValues: [0],
      }],
    } as unknown as XBSemanticOperation['state'],
    schedule: {
      periodSubsteps: 1,
      offsetSubsteps: 0,
      initialCounter: 0,
      counterIncrement: 1,
      hold: 'zero-order',
    },
  } as unknown as XBSemanticOperation;
  return {
    stateId: 'controller',
    ownerState: { stateId: 'controller', stateName: 'controller', cIndexSymbol: 'SM_ST_CONTROLLER_IDX', numericIndex: 0 },
    executionOrder: ['tf'],
    operations: { tf },
    signals: {
      'tf:u': signal('tf:u', 'input'),
      'tf:y': signal('tf:y', 'output'),
      'tf:x': signal('tf:x', 'output'),
    },
    mappings: [],
    solver: { kind: 'euler', stepSeconds: SAMPLE_TIME, substepsPerTick: 1 },
    policy: { memory: 'retain', numericFault: 'escalate' },
  } as unknown as XBSemanticModel;
};

/** Runs the interpreter over the recorded input, one tick per sample, and returns its output per sample. */
const runAdia = (u: readonly number[]): number[] => {
  const runtime = createXBRuntime(filterModel());
  return u.map((value) => {
    runtime.signals['tf:u'] = [f32(value)];
    stepXBState(runtime, {});
    return Number(runtime.signals['tf:y']?.[0]);
  });
};

describe('D26 rule 2 golden: ADIA embedded interpreter (float32) against Simulink filter_single', () => {
  it('the golden script is in the repository', () => {
    expect(existsSync(join(process.cwd(), 'scripts', 'xbridges-verification', 'goldens', 'filter_single.m'))).toBe(true);
  });

  for (const input of INPUTS) {
    it(`${input}: the single and double references differ by at least ${MARGIN_ULPS} float32 ULPs of the output (no golden needed)`, () => {
      const u = inputSignal(input);
      const single = referenceSingle(u);
      const doubleRounded = referenceDouble(u).map(f32);
      const scale = ulpAt(maxAbs(single));
      const margin = maxDiff(single, doubleRounded) / scale;
      console.log(`D26_FILTER_SINGLE_MARGIN ${input}: ${margin.toFixed(0)} ULPs (scale ${scale})`);
      expect(margin, `margin ${margin.toFixed(0)} ULPs`).toBeGreaterThanOrEqual(MARGIN_ULPS);
    });
  }

  for (const input of INPUTS) {
    const label = `filter_single ${input}`;
    const golden = readGolden(input);

    if (!golden) {
      it.skip(`${label}: no golden yet (filter_single_${input}.csv); run ${COMMAND}`, () => {});
      continue;
    }

    it(`${label}: ADIA float32 reproduces Simulink y within ${MATCH_ULPS} ULPs at every sample`, () => {
      expect(golden.u.length).toBe(SAMPLES);
      expect(golden.u.every(Number.isFinite), 'input column has a non-number').toBe(true);
      expect(golden.y.every(Number.isFinite), 'Simulink output column has a non-number').toBe(true);

      const adia = runAdia(golden.u);
      expect(adia.every(Number.isFinite), 'ADIA produced a non-finite output').toBe(true);
      const scale = ulpAt(maxAbs(golden.y));
      const worst = maxDiff(adia, golden.y);
      expect(worst / scale, `largest |ADIA - Simulink| in ULPs over ${golden.u.length} samples`).toBeLessThanOrEqual(MATCH_ULPS);
    });

    it(`${label}: Simulink matches exactly one of the single and double references within ${MATCH_ULPS} ULPs`, () => {
      const scale = ulpAt(maxAbs(golden.y));
      const matchesSingle = maxDiff(golden.y, golden.refSingle) <= MATCH_ULPS * scale;
      const matchesDouble = maxDiff(golden.y, golden.refDouble) <= MATCH_ULPS * scale;
      const verdict = matchesSingle && !matchesDouble ? 'single'
        : matchesDouble && !matchesSingle ? 'double'
          : matchesSingle && matchesDouble ? 'both (the golden does not discriminate)'
            : 'neither (a third arithmetic: a finding)';
      console.log(
        `D26_FILTER_SINGLE ${input}: Simulink matches the ${verdict} reference ` +
        `(max |y - ref_single| ${maxDiff(golden.y, golden.refSingle) / scale} ULPs, ` +
        `max |y - ref_double| ${maxDiff(golden.y, golden.refDouble) / scale} ULPs)`,
      );
      expect(['single', 'double']).toContain(verdict);
    });
  }
});
