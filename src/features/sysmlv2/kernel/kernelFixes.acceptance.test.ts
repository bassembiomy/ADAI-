// Planner-owned acceptance: a repair offered for one click removes its message, brings no new error or warning and
// changes nothing else. What needs a decision of the engineer is explained, not offered.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

type File = { path: string; text: string };
const wrap = (text: string) => [{ path: 'm.sysml', text: `package P {\n\tprivate import ScalarValues::*;\n\t${text}\n}\n` }];
const analyze = async (files: File[]) => (await k.call('POST', '/adia/v1/analyze', { files })).body.diagnostics as any[];
const apply = (files: File[], repair: any): File[] => files.map(file => {
  const edits = repair.edits.filter((e: any) => e.file === file.path).sort((a: any, b: any) => b.start - a.start);
  return { ...file, text: edits.reduce((text: string, e: any) => text.slice(0, e.start) + e.text + text.slice(e.end), file.text) };
});
const count = (list: any[], severity: string) => list.filter(d => d.severity === severity).length;

/** the mistake, its code, and what the repaired text must contain */
const CASES: [string, File[], string, string][] = [
  ['a misspelled type', wrap('part def Engine; part e : Engin;'), 'UNRESOLVED', 'part e : Engine;'],
  ['a type of another package', [{ path: 'a.sysml', text: 'package Lib { part def Motor; }\n' }, { path: 'm.sysml', text: 'package P {\n\tpart m : Motor;\n}\n' }], 'UNRESOLVED', 'Lib::Motor'],
  ['a library type without import', [{ path: 'm.sysml', text: 'package P {\n\tattribute n : Real;\n}\n' }], 'UNRESOLVED', 'ScalarValues::Real'],
  ['a name that needs quotes', wrap("part def 'Road car'; part e : 'Road cr';"), 'UNRESOLVED', "part e : 'Road car';"],
  ['a misspelled member in a chain', wrap('part def V { attribute mass : Real; } part v : V; constraint c { v.mas <= 1.0 }'), 'UNRESOLVED', 'v.mass <= 1.0'],
  ['a unit without import', wrap('attribute m : ISQ::MassValue = 5 [kg];'), 'UNRESOLVED', '[SI::kg]'],
  ['a misspelled redefinition', wrap('part def A { attribute speed : Real; } part a : A { :>> sped = 3.0; }'), 'UNRESOLVED', ':>> speed = 3.0;'],
  ['a missing semicolon', wrap('part def E;\n\tpart x : E'), 'SYNTAX', 'part x : E;'],
  ['a semicolon too many', wrap('part def A;;'), 'SYNTAX', 'part def A;\n'],
  ['a misspelled keyword', wrap('prt def A;'), 'SYNTAX', 'part def A;'],
  ['a requirement without id', wrap("requirement <'R-1'> a { doc /* It shall go. */ }\n\trequirement b { doc /* It shall stop. */ }"), 'REQUIREMENT_ID_MISSING', "requirement <'R-2'> b"],
  ['a value that hides the inherited feature', wrap('part def A { attribute speed : Real; } part a : A { attribute speed = 3.0; }'), 'SHADOWS_INHERITED', ':>> speed = 3.0;'],
  ['a state machine without a start', wrap('attribute def Go; state def L { state a; state b; transition t first a accept Go then b; transition u first b accept Go then a; }'), 'STATE_NO_INITIAL', 'entry; then a;'],
];

describe('a repair for one click', () => {
  for (const [title, files, code, text] of CASES) {
    it(title, async () => {
      const before = await analyze(files);
      const found = before.find(d => d.code === code);
      expect(found, code).toBeTruthy();
      expect(found.repairs?.length, 'a repair is offered').toBeGreaterThan(0);
      for (const repair of found.repairs) {
        expect(repair.label.length).toBeGreaterThan(5);
        const after = apply(files, repair);
        expect(after).not.toEqual(files);
        const left = await analyze(after);
        expect(count(left, 'error'), `${repair.label}: ${JSON.stringify(left)}`).toBeLessThanOrEqual(count(before, 'error') - (found.severity === 'error' ? 1 : 0));
        if (found.severity === 'warning') expect(count(left, 'warning')).toBeLessThan(count(before, 'warning'));
        expect(left.filter(d => d.code === code).length).toBeLessThan(before.filter(d => d.code === code).length);
      }
      expect(apply(files, found.repairs[0]).map(f => f.text).join('')).toContain(text);
    });
  }

  it('offers every name that is equally likely, at most three', async () => {
    const files = wrap('part def Wheel1; part def Wheel2; part w : Wheel;');
    const found = (await analyze(files)).find(d => d.code === 'UNRESOLVED');
    const texts = found.repairs.map((r: any) => apply(files, r)[0].text.match(/part w : ([^;]+);/)![1]);
    expect(texts.sort()).toEqual(['Wheel1', 'Wheel2']);
  });

  it('is not offered where the engineer has to decide', async () => {
    for (const [text, code] of [
      ['part q : Zzyzx;', 'UNRESOLVED'], ["requirement <'1'> r { doc /* The car is light. */ }", 'REQUIREMENT_SHALL'],
      ['port def Plug { out item i; } part def S { port p : Plug; } part sys { part a : S; part b : S; connect a.p to b.p; }', 'CONNECTION_DIRECTION'],
      ['part def W; part a : W; part a : W;', 'DUPLICATE_NAME'],
    ]) {
      const found = (await analyze(wrap(text))).find(d => d.code === code);
      expect(found, code).toBeTruthy();
      expect(found.repairs ?? [], code).toEqual([]);
    }
  });

  it('keeps every other character, also comments and letters outside ASCII', async () => {
    const files = wrap('// Prüfung 😀 { ; }\n\tpart def Engine; /* Größe */ part e : Engin; // ende');
    const found = (await analyze(files)).find(d => d.code === 'UNRESOLVED');
    expect(apply(files, found.repairs[0])[0].text).toBe(files[0].text.replace('e : Engin;', 'e : Engine;'));
  });
});
