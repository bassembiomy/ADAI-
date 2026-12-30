/**
 * Mistakes a user can make in an X-Bridges diagram, each one drawn also in Simulink. scripts/build_xb_errors.ts runs them in
 * the X-Bridges engine and writes scripts/matlab/adia_xb_errors.m, which runs them in Simulink and compares what both report:
 * an error, a warning or nothing.
 *
 * Every mistake has a twin without it (`good`): the same diagram must run in both programs, so that the message can only come
 * from the mistake. Simulink keeps its default diagnostics.
 */
import type { SolverOptionTexts } from '../../src/engine/xbridges/simulationConfig';

type Params = Record<string, unknown>;
export interface Block { id: string; type: string; params: Params; lib: string; sl: Record<string, string>; ins: string[]; outs: string[] }
export interface Setup {
  solver?: 'euler' | 'rk4' | 'ode14x' | 'ode45' | 'ode23tb' | 'discrete';
  /** Texts as typed in the solver fields of both programs. */
  start?: string; stop?: string; step?: string; options?: Partial<SolverOptionTexts>;
}
export interface Diagram { blocks: Block[]; /** 'block.port' to 'block.port', and the name of the line. */ wires: Array<[from: string, to: string, name?: string]>; setup?: Setup }
export interface Mistake { name: string; group: string; title: string; bad: Diagram; good: Diagram }

const B = (id: string, type: string, params: Params, lib: string, sl: Record<string, string> = {}, ins: string[] = ['u'], outs: string[] = ['y']): Block =>
  ({ id, type, params, lib: `simulink/${lib}`, sl, ins, outs });
const math = 'Math Operations';
const m = (value: unknown): string => (Array.isArray(value)
  ? `[${(Array.isArray(value[0]) ? (value as number[][]).map((row) => row.map(m).join(' ')).join('; ') : value.map(m).join(' '))}]`
  : typeof value === 'number' && !Number.isFinite(value) ? (Number.isNaN(value) ? 'NaN' : value > 0 ? 'Inf' : '-Inf') : String(value));

const constant = (id: string, value: unknown, type = 'auto') => B(id, 'Constant', { value, output_type: type }, 'Sources/Constant',
  { Value: m(value), ...(Array.isArray(value) && Array.isArray(value[0]) ? { VectorParams1D: 'off' } : {}), ...(type === 'auto' ? {} : { OutDataTypeStr: type === 'float32' ? 'single' : type }) }, [], ['out']);
/** The end of a chain. An output port in Simulink, which may remove what only feeds a Terminator before it checks it. */
const end = (id: string) => B(id, 'TERMINATOR', {}, 'Sinks/Out1', {}, ['u'], []);
const clock = (id: string) => B(id, 'Clock', {}, 'Sources/Clock', {}, [], ['clk']);
const names = (count: number, name = 'in') => Array.from({ length: Math.max(0, Math.floor(count) || 0) }, (_, k) => `${name}${k + 1}`);
const gain = (id: string, value: unknown) => B(id, 'GAIN', { gain: value }, `${math}/Gain`, { Gain: m(value) });
const sum = (id: string, signs: string) => B(id, 'Sum', { signs, numInputs: signs.length }, `${math}/Sum`, { Inputs: signs, IconShape: 'rectangular' }, names(signs.length), ['out']);
const times = (id: string) => B(id, 'PRODUCT', { numInputs: 2, operation: 'multiply' }, `${math}/Product`, { Inputs: '**' }, names(2));
const divide = (id: string) => B(id, 'VectorDiv', {}, `${math}/Product`, { Inputs: '*/' }, names(2), ['out']);
const integrator = (id: string, start: unknown = 0) => B(id, 'INTEGRATOR', { initialCondition: start }, 'Continuous/Integrator', { InitialCondition: m(start) });
const limitedIntegrator = (id: string, start: number, low: number, high: number) => B(id, 'INTEGRATOR', { initialCondition: start, limitOutput: true, lowerLimit: low, upperLimit: high },
  'Continuous/Integrator', { InitialCondition: m(start), LimitOutput: 'on', UpperSaturationLimit: m(high), LowerSaturationLimit: m(low) });
const delay = (id: string, sample: number, start: unknown = 0) => B(id, 'UNIT_DELAY', { initialCondition: start, sampleTime: sample }, 'Discrete/Unit Delay', { InitialCondition: m(start), SampleTime: m(sample) });
const trig = (id: string, type: string, operator: string) => B(id, type, {}, `${math}/Trigonometric Function`, { Operator: operator });
const logicBlock = (id: string, type: 'AND' | 'OR') => B(id, type, { numInputs: 2 }, 'Logic and Bit Operations/Logical Operator', { Operator: type, Inputs: '2' }, names(2), ['out']);
const sw = (id: string, threshold: unknown = 0) => B(id, 'SWITCH', { threshold, criteria: '>=' }, 'Signal Routing/Switch', { Threshold: m(threshold), Criteria: 'u2 >= Threshold' }, ['u1', 'ctrl', 'u2']);

