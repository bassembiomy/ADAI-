/**
 * BLDC_Fan_Inverter: a sensorless drive of a brushless fan motor, written once for ADIA and for Simulink with Stateflow.
 * scripts/build_bldc_fan.ts makes the ADIA project and scripts/matlab/adia_bldc_fan.m from this file.
 *
 *   Fan_Drive (tick 1 ms), parallel regions in this order:
 *     Sensing      X-Bridges: back-EMF of the open phase, speed estimate, peak current
 *     Supervisor   Standby, Drive (Align, Ramp, Run = X-Bridges speed controller), Coast, Fault
 *     Commutation  when to switch to the next sector: forced (Ramp) or from the integrated back-EMF (Run)
 *     Bridge       which of the six switches is on
 *     Metering     X-Bridges with held block states: energy and running time over all runs
 *     Plant        X-Bridges: inverter, back-EMF, motor, fan
 */
import { CONTROL as C, MOTOR as M, WINDING_GAIN, type FanInput } from './bldcFanParameters';

export type Params = Record<string, unknown>;
export type Wire = readonly [string, string];
export interface Block {
  id: string; type: string; params: Params; ins: string[]; outs: string[];
  sl: { lib: string; params: Record<string, string> };
  /** A Subsystem holds a diagram of its own; its ports have the names of the inputs and outputs of that diagram. */
  inside?: Diagram;
}
export interface Diagram { title: string; ins: string[]; outs: string[]; blocks: Block[]; wires: Wire[];
  /** Blocks from left to right, for a diagram whose loops close inside its subsystems. */
  order?: string[];
}

export const TICK = 0.001;

// ---- the blocks, each with its Simulink counterpart
const num = (value: number): string => String(value);
const B = (id: string, type: string, params: Params, lib: string, sl: Record<string, string>, ins: string[], outs: string[]): Block =>
  ({ id, type, params, sl: { lib: `simulink/${lib}`, params: sl }, ins, outs });
const gain = (id: string, value: number) => B(id, 'GAIN', { gain: value }, 'Math Operations/Gain', { Gain: num(value) }, ['u'], ['y']);
const constant = (id: string, value: number) => B(id, 'Constant', { value }, 'Sources/Constant', { Value: num(value) }, [], ['out']);
const sum = (id: string, signs: string) => B(id, 'Sum', { signs, numInputs: signs.length }, 'Math Operations/Sum', { Inputs: signs, IconShape: 'rectangular' },
  Array.from(signs, (_, at) => `in${at + 1}`), ['out']);
const product = (id: string, count = 2) => B(id, 'PRODUCT', { numInputs: count }, 'Math Operations/Product', { Inputs: num(count) },
  Array.from({ length: count }, (_, at) => `in${at + 1}`), ['y']);
const limit = (id: string, low: number, high: number) => B(id, 'SATURATION', { lowerLimit: low, upperLimit: high }, 'Discontinuities/Saturation',
  { LowerLimit: num(low), UpperLimit: num(high) }, ['u'], ['y']);
const absolute = (id: string) => B(id, 'Abs', {}, 'Math Operations/Abs', {}, ['in'], ['out']);
const negative = (id: string) => B(id, 'UnaryNeg', {}, 'Math Operations/Unary Minus', {}, ['in'], ['out']);
const choose = (id: string) => B(id, 'IF_ELSE', {}, 'Signal Routing/Switch', { Criteria: 'u2 ~= 0' }, ['u_true', 'cond', 'u_false'], ['y']);
const mux = (id: string) => B(id, 'MUX', { numInputs: 3 }, 'Signal Routing/Mux', { Inputs: '3' }, ['in1', 'in2', 'in3'], ['y']);
const largest = (id: string) => B(id, 'Max', { numInputs: 1 }, 'Math Operations/MinMax', { Function: 'max', Inputs: '1' }, ['in1'], ['out']);
const either = (id: string) => B(id, 'OR', { numInputs: 2 }, 'Logic and Bit Operations/Logical Operator', { Operator: 'OR', Inputs: '2' }, ['in1', 'in2'], ['out']);
const trigonometry = (id: string, name: 'sin' | 'asin') => B(id, name.toUpperCase(), {}, 'Math Operations/Trigonometric Function', { Operator: name }, ['u'], ['y']);
/** Continuous state, integrated by the solver of the plant (forward Euler, 1 ms). */
const integrator = (id: string, start: number) => B(id, 'Integrator', { initialCondition: start }, 'Continuous/Integrator', { InitialCondition: num(start) }, ['in'], ['out']);
const accumulator = (id: string) => B(id, 'INTEGRATOR_DISCRETE', { method: 'forward_euler', sample_time: TICK, initial_condition: 0 }, 'Discrete/Discrete-Time Integrator',
  { IntegratorMethod: 'Integration: Forward Euler', gainval: '1', InitialCondition: '0', SampleTime: num(TICK) }, ['u'], ['y']);
