/**
 * Accuracy of the X-Bridges blocks against Simulink, in double precision: the hardest blocks of every group of the block
 * library, each case a small diagram with an ill-conditioned, fast, stiff or limiting operating point.
 * scripts/build_xb_accuracy.ts runs the diagrams in the X-Bridges engine and writes scripts/matlab/adia_xb_accuracy.m.
 *
 * Only blocks of the X-Bridges library are used on the ADIA side. On the Simulink side a case is `native` where Simulink has
 * the block, and `equations` where it has none (or only in a toolbox): there the textbook equations run in Simulink's own
 * Integrator or Unit Delay blocks, written independently of the engine.
 */
import type { Line, Params, SlBlock, XbBlock } from './xbShowcaseSpec';

export interface Case {
  name: string; group: string; title: string; reference: 'native' | 'equations';
  solver: 'euler' | 'ode2' | 'ode3' | 'rk4' | 'ode5' | 'ode14x' | 'ode23' | 'ode45' | 'ode23tb'; dt: number; stop: number;
  /** Compare every n-th step. */
  every: number;
  /** Largest accepted error, relative to the peak of the signal. */
  tol: number;
  /** Relative tolerance of a variable-step solver; the absolute one is 1e-3 of it. */
  relTol?: number;
  /** ode14x: extrapolation order and Newton iterations; [4, 1] without it. */
  implicit?: [number, number];
  blocks: XbBlock[];
  /** 'block.port' to 'block.port', or to the name of an output. */
  wires: Line[]; outs: string[];
}

const num = (value: number): string => String(value).replace('Infinity', 'Inf');
const row = (values: readonly number[]): string => `[${values.map(num).join(' ')}]`;
const matrix = (values: readonly (readonly number[])[]): string => `[${values.map((line) => line.map(num).join(' ')).join('; ')}]`;
const B = (id: string, type: string, params: Params, lib: string, sl: Record<string, string> = {}, ins: string[] = ['u'], outs: string[] = ['y']): XbBlock =>
  ({ id, type, params, sl: { lib: lib.startsWith('built-in/') ? lib : `simulink/${lib}`, params: sl }, ins, outs });
const math = 'Math Operations';

// ---- sources and connections
const sine = (id: string, amp: number, hertz: number, offset = 0, phase = 0) => B(id, 'WaveformGen', { type: 'Sine', amp, freq: hertz, offset, phase }, 'Sources/Sine Wave',
  { Amplitude: num(amp), Bias: num(offset), Frequency: `2*pi*${hertz}`, Phase: num(phase), SampleTime: '0' }, [], ['out']);
const step = (id: string, stepTime: number, initialValue: number, finalValue: number) => B(id, 'Step', { stepTime, initialValue, finalValue }, 'Sources/Step',
  { Time: num(stepTime), Before: num(initialValue), After: num(finalValue), SampleTime: '0' }, [], ['out']);
const clock = (id: string) => B(id, 'Clock', {}, 'Sources/Clock', {}, [], ['clk']);
const constant = (id: string, value: number) => B(id, 'Constant', { value }, 'Sources/Constant', { Value: num(value) }, [], ['out']);
const constantMatrix = (id: string, value: readonly (readonly number[])[]) => B(id, 'Constant', { value }, 'Sources/Constant', { Value: matrix(value), VectorParams1D: 'off' }, [], ['out']);
const gain = (id: string, value: number) => B(id, 'GAIN', { gain: value }, `${math}/Gain`, { Gain: num(value) });
const ports = (count: number): string[] => Array.from({ length: count }, (_, k) => `in${k + 1}`);
const sum = (id: string, signs: string) => B(id, 'Sum', { signs, numInputs: signs.length }, `${math}/Sum`, { Inputs: signs }, ports(signs.length), ['out']);
const times = (id: string, count = 2) => B(id, 'PRODUCT', { numInputs: count }, `${math}/Product`, { Inputs: '*'.repeat(count) }, ports(count));
const mux = (id: string, count: number) => B(id, 'MUX', { numInputs: count }, 'Signal Routing/Mux', { Inputs: num(count) }, ports(count));
const integrator = (id: string, start: number) => B(id, 'Integrator', { initialCondition: start }, 'Continuous/Integrator', { InitialCondition: num(start) }, ['in'], ['out']);
const transferS = (id: string, numerator: number[], denominator: number[]) => B(id, 'TRANSFER_FUNCTION', { numerator, denominator }, 'Continuous/Transfer Fcn',
  { Numerator: row(numerator), Denominator: row(denominator) });
const logic = (value: boolean): string => (value ? 'on' : 'off');

// ---- equations in Simulink
/** An expression of `u` (a column vector: first the inputs of the block, then the states) and the number of its elements. */
type Expression = readonly [text: string, width: number];
interface Law {
  /** Start values of the states, one after the other. */
  start?: number[];
  /** Sampled: states in a Unit Delay with this sample time; otherwise in an Integrator. */
  sample?: number;
  /** Intermediate results: each stage receives the vector of the one before and passes on the vector of its expression. */
  stages?: Expression[];
  /** The derivative of the states, or their next values. */
  next?: string;
  /** One for each output port; from the last stage. */
  outs: Expression[];
}
const law = (id: string, type: string, params: Params, ins: string[], outs: string[], { start = [], sample, stages = [], next, outs: results }: Law): XbBlock => {
  // u(:): a column vector also where Simulink passes a row.
  const fn = (name: string, [text, width]: Expression): SlBlock => ({ id: name, lib: 'built-in/MATLABFcn', params: { MATLABFcn: `feval(@(u) ${text}, u(:))`, OutputDimensions: num(width), OutputSignalType: 'real' } });
  const alone = ins.length === 1 && next === undefined; const first = alone ? 'in/1' : 'all/1';
  const last = stages.length === 0 ? first : `stage${stages.length}/1`;
  const parts: SlBlock[] = [...(alone ? [] : [{ id: 'all', lib: 'simulink/Signal Routing/Mux', params: { Inputs: num(ins.length + (next ? 1 : 0)) } }]),
    ...stages.map((expression, k) => fn(`stage${k + 1}`, expression)), ...results.map((expression, k) => fn(`result${k + 1}`, expression))];
  const lines: Line[] = [...(alone ? [] : ins.map((_, k): Line => [`in/${k + 1}`, `all/${k + 1}`])), ...stages.map((_, k): Line => [k === 0 ? first : `stage${k}/1`, `stage${k + 1}/1`]),
    ...results.flatMap((_, k): Line[] => [[last, `result${k + 1}/1`], [`result${k + 1}/1`, `out/${k + 1}`]])];
  if (next) {
    parts.push(fn('next', [next, start.length]), sample === undefined ? { id: 'state', lib: 'simulink/Continuous/Integrator', params: { InitialCondition: `[${start.map(num).join('; ')}]` } }
      : { id: 'state', lib: 'simulink/Discrete/Unit Delay', params: { InitialCondition: `[${start.map(num).join('; ')}]`, SampleTime: num(sample) } });
    lines.push([last, 'next/1'], ['next/1', 'state/1'], ['state/1', `all/${ins.length + 1}`]);
  }
  return { id, type, params, ins, outs, sl: { parts, lines } };
};

const wire = (text: string): Line[] => text.split(',').map((part) => { const [from, to] = part.trim().split('>'); return [from.trim(), to.trim()] as const; });
type Setting = Pick<Case, 'solver' | 'dt' | 'stop' | 'every' | 'tol'> & Partial<Pick<Case, 'relTol' | 'implicit'>>;
const cases: Case[] = [];
const add = (group: string, name: string, reference: Case['reference'], title: string, setting: Setting, blocks: XbBlock[], wires: string) => {
  const lines = wire(wires);
  cases.push({ group, name, reference, title, ...setting, blocks, wires: lines, outs: lines.map(([, to]) => to).filter((to) => !to.includes('.')) });
};
const at = (solver: Case['solver'], dt: number, stop: number, every: number, tol = 1e-10): Setting => ({ solver, dt, stop, every, tol });

// ==== Math
add('Math', 'PowerDivide', 'native', 'VectorPow with a moving exponent, PRODUCT divide, VectorDiv close to a pole', at('rk4', 0.01, 2, 4), [
  sine('Base', 0.995, 0.7, 1), sine('Exponent', 3.5, 1.3), B('Power', 'VectorPow', {}, `${math}/Math Function`, { Operator: 'pow' }, ['in1', 'in2'], ['out']),
  B('Over', 'PRODUCT', { numInputs: 2, operation: 'divide' }, `${math}/Product`, { Inputs: '*/' }, ['in1', 'in2']), mux('Pair', 2), mux('Below', 2),
  B('Divide', 'VectorDiv', {}, `${math}/Product`, { Inputs: '*/' }, ['in1', 'in2'], ['out']),
], 'Base.out>Power.in1, Exponent.out>Power.in2, Exponent.out>Over.in1, Base.out>Over.in2, Exponent.out>Pair.in1, Base.out>Pair.in2, Base.out>Below.in1, Power.out>Below.in2,'
  + 'Pair.y>Divide.in1, Below.y>Divide.in2, Power.out>power, Over.y>quotient, Divide.out>vector');

