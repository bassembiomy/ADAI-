/**
 * WP-13 — diagnostics closure (plan section 5.2 "Diagnostics").
 * Plan: docs/superpowers/plans/2026-11-10-xbridges-full-verification.md.
 *
 * Every `code: '...'` literal the engine sources can emit must have a recipe in
 * src/engine/xbridges/testkit/diagnosticRecipes.ts that (a) provokes it with the stated severity and (b) has a clean
 * variant of the same model that does not emit it. An error stops the run (fewer major steps than planned, usually
 * none); a warning or info does not.
 *
 * The expected severity of each code is fixed here by the controller (Simulink behaviour, decisions D1-D3), not taken
 * from the recipe. Codes whose current severity differs from the decision are pinned with it.fails.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DIAGNOSTIC_RECIPES } from '../testkit/diagnosticRecipes';

const ENGINE_DIR = join(__dirname, '..');
const engineCodes = [...new Set(readdirSync(ENGINE_DIR)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  // Emission forms: `code: 'X'` (diagnostic objects), `err(block, 'X', ...)` (modelChecks.ts),
  // `reportError(engine, 'X', ...)` and `new StiffSolverError('X', ...)` (StiffSolver.ts).
  .flatMap((f) => [...readFileSync(join(ENGINE_DIR, f), 'utf8')
    .matchAll(/(?:code: |\berr\([^,()]+, |\breportError\([^,()]+, |new StiffSolverError\()'([A-Z][A-Z0-9_]+)'/g)].map((m) => m[1])))].sort();

/** Expected severity per code (controller). D1: dimension and data-type mismatches on a connection are errors. */
const EXPECTED: Record<string, 'error' | 'warning' | 'info'> = {
  ALGEBRAIC_LOOP: 'warning',
  ALGEBRAIC_LOOP_NOT_CONVERGED: 'error',
  BLOCK_RUNTIME_FAULT: 'error',
  // WP-21 batch H (XBV-117-119): no rule fired / all-zero aggregate, MATLAB warns and returns the mid-range.
  FUZZY_EMPTY_AGGREGATE: 'warning',
  // WP-21 batch E2 (XBV-031): structural compile errors have their own codes.
  DUPLICATE_BLOCK_ID: 'error',
  MULTIPLE_DRIVERS: 'error',
  UNKNOWN_BLOCK_TYPE: 'error',
  CONTINUOUS_STATES_WITH_DISCRETE_SOLVER: 'error',
  DATA_TYPE_MISMATCH: 'error',
  DERIVATIVE_NOT_FINITE: 'error', // Simulink R2026b: Simulink:Engine:DerivNotFinite (adia_xb_errors.m)
  DIMENSION_MISMATCH: 'error',
  DISCRETE_BLOCK_CONTINUOUS_SAMPLE_TIME: 'error',
  DIVIDE_BY_ZERO: 'warning',
  DOE_LAPLACE_SYNC_FAILED: 'error',
  EXECUTION_EXCEPTION: 'error',
  FIXED_STEP_INVALID: 'error',
  FRAME_INCONSISTENCY: 'warning',
  INTEGER_OVERFLOW: 'warning', // Simulink R2026b: Simulink:DataType:WarningOverFlowDetected, WarningSaturationOccurred
  INVALID_GMDH_LAYERS: 'error',
  INVALID_SAMPLE_TIME: 'error',
  INVALID_TAGUCHI_LEVELS: 'error',
  LOGIC_NAN_INPUT: 'warning', // Simulink R2026b runs it without a message (adia_xb_errors.m), like the five codes below
  CONVERSION_NOT_FINITE: 'warning',
  MATRIX_SINGULAR: 'warning',
  BUS_TREATED_AS_VECTOR: 'warning',
  TF_DENOMINATOR_REDUCED: 'warning',
  MATH_DOMAIN_ERROR: 'warning',
  MISSING_FIS_CONFIG: 'error',
  NON_FINITE_INPUT: 'error',
  NO_MODEL_CONFIGURED: 'error',
  NUMERICAL_INSTABILITY: 'warning',
  PARAMETER_EMPTY: 'error',
  PARAMETER_INVALID: 'error',
  PARAMETER_NOT_INTEGER: 'error',
  PARAMETER_OPTION_INVALID: 'error',
  PARAMETER_OUT_OF_RANGE: 'error',
  RATE_TRANSITION_REQUIRED: 'warning',
  RELATIVE_TOLERANCE_RAISED: 'warning', // Simulink R2026b: Simulink:Engine:SimOptRelTolTooSmall
  SAMPLE_RATE_MISMATCH: 'warning',
  SAMPLE_TIME_NOT_MULTIPLE_OF_FIXED_STEP: 'error',
  SELECTOR_TRUNCATED: 'warning', // Simulink R2026b: Simulink:blocks:MPSwitchNonIntegerControlInput
  SIGNAL_TYPE_MISMATCH: 'warning',
  START_TIME_INVALID: 'error',
  STOP_TIME_BEFORE_START: 'error',
  STOP_TIME_INFINITE_BATCH: 'error',
  UNCONNECTED_INPUT_PORT: 'warning',
  UNCONNECTED_OUTPUT_PORT: 'warning',
  UNIT_INCONSISTENCY: 'warning',
  UNSUPPORTED_SOLVER: 'error',
  // Compile-time parameter constraints (modelChecks.ts err()): Simulink refuses to update the diagram.
  CONSTANT_VALUE_NOT_REPRESENTABLE: 'warning', // Simulink: parameter precision loss is a warning by default
  CONSTANT_VALUE_OUT_OF_RANGE: 'error',
  DELAY_LENGTH_INVALID: 'error',
  LIMITS_INVALID: 'error',
  PARAMETER_NOT_FINITE: 'error',
  PID_FILTER_COEFFICIENT_INVALID: 'warning',
  STATE_SPACE_DIMENSION_MISMATCH: 'error',
  SUM_SIGNS_INVALID: 'error',
  TF_DENOMINATOR_LEADING_ZERO: 'error',
  TF_IMPROPER: 'error',
  // Stiff solver failures (StiffSolver.ts): Simulink stops with a solver error.
  STIFF_SOLVER_INVALID_OPTION: 'error',
  STIFF_SOLVER_NONFINITE: 'error',
  STIFF_SOLVER_SINGULAR: 'error',
  STIFF_SOLVER_STEP_TOO_SMALL: 'error',
  ZERO_CROSSING_CHATTER: 'error', // XBV-408 (WP-21 batch S2): consecutive zero-crossing limit, Simulink-style
};
/** Codes whose current behaviour contradicts the expectation; each turns red when fixed (then leaves this map). */
const PINNED_SEVERITY: Record<string, string> = {
};

