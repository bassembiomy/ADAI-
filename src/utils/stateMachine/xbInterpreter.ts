import { accurateSin } from './xbAccurateMath';
import { evaluate as mathEvaluate } from 'mathjs';
import {
  xbArith,
  xbComputeTypeOf,
  xbConvertScalar,
  type XBArith,
  type XBConversionResult,
  type XBNumericFault,
  type XBNumericType,
} from './xbNumeric';
import { nextGaussianPair } from './xbDeterministicNoise';
import { evaluateEkfVector, computeEkfJacobian } from './xbEkfExpressions';
import {
  matrixAdd,
  matrixAddArith,
  matrixSubtract,
  matrixSubtractArith,
  matrixInverseGaussJordan,
  matrixInverseGaussJordanArith,
  matrixMultiply,
  matrixMultiplyArith,
  matrixTranspose,
  type MatrixInverseResult,
} from './xbStaticMatrix';
import type {
  XBSemanticModel,
  XBSemanticOperation,
} from './xbSemanticModel';
import { synthesizeTransferFunctionStateSpace } from './xbSemanticBuilder';
import { isContinuousFilter, isContinuousPid, isContinuousStateSpace, isDiagBlockType, isMatrixSolveBlockType, xbSumSigns } from './xbCapabilities';

type XBScalar = number | boolean;

export interface XBRuntime {
  readonly ir: XBSemanticModel;
  signals: Record<string, XBScalar[]>;
  storedIntegers: Record<string, Array<number | null>>;
  stateSlots: Record<string, XBScalar[]>;
  scheduleCounters: Record<string, number>;
  operationFaults: Record<string, { active: boolean; fault: XBNumericFault | null }>;
  numericFaults: Array<{ operationId: string; fault: XBNumericFault }>;
  simTime?: number;
  /** Inputs of the mode-held blocks (SWITCH, SATURATION, DEADZONE) at the major step, set during the rk4 minor stages. */
  heldInputs?: ReadonlyMap<string, readonly (readonly XBScalar[])[]>;
}

/** What an operation held before it was evaluated. The values are never changed in place, so they are not copied. */
interface XBSnapshot {
  readonly signals: ReadonlyArray<XBScalar[] | undefined>;
  readonly storedIntegers: ReadonlyArray<Array<number | null> | undefined>;
  readonly stateSlots: ReadonlyArray<XBScalar[] | undefined>;
}

const defaultValue = (type: XBNumericType): XBScalar =>
  type.kind === 'boolean' ? false : 0;

/*
 * XBV-434 / D20 / D26 -- GROUPING OF EVERY MULTI-OP BLOCK WHEN THE OUTPUT IS float32 (the generated C must match).
 * f(x) = Math.fround(x); every "op" below rounds both operands and the result (A.add / A.sub / A.mul / A.div / A.neg).
 * "const" = derived constant: computed in double from the parameters, rounded ONCE (D26 rule 6). Float64: plain operators.
 * Parameters (Kp, gain, dt, ...) enter as operands, so they are rounded to float32 by the operation that uses them.
 *
 *   Sum / SUM_JUNCTION / VectorAdd  acc = 0; for port i = 1..n (port order): acc = acc + (sign_i * u_i)   (sign * u exact)
 *   PRODUCT / VectorMul multiply    acc = 1; for i = 1..n: acc = acc * u_i
 *   PRODUCT divide                  acc = u_1; for i = 2..n: acc = acc / u_i   (a single input gives 1 / u_1)
 *   SumElements                     acc = 0; for k = 0..n-1 (index order): acc = acc + v_k
 *   Mean (vector)                   acc as SumElements, then y = acc / n   (matrix: per column, rows in index order)
 *   Max                             comparison only, no arithmetic
 *   MatrixMul                       per element: acc = 0; for k = 0..n-1: acc = acc + (A[i][k] * B[k][j])
 *   MatrixSolve                     partial pivoting; factor = a[r][p] / a[p][p]; a[r][c] = a[r][c] - (factor * a[p][c]);
 *                                   b[r][c] = b[r][c] - (factor * b[p][c]); back substitution:
 *                                   v = b[r][c]; for k = r+1..n-1: v = v - (a[r][k] * x[k]); x[r] = v / a[r][r]
 *   INTEGRATOR_DISCRETE             y' = y + (dt * u)   (forward / backward Euler);
 *                                   trapezoidal: y' = y + (h * (u + u_prev)),  h = const(0.5 * dt)
 *   LOW_PASS_FILTER                 a = const(dt / (tau + dt)), om = const(1 - a) from the rounded a;
 *                                   y' = (om * y) + (a * u)
 *   HIGH_PASS_FILTER                a = const(tau / (tau + dt));  y' = a * ((y + u) - u_prev)
 *   MOVING_AVERAGE                  acc = 0; for w = 0..W-1 (window slot order): acc = acc + buf_w;  y = acc / W
 *   RATE_LIMITER                    up = const(rising * dt), dn = const(falling * dt);  delta = u - prev;
 *                                   delta > up: y = prev + up;  delta < dn: y = prev + dn;  else y = u
 *   STATE_SPACE / DISCRETE_TRANSFER_FUNCTION (the builder's controllable-canonical A, B, C, D, themselves rounded as operands)
 *                                   ONE left-to-right chain per output / state row, starting with its first term (no leading 0):
 *                                   y_r = ((C[r][0]*x_0 + C[r][1]*x_1 + ...) + D[r][0]*u_0) + D[r][1]*u_1 + ...  (C*x terms, then D*u terms);
 *                                   x'_r = the same chain over the A*x terms, then the B*u terms (no separately rounded partial sums)
 *   PID_CONTROLLER (canvas ports r, y; forward Euler shown, backward / tustin below)
 *                                   e = r - y;  ed = (gamma * r) - y;  P = Kp * ((beta * r) - y)
 *                                   I' = I + ((Ki * e) * dt)     (output term I, the previous integral)
 *                                   dOut = (Kd * N) * (ed - D);  D' = D + ((N * (ed - D)) * dt)
 *                                   u = (P + I) + dOut, then clamp to [min, max] (no arithmetic)
 *                                   backward: I' = I + ((Ki*e)*dt) (also the output term);  with c1 = const(1 + N*dt):
 *                                     dOut = ((Kd*N)*(ed - D)) / c1;  D' = (D + ((N*ed)*dt)) / c1
 *                                   tustin: I' = I + (((Ki * (e + e_prev)) / 2) * dt);  c2 = const(2 + N*dt), c3 = const(2 - N*dt):
 *                                     dOut = (((2*Kd)*N) * (ed - D)) / c2;  D' = ((D * c3) + (((2*N)*ed)*dt)) / c2
 *                                   PID_BASIC / legacy path: same groupings with e from the input, and
 *                                     u = ((Kp * e) + I') + derivative
 *   PARK / INVERSE_PARK             c = cosf(theta), s = sinf(theta) (D23 libm);
 *                                   park: d = (alpha * c) + (beta * s), q = ((-alpha) * s) + (beta * c);
 *                                   inverse: alpha = (d * c) - (q * s), beta = (d * s) + (q * c)
 *   CLARKE / INVERSE_CLARKE         s3 = const(sqrt(3)), sc = const(sqrt(2/3));
 *                                   clarke: b = (ia + (2 * ib)) / s3; power invariant: a = sc * ((ia - (0.5 * ib)) - (0.5 * ic)),
 *                                   b = (((sc * s3) * (ib - ic)) / 2);  inverse: h = (-0.5) * alpha, t = (s3 * beta) / 2,
 *                                   b = h + t, c = h - t
 *   libm blocks (SIN ... ACOSECH, VectorPow)  f(Math.fn(x)) on a float32 argument (D23; an input of another type is converted to
 *                                   float32 first, a float32 signal already is one); reciprocals: COT = 1 / tanf(x), ACOT = atanf(1 / x), ...
 * KALMAN_FILTER / EXTENDED_KALMAN_FILTER: the matrix algebra uses the xbStaticMatrix `*Arith` helpers for a float32 output (the C's grouping).
 * Not converted here (reported):
 * WHITE_NOISE / BAND_LIMITED_NOISE, WaveformGen (stimulus, stays double), continuous (solver-staged) derivatives.
 */
/**
 * One left-to-right accumulation in the compute type (D26 rule 2): s = t0; s = s + t1; s = s + t2; ... It starts with the first
 * term, like the C (no leading 0, so a sum of -0 terms is -0 on both sides); an empty sum is 0.
 */
const chainSum = (A: XBArith, terms: readonly number[]): number => (terms.length === 0
  ? 0
  : terms.slice(1).reduce((sum, term) => A.add(sum, term), terms[0]));

/**
 * XBV-434 / D26 rule 1: the arithmetic of an operation. When the operation's float output is float32 every operation
 * (add, sub, mul, div, neg) rounds both operands and the result with Math.fround; a float64 output uses the plain
 * operators and is unchanged.
 */
const arithOf = (runtime: XBRuntime, operation: XBSemanticOperation): XBArith => {
  for (const signalId of operation.outputSignalIds) {
    const type = runtime.ir.signals[signalId]?.numericType;
    if (type !== undefined && type.kind !== 'boolean' && type.kind !== 'fixed') return xbArith(xbComputeTypeOf(type));
  }
  return xbArith('float64');
};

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

const parameter = (
  operation: XBSemanticOperation,
  names: readonly string[],
  fallback: XBScalar,
): XBScalar => {
  for (const name of names) {
    const value = operation.parameters[name];
    const scalar = oneElementScalar(value);
    if (scalar !== undefined) return scalar;
  }
  return fallback;
};

const parameterValues = (
  operation: XBSemanticOperation,
  names: readonly string[],
  fallback: readonly XBScalar[],
): readonly XBScalar[] => {
  for (const name of names) {
    const value = operation.parameters[name];
    if (typeof value === 'number' || typeof value === 'boolean') return [value];
    if (
      Array.isArray(value)
      && value.every((entry) =>
        typeof entry === 'number' || typeof entry === 'boolean')
    ) {
      return value as readonly XBScalar[];
    }
  }
  return fallback;
};

const convertScalar = (
  value: XBScalar,
  type: XBNumericType,
  faults: XBNumericFault[],
  operation: XBSemanticOperation | null = null,
): XBConversionResult => {
  const conversion = operation?.conversion;
  const configuredOverflow = operation?.parameters.overflow;
  const result = xbConvertScalar(Number(value), type, {
    rounding: conversion?.rounding ?? 'floor',
    overflow: conversion?.overflow
      ?? (configuredOverflow === 'error' ? 'error' : 'saturate'),
    supportsFloat16: true,
    supportsFloat64: true,
  });
  if (result.fault !== null) {
    faults.push(result.fault);
  }
  return result;
};

export const convertValue = (
  value: XBScalar,
  type: XBNumericType,
  faults: XBNumericFault[],
  operation: XBSemanticOperation | null = null,
): XBScalar => convertScalar(value, type, faults, operation).value;

const resetStorage = (runtime: XBRuntime): void => {
  const signals: Record<string, XBScalar[]> = {};
  const storedIntegers: Record<string, Array<number | null>> = {};
  const initialFaults: XBNumericFault[] = [];
  for (const signalId of Object.keys(runtime.ir.signals).sort((left, right) =>
    left.localeCompare(right))) {
    const signal = runtime.ir.signals[signalId];
    const results = Array.from(
      { length: signal.elementCount },
      () => convertScalar(
        defaultValue(signal.numericType),
        signal.numericType,
        initialFaults,
      ),
    );
    signals[signalId] = results.map((result) => result.value);
    storedIntegers[signalId] = results.map((result) =>
      result.storedInteger);
  }
  runtime.signals = signals;
  runtime.storedIntegers = storedIntegers;

  const stateSlots: Record<string, XBScalar[]> = {};
  const scheduleCounters: Record<string, number> = {};
  for (const operationId of runtime.ir.executionOrder) {
    const operation = runtime.ir.operations[operationId];
    scheduleCounters[operationId] = operation.schedule.initialCounter;
    for (const slot of operation.state?.slots ?? []) {
      stateSlots[slot.id] = slot.initialValues.map((value) =>
        convertValue(value, slot.numericType, initialFaults));
    }
  }
  runtime.stateSlots = stateSlots;
  runtime.scheduleCounters = scheduleCounters;
  runtime.operationFaults = Object.fromEntries(runtime.ir.executionOrder.map((id) => [
    id, { active: false, fault: null },
  ]));
  runtime.numericFaults = [];
  runtime.simTime = 0;
};

export const createXBRuntime = (ir: XBSemanticModel): XBRuntime => {
  const runtime: XBRuntime = {
    ir,
    signals: {},
    storedIntegers: {},
    stateSlots: {},
    scheduleCounters: {},
    operationFaults: {},
    numericFaults: [],
  };
  resetStorage(runtime);
  return runtime;
};

const copyArrays = <T>(record: Readonly<Record<string, T[]>>): Record<string, T[]> => {
  const out: Record<string, T[]> = {};
  for (const key of Object.keys(record)) out[key] = [...record[key]];
  return out;
};

/** A second runtime in the same state; the model is shared, it is never changed. */
export const cloneXBRuntime = (runtime: XBRuntime): XBRuntime => ({
  ...runtime,
  signals: copyArrays(runtime.signals),
  storedIntegers: copyArrays(runtime.storedIntegers),
  stateSlots: copyArrays(runtime.stateSlots),
  scheduleCounters: { ...runtime.scheduleCounters },
  operationFaults: Object.fromEntries(Object.entries(runtime.operationFaults).map(([id, fault]) => [id, { ...fault }])),
  numericFaults: runtime.numericFaults.map((item) => ({ ...item })),
});

export const enterXBState = (runtime: XBRuntime): void => {
  if (runtime.ir.policy.memory === 'reset') resetStorage(runtime);
};

export const resetXBState = (runtime: XBRuntime): void => {
  resetStorage(runtime);
};

const signalValues = (
  runtime: XBRuntime,
  signalId: string,
): readonly XBScalar[] => {
  const signal = runtime.ir.signals[signalId];
  if (signal === undefined) {
    throw new Error(`X-Bridges signal '${signalId}' is absent from semantic IR`);
  }
  const sourceId = signal.sourceSignalId ?? signalId;
  const values = runtime.signals[sourceId];
  if (values === undefined) {
    throw new Error(`X-Bridges signal source '${sourceId}' has no runtime storage`);
  }
  return values;
};

const signalStoredIntegers = (
  runtime: XBRuntime,
  signalId: string,
): readonly (number | null)[] => {
  const signal = runtime.ir.signals[signalId];
  if (signal === undefined) {
    throw new Error(`X-Bridges signal '${signalId}' is absent from semantic IR`);
  }
  const sourceId = signal.sourceSignalId ?? signalId;
  const values = runtime.storedIntegers[sourceId];
  if (values === undefined) {
    throw new Error(
      `X-Bridges signal source '${sourceId}' has no stored-integer metadata`,
    );
  }
  return values;
};

const broadcast = <T>(
  values: readonly T[],
  length: number,
  label: string,
): readonly T[] => {
  if (values.length === length) return values;
  if (values.length === 1) {
    return Array.from({ length }, () => values[0]);
  }
  throw new Error(
    `X-Bridges ${label} has ${values.length} values; expected ${length}`,
  );
};

const writeSignal = (
  runtime: XBRuntime,
  signalId: string,
  values: readonly XBScalar[],
  faults: XBNumericFault[],
  operation: XBSemanticOperation | null = null,
): void => {
  const signal = runtime.ir.signals[signalId];
  if (signal === undefined) {
    throw new Error(`X-Bridges signal '${signalId}' is absent from semantic IR`);
  }
  const source = broadcast(values, signal.elementCount, signalId);
  const type = operation?.conversion?.destinationType ?? signal.numericType;
  const results = source.map((value) =>
    convertScalar(value, type, faults, operation));
  const isFloatType = type.kind === 'float32' || type.kind === 'float64' || type.kind === 'float16';
  runtime.signals[signalId] = results.map((result) => (
    operation === null && result.fault !== null && !(isFloatType && result.fault === 'non-finite')
      ? defaultValue(type)
      : result.value
  ));
  runtime.storedIntegers[signalId] = results.map((result) =>
    result.storedInteger);
};

const snapshotOperation = (
  runtime: XBRuntime,
  operation: XBSemanticOperation,
): XBSnapshot => ({
  signals: operation.outputSignalIds.map((signalId) => runtime.signals[signalId]),
  storedIntegers: operation.outputSignalIds.map((signalId) => runtime.storedIntegers[signalId]),
  stateSlots: (operation.state?.slots ?? []).map((slot) => runtime.stateSlots[slot.id]),
});

const restoreOperation = (runtime: XBRuntime, operation: XBSemanticOperation, snapshot: XBSnapshot): void => {
  operation.outputSignalIds.forEach((signalId, index) => {
    runtime.signals[signalId] = [...(snapshot.signals[index] ?? [])];
    runtime.storedIntegers[signalId] = [...(snapshot.storedIntegers[index] ?? [])];
  });
  (operation.state?.slots ?? []).forEach((slot, index) => {
    runtime.stateSlots[slot.id] = [...(snapshot.stateSlots[index] ?? slot.initialValues)];
  });
};

type FaultContract = NonNullable<XBSemanticOperation['numericFault']>;
const faultContracts = new WeakMap<XBSemanticOperation, FaultContract>();
const operationFaultContract = (
  runtime: XBRuntime,
  operation: XBSemanticOperation,
): FaultContract => {
  let contract = operation.numericFault ?? faultContracts.get(operation);
  if (contract === undefined || contract === null) {
    contract = {
      fallback: operation.stateful ? 'previous-value' : 'zero',
      errorSignalId: operation.outputSignalIds.find((signalId) => {
        const portId = runtime.ir.signals[signalId]?.portId;
        return (portId === 'error' && operation.type !== 'PID_CONTROLLER') || (
          portId === 'e'
          && operation.type !== 'DATA_TYPE_CONVERSION'
          && operation.type !== 'NUMERIC_REPRESENTATION'
        );
      }) ?? null,
    };
    faultContracts.set(operation, contract);
  }
  return contract;
};

const recordOperationFault = (
  runtime: XBRuntime,
  operation: XBSemanticOperation,
  fault: XBNumericFault,
  snapshot: XBSnapshot | null = null,
): void => {
  const current = runtime.operationFaults[operation.id];
  if (current?.active) return;
  runtime.operationFaults[operation.id] = { active: true, fault };
  runtime.numericFaults.push({ operationId: operation.id, fault });
  const contract = operationFaultContract(runtime, operation);
  if (contract.fallback === 'previous-value' && snapshot !== null) {
    restoreOperation(runtime, operation, snapshot);
  }
  for (const signalId of operation.outputSignalIds) {
    const signal = runtime.ir.signals[signalId];
    if (signal === undefined) continue;
    if (signalId === contract.errorSignalId) {
      runtime.signals[signalId] = Array.from({ length: signal.elementCount }, () => true);
      runtime.storedIntegers[signalId] = Array.from({ length: signal.elementCount }, () => 1);
      continue;
    }
    if (contract.fallback === 'previous-value') continue;
    // D11: an out-of-domain float result is published as the non-finite value (NaN, like Simulink / libm) and raises the
    // fault; it is not replaced by a fallback 0.
    // D11 under every fault policy: a float result of VectorDiv by zero publishes the IEEE value (Inf / NaN) and a singular
    // MatrixSolve publishes NaN, both with the fault raised (XBV-160); only integer / fixed-point outputs, which cannot hold
    // a non-finite value, fall back to the default value.
    const isFloatSignal = signal.numericType.kind === 'float32' || signal.numericType.kind === 'float64'
      || signal.numericType.kind === 'float16' || signal.numericType.kind === 'float';
    if (isFloatSignal && fault === 'solve-pivot-failure') {
      runtime.signals[signalId] = Array.from({ length: signal.elementCount }, () => Number.NaN);
      continue;
    }
    if (isFloatSignal && (fault === 'non-finite' || (fault === 'division-by-zero' && operation.type === 'VectorDiv'))) continue;
    runtime.signals[signalId] = Array.from(
      { length: signal.elementCount },
      () => defaultValue(signal.numericType),
    );
    runtime.storedIntegers[signalId] = Array.from(
      { length: signal.elementCount },
      () => signal.numericType.kind === 'fixed' ? 0 : null,
    );
  }
};