const transfer0 = (type: string, lib: string, extra: Params, sl: Record<string, string>) => (id: string, numerator: unknown, denominator: unknown): Block =>
  B(id, type, { numerator, denominator, ...extra }, lib, { Numerator: m(numerator), Denominator: m(denominator), ...sl });
const transfer = transfer0('TRANSFER_FUNCTION', 'Continuous/Transfer Fcn', {}, {});
const transferZ = transfer0('DISCRETE_TRANSFER_FUNCTION', 'Discrete/Discrete Transfer Fcn', { sampleTime: 0.25 }, { SampleTime: '0.25' });

/** The blocks one after the other, with a terminator at the end. */
const chain = (blocks: Block[], setup?: Setup): Diagram => {
  const all = [...blocks, end('stop')];
  return { blocks: all, wires: all.slice(1).map((block, k) => [`${all[k].id}.${all[k].outs[0]}`, `${block.id}.${block.ins[0]}`]), setup };
};
/** One source for every input of the block. */
const into = (block: Block, sources: Block[], setup?: Setup): Diagram => ({
  blocks: [...sources, block, end('stop')],
  wires: [...sources.map((source, k): [string, string] => [`${source.id}.${source.outs[0]}`, `${block.id}.${block.ins[k]}`]), [`${block.id}.${block.outs[0]}`, 'stop.u']], setup,
});

export const mistakes: Mistake[] = [];
let group = '';
/** A mistake and its twin: the same drawing with a wrong and with a right value. */
const add = <T>(name: string, title: string, wrong: T, right: T, draw: (value: T) => Diagram): void => { mistakes.push({ name, group, title, bad: draw(wrong), good: draw(right) }); };
/** A mistake in the block between a Constant and a Terminator. */
const inside = <T>(name: string, title: string, wrong: T, right: T, block: (value: T) => Block, input: unknown = 1): void => add(name, title, wrong, right, (value) => chain([constant('k', input), block(value)]));

group = 'Connections';
add('OpenInput', 'The input of a Gain is not connected', false, true, (joined) => ({ blocks: [...(joined ? [constant('k', 1)] : []), gain('g', 2), end('stop')], wires: [...(joined ? [['k.out', 'g.u'] as [string, string]] : []), ['g.y', 'stop.u']] }));
add('OpenOutput', 'The output of a Gain is not connected', false, true, (joined) => ({ blocks: [constant('k', 1), gain('g', 2), ...(joined ? [end('stop')] : [])], wires: [['k.out', 'g.u'], ...(joined ? [['g.y', 'stop.u'] as [string, string]] : [])] }));
add('TwoDrivers', 'Two lines end at one input', true, false, (two) => ({ blocks: [constant('k', 1), constant('n', 2), gain('g', 2), end('stop'), end('stop2')], wires: [['k.out', 'g.u'], ['n.out', two ? 'g.u' : 'stop2.u'], ['g.y', 'stop.u'], ...(two ? [['k.out', 'stop2.u'] as [string, string]] : [])] }));
const loop = (signs: string, inner: Block) => (closed: boolean): Diagram => ({ blocks: [constant('k', 1), sum('s', signs), inner, ...(closed ? [] : [B('m', 'MEMORY', { initialCondition: 0 }, 'Discrete/Memory')])],
  wires: [['k.out', 's.in1'], ['s.out', `${inner.id}.${inner.ins[0]}`], ...(closed ? [[`${inner.id}.y`, 's.in2']] : [[`${inner.id}.y`, 'm.u'], ['m.y', 's.in2']]) as Array<[string, string]>] });
add('LoopSolvable', 'Algebraic loop with a solution: y = 1 - 0.5 y', true, false, loop('+-', gain('g', 0.5)));
add('LoopNoSolution', 'Algebraic loop without a solution: y = 1 + y', true, false, loop('++', gain('g', 1)));
add('LoopNoRealSolution', 'Algebraic loop without a real solution: y = 1 + y^2', true, false, (closed) => ({ blocks: [constant('k', 1), sum('s', '++'), times('p'), ...(closed ? [] : [delay('m', 0.25)])],
  wires: [['k.out', 's.in1'], ...(closed ? [['s.out', 'p.in1'], ['s.out', 'p.in2']] : [['s.out', 'm.u'], ['m.y', 'p.in1'], ['k.out', 'p.in2']]) as Array<[string, string]>, ['p.y', 's.in2']] }));


