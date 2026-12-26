// Planner-owned acceptance: a part or attribute renamed while it is redefined (`part motor :>> eng`) stays the same feature under
// both names. Using the old name again never hides what is stated under the new one.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const file = (body: string) => [{ path: 'm.sysml', text: `package M { private import ScalarValues::*;\n${body}\n}` }];
const judge = async (body: string) => (await k.call('POST', '/adia/v1/matrix', { files: file(`${body} verification def T { objective { verify r; } }`) })).body.rows.find((row: any) => row.name === 'r').verdict;
const doc = 'doc /* It shall. */';
const routes = (name: string) => [
  `requirement r { ${doc} require constraint { v.${name}.t <= 100.0 } }`,
  `requirement r { ${doc} subject s : Eng; require constraint { s.t <= 100.0 } } satisfy r by v.${name};`,
  `requirement r { ${doc} subject s : Car; require constraint { s.eng.t <= 100.0 } } satisfy r by v;`,
];
const all = async (body: string, names: string[]) => Promise.all(names.flatMap(routes).map(route => judge(`${body} ${route}`)));
const base = 'part def Eng { attribute t : Real default 20.0; attribute n : Real default 1.0; } part def Car { part eng : Eng; }';
const renamed = (t: string) => `${base} part def A :> Car { part motor :>> eng { attribute :>> t = ${t}; } }`;

it('asked by the new name, and through the base type, the value counts', async () => {
  expect(await all(`${renamed('300.0')} part v : A;`, ['motor'])).toEqual(['false', 'false', 'false']);
  expect(await all(`${renamed('50.0')} part v : A;`, ['motor'])).toEqual(['true', 'true', 'true']);
});
describe('the old name used again never gives true from a default', () => {
  it.each([
    ['in the usage', 'part v : A { part :>> eng { attribute :>> n = 2.0; } }'],
    ['in the usage, by its full name', 'part v : A { part :>> Car::eng { attribute :>> n = 2.0; } }'],
    ['in a further definition', 'part def A2 :> A { part :>> eng { attribute :>> n = 2.0; } } part v : A2;'],
    ['in a second parent', 'part def B :> Car { part :>> eng { attribute :>> n = 2.0; } } part def AB :> A, B; part v : AB;'],
    ['in a second parent listed first', 'part def B :> Car { part :>> eng { attribute :>> n = 2.0; } } part def AB :> B, A; part v : AB;'],
    ['by a plain path', 'part v : A;'],
  ])('%s', async (_name, use) => {
    expect(await all(`${renamed('300.0')} ${use}`, ['eng'])).not.toContain('true');
  });
});
it('an attribute renamed the same way', async () => {
  const text = `part def Car { attribute m : Real default 20.0; } part def A :> Car { attribute mass :>> m = 300.0; } part def B :> Car { attribute :>> m; }`;
  for (const use of ['part v : A { attribute :>> m; }', 'part def AB :> A, B; part v : AB;', 'part def AB :> B, A; part v : AB;'])
    expect(await judge(`${text} ${use} requirement r { ${doc} require constraint { v.m <= 100.0 } }`), use).not.toBe('true');
});
it('the model is told that the old name was renamed', async () => {
  const diagnostics = (await k.call('POST', '/adia/v1/analyze', { files: file(`${renamed('300.0')} part v : A { part :>> eng { attribute :>> n = 2.0; } }`) })).body.diagnostics;
  expect(diagnostics.some((item: any) => /^(warning|error)$/.test(item.severity) && /eng/.test(item.message) && /motor/.test(item.message))).toBe(true);
});
it('a usage of two parts that contradict each other proves nothing, in either order', async () => {
  const text = `${base} part mild : Eng { attribute :>> t = 50.0; } part pA : Car { part :>> eng { attribute :>> t = 300.0; } } part pB : Car { part :>> eng = mild; }`;
  for (const order of ['pA, pB', 'pB, pA']) expect(await all(`${text} part v :> ${order};`, ['eng'])).not.toContain('true');
});
it('two wheels that redefine one many-valued part stay two', async () => {
  const text = 'part def W { attribute t : Real default 20.0; } part def Car { part wheels : W [2]; } part v : Car { part w1 :> wheels { attribute :>> t = 50.0; } part w2 :> wheels { attribute :>> t = 300.0; } }';
  expect(await judge(`${text} requirement r { ${doc} require constraint { v.w1.t <= 100.0 } }`)).toBe('true');
  expect(await judge(`${text} requirement r { ${doc} require constraint { v.w2.t <= 100.0 } }`)).toBe('false');
});
