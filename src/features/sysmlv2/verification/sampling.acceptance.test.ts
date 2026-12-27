// Planner-owned acceptance: a coarse simulation step must never hide a violation. Sine of amplitude 1000: max is 1000, min -1000.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from '../kernel/kernelTestClient';
import { runVerificationCases } from './runVerification';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const runtime = (freq: number, tickMs: number, simulation?: object) => ({ tickMs, openWorkspace() {}, vlabModels: () => [], xbridgesModels: () => [{ id: 'main', name: 'Main', simulation,
  nodes: [{ id: 'source', type: 'xblock', position: { x: 0, y: 0 }, data: { id: 'source', type: 'WaveformGen', params: { type: 'Sine', amp: 500, freq, offset: 0, phase: 0 } } },
    { id: 'amp', type: 'xblock', position: { x: 9, y: 0 }, data: { id: 'amp', type: 'GAIN', params: { gain: 2 } } }],
  edges: [{ id: 'e1', source: 'source', sourceHandle: 'out', target: 'amp', targetHandle: 'u' }] }] });
const files = (limit: string) => [{ path: 'm.sysml', text: `package M { private import ScalarValues::*; private import AnalysisTooling::*; private import ADIA::*;
 requirement <'R'> r { doc /* It shall. */ attribute y : Real; require constraint { y <= ${limit} } }
 verification def T { metadata ToolExecution { toolName = "X-Bridges"; uri = "adia://xbridges/main"; }
  attribute m : Real { @ToolVariable { name = "amp.y"; } @Measure { kind = MeasureKind::max; stopTime = 2.0; } } objective { verify r { :>> y = m; } } } }` }];
const client = { matrix: async (f: any, results?: any) => (await k.call('POST', '/adia/v1/matrix', { files: f, results })).body };
const run = async (limit: string, rt: any) => { const r = await runVerificationCases({ files: files(limit), client: client as any, runtime: rt }); return { verdict: r.matrix.rows[0].verdict, run: r.runs[0] as any }; };

it.each([[1, 500, undefined], [2, 500, undefined], [1, 1000, undefined], [5, 100, undefined], [1, 500, { solver: 'ode4', startTime: 0, stopTime: 10, fixedStep: 0.001, resolvedStep: 0.001 }]])(
  'a %d Hz sine is not hidden by a %d ms tick', async (freq, tick, simulation) => {
    const bad = await run('100.0', runtime(freq, tick, simulation));
    expect(bad.verdict).toBe('false');
    expect(bad.run.measured.m).toBeGreaterThan(950); expect(bad.run.measured.m).toBeLessThanOrEqual(1000.001);
    expect((await run('1100.0', runtime(freq, tick, simulation))).verdict).toBe('true');
  });
it('a step that the user fixed too coarse gives undetermined with the reason, never true', async () => {
  const r = await run('100.0', runtime(1, 500, { solver: 'ode4', startTime: 0, stopTime: 10, fixedStep: 0.5, resolvedStep: 0.5 }));
  expect(r.verdict).toBe('undetermined'); expect(r.run.message).toMatch(/step/i);
});
it('reports the step it used', async () => { expect((await run('1100.0', runtime(1, 500))).run.step).toBeGreaterThan(0); });