const lowPass = (id: string, fc: number): Block => {
  const alpha = TICK / (1 / (2 * Math.PI * fc) + TICK);
  return B(id, 'LOW_PASS_FILTER', { fc, sampleTime: TICK }, 'Discrete/Discrete Transfer Fcn', { Numerator: `[${alpha} 0]`, Denominator: `[1 ${alpha - 1}]`, SampleTime: num(TICK) }, ['u'], ['y']);
};
const pi = (id: string, Kp: number, Ki: number, max: number) => B(id, 'PID_CONTROLLER',
  { Kp, Ki, Kd: 0, N: 100, beta: 1, gamma: 0, min: -max, max, mode: 'PID', method: 'forward_euler', sampleTime: TICK }, 'Discrete/Discrete PID Controller (2DOF)',
  { Controller: 'PID', Form: 'Parallel', P: num(Kp), I: num(Ki), D: '0', N: '100', b: '1', c: '0', LimitOutput: 'on', UpperSaturationLimit: num(max), LowerSaturationLimit: num(-max),
    AntiWindupMode: 'clamping', TimeDomain: 'Discrete-time', SampleTime: num(TICK), IntegratorMethod: 'Forward Euler', FilterMethod: 'Forward Euler' }, ['r', 'y'], ['u']);

const D = (title: string, ins: string, outs: string, blocks: Block[], wires: string): Diagram => ({
  title, ins: ins.split(' '), outs: outs.split(' '), blocks,
  wires: wires.split(',').map((text) => { const [from, to] = text.trim().split('>'); return [from.trim(), to.trim()] as const; }),
});
const subsystem = (id: string, inside: Diagram): Block =>
  ({ id, type: 'Subsystem', params: { name: id }, ins: inside.ins, outs: inside.outs, sl: { lib: 'built-in/Subsystem', params: {} }, inside });
const PHASES = ['a', 'b', 'c'] as const;
const each = (text: (phase: string, at: number) => string): string => PHASES.map(text).join(', ');

// ---- Sensing: what a microcontroller computes from its ADC samples
const openPhase = D('Voltage of the phase that is not switched, else 0', 'high low v', 'v_open',
  [either('Driven'), constant('Zero', 0), choose('Open')], 'high>Driven.in1, low>Driven.in2, Zero.out>Open.u_true, Driven.out>Open.cond, v>Open.u_false, Open.y>v_open');
