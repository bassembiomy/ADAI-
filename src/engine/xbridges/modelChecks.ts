// src/engine/xbridges/modelChecks.ts
// Compile-time model and parameter checks (Simulink-equivalent diagnostics).
// Pure functions: they take the flattened blocks / connections and the solver options (or null) and return diagnostics.
// Catalog: docs/superpowers/plans/2026-11-08-xbridges-simulink-diagnostics.md
import type { ModelDiagnostic, SolverOptions, XBlock } from './types';
import { parseMatrixEditorValue } from '../../utils/stateMachine/stateSpaceValidation';
import { evaluateParameter, type ParameterKind } from './parameterEvaluation';
import { XB_PARAMETER_SCHEMA } from './parameterSchema';

export interface FlatConnection {
  sourceBlock: string;
  sourcePort: string;
  targetBlock: string;
  targetPort: string;
}

/** Fixed-step solvers: every discrete sample time must be an integer multiple of the step size. */
const FIXED_STEP_SOLVERS = new Set(['euler', 'ode1', 'ode2', 'ode3', 'ode4', 'rk4', 'ode5', 'ode14x', 'fixedStep', 'discrete']);

/** Blocks that only make sense in discrete time (a continuous sample time of 0 is an error). */
const DISCRETE_ONLY_TYPES = new Set([
  'DISCRETE_TRANSFER_FUNCTION', 'INTEGRATOR_DISCRETE', 'UNIT_DELAY', 'DISCRETE_IMPULSE',
]);

const nameOf = (b: XBlock): string => b.label || b.type;
const fmt = (v: unknown): string => (typeof v === 'number' ? String(v) : JSON.stringify(v));

/**
 * Sample time of a block: `sampleTime`, or `sample_time` (alias used by the discrete integrator).
 * Returns null when the block does not specify one (or says "inherited"); NaN/Infinity are returned as is
 * so that INVALID_SAMPLE_TIME can report them.
 */
export function getBlockSampleTime(b: XBlock): number | null {
  const p = b.params || {};
  const raw = p.sampleTime !== undefined && p.sampleTime !== null ? p.sampleTime : p.sample_time;
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (s === '' || Number.isNaN(Number(s))) return null; // 'inherited', 'auto', ...
    return Number(s);
  }
  if (typeof raw === 'number') return raw;
  return null;
}

/** True when the block is a discrete (periodic) sample-time block. */
export const isPeriodicSampleTime = (ts: number | null): ts is number => ts !== null && Number.isFinite(ts) && ts > 0;

const asNumberArray = (raw: unknown): number[] | null => {
  if (!Array.isArray(raw)) return null;
  return raw.map((v) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : (v as number)));
};

const asMatrix = (raw: unknown): unknown[][] | null => {
  const v = parseMatrixEditorValue(raw);
  if (!Array.isArray(v) || v.length === 0) return null;
  return (Array.isArray(v[0]) ? v : [v]) as unknown[][];
};

const matrixDims = (m: unknown[][] | null): { rows: number; cols: number } | null => {
  if (!m || m.length === 0) return null;
  const cols = Array.isArray(m[0]) ? m[0].length : -1;
  if (cols <= 0) return null;
  return m.every((r) => Array.isArray(r) && r.length === cols) ? { rows: m.length, cols } : null;
};

const isNonFiniteNumber = (v: unknown): boolean => typeof v === 'number' && !Number.isFinite(v);

/** Schema entry (parameter name -> kind) of a block type; the type is matched case-insensitively like the engine does. */
export function parameterKindsOf(type: string): Record<string, ParameterKind> {
  const schema = XB_PARAMETER_SCHEMA as Record<string, Record<string, ParameterKind>>;
  if (schema[type]) return schema[type];
  const key = Object.keys(schema).find((k) => k.toLowerCase() === String(type).toLowerCase());
  return key ? schema[key] : {};
}

