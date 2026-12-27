// Planner-owned acceptance: joining the history of two computers never loses a commit, branch or tag.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let a: KernelHandle; let b: KernelHandle;
beforeAll(async () => { [a, b] = await Promise.all([startKernel(), startKernel()]); }, 90_000);
afterAll(async () => { await Promise.all([a?.stop(), b?.stop()]); });
const text = (n: number) => `package P {\n\tpart p${n};\n}\n`;
const commit = async (k: KernelHandle, p: string, branchId: string, n: number) => (await k.call('POST', `/adia/v1/projects/${p}/commits`, { branchId, description: `c${n}`, author: 't', files: [{ path: 'm.sysml', text: text(n) }] })).body['@id'];
const branches = async (k: KernelHandle, p: string) => (await k.call('GET', `/projects/${p}/branches`)).body as any[];
const bundle = async (k: KernelHandle, p: string) => (await k.call('GET', `/adia/v1/projects/${p}/bundle`)).body;
const put = (k: KernelHandle, p: string, x: unknown) => k.call('PUT', `/adia/v1/projects/${p}/bundle`, x);
const fork = async () => {
  const p = (await a.call('POST', '/projects', { '@type': 'Project', name: 'P' })).body['@id'];
  const main = (await branches(a, p))[0];
  const c1 = await commit(a, p, main['@id'], 1);
  expect((await put(b, p, await bundle(a, p))).status).toBeLessThan(300);
  return { p, main, c1 };
};

it('fast-forwards when only the other side has news, and keeps local work when only this side has', async () => {
  const { p, main } = await fork();
  const c2 = await commit(b, p, main['@id'], 2);
  const old = await bundle(a, p);
  const r = await put(a, p, await bundle(b, p));
  expect(r.status).toBe(200);
  expect(r.body.branches).toEqual([expect.objectContaining({ name: main.name, action: 'fast-forwarded' })]);
  expect((await branches(a, p))[0].head['@id']).toBe(c2);
  const back = await put(b, p, old);
  expect(back.body.branches).toEqual([expect.objectContaining({ action: 'unchanged' })]);
  expect((await branches(b, p))[0].head['@id']).toBe(c2);
});
it('keeps both sides of a split history, with their branches and tags, and they can be merged', async () => {
  const { p, main, c1 } = await fork();
  const ca = await commit(a, p, main['@id'], 2); const cb = await commit(b, p, main['@id'], 3);
  await a.call('POST', `/projects/${p}/branches`, { '@type': 'Branch', name: 'only-a', head: { '@id': c1 } });
  await b.call('POST', `/projects/${p}/branches`, { '@type': 'Branch', name: 'only-b', head: { '@id': c1 } });
  await a.call('POST', `/projects/${p}/tags`, { '@type': 'Tag', name: 'rel', taggedCommit: { '@id': ca } });
  await b.call('POST', `/projects/${p}/tags`, { '@type': 'Tag', name: 'rel', taggedCommit: { '@id': cb } });
  const r = await put(a, p, await bundle(b, p));
  expect(r.status).toBe(200);
  const imported = r.body.branches.find((x: any) => x.action === 'imported-as');
  expect(imported).toMatchObject({ name: main.name });
  const now = await branches(a, p);
  expect(now.find((x) => x['@id'] === main['@id']).head['@id']).toBe(ca);
  expect(now.find((x) => x.name === imported.importedName).head['@id']).toBe(cb);
  expect(now.map((x) => x.name)).toEqual(expect.arrayContaining(['only-a', 'only-b']));
  const tags = (await a.call('GET', `/projects/${p}/tags`)).body;
  expect(tags.map((t: any) => t.taggedCommit['@id']).sort()).toEqual([ca, cb].sort());
  const again = await put(a, p, await bundle(b, p)); // idempotent
  expect(again.status).toBe(200); expect(await branches(a, p)).toHaveLength(now.length);
  for (const c of [c1, ca, cb]) expect((await a.call('GET', `/projects/${p}/commits/${c}`)).status).toBe(200);
  const m = await a.call('POST', `/adia/v1/projects/${p}/merge`, { sourceBranchId: now.find((x) => x.name === imported.importedName)['@id'], targetBranchId: main['@id'], author: 't' });
  expect([201, 409]).toContain(m.status);
});
