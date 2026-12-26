import { toCIdentifier } from './smExpressions';
import { cDataMemberName, cStateIndexSymbol, limitCIdentifiersInSource } from './smCIdentifierPolicy';
import type { SemanticModel, SemanticState } from './smSemanticModel';
import { STATE_MACHINE_XB_TARGET_CAPABILITIES } from './smSemanticValidator';
import { isContinuousFilter, isContinuousPid, isContinuousStateSpace, xbSumSigns } from './xbCapabilities';
import type {
  XBSemanticMapping,
  XBSemanticModel,
  XBSemanticOperation,
  XBSemanticSignal,
  XBSemanticStateSlot,
} from './xbSemanticModel';
import type {
  XBFixedType,
  XBNumericType,
  XBShape,
} from './xbNumeric';
import { withFloatTests } from './smFloatTests';
import { renderCMatrixInverseGaussJordan } from './xbStaticMatrix';
import { synthesizeTransferFunctionStateSpace } from './xbSemanticBuilder';

const lines = (...parts: Array<string | false | null | undefined>): string =>
  `${parts.filter((part): part is string => typeof part === 'string')
    .join('\n')}\n`;

const orderedXBStates = (ir: SemanticModel): SemanticState[] =>
  Object.values(ir.states)
    .filter((state) => state.xBridges !== null)
    .sort((left, right) =>
      left.activityIndex - right.activityIndex || left.id.localeCompare(right.id));

const stateSuffix = (state: SemanticState): string => {
  const suffix = state.enumName.replace(/^SM_ST_/, '');
  return toCIdentifier(suffix).toUpperCase();
};

const stateType = (state: SemanticState): string =>
  `SM_XB_${stateSuffix(state)}_t`;

const stateMember = (state: SemanticState): string =>
  `xb_${toCIdentifier(state.id).toLowerCase()}`;

const numericCType = (type: XBNumericType): string => {
  if (type.kind === 'fixed') {
    const width = type.wordLength <= 8 ? 8 : type.wordLength <= 16 ? 16 : 32;
    return `${type.signed ? 'int' : 'uint'}${width}_t`;
  }
  if (type.kind === 'boolean') return 'bool';
  const precision = type.kind === 'float' ? type.precision : type.kind;
  return precision === 'float64' ? 'double' : 'float';
};

const shapeSuffix = (shape: XBShape): string => {
  if (shape.kind === 'scalar') return '';
  if (shape.kind === 'vector') return `[${shape.length}]`;
  return `[${shape.rows}][${shape.columns}]`;
};

const signalFieldName = (signal: XBSemanticSignal): string =>
  toCIdentifier(`${signal.nodeId}_${signal.portId}`);

const stateSlotFieldName = (slot: XBSemanticStateSlot): string =>
  `state_${toCIdentifier(slot.id)}`;

const operationErrorFieldName = (operation: XBSemanticOperation): string =>
  `${toCIdentifier(operation.id)}_error`;

const numericFaultContract = (
  state: SemanticState,
  operation: XBSemanticOperation,
) => operation.numericFault ?? {
  fallback: operation.stateful ? 'previous-value' as const : 'zero' as const,
  errorSignalId: operation.outputSignalIds.find((signalId) => {
    const portId = state.xBridges!.signals[signalId]?.portId;
    return (portId === 'error' && operation.type !== 'PID_CONTROLLER') || (
      portId === 'e'
      && operation.type !== 'DATA_TYPE_CONVERSION'
      && operation.type !== 'NUMERIC_REPRESENTATION'
    );
  }) ?? null,
};

interface XBStateLayout {
  readonly declarations: readonly string[];
  readonly signalFields: ReadonlyMap<string, string>;
  readonly fixedValidityFields: ReadonlyMap<string, string>;
  readonly fixedRealFields: ReadonlyMap<string, string>;
  readonly slotFields: ReadonlyMap<string, string>;
  readonly counterFields: ReadonlyMap<string, string>;
  readonly errorFields: ReadonlyMap<string, string>;
}

const stateLayout = (state: SemanticState): XBStateLayout => {
  const xb = state.xBridges!;
  const declarations: string[] = [];
  const names = new Set<string>();
  const signalFields = new Map<string, string>();
  const fixedValidityFields = new Map<string, string>();
  const fixedRealFields = new Map<string, string>();
  const slotFields = new Map<string, string>();
  const counterFields = new Map<string, string>();
  const errorFields = new Map<string, string>();
  const allocateName = (
    preferred: string,
    namespace: string,
  ): string => {
    let candidate = preferred;
    let suffix = 2;
    if (names.has(candidate)) candidate = `${preferred}_${namespace}`;
    while (names.has(candidate)) {
      candidate = `${preferred}_${namespace}_${suffix++}`;
    }
    names.add(candidate);
    return candidate;
  };

  for (const signal of Object.values(xb.signals)
    .sort((left, right) => left.id.localeCompare(right.id))) {
    const name = allocateName(signalFieldName(signal), 'signal');
    signalFields.set(signal.id, name);
    declarations.push(
      `    ${numericCType(signal.numericType)} ${name}${shapeSuffix(signal.shape)};`,
    );
    if (signal.numericType.kind === 'fixed') {
      const validityName = allocateName(
        `${name}_has_stored_integer`,
        'signal_validity',
      );
      const realName = allocateName(`${name}_real_value`, 'signal_real');
      fixedValidityFields.set(signal.id, validityName);
      fixedRealFields.set(signal.id, realName);
      declarations.push(
        `    bool ${validityName}${shapeSuffix(signal.shape)};`,
        `    double ${realName}${shapeSuffix(signal.shape)};`,
      );
    }
  }

  for (const operationId of xb.executionOrder) {
    const operation = xb.operations[operationId];
    for (const slot of operation.state?.slots ?? []) {
      const name = allocateName(stateSlotFieldName(slot), 'slot');
      slotFields.set(slot.id, name);
      declarations.push(
        `    ${numericCType(slot.numericType)} ${name}${shapeSuffix(slot.shape)};`,
      );
    }
    const counterName = allocateName(
      `schedule_${toCIdentifier(operation.id)}`,
      'counter',
    );
    counterFields.set(operation.id, counterName);
    declarations.push(`    uint32_t ${counterName};`);
    if (operation.outputSignalIds.length > 0) {
      const errorName = allocateName(
        operationErrorFieldName(operation),
        'fault',
      );
      errorFields.set(operation.id, errorName);
      declarations.push(`    bool ${errorName};`);
    }
  }

  if (usesSimTime(xb)) {
    declarations.push('    double sim_time;');
  }
  if (knowsChartStart(xb)) {
    declarations.push('    bool at_chart_start;');
  }

  return {
    declarations: declarations.length === 0
      ? ['    uint8_t reserved;']
      : declarations,
    signalFields,
    fixedValidityFields,
    fixedRealFields,
    slotFields,
    counterFields,
    errorFields,
  };
};

const conversionOperations = (
  state: SemanticState,
): XBSemanticOperation[] => state.xBridges!.executionOrder
  .map((operationId) => state.xBridges!.operations[operationId])
  .filter((operation) => operation.conversion !== null);

const conversionWrappers = (
  state: SemanticState,
): Array<{ operation: XBSemanticOperation; name: string }> => {
  const names = new Set<string>();
  return conversionOperations(state).map((operation) => {
    const preferred = toCIdentifier(operation.id).toUpperCase();
    let operationSuffix = preferred;
    let suffix = 2;
    while (names.has(operationSuffix)) {
      operationSuffix = `${preferred}_${suffix++}`;
    }
    names.add(operationSuffix);
    return {
      operation,
      name: `SM_XB_${stateSuffix(state)}_${operationSuffix}_Convert`,
    };
  });
};

const renderStateType = (state: SemanticState): string => [
  'typedef struct {',
  ...stateLayout(state).declarations,
  `} ${stateType(state)};`,
].join('\n');

const stateMemberEntries = (
  ir: SemanticModel,
): ReadonlyArray<{ state: SemanticState; member: string }> => {
  const names = new Set<string>();
  return orderedXBStates(ir).map((state) => {
    const preferred = stateMember(state);
    let name = preferred;
    let suffix = 2;
    while (names.has(name)) {
      name = `${preferred}_${suffix++}`;
    }
    names.add(name);
    return { state, member: name };
  });
};

const renderXBInstanceMembersRaw = (
  ir: SemanticModel,
): readonly string[] => stateMemberEntries(ir).map(({ state, member }) =>
  `${stateType(state)} ${member};`);

/** The instance members of the diagrams that must know whether the chart has started. */
export const xbStartMembers = (ir: SemanticModel): readonly string[] => stateMemberEntries(ir)
  .filter(({ state }) => knowsChartStart(state.xBridges!)).map(({ member }) => member);

const renderXBHeaderRaw = (ir: SemanticModel): string => {
  const states = orderedXBStates(ir);
  const wrappers = states.flatMap((state) =>
    conversionWrappers(state).map(({ name }) =>
      `SM_XB_NumericResult_t ${name}(double value);`));
  const lifecycle = states.flatMap((state) => [
    `void SM_XB_${stateSuffix(state)}_Init(ADIA_Instance_t *instance);`,
    ...(state.xBridges!.policy.memory === 'reset'
      ? [`void SM_XB_${stateSuffix(state)}_Enter(ADIA_Instance_t *instance);`]
      : []),
    `void SM_XB_${stateSuffix(state)}_Step(ADIA_Instance_t *instance);`,
  ]);
  return lines(
    '#ifndef SM_XBRIDGES_H',
    '#define SM_XBRIDGES_H',
    '',
    '#include <stdbool.h>',
    '#include <stdint.h>',
    '',
    '#ifndef SM_ADIA_INSTANCE_FWD',
    '#define SM_ADIA_INSTANCE_FWD',
    'typedef struct ADIA_Instance ADIA_Instance_t;',
    '#endif',
    '',
    `#define SM_XB_SUPPORTS_FLOAT16 ${STATE_MACHINE_XB_TARGET_CAPABILITIES.supportsFloat16 ? 1 : 0}`,
    `#define SM_XB_SUPPORTS_FLOAT32 ${STATE_MACHINE_XB_TARGET_CAPABILITIES.supportsFloat32 ? 1 : 0}`,
    `#define SM_XB_SUPPORTS_FLOAT64 ${STATE_MACHINE_XB_TARGET_CAPABILITIES.supportsFloat64 ? 1 : 0}`,
    '',
    'typedef enum {',
    '    SM_XB_FAULT_NONE = 0,',
    '    SM_XB_FAULT_OVERFLOW,',
    '    SM_XB_FAULT_NON_FINITE,',
    '    SM_XB_FAULT_UNSUPPORTED_FLOAT',
    '} SM_XB_Fault_t;',
    '',
    'typedef enum {',
    '    SM_XB_ROUND_FLOOR = 0,',
    '    SM_XB_ROUND_CEILING,',
    '    SM_XB_ROUND_ZERO,',
    '    SM_XB_ROUND_NEAREST,',
    '    SM_XB_ROUND_AWAY,',
    '    SM_XB_ROUND_CONVERGENT',
    '} SM_XB_Rounding_t;',
    '',
    'typedef enum {',
    '    SM_XB_OVERFLOW_SATURATE = 0,',
    '    SM_XB_OVERFLOW_WRAP,',
    '    SM_XB_OVERFLOW_ERROR',
    '} SM_XB_Overflow_t;',
    '',
    'typedef struct {',
    '    double real_value;',
    '    int64_t stored_integer;',
    '    double quantization_error;',
    '    SM_XB_Fault_t fault;',
    '    bool has_stored_integer;',
    '} SM_XB_NumericResult_t;',
    '',
    ...states.flatMap((state) => [
      `#define SM_XB_${stateSuffix(state)}_SUBSTEPS_PER_TICK ${state.xBridges!.solver.substepsPerTick}U`,
      renderStateType(state),
      '',
    ]),
    'SM_XB_NumericResult_t SM_XB_ConvertFixed(',
    '    double value,',
    '    bool is_signed,',
    '    uint8_t word_length,',
    '    int16_t fraction_length,',
    '    SM_XB_Rounding_t rounding,',
    '    SM_XB_Overflow_t overflow);',
    'bool SM_XB_Truth(double value);',
    'SM_XB_NumericResult_t SM_XB_ConvertBoolean(double value);',
    'SM_XB_NumericResult_t SM_XB_ConvertFloat16(double value);',
    'SM_XB_NumericResult_t SM_XB_ConvertFloat32(double value);',
    'SM_XB_NumericResult_t SM_XB_ConvertFloat64(double value);',
    wrappers.length > 0 ? '' : false,
    ...wrappers,
    lifecycle.length > 0 ? '' : false,
    ...lifecycle,
    '',
    '#endif /* SM_XBRIDGES_H */',
  );
};

const roundingEnum = (
  rounding: NonNullable<XBSemanticOperation['conversion']>['rounding'],
): string => {
  switch (rounding) {
    case 'floor': return 'SM_XB_ROUND_FLOOR';
    case 'ceiling': return 'SM_XB_ROUND_CEILING';
    case 'zero': return 'SM_XB_ROUND_ZERO';
    case 'nearest': return 'SM_XB_ROUND_NEAREST';
    case 'round': return 'SM_XB_ROUND_AWAY';
    case 'convergent': return 'SM_XB_ROUND_CONVERGENT';
  }
};

const overflowEnum = (
  overflow: NonNullable<XBSemanticOperation['conversion']>['overflow'],
): string => {
  switch (overflow) {
    case 'saturate': return 'SM_XB_OVERFLOW_SATURATE';
    case 'wrap': return 'SM_XB_OVERFLOW_WRAP';
    case 'error': return 'SM_XB_OVERFLOW_ERROR';
  }
};

const renderFixedCall = (
  type: XBFixedType,
  operation: XBSemanticOperation,
): string => {
  const conversion = operation.conversion!;
  return [
    'SM_XB_ConvertFixed(',
    'value, ',
    `${type.signed ? 'true' : 'false'}, `,
    `${type.wordLength}U, `,
    `${type.fractionLength}, `,
    `${roundingEnum(conversion.rounding)}, `,
    `${overflowEnum(conversion.overflow)})`,
  ].join('');
};

const renderConversionCall = (operation: XBSemanticOperation): string => {
  const destination = operation.conversion!.destinationType;
  if (destination.kind === 'fixed') {
    return renderFixedCall(destination, operation);
  }
  if (destination.kind === 'boolean') return 'SM_XB_ConvertBoolean(value)';
  const precision = destination.kind === 'float'
    ? destination.precision
    : destination.kind;
  if (precision === 'float16') return 'SM_XB_ConvertFloat16(value)';
  if (precision === 'float32') return 'SM_XB_ConvertFloat32(value)';
  return 'SM_XB_ConvertFloat64(value)';
};

const renderWrapper = (
  name: string,
  operation: XBSemanticOperation,
): string => [
  `SM_XB_NumericResult_t ${name}(double value)`,
  '{',
  `    return ${renderConversionCall(operation)};`,
  '}',
].join('\n');

type OperationEmitter = (
  state: SemanticState,
  operation: XBSemanticOperation,
  operationIndex: number,
  layout: XBStateLayout,
  member: string,
) => readonly string[];

const oneElementScalar = (value: unknown): number | boolean | undefined => {
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  let element: unknown;
  if (Array.isArray(value)) {
    if (value.length !== 1) return undefined;
    element = value[0];
  } else if (typeof value === 'string') {
    const match = /^\s*\[([^\]]*)\]\s*$/.exec(value);
    const tokens = (match ? match[1] : value).split(/[\s,]+/).filter((token) => token !== '');
    if (tokens.length !== 1) return undefined;
    element = tokens[0];
  } else return undefined;
  if (typeof element === 'number' || typeof element === 'boolean') return element;
  if (typeof element === 'string' && element.trim() !== '' && Number.isFinite(Number(element))) return Number(element);
  return undefined;
};

const scalarParameter = (
  operation: XBSemanticOperation,
  names: readonly string[],
  fallback: number | boolean,
): number | boolean => {
  for (const name of names) {
    const value = operation.parameters[name];
    const scalar = oneElementScalar(value);
    if (scalar !== undefined) return scalar;
  }
  return fallback;
};

export const extractMatrixParameter = (
  operation: XBSemanticOperation,
  name: string,
  targetRows: number,
  targetCols: number,
  fallback = 0,
): number[][] => {
  const value = operation.parameters[name];
  const result: number[][] = Array.from({ length: targetRows }, () =>
    Array.from({ length: targetCols }, () => fallback));

  if (typeof value === 'number') {
    for (let r = 0; r < targetRows; r++) {
      for (let c = 0; c < targetCols; c++) {
        if (r === c || (targetRows === 1 && targetCols === 1)) {
          result[r][c] = value;
        }
      }
    }
    return result;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return result;
    if (Array.isArray(value[0])) {
      const d2 = value as number[][];
      for (let r = 0; r < targetRows; r++) {
        for (let c = 0; c < targetCols; c++) {
          if (d2[r] !== undefined && typeof d2[r][c] === 'number') {
            result[r][c] = d2[r][c];
          }
        }
      }
      return result;
    }
    const d1 = value as number[];
    if (targetRows === 1) {
      for (let c = 0; c < targetCols; c++) {
        if (typeof d1[c] === 'number') result[0][c] = d1[c];
      }
    } else if (targetCols === 1) {
      for (let r = 0; r < targetRows; r++) {
        if (typeof d1[r] === 'number') result[r][0] = d1[r];
      }
    } else {
      for (let r = 0; r < targetRows; r++) {
        for (let c = 0; c < targetCols; c++) {
          const idx = r * targetCols + c;
          if (typeof d1[idx] === 'number') result[r][c] = d1[idx];
        }
      }
    }
    return result;
  }

  return result;
};

const matrixParameterValue = (
  operation: XBSemanticOperation,
  name: string,
  row: number,
  column: number,
  fallback: number,
): number => {
  const extracted = extractMatrixParameter(operation, name, Math.max(1, row + 1), Math.max(1, column + 1), fallback);
  return extracted[row]?.[column] ?? fallback;
};

const formatC2DArray = (
  operation: XBSemanticOperation,
  paramName: string,
  rows: number,
  cols: number,
  fallback = 0,
): string => {
  const rowStrs: string[] = [];
  for (let r = 0; r < rows; r++) {
    const colStrs: string[] = [];
    for (let c = 0; c < cols; c++) {
      colStrs.push(cNumber(matrixParameterValue(operation, paramName, r, c, fallback)));
    }
    rowStrs.push(`{ ${colStrs.join(', ')} }`);
  }
  return `{ ${rowStrs.join(', ')} }`;
};

// ---------------------------------------------------------------------------------------------------------------------
// float32 compute profile (XBV-434 / ledger D20, D23, D26)
//
// When the output of a block is float32 every operation of that block runs in C `float`, so each operation rounds to
// float32 exactly like Simulink `single` / Embedded Coder. The emitters build their text in double style; while one
// block is rendered in this mode (`f32Mode`) the reads, literals, writes and libm names switch to float, and the lines
// the block returns are rewritten once by `f32Lines` (double -> float, `1.0` -> `1.0f`, `sin(` -> `sinf(`).
// Inputs of another type are converted with (float) when read. Float64 output is not touched (byte-identical C).
// The generated C requires FLT_EVAL_METHOD == 0 and no FP contraction (guard emitted by `float32Guard`).
//
// EXACT OPERATION GROUPING (what the interpreter must match). f(x) is "round to float32"; every C operator below is
// one float operation; operands are float32 values; constants are rounded once from the parameter (D26 rule 6).
// All of it is the plain C operator order of the emitted text (left to right, no contraction, FLT_EVAL_METHOD == 0).
//   Sum / SUM_JUNCTION / VectorAdd   y = f(f(f(a + b) + c) + d)         left to right in port order; a '-' port adds (-x), exact
//   PRODUCT / VectorMul              y = f(f(f(a * b) * c) * d)         divide: y = f(f(f(a / b) / c) / d); one divide input: f(1 / a)
//   SumElements                      s = 0; s = f(s + x[i]) for i = 0..n-1 in index order; y = s
//   Mean                             s = 0; s = f(s + x[i]) in index order; y = f(s / n)     (matrix input: per column, rows in index order)
//   MatrixMul                        t = 0; t = f(t + f(a[r][k] * b[k][c])) for k = 0..n-1
//   MatrixSolve                      factor = f(a[r][p] / a[p][p]); a[r][c] = f(a[r][c] - f(factor * a[p][c])) (c ascending, b likewise);
//                                    back substitution v = b[r]; v = f(v - f(a[r][k] * x[k])) for k ascending; x[r] = f(v / a[r][r]);
//                                    row swap on |pivot| comparisons, pivot test fabsf(p) <= 1e-12f, all in float
//   Max                              comparisons only, no arithmetic
//   INTEGRATOR_DISCRETE forward      y = f(y + f(dt * u))        (backward Euler: the same with the input of this tick)
//   INTEGRATOR_DISCRETE trapezoidal  y = f(y + f(h * f(u + u_prev)))   with h = f(0.5 * dt) one constant (rule 6): y + h * (u + u_prev)
//   LOW_PASS_FILTER                  a = f(dt / (tau + dt)) one constant (tau = 1 / (2 pi fc), double); om = f(1 - a) is one float operation
//                                    y = f(f(om * y_prev) + f(a * u))    C text: (1.0f - a) * y_prev + a * u
//   HIGH_PASS_FILTER                 a = f(tau / (tau + dt)) one constant;  y = f(a * f(f(y_prev + u) - u_prev))
//   MOVING_AVERAGE                   buffer[idx] = u; s = 0; s = f(s + buffer[i]) for i = 0..N-1 (window re-summed in index order); y = f(s / N)
//   STATE_SPACE / DISCRETE_TRANSFER  x'[r]: s = 0; s = f(s + f(A[r][c] * x[c])) c ascending, then s = f(s + f(B[r][c] * u[c])) c ascending;
//                                    y[r] = f(...f(f(C[r][0]*x0) + f(C[r][1]*x1)) ... + f(D[r][0]*u0) ...) left to right from the first term
//                                    (no leading + 0); coefficients are constants rounded once (the TF -> state space conversion is double)
//   PID_CONTROLLER (forward Euler)   e = f(r - y); ed = f(f(gamma*r) - y); p = f(kp * f(f(beta*r) - y)); d_out = f(f(kd*n) * f(ed - d));
//                                    i' = f(i_out + f(f(ki*e) * dt)); d' = f(d + f(f(n * f(ed - d)) * dt)); u = f(f(p + i_out) + d_out);
//                                    out = fmaxf(min, fminf(max, u)); the backward / tustin denominators (1 + n*dt), (2 + n*dt), (2 - n*dt)
//                                    are one rounded constant each (derived constants); the divisions and products around them run left to right
//   PID_BASIC                        u = f(f(f(kp*e) + i) + derivative); forward: i = f(i + f(f(ki*e_prev) * dt)), derivative = f(f(kd*n) * f(e - d)),
//                                    d = f(d + f(f(n * f(e - d)) * dt)); the other methods as written in renderPIDComputation
//   RATE_LIMITER                     inc = f(rising * dt), dec = f(falling * dt); y = f(prev + inc) / f(prev + dec); the tests use f(u - prev)
//   KALMAN_FILTER                    every inner product t = 0; t = f(t + f(a[r][k] * b[k][c])) in index order; innovation = f(y - t);
//                                    S = f(t + R); S^-1 by Gauss-Jordan (xbStaticMatrix): aug[i][c] = f(aug[i][c] / pivot), then
//                                    aug[r][c] = f(aug[r][c] - f(factor * aug[i][c])); K = t; x_hat = f(x_prev + t); ikc = f(f(1 or 0) - t);
//                                    P_hat = t; x_next = f(f(ax) + f(bu)); P_next = f(t + Q)
//   CLARKE / INVERSE_CLARKE / PARK   sqrt(2/3) and sqrt(3) are each one rounded constant (double sqrt, rounded once), then left to right as written:
//                                    power invariant: alpha = f(c23 * f(f(ia - f(0.5*ib)) - f(0.5*ic))); beta = f(f(f(c23 * c3) * f(ib - ic)) / 2);
//                                    otherwise alpha = ia, beta = f(f(ia + f(2*ib)) / c3); inverse Clarke: f(f(-0.5*alpha) + f(f(c3*beta) / 2)) and
//                                    f(f(-0.5*alpha) - f(f(c3*beta) / 2)); Park: f(f(a*cosf(t)) + f(b*sinf(t))), f(f(-a*sinf(t)) + f(b*cosf(t)));
//                                    inverse Park: f(f(d*cosf(t)) - f(q*sinf(t))), f(f(d*sinf(t)) + f(q*cosf(t)))
//   libm blocks                      the float function of the same name (sinf cosf tanf asinf acosf atanf sinhf coshf tanhf asinhf acoshf atanhf
//                                    powf sqrtf), argument and result float32; reciprocal blocks f(1 / f(fn(x))); ACOT-like blocks f(fn(f(1 / x)))
//   Not changed (single operation or none: one rounding at the write is the per-operation rounding): Gain, Abs, Negate, VectorSub, VectorDiv, Saturation,
//   Deadzone, Switch, Relay, Constant, ..., and every block whose output is not float32. A block (other than STATE_SPACE / DTF) that holds a float64 state slot keeps double arithmetic.
// WaveformGen, WHITE_NOISE, BAND_LIMITED_NOISE stay double; DATA_TYPE_CONVERSION / NUMERIC_REPRESENTATION keep their conversion helpers.
// ---------------------------------------------------------------------------------------------------------------------
let f32Mode = false;
let f32Depth = 0;
/** Placeholder for a `double` that must survive the double -> float rewrite of `f32Lines`. */
const F32_KEEP_DOUBLE = '__XB_KEEP_DOUBLE__';
/** A `double` that stays double even in float32 mode (fixed-point reads, float64 destinations). */
const keepDouble = (): string => (f32Mode ? F32_KEEP_DOUBLE : 'double');
/** Prefix of a <math.h> style call whose argument stays `double` in float32 mode, so it keeps the `double` name. */
const F32_KEEP_CALL = '__XB_KEEP_CALL__';
const keepDoubleCall = (name: string): string => (f32Mode ? `${F32_KEEP_CALL}${name}` : name);

const floatPrecisionOf = (type: XBNumericType): 'float16' | 'float32' | 'float64' | null => {
  if (type.kind === 'float') return type.precision;
  return type.kind === 'float16' || type.kind === 'float32' || type.kind === 'float64' ? type.kind : null;
};

/**
 * The blocks of docs/xbridges-verification/float32-inventory.md whose result changes when float32 rounds after every operation:
 * the 19 multi-operation blocks and the libm blocks (PID_BASIC shares the PID emitter). Every other block has at most one
 * operation on the path to the write (one rounding at the write is the per-operation rounding) or none, and keeps its text.
 * WaveformGen, WHITE_NOISE and BAND_LIMITED_NOISE stay double on purpose (stimulus / noise, inventory notes).
 */
const FLOAT32_COMPUTE_TYPES: ReadonlySet<string> = new Set([
  'DISCRETE_TRANSFER_FUNCTION', 'HIGH_PASS_FILTER', 'INTEGRATOR_DISCRETE', 'KALMAN_FILTER', 'LOW_PASS_FILTER', 'MatrixMul',
  'MatrixSolve', 'Max', 'Mean', 'MOVING_AVERAGE', 'PID_CONTROLLER', 'PID_BASIC', 'PRODUCT', 'RATE_LIMITER', 'STATE_SPACE',
  'Sum', 'SUM_JUNCTION', 'SumElements', 'VectorAdd', 'VectorMul',
  'ACOS', 'ACOSEC', 'ACOSECH', 'ACOSH', 'ACOT', 'ACOTH', 'ASEC', 'ASECH', 'ASIN', 'ASINH', 'ATAN', 'ATANH', 'CLARKE_TRANSFORM',
  'COS', 'COSEC', 'COSECH', 'COSH', 'COT', 'COTH', 'INVERSE_CLARKE', 'INVERSE_PARK', 'PARK_TRANSFORM', 'SEC', 'SECH', 'SIN',
  'SINH', 'TAN', 'TANH', 'VectorPow',
]);

/**
 * Compute type of a block: float32 when it is an inventory block and its first output signal is float32 (D26 rule 1).
 * A block that holds a float64 state slot keeps double arithmetic (the float64 state is its accumulator), except STATE_SPACE / DTF.
 */
const computesInFloat32 = (state: SemanticState, operation: XBSemanticOperation | undefined): boolean => {
  if (operation === undefined || !FLOAT32_COMPUTE_TYPES.has(operation.type)) return false;
  // STATE_SPACE / DISCRETE_TRANSFER_FUNCTION declare their (hidden) state in the output's float type (D26 rules 1 and 2), so they have no exception.
  if (operation.type !== 'STATE_SPACE' && operation.type !== 'DISCRETE_TRANSFER_FUNCTION'
    && (operation.state?.slots ?? []).some((slot) => floatPrecisionOf(slot.numericType) === 'float64')) return false;
  const outputId = operation.outputSignalIds[0];
  const output = outputId === undefined ? undefined : state.xBridges?.signals[outputId];
  return output !== undefined && floatPrecisionOf(output.numericType) === 'float32';
};

const F32_LIBM = [
  'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh', 'asin', 'acos', 'atan', 'sin', 'cos', 'tan',
  'exp', 'log', 'sqrt', 'pow', 'fabs', 'fmax', 'fmin', 'floor', 'ceil', 'trunc', 'fmod',
];
const F32_LIBM_PATTERN = new RegExp(`(?<![\\w.>])(${F32_LIBM.join('|')})\\s*\\(`, 'g');
const F32_LITERAL_PATTERN = /(?<![\w.])(\d+\.\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+)(?![\w.])/g;