export interface ParameterProblem { param: string; raw: unknown; code: string; reason: string }
export interface BlockParameterEvaluation {
  /** Evaluated values of the parameters entered as text that evaluate to something different (numbers, arrays, booleans). */
  resolved: Record<string, unknown>;
  problems: ParameterProblem[];
}

/** Evaluates every schema parameter of a block that is set (Simulink: the block dialog's "Invalid setting" checks). */
export function evaluateBlockParameters(b: XBlock): BlockParameterEvaluation {
  const resolved: Record<string, unknown> = {};
  const problems: ParameterProblem[] = [];
  const params = b.params || {};
  for (const [param, kind] of Object.entries(parameterKindsOf(b.type))) {
    if (!(param in params) || params[param] === undefined) continue;
    const raw = params[param];
    const r = evaluateParameter(raw, kind);
    if (!r.ok) { problems.push({ param, raw, code: r.code, reason: r.reason }); continue; }
    // Only text needs resolving; numbers and arrays already stored as values keep their stored form.
    if (typeof raw === 'string' && kind.kind !== 'option' && JSON.stringify(r.value) !== JSON.stringify(raw)) resolved[param] = r.value;
  }
  return { resolved, problems };
}

export const describeParameterProblem = (b: XBlock, p: ParameterProblem): string =>
  `Invalid setting in block '${nameOf(b)}': parameter '${p.param}' = ${fmt(p.raw)} - ${p.reason}`;

/** Smallest and largest value of the integer types. */
export const INTEGER_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  int8: [-128, 127], uint8: [0, 255], int16: [-32768, 32767], uint16: [0, 65535],
  int32: [-2147483648, 2147483647], uint32: [0, 4294967295],
};

/**
 * Input ports that are optional: control inputs (Enable / Reset / learning rate ...) have defaults and the DOE link
 * ('doe', 'model') is optional, so an unconnected one is not reported. These ports used to be recognised by the port
 * types 'control' and 'object', which are not signal types (XSignalType, XBV-014); the exemption is kept per block type.
 */
