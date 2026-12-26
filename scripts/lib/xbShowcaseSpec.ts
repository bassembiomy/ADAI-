/**
 * XB_Showcase: one state machine whose states hold X-Bridges block diagrams, and for every X-Bridges block the Simulink
 * block it is compared with. scripts/build_xb_showcase.ts builds the ADIA chart and the MATLAB script from this file.
 */
export type Params = Record<string, unknown>;
export type Line = readonly [string, string];
/** A Simulink block: library path and parameters; `A|B` as a name tries A, then B (the name changed between releases). */
export interface SlBlock { id: string; lib: string; params?: Record<string, string> }
export interface XbBlock {
  id: string; type: string; params?: Params;
  /** One Simulink block, or a few wired ones (`lines`: 'in/1' and 'out/1' are the ports of the X-Bridges block). */
  sl: { lib: string; params?: Record<string, string> } | { parts: SlBlock[]; lines: Line[] };
  /** Port names of the X-Bridges block, in the order of the Simulink ports. */
  ins: string[]; outs: string[];
}
export interface Diagram {
  name: string; parent: string; title: string; ins: string[]; outs: string[]; blocks: XbBlock[];
  /** 'block.port' to 'block.port'; a chart input or output is written with its name alone. */
  wires: Line[];
}
export interface Data { name: string; type: string; init: string; scope: 'input' | 'output' }

export const TICKS = 600;
export const STEP = 0.01;
const PI2 = 2 * Math.PI;

const single = (names: string): Data[] => names.split(' ').map((name) => ({ name, type: 'single', init: '0', scope: 'output' }));
export const data: Data[] = [
  { name: 'u', type: 'single', init: '0', scope: 'input' }, { name: 'v', type: 'single', init: '1', scope: 'input' },
  ...['a', 'b', 'c'].map((name): Data => ({ name, type: 'bool', init: 'false', scope: 'input' })),
  ...['m', 'n'].map((name): Data => ({ name, type: 'int32', init: '0', scope: 'input' })),
  ...single('dl_delay dl_unit dl_memory di_forward di_backward di_trapez tz_first tz_second tz_space fd_low fd_high fd_average pd_forward pd_backward pd_trapez pb_forward pb_backward'),
  ...single('ct_integral ct_low ct_high ct_space cl_y cl_u cp_y cp_u cp_d nl_sat nl_dead nl_relay rl_out rl_inherit'),
  ...single('ma_product ma_quotient ma_power ma_sum tr_sin tr_cos tr_atan tr_tanh tr_asinh rt_alpha rt_beta rt_d rt_q rt_va rt_vb rt_vc ve_sum ve_mean ve_max ve_second lo_switch lo_if'),
  ...['lo_and', 'lo_or', 'lo_not', 'lo_nand', 'lo_nor', 'lo_xor'].map((name): Data => ({ name, type: 'bool', init: 'false', scope: 'output' })),
  ...['bi_and', 'bi_or', 'bi_xor', 'bi_not', 'bi_left', 'bi_right'].map((name): Data => ({ name, type: 'int32', init: '0', scope: 'output' })),
  ...['starts', 'pauses'].map((name): Data => ({ name, type: 'int32', init: '0', scope: 'output' })),
];

/** The inputs: smooth, with steps, both signs, and never on a threshold of a block. */
export const inputs = Array.from({ length: TICKS + 1 }, (_, k) => {
  const round = (value: number) => Math.fround(Math.round(value * 1e6) / 1e6);
  return {
    u: k === 0 ? 0 : round(1.7 * Math.sin(k * 0.21) + 0.9 * Math.sin(k * 0.057 + 1) + (Math.floor(k / 37) % 3) * 0.5 - 0.4),
    v: k === 0 ? 1 : round(1.3 + 0.8 * Math.cos(k * 0.11) + (Math.floor(k / 53) % 2) * 0.7),
    a: k > 0 && k % 3 === 0, b: k > 0 && Math.floor(k / 2) % 2 === 1, c: k > 0 && Math.floor(k / 4) % 2 === 1,
    m: k === 0 ? 0 : ((k * 7919) % 20011) - 10005, n: k === 0 ? 0 : ((k * 104729) % 9973) - 4000,
  };
});

// ---- the blocks, each with its Simulink counterpart
const num = (value: number): string => String(value);
const row = (values: number[]): string => `[${values.map(num).join(' ')}]`;
const matrix = (values: number[][]): string => `[${values.map((line) => line.map(num).join(' ')).join('; ')}]`;
const B = (id: string, type: string, params: Params, lib: string, sl: Record<string, string> = {}, ins: string[] = ['u'], outs: string[] = ['y']): XbBlock =>
  ({ id, type, params, sl: { lib: `simulink/${lib}`, params: sl }, ins, outs });