/** Rewrites the lines of one float32 block: double -> float, literals get `f`, libm names get `f`. */
const f32Lines = (lines: readonly string[]): string[] => lines.map((line) => line
  .replace(/\bdouble\b/g, 'float')
  .replace(new RegExp(F32_KEEP_DOUBLE, 'g'), 'double')
  .replace(F32_LIBM_PATTERN, (_match, name: string) => `${name}f(`)
  .replace(/\bSM_(isfinite|isnan|isinf|signbit)\(/g, 'SM_F32_$1(')
  .replace(new RegExp(F32_KEEP_CALL, 'g'), '')
  .replace(F32_LITERAL_PATTERN, '$1f'));

/**
 * Renders one block in its compute type. `render` returns the C lines of the block; in float32 mode they are rewritten.
 * Re-entrant: only the outermost call rewrites.
 */
const withCompute = (
  state: SemanticState,
  operation: XBSemanticOperation | undefined,
  render: () => string[],
): string[] => {
  if (f32Depth > 0) return render();
  const wanted = computesInFloat32(state, operation);
  if (!wanted) return render();
  f32Mode = true;
  f32Depth += 1;
  try {
    return f32Lines(render());
  } finally {
    f32Depth -= 1;
    f32Mode = false;
  }
};

/** A constant derived from block parameters (alpha, sqrt(3), dt/2 ...): computed in double, rounded once in float32 mode (D26 rule 6). */
const derivedConstant = (value: number, legacyText: string): string =>
  (f32Mode && Number.isFinite(value) && Number.isFinite(Math.fround(value)) ? `(${cNumber(value)})` : legacyText);

/**
 * RATE_LIMITER `rate * dt` (D26 rule 6): in float32 one derived constant, computed in double from the parameters and rounded once
 * (the interpreter does the same); a float64 block keeps the product of the two literals. With an inherited sample time the
 * first tick has no elapsed time, so the step is 0.0 until the simulation time advances (D12).
 */
const rateStepExpression = (
  operation: XBSemanticOperation,
  member: string,
  rate: number,
  rateText: string,
  dtText: string,
  dtNumber: number,
): string => {
  const legacy = `(${rateText}) * (${dtText})`;
  const constant = derivedConstant(rate * dtNumber, legacy);
  if (constant === legacy) return legacy;
  return operation.parameters.sampleTimeInherited === true
    ? `((instance->${member}.at_chart_start && (instance->${member}.sim_time == 0)) ? 0.0 : ${constant})`
    : constant;
};

const cNumber = (value: number | boolean): string => {
  if (f32Mode) {
    if (typeof value === 'boolean') return value ? '1.0f' : '0.0f';
    if (!Number.isFinite(value)) {
      throw new Error(`X-Bridges C generation requires a finite scalar value; received ${value}`);
    }
    const single = Math.fround(value);
    if (!Number.isFinite(single)) return single > 0 ? 'INFINITY' : '-INFINITY';
    if (Object.is(single, -0)) return '-0.0f';
    const text = `${single}`;
    if (/[eE]/.test(text)) return `${text}f`;
    return Number.isInteger(single) ? `${text}.0f` : `${text}f`;
  }
  if (typeof value === 'boolean') return value ? '1.0' : '0.0';
  if (!Number.isFinite(value)) {
    throw new Error(`X-Bridges C generation requires a finite scalar value; received ${value}`);
  }
  if (Object.is(value, -0)) return '-0.0';
  const literal = `${value}`;
  if (/[eE]/.test(literal)) return literal;
  return Number.isInteger(value) ? `${literal}.0` : literal;
};

const requireScalarSignal = (
  state: SemanticState,
  signalId: string,
): XBSemanticSignal => {
  const signal = state.xBridges!.signals[signalId];
  if (signal === undefined) {
    throw new Error(`X-Bridges signal '${signalId}' is absent from semantic IR`);
  }
  if (signal.shape.kind !== 'scalar') {
    throw new Error(
      `X-Bridges Task 8 emitter requires scalar signal '${signalId}'`,
    );
  }
  return signal;
};

const requireSignal = (
  state: SemanticState,
  signalId: string,
): XBSemanticSignal => {
  const signal = state.xBridges!.signals[signalId];
  if (signal === undefined) {
    throw new Error(`X-Bridges signal '${signalId}' is absent from semantic IR`);
  }
  return signal;
};

/** Reads a stored non-fixed, non-boolean value as the compute type: (double)(x), or in float32 mode x / (float)(x). */
const nativeRead = (expression: string, type: XBNumericType): string => {
  if (!f32Mode) return `(double)(${expression})`;
  const precision = floatPrecisionOf(type);
  return precision === 'float32' || precision === 'float16' ? `(${expression})` : `((float)(${expression}))`;
};

const signalElementStorageExpression = (
  state: SemanticState,
  signalId: string,
  layout: XBStateLayout,
  member: string,
  index: string,
): { signal: XBSemanticSignal; expression: string } => {
  const requested = requireSignal(state, signalId);
  const sourceId = requested.sourceSignalId ?? requested.id;
  const source = requireSignal(state, sourceId);

  const targetId = layout.signalFields.has(sourceId) ? sourceId : (layout.signalFields.has(requested.id) ? requested.id : sourceId);
  const targetSignal = layout.signalFields.has(sourceId) ? source : (layout.signalFields.has(requested.id) ? requested : source);

  const field = layout.signalFields.get(targetId);
  if (field === undefined) {
    throw new Error(`X-Bridges signal '${targetId}' lacks generated storage`);
  }
  let expr = `instance->${member}.${field}`;
  if (targetSignal.shape.kind === 'vector') {
    expr = `instance->${member}.${field}[${index}]`;
  } else if (targetSignal.shape.kind === 'matrix') {
    expr = `instance->${member}.${field}[(${index}) / ${targetSignal.shape.columns}U][(${index}) % ${targetSignal.shape.columns}U]`;
  }
  return {
    signal: targetSignal,
    expression: expr,
  };
};

const signalElementRealExpression = (
  state: SemanticState,
  signalId: string,
  layout: XBStateLayout,
  member: string,
  index: string,
): string => {
  const storage = signalElementStorageExpression(state, signalId, layout, member, index);
  if (storage.signal.numericType.kind === 'fixed') {
    const validity = layout.fixedValidityFields.get(storage.signal.id);
    const real = layout.fixedRealFields.get(storage.signal.id);
    if (validity === undefined || real === undefined) {
      throw new Error(`X-Bridges fixed signal '${storage.signal.id}' lacks sidecar storage`);
    }
    const shape = storage.signal.shape;
    const valExpr = shape.kind === 'matrix'
      ? `instance->${member}.${validity}[(${index}) / ${shape.columns}U][(${index}) % ${shape.columns}U]`
      : shape.kind === 'vector' ? `instance->${member}.${validity}[${index}]` : `instance->${member}.${validity}`;
    const realExpr = shape.kind === 'matrix'
      ? `instance->${member}.${real}[(${index}) / ${shape.columns}U][(${index}) % ${shape.columns}U]`
      : shape.kind === 'vector' ? `instance->${member}.${real}[${index}]` : `instance->${member}.${real}`;
    const fixedRead = `(${valExpr} ? ldexp((${keepDouble()})(${storage.expression}), ${-storage.signal.numericType.fractionLength}) : ${realExpr})`;
    return f32Mode ? `((float)${fixedRead})` : fixedRead;
  }
  if (storage.signal.numericType.kind === 'boolean') return `((${storage.expression}) ? 1.0 : 0.0)`;
  return nativeRead(storage.expression, storage.signal.numericType);
};

const renderSignalElementWrite = (
  state: SemanticState,
  operation: XBSemanticOperation,
  operationIndex: number,
  outputIndex: number,
  signalId: string,
  index: string,
  expression: string,
  layout: XBStateLayout,
  member: string,
): readonly string[] => {
  const signal = requireSignal(state, signalId);
  const destination = signalElementStorageExpression(state, signalId, layout, member, index).expression;
  const resultName = `xb_result_${operationIndex}_${outputIndex}_${toCIdentifier(signalId)}_${toCIdentifier(index)}`;
  const valueName = index === '0U'
    ? `xb_value_${operationIndex}_${outputIndex}`
    : `xb_value_${operationIndex}_${outputIndex}_${toCIdentifier(signalId)}_${toCIdentifier(index)}`;
  // Mapped state-machine inputs keep the documented safe-zero fallback (docs/XBRIDGES_EMBEDDED_CODEGEN.md); every block output -
  // VectorDiv by zero under every fault policy included, XBV-160 - publishes the IEEE non-finite values and raises the numeric fault (D11).
  const boundaryInput = operation.id.startsWith('mapping_in_');
  const errorField = layout.errorFields.get(operation.id);
  const faultLines = [
    ...(errorField === undefined ? [] : [`            instance->${member}.${errorField} = true;`]),
    ...(state.xBridges!.policy.numericFault === 'escalate'
      ? ['            instance->error_status = SM_ERR_XBRIDGES_NUMERIC;']
      : []),
  ];
  if (signal.numericType.kind === 'boolean') return [
    `        const bool ${valueName} = (${expression});`,
    `        ${destination} = ${valueName};`,
  ];
  const precision = signal.numericType.kind === 'float' ? signal.numericType.precision : signal.numericType.kind;
  if (precision === 'float32' && f32Mode) return [
    // float32 compute: the value is already a float, no double round trip; the non-finite fault check is kept.
    `        const float ${valueName} = (float)(${expression});`,
    `        if (!SM_isfinite(${valueName})) {`, `            ${destination} = ${boundaryInput ? '0.0F' : valueName};`,
    ...faultLines, '        } else {', `            ${destination} = ${valueName};`, '        }',
  ];
  if (precision === 'float32') return [
    `        const double ${valueName} = (double)(${expression});`,
    `        if (!SM_isfinite(${valueName})) {`, `            ${destination} = ${boundaryInput ? '0.0F' : `(float)${valueName}`};`,
    ...faultLines, `        } else if (fabs(${valueName}) > (double)FLT_MAX) {`,
    `            ${destination} = ${boundaryInput ? '0.0F' : `((${valueName} < 0.0) ? -INFINITY : INFINITY)`};`, ...faultLines,
    '        } else {', `            ${destination} = (float)${valueName};`, '        }',
  ];
  if (precision === 'float64') return [
    `        const ${keepDouble()} ${valueName} = (${keepDouble()})(${expression});`,
    `        if (!${keepDoubleCall('SM_isfinite')}(${valueName})) {`, `            ${destination} = ${boundaryInput ? '0.0' : valueName};`, ...faultLines,
    `        } else {`, `            ${destination} = ${valueName};`, '        }',
  ];
  if (signal.numericType.kind === 'fixed') {
    const validity = layout.fixedValidityFields.get(signal.id);
    const real = layout.fixedRealFields.get(signal.id);
    if (validity === undefined || real === undefined) throw new Error(`X-Bridges fixed signal '${signal.id}' lacks sidecar storage`);
    const shape = signal.shape;
    const valTarget = shape.kind === 'matrix'
      ? `instance->${member}.${validity}[(${index}) / ${shape.columns}U][(${index}) % ${shape.columns}U]`
      : shape.kind === 'vector' ? `instance->${member}.${validity}[${index}]` : `instance->${member}.${validity}`;
    const realTarget = shape.kind === 'matrix'
      ? `instance->${member}.${real}[(${index}) / ${shape.columns}U][(${index}) % ${shape.columns}U]`
      : shape.kind === 'vector' ? `instance->${member}.${real}[${index}]` : `instance->${member}.${real}`;
    return [
      `        const SM_XB_NumericResult_t ${resultName} = ${defaultConversionCall(expression, signal.numericType, operation)};`,
      `        if (${resultName}.fault != SM_XB_FAULT_NONE) {`,
      `            ${destination} = (${numericCType(signal.numericType)})0;`,
      `            ${valTarget} = false;`,
      `            ${realTarget} = 0.0;`,
      ...faultLines,
      '        } else {',
      `            ${destination} = (${numericCType(signal.numericType)})${resultName}.stored_integer;`,
      `            ${valTarget} = ${resultName}.has_stored_integer;`,
      `            ${realTarget} = ${resultName}.real_value;`,
      '        }',
    ];
  }
  return [];
};

const signalStorageExpression = (
  state: SemanticState,
  signalId: string,
  layout: XBStateLayout,
  member: string,
): { signal: XBSemanticSignal; expression: string } => {
  const requested = requireScalarSignal(state, signalId);
  const sourceId = requested.sourceSignalId ?? requested.id;
  const source = requireScalarSignal(state, sourceId);
  const field = layout.signalFields.get(sourceId);
  if (field === undefined) {
    throw new Error(`X-Bridges signal '${sourceId}' lacks generated storage`);
  }
  return {
    signal: source,
    expression: `instance->${member}.${field}`,
  };
};

const fixedSignalSidecarExpressions = (
  signal: XBSemanticSignal,
  layout: XBStateLayout,
  member: string,
): { validity: string; real: string } => {
  const validityField = layout.fixedValidityFields.get(signal.id);
  const realField = layout.fixedRealFields.get(signal.id);
  if (validityField === undefined || realField === undefined) {
    throw new Error(`X-Bridges fixed signal '${signal.id}' lacks sidecar storage`);
  }
  return {
    validity: `instance->${member}.${validityField}`,
    real: `instance->${member}.${realField}`,
  };
};

const signalRealExpression = (
  state: SemanticState,
  signalId: string,
  layout: XBStateLayout,
  member: string,
): string => {
  const storage = signalStorageExpression(state, signalId, layout, member);
  if (storage.signal.numericType.kind === 'fixed') {
    const sidecars = fixedSignalSidecarExpressions(
      storage.signal,
      layout,
      member,
    );
    const fixedRead = `((${sidecars.validity}) ? ldexp((${keepDouble()})(${storage.expression}), ${-storage.signal.numericType.fractionLength}) : (${sidecars.real}))`;
    return f32Mode ? `((float)${fixedRead})` : fixedRead;
  }
  if (storage.signal.numericType.kind === 'boolean') {
    return `((${storage.expression}) ? 1.0 : 0.0)`;
  }
  return nativeRead(storage.expression, storage.signal.numericType);
};

const defaultConversionCall = (
  rawExpression: string,
  type: XBNumericType,
  operation: XBSemanticOperation | null = null,
): string => {
  // the conversion helpers take a double: in float32 mode the float value is widened explicitly
  const expression = f32Mode ? `((${F32_KEEP_DOUBLE})(${rawExpression}))` : rawExpression;
  if (type.kind === 'fixed') {
    return [
      'SM_XB_ConvertFixed(',
      `${expression}, `,
      `${type.signed ? 'true' : 'false'}, `,
      `${type.wordLength}U, `,
      `${type.fractionLength}, `,
      'SM_XB_ROUND_FLOOR, ',
      operation?.parameters.overflow === 'error'
        ? 'SM_XB_OVERFLOW_ERROR)'
        : 'SM_XB_OVERFLOW_SATURATE)',
    ].join('');
  }
  if (type.kind === 'boolean') return `SM_XB_ConvertBoolean(${expression})`;
  const precision = type.kind === 'float' ? type.precision : type.kind;
  if (precision === 'float16') return `SM_XB_ConvertFloat16(${expression})`;
  if (precision === 'float32') return `SM_XB_ConvertFloat32(${expression})`;
  return `SM_XB_ConvertFloat64(${expression})`;
};

const convertedStorageMember = (type: XBNumericType): string =>
  type.kind === 'fixed' || type.kind === 'boolean'
    ? 'stored_integer'
    : 'real_value';

const renderSignalWrite = (
  state: SemanticState,
  operation: XBSemanticOperation,
  operationIndex: number,
  outputIndex: number,
  signalId: string,
  expression: string,
  layout: XBStateLayout,
  member: string,
): readonly string[] => {
  const signal = requireScalarSignal(state, signalId);
  const field = layout.signalFields.get(signal.id);
  if (field === undefined) {
    throw new Error(`X-Bridges signal '${signal.id}' lacks generated storage`);
  }
  const resultName = `xb_result_${operationIndex}_${outputIndex}_${toCIdentifier(signalId)}`;
  const valueName = `xb_value_${operationIndex}_${outputIndex}_${toCIdentifier(signalId)}`;
  // Mapped state-machine inputs keep the documented safe-zero fallback (docs/XBRIDGES_EMBEDDED_CODEGEN.md); every block output -
  // VectorDiv by zero under every fault policy included, XBV-160 - publishes the IEEE non-finite values and raises the numeric fault (D11).
  const boundaryInput = operation.id.startsWith('mapping_in_');
  const errorField = layout.errorFields.get(operation.id);
  const faultLines = [
    ...(errorField === undefined ? [] : [`        instance->${member}.${errorField} = true;`]),
    ...(state.xBridges!.policy.numericFault === 'escalate'
      ? ['        instance->error_status = SM_ERR_XBRIDGES_NUMERIC;']
      : []),
  ];
  if (signal.numericType.kind === 'boolean') {
    const booleanValueName = `xb_value_${operationIndex}_${outputIndex}`;
    return [
      `    const bool ${booleanValueName} = (${expression});`,
      `    instance->${member}.${field} = ${booleanValueName};`,
    ];
  }
  const precision = signal.numericType.kind === 'float'
    ? signal.numericType.precision
    : signal.numericType.kind;
  if (precision === 'float32' && f32Mode) {
    return [
      // float32 compute: the value is already a float, no double round trip; the non-finite fault check is kept.
      `    const float ${valueName} = (float)(${expression});`,
      `    if (!SM_isfinite(${valueName})) {`,
      `        instance->${member}.${field} = ${boundaryInput ? '0.0F' : valueName};`,
      ...faultLines,
      '    } else {',
      `        instance->${member}.${field} = ${valueName};`,
      '    }',
    ];
  }
  if (precision === 'float32') {
    return [
      `    const double ${valueName} = (double)(${expression});`,
      `    if (!SM_isfinite(${valueName})) {`,
      `        instance->${member}.${field} = ${boundaryInput ? '0.0F' : `(float)${valueName}`};`,
      ...faultLines,
      `    } else if (fabs(${valueName}) > (double)FLT_MAX) {`,
      `        instance->${member}.${field} = ${boundaryInput ? '0.0F' : `((${valueName} < 0.0) ? -INFINITY : INFINITY)`};`,
      ...faultLines,
      '    } else {',
      `        instance->${member}.${field} = (float)${valueName};`,
      '    }',
    ];
  }
  if (precision === 'float64') {
    return [
      `    const ${keepDouble()} ${valueName} = (${keepDouble()})(${expression});`,
      `    if (!${keepDoubleCall('SM_isfinite')}(${valueName})) {`,
      `        instance->${member}.${field} = ${boundaryInput ? '0.0' : valueName};`,
      ...faultLines,
      `    } else {`, `        instance->${member}.${field} = ${valueName};`, '    }',
    ];
  }
  if (signal.numericType.kind === 'fixed') {
    const sidecars = fixedSignalSidecarExpressions(signal, layout, member);
    return [
      `    const SM_XB_NumericResult_t ${resultName} = ${defaultConversionCall(expression, signal.numericType, operation)};`,
      `    if (${resultName}.fault != SM_XB_FAULT_NONE) {`,
      `        instance->${member}.${field} = (${numericCType(signal.numericType)})0;`,
      `        ${sidecars.validity} = false;`,
      `        ${sidecars.real} = 0.0;`,
      ...faultLines,
      '    } else {',
      `        instance->${member}.${field} = (${numericCType(signal.numericType)})${resultName}.stored_integer;`,
      `        ${sidecars.validity} = ${resultName}.has_stored_integer;`,
      `        ${sidecars.real} = ${resultName}.real_value;`,
      '    }',
    ];
  }
  return [
    `    const SM_XB_NumericResult_t ${resultName} = ${defaultConversionCall(expression, signal.numericType)};`,
    `    instance->${member}.${field} = (${numericCType(signal.numericType)})${resultName}.${convertedStorageMember(signal.numericType)};`,
    ...(state.xBridges!.policy.numericFault === 'escalate'
      ? [
          `    if (${resultName}.fault != SM_XB_FAULT_NONE) {`,
          '        instance->error_status = SM_ERR_XBRIDGES_NUMERIC;',
          '    }',
        ]
      : []),
  ];
};

const inputExpressions = (
  state: SemanticState,
  operation: XBSemanticOperation,
  layout: XBStateLayout,
  member: string,
): string[] => operation.inputSignalIds.map((signalId) =>
  signalRealExpression(state, signalId, layout, member));

const emitSingleOutput = (
  expression: (
    inputs: readonly string[],
    operation: XBSemanticOperation,
    state: SemanticState,
  ) => string,
): OperationEmitter => (state, operation, operationIndex, layout, member) => {
  if (operation.outputSignalIds.length === 0) return [];
  const inputs = inputExpressions(state, operation, layout, member);
  return renderSignalWrite(
    state,
    operation,
    operationIndex,
    0,
    operation.outputSignalIds[0],
    expression(inputs, operation, state),
    layout,
    member,
  );
};

const reduceExpression = (
  inputs: readonly string[],
  operator: string,
  identity: string,
): string => inputs.length === 0
  ? identity
  : `(${inputs.map((input) => `(${input})`).join(` ${operator} `)})`;

const constantValues = (value: unknown): number[] => {
  if (Array.isArray(value)) {
    return value.flatMap((item) => constantValues(item));
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.flatMap((item) => constantValues(item));
      }
    } catch {
      // ignore
    }
    const num = Number(value);
    if (!isNaN(num) && value.trim() !== '') return [num];
  }
  return typeof value === 'number' || typeof value === 'boolean'
    ? [Number(value)]
    : [];
};


const emitConstant: OperationEmitter = (
  state,
  operation,
  operationIndex,
  layout,
  member,
) => {
  const outputId = operation.outputSignalIds[0];
  if (outputId === undefined) return [];
  const output = requireSignal(state, outputId);
  const values = constantValues(
    operation.parameters.value
      ?? operation.parameters.Value
      ?? operation.parameters.constant,
  );
  const source = values.length === 0 ? [0] : values;
  return Array.from({ length: output.elementCount }, (_, index) =>
    renderSignalElementWrite(
      state,
      operation,
      operationIndex,
      index,
      outputId,
      `${index}U`,
      output.numericType.kind === 'boolean'
        ? ((source[index] ?? source[0]!) ? 'true' : 'false')
        : cNumber(source[index] ?? source[0]!),
      layout,
      member,
    )).flat();
};

const emitBoundaryPassThrough = emitSingleOutput((inputs) => inputs[0] ?? '0.0F');
const emitBoundaryPort: OperationEmitter = (
  state,
  operation,
  operationIndex,
  layout,
  member,
) => operation.inputSignalIds.length === 0 || operation.outputSignalIds.length === 0
  ? []
  : emitBoundaryPassThrough(state, operation, operationIndex, layout, member);
const emitInport: OperationEmitter = emitBoundaryPort;
const emitOutport: OperationEmitter = emitBoundaryPort;
const emitTerminator: OperationEmitter = () => [];

/** The first step of a diagram runs in the wake-up that enters the state, so the state timer is the time of the diagram. */
const emitStep: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  if (operation.stepParameters) {
    const { initialValue, finalValue, threshold, timerSource } = operation.stepParameters;
    const initialFmt = `${initialValue.toFixed(1)}`;
    const finalFmt = `${finalValue.toFixed(1)}`;
    const timerIndexSymbol = timerSource.stateIndexSymbol;
    const expr = threshold.milliseconds <= 0
      ? finalFmt
      : `((instance->state_timers[${timerIndexSymbol}] < ${threshold.milliseconds}U) ? ${initialFmt} : ${finalFmt})`;
    return renderSignalWrite(
      state,
      operation,
      operationIndex,
      0,
      operation.outputSignalIds[0],
      expr,
      layout,
      member,
    );
  }

  const ownerIndexSymbol = state.xBridges?.ownerState.cIndexSymbol
    ?? cStateIndexSymbol(`SM_ST_${toCIdentifier(state.id).toUpperCase()}`);
  const stepTimeSeconds = Number(
    scalarParameter(operation, ['step_time', 'stepTime', 'time'], 0.3),
  );
  const initial = Number(
    scalarParameter(operation, ['initial_value', 'initialValue', 'initial'], 0),
  );
  const final = Number(
    scalarParameter(operation, ['final_value', 'finalValue', 'final'], 1),
  );
  const thresholdMs = stepTimeSeconds * 1000;
  if (!Number.isFinite(stepTimeSeconds)
    || stepTimeSeconds < 0
    || !Number.isInteger(thresholdMs)
    || thresholdMs > 0xFFFFFFFF) {
    throw new Error(
      `X-Bridges Step operation '${operation.id}' requires stepTime to be finite, `
        + 'nonnegative, and exactly representable as uint32_t milliseconds; '
        + `received ${stepTimeSeconds}`,
    );
  }
  const expr = thresholdMs === 0
    ? final.toFixed(1)
    : `((instance->state_timers[${ownerIndexSymbol}] < UINT32_C(${thresholdMs})) ? ${initial.toFixed(1)} : ${final.toFixed(1)})`;
  return renderSignalWrite(
    state,
    operation,
    operationIndex,
    0,
    operation.outputSignalIds[0],
    expr,
    layout,
    member,
  );
};

const SIM_TIME_BLOCK_TYPES: ReadonlySet<string> = new Set(['Clock', 'CLOCK', 'WaveformGen', 'WAVEFORM_GEN', 'RATE_LIMITER']);

/** A rate limiter with an inherited sample time holds its initial condition in the first step, only when the chart starts (D12). */
const knowsChartStart = (xb: XBSemanticModel): boolean => xb.executionOrder.some((id) =>
  xb.operations[id]?.parameters.sampleTimeInherited === true);

/** True when any block reads the simulation time (sim_time member, advanced once per solver substep). */
const usesSimTime = (xb: XBSemanticModel): boolean =>
  Object.values(xb.operations).some((op) => SIM_TIME_BLOCK_TYPES.has(op.type));

/** Input element expression: a one-element input broadcasts, otherwise the element index selects. */
const broadcastElementExpression = (
  state: SemanticState,
  signalId: string,
  count: number,
  layout: XBStateLayout,
  member: string,
  index: string,
): string => {
  const input = requireSignal(state, signalId);
  if (input.elementCount !== 1 && input.elementCount !== count) {
    throw new Error(`X-Bridges XB_SHAPE_MISMATCH: input '${signalId}' has ${input.elementCount} elements, expected 1 or ${count}`);
  }
  return signalElementRealExpression(state, signalId, layout, member, input.elementCount === 1 ? '0U' : index);
};

const emitClock: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const outputSignalId = operation.outputSignalIds[0];
  if (outputSignalId === undefined) return [];
  // sim_time is advanced once per solver substep (end of SolverSubstep), like runtime.simTime in the interpreter.
  return renderSignalWrite(state, operation, operationIndex, 0, outputSignalId, `instance->${member}.sim_time`, layout, member);
};

const emitWaveformGen: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const outputSignalId = operation.outputSignalIds[0];
  if (outputSignalId === undefined) return [];
  const waveform = String(operation.parameters.waveform ?? operation.parameters.type ?? 'sine').toLowerCase();
  const amp = cNumber(scalarParameter(operation, ['amplitude', 'amp'], 1.0));
  const freq = cNumber(scalarParameter(operation, ['frequency', 'freq'], 1.0));
  const phase = cNumber(scalarParameter(operation, ['phase'], 0.0));
  const bias = cNumber(scalarParameter(operation, ['bias', 'offset'], 0.0));
  const prefix = `wave_${operationIndex}`;
  const lines = [
    `    double ${prefix}_t = instance->${member}.sim_time;`,
    `    double ${prefix}_arg = 2.0 * 3.14159265358979323846 * (${freq}) * ${prefix}_t + (${phase});`,
    `    double ${prefix}_val = (${bias});`,
  ];
  if (waveform === 'sine') {
    lines.push(`    ${prefix}_val += (${amp}) * sin(${prefix}_arg);`);
  } else if (waveform === 'square') {
    lines.push(`    ${prefix}_val += (${amp}) * (sin(${prefix}_arg) >= 0.0 ? 1.0 : -1.0);`);
  } else if (waveform === 'triangle') {
    lines.push(`    ${prefix}_val += (${amp}) * (2.0 / 3.14159265358979323846) * asin(sin(${prefix}_arg));`);
  } else if (waveform === 'sawtooth') {
    lines.push(`    double ${prefix}_u = (${freq}) * ${prefix}_t + (${phase}) / (2.0 * 3.14159265358979323846);`);
    lines.push(`    ${prefix}_val += (${amp}) * (2.0 * (${prefix}_u - floor(${prefix}_u)) - 1.0);`);
  } else {
    lines.push(`    ${prefix}_val += (${amp}) * sin(${prefix}_arg);`);
  }
  lines.push(...renderSignalWrite(state, operation, operationIndex, 0, outputSignalId, `${prefix}_val`, layout, member));
  return lines;
};


const emitGain = emitSingleOutput((inputs, operation) =>
  `((${inputs[0] ?? '0.0'}) * ${cNumber(scalarParameter(
    operation,
    ['gain', 'Gain', 'k', 'value'],
    1,
  ))})`);

const emitSum = emitSingleOutput((inputs, operation) => {
  const signs = xbSumSigns(operation.parameters.signs, inputs.length);
  const terms = inputs.map((input, index) =>
    signs[index] === -1 ? `(-(${input}))` : `(${input})`);
  return terms.length === 0 ? '0.0' : `(${terms.join(' + ')})`;
});
const emitSumJunction: OperationEmitter = (...args) => emitSum(...args);
const emitVectorAdd: OperationEmitter = (...args) => emitSum(...args);
const emitProduct = emitSingleOutput((inputs, operation) => operation.type === 'PRODUCT' && operation.parameters.operation === 'divide'
  ? (inputs.length === 0 ? '1.0' : inputs.length === 1
    ? `(1.0 / (${inputs[0]}))`
    : `(${inputs.map((input) => `(${input})`).join(' / ')})`)
  : reduceExpression(inputs, '*', '1.0'));
const emitVectorMultiply: OperationEmitter = (...args) =>
  emitProduct(...args);
const emitSubtract = emitSingleOutput((inputs) =>
  `((${inputs[0] ?? '0.0'}) - (${inputs[1] ?? '0.0'}))`);
const emitDivide = emitSingleOutput((inputs) =>
  `((${inputs[0] ?? '0.0'}) / (${inputs[1] ?? '1.0'}))`);
const emitPower = emitSingleOutput((inputs) =>
  `pow((${inputs[0] ?? '0.0'}), (${inputs[1] ?? '0.0'}))`);
const emitNegate = emitSingleOutput((inputs) =>
  `(-(${inputs[0] ?? '0.0'}))`);
const emitAbsolute = emitSingleOutput((inputs) =>
  `fabs(${inputs[0] ?? '0.0'})`);

const emitElementwise = (
  expression: (inputs: readonly string[], operation: XBSemanticOperation) => string,
): OperationEmitter => (state, operation, operationIndex, layout, member) => {
  const outputId = operation.outputSignalIds[0];
  if (outputId === undefined) return [];
  const output = requireSignal(state, outputId);
  if (output.shape.kind === 'scalar') return emitSingleOutput((ins, op) => expression(ins, op))(state, operation, operationIndex, layout, member);
  const count = output.elementCount;
  for (const inputId of operation.inputSignalIds) {
    const input = requireSignal(state, inputId);
    if (input.elementCount !== 1 && input.elementCount !== count) {
      throw new Error(`X-Bridges '${operation.id}' elementwise input '${inputId}' has incompatible static size`);
    }
  }
  const inputs = operation.inputSignalIds.map((inputId) => {
    const input = requireSignal(state, inputId);
    return signalElementRealExpression(state, inputId, layout, member,
      input.elementCount === 1 ? '0U' : 'xb_i');
  });
  return [
    '    {',
    `        for (uint32_t xb_i = 0U; xb_i < ${count}U; ++xb_i) {`,
    ...renderSignalElementWrite(state, operation, operationIndex, 0, outputId,
      'xb_i', expression(inputs, operation), layout, member),
    '        }',
    '    }',
  ];
};

/**
 * True while the direct blocks are rendered for an rk4 minor stage. SWITCH, SATURATION and DEADZONE then take their mode
 * (side, region) from the snapshot of their input at the major step (`xb_held_<operation index>`) and the data from the
 * stage input, like the canvas heldMode (Simulink block modes).
 */
let heldModeStage = false;
const heldSnapshotName = (operationIndex: number): string => `xb_held_${operationIndex}`;

const heldRegionEmitter = (
  expression: (u: string, held: string, operation: XBSemanticOperation) => string,
): OperationEmitter => (state, operation, operationIndex, layout, member) => {
  const outputId = operation.outputSignalIds[0];
  const inputId = operation.inputSignalIds[0];
  if (outputId === undefined || inputId === undefined) return [];
  const count = requireSignal(state, outputId).elementCount;
  const single = requireSignal(state, inputId).elementCount === 1;
  const index = single ? '0U' : 'xb_i';
  return [
    '    {',
    `        for (uint32_t xb_i = 0U; xb_i < ${count}U; ++xb_i) {`,
    ...renderSignalElementWrite(state, operation, operationIndex, 0, outputId, 'xb_i',
      expression(signalElementRealExpression(state, inputId, layout, member, index), `${heldSnapshotName(operationIndex)}[${index}]`, operation),
      layout, member),
    '        }',
    '    }',
  ];
};

const saturationExpression = (u: string, region: string, operation: XBSemanticOperation): string => {
  const upper = cNumber(scalarParameter(operation, ['upperLimit', 'upper'], 1));
  const lower = cNumber(scalarParameter(operation, ['lowerLimit', 'lower'], -1));
  return `((${region} > ${upper}) ? ${upper} : ((${region} < ${lower}) ? ${lower} : ${u}))`;
};
const emitSaturationCurrent = emitElementwise((inputs, operation) => saturationExpression(inputs[0] ?? '0.0', inputs[0] ?? '0.0', operation));
const emitSaturationHeld = heldRegionEmitter(saturationExpression);
const emitSaturation: OperationEmitter = (...args) => (heldModeStage ? emitSaturationHeld : emitSaturationCurrent)(...args);

const deadzoneExpression = (u: string, region: string, operation: XBSemanticOperation): string => {
  const upper = cNumber(scalarParameter(operation, ['upperLimit', 'start'], 0.5));
  const lower = cNumber(scalarParameter(operation, ['lowerLimit', 'end'], -0.5));
  return `(SM_isnan(${u}) ? ${u} : ((${region} > ${upper}) ? (${u} - ${upper}) : ((${region} < ${lower}) ? (${u} - ${lower}) : 0.0)))`;
};
const emitDeadzoneCurrent = emitElementwise((inputs, operation) => deadzoneExpression(inputs[0] ?? '0.0', inputs[0] ?? '0.0', operation));
const emitDeadzoneHeld = heldRegionEmitter(deadzoneExpression);
const emitDeadzone: OperationEmitter = (...args) => (heldModeStage ? emitDeadzoneHeld : emitDeadzoneCurrent)(...args);

const emitVectorElementwiseSum: OperationEmitter = (...args) =>
  emitElementwise((inputs, operation) => {
    const signs = xbSumSigns(operation.parameters.signs, inputs.length);
    return reduceExpression(
      inputs.map((input, index) => (signs[index] === -1 ? `-(${input})` : input)),
      '+',
      '0.0',
    );
  })(...args);
const emitVectorElementwiseProduct: OperationEmitter = (...args) =>
  emitElementwise((inputs) => reduceExpression(inputs, '*', '1.0'))(...args);
const emitVectorElementwiseSubtract: OperationEmitter = (...args) =>
  emitElementwise((inputs) => `((${inputs[0] ?? '0.0'}) - (${inputs[1] ?? '0.0'}))`)(...args);
const emitVectorElementwiseDivide: OperationEmitter = (...args) =>
  emitElementwise((inputs) => `((${inputs[0] ?? '0.0'}) / (${inputs[1] ?? '1.0'}))`)(...args);
const emitVectorElementwisePower: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const outputId = operation.outputSignalIds[0];
  if (outputId === undefined) return [];
  const output = requireSignal(state, outputId);
  const isFloat = output.numericType.kind === 'float32' || output.numericType.kind === 'float16';
  const powCall = (base: string, exponent: string): string =>
    f32Mode ? `powf(${base}, ${exponent})` : isFloat ? `powf((float)(${base}), (float)(${exponent}))` : `pow(${base}, ${exponent})`;
  const hasExponentInput = operation.inputSignalIds.length > 1;

  if (output.shape.kind === 'scalar') {
    const baseExpr = signalElementRealExpression(state, operation.inputSignalIds[0], layout, member, '0U');
    const expExpr = hasExponentInput
      ? signalElementRealExpression(state, operation.inputSignalIds[1], layout, member, '0U')
      : cNumber(scalarParameter(operation, ['exponent', 'power'], 1.0));
    return renderSignalWrite(
      state,
      operation,
      operationIndex,
      0,
      outputId,
      powCall(baseExpr, expExpr),
      layout,
      member,
    );
  }

  const count = output.elementCount;
  const baseInputSignal = requireSignal(state, operation.inputSignalIds[0]);
  const baseExpr = signalElementRealExpression(
    state,
    operation.inputSignalIds[0],
    layout,
    member,
    baseInputSignal.elementCount === 1 ? '0U' : 'xb_i',
  );

  let expExpr: string;
  if (hasExponentInput) {
    const expInputSignal = requireSignal(state, operation.inputSignalIds[1]);
    expExpr = signalElementRealExpression(
      state,
      operation.inputSignalIds[1],
      layout,
      member,
      expInputSignal.elementCount === 1 ? '0U' : 'xb_i',
    );
  } else {
    expExpr = cNumber(scalarParameter(operation, ['exponent', 'power'], 1.0));
  }

  return [
    '    {',
    `        for (uint32_t xb_i = 0U; xb_i < ${count}U; ++xb_i) {`,
    ...renderSignalElementWrite(
      state,
      operation,
      operationIndex,
      0,
      outputId,
      'xb_i',
      powCall(baseExpr, expExpr),
      layout,
      member,
    ).map((line) => `    ${line}`),
    '        }',
    '    }',
  ];
};

const emitSumElements: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputId = operation.inputSignalIds[0];
  const outputId = operation.outputSignalIds[0];
  if (inputId === undefined || outputId === undefined) return [];
  const input = requireSignal(state, inputId);
  const count = input.elementCount;
  if (count < 1) {
    throw new Error(`X-Bridges SumElements '${operation.id}' requires non-empty input vector`);
  }
  const inputExpr = signalElementRealExpression(state, inputId, layout, member, 'xb_i');
  return [
    '    {',
    '        double xb_sum = 0.0;',
    `        for (uint32_t xb_i = 0U; xb_i < ${count}U; ++xb_i) {`,
    `            xb_sum += (${inputExpr});`,
    '        }',
    ...renderSignalWrite(state, operation, operationIndex, 0, outputId, 'xb_sum', layout, member),
    '    }',
  ];
};

const emitMean: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputId = operation.inputSignalIds[0];
  const outputId = operation.outputSignalIds[0];
  if (inputId === undefined || outputId === undefined) return [];
  const input = requireSignal(state, inputId);
  const count = input.elementCount;
  if (count < 1) {
    throw new Error(`X-Bridges Mean '${operation.id}' requires non-empty input vector`);
  }
  if (input.shape.kind === 'matrix') {
    // MATLAB mean / Simulink Mean (each column): one mean per column of a matrix input (XBV-154).
    const { rows, columns } = input.shape;
    const columnExpr = signalElementRealExpression(state, inputId, layout, member, `xb_row * ${columns}U + xb_column`);
    return [
      '    {',
      `        for (uint32_t xb_column = 0U; xb_column < ${columns}U; ++xb_column) {`,
      '            double xb_sum = 0.0;',
      `            for (uint32_t xb_row = 0U; xb_row < ${rows}U; ++xb_row) {`,
      `                xb_sum += (${columnExpr});`,
      '            }',
      ...renderSignalElementWrite(state, operation, operationIndex, 0, outputId, 'xb_column', `(xb_sum / ${rows}.0)`, layout, member).map((line) => `    ${line}`),
      '        }',
      '    }',
    ];
  }
  const inputExpr = signalElementRealExpression(state, inputId, layout, member, 'xb_i');
  return [
    '    {',
    '        double xb_sum = 0.0;',
    `        for (uint32_t xb_i = 0U; xb_i < ${count}U; ++xb_i) {`,
    `            xb_sum += (${inputExpr});`,
    '        }',
    ...renderSignalWrite(state, operation, operationIndex, 0, outputId, `(xb_sum / ${count}.0)`, layout, member),
    '    }',
  ];
};

const emitMax: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputId = operation.inputSignalIds[0];
  const outputId = operation.outputSignalIds[0];
  if (inputId === undefined || outputId === undefined) return [];
  const input = requireSignal(state, inputId);
  const output = requireSignal(state, outputId);
  const count = input.elementCount;
  if (count < 1) {
    throw new Error(`X-Bridges Max '${operation.id}' requires non-empty input vector`);
  }
  const isFloat = output.numericType.kind === 'float32' || output.numericType.kind === 'float16';
  const cType = isFloat ? 'float' : 'double';
  const zeroConst = isFloat ? '0.0f' : '0.0';
  const test = isFloat ? 'SM_F32_' : 'SM_';
  const initExpr = signalElementRealExpression(state, inputId, layout, member, '0U');
  const loopExpr = signalElementRealExpression(state, inputId, layout, member, 'xb_i');
  return [
    '    {',
    `        ${cType} xb_max_val = ((${cType})(${initExpr}));`,
    `        for (uint32_t xb_i = 1U; xb_i < ${count}U; ++xb_i) {`,
    `            const ${cType} xb_val = ((${cType})(${loopExpr}));`,
    `            if (${test}isnan(xb_val) || xb_val > xb_max_val || (xb_val == ${zeroConst} && xb_max_val == ${zeroConst} && !${test}signbit(xb_val) && ${test}signbit(xb_max_val))) {`,
    '                xb_max_val = xb_val;',
    '            }',
    '        }',
    ...renderSignalWrite(state, operation, operationIndex, 0, outputId, 'xb_max_val', layout, member),
    '    }',
  ];
};

const emitIdentityMatrix: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const outputId = operation.outputSignalIds[0];
  if (outputId === undefined) return [];
  const output = matrixSignal(state, outputId);
  if (output.rows !== output.columns || output.rows > 8) {
    throw new Error(`X-Bridges IdentityMatrix '${operation.id}' requires square output matrix (N <= 8)`);
  }
  const N = output.rows;
  return [
    '    {',
    `        for (uint32_t xb_row = 0U; xb_row < ${N}U; ++xb_row) {`,
    `            for (uint32_t xb_column = 0U; xb_column < ${N}U; ++xb_column) {`,
    ...renderSignalElementWrite(
      state,
      operation,
      operationIndex,
      0,
      outputId,
      `xb_row * ${N}U + xb_column`,
      '(xb_row == xb_column ? 1.0 : 0.0)',
      layout,
      member,
    ).map((line) => `    ${line}`),
    '            }',
    '        }',
    '    }',
  ];
};

const matrixSignal = (
  state: SemanticState,
  signalId: string,
): Extract<XBShape, { kind: 'matrix' }> => {
  const shape = requireSignal(state, signalId).shape;
  if (shape.kind !== 'matrix') throw new Error(`X-Bridges '${signalId}' must be a matrix`);
  return shape;
};

