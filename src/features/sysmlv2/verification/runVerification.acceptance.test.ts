// Planner-owned acceptance tests for U3: model -> real X-Bridges / V-Lab run -> kernel verdict. Executors must not edit.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from '../kernel/kernelTestClient';
import { runVerificationCases } from './runVerification';

// Hand-derived: X-Bridges integrates 5 from y(0)=2 for 1 s, so y ends at 7 (max 7, min 2). V-Lab integrates 2 for 1 s: 2.
const xbNode = (id: string, type: string, params: object) => ({ id, type: 'xbridgesBlock', position: { x: 0, y: 0 }, data: { id, type, params } });
const vlNode = (id: string, type: string, params: object = {}) => ({ id, type: 'default', position: { x: 0, y: 0 }, data: { type, params } });
const runtime = {
  tickMs: 100, openWorkspace() {},
  xbridgesModels: () => [{ id: 'main', name: 'Main', nodes: [xbNode('c1', 'Constant', { value: 5 }), xbNode('i1', 'INTEGRATOR_CONTINUOUS', { initial_condition: 2 })],
    edges: [{ id: 'e1', source: 'c1', sourceHandle: 'out', target: 'i1', targetHandle: 'u' }] }],
  vlabModels: () => [{ id: 'main', name: 'Main', nodes: [vlNode('c', 'ps_constant', { value: 2 }), vlNode('i', 'ps_integrator')],
    edges: [{ id: 'e1', source: 'c', sourceHandle: 'y_s', target: 'i', targetHandle: 'u_t' }] }],
};
const model = (limit: string, tool = 'X-Bridges', uri = 'adia://xbridges/main', variable = 'i1.y', kind = 'max') => [{ path: 'm.sysml', text: `package M {
	private import ScalarValues::*; private import AnalysisTooling::*; private import ADIA::*;
	requirement <'R-1'> level { doc /* The level shall not exceed the limit. */ attribute y : Real; require constraint { y <= ${limit} } }
	verification def T {
		metadata ToolExecution { toolName = "${tool}"; uri = "${uri}"; }
		attribute measured : Real { @ToolVariable { name = "${variable}"; } @Measure { kind = MeasureKind::${kind}; stopTime = 1.0; } }
		objective { verify level { :>> y = measured; } }
	}
}` }];

let k: KernelHandle;
const client = { matrix: async (files: any, results?: any) => {
  const r = await k.call('POST', '/adia/v1/matrix', { files, results });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body;
} };
const run = (files: any) => runVerificationCases({ files, client: client as any, runtime: runtime as any });
const verdict = (r: any) => r.matrix.rows[0].cells[0].verdict;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

describe('simulation verdicts', () => {
  it('is true or false by the measured X-Bridges signal', async () => {
    const ok = await run(model('7.5'));
    expect(ok.runs[0]).toMatchObject({ tool: 'X-Bridges', status: 'done' });
    expect(ok.runs[0].measured.measured).toBeCloseTo(7, 6);
    expect(verdict(ok)).toBe('true');
    expect(verdict(await run(model('6.5')))).toBe('false');
  });
  it('honours the measure', async () => {
    expect((await run(model('7.5', 'X-Bridges', 'adia://xbridges/main', 'i1.y', 'min'))).runs[0].measured.measured).toBeCloseTo(2, 6);
  });
  it('runs V-Lab', async () => {
    const r = await run(model('2.1', 'V-Lab', 'adia://vlab/main', 'i.y'));
    expect(r.runs[0].measured.measured).toBeCloseTo(2, 6);
    expect(verdict(r)).toBe('true');
    expect(verdict(await run(model('1.9', 'V-Lab', 'adia://vlab/main', 'i.y')))).toBe('false');
  });
  it.each([['missing model', 'X-Bridges', 'adia://xbridges/none', 'i1.y'], ['missing signal', 'X-Bridges', 'adia://xbridges/main', 'nope.y'],
    ['unknown tool', 'Ansys', 'x://y', 'i1.y']])('%s: undetermined with the reason, never true or false', async (_n, tool, uri, v) => {
    const r = await run(model('1000.0', tool, uri, v));
    expect(r.runs[0].status).toBe('error');
    expect(r.runs[0].message).toBeTruthy();
    expect(verdict(r)).toBe('undetermined');
  });
});