const shouldRecordFault = (
  runtime: XBRuntime,
  operation: XBSemanticOperation,
  fault: XBNumericFault,
): boolean => {
  if (fault !== 'non-finite') return true;
  if (['SATURATION', 'Saturation', 'DEADZONE', 'Deadzone', 'RateLimiter', 'RATE_LIMITER'].includes(operation.type)) return false;
  if (['GAIN', 'Gain'].includes(operation.type)) return true;
  // D11: non-finite results raise the numeric fault on every policy (the value stays NaN).
  return true;
};

const hasSolvePivotFailure = (
  matrix: readonly XBScalar[],
  dimension: number,
): boolean => {
  const values = matrix.map(Number);
  for (let pivot = 0; pivot < dimension; pivot++) {
    let selected = pivot;
    for (let row = pivot + 1; row < dimension; row++) {
      if (Math.abs(values[row * dimension + pivot]) > Math.abs(values[selected * dimension + pivot])) selected = row;
    }
    if (Math.abs(values[selected * dimension + pivot]) <= 1e-12) return true;
    if (selected !== pivot) for (let column = 0; column < dimension; column++) {
      [values[pivot * dimension + column], values[selected * dimension + column]] =
        [values[selected * dimension + column], values[pivot * dimension + column]];
    }
    for (let row = pivot + 1; row < dimension; row++) {
      const factor = values[row * dimension + pivot] / values[pivot * dimension + pivot];
      for (let column = pivot + 1; column < dimension; column++) {
        values[row * dimension + column] -= factor * values[pivot * dimension + column];
      }
    }
  }
  return false;
};

const intrinsicOperationFault = (
  runtime: XBRuntime,
  operation: XBSemanticOperation,
): XBNumericFault | null => {
  const inputs = operation.inputSignalIds.map((id) => signalValues(runtime, id));
  if (operation.type === 'VectorDiv' && inputs[1]?.some((value) => Number(value) === 0)) return 'division-by-zero';
  if (isMatrixSolveBlockType(operation.type)) {
    const shape = shapeFor(runtime, operation.inputSignalIds[0] ?? '');
    if (shape?.kind === 'matrix' && hasSolvePivotFailure(inputs[0] ?? [], shape.rows)) return 'solve-pivot-failure';
  }
  return null;
};

const writeConversionResults = (
  runtime: XBRuntime,
  signalId: string,
  results: readonly XBConversionResult[],
): void => {
  const signal = runtime.ir.signals[signalId];
  if (signal === undefined) {
    throw new Error(`X-Bridges signal '${signalId}' is absent from semantic IR`);
  }
  const values = broadcast(results, signal.elementCount, signalId);
  runtime.signals[signalId] = values.map((result) => result.value);
  runtime.storedIntegers[signalId] = values.map((result) =>
    result.storedInteger);
};

const unary = (
  input: readonly XBScalar[],
  evaluate: (value: number) => XBScalar,
): XBScalar[] => input.map((value) => evaluate(Number(value)));

const binary = (
  left: readonly XBScalar[],
  right: readonly XBScalar[],
  evaluate: (leftValue: number, rightValue: number) => XBScalar,
): XBScalar[] => {
  const length = Math.max(left.length, right.length);
  const leftValues = broadcast(left, length, 'left input');
  const rightValues = broadcast(right, length, 'right input');
  return leftValues.map((value, index) =>
    evaluate(Number(value), Number(rightValues[index])));
};

const shapeFor = (
  runtime: XBRuntime,
  signalId: string,
) => runtime.ir.signals[signalId]?.shape;

// Relay with hysteresis (Simulink): direct feedthrough - the output of tick k follows the input of tick k and the
// state of the previous tick (XBV-163).
const relayOutputValue = (runtime: XBRuntime, operation: XBSemanticOperation): number | null => {
  const onSlot = stateSlotForRole(operation, 'current_on');
  if (onSlot === undefined) return null;
  const u = Number(signalValues(runtime, operation.inputSignalIds[0] ?? '')[0] ?? 0);
  const on = Number(parameter(operation, ['switchOn'], 1));
  const off = Number(parameter(operation, ['switchOff'], 0));
  const currentOnPrev = Boolean((runtime.stateSlots[onSlot.id] ?? onSlot.initialValues)[0]);
  const currentOn = u >= on || (currentOnPrev && u > off);
  const onValue = Number(parameter(operation, ['onValue'], 1));
  const offValue = Number(parameter(operation, ['offValue'], 0));
  return currentOn ? onValue : offValue;
};

// Shift counts follow Simulink and the canvas (XBV-161): a count >= 32 shifts every bit out (0, or -1 for a negative
// value under the arithmetic right shift), a negative count shifts the other way. int32 two's complement (D10).
const SHIFT_WORD_LENGTH = 32;
// XBV-172 (D11): a non-finite operand gives NaN (not ToInt32(Inf) = 0); the non-finite write raises the numeric fault.
const shiftLeft32 = (value: number, count: number): number => {
  const c = Math.trunc(count);
  if (!Number.isFinite(value) || !Number.isFinite(count)) return Number.NaN;
  if (c < 0) return shiftRight32(value, -c);
  return c >= SHIFT_WORD_LENGTH ? 0 : (value << c) | 0;
};
const shiftRight32 = (value: number, count: number): number => {
  const c = Math.trunc(count);
  if (!Number.isFinite(value) || !Number.isFinite(count)) return Number.NaN;
  if (c < 0) return shiftLeft32(value, -c);
  return c >= SHIFT_WORD_LENGTH ? ((value | 0) < 0 ? -1 : 0) : (value >> c) | 0;
};

const matrixShape = (
  runtime: XBRuntime,
  signalId: string,
): { rows: number; columns: number } => {
  const shape = shapeFor(runtime, signalId);
  if (shape?.kind !== 'matrix') {
    throw new Error(`X-Bridges '${signalId}' must be a matrix signal`);
  }
  return shape;
};

const vectorShape = (
  runtime: XBRuntime,
  signalId: string,
): { length: number } => {
  const shape = shapeFor(runtime, signalId);
  if (shape?.kind !== 'vector') {
    throw new Error(`X-Bridges '${signalId}' must be a vector signal`);
  }
  return shape;
};

const boundedSolve = (
  matrix: readonly XBScalar[],
  right: readonly XBScalar[],
  dimension: number,
  rightColumns: number,
  maximumDimension: number,
  A: XBArith = xbArith('float64'),
): XBScalar[] => {
  if (!Number.isSafeInteger(maximumDimension) || maximumDimension < 1 || maximumDimension > 8
    || dimension > 8 || rightColumns > 8
    || dimension > maximumDimension || rightColumns > maximumDimension) {
    throw new Error(
      `X-Bridges MatrixSolve dimensions must not exceed static maximum 8 (configured ${maximumDimension})`,
    );
  }
  const a = matrix.map((value) => A.round(Number(value)));
  const b = right.map((value) => A.round(Number(value)));
  const solution = Array.from({ length: dimension * rightColumns }, () => 0);
  for (let pivot = 0; pivot < dimension; pivot++) {
    let selected = pivot;
    for (let row = pivot + 1; row < dimension; row++) {
      if (Math.abs(a[row * dimension + pivot]) > Math.abs(a[selected * dimension + pivot])) {
        selected = row;
      }
    }
    if (Math.abs(a[selected * dimension + pivot]) <= 1e-12) return solution;
    if (selected !== pivot) {
      for (let column = 0; column < dimension; column++) {
        [a[pivot * dimension + column], a[selected * dimension + column]] =
          [a[selected * dimension + column], a[pivot * dimension + column]];
      }
      for (let column = 0; column < rightColumns; column++) {
        [b[pivot * rightColumns + column], b[selected * rightColumns + column]] =
          [b[selected * rightColumns + column], b[pivot * rightColumns + column]];
      }
    }
    for (let row = pivot + 1; row < dimension; row++) {
      const factor = A.div(a[row * dimension + pivot], a[pivot * dimension + pivot]);
      a[row * dimension + pivot] = 0;
      for (let column = pivot + 1; column < dimension; column++) {
        a[row * dimension + column] = A.sub(a[row * dimension + column], A.mul(factor, a[pivot * dimension + column]));
      }
      for (let column = 0; column < rightColumns; column++) {
        b[row * rightColumns + column] = A.sub(b[row * rightColumns + column], A.mul(factor, b[pivot * rightColumns + column]));
      }
    }
  }
  for (let row = dimension - 1; row >= 0; row--) {
    for (let column = 0; column < rightColumns; column++) {
      let value = b[row * rightColumns + column];
      for (let k = row + 1; k < dimension; k++) {
        value = A.sub(value, A.mul(a[row * dimension + k], Number(solution[k * rightColumns + column])));
      }
      solution[row * rightColumns + column] = A.div(value, a[row * dimension + row]);
    }
  }
  return solution;
};

const matrixParameter = (
  operation: XBSemanticOperation,
  name: string,
  fallback: readonly (readonly number[])[],
): readonly (readonly number[])[] => {
  const value = operation.parameters[name];
  if (typeof value === 'number') {
    return [[value]];
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return fallback;
    if (value.every((row) => Array.isArray(row) && row.every((entry) => typeof entry === 'number'))) {
      return value as readonly (readonly number[])[];
    }
    const d1 = value.filter((v): v is number => typeof v === 'number');
    if (d1.length > 0) {
      if (fallback.length === 1) {
        return [d1];
      }
      if (fallback[0]?.length === 1) {
        return d1.map((v) => [v]);
      }
      return [d1];
    }
  }
  return fallback;
};

const filterTau = (operation: XBSemanticOperation): number =>
  1 / (2 * Math.PI * Number(parameter(operation, ['cutoff_frequency', 'cutoffFrequency', 'fc'], 1)));