const emitMatrixMultiply: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const [leftId, rightId] = operation.inputSignalIds;
  const outputId = operation.outputSignalIds[0];
  if (leftId === undefined || rightId === undefined || outputId === undefined) return [];
  const left = matrixSignal(state, leftId);
  const right = matrixSignal(state, rightId);
  const output = matrixSignal(state, outputId);
  if (left.columns !== right.rows || output.rows !== left.rows || output.columns !== right.columns) {
    throw new Error(`X-Bridges MatrixMul '${operation.id}' has incompatible static shapes`);
  }
  const leftValue = signalElementRealExpression(state, leftId, layout, member, `xb_row * ${left.columns}U + xb_k`);
  const rightValue = signalElementRealExpression(state, rightId, layout, member, `xb_k * ${right.columns}U + xb_column`);
  return [
    '    {', `        for (uint32_t xb_row = 0U; xb_row < ${left.rows}U; ++xb_row) {`,
    `            for (uint32_t xb_column = 0U; xb_column < ${right.columns}U; ++xb_column) {`,
    '                double xb_total = 0.0;',
    `                for (uint32_t xb_k = 0U; xb_k < ${left.columns}U; ++xb_k) {`,
    `                    xb_total += (${leftValue}) * (${rightValue});`, '                }',
    ...renderSignalElementWrite(state, operation, operationIndex, 0, outputId,
      `xb_row * ${right.columns}U + xb_column`, 'xb_total', layout, member).map((line) => `    ${line}`),
    '            }', '        }', '    }',
  ];
};

const emitTranspose: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputId = operation.inputSignalIds[0]; const outputId = operation.outputSignalIds[0];
  if (inputId === undefined || outputId === undefined) return [];
  const input = matrixSignal(state, inputId); const output = matrixSignal(state, outputId);
  if (output.rows !== input.columns || output.columns !== input.rows) throw new Error(`X-Bridges Transpose '${operation.id}' has incompatible static shapes`);
  return ['    {', `        for (uint32_t xb_row = 0U; xb_row < ${input.rows}U; ++xb_row) {`,
    `            for (uint32_t xb_column = 0U; xb_column < ${input.columns}U; ++xb_column) {`,
    ...renderSignalElementWrite(state, operation, operationIndex, 0, outputId,
      `xb_column * ${output.columns}U + xb_row`, signalElementRealExpression(state, inputId, layout, member, `xb_row * ${input.columns}U + xb_column`), layout, member).map((line) => `    ${line}`),
    '            }', '        }', '    }'];
};

const emitMatrixDiag: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputId = operation.inputSignalIds[0]; const outputId = operation.outputSignalIds[0];
  if (inputId === undefined || outputId === undefined) return [];
  const input = requireSignal(state, inputId);
  if (input.shape.kind === 'matrix') {
    const rows = input.shape.rows;
    const cols = input.shape.columns;
    const minDim = Math.min(rows, cols);
    return ['    {', `        for (uint32_t xb_i = 0U; xb_i < ${minDim}U; ++xb_i) {`,
      ...renderSignalElementWrite(state, operation, operationIndex, 0, outputId,
        'xb_i',
        signalElementRealExpression(state, inputId, layout, member, `xb_i * ${cols}U + xb_i`), layout, member).map((line) => `    ${line}`),
      '        }', '    }'];
  }
  const output = matrixSignal(state, outputId);
  if (input.shape.kind !== 'vector' || output.rows !== input.shape.length || output.columns !== input.shape.length) throw new Error(`X-Bridges MatrixDiag '${operation.id}' requires vector to N-by-N static shapes`);
  return ['    {', `        for (uint32_t xb_row = 0U; xb_row < ${output.rows}U; ++xb_row) {`,
    `            for (uint32_t xb_column = 0U; xb_column < ${output.columns}U; ++xb_column) {`,
    ...renderSignalElementWrite(state, operation, operationIndex, 0, outputId,
      `xb_row * ${output.columns}U + xb_column`,
      `(xb_row == xb_column ? ${signalElementRealExpression(state, inputId, layout, member, 'xb_row')} : 0.0)`, layout, member).map((line) => `    ${line}`),
    '            }', '        }', '    }'];
};

const emitSubMatrix: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputId = operation.inputSignalIds[0]; const outputId = operation.outputSignalIds[0];
  if (inputId === undefined || outputId === undefined) return [];
  const input = matrixSignal(state, inputId); const output = matrixSignal(state, outputId);
  // Simulink Submatrix: one-based inclusive indices, every default 1 (XBV-154); stored zero-based below.
  const rowStart = Number(scalarParameter(operation, ['rowStart'], 1)) - 1;
  const rowEnd = Number(scalarParameter(operation, ['rowEnd'], 1)) - 1;
  const colStart = Number(scalarParameter(operation, ['colStart'], 1)) - 1;
  const colEnd = Number(scalarParameter(operation, ['colEnd'], 1)) - 1;
  if (![rowStart, rowEnd, colStart, colEnd].every(Number.isInteger) || rowStart < 0 || colStart < 0 || rowEnd >= input.rows || colEnd >= input.columns || rowEnd - rowStart + 1 !== output.rows || colEnd - colStart + 1 !== output.columns) throw new Error(`X-Bridges SubMatrix '${operation.id}' has invalid static bounds`);
  return ['    {', `        for (uint32_t xb_row = 0U; xb_row < ${output.rows}U; ++xb_row) {`,
    `            for (uint32_t xb_column = 0U; xb_column < ${output.columns}U; ++xb_column) {`,
    ...renderSignalElementWrite(state, operation, operationIndex, 0, outputId,
      `xb_row * ${output.columns}U + xb_column`, signalElementRealExpression(state, inputId, layout, member, `(${rowStart}U + xb_row) * ${input.columns}U + ${colStart}U + xb_column`), layout, member).map((line) => `    ${line}`),
    '            }', '        }', '    }'];
};

const emitMatrixConcat: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const outputId = operation.outputSignalIds[0];
  if (outputId === undefined || operation.inputSignalIds.length === 0) return [];
  const output = matrixSignal(state, outputId);
  const axis = Number(scalarParameter(operation, ['axis'], 0));
  const inputs = operation.inputSignalIds.map((id) => ({ id, shape: matrixSignal(state, id) }));
  const pieces: string[] = ['    {'];
  if (axis === 1) {
    if (inputs.some(({ shape }) => shape.rows !== output.rows)
      || inputs.reduce((total, { shape }) => total + shape.columns, 0) !== output.columns) throw new Error(`X-Bridges MatrixConcat '${operation.id}' has incompatible horizontal static shapes`);
    pieces.push(`        for (uint32_t xb_row = 0U; xb_row < ${output.rows}U; ++xb_row) {`);
    let offset = 0;
    for (const { id, shape } of inputs) {
      pieces.push(`            for (uint32_t xb_column = 0U; xb_column < ${shape.columns}U; ++xb_column) {`,
        ...renderSignalElementWrite(state, operation, operationIndex, 0, outputId,
          `xb_row * ${output.columns}U + ${offset}U + xb_column`, signalElementRealExpression(state, id, layout, member, `xb_row * ${shape.columns}U + xb_column`), layout, member).map((line) => `    ${line}`),
        '            }');
      offset += shape.columns;
    }
    pieces.push('        }');
  } else {
    if (inputs.some(({ shape }) => shape.columns !== output.columns)
      || inputs.reduce((total, { shape }) => total + shape.rows, 0) !== output.rows) throw new Error(`X-Bridges MatrixConcat '${operation.id}' has incompatible vertical static shapes`);
    let offset = 0;
    for (const { id, shape } of inputs) {
      pieces.push(`        for (uint32_t xb_row = 0U; xb_row < ${shape.rows}U; ++xb_row) {`,
        `            for (uint32_t xb_column = 0U; xb_column < ${output.columns}U; ++xb_column) {`,
        ...renderSignalElementWrite(state, operation, operationIndex, 0, outputId,
          `(${offset}U + xb_row) * ${output.columns}U + xb_column`, signalElementRealExpression(state, id, layout, member, `xb_row * ${output.columns}U + xb_column`), layout, member).map((line) => `    ${line}`),
        '            }', '        }');
      offset += shape.rows;
    }
  }
  pieces.push('    }');
  return pieces;
};

const emitMatrixSolve: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const [matrixId, rightId] = operation.inputSignalIds; const outputId = operation.outputSignalIds[0];
  if (matrixId === undefined || rightId === undefined || outputId === undefined) return [];
  const matrixSig = requireSignal(state, matrixId);
  const rightSig = requireSignal(state, rightId);
  const outputSig = requireSignal(state, outputId);
  const matrix = matrixSig.shape.kind === 'matrix' ? matrixSig.shape : { rows: matrixSig.elementCount, columns: matrixSig.elementCount };
  const right = rightSig.shape.kind === 'matrix' ? rightSig.shape : { rows: rightSig.elementCount, columns: 1 };
  const output = outputSig.shape.kind === 'matrix' ? outputSig.shape : { rows: outputSig.elementCount, columns: 1 };
  const configuredMaximum = Number(scalarParameter(operation, ['maxDimension', 'maximumDimension'], 8));
  if (!Number.isSafeInteger(configuredMaximum) || configuredMaximum < 1 || configuredMaximum > 8 || matrix.rows !== matrix.columns || right.rows !== matrix.rows || output.rows !== matrix.rows || output.columns !== right.columns || matrix.rows > configuredMaximum || right.columns > configuredMaximum) throw new Error(`X-Bridges MatrixSolve '${operation.id}' exceeds static solve bounds`);
  const matrixValue = signalElementRealExpression(state, matrixId, layout, member, `xb_row * ${matrix.columns}U + xb_column`);
  const rightValue = signalElementRealExpression(state, rightId, layout, member, `xb_row * ${right.columns}U + xb_column`);
  const outputValue = signalElementRealExpression(state, outputId, layout, member, `xb_row * ${output.columns}U + xb_column`);
  const errorField = layout.errorFields.get(operation.id);
  const pivotFault = [
    ...(errorField === undefined ? [] : [`            instance->${member}.${errorField} = true;`]),
    ...(state.xBridges!.policy.numericFault === 'escalate'
      ? ['            instance->error_status = SM_ERR_XBRIDGES_NUMERIC;']
      : []),
  ];
  return ['    {', '        double xb_solve_a[SM_XB_MAX_SOLVE_DIMENSION * SM_XB_MAX_SOLVE_DIMENSION];', '        double xb_solve_b[SM_XB_MAX_SOLVE_DIMENSION * SM_XB_MAX_SOLVE_DIMENSION];', '        bool xb_pivot_failed = false;',
    `        for (uint32_t xb_row = 0U; xb_row < ${matrix.rows}U; ++xb_row) {`,
    `            for (uint32_t xb_column = 0U; xb_column < ${matrix.columns}U; ++xb_column) xb_solve_a[xb_row * SM_XB_MAX_SOLVE_DIMENSION + xb_column] = ${matrixValue};`,
    `            for (uint32_t xb_column = 0U; xb_column < ${right.columns}U; ++xb_column) xb_solve_b[xb_row * SM_XB_MAX_SOLVE_DIMENSION + xb_column] = ${rightValue};`, '        }',
    `        for (uint32_t xb_pivot = 0U; xb_pivot < ${matrix.rows}U; ++xb_pivot) {`, '            uint32_t xb_selected = xb_pivot;',
    `            for (uint32_t xb_row = xb_pivot + 1U; xb_row < ${matrix.rows}U; ++xb_row) if (fabs(xb_solve_a[xb_row * SM_XB_MAX_SOLVE_DIMENSION + xb_pivot]) > fabs(xb_solve_a[xb_selected * SM_XB_MAX_SOLVE_DIMENSION + xb_pivot])) xb_selected = xb_row;`,
    '            if (fabs(xb_solve_a[xb_selected * SM_XB_MAX_SOLVE_DIMENSION + xb_pivot]) <= 1.0e-12) { xb_pivot_failed = true; break; }',
    '            if (xb_selected != xb_pivot) {',
    `                for (uint32_t xb_column = 0U; xb_column < ${matrix.columns}U; ++xb_column) { double xb_swap = xb_solve_a[xb_pivot * SM_XB_MAX_SOLVE_DIMENSION + xb_column]; xb_solve_a[xb_pivot * SM_XB_MAX_SOLVE_DIMENSION + xb_column] = xb_solve_a[xb_selected * SM_XB_MAX_SOLVE_DIMENSION + xb_column]; xb_solve_a[xb_selected * SM_XB_MAX_SOLVE_DIMENSION + xb_column] = xb_swap; }`,
    `                for (uint32_t xb_column = 0U; xb_column < ${right.columns}U; ++xb_column) { double xb_swap = xb_solve_b[xb_pivot * SM_XB_MAX_SOLVE_DIMENSION + xb_column]; xb_solve_b[xb_pivot * SM_XB_MAX_SOLVE_DIMENSION + xb_column] = xb_solve_b[xb_selected * SM_XB_MAX_SOLVE_DIMENSION + xb_column]; xb_solve_b[xb_selected * SM_XB_MAX_SOLVE_DIMENSION + xb_column] = xb_swap; }`, '            }',
    `            for (uint32_t xb_row = xb_pivot + 1U; xb_row < ${matrix.rows}U; ++xb_row) {`, '                const double xb_factor = xb_solve_a[xb_row * SM_XB_MAX_SOLVE_DIMENSION + xb_pivot] / xb_solve_a[xb_pivot * SM_XB_MAX_SOLVE_DIMENSION + xb_pivot];', '                xb_solve_a[xb_row * SM_XB_MAX_SOLVE_DIMENSION + xb_pivot] = 0.0;',
    `                for (uint32_t xb_column = xb_pivot + 1U; xb_column < ${matrix.columns}U; ++xb_column) xb_solve_a[xb_row * SM_XB_MAX_SOLVE_DIMENSION + xb_column] -= xb_factor * xb_solve_a[xb_pivot * SM_XB_MAX_SOLVE_DIMENSION + xb_column];`,
    `                for (uint32_t xb_column = 0U; xb_column < ${right.columns}U; ++xb_column) xb_solve_b[xb_row * SM_XB_MAX_SOLVE_DIMENSION + xb_column] -= xb_factor * xb_solve_b[xb_pivot * SM_XB_MAX_SOLVE_DIMENSION + xb_column];`, '            }', '        }',
    '        if (xb_pivot_failed) {', ...pivotFault, '        } else {',
    `            for (int32_t xb_row = ${matrix.rows - 1}; xb_row >= 0; --xb_row) for (uint32_t xb_column = 0U; xb_column < ${right.columns}U; ++xb_column) { double xb_value = xb_solve_b[(uint32_t)xb_row * SM_XB_MAX_SOLVE_DIMENSION + xb_column]; for (uint32_t xb_k = (uint32_t)xb_row + 1U; xb_k < ${matrix.rows}U; ++xb_k) xb_value -= xb_solve_a[(uint32_t)xb_row * SM_XB_MAX_SOLVE_DIMENSION + xb_k] * xb_solve_b[xb_k * SM_XB_MAX_SOLVE_DIMENSION + xb_column]; xb_solve_b[(uint32_t)xb_row * SM_XB_MAX_SOLVE_DIMENSION + xb_column] = xb_value / xb_solve_a[(uint32_t)xb_row * SM_XB_MAX_SOLVE_DIMENSION + (uint32_t)xb_row]; }`, '        }',
    `        for (uint32_t xb_row = 0U; xb_row < ${output.rows}U; ++xb_row) for (uint32_t xb_column = 0U; xb_column < ${output.columns}U; ++xb_column) {`,
    ...renderSignalElementWrite(state, operation, operationIndex, 0, outputId, `xb_row * ${output.columns}U + xb_column`, `(xb_pivot_failed ? ((double)NAN) : xb_solve_b[xb_row * SM_XB_MAX_SOLVE_DIMENSION + xb_column])`, layout, member).map((line) => `    ${line}`), '        }', '    }'];
};

const resolveInputExpression = (
  state: SemanticState,
  operation: XBSemanticOperation,
  keywords: string[],
  fallbackIndex: number,
  layout: XBStateLayout,
  member: string,
): string => {
  const matchedId = operation.inputSignalIds.find((id) => {
    const portId = state.xBridges!.signals[id]?.portId?.toLowerCase();
    return portId !== undefined && keywords.includes(portId);
  });
  const targetId = matchedId ?? operation.inputSignalIds[fallbackIndex];
  return targetId !== undefined ? signalRealExpression(state, targetId, layout, member) : '0.0';
};

const emitClarke: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const ia = resolveInputExpression(state, operation, ['ia', 'a', 'u1', 'i_a'], 0, layout, member);
  const ib = resolveInputExpression(state, operation, ['ib', 'b', 'u2', 'i_b'], 1, layout, member);
  const ic = resolveInputExpression(state, operation, ['ic', 'c', 'u3', 'i_c'], 2, layout, member);
  const powerInvariant = operation.parameters.mode === 'power_invariant';
  // sqrt(2/3) and sqrt(3) are constants of the block: double sqrt, rounded once in float32 mode (D26 rule 6)
  const root23 = derivedConstant(Math.sqrt(2 / 3), 'sqrt(2.0 / 3.0)');
  const root3 = derivedConstant(Math.sqrt(3), 'sqrt(3.0)');
  const alpha = powerInvariant ? `(${root23} * ((${ia}) - 0.5 * (${ib}) - 0.5 * (${ic})))` : ia;
  const beta = powerInvariant ? `(${root23} * ${root3} * ((${ib}) - (${ic})) / 2.0)` : `(((${ia}) + 2.0 * (${ib})) / ${root3})`;
  return operation.outputSignalIds.flatMap((id, index) => renderSignalWrite(state, operation, operationIndex, index, id, index === 0 ? alpha : beta, layout, member));
};
const emitPark: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const alpha = resolveInputExpression(state, operation, ['alpha', 'ialpha', 'valpha', 'a', 'u1', 'i_alpha'], 0, layout, member);
  const beta = resolveInputExpression(state, operation, ['beta', 'ibeta', 'vbeta', 'b', 'u2', 'i_beta'], 1, layout, member);
  const theta = resolveInputExpression(state, operation, ['theta', 'th', 'angle', 'u3'], 2, layout, member);
  const values = [`((${alpha}) * cos(${theta}) + (${beta}) * sin(${theta}))`, `(-(${alpha}) * sin(${theta}) + (${beta}) * cos(${theta}))`];
  return operation.outputSignalIds.flatMap((id, index) => renderSignalWrite(state, operation, operationIndex, index, id, values[index] ?? '0.0', layout, member));
};
const emitInversePark: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const d = resolveInputExpression(state, operation, ['vd', 'd', 'id', 'u1', 'v_d'], 0, layout, member);
  const q = resolveInputExpression(state, operation, ['vq', 'q', 'iq', 'u2', 'v_q'], 1, layout, member);
  const theta = resolveInputExpression(state, operation, ['theta', 'th', 'angle', 'u3'], 2, layout, member);
  const values = [`((${d}) * cos(${theta}) - (${q}) * sin(${theta}))`, `((${d}) * sin(${theta}) + (${q}) * cos(${theta}))`];
  return operation.outputSignalIds.flatMap((id, index) => renderSignalWrite(state, operation, operationIndex, index, id, values[index] ?? '0.0', layout, member));
};
const emitInverseClarke: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const alpha = resolveInputExpression(state, operation, ['alpha', 'valpha', 'a', 'u1', 'v_alpha'], 0, layout, member);
  const beta = resolveInputExpression(state, operation, ['beta', 'vbeta', 'b', 'u2', 'v_beta'], 1, layout, member);
  const root3 = derivedConstant(Math.sqrt(3), 'sqrt(3.0)');
  const values = [alpha, `(-0.5 * (${alpha}) + ${root3} * (${beta}) / 2.0)`, `(-0.5 * (${alpha}) - ${root3} * (${beta}) / 2.0)`];
  return operation.outputSignalIds.flatMap((id, index) => renderSignalWrite(state, operation, operationIndex, index, id, values[index] ?? '0.0', layout, member));
};

const resolveOutputSignalId = (
  state: SemanticState,
  operation: XBSemanticOperation,
  portIdKeyword: string,
  fallbackIndex: number,
): string | undefined => {
  const matchedId = operation.outputSignalIds.find((id) => {
    const portId = state.xBridges!.signals[id]?.portId?.toLowerCase();
    return portId === portIdKeyword.toLowerCase();
  });
  return matchedId ?? operation.outputSignalIds[fallbackIndex];
};

const emitSixStepCommutation: OperationEmitter = (
  state,
  operation,
  operationIndex,
  layout,
  member,
) => {
  const h1 = resolveInputExpression(state, operation, ['h1', 'u1', 'h_1', '1'], 0, layout, member);
  const h2 = resolveInputExpression(state, operation, ['h2', 'u2', 'h_2', '2'], 1, layout, member);
  const h3 = resolveInputExpression(state, operation, ['h3', 'u3', 'h_3', '3'], 2, layout, member);
  const prefix = `comm_${operationIndex}`;

  const ahId = resolveOutputSignalId(state, operation, 'ah', 0);
  const alId = resolveOutputSignalId(state, operation, 'al', 1);
  const bhId = resolveOutputSignalId(state, operation, 'bh', 2);
  const blId = resolveOutputSignalId(state, operation, 'bl', 3);
  const chId = resolveOutputSignalId(state, operation, 'ch', 4);
  const clId = resolveOutputSignalId(state, operation, 'cl', 5);

  const lines: string[] = [
    `    uint32_t ${prefix}_hall = ((${h1} != 0.0) ? 4U : 0U) | ((${h2} != 0.0) ? 2U : 0U) | ((${h3} != 0.0) ? 1U : 0U);`,
    `    double ${prefix}_ah = 0.0, ${prefix}_al = 0.0, ${prefix}_bh = 0.0, ${prefix}_bl = 0.0, ${prefix}_ch = 0.0, ${prefix}_cl = 0.0;`,
    `    if (${prefix}_hall == 5U) { ${prefix}_ah = 1.0; ${prefix}_bl = 1.0; }`,
    `    else if (${prefix}_hall == 1U) { ${prefix}_ah = 1.0; ${prefix}_cl = 1.0; }`,
    `    else if (${prefix}_hall == 3U) { ${prefix}_bh = 1.0; ${prefix}_cl = 1.0; }`,
    `    else if (${prefix}_hall == 2U) { ${prefix}_bh = 1.0; ${prefix}_al = 1.0; }`,
    `    else if (${prefix}_hall == 6U) { ${prefix}_ch = 1.0; ${prefix}_al = 1.0; }`,
    `    else if (${prefix}_hall == 4U) { ${prefix}_ch = 1.0; ${prefix}_bl = 1.0; }`,
  ];

  if (ahId !== undefined) lines.push(...renderSignalWrite(state, operation, operationIndex, 0, ahId, `${prefix}_ah`, layout, member));
  if (alId !== undefined) lines.push(...renderSignalWrite(state, operation, operationIndex, 1, alId, `${prefix}_al`, layout, member));
  if (bhId !== undefined) lines.push(...renderSignalWrite(state, operation, operationIndex, 2, bhId, `${prefix}_bh`, layout, member));
  if (blId !== undefined) lines.push(...renderSignalWrite(state, operation, operationIndex, 3, blId, `${prefix}_bl`, layout, member));
  if (chId !== undefined) lines.push(...renderSignalWrite(state, operation, operationIndex, 4, chId, `${prefix}_ch`, layout, member));
  if (clId !== undefined) lines.push(...renderSignalWrite(state, operation, operationIndex, 5, clId, `${prefix}_cl`, layout, member));

  return lines;
};


const signalBooleanExpression = (
  state: SemanticState,
  signalId: string,
  layout: XBStateLayout,
  member: string,
): string => {
  const storage = signalStorageExpression(state, signalId, layout, member);
  if (storage.signal.numericType.kind === 'boolean') {
    return storage.expression;
  }
  return `SM_XB_Truth(${signalRealExpression(state, signalId, layout, member)})`;
};

const inputBooleanExpressions = (
  state: SemanticState,
  operation: XBSemanticOperation,
  layout: XBStateLayout,
  member: string,
): string[] => operation.inputSignalIds.map((signalId) =>
  signalBooleanExpression(state, signalId, layout, member));

const emitAnd: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputs = inputBooleanExpressions(state, operation, layout, member);
  return emitSingleOutput(() => reduceExpression(inputs, '&&', 'true'))(state, operation, operationIndex, layout, member);
};

const emitOr: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputs = inputBooleanExpressions(state, operation, layout, member);
  return emitSingleOutput(() => reduceExpression(inputs, '||', 'false'))(state, operation, operationIndex, layout, member);
};

const emitNot: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputs = inputBooleanExpressions(state, operation, layout, member);
  const first = inputs[0] ?? 'false';
  return emitSingleOutput(() => `(!${first})`)(state, operation, operationIndex, layout, member);
};

const emitNand: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputs = inputBooleanExpressions(state, operation, layout, member);
  return emitSingleOutput(() => `(!${reduceExpression(inputs, '&&', 'true')})`)(state, operation, operationIndex, layout, member);
};

const emitNor: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputs = inputBooleanExpressions(state, operation, layout, member);
  return emitSingleOutput(() => `(!${reduceExpression(inputs, '||', 'false')})`)(state, operation, operationIndex, layout, member);
};

const emitXor: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputs = inputBooleanExpressions(state, operation, layout, member);
  return emitSingleOutput(() => `((${inputs.map((input) => `((${input}) ? 1 : 0)`).join(' + ') || '0'}) % 2)`)(state, operation, operationIndex, layout, member);
};

const bitwiseBinary = (operator: string): OperationEmitter =>
  emitSingleOutput((inputs) =>
    `SM_XB_BitcastU32ToI32(SM_XB_BitcastI32ToU32(SM_XB_ToInt32(${inputs[0] ?? '0.0'})) ${operator} SM_XB_BitcastI32ToU32(SM_XB_ToInt32(${inputs[1] ?? '0.0'})))`);
const emitBitwiseNot = emitSingleOutput((inputs) =>
  `SM_XB_BitcastU32ToI32(~SM_XB_BitcastI32ToU32(SM_XB_ToInt32(${inputs[0] ?? '0.0'})))`);
const emitShiftLeft = emitSingleOutput((inputs) =>
  `SM_XB_ShiftLeft32(${inputs[0] ?? '0.0'}, ${inputs[1] ?? '0.0'})`);
const emitShiftRight = emitSingleOutput((inputs) =>
  `SM_XB_ShiftRight32(${inputs[0] ?? '0.0'}, ${inputs[1] ?? '0.0'})`);

const emitSin = emitSingleOutput((inputs) => `sin(${inputs[0] ?? '0.0'})`);
const emitCos = emitSingleOutput((inputs) => `cos(${inputs[0] ?? '0.0'})`);
const emitTan = emitSingleOutput((inputs) => `tan(${inputs[0] ?? '0.0'})`);
const emitCot = emitSingleOutput((inputs) => `(1.0 / tan(${inputs[0] ?? '0.0'}))`);
const emitSec = emitSingleOutput((inputs) => `(1.0 / cos(${inputs[0] ?? '0.0'}))`);
const emitCosec = emitSingleOutput((inputs) => `(1.0 / sin(${inputs[0] ?? '0.0'}))`);
const emitAsin = emitSingleOutput((inputs) => `asin(${inputs[0] ?? '0.0'})`);
const emitAcos = emitSingleOutput((inputs) => `acos(${inputs[0] ?? '0.0'})`);
const emitAtan = emitSingleOutput((inputs) => `atan(${inputs[0] ?? '0.0'})`);
const emitAcot = emitSingleOutput((inputs) => `atan(1.0 / (${inputs[0] ?? '0.0'}))`);
const emitAsec = emitSingleOutput((inputs) => `acos(1.0 / (${inputs[0] ?? '0.0'}))`);
const emitAcosec = emitSingleOutput((inputs) => `asin(1.0 / (${inputs[0] ?? '0.0'}))`);
const emitSinh = emitSingleOutput((inputs) => `sinh(${inputs[0] ?? '0.0'})`);
const emitCosh = emitSingleOutput((inputs) => `cosh(${inputs[0] ?? '0.0'})`);
const emitTanh = emitSingleOutput((inputs) => `tanh(${inputs[0] ?? '0.0'})`);
const emitCoth = emitSingleOutput((inputs) => `(1.0 / tanh(${inputs[0] ?? '0.0'}))`);
const emitSech = emitSingleOutput((inputs) => `(1.0 / cosh(${inputs[0] ?? '0.0'}))`);
const emitCosech = emitSingleOutput((inputs) => `(1.0 / sinh(${inputs[0] ?? '0.0'}))`);
const emitAsinh = emitSingleOutput((inputs) => `asinh(${inputs[0] ?? '0.0'})`);
const emitAcosh = emitSingleOutput((inputs) => `acosh(${inputs[0] ?? '0.0'})`);
const emitAtanh = emitSingleOutput((inputs) => `atanh(${inputs[0] ?? '0.0'})`);
const emitAcoth = emitSingleOutput((inputs) => `atanh(1.0 / (${inputs[0] ?? '0.0'}))`);
const emitAsech = emitSingleOutput((inputs) => `acosh(1.0 / (${inputs[0] ?? '0.0'}))`);
const emitAcosech = emitSingleOutput((inputs) => `asinh(1.0 / (${inputs[0] ?? '0.0'}))`);

/**
 * Selector blocks (SWITCH, IF_ELSE): the control/condition is the first element of its input, the selected data input
 * passes element-wise (a one-element data input broadcasts), as the interpreter does.
 */
const emitSelector = (
  scalarEmitter: OperationEmitter,
  controlInputIndex: number,
  expression: (control: string, first: string, second: string, operation: XBSemanticOperation) => string,
  dataInputIndexes: readonly [number, number],
): OperationEmitter => (state, operation, operationIndex, layout, member) => {
  const outputId = operation.outputSignalIds[0];
  if (outputId === undefined) return [];
  const count = requireSignal(state, outputId).elementCount;
  if (count <= 1) return scalarEmitter(state, operation, operationIndex, layout, member);
  const idx = `xb_sel_${operationIndex}_i`;
  const control = operation.inputSignalIds[controlInputIndex];
  const first = operation.inputSignalIds[dataInputIndexes[0]];
  const second = operation.inputSignalIds[dataInputIndexes[1]];
  const at = (id: string | undefined) => id === undefined
    ? '0.0'
    : broadcastElementExpression(state, id, count, layout, member, idx);
  return [
    '    {',
    `        for (uint32_t ${idx} = 0U; ${idx} < ${count}U; ++${idx}) {`,
    ...renderSignalElementWrite(state, operation, operationIndex, 0, outputId, idx,
      expression(
        control === undefined ? '0.0' : signalElementRealExpression(state, control, layout, member, '0U'),
        at(first),
        at(second),
        operation,
      ), layout, member),
    '        }',
    '    }',
  ];
};

const emitSwitchScalar: OperationEmitter = (...args) => emitSingleOutput((inputs, operation) =>
  switchExpression(inputs[1] ?? '0.0', inputs[0] ?? '0.0', inputs[2] ?? '0.0', operation))(...args);

const switchExpression = (control: string, first: string, second: string, operation: XBSemanticOperation): string => {
  const threshold = cNumber(scalarParameter(operation, ['threshold', 'Threshold'], 0));
  const criteriaValue = operation.parameters.criteria;
  if (criteriaValue === 'u2 ~= 0') return `((${control}) != 0.0 ? (${first}) : (${second}))`;
  const criteria = criteriaValue === '<' || criteriaValue === '<='
    ? criteriaValue
    : (criteriaValue === '>' || criteriaValue === 'u2 > Threshold' ? '>' : '>=');
  return `((${control}) ${criteria} ${threshold} ? (${first}) : (${second}))`;
};
const emitSwitchCurrent: OperationEmitter = (...args) =>
  emitSelector(emitSwitchScalar, 1, switchExpression, [0, 2])(...args);
// Held side: the control decision comes from the snapshot of the control input at the major step.
const emitSwitchHeld: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const held = `${heldSnapshotName(operationIndex)}[0]`;
  const scalar: OperationEmitter = (...args) => emitSingleOutput((inputs, op) =>
    switchExpression(held, inputs[0] ?? '0.0', inputs[2] ?? '0.0', op))(...args);
  return emitSelector(scalar, 1, (_control, first, second, op) => switchExpression(held, first, second, op), [0, 2])(
    state, operation, operationIndex, layout, member);
};
const emitSwitch: OperationEmitter = (...args) => (heldModeStage ? emitSwitchHeld : emitSwitchCurrent)(...args);

const ifElseExpression = (cond: string, trueVal: string, falseVal: string, operation: XBSemanticOperation): string => {
  const thresholdParam = operation.parameters.threshold ?? operation.parameters.Threshold;
  if (thresholdParam !== undefined && thresholdParam !== null) {
    const threshold = cNumber(Number(thresholdParam));
    return `((SM_XB_Truth(${cond}) && (${cond}) >= ${threshold}) ? (${trueVal}) : (${falseVal}))`;
  }
  return `(SM_XB_Truth(${cond}) ? (${trueVal}) : (${falseVal}))`;
};
const emitIfElse: OperationEmitter = (...args) =>
  emitSelector(emitIfElseScalar, 0, ifElseExpression, [1, 2])(...args);

const emitIfElseScalar: OperationEmitter = (...args) => emitSingleOutput((inputs, operation) =>
  ifElseExpression(inputs[0] ?? '0.0', inputs[1] ?? '0.0', inputs[2] ?? '0.0', operation))(...args);

const emitConversion: OperationEmitter = (
  state,
  operation,
  operationIndex,
  layout,
  member,
) => {
  const conversion = operation.conversion;
  if (conversion === null) {
    throw new Error(
      `X-Bridges conversion operation '${operation.id}' lacks conversion IR`,
    );
  }
  const inputSignalId = operation.inputSignalIds[0];
  if (inputSignalId === undefined) {
    throw new Error(
      `X-Bridges conversion operation '${operation.id}' lacks an input`,
    );
  }
  const dataOutputId = operation.outputSignalIds.find((signalId) =>
    state.xBridges!.signals[signalId]?.portId === 'y')
    ?? (operation.outputSignalIds.length === 1
      ? operation.outputSignalIds[0]
      : undefined);
  if (dataOutputId === undefined) {
    throw new Error(
      `X-Bridges conversion operation '${operation.id}' lacks a y output`,
    );
  }
  let input = signalRealExpression(state, inputSignalId, layout, member);
  let reinterpretationSidecars: { validity: string; real: string } | null = null;
  if (conversion.mode === 'stored-integer-reinterpretation') {
    const storage = signalStorageExpression(
      state,
      inputSignalId,
      layout,
      member,
    );
    if (storage.signal.numericType.kind !== 'fixed') {
      throw new Error(
        `X-Bridges conversion operation '${operation.id}' requires stored-integer input metadata`,
      );
    }
    reinterpretationSidecars = fixedSignalSidecarExpressions(
      storage.signal,
      layout,
      member,
    );
    input = conversion.destinationType.kind === 'fixed'
      ? `ldexp((double)(${storage.expression}), ${-conversion.destinationType.fractionLength})`
      : `(double)(${storage.expression})`;
  }
  const resultName = `xb_conversion_${operationIndex}`;
  const errorField = layout.errorFields.get(operation.id);
  const dataSignal = requireScalarSignal(state, dataOutputId);
  const dataField = layout.signalFields.get(dataOutputId);
  if (dataField === undefined || errorField === undefined) {
    throw new Error(
      `X-Bridges conversion operation '${operation.id}' lacks generated storage`,
    );
  }
  const call = renderConversionCall(operation).replace(/\bvalue\b/g, input);
  const resultLines = reinterpretationSidecars === null
    ? [`    const SM_XB_NumericResult_t ${resultName} = ${call};`]
    : [
        `    SM_XB_NumericResult_t ${resultName};`,
        `    if (${reinterpretationSidecars.validity}) {`,
        `        ${resultName} = ${call};`,
        '    } else {',
        `        ${resultName}.real_value = ${reinterpretationSidecars.real};`,
        `        ${resultName}.stored_integer = INT64_C(0);`,
        `        ${resultName}.quantization_error = 0.0;`,
        `        ${resultName}.fault = SM_isfinite(${reinterpretationSidecars.real})`,
        '            ? SM_XB_FAULT_OVERFLOW',
        '            : SM_XB_FAULT_NON_FINITE;',
        `        ${resultName}.has_stored_integer = false;`,
        '    }',
      ];
  const dataWriteLines = dataSignal.numericType.kind === 'fixed'
    ? (() => {
        const sidecars = fixedSignalSidecarExpressions(
          dataSignal,
          layout,
          member,
        );
        return [
          `    if (${resultName}.fault != SM_XB_FAULT_NONE) {`,
          `        instance->${member}.${dataField} = (${numericCType(dataSignal.numericType)})0;`,
          `        ${sidecars.validity} = false;`,
          `        ${sidecars.real} = 0.0;`,
          '    } else {',
          `        instance->${member}.${dataField} = (${numericCType(dataSignal.numericType)})${resultName}.stored_integer;`,
          `        ${sidecars.validity} = ${resultName}.has_stored_integer;`,
          `        ${sidecars.real} = ${resultName}.real_value;`,
          '    }',
        ];
      })()
    : [
        `    instance->${member}.${dataField} = ${resultName}.fault == SM_XB_FAULT_NONE ? (${numericCType(dataSignal.numericType)})${resultName}.${convertedStorageMember(dataSignal.numericType)} : (${numericCType(dataSignal.numericType)})0;`,
      ];
  const linesOut: string[] = [
    ...resultLines,
    ...dataWriteLines,
    `    instance->${member}.${errorField} = ${resultName}.fault != SM_XB_FAULT_NONE;`,
  ];
  operation.outputSignalIds.forEach((signalId, outputIndex) => {
    if (signalId === dataOutputId) return;
    linesOut.push(...renderSignalWrite(
      state,
      operation,
      operationIndex,
      outputIndex + 1,
      signalId,
      `${resultName}.quantization_error`,
      layout,
      member,
    ));
  });
  if (state.xBridges!.policy.numericFault === 'escalate') {
    linesOut.push(
      `    if (${resultName}.fault != SM_XB_FAULT_NONE) {`,
      '        instance->error_status = SM_ERR_XBRIDGES_NUMERIC;',
      '    }',
    );
  }
  return linesOut;
};

