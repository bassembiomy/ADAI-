/**
 * BLDC_Fan_Inverter.adia (a sensorless BLDC fan drive: state machine, X-Bridges diagrams, back-EMF model) as the app saved
 * it: accepted, simulation = compiled C, the compiled C = the drive written a second time as plain equations in double
 * (bldcFanReference.ts), and the values in the MATLAB script are the ones of this file.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compareRuns, equationsRun, matlabScript } from '../../../scripts/lib/bldcFanMatlab';
import { CONTROL, MOTOR } from '../../../scripts/lib/bldcFanParameters';
import { inputs } from '../../../scripts/lib/bldcFanSpec';
import { createGeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { execute, front, simulate } from './smChartTestKit';

const ROOT = resolve(__dirname, '../../..');
const project = JSON.parse(readFileSync(join(ROOT, 'BLDC_Fan_Inverter.adia'), 'utf8'));
const model = { schemaVersion: 5, ...Object.fromEntries(['tickMs', 'safetyMode', 'states', 'junctions', 'transitions', 'variables', 'layers', 'functions', 'enumTypes'].map((key) => [key, project[key]])) };
const workspace = createGeneratedCodeTestWorkspace('bldc-fan');
afterAll(() => workspace.cleanup());
const frames = execute(join(workspace.directory, 'c'), model, inputs.slice(1) as never);
const values = frames.map((frame) => frame.values);
const at = (ms: number) => values[ms];

describe('BLDC_Fan_Inverter.adia', () => {
  it('is accepted, and the held policy is on the energy meter only', () => {
    expect(front(model).errors).toEqual([]);
    const policies = Object.fromEntries(project.states.filter((s: { isXBridges?: boolean }) => s.isXBridges).map((s: { name: string; xBridgesModel: { policy: { memory: string } } }) => [s.name, s.xBridgesModel.policy.memory]));
    expect(policies).toEqual({ Sensing: 'reset', Run: 'reset', Measuring: 'retain', Plant: 'reset' });
    expect(frames.some((frame) => frame.fault)).toBe(false);
  });

  it('can be edited in the app: every state stands on a layer, and every diagram has the step of the tick, the only one the canvas has', () => {
    const layers = new Map(project.layers.map((l: { id: string; parentStateId: string | null; stateIds: string[] }) => [l.id, l]));
    for (const s of project.states) expect((layers.get(s.parentId) as { stateIds: string[] } | undefined)?.stateIds, s.name).toContain(s.id);
    for (const s of project.states) if (s.isXBridges) expect(s.xBridgesModel.solver).toEqual({ kind: 'euler', stepSeconds: project.tickMs / 1000 });
  });

  it('simulates as the compiled C runs', () => {
    simulate(model, inputs.slice(1, 5001) as never).forEach((frame, k) => {
      expect(frame.active, `tick ${k}`).toBe(frames[k].active);
      for (const [name, value] of Object.entries(frame.values)) {
        if (!(Math.abs(value - values[k][name]) <= 1e-4 * Math.max(1, Math.abs(value)))) throw new Error(`tick ${k}: ${name} ${value} / ${values[k][name]}`);
      }
    });
  }, 120000);

  it('is the drive of the plain equations, and the MATLAB script holds these values', () => {
    const equations = equationsRun(); const report = compareRuns(values, equations);
    expect(report.lines.filter((line) => line.startsWith('DIFFERENT'))).toEqual([]);
    expect(readFileSync(join(ROOT, 'scripts/matlab/adia_bldc_fan.m'), 'utf8').replace(/\r\n/g, '\n')).toBe(matlabScript(values, equations).replace(/\r\n/g, '\n'));
  });

  it('starts, holds the speed, and finds the three faults', () => {
    for (const [ms, speed] of [[4400, 400], [6150, 550]]) { expect(Math.abs(at(ms).rpm - speed)).toBeLessThan(0.015 * speed); expect(Math.abs(at(ms).speed_est - at(ms).rpm)).toBeLessThan(15); expect(at(ms).mode).toBe(3); }
    expect([at(6300).fault, at(13700).fault, at(17000).fault]).toEqual([2, 1, 3]);
    expect(at(18500).retries).toBe(1);
    // the meter is held between two runs, the speed controller starts again
    expect(at(10000).energy).toBeGreaterThan(50); expect(at(11000).energy).toBeGreaterThan(at(10000).energy); expect(at(10000).energy).toBe(at(7000).energy);
  });

  it('never closes both switches of a leg, and opens all of them outside a run', () => {
    for (const v of values) {
      for (const p of ['a', 'b', 'c']) expect(v[`gate_${p}h`] + v[`gate_${p}l`]).toBeLessThan(2);
      const on = ['ah', 'al', 'bh', 'bl', 'ch', 'cl'].reduce((sum, gate) => sum + v[`gate_${gate}`], 0);
      if (on !== (v.mode >= 1 && v.mode <= 3 ? 2 : 0)) throw new Error(`mode ${v.mode}: ${on} switches on`);
    }
  });

  it('has the back-EMF of a BLDC motor: 120 degrees apart, flat for 120 degrees, ke times speed high', () => {
    const run = values.slice(4000, 4400); const top = MOTOR.ke * at(4200).rpm * Math.PI / 30;
    for (const name of ['ea', 'eb', 'ec']) { expect(Math.max(...run.map((v) => v[name]))).toBeCloseTo(top, 1); expect(Math.min(...run.map((v) => v[name]))).toBeCloseTo(-top, 1); }
    const flat = run.filter((v) => Math.abs(v.ea) > 0.99 * top).length / run.length;
    expect(flat).toBeGreaterThan(0.62); expect(flat).toBeLessThan(0.72);
    expect(Math.max(...run.map((v) => v.i_peak))).toBeLessThan(CONTROL.overCurrent);
  });
});