// ==== Trigonometry
const trigonometry = (id: string, type: string, name: string) => B(id, type, {}, `${math}/Trigonometric Function`, { Operator: name });
const function1 = (id: string, type: string, text: string) => law(id, type, {}, ['u'], ['y'], { outs: [[text, 1]] });
add('Trigonometry', 'TrigonometryPoles', 'native', 'TAN up to 0.0008 before its pole, ASIN and ACOS up to 1, ATANH up to 0.9999, ACOSH from 1, SINH, COSH', at('rk4', 0.01, 1.57, 1), [
  clock('Time'), sine('Unit', 1, 0.8), sine('Almost', 0.9999, 0.8), sine('FromOne', 2, 0.8, 3, -Math.PI / 2),
  trigonometry('Tan1', 'TAN', 'tan'), trigonometry('Asin1', 'ASIN', 'asin'), trigonometry('Acos1', 'ACOS', 'acos'), trigonometry('Atanh1', 'ATANH', 'atanh'),
  trigonometry('Acosh1', 'ACOSH', 'acosh'), trigonometry('Sinh1', 'SINH', 'sinh'), trigonometry('Cosh1', 'COSH', 'cosh'),
], 'Time.clk>Tan1.u, Unit.out>Asin1.u, Unit.out>Acos1.u, Almost.out>Atanh1.u, FromOne.out>Acosh1.u, FromOne.out>Sinh1.u, FromOne.out>Cosh1.u,'
  + 'Tan1.y>tan, Asin1.y>asin, Acos1.y>acos, Atanh1.y>atanh, Acosh1.y>acosh, Sinh1.y>sinh, Cosh1.y>cosh');
add('Trigonometry', 'TrigonometryReciprocal', 'equations', 'SEC, COSEC, COT, COTH, COSECH near zero, ACOT, ASEC, ACOSEC, ASECH, ACOSECH, ACOTH (MATLAB functions sec, csc, cot ...)', at('rk4', 0.01, 1.5, 3), [
  sine('Angle', 0.7, 0.6, 0.71, -Math.PI / 2), sine('Above', 1.5, 0.6, 2.51, -Math.PI / 2), sine('Below', 0.495, 0.6, 0.5, -Math.PI / 2),
  function1('Sec1', 'SEC', 'sec(u)'), function1('Csc1', 'COSEC', 'csc(u)'), function1('Cot1', 'COT', 'cot(u)'), function1('Coth1', 'COTH', 'coth(u)'), function1('Csch1', 'COSECH', 'csch(u)'),
  function1('Acot1', 'ACOT', 'acot(u)'), function1('Asec1', 'ASEC', 'asec(u)'), function1('Acsc1', 'ACOSEC', 'acsc(u)'), function1('Asech1', 'ASECH', 'asech(u)'),
  function1('Acsch1', 'ACOSECH', 'acsch(u)'), function1('Acoth1', 'ACOTH', 'acoth(u)'),
], 'Angle.out>Sec1.u, Angle.out>Csc1.u, Angle.out>Cot1.u, Angle.out>Coth1.u, Angle.out>Csch1.u, Angle.out>Acot1.u, Above.out>Asec1.u, Above.out>Acsc1.u, Below.out>Asech1.u, Below.out>Acsch1.u, Above.out>Acoth1.u,'
  + 'Sec1.y>sec, Csc1.y>csc, Cot1.y>cot, Coth1.y>coth, Csch1.y>csch, Acot1.y>acot, Asec1.y>asec, Acsc1.y>acsc, Asech1.y>asech, Acsch1.y>acsch, Acoth1.y>acoth');

// ==== Linear algebra
const hilbert = Array.from({ length: 5 }, (_, i) => Array.from({ length: 5 }, (__, j) => 1 / (i + j + 1)));
const hilbertText = 'hilb(5)';
const product = (id: string, type: string, inputs: string) => B(id, type, {}, `${math}/Product`, { Inputs: inputs, Multiplication: 'Matrix(*)' }, inputs.length === 1 ? ['in'] : ['in1', 'in2'], ['out']);
add('Linear algebra', 'IllConditioned', 'native', 'MatrixSolve and Inverse with MatrixMul on the 5 x 5 Hilbert matrix (condition 4.8e5), Transpose', at('rk4', 0.01, 1, 5, 1e-9), [
  { ...constantMatrix('Hilbert', hilbert), sl: { lib: 'simulink/Sources/Constant', params: { Value: hilbertText, VectorParams1D: 'off' } } }, constantMatrix('Lift', [[1], [0.5], [-0.25], [2], [1]]),
  sine('Wave', 1, 1.5, 0.3), B('Right', 'PRODUCT', { numInputs: 2 }, `${math}/Product`, { Inputs: '**' }, ['in1', 'in2']),
  product('Solve', 'MatrixSolve', '/*'), product('Inverse1', 'Inverse', '/'), product('Times', 'MatrixMul', '**'), B('Turn', 'Transpose', {}, `${math}/Math Function`, { Operator: 'transpose' }, ['in'], ['out']),
  product('Quadratic', 'MatrixMul', '**'),
], 'Lift.out>Right.in1, Wave.out>Right.in2, Hilbert.out>Solve.in1, Right.y>Solve.in2, Hilbert.out>Inverse1.in, Inverse1.out>Times.in1, Right.y>Times.in2, Right.y>Turn.in, Turn.out>Quadratic.in1, Solve.out>Quadratic.in2,'
  + 'Solve.out>solved, Times.out>multiplied, Quadratic.out>quadratic');
add('Linear algebra', 'MovingMatrix', 'equations', 'Determinant of a 3 x 3 matrix that becomes almost singular; MatrixConcat, MatrixMul (MATLAB function det)', at('rk4', 0.01, 1, 3), [
  sine('A', 1, 1), sine('C', 1, 1, 1.0001, 0.4), constant('Two', 2), ...['Row1', 'Row2', 'Row3'].map((id) => mux(id, 3)),
  law('Matrix', 'MatrixConcat', { numInputs: 3, mode: 'multidimensional', axis: 0 }, ['in1', 'in2', 'in3'], ['out'], { outs: [['u', 9]] }),
  law('Det', 'Determinant', {}, ['in'], ['out'], { outs: [['det(reshape(u, 3, 3))', 1]] }),
], 'A.out>Row1.in1, Two.out>Row1.in2, C.out>Row1.in3, C.out>Row2.in1, A.out>Row2.in2, Two.out>Row2.in3, Two.out>Row3.in1, C.out>Row3.in2, A.out>Row3.in3,'
  + 'Row1.y>Matrix.in1, Row2.y>Matrix.in2, Row3.y>Matrix.in3, Matrix.out>Det.in, Det.out>determinant');

// ==== Continuous
add('Continuous', 'LightlyDamped', 'native', 'TRANSFER_FUNCTION of order 4 with damping 0.01 and 0.0005, ZERO_POLE_GAIN with poles from -1 to -200, DERIVATIVE (filtered)', at('rk4', 0.002, 2, 20), [
  step('Jump', 0.1, 0, 1), transferS('Resonance', [3, 0, 500, 2000], [1, 0.12, 425.002, 40.5, 10000]),
  B('Poles', 'ZERO_POLE_GAIN', { zeros: [-0.5, -30], poles: [-1, -8, -200], gain: 40 }, 'Continuous/Zero-Pole', { Zeros: '[-0.5 -30]', Poles: '[-1 -8 -200]', Gain: '40' }),
  sine('Wave', 2, 6), B('Slope', 'DERIVATIVE', { tau: 0.004 }, 'Continuous/Transfer Fcn', { Numerator: '[1 0]', Denominator: '[0.004 1]' }),
], 'Jump.out>Resonance.u, Jump.out>Poles.u, Wave.out>Slope.u, Resonance.y>resonance, Poles.y>poles, Slope.y>slope');
add('Continuous', 'StateSpace', 'native', 'STATE_SPACE: unstable, 3 states, 2 inputs, 2 outputs, direct feedthrough, start values; INTEGRATOR_CONTINUOUS', at('ode5', 0.005, 3, 15), [
  sine('U1', 1, 0.9), sine('U2', 0.5, 3.1, 0.1), mux('Pair', 2),
  B('Plant', 'STATE_SPACE', { A: [[0.4, 6, 0], [-6, 0.4, 1], [0, 0, -40]], B: [[0, 1], [1, 0], [0, 25]], C: [[1, 0, 2], [0, 1, -1]], D: [[0.1, 0], [0, 0.2]], x0: [0.3, -0.2, 1], representation: 'continuous', sampleTime: 0 },
    'Continuous/State-Space', { A: '[0.4 6 0; -6 0.4 1; 0 0 -40]', B: '[0 1; 1 0; 0 25]', C: '[1 0 2; 0 1 -1]', D: '[0.1 0; 0 0.2]', 'InitialCondition|X0': '[0.3 -0.2 1]' }),
  B('Area', 'INTEGRATOR_CONTINUOUS', { initial_condition: -0.75 }, 'Continuous/Integrator', { InitialCondition: '-0.75' }),
], 'U1.out>Pair.in1, U2.out>Pair.in2, Pair.y>Plant.u, U2.out>Area.u, Plant.y>plant, Area.y>area');

