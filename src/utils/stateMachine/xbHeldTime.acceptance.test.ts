/**
 * Time of an X-Bridges diagram whose state is left and entered again. Reset: it starts at 0 at every entry. Held (`retain`):
 * Step, Clock and WaveformGen have the time since the start of the chart, as Step, Digital Clock and Sine Wave in a Simulink
 * based state of Stateflow R2026b (scripts/matlab/adia_xb_held_time.m); the integrator goes on from its last value.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { createGeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { generateCArtifacts } from './smCGenerator';
import { execute, front, L, M, runPackageTests, S, simulate, T, V } from './smChartTestKit';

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
      runs.forEach((k) => {
        const start = (memory === 'reset' ? k % 5 : k) * TICK; const shown = start + (TICK - h); // the last solver step of the tick
        expect(simulated[k].values.u, `u, tick ${k}`).toBe(shown < STEP_TIME - 1e-9 ? 1 : 3);
        if (clock) expect(simulated[k].values.t, `t, tick ${k}`).toBeCloseTo(shown, 6);
      });
      expect(new Set(simulated.map((frame) => frame.values.u)).size).toBe(memory === 'reset' ? 1 : 2);
    });
});

describe('the values Stateflow R2026b printed (adia_xb_held_time.m)', () => {
  const step = [1, 1, 1, 1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3];
  const digital = [0, 0.01, 0.02, 0.02, 0.02, 0.05, 0.06, 0.07, 0.07, 0.07, 0.1, 0.11, 0.12, 0.12, 0.12, 0.15, 0.16, 0.17, 0.17, 0.17, 0.2, 0.21, 0.22, 0.22];
  const sine = [0, 0.0627905, 0.125333, 0.125333, 0.125333, 0.309017, 0.368125, 0.425779, 0.425779, 0.425779, 0.587785, 0.637424, 0.684547, 0.684547, 0.684547, 0.809017, 0.844328, 0.876307, 0.876307, 0.876307, 0.951057, 0.968583, 0.982287, 0.982287];
  const count = [0, 1, 2, 2, 2, 3, 4, 5, 5, 5, 6, 7, 8, 8, 8, 9, 10, 11, 11, 11, 12, 13, 14, 14];
  it('Step, clock, sine and discrete integrator in a Held state: simulation and compiled C', () => {
    const outs = [['s', 'Jump', 'out'], ['c', 'Time', 'clk'], ['w', 'Wave', 'out'], ['n', 'Sum', 'y']];
    const model = M([S('Run', { autostart: true, isXBridges: true, xBridgesModel: {
      // 0.06 s: a Step time is a whole number of ticks in ADIA; 0.055 s changes in the same tick.
      nodes: [node('Jump', 'Step', { stepTime: 0.06, initialValue: 1, finalValue: 3 }, [], ['out']), node('Time', 'Clock', {}, [], ['clk']),
        node('Wave', 'WaveformGen', { type: 'Sine', amp: 1, freq: 1, offset: 0, phase: 0 }, [], ['out']), node('Hundred', 'Constant', { value: 100 }, [], ['out']),
        node('Sum', 'INTEGRATOR_DISCRETE', { method: 'forward_euler', sample_time: TICK, initial_condition: 0 }, ['u'], ['y']),
        ...outs.map(([name]) => node(`Out_${name}`, 'Outport', { name }, ['in'], ['out']))],
      edges: [edge('Hundred', 'out', 'Sum', 'u'), ...outs.map(([name, block, port]) => edge(block, port, `Out_${name}`, 'in'))],
      mappings: outs.map(([name]) => ({ smVarId: name, blockId: `Out_${name}`, portId: 'out', direction: 'out' })),
      solver: { kind: 'euler', stepSeconds: TICK }, policy: { memory: 'retain', numericFault: 'escalate' } } }), S('Off')],
    [T('leave', 'Run', 'Off', { type: 'after', afterTicks: 3 }), T('enter', 'Off', 'Run', { type: 'after', afterTicks: 2 })], outs.map(([name]) => V(name, 'double', '0')), [L('root', null, 'OR', ['Run', 'Off'])]);
    const ops = Array<'tick'>(23).fill('tick');
    for (const frames of [simulate(model, ops), execute(workspace.directory, model, ops)]) {
      for (const [name, wanted] of [['s', step], ['c', digital], ['w', sine], ['n', count]] as const) frames.forEach((frame, k) => expect(Math.abs(frame.values[name] - wanted[k]), `${name}, tick ${k}`).toBeLessThan(1e-6));
    }
  });
});

describe('generated files', () => {
  const files = (memory: 'reset' | 'retain') => generateCArtifacts(front(chart(memory, 'rk4', 0.005, true)).ir!, { includeVerificationPackage: true, directedTests: true }).files;
  it('only a chart with a Held diagram that reads the time keeps a chart time; SM_Init and SM_Reset set it to 0', () => {
    expect(files('reset').some((file) => file.content.includes('chart_time_ms'))).toBe(false);
    const core = files('retain').find((file) => file.name === 'production/sm_core.c')!.content;
    expect(core.match(/instance->chart_time_ms = 0\.0;/g)).toHaveLength(2);
    expect(core.match(/instance->chart_time_ms \+= \(double\)SM_TICK_MS;/g)).toHaveLength(1);
  });
  it('the generated unit tests of the Held chart compile and pass', () => {
    const output = runPackageTests(join(workspace.directory, 'package'), files('retain'));
    expect(output.split('\n').filter((line) => /RESULT: .* FAIL/.test(line))).toEqual([]);
    const planned = [...output.matchAll(/Starting test suite with (\d+) test cases/g)].reduce((sum, row) => sum + Number(row[1]), 0);
    expect(planned).toBeGreaterThan(0);
    expect(output.match(/RESULT: \S+ PASS/g)).toHaveLength(planned);
  }, 60_000);
});
