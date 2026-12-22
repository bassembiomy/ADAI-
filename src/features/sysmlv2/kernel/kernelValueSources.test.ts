// Every construct that can give a feature a value, or require one of it, besides its own feature value. Each probe has an
// own value that satisfies the requirement and another source that does not: it must never be true. Each twin states the
// same construct with agreeing values and must be true, unless the construct is one the kernel does not execute.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

type Probe = { source: string; body: (value: string) => string; feature?: string };

const MOTOR = 'part def Motor { attribute temp : Real default 20.0; attribute open : Real; }';

const verdict = async (body: string, feature = 's.temp') => {
  const text = `package M { private import ScalarValues::*;
 requirement r { doc /* It shall. */ attribute y : Real; require constraint { y <= 100.0 } }
 ${MOTOR}
 ${body}
 verification def T { objective { verify r { :>> y = ${feature}; } } } }`;
  const reply = await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text }] });
  return reply.body.rows[0].verdict as string;
};

/** A part with an own value of 20 and the construct under test stating another value. */
const part = (members: string) => `part s { attribute temp : Real default 20.0; ${members} }`;

const probes: Probe[] = [
  { source: 'binding', body: v => part(`attribute hot : Real = ${v}; bind temp = hot;`) },
  { source: 'binding between parts', body: v => `part def P { attribute a : Real = ${v}; } ${part('part p : P; bind p.a = temp;')}` },
  { source: 'redefinition in the usage', body: v => `part def D { attribute temp : Real default 20.0; } part s : D { :>> temp = ${v}; }` },
  { source: 'two redefinitions in one type', body: v => `part def D { attribute temp : Real; } part s : D { attribute a :>> temp = 20.0; attribute b :>> temp = ${v}; }` },
  { source: 'conflicting inherited values', body: v => `part def D { attribute temp : Real; } part def A :> D { :>> temp = 20.0; } part def B :> D { :>> temp = ${v}; } part s : A, B;` },
  { source: 'shorthand redefinition', body: v => `part def D { attribute temp : Real default 20.0; } part def E :> D { :>> temp = ${v}; } part s : E;` },
  { source: 'subsetting', body: v => part(`attribute other : Real :> temp = ${v};`) },
  { source: 'reference subsetting', body: v => part(`attribute hot : Real = ${v}; ref attribute mirror ::> temp; bind mirror = hot;`) },
  { source: 'assignment', body: v => part(`action a { assign temp := ${v}; }`) },
  { source: 'flow', body: v => `part s { attribute temp : Real := 20.0; action a { out o : Real = ${v}; } flow a.o to temp; }` },
  { source: 'connector flow of items', body: v => `part s { attribute temp : Real := 20.0; attribute hot : Real = ${v}; flow from hot to temp; }` },
  { source: 'bound ports', body: v => `port def Q { attribute t : Real; } part s { port p : Q { :>> t default 20.0; } port q : Q { :>> t = ${v}; } bind p = q; }`, feature: 's.p.t' },
  { source: 'performed action parameter', body: v => part(`action def Set { out o : Real; } perform action set1 : Set { out o = temp; } action c { out o : Real = ${v}; } bind temp = c.o;`) },
  { source: 'action output parameter', body: v => part(`action a { out o : Real = ${v}; } bind temp = a.o;`) },
  { source: 'calculation result', body: v => part(`calc c { return res : Real = ${v}; } bind temp = c.res;`) },
  { source: 'individual', body: v => `part def D { attribute temp : Real default 20.0; } individual part def I :> D { :>> temp = ${v}; } part s : I;` },
  { source: 'snapshot', body: v => `part def D { attribute temp : Real default 20.0; } part s : D { snapshot part later :>> s { :>> temp = ${v}; } }` },
  { source: 'timeslice', body: v => `part def D { attribute temp : Real default 20.0; } part s : D { timeslice part span :>> s { :>> temp = ${v}; } }` },
  { source: 'variant', body: v => `part def D { attribute temp : Real default 20.0; } part s : D { variation attribute :>> temp { variant attribute low = 20.0; variant attribute high = ${v}; } }` },
  { source: 'constructor argument', body: v => `part def D { attribute temp : Real default 20.0; } part s { part d : D = new D(temp = ${v}); }`, feature: 's.d.temp' },
  { source: 'whole part value', body: v => `part def D { attribute temp : Real default 20.0; } part spare : D { :>> temp = ${v}; } part s { part d : D = spare; }`, feature: 's.d.temp' },
  { source: 'asserted equality with a value', body: v => part(`assert constraint { temp == ${v} }`) },
  { source: 'asserted equality with a feature', body: v => part(`attribute hot : Real = ${v}; assert constraint { hot == temp }`) },
  { source: 'asserted equality in a definition', body: v => `part def D { attribute temp : Real default 20.0; attribute hot : Real = ${v}; assert constraint { temp == hot } } part s : D;` },
  { source: 'multiplicity', body: v => `part s { attribute temp : Real [${v === '20.0' ? 1 : 2}] = 20.0; }` },
  { source: 'initial value then binding', body: v => `part s { attribute temp : Real := 20.0; attribute hot : Real = ${v}; bind temp = hot; }` },
];

