// Planner-owned acceptance: a definition that combines two parents, each of which redefines the same part or attribute, keeps
// what both state, in either order and by every way to ask; the model gets a warning that the name is inherited twice.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const file = (body: string) => [{ path: 'm.sysml', text: `package M { private import ScalarValues::*;\n${body}\n}` }];
const judge = async (body: string) => (await k.call('POST', '/adia/v1/matrix', { files: file(`${body} verification def T { objective { verify r; } }`) })).body.rows.find((row: any) => row.name === 'r').verdict;
const doc = 'doc /* It shall. */';
const routes = [
  `requirement r { ${doc} require constraint { v.eng.t <= 100.0 } }`,
  `requirement r { ${doc} subject s : Eng; require constraint { s.t <= 100.0 } } satisfy r by v.eng;`,
  `requirement r { ${doc} subject s : Car; require constraint { s.eng.t <= 100.0 } } satisfy r by v;`,
  `attribute seen : Real = v.eng.t; requirement r { ${doc} require constraint { seen <= 100.0 } }`,
  `part q :> v.eng; requirement r { ${doc} subject s : Eng; require constraint { s.t <= 100.0 } } satisfy r by q;`,
];
const all = async (body: string) => [...new Set(await Promise.all(routes.map(route => judge(`${body} ${route}`))))];
const base = 'part def Eng { attribute t : Real default 20.0; attribute n : Real default 1.0; } part def Car { part eng : Eng; }';
const uses = ['part v : AB;', 'part v : AB { part :>> eng { doc /* x */ } }', 'part def AB2 :> AB; part v : AB2;', 'part def AB2 :> AB { part :>> eng; } part v : AB2 { part :>> eng; }'];

describe.each([['A1, B1'], ['B1, A1']])('part def AB :> %s', parents => {
  const model = (a: string, b: string, use: string) => `${base} part def A1 :> Car { part :>> eng { ${a} } } part def B1 :> Car { part :>> eng { ${b} } } part def AB :> ${parents}; ${use}`;
  it.each(uses)('%s', async use => {
    expect(await all(model('attribute :>> n = 2.0;', 'attribute :>> t = 300.0;', use))).toEqual(['false']);
    expect(await all(model('attribute :>> n = 2.0;', 'attribute :>> t = 50.0;', use))).toEqual(['true']);
    expect(await all(model('attribute :>> t = 50.0;', 'attribute :>> t = 50.0;', use))).toEqual(['true']);
    expect(await all(model('attribute :>> t = 50.0;', 'attribute :>> t = 300.0;', use))).not.toContain('true');
  });
  it('each parent retypes the part', async () => {
    const text = `${base} part def Hot :> Eng { attribute :>> t = 300.0; } part def Big :> Eng { attribute :>> n = 9.0; } part def A1 :> Car { part :>> eng : Big; } part def B1 :> Car { part :>> eng : Hot; } part def AB :> ${parents}; part v : AB;`;
    expect(await all(text)).toEqual(['false']);
  });
  it('the usage itself has the two types', async () => {
    const text = `${base} part def A1 :> Car { part :>> eng { attribute :>> n = 2.0; } } part def B1 :> Car { part :>> eng { attribute :>> t = 300.0; } } part v : ${parents};`;
    expect(await all(text)).toEqual(['false']);
  });
  it('the final definition states the value for both', async () => {
    expect(await all(model('attribute :>> t default 50.0;', 'attribute :>> t default 300.0;', 'part v : AB { part :>> eng { attribute :>> t = 60.0; } }'))).toEqual(['true']);
  });
});
it('two unrelated parts of the same name prove nothing, and the model is warned', async () => {
  const text = 'part def Eng { attribute t : Real default 20.0; } part def Car; part def A1 :> Car { part eng : Eng; } part def B1 :> Car { part eng : Eng { attribute :>> t = 300.0; } } part def AB :> A1, B1; part v : AB;';
  for (const route of [routes[0], routes[1]]) expect(await judge(`${text} ${route}`)).not.toBe('true');
  const diagnostics = (await k.call('POST', '/adia/v1/analyze', { files: file(text) })).body.diagnostics;
  expect(diagnostics.some((item: any) => item.severity === 'warning' && /eng/.test(item.message) && /A1/.test(item.message) && /B1/.test(item.message))).toBe(true);
});
it('a feature inherited along two ways from one declaration gives no warning', async () => {
  const diagnostics = (await k.call('POST', '/adia/v1/analyze', { files: file(`${base} part def A1 :> Car; part def B1 :> Car; part def AB :> A1, B1; part v : AB;`) })).body.diagnostics;
  expect(diagnostics.filter((item: any) => /eng/.test(item.message))).toEqual([]);
});