const math = 'Math Operations'; const discrete = 'Discrete'; const discontinuities = 'Discontinuities'; const logicLib = 'Logic and Bit Operations';

const gain = (id: string, value: number) => B(id, 'GAIN', { gain: value }, `${math}/Gain`, { Gain: num(value) });
const constant = (id: string, value: number) => B(id, 'Constant', { value }, 'Sources/Constant', { Value: num(value) }, [], ['out']);
const sum = (id: string, signs: string) => B(id, 'Sum', { signs, numInputs: signs.length }, `${math}/Sum`, { Inputs: signs },
  Array.from(signs, (_, at) => `in${at + 1}`), ['out']);
const saturation = (id: string, low: number, high: number) => B(id, 'SATURATION', { lowerLimit: low, upperLimit: high }, `${discontinuities}/Saturation`,
  { LowerLimit: num(low), UpperLimit: num(high) });
const integrator = (id: string, start: number) => B(id, 'Integrator', { initialCondition: start }, 'Continuous/Integrator', { InitialCondition: num(start) }, ['in'], ['out']);
const discreteIntegrator = (id: string, method: string, name: string, start: number) => B(id, 'INTEGRATOR_DISCRETE', { method, sample_time: STEP, initial_condition: start },
  `${discrete}/Discrete-Time Integrator`, { IntegratorMethod: `Integration: ${name}`, gainval: '1', InitialCondition: num(start), SampleTime: num(STEP) });
const transferZ = (id: string, numerator: number[], denominator: number[]) => B(id, 'DISCRETE_TRANSFER_FUNCTION', { numerator, denominator, sampleTime: STEP },
  `${discrete}/Discrete Transfer Fcn`, { Numerator: row(numerator), Denominator: row(denominator), SampleTime: num(STEP) });
const stateSpace = (id: string, representation: 'continuous' | 'discrete', m: { A: number[][]; B: number[][]; C: number[][]; D: number[][] }, x0: number[]) =>
  B(id, 'STATE_SPACE', { ...m, x0, representation, sampleTime: representation === 'discrete' ? STEP : 0 },
    representation === 'discrete' ? `${discrete}/Discrete State-Space` : 'Continuous/State-Space',
    { A: matrix(m.A), B: matrix(m.B), C: matrix(m.C), D: matrix(m.D), 'InitialCondition|X0': row(x0), ...(representation === 'discrete' ? { SampleTime: num(STEP) } : {}) });
const filter = (id: string, kind: 'LOW_PASS_FILTER' | 'HIGH_PASS_FILTER', fc: number, sampled: boolean): XbBlock => {
  const tau = 1 / (PI2 * fc); const low = kind === 'LOW_PASS_FILTER';
  if (!sampled) {
    return B(id, kind, { fc, sampleTime: 0 }, 'Continuous/Transfer Fcn', { Numerator: low ? '1' : `[${tau} 0]`, Denominator: `[${tau} 1]` });
  }
  const alpha = low ? STEP / (tau + STEP) : tau / (tau + STEP);
  return B(id, kind, { fc, sampleTime: STEP }, `${discrete}/Discrete Transfer Fcn`,
    { Numerator: low ? `[${alpha} 0]` : `[${alpha} ${-alpha}]`, Denominator: low ? `[1 ${-(1 - alpha)}]` : `[1 ${-alpha}]`, SampleTime: num(STEP) });
};
interface Pid { Kp: number; Ki: number; Kd: number; N: number; beta?: number; gamma?: number; min: number; max: number }
const METHODS = { forward_euler: 'Forward Euler', backward_euler: 'Backward Euler', tustin: 'Trapezoidal' } as const;
const pidParameters = (p: Pid): Record<string, string> => ({
  Controller: 'PID', Form: 'Parallel', P: num(p.Kp), I: num(p.Ki), D: num(p.Kd), N: num(p.N), ...(p.beta === undefined ? {} : { b: num(p.beta), c: num(p.gamma!) }),
  // Limits that are never reached are left out: with them, a trapezoidal integral makes an algebraic loop in Simulink.
  ...(p.max >= 1000 ? {} : { LimitOutput: 'on', UpperSaturationLimit: num(p.max), LowerSaturationLimit: num(p.min), AntiWindupMode: 'clamping' }),
});
const sampled = (method: keyof typeof METHODS): Record<string, string> => ({ TimeDomain: 'Discrete-time', SampleTime: num(STEP), IntegratorMethod: METHODS[method], FilterMethod: METHODS[method] });
const pid = (id: string, p: Pid, method?: keyof typeof METHODS) => B(id, 'PID_CONTROLLER', { ...p, mode: 'PID', method: method ?? 'forward_euler', sampleTime: method ? STEP : 0 },
  method ? `${discrete}/Discrete PID Controller (2DOF)` : 'Continuous/PID Controller (2DOF)', { ...pidParameters(p), ...(method ? sampled(method) : {}) }, ['r', 'y'], ['u']);