export const sensing = D('Back-EMF of the open phase, speed estimate, peak current',
  'va vb vc ia ib ic idc vdc duty driven slope gate_ah gate_al gate_bh gate_bl gate_ch gate_cl', 'bemf speed_est i_peak', [
    subsystem('Open_a', openPhase), subsystem('Open_b', openPhase), subsystem('Open_c', openPhase), sum('Total', '+++'), gain('Star', 1 / 3), sum('Open', '+++'),
    sum('ToStar', '+-'), gain('Scale', 1.5), product('Sign'),
    product('Applied'), gain('Drop', 2 * M.R), sum('Emf', '+-'), mux('Voltages'), largest('Highest'), negative('Minus_a'), negative('Minus_b'), negative('Minus_c'), mux('Turned'), largest('Lowest'), sum('Spread', '++'), choose('Source'),
    gain('ToSpeed', 30 / Math.PI / (2 * M.ke)), lowPass('Filter', C.speedFilter),
    absolute('Abs_a'), absolute('Abs_b'), absolute('Abs_c'), mux('Currents'), largest('Peak'),
  ], `${each((p) => `gate_${p}h>Open_${p}.high, gate_${p}l>Open_${p}.low, v${p}>Open_${p}.v`)}, ${each((p, n) => `v${p}>Total.in${n + 1}, Open_${p}.v_open>Open.in${n + 1}`)},
    Total.out>Star.u, Open.out>ToStar.in1, Star.y>ToStar.in2, ToStar.out>Scale.u, Scale.y>Sign.in1, slope>Sign.in2, Sign.y>bemf,
    duty>Applied.in1, vdc>Applied.in2, idc>Drop.u, Applied.y>Emf.in1, Drop.y>Emf.in2, ${each((p, n) => `v${p}>Voltages.in${n + 1}`)},
    Voltages.y>Highest.in1, ${each((p, n) => `v${p}>Minus_${p}.in, Minus_${p}.out>Turned.in${n + 1}`)}, Turned.y>Lowest.in1, Highest.out>Spread.in1, Lowest.out>Spread.in2,
    Emf.out>Source.u_true, driven>Source.cond, Spread.out>Source.u_false, Source.y>ToSpeed.u, ToSpeed.y>Filter.u, Filter.y>speed_est,
    ${each((p, n) => `i${p}>Abs_${p}.in, Abs_${p}.out>Currents.in${n + 1}`)}, Currents.y>Peak.in1, Peak.out>i_peak`);

// ---- Run: the speed controller
export const speedLoop = D('Speed controller: feed-forward plus PI with limits and anti-windup', 'ref speed_est', 'duty',
  [pi('PI', C.Kp, C.Ki, C.trim), gain('FeedForward', C.feedForward), sum('Add', '++'), limit('Limit', C.dutyMin, C.dutyMax)],
  'ref>PI.r, speed_est>PI.y, ref>FeedForward.u, PI.u>Add.in1, FeedForward.y>Add.in2, Add.out>Limit.u, Limit.y>duty');

// ---- Measuring: the integrators are held between two runs
export const metering = D('Energy from the DC link and running time, held between the runs', 'vdc idc duty', 'energy run_time',
  [product('Power', 3), accumulator('EnergySum'), constant('One', 1), accumulator('TimeSum')], 'vdc>Power.in1, idc>Power.in2, duty>Power.in3, Power.y>EnergySum.u, EnergySum.y>energy, One.out>TimeSum.u, TimeSum.y>run_time');

// ---- Plant: averaged inverter, trapezoidal back-EMF, star-connected motor, fan
const leg = D('One leg: high switch, low switch, or open with the free-wheeling diodes', 'high low bus vdc middle e i', 'v driven_part i_dc', [
  constant('Zero', 0), gain('Diode', M.diode), sum('Free', '++-'), sum('Below', '+-'), limit('Top', 0, 1000), sum('Back', '+-'), limit('Bottom', 0, 1000),
  choose('PullLow'), choose('PullHigh'), choose('Pick'), sum('Net', '+-'), either('Driven'), choose('Part'), choose('Current'),
], `e>Free.in1, middle>Free.in2, i>Diode.u, Diode.y>Free.in3, vdc>Below.in1, Free.out>Below.in2, Below.out>Top.u, vdc>Back.in1, Top.y>Back.in2, Back.out>Bottom.u,
  Zero.out>PullLow.u_true, low>PullLow.cond, Bottom.y>PullLow.u_false, bus>PullHigh.u_true, high>PullHigh.cond, PullLow.y>PullHigh.u_false, PullHigh.y>v,
  bus>Pick.u_true, high>Pick.cond, Zero.out>Pick.u_false, Pick.y>Net.in1, e>Net.in2, high>Driven.in1, low>Driven.in2, Net.out>Part.u_true, Driven.out>Part.cond, Zero.out>Part.u_false, Part.y>driven_part,
  i>Current.u_true, high>Current.cond, Zero.out>Current.u_false, Current.y>i_dc`);
