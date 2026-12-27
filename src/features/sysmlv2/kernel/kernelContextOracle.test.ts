// Random nested structures judged through every form of satisfier and subject, compared with an oracle that does not use
// kernel code. CONTEXT_MODELS=2000 runs a longer sample.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

/** Deterministic generator (mulberry32), so a failure can be repeated from its seed. */
const rng = (seed: number) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
type V = 'true' | 'false' | 'undetermined';
type Value = { kind: '=' | 'default'; n: number } | null;
/** The three features that can be equated: the motor's temperature, the drive's `hot` and the car's `h`. */
type Node = 'temp' | 'hot' | 'h';
type Link = { a: Node; b: Node; text: 'bind' | 'assert' };
type Limit = { node: Node; op: '<=' | '>='; n: number };
/** What one occurrence of the drive states. */
type Use = { values: Record<Node, Value>; links: Link[]; limits: Limit[]; written: Node | null };

const FORMS = ['satisfyPath', 'subjectValue', 'subsets', 'references', 'partSubsets', 'satisfyInside', 'expression',
  'caseSubject', 'byDefinitionMember', 'satisfyInDefinition', 'noSatisfier', 'wrongType', 'unclaimedCase', 'specialized',
  'inPlace', 'fixedAndSatisfied'] as const;
/** Nothing claims to satisfy the requirement: every use of the motor has to meet it, and a failing one proves nothing. */
const UNCLAIMED: readonly string[] = ['noSatisfier', 'wrongType', 'unclaimedCase'];

const judge = (use: Use): V => {
  const group = new Set<Node>(['temp']);
  for (let grown = true; grown;) {
    grown = false;
    for (const l of use.links) if (group.has(l.a) !== group.has(l.b)) { group.add(l.a).add(l.b); grown = true; }
  }
  if (use.written && group.has(use.written)) return 'undetermined';
  const stated = [...group].map((n) => use.values[n]).filter((v): v is NonNullable<Value> => v !== null);
  const fixed = stated.filter((v) => v.kind === '=');
  const chosen = fixed.length ? fixed : stated;
  if (!chosen.length || chosen.some((v) => v.n !== chosen[0].n)) return 'undetermined';
  const value = chosen[0].n;
  if (value > 100) return 'false';
  const broken = use.limits.some((l) => group.has(l.node) && !(l.op === '<=' ? value <= l.n : value >= l.n));
  return broken ? 'undetermined' : 'true';
};