group = 'Sizes of signals';
const pair = (name: string, title: string, block: () => Block, first: unknown, wrong: unknown, right: unknown) => add(name, title, wrong, right, (second) => into(block(), [constant('a', first), constant('b', second)]));
pair('SumSizes', 'Sum of 3 and 2 elements', () => sum('s', '++'), [1, 2, 3], [1, 2], [1, 2, 3]);
pair('ProductSizes', 'Product, element by element, of 3 and 2 elements', () => times('p'), [1, 2, 3], [1, 2], [1, 2, 3]);
pair('DivideSizes', 'Division of 3 by 2 elements', () => divide('d'), [1, 2, 3], [1, 2], [1, 2, 3]);
pair('MatrixSizes', 'Matrix product of 2x3 and 2x3', () => B('p', 'MatrixMul', {}, `${math}/Product`, { Inputs: '**', Multiplication: 'Matrix(*)' }, names(2), ['out']), [[1, 2, 3], [4, 5, 6]], [[1, 2, 3], [4, 5, 6]], [[1, 2], [3, 4], [5, 6]]);
pair('ConcatenateSizes', 'Vertical concatenation of matrices with 3 and 2 columns', () => B('c', 'MatrixConcat', { axis: 0, mode: 'multidimensional', numInputs: 2 }, `${math}/Matrix Concatenate`, { NumInputs: '2', Mode: 'Multidimensional array', ConcatenateDimension: '1' }, names(2), ['out']), [[1, 2, 3], [4, 5, 6]], [[1, 2], [3, 4]], [[1, 2, 3], [4, 5, 6]]);
pair('LogicSizes', 'AND of 3 and 2 elements', () => logicBlock('l', 'AND'), [1, 0, 1], [1, 1], [1, 1, 1]);
add('SwitchSizes', 'Switch between 3 and 2 elements', [1, 2], [1, 2, 3], (second) => into(sw('w'), [constant('a', [1, 2, 3]), constant('c', 1), constant('b', second)]));
add('InverseNotSquare', 'Inverse of a 2x3 matrix', [[1, 2, 3], [4, 5, 6]], [[1, 2], [3, 5]], (value) => chain([constant('k', value), B('i', 'Inverse', {}, `${math}/Product`, { Inputs: '/', Multiplication: 'Matrix(*)' }, ['in'], ['out'])]));
add('DemuxSizes', 'Demux with 3 outputs on a signal of 2 elements', [1, 2], [1, 2, 3], (value) => ({ blocks: [constant('k', value), B('d', 'DEMUX', { numOutputs: 3 }, 'Signal Routing/Demux', { Outputs: '3' }, ['u'], names(3, 'out')), end('t1'), end('t2'), end('t3')],
  wires: [['k.out', 'd.u'], ['d.out1', 't1.u'], ['d.out2', 't2.u'], ['d.out3', 't3.u']] }));
add('SelectorRange', 'Submatrix up to row 3 of a matrix with 2 rows', 3, 2, (last) => chain([constant('k', [[1, 2], [3, 4]]), B('s', 'SubMatrix', { rowStart: 1, rowEnd: last, colStart: 1, colEnd: 2 }, 'Signal Routing/Selector',
  { NumberOfDimensions: '2', IndexOptions: 'Index vector (dialog),Index vector (dialog)', Indices: `[1:${last}],[1 2]` }, ['in'], ['out'])]));
inside('IntegratorSizes', 'Integrator: 2 initial values for a signal of 3 elements', [0, 0], [0, 0, 0], (value) => integrator('i', value), [1, 2, 3]);
inside('DelaySizes', 'Unit Delay: 2 initial values for a signal of 3 elements', [0, 0], [0, 0, 0], (value) => delay('d', 0.25, value), [1, 2, 3]);
inside('MemorySizes', 'Memory: 2 initial values for a signal of 3 elements', [0, 0], [0, 0, 0], (value) => B('d', 'MEMORY', { initialCondition: value }, 'Discrete/Memory', { InitialCondition: m(value) }), [1, 2, 3]);
add('StateSpaceInput', 'State-space block with 2 inputs on a signal of 3 elements', [1, 2, 3], [1, 2], (value) => chain([constant('k', value), B('x', 'STATE_SPACE', { A: [[-1]], B: [[1, 1]], C: [[1]], D: [[0, 0]], x0: [0], representation: 'continuous' }, 'Continuous/State-Space', { A: '-1', B: '[1 1]', C: '1', D: '[0 0]', InitialCondition: '0' })]));
const limiter = (id: string, type: 'SATURATION' | 'DEADZONE', low: unknown, high: unknown) => (type === 'SATURATION'
  ? B(id, type, { lowerLimit: low, upperLimit: high }, 'Discontinuities/Saturation', { UpperLimit: m(high), LowerLimit: m(low) })
  : B(id, type, { lowerLimit: low, upperLimit: high }, 'Discontinuities/Dead Zone', { LowerValue: m(low), UpperValue: m(high) }));

