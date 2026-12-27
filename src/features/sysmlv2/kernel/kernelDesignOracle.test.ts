// Random models with linked attributes. The row verdict is compared with a computation that uses no kernel code, and
// with the verdict of the same model with the reported values typed in. DESIGN_MODELS=2000 runs a longer sample.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

/** Deterministic generator (mulberry32), so a failure can be repeated from its seed. */
const rng = (seed: number) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

type V = boolean | null;
type Slot = 'mass' | 'extra' | 'w1' | 'w2';
type Stated = { kind: '=' | 'default'; n: number } | null;
/** What one attribute states where it is used: a link to the design, a value of its own, a sum, or nothing. */
type Source = { link: string | null; own: Stated; sum: boolean; inherited: Stated };
type Atom = { of: Slot | 'sum' | 'double'; op: '<=' | '>='; n: number };
type Expr = Atom | { op: 'and' | 'or' | 'implies'; a: Expr; b: Expr } | { op: 'not'; a: Expr };
type Form = 'satisfy' | 'alias' | 'bound' | 'whole' | 'truck' | 'case';

const and = (a: V, b: V): V => (a === false || b === false ? false : a === null || b === null ? null : true);
const not = (a: V): V => (a === null ? null : !a);
const VALUES = [10, 20, 30, 40];