// Constructs whose twin cannot be decided: behaviour is not executed, and several of them leave the value open by design.
const UNDECIDED = new Set(['assignment', 'flow', 'connector flow of items', 'performed action parameter', 'action output parameter', 'calculation result', 'variant']);

describe('value sources', () => {
  it.each(probes)('$source cannot be overlooked', async ({ source, body, feature }) => {
    expect(await verdict(body('150.0'), feature), source).not.toBe('true');
    if (!UNDECIDED.has(source)) expect(await verdict(body('20.0'), feature), `${source} agreeing`).toBe('true');
  });

  // A connection or interface links its ends; only a binding or a flow gives one end the other's value.
  it('does not equate the features of connected ports', async () => {
    const model = `port def Q { attribute t : Real; } part def P { port q : Q { :>> t default 20.0; } }
     part def R { port q : ~Q { :>> t = 150.0; } } part s { part p : P; part h : R; interface p.q to h.q; }`;
    expect(await verdict(model, 's.p.q.t')).toBe('true');
  });

  // The requirement judges p.t; the assertion, or the value, reaches another feature only through a call.
  const throughCalls: [string, string, string][] = [
    ['calc', 'calc def Gap { return : Real = p.t - p.hot; }', 'assert constraint { Gap() == 0.0 }'],
    ['nested calcs', 'calc def Inner { return : Real = p.t; } calc def Outer { return : Real = Inner() - p.hot; }', 'assert constraint { Outer() == 0.0 }'],
    ['constraint definition', 'constraint def Same { p.t == p.hot }', 'assert constraint : Same;'],
    ['calc inside a constraint definition', 'calc def Gap { return : Real = p.t - p.hot; } constraint def Same { Gap() == 0.0 }', 'assert constraint : Same;'],
    ['computed attribute', 'calc def Gap { return : Real = p.t - p.hot; }', 'attribute gap : Real = Gap(); assert constraint { gap == 0.0 }'],
    ['calc with the part as argument', 'part def P { attribute t : Real; attribute hot : Real; } calc def Gap { in x : P; return : Real = x.t - x.hot; }', 'assert constraint { Gap(p) == 0.0 }'],
  ];
  it.each(throughCalls)('counts what an assertion reads through a %s', async (_name, definitions, assertion) => {
    const model = (hot: string) => `${definitions} part p { attribute hot : Real = ${hot}; attribute t : Real default 20.0; ${assertion} }`;
    expect(await verdict(model('150.0'), 'p.t')).not.toBe('true');
    if (!_name.includes('argument')) expect(await verdict(model('20.0'), 'p.t')).toBe('true');
  });

  it('treats a call that cannot be followed as reading the value, and ends on recursion', async () => {
    const model = (definitions: string) => `${definitions} part p { attribute t : Real default 20.0; assert constraint { F() == 0.0 } }`;
    expect(await verdict(model('calc def F { return : Real; }'), 'p.t')).toBe('undetermined');
    expect(await verdict(model('calc def F { return : Real = F() + p.t; }'), 'p.t')).toBe('undetermined');
    expect(await verdict(model('calc def F { return : Real = 1.0; }'), 'p.t')).toBe('true');
  });

  it('does not use a value computed by a call from a feature behaviour writes', async () => {
    const model = (write: string) => `calc def Twice { return : Real = p.hot * 2.0; } part p { attribute hot : Real := 10.0; attribute t : Real = Twice(); ${write} }`;
    expect(await verdict(model('action a { assign hot := 500.0; }'), 'p.t')).toBe('undetermined');
    expect(await verdict(model(''), 'p.t')).toBe('true');
  });

  it('follows a binding through a structure that contains itself', async () => {
    const model = (value: string) => `part def A { part b : B; attribute hot : Real = ${value}; part motor : Motor; bind motor.temp = hot; }
     part def B { part a : A; } part p1 : A; part s : B;`;
    expect(await verdict(model('150.0'), 's.a.motor.temp')).toBe('false');
    expect(await verdict(model('50.0'), 's.a.motor.temp')).toBe('true');
  });

  it('keeps a value in one occurrence out of its siblings', async () => {
    const model = `part s { attribute hot : Real = 150.0; part motor : Motor; part spare : Motor; bind spare.temp = hot; }`;
    expect(await verdict(model, 's.motor.temp')).toBe('true');
    expect(await verdict(model, 's.spare.temp')).toBe('false');
  });
});