const inverter = D('Three-phase inverter, averaged over the PWM period', 'gate_ah gate_al gate_bh gate_bl gate_ch gate_cl driven duty vdc ea eb ec ia ib ic', 'va vb vc idc', [
  product('Bus'), subsystem('Leg_a', leg), subsystem('Leg_b', leg), subsystem('Leg_c', leg), sum('Parts', '+++'), gain('Half', 0.5), gain('HalfLink', 0.5), choose('Middle'), sum('Link', '+++'),
], `duty>Bus.in1, vdc>Bus.in2, ${each((p, n) => `gate_${p}h>Leg_${p}.high, gate_${p}l>Leg_${p}.low, Bus.y>Leg_${p}.bus, vdc>Leg_${p}.vdc, Middle.y>Leg_${p}.middle, e${p}>Leg_${p}.e, i${p}>Leg_${p}.i,
  Leg_${p}.driven_part>Parts.in${n + 1}, Leg_${p}.i_dc>Link.in${n + 1}, Leg_${p}.v>v${p}`)}, Parts.out>Half.u, vdc>HalfLink.u, Half.y>Middle.u_true, driven>Middle.cond, HalfLink.y>Middle.u_false, Link.out>idc`);
const wave = D('Trapezoid of one phase: +1 and -1 for 120 degrees, straight lines between', 'angle', 'shape',
  [trigonometry('Sine', 'sin'), trigonometry('Triangle', 'asin'), gain('Steep', 6 / Math.PI), limit('Flat', -1, 1)], 'angle>Sine.u, Sine.y>Triangle.u, Triangle.y>Steep.u, Steep.y>Flat.u, Flat.y>shape');
const backEmf = D('Back-EMF: e = ke * speed * trapezoid(electrical angle - 0, 120, 240 degrees)', 'speed angle', 'ea eb ec sa sb sc', [
  gain('Ke', M.ke), constant('Shift_b', -2 * Math.PI / 3), constant('Shift_c', 2 * Math.PI / 3), sum('Angle_b', '++'), sum('Angle_c', '++'),
  ...PHASES.flatMap((p) => [subsystem(`Wave_${p}`, wave), product(`Emf_${p}`)]),
], `speed>Ke.u, angle>Wave_a.angle, angle>Angle_b.in1, Shift_b.out>Angle_b.in2, Angle_b.out>Wave_b.angle, angle>Angle_c.in1, Shift_c.out>Angle_c.in2, Angle_c.out>Wave_c.angle,
  ${each((p) => `Wave_${p}.shape>Emf_${p}.in1, Ke.y>Emf_${p}.in2, Emf_${p}.y>e${p}, Wave_${p}.shape>s${p}`)}`);
const winding = D('Winding: L di/dt = v - e - star point - R i', 'v e star i', 'didt', [gain('R', M.R), sum('Net', '+---'), gain('PerL', WINDING_GAIN)],
  'v>Net.in1, e>Net.in2, star>Net.in3, i>R.u, R.y>Net.in4, Net.out>PerL.u, PerL.y>didt');
const motor = D('Star-connected motor: three currents and the torque', 'va vb vc ea eb ec sa sb sc', 'ia ib ic torque', [
  sum('Star', '+++---'), gain('Third', 1 / 3), ...PHASES.flatMap((p) => [subsystem(`Winding_${p}`, winding), integrator(`I_${p}`, 0), product(`T_${p}`)]), sum('Shapes', '+++'), gain('Kt', M.ke),
], `${each((p, n) => `v${p}>Star.in${n + 1}, e${p}>Star.in${n + 4}, v${p}>Winding_${p}.v, e${p}>Winding_${p}.e, Third.y>Winding_${p}.star, I_${p}.out>Winding_${p}.i, Winding_${p}.didt>I_${p}.in,
  I_${p}.out>i${p}, s${p}>T_${p}.in1, I_${p}.out>T_${p}.in2, T_${p}.y>Shapes.in${n + 1}`)}, Star.out>Third.u, Shapes.out>Kt.u, Kt.y>torque`);
