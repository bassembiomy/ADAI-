// Planner-owned acceptance: a short event must never slip between the samples and leave a verdict "true".
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from '../kernel/kernelTestClient';
import { runVerificationCases } from './runVerification';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

const B = (id: string, type: string, params: object = {}) => ({ id, type: 'xblock', position: { x: 0, y: 0 }, data: { id, type, label: id, params } });
const V = (id: string, type: string, params: object = {}) => ({ ...B(id, type, params), type: 'default' });
const E = (source: string, sourceHandle: string, target: string, targetHandle: string) => ({ id: `${source}-${target}-${targetHandle}`, source, sourceHandle, target, targetHandle });
/** 0, then `height` between a and b, then 0. */
const xbPulse = (a: number, b: number, height = 500) => ({ tool: 'X-Bridges', signal: 'sum.out',
  nodes: [B('s1', 'Step', { stepTime: a, initialValue: 0, finalValue: height }), B('s2', 'Step', { stepTime: b, initialValue: 0, finalValue: height }), B('sum', 'Sum', { signs: '+-' })],
  edges: [E('s1', 'out', 'sum', 'in1'), E('s2', 'out', 'sum', 'in2')] });
const vlabPulse = (a: number, b: number, height = 500) => ({ tool: 'V-Lab', signal: 'sub.y',
  nodes: [V('s1', 'ps_step', { time: a, initial: 0, final: height }), V('s2', 'ps_step', { time: b, initial: 0, final: height }), V('sub', 'ps_subtract')],
  edges: [E('s1', 'y_s', 'sub', 'u1_t'), E('s2', 'y_s', 'sub', 'u2_t')] });

async function run(model: { tool: string; signal: string; nodes: any[]; edges: any[]; simulation?: object }, limit: string, { stop = 10, start = 0, kind = 'max' } = {}) {
  const xb = model.tool === 'X-Bridges';
  const canvas = [{ id: 'main', name: 'Main', nodes: model.nodes, edges: model.edges, simulation: model.simulation }];
  const files = [{ path: 'm.sysml', text: `package M { private import ScalarValues::*; private import AnalysisTooling::*; private import ADIA::*;
 requirement <'R'> r { doc /* It shall. */ attribute y : Real; require constraint { y <= ${limit} } }
 verification def T { metadata ToolExecution { toolName = "${model.tool}"; uri = "adia://${xb ? 'xbridges' : 'vlab'}/main"; }
  attribute m : Real { @ToolVariable { name = "${model.signal}"; } @Measure { kind = MeasureKind::${kind}; startTime = ${start.toFixed(6)}; stopTime = ${stop.toFixed(6)}; } } objective { verify r { :>> y = m; } } } }` }];
  const runtime = { tickMs: 100, openWorkspace() {}, xbridgesModels: () => (xb ? canvas : []), vlabModels: () => (xb ? [] : canvas) };
  const client = { matrix: async (f: any, results?: any) => (await k.call('POST', '/adia/v1/matrix', { files: f, results })).body };
  const out = await runVerificationCases({ files, client: client as any, runtime: runtime as any });
  return { verdict: out.matrix.rows[0].verdict, run: out.runs[0] as any };
}
const fixed = (step: number) => ({ solver: 'ode4', startTime: 0, stopTime: 10, fixedStep: step, resolvedStep: step });