const pidBasic = (id: string, p: Pid, method: keyof typeof METHODS) => B(id, 'PID_BASIC', { ...p, mode: 'PID', method, sampleTime: STEP },
  `${discrete}/Discrete PID Controller`, { ...pidParameters(p), ...sampled(method) }, ['e'], ['u']);
const trigonometry = (id: string, type: string, name: string) => B(id, type, {}, `${math}/Trigonometric Function`, { Operator: name });
const logic = (id: string, type: string) => B(id, type, type === 'NOT' ? {} : { numInputs: 2 }, `${logicLib}/Logical Operator`, { Operator: type, ...(type === 'NOT' ? {} : { Inputs: '2' }) },
  type === 'NOT' ? ['in'] : ['in1', 'in2'], ['out']);
const bits = (id: string, type: string, name: string) => B(id, type, {}, `${logicLib}/Bitwise Operator`, { logicop: name, UseBitMask: 'off', ...(name === 'NOT' ? {} : { NumInputPorts: '2' }) },
  name === 'NOT' ? ['in'] : ['in1', 'in2'], ['out']);
/** ADIA: the output of a transfer function or a state space is a vector of one element; this makes the scalar. */
const scalar = (id: string) => B(id, 'SumElements', {}, `${math}/Sum`, { Inputs: '+' }, ['in'], ['out']);
/** The shift count is an input in ADIA (from a Constant) and in Simulink. */
const shift = (id: string, type: string, direction: string) => B(id, type, {}, `${logicLib}/Shift Arithmetic`,
  { BitShiftNumberSource: 'Input port', BitShiftDirection: direction }, ['in', 'sh'], ['out']);
const composite = (id: string, type: string, params: Params, ins: string[], outs: string[], parts: Array<[string, string, Record<string, string>?]>, lines: Line[]): XbBlock =>
  ({ id, type, params, ins, outs, sl: { parts: parts.map(([name, lib, p]) => ({ id: name, lib: `simulink/${lib}`, params: p })), lines } });
const G = (id: string, value: string): [string, string, Record<string, string>] => [id, `${math}/Gain`, { Gain: value }];
const A = (id: string, signs: string): [string, string, Record<string, string>] => [id, `${math}/Sum`, { Inputs: signs }];
const P = (id: string): [string, string, Record<string, string>] => [id, `${math}/Product`, { Inputs: '2' }];
const F = (id: string, name: string): [string, string, Record<string, string>] => [id, `${math}/Trigonometric Function`, { Operator: name }];
/** [out1; out2] = [c s; -s c] * [in1; in2] (Park) or its transpose (inverse Park), from sin, cos, Product and Sum. */
const rotation = (id: string, type: string, ins: string[], outs: string[], inverse: boolean) => composite(id, type, {}, ins, outs,
  [F('cosine', 'cos'), F('sine', 'sin'), P('p1'), P('p2'), P('p3'), P('p4'), A('s1', inverse ? '+-' : '++'), A('s2', inverse ? '++' : '-+')],
  [['in/3', 'cosine/1'], ['in/3', 'sine/1'], ['in/1', 'p1/1'], ['cosine/1', 'p1/2'], ['in/2', 'p2/1'], ['sine/1', 'p2/2'], ['in/1', 'p3/1'], ['sine/1', 'p3/2'],
    ['in/2', 'p4/1'], ['cosine/1', 'p4/2'], ['p1/1', 's1/1'], ['p2/1', 's1/2'], ['p3/1', 's2/1'], ['p4/1', 's2/2'], ['s1/1', 'out/1'], ['s2/1', 'out/2']]);

const D = (parent: string, name: string, title: string, ins: string, outs: string, blocks: XbBlock[], wires: string): Diagram => ({
  parent, name, title, ins: ins.split(' '), outs: outs.split(' '), blocks,
  wires: wires.split(',').map((text) => { const [from, to] = text.trim().split('>'); return [from.trim(), to.trim()] as const; }),
});

