// One question, many ways to ask it. Random part hierarchies (several definition levels, several type branches, restated
// and added types, a whole part or a variant as the value, assertions, bindings, writes) judged through every route and
// compared with an oracle that does not use kernel code. ROUTE_MODELS=3000 runs a longer sample.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

/** Deterministic generator (mulberry32), so a failure can be repeated from its seed. */
const rng = (seed: number) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
type V = 'true' | 'false' | 'undetermined';
type Value = { fixed: boolean; n: number } | null;

const DOC = 'doc /* It shall. */';
const limit = (x: string) => `${x} <= 100.0`;
const onPath = `require constraint { ${limit('v.engine.temp')} }`;
const bySubject = (type: string, x: string) => `requirement r { ${DOC} subject s : ${type}; require constraint { ${limit(x)} } }`;
const open = `requirement r { ${DOC} attribute y : Real; require constraint { ${limit('y')} } }`;
const verify = 'verification def T { objective { verify r; } }';

/** Every route asks for `v.engine.temp <= 100.0`. */
const ROUTES: Record<string, string> = {
  path: `requirement r { ${DOC} ${onPath} } ${verify}`,
  partSubject: `${bySubject('Engine', 's.temp')} satisfy r by v.engine; ${verify}`,
  vehicleSubject: `${bySubject('Vehicle', 's.engine.temp')} satisfy r by v; ${verify}`,
  requirementDefinition: `requirement def D { ${DOC} subject s : Vehicle; require constraint { ${limit('s.engine.temp')} } } satisfy requirement r : D by v; ${verify}`,
  caseSubject: `${bySubject('Engine', 's.temp')} verification def T { subject s : Engine = v.engine; objective { verify r; } }`,
  verifyBinding: `${open} verification def T { objective { verify r { :>> y = v.engine.temp; } } }`,
  derivedAttribute: `attribute seenBy : Real = v.engine.temp; requirement r { ${DOC} require constraint { ${limit('seenBy')} } } ${verify}`,
  calculationArgument: `calc def Same { in x : Real; return : Real = x; } requirement r { ${DOC} require constraint { ${limit('Same(v.engine.temp)')} } } ${verify}`,
  aliasPart: `part q :> v.engine; ${bySubject('Engine', 's.temp')} satisfy r by q; ${verify}`,
  referencingPart: `part q ::> v.engine; ${bySubject('Engine', 's.temp')} satisfy r by q; ${verify}`,
  constraintDefinition: `constraint def Cool { in x : Real; ${limit('x')} } requirement r { ${DOC} require constraint : Cool { in x = v.engine.temp; } } ${verify}`,
  groupMember: `requirement allOf { ${DOC} requirement r { ${DOC} ${onPath} } } verification def T { objective { verify allOf.r; } }`,
  boundAttribute: `attribute b : Real; bind b = v.engine.temp; requirement r { ${DOC} require constraint { ${limit('b')} } } ${verify}`,
};

/**
 * `expected` is what the model says. When `doubt` is set something contradicts it or cannot be settled, and any verdict but
 * a definite wrong one is accepted: never TRUE, and FALSE only where the stated value itself is over the limit.
 */
type Model = { head: string; expected: V; doubt: boolean; cautious: boolean; kind: string };

