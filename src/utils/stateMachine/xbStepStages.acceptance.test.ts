/**
 * Step, SATURATION, DEADZONE and SWITCH under the solver ode4: as in Simulink R2026b (scripts/matlab/adia_xb_accuracy.m) they
 * are evaluated at every solver stage. Canvas engine, reference simulation of the chart and compiled C agree with an ode4 written here.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { buildModel, runModel } from '../../engine/xbridges/testkit/model';
import { createGeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { execute, L, M, S, simulate, V } from './smChartTestKit';

const TICK = 0.01; const TICKS = 12;
const workspace = createGeneratedCodeTestWorkspace('xb-step-stages');
afterAll(() => workspace.cleanup());

const node = (id: string, type: string, params: Record<string, unknown>, ins: string[], outs: string[]) => ({
  id, type, position: { x: 0, y: 0 }, data: { type, params, inputs: ins.map((port) => ({ id: port, name: port, direction: 'input' })), outputs: outs.map((port) => ({ id: port, name: port, direction: 'output' })) } });
const edge = (source: string, sourceHandle: string, target: string, targetHandle: string) => ({ id: `${source}-${target}`, source, sourceHandle, target, targetHandle });
/** x' = 9 (step - x), x(0) = 0.5; the Step goes from 1 to 3. */
const chart = (stepTime: number, stepSeconds: number) => M([S('Run', { autostart: true, isXBridges: true, xBridgesModel: {
  nodes: [node('Jump', 'Step', { stepTime, initialValue: 1, finalValue: 3 }, [], ['out']), node('Error', 'Sum', { signs: '+-', numInputs: 2 }, ['in1', 'in2'], ['out']),
    node('Rate', 'GAIN', { gain: 9 }, ['u'], ['y']), node('State', 'Integrator', { initialCondition: 0.5 }, ['in'], ['out']), node('Out', 'Outport', { name: 'x' }, ['in'], ['out'])],
  edges: [edge('Jump', 'out', 'Error', 'in1'), edge('State', 'out', 'Error', 'in2'), edge('Error', 'out', 'Rate', 'u'), edge('Rate', 'y', 'State', 'in'), edge('State', 'out', 'Out', 'in')],
  mappings: [{ smVarId: 'x', blockId: 'Out', portId: 'out', direction: 'out' }],
  solver: { kind: 'rk4', stepSeconds }, policy: { memory: 'reset', numericFault: 'escalate' } } })], [], [V('x', 'double', '0')], [L('root', null, 'OR', ['Run'])]);

const reference = (stepTime: number, h: number): number[] => {
  const f = (k: number, x: number) => 9 * ((k * h < stepTime - 1e-9 ? 1 : 3) - x);
  let x = 0.5; const all = [x];
  for (let k = 0; k < Math.round(TICKS * TICK / h); k += 1) {
    const k1 = f(k, x); const k2 = f(k + 0.5, x + h / 2 * k1); const k3 = f(k + 0.5, x + h / 2 * k2); const k4 = f(k + 1, x + h * k3);
    x += h / 6 * (k1 + 2 * k2 + 2 * k3 + k4); all.push(x);
  }
  return all;
};

describe('Step at the stages of ode4', () => {
  it.each([[0.05, 0.01], [0.01, 0.01], [0, 0.01], [0.05, 0.005], [0.01, 0.0025]])('step time %s s, solver step %s s', (stepTime, h) => {
    const wanted = reference(stepTime, h);
    const canvas = runModel(buildModel({ blocks: [{ id: 'Jump', type: 'Step', params: { stepTime, initialValue: 1, finalValue: 3 } }, { id: 'Error', type: 'Sum', params: { signs: '+-' } },
      { id: 'Rate', type: 'GAIN', params: { gain: 9 } }, { id: 'State', type: 'Integrator', params: { initialCondition: 0.5 } }],
    wires: ['Jump.out -> Error.in1', 'State.out -> Error.in2', 'Error.out -> Rate.u', 'Rate.y -> State.in'] }), { solver: 'rk4', dt: h, stopTime: TICKS * TICK, probes: ['State.out'] });
    canvas.signals['State.out'].forEach((value, k) => expect(Math.abs(Number(value) - wanted[k])).toBeLessThan(1e-12));

    const ops = Array<'tick'>(TICKS - 1).fill('tick'); const model = chart(stepTime, h);
    const simulated = simulate(model, ops); const compiled = execute(workspace.directory, model, ops);
    // The output of a tick is the state at the start of its last solver step; X-Bridges states compute in single precision.
    const perTick = Math.round(TICK / h);
    const offset = simulated.findIndex((frame) => frame.values.x !== 0);
    simulated.slice(offset).forEach((frame, k) => expect(Math.abs(frame.values.x - wanted[(k + 1) * perTick - 1]), `tick ${k}`).toBeLessThan(1e-6));
    compiled.forEach((frame, k) => expect(Math.abs(frame.values.x - simulated[k].values.x), `C, tick ${k}`).toBeLessThan(1e-12));
  });
});