group = 'Data types';
add('ConstantOverflow', 'Constant 300 of type int8', 300, 100, (value) => chain([constant('k', value, 'int8')]));
add('ConstantPrecision', 'Constant 1.5 of type int8', 1.5, 1, (value) => chain([constant('k', value, 'int8')]));
add('IntegerIntoIntegrator', 'int8 signal into an Integrator', 'int8', 'auto', (type) => chain([constant('k', 1, type), integrator('i')]));
add('IntegerIntoTransferFcn', 'int8 signal into a Transfer Fcn', 'int8', 'auto', (type) => chain([constant('k', 1, type), transfer('g', [1], [1, 1])]));
add('SingleIntoIntegrator', 'Signal of type single into an Integrator', 'float32', 'auto', (type) => chain([constant('k', 1, type), integrator('i')]));
add('BooleanIntoIntegrator', 'Boolean signal into an Integrator', true, false, (logical) => (logical ? { blocks: [constant('a', 1), constant('b', 1), logicBlock('l', 'AND'), integrator('i'), end('stop')],
  wires: [['a.out', 'l.in1'], ['b.out', 'l.in2'], ['l.out', 'i.u'], ['i.y', 'stop.u']] } : { blocks: [constant('a', 1), constant('b', 1), times('l'), integrator('i'), end('stop')], wires: [['a.out', 'l.in1'], ['b.out', 'l.in2'], ['l.y', 'i.u'], ['i.y', 'stop.u']] }));
add('BitwiseOnDouble', 'Bitwise AND of double signals', 'auto', 'uint8', (type) => into(B('b', 'BitwiseAND', {}, 'Logic and Bit Operations/Bitwise Operator', { logicop: 'AND', UseBitMask: 'off', NumInputPorts: '2' }, names(2), ['out']), [constant('a', 6, type), constant('c', 3, type)]));
add('MuxTypes', 'Mux of an int8 and a double signal', 'int8', 'auto', (type) => into(B('x', 'MUX', { numInputs: 2 }, 'Signal Routing/Mux', { Inputs: '2' }, names(2)), [constant('a', 1, type), constant('b', 2)]));
add('SumTypes', 'Sum of an int8 and a double signal', 'int8', 'auto', (type) => into(sum('s', '++'), [constant('a', 1, type), constant('b', 2)]));
add('SumIntegers', 'Sum of an int8 and an int16 signal', 'int16', 'int8', (type) => into(sum('s', '++'), [constant('a', 1, 'int8'), constant('b', 2, type)]));
add('IntegerOverflow', 'int8 signals: 100 + 100', 100, 1, (value) => into(sum('s', '++'), [constant('a', 100, 'int8'), constant('b', value, 'int8')]));
const convert = (id: string, overflow: 'saturate' | 'wrap') => B(id, 'DATA_TYPE_CONVERSION', { output_type: 'int8', rounding: 'floor', overflow }, 'Signal Attributes/Data Type Conversion', { OutDataTypeStr: 'int8', RndMeth: 'Floor', SaturateOnIntegerOverflow: overflow === 'saturate' ? 'on' : 'off' });
add('ConvertWrap', 'Conversion of 300 to int8, wraps', 300, 100, (value) => chain([constant('k', value), convert('c', 'wrap')]));
add('ConvertSaturate', 'Conversion of 300 to int8, saturates', 300, 100, (value) => chain([constant('k', value), convert('c', 'saturate')]));
add('ConvertNaN', 'Conversion of NaN to int8', NaN, 100, (value) => chain([constant('k', value), convert('c', 'saturate')]));