const OPTIONAL_INPUT_PORTS: Readonly<Record<string, readonly string[]>> = {
  AC_MOTOR_PID_CONTROL: ['w_ref'],
  AIR_FRYER_LEARNING_MODEL: ['power', 'fan_speed', 'measured_temp', 'lr'],
  CURRENT_CONTROLLER_DQ: ['id_ref', 'iq_ref'],
  FIELD_ORIENTED_CONTROL: ['id_ref', 'iq_ref'],
  FIELD_WEAKENING: ['id_base'],
  FUZZY_PID_CONTROLLER: ['enable', 'reset'],
  IM_FOC_CONTROL: ['w_ref'],
  IM_SCALAR_CONTROL: ['w_ref'],
  LAPLACE_TRANSFORM: ['doe'],
  LMS_ADAPTIVE_FILTER: ['x', 'd', 'lr'],
  MTPA_CONTROLLER: ['te_ref'],
  MTPA_FW_MANAGER: ['te_ref'],
  NEURAL_NEURON_LEARNING: ['x1', 'x2', 'target', 'lr'],
  PID_BASIC: ['enable', 'reset'],
  PID_CONTROLLER: ['enable', 'reset'],
  PWM_GENERATOR: ['duty'],
  RL_Q_LEARNING_CONTROLLER: ['error', 'reward'],
  ROBOT_VACUUM_3D_SCENE_VIEW: ['x', 'y', 'theta', 'battery', 'dust'],
  ROBOT_VACUUM_BATTERY: ['I_L', 'I_R'],
  ROBOT_VACUUM_BOUSTROPHEDON_SWEEP: ['room_id'],
  ROBOT_VACUUM_COMM: ['enc_L_in', 'enc_R_in', 'omega_L_in', 'omega_R_in', 'battery_in', 'x_odom_in', 'y_odom_in', 'theta_odom_in', 'v_ref_in', 'w_ref_in', 'nav_state_in'],
  ROBOT_VACUUM_CONTINUOUS_ENERGY: ['battery'],
  ROBOT_VACUUM_COVERAGE: ['x_est', 'y_est'],
  ROBOT_VACUUM_DIGITAL_TWIN: ['target_x', 'target_y', 'mode_select'],
  ROBOT_VACUUM_DOOR_CROSSING: ['target_room'],
  ROBOT_VACUUM_DYNAMICS: ['omega_L', 'omega_R'],
  ROBOT_VACUUM_ENCODER: ['omega_L', 'omega_R'],
  ROBOT_VACUUM_ENVIRONMENT: ['x', 'y', 'theta', 'x_est', 'y_est', 'theta_est', 'target_x_in', 'target_y_in', 'nav_state', 'battery_level', 'confidence'],
  ROBOT_VACUUM_FUSION: ['x_odom', 'y_odom', 'theta_odom', 'x_true', 'y_true', 'theta_true', 'yaw_rate_imu'],
  ROBOT_VACUUM_GLOBAL_PLANNER: ['x_est', 'y_est', 'goal_x', 'goal_y'],
  ROBOT_VACUUM_KINEMATICS: ['v_ref', 'w_ref'],
  ROBOT_VACUUM_LIDAR: ['x', 'y', 'theta'],
  ROBOT_VACUUM_LOCALIZATION: ['x_odom', 'y_odom', 'theta_odom', 'x_true', 'y_true', 'theta_true'],
  ROBOT_VACUUM_MAPPING: ['x_est', 'y_est', 'theta_est'],
  ROBOT_VACUUM_MOTION_CONTROLLER: ['x_est', 'y_est', 'theta_est', 'target_x', 'target_y'],
  ROBOT_VACUUM_MOTOR: ['pwm_duty', 'v_bat'],
  ROBOT_VACUUM_MOTOR_COMMAND: ['v_cmd', 'w_cmd', 'omega_L', 'omega_R'],
  ROBOT_VACUUM_NAV: ['x_est', 'y_est', 'theta_est', 'target_x_in', 'target_y_in', 'mode_select', 'battery_level', 'is_docked'],
  ROBOT_VACUUM_OBSTACLE_AVOIDANCE: ['target_x', 'target_y'],
  ROBOT_VACUUM_ODOMETRY: ['enc_L', 'enc_R'],
  ROBOT_VACUUM_SLAM: ['x_est', 'y_est', 'theta_est', 'x_true', 'y_true', 'theta_true'],
  ROBOT_VACUUM_TOPOLOGY_RETURN: ['current_room', 'dock_room'],
  ROBOT_VACUUM_VISUALIZATION: ['x', 'y', 'theta', 'x_est', 'y_est', 'theta_est', 'target_x', 'target_y', 'nav_state', 'battery_level', 'confidence'],
  ROBOT_VACUUM_WHEEL_CONTROL: ['omegaL_ref', 'omegaR_ref', 'omega_L', 'omega_R'],
  SPEED_CONTROLLER: ['speed_ref'],
  SWITCH: ['ctrl'],
  SWITCHING_TIME_CALCULATOR: ['vref', 'vdc', 'ts'],
  THREE_PHASE_PWM: ['va_ref', 'vb_ref', 'vc_ref'],
  VF_SLIP_COMP: ['w_ref'],
  VOLTAGE_REFERENCE_GENERATOR: ['f'],
  ZERO_SEQUENCE_INJECTION: ['va', 'vb', 'vc'],
};

/** Blocks with the extra output `x`, their states. Simulink's blocks have no such port, so it may stay open. */
const STATE_OUTPUT_TYPES = new Set(['STATE_SPACE', 'TRANSFER_FUNCTION', 'ZERO_POLE_GAIN', 'LAPLACE_TRANSFORM', 'DISCRETE_TRANSFER_FUNCTION']);