describe.each([['X-Bridges', xbPulse], ['V-Lab', vlabPulse]] as const)('%s', (_name, pulse) => {
  it.each([[3.01, 3.05], [1.01, 1.02], [7.7771, 7.7791], [0.0013, 0.0033], [9.99, 9.998]])('a pulse from %d s to %d s is found', async (a, b) => {
    const bad = await run(pulse(a, b), '100.0');
    expect(bad.run.message).toBeUndefined();
    expect(bad.run.measured.m).toBeCloseTo(500, 6);
    expect(bad.verdict).toBe('false');
    expect((await run(pulse(a, b), '600.0')).verdict).toBe('true');
  }, 60_000);
  it('a pulse too short for the step budget gives undetermined with the reason, never true', async () => {
    const r = await run(pulse(3, 3.00001), '100.0');
    expect(r.verdict).toBe('undetermined');
    expect(r.run.message).toMatch(/3(\.0+)? s/);
    expect(r.run.message).toMatch(/shorter|short|step/i);
  });
  it('only the part of a pulse inside the measured window counts', async () => {
    expect((await run(pulse(3.01, 3.05), '100.0', { start: 3.046 })).verdict).toBe('false');
    expect((await run(pulse(3.01, 3.05), '100.0', { start: 3.06 })).verdict).toBe('true');
  });
  it('a model with one switching time, or two switching at the same time, needs no finer step', async () => {
    expect((await run(pulse(3, 3), '100.0')).verdict).toBe('true');
    expect((await run(pulse(3, 50), '100.0')).verdict).toBe('false');
    expect((await run(pulse(40, 40.00001), '100.0')).verdict).toBe('true');
  });
  it('the mean counts a pulse by its share of the time', async () => {
    const r = await run(pulse(3, 3.05, 1000), '100.0', { kind: 'mean' });
    expect(Math.abs(r.run.measured.m - 5)).toBeLessThan(0.1);
  });
  it('the run states the shortest event it can catch, and it is at most 1/2000 of the run', async () => {
    const r = await run(pulse(3, 50), '1000.0');
    expect(r.run.shortestEvent).toBeGreaterThanOrEqual(r.run.step);
    expect(r.run.shortestEvent).toBeLessThanOrEqual(10 / 2000);
  });
});
it('a step the user fixed longer than the pulse gives undetermined; a fine one finds it', async () => {
  const coarse = await run({ ...xbPulse(3.01, 3.05), simulation: fixed(0.1) }, '100.0');
  expect(coarse.verdict).not.toBe('true');
  const passing = await run({ ...xbPulse(3.01, 3.05), simulation: fixed(0.1) }, '600.0');
  expect(passing.verdict).toBe('undetermined'); expect(passing.run.message).toMatch(/fixed step/i);
  expect((await run({ ...xbPulse(3.01, 3.05), simulation: fixed(0.001) }, '100.0')).verdict).toBe('false');
});
it('a pulse made by a comparison inside the model (no scheduled time) of 1/2000 of the run is found', async () => {
  // Sine of 0.05 Hz above 0.999999 near t = 5 s for about 9 ms.
  const r = await run({ tool: 'X-Bridges', signal: 'sw.y', nodes: [B('w', 'WaveformGen', { type: 'Sine', amp: 1, freq: 0.05, offset: 0, phase: 0 }),
    B('hi', 'Constant', { value: 500 }), B('lo', 'Constant', { value: 0 }), B('sw', 'SWITCH', { threshold: 0.999999, criteria: '>=' })],
    edges: [E('hi', 'out', 'sw', 'u1'), E('w', 'out', 'sw', 'ctrl'), E('lo', 'out', 'sw', 'u2')] }, '100.0');
  expect(r.run.message).toBeUndefined(); expect(r.verdict).toBe('false');
});
it('a 1 ms digital controller can be verified over 60 s', async () => {
  const model = (gain: number) => ({ tool: 'X-Bridges', signal: 'd.y', nodes: [B('w', 'WaveformGen', { type: 'Sine', amp: gain, freq: 0.1, offset: 0, phase: 0 }), B('d', 'UNIT_DELAY', { sampleTime: 0.001 })],
    edges: [E('w', 'out', 'd', 'u')] });
  const ok = await run(model(50), '100.0', { stop: 60 });
  expect(ok.run.message).toBeUndefined(); expect(ok.verdict).toBe('true');
  expect((await run(model(500), '100.0', { stop: 60 })).verdict).toBe('false');
}, 120_000);
it.each([[0.0001, 10], [0.001, 100]])('a %d s digital controller over %d s is decided', async (ts, stop) => {
  const r = await run({ tool: 'X-Bridges', signal: 'd.y', nodes: [B('w', 'WaveformGen', { type: 'Sine', amp: 50, freq: 0.1, offset: 0, phase: 0 }), B('d', 'UNIT_DELAY', { sampleTime: ts })],
    edges: [E('w', 'out', 'd', 'u')] }, '100.0', { stop });
  expect(r.run.message).toBeUndefined(); expect(r.verdict).toBe('true');
}, 120_000);
it('when no finer run was possible the message does not claim that the result changed', async () => {
  const r = await run({ tool: 'X-Bridges', signal: 'd.y', nodes: [B('w', 'WaveformGen', { type: 'Sine', amp: 50, freq: 0.1, offset: 0, phase: 0 }), B('d', 'UNIT_DELAY', { sampleTime: 0.00001 })],
    edges: [E('w', 'out', 'd', 'u')] }, '100.0');
  expect(r.verdict).toBe('undetermined'); expect(r.run.message).not.toMatch(/still changes/); expect(r.run.message).toMatch(/stop time/);
}, 120_000);