export const diagrams: Diagram[] = [
  // ---- region Sampled
  D('Sampled', 'Delays', 'DELAY (3 samples), UNIT_DELAY, MEMORY', 'u', 'dl_delay dl_unit dl_memory', [
    B('Delay3', 'DELAY', { delay_length: 3, initial_condition: 0.5, sampleTime: STEP }, `${discrete}/Delay`, { DelayLength: '3', InitialCondition: '0.5', SampleTime: num(STEP) }),
    B('Unit1', 'UNIT_DELAY', { initialCondition: 1, sampleTime: STEP }, `${discrete}/Unit Delay`, { InitialCondition: '1', SampleTime: num(STEP) }),
    B('Memory1', 'MEMORY', { initialCondition: -1 }, `${discrete}/Memory`, { 'InitialCondition|X0': '-1' }),
  ], 'u>Delay3.u, u>Unit1.u, u>Memory1.u, Delay3.y>dl_delay, Unit1.y>dl_unit, Memory1.y>dl_memory'),
  D('Sampled', 'DiscreteIntegrals', 'INTEGRATOR_DISCRETE: forward Euler, backward Euler, trapezoidal', 'u', 'di_forward di_backward di_trapez', [
    discreteIntegrator('Forward', 'forward_euler', 'Forward Euler', 0.25), discreteIntegrator('Backward', 'backward_euler', 'Backward Euler', -0.5), discreteIntegrator('Trapez', 'trapezoidal', 'Trapezoidal', 1),
  ], 'u>Forward.u, u>Backward.u, u>Trapez.u, Forward.y>di_forward, Backward.y>di_backward, Trapez.y>di_trapez'),
  D('Sampled', 'TransferZ', 'DISCRETE_TRANSFER_FUNCTION of order 1 and 2, discrete STATE_SPACE', 'u', 'tz_first tz_second tz_space', [
    transferZ('First', [0.2], [1, -0.8]), transferZ('Second', [0.1, 0.05, 0.02], [1, -1.2, 0.45]),
    stateSpace('Space', 'discrete', { A: [[0.9, 0.1], [-0.2, 0.8]], B: [[0.1], [0.05]], C: [[1, 0.5]], D: [[0.25]] }, [0.5, -0.25]),
    scalar('FirstOut'), scalar('SecondOut'), scalar('SpaceOut'),
  ], 'u>First.u, u>Second.u, u>Space.u, First.y>FirstOut.in, Second.y>SecondOut.in, Space.y>SpaceOut.in, FirstOut.out>tz_first, SecondOut.out>tz_second, SpaceOut.out>tz_space'),
  D('Sampled', 'DiscreteFilters', 'LOW_PASS_FILTER and HIGH_PASS_FILTER (sampled), MOVING_AVERAGE', 'u', 'fd_low fd_high fd_average', [
    filter('Low', 'LOW_PASS_FILTER', 4, true), filter('High', 'HIGH_PASS_FILTER', 3, true),
    B('Average', 'MOVING_AVERAGE', { window_size: 5 }, `${discrete}/Discrete FIR Filter`, { Coefficients: 'ones(1, 5) / 5', InputProcessing: 'Elements as channels (sample based)', SampleTime: num(STEP) }),
  ], 'u>Low.u, u>High.u, u>Average.u, Low.y>fd_low, High.y>fd_high, Average.y>fd_average'),
  D('Sampled', 'DiscretePid', 'PID_CONTROLLER (sampled): forward Euler with limits and anti-windup, backward Euler, trapezoidal', 'u v', 'pd_forward pd_backward pd_trapez', [
    pid('Forward', { Kp: 2, Ki: 5, Kd: 0.05, N: 40, beta: 0.8, gamma: 0.5, min: -2.5, max: 2 }, 'forward_euler'),
    pid('Backward', { Kp: 1.5, Ki: 4, Kd: 0.04, N: 50, beta: 1, gamma: 1, min: -1000, max: 1000 }, 'backward_euler'),
    pid('Trapez', { Kp: 0.7, Ki: 3, Kd: 0.02, N: 30, beta: 0.6, gamma: 0, min: -1000, max: 1000 }, 'tustin'),
  ], 'v>Forward.r, u>Forward.y, v>Backward.r, u>Backward.y, v>Trapez.r, u>Trapez.y, Forward.u>pd_forward, Backward.u>pd_backward, Trapez.u>pd_trapez'),
  D('Sampled', 'BasicPid', 'PID_BASIC: forward Euler and backward Euler', 'u', 'pb_forward pb_backward', [
    pidBasic('Forward', { Kp: 1.2, Ki: 6, Kd: 0.03, N: 40, min: -1000, max: 1000 }, 'forward_euler'), pidBasic('Backward', { Kp: 0.9, Ki: 2, Kd: 0.05, N: 60, min: -1000, max: 1000 }, 'backward_euler'),
  ], 'u>Forward.e, u>Backward.e, Forward.u>pb_forward, Backward.u>pb_backward'),
  // ---- region Continuous
  D('Continuous', 'ContinuousBlocks', 'Integrator, LOW_PASS_FILTER and HIGH_PASS_FILTER (continuous), continuous STATE_SPACE; forward Euler solver', 'u', 'ct_integral ct_low ct_high ct_space', [
    integrator('Integral', 0.75), filter('Low', 'LOW_PASS_FILTER', 2, false), filter('High', 'HIGH_PASS_FILTER', 1.5, false),
    stateSpace('Space', 'continuous', { A: [[0, 1], [-25, -4]], B: [[0], [25]], C: [[1, 0]], D: [[0]] }, [0.2, 0]), scalar('SpaceOut'),
  ], 'u>Integral.in, u>Low.u, u>High.u, u>Space.u, Integral.out>ct_integral, Low.y>ct_low, High.y>ct_high, Space.y>SpaceOut.in, SpaceOut.out>ct_space'),
  D('Continuous', 'ClosedLoop', 'Closed loop: PI from Sum, GAIN, Integrator, SATURATION; plant with two Integrators', 'v', 'cl_y cl_u', [
    sum('Error', '+-'), gain('Kp', 6), gain('Ki', 8), integrator('Integral', 0), sum('Control', '++'), saturation('Limit', -4, 9),
    sum('Rate', '+-'), gain('Fast', 12), integrator('Actuator', 0), sum('Net', '+-'), gain('Slow', 4), integrator('Plant', 0),
  ], 'v>Error.in1, Plant.out>Error.in2, Error.out>Kp.u, Error.out>Ki.u, Ki.y>Integral.in, Kp.y>Control.in1, Integral.out>Control.in2, Control.out>Limit.u,'
    + 'Limit.y>Rate.in1, Actuator.out>Rate.in2, Rate.out>Fast.u, Fast.y>Actuator.in, Actuator.out>Net.in1, Plant.out>Net.in2, Net.out>Slow.u, Slow.y>Plant.in, Plant.out>cl_y, Limit.y>cl_u'),
  D('Continuous', 'ContinuousPid', 'Closed loop: PID_CONTROLLER (continuous, limits, anti-windup) and a STATE_SPACE plant', 'v u', 'cp_y cp_u cp_d', [
    pid('Pid', { Kp: 3, Ki: 7, Kd: 0.1, N: 25, beta: 0.9, gamma: 0.3, min: -3, max: 3.5 }),
    stateSpace('Plant', 'continuous', { A: [[-2, 1], [0, -5]], B: [[0], [5]], C: [[2, 0]], D: [[0]] }, [0, 0]), scalar('Output'), gain('Disturb', 0.1), sum('Load', '++'),
  ], 'v>Pid.r, Plant.y>Output.in, Output.out>Pid.y, Pid.u>Load.in1, u>Disturb.u, Disturb.y>Load.in2, Load.out>Plant.u, Output.out>cp_y, Pid.u>cp_u, Load.out>cp_d'),
  // ---- region Nonlinear
  D('Nonlinear', 'Limits', 'SATURATION, DEADZONE, RELAY', 'u', 'nl_sat nl_dead nl_relay', [
    saturation('Sat', -0.8, 1.1), B('Dead', 'DEADZONE', { lowerLimit: -0.3, upperLimit: 0.6 }, `${discontinuities}/Dead Zone`, { LowerValue: '-0.3', UpperValue: '0.6' }),
    B('Relay1', 'RELAY', { switchOn: 0.9, switchOff: -0.4, onValue: 5, offValue: -2 }, `${discontinuities}/Relay`, { OnSwitchValue: '0.9', OffSwitchValue: '-0.4', OnOutputValue: '5', OffOutputValue: '-2' }),
  ], 'u>Sat.u, u>Dead.u, u>Relay1.u, Sat.y>nl_sat, Dead.y>nl_dead, Relay1.y>nl_relay'),
  D('Nonlinear', 'RateSampled', 'RATE_LIMITER with a sample time (after a UNIT_DELAY)', 'u', 'rl_out', [
    B('Unit1', 'UNIT_DELAY', { initialCondition: 0, sampleTime: STEP }, `${discrete}/Unit Delay`, { InitialCondition: '0', SampleTime: num(STEP) }),
    B('Rate', 'RATE_LIMITER', { risingSlewRate: 8, fallingSlewRate: -5, initialCondition: 0, sampleTime: STEP }, `${discontinuities}/Rate Limiter`,
      { risingSlewLimit: '8', fallingSlewLimit: '-5', SampleTimeMode: 'inherited', InitialCondition: '0' }),
  ], 'u>Unit1.u, Unit1.y>Rate.u, Rate.y>rl_out'),
  D('Nonlinear', 'RateInherited', 'RATE_LIMITER with inherited sample time', 'u', 'rl_inherit', [
    B('Rate', 'RATE_LIMITER', { risingSlewRate: 9, fallingSlewRate: -6, initialCondition: 0 }, `${discontinuities}/Rate Limiter`,
      { risingSlewLimit: '9', fallingSlewLimit: '-6', SampleTimeMode: 'inherited', InitialCondition: '0' }),
  ], 'u>Rate.u, Rate.y>rl_inherit'),
  // ---- region Algebra, in a superstate with a history junction
  D('Work', 'Arithmetic', 'PRODUCT (multiply, divide), VectorPow, Constant, UnaryNeg, Abs, Sum', 'u v', 'ma_product ma_quotient ma_power ma_sum', [
    B('Times', 'PRODUCT', { numInputs: 2 }, `${math}/Product`, { Inputs: '**' }, ['in1', 'in2']), B('Over', 'PRODUCT', { numInputs: 2, operation: 'divide' }, `${math}/Product`, { Inputs: '*/' }, ['in1', 'in2']),
    constant('Exponent', 1.5), B('Power', 'VectorPow', {}, `${math}/Math Function`, { Operator: 'pow' }, ['in1', 'in2'], ['out']),
    B('Negative', 'UnaryNeg', {}, `${math}/Unary Minus`, {}, ['in'], ['out']), B('Absolute', 'Abs', {}, `${math}/Abs`, {}, ['in'], ['out']), sum('Total', '+-+'),
  ], 'u>Times.in1, v>Times.in2, u>Over.in1, v>Over.in2, v>Power.in1, Exponent.out>Power.in2, u>Negative.in, u>Absolute.in, Negative.out>Total.in1, Absolute.out>Total.in2, v>Total.in3,'
    + 'Times.y>ma_product, Over.y>ma_quotient, Power.out>ma_power, Total.out>ma_sum'),
  D('Work', 'Trigonometry', 'SIN, COS, ATAN, TANH, ASINH', 'u', 'tr_sin tr_cos tr_atan tr_tanh tr_asinh', [
    trigonometry('Sin1', 'SIN', 'sin'), trigonometry('Cos1', 'COS', 'cos'), trigonometry('Atan1', 'ATAN', 'atan'), trigonometry('Tanh1', 'TANH', 'tanh'), trigonometry('Asinh1', 'ASINH', 'asinh'),
  ], 'u>Sin1.u, u>Cos1.u, u>Atan1.u, u>Tanh1.u, u>Asinh1.u, Sin1.y>tr_sin, Cos1.y>tr_cos, Atan1.y>tr_atan, Tanh1.y>tr_tanh, Asinh1.y>tr_asinh'),
  D('Work', 'Logic', 'AND, OR, NOT, NAND, NOR, XOR, SWITCH, IF_ELSE', 'a b c u v', 'lo_and lo_or lo_not lo_nand lo_nor lo_xor lo_switch lo_if', [
    logic('And1', 'AND'), logic('Or1', 'OR'), logic('Not1', 'NOT'), logic('Nand1', 'NAND'), logic('Nor1', 'NOR'), logic('Xor1', 'XOR'),
    B('Switch1', 'SWITCH', { threshold: 0.45, criteria: '>=' }, 'Signal Routing/Switch', { Criteria: 'u2 >= Threshold', Threshold: '0.45' }, ['u1', 'ctrl', 'u2']),
    B('If1', 'IF_ELSE', {}, 'Signal Routing/Switch', { Criteria: 'u2 ~= 0' }, ['u_true', 'cond', 'u_false']),
  ], 'a>And1.in1, b>And1.in2, b>Or1.in1, c>Or1.in2, a>Not1.in, And1.out>Nand1.in1, c>Nand1.in2, a>Nor1.in1, c>Nor1.in2, Or1.out>Xor1.in1, Not1.out>Xor1.in2,'
    + 'v>Switch1.u1, u>Switch1.ctrl, u>Switch1.u2, u>If1.u_true, Xor1.out>If1.cond, v>If1.u_false,'
    + 'And1.out>lo_and, Or1.out>lo_or, Not1.out>lo_not, Nand1.out>lo_nand, Nor1.out>lo_nor, Xor1.out>lo_xor, Switch1.y>lo_switch, If1.y>lo_if'),
  D('Work', 'Bits', 'BitwiseAND, BitwiseOR, BitwiseXOR, BitwiseNOT, ShiftLeft, ShiftRight on int32', 'm n', 'bi_and bi_or bi_xor bi_not bi_left bi_right', [
    bits('And1', 'BitwiseAND', 'AND'), bits('Or1', 'BitwiseOR', 'OR'), bits('Xor1', 'BitwiseXOR', 'XOR'), bits('Not1', 'BitwiseNOT', 'NOT'),
    { ...constant('Three', 3), params: { value: 3, output_type: 'int32' }, sl: { lib: 'simulink/Sources/Constant', params: { Value: '3', OutDataTypeStr: 'int32' } } },
    shift('Left', 'ShiftLeft', 'Left'), shift('Right', 'ShiftRight', 'Right'),
  ], 'm>And1.in1, n>And1.in2, m>Or1.in1, n>Or1.in2, m>Xor1.in1, n>Xor1.in2, m>Not1.in, m>Left.in, Three.out>Left.sh, m>Right.in, Three.out>Right.sh,'
    + 'And1.out>bi_and, Or1.out>bi_or, Xor1.out>bi_xor, Not1.out>bi_not, Left.out>bi_left, Right.out>bi_right'),
  D('Work', 'Rotation', 'CLARKE_TRANSFORM, PARK_TRANSFORM, INVERSE_PARK, INVERSE_CLARKE (in Simulink from Gain, Sum, Product, sin, cos)', 'u v', 'rt_alpha rt_beta rt_d rt_q rt_va rt_vb rt_vc', [
    gain('Half', -0.5), sum('Third', '--'),
    composite('Clarke', 'CLARKE_TRANSFORM', {}, ['ia', 'ib', 'ic'], ['alpha', 'beta'], [G('one', '1'), G('two', '2'), A('s', '++'), G('scale', '1/sqrt(3)'), ['end', 'Sinks/Terminator']],
      [['in/1', 'one/1'], ['one/1', 'out/1'], ['in/1', 's/1'], ['in/2', 'two/1'], ['two/1', 's/2'], ['s/1', 'scale/1'], ['scale/1', 'out/2'], ['in/3', 'end/1']]),
    rotation('Park', 'PARK_TRANSFORM', ['alpha', 'beta', 'theta'], ['id', 'iq'], false), rotation('ParkBack', 'INVERSE_PARK', ['vd', 'vq', 'theta'], ['alpha', 'beta'], true),
    composite('ClarkeBack', 'INVERSE_CLARKE', {}, ['alpha', 'beta'], ['va', 'vb', 'vc'], [G('one', '1'), G('half', '-0.5'), G('side', 'sqrt(3)/2'), A('b', '++'), A('c', '+-')],
      [['in/1', 'one/1'], ['one/1', 'out/1'], ['in/1', 'half/1'], ['in/2', 'side/1'], ['half/1', 'b/1'], ['side/1', 'b/2'], ['half/1', 'c/1'], ['side/1', 'c/2'], ['b/1', 'out/2'], ['c/1', 'out/3']]),
  ], 'u>Half.u, u>Third.in1, Half.y>Third.in2, u>Clarke.ia, Half.y>Clarke.ib, Third.out>Clarke.ic, Clarke.alpha>Park.alpha, Clarke.beta>Park.beta, v>Park.theta,'
    + 'Park.id>ParkBack.vd, Park.iq>ParkBack.vq, v>ParkBack.theta, ParkBack.alpha>ClarkeBack.alpha, ParkBack.beta>ClarkeBack.beta,'
    + 'Clarke.alpha>rt_alpha, Clarke.beta>rt_beta, Park.id>rt_d, Park.iq>rt_q, ClarkeBack.va>rt_va, ClarkeBack.vb>rt_vb, ClarkeBack.vc>rt_vc'),
  D('Work', 'Vectors', 'MUX, SumElements, Mean, Max, VectorSub, VectorMul, DEMUX', 'u v', 've_sum ve_mean ve_max ve_second', [
    gain('Twice', 2), B('Mux3', 'MUX', { numInputs: 3 }, 'Signal Routing/Mux', { Inputs: '3' }, ['in1', 'in2', 'in3']),
    B('Add', 'SumElements', {}, `${math}/Sum`, { Inputs: '+' }, ['in'], ['out']),
    composite('Mean1', 'Mean', {}, ['in'], ['out'], [A('add', '+'), G('third', '1/3')], [['in/1', 'add/1'], ['add/1', 'third/1'], ['third/1', 'out/1']]),
    B('Max1', 'Max', { numInputs: 1 }, `${math}/MinMax`, { Function: 'max', Inputs: '1' }, ['in1'], ['out']), B('Less', 'VectorSub', {}, `${math}/Sum`, { Inputs: '+-' }, ['in1', 'in2'], ['out']), B('Square', 'VectorMul', {}, `${math}/Product`, { Inputs: '**' }, ['in1', 'in2'], ['out']),
    B('Mux3b', 'MUX', { numInputs: 3 }, 'Signal Routing/Mux', { Inputs: '3' }, ['in1', 'in2', 'in3']),
    composite('Demux3', 'DEMUX', { numOutputs: 3 }, ['u'], ['out2'], [['split', 'Signal Routing/Demux', { Outputs: '3' }], ['end1', 'Sinks/Terminator'], ['end3', 'Sinks/Terminator']],
      [['in/1', 'split/1'], ['split/1', 'end1/1'], ['split/2', 'out/1'], ['split/3', 'end3/1']]),
  ], 'u>Twice.u, u>Mux3.in1, v>Mux3.in2, Twice.y>Mux3.in3, Mux3.y>Add.in, Mux3.y>Mean1.in, Mux3.y>Max1.in1, v>Mux3b.in1, Twice.y>Mux3b.in2, u>Mux3b.in3, Mux3.y>Less.in1, Mux3b.y>Less.in2, Less.out>Square.in1, Mux3.y>Square.in2, Square.out>Demux3.u,'
    + 'Add.out>ve_sum, Mean1.out>ve_mean, Max1.out>ve_max, Demux3.out2>ve_second'),
];

