// Planner-owned acceptance: defects found by the independent review. Above all: never a false TRUE.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const wrap = (body: string) => [{ path: 'm.sysml', text: `package M {\n\tprivate import ScalarValues::*;\n\tprivate import AnalysisTooling::*;\n\tprivate import ADIA::*;\n${body}\n}\n` }];
const post = async (r: string, b: any) => (await k.call('POST', `/adia/v1${r}`, b)).body;
const matrix = async (body: string, results?: (id: (q: string) => string) => any) => {
  const files = wrap(body);
  const a = await post('/analyze', { files });
  expect(a.diagnostics.filter((d: any) => d.severity === 'error')).toEqual([]);
  const id = (q: string) => a.elements.find((e: any) => e.qualifiedName === `M::${q}`).id;
  return { m: await post('/matrix', { files, results: results?.(id) }), id };
};
const row = (m: any, req: string) => m.rows.find((r: any) => r.reqId === req);
const tool = 'metadata ToolExecution { toolName = "X-Bridges"; uri = "adia://xbridges/main"; }';

describe('no false TRUE', () => {
  it('a measured value never overwrites a requirement attribute of the same name', async () => {
    const body = (ref: string) => `requirement <'R'> r { doc /* It shall. */ attribute speed : Real; attribute limit : Real = 100.0; require constraint { speed <= limit } }
      verification def T { ${tool} attribute limit : Real { @ToolVariable { name = "a.y"; } } objective { verify r { :>> speed = ${ref}; } } }`;
    const run = async (v: number, ref = 'T::limit') => row((await matrix(body(ref), (id) => ({ [id('T')]: { overrides: { limit: v } } }))).m, 'R').verdict;
    expect(await run(250)).toBe('false');
    expect(await run(50)).toBe('true');
    // KerML: a plain `limit` here is the inherited r::limit, so the measurement decides nothing. That must not read as a pass.
    const cell = (await matrix(body('limit'), (id) => ({ [id('T')]: { overrides: { limit: 50 } } }))).m.rows[0].cells[0];
    expect(cell.verdict).toBe('undetermined');
    expect(cell.message).toMatch(/not used/i);
  });
  const parts = `part def B { attribute v : Real; } part def B2 :> B { :>> v = 100.0; } part good : B { :>> v = 1.0; } part bad : B { :>> v = 100.0; }
    requirement <'R'> r { doc /* It shall. */ subject s : B; require constraint { s.v <= 10.0 } } satisfy r by good;`;
  it.each([['subject t :> bad;', 'false'], ['subject t : B2;', 'false'], ['subject t = bad;', 'false'], ['subject t : B;', 'true'], ['subject t :> good;', 'true']])('the case decides what is tested: %s', async (subject, verdict) => {
    expect(row((await matrix(`${parts} verification def T { ${subject} objective { verify r; } }`)).m, 'R').verdict).toBe(verdict);
  });
  it('is false when one of several satisfying designs fails', async () => {
    expect(row((await matrix(`${parts} satisfy r by bad; verification def T { subject t : B; objective { verify r; } }`)).m, 'R').verdict).toBe('false');
  });
  it('a tool case that was not run is undetermined even if the nominal values pass', async () => {
    const body = `requirement <'R'> r { doc /* It shall. */ attribute y : Real; require constraint { y <= 10.0 } }
      verification def T { ${tool} attribute m : Real = 1.0 { @ToolVariable { name = "a.y"; } } objective { verify r { :>> y = m; } } }`;
    expect(row((await matrix(body)).m, 'R').verdict).toBe('undetermined');
    expect(row((await matrix(body, (id) => ({ [id('T')]: { overrides: {} } }))).m, 'R').verdict).toBe('undetermined');
    expect(row((await matrix(body, (id) => ({ [id('T')]: { overrides: { m: 2 } } }))).m, 'R').verdict).toBe('true');
  });
  it('does not skip checks in large or deep models', async () => {
    const kids = Array.from({ length: 150 }, (_, i) => `requirement <'R.${i}'> c${i} { doc /* It shall. */ require constraint { ${i === 149 ? 'false' : 'true'} } }`).join('\n');
    const files = wrap(`requirement <'R'> r { doc /* It shall. */ ${kids} }\n${'part p { '.repeat(12)} assert constraint { false } ${'}'.repeat(12)}`);
    const els = (await post('/analyze', { files })).elements;
    for (const q of ['M::r', 'M::p']) expect((await post('/evaluate', { files, targetId: els.find((e: any) => e.qualifiedName === q).id })).verdict, q).not.toBe('true');
  });
  it('a nested requirement without constraints keeps its parent undetermined', async () => {
    const { m } = await matrix("requirement <'R'> r { doc /* It shall. */ require constraint { true } requirement <'R.1'> c { doc /* It shall. */ } } verification def T { objective { verify r; } }");
    expect(row(m, 'R').verdict).toBe('undetermined');
  });
});

it('lists a requirement declared inside the objective', async () => {
  const { m } = await matrix("requirement def <'D'> D { doc /* It shall. */ require constraint { false } } verification def T { objective { verify requirement <'X'> x : D; } }");
  expect(row(m, 'X').cells[0].verdict).toBe('false');
});
it.each([12, 25])('resolves names in %d mutually importing packages quickly', async (n) => {
  const names = Array.from({ length: n }, (_, i) => `P${i}`);
  const text = names.map((p) => `package ${p} { ${names.filter((x) => x !== p).map((x) => `public import ${x}::*;`).join(' ')} part def D${p}; part u : D${names[0]}; part w : Missing${p}; }`).join('\n');
  const t = Date.now();
  const r = await post('/analyze', { files: [{ path: 'm.sysml', text }] });
  expect(Date.now() - t).toBeLessThan(3000);
  expect(r.diagnostics.filter((d: any) => d.code === 'UNRESOLVED')).toHaveLength(n);
}, 60_000);
it('keeps CRLF line ends when creating', async () => {
  const text = 'package P {\r\n\tpart a;\r\n}\r\n';
  const files = [{ path: 'm.sysml', text }];
  const owner = (await post('/analyze', { files })).elements.find((e: any) => e.name === 'P').id;
  const out = (await post('/edit', { files, op: { type: 'create', ownerId: owner, kind: 'part-def', name: 'B' } })).files[0].text;
  expect(out).toMatch(/part def B/); expect(out.replace(/\r\n/g, '')).not.toContain('\n');
});
it.each([['part inside an attribute def', 'attribute def A { part p; }'], ['composite part inside a port def', 'port def Q { part p; }'], ['second subject', "requirement <'1'> r { doc /* It shall. */ subject a; subject b; }"], ['return in a package', 'return x : Real;']])('reports %s', async (_n, body) => {
  expect((await post('/analyze', { files: wrap(body) })).diagnostics.some((d: any) => d.severity === 'error')).toBe(true);
});