const generate = (seed: number) => {
  const r = rng(seed);
  const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
  const chance = (p: number) => r() < p;
  const value = (p: number): Value => (chance(p) ? { kind: chance(0.6) ? '=' : 'default', n: pick([20, 50, 90, 150, 200]) } : null);
  const stated = (v: NonNullable<Value>) => `${v.kind === '=' ? '=' : 'default'} ${v.n}.0`;
  const form = pick(FORMS);
  const unclaimed = UNCLAIMED.includes(form);
  const everyUse = unclaimed || form === 'byDefinitionMember' || form === 'satisfyInDefinition';
  const two = chance(everyUse ? 0.7 : 0.3);
  const carIsDefined = chance(0.25);

  const motorTemp = value(0.7);
  const driveMotor = value(0.2);
  const driveHot = value(0.6);
  // A redefinition overrides only a default; a fixed value cannot be given again.
  const open = (v: Value) => v === null || v.kind === 'default';
  const innerMotor: Value = open(motorTemp) ? driveMotor : null;
  const temp = innerMotor ?? motorTemp;
  const driveLinks: Link[] = [];
  if (chance(0.45)) driveLinks.push({ a: 'temp', b: 'hot', text: chance(0.7) ? 'bind' : 'assert' });
  const driveLimits: Limit[] = chance(0.2) ? [{ node: pick(['temp', 'hot'] as const), op: pick(['<=', '>='] as const), n: pick([10, 60, 120, 300]) }] : [];

  const outer = (second: boolean): Use => {
    const hot = open(driveHot) && chance(0.45) ? value(1) : null;
    const motor = !second && open(temp) && chance(0.25) ? value(1) : null;
    const h = second ? null : value(0.6);
    const links: Link[] = [];
    if (h && chance(0.6)) links.push({ a: 'temp', b: 'h', text: chance(0.6) ? 'bind' : 'assert' });
    else if (h && chance(0.3)) links.push({ a: 'hot', b: 'h', text: chance(0.6) ? 'bind' : 'assert' });
    const limits: Limit[] = !second && chance(0.25)
      ? [{ node: h ? pick(['temp', 'hot', 'h'] as const) : pick(['temp', 'hot'] as const), op: pick(['<=', '>='] as const), n: pick([10, 60, 120, 300]) }] : [];
    return { values: { temp: motor ?? temp, hot: hot ?? driveHot, h }, links, limits, written: null };
  };
  const first = outer(false);
  const second = two ? outer(true) : null;
  // An assignment is taken to write the feature in every occurrence, so it is only generated with one.
  const written = !two && chance(0.12) ? pick(['temp', 'hot'] as const) : null;

  const nodes = { temp: 'drive.motor.temp', hot: 'drive.hot', h: 'h' };
  const inner = { temp: 'motor.temp', hot: 'hot', h: 'h' };
  const link = (l: Link, at: Record<Node, string>) => (l.text === 'bind' ? `bind ${at[l.a]} = ${at[l.b]};` : `assert constraint { ${at[l.a]} == ${at[l.b]} }`);
  const limit = (l: Limit, at: Record<Node, string>) => `assert constraint { ${at[l.node]} ${l.op} ${l.n}.0 }`;
  const redefined = (hot: Value, motor: Value) => `${hot ? `attribute :>> hot ${stated(hot)};` : ''} ${motor ? `part :>> motor { attribute :>> temp ${stated(motor)}; }` : ''}`;
  const members = (use: Use) => {
    const hot = use.values.hot === driveHot ? null : use.values.hot;
    const motor = use.values.temp === temp ? null : use.values.temp;
    return `attribute h : Real ${use.values.h ? stated(use.values.h) : ''}; part drive : Drive { ${redefined(hot, motor)} }
  ${use.links.map((l) => link(l, nodes)).join(' ')} ${use.limits.map((l) => limit(l, nodes)).join(' ')}`;
  };
  const write = written ? `action act { assign ${nodes[written]} := 5.0; }` : '';
  const inside = form === 'satisfyInside' ? 'satisfy r by drive.motor;' : '';
  const car = carIsDefined
    ? `part def Car { ${members(first)} ${write} ${inside} } part car : Car;`
    : `part car { ${members(first)} ${write} ${inside} }`;
  const other = second ? `part other { ${members(second)} }` : '';

  const path = 'car.drive.motor';
  // The subject is fixed to the motor in one of five ways, and 'satisfy' names it, an alias of it, or another part.
  const fixedBy = pick(['value', 'subsets', 'references', 'caseValue', 'default'] as const);
  const claimed = pick(['same', 'alias', 'other'] as const);
  const spareHeat = pick([20, 150]);
  const subject = { subjectValue: `subject z : Motor = ${path};`, subsets: `subject z :> ${path};`, references: `subject z ::> ${path};` }[form as string]
    ?? (form === 'fixedAndSatisfied' ? {
      value: `subject z : Motor = ${path};`, subsets: `subject z :> ${path};`, references: `subject z ::> ${path};`,
      caseValue: 'subject z : Motor;', default: 'subject z : Motor default spare;',
    }[fixedBy] : 'subject z : Motor;');
  const spare = `part spare : Motor { attribute :>> temp = ${spareHeat}.0; }`;
  const statement = {
    satisfyPath: `satisfy r by ${path};`, partSubsets: `part q :> ${path}; satisfy r by q;`,
    byDefinitionMember: 'satisfy r by Drive::motor;',
    wrongType: 'part def Other; part o : Other; satisfy r by o;',
    specialized: `satisfy requirement x :> r by ${path};`,
    inPlace: `satisfy requirement <'R-7'> hotSpot : D by ${path};`,
  }[form as string] ?? (form === 'fixedAndSatisfied' ? `${spare} ${
    { same: `satisfy r by ${path};`, alias: `part q :> ${path}; satisfy r by q;`, other: 'satisfy r by spare;' }[claimed]}` : '');
  const caseText = form === 'fixedAndSatisfied' && fixedBy === 'caseValue'
    ? `verification def T { subject s : Motor = ${path}; objective { verify r; } }` : form === 'expression' ? `verification def T { objective { verify r2 { :>> y = ${path}.temp; } } }`
    : form === 'caseSubject' ? `verification def T { subject s : Motor = ${path}; objective { verify r; } }`
      : form === 'unclaimedCase' ? 'verification def T { subject t : Motor; objective { verify r; } }'
      : `verification def T { objective { verify ${form === 'inPlace' ? 'hotSpot' : 'r'}; } }`;
  const requirement = form === 'expression'
    ? 'requirement r2 { doc /* It shall. */ attribute y : Real; require constraint { y <= 100.0 } }'
    : `requirement ${form === 'inPlace' ? 'def D' : 'r'} { doc /* It shall. */ ${subject} require constraint { z.temp <= 100.0 } }`;
  const text = `package M { private import ScalarValues::*;
 part def Motor { attribute temp : Real ${motorTemp ? stated(motorTemp) : ''}; }
 part def Drive { attribute hot : Real ${driveHot ? stated(driveHot) : ''}; part motor : Motor ${innerMotor ? `{ attribute :>> temp ${stated(innerMotor)}; }` : ';'}
  ${driveLinks.map((l) => link(l, inner)).join(' ')} ${driveLimits.map((l) => limit(l, inner)).join(' ')} ${form === 'satisfyInDefinition' ? 'satisfy r by motor;' : ''} }
 ${car}
 ${other}
 ${requirement}
 ${statement}
 ${caseText}
}`;
  const complete = (use: Use): Use => ({ ...use, links: [...driveLinks, ...use.links], limits: [...driveLimits, ...use.limits], written });
  const uses = [complete(first), ...(everyUse && second ? [complete(second)] : [])];
  const verdicts = uses.map(judge);
  const combined: V = verdicts.includes('false') ? 'false' : verdicts.includes('undetermined') ? 'undetermined' : 'true';
  let expected: V = unclaimed && combined !== 'true' ? 'undetermined' : combined;
  if (form === 'fixedAndSatisfied') {
    // A default gives way to the satisfier; a fixed subject must be the satisfier itself.
    if (fixedBy === 'default') expected = claimed === 'other' ? (spareHeat > 100 ? 'false' : 'true') : combined;
    // Fixed by the case, the tested part's violation still shows.
    else if (claimed === 'other') expected = fixedBy === 'caseValue' && combined === 'false' ? 'false' : 'undetermined';
  }
  const name = { expression: 'r2', inPlace: 'hotSpot' }[form as string] ?? 'r';
  return { text, expected, form, name };
};

