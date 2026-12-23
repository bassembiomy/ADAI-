// Planner-owned acceptance: every mistake is reported with its reason and a way to repair it. The rules follow the
// kinds of checks of Cameo's validation suites (connector ends, flows, nameless/untyped, no incoming/outgoing edges,
// guards on decisions, requirements) and the cells of MagicGrid. Each rule has a wrong model and a right one.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demoFiles } from './demoModel';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

const wrap = (text: string) => `package P {\n\tprivate import ScalarValues::*;\n${text}\n}\n`;
const analyze = async (text: string, checks?: string[]) => {
  const r = await k.call('POST', '/adia/v1/analyze', { files: [{ path: 'm.sysml', text }], ...(checks ? { checks } : {}) });
  expect(r.status).toBe(200);
  return r.body.diagnostics as any[];
};

const PLUGS = `item def Current; item def Water;
port def Plug { out item i : Current; }
port def Tap { out item w : Water; }
part def Source { port p : Plug; }
part def Load { port q : ~Plug; }
part def Sink { port t : ~Tap; }
`;
const TRAFFIC = (body: string) => `attribute def Go; attribute def Stop;\nstate def Light {\n${body}\n}`;

/** code, severity, category, wrong, right, and what the message must name. */
const RULES: [string, string, string, string, string, RegExp][] = [
  ['CONNECTION_TYPES', 'warning', 'correctness',
    `${PLUGS} part sys { part a : Source; part b : Sink; connect a.p to b.t; }`,
    `${PLUGS} part sys { part a : Source; part b : Load; connect a.p to b.q; }`, /Plug[\s\S]*Tap/],
  ['CONNECTION_DIRECTION', 'warning', 'correctness',
    `${PLUGS} part sys { part a : Source; part b : Source; connect a.p to b.p; }`,
    `${PLUGS} part sys { part a : Source; part b : Load; connect a.p to b.q; }`, /out|direction/i],
  ['FLOW_DIRECTION', 'warning', 'correctness',
    `${PLUGS} part sys { part a : Source; part b : Load; flow from b.q.i to a.p.i; }`,
    `${PLUGS} part sys { part a : Source; part b : Load; flow from a.p.i to b.q.i; }`, /q\.i|p\.i/],
  ['BINDING_TYPES', 'warning', 'correctness',
    'part def A { attribute n : Integer; attribute s : String; bind n = s; }',
    'part def A { attribute n : Integer; attribute r : Real; bind r = n; }', /Integer[\s\S]*String|String[\s\S]*Integer/],
  ['SATISFY_DEFINITION', 'warning', 'correctness',
    `part def Car; requirement <'R1'> r { doc /* It shall go. */ } satisfy r by Car;`,
    `part def Car; part car : Car; requirement <'R1'> r { doc /* It shall go. */ } satisfy r by car;`, /Car/],
  ['PART_UNTYPED', 'info', 'completeness', 'part def A { part wheel; }', 'part def W; part def A { part wheel : W; }', /wheel/],
  ['ATTRIBUTE_UNTYPED', 'info', 'completeness', 'part def A { attribute mass; }', 'part def A { attribute mass : Real; attribute limit = 5.0; }', /mass/],
  ['PORT_UNTYPED', 'info', 'completeness', 'part def A { port p; }', 'port def D; part def A { port p : D; }', /'p'/],
  ['PORT_UNCONNECTED', 'info', 'completeness',
    `${PLUGS} part sys { part a : Source; part b : Load; part c : Load; connect a.p to b.q; }`,
    `${PLUGS} part sys { part a : Source; part b : Load; connect a.p to b.q; }`, /c\.q/],
  ['NAMELESS', 'info', 'completeness', 'part def W; part def A { part : W; }', 'part def W; part def A { part w : W; }', /name/],
  ['DEFINITION_UNUSED', 'info', 'completeness', 'part def Lost; part def A; part a : A;', 'part def A; part a : A;', /Lost/],
  ['STATE_NO_INITIAL', 'warning', 'completeness',
    TRAFFIC('state red; state green; transition t1 first red accept Go then green; transition t2 first green accept Stop then red;'),
    TRAFFIC('entry; then red; state red; state green; transition t1 first red accept Go then green; transition t2 first green accept Stop then red;'), /Light/],
  ['STATE_UNREACHABLE', 'warning', 'completeness',
    TRAFFIC('entry; then red; state red; state green; state dark; transition t1 first red accept Go then green; transition t2 first green accept Stop then red; transition t3 first dark accept Go then red;'),
    TRAFFIC('entry; then red; state red; state green; transition t1 first red accept Go then green; transition t2 first green accept Stop then red;'), /dark/],
  ['STATE_DEAD_END', 'info', 'completeness',
    TRAFFIC('entry; then red; state red; state green; transition t1 first red accept Go then green;'),
    TRAFFIC('entry; then red; state red; state green; transition t1 first red accept Go then green; transition t2 first green accept Stop then red;'), /green/],
  ['TRANSITION_CONFLICT', 'warning', 'correctness',
    TRAFFIC('entry; then red; state red; state green; state blue; transition t1 first red accept Go then green; transition t2 first red accept Go then blue; transition t3 first green accept Stop then red; transition t4 first blue accept Stop then red;'),
    TRAFFIC('attribute x : Integer; entry; then red; state red; state green; state blue; transition t1 first red accept Go if x > 1 then green; transition t2 first red accept Go if x <= 1 then blue; transition t3 first green accept Stop then red; transition t4 first blue accept Stop then red;'), /t1[\s\S]*t2|t2[\s\S]*t1/],
  ['DECISION_GUARD', 'warning', 'completeness',
    'action def A { attribute x : Integer; action b; action c; first start; then decide d; first d then b; first d then c; }',
    'action def A { attribute x : Integer; action b; action c; first start; then decide d; first d if x > 1 then b; first d else c; }', /'d'/],
  ['ACTION_UNREACHABLE', 'info', 'completeness',
    'action def A { action b; action c; action lost; first start then b; first b then c; first c then done; }',
    'action def A { action b; action c; first start then b; first b then c; first c then done; }', /lost/],
  ['CASE_NO_SUBJECT', 'warning', 'completeness',
    'verification def T { objective { doc /* o */ } }', 'part def V; verification def T { subject v : V; objective { doc /* o */ } }', /T/],
  ['VERIFICATION_NO_REQUIREMENT', 'warning', 'completeness',
    'part def V; verification def T { subject v : V; }',
    `part def V; requirement <'R1'> r { doc /* It shall go. */ subject s : V; } verification def T { subject v : V; objective { verify r; } }`, /T/],
  ['REQUIREMENT_NO_SUBJECT', 'info', 'completeness',
    `requirement <'R1'> r { doc /* It shall weigh 1. */ require constraint { 1 <= 2 } }`,
    `part def V { attribute m : Real; } requirement <'R1'> r { doc /* It shall weigh 1. */ subject s : V; require constraint { s.m <= 2.0 } }`, /'r'/],
  ['REQUIREMENT_NOT_TESTABLE', 'info', 'completeness',
    `part def V; requirement <'R1'> r { doc /* It shall weigh 1. */ subject s : V; }`,
    `part def V { attribute m : Real; } requirement <'R1'> r { doc /* It shall weigh 1. */ subject s : V; require constraint { s.m <= 2.0 } }`, /'r'/],
];