/** A. Connectivity */
export function checkConnectivity(blocks: XBlock[], conns: FlatConnection[]): ModelDiagnostic[] {
  const out: ModelDiagnostic[] = [];
  const driven = new Set(conns.map((c) => `${c.targetBlock}.${c.targetPort}`));
  const used = new Set(conns.map((c) => `${c.sourceBlock}.${c.sourcePort}`));
  for (const b of blocks) {
    for (const p of b.inputs || []) {
      // Control ports (Enable/Reset) have defaults; the DOE link ports are optional.
      if (OPTIONAL_INPUT_PORTS[b.type]?.includes(p.id)) continue;
      if (!driven.has(`${b.id}.${p.id}`)) {
        out.push({
          severity: 'warning', code: 'UNCONNECTED_INPUT_PORT', blockIds: [b.id],
          message: `Input port '${p.name}' of block '${nameOf(b)}' is not connected; its default value ${fmt(p.value)} is used.`,
        });
      }
    }
    for (const p of b.outputs || []) {
      if ((p.type as string) === 'measurement' || (p.id === 'x' && STATE_OUTPUT_TYPES.has(b.type))) continue;
      if (!used.has(`${b.id}.${p.id}`)) {
        out.push({
          severity: 'warning', code: 'UNCONNECTED_OUTPUT_PORT', blockIds: [b.id],
          message: `Output port '${p.name}' of block '${nameOf(b)}' is not connected.`,
        });
      }
    }
  }
  return out;
}

