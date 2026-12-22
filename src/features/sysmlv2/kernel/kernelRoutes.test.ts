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
