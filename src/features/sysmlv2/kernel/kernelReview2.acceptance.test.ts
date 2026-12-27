// Planner-owned acceptance: defects from the second review. A verdict is `true` only from resolved, set and measured data.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const post = async (r: string, b: any) => (await k.call('POST', `/adia/v1${r}`, b)).body;
async function verdict(body: string, overrides?: any) {
  const files = [{ path: 'm.sysml', text: `package M {\n\tprivate import ScalarValues::*; private import SI::*; private import AnalysisTooling::*; private import ADIA::*; private import VerificationCases::*;\n${body}\n}\n` }];
  const a = await post('/analyze', { files });
  expect(a.diagnostics.filter((d: any) => d.severity === 'error')).toEqual([]);
  const T = a.elements.find((e: any) => e.qualifiedName === 'M::T').id;
  const m = await post('/matrix', { files, results: overrides && { [T]: { overrides } } });
  const of = (id: string) => m.rows.find((r: any) => r.reqId === id);
  return { of, diagnostics: a.diagnostics };
}
const req = (c: string, id = 'R', name = 'r') => `requirement <'${id}'> ${name} { doc /* It shall. */ ${c} }`;
const plain = 'verification def T { objective { verify r; } }';
const tool = 'metadata ToolExecution { toolName = "X-Bridges"; uri = "adia://xbridges/main"; }';

it('a requirement in a simulation case that uses no measured value is undetermined, others keep theirs', async () => {
  const v = await verdict(`${req('attribute y : Real; require constraint { y <= 10.0 }', 'R-1', 'r1')} ${req('attribute temp : Real = 20.0; require constraint { temp <= 80.0 }', 'R-2', 'r2')}
    verification def T { ${tool} attribute m : Real { @ToolVariable { name = "a.y"; } } objective { verify r1 { :>> y = m; } verify r2; } }`, { m: 5 });
  expect(v.of('R-1').verdict).toBe('true');
  expect(v.of('R-2').verdict).toBe('undetermined');
  expect(v.of('R-2').cells[0].message).toMatch(/not used/i);
});
describe('a value that was never set decides nothing', () => {
  it.each(['s.mode != Mode::fault', 's.mode == Mode::ok', 's.n != 3.0', 'not (s.n == 3.0)', 's.mode != Mode::fault and true', 's.flag == false', 'not s.flag', 's.n != s.n2'])('%s', async (c) => {
    const v = await verdict(`enum def Mode { enum ok; enum fault; } part def D { attribute mode : Mode; attribute n : Real; attribute n2 : Real; attribute flag : Boolean; } part d : D; ${req(`subject s : D; require constraint { ${c} }`)} satisfy r by d; ${plain}`);
    expect(v.of('R').verdict).toBe('undetermined');
  });
  it('a set value still decides', async () => {
    const v = (m: string) => verdict(`enum def Mode { enum ok; enum fault; } part def D { attribute mode : Mode; } part d : D { :>> mode = Mode::${m}; } ${req('subject s : D; require constraint { s.mode != Mode::fault }')} satisfy r by d; ${plain}`);
    expect((await v('ok')).of('R').verdict).toBe('true'); expect((await v('fault')).of('R').verdict).toBe('false');
  });
});
describe('temperatures', () => {
  const t = (limit: string, kelvin: number) => verdict(`${req(`attribute t :> ISQ::thermodynamicTemperature = ${kelvin} [K]; require constraint { t >= ${limit} }`)} ${plain}`);
  it('an absolute temperature is not compared with a temperature difference', async () => {
    const v = await t("80 ['°C']", 300);
    expect(v.of('R').verdict).toBe('undetermined');
    expect(v.diagnostics.some((d: any) => d.code === 'TEMPERATURE_DIFFERENCE' && /°C_abs/.test(d.message))).toBe(true);
  });
  it('°C_abs decides', async () => {
    expect((await t("80 ['°C_abs']", 300)).of('R').verdict).toBe('false');
    expect((await t("80 ['°C_abs']", 360)).of('R').verdict).toBe('true');
  });
});
describe('every constraint that SysML makes binding counts', () => {
  it.each([
    ['framed concern', `concern c { doc /* It shall. */ require constraint { false } } ${req('require constraint { true } frame c;')} ${plain}`],
    ['objective constraint', `${req('require constraint { true }')} verification def T { objective { verify r; require constraint { false } } }`],
    ['returned verdict', `${req('require constraint { true }')} verification def T { objective { verify r; } return verdict : VerdictKind = VerdictKind::fail; }`],
  ])('%s', async (_n, body) => { expect((await verdict(body)).of('R').verdict).toBe('false'); });
  it('a returned pass does not hide a failed requirement', async () => {
    expect((await verdict(`${req('require constraint { false }')} verification def T { objective { verify r; } return verdict : VerdictKind = VerdictKind::pass; }`)).of('R').verdict).toBe('false');
  });
});
it.each([
  ['a failing sub-case', `${req('require constraint { true }')} ${req('require constraint { false }', 'S', 's1')} verification def T { objective { verify r; } verification sub { objective { verify s1; } } }`],
  ['an action typed by a failing case', `${req('require constraint { true }')} ${req('require constraint { false }', 'S', 's1')} verification def Other { objective { verify s1; } } verification def T { objective { verify r; } action step : Other; }`],
  ['a step that assigns a value', `${req('require constraint { true }')} verification def T { attribute x : Real := 1.0; objective { verify r; } action step { assign x := 2.0; } }`],
  ['a verdict set by bind', `${req('require constraint { true }')} verification def T { objective { verify r; } return verdict : VerdictKind; bind verdict = VerdictKind::fail; }`],
])('%s is never ignored: the case is not true', async (_n, body) => { expect((await verdict(body)).of('R').verdict).not.toBe('true'); });
it('refuses a commit that is not based on the branch head, so merged work cannot be undone unseen', async () => {
  const p = (await k.call('POST', '/projects', { '@type': 'Project', name: 'P' })).body['@id'];
  const branchId = (await k.call('GET', `/projects/${p}/branches`)).body[0]['@id'];
  const commit = (n: number, baseCommitId?: string | null) => k.call('POST', `/adia/v1/projects/${p}/commits`, { branchId, baseCommitId, description: 'c', author: 't', files: [{ path: 'm.sysml', text: `package P { part p${n}; }` }] });
  const c1 = (await commit(1, null)).body['@id'];
  const c2 = (await commit(2, c1)).body['@id'];
  const stale = await commit(3, c1);
  expect(stale.status).toBe(409); expect(stale.body.error).toMatchObject({ code: 'STALE_BASE', headCommitId: c2 });
  expect((await commit(3, c2)).status).toBe(201);
});