const MODELS = Number(process.env.CONTEXT_MODELS ?? 150);

it(`agrees with an independent oracle on ${MODELS} random nested models`, async () => {
  const wrong: string[] = [];
  const needless: string[] = [];
  const seen: Record<string, number> = {};
  for (let seed = 1; seed <= MODELS; seed++) {
    const { text, expected, form, name } = generate(seed);
    const reply = (await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text }] })).body;
    const cell = reply.rows.find((row: { name: string }) => row.name === name);
    const got: V = cell.verdict;
    seen[expected] = (seen[expected] ?? 0) + 1;
    seen[form] = (seen[form] ?? 0) + 1;
    if (got === expected) continue;
    const report = `seed ${seed} (${form}): kernel ${got} [${cell.cells[0]?.message}], oracle ${expected}\n${text}`;
    (got === 'undetermined' ? needless : wrong).push(report);
  }
  console.log(`${MODELS} models: ${wrong.length} wrong, ${needless.length} needlessly undetermined`, JSON.stringify(seen));
  expect(wrong.slice(0, 2)).toEqual([]);
  expect(needless.length, needless.slice(0, 2).join('\n\n')).toBeLessThan(MODELS / 100);
  for (const v of ['true', 'false', 'undetermined']) expect(seen[v] ?? 0, v).toBeGreaterThan(MODELS / 12);
  for (const f of FORMS) expect(seen[f] ?? 0, f).toBeGreaterThan(0);
}, 900_000);