const emitDataTypeConversion: OperationEmitter = (...args) =>
  emitConversion(...args);
const emitNumericRepresentation: OperationEmitter = (...args) =>
  emitConversion(...args);
const emitDelayLifecycleStub: OperationEmitter = (state, operation, operationIndex, layout, member) =>
  operation.stateful ? [] : emitSingleOutput((inputs) => inputs[0] ?? '0.0')(state, operation, operationIndex, layout, member);
const emitUnitDelayLifecycleStub: OperationEmitter = () => [];
const emitMemoryLifecycleStub: OperationEmitter = () => [];
const emitDiscreteIntegratorLifecycleStub: OperationEmitter = () => [];
const emitContinuousIntegratorLifecycleStub: OperationEmitter = () => [];
const emitIntegratorLifecycleStub: OperationEmitter = () => [];
const emitBasicPidLifecycleStub: OperationEmitter = () => [];
const emitPidControllerLifecycleStub: OperationEmitter = () => [];
const emitLowPassLifecycleStub: OperationEmitter = () => [];
const emitHighPassLifecycleStub: OperationEmitter = () => [];
const emitMovingAverageLifecycleStub: OperationEmitter = () => [];
const emitTransferFunctionLifecycleStub: OperationEmitter = () => [];
const emitStateSpaceLifecycleStub: OperationEmitter = () => [];

const emitMux: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const outputId = operation.outputSignalIds[0];
  if (outputId === undefined || operation.inputSignalIds.length === 0) return [];
  const pieces: string[] = ['    {'];
  let offset = 0;
  for (const inputId of operation.inputSignalIds) {
    const inputSignal = requireSignal(state, inputId);
    pieces.push(
      `        for (uint32_t xb_index = 0U; xb_index < ${inputSignal.elementCount}U; ++xb_index) {`,
      ...renderSignalElementWrite(
        state, operation, operationIndex, 0, outputId,
        `${offset}U + xb_index`,
        signalElementRealExpression(state, inputId, layout, member, 'xb_index'),
        layout, member,
      ).map((line) => `    ${line}`),
      '        }',
    );
    offset += inputSignal.elementCount;
  }
  pieces.push('    }');
  return pieces;
};

const emitDemux: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const inputId = operation.inputSignalIds[0];
  if (inputId === undefined || operation.outputSignalIds.length === 0) return [];
  const inputSignal = requireSignal(state, inputId);
  const outputCount = operation.outputSignalIds.length;
  const elementsPerOutput = Math.max(1, Math.floor(inputSignal.elementCount / outputCount));
  const requiredLength = outputCount * elementsPerOutput;
  const needsGuard = inputSignal.elementCount < requiredLength;
  const pieces: string[] = ['    {'];
  operation.outputSignalIds.forEach((outputId, idx) => {
    const offset = idx * elementsPerOutput;
    const indexExpr = `${offset}U + xb_index`;
    pieces.push(
      `        for (uint32_t xb_index = 0U; xb_index < ${elementsPerOutput}U; ++xb_index) {`,
      ...renderSignalElementWrite(
        state, operation, operationIndex, idx, outputId,
        'xb_index',
        needsGuard
          ? `(((${indexExpr}) < ${inputSignal.elementCount}U) ? ${signalElementRealExpression(state, inputId, layout, member, indexExpr)} : (${inputSignal.elementCount === 1 ? signalElementRealExpression(state, inputId, layout, member, '0U') : '0.0'}))`
          : signalElementRealExpression(state, inputId, layout, member, indexExpr),
        layout, member,
      ).map((line) => `    ${line}`),
      '        }',
    );
  });
  pieces.push('    }');
  return pieces;
};

// Relay with hysteresis (Simulink): direct feedthrough - the output of tick k follows the input of tick k and the
// state of the previous tick (XBV-163); the state update stays in the discrete state updates.
const emitRelay: OperationEmitter = (state, operation, operationIndex, layout, member) => {
  const onSlot = stateSlotForRole(operation, 'current_on');
  const outputSignalId = operation.outputSignalIds[0];
  const inputSignalId = operation.inputSignalIds[0];
  if (onSlot !== undefined && outputSignalId !== undefined && inputSignalId !== undefined) {
    const u = signalElementRealExpression(state, inputSignalId, layout, member, '0U');
    const prev_on = stateSlotElementRealExpression(onSlot, layout, member, '0U');
    const switchOn = cNumber(scalarParameter(operation, ['switchOn'], 1));
    const switchOff = cNumber(scalarParameter(operation, ['switchOff'], 0));
    // In C, boolean is typically 1 or 0, but it might be bool if stdbool.h is included.
    // We'll write an expression that evaluates to 1.0 or 0.0 based on the numeric type.
    const onValue = cNumber(scalarParameter(operation, ['onValue'], 1));
    const offValue = cNumber(scalarParameter(operation, ['offValue'], 0));
    const current_on = `(${u} >= ${switchOn} || (${prev_on} != 0.0 && ${u} > ${switchOff})) ? (${onValue}) : (${offValue})`;
    return [...renderSignalWrite(state, operation, operationIndex, 0, outputSignalId, current_on, layout, member)];
  }
  return [];
};

const OPERATION_EMITTERS: Readonly<Record<string, OperationEmitter>> = {
  Constant: emitConstant,
  Inport: emitInport,
  Outport: emitOutport,
  Step: emitStep,
  Sum: emitSum,
  SUM_JUNCTION: emitSumJunction,
  GAIN: emitGain,
  PRODUCT: emitProduct,
  VectorAdd: emitVectorElementwiseSum,
  VectorSub: emitVectorElementwiseSubtract,
  VectorMul: emitVectorElementwiseProduct,
  VectorDiv: emitVectorElementwiseDivide,
  VectorPow: emitVectorElementwisePower,
  SumElements: emitSumElements,
  Mean: emitMean,
  Max: emitMax,
  IdentityMatrix: emitIdentityMatrix,
  UnaryNeg: emitNegate,
  Abs: emitAbsolute,
  SATURATION: emitSaturation,
  DEADZONE: emitDeadzone,
  MatrixMul: emitMatrixMultiply,
  Transpose: emitTranspose,
  MatrixConcat: emitMatrixConcat,
  MatrixDiag: emitMatrixDiag,
  DiagExtract: emitMatrixDiag,
  ExtractDiag: emitMatrixDiag,
  Diag: emitMatrixDiag,
  SubMatrix: emitSubMatrix,
  MatrixSolve: emitMatrixSolve,
  CLARKE_TRANSFORM: emitClarke,
  PARK_TRANSFORM: emitPark,
  INVERSE_PARK: emitInversePark,
  INVERSE_CLARKE: emitInverseClarke,
  AND: emitAnd,
  OR: emitOr,
  NOT: emitNot,
  NAND: emitNand,
  NOR: emitNor,
  XOR: emitXor,
  BitwiseAND: bitwiseBinary('&'),
  BitwiseOR: bitwiseBinary('|'),
  BitwiseXOR: bitwiseBinary('^'),
  BitwiseNOT: emitBitwiseNot,
  ShiftLeft: emitShiftLeft,
  ShiftRight: emitShiftRight,
  SWITCH: emitSwitch,
  IF_ELSE: emitIfElse,
  MUX: emitMux,
  DEMUX: emitDemux,
  SIN: emitSin,
  COS: emitCos,
  TAN: emitTan,
  COT: emitCot,
  SEC: emitSec,
  COSEC: emitCosec,
  ASIN: emitAsin,
  ACOS: emitAcos,
  ATAN: emitAtan,
  ACOT: emitAcot,
  ASEC: emitAsec,
  ACOSEC: emitAcosec,
  SINH: emitSinh,
  COSH: emitCosh,
  TANH: emitTanh,
  COTH: emitCoth,
  SECH: emitSech,
  COSECH: emitCosech,
  ASINH: emitAsinh,
  ACOSH: emitAcosh,
  ATANH: emitAtanh,
  ACOTH: emitAcoth,
  ASECH: emitAsech,
  ACOSECH: emitAcosech,
  TERMINATOR: emitTerminator,
  DATA_TYPE_CONVERSION: emitDataTypeConversion,
  NUMERIC_REPRESENTATION: emitNumericRepresentation,
  DELAY: emitDelayLifecycleStub,
  UNIT_DELAY: emitUnitDelayLifecycleStub,
  MEMORY: emitMemoryLifecycleStub,
  INTEGRATOR_DISCRETE: emitDiscreteIntegratorLifecycleStub,
  INTEGRATOR_CONTINUOUS: emitContinuousIntegratorLifecycleStub,
  Integrator: emitIntegratorLifecycleStub,
  PID_BASIC: emitBasicPidLifecycleStub,
  PID_CONTROLLER: emitPidControllerLifecycleStub,
  LOW_PASS_FILTER: emitLowPassLifecycleStub,
  HIGH_PASS_FILTER: emitHighPassLifecycleStub,
  MOVING_AVERAGE: emitMovingAverageLifecycleStub,
  DISCRETE_TRANSFER_FUNCTION: emitTransferFunctionLifecycleStub,
  STATE_SPACE: emitStateSpaceLifecycleStub,
  WHITE_NOISE: () => [],
  BAND_LIMITED_NOISE: () => [],
  RELAY: emitRelay,
  RATE_LIMITER: () => [],
  KALMAN_FILTER: () => [],
  EXTENDED_KALMAN_FILTER: () => [],
  LMS_ADAPTIVE_FILTER: () => [],
  Clock: emitClock,
  CLOCK: emitClock,
  SIX_STEP_COMMUTATION: emitSixStepCommutation,
  DFlipFlop: () => [],
  JKFlipFlop: () => [],
  Counter: () => [],
  Register: () => [],
  WaveformGen: emitWaveformGen,
  WAVEFORM_GEN: emitWaveformGen,
};

const renderEKFExpression = (
  expr: string,
  xVarName: string,
  uVarName: string,
): string => {
  let cExpr = expr;
  cExpr = cExpr.replace(/\bx(\d+)\b/g, (_, idx) => `${xVarName}[${parseInt(idx, 10) - 1}]`);
  cExpr = cExpr.replace(/\bu(\d+)\b/g, (_, idx) => `${uVarName}[${parseInt(idx, 10) - 1}]`);
  return cExpr;
};

const operationEmitter = (operation: XBSemanticOperation): OperationEmitter => {
  const emitter = OPERATION_EMITTERS[operation.type];
  if (emitter === undefined) {
    throw new Error(
      `X-Bridges operation '${operation.id}' has unsupported type '${operation.type}'`,
    );
  }
  return (state, op, operationIndex, layout, member) =>
    withCompute(state, op, () => [...emitter(state, op, operationIndex, layout, member)]);
};

const renderVariableCast = (
  type: string,
): string => {
  switch (type) {
    case 'bool':
    case 'boolean': return 'bool';
    case 'int8': return 'int8_t';
    case 'uint8': return 'uint8_t';
    case 'int16': return 'int16_t';
    case 'uint16': return 'uint16_t';
    case 'int32': return 'int32_t';
    case 'uint32': return 'uint32_t';
    case 'double':
    case 'float64': return 'double';
    case 'float':
    case 'float32':
    default:
      return 'float';
  }
};

const nativeSignalCType = (type: XBNumericType): string | null => {
  if (type.kind === 'boolean') return 'bool';
  if (type.kind === 'fixed') return null;
  const precision = type.kind === 'float' ? type.precision : type.kind;
  return precision === 'float64' ? 'double' : 'float';
};

const renderMappedOutputExpression = (
  state: SemanticState,
  mapping: XBSemanticMapping,
  signalId: string,
  layout: XBStateLayout,
  member: string,
): string => {
  const storage = signalStorageExpression(state, signalId, layout, member);
  const destinationType = renderVariableCast(
    mapping.variable?.semanticType ?? mapping.numericType.kind,
  );
  const sourceType = nativeSignalCType(storage.signal.numericType);
  if (sourceType !== null) {
    return `(${destinationType})(${storage.expression})`;
  }
  return `(${destinationType})(${signalRealExpression(
    state,
    signalId,
    layout,
    member,
  )})`;
};

const BITWISE_OPERATION_TYPES = new Set([
  'BitwiseAND',
  'BitwiseOR',
  'BitwiseXOR',
  'BitwiseNOT',
  'ShiftLeft',
  'ShiftRight',
]);

const BITWISE_HELPERS = `static int32_t SM_XB_BitcastU32ToI32(uint32_t value)
{
    int32_t result;
    (void)memcpy(&result, &value, sizeof(result));
    return result;
}

static uint32_t SM_XB_BitcastI32ToU32(int32_t value)
{
    uint32_t result;
    (void)memcpy(&result, &value, sizeof(result));
    return result;
}

static int32_t SM_XB_ToInt32(double value)
{
    uint32_t bits = 0U;
    if (SM_isfinite(value) && (value != 0.0)) {
        double residue = fmod(trunc(value), 4294967296.0);
        if (residue < 0.0) {
            residue += 4294967296.0;
        }
        bits = (uint32_t)residue;
    }
    return SM_XB_BitcastU32ToI32(bits);
}`;

const shiftLeftStatements = (indent: string): string => [
  'if (count < 32.0) {',
  '    pattern = bits << (uint32_t)count;',
  '}',
].map((line) => `${indent}${line}`).join('\n');
const shiftRightStatements = (indent: string): string => [
  'if (count >= 32.0) {',
  '    pattern = negative ? UINT32_MAX : 0U;',
  '} else if (count < 1.0) {',
  '    pattern = bits;',
  '} else {',
  '    pattern = bits >> (uint32_t)count;',
  '    if (negative) {',
  '        pattern |= UINT32_MAX << (32U - (uint32_t)count);',
  '    }',
  '}',
].map((line) => `${indent}${line}`).join('\n');
// XBV-172: a non-finite operand yields NaN (the numeric fault of D11 is raised when the non-finite result is published),
// not ToInt32(Inf) = 0; the canvas raises a block error for it.
const shiftHelper = (name: string, left: boolean): string => `static double ${name}(double value, double amount)
{
    double result = (double)NAN;
    if (SM_isfinite(value) && SM_isfinite(amount)) {
        const uint32_t bits = SM_XB_BitcastI32ToU32(SM_XB_ToInt32(value));
        const bool negative = ((bits & 0x80000000U) != 0U);
        uint32_t pattern = 0U;
        double count = trunc(amount);
        if (count < 0.0) {
            count = -count;
${left ? shiftRightStatements('            ') : shiftLeftStatements('            ')}
        } else {
${left ? shiftLeftStatements('            ') : shiftRightStatements('            ')}
        }
        result = (double)SM_XB_BitcastU32ToI32(pattern);
    }
    return result;
}`;
const SHIFT_LEFT_HELPER = shiftHelper('SM_XB_ShiftLeft32', true);
const SHIFT_RIGHT_HELPER = shiftHelper('SM_XB_ShiftRight32', false);

const stateSlotField = (
  slot: XBSemanticStateSlot,
  layout: XBStateLayout,
): string => {
  const field = layout.slotFields.get(slot.id);
  if (field === undefined) {
    throw new Error(`X-Bridges state slot '${slot.id}' lacks generated storage`);
  }
  return field;
};

const stateSlotRealExpression = (
  slot: XBSemanticStateSlot,
  layout: XBStateLayout,
  member: string,
): string => {
  const field = `instance->${member}.${stateSlotField(slot, layout)}`;
  return slot.numericType.kind === 'fixed'
    ? (f32Mode
      ? `((float)ldexp((${keepDouble()})(${field}), ${-slot.numericType.fractionLength}))`
      : `ldexp((double)(${field}), ${-slot.numericType.fractionLength})`)
    : slot.numericType.kind === 'boolean'
      ? `((${field}) ? 1.0 : 0.0)`
      : nativeRead(field, slot.numericType);
};

const stateSlotElementRealExpression = (
  slot: XBSemanticStateSlot,
  layout: XBStateLayout,
  member: string,
  index: string,
): string => {
  const field = slot.shape.kind === 'matrix'
    ? `instance->${member}.${stateSlotField(slot, layout)}[(${index}) / ${slot.shape.columns}U][(${index}) % ${slot.shape.columns}U]`
    : slot.shape.kind === 'vector'
      ? `instance->${member}.${stateSlotField(slot, layout)}[${index}]`
      : `instance->${member}.${stateSlotField(slot, layout)}`;
  return slot.numericType.kind === 'fixed'
    ? (f32Mode
      ? `((float)ldexp((${keepDouble()})(${field}), ${-slot.numericType.fractionLength}))`
      : `ldexp((double)(${field}), ${-slot.numericType.fractionLength})`)
    : slot.numericType.kind === 'boolean'
      ? `((${field}) ? 1.0 : 0.0)`
      : nativeRead(field, slot.numericType);
};

/** Temporary type of a state write: double (legacy); float in float32 mode unless the slot itself is float64. */
const stateTempType = (slot: XBSemanticStateSlot): string =>
  (f32Mode && floatPrecisionOf(slot.numericType) === 'float64' ? F32_KEEP_DOUBLE : 'double');

/** SM_isfinite for a value of `stateTempType(slot)`. */
const stateFiniteTest = (slot: XBSemanticStateSlot): string =>
  (floatPrecisionOf(slot.numericType) === 'float64' ? keepDoubleCall('SM_isfinite') : 'SM_isfinite');

const renderStateSlotElementAssignment = (
  state: SemanticState,
  slot: XBSemanticStateSlot,
  index: string,
  expression: string,
  layout: XBStateLayout,
  member: string,
  name: string,
  errorField: string | undefined = undefined,
  operation: XBSemanticOperation | null = null,
): string[] => {
  const field = slot.shape.kind === 'matrix'
    ? `instance->${member}.${stateSlotField(slot, layout)}[(${index}) / ${slot.shape.columns}U][(${index}) % ${slot.shape.columns}U]`
    : slot.shape.kind === 'vector'
      ? `instance->${member}.${stateSlotField(slot, layout)}[${index}]`
      : `instance->${member}.${stateSlotField(slot, layout)}`;
  const faultLines = [
    ...(errorField === undefined ? [] : [`        instance->${member}.${errorField} = true;`]),
    ...(state.xBridges!.policy.numericFault === 'escalate'
      ? ['        instance->error_status = SM_ERR_XBRIDGES_NUMERIC;']
      : []),
  ];
  if (slot.numericType.kind !== 'fixed') {
    const value = `xb_state_${toCIdentifier(name)}_value`;
    return [
      `    const ${stateTempType(slot)} ${value} = (${stateTempType(slot)})(${expression});`,
      `    if (!${stateFiniteTest(slot)}(${value})) {`, ...faultLines, '    } else {',
      `        ${field} = (${numericCType(slot.numericType)})${value};`, '    }',
    ];
  }
  const result = `xb_state_${toCIdentifier(name)}`;
  return [
    `    const SM_XB_NumericResult_t ${result} = ${defaultConversionCall(expression, slot.numericType, operation)};`,
    `    if (${result}.fault != SM_XB_FAULT_NONE) {`, ...faultLines, '    } else {',
    `        ${field} = (${numericCType(slot.numericType)})${result}.stored_integer;`, '    }',
  ];
};

const renderStateSlotAssignment = (
  state: SemanticState,
  slot: XBSemanticStateSlot,
  expression: string,
  layout: XBStateLayout,
  member: string,
  name: string,
  errorField: string | undefined = undefined,
  operation: XBSemanticOperation | null = null,
): string[] => {
  const field = `instance->${member}.${stateSlotField(slot, layout)}`;
  const faultLines = [
    ...(errorField === undefined ? [] : [`        instance->${member}.${errorField} = true;`]),
    ...(state.xBridges!.policy.numericFault === 'escalate'
      ? ['        instance->error_status = SM_ERR_XBRIDGES_NUMERIC;']
      : []),
  ];
  if (slot.numericType.kind === 'boolean') {
    const value = `xb_state_${toCIdentifier(name)}_value`;
    return [
      `    const bool ${value} = (${expression});`,
      `    ${field} = ${value};`,
    ];
  }
  if (slot.numericType.kind !== 'fixed') {
    const value = `xb_state_${toCIdentifier(name)}_value`;
    return [
      `    const ${stateTempType(slot)} ${value} = (${stateTempType(slot)})(${expression});`,
      `    if (!${stateFiniteTest(slot)}(${value})) {`, ...faultLines, '    } else {',
      `        ${field} = (${numericCType(slot.numericType)})${value};`, '    }',
    ];
  }
  const result = `xb_state_${toCIdentifier(name)}`;
  return [
    `    const SM_XB_NumericResult_t ${result} = ${defaultConversionCall(expression, slot.numericType, operation)};`,
    `    if (${result}.fault != SM_XB_FAULT_NONE) {`, ...faultLines, '    } else {',
    `        ${field} = (${numericCType(slot.numericType)})${result}.stored_integer;`, '    }',
  ];
};

const stateSlotForRole = (
  operation: XBSemanticOperation,
  role: string,
) => (operation.state?.slots ?? []).find((slot) => slot.role === role);

/** The decision of the anti-windup moves on by one step; a disabled block holds it, as its states. */
const renderClampUpdates = (state: SemanticState, operation: XBSemanticOperation, layout: XBStateLayout, member: string): string[] => {
  const now = stateSlotForRole(operation, 'clamp_now');
  const held = stateSlotForRole(operation, 'clamp_held');
  if (now === undefined || held === undefined) return [];
  const identifier = toCIdentifier(operation.id);
  const assign = (slot: typeof now, expression: string, role: string) =>
    renderStateSlotAssignment(state, slot, expression, layout, member, `${operation.id}_${role}_update`, layout.errorFields.get(operation.id), operation);
  return [
    `        if ((xb_pid_${identifier}_reset > 0.5) || (xb_pid_${identifier}_enabled >= 0.5)) {`,
    ...assign(held, stateSlotRealExpression(now, layout, member), 'clamp_held'),
    ...assign(now, `xb_pid_${identifier}_clamp`, 'clamp_now'),
    '        }',
  ];
};

const renderPIDComputation = (
  state: SemanticState,
  operation: XBSemanticOperation,
  layout: XBStateLayout,
  member: string,
): string[] => {
  const iSlot = stateSlotForRole(operation, 'i_state');
  const dSlot = stateSlotForRole(operation, 'd_state');
  const lastESlot = stateSlotForRole(operation, 'last_e');
  // PID_CONTROLLER ports r, y, enable, reset are looked up by id (the builder orders ports by id).
  const portInput = (portId: string) => operation.inputSignalIds.find(
    (signalId) => state.xBridges!.signals[signalId]?.portId === portId);
  const isController = operation.type === 'PID_CONTROLLER';
  const [errorId, enableId, resetId] = isController
    ? [portInput('r'), portInput('enable'), portInput('reset')]
    : operation.inputSignalIds;
  const feedbackId = isController ? portInput('y') : undefined;
  if (iSlot === undefined || dSlot === undefined || lastESlot === undefined
    || errorId === undefined || enableId === undefined || resetId === undefined
    || (isController && feedbackId === undefined)) {
    throw new Error(`X-Bridges ${operation.type} '${operation.id}' requires its error/reference, enable, reset, i_state, d_state, and last_e`);
  }
  const errorExpression = feedbackId === undefined
    ? signalRealExpression(state, errorId, layout, member)
    : `(${signalRealExpression(state, errorId, layout, member)}) - (${signalRealExpression(state, feedbackId, layout, member)})`;
  const identifier = toCIdentifier(operation.id);
  const e = `xb_pid_${identifier}_e`;
  const enabled = `xb_pid_${identifier}_enabled`;
  const reset = `xb_pid_${identifier}_reset`;
  const i = `xb_pid_${identifier}_i`;
  const d = `xb_pid_${identifier}_d`;
  const lastE = `xb_pid_${identifier}_last_e`;
  const derivative = `xb_pid_${identifier}_derivative`;
  const unlimited = `xb_pid_${identifier}_unlimited`;
  const output = `xb_pid_${identifier}_output`;
  const pTerm = `xb_pid_${identifier}_p_term`;
  const iTerm = `xb_pid_${identifier}_i_term`;
  const dTerm = `xb_pid_${identifier}_d_term`;
  const kp = cNumber(scalarParameter(operation, ['Kp', 'kp'], 1));
  const ki = cNumber(scalarParameter(operation, ['Ki', 'ki'], 0));
  const kd = cNumber(scalarParameter(operation, ['Kd', 'kd'], 0));
  const n = cNumber(scalarParameter(operation, ['N', 'n'], 100));
  const dt = cNumber(operation.pidParameters?.sampleTime
    ?? scalarParameter(operation, ['sampleTime', 'dt'], 1));
  // (1 + N dt), (2 + N dt), (2 - N dt) are constants of the block: double arithmetic, rounded once in float32 mode (D26 rule 6)
  const pidN = Number(scalarParameter(operation, ['N', 'n'], 100));
  const pidDt = Number(operation.pidParameters?.sampleTime ?? scalarParameter(operation, ['sampleTime', 'dt'], 1));
  const denPlus1 = derivedConstant(1 + pidN * pidDt, `(1.0 + (${n}) * (${dt}))`);
  const denPlus2 = derivedConstant(2 + pidN * pidDt, `(2.0 + (${n}) * (${dt}))`);
  const denMinus2 = derivedConstant(2 - pidN * pidDt, `(2.0 - (${n}) * (${dt}))`);
  const minimum = cNumber(scalarParameter(operation, ['min', 'minimum'], -100));
  const maximum = cNumber(scalarParameter(operation, ['max', 'maximum'], 100));
  const mode = operation.parameters.mode;
  const methodKey = String(operation.pidParameters?.method ?? operation.parameters.method ?? '')
    .toLowerCase().replace(/[_\s-]/g, '');
  const method = methodKey === 'forwardeuler'
    ? 'forward_euler'
    : (methodKey === 'backwardeuler' ? 'backward_euler' : operation.parameters.method);
  if (isController) {
    // Canvas PID_CONTROLLER (setpoint weights beta, gamma; filtered derivative per method; same as the interpreter).
    const r = signalRealExpression(state, errorId, layout, member);
    const yFeedback = signalRealExpression(state, feedbackId!, layout, member);
    const beta = cNumber(operation.pidParameters?.beta ?? scalarParameter(operation, ['beta', 'b'], 1));
    const gamma = cNumber(operation.pidParameters?.gamma ?? scalarParameter(operation, ['gamma', 'c'], 0));
    const structure = typeof mode === 'string' && ['P', 'PI', 'PD', 'PID'].includes(mode) ? mode : 'PID';
    // Sample time <= 0 (canvas continuous form): forward-Euler update of the ODE states whatever the method (as the interpreter).
    const rawSampleTime = operation.parameters.sampleTime;
    const continuousForm = typeof rawSampleTime !== 'number' || !(rawSampleTime > 0);
    const kind = continuousForm || methodKey === 'forwardeuler'
      ? 'forward'
      : (methodKey === 'backwardeuler' ? 'backward' : 'tustin');
    const ed = `xb_pid_${identifier}_ed`;
    const iOut = `xb_pid_${identifier}_i_out`;
    const errorOut = `xb_pid_${identifier}_error`;
    const prevI = stateSlotRealExpression(iSlot, layout, member);
    // Continuous form (Simulink): the decision of the anti-windup acts one step later.
    const clampSlot = stateSlotForRole(operation, 'clamp_now');
    const clamp = `xb_pid_${identifier}_clamp`;
    const beyond = `((${ki}) != 0.0) && (((${unlimited} > ${maximum}) && (${e} > 0.0)) || ((${unlimited} < ${minimum}) && (${e} < 0.0)))`;
    const hasI = structure === 'PI' || structure === 'PID';
    const hasD = structure === 'PD' || structure === 'PID';
    const resetDerivative = (input: string, resetKind: 'forward' | 'backward' | 'tustin'): string => resetKind === 'forward'
      ? `(${kd}) * (${n}) * ${input}`
      : resetKind === 'backward'
        ? `((${kd}) * (${n}) * ${input}) / ${denPlus1}`
        : `(2.0 * (${kd}) * (${n}) * ${input}) / ${denPlus2}`;
    const integralStep = !hasI ? []
      : kind === 'forward' ? [`            ${i} = ${iOut} + (${ki}) * ${e} * (${dt});`]
        : kind === 'backward' ? [`            ${i} = ${i} + (${ki}) * ${e} * (${dt});`, `            ${iOut} = ${i};`]
          : [`            ${i} = ${i} + (${ki}) * (${e} + ${lastE}) / 2.0 * (${dt});`, `            ${iOut} = ${i};`];
    const derivativeStep = !hasD ? []
      : kind === 'forward' ? [
        `            ${derivative} = (${kd}) * (${n}) * (${ed} - ${d});`,
        `            ${d} = ${d} + (${n}) * (${ed} - ${d}) * (${dt});`,
      ] : kind === 'backward' ? [
        `            ${derivative} = ((${kd}) * (${n}) * (${ed} - ${d})) / ${denPlus1};`,
        `            ${d} = (${d} + (${n}) * ${ed} * (${dt})) / ${denPlus1};`,
      ] : [
        `            ${derivative} = (2.0 * (${kd}) * (${n}) * (${ed} - ${d})) / ${denPlus2};`,
        `            ${d} = (${d} * ${denMinus2} + 2.0 * (${n}) * ${ed} * (${dt})) / ${denPlus2};`,
      ];
    return [
      `        const double ${e} = (${r}) - (${yFeedback});`,
      `        const double ${ed} = (${gamma}) * (${r}) - (${yFeedback});`,
      `        const double ${enabled} = ${signalRealExpression(state, enableId, layout, member)};`,
      `        const double ${reset} = ${signalRealExpression(state, resetId, layout, member)};`,
      `        double ${i} = ${prevI};`,
      `        double ${d} = ${stateSlotRealExpression(dSlot, layout, member)};`,
      `        double ${lastE} = ${stateSlotRealExpression(lastESlot, layout, member)};`,
      `        double ${iOut} = ${i};`,
      `        double ${derivative} = 0.0;`,
      `        double ${unlimited} = 0.0;`,
      `        double ${output} = 0.0;`,
      `        double ${pTerm} = 0.0;`,
      `        double ${iTerm} = 0.0;`,
      `        double ${dTerm} = 0.0;`,
      `        double ${errorOut} = 0.0;`,
      ...(clampSlot === undefined ? [] : [`        double ${clamp} = ${stateSlotRealExpression(clampSlot, layout, member)};`]),
      // Reset: the states are cleared, the proportional action and the derivative of a zero filter state stay (XBV-168).
      `        if (${reset} > 0.5) {`,
      `            ${i} = 0.0; ${d} = 0.0; ${lastE} = 0.0;`,
      `            ${pTerm} = (${kp}) * ((${beta}) * (${r}) - (${yFeedback}));`,
      `            ${derivative} = ${hasD ? resetDerivative(ed, kind) : '0.0'};`,
      ...(clampSlot === undefined
        ? [`            ${output} = fmax(${minimum}, fmin(${maximum}, ${pTerm} + ${derivative}));`]
        : [
          `            ${unlimited} = ${pTerm} + ${derivative};`,
          `            ${output} = fmax(${minimum}, fmin(${maximum}, ${unlimited}));`,
          `            ${clamp} = (${beyond}) ? 1.0 : 0.0;`,
        ]),
      `            ${dTerm} = ${derivative};`,
      `            ${errorOut} = ${e};`,
      '        }',
      `        else if (${enabled} < 0.5) { ${output} = 0.0; }`,
      '        else {',
      ...integralStep,
      ...derivativeStep,
      `            ${pTerm} = (${kp}) * ((${beta}) * (${r}) - (${yFeedback}));`,
      `            ${unlimited} = ${pTerm} + ${iOut} + ${derivative};`,
      `            ${output} = fmax(${minimum}, fmin(${maximum}, ${unlimited}));`,
      `            ${iTerm} = ${iOut};`,
      `            ${dTerm} = ${derivative};`,
      `            ${errorOut} = ${e};`,
      ...(clampSlot === undefined
        ? [`            if (${beyond}) ${i} = ${prevI};`]
        : [`            if (${clamp} > 0.5) ${i} = ${prevI};`, `            ${clamp} = (${beyond}) ? 1.0 : 0.0;`]),
      `            ${lastE} = ${e};`,
      '        }',
      ...(clampSlot === undefined ? [] : [`        (void)${clamp};`]),
      `        (void)${output};`,
      `        (void)${pTerm};`,
      `        (void)${iTerm};`,
      `        (void)${dTerm};`,
      `        (void)${errorOut};`,
      `        (void)${ed};`,
      `        (void)${lastE};`,
      `        (void)${iOut};`,
    ];
  }
  const basicHasD = !(mode === 'PI' || mode === 'P');
  const basicResetDerivative = !basicHasD ? '0.0'
    : method === 'forward_euler' ? `(${kd}) * (${n}) * ${e}`
      : method === 'backward_euler' ? `((${kd}) * (${n}) * ${e}) / ${denPlus1}`
        : `(2.0 * (${kd}) * (${n}) * ${e}) / ${denPlus2}`;
  const integralLines = mode === 'PD' || mode === 'P' ? [] : method === 'forward_euler'
    ? [`            ${i} += (${ki}) * ${lastE} * (${dt});`]
    : method === 'backward_euler'
      ? [`            ${i} += (${ki}) * ${e} * (${dt});`]
      : [`            ${i} += (${ki}) * (${e} + ${lastE}) * (${dt}) / 2.0;`];
  const derivativeLines = mode === 'PI' || mode === 'P' ? [] : isController
    ? [
      // PID_CONTROLLER: the d state holds the filtered derivative of the error (as the interpreter).
      `            const double ${d}_filtered = (${d} + ((${n}) * (${e} - ${lastE}))) / ${denPlus1};`,
      `            ${derivative} = (${kd}) * ${d}_filtered;`,
      `            ${d} = ${d}_filtered;`,
    ] : method === 'forward_euler'
    ? [
      `            ${derivative} = (${kd}) * (${n}) * (${e} - ${d});`,
      `            ${d} += (${n}) * (${e} - ${d}) * (${dt});`,
    ] : method === 'backward_euler'
      ? [
        `            ${derivative} = (${kd}) * (${n}) * (${e} - ${d}) / ${denPlus1};`,
        `            ${d} = (${d} + (${n}) * ${e} * (${dt})) / ${denPlus1};`,
      ] : [
      `            ${derivative} = 2.0 * (${kd}) * (${n}) * (${e} - ${d}) / ${denPlus2};`,
      `            ${d} = (${d} * ${denMinus2} + 2.0 * (${n}) * ${e} * (${dt})) / ${denPlus2};`,
      ];
  return [
    `        const double ${e} = ${errorExpression};`,
    `        const double ${enabled} = ${signalRealExpression(state, enableId, layout, member)};`,
    `        const double ${reset} = ${signalRealExpression(state, resetId, layout, member)};`,
    `        double ${i} = ${stateSlotRealExpression(iSlot, layout, member)};`,
    `        double ${d} = ${stateSlotRealExpression(dSlot, layout, member)};`,
    `        double ${lastE} = ${stateSlotRealExpression(lastESlot, layout, member)};`,
    `        double ${derivative} = 0.0;`,
    `        double ${unlimited} = 0.0;`,
    `        double ${output} = 0.0;`,
    `        double ${pTerm} = 0.0;`,
    `        double ${iTerm} = 0.0;`,
    `        double ${dTerm} = 0.0;`,
    // Reset: the states are cleared, Kp e and the derivative of a zero filter state stay (XBV-168).
    `        if (${reset} > 0.5) {`,
    `            ${i} = 0.0; ${d} = 0.0; ${lastE} = 0.0;`,
    `            ${pTerm} = (${kp}) * ${e};`,
    `            ${derivative} = ${basicResetDerivative};`,
    `            ${output} = fmax(${minimum}, fmin(${maximum}, ${pTerm} + ${derivative}));`,
    `            ${dTerm} = ${derivative};`,
    '        }',
    `        else if (${enabled} < 0.5) { ${output} = 0.0; }`,
    '        else {',
    ...integralLines,
    ...derivativeLines,
    `            ${unlimited} = (${kp}) * ${e} + ${i} + ${derivative};`,
    `            ${output} = fmax(${minimum}, fmin(${maximum}, ${unlimited}));`,
    `            ${pTerm} = (${kp}) * ${e};`,
    `            ${iTerm} = ${i};`,
    `            ${dTerm} = ${derivative};`,
    `            if (((${ki}) != 0.0) && (((${unlimited} > ${maximum}) && (${e} > 0.0)) || ((${unlimited} < ${minimum}) && (${e} < 0.0)))) ${i} = ${stateSlotRealExpression(iSlot, layout, member)};`,
    `            ${lastE} = ${e};`,
    '        }',
    `        (void)${output};`,
    `        (void)${pTerm};`,
    `        (void)${iTerm};`,
    `        (void)${dTerm};`,
    // The backward Euler integral reads e, not the previous error: last_e is still stored (XBV-443, -Wunused-but-set-variable).
    `        (void)${lastE};`,
  ];
};