/** x' = 9 (u(x) - x) + 4, x(0) = -0.2: x rises through the limits and the threshold, which lie inside a step. */
const BLOCKS = {
  SATURATION: { params: { lowerLimit: -0.1, upperLimit: 0.237 }, port: 'u', law: (x: number) => Math.min(Math.max(x, -0.1), 0.237) },
  DEADZONE: { params: { lowerLimit: -0.1, upperLimit: 0.237 }, port: 'u', law: (x: number) => (x > 0.237 ? x - 0.237 : x < -0.1 ? x + 0.1 : 0) },
  SWITCH: { params: { threshold: 0.237, criteria: '>=' }, port: 'ctrl', law: (x: number) => (x >= 0.237 ? 1 : -0.5) },
} as const;
describe('blocks with a limit or a threshold at the stages of ode4', () => {
  it.each((['SATURATION', 'DEADZONE', 'SWITCH'] as const).flatMap((type) => [0.01, 0.005].map((h) => [type, h] as const)))('%s, solver step %s s', (type, h) => {
    const { params, port, law } = BLOCKS[type]; const isSwitch = type === 'SWITCH';
    const rate = (x: number) => 9 * (law(x) - x + 4 / 9); let x = -0.2; const wanted = [x];
    for (let k = 0; k < Math.round(TICKS * TICK / h); k += 1) {
      const k1 = rate(x); const k2 = rate(x + h / 2 * k1); const k3 = rate(x + h / 2 * k2); const k4 = rate(x + h * k3);
      x += h / 6 * (k1 + 2 * k2 + 2 * k3 + k4); wanted.push(x);
    }
    const constants = [['Push', 4 / 9], ...(isSwitch ? [['One', 1], ['Two', -0.5]] : [])] as Array<[string, number]>;
    const canvas = runModel(buildModel({
      blocks: [...constants.map(([id, value]) => ({ id, type: 'Constant', params: { value } })), { id: 'Law', type, params }, { id: 'Error', type: 'Sum', params: { signs: '+-+' } },
        { id: 'Rate', type: 'GAIN', params: { gain: 9 } }, { id: 'State', type: 'Integrator', params: { initialCondition: -0.2 } }],
      wires: [`State.out -> Law.${port}`, ...(isSwitch ? ['One.out -> Law.u1', 'Two.out -> Law.u2'] : []), 'Law.y -> Error.in1', 'State.out -> Error.in2', 'Push.out -> Error.in3', 'Error.out -> Rate.u', 'Rate.y -> State.in'],
    }), { solver: 'rk4', dt: h, stopTime: TICKS * TICK, probes: ['State.out'] });
    canvas.signals['State.out'].forEach((value, k) => expect(Math.abs(Number(value) - wanted[k]), `canvas ${k}`).toBeLessThan(1e-12));

    const model = M([S('Run', { autostart: true, isXBridges: true, xBridgesModel: {
      nodes: [...constants.map(([id, value]) => node(id, 'Constant', { value }, [], ['out'])), node('Law', type, params, isSwitch ? ['u1', 'ctrl', 'u2'] : ['u'], ['y']),
        node('Error', 'Sum', { signs: '+-+', numInputs: 3 }, ['in1', 'in2', 'in3'], ['out']), node('Rate', 'GAIN', { gain: 9 }, ['u'], ['y']),
        node('State', 'Integrator', { initialCondition: -0.2 }, ['in'], ['out']), node('Out', 'Outport', { name: 'x' }, ['in'], ['out'])],
      edges: [edge('State', 'out', 'Law', port), ...(isSwitch ? [edge('One', 'out', 'Law', 'u1'), edge('Two', 'out', 'Law', 'u2')] : []), edge('Law', 'y', 'Error', 'in1'), edge('State', 'out', 'Error', 'in2'),
        edge('Push', 'out', 'Error', 'in3'), edge('Error', 'out', 'Rate', 'u'), edge('Rate', 'y', 'State', 'in'), edge('State', 'out', 'Out', 'in')],
      mappings: [{ smVarId: 'x', blockId: 'Out', portId: 'out', direction: 'out' }],
      solver: { kind: 'rk4', stepSeconds: h }, policy: { memory: 'reset', numericFault: 'escalate' } } })], [], [V('x', 'double', '0')], [L('root', null, 'OR', ['Run'])]);
    const ops = Array<'tick'>(TICKS - 1).fill('tick');
    const simulated = simulate(model, ops); const compiled = execute(workspace.directory, model, ops);
    const perTick = Math.round(TICK / h); const offset = simulated.findIndex((frame) => frame.values.x !== 0);
    expect(simulated.length - offset).toBeGreaterThan(9);
    simulated.slice(offset).forEach((frame, k) => expect(Math.abs(frame.values.x - wanted[(k + 1) * perTick - 1]), `tick ${k}`).toBeLessThan(1e-6));
    compiled.forEach((frame, k) => expect(Math.abs(frame.values.x - simulated[k].values.x), `C, tick ${k}`).toBeLessThan(1e-12));
  });
});