const generate = (seed: number) => {
  const r = rng(seed);
  const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
  const chance = (p: number) => r() < p;
  const stated = (p: number): Stated => (chance(p) ? { kind: chance(0.7) ? '=' : 'default', n: pick(VALUES) } : null);

  const form = pick(['satisfy', 'alias', 'bound', 'whole', 'truck', 'case'] as const) as Form;
  const sharedWheel = chance(0.2);
  const slots = {} as Record<Slot, Source>;
  const wheelInherited = stated(0.25);
  const bind = chance(0.3) ? pick(['bind', 'assert'] as const) : null;
  for (const slot of ['mass', 'extra', 'w1', 'w2'] as const) {
    const wheel = slot === 'w1' || slot === 'w2';
    const inherited = wheel ? wheelInherited : stated(0.25);
    const linked = chance(0.55);
    const sum = slot === 'mass' && !linked && inherited?.kind !== '=' && chance(0.35);
    // A value given by the general cannot be given again, but the design takes its place.
    const own = !sum && (linked || inherited?.kind !== '=') ? stated(linked ? 0.4 : 0.6) : null;
    slots[slot] = { link: linked ? (wheel && sharedWheel ? 'wheel' : slot) : null, own, sum, inherited };
  }
  if (sharedWheel) {
    const link = chance(0.7) ? 'wheel' : null;
    const own = link || wheelInherited?.kind !== '=' ? stated(0.4) : null;
    for (const slot of ['w1', 'w2'] as const) slots[slot] = { link, own, sum: false, inherited: wheelInherited };
  }

  const atom = (): Atom => ({ of: pick(['mass', 'mass', 'extra', 'w1', 'w2', 'sum', 'double'] as const), op: pick(['<=', '>='] as const), n: pick([15, 25, 45, 65]) });
  const tree = (depth: number): Expr => {
    if (depth === 0 || chance(0.45)) return atom();
    if (chance(0.1)) return { op: 'not', a: tree(depth - 1) };
    return { op: pick(['and', 'or', 'implies'] as const), a: tree(depth - 1), b: tree(depth - 1) };
  };
  const required = [tree(2), ...(chance(0.2) ? [tree(1)] : [])];
  const assumed = chance(0.15) ? tree(1) : null;
  const assertion: Atom | null = chance(0.15) ? { of: pick(['mass', 'extra', 'w1'] as const), op: '<=', n: pick([15, 25, 45]) } : null;

  /* ---- what the design reported ---- */
  const ids = [...new Set(Object.values(slots).map((s) => s.link).filter((l): l is string => !!l))];
  const design: Record<string, number | 'error' | 'missing'> = {};
  for (const id of ids) design[id] = chance(0.1) ? 'error' : chance(0.1) ? 'missing' : pick(VALUES);
  const grams = chance(0.5);

  /* ---- the oracle ---- */
  let read = false;
  const plain = (slot: Slot): { v: number | null; kind: '=' | 'default' } | null => {
    const s = slots[slot];
    if (s.link) {
      read = true;
      const given = design[s.link];
      return { v: typeof given === 'number' ? given : null, kind: '=' };
    }
    if (s.sum) {
      const a = value('w1'); const b = a === null ? null : value('w2');
      return { v: a === null || b === null ? null : a + b, kind: '=' };
    }
    const own = s.own ?? s.inherited;
    return own ? { v: own.n, kind: own.kind } : null;
  };
  const value = (slot: Slot): number | null => {
    if (!bind || (slot !== 'mass' && slot !== 'extra')) return plain(slot)?.v ?? null;
    const found: { v: number; kind: '=' | 'default' }[] = [];
    for (const member of (slot === 'mass' ? ['mass', 'extra'] : ['extra', 'mass']) as Slot[]) {
      const one = plain(member);
      if (!one) continue;
      if (one.v === null) return null;
      found.push({ v: one.v, kind: one.kind });
    }
    const fixed = found.filter((f) => f.kind === '=');
    const chosen = fixed.length ? fixed : found;
    return chosen.length && chosen.every((f) => f.v === chosen[0].v) ? chosen[0].v : null;
  };
  const test = (a: Atom): V => {
    let v: number | null;
    if (a.of === 'sum') { const x = value('w1'); const y = x === null ? null : value('w2'); v = x === null || y === null ? null : x + y; }
    else if (a.of === 'double') { const x = value('mass'); v = x === null ? null : 2 * x; }
    else v = value(a.of);
    return v === null ? null : a.op === '<=' ? v <= a.n : v >= a.n;
  };
  const evaluate = (e: Expr): V => {
    if ('of' in e) return test(e);
    if (e.op === 'not') return not(evaluate(e.a));
    const a = evaluate(e.a);
    if (e.op === 'and') return a === false ? false : and(a, evaluate(e.b));
    if (e.op === 'or') return a === true ? true : not(and(not(a), not(evaluate(e.b))));
    if (a === false) return true;
    const b = evaluate(e.b);
    return b === true ? true : a === null || b === null ? null : false;
  };
  const assume = assumed ? evaluate(assumed) : true;
  const results = required.map(evaluate);
  let verdict: V = assume !== true ? null : results.reduce<V>(and, true);

  // What the model asserts about a value that was read must hold, or nothing is proven.
  const mentioned = new Set<Slot>();
  const mention = (slot: Slot) => {
    if (mentioned.has(slot)) return;
    mentioned.add(slot);
    if (slots[slot].sum) { mention('w1'); mention('w2'); }
    if (bind && (slot === 'mass' || slot === 'extra')) { mention('mass'); mention('extra'); }
  };
  const walk = (e: Expr) => {
    if ('of' in e) { for (const s of e.of === 'sum' ? ['w1', 'w2'] as const : [e.of === 'double' ? 'mass' as const : e.of]) mention(s); return; }
    walk(e.a);
    if (e.op !== 'not') walk(e.b);
  };
  [...required, ...(assumed ? [assumed] : [])].forEach(walk);
  // An assertion that computes a sum reads the wheels too, so it also speaks about them.
  const sums = slots.mass.sum && (mentioned.has('w1') || mentioned.has('w2'));
  const about = (of: Slot) => mentioned.has(of) || (sums && (of === 'mass' || (!!bind && of === 'extra')));
  const asserted = verdict === true;
  if (asserted && assertion && about(assertion.of as Slot) && test(assertion) !== true) verdict = null;
  if (asserted && bind === 'assert' && about('mass') && value('mass') === null) verdict = null;

  /* ---- the text ---- */
  const kg = (n: number) => `${n} [kg]`;
  const says = (s: Stated) => (s ? ` ${s.kind} ${kg(s.n)}` : '');
  const at = (of: Atom['of'], base: string) => {
    const p = { mass: `${base}mass`, extra: `${base}extra`, w1: `${base}w1.mass`, w2: `${base}w2.mass` };
    return of === 'sum' ? `(${p.w1} + ${p.w2})` : of === 'double' ? `Twice(${p.mass})` : p[of];
  };
  const write = (e: Expr, base: string): string => {
    if ('of' in e) return `${at(e.of, base)} ${e.op} ${kg(e.n)}`;
    if (e.op === 'not') return `not (${write(e.a, base)})`;
    return `(${write(e.a, base)}) ${e.op} (${write(e.b, base)})`;
  };
  /** `typed`: the model with the reported values written where the links are. */
  const text = (typed: boolean) => {
    const source = (n: string) => (typed ? '' : `@DesignSource { toolName = "FreeCAD"; uri = "file:///C:/${n}.FCStd"; }`);
    const member = (name: string, s: Source, id: string) => {
      if (s.link) {
        if (typed) return `attribute :>> ${name} = ${kg(design[s.link] as number)};`;
        return `attribute :>> ${name}${says(s.own)} { @DesignValue { name = "${id}"; } }`;
      }
      if (s.sum) return `attribute :>> ${name} = w1.mass + w2.mass;`;
      return s.own ? `attribute :>> ${name}${says(s.own)};` : '';
    };
    // The equivalent model cannot give a fixed value again, so the general one is only a default there.
    const general = (s: Source) => says(typed && s.link && s.inherited ? { kind: 'default', n: s.inherited.n } : s.inherited);
    const onTruck = form === 'truck';
    const wheelDef = sharedWheel
      ? `part def Wheel { ${slots.w1.link ? source('wheel') : ''} attribute mass : MassValue${general(slots.w1)}; }
  part def LinkedWheel :> Wheel { ${slots.w1.link ? source('wheel') : ''} ${member('mass', slots.w1, 'wheel')} }`
      : `part def Wheel { attribute mass : MassValue${general(slots.w1)}; }`;
    const wheel = (n: 'w1' | 'w2') => (sharedWheel ? `part :>> ${n} : LinkedWheel;`
      : `part :>> ${n} { ${slots[n].link ? source(n) : ''} ${member('mass', slots[n], n)} }`);
    const body = `${onTruck ? '' : `${member('mass', slots.mass, 'mass')} ${member('extra', slots.extra, 'extra')}`} ${wheel('w1')} ${wheel('w2')}
    ${bind === 'bind' ? 'bind mass = extra;' : bind === 'assert' ? 'assert constraint { mass == extra }' : ''}
    ${assertion ? `assert constraint { ${at(assertion.of, '')} ${assertion.op} ${kg(assertion.n)} }` : ''}`;
    const car = onTruck
      ? `part def Truck :> Car { ${source('car')} ${member('mass', slots.mass, 'mass')} ${member('extra', slots.extra, 'extra')} }
  part car : Truck { ${body} }`
      : `part car : Car { ${source('car')} ${body} }`;
    const subject = form === 'bound' ? 'subject c : Car = car;' : 'subject c : Car;';
    const claim = form === 'alias' ? 'part q :> car; satisfy r by q;' : form === 'whole' ? 'part s : Car = car; satisfy r by s;'
      : form === 'bound' ? '' : 'satisfy r by car;';
    return `package P {
  private import ScalarValues::*; private import ISQ::*; private import SI::*; ${typed ? '' : 'private import ADIA::*;'}
  calc def Twice { in x : MassValue; return : MassValue = x + x; }
  ${wheelDef}
  part def Car { attribute mass : MassValue${general(slots.mass)}; attribute extra : MassValue${general(slots.extra)}; part w1 : Wheel; part w2 : Wheel; }
  ${car}
  requirement <'R-1'> r { doc /* It shall hold. */ ${subject} ${assumed ? `assume constraint { ${write(assumed, 'c.')} }` : ''} ${required.map((e) => `require constraint { ${write(e, 'c.')} }`).join(' ')} }
  ${claim}
  ${form === 'case' ? 'verification def V { subject c : Car; objective { verify r; } }' : ''}
}
`;
  };
  const exact = Object.values(design).every((v) => typeof v === 'number');
  return { form, verdict, read, design, grams, text, exact };
};