// A missing or unfollowed thing must never be replaced by a default that then passes.
describe('no fallback to a default', () => {
  const motor = 'part def Motor { attribute temp : Real default 20.0; }';
  const judged = async (body: string, results?: unknown) => {
    const text = `package M { private import ScalarValues::*;\n${body}\n}`;
    const reply = await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text }], results });
    return reply.body.rows.find((row: { name: string }) => row.name === 'r').verdict as string;
  };
  const req = (type: string, constraint: string, satisfy = '') =>
    `requirement r { doc /* It shall. */ subject m : ${type}; require constraint { ${constraint} } } ${satisfy}
     verification def T { objective { verify r; } }`;

  it.each<[string, (hot: string) => string]>([
    ['a ref part that states values', v => `${motor} ref part d : Motor { attribute :>> temp = ${v}; } ${req('Motor', 'm.temp <= 100.0')}`],
    ['a subject typed by an attribute definition', v => `attribute def Budget { attribute w : Real default 20.0; } attribute b : Budget { attribute :>> w = ${v}; } ${req('Budget', 'm.w <= 100.0')}`],
    ['a subject subsetting a many-valued part', v => `${motor} part def Car { part wheels : Motor [2]; } part car : Car { part :>> wheels { attribute :>> temp = ${v}; } }
      requirement r { doc /* It shall. */ subject m :> car.wheels; require constraint { m.temp <= 100.0 } } verification def T { objective { verify r; } }`],
    ['a satisfier subsetting a many-valued part', v => `${motor} part def Car { part wheels : Motor [2]; } part car : Car { part :>> wheels { attribute :>> temp = ${v}; } }
      part q :> car.wheels; ${req('Motor', 'm.temp <= 100.0', 'satisfy r by q;')}`],
    ['a calculation of a used definition called from outside', v => `part def D { attribute hot : Real default 20.0; calc def f { return : Real = hot; } calc g : f; } part d : D { attribute :>> hot = ${v}; }
      requirement r { doc /* It shall. */ require constraint { D::g() <= 100.0 } } verification def T { objective { verify r; } }`],
  ])('%s', async (_name, model) => {
    expect(await judged(model('150.0'))).not.toBe('true');
  });

  it('a satisfier that has no occurrence proves nothing', async () => {
    expect(await judged(`${motor} part none : Motor [0]; ${req('Motor', 'm.temp <= 100.0', 'satisfy r by none;')}`)).toBe('undetermined');
  });

  it('a measured value under a name the model does not have is not silently dropped', async () => {
    const model = `${motor} part d : Motor; ${req('Motor', 'm.temp <= 100.0', 'satisfy r by d;')}`;
    const text = `package M { private import ScalarValues::*;\n${model}\n}`;
    const analyzed = (await k.call('POST', '/adia/v1/analyze', { files: [{ path: 'm.sysml', text }] })).body;
    const id = analyzed.elements.find((e: { qualifiedName: string }) => e.qualifiedName === 'M::T').id;
    expect(await judged(model, { [id]: { overrides: { 'd.tmep': 150 } } })).toBe('undetermined');
    expect(await judged(model, { [id]: { overrides: { 'd.temp': 150 } } })).not.toBe('true');
  });
});