// ==== Discrete
const T = 0.01;
add('Discrete', 'DiscreteOrder4', 'native', 'DISCRETE_TRANSFER_FUNCTION of order 4 with poles 0.02 inside the unit circle, INTEGRATOR_DISCRETE trapezoidal, DELAY 7, MOVING_AVERAGE 9', at('rk4', T, 4, 10), [
  sine('Wave', 1, 2.3, 0.2),
  B('Filter', 'DISCRETE_TRANSFER_FUNCTION', { numerator: [0.05, 0.02, -0.03, 0.01], denominator: [1, -2.39, 1.594, 0.1701, -0.36556], sampleTime: T }, 'Discrete/Discrete Transfer Fcn',
    { Numerator: '[0.05 0.02 -0.03 0.01]', Denominator: '[1 -2.39 1.594 0.1701 -0.36556]', SampleTime: num(T) }),
  B('Area', 'INTEGRATOR_DISCRETE', { method: 'tustin', sample_time: T, initial_condition: -0.4 }, 'Discrete/Discrete-Time Integrator', { IntegratorMethod: 'Integration: Trapezoidal', gainval: '1', InitialCondition: '-0.4', SampleTime: num(T) }),
  B('Late', 'DELAY', { delay_length: 7, initial_condition: 0.25, sampleTime: T }, 'Discrete/Delay', { DelayLength: '7', InitialCondition: '0.25', SampleTime: num(T) }),
  B('Mean', 'MOVING_AVERAGE', { window_size: 9 }, 'Discrete/Discrete FIR Filter', { Coefficients: 'ones(1, 9) / 9', InputProcessing: 'Elements as channels (sample based)', SampleTime: num(T) }),
], 'Wave.out>Filter.u, Wave.out>Area.u, Wave.out>Late.u, Wave.out>Mean.u, Filter.y>filter, Area.y>area, Late.y>late, Mean.y>mean');

// ==== Sequential logic and counters: a rising edge of the clock, the reset first
const square = (id: string, amp: number, hertz: number, phase: number) => sine(id, amp, hertz, 0, phase);
const positive = (id: string): XbBlock => B(id, 'RELAY', { switchOn: 0.001, switchOff: -0.001, onValue: 1, offValue: 0 }, 'Discontinuities/Relay', { OnSwitchValue: '0.001', OffSwitchValue: '-0.001', OnOutputValue: '1', OffOutputValue: '0' });
add('Sequential', 'FlipFlops', 'equations', 'DFlipFlop, JKFlipFlop, Register, Counter: rising clock edges, reset, enable, wrap (Unit Delay blocks and their truth tables)', at('rk4', T, 5, 1, 0), [
  square('W1', 1, 4.7, 0.3), square('W2', 1, 1.9, 1), square('W3', 1, 1.13, 2.2), square('W4', 1, 0.17, 2.6), sine('Value', 90, 0.8, 100),
  ...['Clk', 'D', 'J', 'Rst'].map(positive),
  law('Dff', 'DFlipFlop', {}, ['d', 'clk', 'rst'], ['q', 'qbar'], { start: [0, 0], sample: T, stages: [['[(~u(3)) * ((u(2) & ~u(5)) * u(1) + ~(u(2) & ~u(5)) * u(4)); u(2)]', 2]], next: 'u', outs: [['u(1)', 1], ['1 - u(1)', 1]] }),
  law('Jkff', 'JKFlipFlop', {}, ['j', 'k', 'clk', 'rst'], ['q', 'qbar'], { start: [0, 0], sample: T, stages: [['[(~u(4)) * ((u(3) & ~u(6)) * ((u(1) & ~u(5)) | (~u(2) & u(5))) + ~(u(3) & ~u(6)) * u(5)); u(3)]', 2]], next: 'u', outs: [['u(1)', 1], ['1 - u(1)', 1]] }),
  law('Reg', 'Register', { bitWidth: 7 }, ['in', 'clk', 'en', 'rst'], ['out'], { start: [0, 0], sample: T, stages: [['[(~u(4)) * ((u(2) & u(3) & ~u(6)) * mod(fix(u(1)), 128) + ~(u(2) & u(3) & ~u(6)) * u(5)); u(2)]', 2]], next: 'u', outs: [['u(1)', 1]] }),
  law('Count', 'Counter', { maxValue: 3 }, ['clk', 'en', 'rst'], ['out'], { start: [0, 0], sample: T, stages: [['[(~u(3)) * mod(u(4) + (u(1) & u(2) & ~u(5)), 4); u(1)]', 2]], next: 'u', outs: [['u(1)', 1]] }),
], 'W1.out>Clk.u, W2.out>D.u, W3.out>J.u, W4.out>Rst.u, D.y>Dff.d, Clk.y>Dff.clk, Rst.y>Dff.rst, D.y>Jkff.j, J.y>Jkff.k, Clk.y>Jkff.clk, Rst.y>Jkff.rst,'
  + 'Value.out>Reg.in, Clk.y>Reg.clk, J.y>Reg.en, Rst.y>Reg.rst, Clk.y>Count.clk, J.y>Count.en, Rst.y>Count.rst,'
  + 'Dff.q>d_q, Dff.qbar>d_qbar, Jkff.q>jk_q, Reg.out>register, Count.out>count');

// ==== Discontinuities
add('Discontinuities', 'RelayOscillator', 'native', 'RELAY in a closed loop with two Integrators (self-oscillation), DEADZONE, SATURATION, RATE_LIMITER at its limit', at('ode3', 0.005, 4, 10), [
  step('Target', 0, 0.8, 0.8), sum('Error', '+-'), B('Switch', 'RELAY', { switchOn: 0.05, switchOff: -0.05, onValue: 4, offValue: -3 }, 'Discontinuities/Relay', { OnSwitchValue: '0.05', OffSwitchValue: '-0.05', OnOutputValue: '4', OffOutputValue: '-3' }),
  sum('Damped', '+-'), integrator('Speed', 0), integrator('Position', 0), sine('Wave', 2, 1.7),
  B('Dead', 'DEADZONE', { lowerLimit: -0.7, upperLimit: 0.35 }, 'Discontinuities/Dead Zone', { LowerValue: '-0.7', UpperValue: '0.35' }), B('Limit', 'SATURATION', { lowerLimit: -0.9, upperLimit: 1.3 }, 'Discontinuities/Saturation', { LowerLimit: '-0.9', UpperLimit: '1.3' }),
  B('Rate', 'RATE_LIMITER', { risingSlewRate: 9, fallingSlewRate: -6, initialCondition: 0 }, 'Discontinuities/Rate Limiter', { risingSlewLimit: '9', fallingSlewLimit: '-6', SampleTimeMode: 'inherited', InitialCondition: '0' }),
], 'Target.out>Error.in1, Position.out>Error.in2, Error.out>Switch.u, Switch.y>Damped.in1, Speed.out>Damped.in2, Damped.out>Speed.in, Speed.out>Position.in, Wave.out>Dead.u, Wave.out>Limit.u, Wave.out>Rate.u,'
  + 'Position.out>position, Speed.out>speed, Switch.y>relay, Dead.y>dead, Limit.y>limit, Rate.y>rate');

