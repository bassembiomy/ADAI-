// Planner-owned acceptance: a merge never silently keeps both sides, and the matrix reports the measure window.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

const base = "package P {\n\tprivate import ScalarValues::*;\n\trequirement <'R-1'> level { doc /* It shall hold. */ attribute y : Real; require constraint { y <= 60.0 } }\n\tpart a;\n\tpart b;\n\tsatisfy level by a;\n}\n";
async function merge(dev: string, main: string) {
  const p = (await k.call('POST', '/projects', { '@type': 'Project', name: 'm' })).body['@id'];
  const m = (await k.call('GET', `/projects/${p}/branches`)).body[0]['@id'];
  const commit = async (branchId: string, text: string) => (await k.call('POST', `/adia/v1/projects/${p}/commits`, { branchId, description: 'c', author: 't', files: [{ path: 'm.sysml', text }] })).body['@id'];
  const c1 = await commit(m, base);
  const d = (await k.call('POST', `/projects/${p}/branches`, { '@type': 'Branch', name: 'dev', head: { '@id': c1 } })).body['@id'];
  await commit(d, dev); await commit(m, main);
  const r = await k.call('POST', `/adia/v1/projects/${p}/merge`, { sourceBranchId: d, targetBranchId: m, author: 't' });
  return { status: r.status, text: r.status === 201 ? (await k.call('GET', `/adia/v1/projects/${p}/commits/${r.body['@id']}/files`)).body.files[0].text as string : '' };
}

it('conflicts when both sides change the same unnamed constraint', async () => {
  expect((await merge(base.replace('60.0', '70.0'), base.replace('60.0', '80.0'))).status).toBe(409);
});
it('conflicts when one side deletes what the other changes', async () => {
  expect((await merge(base.replace(' require constraint { y <= 60.0 }', ''), base.replace('60.0', '80.0'))).status).toBe(409);
});
it('conflicts when both sides change the statement or retarget the same satisfy', async () => {
  expect((await merge(base.replace('hold', 'stay'), base.replace('hold', 'keep'))).status).toBe(409);
  expect((await merge(base.replace('by a', 'by b'), base.replace('satisfy level by a;\n', ''))).status).toBe(409);
});
it('takes a one-sided or identical change to an unnamed element exactly once', async () => {
  const one = await merge(base.replace('60.0', '70.0'), base.replace('part b;', 'part b;\n\tpart c;'));
  expect(one.status).toBe(201);
  expect(one.text).toBe(base.replace('60.0', '70.0').replace('part b;', 'part b;\n\tpart c;'));
  const same = await merge(base.replace('60.0', '70.0'), base.replace('60.0', '70.0'));
  expect(same.status).toBe(201);
  expect(same.text.match(/require constraint/g)).toHaveLength(1);
});
it('reports the measure window in the matrix', async () => {
  const text = 'package M { private import ScalarValues::*; private import AnalysisTooling::*; private import ADIA::*; verification def T { attribute m : Real { @ToolVariable { name = "i1.y"; } @Measure { kind = MeasureKind::max; startTime = 0.5; stopTime = 1.0; } } attribute n : Real { @ToolVariable { name = "i1.z"; } } } }';
  const v = (await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text }] })).body.cases[0].variables;
  expect(v).toEqual([expect.objectContaining({ feature: 'm', measure: 'max', startTime: 0.5, stopTime: 1 }), expect.objectContaining({ feature: 'n', startTime: null, stopTime: null })]);
});