const evaluateDirectOperation = (
  runtime: XBRuntime,
  operation: XBSemanticOperation,
  faults: XBNumericFault[] = [],
): readonly (readonly XBScalar[])[] => {
  const A = arithOf(runtime, operation);
  // D26 rule 1: with a float32 compute type an input of another type (float64, integer, fixed point) is converted to
  // float32 first. A float32 signal already holds a float32 value (every write rounds), so it is read as it is; that is
  // also why the libm argument below needs no second rounding.
  const inputs = operation.inputSignalIds.map((signalId) => {
    const values = signalValues(runtime, signalId);
    if (A.computeType !== 'float32') return values;
    const type = runtime.ir.signals[signalId]?.numericType;
    if (type === undefined || type.kind === 'boolean' || xbComputeTypeOf(type) === 'float32') return values;
    return values.map((value) => (typeof value === 'number' ? Math.fround(value) : value));
  });
  // D23: libm on a (float32) argument, result rounded to float32; float64 calls the function itself.
  const L = (fn: (x: number) => number): ((x: number) => number) => (A.computeType === 'float32'
    ? (x: number): number => Math.fround(fn(x))
    : fn);
  switch (operation.type) {
    case 'Constant':
      return [parameterValues(
        operation,
        ['value', 'Value', 'constant'],
        [0],
      )];
    case 'Inport':
    case 'Outport':
      // State-machine mappings drive Inport inputs and consume Outport
      // outputs. Propagate the scalar value across the boundary block so the
      // editor model, interpreter, and generated C share one contract.
      return [inputs[0] ?? [0]];
    case 'GAIN': {
      const gain = Number(parameter(
        operation,
        ['gain', 'Gain', 'k', 'value'],
        1,
      ));
      return [unary(inputs[0] ?? [0], (value) => value * gain)];
    }
    case 'Sum':
    case 'SUM_JUNCTION':
    case 'VectorAdd': {
      const signs = xbSumSigns(operation.parameters.signs, inputs.length);
      const result = inputs.reduce<readonly XBScalar[]>(
        (sum, input, index) => binary(sum, input,
          (left, right) => A.add(left, A.mul(signs[index] ?? 1, right))),
        [0],
      );
      return [result];
    }
    case 'PRODUCT':
    case 'VectorMul': {
      if (operation.type === 'PRODUCT' && operation.parameters.operation === 'divide') {
        // Simulink Product '/': y = u1 / u2 / ... (a single input gives 1/u1); IEEE results for x/0 (fault via non-finite).
        if (inputs.length === 0) return [[1]];
        if (inputs.length === 1) return [binary([1], inputs[0], (left, right) => A.div(left, right))];
        return [inputs.slice(1).reduce<readonly XBScalar[]>(
          (quotient, input) => binary(quotient, input, (left, right) => A.div(left, right)),
          inputs[0],
        )];
      }
      const result = inputs.reduce<readonly XBScalar[]>(
        (product, input) =>
          binary(product, input, (left, right) => A.mul(left, right)),
        [1],
      );
      return [result];
    }
    case 'VectorSub':
      return [binary(inputs[0] ?? [0], inputs[1] ?? [0],
        (left, right) => left - right)];
    case 'VectorDiv':
      return [binary(inputs[0] ?? [0], inputs[1] ?? [1],
        (left, right) => left / right)];
    case 'UnaryNeg':
      return [unary(inputs[0] ?? [0], (value) => -value)];
    case 'Abs':
      return [unary(inputs[0] ?? [0], Math.abs)];
    case 'MatrixMul': {
      const leftId = operation.inputSignalIds[0];
      const rightId = operation.inputSignalIds[1];
      const outputId = operation.outputSignalIds[0];
      if (leftId === undefined || rightId === undefined || outputId === undefined) return [[0]];
      const leftShape = matrixShape(runtime, leftId);
      const rightShape = matrixShape(runtime, rightId);
      const outputShape = matrixShape(runtime, outputId);
      if (leftShape.columns !== rightShape.rows
        || outputShape.rows !== leftShape.rows
        || outputShape.columns !== rightShape.columns) {
        throw new Error(`X-Bridges MatrixMul '${operation.id}' has incompatible static shapes`);
      }
      return [Array.from({ length: outputShape.rows * outputShape.columns }, (_, index) => {
        const row = Math.floor(index / outputShape.columns);
        const column = index % outputShape.columns;
        let total = 0;
        for (let k = 0; k < leftShape.columns; k++) {
          total = A.add(total, A.mul(
            Number(inputs[0][row * leftShape.columns + k]),
            Number(inputs[1][k * rightShape.columns + column]),
          ));
        }
        return total;
      })];
    }
    case 'Transpose': {
      const inputId = operation.inputSignalIds[0];
      const outputId = operation.outputSignalIds[0];
      if (inputId === undefined || outputId === undefined) return [[0]];
      const inputShape = matrixShape(runtime, inputId);
      const outputShape = matrixShape(runtime, outputId);
      if (outputShape.rows !== inputShape.columns || outputShape.columns !== inputShape.rows) {
        throw new Error(`X-Bridges Transpose '${operation.id}' has incompatible static shapes`);
      }
      return [Array.from({ length: outputShape.rows * outputShape.columns }, (_, index) =>
        inputs[0][(index % outputShape.columns) * inputShape.columns
        + Math.floor(index / outputShape.columns)])];
    }
    case 'MatrixConcat': {
      const outputId = operation.outputSignalIds[0];
      if (outputId === undefined) return [[0]];
      const axis = Number(parameter(operation, ['axis'], 0));
      const shapes = operation.inputSignalIds.map((id) => matrixShape(runtime, id));
      const outputShape = matrixShape(runtime, outputId);
      if (axis === 1) {
        if (shapes.some((shape) => shape.rows !== outputShape.rows)
          || shapes.reduce((sum, shape) => sum + shape.columns, 0) !== outputShape.columns) {
          throw new Error(`X-Bridges MatrixConcat '${operation.id}' has incompatible horizontal shapes`);
        }
        return [Array.from({ length: outputShape.rows * outputShape.columns }, (_, index) => {
          const row = Math.floor(index / outputShape.columns);
          let column = index % outputShape.columns;
          for (let inputIndex = 0; inputIndex < shapes.length; inputIndex++) {
            if (column < shapes[inputIndex].columns) return inputs[inputIndex][row * shapes[inputIndex].columns + column];
            column -= shapes[inputIndex].columns;
          }
          return 0;
        })];
      }
      if (shapes.some((shape) => shape.columns !== outputShape.columns)
        || shapes.reduce((sum, shape) => sum + shape.rows, 0) !== outputShape.rows) {
        throw new Error(`X-Bridges MatrixConcat '${operation.id}' has incompatible vertical shapes`);
      }
      return [Array.from({ length: outputShape.rows * outputShape.columns }, (_, index) => {
        let row = Math.floor(index / outputShape.columns);
        const column = index % outputShape.columns;
        for (let inputIndex = 0; inputIndex < shapes.length; inputIndex++) {
          if (row < shapes[inputIndex].rows) return inputs[inputIndex][row * outputShape.columns + column];
          row -= shapes[inputIndex].rows;
        }
        return 0;
      })];
    }
    case 'MatrixDiag':
    case 'DiagExtract':
    case 'ExtractDiag':
    case 'Diag': {
      const inputId = operation.inputSignalIds[0];
      const outputId = operation.outputSignalIds[0];
      if (inputId === undefined || outputId === undefined) return [[0]];
      const inSignal = runtime.ir.signals[inputId];
      if (inSignal?.shape?.kind === 'matrix') {
        const rows = inSignal.shape.rows;
        const cols = inSignal.shape.columns;
        const minDim = Math.min(rows, cols);
        const inputVals = inputs[0] ?? [];
        const result = Array.from({ length: minDim }, (_, i) => Number(inputVals[i * cols + i] ?? 0));
        return [result];
      }
      const inputShape = vectorShape(runtime, inputId);
      const outputShape = matrixShape(runtime, outputId);
      if (outputShape.rows !== inputShape.length || outputShape.columns !== inputShape.length) {
        throw new Error(`X-Bridges MatrixDiag '${operation.id}' requires an N-by-N output`);
      }
      return [Array.from({ length: inputShape.length * inputShape.length }, (_, index) =>
        Math.floor(index / inputShape.length) === index % inputShape.length
          ? inputs[0][index % inputShape.length]
          : 0)];
    }
    case 'SubMatrix': {
      const inputId = operation.inputSignalIds[0];
      const outputId = operation.outputSignalIds[0];
      if (inputId === undefined || outputId === undefined) return [[0]];
      const inputShape = matrixShape(runtime, inputId);
      const outputShape = matrixShape(runtime, outputId);
      // Simulink Submatrix: one-based inclusive indices, every default 1 (XBV-154); stored zero-based below.
      const rowStart = Number(parameter(operation, ['rowStart'], 1)) - 1;
      const rowEnd = Number(parameter(operation, ['rowEnd'], 1)) - 1;
      const colStart = Number(parameter(operation, ['colStart'], 1)) - 1;
      const colEnd = Number(parameter(operation, ['colEnd'], 1)) - 1;
      if (![rowStart, rowEnd, colStart, colEnd].every(Number.isInteger)
        || rowEnd - rowStart + 1 !== outputShape.rows || colEnd - colStart + 1 !== outputShape.columns
        || rowStart < 0 || colStart < 0 || rowEnd >= inputShape.rows || colEnd >= inputShape.columns) {
        throw new Error(`X-Bridges SubMatrix '${operation.id}' has invalid static bounds`);
      }
      return [Array.from({ length: outputShape.rows * outputShape.columns }, (_, index) =>
        inputs[0][(rowStart + Math.floor(index / outputShape.columns)) * inputShape.columns
        + colStart + (index % outputShape.columns)])];
    }
    case 'MatrixSolve': {
      const matrixId = operation.inputSignalIds[0];
      const rightId = operation.inputSignalIds[1];
      const outputId = operation.outputSignalIds[0];
      if (matrixId === undefined || rightId === undefined || outputId === undefined) return [[0]];
      const matrixSig = runtime.ir.signals[matrixId];
      const rightSig = runtime.ir.signals[rightId];
      const matrixRows = matrixSig?.shape.kind === 'matrix' ? matrixSig.shape.rows : (matrixSig ? matrixSig.elementCount : 1);
      const rightCols = rightSig?.shape.kind === 'matrix' ? rightSig.shape.columns : 1;
      const rightRows = rightSig?.shape.kind === 'matrix' ? rightSig.shape.rows : (rightSig ? rightSig.elementCount : 1);
      if (rightRows !== matrixRows) {
        throw new Error(`X-Bridges MatrixSolve '${operation.id}' has incompatible static shapes`);
      }
      return [boundedSolve(inputs[0] ?? [], inputs[1] ?? [], matrixRows, rightCols,
        Number(parameter(operation, ['maxDimension', 'maximumDimension'], 8)), A)];
    }
    case 'CLARKE_TRANSFORM': {
      const ia = Number(inputs[0]?.[0] ?? 0);
      const ib = Number(inputs[1]?.[0] ?? 0);
      const ic = Number(inputs[2]?.[0] ?? 0);
      // D26 rule 6: sqrt(2/3) and sqrt(3) are constants of the block, rounded once; the signal arithmetic is per operation.
      const sqrt3 = A.round(Math.sqrt(3));
      if (operation.parameters.mode === 'power_invariant') {
        const scale = A.round(Math.sqrt(2 / 3));
        return [
          [A.mul(scale, A.sub(A.sub(ia, A.mul(0.5, ib)), A.mul(0.5, ic)))],
          [A.div(A.mul(A.mul(scale, sqrt3), A.sub(ib, ic)), 2)],
        ];
      }
      return [[ia], [A.div(A.add(ia, A.mul(2, ib)), sqrt3)]];
    }
    case 'PARK_TRANSFORM': {
      const alpha = Number(inputs[0]?.[0] ?? 0);
      const beta = Number(inputs[1]?.[0] ?? 0);
      const theta = Number(inputs[2]?.[0] ?? 0);
      const cosT = L(Math.cos)(theta);
      const sinT = L(Math.sin)(theta);
      return [[A.add(A.mul(alpha, cosT), A.mul(beta, sinT))], [A.add(A.mul(A.neg(alpha), sinT), A.mul(beta, cosT))]];
    }
    case 'INVERSE_PARK': {
      const d = Number(inputs[0]?.[0] ?? 0);
      const q = Number(inputs[1]?.[0] ?? 0);
      const theta = Number(inputs[2]?.[0] ?? 0);
      const cosT = L(Math.cos)(theta);
      const sinT = L(Math.sin)(theta);
      return [[A.sub(A.mul(d, cosT), A.mul(q, sinT))], [A.add(A.mul(d, sinT), A.mul(q, cosT))]];
    }
    case 'INVERSE_CLARKE': {
      const alpha = Number(inputs[0]?.[0] ?? 0);
      const beta = Number(inputs[1]?.[0] ?? 0);
      const sqrt3 = A.round(Math.sqrt(3));
      const halfAlpha = A.mul(-0.5, alpha);
      const side = A.div(A.mul(sqrt3, beta), 2);
      return [[alpha], [A.add(halfAlpha, side)], [A.sub(halfAlpha, side)]];
    }
    case 'AND':
      return [[inputs.every((input) => input.every(Boolean))]];
    case 'OR':
      return [[inputs.some((input) => input.some(Boolean))]];
    case 'NOT':
      return [unary(inputs[0] ?? [false], (value) => !value)];
    case 'NAND':
      return [[!inputs.every((input) => input.every(Boolean))]];
    case 'NOR':
      return [[!inputs.some((input) => input.some(Boolean))]];
    case 'XOR': {
      const activeCount = inputs.reduce(
        (count, input) => count + (input.some(Boolean) ? 1 : 0),
        0,
      );
      return [[activeCount % 2 === 1]];
    }
    case 'BitwiseAND':
      return [binary(inputs[0] ?? [0], inputs[1] ?? [0], (left, right) => (Number(left) & Number(right)) | 0)];
    case 'BitwiseOR':
      return [binary(inputs[0] ?? [0], inputs[1] ?? [0], (left, right) => (Number(left) | Number(right)) | 0)];
    case 'BitwiseXOR':
      return [binary(inputs[0] ?? [0], inputs[1] ?? [0], (left, right) => (Number(left) ^ Number(right)) | 0)];
    case 'BitwiseNOT':
      return [unary(inputs[0] ?? [0], (value) => (~Number(value)) | 0)];
    case 'ShiftLeft':
      return [binary(inputs[0] ?? [0], inputs[1] ?? [0], (left, right) => shiftLeft32(Number(left), Number(right)))];
    case 'ShiftRight':
      return [binary(inputs[0] ?? [0], inputs[1] ?? [0], (left, right) => shiftRight32(Number(left), Number(right)))];
    case 'SWITCH': {
      const getSignal = (kw: string[]) => {
        const idx = operation.inputSignalIds.findIndex((id) => {
          const portId = runtime.ir.signals[id]?.portId?.toLowerCase() ?? id.slice(id.indexOf(':') + 1).toLowerCase();
          return kw.some((k) => portId === k || portId.endsWith(k));
        });
        return idx >= 0 ? inputs[idx] : undefined;
      };
      const ctrlSignal = getSignal(['ctrl', 'control', 'cond', 'condition']);
      // The control decision is a mode: decided at the major step and held during the rk4 minor stages (Simulink Switch).
      const heldInputs = runtime.heldInputs?.get(operation.id);
      const ctrlIndex = ctrlSignal === undefined ? (operation.inputSignalIds.length === 3 ? 0 : 1) : inputs.indexOf(ctrlSignal);
      const ctrl = Number((heldInputs?.[ctrlIndex] ?? ctrlSignal ?? (operation.inputSignalIds.length === 3 ? inputs[0] : inputs[1]))?.[0] ?? 0);
      const u1 = getSignal(['u1', 'in1', 'pass', 'u_true']) ?? (ctrlSignal === inputs[0] ? inputs[1] : inputs[0]) ?? [0];
      const u2 = getSignal(['u2', 'in2', 'fail', 'u_false']) ?? inputs[2] ?? [0];
      const threshold = Number(parameter(operation, ['threshold', 'Threshold'], 0));
      const criteria = String(parameter(operation, ['criteria'], 0) || '>=');
      let pass = false;
      if (criteria === '>' || criteria === 'u2 > Threshold') pass = ctrl > threshold;
      else if (criteria === '<') pass = ctrl < threshold;
      else if (criteria === '<=') pass = ctrl <= threshold;
      else if (criteria === 'u2 ~= 0') pass = ctrl !== 0;
      else pass = ctrl >= threshold; // '>=' (Simulink default), 'u2 >= Threshold' or missing
      return [pass ? u1 : u2];
    }
    case 'IF_ELSE': {
      const cond = inputs[0]?.[0];
      const thresholdParam = operation.parameters.threshold ?? operation.parameters.Threshold;
      let pass = false;
      if (cond !== undefined) {
        if (thresholdParam !== undefined && thresholdParam !== null) {
          const threshold = Number(thresholdParam);
          pass = Boolean(cond) && Number(cond) >= threshold;
        } else {
          pass = typeof cond === 'boolean' ? cond : Number(cond) !== 0;
        }
      }
      return [pass ? (inputs[1] ?? [0]) : (inputs[2] ?? [0])];
    }
    case 'MUX': {
      const result = inputs.flatMap((input) => Array.from(input));
      return [result];
    }
    case 'DEMUX': {
      const input = inputs[0] ?? [0];
      const count = operation.outputSignalIds.length;
      if (input.length === 0) {
        return Array.from({ length: count }, () => [0]);
      }
      const elementsPerOutput = Math.max(1, Math.floor(input.length / count));
      const requiredLength = count * elementsPerOutput;
      const padded = input.length === 1
        ? Array.from({ length: requiredLength }, () => input[0])
        : input.length >= requiredLength
          ? input.slice(0, requiredLength)
          : [...input, ...Array.from({ length: requiredLength - input.length }, () => 0)];
      return Array.from({ length: count }, (_, idx) =>
        padded.slice(idx * elementsPerOutput, (idx + 1) * elementsPerOutput),
      );
    }
    case 'SIN': return [unary(inputs[0] ?? [0], L(Math.sin))];
    case 'COS': return [unary(inputs[0] ?? [0], L(Math.cos))];
    case 'TAN': return [unary(inputs[0] ?? [0], L(Math.tan))];
    case 'COT': return [unary(inputs[0] ?? [0], (x) => A.div(1, L(Math.tan)(x)))];
    case 'SEC': return [unary(inputs[0] ?? [0], (x) => A.div(1, L(Math.cos)(x)))];
    case 'COSEC': return [unary(inputs[0] ?? [0], (x) => A.div(1, L(Math.sin)(x)))];
    case 'ASIN': return [unary(inputs[0] ?? [0], L(Math.asin))];
    case 'ACOS': return [unary(inputs[0] ?? [0], L(Math.acos))];
    case 'ATAN': return [unary(inputs[0] ?? [0], L(Math.atan))];
    case 'ACOT': return [unary(inputs[0] ?? [0], (x) => L(Math.atan)(A.div(1, x)))];
    case 'ASEC': return [unary(inputs[0] ?? [0], (x) => L(Math.acos)(A.div(1, x)))];
    case 'ACOSEC': return [unary(inputs[0] ?? [0], (x) => L(Math.asin)(A.div(1, x)))];
    case 'SINH': return [unary(inputs[0] ?? [0], L(Math.sinh))];
    case 'COSH': return [unary(inputs[0] ?? [0], L(Math.cosh))];
    case 'TANH': return [unary(inputs[0] ?? [0], L(Math.tanh))];
    case 'COTH': return [unary(inputs[0] ?? [0], (x) => A.div(1, L(Math.tanh)(x)))];
    case 'SECH': return [unary(inputs[0] ?? [0], (x) => A.div(1, L(Math.cosh)(x)))];
    case 'COSECH': return [unary(inputs[0] ?? [0], (x) => A.div(1, L(Math.sinh)(x)))];
    case 'ASINH': return [unary(inputs[0] ?? [0], L(Math.asinh))];
    case 'ACOSH': return [unary(inputs[0] ?? [0], L(Math.acosh))];
    case 'ATANH': return [unary(inputs[0] ?? [0], L(Math.atanh))];
    case 'ACOTH': return [unary(inputs[0] ?? [0], (x) => L(Math.atanh)(A.div(1, x)))];
    case 'ASECH': return [unary(inputs[0] ?? [0], (x) => L(Math.acosh)(A.div(1, x)))];
    case 'ACOSECH': return [unary(inputs[0] ?? [0], (x) => L(Math.asinh)(A.div(1, x)))];
    case 'TERMINATOR':
      return [];
    case 'SATURATION': {
      const inputs0 = inputs[0] ?? [0];
      const lower = parameter(operation, ['lowerLimit', 'lower'], -1);
      const upper = parameter(operation, ['upperLimit', 'upper'], 1);
      const lowerArr = Array.isArray(lower) ? lower.map(Number) : [Number(lower)];
      const upperArr = Array.isArray(upper) ? upper.map(Number) : [Number(upper)];

      const held = runtime.heldInputs?.get(operation.id)?.[0];
      const res = inputs0.map((uVal, idx) => {
        const u = Number(uVal);
        if (Number.isNaN(u)) return NaN;
        const l = lowerArr[idx % lowerArr.length];
        const h = upperArr[idx % upperArr.length];
        // The region (above, below, linear) is a mode held during the minor stages; the output follows the stage input.
        const m = held === undefined ? u : Number(held[idx % held.length]);
        if (m > h) return h;
        if (m < l) return l;
        return u;
      });
      return [res];
    }
    case 'DEADZONE': {
      const inputs0 = inputs[0] ?? [0];
      const lower = parameter(operation, ['lowerLimit', 'end'], -0.5);
      const upper = parameter(operation, ['upperLimit', 'start'], 0.5);
      const lowerArr = Array.isArray(lower) ? lower.map(Number) : [Number(lower)];
      const upperArr = Array.isArray(upper) ? upper.map(Number) : [Number(upper)];

      const held = runtime.heldInputs?.get(operation.id)?.[0];
      const res = inputs0.map((uVal, idx) => {
        const u = Number(uVal);
        if (Number.isNaN(u)) return NaN;
        const l = lowerArr[idx % lowerArr.length];
        const h = upperArr[idx % upperArr.length];
        const m = held === undefined ? u : Number(held[idx % held.length]);
        if (m > h) return u - h;
        if (m < l) return u - l;
        return 0;
      });
      return [res];
    }
    case 'RATE_LIMITER': {
      const prevSlot = stateSlotForRole(operation, 'previousOutput') ?? stateSlotForRole(operation, 'prev_y');
      const uSig = inputs[0] ?? [0];
      const prevSig = (prevSlot ? (runtime.stateSlots[prevSlot.id] ?? prevSlot.initialValues) : [0]).map(Number);
      const rising = Number(parameter(operation, ['risingSlewRate', 'risingLimit'], 1));
      const falling = operation.parameters.fallingSlewRate !== undefined
        ? Number(parameter(operation, ['fallingSlewRate'], -1))
        : -Math.abs(Number(parameter(operation, ['fallingLimit'], 1)));
      const rawDt = operation.parameters.sampleTime ?? operation.parameters.dt;
      const parsedDt = typeof rawDt === 'number' ? rawDt : (typeof rawDt === 'string' ? parseFloat(rawDt) : NaN);
    const dt = Number.isFinite(parsedDt) && parsedDt > 0 ? parsedDt : (runtime.ir.solver?.stepSeconds ?? 0.01);

      // D26 rule 6: rate * dt is a derived constant of the block, rounded once.
      const maxIncrease = A.round(rising * dt);
      const maxDecrease = A.round(falling * dt);

      const yVec = uSig.map((uVal, idx) => {
        const u = Number(uVal);
        const prev = prevSig[idx % prevSig.length] ?? 0;
        if (Number.isNaN(u) || Number.isNaN(prev)) return NaN;
        const delta = A.sub(u, prev);
        if (delta > maxIncrease) return A.add(prev, maxIncrease);
        if (delta < maxDecrease) return A.add(prev, maxDecrease);
        return u;
      });
      return [yVec];
    }
    case 'LOW_PASS_FILTER': {
      const prevYSlot = stateSlotForRole(operation, 'prev_y');
      const prevY = prevYSlot ? (runtime.stateSlots[prevYSlot.id] ?? prevYSlot.initialValues).map(Number) : [0];
      if (isContinuousFilter(operation)) return [prevY];
      const u = broadcast(inputs[0] ?? [0], prevY.length, operation.id);
      const fc = Number(parameter(operation, ['cutoff_frequency', 'cutoffFrequency', 'fc'], 1));
      const dt = Number(parameter(operation, ['sample_time', 'sampleTime', 'dt'], runtime.ir.solver.stepSeconds));
      const tau = 1 / (2 * Math.PI * fc);
      // D26 rule 6: alpha is computed in double and rounded once; om = 1 - alpha is rounded once from the rounded alpha.
      const alpha = A.round(dt / (tau + dt));
      const oneMinusAlpha = A.round(1 - alpha);
      return [prevY.map((prev_y, index) => A.add(A.mul(oneMinusAlpha, prev_y), A.mul(alpha, Number(u[index]))))];
    }
    case 'HIGH_PASS_FILTER': {
      const prevYSlot = stateSlotForRole(operation, 'prev_y');
      const prevUSlot = stateSlotForRole(operation, 'prev_u');
      const prevY = prevYSlot ? (runtime.stateSlots[prevYSlot.id] ?? prevYSlot.initialValues).map(Number) : [0];
      const prevU = prevUSlot ? (runtime.stateSlots[prevUSlot.id] ?? prevUSlot.initialValues).map(Number) : [0];
      const u = broadcast(inputs[0] ?? [0], prevY.length, operation.id);
      if (isContinuousFilter(operation)) return [prevY.map((x, index) => Number(u[index]) - x)];
      const fc = Number(parameter(operation, ['cutoff_frequency', 'cutoffFrequency', 'fc'], 1));
      const dt = Number(parameter(operation, ['sample_time', 'sampleTime', 'dt'], runtime.ir.solver.stepSeconds));
      const tau = 1 / (2 * Math.PI * fc);
      const alpha = A.round(tau / (tau + dt));
      return [prevY.map((prev_y, index) => A.mul(alpha, A.sub(A.add(prev_y, Number(u[index])), prevU[index] ?? 0)))];
    }
    case 'MOVING_AVERAGE': {
      const bufferSlot = stateSlotForRole(operation, 'buffer');
      const indexSlot = stateSlotForRole(operation, 'index');
      if (bufferSlot && indexSlot) {
        const currentBuf = [...(runtime.stateSlots[bufferSlot.id] ?? bufferSlot.initialValues)];
        const idx = Number((runtime.stateSlots[indexSlot.id] ?? indexSlot.initialValues)[0] ?? 0);
        const elementCount = Math.max(1, inputs[0]?.length ?? 1);
        const windowSize = Math.max(1, Math.floor(currentBuf.length / elementCount));
        const u = broadcast(inputs[0] ?? [0], elementCount, operation.id);
        return [Array.from({ length: elementCount }, (_, element) => {
          let sum = 0;
          for (let w = 0; w < windowSize; w++) {
            sum = A.add(sum, Number(w === idx ? u[element] : currentBuf[w * elementCount + element]));
          }
          return A.div(sum, windowSize);
        })];
      }
      return [inputs[0] ?? [0]];
    }
    case 'PID_BASIC':
    case 'PID_CONTROLLER': {
      const values = pidValues(runtime, operation);
      if (operation.type === 'PID_CONTROLLER') {
        return operation.outputSignalIds.map((signalId) => [pidPortValue(runtime, signalId, values)]);
      }
      return [[values.output]];
    }
    case 'INTEGRATOR_DISCRETE': {
      // Direct-feedthrough methods only: y(k) = y(k-1) + T*u(k) (backward Euler),
      // y(k) = y(k-1) + T/2*(u(k) + u(k-1)) (Tustin); the state slot holds y(k-1).
      const dt = Number(parameter(operation, ['sample_time', 'sampleTime', 'dt'], 1));
      const method = String(operation.parameters.method ?? 'forward_euler');
      const yPrevSlot = operation.state?.slots.find((s) => s.role !== 'u_prev');
      const uPrevSlot = stateSlotForRole(operation, 'u_prev');
      const yPrev = yPrevSlot ? (runtime.stateSlots[yPrevSlot.id] ?? yPrevSlot.initialValues) : [0];
      const uPrev = uPrevSlot ? (runtime.stateSlots[uPrevSlot.id] ?? uPrevSlot.initialValues) : [];
      const u = inputs[0] ?? [0];
      const tustin = method === 'trapezoidal' || method === 'tustin';
      // D26 rule 6: dt/2 is a derived constant (double, rounded once); y = y + (dt/2) * (u + u_prev), one rounding per operation.
      const halfDt = A.round(0.5 * dt);
      return [yPrev.map((value, index) => {
        const uCurr = Number(u[index % u.length] ?? 0);
        const uOld = Number(uPrev[index] ?? 0);
        return A.add(Number(value), tustin ? A.mul(halfDt, A.add(uCurr, uOld)) : A.mul(dt, uCurr));
      })];
    }
    case 'DISCRETE_TRANSFER_FUNCTION':
    case 'STATE_SPACE': {
      let effectiveOp = operation;
      if (operation.type === 'DISCRETE_TRANSFER_FUNCTION' && (operation.parameters.A === undefined || operation.parameters.C === undefined)) {
        const ss = synthesizeTransferFunctionStateSpace(
          operation.parameters.numerator as number[],
          operation.parameters.denominator as number[],
        );
        effectiveOp = {
          ...operation,
          parameters: { ...operation.parameters, A: ss.A, B: ss.B, C: ss.C, D: ss.D },
        };
      }
      const xSlot = stateSlotForRole(effectiveOp, 'x');
      const c = matrixParameter(effectiveOp, 'C', [[1]]);
      const d = matrixParameter(effectiveOp, 'D', [[0]]);
      const nStates = Array.isArray(effectiveOp.parameters.A) ? effectiveOp.parameters.A.length : (xSlot?.initialValues.length ?? 1);
      const rawX = xSlot ? runtime.stateSlots[xSlot.id] : undefined;
      const x = (rawX && rawX.length === nStates ? rawX : (xSlot?.initialValues ?? Array(nStates).fill(0))).map(Number);
      const u = (inputs[0] ?? [0]).map(Number);
      // D26 rule 2: ONE left-to-right chain, C*x terms then D*u terms (the generator's grouping), not (sum C*x) + (sum D*u)
      const y = c.map((cRow, row) => chainSum(A,
        [...cRow.map((val, col) => A.mul(val, x[col] ?? 0)), ...(d[row] ?? []).map((val, col) => A.mul(val, u[col] ?? 0))],
      ));
      return operation.outputSignalIds.map((signalId) => {
        const portId = runtime.ir.signals[signalId]?.portId;
        if (portId === 'x' || (xSlot && signalId === xSlot.signalId)) {
          return x;
        }
        return y;
      });
    }
    case 'Step': {
      const stepTime = operation.stepParameters
        ? operation.stepParameters.threshold.milliseconds / 1000
        : Number(parameter(operation, ['step_time', 'stepTime', 'time'], 1));
      const initial = operation.stepParameters?.initialValue
        ?? Number(parameter(operation, ['initial_value', 'initialValue', 'initial'], 0));
      const final = operation.stepParameters?.finalValue
        ?? Number(parameter(operation, ['final_value', 'finalValue', 'final'], 1));
      const t = runtime.simTime ?? 0;
      const beforeThreshold = operation.stepParameters
        // Not rounded to whole milliseconds: a solver stage lies between two of them. The margin covers the summed time.
        ? t * 1000 < operation.stepParameters.threshold.milliseconds - 1e-3
        : t < stepTime;
      return [[beforeThreshold ? initial : final]];
    }
    case 'Counter': {
      const countSlot = stateSlotForRole(operation, 'count');
      const val = countSlot ? (runtime.stateSlots[countSlot.id] ?? countSlot.initialValues)[0] ?? 0 : 0;
      return [[val]];
    }
    case 'DFlipFlop':
    case 'JKFlipFlop': {
      const qSlot = stateSlotForRole(operation, 'q');
      const qbarSlot = stateSlotForRole(operation, 'qbar');
      const q = qSlot ? (runtime.stateSlots[qSlot.id] ?? qSlot.initialValues)[0] ?? 0 : 0;
      const qbar = qbarSlot ? (runtime.stateSlots[qbarSlot.id] ?? qbarSlot.initialValues)[0] ?? 1 : (q ? 0 : 1);
      return operation.outputSignalIds.map((signalId) => {
        const portId = runtime.ir.signals[signalId]?.portId;
        if (portId === 'qbar') return [qbar];
        return [q];
      });
    }
    case 'Register': {
      const valSlot = stateSlotForRole(operation, 'value');
      const val = valSlot ? (runtime.stateSlots[valSlot.id] ?? valSlot.initialValues)[0] ?? 0 : 0;
      return [[val]];
    }
    case 'SIX_STEP_COMMUTATION': {
      const h1Id = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'h1') ?? operation.inputSignalIds[0];
      const h2Id = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'h2') ?? operation.inputSignalIds[1];
      const h3Id = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'h3') ?? operation.inputSignalIds[2];
      const h1 = Boolean(inputs[0]?.[0] ?? (h1Id ? runtime.signals[h1Id]?.[0] : 0) ?? 0);
      const h2 = Boolean(inputs[1]?.[0] ?? (h2Id ? runtime.signals[h2Id]?.[0] : 0) ?? 0);
      const h3 = Boolean(inputs[2]?.[0] ?? (h3Id ? runtime.signals[h3Id]?.[0] : 0) ?? 0);
      const hall = (h1 ? 4 : 0) | (h2 ? 2 : 0) | (h3 ? 1 : 0);
      let ah = 0, al = 0, bh = 0, bl = 0, ch = 0, cl = 0;
      if (hall === 5) { ah = 1; bl = 1; }      // 101: Sector 1 (AH, BL)
      else if (hall === 1) { ah = 1; cl = 1; } // 001: Sector 2 (AH, CL)
      else if (hall === 3) { bh = 1; cl = 1; } // 011: Sector 3 (BH, CL)
      else if (hall === 2) { bh = 1; al = 1; } // 010: Sector 4 (BH, AL)
      else if (hall === 6) { ch = 1; al = 1; } // 110: Sector 5 (CH, AL)
      else if (hall === 4) { ch = 1; bl = 1; } // 100: Sector 6 (CH, BL)
      return [[ah], [al], [bh], [bl], [ch], [cl]];
    }
    case 'WaveformGen': {
      const rawType = operation.parameters.type ?? operation.parameters.waveform ?? operation.parameters.shape ?? 'sine';
      const type = String(rawType).toLowerCase();
      const freq = Number(parameter(operation, ['freq', 'frequency'], 1));
      const amp = Number(parameter(operation, ['amp', 'amplitude'], 1));
      const phase = Number(parameter(operation, ['phase'], 0));
      const bias = Number(parameter(operation, ['bias', 'offset'], 0));
      const t = runtime.simTime ?? 0;
      const arg = 2.0 * Math.PI * freq * t + phase;
      let val = bias;
      if (type === 'sine' || type === 'sin') {
        val += amp * accurateSin(arg);
      } else if (type === 'square') {
        val += amp * (accurateSin(arg) >= 0 ? 1 : -1);
      } else if (type === 'triangle') {
        val += amp * (2.0 / Math.PI) * Math.asin(accurateSin(arg));
      } else if (type === 'sawtooth') {
        const u = freq * t + phase / (2.0 * Math.PI);
        val += amp * (2.0 * (u - Math.floor(u)) - 1);
      } else {
        val += amp * accurateSin(arg);
      }
      return [[val]];
    }
    case 'VectorPow': {
      const baseInput = inputs[0];
      if (!baseInput || baseInput.length === 0) {
        throw new Error(`X-Bridges VectorPow '${operation.id}' requires non-empty base input`);
      }
      const hasExponentInput = operation.inputSignalIds.length > 1;
      const exponentInput = hasExponentInput ? inputs[1] : undefined;
      if (hasExponentInput && (!exponentInput || exponentInput.length === 0)) {
        throw new Error(`X-Bridges VectorPow '${operation.id}' connected exponent input is empty`);
      }
      const expValues = exponentInput ?? [Number(parameter(operation, ['exponent', 'power'], 1))];
      const powf = (base: number, exp: number): number => (A.computeType === 'float32'
        ? Math.fround(Math.pow(Math.fround(base), Math.fround(exp)))
        : Math.pow(base, exp));
      return [binary(baseInput, expValues, (base, exp) => powf(Number(base), Number(exp)))];
    }
    case 'SumElements': {
      const input = inputs[0];
      if (!input || input.length === 0) {
        throw new Error(`X-Bridges SumElements '${operation.id}' requires non-empty input vector`);
      }
      return [[input.reduce((sum: number, val) => A.add(sum, Number(val)), 0)]];
    }
    case 'Mean': {
      const input = inputs[0];
      if (!input || input.length === 0) {
        throw new Error(`X-Bridges Mean '${operation.id}' requires non-empty input vector`);
      }
      // MATLAB mean / Simulink Mean (each column): a matrix gives its column means (XBV-154).
      const meanInputId = operation.inputSignalIds[0];
      const meanShape = meanInputId === undefined ? undefined : shapeFor(runtime, meanInputId);
      if (meanShape?.kind === 'matrix') {
        return [Array.from({ length: meanShape.columns }, (_, column) => {
          let columnSum = 0;
          for (let row = 0; row < meanShape.rows; row += 1) columnSum = A.add(columnSum, Number(input[row * meanShape.columns + column]));
          return A.div(columnSum, meanShape.rows);
        })];
      }
      const sum = input.reduce((acc: number, val) => A.add(acc, Number(val)), 0);
      return [[A.div(sum, input.length)]];
    }
    case 'Max': {
      const values = inputs[0];
      if (!values || values.length === 0) {
        throw new Error(`X-Bridges Max '${operation.id}' requires non-empty input vector`);
      }
      let maxValue = Number(values[0]);
      for (let i = 1; i < values.length; i += 1) {
        const value = Number(values[i]);
        if (
          Number.isNaN(value) ||
          value > maxValue ||
          (value === 0 && maxValue === 0 && Object.is(value, +0) && Object.is(maxValue, -0))
        ) {
          maxValue = value;
        }
      }
      return [[maxValue]];
    }
    case 'IdentityMatrix': {
      const outputId = operation.outputSignalIds[0];
      const dimParam = Number(parameter(operation, ['dimension', 'matrixSize'], 1));
      const shape = outputId ? shapeFor(runtime, outputId) : undefined;
      const N = shape?.kind === 'matrix' ? shape.rows : dimParam;
      const flatResult = Array.from({ length: N * N }, (_, idx) => Math.floor(idx / N) === idx % N ? 1 : 0);
      return [flatResult];
    }
    case 'RELAY': {
      const relay = relayOutputValue(runtime, operation);
      if (relay === null) throw new Error(`X-Bridges RELAY '${operation.id}' requires a current_on state slot`);
      return [[relay]];
    }
    case 'DELAY':
      // Delay length 0 is a direct-feedthrough pass-through (stateful delays never reach this path).
      return [inputs[0] ?? [0]];
    case 'Clock':
    case 'CLOCK':
      return [[runtime.simTime ?? 0]];
    case 'KALMAN_FILTER':
    case 'EXTENDED_KALMAN_FILTER':
      writeStateOutputs(runtime, operation, faults);
      return operation.outputSignalIds.map((id) => runtime.signals[id] ?? [0]);
    default:
      throw new Error(
        `X-Bridges operation '${operation.id}' has unsupported type `
        + `'${operation.type}'`,
      );
  }
};

