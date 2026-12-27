/**
 * A Step under the solver ode4: as in Simulink R2026b (scripts/matlab/adia_xb_accuracy.m) it is evaluated at the time of
 * every solver stage. Canvas engine, reference simulation of the chart and compiled C agree with an ode4 written here.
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