/** B. Sample time and solver */
export function checkSampleTimes(blocks: XBlock[], conns: FlatConnection[], options: SolverOptions | null): ModelDiagnostic[] {
  const out: ModelDiagnostic[] = [];
  const ts = new Map<string, number | null>();
  const fixedStepSolver = !!options && FIXED_STEP_SOLVERS.has(options.solver as string);
  const h = options ? (Number.isFinite(options.fixedStep) && (options.fixedStep as number) > 0 ? (options.fixedStep as number) : 0.01) : 0;

  for (const b of blocks) {
    const t = getBlockSampleTime(b);
    ts.set(b.id, t);

    if (t !== null) {
      if (!(t === -1 || t === 0 || (Number.isFinite(t) && t > 0))) {
        out.push({
          severity: 'error', code: 'INVALID_SAMPLE_TIME', blockIds: [b.id],
          message: `Block '${nameOf(b)}' has invalid sample time ${fmt(t)}; use -1 (inherited), 0 (continuous) or a finite value > 0.`,
        });
        continue;
      }
      const discreteOnly = DISCRETE_ONLY_TYPES.has(b.type) || (b.type === 'STATE_SPACE' && b.params?.representation === 'discrete');
      if (discreteOnly && t === 0) {
        out.push({
          severity: 'error', code: 'DISCRETE_BLOCK_CONTINUOUS_SAMPLE_TIME', blockIds: [b.id],
          message: `Discrete block '${nameOf(b)}' cannot have a continuous sample time (0); set a sample time > 0.`,
        });
        continue;
      }
      if (fixedStepSolver && t > 0) {
        const r = t / h;
        const n = Math.round(r);
        if (n < 1 || Math.abs(r - n) > 1e-9 * Math.max(1, Math.abs(r))) {
          out.push({
            severity: 'error', code: 'SAMPLE_TIME_NOT_MULTIPLE_OF_FIXED_STEP', blockIds: [b.id],
            message: `Sample time ${fmt(t)} of block '${nameOf(b)}' is not an integer multiple of the fixed step size ${fmt(h)}.`,
          });
        }
      }
    }

    if (options && (options.solver as string) === 'discrete' && b.evaluateDerivatives) {
      out.push({
        severity: 'error', code: 'CONTINUOUS_STATES_WITH_DISCRETE_SOLVER', blockIds: [b.id],
        message: `Block '${nameOf(b)}' has continuous states, which the discrete solver cannot integrate; choose a continuous solver.`,
      });
    }
  }

  const byId = new Map(blocks.map((b) => [b.id, b]));
  const seen = new Set<string>();
  for (const c of conns) {
    const t1 = ts.get(c.sourceBlock);
    const t2 = ts.get(c.targetBlock);
    if (!isPeriodicSampleTime(t1 ?? null) || !isPeriodicSampleTime(t2 ?? null)) continue;
    if (Math.abs((t1 as number) - (t2 as number)) <= 1e-9 * Math.max(t1 as number, t2 as number)) continue;
    const key = `${c.sourceBlock}->${c.targetBlock}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      severity: 'warning', code: 'RATE_TRANSITION_REQUIRED', blockIds: [c.sourceBlock, c.targetBlock],
      message: `Block '${nameOf(byId.get(c.sourceBlock)!)}' (Ts=${fmt(t1)}) feeds block '${nameOf(byId.get(c.targetBlock)!)}' (Ts=${fmt(t2)}) directly. X-Bridges has no Rate Transition block: insert a Unit Delay (Delay, N = 1) whose sample time is the slower of the two, or give both blocks the same sample time.`,
    });
  }
  return out;
}

/** C. Parameter constraints */
export function checkParameters(blocks: XBlock[]): ModelDiagnostic[] {
  const out: ModelDiagnostic[] = [];
  const err = (b: XBlock, code: string, message: string) =>
    out.push({ severity: 'error', code, message, blockIds: [b.id] });

  const checkCoefficients = (b: XBlock, label: string, arr: number[] | null): boolean => {
    if (arr === null) return true;
    if (arr.length === 0) {
      err(b, 'PARAMETER_NOT_FINITE', `Block '${nameOf(b)}': ${label} is empty.`);
      return false;
    }
    const badIdx = arr.findIndex((v) => typeof v !== 'number' || !Number.isFinite(v));
    if (badIdx >= 0) {
      err(b, 'PARAMETER_NOT_FINITE', `Block '${nameOf(b)}': ${label} contains a non-finite value (${fmt(arr[badIdx])}).`);
      return false;
    }
    return true;
  };

  for (const b of blocks) {
    const p = b.params || {};
    for (const problem of evaluateBlockParameters(b).problems) {
      out.push({ severity: 'error', code: problem.code, message: describeParameterProblem(b, problem), blockIds: [b.id] });
    }
    switch (b.type) {
      case 'Sum': {
        const signs = typeof p.signs === 'string' ? p.signs : null;
        if (signs !== null) {
          const count = [...signs].filter((c) => c === '+' || c === '-').length;
          const n = p.numInputs === undefined ? null : Number(p.numInputs);
          if (/[^+\-|]/.test(signs)) {
            err(b, 'SUM_SIGNS_INVALID', `Block '${nameOf(b)}': the list of signs '${signs}' may only contain +, - and |.`);
          } else if (n !== null && Number.isFinite(n) && count !== n) {
            err(b, 'SUM_SIGNS_INVALID', `Block '${nameOf(b)}': the list of signs '${signs}' has ${count} signs but the block has ${n} inputs.`);
          }
        }
        break;
      }
      case 'Constant': {
        const outType = typeof p.output_type === 'string' ? p.output_type : 'auto';
        const range = INTEGER_RANGES[outType];
        const ev = evaluateParameter(p.value, { kind: 'numeric' });
        if (range && ev.ok && typeof ev.value !== 'string' && typeof ev.value !== 'boolean') {
          for (const x of ([ev.value] as unknown[]).flat(2) as number[]) {
            if (!Number.isInteger(x)) {
              // Simulink reports parameter precision loss as a warning by default (out-of-range overflow below stays an error).
              out.push({ severity: 'warning', code: 'CONSTANT_VALUE_NOT_REPRESENTABLE', message: `Block '${nameOf(b)}': value ${x} is not an integer and cannot be represented as ${outType} without loss of precision.`, blockIds: [b.id] });
            } else if (x < range[0] || x > range[1]) {
              err(b, 'CONSTANT_VALUE_OUT_OF_RANGE', `Block '${nameOf(b)}': value ${x} is outside the ${outType} range [${range[0]}, ${range[1]}].`);
            }
          }
        }
        break;
      }
      case 'TRANSFER_FUNCTION':
      case 'DISCRETE_TRANSFER_FUNCTION':
      case 'ZERO_POLE_GAIN': {
        const zpk = b.type === 'ZERO_POLE_GAIN' && Array.isArray(p.zeros) && Array.isArray(p.poles);
        if (zpk) {
          const zeros = asNumberArray(p.zeros)!;
          const poles = asNumberArray(p.poles)!;
          const okZ = checkCoefficients(b, 'zeros', zeros.length === 0 ? null : zeros);
          const okP = checkCoefficients(b, 'poles', poles.length === 0 ? null : poles);
          if (p.gain !== undefined && typeof p.gain === 'number' && !Number.isFinite(p.gain)) {
            err(b, 'PARAMETER_NOT_FINITE', `Block '${nameOf(b)}': gain is ${fmt(p.gain)}.`);
          }
          if (okZ && okP && zeros.length > poles.length) {
            err(b, 'TF_IMPROPER', `Zero-pole-gain block '${nameOf(b)}' has ${zeros.length} zeros but ${poles.length} poles; it must be causal (#zeros <= #poles).`);
          }
          break;
        }
        const num = asNumberArray(p.numerator);
        const den = asNumberArray(p.denominator);
        const okNum = checkCoefficients(b, 'numerator', num);
        const okDen = checkCoefficients(b, 'denominator', den);
        const leadingZero = okDen && den !== null && den[0] === 0;
        // Simulink runs a continuous transfer function: the leading zeros only lower the order of the denominator.
        const lowered = leadingZero && b.type === 'TRANSFER_FUNCTION' && den.some((value) => value !== 0);
        if (leadingZero && !lowered) {
          err(b, 'TF_DENOMINATOR_LEADING_ZERO', `Block '${nameOf(b)}': the leading denominator coefficient is 0; it must be non-zero.`);
        } else if (okNum && okDen && num && den) {
          const order = (values: number[]): number => (lowered ? values.length - 1 - Math.max(0, values.findIndex((value) => value !== 0)) : values.length - 1);
          if (order(num) > order(den)) {
            err(b, 'TF_IMPROPER', `Transfer function '${nameOf(b)}' is improper: numerator order ${order(num)} exceeds denominator order ${order(den)}.`);
          } else if (lowered) {
            out.push({ severity: 'warning', code: 'TF_DENOMINATOR_REDUCED', blockIds: [b.id],
              message: `Block '${nameOf(b)}': the leading denominator coefficient is 0; the zeros in front are ignored, so the order is ${order(den)}.` });
          }
        }
        break;
      }
      case 'GAIN': {
        const g = p.gain;
        const vals: unknown[] = Array.isArray(g) ? (g as unknown[]).flat(Infinity) : [g];
        const bad = vals.find(isNonFiniteNumber);
        if (bad !== undefined) err(b, 'PARAMETER_NOT_FINITE', `Block '${nameOf(b)}': gain is ${fmt(bad)}; it must be finite.`);
        break;
      }
      case 'SATURATION':
      case 'DEADZONE': {
        const lo = Number(p.lowerLimit);
        const hi = Number(p.upperLimit);
        if (Number.isNaN(lo) || Number.isNaN(hi)) {
          err(b, 'PARAMETER_NOT_FINITE', `Block '${nameOf(b)}': a limit is NaN.`);
        } else if (lo > hi) {
          err(b, 'LIMITS_INVALID', `Block '${nameOf(b)}': lower limit ${fmt(lo)} is greater than upper limit ${fmt(hi)}.`);
        }
        break;
      }
      case 'RATE_LIMITER': {
        // Scalar or vector slew rates; a vector pairs rising and falling element by element (a scalar applies to all).
        const flat = (v: unknown): number[] => (Array.isArray(v) ? (v as unknown[]).flat(Infinity).map(Number) : [Number(v)]);
        const rises = flat(p.risingSlewRate);
        const falls = flat(p.fallingSlewRate);
        if (rises.some(Number.isNaN) || falls.some(Number.isNaN)) {
          err(b, 'PARAMETER_NOT_FINITE', `Block '${nameOf(b)}': a slew rate is NaN.`);
        } else {
          const n = Math.max(rises.length, falls.length);
          for (let k = 0; k < n; k++) {
            const rise = rises.length === 1 ? rises[0] : rises[k];
            const fall = falls.length === 1 ? falls[0] : falls[k];
            if (rise !== undefined && fall !== undefined && rise < fall) {
              err(b, 'LIMITS_INVALID', `Block '${nameOf(b)}': rising slew rate ${fmt(rise)} must be >= falling slew rate ${fmt(fall)}.`);
              break;
            }
          }
        }
        break;
      }
      case 'PID_BASIC':
      case 'PID_CONTROLLER': {
        const mn = Number(p.min);
        const mx = Number(p.max);
        if (Number.isNaN(mn) || Number.isNaN(mx)) {
          err(b, 'PARAMETER_NOT_FINITE', `Block '${nameOf(b)}': an output limit is NaN.`);
        } else if (mn > mx) {
          err(b, 'LIMITS_INVALID', `Block '${nameOf(b)}': minimum output ${fmt(mn)} is greater than maximum output ${fmt(mx)}.`);
        }
        for (const k of ['Kp', 'Ki', 'Kd'] as const) {
          if (p[k] !== undefined && !Number.isFinite(Number(p[k]))) {
            err(b, 'PARAMETER_NOT_FINITE', `Block '${nameOf(b)}': gain ${k} is ${fmt(p[k])}; it must be finite.`);
          }
        }
        if (p.mode === 'PD' || p.mode === 'PID') {
          const N = Number(p.N);
          if (!Number.isFinite(N)) {
            err(b, 'PARAMETER_NOT_FINITE', `Block '${nameOf(b)}': derivative filter coefficient N is ${fmt(p.N)}; it must be finite.`);
          } else if (N <= 0) {
            out.push({ severity: 'warning', code: 'PID_FILTER_COEFFICIENT_INVALID', blockIds: [b.id],
              message: `Block '${nameOf(b)}': derivative filter coefficient N is ${fmt(p.N)}; ${N === 0 ? 'the derivative term is always 0' : 'the derivative filter is unstable'}. Enter a value > 0.` });
          }
        }
        break;
      }
      case 'DELAY': {
        const n = Number(p.delay_length);
        if (!(Number.isInteger(n) && n >= 0)) {
          err(b, 'DELAY_LENGTH_INVALID', `Block '${nameOf(b)}': delay length ${fmt(p.delay_length)} must be a non-negative integer (0 = direct feedthrough).`);
        }
        break;
      }
      case 'RELAY': {
        const on = Number(p.switchOn);
        const off = Number(p.switchOff);
        if (off > on) err(b, 'LIMITS_INVALID', `Block '${nameOf(b)}': the switch-off point ${fmt(off)} is greater than the switch-on point ${fmt(on)}.`);
        break;
      }
      case 'Integrator':
      case 'INTEGRATOR':
      case 'INTEGRATOR_CONTINUOUS': {
        const start = evaluateParameter(p.initialCondition ?? p.initial_condition ?? 0, { kind: 'numeric' });
        const bad = start.ok ? ([start.value] as unknown[]).flat(Infinity).find(isNonFiniteNumber) : undefined;
        if (bad !== undefined) err(b, 'PARAMETER_NOT_FINITE', `Block '${nameOf(b)}': the initial condition is ${fmt(bad)}; it must be finite.`);
        if (p.limitOutput) {
          const lows = [p.lowerLimit].flat(Infinity).map(Number);
          const highs = [p.upperLimit].flat(Infinity).map(Number);
          const count = Math.max(lows.length, highs.length);
          for (let k = 0; k < count; k++) {
            const low = lows.length === 1 ? lows[0] : lows[k];
            const high = highs.length === 1 ? highs[0] : highs[k];
            if (low >= high) {
              err(b, 'LIMITS_INVALID', `Block '${nameOf(b)}': the lower limit ${fmt(low)} must be less than the upper limit ${fmt(high)}.`);
              break;
            }
          }
        }
        break;
      }
      case 'SWITCH':
      case 'WaveformGen':
      case 'Step': {
        const [param, name] = { SWITCH: ['threshold', 'threshold'], WaveformGen: ['freq', 'frequency'], Step: ['stepTime', 'step time'] }[b.type];
        const value = evaluateParameter(p[param] ?? 0, { kind: 'number' });
        if (value.ok && isNonFiniteNumber(value.value)) err(b, 'PARAMETER_NOT_FINITE', `Block '${nameOf(b)}': the ${name} is ${fmt(value.value)}; it must be finite.`);
        break;
      }
      case 'STATE_SPACE': {
        const A = matrixDims(asMatrix(p.A));
        const B = matrixDims(asMatrix(p.B));
        const C = matrixDims(asMatrix(p.C));
        const D = matrixDims(asMatrix(p.D));
        if (!A || !B || !C || !D) {
          err(b, 'STATE_SPACE_DIMENSION_MISMATCH', `State-space block '${nameOf(b)}': A, B, C and D must each be a rectangular matrix.`);
          break;
        }
        const problems: string[] = [];
        if (A.rows !== A.cols) problems.push(`A is ${A.rows}x${A.cols} (must be square)`);
        if (B.rows !== A.rows) problems.push(`B has ${B.rows} rows (A has ${A.rows})`);
        if (C.cols !== A.rows) problems.push(`C has ${C.cols} columns (A has ${A.rows})`);
        if (D.rows !== C.rows) problems.push(`D has ${D.rows} rows (C has ${C.rows})`);
        if (D.cols !== B.cols) problems.push(`D has ${D.cols} columns (B has ${B.cols})`);
        const start = Array.isArray(p.x0) ? (p.x0 as unknown[]).flat(Infinity).length : 1;
        if (start !== 1 && start !== A.rows) problems.push(`the initial condition has ${start} values (one, or one for each of the ${A.rows} rows of A)`);
        if (problems.length > 0) {
          err(b, 'STATE_SPACE_DIMENSION_MISMATCH', `State-space block '${nameOf(b)}' has inconsistent dimensions: ${problems.join('; ')}.`);
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** The smallest relative tolerance of a variable-step solver; Simulink raises a smaller one to this value. */
export const MIN_RELATIVE_TOLERANCE = 128 * Number.EPSILON;
export const effectiveRelativeTolerance = (tolerance: number): number => (tolerance > 0 && tolerance < MIN_RELATIVE_TOLERANCE ? MIN_RELATIVE_TOLERANCE : tolerance);
const VARIABLE_STEP_SOLVERS = new Set(['ode45', 'ode23', 'ode23tb']);

function checkTolerance(options: SolverOptions | null): ModelDiagnostic[] {
  const tolerance = options?.relTol;
  if (!options || !VARIABLE_STEP_SOLVERS.has(options.solver as string) || typeof tolerance !== 'number' || effectiveRelativeTolerance(tolerance) === tolerance) return [];
  return [{ severity: 'warning', code: 'RELATIVE_TOLERANCE_RAISED', message: `The relative tolerance ${tolerance} is too small; the run uses ${MIN_RELATIVE_TOLERANCE}.` }];
}

/** All compile-time checks. */
export function runModelChecks(blocks: XBlock[], conns: FlatConnection[], options: SolverOptions | null): ModelDiagnostic[] {
  return [
    ...checkConnectivity(blocks, conns),
    ...checkSampleTimes(blocks, conns, options),
    ...checkParameters(blocks),
    ...checkTolerance(options),
  ];
}