group = 'Sample times and solver';
const slow: Setup = { solver: 'discrete' };
add('SampleTimeNegative', 'Unit Delay with the sample time -5', -5, 0.25, (value) => chain([constant('k', 1), delay('d', value)], slow));
add('SampleTimeZero', 'Unit Delay with the sample time 0', 0, 0.25, (value) => chain([constant('k', 1), delay('d', value)]));
add('SampleTimeInfinite', 'Unit Delay with the sample time Inf', Infinity, 0.25, (value) => chain([constant('k', 1), delay('d', value)], slow));
add('SampleTimeNaN', 'Unit Delay with the sample time NaN', NaN, 0.25, (value) => chain([constant('k', 1), delay('d', value)], slow));
add('SampleTimeNoMultiple', 'Sample time 0.3 with the fixed step 0.25', 0.3, 0.5, (value) => chain([constant('k', 1), delay('d', value)], slow));
add('TwoRates', 'Sample time 0.25 into sample time 0.5 without a rate transition', 0.5, 0.25, (value) => chain([clock('k'), delay('d', 0.25), delay('e', value)]));
add('TwoRatesDown', 'Sample time 0.5 into sample time 0.25 without a rate transition', 0.5, 0.25, (value) => chain([clock('k'), delay('d', value), delay('e', 0.25)]));
add('TwoRatesNoMultiple', 'Sample time 0.5 into sample time 0.75', 0.75, 0.5, (value) => chain([clock('k'), delay('d', 0.5), delay('e', value)]));
add<'discrete' | 'rk4'>('DiscreteSolver', 'Integrator with the discrete solver', 'discrete', 'rk4', (solver) => chain([constant('k', 1), integrator('i')], { solver }));
const plain = (setup: Setup) => chain([constant('k', 1), integrator('i')], setup);
const setting = (name: string, title: string, wrong: Setup, right: Setup) => add(name, title, wrong, right, plain);
setting('StepZero', 'Fixed step 0', { step: '0' }, { step: '0.25' });
setting('StepNegative', 'Fixed step -0.1', { step: '-0.1' }, { step: '0.25' });
setting('StepInfinite', 'Fixed step Inf', { step: 'inf' }, { step: '0.25' });
setting('StepText', 'Fixed step abc', { step: 'abc' }, { step: '0.25' });
setting('StepLongerThanRun', 'Fixed step 10 in a run of 1 s', { step: '10' }, { step: '0.25' });
setting('StopNoMultiple', 'Fixed step 0.3 in a run of 1 s', { step: '0.3' }, { step: '0.25' });
setting('StopBeforeStart', 'Start 2 s, stop 1 s', { start: '2', stop: '1' }, { start: '0', stop: '1' });
setting('StartInfinite', 'Start time Inf', { start: 'inf', stop: 'inf' }, { start: '0', stop: '1' });
setting('StopText', 'Stop time abc', { stop: 'abc' }, { stop: '1' });
const variable = (options: Partial<SolverOptionTexts>, solver: 'ode45' | 'ode23tb' = 'ode45'): Setup => ({ solver, options });
setting('RelTolZero', 'Relative tolerance 0', variable({ relative: '0' }), variable({ relative: '1e-3' }));
setting('RelTolNegative', 'Relative tolerance -1e-3', variable({ relative: '-1e-3' }), variable({ relative: '1e-3' }));
setting('RelTolLarge', 'Relative tolerance 2', variable({ relative: '2' }), variable({ relative: '1e-3' }));
setting('RelTolTooSmall', 'Relative tolerance 1e-20', variable({ relative: '1e-20' }), variable({ relative: '1e-3' }));
setting('AbsTolNegative', 'Absolute tolerance -1e-6', variable({ absolute: '-1e-6' }), variable({ absolute: '1e-6' }));
setting('AbsTolZero', 'Absolute tolerance 0', variable({ absolute: '0' }), variable({ absolute: '1e-6' }));
setting('MaxStepNegative', 'Largest step -1', variable({ maxStep: '-1' }), variable({ maxStep: '0.1' }));
setting('MinStepAboveMax', 'Smallest step 0.5, largest step 0.1', variable({ maxStep: '0.1', minStep: '0.5' }), variable({ maxStep: '0.1', minStep: '1e-6' }));
setting('OrderFive', 'ode14x with extrapolation order 5', { solver: 'ode14x', options: { extrapolationOrder: '5' } }, { solver: 'ode14x', options: { extrapolationOrder: '4' } });
setting('OrderZero', 'ode14x with extrapolation order 0', { solver: 'ode14x', options: { extrapolationOrder: '0' } }, { solver: 'ode14x', options: { extrapolationOrder: '4' } });
setting('NewtonZero', 'ode14x with 0 Newton iterations', { solver: 'ode14x', options: { newtonIterations: '0' } }, { solver: 'ode14x', options: { newtonIterations: '1' } });
setting('NewtonEleven', 'ode14x with 11 Newton iterations', { solver: 'ode14x', options: { newtonIterations: '11' } }, { solver: 'ode14x', options: { newtonIterations: '1' } });

group = 'Transfer functions and state space';
inside('TfLeadingZero', 'Transfer Fcn: denominator [0 1]', [0, 1], [1, 1], (value) => transfer('g', [1], value));
inside('TfAllZero', 'Transfer Fcn: denominator [0 0]', [0, 0], [1, 1], (value) => transfer('g', [1], value));
inside('TfImproper', 'Transfer Fcn: numerator [1 0 0], denominator [1 1]', [1, 0, 0], [1, 0], (value) => transfer('g', value, [1, 1]));
inside('TfNaN', 'Transfer Fcn: NaN in the denominator', [1, NaN], [1, 1], (value) => transfer('g', [1], value));
inside('TfInf', 'Transfer Fcn: Inf in the numerator', [Infinity], [1], (value) => transfer('g', value, [1, 1]));
inside('TfEmpty', 'Transfer Fcn: empty denominator', [], [1, 1], (value: number[]) => transfer('g', [1], value));
add('TfVector', 'Transfer Fcn on a signal of 2 elements', [1, 2], 1 as unknown, (value) => chain([constant('k', value), transfer('g', [1], [1, 1])]));
inside('TfzLeadingZero', 'Discrete Transfer Fcn: denominator [0 1]', [0, 1], [1, 0.5], (value) => transferZ('g', [1], value));
inside('TfzImproper', 'Discrete Transfer Fcn: numerator [1 0 0], denominator [1 0.5]', [1, 0, 0], [1, 0], (value) => transferZ('g', value, [1, 0.5]));
const zpk = (zeros: number[], poles: number[], factor: number) => B('g', 'ZERO_POLE_GAIN', { zeros, poles, gain: factor }, 'Continuous/Zero-Pole', { Zeros: m(zeros), Poles: m(poles), Gain: m(factor) });
inside('ZpkImproper', 'Zero-Pole: 2 zeros and 1 pole', [-1, -2], [-1], (value) => zpk(value, [-3], 1));
inside('ZpkNaN', 'Zero-Pole: NaN pole', [NaN], [-3], (value) => zpk([], value, 1));
add('ZpkVector', 'Zero-Pole on a signal of 2 elements', [1, 2], 1 as unknown, (value) => chain([constant('k', value), zpk([], [-3], 1)]));
const space = (part: Record<string, number[][]>, x0: number[] = [0, 0]) => { const all = { A: [[-1, 0], [0, -2]], B: [[1], [1]], C: [[1, 1]], D: [[0]], ...part }; return B('x', 'STATE_SPACE', { ...all, x0, representation: 'continuous' }, 'Continuous/State-Space',
  { ...Object.fromEntries(Object.entries(all).map(([key, value]) => [key, m(value)])), InitialCondition: m(x0) }); };
