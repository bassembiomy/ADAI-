// Planner-owned acceptance: a binding connector makes its two ends equal (KerML BindingConnector). A value written on one end
// never proves anything on its own once the other end says otherwise or is unknown.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const verdict = async (body: string, feature = 'system.motor.temp') => {
  const text = `package M { private import ScalarValues::*;
 requirement r { doc /* It shall. */ attribute y : Real; require constraint { y <= 100.0 } }
 part def Motor { attribute temp : Real default 20.0; attribute fixed : Real = 20.0; attribute open : Real; }
 ${body}
 verification def T { objective { verify r { :>> y = ${feature}; } } } }`;
  const r = await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text }] });
  return r.body.rows[0].verdict;
};
const system = (hot: string, binding: string, more = '') => `part system { ${hot} part motor : Motor; ${binding} ${more} }`;
const hot = (value: string) => `attribute hot : Real = ${value};`;

it('a binding replaces a default value, in either direction', async () => {
  expect(await verdict(system(hot('150.0'), 'bind motor.temp = hot;'))).toBe('false');
  expect(await verdict(system(hot('150.0'), 'bind hot = motor.temp;'))).toBe('false');
  expect(await verdict(system(hot('50.0'), 'bind motor.temp = hot;'))).toBe('true');
});
it('a binding gives a value to a feature that has none, and carries values along a chain', async () => {
  expect(await verdict(system(hot('150.0'), 'bind motor.open = hot;'), 'system.motor.open')).toBe('false');
  expect(await verdict(system(hot('50.0'), 'bind motor.open = hot;'), 'system.motor.open')).toBe('true');
  const chain = 'attribute mid : Real; bind mid = hot; bind motor.temp = mid;';
  expect(await verdict(system(hot('150.0'), chain))).toBe('false');
  expect(await verdict(system(hot('50.0'), chain))).toBe('true');
});
it('a binding that contradicts a fixed value, or whose other end is unknown, proves nothing', async () => {
  expect(await verdict(system(hot('150.0'), 'bind motor.fixed = hot;'), 'system.motor.fixed')).not.toBe('true');
  expect(await verdict(system('attribute hot : Real;', 'bind motor.fixed = hot;'), 'system.motor.fixed')).toBe('true'); // hot takes the fixed value
  expect(await verdict(system(hot('20.0'), 'bind motor.fixed = hot;'), 'system.motor.fixed')).toBe('true');
  expect(await verdict(system('attribute hot : Real;', 'bind motor.open = hot;'), 'system.motor.open')).toBe('undetermined');
  expect(await verdict(system('attribute hot : Real; attribute cold : Real = 1.0;', 'bind motor.open = hot; bind motor.open = cold; bind motor.open = other;', 'attribute other : Real = 2.0;'), 'system.motor.open')).toBe('undetermined');
});
it('what behaviour writes reaches a feature through bindings', async () => {
  const chain = 'action a { out o : Real; } attribute mid : Real; bind mid = a.o; bind motor.temp = mid;';
  expect(await verdict(system('', chain))).toBe('undetermined');
  expect(await verdict(system('attribute hot : Real := 1.0; action b { assign hot := 500.0; }', 'bind motor.temp = hot;'))).toBe('undetermined');
});
it('a binding inside a definition counts in each of its usages', async () => {
  const def = (value: string) => `part def System { attribute hot : Real = ${value}; part motor : Motor; bind motor.temp = hot; } part system : System;`;
  expect(await verdict(def('150.0'))).toBe('false');
  expect(await verdict(def('50.0'))).toBe('true');
  expect(await verdict(`part def System { attribute hot : Real default 50.0; part motor : Motor; bind motor.temp = hot; } part system : System { :>> hot = 150.0; }`)).toBe('false');
});
it('a derived value sees the bound value, and an unrelated usage keeps its default', async () => {
  expect(await verdict(system(hot('150.0'), 'bind motor.temp = hot; attribute twice : Real = motor.temp * 2;'), 'system.twice')).toBe('false');
  expect(await verdict(system(hot('150.0'), 'part spare : Motor; bind spare.temp = hot;'))).toBe('true');
});