const generate = (seed: number): Model => {
  const r = rng(seed);
  const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
  const chance = (p: number) => r() < p;
  const numbers = [20, 90, 150] as const;
  const value = (p: number): Value => (chance(p) ? { fixed: chance(0.35), n: pick(numbers) } : null);
  const stated = (v: NonNullable<Value>) => `${v.fixed ? '=' : 'default'} ${v.n}.0`;
  const temp = (v: Value) => (v ? `attribute :>> temp ${stated(v)};` : '');
  const kind = pick(['typed', 'typed', 'typed', 'whole', 'variant'] as const);

  // Engine; Hot (sets temp) <- Mid <- Late, which names Engine again; Cold sets temp on a branch of its own.
  const engine = value(0.6);
  const redefinable = !engine?.fixed;
  const hot = redefinable ? value(0.8) : null;
  const cold = redefinable ? value(0.8) : null;
  const typeValue: Record<string, { from: string; value: Value }> = {
    Hot: { from: 'Hot', value: hot }, Mid: { from: 'Hot', value: hot }, Late: { from: 'Hot', value: hot },
    Cold: { from: 'Cold', value: cold },
  };

  const whole = value(0.5);
  const four = redefinable ? value(0.5) : null;
  const variant = pick(['four', 'six'] as const);
  const chosen: Value = kind === 'whole' ? (redefinable ? whole : null) ?? engine
    : variant === 'six' && redefinable ? { fixed: true, n: 150 } : (variant === 'four' ? four : null) ?? engine;

  const levels = 1 + Math.floor(r() * 4); // Vehicle, then F2.., the last being the usage v
  const valueAt = kind === 'variant' ? 1 + Math.floor(r() * levels) : Math.floor(r() * (levels + 1));
  const valued = kind !== 'typed' && valueAt <= levels;
  const bySubsetting = kind === 'variant' && chance(0.4);

  // Declarations that set temp. One in a body overrides what it sees; one that comes in later with a type does not.
  let body: Value = null;
  let bodyLevel = -1;
  const bodies: number[] = []; // every body value, overridden ones included
  // What the chosen variant says of temp. Subsetting it puts it into the part, where a body can override its default.
  const chosenVariant: Value = variant === 'six' && redefinable ? { fixed: true, n: 150 } : variant === 'four' ? four : null;
  let independent: NonNullable<Value>[] = []; // values from type branches that no body has overridden
  const branches = new Set<string>();
  let doubt = false;
  const visible = () => (body ? [body, ...independent] : independent.length ? independent : engine ? [engine] : []);

  type Extra = (actual: number | null) => string;
  const binds: number[] = [];
  const extras: { level: number; write: Extra }[] = [];
  const declarations: { type: string; assigns: string; own: Value }[] = [];
  for (let level = 0; level <= levels; level++) {
    // The variation's own body belongs to its variants.
    if (kind === 'variant' && level === 0) { declarations.push({ type: '', assigns: '', own: null }); continue; }
    let type = '';
    if (kind === 'typed' && chance(0.3)) {
      type = pick(['Engine', 'Hot', 'Mid', 'Late', 'Cold', 'Diesel']);
      const given = typeValue[type];
      if (given && !branches.has(given.from)) {
        branches.add(given.from);
        if (given.value) independent = [...independent, given.value];
      }
    }
    let own: Value = null;
    // Overriding a fixed value is invalid, so none is generated.
    const fixedByVariant = bySubsetting && level >= valueAt && chosenVariant?.fixed;
    if (chance(0.2) && visible().every((v) => !v.fixed) && !fixedByVariant && redefinable) {
      own = value(1); body = own; bodyLevel = level; independent = []; bodies.push(own!.n);
    }
    const chooses = valued && level === valueAt;
    const assigns = !chooses ? '' : kind === 'whole' ? ' = g' : bySubsetting ? ` :> Vehicle::engine::${variant}` : ` = engine::${variant}`;
    declarations.push({ type, assigns, own });
    if (chance(0.15)) {
      const form = pick(['assert', 'reads', 'binds'] as const);
      const bound = pick([10, 100, 200]);
      const op = pick(['<=', '>='] as const);
      const given = pick(numbers);
      if (form === 'binds') binds.push(given);
      extras.push({
        level,
        write: (actual) => {
          // Beside a whole value, a bound value is one more statement the kernel need not settle.
          doubt ||= form === 'binds' && valued && !bySubsetting;
          if (form === 'reads') return `attribute out${level} : Real; bind engine.temp = out${level};`;
          if (form === 'assert') {
            doubt ||= actual === null || !(op === '<=' ? actual <= bound : actual >= bound);
            return `assert constraint { engine.temp ${op} ${bound}.0 }`;
          }
          // Where nothing else gives temp, a bound value would; that is left to the reading form.
          if (actual === null) return `attribute in${level} : Real; bind engine.temp = in${level};`;
          // A second value bound to it: the same one says nothing new, another one contradicts it.
          doubt ||= actual !== given;
          return `attribute in${level} : Real = ${given}.0; bind engine.temp = in${level};`;
        },
      });
    }
  }

  // What the model says temp is.
  const said = visible();
  let actual: number | null;
  if (valued) {
    actual = chosen?.n ?? null;
    // Whatever is said beside the value has to agree with it.
    doubt ||= said.some((v) => v !== engine && v.n !== actual);
  } else {
    const unchosen = kind === 'variant';
    doubt ||= unchosen || said.some((v) => v.n !== said[0].n);
    actual = unchosen || !said.length ? null : said[0].n;
  }
  // A body below the level that subsets the variant did not see the variant's value; one from there on overrides it.
  if (bySubsetting && valued && !chosenVariant) {
    // The variant says nothing of its own, so the part reads like any other.
    doubt = said.some((v) => v.n !== said[0].n);
    actual = said.length ? said[0].n : null;
  } else if (bySubsetting && valued && chosenVariant) {
    const overridden = bodyLevel >= valueAt;
    actual = overridden ? body!.n : chosenVariant.n;
    doubt = said.some((v) => v !== engine && v.n !== actual);
  }
  // A bound value is a fixed one, so it also gives way to nothing but another fixed value that differs.
  if ((kind === 'typed' || bySubsetting) && binds.length && said.every((v) => !v.fixed) && !(bySubsetting && chosenVariant?.fixed)) {
    doubt = binds.some((n) => n !== binds[0]);
    actual = binds[0];
  }
  const written = chance(0.06);
  doubt ||= written || actual === null;

  // The kernel may leave these open: a default that a whole value replaces, and values declared independently that
  // differ under a bound value which would override them.
  const cautious = valued && !bySubsetting && bodies.some((n) => n !== actual)
    || binds.length > 0 && said.some((v) => v.n !== said[0].n);
  const add = declarations.map((d, level) => ({
    declaration: d, extra: extras.filter((e) => e.level === level).map((e) => e.write(actual)).join(' '),
  }));
  const member = (level: number) => {
    const { type, assigns, own } = add[level].declaration;
    if (level === 0) return `part engine : ${type || 'Engine'}${assigns} ${own ? `{ ${temp(own)} }` : ';'} ${add[0].extra}`;
    const restated = chance(0.3);
    const changes = type || assigns || own || restated;
    const rest = own ? `{ ${temp(own)} }` : restated && chance(0.5) ? `{ ${DOC} }` : ';';
    return `${changes ? `part :>> engine${type ? ` : ${type}` : ''}${assigns} ${rest}` : ''} ${add[level].extra}`;
  };

  const family = kind === 'variant'
    ? `part def Vehicle { variation part engine : Engine { variant part four : Engine ${four ? `{ ${temp(four)} }` : ';'} variant part six : Engine ${redefinable ? '{ attribute :>> temp = 150.0; }' : ';'} } ${add[0].extra} }`
    : `part def Vehicle { ${member(0)} }`;
  const defs = Array.from({ length: levels - 1 }, (_, i) => `part def F${i + 2} :> ${i === 0 ? 'Vehicle' : `F${i + 1}`} { ${member(i + 1)} }`);
  const head = `part def Engine { attribute temp : Real ${engine ? stated(engine) : ''}; }
 part def Hot :> Engine { ${temp(hot)} } part def Mid :> Hot; part def Late :> Mid, Engine; part def Cold :> Engine { ${temp(cold)} } part def Diesel :> Engine;
 ${kind === 'whole' ? `part g : Engine ${redefinable && whole ? `{ ${temp(whole)} }` : ';'}` : ''}
 ${family}
 ${defs.join('\n ')}
 part v : ${levels === 1 ? 'Vehicle' : `F${levels}`} { ${member(levels)} }
 ${written ? 'action act { assign v.engine.temp := 5.0; }' : ''}`;
  const expected: V = actual === null ? 'undetermined' : actual > 100 ? 'false' : 'true';
  return { head, expected: doubt ? 'undetermined' : expected, doubt, cautious, kind };
};

