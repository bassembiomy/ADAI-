// Planner-owned acceptance: a satisfier or subject is one usage in its context. Named by a path, by subsetting or by its bare
// feature, it is judged with everything its context says about it; if several uses differ, nothing is proven.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const verdict = async (body: string) => {
  const r = await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text: `package M { private import ScalarValues::*;\n${body}\n}` }] });
  return r.body.rows[0].verdict;
};
const V = 'verification def T { objective { verify r; } }';
const req = (subject = 'subject z : Motor;') => `requirement r { doc /* It shall. */ ${subject} require constraint { z.temp <= 100.0 } }`;
const motor = 'part def Motor { attribute temp : Real default 20.0; }';
/** The heat is stated two levels above the motor, by three kinds of statement. */
const contexts: [string, (hot: string) => string][] = [
  ['binding in the definition', hot => `${motor} part def Drive { attribute hot : Real; part motor : Motor; bind motor.temp = hot; } part car { part drive : Drive { attribute :>> hot = ${hot}; } }`],
  ['binding in the outer part', hot => `${motor} part def Drive { part motor : Motor; } part car { attribute h : Real = ${hot}; part drive : Drive; bind drive.motor.temp = h; }`],
  ['asserted equality in the outer part', hot => `${motor} part def Drive { part motor : Motor; } part car { attribute h : Real = ${hot}; part drive : Drive; assert constraint { drive.motor.temp == h } }`],
  ['redefinition on the way', hot => `${motor} part def Drive { part motor : Motor; } part car { part drive : Drive { part :>> motor { attribute :>> temp = ${hot}; } } }`],
];
describe.each(contexts)('%s', (_name, model) => {
  it.each([
    ['satisfy by path', '', 'satisfy r by car.drive.motor;'],
    ['subject bound to the path', 'subject z : Motor = car.drive.motor;', ''],
    ['subject subsets the path', 'subject z :> car.drive.motor;', ''],
    ['subject references the path', 'subject z ::> car.drive.motor;', ''],
    ['a part that subsets the path', '', 'part q :> car.drive.motor; satisfy r by q;'],
  ])('%s', async (_form, subject, satisfy) => {
    const text = (hot: string) => `${model(hot)} ${req(subject || undefined)} ${satisfy} ${V}`;
    expect(await verdict(text('150.0'))).toBe('false');
    expect(await verdict(text('50.0'))).toBe('true');
  });
});
it('a satisfy written inside the context uses that context', async () => {
  const text = (hot: string) => `${motor} ${req()} part def Drive { attribute hot : Real; part motor : Motor; bind motor.temp = hot; } part car { part drive : Drive { attribute :>> hot = ${hot}; } satisfy r by drive.motor; } ${V}`;
  expect(await verdict(text('150.0'))).toBe('false'); expect(await verdict(text('50.0'))).toBe('true');
});
it('a satisfier that is a member of a definition is judged in every use of that definition', async () => {
  const text = (hot: string, second = '50.0') => `${motor} ${req()} part def Drive { attribute hot : Real; part motor : Motor; bind motor.temp = hot; } part a : Drive { :>> hot = ${hot}; } part b : Drive { :>> hot = ${second}; } satisfy r by Drive::motor; ${V}`;
  expect(await verdict(text('150.0'))).not.toBe('true');
  expect(await verdict(text('50.0', '150.0'))).not.toBe('true');
  expect(await verdict(text('50.0'))).toBe('true');
});
it('a plain part at the top keeps its verdict', async () => {
  expect(await verdict(`${motor} part m : Motor; ${req()} satisfy r by m; ${V}`)).toBe('true');
  expect(await verdict(`${motor} part m : Motor { :>> temp = 120.0; } ${req()} satisfy r by m; ${V}`)).toBe('false');
});
describe('an assertion of the model that the value breaks, or that cannot be decided, proves nothing', () => {
  const model = (assertion: string, hot = '150.0', extra = '') => `${extra} requirement r { doc /* It shall. */ attribute y : Real; require constraint { y <= 100.0 } }
    part p { attribute hot : Real = ${hot}; attribute on : Boolean = true; attribute t : Real default 20.0; ${assertion} } verification def T { objective { verify r { :>> y = p.t; } } }`;
  const eq = 'constraint def Eq { in p : Real; in q : Real; p == q }';
  it.each([
    ['difference', 'assert constraint { t - hot == 0.0 }', ''],
    ['inequality', 'assert constraint { t >= hot }', ''],
    ['implication', 'assert constraint { on implies t == hot }', ''],
    ['constraint definition', 'assert constraint : Eq { in p = t; in q = hot; }', eq],
  ])('%s', async (_name, assertion, extra) => {
    expect(await verdict(model(assertion, '150.0', extra))).not.toBe('true');
    expect(await verdict(model(assertion, '20.0', extra))).toBe('true');
  });
  it('an assertion about other features, or one that holds, changes nothing', async () => {
    expect(await verdict(model('assert constraint { hot >= 500.0 }'))).toBe('true');
    expect(await verdict(model('assert constraint { t <= 90.0 }'))).toBe('true');
  });
});
