// Planner-owned acceptance: a part given another part as its value keeps everything the model states about it, at every level of
// redefinition and in every added type. What disagrees with the value proves nothing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const judge = async (body: string, requirement: string) => (await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text: `package M { private import ScalarValues::*;
 part def Eng { attribute m : Real default 100.0; } part def Heavy :> Eng { attribute :>> m = 500.0; } part def Light :> Eng { attribute :>> m = 100.0; }
 ${body}
 ${requirement} verification def T { objective { verify r; } } }` }] })).body.rows[0].verdict;
/** The part is read directly and through the subject of a satisfied requirement: both must agree. */
const verdict = async (body: string) => {
  const direct = await judge(body, 'requirement r { doc /* It shall. */ require constraint { v.engine.m <= 200.0 } }');
  const subject = await judge(body, 'requirement r { doc /* It shall. */ subject s : Fam; require constraint { s.engine.m <= 200.0 } } satisfy r by v;');
  return direct === subject ? direct : `direct ${direct}, subject ${subject}`;
};
const plain = 'part def Fam { part engine : Eng; } part g : Eng;';
const variants = 'part def Fam { variation part engine : Eng { variant part four : Eng; variant part six : Eng { attribute :>> m = 300.0; } } }';
describe.each([['a part', plain, 'g'], ['a variant', variants, 'engine::four']])('the value is %s', (_name, family, value) => {
  it('and nothing else is stated: decided by the value', async () => {
    expect(await verdict(`${family} part v : Fam { part redefines engine = ${value}; }`)).toBe('true');
    expect(await verdict(`${family} part def F2 :> Fam; part def F3 :> F2; part v : F3 { part redefines engine = ${value}; }`)).toBe('true');
  });
  it.each([
    ['its own body', (m: string) => `part v : Fam { part redefines engine = ${value} { attribute :>> m = ${m}; } }`],
    ['a redefinition one level up', (m: string) => `part def F2 :> Fam { part :>> engine { attribute :>> m = ${m}; } } part v : F2 { part redefines engine = ${value}; }`],
    ['a redefinition two levels up', (m: string) => `part def F2 :> Fam { part :>> engine { attribute :>> m = ${m}; } } part def F3 :> F2 { part :>> engine; } part v : F3 { part redefines engine = ${value}; }`],
    ['a further redefinition below the value', (m: string) => `part def F2 :> Fam { part redefines engine = ${value}; } part v : F2 { part :>> engine { attribute :>> m = ${m}; } }`],
  ])('%s that disagrees never gives true', async (_level, model) => {
    expect(await verdict(`${family} ${model('500.0')}`)).not.toMatch(/true/);
  });
  it.each([
    ['on the choosing feature', (type: string) => `part v : Fam { part redefines engine : ${type} = ${value}; }`],
    ['one level up', (type: string) => `part def F2 :> Fam { part :>> engine : ${type}; } part v : F2 { part redefines engine = ${value}; }`],
  ])('a type added %s that disagrees never gives true', async (_level, model) => {
    expect(await verdict(`${family} ${model('Heavy')}`)).not.toMatch(/true/);
  });
  it('a binding or an assertion one level up counts as well', async () => {
    expect(await verdict(`${family} part def F2 :> Fam { attribute h : Real = 500.0; bind engine.m = h; } part v : F2 { part redefines engine = ${value}; }`)).not.toMatch(/true/);
    expect(await verdict(`${family} part def F2 :> Fam { assert constraint { engine.m >= 400.0 } } part v : F2 { part redefines engine = ${value}; }`)).not.toMatch(/true/);
  });
});
it('a value that breaks the limit is still false', async () => {
  expect(await verdict(`${variants} part v : Fam { part redefines engine = engine::six; }`)).toBe('false');
  expect(await verdict(`part def Fam { part engine : Eng; } part g : Heavy; part v : Fam { part redefines engine = g; }`)).toBe('false');
});