const MODELS = Number(process.env.ROUTE_MODELS ?? 100);

it(`gives one answer by every route on ${MODELS} random models, and the oracle's`, async () => {
  const wrong: string[] = [];
  const needless: string[] = [];
  const seen: Record<string, number> = {};
  for (let seed = 1; seed <= MODELS; seed++) {
    const model = generate(seed);
    const verdicts = await Promise.all(Object.entries(ROUTES).map(async ([route, question]) => {
      const text = `package M { private import ScalarValues::*;\n ${model.head}\n ${question}\n}`;
      const reply = (await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text }] })).body;
      const row = reply.rows.find((x: { name: string }) => x.name === 'r');
      if (!row) throw new Error(`${route}: ${JSON.stringify(reply).slice(0, 1500)}\n${text}`);
      return { route, text, verdict: row.verdict as V, message: row.cells[0]?.message as string };
    }));
    seen[model.expected] = (seen[model.expected] ?? 0) + 1;
    seen[model.kind] = (seen[model.kind] ?? 0) + 1;
    const report = (x: (typeof verdicts)[number], why: string) => `seed ${seed} (${model.kind}, ${x.route}): kernel ${x.verdict} [${x.message}], ${why}\n${x.text}`;
    const other = verdicts.find((x) => x.verdict !== 'true');
    for (const x of verdicts) {
      if (x.verdict === 'true' && other) wrong.push(report(x, `but ${other.route} gives ${other.verdict} [${other.message}]`));
      else if (x.verdict === model.expected || model.doubt && x.verdict !== 'true') continue;
      else if (model.cautious && x.verdict === 'undetermined') continue;
      else (x.verdict === 'undetermined' ? needless : wrong).push(report(x, `oracle ${model.expected}`));
    }
  }
  console.log(`${MODELS} route models: ${wrong.length} wrong, ${needless.length} needlessly undetermined`, JSON.stringify(seen));
  expect(wrong.slice(0, 2)).toEqual([]);
  expect(needless.slice(0, 2)).toEqual([]);
  for (const v of ['true', 'false', 'undetermined']) expect(seen[v] ?? 0, v).toBeGreaterThan(MODELS / 12);
}, 1_800_000);