const reinterpretValue = (
  storedInteger: number,
  destinationType: XBNumericType,
): number => destinationType.kind === 'fixed'
    ? storedInteger / (2 ** destinationType.fractionLength)
    : storedInteger;

const executeConversionOperation = (
  runtime: XBRuntime,
  operation: XBSemanticOperation,
  faults: XBNumericFault[],
): void => {
  const faultStart = faults.length;
  const conversion = operation.conversion;
  if (conversion === null) {
    throw new Error(
      `X-Bridges conversion operation '${operation.id}' lacks conversion IR`,
    );
  }
  const dataOutputId = operation.outputSignalIds.find((signalId) =>
    runtime.ir.signals[signalId]?.portId === 'y')
    ?? (operation.outputSignalIds.length === 1
      ? operation.outputSignalIds[0]
      : undefined);
  if (dataOutputId === undefined) {
    throw new Error(
      `X-Bridges conversion operation '${operation.id}' lacks a y output`,
    );
  }

  const inputSignalId = operation.inputSignalIds[0];
  if (inputSignalId === undefined) {
    throw new Error(
      `X-Bridges conversion operation '${operation.id}' lacks an input`,
    );
  }
  const inputValues = signalValues(runtime, inputSignalId);
  const storedInputs = signalStoredIntegers(runtime, inputSignalId);
  const results = inputValues.map((value, index) => {
    let conversionInput = Number(value);
    if (conversion.mode === 'stored-integer-reinterpretation') {
      const storedInteger = storedInputs[index];
      if (storedInteger === null || storedInteger === undefined) {
        throw new Error(
          `X-Bridges conversion operation '${operation.id}' requires `
          + 'stored-integer input metadata',
        );
      }
      conversionInput = reinterpretValue(
        storedInteger,
        conversion.destinationType,
      );
    }
    return convertScalar(
      conversionInput,
      conversion.destinationType,
      faults,
      operation,
    );
  });

  writeConversionResults(runtime, dataOutputId, results);
  const errors = results.map((result) => result.quantizationError);
  const errorSignalId = operationFaultContract(runtime, operation).errorSignalId;
  for (const outputSignalId of operation.outputSignalIds) {
    if (outputSignalId === dataOutputId || outputSignalId === errorSignalId) continue;
    writeSignal(runtime, outputSignalId, errors, faults);
  }
  const fault = faults[faultStart];
  if (fault !== undefined) recordOperationFault(runtime, operation, fault);
};

const stateSlotForRole = (
  operation: XBSemanticOperation,
  role: string,
) => (operation.state?.slots ?? []).find((slot) => slot.role === role);

interface PIDValues {
  readonly output: number;
  readonly iState: number;
  readonly dState: number;
  readonly lastE: number;
  /** Terms of the PID_CONTROLLER outputs p_term, i_term, d_term (0 while reset or disabled). */
  readonly pTerm?: number;
  readonly iTerm?: number;
  readonly dTerm?: number;
  /** PID_CONTROLLER 'error' output: r - y (0 while disabled; r - y while reset), a signal, not the fault flag. */
  readonly error?: number;
  /** Continuous form (sample time <= 0): d(i_state)/dt and d(d_state)/dt integrated by the solver stages (XBV-159). */
  readonly iRate?: number;
  readonly dRate?: number;
  /** Continuous form: the output is beyond a limit in the direction of the error in this step (decision of the anti-windup). */
  readonly clampNow?: boolean;
  /** The reset input is high: the states are cleared at the major step. */
  readonly reset?: boolean;
}

// Derivative term of a block in reset (Simulink PID Controller reset): the integrator and filter states are cleared,
// so D acts on a zero filter state; the canvas helper pidResetOutput (XBV-168).
const pidResetDerivative = (
  hasD: boolean,
  kd: number,
  n: number,
  dInput: number,
  dt: number,
  method: 'forward' | 'backward' | 'tustin',
  continuousForm: boolean,
  A: XBArith = xbArith('float64'),
): number => {
  if (!hasD) return 0;
  if (continuousForm || method === 'forward') return A.mul(A.mul(kd, n), dInput);
  // D26 rule 6: (1 + n dt) and (2 + n dt) are derived constants (double, rounded once).
  if (method === 'backward') return A.div(A.mul(A.mul(kd, n), dInput), A.round(1 + n * dt));
  return A.div(A.mul(A.mul(A.mul(2, kd), n), dInput), A.round(2 + n * dt));
};

const pidPortValue = (
  runtime: XBRuntime,
  signalId: string,
  values: PIDValues,
): number => {
  switch (runtime.ir.signals[signalId]?.portId) {
    // PID_CONTROLLER 'error' is the control error r - y (canvas); the numeric-fault flag is not routed to a port of this block.
    case 'error': return values.error ?? 0;
    case 'p_term': return values.pTerm ?? 0;
    case 'i_term': return values.iTerm ?? 0;
    case 'd_term': return values.dTerm ?? 0;
    default: return values.output;
  }
};

/**
 * Canvas PID_CONTROLLER on the sampled grid (parallel form with setpoint weights beta, gamma and a filtered derivative):
 *   e = r - y, ed = gamma r - y, P = Kp (beta r - y); the integral and the derivative filter follow the 'method'
 *   (forward_euler, backward_euler, tustin); reset and disable give all-zero outputs (disable holds the states).
 */