// A part given a whole part (or a variant) as its value, with things stated about it at random levels of the redefinition
// chain. Judged directly and through a satisfied requirement's subject, which must agree.
const generateWhole = (seed: number) => {
  const r = rng(seed);
  const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
  const chance = (p: number) => r() < p;
  const variant = chance(0.4);
  const levels = 1 + Math.floor(r() * 4); // Fam, then F2.., the last being the usage v
  const valueAt = variant ? 1 + Math.floor(r() * levels) : Math.floor(r() * (levels + 1));
  // What the chosen element says of itself.
  const type = !variant && chance(0.15) ? 'Heavy' : 'Eng';
  const ownM = type === 'Eng' && chance(0.4) ? pick([100, 150, 300]) : null;
  const ownN = chance(0.3) ? pick([10, 40, 90]) : null;
  const m = type === 'Heavy' ? 500 : ownM ?? 100;
  const n = ownN ?? 10;
  const body = (dm: string | null, dn: string | null) => (dm || dn ? `{ ${dm ? `attribute :>> m ${dm};` : ''} ${dn ? `part :>> block { attribute :>> n ${dn}; }` : ''} }` : ';');

  let conflict = false;
  let open = false; // something is stated that the kernel may leave undetermined
  const level = (index: number) => {
    // A variation's own body belongs to its variants.
    if (variant && index === 0) return { member: '', extra: '' };
    let added = '';
    if (chance(0.12)) {
      added = pick(['Heavy', 'Light']);
      conflict ||= m !== (added === 'Heavy' ? 500 : 100);
    }
    const state = (actual: number, values: number[]) => {
      if (!chance(0.2)) return null;
      const value = chance(0.6) ? actual : pick(values);
      if (chance(0.25)) { open = true; return `default ${value}.0`; }
      conflict ||= value !== actual;
      return `= ${value}.0`;
    };
    const dm = state(m, [100, 150, 500]);
    const dn = state(n, [10, 40, 90]);
    let extra = '';
    if (index < levels && chance(0.08)) {
      const [path, actual] = chance(0.7) ? ['engine.m', m] as const : ['engine.block.n', n] as const;
      const value = chance(0.5) ? actual : pick([5, 100, 500]);
      open = true;
      if (chance(0.5)) {
        extra = `attribute h${index} : Real = ${value}.0; bind ${path} = h${index};`;
        conflict ||= value !== actual;
      } else {
        const op = pick(['<=', '>='] as const);
        extra = `assert constraint { ${path} ${op} ${value}.0 }`;
        conflict ||= !(op === '<=' ? actual <= value : actual >= value);
      }
    }
    const chosen = index === valueAt ? ` = ${variant ? 'engine::four' : 'g'}` : '';
    const declared = index === 0 ? `part engine : Eng` : `part :>> engine`;
    const changes = index === 0 || added !== '' || chosen !== '' || dm !== null || dn !== null || chance(0.3);
    return { member: changes ? `${declared}${added ? ` : ${added}` : ''}${chosen} ${body(dm, dn)}` : '', extra };
  };

  const stated = Array.from({ length: levels + 1 }, (_, i) => level(i));
  const family = variant
    ? `part def Fam { variation part engine : Eng { variant part four : Eng ${body(ownM === null ? null : `= ${ownM}.0`, ownN === null ? null : `= ${ownN}.0`)} variant part six : Eng ${body('= 300.0', null)} } }`
    : `part def Fam { ${stated[0].member} ${stated[0].extra} }`;
  const defs = stated.slice(1, levels).map((s, i) => `part def F${i + 2} :> ${i === 0 ? 'Fam' : `F${i + 1}`} { ${s.member} ${s.extra} }`).join('\n ');
  const last = stated[levels];
  const usage = `part v : ${levels === 1 ? 'Fam' : `F${levels}`} { ${last.member} ${last.extra} }`;
  // Level 0 of a variant family holds no value, and the usage may be the only level.
  const hasValue = valueAt <= levels;
  const text = (requirement: string) => `package M { private import ScalarValues::*;
 part def Block { attribute n : Real default 10.0; }
 part def Eng { attribute m : Real default 100.0; part block : Block; }
 part def Heavy :> Eng { attribute :>> m = 500.0; } part def Light :> Eng { attribute :>> m = 100.0; }
 ${variant ? '' : `part g : ${type} ${body(ownM === null ? null : `= ${ownM}.0`, ownN === null ? null : `= ${ownN}.0`)}`}
 ${family}
 ${defs}
 ${usage}
 ${requirement}
 verification def T { objective { verify r; } }
}`;
  const direct = text('requirement r { doc /* It shall. */ require constraint { v.engine.m <= 200.0 and v.engine.block.n <= 50.0 } }');
  const subject = text('requirement r { doc /* It shall. */ subject s : Fam; require constraint { s.engine.m <= 200.0 and s.engine.block.n <= 50.0 } } satisfy r by v;');
  const decided: V = m <= 200 && n <= 50 ? 'true' : 'false';
  return { direct, subject, decided, conflict, open, hasValue };
};

const WHOLE = Number(process.env.CONTEXT_MODELS ?? 120);

it(`never decides against anything stated about a part that is given a value, on ${WHOLE} random models`, async () => {
  const wrong: string[] = [];
  const needless: string[] = [];
  const seen: Record<string, number> = {};
  const run = async (text: string) => (await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text }] })).body.rows[0].verdict as V;
  for (let seed = 1; seed <= WHOLE; seed++) {
    const model = generateWhole(seed);
    if (!model.hasValue) continue;
    const direct = await run(model.direct);
    const subject = await run(model.subject);
    const expected: V = model.conflict ? 'undetermined' : model.decided;
    seen[expected] = (seen[expected] ?? 0) + 1;
    for (const [route, got, text] of [['direct', direct, model.direct], ['subject', subject, model.subject]] as const) {
      if (got === expected) continue;
      const report = `seed ${seed} (${route}): kernel ${got}, oracle ${expected}\n${text}`;
      if (got !== 'undetermined') wrong.push(report);
      else if (!model.open) needless.push(report);
    }
    if (direct !== subject) wrong.push(`seed ${seed}: direct ${direct}, subject ${subject}\n${model.direct}`);
  }
  console.log(`${WHOLE} whole-part models: ${wrong.length} wrong, ${needless.length} needlessly undetermined`, JSON.stringify(seen));
  expect(wrong.slice(0, 2)).toEqual([]);
  expect(needless.length, needless.slice(0, 2).join('\n\n')).toBeLessThan(WHOLE / 100);
  for (const v of ['true', 'false', 'undetermined']) expect(seen[v] ?? 0, v).toBeGreaterThan(WHOLE / 15);
}, 900_000);