// ==== Lookup tables, uneven breakpoints
const points = [-2, -1.9, -0.5, 0, 0.1, 1.2, 2]; const values1 = [3, -4, 1.5, 0, 7, -2, 6]; const rows = [-1, 0.2, 0.9, 2]; const columns = [0, 0.05, 1, 3];
const table2 = [[1, 4, -2, 6], [0.5, -3, 8, 2], [7, 7.5, -1, 0], [-4, 3, 5, 9]];
const interpolation = (interp: string, extrap: string) => ({ InterpMethod: interp, ExtrapMethod: extrap });
const lookup1 = (id: string, interp: string, extrap: string) => B(id, 'LOOKUP_1D', { Table: values1, BreakpointsForDimension1: points, ...interpolation(interp, extrap) }, 'Lookup Tables/1-D Lookup Table',
  { Table: row(values1), BreakpointsForDimension1: row(points), ...interpolation(interp, extrap) }, ['u1']);
add('Lookup tables', 'Lookup1D', 'native', 'LOOKUP_1D with uneven breakpoints: linear with linear extrapolation, linear with clipping, Nearest, Flat', at('rk4', 0.01, 1, 2, 1e-12), [
  sine('Wave', 2.7, 1.1), lookup1('Linear', 'Linear point-slope', 'Linear'), lookup1('Clip', 'Linear point-slope', 'Clip'), lookup1('Near', 'Nearest', 'Clip'), lookup1('Below', 'Flat', 'Clip'),
], 'Wave.out>Linear.u1, Wave.out>Clip.u1, Wave.out>Near.u1, Wave.out>Below.u1, Linear.y>linear, Clip.y>clip, Near.y>nearest, Below.y>flat');
const cube = Array.from({ length: 2 }, (_, i) => Array.from({ length: 3 }, (__, j) => Array.from({ length: 2 }, (___, k) => (i * 7 + j * j * 3 - k * 5) * (k + 1) - i * j)));
const cubeText = `reshape([${[0, 1].flatMap((k) => [0, 1, 2].flatMap((j) => [0, 1].map((i) => cube[i][j][k]))).join(' ')}], [2 3 2])`;
const prelookup = (id: string, data: number[]) => B(id, 'PRELOOKUP', { BreakpointsData: data, ExtrapMethod: 'Linear' }, 'Lookup Tables/Prelookup', { BreakpointsData: row(data), ExtrapMethod: 'Linear' }, ['u'], ['k', 'f']);
add('Lookup tables', 'LookupND', 'native', 'LOOKUP_2D and LOOKUP_ND (3-D) with linear extrapolation, PRELOOKUP with INTERP_PRELOOKUP', at('rk4', 0.01, 1, 2, 1e-12), [
  sine('X', 2.2, 1.1, 0.4), sine('Y', 2, 1.7, 1.4), sine('Z', 1.4, 0.8, 0.3),
  B('Two', 'LOOKUP_2D', { Table: table2, BreakpointsForDimension1: rows, BreakpointsForDimension2: columns, ...interpolation('Linear point-slope', 'Linear') }, 'Lookup Tables/2-D Lookup Table',
    { Table: matrix(table2), BreakpointsForDimension1: row(rows), BreakpointsForDimension2: row(columns), ...interpolation('Linear point-slope', 'Linear') }, ['u1', 'u2']),
  B('Three', 'LOOKUP_ND', { NumberOfTableDimensions: 3, Table: cube, BreakpointsForDimension1: [-1, 1.5], BreakpointsForDimension2: [0, 0.4, 3], BreakpointsForDimension3: [-0.5, 1], ...interpolation('Linear point-slope', 'Linear') }, 'Lookup Tables/n-D Lookup Table',
    { NumberOfTableDimensions: '3', Table: cubeText, BreakpointsForDimension1: '[-1 1.5]', BreakpointsForDimension2: '[0 0.4 3]', BreakpointsForDimension3: '[-0.5 1]', ...interpolation('Linear point-slope', 'Linear') }, ['u1', 'u2', 'u3']),
  prelookup('Row', rows), prelookup('Column', columns),
  B('Shared', 'INTERP_PRELOOKUP', { NumberOfTableDimensions: 2, Table: table2, ...interpolation('Linear point-slope', 'Linear') }, 'Lookup Tables/Interpolation Using Prelookup',
    { NumberOfTableDimensions: '2', Table: matrix(table2), ...interpolation('Linear point-slope', 'Linear') }, ['k1', 'f1', 'k2', 'f2']),
], 'X.out>Two.u1, Y.out>Two.u2, X.out>Three.u1, Y.out>Three.u2, Z.out>Three.u3, X.out>Row.u, Y.out>Column.u, Row.k>Shared.k1, Row.f>Shared.f1, Column.k>Shared.k2, Column.f>Shared.f2,'
  + 'Two.y>two, Three.y>three, Shared.y>shared, Row.k>index, Row.f>fraction');

// ==== Control: PID in closed loops that reach their limits
interface Pid { Kp: number; Ki: number; Kd: number; N: number; beta?: number; gamma?: number; min: number; max: number }
const METHODS = { forward_euler: 'Forward Euler', backward_euler: 'Backward Euler', tustin: 'Trapezoidal' } as const;
const pid = (id: string, p: Pid, method?: keyof typeof METHODS): XbBlock => {
  const two = p.beta !== undefined; const limited = p.max < 1000;
  return B(id, two ? 'PID_CONTROLLER' : 'PID_BASIC', { ...p, mode: 'PID', method: method ?? 'forward_euler', sampleTime: method ? T : 0 },
    `${method ? 'Discrete/Discrete ' : 'Continuous/'}PID Controller${two ? ' (2DOF)' : ''}`, {
      Controller: 'PID', Form: 'Parallel', P: num(p.Kp), I: num(p.Ki), D: num(p.Kd), N: num(p.N), ...(two ? { b: num(p.beta!), c: num(p.gamma!) } : {}),
      ...(limited ? { LimitOutput: 'on', UpperSaturationLimit: num(p.max), LowerSaturationLimit: num(p.min), AntiWindupMode: 'clamping' } : {}),
      ...(method ? { TimeDomain: 'Discrete-time', SampleTime: num(T), IntegratorMethod: METHODS[method], FilterMethod: METHODS[method] } : {}),
    }, two ? ['r', 'y'] : ['e'], ['u']);
};
add('Control', 'PidDiscreteLoop', 'native', 'PID_CONTROLLER (sampled, forward Euler, limits with clamping) with an unstable plant that runs continuously', at('rk4', T, 4, 8), [
  step('Target', 0.2, 0, 2), pid('Pid', { Kp: 14, Ki: 22, Kd: 1.2, N: 60, beta: 0.7, gamma: 0.2, min: -9, max: 11 }, 'forward_euler'), transferS('Plant', [4], [1, 1.5, -2]),
], 'Target.out>Pid.r, Plant.y>Pid.y, Pid.u>Plant.u, Plant.y>plant, Pid.u>control');
add('Control', 'PidContinuousLoop', 'native', 'PID_CONTROLLER (continuous, limits with clamping, filter N = 80) with a plant of order 3, solver ode4', at('rk4', 0.005, 4, 16), [
  step('Target', 0.2, 0, 1.5), pid('Pid', { Kp: 5, Ki: 6, Kd: 0.9, N: 80, beta: 0.9, gamma: 0, min: -2, max: 3 }), transferS('Plant', [6], [1, 5, 6, 1]),
], 'Target.out>Pid.r, Plant.y>Pid.y, Pid.u>Plant.u, Plant.y>plant, Pid.u>control');
add('Control', 'PidBasic', 'native', 'PID_BASIC: backward Euler and trapezoidal with a fast filter (N T > 1)', at('rk4', T, 2, 5), [
  sine('Wave', 1, 3.1, 0.1), pid('Backward', { Kp: 0.9, Ki: 20, Kd: 0.3, N: 150, min: -1e6, max: 1e6 }, 'backward_euler'), pid('Trapez', { Kp: 1.4, Ki: 35, Kd: 0.2, N: 150, min: -1e6, max: 1e6 }, 'tustin'),
], 'Wave.out>Backward.e, Wave.out>Trapez.e, Backward.u>backward, Trapez.u>trapezoidal');

