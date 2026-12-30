// The mistakes that scripts/matlab/adia_xb_errors.m compares with Simulink (scripts/lib/xbErrorsSpec.ts).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { errorsScript } from '../../../../scripts/lib/xbErrorsMatlab';
import { runDiagram } from '../../../../scripts/lib/xbErrorsRun';
import { mistakes } from '../../../../scripts/lib/xbErrorsSpec';

/** What Simulink R2026b Update 2 reported in the runs of adia_xb_errors.m where X-Bridges reported less. */
const SIMULINK: Record<string, [level: 'error' | 'warning', ...codes: string[]]> = {
  SwitchSizes: ['error', 'DIMENSION_MISMATCH'], DelaySizes: ['error', 'DIMENSION_MISMATCH'], StateSpaceInput: ['error', 'DIMENSION_MISMATCH'], TfVector: ['error', 'DIMENSION_MISMATCH'],
  IntegerIntoIntegrator: ['error', 'DATA_TYPE_MISMATCH'], IntegerIntoTransferFcn: ['error', 'DATA_TYPE_MISMATCH'], BooleanIntoIntegrator: ['error', 'DATA_TYPE_MISMATCH'],
  BitwiseOnDouble: ['error', 'DATA_TYPE_MISMATCH'], MuxTypes: ['error', 'DATA_TYPE_MISMATCH'],
  RelTolTooSmall: ['warning', 'RELATIVE_TOLERANCE_RAISED'], OrderFive: ['error', 'STIFF_SOLVER_INVALID_OPTION'], SsStart: ['error', 'STATE_SPACE_DIMENSION_MISMATCH'],
  RelayLimits: ['error', 'LIMITS_INVALID'], IntegratorLimits: ['error', 'LIMITS_INVALID'], IntegratorStartNaN: ['error', 'PARAMETER_NOT_FINITE'],
  SwitchThreshold: ['error', 'PARAMETER_NOT_FINITE'], SineNaN: ['error', 'PARAMETER_NOT_FINITE'], StepNaN: ['error', 'PARAMETER_NOT_FINITE'],
  IntegerOverflow: ['warning', 'INTEGER_OVERFLOW'], ConvertWrap: ['warning', 'INTEGER_OVERFLOW'], ConvertSaturate: ['warning', 'INTEGER_OVERFLOW'], SelectorFraction: ['warning', 'SELECTOR_TRUNCATED'],
  // NUMERICAL_INSTABILITY: the general warning for a NaN or Inf signal.
  // Simulink runs these without a message; X-Bridges runs them as well and warns.
  ConvertNaN: ['warning', 'NUMERICAL_INSTABILITY', 'CONVERSION_NOT_FINITE'], LogicNaN: ['warning', 'NUMERICAL_INSTABILITY', 'LOGIC_NAN_INPUT'], TfLeadingZero: ['warning', 'TF_DENOMINATOR_REDUCED'], TfzLeadingZero: ['error', 'TF_DENOMINATOR_LEADING_ZERO'],
  PidFilterNegative: ['warning', 'PID_FILTER_COEFFICIENT_INVALID'], PidFilterZero: ['warning', 'PID_FILTER_COEFFICIENT_INVALID'],
  SingularInverse: ['warning', 'NUMERICAL_INSTABILITY', 'MATRIX_SINGULAR'], BusIntoGain: ['warning', 'BUS_TREATED_AS_VECTOR'],
  IntegrateNaN: ['error', 'DERIVATIVE_NOT_FINITE'], IntegrateInf: ['error', 'DERIVATIVE_NOT_FINITE'], BlowUpFixed: ['error', 'DERIVATIVE_NOT_FINITE'],
};

describe('mistakes compared with Simulink', () => {
  it('have different names, valid in a MATLAB model name', () => {
    expect(new Set(mistakes.map(({ name }) => name)).size).toBe(mistakes.length);
    for (const { name } of mistakes) expect(name).toMatch(/^[A-Z][A-Za-z0-9]{0,40}$/);
  });

  it.each(mistakes.map((item) => [item.name, item] as const))('%s: X-Bridges reports nothing without the mistake', (_, item) => {
    expect(runDiagram(item.good).diagnostics).toEqual([]);
  });

  it.each(Object.entries(SIMULINK))('%s: X-Bridges reports what Simulink reports', (name, [level, ...codes]) => {
    const report = runDiagram(mistakes.find((item) => item.name === name)!.bad);
    expect(report.level).toBe(level);
    expect(report.diagnostics.filter((entry) => entry.severity === level).map((entry) => entry.code)).toEqual(codes);
  });

  it('BlowUpFixed: stops at the time of Simulink, 1.1 s', () => {
    expect(runDiagram(mistakes.find((item) => item.name === 'BlowUpFixed')!.bad).diagnostics.at(-1)!.message).toMatch(/at time 1\.1\d* is not finite/);
  });

  it('are in the script with what the engine reports now', () => {
    expect(readFileSync(resolve('scripts/matlab/adia_xb_errors.m'), 'utf8').replace(/\r\n/g, '\n')).toBe(errorsScript());
  });
});