const fan = D('Rotor and fan: J dw/dt = torque - fan * w |w| - viscous * w - friction', 'torque extra_load', 'speed angle rpm', [
  integrator('Omega', 0), integrator('Theta', M.angle0), gain('Poles', M.poles), absolute('Size'), product('Square'), gain('Fan', M.fan), gain('Viscous', M.viscous),
  gain('Sharp', 2), limit('Direction', -1, 1), constant('Friction', M.friction), sum('Static', '++'), product('Brake'), sum('Net', '+---'), gain('PerJ', 1 / M.J), gain('ToRpm', 30 / Math.PI),
], `Omega.out>Poles.u, Poles.y>Theta.in, Omega.out>Size.in, Omega.out>Square.in1, Size.out>Square.in2, Square.y>Fan.u, Omega.out>Viscous.u, Omega.out>Sharp.u, Sharp.y>Direction.u,
  Friction.out>Static.in1, extra_load>Static.in2, Static.out>Brake.in1, Direction.y>Brake.in2, torque>Net.in1, Fan.y>Net.in2, Viscous.y>Net.in3, Brake.y>Net.in4, Net.out>PerJ.u, PerJ.y>Omega.in,
  Omega.out>speed, Theta.out>angle, Omega.out>ToRpm.u, ToRpm.y>rpm`);
export const plant = D('Inverter, back-EMF, motor and fan', 'gate_ah gate_al gate_bh gate_bl gate_ch gate_cl driven duty vdc extra_load', 'va vb vc ea eb ec ia ib ic idc torque rpm',
  [subsystem('Inverter', inverter), subsystem('Back_EMF', backEmf), subsystem('Motor', motor), subsystem('Rotor_and_Fan', fan)],
  `${each((p) => `gate_${p}h>Inverter.gate_${p}h, gate_${p}l>Inverter.gate_${p}l`)}, driven>Inverter.driven, duty>Inverter.duty, vdc>Inverter.vdc,
  ${each((p) => `Back_EMF.e${p}>Inverter.e${p}, Motor.i${p}>Inverter.i${p}, Inverter.v${p}>Motor.v${p}, Back_EMF.e${p}>Motor.e${p}, Back_EMF.s${p}>Motor.s${p},
  Inverter.v${p}>v${p}, Back_EMF.e${p}>e${p}, Motor.i${p}>i${p}`)}, Inverter.idc>idc, Motor.torque>Rotor_and_Fan.torque, Motor.torque>torque, extra_load>Rotor_and_Fan.extra_load,
  Rotor_and_Fan.speed>Back_EMF.speed, Rotor_and_Fan.angle>Back_EMF.angle, Rotor_and_Fan.rpm>rpm`);
plant.order = ['Back_EMF', 'Inverter', 'Motor', 'Rotor_and_Fan'];

// ---- the chart
export interface State {
  name: string; parent: string; and?: boolean; entry?: string; during?: string; exit?: string;
  diagram?: Diagram; step?: number; held?: boolean;
  /** Stateflow: the regions Sensing and Plant are blocks beside the chart; Run and Measuring switch on an enabled subsystem. */
  outside?: boolean; flag?: string;
  /** Column and row on its layer, where the order is not enough. */
  at?: [number, number];
  /** The same for the ADIA canvas, where a layer shows one level only. */
  canvas?: [number, number];
}
const gates = (high: string, low: string, slope: number, sector: number) =>
  `${each((p) => `gate_${p}h = ${p === high}; gate_${p}l = ${p === low};`).replace(/;, /g, '; ')} slope = ${slope}; sector = ${sector};`;