inside('SsA', 'State-Space: A is 2x3', { A: [[-1, 0, 0], [0, -2, 0]] }, {}, space);
inside('SsB', 'State-Space: B has 3 rows, A has 2', { B: [[1], [1], [1]] }, {}, space);
inside('SsC', 'State-Space: C has 3 columns, A has 2', { C: [[1, 1, 1]] }, {}, space);
inside('SsD', 'State-Space: D is 2x1, C has 1 row', { D: [[0], [0]] }, {}, space);
inside('SsStart', 'State-Space: 3 initial values for 2 states', [0, 0, 0], [0, 0], (value) => space({}, value));

group = 'Settings of blocks';
inside('SaturationLimits', 'Saturation: lower limit 1, upper limit -1', 1, -1, (value) => limiter('s', 'SATURATION', value, -value || 1));
inside('SaturationEqual', 'Saturation: both limits 1', 1, -1, (value) => limiter('s', 'SATURATION', value, 1));
inside('SaturationNaN', 'Saturation: upper limit NaN', NaN, 1, (value) => limiter('s', 'SATURATION', -1, value));
inside('DeadZoneLimits', 'Dead Zone: start 1, end -1', 1, -1, (value) => limiter('s', 'DEADZONE', value, -value));
const rate = (rise: number, fall: number) => B('r', 'RATE_LIMITER', { risingSlewRate: rise, fallingSlewRate: fall }, 'Discontinuities/Rate Limiter', { RisingSlewLimit: m(rise), FallingSlewLimit: m(fall) });
inside('RateLimits', 'Rate Limiter: rising -1, falling 1', -1, 1, (value) => rate(value, -value));
inside('RateNaN', 'Rate Limiter: rising NaN', NaN, 1, (value) => rate(value, -1));
const relay = (on: number, off: number) => B('r', 'RELAY', { switchOn: on, switchOff: off, onValue: 1, offValue: 0 }, 'Discontinuities/Relay', { OnSwitchValue: m(on), OffSwitchValue: m(off), OnOutputValue: '1', OffOutputValue: '0' });
inside('RelayLimits', 'Relay: switches on at -1, off at 1', -1, 1, (value) => relay(value, -value));
inside('IntegratorLimits', 'Integrator: lower limit 1, upper limit -1', 1, -1, (value) => limitedIntegrator('i', 0, value, -value));
inside('IntegratorLimitsEqual', 'Integrator: both limits 1', 1, -1, (value) => limitedIntegrator('i', 1, value, 1));
inside('IntegratorStart', 'Integrator: starts at 5, limits -1 and 1', 5, 0, (value) => limitedIntegrator('i', value, -1, 1));
inside('IntegratorStartNaN', 'Integrator: starts at NaN', NaN, 0, (value) => integrator('i', value));
inside('IntegratorStartInf', 'Integrator: starts at Inf', Infinity, 0, (value) => integrator('i', value));
const delayN = (count: number) => B('d', 'DELAY', { delay_length: count, initial_condition: 0, sampleTime: 0.25 }, 'Discrete/Delay', { DelayLength: m(count), InitialCondition: '0', SampleTime: '0.25' });
inside('DelayNegative', 'Delay of -1 steps', -1, 2, delayN);
inside('DelayFraction', 'Delay of 1.5 steps', 1.5, 2, delayN);
inside('GainUndefined', 'Gain set to a variable that does not exist', 'no_such_variable', '2', (value) => gain('g', value));
inside('GainSyntax', 'Gain set to 2*(3', '2*(3', '2*(3)', (value) => gain('g', value));
inside('GainEmpty', 'Gain left empty', '', '2', (value) => gain('g', value));
inside('GainNaN', 'Gain set to NaN', NaN, 2, (value) => gain('g', value));
inside('GainInf', 'Gain set to Inf', Infinity, 2, (value) => gain('g', value));
add('ConstantUndefined', 'Constant set to a variable that does not exist', 'no_such_variable', '2', (value) => chain([constant('k', value)]));
add('ConstantEmpty', 'Constant left empty', '', '2', (value) => chain([constant('k', value)]));
add('ConstantRagged', 'Constant [1 2; 3]', '[1 2; 3]', '[1 2; 3 4]', (value) => chain([constant('k', value)]));
add('ConstantNaN', 'Constant NaN', NaN, 2, (value) => chain([constant('k', value)]));
add('SumSigns', 'Sum with the signs +a', '+a', '+-', (value) => into(sum('s', value), value === '+-' ? [constant('a', 1), constant('b', 2)] : [constant('a', 1)]));
const muxN = (count: number): Diagram => into(B('x', 'MUX', { numInputs: count }, 'Signal Routing/Mux', { Inputs: m(count) }, names(2)), [constant('a', 1), constant('b', 2)]);
add('MuxZero', 'Mux with 0 inputs', 0, 2, muxN);
add('MuxFraction', 'Mux with 2.5 inputs', 2.5, 2, muxN);
add('SwitchThreshold', 'Switch with the threshold NaN', NaN, 0, (value) => into(sw('w', value), [constant('a', 1), constant('c', 1), constant('b', 2)]));
const pid = (N: number, low: number, high: number) => B('c', 'PID_BASIC', { mode: 'PID', Kp: 1, Ki: 1, Kd: 1, N, min: low, max: high }, 'Continuous/PID Controller',
  { Controller: 'PID', P: '1', I: '1', D: '1', N: m(N), LimitOutput: 'on', UpperSaturationLimit: m(high), LowerSaturationLimit: m(low) }, ['e'], ['u']);
