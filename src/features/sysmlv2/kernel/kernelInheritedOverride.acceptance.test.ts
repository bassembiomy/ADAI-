// Planner-owned acceptance: the most specific redefinition gives a feature its value, whatever order its types are searched in,
// and every way to ask for the value gives the same answer. A family's own limits do not make a chosen part undecided.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const judge = async (body: string) => (await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text: `package M { private import ScalarValues::*;\n${body}\n verification def T { objective { verify r; } } }` }] })).body.rows.find((row: any) => row.name === 'r').verdict;
const doc = 'doc /* It shall. */';
/** `v.engine.temp <= 100.0` for v : Vehicle, asked in several ways. */
const routes: [string, string][] = [
  ['directly', `requirement r { ${doc} require constraint { v.engine.temp <= 100.0 } }`],
  ['through the part', `requirement r { ${doc} subject s : Engine; require constraint { s.temp <= 100.0 } } satisfy r by v.engine;`],
  ['through the vehicle', `requirement r { ${doc} subject s : Vehicle; require constraint { s.engine.temp <= 100.0 } } satisfy r by v;`],
  ['through an alias', `part q :> v.engine; requirement r { ${doc} subject s : Engine; require constraint { s.temp <= 100.0 } } satisfy r by q;`],
  ['through a derived value', `attribute seen : Real = v.engine.temp; requirement r { ${doc} require constraint { seen <= 100.0 } }`],
];
const all = async (body: string) => Object.fromEntries(await Promise.all(routes.map(async ([name, text]) => [name, await judge(`${body} ${text}`)])));
const same = (verdict: string) => Object.fromEntries(routes.map(([name]) => [name, verdict]));
const base = 'part def Engine { attribute temp : Real default 20.0; } part def Diesel :> Engine;';
const vehicle = (temp: string) => `${base} part def Vehicle { part engine : Engine { attribute :>> temp = ${temp}; } }`;