const pidControllerValues = (
  operation: XBSemanticOperation,
  r: number,
  y: number,
  enabled: number,
  reset: number,
  previousI: number,
  previousD: number,
  previousE: number,
  A: XBArith = xbArith('float64'),
  clamp?: { readonly now: boolean; readonly held: boolean },
): PIDValues => {
  const pidParams = operation.pidParameters as Record<string, unknown> | undefined;
  const kp = Number(pidParams?.kp ?? parameter(operation, ['Kp', 'kp'], 1));
  const ki = Number(pidParams?.ki ?? parameter(operation, ['Ki', 'ki'], 0));
  const kd = Number(pidParams?.kd ?? parameter(operation, ['Kd', 'kd'], 0));
  const n = Number(pidParams?.filterN ?? parameter(operation, ['N', 'n'], 100));
  const beta = Number(pidParams?.beta ?? parameter(operation, ['beta', 'b'], 1));
  const gamma = Number(pidParams?.gamma ?? parameter(operation, ['gamma', 'c'], 0));
  const dt = Number(pidParams?.sampleTime ?? parameter(operation, ['sampleTime', 'dt'], 1));
  const lower = Number(pidParams?.minimum ?? parameter(operation, ['min', 'minimum'], -100));
  const upper = Number(pidParams?.maximum ?? parameter(operation, ['max', 'maximum'], 100));
  const structure = operation.parameters.mode;
  const mode = typeof structure === 'string' && ['P', 'PI', 'PD', 'PID'].includes(structure) ? structure : 'PID';
  const methodKey = String(pidParams?.method ?? operation.parameters.method ?? 'forward_euler')
    .toLowerCase().replace(/[_\s-]/g, '');
  // Canvas: a sample time <= 0 (default -1 = inherited, 0 = continuous) selects the continuous form, whose integral and
  // derivative filter are the forward-Euler update of the ODE states whatever the 'method' says.
  const rawSampleTime = operation.parameters.sampleTime;
  const continuousForm = typeof rawSampleTime !== 'number' || !(rawSampleTime > 0);
  const method = continuousForm || methodKey === 'forwardeuler'
    ? 'forward'
    : (methodKey === 'backwardeuler' ? 'backward' : 'tustin');
  const error = A.sub(r, y);
  const ed = A.sub(A.mul(gamma, r), y);
  const pTerm = A.mul(kp, A.sub(A.mul(beta, r), y));
  if (reset > 0.5) {
    // Reset: the states are cleared, the proportional action and the derivative of a zero filter state stay (XBV-168).
    const dReset = pidResetDerivative(mode === 'PD' || mode === 'PID', kd, n, ed, dt, method, continuousForm, A);
    const raw = A.add(pTerm, dReset);
    return {
      clampNow: ki !== 0 && ((raw > upper && error > 0) || (raw < lower && error < 0)),
      output: Math.max(lower, Math.min(upper, raw)), iState: 0, dState: 0, lastE: 0,
      pTerm, iTerm: 0, dTerm: dReset, error, iRate: 0, dRate: 0, reset: true,
    };
  }
  if (enabled < 0.5) {
    return {
      output: 0, iState: previousI, dState: previousD, lastE: previousE, pTerm: 0, iTerm: 0, dTerm: 0, error: 0,
      iRate: 0, dRate: 0,
    };
  }
  let nextI = previousI;
  let iOut = previousI;
  let dOut = 0;
  let nextD = previousD;
  if (mode === 'PI' || mode === 'PID') {
    if (method === 'forward') {
      iOut = previousI;
      nextI = A.add(iOut, A.mul(A.mul(ki, error), dt));
    } else if (method === 'backward') {
      nextI = A.add(previousI, A.mul(A.mul(ki, error), dt));
      iOut = nextI;
    } else {
      nextI = A.add(previousI, A.mul(A.div(A.mul(ki, A.add(error, previousE)), 2), dt));
      iOut = nextI;
    }
  }
  if (mode === 'PD' || mode === 'PID') {
    // D26 rule 6: the discretisation denominators / factors (1 + n dt), (2 + n dt), (2 - n dt) are derived constants.
    const onePlus = A.round(1 + n * dt);
    const twoPlus = A.round(2 + n * dt);
    const twoMinus = A.round(2 - n * dt);
    if (method === 'forward') {
      dOut = A.mul(A.mul(kd, n), A.sub(ed, previousD));
      nextD = A.add(previousD, A.mul(A.mul(n, A.sub(ed, previousD)), dt));
    } else if (method === 'backward') {
      dOut = A.div(A.mul(A.mul(kd, n), A.sub(ed, previousD)), onePlus);
      nextD = A.div(A.add(previousD, A.mul(A.mul(n, ed), dt)), onePlus);
    } else {
      dOut = A.div(A.mul(A.mul(A.mul(2, kd), n), A.sub(ed, previousD)), twoPlus);
      nextD = A.div(A.add(A.mul(previousD, twoMinus), A.mul(A.mul(A.mul(2, n), ed), dt)), twoPlus);
    }
  }
  const unlimited = A.add(A.add(pTerm, iOut), dOut);
  const output = Math.max(lower, Math.min(upper, unlimited));
  const saturated = ki !== 0 && ((unlimited > upper && error > 0) || (unlimited < lower && error < 0));
  // Continuous form (Simulink): a Memory block delays the decision, so the one of the previous step freezes the integral.
  if (clamp === undefined ? saturated : clamp.now) nextI = previousI;
  return {
    clampNow: saturated,
    output, iState: nextI, dState: nextD, lastE: error, pTerm, iTerm: iOut, dTerm: dOut, error,
    // Continuous form: dI/dt = Ki e (0 while the output saturates in the direction of e), dD/dt = N (ed - D).
    iRate: mode === 'PI' || mode === 'PID' ? ((clamp === undefined ? saturated : clamp.held) ? 0 : ki * error) : 0,
    dRate: mode === 'PD' || mode === 'PID' ? n * (ed - previousD) : 0,
  };
};

/** The decisions of the anti-windup of a continuous PID_CONTROLLER: of the last step, and of the one before it. */
const clampSlots = (runtime: XBRuntime, operation: XBSemanticOperation): { now: boolean; held: boolean } | undefined => {
  const read = (role: string): boolean | undefined => {
    const slot = stateSlotForRole(operation, role);
    return slot === undefined ? undefined : Number((runtime.stateSlots[slot.id] ?? slot.initialValues)[0] ?? 0) > 0.5;
  };
  const now = read('clamp_now');
  return now === undefined ? undefined : { now, held: read('clamp_held') === true };
};

const pidValues = (
  runtime: XBRuntime,
  operation: XBSemanticOperation,
): PIDValues => {
  const iSlot = stateSlotForRole(operation, 'i_state');
  const dSlot = stateSlotForRole(operation, 'd_state');
  const lastESlot = stateSlotForRole(operation, 'last_e');
  if (iSlot === undefined || dSlot === undefined || lastESlot === undefined) {
    throw new Error(`X-Bridges PID_BASIC '${operation.id}' requires i_state, d_state, and last_e slots`);
  }
  let error = 0;
  let enabled = 1;
  let reset = 0;
  const portSignal = (portId: string) => operation.inputSignalIds.find(
    (signalId) => runtime.ir.signals[signalId]?.portId === portId);
  const refId = portSignal('r');
  const feedbackId = portSignal('y');
  const enableId = portSignal('enable');
  const resetId = portSignal('reset');
  if (operation.type === 'PID_CONTROLLER' && refId !== undefined && feedbackId !== undefined) {
    // Canvas ports: r, y, enable, reset (the builder orders the ports by id, so look them up by id).
    error = Number(signalValues(runtime, refId)[0] ?? 0) - Number(signalValues(runtime, feedbackId)[0] ?? 0);
    enabled = enableId === undefined ? 1 : Number(signalValues(runtime, enableId)[0] ?? 1);
    reset = resetId === undefined ? 0 : Number(signalValues(runtime, resetId)[0] ?? 0);
  } else if (operation.inputSignalIds.length >= 4) {
    const port0 = runtime.ir.signals[operation.inputSignalIds[0] ?? '']?.portId;
    const val0 = Number(signalValues(runtime, operation.inputSignalIds[0] ?? '')[0] ?? 0);
    const val1 = Number(signalValues(runtime, operation.inputSignalIds[1] ?? '')[0] ?? 0);
    error = port0 === 'y' ? val1 - val0 : val0 - val1;
    enabled = Number(signalValues(runtime, operation.inputSignalIds[2] ?? '')[0] ?? 1);
    reset = Number(signalValues(runtime, operation.inputSignalIds[3] ?? '')[0] ?? 0);
  } else if (operation.type === 'PID_CONTROLLER' || operation.inputSignalIds.length === 2) {
    const port0 = runtime.ir.signals[operation.inputSignalIds[0] ?? '']?.portId;
    const val0 = Number(signalValues(runtime, operation.inputSignalIds[0] ?? '')[0] ?? 0);
    const val1 = Number(signalValues(runtime, operation.inputSignalIds[1] ?? '')[0] ?? 0);
    error = port0 === 'y' ? val1 - val0 : val0 - val1;
  } else {
    error = Number(signalValues(runtime, operation.inputSignalIds[0] ?? '')[0] ?? 0);
    enabled = Number(signalValues(runtime, operation.inputSignalIds[1] ?? '')[0] ?? 1);
    reset = Number(signalValues(runtime, operation.inputSignalIds[2] ?? '')[0] ?? 0);
  }
  const A = arithOf(runtime, operation);
  const previousI = Number((runtime.stateSlots[iSlot.id] ?? iSlot.initialValues)[0] ?? 0);
  const previousD = Number((runtime.stateSlots[dSlot.id] ?? dSlot.initialValues)[0] ?? 0);
  const previousE = Number((runtime.stateSlots[lastESlot.id] ?? lastESlot.initialValues)[0] ?? 0);
  if (operation.type === 'PID_CONTROLLER' && refId !== undefined && feedbackId !== undefined) {
    return pidControllerValues(
      operation, Number(signalValues(runtime, refId)[0] ?? 0), Number(signalValues(runtime, feedbackId)[0] ?? 0),
      enabled, reset, previousI, previousD, previousE, A, clampSlots(runtime, operation),
    );
  }
  const pidParams = operation.pidParameters as Record<string, unknown> | undefined;
  const kp = Number(pidParams?.kp ?? pidParams?.proportionalGain ?? parameter(operation, ['Kp', 'kp'], 1));
  const ki = Number(pidParams?.ki ?? pidParams?.integralGain ?? parameter(operation, ['Ki', 'ki'], 0));
  const kd = Number(pidParams?.kd ?? pidParams?.derivativeGain ?? parameter(operation, ['Kd', 'kd'], 0));
  const n = Number(pidParams?.filterN ?? pidParams?.filterCoefficient ?? parameter(operation, ['N', 'n'], 100));
  const dt = Number(pidParams?.sampleTime ?? parameter(operation, ['sampleTime', 'dt'], 1));
  const lower = Number(pidParams?.minimum ?? pidParams?.minimumOutput ?? parameter(operation, ['min', 'minimum'], -100));
  const upper = Number(pidParams?.maximum ?? pidParams?.maximumOutput ?? parameter(operation, ['max', 'maximum'], 100));
  // Controller structure P / PI / PD / PID (canvas mode parameter); the contract modes 'continuous' / 'discrete'
  // and a missing mode evaluate the full PID on the sampled grid.
  const structure = operation.parameters.mode;
  const mode = typeof structure === 'string' && ['P', 'PI', 'PD', 'PID'].includes(structure) ? structure : 'PID';
  const method = (pidParams?.method ?? operation.parameters.method) as string | undefined;
  const methodLower = String(method ?? 'trapezoidal').toLowerCase();
  if (reset > 0.5) {
    // Reset: the states are cleared, Kp e and the derivative of a zero filter state stay (XBV-168, canvas pidResetOutput).
    const resetMethod = methodLower.includes('forward') ? 'forward' : (methodLower.includes('backward') ? 'backward' : 'tustin');
    const dReset = pidResetDerivative(mode === 'PD' || mode === 'PID', kd, n, error, dt, resetMethod, false, A);
    return {
      output: Math.max(lower, Math.min(upper, A.add(A.mul(kp, error), dReset))), iState: 0, dState: 0, lastE: 0,
      pTerm: A.mul(kp, error), iTerm: 0, dTerm: dReset, reset: true,
    };
  }
  if (enabled < 0.5) return {
    output: 0, iState: previousI, dState: previousD, lastE: previousE, pTerm: 0, iTerm: 0, dTerm: 0,
  };
  let nextI = previousI;
  let nextD = previousD;
  let derivative = 0;
  if (mode === 'PI' || mode === 'PID') {
    if (methodLower.includes('forward')) nextI = A.add(previousI, A.mul(A.mul(ki, previousE), dt));
    else if (methodLower.includes('backward')) nextI = A.add(previousI, A.mul(A.mul(ki, error), dt));
    else nextI = A.add(previousI, A.div(A.mul(A.mul(ki, A.add(error, previousE)), dt), 2));
  }
  if (mode === 'PD' || mode === 'PID') {
    const onePlus = A.round(1 + n * dt);
    const twoPlus = A.round(2 + n * dt);
    if (dSlot?.role === 'd_state' && operation.type === 'PID_CONTROLLER') {
      // Filtered derivative: the d state holds the filtered derivative of the error.
      const dFiltered = A.div(A.add(previousD, A.mul(n, A.sub(error, previousE))), onePlus);
      derivative = A.mul(kd, dFiltered);
      nextD = dFiltered;
    } else if (methodLower.includes('forward')) {
      // Canvas PID_BASIC (XBV-442): the filter state d is the filtered error, D = Kd N (e - d), d+ = d + N (e - d) dt.
      derivative = A.mul(A.mul(kd, n), A.sub(error, previousD));
      nextD = A.add(previousD, A.mul(A.mul(n, A.sub(error, previousD)), dt));
    } else if (methodLower.includes('backward')) {
      derivative = A.div(A.mul(A.mul(kd, n), A.sub(error, previousD)), onePlus);
      nextD = A.div(A.add(previousD, A.mul(A.mul(n, error), dt)), onePlus);
    } else {
      const twoMinus = A.round(2 - n * dt);
      derivative = A.div(A.mul(A.mul(A.mul(2, kd), n), A.sub(error, previousD)), twoPlus);
      nextD = A.div(A.add(A.mul(previousD, twoMinus), A.mul(A.mul(A.mul(2, n), error), dt)), twoPlus);
    }
  }
  const unlimited = A.add(A.add(A.mul(kp, error), nextI), derivative);
  const output = Math.max(lower, Math.min(upper, unlimited));
  const integralTerm = nextI;
  if (ki !== 0 && ((unlimited > upper && error > 0) || (unlimited < lower && error < 0))) {
    nextI = previousI;
  }
  return {
    output, iState: nextI, dState: nextD, lastE: error,
    pTerm: A.mul(kp, error), iTerm: integralTerm, dTerm: derivative,
  };
};

