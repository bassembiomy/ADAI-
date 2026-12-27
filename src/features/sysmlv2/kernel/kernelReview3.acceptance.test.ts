// Planner-owned acceptance: `:=` gives only a start value. Once an action assigns the feature, its start value proves nothing.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
// Each model holds one verification case; without one there is no verdict to check.
const verdict = async (body: string) => {
  const r = await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text: `package M { private import ScalarValues::*;\n${body}\n}` }] });
  return r.body.rows[0].verdict;
};
const req = `requirement r { doc /* It shall. */ attribute y : Real; require constraint { y <= 10.0 } }`;
it('an assigned feature is undetermined whatever its start value', async () => {
  expect(await verdict(`${req} part p { attribute x : Real := 1.0; action a { assign p.x := 100.0; } } verification def T { objective { verify r { :>> y = p.x; } } }`)).toBe('undetermined');
  expect(await verdict(`${req} part p { attribute x : Real := 1.0; action a { action b { assign x := 100.0; } } } verification def T { objective { verify r { :>> y = p.x; } } }`)).toBe('undetermined');
  expect(await verdict(`${req} part def P { attribute x : Real := 1.0; action a { assign x := 100.0; } } part p : P; verification def T { objective { verify r { :>> y = p.x; } } }`)).toBe('undetermined');
});
it('a value computed from an assigned feature is undetermined too', async () => {
  expect(await verdict(`${req} part p { attribute x : Real := 1.0; attribute z : Real = x * 2; action a { assign x := 100.0; } } verification def T { objective { verify r { :>> y = p.z; } } }`)).toBe('undetermined');
});
it('a feature no action assigns keeps its value, and a neighbour that is assigned does not matter', async () => {
  expect(await verdict(`${req} part p { attribute x : Real := 1.0; } verification def T { objective { verify r { :>> y = p.x; } } }`)).toBe('true');
  expect(await verdict(`${req} part p { attribute x : Real := 1.0; attribute w : Real := 1.0; action a { assign w := 100.0; } } verification def T { objective { verify r { :>> y = p.x; } } }`)).toBe('true');
  expect(await verdict(`${req} part p { attribute x : Real = 100.0; } verification def T { objective { verify r { :>> y = p.x; } } }`)).toBe('false');
});
it('a port output that shows a plain attribute does not make the attribute undecided', async () => {
  const v = `verification def T { objective { verify r { :>> y = p.speed; } } }`;
  expect(await verdict(`${req} port def D { out attribute v : Real; } part p { attribute speed : Real = 5.0; port d : D; bind d.v = speed; } ${v}`)).toBe('true');
  expect(await verdict(`${req} port def D { out attribute v : Real; } part p { attribute speed : Real = 50.0; port d : D; bind d.v = speed; } ${v}`)).toBe('false');
});
it('a bound action output does', async () => {
  expect(await verdict(`${req} part p { attribute speed : Real := 5.0; action a { out o : Real; } bind speed = a.o; } verification def T { objective { verify r { :>> y = p.speed; } } }`)).toBe('undetermined');
});