/**
 * First-order filter coefficient. Legacy: double temporaries evaluated at run time. float32 mode: alpha = dt / (tau + dt)
 * (low pass) or tau / (tau + dt) (high pass), tau = 1 / (2 pi fc), evaluated in double from the parameters and rounded once
 * to a float constant (D26 rule 6); the run-time arithmetic is then float.
 */
const filterCoefficientLines = (
  operation: XBSemanticOperation,
  prefix: string,
  kind: 'lpf' | 'hpf',
  fc: string,
  dt: string,
): string[] => {
  const fcValue = Number(scalarParameter(operation, ['cutoff_frequency', 'cutoffFrequency', 'fc'], 1));
  const dtValue = Number(scalarParameter(operation, ['sample_time', 'sampleTime', 'dt'], 0.1));
  const tau = 1 / (2 * Math.PI * fcValue);
  const alpha = kind === 'lpf' ? dtValue / (tau + dtValue) : tau / (tau + dtValue);
  if (f32Mode && Number.isFinite(alpha) && Number.isFinite(Math.fround(alpha))) {
    return [`    const float ${prefix}_alpha = ${cNumber(alpha)};`];
  }
  return [
    `    const double ${prefix}_fc = (${fc});`,
    `    const double ${prefix}_dt = (${dt});`,
    `    const double ${prefix}_tau = 1.0 / (2.0 * 3.14159265358979323846 * ${prefix}_fc);`,
    kind === 'lpf'
      ? `    const double ${prefix}_alpha = ${prefix}_dt / (${prefix}_tau + ${prefix}_dt);`
      : `    const double ${prefix}_alpha = ${prefix}_tau / (${prefix}_tau + ${prefix}_dt);`,
  ];
};