const off = 'gate_ah = false; gate_al = false; gate_bh = false; gate_bl = false; gate_ch = false; gate_cl = false; slope = 0; sector = 0; driven = false;';
export const states: State[] = [
  { name: 'Fan_Drive', parent: '', and: true },
  { name: 'Sensing', parent: 'Fan_Drive', diagram: sensing, step: TICK, outside: true },
  { name: 'Supervisor', parent: 'Fan_Drive' }, { name: 'Commutation', parent: 'Fan_Drive', during: 'next = false; since = since + 1;' }, { name: 'Bridge', parent: 'Fan_Drive' }, { name: 'Metering', parent: 'Fan_Drive' },
  { name: 'Plant', parent: 'Fan_Drive', diagram: plant, step: TICK, outside: true },
  { name: 'Standby', parent: 'Supervisor', entry: 'mode = 0; duty = 0;' }, { name: 'Drive', parent: 'Supervisor' }, { name: 'Coast', parent: 'Supervisor', at: [1, 1], entry: 'mode = 4; duty = 0;' },
  { name: 'Fault', parent: 'Supervisor', at: [0, 1], canvas: [2, 0], entry: 'mode = 5; duty = 0; retries = retries + 1;', exit: 'fault = 0;' },
  { name: 'Align', parent: 'Drive', entry: 'mode = 1; duty = ALIGN_DUTY; rpm_forced = RAMP_START;' },
  { name: 'Ramp', parent: 'Drive', entry: 'mode = 2;', during: 'rpm_forced = rpm_forced + RAMP_STEP; duty = RAMP_DUTY + RAMP_GAIN * rpm_forced;' },
  { name: 'Run', parent: 'Drive', entry: 'mode = 3; ref = rpm_forced; retries = 0;', during: 'ref = ref + max(min(speed_ref - ref, REF_STEP), -REF_STEP);', diagram: speedLoop, step: TICK, flag: 'running' },
  { name: 'Off', parent: 'Commutation', entry: 'since = 0; next = false;', during: 'since = 0;' }, { name: 'Active', parent: 'Commutation' },
  { name: 'Hold', parent: 'Active', entry: 'since = 0;', during: 'since = 0;' }, { name: 'Forced', parent: 'Active', during: 'turn = turn + rpm_forced * TURN_GAIN;' }, { name: 'Sensorless', parent: 'Active' },
  { name: 'Blank', parent: 'Sensorless' }, { name: 'Wait', parent: 'Sensorless' }, { name: 'Integrate', parent: 'Sensorless', at: [1, 1], entry: 'flux = bemf * TS;', during: 'flux = flux + bemf * TS;' },
  { name: 'Open', parent: 'Bridge', entry: off }, { name: 'Switching', parent: 'Bridge', entry: 'driven = true;' },
  { name: 'S1', parent: 'Switching', entry: gates('a', 'b', -1, 1) }, { name: 'S2', parent: 'Switching', entry: gates('a', 'c', 1, 2) }, { name: 'S3', parent: 'Switching', entry: gates('b', 'c', -1, 3) },
  { name: 'S4', parent: 'Switching', at: [2, 1], entry: gates('b', 'a', 1, 4) }, { name: 'S5', parent: 'Switching', at: [1, 1], entry: gates('c', 'a', -1, 5) }, { name: 'S6', parent: 'Switching', at: [0, 1], entry: gates('c', 'b', 1, 6) },
  { name: 'Stopped', parent: 'Metering' }, { name: 'Measuring', parent: 'Metering', diagram: metering, step: TICK, held: true, flag: 'measuring' },
];

/** Column and row of a state on its layer: its own place, or the order in rows of three. */
export const cellOf = (item: State, canvas = false): [number, number] => {
  const at = states.filter((other) => other.parent === item.parent).indexOf(item);
  return (canvas ? item.canvas : undefined) ?? item.at ?? [at % 3, Math.floor(at / 3)];
};