describe('variants, mixed claims, collections and messages', () => {
  const run = async (body: string) => {
    const text = `package M { private import ScalarValues::*; private import NumericalFunctions::*;\n${body}\n}`;
    const analyzed = (await k.call('POST', '/adia/v1/analyze', { files: [{ path: 'm.sysml', text }] })).body;
    const errors = analyzed.diagnostics.filter((d: { severity: string }) => d.severity === 'error').map((d: { message: string }) => d.message);
    const reply = (await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text }] })).body;
    const row = reply.rows.find((r: { name: string }) => r.name === 'r');
    const cell = row.cells[0];
    return { errors, verdict: row.verdict as string, message: [cell.message, ...cell.constraints.map((c: { message: string }) => c.message)].join(' | ') };
  };
  const V = 'verification def T { objective { verify r; } }';
  const req = (type: string, constraint: string, rest = '') => `requirement r { doc /* It shall. */ subject m : ${type}; require constraint { ${constraint} } } ${rest}`;

  it.each(['90.0', '150.0'])('selects the variant a redefinition names (%s)', async (heat) => {
    const model = `part def Engine { attribute temp : Real default 20.0; }
      part def Car { variation part engine : Engine { variant part four { :>> temp = 20.0; } variant part six { :>> temp = ${heat}; } } }
      part car : Car { part redefines engine = engine::six; }
      ${req('Engine', 'm.temp <= 100.0', 'satisfy r by car.engine;')} ${V}`;
    const result = await run(model);
    expect(result.errors).toEqual([]);
    expect(result.verdict, result.message).toBe(heat === '90.0' ? 'true' : 'false');
  });

  it('does not let a claim of the wrong type pass along with a right one', async () => {
    const result = await run(`part def Car { attribute temp : Real = 20.0; } part def Bike; part car : Car; part bike : Bike;
      ${req('Car', 'm.temp <= 100.0', 'satisfy r by car; satisfy r by bike;')} ${V}`);
    expect(result.verdict).toBe('undetermined');
    expect(result.message).toContain("'bike' named by 'satisfy' is not a 'Car'");
  });

  it.each(['50.0', '150.0'])('judges the part that subsets the family its subject names (%s)', async (heat) => {
    const result = await run(`part def Motor { attribute temp : Real default 20.0; } abstract part family : Motor [*];
      part a :> family { attribute :>> temp = ${heat}; }
      requirement r { doc /* It shall. */ subject v :> family; require constraint { v.temp <= 100.0 } } satisfy r by a; ${V}`);
    expect(result.verdict, result.message).toBe(heat === '50.0' ? 'true' : 'false');
  });

  it.each(['50.0', '150.0'])('judges every member of a case subject that is several parts (%s)', async (heat) => {
    const result = await run(`part def Wheel { attribute temp : Real default 20.0; }
      part def Car { part wheels : Wheel [3] { attribute :>> temp = ${heat}; } } part car : Car;
      ${req('Wheel', 'm.temp <= 100.0')} verification def T { subject t = car.wheels; objective { verify r; } }`);
    expect(result.verdict, result.message).toBe(heat === '50.0' ? 'true' : 'false');
  });

  it('says what to do about a feature with several values, a group claim and a recursion', async () => {
    const many = await run(`part def Cell { attribute v : Real = 1.0; } part cell : Cell [12];
      requirement r { doc /* It shall. */ attribute y : Real = 12.0 * cell.v; require constraint { y <= 100.0 } } ${V}`);
    expect(many.message).toContain("'cell.v' has 12 values");
    const group = await run(`part def Motor { attribute temp : Real default 20.0; } part good : Motor; part hot : Motor { attribute :>> temp = 150.0; }
      requirement g { requirement r { doc /* It shall. */ subject m : Motor; require constraint { m.temp <= 100.0 } } }
      satisfy g by good; verification def T { objective { verify g.r; } }`);
    expect(group.message).toMatch(/claims the group 'g'/);
    const loop = await run(`calc def Forever { return : Real = Forever(); } requirement r { doc /* It shall. */ require constraint { Forever() <= 1.0 } } ${V}`);
    expect(loop.message).toContain("in 'Forever'");
  });
});