describe('diagnostics closure', () => {
  it('the engine emits exactly the codes the controller has a severity for (a new code needs a decision)', () => {
    expect(engineCodes).toEqual(Object.keys(EXPECTED).sort());
  });

  // XBV-035 on its own: a canvas-buildable dimension mismatch ([1 2 3] + [1 2] into Sum) must be detected at all.
  it('XBV-035: Constant [1 2 3] and Constant [1 2] into one Sum give DIMENSION_MISMATCH', async () => {
    const { buildModel } = await import('../testkit');
    const { XbridgesEngine } = await import('../XbridgesEngine');
    const e = new XbridgesEngine(buildModel({
      blocks: [{ id: 'a', type: 'Constant', params: { value: '[1 2 3]' } }, { id: 'b', type: 'Constant', params: { value: '[1 2]' } },
        { id: 's', type: 'Sum', params: { signs: '++' } }],
      wires: ['a.out -> s.in1', 'b.out -> s.in2'],
    }));
    expect(e.compile(0).map((d) => d.code)).toContain('DIMENSION_MISMATCH');
  });

  it('every engine code has a recipe', () => {
    expect(engineCodes.filter((c) => !DIAGNOSTIC_RECIPES[c])).toEqual([]);
  });

  for (const code of Object.keys(EXPECTED).sort()) {
    const severity = EXPECTED[code];
    const body = () => {
      const recipe = DIAGNOSTIC_RECIPES[code];
      expect(recipe, `recipe for ${code}`).toBeDefined();
      const provoked = recipe.provoke();
      const hits = provoked.diagnostics.filter((d) => d.code === code);
      expect(hits.length, `${code} provoked`).toBeGreaterThan(0);
      expect(hits.every((d) => d.severity === severity), `${code} severity ${hits.map((d) => d.severity)}`).toBe(true);
      if (severity === 'error') expect(provoked.steps, `${code} must stop the run`).toBeLessThan(provoked.plannedSteps);
      else expect(provoked.steps, `${code} must not stop the run`).toBe(provoked.plannedSteps);
      const clean = recipe.clean();
      expect(clean.diagnostics.map((d) => d.code), `${code} clean variant`).not.toContain(code);
    };
    if (PINNED_SEVERITY[code]) it.fails(`${PINNED_SEVERITY[code]}: ${code} is ${severity} and behaves as such`, body);
    else it(`${code}: provoked as ${severity}, clean variant free of it`, body);
  }
});