const renderStateOutputsInner = (
  state: SemanticState,
  operation: XBSemanticOperation,
  operationIndex: number,
  layout: XBStateLayout,
  member: string,
  expressions: readonly string[] | null = null,
): string[] => {
  if (operation.type === 'DELAY' || operation.type === 'UNIT_DELAY') {
    const bufferSlot = stateSlotForRole(operation, 'buffer') ?? operation.state?.slots.find((s) => s.role !== 'index');
    const indexSlot = stateSlotForRole(operation, 'index');
    const outputSignalId = bufferSlot?.signalId ?? operation.outputSignalIds[0];
    if (bufferSlot && indexSlot && outputSignalId !== undefined) {
      const bufferField = layout.slotFields.get(bufferSlot.id);
      const indexField = layout.slotFields.get(indexSlot.id);
      if (bufferField && indexField) {
        const signal = requireSignal(state, outputSignalId);
        const elementCount = signal.elementCount;
        const lines: string[] = [];
        for (let m = 0; m < elementCount; m++) {
          const indexedExpr = `instance->${member}.${bufferField}[(uint32_t)instance->${member}.${indexField} * ${elementCount}U + ${m}U]`;
          lines.push(
            ...renderSignalElementWrite(
              state,
              operation,
              operationIndex,
              0,
              outputSignalId,
              `${m}U`,
              indexedExpr,
              layout,
              member,
            ),
          );
        }
        return lines;
      }
    }
  }
  if (operation.type === 'INTEGRATOR_DISCRETE' && operation.directFeedthrough) {
    // Backward Euler / Tustin: y(k) = y(k-1) + T*u(k) (+ T/2*(u(k) + u(k-1))); the state slot holds y(k-1).
    const yPrevSlot = operation.state?.slots.find((s) => s.role !== 'u_prev');
    const uPrevSlot = stateSlotForRole(operation, 'u_prev');
    const outputSignalId = operation.outputSignalIds[0];
    const inputSignalId = operation.inputSignalIds[0];
    if (yPrevSlot !== undefined && outputSignalId !== undefined && inputSignalId !== undefined) {
      const dt = cNumber(scalarParameter(operation, ['sample_time', 'sampleTime', 'dt'], 1));
      const halfDt = derivedConstant(0.5 * Number(scalarParameter(operation, ['sample_time', 'sampleTime', 'dt'], 1)), `(0.5 * (${dt}))`);
      const u = signalElementRealExpression(state, inputSignalId, layout, member, '0U');
      const yPrev = stateSlotRealExpression(yPrevSlot, layout, member);
      const method = String(operation.parameters.method ?? 'forward_euler');
      const expr = (method === 'tustin' || method === 'trapezoidal') && uPrevSlot !== undefined
        ? `${yPrev} + ${halfDt} * ((${u}) + (${stateSlotRealExpression(uPrevSlot, layout, member)}))`
        : `${yPrev} + (${dt}) * (${u})`;
      return [...renderSignalWrite(state, operation, operationIndex, 0, outputSignalId, expr, layout, member)];
    }
  }
  if (operation.type === 'PID_BASIC' || operation.type === 'PID_CONTROLLER') {
    const outputSignalId = operation.outputSignalIds.find((signalId) =>
      state.xBridges!.signals[signalId]?.portId === 'u');
    if (outputSignalId === undefined) return [];
    const identifier = toCIdentifier(operation.id);
    const outputName = `xb_pid_${identifier}_output`;
    const termNames: Record<string, string> = {
      u: outputName,
      p_term: `xb_pid_${identifier}_p_term`,
      i_term: `xb_pid_${identifier}_i_term`,
      d_term: `xb_pid_${identifier}_d_term`,
      error: `xb_pid_${identifier}_error`,
    };
    const writtenSignalIds = operation.type === 'PID_CONTROLLER'
      ? operation.outputSignalIds.filter((signalId) => termNames[state.xBridges!.signals[signalId]?.portId ?? ''] !== undefined)
      : [outputSignalId];
    return ['    {', ...renderPIDComputation(state, operation, layout, member),
      ...writtenSignalIds.flatMap((signalId, writeIndex) => renderSignalWrite(
        state, operation, operationIndex, writeIndex, signalId,
        termNames[state.xBridges!.signals[signalId]?.portId ?? 'u'] ?? outputName, layout, member,
      ).map((line) => `    ${line}`)),
      '    }'];
  }
  if (operation.type === 'DISCRETE_TRANSFER_FUNCTION' || operation.type === 'STATE_SPACE') {
    let effectiveOp = operation;
    if (operation.type === 'DISCRETE_TRANSFER_FUNCTION' && (operation.parameters.A === undefined || operation.parameters.C === undefined)) {
      const ss = synthesizeTransferFunctionStateSpace(operation.parameters.numerator, operation.parameters.denominator);
      effectiveOp = { ...operation, parameters: { ...operation.parameters, A: ss.A, B: ss.B, C: ss.C, D: ss.D } };
    }
    const xSlot = stateSlotForRole(effectiveOp, 'x');
    const ySignalId = effectiveOp.outputSignalIds.find((signalId) =>
      state.xBridges!.signals[signalId]?.portId === 'y');
    if (xSlot !== undefined && ySignalId !== undefined) {
      const y = requireSignal(state, ySignalId);
      const inputId = effectiveOp.inputSignalIds[0];
      const c = (row: number, column: number) => cNumber(matrixParameterValue(effectiveOp, 'C', row, column, 0));
      const d = (row: number, column: number) => cNumber(matrixParameterValue(effectiveOp, 'D', row, column, 0));
      const terms = Array.from({ length: y.elementCount }, (_, row) => {
        const stateTerms = Array.from({ length: xSlot.initialValues.length }, (_, column) =>
          `(${c(row, column)}) * ${stateSlotElementRealExpression(xSlot, layout, member, `${column}U`)}`);
        const inputSignal = inputId === undefined ? null : requireSignal(state, inputId);
        const inputTerms = inputSignal === null ? [] : Array.from({ length: inputSignal.elementCount }, (_, column) =>
          `(${d(row, column)}) * ${signalElementRealExpression(state, inputId!, layout, member, `${column}U`)}`);
        return renderSignalElementWrite(state, operation, operationIndex, row, ySignalId, `${row}U`,
          [...stateTerms, ...inputTerms].join(' + ') || '0.0', layout, member);
      }).flat();
      const xSignalId = xSlot.signalId;
      const xLines = xSignalId === null ? [] : Array.from({ length: xSlot.initialValues.length }, (_, index) =>
        renderSignalElementWrite(state, operation, operationIndex, y.elementCount + index, xSignalId, `${index}U`,
          stateSlotElementRealExpression(xSlot, layout, member, `${index}U`), layout, member)).flat();
      return [...terms, ...xLines];
    }
  }
  if (operation.type === 'RATE_LIMITER') {
    const prevSlot = stateSlotForRole(operation, 'previousOutput') ?? stateSlotForRole(operation, 'prev_y');
    const outputSignalId = operation.outputSignalIds[0];
    const inputSignalId = operation.inputSignalIds[0];
    if (prevSlot !== undefined && outputSignalId !== undefined && inputSignalId !== undefined) {
      const outputSignal = requireSignal(state, outputSignalId);
      const isnanFn = 'SM_isnan';
      const nanVal = '((double)NAN)';

      const rising = cNumber(scalarParameter(operation, ['risingSlewRate', 'risingLimit'], 1));
      const fallingParam = operation.parameters.fallingSlewRate !== undefined ? scalarParameter(operation, ['fallingSlewRate'], 1) : undefined;
      const falling = fallingParam !== undefined
        ? cNumber(fallingParam)
        : `(-fabs(${cNumber(scalarParameter(operation, ['fallingLimit'], 1))}))`;
      const rawDt = operation.parameters.sampleTime ?? operation.parameters.dt;
      const parsedDt = typeof rawDt === 'number' ? rawDt : (typeof rawDt === 'string' ? parseFloat(rawDt) : NaN);
      const dtValue = cNumber(Number.isFinite(parsedDt) && parsedDt > 0 ? parsedDt : (state.xBridges?.solver?.stepSeconds ?? 0.01));
        // D12: with an inherited/continuous sample time the first output is the initial condition (no time elapsed).
        const dt = operation.parameters.sampleTimeInherited === true
          ? `((instance->${member}.at_chart_start && (instance->${member}.sim_time == 0)) ? 0.0 : ${dtValue})`
          : dtValue;

      const count = outputSignal.elementCount;
      const sanitizedId = toCIdentifier(operation.id);
      const rateStep = (rate: number, rateText: string): string =>
        rateStepExpression(operation, member, rate, rateText, dt, dtNumber);
      const risingNumber = Number(scalarParameter(operation, ['risingSlewRate', 'risingLimit'], 1));
      const fallingNumber = fallingParam !== undefined
        ? Number(fallingParam)
        : -Math.abs(Number(scalarParameter(operation, ['fallingLimit'], 1)));
      const dtNumber = Number.isFinite(parsedDt) && parsedDt > 0 ? parsedDt : (state.xBridges?.solver?.stepSeconds ?? 0.01);
      const lines: string[] = [
        '    {',
        `        const double ${sanitizedId}_max_inc = ${rateStep(risingNumber, rising)};`,
        `        const double ${sanitizedId}_max_dec = ${rateStep(fallingNumber, falling)};`,
      ];
      if (count === 1) {
        const u = signalElementRealExpression(state, inputSignalId, layout, member, '0U');
        const prev = stateSlotElementRealExpression(prevSlot, layout, member, '0U');
        lines.push(
          `        const double ${sanitizedId}_u = ${u};`,
          `        const double ${sanitizedId}_prev = ${prev};`,
          `        double ${sanitizedId}_y = ${sanitizedId}_u;`,
          `        if (${isnanFn}(${sanitizedId}_u) || ${isnanFn}(${sanitizedId}_prev)) {`,
          `            ${sanitizedId}_y = ${nanVal};`,
          `        } else if (${sanitizedId}_u - ${sanitizedId}_prev > ${sanitizedId}_max_inc) {`,
          `            ${sanitizedId}_y = ${sanitizedId}_prev + ${sanitizedId}_max_inc;`,
          `        } else if (${sanitizedId}_u - ${sanitizedId}_prev < ${sanitizedId}_max_dec) {`,
          `            ${sanitizedId}_y = ${sanitizedId}_prev + ${sanitizedId}_max_dec;`,
          '        }',
          ...renderSignalElementWrite(state, operation, operationIndex, 0, outputSignalId, '0U', `${sanitizedId}_y`, layout, member),
        );
      } else {
        lines.push(
          `        for (uint32_t xb_i = 0U; xb_i < ${count}U; ++xb_i) {`,
          `            const double ${sanitizedId}_u = ${signalElementRealExpression(state, inputSignalId, layout, member, 'xb_i')};`,
          `            const double ${sanitizedId}_prev = ${stateSlotElementRealExpression(prevSlot, layout, member, 'xb_i')};`,
          `            double ${sanitizedId}_y = ${sanitizedId}_u;`,
          `            if (${isnanFn}(${sanitizedId}_u) || ${isnanFn}(${sanitizedId}_prev)) {`,
          `                ${sanitizedId}_y = ${nanVal};`,
          `            } else if (${sanitizedId}_u - ${sanitizedId}_prev > ${sanitizedId}_max_inc) {`,
          `                ${sanitizedId}_y = ${sanitizedId}_prev + ${sanitizedId}_max_inc;`,
          `            } else if (${sanitizedId}_u - ${sanitizedId}_prev < ${sanitizedId}_max_dec) {`,
          `                ${sanitizedId}_y = ${sanitizedId}_prev + ${sanitizedId}_max_dec;`,
          '            }',
          ...renderSignalElementWrite(state, operation, operationIndex, 0, outputSignalId, 'xb_i', `${sanitizedId}_y`, layout, member),
          '        }',
        );
      }
      lines.push('    }');
      return lines;
    }
  }
  if (operation.type === 'WHITE_NOISE' || operation.type === 'BAND_LIMITED_NOISE') {
    const rngSlot = operation.state?.slots.find((s) => s.role === 'rng_state');
    const spareSlot = operation.state?.slots.find((s) => s.role === 'spare_normal');
    const hasSpareSlot = operation.state?.slots.find((s) => s.role === 'has_spare_normal');
    const outputSignalId = operation.outputSignalIds[0];
    
    if (rngSlot !== undefined && spareSlot !== undefined && hasSpareSlot !== undefined && outputSignalId !== undefined) {
      const rng = stateSlotElementRealExpression(rngSlot, layout, member, '0U');
      const spare = stateSlotElementRealExpression(spareSlot, layout, member, '0U');
      const hasSpare = stateSlotElementRealExpression(hasSpareSlot, layout, member, '0U');
      const mean = cNumber(scalarParameter(operation, ['mean'], 0));
      const variance = cNumber(scalarParameter(operation, ['variance'], 1));
      
      const prefix = `${toCIdentifier(operation.id)}_${operationIndex}`;
      const lines = [
        `    double ${prefix}_normal = 0.0;`,
        `    if (${hasSpare} != 0.0) {`,
        `      ${prefix}_normal = ${spare};`,
        `    } else {`,
        `      uint32_t s = (uint32_t)(${rng});`,
        `      if (s == 0) s = 0x6d2b79f5;`,
        `      s ^= s << 13; s ^= s >> 17; s ^= s << 5;`,
        `      double u1 = (s + 0.5) / 4294967296.0;`,
        `      s ^= s << 13; s ^= s >> 17; s ^= s << 5;`,
        `      double u2 = (s + 0.5) / 4294967296.0;`,
        `      ${prefix}_normal = sqrt(-2.0 * log(u1)) * sin(2.0 * 3.14159265358979323846 * u2);`,
        `    }`,
        `    double ${prefix}_white = ${mean} + sqrt(fmax(0.0, ${variance})) * ${prefix}_normal;`,
      ];
      
      if (operation.type === 'BAND_LIMITED_NOISE') {
        const filterSlot = operation.state?.slots.find((s) => s.role === 'filter_state');
        if (filterSlot !== undefined) {
          const prevFilter = stateSlotElementRealExpression(filterSlot, layout, member, '0U');
          const fc = cNumber(scalarParameter(operation, ['fc'], 100));
          const noiseDt = Number(scalarParameter(operation, ['sampleTime', 'dt'], state.xBridges!.solver.stepSeconds));
          const dt = cNumber(noiseDt > 0 ? noiseDt : state.xBridges!.solver.stepSeconds);
          lines.push(`    double ${prefix}_fcCoeff = (${dt}) / ((1.0 / (2.0 * 3.14159265358979323846 * (${fc}))) + (${dt}));`);
          lines.push(`    double ${prefix}_out = ${prevFilter} + ${prefix}_fcCoeff * (${prefix}_white - ${prevFilter});`);
          lines.push(...renderSignalWrite(state, operation, operationIndex, 0, outputSignalId, `${prefix}_out`, layout, member));
        }
      } else {
        lines.push(...renderSignalWrite(state, operation, operationIndex, 0, outputSignalId, `${prefix}_white`, layout, member));
      }
      return lines;
    }
  }
  if (operation.type === 'Clock' || operation.type === 'CLOCK') {
    const outputSignalId = operation.outputSignalIds[0];
    if (outputSignalId !== undefined) {
      return [...renderSignalWrite(state, operation, operationIndex, 0, outputSignalId, `instance->${member}.sim_time`, layout, member)];
    }
  }
  if (operation.type === 'WaveformGen' || operation.type === 'WAVEFORM_GEN') {
    const outputSignalId = operation.outputSignalIds[0];
    if (outputSignalId !== undefined) {
      const waveform = String(operation.parameters.waveform ?? operation.parameters.type ?? 'sine').toLowerCase();
      const amp = cNumber(scalarParameter(operation, ['amplitude', 'amp'], 1.0));
      const freq = cNumber(scalarParameter(operation, ['frequency', 'freq'], 1.0));
      const phase = cNumber(scalarParameter(operation, ['phase'], 0.0));
      const bias = cNumber(scalarParameter(operation, ['bias', 'offset'], 0.0));
      const prefix = `wave_${operationIndex}`;
      const lines = [
        // The interpreter evaluates WaveformGen at the simulation time of the substep start.
        `    double ${prefix}_t = instance->${member}.sim_time;`,
        `    double ${prefix}_arg = 2.0 * 3.14159265358979323846 * (${freq}) * ${prefix}_t + (${phase});`,
        `    double ${prefix}_val = (${bias});`,
      ];
      if (waveform === 'sine') {
        lines.push(`    ${prefix}_val += (${amp}) * sin(${prefix}_arg);`);
      } else if (waveform === 'square') {
        lines.push(`    ${prefix}_val += (${amp}) * (sin(${prefix}_arg) >= 0.0 ? 1.0 : -1.0);`);
      } else if (waveform === 'triangle') {
        lines.push(`    ${prefix}_val += (${amp}) * (2.0 / 3.14159265358979323846) * asin(sin(${prefix}_arg));`);
      } else if (waveform === 'sawtooth') {
        lines.push(`    double ${prefix}_u = (${freq}) * ${prefix}_t + (${phase}) / (2.0 * 3.14159265358979323846);`);
        lines.push(`    ${prefix}_val += (${amp}) * (2.0 * (${prefix}_u - floor(${prefix}_u)) - 1.0);`);
      } else {
        lines.push(`    ${prefix}_val += (${amp}) * sin(${prefix}_arg);`);
      }
      lines.push(...renderSignalWrite(state, operation, operationIndex, 0, outputSignalId, `${prefix}_val`, layout, member));
      return lines;
    }
  }
  if (operation.type === 'RELAY') {
    return [...emitRelay(state, operation, operationIndex, layout, member)];
  }
  if (operation.type === 'LOW_PASS_FILTER') {
    const prevYSlot = stateSlotForRole(operation, 'prev_y');
    const outputSignalId = operation.outputSignalIds[0];
    const inputSignalId = operation.inputSignalIds[0];
    if (isContinuousFilter(operation) && prevYSlot !== undefined && outputSignalId !== undefined) {
      // Continuous 1/(tau s + 1): no feedthrough, y = x; the solver stages integrate x.
      return [...renderSignalWrite(state, operation, operationIndex, 0, outputSignalId,
        stateSlotRealExpression(prevYSlot, layout, member), layout, member)];
    }
    if (prevYSlot !== undefined && outputSignalId !== undefined && inputSignalId !== undefined) {
      const u = signalElementRealExpression(state, inputSignalId, layout, member, '0U');
      const prev_y = stateSlotElementRealExpression(prevYSlot, layout, member, '0U');
      const fc = cNumber(scalarParameter(operation, ['cutoff_frequency', 'cutoffFrequency', 'fc'], 1));
      const dt = cNumber(scalarParameter(operation, ['sample_time', 'sampleTime', 'dt'], 0.1));
      const prefix = `lpf_${operationIndex}`;
      const count = requireSignal(state, outputSignalId).elementCount;
      if (count > 1) {
        const idx = `${prefix}_i`;
        return [
          ...filterCoefficientLines(operation, prefix, 'lpf', fc, dt),
          `    for (uint32_t ${idx} = 0U; ${idx} < ${count}U; ++${idx}) {`,
          `        const double ${prefix}_y = ((1.0 - ${prefix}_alpha) * (${stateSlotElementRealExpression(prevYSlot, layout, member, idx)})) + (${prefix}_alpha * (${broadcastElementExpression(state, inputSignalId, count, layout, member, idx)}));`,
          ...renderSignalElementWrite(state, operation, operationIndex, 0, outputSignalId, idx, `${prefix}_y`, layout, member),
          ...renderStateSlotElementAssignment(state, prevYSlot, idx, `${prefix}_y`, layout, member, `${operation.id}_prev_y_update`, layout.errorFields.get(operation.id), operation),
          '    }',
        ];
      }
      const lines: string[] = [
        ...filterCoefficientLines(operation, prefix, 'lpf', fc, dt),
        `    const double ${prefix}_y = ((1.0 - ${prefix}_alpha) * (${prev_y})) + (${prefix}_alpha * (${u}));`,
        ...renderSignalWrite(state, operation, operationIndex, 0, outputSignalId, `${prefix}_y`, layout, member),
        ...renderStateSlotElementAssignment(state, prevYSlot, '0U', `${prefix}_y`, layout, member, `${operation.id}_prev_y_update`, layout.errorFields.get(operation.id), operation),
      ];
      return lines;
    }
  }
  if (operation.type === 'HIGH_PASS_FILTER') {
    const prevYSlot = stateSlotForRole(operation, 'prev_y');
    const prevUSlot = stateSlotForRole(operation, 'prev_u');
    const outputSignalId = operation.outputSignalIds[0];
    const inputSignalId = operation.inputSignalIds[0];
    if (isContinuousFilter(operation) && prevYSlot !== undefined && outputSignalId !== undefined && inputSignalId !== undefined) {
      // Continuous s/(tau s + 1) = 1 - 1/(tau s + 1): direct feedthrough, y = u - x.
      return [...renderSignalWrite(state, operation, operationIndex, 0, outputSignalId,
        `(${signalRealExpression(state, inputSignalId, layout, member)}) - (${stateSlotRealExpression(prevYSlot, layout, member)})`,
        layout, member)];
    }
    if (prevYSlot !== undefined && prevUSlot !== undefined && outputSignalId !== undefined && inputSignalId !== undefined) {
      const u = signalElementRealExpression(state, inputSignalId, layout, member, '0U');
      const prev_y = stateSlotElementRealExpression(prevYSlot, layout, member, '0U');
      const prev_u = stateSlotElementRealExpression(prevUSlot, layout, member, '0U');
      const fc = cNumber(scalarParameter(operation, ['cutoff_frequency', 'cutoffFrequency', 'fc'], 1));
      const dt = cNumber(scalarParameter(operation, ['sample_time', 'sampleTime', 'dt'], 0.1));
      const prefix = `hpf_${operationIndex}`;
      const count = requireSignal(state, outputSignalId).elementCount;
      if (count > 1) {
        const idx = `${prefix}_i`;
        return [
          ...filterCoefficientLines(operation, prefix, 'hpf', fc, dt),
          `    for (uint32_t ${idx} = 0U; ${idx} < ${count}U; ++${idx}) {`,
          `        const double ${prefix}_u = (${broadcastElementExpression(state, inputSignalId, count, layout, member, idx)});`,
          `        const double ${prefix}_y = ${prefix}_alpha * ((${stateSlotElementRealExpression(prevYSlot, layout, member, idx)}) + ${prefix}_u - (${stateSlotElementRealExpression(prevUSlot, layout, member, idx)}));`,
          ...renderSignalElementWrite(state, operation, operationIndex, 0, outputSignalId, idx, `${prefix}_y`, layout, member),
          ...renderStateSlotElementAssignment(state, prevYSlot, idx, `${prefix}_y`, layout, member, `${operation.id}_prev_y_update`, layout.errorFields.get(operation.id), operation),
          ...renderStateSlotElementAssignment(state, prevUSlot, idx, `${prefix}_u`, layout, member, `${operation.id}_prev_u_update`, layout.errorFields.get(operation.id), operation),
          '    }',
        ];
      }
      const lines: string[] = [
        ...filterCoefficientLines(operation, prefix, 'hpf', fc, dt),
        `    const double ${prefix}_y = ${prefix}_alpha * ((${prev_y}) + (${u}) - (${prev_u}));`,
        ...renderSignalWrite(state, operation, operationIndex, 0, outputSignalId, `${prefix}_y`, layout, member),
        ...renderStateSlotElementAssignment(state, prevYSlot, '0U', `${prefix}_y`, layout, member, `${operation.id}_prev_y_update`, layout.errorFields.get(operation.id), operation),
        ...renderStateSlotElementAssignment(state, prevUSlot, '0U', `${u}`, layout, member, `${operation.id}_prev_u_update`, layout.errorFields.get(operation.id), operation),
      ];
      return lines;
    }
  }
  if (operation.type === 'MOVING_AVERAGE') {
    const bufferSlot = stateSlotForRole(operation, 'buffer');
    const indexSlot = stateSlotForRole(operation, 'index');
    const outputSignalId = operation.outputSignalIds[0];
    const inputSignalId = operation.inputSignalIds[0];
    if (bufferSlot !== undefined && indexSlot !== undefined && outputSignalId !== undefined && inputSignalId !== undefined) {
      const u = signalElementRealExpression(state, inputSignalId, layout, member, '0U');
      const indexExpr = stateSlotElementRealExpression(indexSlot, layout, member, '0U');
      const prefix = `ma_${operationIndex}`;
      const count = requireSignal(state, outputSignalId).elementCount;
      const windowSize = bufferSlot.shape.kind === 'vector' ? Math.max(1, Math.floor(bufferSlot.shape.length / count)) : 4;
      if (count > 1) {
        const idx = `${prefix}_e`;
        return [
          `    const uint32_t ${prefix}_idx = (uint32_t)(${indexExpr});`,
          `    for (uint32_t ${idx} = 0U; ${idx} < ${count}U; ++${idx}) {`,
          `        const double ${prefix}_u = (${broadcastElementExpression(state, inputSignalId, count, layout, member, idx)});`,
          ...renderStateSlotElementAssignment(state, bufferSlot, `${prefix}_idx * ${count}U + ${idx}`, `${prefix}_u`, layout, member, `${operation.id}_buf_update`, layout.errorFields.get(operation.id), operation),
          `        double ${prefix}_sum = 0.0;`,
          `        for (uint32_t ${prefix}_w = 0U; ${prefix}_w < ${windowSize}U; ++${prefix}_w) {`,
          `            ${prefix}_sum += ${stateSlotElementRealExpression(bufferSlot, layout, member, `${prefix}_w * ${count}U + ${idx}`)};`,
          '        }',
          `        const double ${prefix}_y = ${prefix}_sum / ${windowSize}.0;`,
          ...renderSignalElementWrite(state, operation, operationIndex, 0, outputSignalId, idx, `${prefix}_y`, layout, member),
          '    }',
          `    const double ${prefix}_nextIdx = (double)((${prefix}_idx + 1U) % ${windowSize}U);`,
          ...renderStateSlotElementAssignment(state, indexSlot, '0U', `${prefix}_nextIdx`, layout, member, `${operation.id}_idx_update`, layout.errorFields.get(operation.id), operation),
        ];
      }
      const lines: string[] = [
        `    const uint32_t ${prefix}_idx = (uint32_t)(${indexExpr});`,
        `    const double ${prefix}_u = (${u});`,
        ...renderStateSlotElementAssignment(state, bufferSlot, `${prefix}_idx`, `${prefix}_u`, layout, member, `${operation.id}_buf_update`, layout.errorFields.get(operation.id), operation),
        `    double ${prefix}_sum = 0.0;`,
        `    for (uint32_t ${prefix}_i = 0U; ${prefix}_i < ${windowSize}U; ++${prefix}_i) {`,
        `        ${prefix}_sum += ${stateSlotElementRealExpression(bufferSlot, layout, member, `${prefix}_i`)};`,
        `    }`,
        `    const double ${prefix}_y = ${prefix}_sum / ${windowSize}.0;`,
        ...renderSignalWrite(state, operation, operationIndex, 0, outputSignalId, `${prefix}_y`, layout, member),
        `    const double ${prefix}_nextIdx = (double)((${prefix}_idx + 1U) % ${windowSize}U);`,
        ...renderStateSlotElementAssignment(state, indexSlot, '0U', `${prefix}_nextIdx`, layout, member, `${operation.id}_idx_update`, layout.errorFields.get(operation.id), operation),
      ];
      return lines;
    }
  }
  if (operation.type === 'KALMAN_FILTER') {
    const xSlot = stateSlotForRole(operation, 'x');
    const pSlot = stateSlotForRole(operation, 'P');
    const xHatId = operation.outputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'x_hat');
    const yHatId = operation.outputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'y_hat');
    const innovationId = operation.outputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'innovation');
    const kId = operation.outputSignalIds.find((id) => {
      const portId = state.xBridges!.signals[id]?.portId;
      return portId === 'K' || portId === 'kg';
    });
    if (xSlot !== undefined && pSlot !== undefined) {
      const uId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'u');
      const yMeasId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'y_meas');
      const xLength = state.xBridges!.signals[xSlot.signalId ?? xHatId ?? '']?.elementCount ?? 1;
      const uLength = uId ? (state.xBridges!.signals[uId]?.elementCount ?? 1) : 1;
      const yMeasLength = yMeasId ? (state.xBridges!.signals[yMeasId]?.elementCount ?? 1) : 1;

      const prefix = `kf_${operationIndex}`;
      const lines: string[] = [];

      lines.push(`    double ${prefix}_xPrev[${xLength}];`);
      for (let i = 0; i < xLength; i++) {
        const xExpr = stateSlotElementRealExpression(xSlot, layout, member, `${i}U`);
        lines.push(`    ${prefix}_xPrev[${i}] = ${xExpr};`);
      }
      lines.push(`    double ${prefix}_pPrev[${xLength}][${xLength}];`);
      for (let r = 0; r < xLength; r++) {
        for (let c = 0; c < xLength; c++) {
          const pExpr = stateSlotElementRealExpression(pSlot, layout, member, `${r * xLength + c}U`);
          lines.push(`    ${prefix}_pPrev[${r}][${c}] = ${pExpr};`);
        }
      }

      lines.push(`    double ${prefix}_u[${uLength}];`);
      for (let i = 0; i < uLength; i++) {
        const uExpr = uId ? signalElementRealExpression(state, uId, layout, member, `${i}U`) : '0.0';
        lines.push(`    ${prefix}_u[${i}] = ${uExpr};`);
      }
      lines.push(`    double ${prefix}_yMeas[${yMeasLength}];`);
      for (let i = 0; i < yMeasLength; i++) {
        const yExpr = yMeasId ? signalElementRealExpression(state, yMeasId, layout, member, `${i}U`) : '0.0';
        lines.push(`    ${prefix}_yMeas[${i}] = ${yExpr};`);
      }

      lines.push(`    double ${prefix}_A[${xLength}][${xLength}] = ${formatC2DArray(operation, 'A', xLength, xLength)};`);
      lines.push(`    double ${prefix}_B[${xLength}][${uLength}] = ${formatC2DArray(operation, 'B', xLength, uLength)};`);
      lines.push(`    double ${prefix}_C[${yMeasLength}][${xLength}] = ${formatC2DArray(operation, 'C', yMeasLength, xLength)};`);
      lines.push(`    double ${prefix}_Q[${xLength}][${xLength}] = ${formatC2DArray(operation, 'Q', xLength, xLength)};`);
      lines.push(`    double ${prefix}_R[${yMeasLength}][${yMeasLength}] = ${formatC2DArray(operation, 'R', yMeasLength, yMeasLength)};`);

      // Simulink order (XBV-167): the state slots hold the prior x[n|n-1], P[n|n-1]; update with y(n) first, predict below.
      lines.push(`    double ${prefix}_yHat[${yMeasLength}];`);
      lines.push(`    double ${prefix}_inn[${yMeasLength}];`);
      lines.push(`    for (uint32_t r = 0U; r < ${yMeasLength}U; ++r) {`);
      lines.push(`        double sum = 0.0;`);
      lines.push(`        for (uint32_t k = 0U; k < ${xLength}U; ++k) sum += ${prefix}_C[r][k] * ${prefix}_xPrev[k];`);
      lines.push(`        ${prefix}_inn[r] = ${prefix}_yMeas[r] - sum;`);
      lines.push(`    }`);

      lines.push(`    double ${prefix}_S[${yMeasLength}][${yMeasLength}];`);
      lines.push(`    double ${prefix}_CP[${yMeasLength}][${xLength}];`);
      lines.push(`    for (uint32_t r = 0U; r < ${yMeasLength}U; ++r) {`);
      lines.push(`        for (uint32_t m = 0U; m < ${xLength}U; ++m) {`);
      lines.push(`            double sum = 0.0;`);
      lines.push(`            for (uint32_t k = 0U; k < ${xLength}U; ++k) sum += ${prefix}_C[r][k] * ${prefix}_pPrev[k][m];`);
      lines.push(`            ${prefix}_CP[r][m] = sum;`);
      lines.push(`        }`);
      lines.push(`    }`);
      lines.push(`    for (uint32_t r = 0U; r < ${yMeasLength}U; ++r) {`);
      lines.push(`        for (uint32_t c = 0U; c < ${yMeasLength}U; ++c) {`);
      lines.push(`            double sum = 0.0;`);
      lines.push(`            for (uint32_t m = 0U; m < ${xLength}U; ++m) sum += ${prefix}_CP[r][m] * ${prefix}_C[c][m];`);
      lines.push(`            ${prefix}_S[r][c] = sum + ${prefix}_R[r][c];`);
      lines.push(`        }`);
      lines.push(`    }`);

      lines.push(`    bool ${prefix}_invFailed = false;`);
      lines.push(...renderCMatrixInverseGaussJordan(`${prefix}_S`, `${prefix}_Sinv`, `${prefix}_invFailed`, yMeasLength));

      lines.push(`    double ${prefix}_K[${xLength}][${yMeasLength}];`);
      lines.push(`    double ${prefix}_xHat[${xLength}];`);
      lines.push(`    double ${prefix}_pHat[${xLength}][${xLength}];`);
      lines.push(`    if (${prefix}_invFailed) {`);
      lines.push(`        for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`            ${prefix}_xHat[r] = ${prefix}_xPrev[r];`);
      lines.push(`            for (uint32_t c = 0U; c < ${yMeasLength}U; ++c) ${prefix}_K[r][c] = 0.0;`);
      lines.push(`            for (uint32_t c = 0U; c < ${xLength}U; ++c) ${prefix}_pHat[r][c] = ${prefix}_pPrev[r][c];`);
      lines.push(`        }`);
      lines.push(`    } else {`);
      lines.push(`        double pc[${xLength}][${yMeasLength}];`);
      lines.push(`        for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`            for (uint32_t m = 0U; m < ${yMeasLength}U; ++m) {`);
      lines.push(`                double sum = 0.0;`);
      lines.push(`                for (uint32_t k = 0U; k < ${xLength}U; ++k) sum += ${prefix}_pPrev[r][k] * ${prefix}_C[m][k];`);
      lines.push(`                pc[r][m] = sum;`);
      lines.push(`            }`);
      lines.push(`        }`);
      lines.push(`        for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`            for (uint32_t c = 0U; c < ${yMeasLength}U; ++c) {`);
      lines.push(`                double sum = 0.0;`);
      lines.push(`                for (uint32_t m = 0U; m < ${yMeasLength}U; ++m) sum += pc[r][m] * ${prefix}_Sinv[m][c];`);
      lines.push(`                ${prefix}_K[r][c] = sum;`);
      lines.push(`            }`);
      lines.push(`        }`);
      lines.push(`        for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`            double sum = 0.0;`);
      lines.push(`            for (uint32_t k = 0U; k < ${yMeasLength}U; ++k) sum += ${prefix}_K[r][k] * ${prefix}_inn[k];`);
      lines.push(`            ${prefix}_xHat[r] = ${prefix}_xPrev[r] + sum;`);
      lines.push(`        }`);
      lines.push(`        double ikc[${xLength}][${xLength}];`);
      lines.push(`        for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`            for (uint32_t k = 0U; k < ${xLength}U; ++k) {`);
      lines.push(`                double kc = 0.0;`);
      lines.push(`                for (uint32_t m = 0U; m < ${yMeasLength}U; ++m) kc += ${prefix}_K[r][m] * ${prefix}_C[m][k];`);
      lines.push(`                ikc[r][k] = (r == k ? 1.0 : 0.0) - kc;`);
      lines.push(`            }`);
      lines.push(`        }`);
      lines.push(`        for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`            for (uint32_t c = 0U; c < ${xLength}U; ++c) {`);
      lines.push(`                double sum = 0.0;`);
      lines.push(`                for (uint32_t k = 0U; k < ${xLength}U; ++k) sum += ikc[r][k] * ${prefix}_pPrev[k][c];`);
      lines.push(`                ${prefix}_pHat[r][c] = sum;`);
      lines.push(`            }`);
      lines.push(`        }`);
      lines.push(`    }`);
      // y_hat = C x_hat (the canvas block equation)
      lines.push(`    for (uint32_t r = 0U; r < ${yMeasLength}U; ++r) {`);
      lines.push(`        double sum = 0.0;`);
      lines.push(`        for (uint32_t k = 0U; k < ${xLength}U; ++k) sum += ${prefix}_C[r][k] * ${prefix}_xHat[k];`);
      lines.push(`        ${prefix}_yHat[r] = sum;`);
      lines.push(`    }`);
      // Write outputs
      if (xHatId !== undefined) {
        for (let i = 0; i < xLength; i++) {
          lines.push(...renderSignalElementWrite(state, operation, operationIndex, 0, xHatId, `${i}U`, `${prefix}_xHat[${i}]`, layout, member));
        }
      }
      if (yHatId !== undefined) {
        for (let i = 0; i < yMeasLength; i++) {
          lines.push(...renderSignalElementWrite(state, operation, operationIndex, 1, yHatId, `${i}U`, `${prefix}_yHat[${i}]`, layout, member));
        }
      }
      if (innovationId !== undefined) {
        for (let i = 0; i < yMeasLength; i++) {
          lines.push(...renderSignalElementWrite(state, operation, operationIndex, 2, innovationId, `${i}U`, `${prefix}_inn[${i}]`, layout, member));
        }
      }
      if (kId !== undefined) {
        for (let r = 0; r < xLength; r++) {
          for (let c = 0; c < yMeasLength; c++) {
            lines.push(...renderSignalElementWrite(state, operation, operationIndex, 3, kId, `${r * yMeasLength + c}U`, `${prefix}_K[${r}][${c}]`, layout, member));
          }
        }
      }

      // Update state slots x and P with the prediction for the next tick
      // Predict for the next tick: x[n+1|n] = A x[n|n] + B u(n), P[n+1|n] = A P[n|n] A' + Q (same operation order as the interpreter).
      lines.push(`    double ${prefix}_xNext[${xLength}];`);
      lines.push(`    for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`        double ax = 0.0;`);
      lines.push(`        double bu = 0.0;`);
      lines.push(`        for (uint32_t k = 0U; k < ${xLength}U; ++k) ax += ${prefix}_A[r][k] * ${prefix}_xHat[k];`);
      lines.push(`        for (uint32_t k = 0U; k < ${uLength}U; ++k) bu += ${prefix}_B[r][k] * ${prefix}_u[k];`);
      lines.push(`        ${prefix}_xNext[r] = ax + bu;`);
      lines.push(`    }`);

      lines.push(`    double ${prefix}_pNext[${xLength}][${xLength}];`);
      lines.push(`    double ${prefix}_AP[${xLength}][${xLength}];`);
      lines.push(`    for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`        for (uint32_t m = 0U; m < ${xLength}U; ++m) {`);
      lines.push(`            double sum = 0.0;`);
      lines.push(`            for (uint32_t k = 0U; k < ${xLength}U; ++k) sum += ${prefix}_A[r][k] * ${prefix}_pHat[k][m];`);
      lines.push(`            ${prefix}_AP[r][m] = sum;`);
      lines.push(`        }`);
      lines.push(`    }`);
      lines.push(`    for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`        for (uint32_t c = 0U; c < ${xLength}U; ++c) {`);
      lines.push(`            double sum = 0.0;`);
      lines.push(`            for (uint32_t m = 0U; m < ${xLength}U; ++m) sum += ${prefix}_AP[r][m] * ${prefix}_A[c][m];`);
      lines.push(`            ${prefix}_pNext[r][c] = sum + ${prefix}_Q[r][c];`);
      lines.push(`        }`);
      lines.push(`    }`);

      for (let i = 0; i < xLength; i++) {
        lines.push(...renderStateSlotElementAssignment(state, xSlot, `${i}U`, `${prefix}_xNext[${i}]`, layout, member, `${operation.id}_x_update_${i}`, layout.errorFields.get(operation.id), operation));
      }
      for (let r = 0; r < xLength; r++) {
        for (let c = 0; c < xLength; c++) {
          lines.push(...renderStateSlotElementAssignment(state, pSlot, `${r * xLength + c}U`, `${prefix}_pNext[${r}][${c}]`, layout, member, `${operation.id}_P_update_${r}_${c}`, layout.errorFields.get(operation.id), operation));
        }
      }

      return lines;
    }
  }
  if (operation.type === 'EXTENDED_KALMAN_FILTER') {
    const xSlot = stateSlotForRole(operation, 'x');
    const pSlot = stateSlotForRole(operation, 'P');
    const xHatId = operation.outputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'x_hat');
    const yHatId = operation.outputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'y_hat');
    const innovationId = operation.outputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'innovation');
    const kId = operation.outputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'K');
    if (xSlot !== undefined && pSlot !== undefined) {
      const uId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'u');
      const yMeasId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'y_meas');
      const xLength = state.xBridges!.signals[xSlot.signalId ?? xHatId ?? '']?.elementCount ?? 1;
      const uLength = uId ? (state.xBridges!.signals[uId]?.elementCount ?? 1) : 1;
      const yMeasLength = yMeasId ? (state.xBridges!.signals[yMeasId]?.elementCount ?? 1) : 1;

      const fExprs = (operation.parameters.f as string | string[]) ?? ['x1'];
      const fArr = Array.isArray(fExprs) ? fExprs : [fExprs];
      const hExprs = (operation.parameters.h as string | string[]) ?? ['x1'];
      const hArr = Array.isArray(hExprs) ? hExprs : [hExprs];

      const prefix = `ekf_${operationIndex}`;
      const lines: string[] = [];

      lines.push(`    double ${prefix}_xPrev[${xLength}];`);
      for (let i = 0; i < xLength; i++) {
        const xExpr = stateSlotElementRealExpression(xSlot, layout, member, `${i}U`);
        lines.push(`    ${prefix}_xPrev[${i}] = ${xExpr};`);
      }
      lines.push(`    double ${prefix}_pPrev[${xLength}][${xLength}];`);
      for (let r = 0; r < xLength; r++) {
        for (let c = 0; c < xLength; c++) {
          const pExpr = stateSlotElementRealExpression(pSlot, layout, member, `${r * xLength + c}U`);
          lines.push(`    ${prefix}_pPrev[${r}][${c}] = ${pExpr};`);
        }
      }

      lines.push(`    double ${prefix}_u[${uLength}];`);
      for (let i = 0; i < uLength; i++) {
        const uExpr = uId ? signalElementRealExpression(state, uId, layout, member, `${i}U`) : '0.0';
        lines.push(`    ${prefix}_u[${i}] = ${uExpr};`);
      }
      lines.push(`    double ${prefix}_yMeas[${yMeasLength}];`);
      for (let i = 0; i < yMeasLength; i++) {
        const yExpr = yMeasId ? signalElementRealExpression(state, yMeasId, layout, member, `${i}U`) : '0.0';
        lines.push(`    ${prefix}_yMeas[${i}] = ${yExpr};`);
      }

      lines.push(`    double ${prefix}_Q[${xLength}][${xLength}] = ${formatC2DArray(operation, 'Q', xLength, xLength)};`);
      lines.push(`    double ${prefix}_R[${yMeasLength}][${yMeasLength}] = ${formatC2DArray(operation, 'R', yMeasLength, yMeasLength)};`);

      lines.push(`    double ${prefix}_xPred[${xLength}];`);
      for (let i = 0; i < fArr.length; i++) {
        const cExpr = renderEKFExpression(fArr[i], `${prefix}_xPrev`, `${prefix}_u`);
        lines.push(`    ${prefix}_xPred[${i}] = (${cExpr});`);
      }

      lines.push(`    double ${prefix}_F[${xLength}][${xLength}];`);
      lines.push(`    {`);
      lines.push(`        double ${prefix}_xP[${xLength}]; double ${prefix}_xM[${xLength}];`);
      lines.push(`        for (uint32_t j = 0U; j < ${xLength}U; ++j) {`);
      lines.push(`            for (uint32_t k = 0U; k < ${xLength}U; ++k) {`);
      lines.push(`                ${prefix}_xP[k] = ${prefix}_xPrev[k] + (k == j ? 1e-6 : 0.0);`);
      lines.push(`                ${prefix}_xM[k] = ${prefix}_xPrev[k] - (k == j ? 1e-6 : 0.0);`);
      lines.push(`            }`);
      for (let i = 0; i < fArr.length; i++) {
        const cExprP = renderEKFExpression(fArr[i], `${prefix}_xP`, `${prefix}_u`);
        const cExprM = renderEKFExpression(fArr[i], `${prefix}_xM`, `${prefix}_u`);
        lines.push(`            ${prefix}_F[${i}][j] = ((${cExprP}) - (${cExprM})) / 2e-6;`);
      }
      lines.push(`        }`);
      lines.push(`    }`);

      lines.push(`    double ${prefix}_pPred[${xLength}][${xLength}];`);
      lines.push(`    for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`        for (uint32_t c = 0U; c < ${xLength}U; ++c) {`);
      lines.push(`            double sum = ${prefix}_Q[r][c];`);
      lines.push(`            for (uint32_t k = 0U; k < ${xLength}U; ++k) {`);
      lines.push(`                for (uint32_t m = 0U; m < ${xLength}U; ++m) {`);
      lines.push(`                    sum += ${prefix}_F[r][k] * ${prefix}_pPrev[k][m] * ${prefix}_F[c][m];`);
      lines.push(`                }`);
      lines.push(`            }`);
      lines.push(`            ${prefix}_pPred[r][c] = sum;`);
      lines.push(`        }`);
      lines.push(`    }`);

      lines.push(`    double ${prefix}_yHat[${yMeasLength}];`);
      lines.push(`    double ${prefix}_inn[${yMeasLength}];`);
      for (let i = 0; i < hArr.length; i++) {
        const cExpr = renderEKFExpression(hArr[i], `${prefix}_xPred`, `${prefix}_u`);
        lines.push(`    ${prefix}_yHat[${i}] = (${cExpr});`);
        lines.push(`    ${prefix}_inn[${i}] = ${prefix}_yMeas[${i}] - ${prefix}_yHat[${i}];`);
      }

      lines.push(`    double ${prefix}_H[${yMeasLength}][${xLength}];`);
      lines.push(`    {`);
      lines.push(`        double ${prefix}_xP[${xLength}]; double ${prefix}_xM[${xLength}];`);
      lines.push(`        for (uint32_t j = 0U; j < ${xLength}U; ++j) {`);
      lines.push(`            for (uint32_t k = 0U; k < ${xLength}U; ++k) {`);
      lines.push(`                ${prefix}_xP[k] = ${prefix}_xPred[k] + (k == j ? 1e-6 : 0.0);`);
      lines.push(`                ${prefix}_xM[k] = ${prefix}_xPred[k] - (k == j ? 1e-6 : 0.0);`);
      lines.push(`            }`);
      for (let i = 0; i < hArr.length; i++) {
        const cExprP = renderEKFExpression(hArr[i], `${prefix}_xP`, `${prefix}_u`);
        const cExprM = renderEKFExpression(hArr[i], `${prefix}_xM`, `${prefix}_u`);
        lines.push(`            ${prefix}_H[${i}][j] = ((${cExprP}) - (${cExprM})) / 2e-6;`);
      }
      lines.push(`        }`);
      lines.push(`    }`);

      lines.push(`    double ${prefix}_S[${yMeasLength}][${yMeasLength}];`);
      lines.push(`    for (uint32_t r = 0U; r < ${yMeasLength}U; ++r) {`);
      lines.push(`        for (uint32_t c = 0U; c < ${yMeasLength}U; ++c) {`);
      lines.push(`            double sum = ${prefix}_R[r][c];`);
      lines.push(`            for (uint32_t k = 0U; k < ${xLength}U; ++k) {`);
      lines.push(`                for (uint32_t m = 0U; m < ${xLength}U; ++m) {`);
      lines.push(`                    sum += ${prefix}_H[r][k] * ${prefix}_pPred[k][m] * ${prefix}_H[c][m];`);
      lines.push(`                }`);
      lines.push(`            }`);
      lines.push(`            ${prefix}_S[r][c] = sum;`);
      lines.push(`        }`);
      lines.push(`    }`);

      lines.push(`    bool ${prefix}_invFailed = false;`);
      lines.push(...renderCMatrixInverseGaussJordan(`${prefix}_S`, `${prefix}_Sinv`, `${prefix}_invFailed`, yMeasLength));

      lines.push(`    double ${prefix}_K[${xLength}][${yMeasLength}];`);
      lines.push(`    double ${prefix}_xHat[${xLength}];`);
      lines.push(`    double ${prefix}_pHat[${xLength}][${xLength}];`);
      lines.push(`    if (${prefix}_invFailed) {`);
      lines.push(`        for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`            ${prefix}_xHat[r] = ${prefix}_xPrev[r];`);
      lines.push(`            for (uint32_t c = 0U; c < ${yMeasLength}U; ++c) ${prefix}_K[r][c] = 0.0;`);
      lines.push(`            for (uint32_t c = 0U; c < ${xLength}U; ++c) ${prefix}_pHat[r][c] = ${prefix}_pPrev[r][c];`);
      lines.push(`        }`);
      lines.push(`    } else {`);
      lines.push(`        for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`            for (uint32_t c = 0U; c < ${yMeasLength}U; ++c) {`);
      lines.push(`                double sum = 0.0;`);
      lines.push(`                for (uint32_t k = 0U; k < ${xLength}U; ++k) {`);
      lines.push(`                    for (uint32_t m = 0U; m < ${yMeasLength}U; ++m) {`);
      lines.push(`                        sum += ${prefix}_pPred[r][k] * ${prefix}_H[m][k] * ${prefix}_Sinv[m][c];`);
      lines.push(`                    }`);
      lines.push(`                }`);
      lines.push(`                ${prefix}_K[r][c] = sum;`);
      lines.push(`            }`);
      lines.push(`        }`);
      lines.push(`        for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`            double sum = ${prefix}_xPred[r];`);
      lines.push(`            for (uint32_t k = 0U; k < ${yMeasLength}U; ++k) sum += ${prefix}_K[r][k] * ${prefix}_inn[k];`);
      lines.push(`            ${prefix}_xHat[r] = sum;`);
      lines.push(`        }`);
      lines.push(`        for (uint32_t r = 0U; r < ${xLength}U; ++r) {`);
      lines.push(`            for (uint32_t c = 0U; c < ${xLength}U; ++c) {`);
      lines.push(`                double sum = 0.0;`);
      lines.push(`                for (uint32_t k = 0U; k < ${xLength}U; ++k) {`);
      lines.push(`                    double ikh_rk = (r == k ? 1.0 : 0.0);`);
      lines.push(`                    for (uint32_t m = 0U; m < ${yMeasLength}U; ++m) ikh_rk -= ${prefix}_K[r][m] * ${prefix}_H[m][k];`);
      lines.push(`                    for (uint32_t n_idx = 0U; n_idx < ${xLength}U; ++n_idx) {`);
      lines.push(`                        double ikh_cn = (c == n_idx ? 1.0 : 0.0);`);
      lines.push(`                        for (uint32_t m = 0U; m < ${yMeasLength}U; ++m) ikh_cn -= ${prefix}_K[c][m] * ${prefix}_H[m][n_idx];`);
      lines.push(`                        sum += ikh_rk * ${prefix}_pPred[k][n_idx] * ikh_cn;`);
      lines.push(`                    }`);
      lines.push(`                }`);
      lines.push(`                for (uint32_t k = 0U; k < ${yMeasLength}U; ++k) {`);
      lines.push(`                    for (uint32_t m = 0U; m < ${yMeasLength}U; ++m) {`);
      lines.push(`                        sum += ${prefix}_K[r][k] * ${prefix}_R[k][m] * ${prefix}_K[c][m];`);
      lines.push(`                    }`);
      lines.push(`                }`);
      lines.push(`                ${prefix}_pHat[r][c] = sum;`);
      lines.push(`            }`);
      lines.push(`        }`);
      lines.push(`    }`);

      if (xHatId !== undefined) {
        for (let i = 0; i < xLength; i++) {
          lines.push(...renderSignalElementWrite(state, operation, operationIndex, 0, xHatId, `${i}U`, `${prefix}_xHat[${i}]`, layout, member));
        }
      }
      if (yHatId !== undefined) {
        for (let i = 0; i < yMeasLength; i++) {
          lines.push(...renderSignalElementWrite(state, operation, operationIndex, 1, yHatId, `${i}U`, `${prefix}_yHat[${i}]`, layout, member));
        }
      }
      if (innovationId !== undefined) {
        for (let i = 0; i < yMeasLength; i++) {
          lines.push(...renderSignalElementWrite(state, operation, operationIndex, 2, innovationId, `${i}U`, `${prefix}_inn[${i}]`, layout, member));
        }
      }
      if (kId !== undefined) {
        for (let r = 0; r < xLength; r++) {
          for (let c = 0; c < yMeasLength; c++) {
            lines.push(...renderSignalElementWrite(state, operation, operationIndex, 3, kId, `${r * yMeasLength + c}U`, `${prefix}_K[${r}][${c}]`, layout, member));
          }
        }
      }

      for (let i = 0; i < xLength; i++) {
        lines.push(...renderStateSlotElementAssignment(state, xSlot, `${i}U`, `${prefix}_xHat[${i}]`, layout, member, `${operation.id}_x_update_${i}`, layout.errorFields.get(operation.id), operation));
      }
      for (let r = 0; r < xLength; r++) {
        for (let c = 0; c < xLength; c++) {
          lines.push(...renderStateSlotElementAssignment(state, pSlot, `${r * xLength + c}U`, `${prefix}_pHat[${r}][${c}]`, layout, member, `${operation.id}_P_update_${r}_${c}`, layout.errorFields.get(operation.id), operation));
        }
      }

      return lines;
    }
  }
  if (operation.type === 'LMS_ADAPTIVE_FILTER') {
    const w1Slot = stateSlotForRole(operation, 'w1');
    const w2Slot = stateSlotForRole(operation, 'w2');
    const xPrevSlot = stateSlotForRole(operation, 'x_prev');

    const xId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'x') ?? operation.inputSignalIds[0];
    const dId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'd') ?? operation.inputSignalIds[1];
    const lrId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'lr') ?? operation.inputSignalIds[2];

    const yId = operation.outputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'y') ?? operation.outputSignalIds[0];
    const errId = operation.outputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'err') ?? operation.outputSignalIds[1];
    const w1Id = operation.outputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'w1') ?? operation.outputSignalIds[2];
    const w2Id = operation.outputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'w2') ?? operation.outputSignalIds[3];

    const prefix = `lms_${operationIndex}`;
    const lines: string[] = [];

    const xExpr = xId ? signalElementRealExpression(state, xId, layout, member, '0U') : '0.0';
    const dExpr = dId ? signalElementRealExpression(state, dId, layout, member, '0U') : '0.0';
    const lrDefault = cNumber(scalarParameter(operation, ['lr', 'learningRate'], 0.05));
    const lrExpr = lrId ? signalElementRealExpression(state, lrId, layout, member, '0U') : lrDefault;

    const w1Expr = w1Slot ? stateSlotElementRealExpression(w1Slot, layout, member, '0U') : '0.0';
    const w2Expr = w2Slot ? stateSlotElementRealExpression(w2Slot, layout, member, '0U') : '0.0';
    const xPrevExpr = xPrevSlot ? stateSlotElementRealExpression(xPrevSlot, layout, member, '0U') : '0.0';

    lines.push(`    double ${prefix}_x = ${xExpr};`);
    lines.push(`    double ${prefix}_d = ${dExpr};`);
    lines.push(`    double ${prefix}_lr = ${lrExpr};`);
    lines.push(`    double ${prefix}_w1 = ${w1Expr};`);
    lines.push(`    double ${prefix}_w2 = ${w2Expr};`);
    lines.push(`    double ${prefix}_xPrev = ${xPrevExpr};`);

    lines.push(`    double ${prefix}_y = ${prefix}_w1 * ${prefix}_x + ${prefix}_w2 * ${prefix}_xPrev;`);
    lines.push(`    double ${prefix}_err = ${prefix}_d - ${prefix}_y;`);
    lines.push(`    double ${prefix}_nextW1 = ${prefix}_w1 + ${prefix}_lr * ${prefix}_err * ${prefix}_x;`);
    lines.push(`    double ${prefix}_nextW2 = ${prefix}_w2 + ${prefix}_lr * ${prefix}_err * ${prefix}_xPrev;`);
    lines.push(`    double ${prefix}_nextXPrev = ${prefix}_x;`);

    if (yId !== undefined) lines.push(...renderSignalElementWrite(state, operation, operationIndex, 0, yId, '0U', `${prefix}_y`, layout, member));
    if (errId !== undefined) lines.push(...renderSignalElementWrite(state, operation, operationIndex, 1, errId, '0U', `${prefix}_err`, layout, member));
    if (w1Id !== undefined) lines.push(...renderSignalElementWrite(state, operation, operationIndex, 2, w1Id, '0U', `${prefix}_w1`, layout, member));
    if (w2Id !== undefined) lines.push(...renderSignalElementWrite(state, operation, operationIndex, 3, w2Id, '0U', `${prefix}_w2`, layout, member));

    if (w1Slot) lines.push(...renderStateSlotElementAssignment(state, w1Slot, '0U', `${prefix}_nextW1`, layout, member, `${operation.id}_w1_update`, layout.errorFields.get(operation.id), operation));
    if (w2Slot) lines.push(...renderStateSlotElementAssignment(state, w2Slot, '0U', `${prefix}_nextW2`, layout, member, `${operation.id}_w2_update`, layout.errorFields.get(operation.id), operation));
    if (xPrevSlot) lines.push(...renderStateSlotElementAssignment(state, xPrevSlot, '0U', `${prefix}_nextXPrev`, layout, member, `${operation.id}_xPrev_update`, layout.errorFields.get(operation.id), operation));

    return lines;
  }
  return (operation.state?.slots ?? []).flatMap((slot, slotIndex) => {
    if (slot.signalId === null) return [];
    const signal = requireSignal(state, slot.signalId);
    if (signal.shape.kind === 'scalar') {
      return [...renderSignalWrite(
        state,
        operation,
        operationIndex,
        slotIndex,
        slot.signalId,
        expressions?.[slotIndex]
          ?? (slot.numericType.kind === 'boolean'
            ? `instance->${member}.${stateSlotField(slot, layout)}`
            : stateSlotRealExpression(slot, layout, member)),
        layout,
        member,
      )];
    }
    const lines: string[] = [];
    for (let i = 0; i < signal.elementCount; i++) {
      const elemExpr = expressions?.[slotIndex]
        ?? stateSlotElementRealExpression(slot, layout, member, `${i}U`);
      lines.push(
        ...renderSignalElementWrite(
          state,
          operation,
          operationIndex,
          slotIndex,
          slot.signalId,
          `${i}U`,
          elemExpr,
          layout,
          member,
        ),
      );
    }
    return lines;
  });
};

/** Lifecycle output / state computation of one block, in its compute type (float32 blocks run in float). */
const renderStateOutputs = (
  state: SemanticState,
  operation: XBSemanticOperation,
  operationIndex: number,
  layout: XBStateLayout,
  member: string,
  expressions: readonly string[] | null = null,
): string[] => withCompute(state, operation, () =>
  renderStateOutputsInner(state, operation, operationIndex, layout, member, expressions));

const renderOperationFaultSignalSyncForOperation = (
  state: SemanticState,
  operation: XBSemanticOperation,
  layout: XBStateLayout,
  member: string,
): string[] => {
  const field = layout.errorFields.get(operation.id);
  const signalId = numericFaultContract(state, operation).errorSignalId;
  if (field === undefined || signalId === null) return [];
  return [
    `    ${signalStorageExpression(state, signalId, layout, member).expression} = instance->${member}.${field};`,
  ];
};

const renderTransactionalStateOutputs = (
  state: SemanticState,
  operation: XBSemanticOperation,
  outputLines: readonly string[],
  layout: XBStateLayout,
  member: string,
): string[] => {
  const errorField = layout.errorFields.get(operation.id);
  if (errorField === undefined || outputLines.length === 0) {
    return [
      ...outputLines,
      ...renderOperationFaultSignalSyncForOperation(
        state, operation, layout, member,
      ),
    ];
  }
  const errorSignalId = numericFaultContract(state, operation).errorSignalId;
  const outputIds = [...new Set(operation.outputSignalIds)]
    .filter((signalId) => signalId !== errorSignalId);
  const snapshots = outputIds.flatMap((signalId, signalIndex) => {
    const signal = requireSignal(state, signalId);
    const field = layout.signalFields.get(signal.id);
    if (field === undefined) {
      throw new Error(`X-Bridges signal '${signal.id}' lacks generated storage`);
    }
    const components = [{
      field,
      type: numericCType(signal.numericType),
      suffix: 'value',
    }];
    if (signal.numericType.kind === 'fixed') {
      const validity = layout.fixedValidityFields.get(signal.id);
      const real = layout.fixedRealFields.get(signal.id);
      if (validity === undefined || real === undefined) {
        throw new Error(`X-Bridges fixed signal '${signal.id}' lacks sidecar storage`);
      }
      components.push(
        { field: validity, type: 'bool', suffix: 'validity' },
        { field: real, type: 'double', suffix: 'real' },
      );
    }
    return components.map((component, componentIndex) => {
      const name = `xb_output_snapshot_${toCIdentifier(operation.id)}_${signalIndex}_${component.suffix}`;
      if (signal.shape.kind === 'scalar') return {
        declaration: `        ${component.type} ${name};`,
        save: `        ${name} = instance->${member}.${component.field};`,
        restore: `            instance->${member}.${component.field} = ${name};`,
      };
      const index = `xb_output_snapshot_index_${signalIndex}_${componentIndex}`;
      return {
        declaration: `        ${component.type} ${name}${shapeSuffix(signal.shape)};`,
        save: `        (void)memcpy(&${name}, &instance->${member}.${component.field}, sizeof(${name}));`,
        restore: `            (void)memcpy(&instance->${member}.${component.field}, &${name}, sizeof(${name}));`,
      };
    });
  });
  return [
    '    {',
    `        if (!instance->${member}.${errorField}) {`,
    ...snapshots.map((snapshot) => snapshot.declaration),
    ...snapshots.map((snapshot) => snapshot.save),
    ...outputLines.map((line) => `        ${line}`),
    `        if (instance->${member}.${errorField}) {`,
    ...snapshots.map((snapshot) => snapshot.restore),
    '        }',
    '        }',
    '    }',
    ...renderOperationFaultSignalSyncForOperation(
      state, operation, layout, member,
    ),
  ];
};

const renderDirectEvaluation = (
  state: SemanticState,
  xb: XBSemanticModel,
  layout: XBStateLayout,
  member: string,
  forceEvaluation = false,
  minorStage = false,
  onlyOperationId: string | null = null,
): string[] => xb.executionOrder.flatMap((operationId, operationIndex) => {
  if (onlyOperationId !== null && operationId !== onlyOperationId) return [];
  const operation = xb.operations[operationId];
  if (operation === undefined) {
    throw new Error(
      `X-Bridges execution order references missing operation '${operationId}'`,
    );
  }
  // Discontinuous blocks decide their mode at major steps and hold it during the solver stages (Simulink, XBV-164).
  if (minorStage && (operation.type === 'Step' || operation.type === 'RELAY')) return [];
  // STATE_SPACE / DISCRETE_TRANSFER_FUNCTION with D != 0 are direct feedthrough: y = C x + D u uses the input of this tick.
  const stateSpaceFeedthrough = operation.stateful && operation.directFeedthrough
    && (operation.type === 'STATE_SPACE' || operation.type === 'DISCRETE_TRANSFER_FUNCTION');
  if (operation.stateful && operation.type !== 'RELAY' && !stateSpaceFeedthrough) return [];
  const errorField = layout.errorFields.get(operation.id);
  heldModeStage = minorStage;
  let emitted: string[];
  try {
    emitted = stateSpaceFeedthrough
      ? renderTransactionalStateOutputs(
        state, operation, renderStateOutputs(state, operation, operationIndex, layout, member), layout, member)
      : [
        ...operationEmitter(operation)(
          state,
          operation,
          operationIndex,
          layout,
          member,
        ),
      ];
  } finally {
    heldModeStage = false;
  }
  const guarded = errorField === undefined ? emitted : [
    `    if (!instance->${member}.${errorField}) {`,
    ...emitted.map((line) => `    ${line}`),
    '    }',
  ];
  const evaluated = [
    ...guarded,
    ...renderOperationFaultSignalSyncForOperation(
      state, operation, layout, member,
    ),
  ];
  if (
    forceEvaluation
    || operation.schedule.hold === 'none'
    || operation.schedule.periodSubsteps <= 1
  ) return evaluated;
  const counter = layout.counterFields.get(operation.id);
  if (counter === undefined) {
    throw new Error(`X-Bridges operation '${operation.id}' lacks a schedule counter`);
  }
  return [
    `    if (instance->${member}.${counter} == UINT32_C(0)) {`,
    ...guarded.map((line) => `    ${line}`),
    '    }',
    ...renderOperationFaultSignalSyncForOperation(
      state, operation, layout, member,
    ),
  ];
});

const renderTransactionalStateUpdates = (
  operation: XBSemanticOperation,
  updates: readonly string[],
  layout: XBStateLayout,
  member: string,
): string[] => {
  const errorField = layout.errorFields.get(operation.id);
  const slots = operation.state?.slots ?? [];
  if (errorField === undefined || slots.length === 0) return [...updates];
  const stem = `xb_snapshot_${toCIdentifier(operation.id)}`;
  const snapshots = slots.map((slot, index) => {
    const field = stateSlotField(slot, layout);
    const name = `${stem}_${index}`;
    const type = numericCType(slot.numericType);
    const count = slot.initialValues.length;
    if (slot.shape.kind === 'scalar') return {
      declaration: `        ${type} ${name};`,
      save: `        ${name} = instance->${member}.${field};`,
      restore: `            instance->${member}.${field} = ${name};`,
    };
    return {
      declaration: `        ${type} ${name}${shapeSuffix(slot.shape)};`,
      save: `        (void)memcpy(&${name}, &instance->${member}.${field}, sizeof(${name}));`,
      restore: `            (void)memcpy(&instance->${member}.${field}, &${name}, sizeof(${name}));`,
    };
  });
  return [
    '    {',
    `        if (!instance->${member}.${errorField}) {`,
    ...snapshots.map((snapshot) => snapshot.declaration),
    ...snapshots.map((snapshot) => snapshot.save),
    ...updates.map((line) => `        ${line}`),
    `        if (instance->${member}.${errorField}) {`,
    ...snapshots.map((snapshot) => snapshot.restore),
    '        }',
    '        }',
    '    }',
  ];
};

const renderTransactionalStateAndOutputs = (
  state: SemanticState,
  operation: XBSemanticOperation,
  outputLines: readonly string[],
  layout: XBStateLayout,
  member: string,
): string[] => renderTransactionalStateOutputs(
  state,
  operation,
  renderTransactionalStateUpdates(operation, outputLines, layout, member),
  layout,
  member,
);

const renderOperationFaultReset = (
  xb: XBSemanticModel,
  layout: XBStateLayout,
  member: string,
): string[] => xb.executionOrder.flatMap((operationId) => {
  const field = layout.errorFields.get(operationId);
  return field === undefined ? [] : [`    instance->${member}.${field} = false;`];
});

const renderOperationFaultSignalSync = (
  state: SemanticState,
  xb: XBSemanticModel,
  layout: XBStateLayout,
  member: string,
): string[] => xb.executionOrder.flatMap((operationId) => {
  const operation = xb.operations[operationId];
  return operation === undefined
    ? []
    : renderOperationFaultSignalSyncForOperation(
        state, operation, layout, member,
      );
});

const renderDiscreteStateUpdates = (
  state: SemanticState,
  xb: XBSemanticModel,
  layout: XBStateLayout,
  member: string,
): string[] => xb.executionOrder.flatMap((operationId) => withCompute(state, xb.operations[operationId], () => {
  const operation = xb.operations[operationId];
  if (
    operation === undefined
    || !operation.stateful
    || operation.type === 'INTEGRATOR_CONTINUOUS'
    || operation.type === 'Integrator'
  ) return [];
  const counter = layout.counterFields.get(operation.id);
  if (counter === undefined) {
    throw new Error(`X-Bridges operation '${operation.id}' lacks a schedule counter`);
  }
  const withFaultSync = (rendered: readonly string[]): string[] => [
    ...rendered,
    ...renderOperationFaultSignalSyncForOperation(
      state, operation, layout, member,
    ),
  ];
  const firstInput = operation.inputSignalIds[0];
  const firstInputIsVector = (operation.type === 'RATE_LIMITER'
    || operation.type === 'LOW_PASS_FILTER'
    || operation.type === 'HIGH_PASS_FILTER'
    || operation.type === 'MOVING_AVERAGE')
    && firstInput !== undefined
    && state.xBridges!.signals[firstInput]?.shape.kind !== 'scalar';
  const input = (operation.type === 'STATE_SPACE' || operation.type === 'DISCRETE_TRANSFER_FUNCTION' || operation.type === 'KALMAN_FILTER' || operation.type === 'EXTENDED_KALMAN_FILTER' || firstInputIsVector) || operation.inputSignalIds[0] === undefined
    ? '0.0'
    : signalRealExpression(state, operation.inputSignalIds[0], layout, member);
  if (operation.type === 'STATE_SPACE' && operation.parameters.representation === 'continuous') {
    // Continuous representation: integrated by the solver stages, or (explicit positive sampleTime, canvas) held.
    return [];
  }
  if (operation.type === 'STATE_SPACE' || operation.type === 'DISCRETE_TRANSFER_FUNCTION') {
    let effectiveOp = operation;
    if (operation.type === 'DISCRETE_TRANSFER_FUNCTION' && (operation.parameters.A === undefined || operation.parameters.C === undefined)) {
      const ss = synthesizeTransferFunctionStateSpace(operation.parameters.numerator, operation.parameters.denominator);
      effectiveOp = { ...operation, parameters: { ...operation.parameters, A: ss.A, B: ss.B, C: ss.C, D: ss.D } };
    }
    const xSlot = stateSlotForRole(effectiveOp, 'x');
    const inputId = effectiveOp.inputSignalIds[0];
    if (xSlot === undefined || inputId === undefined) {
      throw new Error(`X-Bridges STATE_SPACE '${effectiveOp.id}' requires x state and input signals`);
    }
    const inputSignal = requireSignal(state, inputId);
    const dimension = xSlot.initialValues.length;
    if (dimension === 0) {
      throw new Error(`X-Bridges STATE_SPACE '${effectiveOp.id}' requires a non-empty state vector`);
    }
    const coefficientByRow = (name: string, column: number): string =>
      Array.from({ length: dimension }, (_, row) =>
        `(xb_row == ${row}U ? ${cNumber(matrixParameterValue(effectiveOp, name, row, column, 0))}`)
        .join(' : ') + ' : 0.0' + ')'.repeat(dimension);
    // Matrix coefficients are emitted directly from validated, finite parameters;
    // loop bounds remain literal dimensions from the semantic IR.
    const updateLines: string[] = [
      '    {',
      `        double xb_state_space_next[${dimension}U];`,
      `        for (uint32_t xb_row = 0U; xb_row < ${dimension}U; ++xb_row) {`,
      '            double xb_sum = 0.0;',
    ];
    for (let column = 0; column < dimension; column++) {
      updateLines.push(`            xb_sum += (${coefficientByRow('A', column)}) * ${stateSlotElementRealExpression(xSlot, layout, member, `${column}U`)};`);
    }
    for (let column = 0; column < inputSignal.elementCount; column++) {
      updateLines.push(`            xb_sum += (${coefficientByRow('B', column)}) * ${signalElementRealExpression(state, inputId, layout, member, `${column}U`)};`);
    }
    updateLines.push('            xb_state_space_next[xb_row] = xb_sum;', '        }',
      `        for (uint32_t xb_row = 0U; xb_row < ${dimension}U; ++xb_row) {`,
      ...renderStateSlotElementAssignment(state, xSlot, 'xb_row', 'xb_state_space_next[xb_row]', layout, member, `${operation.id}_state_space_update`, layout.errorFields.get(operation.id), operation).map((line) => `    ${line}`),
      '        }', '    }');
    const transactional = renderTransactionalStateUpdates(operation, updateLines, layout, member);
    if (operation.schedule.hold === 'none' || operation.schedule.periodSubsteps <= 1) return withFaultSync(transactional);
    return withFaultSync([`    if (instance->${member}.${counter} == UINT32_C(0)) {`, ...transactional.map((line) => `    ${line}`), '    }']);
  }
  if (operation.type === 'PID_BASIC' || operation.type === 'PID_CONTROLLER') {
    const iSlot = stateSlotForRole(operation, 'i_state');
    const dSlot = stateSlotForRole(operation, 'd_state');
    const lastESlot = stateSlotForRole(operation, 'last_e');
    if (iSlot === undefined || dSlot === undefined || lastESlot === undefined) {
      throw new Error(`X-Bridges PID_BASIC '${operation.id}' requires i_state, d_state, and last_e`);
    }
    const identifier = toCIdentifier(operation.id);
    // Continuous form (euler / rk4): the integrator and filter states are advanced by the solver stages (XBV-159).
    const solverIntegrates = isContinuousPid(operation) && state.xBridges!.solver.kind !== 'discrete';
    const updates = [
      ...(solverIntegrates ? [] : renderStateSlotAssignment(state, iSlot, `xb_pid_${identifier}_i`, layout, member, `${operation.id}_i_state_update`, layout.errorFields.get(operation.id), operation)),
      ...(solverIntegrates ? [] : renderStateSlotAssignment(state, dSlot, `xb_pid_${identifier}_d`, layout, member, `${operation.id}_d_state_update`, layout.errorFields.get(operation.id), operation)),
      ...renderStateSlotAssignment(state, lastESlot, `xb_pid_${identifier}_last_e`, layout, member, `${operation.id}_last_e_state_update`, layout.errorFields.get(operation.id), operation),
      ...renderClampUpdates(state, operation, layout, member),
    ];
    const block = ['    {', ...renderPIDComputation(state, operation, layout, member),
      ...renderTransactionalStateUpdates(operation, updates, layout, member).map((line) => `    ${line}`), '    }'];
    if (operation.schedule.hold === 'none' || operation.schedule.periodSubsteps <= 1) return withFaultSync(block);
    return withFaultSync([`    if (instance->${member}.${counter} == UINT32_C(0)) {`, ...block.map((line) => `    ${line}`), '    }']);
  }
  if (operation.type === 'WHITE_NOISE' || operation.type === 'BAND_LIMITED_NOISE') {
    const rngSlot = stateSlotForRole(operation, 'rng_state');
    const spareSlot = stateSlotForRole(operation, 'spare_normal');
    const hasSpareSlot = stateSlotForRole(operation, 'has_spare_normal');
    const filterSlot = stateSlotForRole(operation, 'filter_state');
    
    if (rngSlot === undefined || spareSlot === undefined || hasSpareSlot === undefined) {
      throw new Error(`X-Bridges NOISE '${operation.id}' requires rng_state, spare_normal, and has_spare_normal`);
    }
    
    const rng = stateSlotRealExpression(rngSlot, layout, member);
    const spare = stateSlotRealExpression(spareSlot, layout, member);
    const hasSpare = stateSlotRealExpression(hasSpareSlot, layout, member);
    const mean = cNumber(scalarParameter(operation, ['mean'], 0));
    const variance = cNumber(scalarParameter(operation, ['variance'], 1));
    const opCId = toCIdentifier(operation.id);
    const prefix = `${opCId}_update`;
    
    const lines = [
      `double ${prefix}_nextRng = ${rng};`,
      `double ${prefix}_nextSpare = ${spare};`,
      `double ${prefix}_nextHasSpare = ${hasSpare};`,
      `double ${prefix}_white = 0.0;`,
      `if (${hasSpare} != 0.0) {`,
      `  ${prefix}_nextHasSpare = 0.0;`,
      `  ${prefix}_white = ${mean} + sqrt(fmax(0.0, ${variance})) * ${spare};`,
      `} else {`,
      `  uint32_t s = (uint32_t)(${rng});`,
      `  if (s == 0) s = 0x6d2b79f5;`,
      `  s ^= s << 13; s ^= s >> 17; s ^= s << 5;`,
      `  double u1 = (s + 0.5) / 4294967296.0;`,
      `  s ^= s << 13; s ^= s >> 17; s ^= s << 5;`,
      `  double u2 = (s + 0.5) / 4294967296.0;`,
      `  ${prefix}_nextRng = (double)s;`,
      `  double normal = sqrt(-2.0 * log(u1)) * sin(2.0 * 3.14159265358979323846 * u2);`,
      `  ${prefix}_nextSpare = sqrt(-2.0 * log(u1)) * cos(2.0 * 3.14159265358979323846 * u2);`,
      `  ${prefix}_nextHasSpare = 1.0;`,
      `  ${prefix}_white = ${mean} + sqrt(fmax(0.0, ${variance})) * normal;`,
      `}`,
      `(void)${prefix}_white;`,
    ];
    
    const noiseUpdates = [
      ...renderStateSlotAssignment(state, rngSlot, `${prefix}_nextRng`, layout, member, `${opCId}_rng_state_update`, layout.errorFields.get(operation.id), operation),
      ...renderStateSlotAssignment(state, spareSlot, `${prefix}_nextSpare`, layout, member, `${opCId}_spare_normal_update`, layout.errorFields.get(operation.id), operation),
      ...renderStateSlotAssignment(state, hasSpareSlot, `(${prefix}_nextHasSpare != 0.0)`, layout, member, `${opCId}_has_spare_normal_update`, layout.errorFields.get(operation.id), operation),
    ];
    
    if (operation.type === 'BAND_LIMITED_NOISE' && filterSlot !== undefined) {
      const prevFilter = stateSlotRealExpression(filterSlot, layout, member);
      const fc = cNumber(scalarParameter(operation, ['fc'], 100));
      const noiseDt = Number(scalarParameter(operation, ['sampleTime', 'dt'], state.xBridges!.solver.stepSeconds));
          const dt = cNumber(noiseDt > 0 ? noiseDt : state.xBridges!.solver.stepSeconds);
      lines.push(`double ${prefix}_fcCoeff = (${dt}) / ((1.0 / (2.0 * 3.14159265358979323846 * (${fc}))) + (${dt}));`);
      lines.push(`double ${prefix}_nextFilter = ${prevFilter} + ${prefix}_fcCoeff * (${prefix}_white - ${prevFilter});`);
      noiseUpdates.push(...renderStateSlotAssignment(state, filterSlot, `${prefix}_nextFilter`, layout, member, `${opCId}_filter_state_update`, layout.errorFields.get(operation.id), operation));
    }
    
    const block = ['    {', ...lines.map((line) => `      ${line}`), ...renderTransactionalStateUpdates(operation, noiseUpdates, layout, member).map((line) => `    ${line}`), '    }'];
    const effectiveSubsteps = operation.schedule.periodSubsteps;
    if (operation.schedule.hold === 'none' && effectiveSubsteps <= 1) return withFaultSync(block);
    return withFaultSync([`    if (instance->${member}.${counter} == UINT32_C(0)) {`, ...block.map((line: string) => `    ${line}`), '    }']);
  }
  if (operation.type === 'KALMAN_FILTER') {
    return [];
  }
  if (operation.type === 'DFlipFlop') {
    const qSlot = stateSlotForRole(operation, 'q');
    const lastClkSlot = stateSlotForRole(operation, 'lastClk');
    const qbarSlot = stateSlotForRole(operation, 'qbar');
    if (qSlot && lastClkSlot) {
      const dSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'd') ?? operation.inputSignalIds[0];
      const clkSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'clk') ?? operation.inputSignalIds[1];
      const rstSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'rst') ?? operation.inputSignalIds[2];

      const dExpr = dSigId ? signalRealExpression(state, dSigId, layout, member) : '0.0';
      const clkExpr = clkSigId ? signalRealExpression(state, clkSigId, layout, member) : '0.0';
      const rstExpr = rstSigId ? signalRealExpression(state, rstSigId, layout, member) : '0.0';

      const qPrev = stateSlotRealExpression(qSlot, layout, member);
      const lastClkPrev = stateSlotRealExpression(lastClkSlot, layout, member);

      const prefix = `${toCIdentifier(operation.id)}_dff`;

      const lines = [
        '    {',
        `        const double ${prefix}_d = ${dExpr};`,
        `        const double ${prefix}_clk = ${clkExpr};`,
        `        const double ${prefix}_rst = ${rstExpr};`,
        `        const double ${prefix}_q_prev = ${qPrev};`,
        `        const double ${prefix}_last_clk_prev = ${lastClkPrev};`,
        `        const bool ${prefix}_rising = (${prefix}_last_clk_prev == 0.0) && (${prefix}_clk != 0.0);`,
        `        double ${prefix}_next_q = ${prefix}_q_prev;`,
        `        if (${prefix}_rst != 0.0) {`,
        `            ${prefix}_next_q = 0.0;`,
        `        } else if (${prefix}_rising) {`,
        `            ${prefix}_next_q = (${prefix}_d != 0.0) ? 1.0 : 0.0;`,
        `        }`,
        `        const double ${prefix}_next_last_clk = (${prefix}_clk != 0.0) ? 1.0 : 0.0;`,
        `        const double ${prefix}_next_qbar = (${prefix}_next_q != 0.0) ? 0.0 : 1.0;`,
      ];

      const assignLines = [
        ...renderStateSlotAssignment(state, qSlot, `${prefix}_next_q`, layout, member, `${operation.id}_q_update`, layout.errorFields.get(operation.id), operation).map(l => `    ${l}`),
        ...renderStateSlotAssignment(state, lastClkSlot, `${prefix}_next_last_clk`, layout, member, `${operation.id}_lastClk_update`, layout.errorFields.get(operation.id), operation).map(l => `    ${l}`),
      ];
      if (qbarSlot) {
        assignLines.push(...renderStateSlotAssignment(state, qbarSlot, `${prefix}_next_qbar`, layout, member, `${operation.id}_qbar_update`, layout.errorFields.get(operation.id), operation).map(l => `    ${l}`));
      }
      lines.push(...assignLines, '    }');

      const transactional = renderTransactionalStateUpdates(operation, lines, layout, member);
      const effectiveSubsteps = operation.schedule.periodSubsteps;
      if (operation.schedule.hold === 'none' && effectiveSubsteps <= 1) return withFaultSync(transactional);
      return withFaultSync([`    if (instance->${member}.${counter} == UINT32_C(0)) {`, ...transactional.map((l) => `    ${l}`), '    }']);
    }
  }

  if (operation.type === 'JKFlipFlop') {
    const qSlot = stateSlotForRole(operation, 'q');
    const lastClkSlot = stateSlotForRole(operation, 'lastClk');
    const qbarSlot = stateSlotForRole(operation, 'qbar');
    if (qSlot && lastClkSlot) {
      const jSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'j') ?? operation.inputSignalIds[0];
      const kSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'k') ?? operation.inputSignalIds[1];
      const clkSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'clk') ?? operation.inputSignalIds[2];
      const rstSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'rst') ?? operation.inputSignalIds[3];

      const jExpr = jSigId ? signalRealExpression(state, jSigId, layout, member) : '0.0';
      const kExpr = kSigId ? signalRealExpression(state, kSigId, layout, member) : '0.0';
      const clkExpr = clkSigId ? signalRealExpression(state, clkSigId, layout, member) : '0.0';
      const rstExpr = rstSigId ? signalRealExpression(state, rstSigId, layout, member) : '0.0';

      const qPrev = stateSlotRealExpression(qSlot, layout, member);
      const lastClkPrev = stateSlotRealExpression(lastClkSlot, layout, member);

      const prefix = `${toCIdentifier(operation.id)}_jk`;

      const lines = [
        '    {',
        `        const double ${prefix}_j = ${jExpr};`,
        `        const double ${prefix}_k = ${kExpr};`,
        `        const double ${prefix}_clk = ${clkExpr};`,
        `        const double ${prefix}_rst = ${rstExpr};`,
        `        const double ${prefix}_q_prev = ${qPrev};`,
        `        const double ${prefix}_last_clk_prev = ${lastClkPrev};`,
        `        const bool ${prefix}_rising = (${prefix}_last_clk_prev == 0.0) && (${prefix}_clk != 0.0);`,
        `        const bool ${prefix}_j_high = ${prefix}_j != 0.0;`,
        `        const bool ${prefix}_k_high = ${prefix}_k != 0.0;`,
        `        double ${prefix}_next_q = ${prefix}_q_prev;`,
        `        if (${prefix}_rst != 0.0) {`,
        `            ${prefix}_next_q = 0.0;`,
        `        } else if (${prefix}_rising) {`,
        `            if (${prefix}_j_high && ${prefix}_k_high) {`,
        `                ${prefix}_next_q = (${prefix}_q_prev != 0.0) ? 0.0 : 1.0;`,
        `            } else if (${prefix}_j_high) {`,
        `                ${prefix}_next_q = 1.0;`,
        `            } else if (${prefix}_k_high) {`,
        `                ${prefix}_next_q = 0.0;`,
        `            }`,
        `        }`,
        `        const double ${prefix}_next_last_clk = (${prefix}_clk != 0.0) ? 1.0 : 0.0;`,
        `        const double ${prefix}_next_qbar = (${prefix}_next_q != 0.0) ? 0.0 : 1.0;`,
      ];

      const assignLines = [
        ...renderStateSlotAssignment(state, qSlot, `${prefix}_next_q`, layout, member, `${operation.id}_q_update`, layout.errorFields.get(operation.id), operation).map(l => `    ${l}`),
        ...renderStateSlotAssignment(state, lastClkSlot, `${prefix}_next_last_clk`, layout, member, `${operation.id}_lastClk_update`, layout.errorFields.get(operation.id), operation).map(l => `    ${l}`),
      ];
      if (qbarSlot) {
        assignLines.push(...renderStateSlotAssignment(state, qbarSlot, `${prefix}_next_qbar`, layout, member, `${operation.id}_qbar_update`, layout.errorFields.get(operation.id), operation).map(l => `    ${l}`));
      }
      lines.push(...assignLines, '    }');

      const transactional = renderTransactionalStateUpdates(operation, lines, layout, member);
      const effectiveSubsteps = operation.schedule.periodSubsteps;
      if (operation.schedule.hold === 'none' && effectiveSubsteps <= 1) return withFaultSync(transactional);
      return withFaultSync([`    if (instance->${member}.${counter} == UINT32_C(0)) {`, ...transactional.map((l) => `    ${l}`), '    }']);
    }
  }

  if (operation.type === 'Register') {
    const valSlot = stateSlotForRole(operation, 'value');
    const lastClkSlot = stateSlotForRole(operation, 'lastClk');
    if (valSlot && lastClkSlot) {
      const dataSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'in' || state.xBridges!.signals[id]?.portId === 'data') ?? operation.inputSignalIds[0];
      const clkSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'clk') ?? operation.inputSignalIds[1];
      const enSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'en') ?? operation.inputSignalIds[2];
      const rstSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'rst') ?? operation.inputSignalIds[3];

      const dataExpr = dataSigId ? signalRealExpression(state, dataSigId, layout, member) : '0.0';
      const clkExpr = clkSigId ? signalRealExpression(state, clkSigId, layout, member) : '0.0';
      const enExpr = enSigId ? signalRealExpression(state, enSigId, layout, member) : '1.0';
      const rstExpr = rstSigId ? signalRealExpression(state, rstSigId, layout, member) : '0.0';

      const valPrev = stateSlotRealExpression(valSlot, layout, member);
      const lastClkPrev = stateSlotRealExpression(lastClkSlot, layout, member);

      const bitWidth = Number(scalarParameter(operation, ['bitWidth'], 8));
      const maskHex = bitWidth >= 32 ? 'UINT32_C(0xFFFFFFFF)' : `UINT32_C(0x${((1 << bitWidth) - 1).toString(16).toUpperCase()})`;

      const prefix = `${toCIdentifier(operation.id)}_reg`;

      const lines = [
        '    {',
        `        const double ${prefix}_data = ${dataExpr};`,
        `        const double ${prefix}_clk = ${clkExpr};`,
        `        const double ${prefix}_en = ${enExpr};`,
        `        const double ${prefix}_rst = ${rstExpr};`,
        `        const double ${prefix}_val_prev = ${valPrev};`,
        `        const double ${prefix}_last_clk_prev = ${lastClkPrev};`,
        `        const bool ${prefix}_rising = (${prefix}_last_clk_prev == 0.0) && (${prefix}_clk != 0.0);`,
        `        double ${prefix}_next_val = ${prefix}_val_prev;`,
        `        if (${prefix}_rst != 0.0) {`,
        `            ${prefix}_next_val = 0.0;`,
        `        } else if (${prefix}_rising && (${prefix}_en != 0.0)) {`,
        `            const uint32_t ${prefix}_raw = SM_isfinite(${prefix}_data) ? (uint32_t)(int32_t)${prefix}_data : 0U;`,
        `            ${prefix}_next_val = (double)(${prefix}_raw & ${maskHex});`,
        `        }`,
        `        const double ${prefix}_next_last_clk = (${prefix}_clk != 0.0) ? 1.0 : 0.0;`,
      ];

      const assignLines = [
        ...renderStateSlotAssignment(state, valSlot, `${prefix}_next_val`, layout, member, `${operation.id}_val_update`, layout.errorFields.get(operation.id), operation).map(l => `    ${l}`),
        ...renderStateSlotAssignment(state, lastClkSlot, `${prefix}_next_last_clk`, layout, member, `${operation.id}_lastClk_update`, layout.errorFields.get(operation.id), operation).map(l => `    ${l}`),
      ];
      lines.push(...assignLines, '    }');

      const transactional = renderTransactionalStateUpdates(operation, lines, layout, member);
      const effectiveSubsteps = operation.schedule.periodSubsteps;
      if (operation.schedule.hold === 'none' && effectiveSubsteps <= 1) return withFaultSync(transactional);
      return withFaultSync([`    if (instance->${member}.${counter} == UINT32_C(0)) {`, ...transactional.map((l) => `    ${l}`), '    }']);
    }
  }

  if (operation.type === 'Counter') {
    const countSlot = stateSlotForRole(operation, 'count');
    const lastClkSlot = stateSlotForRole(operation, 'lastClk');
    if (countSlot && lastClkSlot) {
      const clkSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'clk') ?? operation.inputSignalIds[0];
      const enSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'en') ?? operation.inputSignalIds[1];
      const rstSigId = operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'rst') ?? operation.inputSignalIds[2];

      const clkExpr = clkSigId ? signalRealExpression(state, clkSigId, layout, member) : '0.0';
      const enExpr = enSigId ? signalRealExpression(state, enSigId, layout, member) : '1.0';
      const rstExpr = rstSigId ? signalRealExpression(state, rstSigId, layout, member) : '0.0';

      const countPrev = stateSlotRealExpression(countSlot, layout, member);
      const lastClkPrev = stateSlotRealExpression(lastClkSlot, layout, member);

      const maxValue = cNumber(scalarParameter(operation, ['maxValue', 'max'], 255));
      const initialVal = cNumber(scalarParameter(operation, ['initialValue', 'initial'], 0));
      const stepVal = cNumber(scalarParameter(operation, ['step', 'stepValue'], 1));

      const prefix = `${toCIdentifier(operation.id)}_cnt`;

      const lines = [
        '    {',
        `        const double ${prefix}_clk = ${clkExpr};`,
        `        const double ${prefix}_en = ${enExpr};`,
        `        const double ${prefix}_rst = ${rstExpr};`,
        `        const double ${prefix}_count_prev = ${countPrev};`,
        `        const double ${prefix}_last_clk_prev = ${lastClkPrev};`,
        `        const bool ${prefix}_rising = (${prefix}_last_clk_prev == 0.0) && (${prefix}_clk != 0.0);`,
        `        double ${prefix}_next_count = ${prefix}_count_prev;`,
        `        if (${prefix}_rst != 0.0) {`,
        `            ${prefix}_next_count = ${initialVal};`,
        `        } else if (${prefix}_rising && (${prefix}_en != 0.0)) {`,
        `            ${prefix}_next_count = ${prefix}_count_prev + (${stepVal});`,
        `            if (${prefix}_next_count > (${maxValue})) {`,
        `                ${prefix}_next_count = ${initialVal};`,
        `            }`,
        '        }',
        `        const double ${prefix}_next_last_clk = (${prefix}_clk != 0.0) ? 1.0 : 0.0;`,
      ];

      const assignLines = [
        ...renderStateSlotAssignment(state, countSlot, `${prefix}_next_count`, layout, member, `${operation.id}_count_update`, layout.errorFields.get(operation.id), operation).map(l => `    ${l}`),
        ...renderStateSlotAssignment(state, lastClkSlot, `${prefix}_next_last_clk`, layout, member, `${operation.id}_lastClk_update`, layout.errorFields.get(operation.id), operation).map(l => `    ${l}`),
      ];
      lines.push(...assignLines, '    }');

      const transactional = renderTransactionalStateUpdates(operation, lines, layout, member);
      const effectiveSubsteps = operation.schedule.periodSubsteps;
      if (operation.schedule.hold === 'none' && effectiveSubsteps <= 1) return withFaultSync(transactional);
      return withFaultSync([`    if (instance->${member}.${counter} == UINT32_C(0)) {`, ...transactional.map((l) => `    ${l}`), '    }']);
    }
  }

  if (operation.type === 'DELAY' || operation.type === 'UNIT_DELAY') {
    const bufferSlot = stateSlotForRole(operation, 'buffer') ?? operation.state?.slots.find(s => s.role !== 'index');
    const indexSlot = stateSlotForRole(operation, 'index');
    if (bufferSlot && indexSlot) {
      const bufferField = layout.slotFields.get(bufferSlot.id);
      const indexField = layout.slotFields.get(indexSlot.id);
      if (bufferField && indexField) {
        const inputSignalId = operation.inputSignalIds[0] ?? '';
        const inputSignal = state.xBridges!.signals[inputSignalId];
        const elementCount = inputSignal ? inputSignal.elementCount : 1;
        const delayLength = operation.delayParameters?.delayLength ?? 1;

        const updateLines: string[] = ['    {'];
        updateLines.push(`        uint32_t xb_delay_idx = instance->${member}.${indexField};`);
        for (let m = 0; m < elementCount; m++) {
          const inputElemExpr = signalElementRealExpression(state, inputSignalId, layout, member, `${m}U`);
          updateLines.push(`        instance->${member}.${bufferField}[xb_delay_idx * ${elementCount}U + ${m}U] = (${numericCType(bufferSlot.numericType)})(${inputElemExpr});`);
        }
        updateLines.push(`        instance->${member}.${indexField} = (xb_delay_idx + 1U) % ${delayLength}U;`, '    }');

        const transactional = renderTransactionalStateUpdates(operation, updateLines, layout, member);
        if (operation.schedule.hold === 'zero-order' || operation.schedule.periodSubsteps > 1) {
          return withFaultSync([`    if (instance->${member}.${counter} == UINT32_C(0)) {`, ...transactional.map((line) => `    ${line}`), '    }']);
        }
        return withFaultSync(transactional);
      }
    }
  }
  const updates = (operation.state?.slots ?? []).flatMap((slot, slotIndex) => {
    switch (operation.type) {
      case 'DELAY':
      case 'UNIT_DELAY':
      case 'MEMORY':
        return renderStateSlotAssignment(
          state, slot, input, layout, member, `${operation.id}_${slotIndex}_update`, layout.errorFields.get(operation.id), operation,
        );
      case 'INTEGRATOR_DISCRETE': {
        const dt = cNumber(scalarParameter(operation, ['sample_time', 'sampleTime', 'dt'], 1));
        const halfDt = derivedConstant(0.5 * Number(scalarParameter(operation, ['sample_time', 'sampleTime', 'dt'], 1)), `(0.5 * (${dt}))`);
        const method = String(operation.parameters.method ?? 'forward_euler');
        const stateExpr = stateSlotRealExpression(slot, layout, member);
        const uPrevSlot = operation.state?.slots.find(s => s.role === 'u_prev');
        const uInputExpr = uPrevSlot && method !== 'backward_euler'
          ? stateSlotRealExpression(uPrevSlot, layout, member)
          : input;
        let updateExpr: string;
        if (slot.role === 'u_prev') {
          updateExpr = `${input}`;
        } else if (method === 'trapezoidal' || method === 'tustin') {
          const uPrev = uPrevSlot ? stateSlotRealExpression(uPrevSlot, layout, member) : input;
          updateExpr = `${stateExpr} + ${halfDt} * ((${input}) + (${uPrev}))`;
        } else {
          updateExpr = `${stateExpr} + (${dt}) * (${uInputExpr})`;
        }
        return renderStateSlotAssignment(
          state,
          slot,
          updateExpr,
          layout,
          member,
          `${operation.id}_${slotIndex}_update`,
          layout.errorFields.get(operation.id), operation,
        );
      }
      case 'PID_CONTROLLER': {
        const feedbackId = operation.inputSignalIds[1];
        const feedback = feedbackId === undefined
          ? '0.0'
          : signalRealExpression(state, feedbackId, layout, member);
        const error = `((${input}) - (${feedback}))`;
        const proportional = cNumber(scalarParameter(operation, ['Kp', 'kp'], 1));
        const integral = cNumber(scalarParameter(operation, ['Ki', 'ki'], 0));
        const step = cNumber(scalarParameter(operation, ['sampleTime', 'dt'], 1));
        const minimum = cNumber(scalarParameter(operation, ['min', 'minimum'], -100));
        const maximum = cNumber(scalarParameter(operation, ['max', 'maximum'], 100));
        return renderStateSlotAssignment(
          state,
          slot,
          `fmax(${minimum}, fmin(${maximum}, (${proportional}) * ${error} + ${stateSlotRealExpression(slot, layout, member)} + (${integral}) * ${error} * (${step})))`,
          layout,
          member,
          `${operation.id}_${slotIndex}_update`,
          layout.errorFields.get(operation.id), operation,
        );
      }
      case 'RATE_LIMITER': {
        const isnanFn = 'SM_isnan';
        const nanVal = '((double)NAN)';

        const rising = cNumber(scalarParameter(operation, ['risingSlewRate', 'risingLimit'], 1));
        const fallingParam = operation.parameters.fallingSlewRate !== undefined ? scalarParameter(operation, ['fallingSlewRate'], 1) : undefined;
        const falling = fallingParam !== undefined
          ? cNumber(fallingParam)
          : `(-fabs(${cNumber(scalarParameter(operation, ['fallingLimit'], 1))}))`;
        const rawDt = operation.parameters.sampleTime ?? operation.parameters.dt;
        const parsedDt = typeof rawDt === 'number' ? rawDt : (typeof rawDt === 'string' ? parseFloat(rawDt) : NaN);
        const dtValue = cNumber(Number.isFinite(parsedDt) && parsedDt > 0 ? parsedDt : (state.xBridges?.solver?.stepSeconds ?? 0.01));
        // D12: with an inherited/continuous sample time the first output is the initial condition (no time elapsed).
        const dt = operation.parameters.sampleTimeInherited === true
          ? `((instance->${member}.at_chart_start && (instance->${member}.sim_time == 0)) ? 0.0 : ${dtValue})`
          : dtValue;
        const risingStep = rateStepExpression(operation, member, Number(scalarParameter(operation, ['risingSlewRate', 'risingLimit'], 1)), rising, dt,
          Number.isFinite(parsedDt) && parsedDt > 0 ? parsedDt : (state.xBridges?.solver?.stepSeconds ?? 0.01));
        const fallingStep = rateStepExpression(operation, member,
          fallingParam !== undefined ? Number(fallingParam) : -Math.abs(Number(scalarParameter(operation, ['fallingLimit'], 1))), falling, dt,
          Number.isFinite(parsedDt) && parsedDt > 0 ? parsedDt : (state.xBridges?.solver?.stepSeconds ?? 0.01));
        const inputId = operation.inputSignalIds[0];
        const inputSignal = inputId === undefined ? undefined : requireSignal(state, inputId);
        if (inputSignal?.shape.kind !== 'scalar' || slot.shape.kind !== 'scalar') {
          if (inputId === undefined || slot.shape.kind !== 'vector') return [];
          const count = slot.shape.length;
          return Array.from({ length: count }, (_, index) => {
            const indexText = `${index}U`;
            const current = signalElementRealExpression(state, inputId, layout, member, indexText);
            const previous = stateSlotElementRealExpression(slot, layout, member, indexText);
            const expr = `(${isnanFn}(${current}) || ${isnanFn}(${previous})) ? ${nanVal} : (((${current}) - (${previous}) > ${risingStep}) ? (${previous}) + ${risingStep} : (((${current}) - (${previous}) < ${fallingStep}) ? (${previous}) + ${fallingStep} : (${current})))`;
            return renderStateSlotElementAssignment(
              state, slot, indexText, expr, layout,
              member,
              `${operation.id}_${slotIndex}_update_${index}`,
              layout.errorFields.get(operation.id), operation,
            );
          }).flat();
        }
        const prev_y = stateSlotRealExpression(slot, layout, member);

        const expr = `(${isnanFn}(${input}) || ${isnanFn}(${prev_y})) ? ${nanVal} : (((${input}) - (${prev_y}) > ${risingStep}) ? (${prev_y}) + ${risingStep} : (((${input}) - (${prev_y}) < ${fallingStep}) ? (${prev_y}) + ${fallingStep} : (${input})))`;

        return renderStateSlotAssignment(
          state, slot,
          expr,
          layout, member, `${operation.id}_${slotIndex}_update`, layout.errorFields.get(operation.id), operation,
        );
      }
      case 'RELAY': {
        const switchOn = cNumber(scalarParameter(operation, ['switchOn'], 1));
        const switchOff = cNumber(scalarParameter(operation, ['switchOff'], 0));
        const prev_on = stateSlotRealExpression(slot, layout, member);
        return renderStateSlotAssignment(
          state, slot,
          `(${input} >= ${switchOn} || (${prev_on} != 0.0 && ${input} > ${switchOff})) ? 1.0 : 0.0`,
          layout, member, `${operation.id}_${slotIndex}_update`, layout.errorFields.get(operation.id), operation,
        );
      }
      case 'Inport':
      case 'Outport':
      case 'Step':
      case 'Clock':
      case 'CLOCK':
      case 'SIX_STEP_COMMUTATION':
      case 'DFlipFlop':
      case 'JKFlipFlop':
      case 'Counter':
      case 'Register':
      case 'WaveformGen':
      case 'BAND_LIMITED_NOISE': {
        const filterSlot = operation.state?.slots.find((s) => s.role === 'filter_state');
        if (filterSlot && slot.id === filterSlot.id) {
          const outputSignalId = operation.outputSignalIds[0];
          if (outputSignalId !== undefined) {
            const outExpr = signalElementRealExpression(state, outputSignalId, layout, member, '0U');
            return renderStateSlotAssignment(
              state, slot, outExpr, layout, member, `${operation.id}_${slotIndex}_update`, layout.errorFields.get(operation.id), operation,
            );
          }
        }
        return [];
      }
      case 'LOW_PASS_FILTER':
      case 'HIGH_PASS_FILTER':
      case 'MOVING_AVERAGE':
      case 'KALMAN_FILTER':
      case 'EXTENDED_KALMAN_FILTER':
      case 'LMS_ADAPTIVE_FILTER':
        return [];
      default:
        throw new Error(
          `X-Bridges stateful operation '${operation.id}' has unsupported type '${operation.type}'`,
        );
    }
  });
  if (updates.length === 0) return [];
  const transactional = renderTransactionalStateUpdates(operation, updates, layout, member);
  const effectiveSubsteps = operation.schedule.periodSubsteps * Math.max(1, state.xBridges!.solver.substepsPerTick ?? 1);
  if (operation.schedule.hold === 'none' && effectiveSubsteps <= 1) {
    return withFaultSync(transactional);
  }
  return withFaultSync([
    `    if (instance->${member}.${counter} == UINT32_C(0)) {`,
    ...transactional.map((line) => `    ${line}`),
    '    }',
  ]);
}));

interface ContinuousOperationSlot {
  readonly operation: XBSemanticOperation;
  readonly operationIndex: number;
  readonly slot: XBSemanticStateSlot;
  readonly slotIndex: number;
  /** Element of a vector state (continuous STATE_SPACE); null for a scalar slot. */
  readonly element: number | null;
  readonly kind: 'integrator' | 'filter' | 'pid_i' | 'pid_d' | 'state_space';
}

const continuousOperationSlots = (
  xb: XBSemanticModel,
): ContinuousOperationSlot[] => xb.executionOrder.flatMap<ContinuousOperationSlot>((operationId, operationIndex) => {
  const operation = xb.operations[operationId];
  if (operation !== undefined && isContinuousFilter(operation)) {
    const slotIndex = (operation.state?.slots ?? []).findIndex((slot) => slot.role === 'prev_y');
    return [{ operation, operationIndex, slot: operation.state!.slots[slotIndex], slotIndex, element: null, kind: 'filter' as const }];
  }
  // Continuous PID_CONTROLLER (sample time <= 0) and continuous STATE_SPACE: states advanced by the solver stages.
  if (operation !== undefined && xb.solver.kind !== 'discrete' && isContinuousPid(operation)) {
    return (operation.state?.slots ?? []).flatMap((slot, slotIndex) => slot.role === 'i_state' || slot.role === 'd_state'
      ? [{ operation, operationIndex, slot, slotIndex, element: null, kind: slot.role === 'i_state' ? 'pid_i' as const : 'pid_d' as const }]
      : []);
  }
  if (operation !== undefined && xb.solver.kind !== 'discrete' && isContinuousStateSpace(operation)) {
    return (operation.state?.slots ?? []).flatMap((slot, slotIndex) => slot.role === 'x'
      ? slot.initialValues.map((_, element) => ({
        operation, operationIndex, slot, slotIndex,
        element: slot.shape.kind === 'scalar' ? null : element, kind: 'state_space' as const,
      }))
      : []);
  }
  if (
    operation === undefined
    || (operation.type !== 'INTEGRATOR_CONTINUOUS' && operation.type !== 'Integrator')
  ) return [];
  return (operation.state?.slots ?? []).map((slot, slotIndex) => ({
    operation,
    operationIndex,
    slot,
    slotIndex,
    element: null,
    kind: 'integrator' as const,
  }));
});

const rkName = (
  prefix: string,
  entry: ContinuousOperationSlot,
): string => `${prefix}_${entry.operationIndex}_${entry.slotIndex}${entry.element === null ? '' : `_${entry.element}`}`;

/** Rates of a continuous PID_CONTROLLER (canvas evaluateDerivatives): dI/dt = Ki e, dD/dt = N (gamma r - y - D). */
const pidRateExpression = (
  state: SemanticState,
  operation: XBSemanticOperation,
  layout: XBStateLayout,
  member: string,
  which: 'pid_i' | 'pid_d',
): string => {
  const portInput = (portId: string) => operation.inputSignalIds.find(
    (signalId) => state.xBridges!.signals[signalId]?.portId === portId);
  const rId = portInput('r');
  const yId = portInput('y');
  const enableId = portInput('enable');
  const resetId = portInput('reset');
  const iSlot = stateSlotForRole(operation, 'i_state');
  const dSlot = stateSlotForRole(operation, 'd_state');
  if (rId === undefined || yId === undefined || enableId === undefined || resetId === undefined
    || iSlot === undefined || dSlot === undefined) {
    throw new Error(`X-Bridges PID_CONTROLLER '${operation.id}' requires r, y, enable, reset, i_state and d_state`);
  }
  const r = signalRealExpression(state, rId, layout, member);
  const y = signalRealExpression(state, yId, layout, member);
  const kp = cNumber(scalarParameter(operation, ['Kp', 'kp'], 1));
  const ki = cNumber(scalarParameter(operation, ['Ki', 'ki'], 0));
  const kd = cNumber(scalarParameter(operation, ['Kd', 'kd'], 0));
  const n = cNumber(scalarParameter(operation, ['N', 'n'], 100));
  const beta = cNumber(operation.pidParameters?.beta ?? scalarParameter(operation, ['beta', 'b'], 1));
  const gamma = cNumber(operation.pidParameters?.gamma ?? scalarParameter(operation, ['gamma', 'c'], 0));
  const minimum = cNumber(scalarParameter(operation, ['min', 'minimum'], -100));
  const maximum = cNumber(scalarParameter(operation, ['max', 'maximum'], 100));
  const mode = operation.parameters.mode;
  const structure = typeof mode === 'string' && ['P', 'PI', 'PD', 'PID'].includes(mode) ? mode : 'PID';
  const hasI = structure === 'PI' || structure === 'PID';
  const hasD = structure === 'PD' || structure === 'PID';
  const e = `((${r}) - (${y}))`;
  const ed = `((${gamma}) * (${r}) - (${y}))`;
  const iState = stateSlotRealExpression(iSlot, layout, member);
  const dState = stateSlotRealExpression(dSlot, layout, member);
  const idle = `((${signalRealExpression(state, resetId, layout, member)}) > 0.5 || (${signalRealExpression(state, enableId, layout, member)}) < 0.5)`;
  if (which === 'pid_d') return hasD ? `(${idle} ? 0.0 : ((${n}) * (${ed} - ${dState})))` : '0.0';
  if (!hasI) return '0.0';
  const heldSlot = stateSlotForRole(operation, 'clamp_held');
  if (heldSlot === undefined) throw new Error(`X-Bridges PID_CONTROLLER '${operation.id}' requires clamp_held`);
  return `(${idle} ? 0.0 : ((${stateSlotRealExpression(heldSlot, layout, member)} > 0.5) ? 0.0 : ((${ki}) * ${e})))`;
};

const renderContinuousStateUpdates = (
  state: SemanticState,
  xb: XBSemanticModel,
  layout: XBStateLayout,
  member: string,
): string[] => {
  // The Discrete solver emits no continuous integration stage.
  if (xb.solver.kind === 'discrete') return [];
  const slots = continuousOperationSlots(xb);
  if (slots.length === 0) return [];
  const slotValue = (entry: ContinuousOperationSlot): string => entry.element === null
    ? stateSlotRealExpression(entry.slot, layout, member)
    : stateSlotElementRealExpression(entry.slot, layout, member, `${entry.element}U`);
  const assign = (entry: ContinuousOperationSlot, expression: string, label: string): string[] => entry.element === null
    ? renderStateSlotAssignment(
      state, entry.slot, expression, layout, member, label, layout.errorFields.get(entry.operation.id), entry.operation)
    : renderStateSlotElementAssignment(
      state, entry.slot, `${entry.element}U`, expression, layout, member, label, layout.errorFields.get(entry.operation.id), entry.operation);
  // A continuous PID_CONTROLLER in reset clears its states at the major step (canvas projectsState).
  const withReset = (entry: ContinuousOperationSlot, expression: string): string => {
    if (entry.kind !== 'pid_i' && entry.kind !== 'pid_d') return expression;
    const resetId = entry.operation.inputSignalIds.find((id) => state.xBridges!.signals[id]?.portId === 'reset');
    return resetId === undefined ? expression : `((${signalRealExpression(state, resetId, layout, member)}) > 0.5 ? 0.0 : ${expression})`;
  };
  const transactionalAssignments = (
    entries: readonly ContinuousOperationSlot[],
    expression: (entry: ContinuousOperationSlot) => string,
    prefix: string,
  ): string[] => {
    const groups = new Map<string, ContinuousOperationSlot[]>();
    for (const entry of entries) {
      const group = groups.get(entry.operation.id) ?? [];
      group.push(entry);
      groups.set(entry.operation.id, group);
    }
    return [...groups.values()].flatMap((group) => [
      ...renderTransactionalStateUpdates(
        group[0].operation,
        group.flatMap((entry) => assign(
          entry,
          withReset(entry, expression(entry)),
          `${prefix}_${entry.operationIndex}_${entry.slotIndex}${entry.element === null ? '' : `_${entry.element}`}`,
        )),
        layout,
        member,
      ),
      ...renderOperationFaultSignalSyncForOperation(
        state, group[0].operation, layout, member,
      ),
    ]);
  };
  const step = cNumber(xb.solver.stepSeconds);
  const baseLines = slots.map((entry) =>
    `    const double ${rkName('xb_rk_base', entry)} = ${slotValue(entry)};`);
  // States the stage writes directly (no published signal): filters, PID integrator / filter, STATE_SPACE.
  const isDirectState = (entry: ContinuousOperationSlot): boolean => entry.kind !== 'integrator';
  const derivative = (entry: ContinuousOperationSlot): string => {
    const input = entry.operation.inputSignalIds[0];
    if (entry.kind === 'pid_i' || entry.kind === 'pid_d') {
      return pidRateExpression(state, entry.operation, layout, member, entry.kind);
    }
    if (entry.kind === 'state_space') {
      // dx/dt = A x + B u with x the current (stage) state.
      const dimension = entry.slot.initialValues.length;
      const row = entry.element ?? 0;
      const terms: string[] = [];
      for (let column = 0; column < dimension; column++) {
        terms.push(`(${cNumber(matrixParameterValue(entry.operation, 'A', row, column, 0))}) * ${stateSlotElementRealExpression(entry.slot, layout, member, `${column}U`)}`);
      }
      const inputSignal = input === undefined ? null : requireSignal(state, input);
      if (inputSignal !== null) {
        for (let column = 0; column < inputSignal.elementCount; column++) {
          terms.push(`(${cNumber(matrixParameterValue(entry.operation, 'B', row, column, 0))}) * ${signalElementRealExpression(state, input!, layout, member, `${column}U`)}`);
        }
      }
      return `(${terms.join(' + ') || '0.0'})`;
    }
    if (entry.kind === 'filter') {
      // dx/dt = (u - x)/tau with x the current (stage) state, tau = 1/(2 pi fc) as in the interpreter.
      const fc = cNumber(scalarParameter(entry.operation, ['cutoff_frequency', 'cutoffFrequency', 'fc'], 1));
      const u = input === undefined ? '0.0' : signalRealExpression(state, input, layout, member);
      return `(((${u}) - (${stateSlotRealExpression(entry.slot, layout, member)})) / (1.0 / (2.0 * 3.14159265358979323846 * (${fc}))))`;
    }
    return input === undefined
      ? '0.0'
      : signalRealExpression(state, input, layout, member);
  };
  const stateField = (entry: ContinuousOperationSlot): string =>
    `instance->${member}.${stateSlotField(entry.slot, layout)}${entry.element === null ? '' : `[${entry.element}]`}`;
  const filterOutputs = (only?: string): string[] => slots
    .filter((entry) => entry.kind === 'filter' && (only === undefined || entry.operation.type === only))
    .flatMap((entry) => renderTransactionalStateOutputs(
      state, entry.operation,
      renderStateOutputs(state, entry.operation, entry.operationIndex, layout, member, null),
      layout, member,
    ).map((line) => `    ${line}`));
  // Outputs that depend on the input of this stage (high-pass filter, PID, STATE_SPACE): published after the direct pass,
  // then propagated by one more direct pass. One output block per operation.
  const postDirectOperations = [...new Map(slots
    .filter((entry) => (entry.kind === 'filter' && entry.operation.type === 'HIGH_PASS_FILTER')
      || entry.kind === 'pid_i' || entry.kind === 'pid_d' || entry.kind === 'state_space')
    .map((entry) => [entry.operation.id, entry])).values()];
  const postDirectOutputs = (): string[] => postDirectOperations.flatMap((entry) => renderTransactionalStateOutputs(
    state, entry.operation,
    renderStateOutputs(state, entry.operation, entry.operationIndex, layout, member, null),
    layout, member,
  ).map((line) => `    ${line}`));
  const evaluateStage = (minorStage: boolean): string[] => [
    ...filterOutputs(),
    ...renderDirectEvaluation(state, xb, layout, member, true, minorStage).map((line) => `    ${line}`),
    ...(postDirectOperations.length > 0
      ? [...postDirectOutputs(),
        ...renderDirectEvaluation(state, xb, layout, member, true, minorStage).map((line) => `    ${line}`)]
      : []),
  ];
  if (xb.solver.kind === 'euler') {
    const nextLines = slots.map((entry) =>
      `    const double ${rkName('xb_euler_next', entry)} = ${rkName('xb_rk_base', entry)} + (${step} * (${derivative(entry)}));`);
    const assignLines = transactionalAssignments(
      slots,
      (entry) => rkName('xb_euler_next', entry),
      'euler',
    );
    return [
      ...baseLines,
      ...nextLines,
      // Output-then-update (D9): the tick publishes the state at t_k, so no post-update output refresh here.
      ...assignLines,
    ];
  }
  const timed = usesSimTime(xb);
  const timeMember = `instance->${member}.sim_time`;
  const setStageTime = (offset: string | null): string[] => timed
    ? [`    ${timeMember} = xb_rk_t0${offset === null ? '' : ` + ${offset}`};`]
    : [];
  const stage = (
    label: 'k2' | 'k3' | 'k4',
    previous: 'k1' | 'k2' | 'k3',
    scale: string,
    stageTime: string,
  ): string[] => [
    '    {',
    ...setStageTime(stageTime),
    ...slots.filter((entry) => isDirectState(entry)).map((entry) =>
      `    ${stateField(entry)} = (${numericCType(entry.slot.numericType)})(${rkName('xb_rk_base', entry)} + (${scale} * ${rkName(`xb_rk_${previous}`, entry)}));`),
    ...slots.filter((entry) => !isDirectState(entry)).flatMap((entry) => renderTransactionalStateOutputs(
      state,
      entry.operation,
      renderStateOutputs(
        state,
        entry.operation,
        entry.operationIndex,
        layout,
        member,
        [`${rkName('xb_rk_base', entry)} + (${scale} * ${rkName(`xb_rk_${previous}`, entry)})`],
      ),
      layout,
      member,
    ).map((line) => `    ${line}`)),
    ...evaluateStage(true),
    ...slots.map((entry) =>
      `    ${rkName(`xb_rk_${label}`, entry)} = ${derivative(entry)};`),
    '    }',
  ];
  // Mode-held blocks (SWITCH side, SATURATION / DEADZONE region): snapshot of their input at the major step.
  const heldSnapshots = xb.executionOrder.flatMap((operationId, operationIndex) => {
    const operation = xb.operations[operationId];
    if (operation === undefined || !['SWITCH', 'SATURATION', 'DEADZONE'].includes(operation.type)) return [];
    const inputId = operation.type === 'SWITCH' ? operation.inputSignalIds[1] : operation.inputSignalIds[0];
    if (inputId === undefined) return [];
    const count = operation.type === 'SWITCH' ? 1 : requireSignal(state, inputId).elementCount;
    const name = heldSnapshotName(operationIndex);
    return [
      `    double ${name}[${count}];`,
      `    for (uint32_t xb_i = 0U; xb_i < ${count}U; ++xb_i) {`,
      `        ${name}[xb_i] = ${signalElementRealExpression(state, inputId, layout, member, count === 1 ? '0U' : 'xb_i')};`,
      '    }',
    ];
  });
  const k1 = slots.map((entry) =>
    `    const double ${rkName('xb_rk_k1', entry)} = ${derivative(entry)};`);
  const laterStages = slots.flatMap((entry) => [
    `    double ${rkName('xb_rk_k2', entry)};`,
    `    double ${rkName('xb_rk_k3', entry)};`,
    `    double ${rkName('xb_rk_k4', entry)};`,
  ]);
  const finalExpression = (entry: ContinuousOperationSlot): string =>
    `(${rkName('xb_rk_base', entry)} + ((${step} * (${rkName('xb_rk_k1', entry)} + (2.0 * ${rkName('xb_rk_k2', entry)}) + (2.0 * ${rkName('xb_rk_k3', entry)}) + ${rkName('xb_rk_k4', entry)})) / 6.0))`;
  const final = transactionalAssignments(slots, finalExpression, 'rk4');
  const refresh = [
    '    {',
    // The minor stages moved the direct states; restore the state at t_k before republishing the outputs.
    ...slots.filter((entry) => isDirectState(entry)).map((entry) =>
      `    ${stateField(entry)} = (${numericCType(entry.slot.numericType)})${rkName('xb_rk_base', entry)};`),
    ...slots.filter((entry) => !isDirectState(entry)).flatMap((entry) => renderTransactionalStateOutputs(
      state,
      entry.operation,
      renderStateOutputs(
        state, entry.operation, entry.operationIndex, layout, member, null,
      ),
      layout,
      member,
    ).map((line) => `    ${line}`)),
    ...evaluateStage(false),
    '    }',
  ];
  return [
    ...baseLines,
    ...heldSnapshots,
    ...k1,
    ...laterStages,
    ...(timed ? [`    const double xb_rk_t0 = ${timeMember};`] : []),
    ...stage('k2', 'k1', `${step} * 0.5`, `${step} * 0.5`),
    ...stage('k3', 'k2', `${step} * 0.5`, `${step} * 0.5`),
    ...stage('k4', 'k3', step, step),
    ...(timed ? [`    ${timeMember} = xb_rk_t0;`] : []),
    // Republish the state at t_k (output-then-update, D9), then advance the state to t_(k+1).
    ...refresh,
    ...final,
  ];
};

const renderScheduleAdvances = (
  xb: XBSemanticModel,
  layout: XBStateLayout,
  member: string,
): string[] => xb.executionOrder.flatMap((operationId) => {
  const operation = xb.operations[operationId];
  if (operation === undefined) return [];
  const counter = layout.counterFields.get(operation.id);
  const effectiveSubsteps = operation.schedule.periodSubsteps;
  if (counter === undefined || effectiveSubsteps <= 1) {
    return counter === undefined ? [] : [`    instance->${member}.${counter} = UINT32_C(0);`];
  }
  return [
    `    instance->${member}.${counter} += ${operation.schedule.counterIncrement}U;`,
    `    if (instance->${member}.${counter} >= ${effectiveSubsteps}U) {`,
    `        instance->${member}.${counter} -= ${effectiveSubsteps}U;`,
    '    }',
  ];
});

const renderSolverSubstep = (
  state: SemanticState,
  xb: XBSemanticModel,
  layout: XBStateLayout,
  member: string,
): string[] => {
  const hasContinuous = continuousOperationSlots(xb).length > 0;
  return [
    '    (void)instance;',
    ...xb.executionOrder.flatMap((operationId, operationIndex) => {
      const operation = xb.operations[operationId];
      if (!operation?.stateful || operation.directFeedthrough) return [];
      const outputs = renderTransactionalStateAndOutputs(
        state,
        operation,
        renderStateOutputs(state, operation, operationIndex, layout, member),
        layout,
        member,
      )
        .map((line) => `    ${line}`);
      // Continuous integrators: emit the current (pre-integration) state value to the
      // output signal unconditionally at the top of the substep. This seeds the output
      // with the old state value so that:
      //   - On successful integration: the post-update block in renderContinuousStateUpdates
      //     will overwrite the output with the new (integrated) state.
      //   - On overflow/fault: the post-update block is fault-guarded and skips, so the
      //     output retains this pre-integration value (= rolled-back old state). Correct.
      // We do NOT use renderTransactionalStateOutputs here because we always want to write
      // the current state, even when there is a latched fault from a previous step.
      if (operation.type === 'INTEGRATOR_CONTINUOUS' || operation.type === 'Integrator') {
        // Own block: the output value locals must not shadow the same names in the post-update block (-Wshadow).
        return [
          '    {',
          ...renderStateOutputs(state, operation, operationIndex, layout, member)
            .map((line) => `    ${line}`),
          '    }',
        ];
      }
      if (operation.schedule.hold === 'none' || operation.schedule.periodSubsteps <= 1) {
        return outputs;
      }
      const counter = layout.counterFields.get(operation.id);
      if (counter === undefined) {
        throw new Error(`X-Bridges operation '${operation.id}' lacks a schedule counter`);
      }
      return [
        `    if (instance->${member}.${counter} == UINT32_C(0)) {`,
        ...outputs.map((line) => `    ${line}`),
        '    }',
      ];
    }),
    ...xb.executionOrder.flatMap((operationId, operationIndex) => {
      const operation = xb.operations[operationId];
      // Execution order (simulator): every direct block is evaluated at its position, so a consumer (e.g. an Outport)
      // placed after a stateful direct-feedthrough block (PID, ...) reads this step's output of that block.
      if (!operation?.stateful || !operation.directFeedthrough || operation.type === 'RELAY'
        || operation.type === 'STATE_SPACE' || operation.type === 'DISCRETE_TRANSFER_FUNCTION') {
        return renderDirectEvaluation(state, xb, layout, member, false, false, operationId)
          .map((line) => `    ${line}`);
      }
      const outputs = renderTransactionalStateAndOutputs(
        state,
        operation,
        renderStateOutputs(state, operation, operationIndex, layout, member),
        layout,
        member,
      )
        .map((line) => `    ${line}`);
      // Kalman state is advanced once per scheduled substep, after the inputs of the tick are known.
      const effectiveOutputs = outputs;
      if (operation.schedule.hold === 'none' || operation.schedule.periodSubsteps <= 1) {
        return effectiveOutputs;
      }
      const counter = layout.counterFields.get(operation.id);
      if (counter === undefined) {
        throw new Error(`X-Bridges operation '${operation.id}' lacks a schedule counter`);
      }
      return [
        `    if (instance->${member}.${counter} == UINT32_C(0)) {`,
        ...effectiveOutputs.map((line) => `    ${line}`),
        '    }',
      ];
    }),
    ...renderDiscreteStateUpdates(state, xb, layout, member).map((line) => `    ${line}`),
    ...renderContinuousStateUpdates(state, xb, layout, member).map((line) => `    ${line}`),
    ...renderScheduleAdvances(xb, layout, member).map((line) => `    ${line}`),
    ...(usesSimTime(xb)
      ? [`    instance->${member}.sim_time += (${cNumber(xb.solver.stepSeconds)});`]
      : []),
  ];
};

const renderSolverSubstepFunction = (
  state: SemanticState,
  xb: XBSemanticModel,
  layout: XBStateLayout,
  member: string,
): string => lines(
  `static void SM_XB_${stateSuffix(state)}_SolverSubstep(ADIA_Instance_t *instance)`,
  '{',
  ...renderSolverSubstep(state, xb, layout, member),
  '}',
);

const renderStateLifecycle = (
  ir: SemanticModel,
  state: SemanticState,
  member: string,
): string => {
  const xb = state.xBridges!;
  const layout = stateLayout(state);
  const initLines: string[] = [
    `    (void)memset(&instance->${member}, 0, sizeof(instance->${member}));`,
    ...(knowsChartStart(xb) ? [`    instance->${member}.at_chart_start = true;`] : []),
  ];
  for (const [operationIndex, operationId] of xb.executionOrder.entries()) {
    const operation = xb.operations[operationId];
    if (operation === undefined) {
      throw new Error(
        `X-Bridges execution order references missing operation '${operationId}'`,
      );
    }
    const counter = layout.counterFields.get(operation.id);
    if (counter !== undefined && operation.schedule.initialCounter !== 0) {
      initLines.push(
        `    instance->${member}.${counter} = ${operation.schedule.initialCounter}U;`,
      );
    }
    for (const slot of operation.state?.slots ?? []) {
      if (slot.shape.kind === 'scalar') {
        initLines.push(...renderStateSlotAssignment(
          state, slot, cNumber(slot.initialValues[0]), layout, member,
          `initial_${operationIndex}_${operation.id}_${slot.id}`,
        ));
      } else {
        slot.initialValues.forEach((value, index) => initLines.push(
          ...renderStateSlotElementAssignment(
            state, slot, `${index}U`, cNumber(value), layout, member,
            `initial_${operationIndex}_${operation.id}_${slot.id}_${index}`,
          ),
        ));
      }
    }
  }
  const stepLines: string[] = [];
  // ISO C90: the substep counter is declared at the start of the function body.
  if (ir.verification.cStandard === 'c90') stepLines.push('    uint32_t xb_substep;');
  stepLines.push(...renderOperationFaultReset(xb, layout, member));
  stepLines.push(...renderOperationFaultSignalSync(state, xb, layout, member));
  let inputMappingIndex = 0;
  for (const mapping of xb.mappings) {
    if (mapping.direction !== 'in') continue;
    const varCId = ir.variables[mapping.variableId]?.cName ?? mapping.variable?.cIdentifier ?? cDataMemberName(mapping.variableId);
    stepLines.push(...renderSignalWrite(
      state,
      {
        id: `mapping_in_${mapping.blockId}_${mapping.portId}`,
        type: 'Inport',
        inputSignalIds: [],
        outputSignalIds: [mapping.signalId],
        parameters: {},
        directFeedthrough: true,
        stateful: false,
        conversion: null,
        state: null,
        schedule: {
          periodSubsteps: 1,
          offsetSubsteps: 0,
          initialCounter: 0,
          counterIncrement: 1,
          hold: 'none',
        },
      },
      100000 + inputMappingIndex++,
      0,
      mapping.signalId,
      `(double)(instance->data.${varCId})`,
      layout,
      member,
    ));
  }
  stepLines.push(
    ...(ir.verification.cStandard === 'c90' ? [] : ['    uint32_t xb_substep;']),
    `    for (xb_substep = 0U; xb_substep < SM_XB_${stateSuffix(state)}_SUBSTEPS_PER_TICK; ++xb_substep) {`,
    `        SM_XB_${stateSuffix(state)}_SolverSubstep(instance);`,
    '    }',
  );
  stepLines.push(...renderOperationFaultSignalSync(state, xb, layout, member));
  for (const mapping of xb.mappings) {
    if (mapping.direction !== 'out') continue;
    const varCId = ir.variables[mapping.variableId]?.cName ?? mapping.variable?.cIdentifier ?? cDataMemberName(mapping.variableId);
    const op = xb.operations[mapping.blockId];
    const targetSignalId = (op?.type === 'Outport' && op.outputSignalIds[0])
      ? op.outputSignalIds[0]
      : mapping.signalId;
    stepLines.push(
      `    instance->data.${varCId} = ${renderMappedOutputExpression(state, mapping, targetSignalId, layout, member)};`,
    );
  }

  return lines(
    renderSolverSubstepFunction(state, xb, layout, member),
    '',
    `void SM_XB_${stateSuffix(state)}_Init(ADIA_Instance_t *instance)`,
    '{',
    ...initLines,
    '}',
    '',
    ...(xb.policy.memory === 'reset'
      ? [
        `void SM_XB_${stateSuffix(state)}_Enter(ADIA_Instance_t *instance)`,
        '{',
        ...(knowsChartStart(xb)
          ? [
            `    const bool at_chart_start = instance->${member}.at_chart_start;`,
            `    SM_XB_${stateSuffix(state)}_Init(instance);`,
            `    instance->${member}.at_chart_start = at_chart_start;`,
          ]
          : [`    SM_XB_${stateSuffix(state)}_Init(instance);`]),
        '}',
        '',
      ]
      : []),
    `void SM_XB_${stateSuffix(state)}_Step(ADIA_Instance_t *instance)`,
    '{',
    ...(stepLines.length === 0 ? ['    (void)instance;'] : stepLines),
    '}',
  ).trimEnd();
};

const renderedStatesUse = (ir: SemanticModel, type: string): boolean =>
  orderedXBStates(ir).some((state) => state.xBridges!.executionOrder.some((operationId) =>
    state.xBridges!.operations[operationId]?.type === type));

/** True when some block of the model computes in float32 (D26 rule 1). */
const modelComputesInFloat32 = (ir: SemanticModel): boolean =>
  orderedXBStates(ir).some((state) => state.xBridges!.executionOrder.some((operationId) =>
    computesInFloat32(state, state.xBridges!.operations[operationId])));

/**
 * D26 rule 4: float32 arithmetic needs FLT_EVAL_METHOD == 0 (no extended-precision evaluation, so x87 fails to compile)
 * and no floating-point contraction (an FMA would round a*b+c once). Emitted only for models with a float32 block.
 */
const FLOAT32_GUARD = `#include <float.h>
#if FLT_EVAL_METHOD != 0
#error "X-Bridges float32 arithmetic requires FLT_EVAL_METHOD == 0 (float expressions evaluated in float, not in extended precision)"
#endif
#if defined(__clang__)
#pragma STDC FP_CONTRACT OFF
#elif defined(__GNUC__)
#pragma GCC optimize ("fp-contract=off")
#endif
`;

const renderXBLifecycleSourceRaw = (ir: SemanticModel): string =>
  lines(
    modelComputesInFloat32(ir) ? FLOAT32_GUARD : null,
    orderedXBStates(ir).some((state) => state.xBridges!.executionOrder.some((operationId) =>
      state.xBridges!.operations[operationId]?.type === 'MatrixSolve'))
      ? '#define SM_XB_MAX_SOLVE_DIMENSION 8U\n'
      : null,
    orderedXBStates(ir).some((state) =>
      state.xBridges!.executionOrder.some((operationId) =>
        BITWISE_OPERATION_TYPES.has(
          state.xBridges!.operations[operationId]?.type ?? '',
        )))
      ? BITWISE_HELPERS
      : null,
    // The shift helpers are static: emit each only when a block uses it (-Wunused-function).
    renderedStatesUse(ir, 'ShiftLeft') ? SHIFT_LEFT_HELPER : null,
    renderedStatesUse(ir, 'ShiftRight') ? SHIFT_RIGHT_HELPER : null,
    ...stateMemberEntries(ir)
      .map(({ state, member }) => renderStateLifecycle(ir, state, member)),
  ).trimEnd();

const NUMERIC_HELPERS = `#define SM_XB_MAX_SAFE_INTEGER 9007199254740991.0

bool SM_XB_Truth(double value)
{
    return !SM_isnan(value) && (value != 0.0);
}

static SM_XB_NumericResult_t SM_XB_DefaultResult(double value)
{
    SM_XB_NumericResult_t result;
    result.real_value = value;
    result.stored_integer = (int64_t)0;
    result.quantization_error = 0.0;
    result.fault = SM_XB_FAULT_NONE;
    result.has_stored_integer = false;
    return result;
}

static double SM_XB_RoundStored(double value, SM_XB_Rounding_t rounding)
{
    const double lower = floor(value);
    const double fraction = value - lower;
    double result = lower;
    switch (rounding) {
        case SM_XB_ROUND_FLOOR:
            result = lower;
            break;
        case SM_XB_ROUND_CEILING:
            result = ceil(value);
            break;
        case SM_XB_ROUND_ZERO:
            result = trunc(value);
            break;
        case SM_XB_ROUND_NEAREST:
            result = (fraction < 0.5) ? lower : (lower + 1.0);
            break;
        case SM_XB_ROUND_AWAY:
            result = (value < 0.0)
                ? -floor(fabs(value) + 0.5)
                : floor(value + 0.5);
            break;
        case SM_XB_ROUND_CONVERGENT:
            if (fraction < 0.5) {
                result = lower;
            } else if (fraction > 0.5) {
                result = lower + 1.0;
            } else {
                result = (fmod(fabs(lower), 2.0) == 0.0) ? lower : (lower + 1.0);
            }
            break;
        default:
            /* Unknown rounding mode: floor. */
            break;
    }
    return result;
}

static uint64_t SM_XB_PositiveResidue(int64_t value, uint64_t modulus)
{
    uint64_t residue;
    if (value >= (int64_t)0) {
        residue = ((uint64_t)value) % modulus;
    } else {
        uint64_t magnitude = (uint64_t)(-(value + (int64_t)1));
        uint64_t remainder;
        magnitude += (uint64_t)1;
        remainder = magnitude % modulus;
        residue = (remainder == (uint64_t)0) ? (uint64_t)0 : (modulus - remainder);
    }
    return residue;
}

SM_XB_NumericResult_t SM_XB_ConvertFixed(
    double value,
    bool is_signed,
    uint8_t word_length,
    int16_t fraction_length,
    SM_XB_Rounding_t rounding,
    SM_XB_Overflow_t overflow)
{
    SM_XB_NumericResult_t result = SM_XB_DefaultResult(value);
    double scale = 0.0;
    double scaled;
    double rounded;
    double minimum;
    double maximum;
    uint64_t modulus;
    uint64_t half_modulus;
    int64_t rounded_integer;
    int64_t stored_integer;
    bool overflowed;

    if ((word_length != 0U) && (word_length <= 32U)) {
        scale = ldexp(1.0, (int)fraction_length);
    }
    if (!SM_isfinite(value)) {
        result.fault = SM_XB_FAULT_NON_FINITE;
    } else if ((!SM_isfinite(scale)) || (scale == 0.0)) {
        /* Unsupported word length, or a scale outside the range of double. */
        result.fault = SM_XB_FAULT_OVERFLOW;
    } else {
        modulus = (uint64_t)1 << word_length;
        half_modulus = modulus >> 1U;
        minimum = is_signed ? -(double)half_modulus : 0.0;
        maximum = is_signed
            ? (double)(half_modulus - (uint64_t)1)
            : (double)(modulus - (uint64_t)1);
        scaled = value * scale;

        if ((!SM_isfinite(scaled)) || (fabs(scaled) > SM_XB_MAX_SAFE_INTEGER)) {
            stored_integer = (scaled < 0.0)
                ? (int64_t)minimum
                : (int64_t)maximum;
            result.fault = SM_XB_FAULT_OVERFLOW;
        } else {
            rounded = SM_XB_RoundStored(scaled, rounding);
            overflowed = (rounded < minimum) || (rounded > maximum);
            if (overflowed && (overflow != SM_XB_OVERFLOW_WRAP)) {
                const double bounded = (rounded < minimum) ? minimum : maximum;
                stored_integer = (int64_t)bounded;
                if (overflow == SM_XB_OVERFLOW_ERROR) {
                    result.fault = SM_XB_FAULT_OVERFLOW;
                }
            } else {
                rounded_integer = (int64_t)rounded;
                if (overflowed) {
                    const uint64_t residue =
                        SM_XB_PositiveResidue(rounded_integer, modulus);
                    if (is_signed && (residue >= half_modulus)) {
                        const uint64_t magnitude = modulus - residue;
                        stored_integer = -(int64_t)magnitude;
                    } else {
                        stored_integer = (int64_t)residue;
                    }
                } else {
                    stored_integer = rounded_integer;
                }
            }
        }

        result.stored_integer = stored_integer;
        result.real_value = (double)stored_integer / scale;
        result.quantization_error = fabs(value - result.real_value);
        result.has_stored_integer = true;
    }
    return result;
}

SM_XB_NumericResult_t SM_XB_ConvertBoolean(double value)
{
    SM_XB_NumericResult_t result = SM_XB_DefaultResult(value);
    if (!SM_isfinite(value)) {
        result.real_value = 0.0;
        result.fault = SM_XB_FAULT_NON_FINITE;
    } else {
        result.stored_integer = SM_XB_Truth(value) ? (int64_t)1 : (int64_t)0;
        result.real_value = (double)result.stored_integer;
        result.quantization_error = fabs(value - result.real_value);
        result.has_stored_integer = true;
    }
    return result;
}

static SM_XB_NumericResult_t SM_XB_UnsupportedFloat(double value)
{
    SM_XB_NumericResult_t result = SM_XB_DefaultResult(value);
    result.fault = SM_XB_FAULT_UNSUPPORTED_FLOAT;
    return result;
}

SM_XB_NumericResult_t SM_XB_ConvertFloat16(double value)
{
    return SM_XB_UnsupportedFloat(value);
}

SM_XB_NumericResult_t SM_XB_ConvertFloat32(double value)
{
#if SM_XB_SUPPORTS_FLOAT32
    SM_XB_NumericResult_t result = SM_XB_DefaultResult(value);
    if (!SM_isfinite(value)) {
        result.fault = SM_XB_FAULT_NON_FINITE;
    } else if (fabs(value) > (double)FLT_MAX) {
        result.real_value = (value < 0.0) ? -HUGE_VAL : HUGE_VAL;
        result.quantization_error = HUGE_VAL;
        result.fault = SM_XB_FAULT_NON_FINITE;
    } else {
        const float converted = (float)value;
        result.real_value = (double)converted;
        result.quantization_error = fabs(value - result.real_value);
        if (!SM_isfinite(result.real_value)) {
            result.fault = SM_XB_FAULT_NON_FINITE;
        }
    }
    return result;
#else
    return SM_XB_UnsupportedFloat(value);
#endif
}

SM_XB_NumericResult_t SM_XB_ConvertFloat64(double value)
{
#if SM_XB_SUPPORTS_FLOAT64
    SM_XB_NumericResult_t result = SM_XB_DefaultResult(value);
    if (!SM_isfinite(value)) {
        result.fault = SM_XB_FAULT_NON_FINITE;
    }
    return result;
#else
    return SM_XB_UnsupportedFloat(value);
#endif
}`;

export const validateGeneratedCAST = (cCode: string): void => {
  const scalarArrayCastRegex = /\((?:double|float)\)\s*([A-Za-z0-9_.]*state_[A-Za-z0-9_]+_buffer(?!\s*\[))/;
  const matchCast = cCode.match(scalarArrayCastRegex);
  if (matchCast) {
    throw new Error(`XBridge Structural C Validation failure (GEN-XB-DELAY-C-006): illegal scalar cast of array buffer '${matchCast[0]}'. Array state requires explicit indexed dereference.`);
  }

  const unindexedArrayAssignRegex = /(instance->[A-Za-z0-9_.]*state_[A-Za-z0-9_]+_buffer(?!\s*\[))\s*=/;
  const matchAssign = cCode.match(unindexedArrayAssignRegex);
  if (matchAssign) {
    throw new Error(`XBridge Structural C Validation failure (GEN-XB-DELAY-C-006): illegal unindexed assignment to array buffer '${matchAssign[0]}'. Array state requires explicit index subscripting.`);
  }
};

/**
 * AUTOSAR/MISRA variant of the numeric helpers: Rule 15.6 requires compound
 * statements, so single-line `if (...) return ...;` bodies get braces. The
 * default (generic) output is unchanged.
 */
const toCompoundBodies = (source: string): string =>
  source.replace(
    /^(\s*)(if \([^\n]*\)) (return [^\n;]*;)$/gm,
    (_match, indent: string, condition: string, statement: string) =>
      `${indent}${condition} {\n${indent}    ${statement}\n${indent}}`,
  );

const renderXBSourceRaw = (
  ir: SemanticModel,
  options: { platform?: 'generic' | 'autosar' } = {},
): string => {
  for (const state of orderedXBStates(ir)) {
    for (const operationId of state.xBridges!.executionOrder) {
      const operation = state.xBridges!.operations[operationId];
      if (operation === undefined) {
        throw new Error(
          `X-Bridges execution order references missing operation '${operationId}'`,
        );
      }
      operationEmitter(operation);
    }
  }
  const wrappers = orderedXBStates(ir).flatMap((state) =>
    conversionWrappers(state).map(({ operation, name }) =>
      renderWrapper(name, operation)));
  const cCode = lines(
    '#include "sm_xbridges.h"',
    '',
    '#include <float.h>',
    '#include <math.h>',
    '',
    options.platform === 'autosar' ? toCompoundBodies(NUMERIC_HELPERS) : NUMERIC_HELPERS,
    wrappers.length > 0 ? '' : false,
    ...wrappers,
  );
  validateGeneratedCAST(cCode);
  return withFloatTests(cCode);
};

// C99 5.2.4.1: only 63 initial characters of an internal identifier are significant. Every generated identifier
// (members, locals, functions, macros) longer than that is shortened with a stable hash suffix; the mapping depends
// on the identifier alone, so the header, the source and the instance struct agree. Short ids are unchanged.
export const renderXBInstanceMembers = (
  ir: SemanticModel,
): readonly string[] =>
  renderXBInstanceMembersRaw(ir).map(limitCIdentifiersInSource);

export const renderXBHeader = (ir: SemanticModel): string =>
  limitCIdentifiersInSource(renderXBHeaderRaw(ir));

export const renderXBLifecycleSource = (ir: SemanticModel): string =>
  limitCIdentifiersInSource(renderXBLifecycleSourceRaw(ir));

export const renderXBSource = (
  ir: SemanticModel,
  options: { platform?: 'generic' | 'autosar' } = {},
): string => limitCIdentifiersInSource(renderXBSourceRaw(ir, options));