describe('a part given a whole part, read by other routes', () => {
  const model = (extra: string, heat = '500.0') => `part def Eng { attribute m : Real default 100.0; } part g : Eng { attribute :>> m = ${heat}; }
    part def Fam { part engine : Eng; } part v : Fam { part redefines engine = g; } ${extra}`;
  const judged = async (body: string) => {
    const text = `package M { private import ScalarValues::*;\n${body}\n verification def T { objective { verify r; } } }`;
    const reply = (await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text }] })).body;
    return reply.rows.find((r: { name: string }) => r.name === 'r').verdict as string;
  };
  const req = (constraint: string, extra = '') => `requirement r { doc /* It shall. */ ${extra} require constraint { ${constraint} } }`;

  it.each([
    ['a binding to the part\'s feature', `part s { attribute h : Real; bind h = v.engine.m; } ${req('s.h <= 200.0')}`],
    ['a qualified name', req('v::engine::m <= 200.0')],
    ['a satisfier that is the part', `requirement r { doc /* It shall. */ subject e : Eng; require constraint { e.m <= 200.0 } } satisfy r by v.engine;`],
    ['a calculation parameter', `calc def Heat { in e : Eng; return : Real = e.m; } ${req('Heat(v.engine) <= 200.0')}`],
  ])('keeps the value through %s', async (_route, extra) => {
    expect(await judged(model(extra))).toBe('false');
    expect(await judged(model(extra, '50.0'))).toBe('true');
  });

  it.each(['20.0', '150.0'])('decides a variant of an attribute (%s)', async (length) => {
    const body = `part def Fam { variation attribute len : Real { variant attribute short = ${length}; variant attribute long = 500.0; } }
      part v : Fam { attribute :>> len = len::short; } ${req('v.len <= 100.0')}`;
    expect(await judged(body)).toBe(length === '20.0' ? 'true' : 'false');
  });

  it.each(['20.0', '150.0'])('decides a choice made inside a chosen variant (%s)', async (heat) => {
    const body = `part def Turbo { attribute t : Real default 20.0; }
      part def Eng { variation part turbo : Turbo { variant part small : Turbo { attribute :>> t = ${heat}; } variant part big : Turbo { attribute :>> t = 500.0; } } }
      part def Car { variation part engine : Eng { variant part sport : Eng { part :>> turbo = turbo::small; } variant part base : Eng; } }
      part v : Car { part redefines engine = engine::sport; } ${req('v.engine.turbo.t <= 100.0')}`;
    expect(await judged(body)).toBe(heat === '20.0' ? 'true' : 'false');
  });
});