describe.each([['150.0', 'false'], ['50.0', 'true']])('an ancestor sets %s', (temp, expected) => {
  it.each([
    ['a retyped part two levels below', 'part def Truck :> Vehicle { part :>> engine { doc /* x */ } } part v : Truck { part :>> engine : Diesel; }'],
    ['a retyped part one level below', 'part v : Vehicle { part :>> engine : Diesel; }'],
    ['every level restates the type', 'part def Truck :> Vehicle { part :>> engine : Engine; } part v : Truck { part :>> engine : Engine; }'],
    ['the plain usage', 'part v : Vehicle;'],
  ])('%s', async (_name, use) => { expect(await all(`${vehicle(temp)} ${use}`)).toEqual(same(expected)); });
  it('a definition that specializes the declaring one again', async () => {
    const text = `${base} part def Hot :> Engine { attribute :>> temp = ${temp}; } part def Mid :> Hot; part def Late :> Mid, Engine; part def Vehicle { part engine : Late; } part v : Vehicle;`;
    expect(await all(text)).toEqual(same(expected));
  });
  it('the nearest redefinition wins over an ancestor default', async () => {
    const text = `${base} part def Vehicle { part engine : Engine { attribute :>> temp default 70.0; } } part def Truck :> Vehicle { part :>> engine { attribute :>> temp = ${temp}; } } part v : Truck { part :>> engine : Diesel; }`;
    expect(await all(text)).toEqual(same(expected));
  });
});
it('two unrelated types that set different values prove nothing', async () => {
  const text = `${base} part def A :> Engine { attribute :>> temp = 20.0; } part def B :> Engine { attribute :>> temp = 150.0; } part def Vehicle { part engine : Engine; } part v : Vehicle { part :>> engine : A, B; }`;
  expect(Object.values(await all(text))).not.toContain('true');
});
describe.each([
  ['a part', 'part def Vehicle { part engine : Engine; attribute seenTemp : Real; LIMIT } part g : Engine;', 'part v : Vehicle { part redefines engine = g; }'],
  ['a variant', 'part def Vehicle { variation part engine : Engine { variant part four : Engine; variant part six : Engine; } attribute seenTemp : Real; LIMIT }', 'part v : Vehicle { part redefines engine = engine::four; }'],
])('a family limit beside %s as the value', (_name, family, use) => {
  it('that holds, or a binding that reads the value out, leaves the verdict decided', async () => {
    for (const limit of ['assert constraint { engine.temp <= 200.0 }', 'bind seenTemp = engine.temp;'])
      expect(await all(`${base} ${family.replace('LIMIT', limit)} ${use}`)).toEqual(same('true'));
  });
  it('that is broken never gives true', async () => {
    expect(Object.values(await all(`${base} ${family.replace('LIMIT', 'assert constraint { engine.temp <= 10.0 }')} ${use}`))).not.toContain('true');
  });
});
it('a variant chosen by subsetting it is decided', async () => {
  const text = `${base} part def Vehicle { variation part engine : Engine { variant part four : Engine; variant part six : Engine { attribute :>> temp = 150.0; } } }`;
  expect(await all(`${text} part v : Vehicle { part :>> engine :> Vehicle::engine::four; }`)).toEqual(same('true'));
  expect(await all(`${text} part v : Vehicle { part :>> engine :> Vehicle::engine::six; }`)).toEqual(same('false'));
});
it('a variation without a choice proves nothing by any route', async () => {
  const text = `${base} part def Vehicle { variation part engine : Engine { variant part four : Engine; variant part six : Engine { attribute :>> temp = 150.0; } } } part v : Vehicle;`;
  expect(Object.values(await all(text))).not.toContain('true');
});
describe('one feature that redefines two makes them the same feature', () => {
  const pair = (b: string, body: string, ask: string) => judge(`part def P { attribute a : Real default 20.0; attribute b : Real default ${b}; } part v : P { attribute c : Real :>> a, b${body} }
    requirement r { ${doc} require constraint { v.${ask} <= 100.0 } }`);
  it.each(['a', 'b', 'c'])('asked through %s', async ask => {
    expect(await pair('20.0', ' = 150.0;', ask)).toBe('false');
    expect(await pair('20.0', ' = 50.0;', ask)).toBe('true');
    expect(await pair('20.0', '; attribute h : Real = 150.0; bind b = h;', ask)).toBe('false');
    expect(await pair('20.0', '; attribute h : Real = 50.0; bind a = h;', ask)).toBe('true');
    expect(await pair('20.0', '; action x { assign b := 150.0; }', ask)).toBe('undetermined');
    expect(await pair('150.0', ';', ask)).not.toBe('true'); // the two defaults disagree
    expect(await pair('20.0', ';', ask)).toBe('true');
  });
  it('parts as well, and through two parent definitions', async () => {
    const text = (temp: string) => `part def E { attribute t : Real default 20.0; } part def A { part x : E; } part def B { part y : E { attribute :>> t = ${temp}; } } part def C :> A, B { part z : E :>> x, y; } part v : C;`;
    for (const ask of ['x', 'y', 'z']) {
      expect(await judge(`${text('150.0')} requirement r { ${doc} require constraint { v.${ask}.t <= 100.0 } }`)).not.toBe('true');
      expect(await judge(`${text('150.0')} requirement r { ${doc} subject s : E; require constraint { s.t <= 100.0 } } satisfy r by v.${ask};`)).not.toBe('true');
      expect(await judge(`${text('50.0')} requirement r { ${doc} require constraint { v.${ask}.t <= 100.0 } }`)).toBe('true');
    }
  });
});
it('a subject that redefines two subjects with different values proves nothing, in either order', async () => {
  const text = (first: string, second: string, own: string) => `part def E { attribute t : Real default 20.0; } part good : E; part bad : E { attribute :>> t = 150.0; }
    requirement def D1 { subject m : E default good; require constraint { m.t <= 100.0 } } requirement def D2 { subject n : E default bad; require constraint { n.t <= 100.0 } }
    requirement r : ${first}, ${second} { ${doc} ${own} }`;
  for (const own of ['subject z :>> D1::m, D2::n;', 'subject z;', ''])
    for (const [first, second] of [['D1', 'D2'], ['D2', 'D1']]) expect(await judge(text(first, second, own)), `${first} ${second} ${own}`).not.toBe('true');
});