// ==== Drive control. x(3) is 0 in the first step only: no time has passed yet.
const limitTo = (text: string, limit: number) => `min(${limit}, max(-${limit}, ${text}))`;
add('Drive control', 'DriveControllers', 'equations', 'CURRENT_CONTROLLER_DQ with the current limit, SPEED_CONTROLLER in saturation, MTPA_CONTROLLER (its torque equation solved with fzero)', at('rk4', 0.001, 0.4, 8), [
  sine('A', 60, 3), sine('C', 70, 5, 10, 1), sine('Id', 20, 7), sine('Iq', 30, 4, 5), sine('Speed', 40, 2, 100), step('Wanted', 0.05, 90, 130), sine('Torque', 25, 4),
  law('Current', 'CURRENT_CONTROLLER_DQ', { Kp_d: 1.5, Ki_d: 40, Kp_q: 2, Ki_q: 65, iMax: 50 }, ['id_ref', 'iq_ref', 'id', 'iq'], ['vd', 'vq'], { start: [0, 0, 0], sample: 0.001,
    stages: [['[u(1:2) * min(1, 50 / norm(u(1:2))) - u(3:4); u(5:7)]', 5], ['[u(1:2); u(3:4) + 0.001 * u(5) * u(1:2)]', 4]], next: '[u(3:4); 1]', outs: [['1.5 * u(1) + 40 * u(3)', 1], ['2 * u(2) + 65 * u(4)', 1]] }),
  law('Outer', 'SPEED_CONTROLLER', { Kp: 0.5, Ki: 12, maxIq: 18 }, ['speed_ref', 'speed_actual'], ['iq_ref'], { start: [0, 0], sample: 0.001,
    stages: [['[u(1) - u(2); u(3) + 0.001 * u(4) * (u(1) - u(2))]', 2]], next: '[u(2); 1]', outs: [[limitTo('0.5 * u(1) + 12 * u(2)', 18), 1]] }),
  // Largest torque for a current: the derivative of the torque along the current circle is zero, 0.01 (id^2 - iq^2) - 0.1 id = 0 with Lq - Ld = 0.01.
  law('Mtpa', 'MTPA_CONTROLLER', { Ld: 0.01, Lq: 0.02, psi_m: 0.1, P: 2 }, ['te_ref'], ['id_ref', 'iq_ref'], {
    stages: [['[fzero(@(q) 3 * q * (0.1 - 0.01 * (0.1 - sqrt(0.01 + 4e-4 * q^2)) / 0.02) - abs(u), [0 1 + abs(u) / 0.3], optimset(\'TolX\', 1e-15)); u]', 2]],
    outs: [['(0.1 - sqrt(0.01 + 4e-4 * u(1)^2)) / 0.02', 1], ['sign(u(2)) * u(1)', 1]] }),
], 'A.out>Current.id_ref, C.out>Current.iq_ref, Id.out>Current.id, Iq.out>Current.iq, Wanted.out>Outer.speed_ref, Speed.out>Outer.speed_actual, Torque.out>Mtpa.te_ref,'
  + 'Current.vd>vd, Current.vq>vq, Outer.iq_ref>speed_iq, Mtpa.id_ref>mtpa_id, Mtpa.iq_ref>mtpa_iq');

// ==== Transformations and modulation
add('Frames and PWM', 'FramesModulation', 'equations', 'CLARKE_TRANSFORM, PARK_TRANSFORM, INVERSE_PARK, SVPWM_CORE up to overmodulation, ZERO_SEQUENCE_INJECTION', at('rk4', 0.0005, 0.1, 3), [
  sine('A', 210, 31), sine('Bb', 210, 31, 0, -2.0943951), sine('Cc', 210, 31, 0, 2.0943951), sine('Angle', 9, 11, 2),
  law('Clarke', 'CLARKE_TRANSFORM', {}, ['ia', 'ib', 'ic'], ['alpha', 'beta'], { outs: [['u(1)', 1], ['(u(1) + 2 * u(2)) / sqrt(3)', 1]] }),
  law('Park', 'PARK_TRANSFORM', {}, ['alpha', 'beta', 'theta'], ['id', 'iq'], { outs: [['real(complex(u(1), u(2)) * exp(-1i * u(3)))', 1], ['imag(complex(u(1), u(2)) * exp(-1i * u(3)))', 1]] }),
  law('Back', 'INVERSE_PARK', {}, ['vd', 'vq', 'theta'], ['alpha', 'beta'], { outs: [['real(complex(u(1), u(2)) * exp(1i * u(3)))', 1], ['imag(complex(u(1), u(2)) * exp(1i * u(3)))', 1]] }),
  // [cos; sin] of the two edges of the sector, solved for the two times (volt seconds), then limited to the period.
  law('Vectors', 'SVPWM_CORE', { Ts: 0.0001, Vdc: 340 }, ['v_alpha', 'v_beta'], ['sector', 't1', 't2', 't0'], {
    stages: [['[floor(mod(atan2(u(2), u(1)), 2 * pi) / (pi / 3)) + 1; u]', 3], ['[u(1); [cos((u(1) - 1) * pi / 3) cos(u(1) * pi / 3); sin((u(1) - 1) * pi / 3) sin(u(1) * pi / 3)] \\ u(2:3) * 1e-4 / (2 / 3 * 340)]', 3],
      ['[u(1); u(2:3) * min(1, 1e-4 / sum(u(2:3)))]', 3]],
    outs: [['u(1)', 1], ['u(2)', 1], ['u(3)', 1], ['1e-4 - u(2) - u(3)', 1]] }),
  law('Zero', 'ZERO_SEQUENCE_INJECTION', {}, ['va', 'vb', 'vc'], ['va_mod', 'vb_mod', 'vc_mod'], { outs: ['u(1)', 'u(2)', 'u(3)'].map((text): Expression => [`${text} - (max(u) + min(u)) / 2`, 1]) }),
], 'A.out>Clarke.ia, Bb.out>Clarke.ib, Cc.out>Clarke.ic, Clarke.alpha>Park.alpha, Clarke.beta>Park.beta, Angle.out>Park.theta, Park.id>Back.vd, Park.iq>Back.vq, Angle.out>Back.theta,'
  + 'Back.alpha>Vectors.v_alpha, Back.beta>Vectors.v_beta, A.out>Zero.va, Bb.out>Zero.vb, Cc.out>Zero.vc,'
  + 'Park.id>id, Park.iq>iq, Back.beta>beta, Vectors.sector>sector, Vectors.t1>t1, Vectors.t2>t2, Vectors.t0>t0, Zero.vb_mod>zero_sequence');

// ==== Motor: flux linkages as states (the block uses currents and rotor fluxes: the same machine in other coordinates)
const supply = (): XbBlock[] => [sine('A', 311, 50), sine('Bb', 311, 50, 0, -2 * Math.PI / 3), sine('Cc', 311, 50, 0, 2 * Math.PI / 3), step('Load', 0.2503, 0, 15)];
const motor = (): XbBlock => law('Motor', 'AC_INDUCTION_MOTOR', { Rs: 0.45, Ls: 0.12, Rr: 0.42, Lr: 0.121, Lm: 0.112, P: 2, J: 0.02, B: 0.003 }, ['va', 'vb', 'vc', 'tl'], ['ia', 'ib', 'ic', 'omega', 'theta', 'te'], {
  start: [0, 0, 0, 0, 0, 0],
  // 0.001976 = Ls Lr - Lm^2; u: va vb vc load | stator flux (2), rotor flux (2), speed, angle | stator current (2), rotor current (2), torque
  stages: [['[u; (0.121 * u(5:6) - 0.112 * u(7:8)) / 0.001976; (0.12 * u(7:8) - 0.112 * u(5:6)) / 0.001976]', 14], ['[u; 3 * (u(5) * u(12) - u(6) * u(11))]', 15]],
  next: '[(2 * u(1) - u(2) - u(3)) / 3 - 0.45 * u(11); (u(2) - u(3)) / sqrt(3) - 0.45 * u(12); -0.42 * u(13) - 2 * u(9) * u(8); -0.42 * u(14) + 2 * u(9) * u(7); (u(15) - u(4) - 0.003 * u(9)) / 0.02; u(9)]',
  outs: [['u(11)', 1], ['-u(11) / 2 + sqrt(3) / 2 * u(12)', 1], ['-u(11) / 2 - sqrt(3) / 2 * u(12)', 1], ['u(9)', 1], ['u(10)', 1], ['u(15)', 1]] });
const supplyWires = 'A.out>Motor.va, Bb.out>Motor.vb, Cc.out>Motor.vc, Load.out>Motor.tl,';
add('Motor', 'InductionMotor', 'equations', 'AC_INDUCTION_MOTOR from standstill at 50 Hz with a load step (flux linkage equations)', at('rk4', 0.0002, 0.4, 40, 1e-9), [...supply(), motor()],
  `${supplyWires} Motor.ia>ia, Motor.omega>speed, Motor.theta>angle, Motor.te>torque`);
add('Motor', 'InductionMotorPhases', 'equations', 'AC_INDUCTION_MOTOR: the currents of the phases b and c, ib = -i_alpha / 2 + sqrt(3) / 2 i_beta', at('rk4', 0.0002, 0.4, 40, 1e-9), [...supply(), motor()],
  `${supplyWires} Motor.ib>ib, Motor.ic>ic`);
