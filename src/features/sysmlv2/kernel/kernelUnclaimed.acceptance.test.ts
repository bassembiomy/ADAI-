// Planner-owned acceptance: a typed subject that nothing claims to satisfy is not proven by the defaults of its type while the
// model's own uses of that type say otherwise. Every requirement, wherever it is declared, has a row in the matrix.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const rows = async (body: string) => (await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text: `package M { private import ScalarValues::*;\n${body}\n}` }] })).body.rows;
const verdict = async (body: string, name = 'r') => (await rows(body)).find((row: any) => row.name === name)?.verdict;
const motor = 'part def Motor { attribute temp : Real default 20.0; }';
const req = `requirement r { doc /* It shall. */ subject m : Motor; require constraint { m.temp <= 100.0 } }`;
const V = 'verification def T { objective { verify r; } }';

it('no satisfier: a use of the type that breaks the limit is not hidden by the default', async () => {
  expect(await verdict(`${motor} part drive : Motor { attribute :>> temp = 150.0; } ${req} ${V}`)).not.toBe('true');
  expect(await verdict(`${motor} part a : Motor; part drive : Motor { attribute :>> temp = 150.0; } ${req} ${V}`)).not.toBe('true');
  expect(await verdict(`${motor} part def Car { part drive : Motor { attribute :>> temp = 150.0; } } part car : Car; ${req} ${V}`)).not.toBe('true');
  expect(await verdict(`${motor} part def Hot :> Motor { attribute :>> temp = 150.0; } part drive : Hot; ${req} ${V}`)).not.toBe('true');
});
it('the same when the subject comes from the verification case, or satisfy names a part of another type', async () => {
  expect(await verdict(`${motor} part drive : Motor { attribute :>> temp = 150.0; } ${req} verification def T { subject t : Motor; objective { verify r; } }`)).not.toBe('true');
  expect(await verdict(`${motor} part def Other; part o : Other; part drive : Motor { attribute :>> temp = 150.0; } ${req} satisfy r by o; ${V}`)).not.toBe('true');
});
it('a claimed satisfier alone decides, whatever other uses of the type do', async () => {
  expect(await verdict(`${motor} part good : Motor; part drive : Motor { attribute :>> temp = 150.0; } ${req} satisfy r by good; ${V}`)).toBe('true');
  expect(await verdict(`${motor} part good : Motor; part drive : Motor { attribute :>> temp = 150.0; } ${req} satisfy r by drive; ${V}`)).toBe('false');
});
it('when every use holds, or the type has no use yet, the verdict stays decided', async () => {
  expect(await verdict(`${motor} part a : Motor; part b : Motor { attribute :>> temp = 60.0; } ${req} ${V}`)).toBe('true');
  expect(await verdict(`${motor} ${req} ${V}`)).toBe('true');
});
it('a requirement usage that specializes another and is satisfied carries its satisfier', async () => {
  const text = (hot: string, op: string) => `${motor} part s { part l : Motor { attribute :>> temp = ${hot}; } } ${req} satisfy requirement x ${op} r by s.l; ${V}`;
  for (const op of [':>', '::>']) {
    expect(await verdict(text('150.0', op))).toBe('false');
    expect(await verdict(text('50.0', op))).toBe('true');
  }
});
it('a requirement declared in the satisfy itself has a row and is judged on its satisfier', async () => {
  const text = (hot: string) => `${motor} requirement def D { doc /* It shall. */ subject m : Motor; require constraint { m.temp <= 100.0 } } part l : Motor { attribute :>> temp = ${hot}; }
    satisfy requirement <'R-7'> hotSpot : D by l; verification def T { objective { verify hotSpot; } }`;
  expect((await rows(text('150.0'))).map((row: any) => row.name)).toContain('hotSpot');
  expect(await verdict(text('150.0'), 'hotSpot')).toBe('false');
  expect(await verdict(text('50.0'), 'hotSpot')).toBe('true');
});
it('a subject fixed to one part and a satisfy that names another are not both met by judging the first', async () => {
  const text = (by: string) => `${motor} part good : Motor; part bad : Motor { attribute :>> temp = 150.0; }
    requirement r { doc /* It shall. */ subject m : Motor = good; require constraint { m.temp <= 100.0 } } satisfy r by ${by}; ${V}`;
  expect(await verdict(text('bad'))).not.toBe('true');
  expect(await verdict(text('good'))).toBe('true');
});