// One feature that redefines two: whichever of the three names is asked, bound, written or asserted, it is one feature.
// A sibling part that does not have the redefining feature keeps the two apart.
type Multi = { head: string; expected: V; doubt: boolean; cautious: boolean; sibling: { a: Value; b: Value } | null };

const generateMulti = (seed: number): Multi => {
  const r = rng(seed);
  const pick = <T,>(x: readonly T[]) => x[Math.floor(r() * x.length)];
  const chance = (p: number) => r() < p;
  const value = (p: number): Value => (chance(p) ? { fixed: chance(0.3), n: pick([20, 90, 150] as const) } : null);
  const stated = (v: Value) => (v ? `${v.fixed ? '=' : 'default'} ${v.n}.0` : '');
  const name = () => pick(['a', 'b', 'c'] as const);

  const a = value(0.7);
  const b = chance(0.4) ? a : value(0.7);
  // Overriding a fixed value is invalid, so none is generated.
  const c = a?.fixed || b?.fixed ? null : value(0.4);
  const where = pick(['usage', 'type', 'family'] as const);
  const both = `attribute c : Real :>> a, b ${stated(c)};`;

  const inherited = [a, b].filter((v): v is NonNullable<Value> => v !== null);
  const said = c ? [c] : inherited;
  let actual: number | null = said.length && said.every((v) => v.n === said[0].n) ? said[0].n : null;
  let doubt = said.some((v) => v.n !== said[0].n);
  let cautious = false;
  const extras: string[] = [];
  if (chance(0.3)) {
    const n = pick([20, 90, 150] as const);
    extras.push(`attribute h : Real = ${n}.0; bind engine.${name()} = h;`);
    if (said.every((v) => !v.fixed && (actual !== null || v.n === said[0].n))) {
      if (!doubt) actual = n;
    } else doubt ||= actual !== n;
    cautious = inherited.some((v) => v.n !== inherited[0].n);
  }
  if (chance(0.15)) { extras.push(`attribute shown : Real; bind engine.${name()} = shown;`); }
  const written = chance(0.1);
  if (written) extras.push(`action act { assign v.engine.${name()} := 5.0; }`);
  if (chance(0.15)) {
    const bound = pick([10, 100, 200]);
    const op = pick(['<=', '>='] as const);
    extras.push(`assert constraint { engine.${name()} ${op} ${bound}.0 }`);
    doubt ||= actual === null || !(op === '<=' ? actual <= bound : actual >= bound);
  }
  doubt ||= written || actual === null;

  const head = `part def Engine { attribute a : Real ${stated(a)}; attribute b : Real ${stated(b)}; }
 ${where === 'type' ? `part def Both :> Engine { ${both} }` : ''}
 part def Vehicle { part engine : Engine ${where === 'family' ? `{ ${both} }` : ';'} }
 part v : Vehicle { ${{ usage: `part :>> engine { ${both} }`, type: 'part :>> engine : Both;', family: '' }[where]} ${extras.join(' ')} }
 part w : Vehicle;`;
  const expected: V = actual === null || doubt ? 'undetermined' : actual > 100 ? 'false' : 'true';
  return { head, expected, doubt, cautious, sibling: where === 'family' || written ? null : { a, b } };
};