add('Motor', 'FluxObserver', 'equations', 'IM_FLUX_OBSERVER with changing speed and frequency (rotor flux equations)', at('rk4', 0.001, 0.5, 10), [
  sine('Ia', 30, 47), sine('Ib', 30, 47, 0, -2 * Math.PI / 3), sine('Speed', 60, 1.3, 90),
  law('Observer', 'IM_FLUX_OBSERVER', { Lm: 0.112, Lr: 0.121, Rr: 0.42, P: 2 }, ['ia', 'ib', 'omega'], ['theta', 'psi_r'], { start: [0.001, 0],
    next: '[u(1); (u(1) + 2 * u(2)) / sqrt(3)] * 0.112 * 0.42 / 0.121 - 0.42 / 0.121 * u(4:5) + 2 * u(3) * [-u(5); u(4)]', outs: [['atan2(u(5), u(4))', 1], ['norm(u(4:5))', 1]] }),
], 'Ia.out>Observer.ia, Ib.out>Observer.ib, Speed.out>Observer.omega, Observer.psi_r>flux, Observer.theta>flux_angle');

// ==== Signal processing
add('Signal processing', 'ContinuousFilters', 'native', 'LOW_PASS_FILTER and HIGH_PASS_FILTER (continuous) near the stability limit of the step, solver ode5', at('ode5', 0.002, 0.6, 6), [
  sine('Wave', 1, 11, 0.4), B('Low', 'LOW_PASS_FILTER', { fc: 150, sampleTime: 0 }, 'Continuous/Transfer Fcn', { Numerator: '1', Denominator: '[1/(2*pi*150) 1]' }),
  B('High', 'HIGH_PASS_FILTER', { fc: 90, sampleTime: 0 }, 'Continuous/Transfer Fcn', { Numerator: '[1/(2*pi*90) 0]', Denominator: '[1/(2*pi*90) 1]' }),
], 'Wave.out>Low.u, Wave.out>High.u, Low.y>low, High.y>high');
/** u: input, measurement | state (2), covariance (4). Stage 1 adds the gain (9:10), stage 2 the corrected state (11:12). */
const estimator = (id: string, type: string, params: Params, C: string, h: string, F: string, f: string): XbBlock => law(id, type, params, ['u', 'y_meas'], type === 'KALMAN_FILTER' ? ['x_hat', 'y_hat'] : ['x_hat', 'y_hat'], {
  start: [0, 0, 2, 0, 0, 1], sample: T,
  stages: [[`[u; reshape(u(5:8), 2, 2) * ${C}' / (${C} * reshape(u(5:8), 2, 2) * ${C}' + 0.04)]`, 10], [`[u; u(3:4) + u(9:10) * (u(2) - ${h})]`, 12]],
  next: `[${f}; reshape(${F} * (eye(2) - u(9:10) * ${C}) * reshape(u(5:8), 2, 2) * ${F}' + [2e-4 0; 0 3e-3], 4, 1)]`, outs: [['u(11:12)', 2], [h.replace('u(3:4)', 'u(11:12)'), 1]] });
add('Signal processing', 'KalmanFilter', 'equations', 'KALMAN_FILTER with 2 states (matrix Riccati recursion in Unit Delay blocks)', at('rk4', T, 2, 5, 1e-9), [
  sine('Push', 3, 0.7), sine('Measured', 1.2, 1.9, 0.5),
  estimator('Kalman', 'KALMAN_FILTER', { A: [[1, 0.01], [-0.2, 0.97]], B: [[0.00005], [0.01]], C: [[1, 0.1]], Q: [[2e-4, 0], [0, 3e-3]], R: [[0.04]], P0: [[2, 0], [0, 1]] },
    '[1 0.1]', '[1 0.1] * u(3:4)', '[1 0.01; -0.2 0.97]', '[1 0.01; -0.2 0.97] * u(11:12) + [5e-5; 0.01] * u(1)'),
], 'Push.out>Kalman.u, Measured.out>Kalman.y_meas, Kalman.x_hat>state, Kalman.y_hat>output');

// ==== Routing and data types
add('Routing', 'IntegerConversion', 'native', 'DATA_TYPE_CONVERSION to int8 and int16: Convergent, Zero, Nearest, Ceiling, wrap and saturate; SWITCH_CASE', at('rk4', 0.01, 2, 2, 0), [
  sine('Wave', 300, 0.9, 0.5), clock('Time'), constant('Half', 2.5), times('Halves', 2),
  ...([['Wrap', 'int8', 'zero', 'wrap', 'Zero'], ['Limit', 'int8', 'convergent', 'saturate', 'Convergent'], ['Near', 'int16', 'nearest', 'saturate', 'Nearest'], ['Up', 'uint8', 'ceiling', 'wrap', 'Ceiling']] as const).map(([id, type, rounding, overflow, name]): XbBlock =>
    ({ id, type: 'DATA_TYPE_CONVERSION', params: { output_type: type, rounding, overflow }, ins: ['u'], outs: ['y'], sl: { parts: [
      { id: 'convert', lib: 'simulink/Signal Attributes/Data Type Conversion', params: { OutDataTypeStr: type, RndMeth: name, SaturateOnIntegerOverflow: logic(overflow === 'saturate') } },
      { id: 'double', lib: 'simulink/Signal Attributes/Data Type Conversion', params: { OutDataTypeStr: 'double' } }], lines: [['in/1', 'convert/1'], ['convert/1', 'double/1'], ['double/1', 'out/1']] } })),
  gain('Slow', 1.4), sum('Select', '++'), constant('First', 1), B('Case', 'SWITCH_CASE', { numCases: 3 }, 'Signal Routing/Multiport Switch', { Inputs: '3', DataPortOrder: 'One-based contiguous' }, ['sel', 'in1', 'in2', 'in3']),
], 'Time.clk>Halves.in1, Half.out>Halves.in2, Wave.out>Wrap.u, Halves.y>Limit.u, Wave.out>Near.u, Wave.out>Up.u, Time.clk>Slow.u, Slow.y>Select.in1, First.out>Select.in2, Select.out>Case.sel, Wave.out>Case.in1, Time.clk>Case.in2, Halves.y>Case.in3,'
  + 'Wrap.y>wrap, Limit.y>limit, Near.y>near, Up.y>up, Case.y>case');
add('Routing', 'FixedPointConversion', 'native', 'DATA_TYPE_CONVERSION to fixdt(1,16,8), Convergent, saturate (needs a Fixed-Point Designer license in MATLAB)', at('rk4', 0.01, 1, 2, 0), [
  sine('Wave', 140, 0.9, 0.5), { id: 'Fixed', type: 'DATA_TYPE_CONVERSION', params: { output_type: 'fixed_point', wordLength: 16, fractionLength: 8, rounding: 'convergent', overflow: 'saturate' }, ins: ['u'], outs: ['y'], sl: { parts: [
    { id: 'convert', lib: 'simulink/Signal Attributes/Data Type Conversion', params: { OutDataTypeStr: 'fixdt(1,16,8)', RndMeth: 'Convergent', SaturateOnIntegerOverflow: 'on' } },
    { id: 'double', lib: 'simulink/Signal Attributes/Data Type Conversion', params: { OutDataTypeStr: 'double' } }], lines: [['in/1', 'convert/1'], ['convert/1', 'double/1'], ['double/1', 'out/1']] } },
], 'Wave.out>Fixed.u, Fixed.y>fixed');

// ==== Fuzzy logic: the default rule base of the block, min / max, centroid over 101 points
add('Fuzzy logic', 'FuzzyInference', 'equations', 'FUZZY_INFERENCE_SYSTEM (Mamdani, 15 rules, centroid), FUZZY_MF_GAUSSMF, FUZZY_MF_SIGMF', at('rk4', 0.01, 1, 2), [
  sine('Error', 2.9, 1.1), sine('Change', 2.8, 1.7, 0, 0.5),
  law('Fuzzy', 'FUZZY_INFERENCE_SYSTEM', {}, ['x1', 'x2'], ['y'], {
    stages: [['[max(0, (-1 - u(1)) / 2); max(0, min((u(1) + 3) / 2, -u(1))); max(0, 1 - abs(u(1))); max(0, min(u(1), (3 - u(1)) / 2)); max(0, (u(1) - 1) / 2); max(0, -u(2) / 3); max(0, 1 - abs(u(2))); max(0, u(2) / 3)]', 8],
      ['reshape(min(repmat(u(6:8), 1, 5), repmat(u(1:5)\', 3, 1)), 15, 1)', 15],
      ['max(min(repmat(u, 1, 101), max(0, 1 - abs(repmat(linspace(-1, 1, 101), 15, 1) - repmat([0 0 1 0 1 2 1 2 2 2 3 3 3 4 4]\' / 2 - 1, 1, 101)) / 0.5)), [], 1)\'', 101]],
    outs: [['linspace(-1, 1, 101) * u / sum(u)', 1]] }),
  law('Gauss', 'FUZZY_MF_GAUSSMF', { sigma: 0.35, c: 0.4 }, ['x'], ['mu'], { outs: [['exp(-((u - 0.4) / 0.35)^2 / 2)', 1]] }),
  law('Sigmoid', 'FUZZY_MF_SIGMF', { a: 9, c: -0.3 }, ['x'], ['mu'], { outs: [['1 / (1 + exp(-9 * (u + 0.3)))', 1]] }),
], 'Error.out>Fuzzy.x1, Change.out>Fuzzy.x2, Error.out>Gauss.x, Error.out>Sigmoid.x, Fuzzy.y>inference, Gauss.mu>gauss, Sigmoid.mu>sigmoid');