function writeStateOutputs(
  runtime: XBRuntime,
  operation: XBSemanticOperation,
  faults: XBNumericFault[],
): void {
  if (operation.type === 'WHITE_NOISE' || operation.type === 'BAND_LIMITED_NOISE') {
    const rngSlot = stateSlotForRole(operation, 'rng_state');
    const spareSlot = stateSlotForRole(operation, 'spare_normal');
    const hasSpareSlot = stateSlotForRole(operation, 'has_spare_normal');
    const outputId = operation.outputSignalIds[0];
    if (rngSlot && spareSlot && hasSpareSlot && outputId) {
      let state = Number((runtime.stateSlots[rngSlot.id] ?? rngSlot.initialValues)[0] ?? 0);
      let spare = Number((runtime.stateSlots[spareSlot.id] ?? spareSlot.initialValues)[0] ?? 0);
      let hasSpare = Boolean((runtime.stateSlots[hasSpareSlot.id] ?? hasSpareSlot.initialValues)[0] ?? false);
      let gaussian = 0;
      if (hasSpare) {
        gaussian = spare;
        hasSpare = false;
      } else {
        const result = nextGaussianPair(state);
        state = result.state;
        gaussian = result.gaussian;
        spare = result.spare;
        hasSpare = result.hasSpare;
      }
      runtime.stateSlots[rngSlot.id] = [convertValue(state, rngSlot.numericType, faults, operation)];
      runtime.stateSlots[spareSlot.id] = [convertValue(spare, spareSlot.numericType, faults, operation)];
      runtime.stateSlots[hasSpareSlot.id] = [convertValue(hasSpare ? 1 : 0, hasSpareSlot.numericType, faults, operation)];

      const mean = Number(parameter(operation, ['mean'], 0));
      const variance = Number(parameter(operation, ['variance'], 1));
      let y = mean + Math.sqrt(Math.max(0, variance)) * gaussian;

      if (operation.type === 'BAND_LIMITED_NOISE') {
        const filterSlot = stateSlotForRole(operation, 'filter_state');
        if (filterSlot) {
          let filterState = Number((runtime.stateSlots[filterSlot.id] ?? filterSlot.initialValues)[0] ?? 0);
          const rawDt = Number(parameter(operation, ['sampleTime', 'dt'], runtime.ir.solver.stepSeconds));
          const dt = rawDt > 0 ? rawDt : runtime.ir.solver.stepSeconds;
          const fc = Number(parameter(operation, ['fc'], 100));
          const alpha = dt / (1 / (2 * Math.PI * fc) + dt);
          filterState += alpha * (y - filterState);
          y = filterState;
          runtime.stateSlots[filterSlot.id] = [convertValue(filterState, filterSlot.numericType, faults, operation)];
        }
      }
      writeSignal(runtime, outputId, [y], faults, operation);
    }
    return;
  }
  if (operation.type === 'PID_BASIC' || operation.type === 'PID_CONTROLLER') {
    const values = pidValues(runtime, operation);
    if (operation.type === 'PID_CONTROLLER') {
      for (const signalId of operation.outputSignalIds) {
        writeSignal(runtime, signalId, [pidPortValue(runtime, signalId, values)], faults, operation);
      }
      return;
    }
    const output = operation.outputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'u') ?? operation.outputSignalIds[0];
    if (output !== undefined) writeSignal(runtime, output, [values.output], faults, operation);
    return;
  }
  if (operation.type === 'DISCRETE_TRANSFER_FUNCTION' || operation.type === 'STATE_SPACE') {
    const xSlot = stateSlotForRole(operation, 'x');
    const ySignalId = operation.outputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'y');
    if (xSlot !== undefined && ySignalId !== undefined) {
      const nStates = Array.isArray(operation.parameters.A) ? operation.parameters.A.length : xSlot.initialValues.length;
      const rawX = runtime.stateSlots[xSlot.id];
      const x = (rawX && rawX.length === nStates ? rawX : xSlot.initialValues).map(Number);
      const input = signalValues(runtime, operation.inputSignalIds[0] ?? '');
      const c = matrixParameter(operation, 'C', [[]]);
      const d = matrixParameter(operation, 'D', [[]]);
      const yLength = runtime.ir.signals[ySignalId].elementCount;
      const A = arithOf(runtime, operation);
      const y = Array.from({ length: yLength }, (_, row) => chainSum(A,
        [...x.map((value, column) => A.mul(c[row]?.[column] ?? 0, Number(value))), ...input.map((value, column) => A.mul(d[row]?.[column] ?? 0, Number(value)))],
      ));
      writeSignal(runtime, ySignalId, y, faults, operation);
      if (xSlot.signalId !== null) writeSignal(runtime, xSlot.signalId, x, faults, operation);
      return;
    }
  }
  if (operation.type === 'KALMAN_FILTER') {
    // D26 / XBV-434: a float32 output rounds every operation of the matrix algebra (the C's grouping); float64 keeps the plain helpers.
    const ar = arithOf(runtime, operation);
    const f32Ops = ar.computeType === 'float32';
    const kMul = (a: readonly (readonly number[])[], b: readonly (readonly number[])[]): number[][] => (f32Ops ? matrixMultiplyArith(ar, a, b) : matrixMultiply(a, b));
    const kAdd = (a: readonly (readonly number[])[], b: readonly (readonly number[])[]): number[][] => (f32Ops ? matrixAddArith(ar, a, b) : matrixAdd(a, b));
    const kSub = (a: readonly (readonly number[])[], b: readonly (readonly number[])[]): number[][] => (f32Ops ? matrixSubtractArith(ar, a, b) : matrixSubtract(a, b));
    const kInv = (a: readonly (readonly number[])[], type: XBNumericType): MatrixInverseResult => (f32Ops ? matrixInverseGaussJordanArith(ar, a, type) : matrixInverseGaussJordan(a, type));
    const xSlot = stateSlotForRole(operation, 'x');
    const pSlot = stateSlotForRole(operation, 'P');
    const xHatId = operation.outputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'x_hat');
    const yHatId = operation.outputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'y_hat');
    const innovationId = operation.outputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'innovation');
    const kId = operation.outputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'K' || runtime.ir.signals[id]?.portId === 'kg');
    if (xSlot !== undefined && pSlot !== undefined) {
      const uId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'u');
      const yMeasId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'y_meas');
      const u = uId ? signalValues(runtime, uId) : [0];
      const yMeas = yMeasId ? signalValues(runtime, yMeasId) : [0];
      const xLength = xSlot.shape.kind === 'vector'
        ? xSlot.shape.length
        : (xSlot.shape.kind === 'matrix'
          ? xSlot.shape.rows
          : (runtime.ir.signals[xSlot.signalId ?? xHatId ?? '']?.elementCount ?? 1));

      const xPrevFlat = runtime.stateSlots[xSlot.id] ?? xSlot.initialValues;
      const pPrevFlat = runtime.stateSlots[pSlot.id] ?? pSlot.initialValues;
      const type = xSlot.numericType;

      const xPrev = xPrevFlat.map(v => [Number(v)]);
      const pPrev: number[][] = [];
      for (let i = 0; i < xLength; i++) {
        pPrev.push(pPrevFlat.slice(i * xLength, (i + 1) * xLength).map(Number));
      }

      const A = matrixParameter(operation, 'A', [[1]]);
      const B = matrixParameter(operation, 'B', [[0]]);
      const C = matrixParameter(operation, 'C', [[1]]);
      const Q = matrixParameter(operation, 'Q', [[0]]);
      const R = matrixParameter(operation, 'R', [[1]]);
      const I: number[][] = [];
      for (let i = 0; i < xLength; i++) {
        I[i] = [];
        for (let j = 0; j < xLength; j++) I[i]![j] = i === j ? 1 : 0;
      }

      const uVec = u.map(v => [Number(v)]);
      const yMeasVec = yMeas.map(v => [Number(v)]);

      // Simulink Kalman Filter order (XBV-167): the state slots hold the prior x[n|n-1], P[n|n-1] (x[0|-1] = x0,
      // P[0|-1] = P0); each tick first updates with y(n) (the outputs are x[n|n]), then predicts for the next tick.
      // Update: innovation = y_meas - C x[n|n-1] (canvas block equation, no feed-through term)
      const innovation = kSub(yMeasVec, kMul(C, xPrev));

      // K = P C' (C P C' + R)^-1
      const cTrans = matrixTranspose(C);
      const sPre = kAdd(kMul(kMul(C, pPrev), cTrans), R);
      const invRes = kInv(sPre, type);

      let xHat = xPrev;
      let pHat = pPrev;
      let K: number[][] = [];
      for (let i = 0; i < xLength; i++) {
        K[i] = [];
        for (let j = 0; j < yMeas.length; j++) K[i]![j] = 0;
      }

      if (invRes.fault) {
        // Fallback: retain state, output default
        faults.push('solve-pivot-failure');
        xHat = xPrev;
        pHat = pPrev;
      } else {
        K = kMul(kMul(pPrev, cTrans), invRes.matrix);
        xHat = kAdd(xPrev, kMul(K, innovation));
        const kc = kMul(K, C);
        const ikc = kSub(I, kc);
        pHat = kMul(ikc, pPrev);
      }
      // y_hat = C x_hat (the canvas block equation)
      const yHat = kMul(C, xHat);

      // Predict for the next tick: x[n+1|n] = A x[n|n] + B u(n), P[n+1|n] = A P[n|n] A' + Q
      const xNext = kAdd(kMul(A, xHat), kMul(B, uVec));
      const pNext = kAdd(kMul(kMul(A, pHat), matrixTranspose(A)), Q);

      // Write state outputs
      const xHatFlat = xHat.map(r => r[0]!);
      if (xHatId !== undefined) writeSignal(runtime, xHatId, xHatFlat, faults, operation);
      if (yHatId !== undefined) writeSignal(runtime, yHatId, yHat.map(r => r[0]!), faults, operation);
      if (innovationId !== undefined) writeSignal(runtime, innovationId, innovation.map(r => r[0]!), faults, operation);
      if (kId !== undefined) writeSignal(runtime, kId, K.flat(), faults, operation);

      // Update internal state directly to avoid re-evaluating
      runtime.stateSlots[xSlot.id] = xNext.map(r => convertValue(r[0]!, xSlot.numericType, faults, operation));
      runtime.stateSlots[pSlot.id] = pNext.flat().map(v => convertValue(v, pSlot.numericType, faults, operation));
    }
    return;
  }
  if (operation.type === 'EXTENDED_KALMAN_FILTER') {
    // D26 / XBV-434: a float32 output rounds every operation of the matrix algebra (the C's grouping); float64 keeps the plain helpers.
    const ar = arithOf(runtime, operation);
    const f32Ops = ar.computeType === 'float32';
    const kMul = (a: readonly (readonly number[])[], b: readonly (readonly number[])[]): number[][] => (f32Ops ? matrixMultiplyArith(ar, a, b) : matrixMultiply(a, b));
    const kAdd = (a: readonly (readonly number[])[], b: readonly (readonly number[])[]): number[][] => (f32Ops ? matrixAddArith(ar, a, b) : matrixAdd(a, b));
    const kSub = (a: readonly (readonly number[])[], b: readonly (readonly number[])[]): number[][] => (f32Ops ? matrixSubtractArith(ar, a, b) : matrixSubtract(a, b));
    const kInv = (a: readonly (readonly number[])[], type: XBNumericType): MatrixInverseResult => (f32Ops ? matrixInverseGaussJordanArith(ar, a, type) : matrixInverseGaussJordan(a, type));
    const xSlot = stateSlotForRole(operation, 'x');
    const pSlot = stateSlotForRole(operation, 'P');
    const xHatId = operation.outputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'x_hat');
    const yHatId = operation.outputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'y_hat');
    const innovationId = operation.outputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'innovation');
    const kId = operation.outputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'K');
    if (xSlot !== undefined && pSlot !== undefined) {
      const uId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'u');
      const yMeasId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'y_meas');
      const u = uId ? signalValues(runtime, uId).map(Number) : [0];
      const yMeas = yMeasId ? signalValues(runtime, yMeasId).map(Number) : [0];
      const xLength = xSlot.shape.kind === 'vector'
        ? xSlot.shape.length
        : (xSlot.shape.kind === 'matrix'
          ? xSlot.shape.rows
          : (runtime.ir.signals[xSlot.signalId ?? xHatId ?? '']?.elementCount ?? 1));

      const xPrevFlat = runtime.stateSlots[xSlot.id] ?? xSlot.initialValues;
      const pPrevFlat = runtime.stateSlots[pSlot.id] ?? pSlot.initialValues;
      const type = xSlot.numericType;

      const xPrev = xPrevFlat.map(Number);
      const pPrev: number[][] = [];
      for (let i = 0; i < xLength; i++) {
        pPrev.push(pPrevFlat.slice(i * xLength, (i + 1) * xLength).map(Number));
      }

      const fExprs = (operation.parameters.f as string | string[]) ?? ['x1'];
      const hExprs = (operation.parameters.h as string | string[]) ?? ['x1'];
      const Q = matrixParameter(operation, 'Q', [[0]]);
      const R = matrixParameter(operation, 'R', [[1]]);

      const evalStr = (expr: string, scope: Record<string, number>): number => {
        try {
          const res = Number(mathEvaluate(expr, scope));
          return Number.isFinite(res) ? res : 0;
        } catch {
          return 0;
        }
      };

      const evalVec = (exprs: string | string[], xVal: number[], uVal: number[]): number[] => {
        const scope: Record<string, number> = {
          dt: runtime.ir.solver.stepSeconds ?? 0.002,
        };
        for (let i = 0; i < xVal.length; i++) scope[`x${i + 1}`] = xVal[i];
        for (let i = 0; i < uVal.length; i++) scope[`u${i + 1}`] = uVal[i];
        const arr = Array.isArray(exprs) ? exprs : [exprs];
        return arr.map((e) => evalStr(e, scope));
      };

      const computeJacobian = (exprs: string | string[], x0: number[], u0: number[], eps = 1e-6): number[][] => {
        const nx = x0.length;
        const y0 = evalVec(exprs, x0, u0);
        const ny = y0.length;
        const J: number[][] = Array.from({ length: ny }, () => Array.from({ length: nx }, () => 0));
        for (let j = 0; j < nx; j++) {
          const xPlus = [...x0]; xPlus[j] += eps;
          const xMinus = [...x0]; xMinus[j] -= eps;
          const yPlus = evalVec(exprs, xPlus, u0);
          const yMinus = evalVec(exprs, xMinus, u0);
          for (let i = 0; i < ny; i++) J[i][j] = (yPlus[i] - yMinus[i]) / (2 * eps);
        }
        return J;
      };

      // Predict
      const xPredVec = evalVec(fExprs, xPrev, u);
      const xPred = xPredVec.map((v) => [v]);
      const F = computeJacobian(fExprs, xPrev, u);
      const pPred = kAdd(
        kMul(kMul(F, pPrev), matrixTranspose(F)),
        Q,
      );

      // Update
      const H = computeJacobian(hExprs, xPredVec, u);
      const yHatVec = evalVec(hExprs, xPredVec, u);
      const yHat = yHatVec.map((v) => [v]);
      const yMeasVec = yMeas.map((v) => [v]);
      const innovation = kSub(yMeasVec, yHat);

      const hTrans = matrixTranspose(H);
      const sPre = kAdd(
        kMul(kMul(H, pPred), hTrans),
        R,
      );
      const invRes = kInv(sPre, type);

      let xHat = xPred;
      let pHat = pPred;
      let K: number[][] = [];
      for (let i = 0; i < xLength; i++) {
        K[i] = [];
        for (let j = 0; j < yMeas.length; j++) K[i]![j] = 0;
      }

      if (invRes.fault) {
        if (invRes.fault) faults.push('solve-pivot-failure');
        xHat = xPrev.map((v) => [v]);
        pHat = pPrev;
      } else {
        const I: number[][] = Array.from({ length: xLength }, (_, r) =>
          Array.from({ length: xLength }, (_, c) => (r === c ? 1 : 0)),
        );
        K = kMul(kMul(pPred, hTrans), invRes.matrix);
        xHat = kAdd(xPred, kMul(K, innovation));
        const kh = kMul(K, H);
        const ikh = kSub(I, kh);
        pHat = kAdd(
          kMul(kMul(ikh, pPred), matrixTranspose(ikh)),
          kMul(kMul(K, R), matrixTranspose(K)),
        );
      }

      const xHatFlat = xHat.map(r => r[0]!);
      if (xHatId !== undefined) writeSignal(runtime, xHatId, xHatFlat, faults, operation);
      if (yHatId !== undefined) writeSignal(runtime, yHatId, yHat.map(r => r[0]!), faults, operation);
      if (innovationId !== undefined) writeSignal(runtime, innovationId, innovation.map(r => r[0]!), faults, operation);
      if (kId !== undefined) writeSignal(runtime, kId, K.flat(), faults, operation);

      runtime.stateSlots[xSlot.id] = xHatFlat.map(v => convertValue(v, xSlot.numericType, faults, operation));
      runtime.stateSlots[pSlot.id] = pHat.flat().map(v => convertValue(v, pSlot.numericType, faults, operation));
    }
    return;
  }
  if (operation.type === 'RATE_LIMITER') {
    const prevSlot = stateSlotForRole(operation, 'previousOutput') ?? stateSlotForRole(operation, 'prev_y');
    const outputId = operation.outputSignalIds[0];
    const A = arithOf(runtime, operation);
    if (prevSlot !== undefined && outputId !== undefined) {
      const uSig = signalValues(runtime, operation.inputSignalIds[0] ?? '');
      const prevSig = (runtime.stateSlots[prevSlot.id] ?? prevSlot.initialValues).map(Number);
      const rising = Number(parameter(operation, ['risingSlewRate', 'risingLimit'], 1));
      const falling = operation.parameters.fallingSlewRate !== undefined
        ? Number(parameter(operation, ['fallingSlewRate'], -1))
        : -Math.abs(Number(parameter(operation, ['fallingLimit'], 1)));
      const rawDt = operation.parameters.sampleTime ?? operation.parameters.dt;
      const parsedDt = typeof rawDt === 'number' ? rawDt : (typeof rawDt === 'string' ? parseFloat(rawDt) : NaN);
    const dt = Number.isFinite(parsedDt) && parsedDt > 0 ? parsedDt : (runtime.ir.solver?.stepSeconds ?? 0.01);

      // D26 rule 6: rate * dt is a derived constant of the block, rounded once.
      const maxIncrease = A.round(rising * dt);
      const maxDecrease = A.round(falling * dt);

      const yVec = uSig.map((uVal, idx) => {
        const u = Number(uVal);
        const prev = prevSig[idx % prevSig.length] ?? 0;
        if (Number.isNaN(u) || Number.isNaN(prev)) return NaN;
        const delta = A.sub(u, prev);
        if (delta > maxIncrease) return A.add(prev, maxIncrease);
        if (delta < maxDecrease) return A.add(prev, maxDecrease);
        return u;
      });
      writeSignal(runtime, outputId, yVec, faults, operation);
    }
    return;
  }
  if (operation.type === 'RELAY') {
    const outputId = operation.outputSignalIds[0];
    const relay = relayOutputValue(runtime, operation);
    if (relay !== null && outputId !== undefined) writeSignal(runtime, outputId, [relay], faults, operation);
    return;
  }
  if (operation.type === 'DELAY' || operation.type === 'UNIT_DELAY') {
    const bufferSlot = stateSlotForRole(operation, 'buffer');
    const indexSlot = stateSlotForRole(operation, 'index');
    const outputId = operation.outputSignalIds[0];
    if (bufferSlot !== undefined && outputId !== undefined) {
      const buffer = runtime.stateSlots[bufferSlot.id] ?? bufferSlot.initialValues;
      const index = indexSlot ? Number((runtime.stateSlots[indexSlot.id] ?? indexSlot.initialValues)[0] ?? 0) : 0;
      const outputSignal = runtime.ir.signals[outputId];
      const elementCount = outputSignal ? outputSignal.elementCount : 1;
      const start = index * elementCount;
      const outputValues = buffer.slice(start, start + elementCount);
      writeSignal(runtime, outputId, outputValues, faults, operation);
      return;
    }
  }
  for (const slot of operation.state?.slots ?? []) {
    if (slot.signalId === null) continue;
    writeSignal(
      runtime,
      slot.signalId,
      runtime.stateSlots[slot.id] ?? slot.initialValues,
      faults,
      operation,
    );
  }
};

const scheduledThisSubstep = (
  runtime: XBRuntime,
  operation: XBSemanticOperation,
): boolean => operation.schedule.hold === 'none'
  || runtime.scheduleCounters[operation.id] === 0;

const advanceSchedule = (
  runtime: XBRuntime,
  operation: XBSemanticOperation,
): void => {
  const period = operation.schedule.periodSubsteps;
  if (period <= 1) {
    runtime.scheduleCounters[operation.id] = 0;
    return;
  }
  const previous = runtime.scheduleCounters[operation.id] ?? 0;
  runtime.scheduleCounters[operation.id] = (
    previous + operation.schedule.counterIncrement
  ) % period;
};