it(`treats the names of a feature that redefines two as one on ${MODELS} random models`, async () => {
  const wrong: string[] = [];
  const needless: string[] = [];
  const seen: Record<string, number> = {};
  const judge = async (head: string, question: string) => {
    const text = `package M { private import ScalarValues::*;\n ${head}\n ${question}\n}`;
    const reply = (await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text }] })).body;
    const row = reply.rows.find((x: { name: string }) => x.name === 'r');
    if (!row) throw new Error(`${JSON.stringify(reply).slice(0, 1500)}\n${text}`);
    return { text, verdict: row.verdict as V };
  };
  for (let seed = 1; seed <= MODELS; seed++) {
    const model = generateMulti(seed);
    const asked = await Promise.all(['a', 'b', 'c'].flatMap((name) => Object.entries(ROUTES)
      // Engine itself has no `c`, so a subject typed by it cannot name one.
      .filter(([, question]) => name !== 'c' || !/subject s\b/.test(question))
      .map(async ([route, question]) => ({ route: `${name} by ${route}`, ...await judge(model.head, question.replaceAll('temp', name)) }))));
    seen[model.expected] = (seen[model.expected] ?? 0) + 1;
    const other = asked.find((x) => x.verdict !== 'true');
    for (const x of asked) {
      const report = (why: string) => `seed ${seed} (${x.route}): kernel ${x.verdict}, ${why}\n${x.text}`;
      if (x.verdict === 'true' && other) wrong.push(report(`but ${other.route} gives ${other.verdict}`));
      else if (x.verdict === model.expected || model.doubt && x.verdict !== 'true') continue;
      else if (model.cautious && x.verdict === 'undetermined') continue;
      else (x.verdict === 'undetermined' ? needless : wrong).push(report(`oracle ${model.expected}`));
    }
    for (const name of ['a', 'b'] as const) {
      if (!model.sibling) break;
      const own = model.sibling[name];
      const apart: V = !own ? 'undetermined' : own.n > 100 ? 'false' : 'true';
      const got = await judge(model.head, ROUTES.path.replace('v.engine.temp', `w.engine.${name}`));
      if (got.verdict !== apart) (got.verdict === 'undetermined' ? needless : wrong).push(`seed ${seed} (sibling ${name}): kernel ${got.verdict}, oracle ${apart}\n${got.text}`);
    }
  }
  console.log(`${MODELS} multiple redefinition models: ${wrong.length} wrong, ${needless.length} needlessly undetermined`, JSON.stringify(seen));
  expect(wrong.slice(0, 2)).toEqual([]);
  expect(needless.slice(0, 2)).toEqual([]);
  for (const v of ['true', 'false', 'undetermined']) expect(seen[v] ?? 0, v).toBeGreaterThan(MODELS / 12);
}, 1_800_000);

