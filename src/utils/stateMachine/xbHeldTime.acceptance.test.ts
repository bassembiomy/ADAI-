/**
 * Time of an X-Bridges diagram whose state is left and entered again. Reset: it starts at 0 at every entry. Held (`retain`):
 * it goes on from the last exit, for Step as for Clock, in the simulation and in the compiled C.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { execute, L, M, S, simulate, T, V } from './smChartTestKit';

const workspace = createGeneratedCodeTestWorkspace('xb-held-time');
afterAll(() => workspace.cleanup());
const node = (id: string, type: string, params: Record<string, unknown>, ins: string[], outs: string[]) => ({
  id, type, position: { x: 0, y: 0 }, data: { type, params, inputs: ins.map((port) => ({ id: port, name: port, direction: 'input' })), outputs: outs.map((port) => ({ id: port, name: port, direction: 'output' })) } });
const edge = (source: string, sourceHandle: string, target: string, targetHandle: string) => ({ id: `${source}-${target}`, source, sourceHandle, target, targetHandle });

const TICK = 0.01; const STEP_TIME = 0.05;
/** Run is active for 3 ticks, Off for 2, again and again. A Clock, a Step and the integral of a second Step. */
const chart = (memory: 'reset' | 'retain', kind: 'euler' | 'rk4', stepSeconds: number, withClock: boolean) => M([S('Run', { autostart: true, isXBridges: true, xBridgesModel: {
  nodes: [node('Jump', 'Step', { stepTime: STEP_TIME, initialValue: 1, finalValue: 3 }, [], ['out']), node('State', 'Integrator', { initialCondition: 0 }, ['in'], ['out']),
    node('OutU', 'Outport', { name: 'u' }, ['in'], ['out']), node('OutX', 'Outport', { name: 'x' }, ['in'], ['out']),
    ...(withClock ? [node('Time', 'Clock', {}, [], ['clk']), node('OutT', 'Outport', { name: 't' }, ['in'], ['out'])] : [])],
  edges: [edge('Jump', 'out', 'State', 'in'), edge('Jump', 'out', 'OutU', 'in'), edge('State', 'out', 'OutX', 'in'), ...(withClock ? [edge('Time', 'clk', 'OutT', 'in')] : [])],
  mappings: [['u', 'OutU'], ['x', 'OutX'], ...(withClock ? [['t', 'OutT']] : [])].map(([smVarId, blockId]) => ({ smVarId, blockId, portId: 'out', direction: 'out' })),
  solver: { kind, stepSeconds }, policy: { memory, numericFault: 'escalate' } } }), S('Off')],
[T('leave', 'Run', 'Off', { type: 'after', afterTicks: 3 }), T('enter', 'Off', 'Run', { type: 'after', afterTicks: 2 })], [V('u', 'double', '0'), V('x', 'double', '0'), V('t', 'double', '0')], [L('root', null, 'OR', ['Run', 'Off'])]);

describe('time of a diagram in a state that is entered again', () => {
  it.each((['reset', 'retain'] as const).flatMap((memory) => ([['euler', 0.01], ['rk4', 0.01], ['rk4', 0.005]] as const).flatMap(([kind, h]) => [true, false].map((clock) => [memory, kind, h, clock] as const))))(
    '%s, %s, solver step %s s, Clock %s', (memory, kind, h, clock) => {
      const ops = Array<'tick'>(24).fill('tick'); const model = chart(memory, kind, h, clock);
      const simulated = simulate(model, ops); const compiled = execute(workspace.directory, model, ops);
      compiled.forEach((frame, k) => { for (const name of ['u', 'x', 't']) expect(Math.abs(frame.values[name] - simulated[k].values[name]), `${name}, tick ${k}`).toBeLessThan(1e-12); });
      // The diagram runs in 3 of every 5 ticks, the first time in tick 0.
      const runs = simulated.map((_, k) => k).filter((k) => k % 5 < 3);
      runs.forEach((k, count) => {
        const start = (memory === 'reset' ? k % 5 : count) * TICK; const shown = start + (TICK - h); // the last solver step of the tick
        expect(simulated[k].values.u, `u, tick ${k}`).toBe(shown < STEP_TIME - 1e-9 ? 1 : 3);
        if (clock) expect(simulated[k].values.t, `t, tick ${k}`).toBeCloseTo(shown, 6);
      });
      expect(new Set(simulated.map((frame) => frame.values.u)).size).toBe(memory === 'reset' ? 1 : 2);
    });
});