const name = (v: V) => (v === null ? 'undetermined' : String(v));

it('agrees with an independent computation and with the measured values typed in', async () => {
  const count = Number(process.env.DESIGN_MODELS ?? 250);
  const wrong: string[] = [];
  const tally = { judged: 0, true: 0, false: 0, undetermined: 0, typed: 0, cells: 0 };
  for (let seed = 1; seed <= count; seed++) {
    const m = generate(seed);
    const files = [{ path: 'm.sysml', text: m.text(false) }];
    const first = await k.call('POST', '/adia/v1/matrix', { files });
    const design: Record<string, unknown> = {};
    for (const d of first.body.designs) {
      for (const v of d.values) {
        const given = m.design[v.name];
        if (given === 'error') design[v.featureId] = { error: 'the file is locked' };
        else if (typeof given === 'number') design[v.featureId] = m.grams ? { value: given * 1000, unit: 'g' } : { value: given };
      }
    }
    const reply = await k.call('POST', '/adia/v1/matrix', { files, design });
    const row = reply.body.rows.find((x: any) => x.reqId === 'R-1');
    const fail = (why: string) => wrong.push(`seed ${seed} (${m.form}): ${why}; row ${JSON.stringify(row)}; design ${JSON.stringify(m.design)}\n${files[0].text}`);
    const cells = row.cells.map((c: any) => String(c.verdict));
    const own = row.design === null ? null : String(row.design.verdict);
    const all = [...cells, ...(own === null ? [] : [own])];
    const expectedRow = all.includes('false') ? 'false' : all.length && all.every((v: string) => v === 'true') ? 'true' : 'undetermined';
    if (row.verdict !== expectedRow) fail(`the row is not the conjunction, expected ${expectedRow}`);
    if (own !== null) { tally.judged++; tally[own as 'true']++; }
    if (m.read && m.verdict !== null && own !== name(m.verdict)) fail(`expected design ${name(m.verdict)}`);
    if (m.read && m.verdict === null && own !== null && own !== 'undetermined') fail('expected design undetermined');
    if (!m.read && own !== null) fail('expected no design');
    // A case judges the same values, so it may never say otherwise than the computation.
    for (const c of cells) { tally.cells++; if (c !== 'undetermined' && c !== name(m.verdict)) fail(`a cell says ${c}, expected ${name(m.verdict)}`); }
    if (m.exact) {
      const typed = await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text: m.text(true) }] });
      const requirement = typed.body.rows.find((x: any) => x.reqId === 'R-1').requirementId;
      const there = await k.call('POST', '/adia/v1/evaluate', { files: [{ path: 'm.sysml', text: m.text(true) }], targetId: requirement });
      tally.typed++;
      if (own !== null && there.body.verdict !== own) fail(`with the values typed in: ${there.body.verdict} ${there.body.message ?? JSON.stringify(there.body.constraints)}\n${m.text(true)}`);
    }
    if (wrong.length > 4) break;
  }
  console.log(JSON.stringify(tally));
  expect(wrong.length, wrong.join('\n\n')).toBe(0);
}, 1_800_000);