// Diamonds: several parents that each redefine the same part (or a part within it) or retype it, combined in any order by a
// definition or by a usage with several types. What every parent states counts.
type Diamond = { head: string; expected: V; doubt: boolean; nested: boolean; renamed: string | null };

const generateDiamond = (seed: number): Diamond => {
  const r = rng(seed);
  const pick = <T,>(x: readonly T[]) => x[Math.floor(r() * x.length)];
  const chance = (p: number) => r() < p;
  const value = (p: number): Value => (chance(p) ? { fixed: chance(0.2), n: pick([20, 20, 90, 150] as const) } : null);
  const temp = (v: Value) => (v ? `attribute :>> temp ${v.fixed ? '=' : 'default'} ${v.n}.0;` : '');
  const nested = chance(0.3);
  const inBody = (v: Value) => (nested ? `part :>> core { ${temp(v)} }` : temp(v));

  const declared = value(0.7);
  const open = !declared?.fixed;
  const base = open ? value(0.3) : null;
  const root = base ?? declared;
  const types: string[] = [];
  const parts: string[] = [];
  const bodies: NonNullable<Value>[] = [];
  const retyped: NonNullable<Value>[] = [];
  // A parent may rename the part while redefining it; it stays the same part under both names.
  const renames: string[] = [];
  const redefines = (i: number) => {
    if (!chance(0.2)) return 'part :>> engine';
    renames.push(`motor${i}`);
    return `part motor${i} :>> engine`;
  };
  const asserted: { op: '<=' | '>='; bound: number }[] = [];
  const count = 2 + Math.floor(r() * 2);
  for (let i = 1; i <= count; i++) {
    const form = pick(['body', 'body', 'body', 'restates', 'inherits', ...(nested || !open ? [] : ['retypes'])] as const);
    let member = '';
    if (form === 'body') {
      const own = root?.fixed ? null : value(0.8);
      if (own) bodies.push(own);
      member = `${redefines(i)} { ${inBody(own)} }`;
    } else if (form === 'restates') {
      member = `${redefines(i)}${chance(0.5) ? ';' : ' { doc /* It shall. */ }'}`;
    } else if (form === 'retypes') {
      const own = value(0.8);
      if (own) retyped.push(own);
      types.push(`part def Hot${i} :> Engine { ${temp(own)} }`);
      member = `${redefines(i)} : Hot${i};`;
    }
    let extra = '';
    if (chance(0.08)) {
      const check = { op: pick(['<=', '>='] as const), bound: pick([10, 100, 200]) };
      asserted.push(check);
      extra = `assert constraint { engine.${nested ? 'core.' : ''}temp ${check.op} ${check.bound}.0 }`;
    }
    const deeper = chance(0.3);
    parts.push(`part def P${i} :> Vehicle { ${member} ${deeper ? '' : extra} }${deeper ? ` part def Q${i} :> P${i} { ${chance(0.5) ? 'part :>> engine;' : ''} ${extra} }` : ''}`);
    parts.push(deeper ? `Q${i}` : `P${i}`);
  }
  const names = parts.filter((_, i) => i % 2 === 1);
  const definitions = parts.filter((_, i) => i % 2 === 0);
  // The order of the parents is shuffled.
  for (let i = names.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [names[i], names[j]] = [names[j], names[i]]; }

  // What is visible below the diamond: the bodies override the base, a retyped branch brings its own.
  let visible: NonNullable<Value>[] = [...bodies, ...retyped];
  if (!bodies.length && root && (base || !retyped.length)) visible.push(root);
  const last = visible.every((v) => !v.fixed) ? value(0.2) : null;
  if (last) visible = [last];
  const actual = visible.length && visible.every((v) => v.n === visible[0].n) ? visible[0].n : null;
  const written = chance(0.06);
  const doubt = written || actual === null
    || asserted.some(({ op, bound }) => !(op === '<=' ? actual <= bound : actual >= bound));
  const own = last ? `part :>> engine { ${inBody(last)} }` : chance(0.3) ? 'part :>> engine;' : '';
  const write = written ? `action act { assign v.engine.${nested ? 'core.' : ''}temp := 5.0; }` : '';
  const usage = chance(0.4) ? `part v : ${names.join(', ')}${own ? ` { ${own} }` : ';'}`
    : `part def Both :> ${names.join(', ')} { ${own} } part v : Both;`;
  const head = `${nested ? `part def Core { attribute temp : Real ${declared ? `${declared.fixed ? '=' : 'default'} ${declared.n}.0` : ''}; } part def Engine { part core : Core; }`
    : `part def Engine { attribute temp : Real ${declared ? `${declared.fixed ? '=' : 'default'} ${declared.n}.0` : ''}; }`}
 ${types.join(' ')}
 part def Vehicle { part engine : Engine ${base ? `{ ${inBody(base)} }` : ';'} }
 ${definitions.join('\n ')}
 ${usage}
 ${write}`;
  const expected: V = actual === null || doubt ? 'undetermined' : actual > 100 ? 'false' : 'true';
  return { head, expected, doubt, nested, renamed: renames.length ? pick(renames) : null };
};