export interface Arrow { src: string; dst: string; after?: number; when?: string; act?: string;
  /** Control point of the arrow on the ADIA canvas, where the straight one would hide another arrow. */
  via?: [number, number];
}
const DRIVE = 'in(Supervisor.Drive)';
export const arrows: Arrow[] = [
  { src: 'Standby', dst: 'Drive', when: 'run && vdc >= V_START' },
  { src: 'Drive', dst: 'Fault', when: 'i_peak > I_MAX', act: 'fault = 1;', via: [905, 40] }, { src: 'Drive', dst: 'Fault', when: 'vdc < V_MIN', act: 'fault = 2;', via: [905, 170] }, { src: 'Drive', dst: 'Fault', when: 'since > STALL_TICKS', act: 'fault = 3;', via: [905, 300] },
  { src: 'Drive', dst: 'Coast', when: '!run' },
  { src: 'Align', dst: 'Ramp', after: C.alignTicks }, { src: 'Ramp', dst: 'Run', when: 'rpm_forced >= RAMP_END' },
  { src: 'Coast', dst: 'Standby', when: 'speed_est < REST_SPEED', act: 'retries = 0;' },
  { src: 'Fault', dst: 'Standby', after: C.retryTicks, when: 'speed_est < REST_SPEED && retries < MAX_RETRIES', via: [660, 1150] }, { src: 'Fault', dst: 'Coast', when: '!run' },
  { src: 'Off', dst: 'Active', when: DRIVE }, { src: 'Active', dst: 'Off', when: `!${DRIVE}` },
  { src: 'Hold', dst: 'Forced', when: 'in(Supervisor.Drive.Ramp)', act: 'turn = 0; next = true; since = 0;' },
  { src: 'Forced', dst: 'Sensorless', when: 'in(Supervisor.Drive.Run)' }, { src: 'Forced', dst: 'Forced', when: 'turn >= 1', act: 'turn = turn - 1 + rpm_forced * TURN_GAIN; next = true; since = 0;' },
  { src: 'Blank', dst: 'Wait', after: C.blankTicks }, { src: 'Wait', dst: 'Integrate', when: 'bemf > 0' }, { src: 'Integrate', dst: 'Blank', when: 'flux >= FLUX_LIMIT', act: 'next = true; since = 0;' },
  { src: 'Open', dst: 'Switching', when: DRIVE }, { src: 'Switching', dst: 'Open', when: `!${DRIVE}` },
  ...[1, 2, 3, 4, 5, 6].map((n): Arrow => ({ src: `S${n}`, dst: `S${(n % 6) + 1}`, when: 'next' })),
  { src: 'Stopped', dst: 'Measuring', when: DRIVE }, { src: 'Measuring', dst: 'Stopped', when: `!${DRIVE}` },
];