const statefulUpdate = (
  runtime: XBRuntime,
  operation: XBSemanticOperation,
  faults: XBNumericFault[],
): Record<string, XBScalar[]> => {
  if (operation.type === 'PID_BASIC' || operation.type === 'PID_CONTROLLER') {
    const values = pidValues(runtime, operation);
    const updates: Record<string, XBScalar[]> = {};
    const clamp = clampSlots(runtime, operation);
    const solverIntegrates = isContinuousPid(operation) && runtime.ir.solver.kind !== 'discrete';
    for (const [role, value] of Object.entries({
      i_state: values.iState, d_state: values.dState, last_e: values.lastE,
      // A disabled block holds its decisions, as its states.
      ...(clamp === undefined || values.clampNow === undefined ? {} : { clamp_held: clamp.now ? 1 : 0, clamp_now: values.clampNow ? 1 : 0 }),
    })) {
      // Continuous form: the integrator and filter states are advanced by the solver stages (updateContinuousState).
      if (solverIntegrates && (role === 'i_state' || role === 'd_state')) continue;
      const slot = stateSlotForRole(operation, role);
      if (slot !== undefined) updates[slot.id] = [convertValue(value, slot.numericType, faults, operation)];
    }
    return updates;
  }
  // Continuous representation: integrated by the solver stages (updateContinuousState), or - explicit positive sampleTime,
  // as the canvas - held (no update).
  if (operation.type === 'STATE_SPACE' && operation.parameters.representation === 'continuous') return {};
  if (operation.type === 'DISCRETE_TRANSFER_FUNCTION' || operation.type === 'STATE_SPACE') {
    let effectiveOp = operation;
    if (operation.type === 'DISCRETE_TRANSFER_FUNCTION' && (operation.parameters.A === undefined || operation.parameters.C === undefined)) {
      const ss = synthesizeTransferFunctionStateSpace(
        operation.parameters.numerator as number[],
        operation.parameters.denominator as number[],
      );
      effectiveOp = {
        ...operation,
        parameters: { ...operation.parameters, A: ss.A, B: ss.B, C: ss.C, D: ss.D },
      };
    }
    const xSlot = stateSlotForRole(effectiveOp, 'x');
    if (xSlot === undefined) throw new Error(`X-Bridges ${effectiveOp.type} '${effectiveOp.id}' requires an x state slot`);
    const a = matrixParameter(effectiveOp, 'A', [[0]]);
    const b = matrixParameter(effectiveOp, 'B', [[1]]);
    const nStates = Array.isArray(effectiveOp.parameters.A) ? effectiveOp.parameters.A.length : xSlot.initialValues.length;
    const rawState = runtime.stateSlots[xSlot.id];
    const state = (rawState && rawState.length === nStates ? rawState : xSlot.initialValues).map(Number);
    const inputValues = signalValues(runtime, effectiveOp.inputSignalIds[0] ?? '').map(Number);
    const A = arithOf(runtime, effectiveOp);
    return {
      [xSlot.id]: state.map((_, row) => convertValue(
        chainSum(A,
          [...state.map((value, column) => A.mul(a[row]?.[column] ?? 0, value)), ...inputValues.map((value, column) => A.mul(b[row]?.[column] ?? 0, value))],
        ),
        xSlot.numericType, faults, effectiveOp,
      )),
    };
  }
  if (operation.type === 'RATE_LIMITER') {
    const prevSlot = stateSlotForRole(operation, 'previousOutput') ?? stateSlotForRole(operation, 'prev_y');
    if (prevSlot === undefined) throw new Error(`X-Bridges RATE_LIMITER '${operation.id}' requires a previousOutput state slot`);
    const A = arithOf(runtime, operation);
    const uSig = signalValues(runtime, operation.inputSignalIds[0] ?? '');
    const prevSig = (runtime.stateSlots[prevSlot.id] ?? prevSlot.initialValues).map(Number);
    const rising = Number(parameter(operation, ['risingSlewRate', 'risingLimit'], 1));
    const falling = operation.parameters.fallingSlewRate !== undefined
      ? Number(parameter(operation, ['fallingSlewRate'], -1))
      : -Math.abs(Number(parameter(operation, ['fallingLimit'], 1)));
    const rawDt = operation.parameters.sampleTime ?? operation.parameters.dt;
    const parsedDt = typeof rawDt === 'number' ? rawDt : (typeof rawDt === 'string' ? parseFloat(rawDt) : NaN);
    const dt = Number.isFinite(parsedDt) && parsedDt > 0 ? parsedDt : (runtime.ir.solver?.stepSeconds ?? 0.01);

    const maxIncrease = A.round(rising * dt);
    const maxDecrease = A.round(falling * dt);

    const nextPrev = uSig.map((uVal, idx) => {
      const u = Number(uVal);
      const prev = prevSig[idx % prevSig.length] ?? 0;
      if (Number.isNaN(u) || Number.isNaN(prev)) return NaN;
      const delta = A.sub(u, prev);
      let y = u;
      if (delta > maxIncrease) y = A.add(prev, maxIncrease);
      else if (delta < maxDecrease) y = A.add(prev, maxDecrease);
      return convertValue(y, prevSlot.numericType, faults, operation);
    });
    return { [prevSlot.id]: nextPrev };
  }
  if (operation.type === 'RELAY') {
    const onSlot = stateSlotForRole(operation, 'current_on');
    if (onSlot === undefined) throw new Error(`X-Bridges RELAY '${operation.id}' requires a current_on state slot`);
    const u = Number(signalValues(runtime, operation.inputSignalIds[0] ?? '')[0] ?? 0);
    const on = Number(parameter(operation, ['switchOn'], 1));
    const off = Number(parameter(operation, ['switchOff'], 0));
    const current_on_prev = Boolean((runtime.stateSlots[onSlot.id] ?? onSlot.initialValues)[0]);
    const current_on = u >= on || (current_on_prev && u > off);
    return { [onSlot.id]: [current_on] };
  }
  if (isContinuousFilter(operation)) return {};
  if (operation.type === 'LOW_PASS_FILTER') {
    const prevYSlot = stateSlotForRole(operation, 'prev_y');
    if (prevYSlot === undefined) throw new Error(`X-Bridges LOW_PASS_FILTER '${operation.id}' requires a prev_y state slot`);
    const inputId = operation.inputSignalIds[0];
    const prevY = (runtime.stateSlots[prevYSlot.id] ?? prevYSlot.initialValues).map(Number);
    const u = broadcast(inputId ? signalValues(runtime, inputId) : [0], prevY.length, operation.id);
    const fc = Number(parameter(operation, ['cutoff_frequency', 'cutoffFrequency', 'fc'], 1));
    const dt = Number(parameter(operation, ['sample_time', 'sampleTime', 'dt'], 0.1));
    const tau = 1 / (2 * Math.PI * fc);
    const A = arithOf(runtime, operation);
    const alpha = A.round(dt / (tau + dt));
    const oneMinusAlpha = A.round(1 - alpha);
    return {
      [prevYSlot.id]: prevY.map((prev_y, index) =>
        convertValue(A.add(A.mul(oneMinusAlpha, prev_y), A.mul(alpha, Number(u[index]))), prevYSlot.numericType, faults, operation)),
    };
  }
  if (operation.type === 'HIGH_PASS_FILTER') {
    const prevYSlot = stateSlotForRole(operation, 'prev_y');
    const prevUSlot = stateSlotForRole(operation, 'prev_u');
    if (prevYSlot === undefined || prevUSlot === undefined) {
      throw new Error(`X-Bridges HIGH_PASS_FILTER '${operation.id}' requires prev_y and prev_u state slots`);
    }
    const inputId = operation.inputSignalIds[0];
    const prevY = (runtime.stateSlots[prevYSlot.id] ?? prevYSlot.initialValues).map(Number);
    const prevU = (runtime.stateSlots[prevUSlot.id] ?? prevUSlot.initialValues).map(Number);
    const u = broadcast(inputId ? signalValues(runtime, inputId) : [0], prevY.length, operation.id);
    const fc = Number(parameter(operation, ['cutoff_frequency', 'cutoffFrequency', 'fc'], 1));
    const dt = Number(parameter(operation, ['sample_time', 'sampleTime', 'dt'], 0.1));
    const tau = 1 / (2 * Math.PI * fc);
    const A = arithOf(runtime, operation);
    const alpha = A.round(tau / (tau + dt));
    return {
      [prevYSlot.id]: prevY.map((prev_y, index) =>
        convertValue(A.mul(alpha, A.sub(A.add(prev_y, Number(u[index])), prevU[index] ?? 0)), prevYSlot.numericType, faults, operation)),
      [prevUSlot.id]: prevY.map((_, index) =>
        convertValue(Number(u[index]), prevUSlot.numericType, faults, operation)),
    };
  }
  if (operation.type === 'MOVING_AVERAGE') {
    const bufferSlot = stateSlotForRole(operation, 'buffer');
    const indexSlot = stateSlotForRole(operation, 'index');
    if (bufferSlot === undefined || indexSlot === undefined) {
      throw new Error(`X-Bridges MOVING_AVERAGE '${operation.id}' requires buffer and index state slots`);
    }
    const inputId = operation.inputSignalIds[0];
    const buffer = [...(runtime.stateSlots[bufferSlot.id] ?? bufferSlot.initialValues)].map(Number);
    const index = Number((runtime.stateSlots[indexSlot.id] ?? indexSlot.initialValues)[0] ?? 0);
    const inputValues = inputId ? signalValues(runtime, inputId) : [0];
    const elementCount = Math.max(1, inputValues.length);
    const windowSize = Math.max(1, Math.floor(buffer.length / elementCount));
    const u = broadcast(inputValues, elementCount, operation.id);
    for (let element = 0; element < elementCount; element++) {
      buffer[index * elementCount + element] =
        convertValue(Number(u[element]), bufferSlot.numericType, faults, operation) as number;
    }
    const nextIndex = (index + 1) % windowSize;
    return {
      [bufferSlot.id]: buffer,
      [indexSlot.id]: [nextIndex],
    };
  }
  if (operation.type === 'WHITE_NOISE' || operation.type === 'BAND_LIMITED_NOISE' || operation.type === 'KALMAN_FILTER' || operation.type === 'EXTENDED_KALMAN_FILTER') {
    return {};
  }
  if (operation.type === 'DELAY' || operation.type === 'UNIT_DELAY') {
    const bufferSlot = stateSlotForRole(operation, 'buffer');
    const indexSlot = stateSlotForRole(operation, 'index');
    if (bufferSlot !== undefined) {
      const buffer = [...(runtime.stateSlots[bufferSlot.id] ?? bufferSlot.initialValues)];
      const index = indexSlot ? Number((runtime.stateSlots[indexSlot.id] ?? indexSlot.initialValues)[0] ?? 0) : 0;
      const inputVals = signalValues(runtime, operation.inputSignalIds[0] ?? '');
      const elementCount = inputVals.length || 1;
      const delayLength = operation.delayParameters?.delayLength ?? Math.max(1, Math.floor(buffer.length / elementCount));

      for (let m = 0; m < elementCount; m++) {
        buffer[index * elementCount + m] = convertValue(inputVals[m] ?? 0, bufferSlot.numericType, faults, operation);
      }
      const updates: Record<string, XBScalar[]> = { [bufferSlot.id]: buffer };

      if (indexSlot !== undefined && delayLength > 1) {
        const nextIndex = (index + 1) % delayLength;
        updates[indexSlot.id] = [nextIndex];
      }
      return updates;
    }
  }
  if (operation.type === 'DFlipFlop') {
    const qSlot = stateSlotForRole(operation, 'q');
    const lastClkSlot = stateSlotForRole(operation, 'lastClk');
    const qbarSlot = stateSlotForRole(operation, 'qbar');
    if (!qSlot || !lastClkSlot) throw new Error(`X-Bridges DFlipFlop '${operation.id}' requires q and lastClk state slots`);

    const dSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'd') ?? operation.inputSignalIds[0];
    const clkSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'clk') ?? operation.inputSignalIds[1];
    const rstSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'rst') ?? operation.inputSignalIds[2];

    const d = dSigId ? Boolean(signalValues(runtime, dSigId)[0]) : false;
    const clk = clkSigId ? Boolean(signalValues(runtime, clkSigId)[0]) : false;
    const rst = rstSigId ? Boolean(signalValues(runtime, rstSigId)[0]) : false;

    const prevQ = Number((runtime.stateSlots[qSlot.id] ?? qSlot.initialValues)[0] ?? 0);
    const prevLastClk = Boolean((runtime.stateSlots[lastClkSlot.id] ?? lastClkSlot.initialValues)[0] ?? false);

    const rising = !prevLastClk && clk;
    let nextQ = prevQ;
    if (rst) {
      nextQ = 0;
    } else if (rising) {
      nextQ = d ? 1 : 0;
    }
    const nextQbar = nextQ ? 0 : 1;
    const updates: Record<string, XBScalar[]> = {
      [qSlot.id]: [convertValue(nextQ, qSlot.numericType, faults, operation)],
      [lastClkSlot.id]: [convertValue(clk ? 1 : 0, lastClkSlot.numericType, faults, operation)],
    };
    if (qbarSlot) {
      updates[qbarSlot.id] = [convertValue(nextQbar, qbarSlot.numericType, faults, operation)];
    }
    return updates;
  }
  if (operation.type === 'JKFlipFlop') {
    const qSlot = stateSlotForRole(operation, 'q');
    const lastClkSlot = stateSlotForRole(operation, 'lastClk');
    const qbarSlot = stateSlotForRole(operation, 'qbar');
    if (!qSlot || !lastClkSlot) throw new Error(`X-Bridges JKFlipFlop '${operation.id}' requires q and lastClk state slots`);

    const jSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'j') ?? operation.inputSignalIds[0];
    const kSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'k') ?? operation.inputSignalIds[1];
    const clkSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'clk') ?? operation.inputSignalIds[2];
    const rstSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'rst') ?? operation.inputSignalIds[3];

    const j = jSigId ? Boolean(signalValues(runtime, jSigId)[0]) : false;
    const k = kSigId ? Boolean(signalValues(runtime, kSigId)[0]) : false;
    const clk = clkSigId ? Boolean(signalValues(runtime, clkSigId)[0]) : false;
    const rst = rstSigId ? Boolean(signalValues(runtime, rstSigId)[0]) : false;

    const prevQ = Number((runtime.stateSlots[qSlot.id] ?? qSlot.initialValues)[0] ?? 0);
    const prevLastClk = Boolean((runtime.stateSlots[lastClkSlot.id] ?? lastClkSlot.initialValues)[0] ?? false);

    const rising = !prevLastClk && clk;
    let nextQ = prevQ;
    if (rst) {
      nextQ = 0;
    } else if (rising) {
      if (j && k) nextQ = prevQ ? 0 : 1;
      else if (j) nextQ = 1;
      else if (k) nextQ = 0;
    }
    const nextQbar = nextQ ? 0 : 1;
    const updates: Record<string, XBScalar[]> = {
      [qSlot.id]: [convertValue(nextQ, qSlot.numericType, faults, operation)],
      [lastClkSlot.id]: [convertValue(clk ? 1 : 0, lastClkSlot.numericType, faults, operation)],
    };
    if (qbarSlot) {
      updates[qbarSlot.id] = [convertValue(nextQbar, qbarSlot.numericType, faults, operation)];
    }
    return updates;
  }
  if (operation.type === 'Register') {
    const valSlot = stateSlotForRole(operation, 'value');
    const lastClkSlot = stateSlotForRole(operation, 'lastClk');
    if (!valSlot || !lastClkSlot) throw new Error(`X-Bridges Register '${operation.id}' requires value and lastClk state slots`);

    const dataSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'in' || runtime.ir.signals[id]?.portId === 'data') ?? operation.inputSignalIds[0];
    const clkSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'clk') ?? operation.inputSignalIds[1];
    const enSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'en') ?? operation.inputSignalIds[2];
    const rstSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'rst') ?? operation.inputSignalIds[3];

    const data = dataSigId ? Number(signalValues(runtime, dataSigId)[0] ?? 0) : 0;
    const clk = clkSigId ? Boolean(signalValues(runtime, clkSigId)[0]) : false;
    const en = enSigId ? Boolean(signalValues(runtime, enSigId)[0]) : true;
    const rst = rstSigId ? Boolean(signalValues(runtime, rstSigId)[0]) : false;

    const prevVal = Number((runtime.stateSlots[valSlot.id] ?? valSlot.initialValues)[0] ?? 0);
    const prevLastClk = Boolean((runtime.stateSlots[lastClkSlot.id] ?? lastClkSlot.initialValues)[0] ?? false);

    const bitWidth = Number(operation.parameters.bitWidth ?? 8);
    const mask = bitWidth >= 32 ? 0xFFFFFFFF : ((1 << bitWidth) - 1);

    const dataNorm = Number.isFinite(data) ? data : 0;
    const rawData = (dataNorm | 0) >>> 0;

    const rising = !prevLastClk && clk;
    let nextVal = prevVal;
    if (rst) {
      nextVal = 0;
    } else if (rising && en) {
      nextVal = (rawData & mask) >>> 0;
    }
    return {
      [valSlot.id]: [convertValue(nextVal, valSlot.numericType, faults, operation)],
      [lastClkSlot.id]: [convertValue(clk ? 1 : 0, lastClkSlot.numericType, faults, operation)],
    };
  }
  if (operation.type === 'Counter') {
    const countSlot = stateSlotForRole(operation, 'count');
    const lastClkSlot = stateSlotForRole(operation, 'lastClk');
    if (!countSlot || !lastClkSlot) throw new Error(`X-Bridges Counter '${operation.id}' requires count and lastClk state slots`);

    const clkSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'clk') ?? operation.inputSignalIds[0];
    const enSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'en') ?? operation.inputSignalIds[1];
    const rstSigId = operation.inputSignalIds.find((id) => runtime.ir.signals[id]?.portId === 'rst') ?? operation.inputSignalIds[2];

    const clk = clkSigId ? Boolean(signalValues(runtime, clkSigId)[0]) : false;
    const en = enSigId ? Boolean(signalValues(runtime, enSigId)[0]) : true;
    const rst = rstSigId ? Boolean(signalValues(runtime, rstSigId)[0]) : false;

    const prevCount = Number((runtime.stateSlots[countSlot.id] ?? countSlot.initialValues)[0] ?? 0);
    const prevLastClk = Boolean((runtime.stateSlots[lastClkSlot.id] ?? lastClkSlot.initialValues)[0] ?? false);

    const maxValue = Number(operation.parameters.maxValue ?? operation.parameters.max ?? 255);
    const initialVal = Number(operation.parameters.initialValue ?? operation.parameters.initial ?? 0);
    const stepVal = Number(operation.parameters.step ?? operation.parameters.stepValue ?? 1);

    const rising = !prevLastClk && clk;
    let nextCount = prevCount;
    if (rst) {
      nextCount = initialVal;
    } else if (rising && en) {
      nextCount = prevCount + stepVal;
      if (nextCount > maxValue) nextCount = initialVal;
    }
    return {
      [countSlot.id]: [convertValue(nextCount, countSlot.numericType, faults, operation)],
      [lastClkSlot.id]: [convertValue(clk ? 1 : 0, lastClkSlot.numericType, faults, operation)],
    };
  }
  if (operation.inputSignalIds.length === 0 || operation.inputSignalIds[0] === undefined) return {};
  const input = signalValues(runtime, operation.inputSignalIds[0]);
  const A = arithOf(runtime, operation);
  const updates: Record<string, XBScalar[]> = {};
  for (const [slotIndex, slot] of (operation.state?.slots ?? []).entries()) {
    const previous = runtime.stateSlots[slot.id] ?? [...slot.initialValues];
    const values = broadcast(input, previous.length, operation.id);
    switch (operation.type) {
      case 'Counter':
      case 'Inport':
      case 'Outport':
      case 'Step':
      case 'Clock':
      case 'CLOCK':
      case 'SIX_STEP_COMMUTATION':
      case 'WaveformGen':
      case 'BAND_LIMITED_NOISE':
      case 'KALMAN_FILTER':
      case 'EXTENDED_KALMAN_FILTER':
      case 'LOW_PASS_FILTER':
      case 'HIGH_PASS_FILTER':
      case 'MOVING_AVERAGE':
        break;
      case 'DELAY':
      case 'UNIT_DELAY':
      case 'MEMORY':
        updates[slot.id] = values.map((value) =>
          convertValue(value, slot.numericType, faults, operation));
        break;
      case 'INTEGRATOR_DISCRETE': {
        const dt = Number(parameter(operation, ['sample_time', 'sampleTime', 'dt'], 1));
        const method = String(operation.parameters.method ?? 'forward_euler');
        const uPrevSlot = operation.state?.slots.find(s => s.role === 'u_prev');
        const uPrevValues = uPrevSlot ? (runtime.stateSlots[uPrevSlot.id] ?? uPrevSlot.initialValues) : values;

        if (slot.role === 'u_prev') {
          updates[slot.id] = values.map((val) => convertValue(val, slot.numericType, faults, operation));
        } else {
          updates[slot.id] = previous.map((value, index) => {
            const uCurr = Number(values[index] ?? 0);
            const uPrev = Number(uPrevValues[index] ?? 0);
            let delta = 0;
            if (method === 'backward_euler') {
              delta = A.mul(dt, uCurr);
            } else if (method === 'trapezoidal' || method === 'tustin') {
              delta = A.mul(A.round(0.5 * dt), A.add(uCurr, uPrev));
            } else {
              // forward_euler or default
              delta = uPrevSlot ? A.mul(dt, uPrev) : A.mul(dt, uCurr);
            }
            return convertValue(
              A.add(Number(value), delta),
              slot.numericType,
              faults, operation,
            );
          });
        }
        break;
      }
      case 'PID_CONTROLLER': {
        const reference = Number(signalValues(runtime, operation.inputSignalIds[0] ?? '')[0] ?? 0);
        const feedback = Number(signalValues(runtime, operation.inputSignalIds[1] ?? '')[0] ?? 0);
        const error = reference - feedback;
        const proportional = Number(parameter(operation, ['Kp', 'kp'], 1)) * error;
        const integral = Number(previous[0] ?? 0)
          + Number(parameter(operation, ['Ki', 'ki'], 0)) * error
          * Number(parameter(operation, ['sampleTime', 'dt'], 1));
        const lower = Number(parameter(operation, ['min', 'minimum'], -100));
        const upper = Number(parameter(operation, ['max', 'maximum'], 100));
        const output = Math.max(lower, Math.min(upper, proportional + integral));
        updates[slot.id] = Array.from({ length: previous.length }, () =>
          convertValue(slotIndex === 0 ? output : error, slot.numericType, faults, operation));
        break;
      }
      default:
        throw new Error(
          `X-Bridges stateful operation '${operation.id}' has unsupported `
          + `type '${operation.type}'`,
        );
    }
  }
  return updates;
};

/** Blocks whose region / side is a mode decided from their input at the major step. */
const XB_MODE_HELD_INPUT_TYPES: ReadonlySet<string> = new Set(['SWITCH', 'SATURATION', 'DEADZONE']);
/** Blocks whose output is a function of a mode decided at the major step: Relay (on / off). A Step follows the stage time (Simulink R2026b). */
const XB_MODE_HELD_TYPES: ReadonlySet<string> = new Set(['RELAY']);