describe('rules on the model, with a wrong and a right example each', () => {
  for (const [code, severity, category, wrong, right, names] of RULES) {
    it(code, async () => {
      const bad = await analyze(wrap(wrong));
      expect(bad.filter(d => d.severity === 'error'), 'the example itself is valid').toEqual([]);
      const found = bad.filter(d => d.code === code);
      expect(found.length, code).toBe(1);
      expect(found[0]).toMatchObject({ severity, category });
      expect(found[0].message).toMatch(names);
      expect(found[0].elementId).toBeTruthy();
      const good = await analyze(wrap(right));
      expect(good.filter(d => d.severity === 'error')).toEqual([]);
      expect(good.filter(d => d.code === code)).toEqual([]);
    });
  }

  it('does not flag what is right in ordinary models', async () => {
    // Delegation: an outer port to the port of a part has the same direction on both sides.
    const outer = await analyze(wrap(`${PLUGS} part def Box { port o : Plug; part a : Source; connect a.p to o; } part box : Box; part l : Load; connect box.o to l.q;`));
    expect(outer.filter(d => /^CONNECTION_|^FLOW_|^PORT_UNCONNECTED/.test(d.code))).toEqual([]);
    // Specialized ends fit; an empty port type or no direction says nothing about a mismatch.
    const special = await analyze(wrap(`${PLUGS} port def Better :> Plug; part def S2 { port p : Better; } part sys { part a : S2; part b : Load; connect a.p to b.q; }`));
    expect(special.filter(d => d.code === 'CONNECTION_TYPES')).toEqual([]);
    // Composite states: the inner ones are reached through their parent; a final state may have no way out.
    const nested = await analyze(wrap(TRAFFIC('entry; then on; state on { entry; then a; state a; state b; transition i first a accept Go then b; transition j first b accept Go then a; } state off; transition k first on accept Stop then off; transition l first off accept Stop then on;')));
    expect(nested.filter(d => /^STATE_|^TRANSITION_/.test(d.code))).toEqual([]);
    const parallel = await analyze(wrap('state def Two parallel { state x; state y; }'));
    expect(parallel.filter(d => /^STATE_/.test(d.code))).toEqual([]);
  });

  it('adds no error or warning to the demo model', async () => {
    const before = ['REQUIREMENT_SHALL', 'REQUIREMENT_ID_MISSING', 'REQUIREMENT_TEXT_MISSING'];
    const r = await k.call('POST', '/adia/v1/analyze', { files: demoFiles });
    expect(r.body.diagnostics.filter((d: any) => d.severity === 'error')).toEqual([]);
    const fresh = r.body.diagnostics.filter((d: any) => d.severity === 'warning' && RULES.some(rule => rule[0] === d.code) && !before.includes(d.code));
    expect(fresh.map((d: any) => `${d.code}: ${d.message}`)).toEqual([]);
  });
});