it(`keeps what every parent states, in any order, on ${MODELS} random diamonds`, async () => {
  const wrong: string[] = [];
  const needless: string[] = [];
  const seen: Record<string, number> = {};
  for (let seed = 1; seed <= MODELS; seed++) {
    const model = generateDiamond(seed);
    // Both names of a renamed part; a subject typed by Vehicle has only the old one.
    const questions = Object.entries(ROUTES).concat(model.renamed ? Object.entries(ROUTES)
      .filter(([, question]) => !question.includes('subject s : Vehicle'))
      .map(([route, question]) => [`${route} as ${model.renamed}`, question.replaceAll('v.engine', `v.${model.renamed}`)]) : []);
    const asked = await Promise.all(questions.map(async ([route, question]) => {
      const through = model.nested ? question.replace(/(v\.\w+)\.temp/g, '$1.core.temp').replaceAll('s.engine.temp', 's.engine.core.temp').replaceAll('s.temp', 's.core.temp') : question;
      const text = `package M { private import ScalarValues::*;\n ${model.head}\n ${through}\n}`;
      const reply = (await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text }] })).body;
      const row = reply.rows.find((x: { name: string }) => x.name === 'r');
      if (!row) throw new Error(`${route}: ${JSON.stringify(reply).slice(0, 1500)}\n${text}`);
      return { route, text, verdict: row.verdict as V, message: row.cells[0]?.constraints[0]?.message as string };
    }));
    seen[model.expected] = (seen[model.expected] ?? 0) + 1;
    if (model.renamed) seen.renamed = (seen.renamed ?? 0) + 1;
    const other = asked.find((x) => x.verdict !== 'true');
    for (const x of asked) {
      const report = (why: string) => `seed ${seed} (${x.route}): kernel ${x.verdict} [${x.message}], ${why}\n${x.text}`;
      if (x.verdict === 'true' && other) wrong.push(report(`but ${other.route} gives ${other.verdict}`));
      else if (x.verdict === model.expected || model.doubt && x.verdict !== 'true') continue;
      else (x.verdict === 'undetermined' ? needless : wrong).push(report(`oracle ${model.expected}`));
    }
  }
  console.log(`${MODELS} diamond models: ${wrong.length} wrong, ${needless.length} needlessly undetermined`, JSON.stringify(seen));
  expect(wrong.slice(0, 2)).toEqual([]);
  expect(needless.slice(0, 2)).toEqual([]);
  for (const v of ['true', 'false', 'undetermined']) expect(seen[v] ?? 0, v).toBeGreaterThan(MODELS / 12);
}, 1_800_000);