inside('PidFilterNegative', 'PID: filter coefficient -5', -5, 100, (value) => pid(value, -10, 10));
inside('PidFilterZero', 'PID: filter coefficient 0', 0, 100, (value) => pid(value, -10, 10));
inside('PidLimits', 'PID: lower limit 10, upper limit -10', 10, -10, (value) => pid(100, value, -value));
const sine = (amp: number, hertz: number) => B('k', 'WaveformGen', { type: 'Sine', amp, freq: hertz, offset: 0, phase: 0 }, 'Sources/Sine Wave', { Amplitude: m(amp), Frequency: Number.isNaN(hertz) ? 'NaN' : `2*pi*${hertz}`, SampleTime: '0' }, [], ['out']);
add('SineNaN', 'Sine Wave with the frequency NaN', NaN, 1, (value) => chain([sine(1, value)]));
add('StepNaN', 'Step with the step time NaN', NaN, 0.5, (value) => chain([B('k', 'Step', { stepTime: value, initialValue: 0, finalValue: 1 }, 'Sources/Step', { Time: m(value), Before: '0', After: '1', SampleTime: '0' }, [], ['out'])]));
add('NoiseVariance', 'Random Number with the variance -1', -1, 1, (value) => chain([B('k', 'WHITE_NOISE', { mean: 0, variance: value, seed: 1 }, 'Sources/Random Number', { Mean: '0', Variance: m(value), Seed: '1', SampleTime: '0.25' }, [], ['y'])]));

group = 'Lookup tables';
const table1 = (table: number[], points: number[]) => B('t', 'LOOKUP_1D', { Table: table, BreakpointsForDimension1: points }, 'Lookup Tables/1-D Lookup Table',
  { Table: m(table), BreakpointsForDimension1: m(points) }, ['u1']);
inside('TableOrder', '1-D table: breakpoints [1 3 2]', [1, 3, 2], [1, 2, 3], (value) => table1([1, 2, 3], value));
inside('TableRepeated', '1-D table: breakpoints [1 2 2]', [1, 2, 2], [1, 2, 3], (value) => table1([1, 2, 3], value));
inside('TableSizes', '1-D table: 3 values, 2 breakpoints', [1, 2], [1, 2, 3], (value) => table1([1, 2, 3], value));
inside('TableNaN', '1-D table: NaN breakpoint', [1, NaN, 3], [1, 2, 3], (value) => table1([1, 2, 3], value));
inside('TableSinglePoint', '1-D table with 1 breakpoint', [1], [1, 2], (value) => table1(value, value));
add('TableOutside', '1-D table: input 9 above the last breakpoint 3', 9, 2, (value) => chain([constant('k', value), table1([1, 2, 3], [1, 2, 3])]));
add('Table2dSizes', '2-D table: 2x3 values, 3x3 breakpoints', [1, 2, 3], [1, 2], (value) => into(B('t', 'LOOKUP_2D', { Table: [[1, 2, 3], [4, 5, 6]], BreakpointsForDimension1: value, BreakpointsForDimension2: [1, 2, 3] }, 'Lookup Tables/2-D Lookup Table',
  { Table: '[1 2 3; 4 5 6]', BreakpointsForDimension1: m(value), BreakpointsForDimension2: '[1 2 3]' }, ['u1', 'u2']), [constant('a', 1), constant('b', 2)]));