describe('the reason and the repair', () => {
  const expectAdvice = (d: any) => {
    for (const key of ['title', 'reason', 'fix']) {
      expect(typeof d[key], `${d.code}.${key}`).toBe('string');
      expect(d[key].trim().length, `${d.code}.${key}`).toBeGreaterThan(key === 'title' ? 5 : 20);
    }
    expect(['language', 'correctness', 'completeness', 'method']).toContain(d.category);
  };

  it('comes with every message, for language mistakes too', async () => {
    const texts = [
      'package P {\n\tpart def ;;\n}', 'package P { part a : Nothing; }', 'package P { part def A; part def A; }',
      'package P { part def A :> B; part def B :> A; }', 'package P { attribute def T; action a : T; }',
      `package P { requirement r; requirement <'1'> a; requirement <'1'> b; }`, ...RULES.map(rule => wrap(rule[3])),
    ];
    for (const text of texts) {
      const found = await analyze(text);
      expect(found.length, text).toBeGreaterThan(0);
      found.forEach(expectAdvice);
    }
  }, 60_000);

  it('is listed for every rule by the kernel', async () => {
    const r = await k.call('GET', '/adia/v1/rules');
    expect(r.status).toBe(200);
    for (const rule of r.body) expectAdvice(rule);
    const codes = r.body.map((rule: any) => rule.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const [code] of RULES) expect(codes).toContain(code);
    for (const code of ['SYNTAX', 'UNRESOLVED', 'DUPLICATE_NAME', 'TYPE_KIND', 'REDEFINITION', 'CONNECTOR_ENDS', 'MULTIPLICITY', 'UNIT',
      'REQUIREMENT_ID_MISSING', 'REQUIREMENT_SHALL', 'REQUIREMENT_UNSATISFIED', 'REQUIREMENT_UNVERIFIED', 'VALUE_OVERRIDE']) expect(codes).toContain(code);
  });

  it('proposes the name that was meant', async () => {
    const typo = (await analyze(wrap('part def Engine; part e : Engin;'))).find(d => d.code === 'UNRESOLVED');
    expect(typo.fix).toContain('Engine');
    const hidden = (await analyze('package Lib { part def Motor; }\npackage P { part m : Motor; }')).find(d => d.code === 'UNRESOLVED');
    expect(hidden.fix).toContain('Lib::Motor');
    const library = (await analyze('package P { part def A { attribute m : Real; } }')).find(d => d.code === 'UNRESOLVED');
    expect(library.fix).toContain('ScalarValues');
    const chain = (await analyze(wrap('part def V { attribute mass : Real; } part v : V; constraint c { v.mas <= 1.0 }'))).find(d => d.code === 'UNRESOLVED');
    expect(chain.fix).toContain('mass');
    const strange = (await analyze(wrap('part q : Zzyzx;'))).find(d => d.code === 'UNRESOLVED');
    expect(strange.fix).not.toMatch(/did you mean/i);
  });

  it('comes with a refused edit', async () => {
    const files = [{ path: 'm.sysml', text: 'package P {\n\tpart def A;\n\tpart def B;\n\tpart a : A;\n}\n' }];
    const elements = (await k.call('POST', '/adia/v1/analyze', { files })).body.elements;
    const id = (name: string) => elements.find((e: any) => e.name === name).id;
    for (const op of [
      { type: 'create', ownerId: id('A'), kind: 'entry-action', name: 'x' }, { type: 'rename', id: id('B'), name: 'A' }, { type: 'delete', id: id('A') },
    ]) {
      const r = await k.call('POST', '/adia/v1/edit', { files, op });
      expect(r.status, op.type).toBe(422);
      expect(r.body.error.reason?.length, op.type).toBeGreaterThan(20);
      expect(r.body.error.fix?.length, op.type).toBeGreaterThan(20);
    }
  });
});