// ==== The solvers and the loop solver, with GAIN, PRODUCT, Sum, Integrator
const lorenz = (): XbBlock[] => [integrator('X', 1), integrator('Y', 1), integrator('Z', 20), sum('YX', '+-'), gain('Ten', 10), constant('Rho', 28), sum('RhoZ', '+-'), times('XR'), sum('DY', '+-'), times('XY'), gain('Beta', 8 / 3), sum('DZ', '+-')];
const lorenzWires = 'Y.out>YX.in1, X.out>YX.in2, YX.out>Ten.u, Ten.y>X.in, Rho.out>RhoZ.in1, Z.out>RhoZ.in2, X.out>XR.in1, RhoZ.out>XR.in2, XR.y>DY.in1, Y.out>DY.in2, DY.out>Y.in, X.out>XY.in1, Y.out>XY.in2, XY.y>DZ.in1, Z.out>Beta.u, Beta.y>DZ.in2, DZ.out>Z.in, X.out>x, Z.out>z';
for (const [solver, name] of [['euler', 'ode1'], ['ode2', 'ode2'], ['ode3', 'ode3'], ['rk4', 'ode4'], ['ode5', 'ode5']] as const) {
  add('Solvers', `Lorenz_${name}`, 'native', `Solver ${name}: the Lorenz system (chaotic: every difference grows)`, at(solver, 0.005, 3, 15, 1e-9), lorenz(), lorenzWires);
}
const vanDerPol = (mu: number): XbBlock[] => [integrator('X', 2), integrator('V', 0), times('XX'), constant('One', 1), sum('Damp', '+-'), times('DV'), gain('Mu', mu), sum('Force', '+-')];
const vanDerPolWires = 'V.out>X.in, X.out>XX.in1, X.out>XX.in2, One.out>Damp.in1, XX.y>Damp.in2, Damp.out>DV.in1, V.out>DV.in2, DV.y>Mu.u, Mu.y>Force.in1, X.out>Force.in2, Force.out>V.in, X.out>x, V.out>v';
add('Solvers', 'VanDerPol_ode14x', 'native', 'Solver ode14x (extrapolation order 4, one Newton iteration): Van der Pol, mu = 5', at('ode14x', 0.01, 8, 20, 1e-9), vanDerPol(5), vanDerPolWires);
add('Solvers', 'VanDerPol_newton2', 'native', 'Solver ode14x with extrapolation order 3 and two Newton iterations: Van der Pol, mu = 5', { ...at('ode14x', 0.01, 8, 20, 1e-9), implicit: [3, 2] }, vanDerPol(5), vanDerPolWires);
add('Solvers', 'VanDerPol_ode45', 'native', 'Solver ode45, relative tolerance 1e-10: Van der Pol, mu = 5', { ...at('ode45', 0.05, 8, 4, 1e-7), relTol: 1e-10 }, vanDerPol(5), vanDerPolWires);
add('Solvers', 'VanDerPol_ode23tb', 'native', 'Solver ode23tb, relative tolerance 1e-8: stiff Van der Pol, mu = 100', { ...at('ode23tb', 0.5, 60, 3, 1e-5), relTol: 1e-8 }, vanDerPol(100), vanDerPolWires);
// Where in a step a discontinuous block changes: the time or the threshold lies inside a step, and an Integrator adds it up.
const jump = (): XbBlock[] => [step('Jump', 0.1037, 0, 2), sum('Error', '+-'), integrator('State', 0.5), gain('Rate', 9)];
const jumpWires = 'Jump.out>Error.in1, State.out>Error.in2, Error.out>Rate.u, Rate.y>State.in, State.out>state';
add('Solvers', 'StepInside_ode14x', 'native', 'Step inside a step of the solver ode14x', at('ode14x', 0.01, 0.6, 2, 1e-9), jump(), jumpWires);
add('Solvers', 'StepInside_order2', 'native', 'Step inside a step of the solver ode14x with extrapolation order 2', { ...at('ode14x', 0.01, 0.6, 2, 1e-9), implicit: [2, 1] }, jump(), jumpWires);
add('Solvers', 'StepInside_newton2', 'native', 'Step inside a step of the solver ode14x with two Newton iterations', { ...at('ode14x', 0.01, 0.6, 2, 1e-9), implicit: [4, 2] }, jump(), jumpWires);
add('Solvers', 'StepInside_ode45', 'native', 'Step inside a step of the solver ode45 (the step time is located), relative tolerance 1e-10', { ...at('ode45', 0.01, 0.6, 2, 1e-8), relTol: 1e-10 }, jump(), jumpWires);
const threshold = (name: string, title: string, block: XbBlock) => add('Solvers', name, 'native', title, at('rk4', 0.01, 1, 2, 1e-9), [sine('Wave', 2, 1.3, 0.1), block, integrator('Sum', 0)],
  `Wave.out>${block.id}.${block.ins[0]}, ${block.id}.y>Sum.in, Sum.out>sum`);
threshold('SaturationInside', 'SATURATION: the limit is reached inside a step, integrated with ode4', B('Limit', 'SATURATION', { lowerLimit: -0.9, upperLimit: 1.3 }, 'Discontinuities/Saturation', { LowerLimit: '-0.9', UpperLimit: '1.3' }));
threshold('DeadzoneInside', 'DEADZONE: the limit is reached inside a step, integrated with ode4', B('Dead', 'DEADZONE', { lowerLimit: -0.7, upperLimit: 0.35 }, 'Discontinuities/Dead Zone', { LowerValue: '-0.7', UpperValue: '0.35' }));
add('Solvers', 'SwitchInside', 'native', 'SWITCH: the threshold is reached inside a step, integrated with ode4', at('rk4', 0.01, 1, 2, 1e-9), [sine('Wave', 2, 1.3, 0.1), constant('One', 1), constant('Two', -2),
  B('Side', 'SWITCH', { threshold: 0.45, criteria: '>=' }, 'Signal Routing/Switch', { Criteria: 'u2 >= Threshold', Threshold: '0.45' }, ['u1', 'ctrl', 'u2']), integrator('Sum', 0)],
'One.out>Side.u1, Wave.out>Side.ctrl, Two.out>Side.u2, Side.y>Sum.in, Sum.out>sum');
add('Solvers', 'RelayInside', 'native', 'RELAY: the threshold is reached inside a step, integrated with ode4', at('rk4', 0.01, 1, 2, 1e-9), [sine('Wave', 2, 1.3, 0.1), positive('Relay1'), integrator('Sum', 0)], 'Wave.out>Relay1.u, Relay1.y>Sum.in, Sum.out>sum');
add('Solvers', 'AlgebraicLoop', 'native', 'Algebraic loop y = u - 3 tanh(y) (repeated substitution does not converge) with SUM_JUNCTION', at('rk4', 0.01, 1, 2, 1e-6), [
  sine('Wave', 4, 1.3, 0.2), { ...sum('Loop', '+-'), type: 'SUM_JUNCTION' }, trigonometry('Tanh1', 'TANH', 'tanh'), gain('Three', 3),
], 'Wave.out>Loop.in1, Loop.out>Tanh1.u, Tanh1.y>Three.u, Three.y>Loop.in2, Loop.out>loop');

// ==== Values that Simulink accepts without a message: 0.2 s with a good value, then the special one
const SPECIAL = 'Special values';
const later = (id: string, before: XbBlock, after: XbBlock): XbBlock[] => [before, after,
  B(id, 'SWITCH', { threshold: 0.5, criteria: '>=' }, 'Signal Routing/Switch', { Criteria: 'u2 >= Threshold', Threshold: '0.5' }, ['u1', 'ctrl', 'u2'])];
