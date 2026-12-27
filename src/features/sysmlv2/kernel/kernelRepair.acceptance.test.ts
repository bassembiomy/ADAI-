// Planner-owned acceptance: the repair fits the mistake that was made, in words a beginner can follow.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const find = async (text: string) => (await k.call('POST', '/adia/v1/analyze', {
  files: [{ path: 'm.sysml', text: `package P {\n\tprivate import ScalarValues::*;\n\t${text}\n}\n` }],
})).body.diagnostics as any[];
const only = async (text: string, code: string) => {
  const found = (await find(text)).filter(d => d.code === code);
  expect(found.length, `${code} for ${text}`).toBe(1);
  return found[0];
};

describe('the repair fits the mistake', () => {
  it('missing semicolon, brace or name', async () => {
    const semicolon = await only('part def E; part def A { part x : E }', 'SYNTAX');
    expect(semicolon.fix).toMatch(/';'/);
    expect(semicolon.fix).toMatch(/'E'/); // after what it belongs
    const brace = (await k.call('POST', '/adia/v1/analyze', { files: [{ path: 'm.sysml', text: 'package P {\n\tpart def A {\n\t\tpart x;\n}\n' }] })).body.diagnostics.find((d: any) => d.code === 'SYNTAX');
    expect(brace.fix).toMatch(/'\}'/);
    const extra = (await find('part def A;;')).find(d => d.code === 'SYNTAX');
    expect(extra.fix).toMatch(/remove/i);
    const word = (await find('prt def A;')).find(d => d.code === 'SYNTAX');
    expect(word.fix).toContain("'part'"); // a misspelled keyword
  });
  it('a unit that does not exist or is not imported', async () => {
    expect((await only('attribute m : ISQ::MassValue = 5 [kgg];', 'UNRESOLVED')).fix).toMatch(/SI::kg/);
    expect((await only('attribute m : ISQ::MassValue = 5 [kg];', 'UNRESOLVED')).fix).toMatch(/SI::kg|import SI::\*/);
  });
  it('a value for a feature the type does not have', async () => {
    const d = await only('part def A { attribute speed : Real; } part a : A { :>> sped = 3.0; }', 'UNRESOLVED');
    expect(d.fix).toContain("'speed'");
    const none = await only('part def A { attribute speed : Real; } part a : A { :>> colour = 3.0; }', 'UNRESOLVED');
    expect(none.fix).toContain('speed'); // what A does have
    expect(none.fix).not.toContain('P::a::colour'); // not the wrong line itself
  });
  it('a value written without redefining the inherited feature', async () => {
    const d = await only('part def A { attribute speed : Real; } part a : A { attribute speed = 3.0; }', 'SHADOWS_INHERITED');
    expect(d.severity).toBe('warning');
    expect(d.fix).toContain(':>> speed');
    expect((await find('part def A { attribute speed : Real; } part a : A { :>> speed = 3.0; attribute other = 1.0; }')).filter(x => x.code === 'SHADOWS_INHERITED')).toEqual([]);
  });
  it('a name nobody declared: what can be used here', async () => {
    const d = await only('action def D { action heat; action cool; first heat then stop; }', 'UNRESOLVED');
    expect(d.fix).toContain('heat');
    expect(d.fix).toContain('cool');
  });
  it('a chain through something that has no type', async () => {
    const d = await only(`requirement <'1'> q { doc /* It shall. */ subject s; require constraint { s.mass < 5.0 } }`, 'UNRESOLVED');
    expect(d.fix).toMatch(/'s' has no type/);
  });
  it('two outputs connected, also when what flows has no type', async () => {
    const d = await only('port def Plug { out item i; } part def S { port p : Plug; } part sys { part a : S; part b : S; connect a.p to b.p; }', 'CONNECTION_DIRECTION');
    expect(d.fix).toContain('~Plug');
  });
  it('a double name says where the other one is', async () => {
    expect((await only('part def W; part a : W;\n\tpart a : W;', 'DUPLICATE_NAME')).message).toMatch(/line 3/);
  });
});

describe('few and clear messages', () => {
  it('names kinds in plain words', async () => {
    for (const text of ['part def W; part def A { part : W; }', 'part def ;', 'port def ;']) {
      for (const d of await find(text)) expect(`${d.title} ${d.message} ${d.reason} ${d.fix}`, d.code).not.toMatch(/\b[A-Z][a-z]+(Definition|Usage)\b/);
    }
  });
  it('a typing mistake does not cause follow-up remarks', async () => {
    const found = await find('part def Engine; part def Car { part e : Engin } part car : Car;');
    expect(found.filter(d => d.category === 'completeness')).toEqual([]);
    // The only possible user of Engine is the misspelled name.
    expect((await find('part def Engine; part e : Engin;')).map(d => d.code)).toEqual(['UNRESOLVED']);
  });
});
