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