const laterWires = (id: string, before: string, after: string): string => `${after}.out>${id}.u1, When.out>${id}.ctrl, ${before}.out>${id}.u2`;
const special = (name: string, title: string, blocks: XbBlock[], wires: string) => add(SPECIAL, name, 'native', title, at('rk4', 0.05, 0.5, 1), blocks, wires);
const toType = (id: string, type: 'int8' | 'uint8' | 'boolean', overflow: 'saturate' | 'wrap'): XbBlock => B(id, 'DATA_TYPE_CONVERSION', { output_type: type, rounding: 'floor', overflow }, 'Signal Attributes/Data Type Conversion',
  { OutDataTypeStr: type, RndMeth: 'Floor', SaturateOnIntegerOverflow: logic(overflow === 'saturate') });
for (const [name, value] of [['Nan', NaN], ['Inf', Infinity], ['MinusInf', -Infinity]] as const) {
  special(`Convert${name}`, `DATA_TYPE_CONVERSION of ${num(value)} to int8 (saturate, wrap) and uint8 (saturate)`, [step('When', 0.2, 0, 1), ...later('Pick', constant('Good', 3), constant('Special', value)),
    toType('Limit', 'int8', 'saturate'), toType('Wrap', 'int8', 'wrap'), toType('Positive', 'uint8', 'saturate')],
  `${laterWires('Pick', 'Good', 'Special')}, Pick.y>Limit.u, Pick.y>Wrap.u, Pick.y>Positive.u, Limit.y>int8_saturate, Wrap.y>int8_wrap, Positive.y>uint8_saturate`);
}
special('ConvertNanBoolean', 'DATA_TYPE_CONVERSION of NaN to boolean', [step('When', 0.2, 0, 1), ...later('Pick', constant('Good', 0), constant('Special', NaN)), toType('Truth', 'boolean', 'wrap')],
  `${laterWires('Pick', 'Good', 'Special')}, Pick.y>Truth.u, Truth.y>boolean`);
const gates = ['AND', 'OR', 'NAND', 'NOR', 'XOR'] as const;
special('LogicNan', 'AND, OR, NAND, NOR, XOR, NOT with NaN and 0 or 1', [step('When', 0.2, 0, 1), ...later('Pick', constant('Good', 0), constant('Special', NaN)), constant('One', 1), constant('Zero', 0),
  ...gates.map((type) => B(`Gate${type}`, type, { numInputs: 2 }, 'Logic and Bit Operations/Logical Operator', { Operator: type, Inputs: '2' }, ports(2), ['out'])),
  B('GateNOT', 'NOT', {}, 'Logic and Bit Operations/Logical Operator', { Operator: 'NOT' }, ['in'], ['out'])],
`${laterWires('Pick', 'Good', 'Special')}, ${gates.map((type) => `Pick.y>Gate${type}.in1, ${type === 'OR' || type === 'NOR' ? 'Zero' : 'One'}.out>Gate${type}.in2, Gate${type}.out>${type.toLowerCase()}`).join(', ')}, Pick.y>GateNOT.in, GateNOT.out>not`);
special('IfElseNan', 'IF_ELSE with the condition NaN (Switch, u2 ~= 0)', [step('When', 0.2, 0, 1), ...later('Pick', constant('Good', 0), constant('Special', NaN)), constant('One', 1), constant('Two', 2),
  B('If', 'IF_ELSE', {}, 'Signal Routing/Switch', { Criteria: 'u2 ~= 0' }, ['u_true', 'cond', 'u_false'])], `${laterWires('Pick', 'Good', 'Special')}, One.out>If.u_true, Pick.y>If.cond, Two.out>If.u_false, If.y>chosen`);
special('TransferLeadingZero', 'TRANSFER_FUNCTION with the denominators [0 2] and [0 0 1 3]', [sine('Wave', 2, 1.3, 0.3), transferS('Static', [3], [0, 2]), transferS('FirstOrder', [2, 5], [0, 0, 1, 3])],
  'Wave.out>Static.u, Wave.out>FirstOrder.u, Static.y>static, FirstOrder.y>first_order');
special('PidFilter', 'PID_BASIC with the filter coefficients 0 and -5', [sine('Wave', 1, 1.3, 0.3), ...([['Zero', 0], ['Negative', -5]] as const).map(([id, N]) => pid(id, { Kp: 1.2, Ki: 2, Kd: 0.5, N, min: -1e6, max: 1e6 }))],
  'Wave.out>Zero.e, Wave.out>Negative.e, Zero.u>zero, Negative.u>negative');
([['SingularInverse', [[1, 2], [3, 5]], [[1, 2], [2, 4]]], ['SingularInversePivot', [[4, 2], [3, 5]], [[4, 2], [2, 1]]], ['SingularInverse3', [[1, 2, 3], [4, 5, 6], [7, 8, 10]], [[1, 2, 3], [2, 4, 6], [1, 1, 1]]],
  ['ZeroInverse', [[1, 2], [3, 5]], [[0, 0], [0, 0]]]] as const).forEach(([name, good, bad]) => special(name, `Inverse of the singular matrix ${matrix(bad)}`,
  [step('When', 0.2, 0, 1), ...later('Pick', constantMatrix('Good', good), constantMatrix('Special', bad)),
    B('Inverted', 'Inverse', {}, `${math}/Product`, { Inputs: '/', Multiplication: 'Matrix(*)' }, ['in'], ['out'])], `${laterWires('Pick', 'Good', 'Special')}, Pick.y>Inverted.in, Inverted.out>inverse`));
const busOf = (): XbBlock[] => [sine('Speed', 2, 1.3, 0.3), sine('Torque', 1, 2.1, 0.5), B('Pack', 'BUS_CREATOR', { Inputs: 2 }, 'Signal Routing/Bus Creator', { Inputs: '2' }, ports(2), ['bus'])];
special('BusIntoGain', 'A bus of two signals into GAIN', [...busOf(), gain('Double', 2)], 'Speed.out>Pack.in1, Torque.out>Pack.in2, Pack.bus>Double.u, Double.y>double');
special('BusIntoSum', 'A bus of two signals into Sum', [...busOf(), constant('One', 1), sum('Add', '++')], 'Speed.out>Pack.in1, Torque.out>Pack.in2, Pack.bus>Add.in1, One.out>Add.in2, Add.out>sum');

// ==== Sums of integers that overflow: they wrap
const toInteger = (id: string, type: 'int8' | 'uint8' | 'int16' | 'int32' | 'uint32'): XbBlock => B(id, 'DATA_TYPE_CONVERSION', { output_type: type, rounding: 'floor', overflow: 'saturate' }, 'Signal Attributes/Data Type Conversion',
  { OutDataTypeStr: type, RndMeth: 'Floor', SaturateOnIntegerOverflow: 'on' });
special('IntegerSums', 'Sum of int8, uint8, int16, int32 and uint32 signals that overflow', [sine('Wave', 1, 1.3), sine('Up', 1, 1.3, 1),
  ...([['Int8', 'int8', 120, '++'], ['Uint8', 'uint8', 120, '--'], ['Int16', 'int16', 32000, '++'], ['Int32', 'int32', 2e9, '++'], ['Uint32', 'uint32', 2e9, '++']] as const)
    .flatMap(([id, type, amplitude, signs]) => [gain(`${id}Size`, amplitude), toInteger(`${id}Type`, type), sum(`${id}Sum`, signs)]),
  sum('Three', '++-')],
`${([['Int8', 'Wave'], ['Uint8', 'Up'], ['Int16', 'Wave'], ['Int32', 'Wave'], ['Uint32', 'Up']] as const).map(([id, from]) => `${from}.out>${id}Size.u, ${id}Size.y>${id}Type.u, ${id}Type.y>${id}Sum.in1, ${id}Type.y>${id}Sum.in2, ${id}Sum.out>${id.toLowerCase()}`).join(', ')}, Int8Sum.out>Three.in1, Int8Type.y>Three.in2, Int8Sum.out>Three.in3, Three.out>three`);
const integerConstant = (id: string, value: number, type: string): XbBlock => B(id, 'Constant', { value, output_type: type }, 'Sources/Constant', { Value: num(value), OutDataTypeStr: type }, [], ['out']);
special('IntegerCounter', 'int8 counter: Constant 50, Sum and Unit Delay in a loop', [integerConstant('Fifty', 50, 'int8'), sum('Next', '++'),
  B('Last', 'UNIT_DELAY', { sampleTime: 0.05, initialCondition: 0 }, 'Discrete/Unit Delay', { SampleTime: '0.05', InitialCondition: '0' })], 'Fifty.out>Next.in1, Last.y>Next.in2, Next.out>Last.u, Last.y>count');

export { cases };
