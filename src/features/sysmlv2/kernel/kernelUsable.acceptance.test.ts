// Planner-owned acceptance: strictness must not block ordinary, complete models. All of these are decided.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';
let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const head = 'private import ScalarValues::*; private import SI::*; private import VerificationCases::*; private import NumericalFunctions::*;';
const model = (extraPart: string, extraReq: string, caseBody: string, limit: string) => [{ path: 'm.sysml', text: `package M { ${head}
 port def P { in attribute x : Real; } action def Act; state def S { entry; then a; state a; }
 part def W { attribute m :> ISQ::mass = 10 [kg]; } calc def Twice { in v :> ISQ::mass; return : ISQ::MassValue = v * 2; }
 part def D { doc /* a design */ part w1 : W; part w2 : W; port p : P; attribute unset : Real; attribute total :> ISQ::mass = w1.m + w2.m; exhibit state s : S; perform action a : Act; ${extraPart} } part d : D;
 requirement def Base { doc /* It shall hold. */ subject s : D; attribute lim :> ISQ::mass; stakeholder boss; require constraint limit { s.total <= lim } ${extraReq} }
 requirement <'R'> r : Base { :>> lim = ${limit}; } satisfy r by d;
 verification def T { doc /* a test */ subject t : D; actor tester; ${caseBody} } }` }];
const plain = 'objective { doc /* goal */ verify r; }';
it.each([
  ['plain', '', '', plain], ['asserted design rule', 'assert constraint { w1.m > 0 [kg] }', '', plain], ['met assumption', '', 'assume constraint { s.w1.m > 0 [kg] }', plain],
  ['calc and rationale', '', 'attribute twice :> ISQ::mass = Twice(s.w1.m); require constraint { twice <= 25 [kg] } comment /* why */', plain],
  ['method metadata and steps', '', '', `metadata VerificationMethod { kind = VerificationMethodKind::analyze; } ${plain} action prepare; action measure; first prepare then measure;`],
  ['PassIf', '', '', `${plain} return verdict : VerdictKind = PassIf(true);`],
])('%s', async (_n, part, req, body) => {
  for (const [limit, want] of [['25 [kg]', 'true'], ['19 [kg]', 'false']]) {
    const files = model(part, req, body, limit);
    const a = (await k.call('POST', '/adia/v1/analyze', { files })).body;
    expect(a.diagnostics.filter((d: any) => d.severity === 'error')).toEqual([]);
    const row = (await k.call('POST', '/adia/v1/matrix', { files })).body.rows.find((x: any) => x.reqId === 'R');
    expect(row.verdict, JSON.stringify(row.cells)).toBe(want);
  }
});