export interface Data { name: string; type: 'single' | 'int32' | 'bool'; init: string; scope?: 'input' | 'output' | 'parameter'; unit?: string; min?: number; max?: number; text: string }
const parameter = (name: string, value: number, unit: string, text: string): Data => ({ name, type: 'single', init: num(value), scope: 'parameter', unit, text });
const output = (names: string, unit: string, text: string): Data[] => names.split(' ').map((name) => ({ name, type: 'single', init: '0', scope: 'output', unit, text }));
export const data: Data[] = [
  { name: 'run', type: 'bool', init: 'false', scope: 'input', text: 'Operator: run the fan' },
  { name: 'speed_ref', type: 'single', init: '400', scope: 'input', unit: 'rpm', text: 'Speed set point' },
  { name: 'vdc', type: 'single', init: '24', scope: 'input', unit: 'V', text: 'DC link voltage' },
  { name: 'extra_load', type: 'single', init: '0', scope: 'input', unit: 'N*m', text: 'Test: extra friction torque (gust, blocked fan)' },
  { name: 'mode', type: 'int32', init: '0', scope: 'output', text: '0 standby, 1 align, 2 ramp, 3 run, 4 coast, 5 fault' },
  { name: 'fault', type: 'int32', init: '0', scope: 'output', text: '0 none, 1 overcurrent, 2 undervoltage, 3 stall' },
  { name: 'retries', type: 'int32', init: '0', scope: 'output', text: 'Faults since the last successful start' },
  { name: 'sector', type: 'int32', init: '0', scope: 'output', text: '0 open, 1..6 commutation sector' },
  { name: 'driven', type: 'bool', init: 'false', scope: 'output', text: 'Two switches are on' },
  ...PHASES.flatMap((p) => ['h', 'l'].map((side): Data => ({ name: `gate_${p}${side}`, type: 'bool', init: 'false', scope: 'output', text: `Switch phase ${p.toUpperCase()}, ${side === 'h' ? 'high' : 'low'} side` }))),
  ...output('slope', '', 'Sign of the slope of the open phase'), ...output('duty', '', 'PWM duty cycle, 0..1'), ...output('ref', 'rpm', 'Speed reference after its rate limit'), ...output('rpm_forced', 'rpm', 'Speed of the forced ramp'),
  ...output('bemf', 'V', 'Back-EMF of the open phase'), ...output('speed_est', 'rpm', 'Speed estimate'), ...output('i_peak', 'A', 'Largest phase current'),
  ...output('flux', 'V*s', 'Integral of the back-EMF since its zero crossing'), ...output('energy', 'J', 'Energy from the DC link, all runs'), ...output('run_time', 's', 'Running time, all runs'),
  ...output('va vb vc', 'V', 'Phase voltage'), ...output('ea eb ec', 'V', 'Phase back-EMF'), ...output('ia ib ic', 'A', 'Phase current'), ...output('idc', 'A', 'DC link current while the PWM is on'),
  ...output('torque', 'N*m', 'Motor torque'), ...output('rpm', 'rpm', 'Speed of the fan'),
  { name: 'next', type: 'bool', init: 'false', text: 'Go to the next sector in this tick' }, { name: 'since', type: 'int32', init: '0', text: 'Ticks since the last commutation' },
  { name: 'turn', type: 'single', init: '0', text: 'Position in the forced sector, 0..1' },
  parameter('TS', TICK, 's', 'Control period'), parameter('I_MAX', C.overCurrent, 'A', 'Overcurrent limit'), parameter('V_MIN', C.underVoltage, 'V', 'Undervoltage limit'), parameter('V_START', C.startVoltage, 'V', 'Lowest voltage for a start'),
  { ...parameter('STALL_TICKS', C.stallTicks, 'ms', 'Longest time in one sector'), type: 'int32' }, { ...parameter('MAX_RETRIES', C.maxRetries, '', 'Starts tried after a fault'), type: 'int32' },
  parameter('REST_SPEED', C.restSpeed, 'rpm', 'Below this the fan counts as standing'), parameter('ALIGN_DUTY', C.alignDuty, '', 'Duty cycle of the alignment'), parameter('RAMP_START', C.rampStart, 'rpm', 'First speed of the forced ramp'),
  parameter('RAMP_END', C.rampEnd, 'rpm', 'Speed at which the back-EMF takes over'), parameter('RAMP_STEP', C.rampStep, 'rpm', 'Forced ramp per tick'), parameter('RAMP_DUTY', C.rampDuty, '', 'Duty cycle of the ramp at 0 rpm'),
  parameter('RAMP_GAIN', C.rampGain, '1/rpm', 'Duty cycle of the ramp per rpm'), parameter('REF_STEP', C.refStep, 'rpm', 'Change of the reference per tick'),
  parameter('TURN_GAIN', M.poles * 6 / 60000, '', 'Sectors per rpm and tick'), parameter('FLUX_LIMIT', C.flux, 'V*s', 'Back-EMF integral of 30 electrical degrees'),
];

/** The test run: start, speed step, load gust, undervoltage, stop and coast, second start, blocked fan (overcurrent, then a start that stalls). */
export const TICKS = 18500;
export const inputs: FanInput[] = Array.from({ length: TICKS + 1 }, (_, k) => ({
  run: (k > 50 && k < 8000) || k > 9500, speed_ref: k < 4500 ? 400 : 550, vdc: k > 6200 && k < 6215 ? 15 : 24, extra_load: k > 5200 && k < 5600 ? 0.08 : k > 13500 ? 3 : 0,
}));