/** True when statefulUpdate advances the block's own state in the discrete update (not the solver stages). */
const updatesDiscreteState = (runtime: XBRuntime, operation: XBSemanticOperation): boolean => {
  const solverStages = runtime.ir.solver.kind !== 'discrete';
  switch (operation.type) {
    case 'LOW_PASS_FILTER':
    case 'HIGH_PASS_FILTER':
      return !isContinuousFilter(operation);
    case 'PID_BASIC':
    case 'PID_CONTROLLER':
      return !(solverStages && isContinuousPid(operation));
    case 'STATE_SPACE':
      return !(solverStages && isContinuousStateSpace(operation));
    case 'MOVING_AVERAGE':
    case 'DISCRETE_TRANSFER_FUNCTION':
      return true;
    default:
      return false;
  }
};

const executeDirectOperations = (
  runtime: XBRuntime,
  faults: XBNumericFault[],
  forceEvaluation = false,
  minorStage = false,
): void => {
  for (const operationId of runtime.ir.executionOrder) {
    const operation = runtime.ir.operations[operationId];
    if (operation === undefined) {
      throw new Error(
        `X-Bridges execution order references missing operation '${operationId}'`,
      );
    }
    // Discontinuous blocks decide their mode at major steps and hold it during the solver stages (Simulink, XBV-164).
    if (minorStage && XB_MODE_HELD_TYPES.has(operation.type)) continue;
    if (
      operation.stateful &&
      !operation.directFeedthrough &&
      operation.type !== 'PID_BASIC' &&
      operation.type !== 'PID_CONTROLLER' &&
      operation.type !== 'LOW_PASS_FILTER' &&
      operation.type !== 'HIGH_PASS_FILTER' &&
      operation.type !== 'MOVING_AVERAGE' &&
      operation.type !== 'DISCRETE_TRANSFER_FUNCTION' &&
      operation.type !== 'STATE_SPACE'
    ) continue;
    if (runtime.operationFaults[operation.id]?.active) continue;
    if (!forceEvaluation && !scheduledThisSubstep(runtime, operation)) continue;
    // The forced passes of the solver stages run after the discrete state update: re-evaluating a discrete-state block now would
    // read the state of the NEXT sample (one update ahead of the C, which computes the output once per substep). Its output is held
    // during the minor stages (Simulink: a discrete block does not run at minor time steps).
    if (forceEvaluation && updatesDiscreteState(runtime, operation)) continue;
    // The Kalman update advances its state: it is never repeated by forced re-evaluations of the direct pass.
    if (forceEvaluation && operation.type === 'KALMAN_FILTER') continue;
    if ((operation.type === 'Inport' || operation.type === 'Outport')
      && (operation.inputSignalIds.length === 0
        || operation.outputSignalIds.length === 0)) {
      // Preserve legacy one-sided boundary models whose mapped signal is
      // already the block's only semantic port.
      continue;
    }
    if (
      operation.type === 'DATA_TYPE_CONVERSION'
      || operation.type === 'NUMERIC_REPRESENTATION'
    ) {
      executeConversionOperation(runtime, operation, faults);
      continue;
    }
    const faultStart = faults.length;
    const snapshot = snapshotOperation(runtime, operation);
    const outputs = evaluateDirectOperation(runtime, operation);
    operation.outputSignalIds.forEach((signalId, index) => {
      writeSignal(
        runtime,
        signalId,
        outputs[index] ?? outputs[0] ?? [0],
        faults,
        operation,
      );
    });
    const intrinsicFault = intrinsicOperationFault(runtime, operation);
    if (intrinsicFault !== null && faults[faultStart] === undefined) faults.push(intrinsicFault);
    const fault = intrinsicFault ?? faults[faultStart];
    if (fault !== undefined && shouldRecordFault(runtime, operation, fault)) {
      recordOperationFault(runtime, operation, fault, snapshot);
    }
  }
};

interface ContinuousSlot {
  readonly operation: XBSemanticOperation;
  readonly slotId: string;
  /** Signal that publishes the state (integrators); null for the state of a continuous filter. */
  readonly signalId: string | null;
  readonly numericType: XBNumericType;
  readonly base: readonly XBScalar[];
  /** Time constant of a continuous filter (dx/dt = (u - x)/tau); undefined for integrators. */
  readonly tau?: number;
  /** Continuous PID_CONTROLLER integrator / filter state, or the state vector of a continuous STATE_SPACE. */
  readonly rate?: 'pid_i' | 'pid_d' | 'state_space';
}

const continuousSlots = (runtime: XBRuntime): ContinuousSlot[] => {
  const slots: ContinuousSlot[] = [];
  for (const operationId of runtime.ir.executionOrder) {
    const operation = runtime.ir.operations[operationId];
    if (operation !== undefined && isContinuousFilter(operation)) {
      const slot = (operation.state?.slots ?? []).find((candidate) => candidate.role === 'prev_y')!;
      slots.push({
        operation,
        slotId: slot.id,
        signalId: null,
        numericType: slot.numericType,
        base: runtime.stateSlots[slot.id] ?? slot.initialValues,
        tau: filterTau(operation),
      });
      continue;
    }
    if (operation !== undefined && runtime.ir.solver.kind !== 'discrete' && isContinuousPid(operation)) {
      for (const role of ['i_state', 'd_state'] as const) {
        const slot = stateSlotForRole(operation, role);
        if (slot === undefined) continue;
        slots.push({
          operation, slotId: slot.id, signalId: null, numericType: slot.numericType,
          base: runtime.stateSlots[slot.id] ?? slot.initialValues,
          rate: role === 'i_state' ? 'pid_i' : 'pid_d',
        });
      }
      continue;
    }
    if (operation !== undefined && runtime.ir.solver.kind !== 'discrete' && isContinuousStateSpace(operation)) {
      const slot = stateSlotForRole(operation, 'x');
      if (slot !== undefined) {
        slots.push({
          operation, slotId: slot.id, signalId: null, numericType: slot.numericType,
          base: runtime.stateSlots[slot.id] ?? slot.initialValues,
          rate: 'state_space',
        });
      }
      continue;
    }
    if (
      operation?.type !== 'INTEGRATOR_CONTINUOUS'
      && operation?.type !== 'Integrator'
    ) continue;
    for (const slot of operation.state?.slots ?? []) {
      if (slot.signalId === null) {
        throw new Error(`X-Bridges continuous state '${slot.id}' must expose a signal`);
      }
      slots.push({
        operation,
        slotId: slot.id,
        signalId: slot.signalId,
        numericType: slot.numericType,
        base: runtime.stateSlots[slot.id] ?? slot.initialValues,
      });
    }
  }
  return slots;
};

const continuousDerivatives = (
  runtime: XBRuntime,
  slots: readonly ContinuousSlot[],
): XBScalar[][] => slots.map(({ operation, base, slotId, tau, rate }) => {
  if (rate === 'pid_i' || rate === 'pid_d') {
    const values = pidValues(runtime, operation);
    return [rate === 'pid_i' ? (values.iRate ?? 0) : (values.dRate ?? 0)];
  }
  if (rate === 'state_space') {
    // dx/dt = A x + B u with x the current (stage) state.
    const a = matrixParameter(operation, 'A', [[0]]);
    const b = matrixParameter(operation, 'B', [[1]]);
    const x = (runtime.stateSlots[slotId] ?? base).map(Number);
    const input = signalValues(runtime, operation.inputSignalIds[0] ?? '').map(Number);
    return x.map((_, row) =>
      x.reduce((sum, value, column) => sum + (a[row]?.[column] ?? 0) * value, 0)
      + input.reduce((sum, value, column) => sum + (b[row]?.[column] ?? 0) * value, 0));
  }
  const u = broadcast(signalValues(runtime, operation.inputSignalIds[0]), base.length, operation.id).map(Number);
  if (tau === undefined) return u;
  // Continuous filter: dx/dt = (u - x)/tau with x the current (stage) state.
  const x = runtime.stateSlots[slotId] ?? base;
  return u.map((value, index) => (value - Number(x[index])) / tau);
});

const writeContinuousStage = (
  runtime: XBRuntime,
  slots: readonly ContinuousSlot[],
  derivatives: readonly (readonly XBScalar[])[],
  scale: number,
  faults: XBNumericFault[],
  snapshots: ReadonlyMap<string, XBSnapshot>,
): void => {
  slots.forEach((slot, index) => {
    if (runtime.operationFaults[slot.operation.id]?.active) return;
    const values = slot.base.map((value, valueIndex) =>
      Number(value) + scale * Number(derivatives[index][valueIndex]));
    if (slot.signalId === null) {
      // C: the stage writes the state field in its own type, `state = (float)(base + scale * k)`; the stage derivative reads that rounded state.
      if (slot.tau !== undefined) {
        runtime.stateSlots[slot.slotId] = values.map((value) => convertValue(value, slot.numericType, faults, slot.operation));
        return;
      }
      // Minor stage of a continuous filter: the stage state is read by the output pass and the derivative.
      runtime.stateSlots[slot.slotId] = values;
      return;
    }
    const faultStart = faults.length;
    writeSignal(runtime, slot.signalId, values, faults, slot.operation);
    const fault = faults[faultStart];
    if (fault !== undefined) recordOperationFault(
      runtime, slot.operation, fault, snapshots.get(slot.operation.id),
    );
  });
};

const updateContinuousState = (
  runtime: XBRuntime,
  faults: XBNumericFault[],
): void => {
  // The Discrete solver performs no continuous integration (validator rejects continuous states).
  if (runtime.ir.solver.kind === 'discrete') return;
  const slots = continuousSlots(runtime);
  if (slots.length === 0) return;
  const snapshots = new Map<string, XBSnapshot>();
  for (const slot of slots) {
    if (!snapshots.has(slot.operation.id)) {
      snapshots.set(slot.operation.id, snapshotOperation(runtime, slot.operation));
    }
  }
  const step = runtime.ir.solver.stepSeconds;
  const k1 = continuousDerivatives(runtime, slots);
  // States advanced to t_(k+1) by continuous filters; committed after the outputs at t_k are republished.
  const pendingFilter = new Map<string, XBScalar[]>();
  if (runtime.ir.solver.kind === 'euler') {
    writeContinuousStage(runtime, slots.filter((slot) => slot.signalId !== null), k1.filter((_, i) => slots[i].signalId !== null), step, faults, snapshots);
    slots.forEach((slot, index) => {
      if (slot.signalId !== null || runtime.operationFaults[slot.operation.id]?.active) return;
      const faultStart = faults.length;
      pendingFilter.set(slot.slotId, slot.base.map((value, valueIndex) => convertValue(
        Number(value) + step * Number(k1[index][valueIndex]), slot.numericType, faults, slot.operation,
      )));
      const fault = faults[faultStart];
      if (fault !== undefined) recordOperationFault(runtime, slot.operation, fault, snapshots.get(slot.operation.id));
    });
  } else {
    // Minor stages see the stage time (t + h/2, t + h/2, t + h) like the canvas solver; t_k is restored afterwards.
    const tK = runtime.simTime ?? 0;
    // Mode-held blocks keep the mode decided at the major step during the minor stages (Simulink; canvas heldMode).
    const heldInputs = new Map<string, readonly (readonly XBScalar[])[]>();
    for (const operationId of runtime.ir.executionOrder) {
      const operation = runtime.ir.operations[operationId];
      if (operation !== undefined && XB_MODE_HELD_INPUT_TYPES.has(operation.type)) {
        heldInputs.set(operation.id, operation.inputSignalIds.map((id) => [...signalValues(runtime, id)]));
      }
    }
    runtime.heldInputs = heldInputs;
    writeContinuousStage(runtime, slots, k1, step / 2, faults, snapshots);
    runtime.simTime = tK + step / 2;
    executeDirectOperations(runtime, faults, true, true);
    const k2 = continuousDerivatives(runtime, slots);
    writeContinuousStage(runtime, slots, k2, step / 2, faults, snapshots);
    executeDirectOperations(runtime, faults, true, true);
    const k3 = continuousDerivatives(runtime, slots);
    writeContinuousStage(runtime, slots, k3, step, faults, snapshots);
    runtime.simTime = tK + step;
    executeDirectOperations(runtime, faults, true, true);
    const k4 = continuousDerivatives(runtime, slots);
    runtime.heldInputs = undefined;
    runtime.simTime = tK;
    slots.forEach((slot, index) => {
      if (runtime.operationFaults[slot.operation.id]?.active) return;
      const faultStart = faults.length;
      const advanced = slot.base.map((value, valueIndex) =>
        convertValue(
          Number(value) + step * (
            Number(k1[index][valueIndex])
            + 2 * Number(k2[index][valueIndex])
            + 2 * Number(k3[index][valueIndex])
            + Number(k4[index][valueIndex])
          ) / 6,
          slot.numericType,
          faults, slot.operation,
        ));
      if (slot.signalId === null) {
        pendingFilter.set(slot.slotId, advanced);
        runtime.stateSlots[slot.slotId] = [...slot.base];
      } else {
        runtime.stateSlots[slot.slotId] = advanced;
      }
      const fault = faults[faultStart];
      if (fault !== undefined) recordOperationFault(
        runtime, slot.operation, fault, snapshots.get(slot.operation.id),
      );
    });
  }
  if (runtime.ir.solver.kind === 'euler') {
    slots.forEach((slot) => {
      if (slot.signalId === null) return;
      if (runtime.operationFaults[slot.operation.id]?.active) return;
      const faultStart = faults.length;
      runtime.stateSlots[slot.slotId] = signalValues(runtime, slot.signalId)
        .map((value) => convertValue(value, slot.numericType, faults, slot.operation));
      const fault = faults[faultStart];
      if (fault !== undefined) recordOperationFault(
        runtime, slot.operation, fault, snapshots.get(slot.operation.id),
      );
    });
  }
  for (const slot of slots) {
    if (slot.signalId === null) continue;
    if (runtime.operationFaults[slot.operation.id]?.active) continue;
    // Output-then-update (D9): the tick publishes the state at t_k; the state advanced to t_(k+1) is read next tick.
    writeSignal(runtime, slot.signalId, slot.base, faults, slot.operation);
  }
  executeDirectOperations(runtime, faults, true);
  // A continuous PID_CONTROLLER in reset clears its integrator and filter states at the major step (canvas projectsState).
  for (const slot of slots) {
    if ((slot.rate === 'pid_i' || slot.rate === 'pid_d') && pidValues(runtime, slot.operation).reset === true) {
      pendingFilter.set(slot.slotId, [0]);
    }
  }
  for (const [slotId, values] of pendingFilter) runtime.stateSlots[slotId] = values;
};

const executeSolverSubstep = (
  runtime: XBRuntime,
  faults: XBNumericFault[],
): void => {
  const statefulOperations: XBSemanticOperation[] = [];
  for (const operationId of runtime.ir.executionOrder) {
    const operation = runtime.ir.operations[operationId];
    if (operation === undefined) throw new Error(
      `X-Bridges execution order references missing operation '${operationId}'`,
    );
    if (!operation.stateful) continue;

    if (runtime.operationFaults[operation.id]?.active) {
      statefulOperations.push(operation);
      continue;
    }
    // KALMAN_FILTER is feed-through: it runs once per scheduled substep in the direct pass, when its inputs are known.
    if (operation.type === 'KALMAN_FILTER' && operation.directFeedthrough) {
      statefulOperations.push(operation);
      continue;
    }
    const outputSnapshot = snapshotOperation(runtime, operation);
    const faultStart = faults.length;
    if (scheduledThisSubstep(runtime, operation)
      || operation.type === 'INTEGRATOR_CONTINUOUS'
      || operation.type === 'Integrator') {
      writeStateOutputs(runtime, operation, faults);
      const fault = faults[faultStart];
      if (fault !== undefined && shouldRecordFault(runtime, operation, fault)) {
        recordOperationFault(runtime, operation, fault, outputSnapshot);
      }
    }
    statefulOperations.push(operation);
  }
  executeDirectOperations(runtime, faults);
  const pendingState: Record<string, XBScalar[]> = {};
  for (const operation of statefulOperations) {
    if (!scheduledThisSubstep(runtime, operation)) continue;
    if (
      operation.type === 'INTEGRATOR_CONTINUOUS'
      || operation.type === 'Integrator'
    ) continue;
    if (runtime.operationFaults[operation.id]?.active) continue;
    const snapshot = snapshotOperation(runtime, operation);
    const faultStart = faults.length;
    const updates = statefulUpdate(runtime, operation, faults);
    const fault = faults[faultStart];
    if (fault !== undefined && shouldRecordFault(runtime, operation, fault)) {
      recordOperationFault(runtime, operation, fault, snapshot);
      continue;
    }
    Object.assign(pendingState, updates);
  }
  for (const [slotId, values] of Object.entries(pendingState)) {
    runtime.stateSlots[slotId] = values;
  }
  updateContinuousState(runtime, faults);
  for (const operation of runtime.ir.executionOrder
    .map((operationId) => runtime.ir.operations[operationId])) {
    if (operation !== undefined) advanceSchedule(runtime, operation);
  }
  runtime.simTime = (runtime.simTime ?? 0) + runtime.ir.solver.stepSeconds;
};

export const stepXBState = (
  runtime: XBRuntime,
  data: Record<string, number | boolean>,
): XBNumericFault[] => {
  const faults: XBNumericFault[] = [];
  runtime.numericFaults = [];
  for (const operationId of runtime.ir.executionOrder) {
    runtime.operationFaults[operationId] = { active: false, fault: null };
    const operation = runtime.ir.operations[operationId];
    const errorSignalId = operation === undefined
      ? null
      : operationFaultContract(runtime, operation).errorSignalId;
    if (errorSignalId !== null) {
      const errorSignal = runtime.ir.signals[errorSignalId];
      if (errorSignal !== undefined) {
        runtime.signals[errorSignalId] = Array.from(
          { length: errorSignal.elementCount },
          () => false,
        );
        runtime.storedIntegers[errorSignalId] = Array.from(
          { length: errorSignal.elementCount },
          () => 0,
        );
      }
    }
  }
  for (const mapping of runtime.ir.mappings) {
    if (mapping.direction !== 'in') continue;
    const varId = mapping.variableId ?? mapping.sourceVariableId ?? mapping.variable?.id;
    const possibleKeys = [
      varId,
      mapping.variable?.modelName,
      mapping.variable?.cIdentifier,
      mapping.variableId,
      mapping.sourceVariableId,
    ].filter((k): k is string => typeof k === 'string' && k.length > 0);

    let val = 0;
    const foundKey = possibleKeys.find((k) => Object.prototype.hasOwnProperty.call(data, k));
    if (foundKey !== undefined) {
      const raw = data[foundKey];
      val = typeof raw === 'boolean' ? (raw ? 1 : 0) : (typeof raw === 'number' ? raw : 0);
    }
    writeSignal(
      runtime,
      mapping.signalId,
      [val],
      faults,
    );
  }

  for (let substep = 0; substep < runtime.ir.solver.substepsPerTick; substep++) {
    executeSolverSubstep(runtime, faults);
  }

  for (const mapping of runtime.ir.mappings) {
    if (mapping.direction !== 'out') continue;
    const varId = mapping.variableId ?? mapping.sourceVariableId ?? mapping.variable?.id;
    const values = signalValues(runtime, mapping.signalId);
    if (values.length !== 1) {
      throw new Error(
        `X-Bridges state-machine output mapping '${varId}' `
        + 'must be scalar',
      );
    }
    data[varId] = convertValue(
      values[0],
      mapping.numericType,
      faults,
    );
  }
  return faults;
};