// ---- the state machine around the diagrams: four parallel regions; `after` counts ticks
export interface Plain { name: string; parent: string; entry?: string; and?: boolean }
export const plain: Plain[] = [
  { name: 'Machine', parent: '', and: true }, ...['Sampled', 'Continuous', 'Nonlinear', 'Algebra'].map((name) => ({ name, parent: 'Machine' })),
  { name: 'SampledRest', parent: 'Sampled' }, { name: 'ContinuousRest', parent: 'Continuous', entry: 'starts = starts + 1;' }, { name: 'NonlinearRest', parent: 'Nonlinear' },
  { name: 'Work', parent: 'Algebra' }, { name: 'Pause', parent: 'Algebra', entry: 'pauses = pauses + 1;' },
];
export interface Arrow { src: string; dst: string; after?: number; when?: string }
const chain = (names: string, times: number[]): Arrow[] => names.split(' ').map((src, at, list) => ({ src, dst: list[(at + 1) % list.length], after: times[at] }));
export const arrows: Arrow[] = [
  ...chain('SampledRest Delays DiscreteIntegrals TransferZ DiscreteFilters DiscretePid BasicPid', [3, 17, 40, 45, 41, 60, 33]),
  { src: 'ContinuousRest', dst: 'ContinuousBlocks', after: 5 }, { src: 'ContinuousBlocks', dst: 'ClosedLoop', after: 70 },
  { src: 'ClosedLoop', dst: 'ContinuousPid', after: 45, when: 'cl_y > 1.6' }, { src: 'ClosedLoop', dst: 'ContinuousPid', after: 90 }, { src: 'ContinuousPid', dst: 'ContinuousRest', after: 95 },
  ...chain('NonlinearRest Limits RateSampled RateInherited', [2, 55, 60, 63]),
  // Work remembers its diagram: Pause comes in the middle of one, and the diagram starts again from its initial values.
  ...chain('Arithmetic Trigonometry Logic Bits Rotation Vectors', [19, 22, 27, 26, 21, 24]), { src: 'Work', dst: 'Pause', after: 58 }, { src: 'Pause', dst: 'Work', after: 4 },
];
export const historyIn = 'Work';