describe('method checks after MagicGrid, only when asked for', () => {
  const thin = `package P { part def Car; part car : Car; action def Drive; requirement <'R1'> r { doc /* It shall go. */ } }`;
  const full = `package P {
	private import ScalarValues::*;
	package Needs { requirement <'N1'> fast { doc /* The driver shall arrive quickly. */ } }
	package Context { part def Driver; part def Car { attribute topSpeed : Real; perform action drive : Behavior::Drive; } part context { part driver : Driver; part car : Car; } }
	package Behavior { action def Drive; use case def Travel { subject c : Context::Car; actor d : Context::Driver; objective { doc /* Arrive. */ } } }
	package Requirements { requirement <'R1'> speed { doc /* The car shall reach 100. */ subject s : Context::Car; require constraint { s.topSpeed >= 100.0 } } dependency from speed to Needs::fast; }
	package Moe { analysis def Speed { subject c : Context::Car; objective { doc /* Best speed. */ } return : Real = c.topSpeed; } }
	satisfy Requirements::speed by Context::context.car;
}`;
  const method = (list: any[]) => list.filter(d => d.category === 'method');

  it('says nothing about the method by default', async () => {
    expect(method(await analyze(thin))).toEqual([]);
  });
  it('names the empty cells and missing traces, as information', async () => {
    const found = method(await analyze(thin, ['method']));
    expect(found.every(d => d.severity === 'info')).toBe(true);
    const codes = found.map(d => d.code);
    for (const code of ['METHOD_NO_USE_CASE', 'METHOD_NO_CONTEXT', 'METHOD_NO_MEASURE', 'METHOD_FUNCTION_NOT_ALLOCATED', 'METHOD_REQUIREMENT_NOT_DERIVED']) expect(codes).toContain(code);
    found.forEach(d => expect(d.fix.length).toBeGreaterThan(20));
  });
  it('is content with a model that fills them', async () => {
    const all = await analyze(full, ['method']);
    expect(all.filter(d => d.severity === 'error')).toEqual([]);
    expect(method(all).map(d => `${d.code}: ${d.message}`)).toEqual([]);
  });
});