group = 'While the model runs';
pair('DivideByZero', 'Division 1 / 0', () => divide('d'), 1, 0, 2);
pair('ZeroByZero', 'Division 0 / 0', () => divide('d'), 0, 0, 2);
add('IntegerDivideByZero', 'Division 5 / 0 of int8 signals', 0, 2, (value) => into(divide('d'), [constant('a', 5, 'int8'), constant('b', value, 'int8')]));
add('SingularInverse', 'Inverse of the singular matrix [1 2; 2 4]', [[1, 2], [2, 4]], [[1, 2], [3, 5]], (value) => chain([constant('k', value), B('i', 'Inverse', {}, `${math}/Product`, { Inputs: '/', Multiplication: 'Matrix(*)' }, ['in'], ['out'])]));
const outOfDomain = (name: string, type: string, operator: string, wrong: number, right: number) => add(name, `${operator}(${wrong})`, wrong, right, (value) => chain([constant('k', value), trig('f', type, operator)]));
outOfDomain('AsinDomain', 'ASIN', 'asin', 2, 0.5);
outOfDomain('AcosDomain', 'ACOS', 'acos', 2, 0.5);
outOfDomain('AcoshDomain', 'ACOSH', 'acosh', 0.5, 2);
outOfDomain('AtanhDomain', 'ATANH', 'atanh', 2, 0.5);
pair('PowerDomain', 'Power (-8)^(1/3)', () => B('p', 'VectorPow', {}, `${math}/Math Function`, { Operator: 'pow' }, names(2), ['out']), -8, 1 / 3, 2);
pair('LogicNaN', 'NaN into AND', () => logicBlock('l', 'AND'), 1, NaN, 1);
const choose = (value: number) => into(B('w', 'SWITCH_CASE', { numCases: 2 }, 'Signal Routing/Multiport Switch', { Inputs: '2', DataPortOrder: 'One-based contiguous' }, ['sel', 'in1', 'in2']), [constant('n', value), constant('a', 1), constant('b', 2)]);
add('SelectorTooLarge', 'Multiport Switch with 2 inputs: selector 5', 5, 2, choose);
add('SelectorZero', 'Multiport Switch with 2 inputs: selector 0', 0, 2, choose);
add('SelectorFraction', 'Multiport Switch with 2 inputs: selector 1.7', 1.7, 2, choose);
add('IntegrateNaN', 'NaN into an Integrator', NaN, 1, (value) => chain([constant('k', value), integrator('i')]));
add('IntegrateInf', 'Inf into an Integrator', Infinity, 1, (value) => chain([constant('k', value), integrator('i')]));
const square = (solver: 'rk4' | 'ode45' | 'ode23tb', stop: string) => (start: number): Diagram => ({ blocks: [integrator('x', start), times('p')], wires: [['x.y', 'p.in1'], ['x.y', 'p.in2'], ['p.y', 'x.u']], setup: { solver, stop, step: '0.05' } });
add('BlowUpFixed', "x' = x^2 from x = 1 past its pole at 1 s, ode4", 1, 0.1, square('rk4', '3'));
add('BlowUpVariable', "x' = x^2 from x = 1 past its pole at 1 s, ode45", 1, 0.1, square('ode45', '3'));
add('BlowUpStiff', "x' = x^2 from x = 1 past its pole at 1 s, ode23tb", 1, 0.1, square('ode23tb', '3'));
add('UnstableDiscrete', 'Unit Delay loop x = 1e200 x to infinity', 1e200, 0.5, (value) => ({ blocks: [delay('d', 0.25, 1), gain('g', value)], wires: [['d.y', 'g.u'], ['g.y', 'd.u']] }));
add('Chattering', "x' = 1 below 0 and -1 above 0: the switch chatters at 0, ode45", true, false, (closed) => ({ blocks: [constant('a', -1), constant('b', 1), sw('w'), integrator('x', 0.3), ...(closed ? [] : [constant('c', 1), end('stop')])],
  wires: [['a.out', 'w.u1'], [closed ? 'x.y' : 'c.out', 'w.ctrl'], ['b.out', 'w.u2'], ['w.y', 'x.u'], ...(closed ? [] : [['x.y', 'stop.u'] as [string, string]])], setup: { solver: 'ode45' } }));

group = 'Buses';
const bus = (wanted: string, ending: 'pick' | 'gain'): Diagram => ({
  blocks: [constant('a', 1), constant('b', 2), B('c', 'BUS_CREATOR', { Inputs: 2, SignalNames: 'speed,torque' }, 'Signal Routing/Bus Creator', { Inputs: '2' }, names(2), ['bus']),
    ...(ending === 'pick' ? [B('p', 'BUS_SELECTOR', { OutputSignals: wanted }, 'Signal Routing/Bus Selector', { OutputSignals: wanted }, ['bus'], ['out1'])] : [gain('p', 2)]), end('stop')],
  wires: [['a.out', 'c.in1', 'speed'], ['b.out', 'c.in2', 'torque'], ['c.bus', ending === 'pick' ? 'p.bus' : 'p.u'], [ending === 'pick' ? 'p.out1' : 'p.y', 'stop.u']],
});
add('BusMissingSignal', 'Bus Selector asks for a signal the bus does not have', 'power', 'speed', (value) => bus(value, 'pick'));
add('BusIntoGain', 'A bus into a Gain', 'gain' as const, 'pick' as const, (value: 'gain' | 'pick') => bus('speed', value));
