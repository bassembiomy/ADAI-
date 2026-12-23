// Libraries of the user (docs/sysmlv2/LIBRARIES.md): more cases, and a generated check of the extraction.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demoFiles } from './demoModel';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

type F = { path: string; text: string };
const post = async (route: string, body: any, status = 200) => {
  const reply = await k.call('POST', `/adia/v1/${route}`, body);
  expect(reply.status, JSON.stringify(reply.body)).toBe(status);
  return reply.body;
};
const analyze = (files: F[]) => post('analyze', { files });
const errorsOf = (r: any) => r.diagnostics.filter((d: any) => d.severity === 'error').map((d: any) => `${d.file}: ${d.message}`);
const idOf = (r: any, q: string) => {
  const found = r.elements.find((e: any) => e.qualifiedName === q);
  expect(found, q).toBeTruthy();
  return found.id as string;
};
const one = (text: string): F[] => [{ path: 'model.sysml', text }];
const extract = async (files: F[], name: string, status = 200) =>
  post('library/extract', { files, elementId: idOf(await analyze(files), name) }, status);
const libPath = (name: string) => `@libraries/${name}@1.0.0/${name}.sysml`;

/** Every package that can be taken out, checked: what is not missing anything means the same on its own. */
const checkPackages = async (files: F[], label: string) => {
  const model = await analyze(files);
  const packages = model.elements.filter((e: any) => (e['@type'] === 'Package' || e['@type'] === 'LibraryPackage')
    && e.qualifiedName && !e.file.startsWith('@libraries/'));
  let complete = 0;
  for (const p of packages) {
    const reply = await k.call('POST', '/adia/v1/library/extract', { files, elementId: p.id });
    const where = `${label} ${p.qualifiedName}\n${files[0].text}`;
    if (reply.status !== 200) {
      // A standard library name cannot be taken; nothing else may be refused.
      expect(reply.body.error.code, `${where}\n${JSON.stringify(reply.body)}`).toBe('NAME_CONFLICT');
      continue;
    }
    const lib = reply.body;
    if (lib.missing.length) {
      for (const m of lib.missing) expect(m.qualifiedName.startsWith(`${p.qualifiedName}::`), where).toBe(false);
      continue;
    }
    complete++;
    const used = files.filter((f) => lib.uses.some((u: any) => f.path.startsWith(`@libraries/${u.name}@`)));
    const alone = await analyze([{ path: 'x.sysml', text: lib.text }, ...used]);
    // No error that the model did not have itself.
    const had = errorsOf(model).map((e: string) => e.slice(e.indexOf(': ')));
    expect(errorsOf(alone).filter((e: string) => !had.includes(e.slice(e.indexOf(': ')))), `${where}\n${lib.text}`).toEqual([]);
    const below = (all: any[], file: string, prefix: string) => all
      .filter((e) => e.file === file && e.qualifiedName?.startsWith(`${prefix}::`))
      .map((e) => e.qualifiedName.slice(prefix.length)).sort();
    expect(below(alone.elements, 'x.sysml', p.qualifiedName.split('::').pop()!), `${where}\n${lib.text}`)
      .toEqual(below(model.elements, p.file, p.qualifiedName));
  }
  return { packages: packages.length, complete };
};

describe('extraction keeps what references mean', () => {
  it('rewrites paths, aliases, relative names, redefinitions, expressions, satisfy and metadata', async () => {
    const files = one(`package Root {
	private import ScalarValues::*;
	public import ISQ::*;
	private import SI::*;
	package Units { public import SI::*; }
	private import Units::*;
	package Lib {
		package Deep { part def Wheel { attribute d :> ISQ::length = 600 [mm]; } }
		alias W for Root::Lib::Deep::Wheel;
		metadata def Tag { attribute note : String; }
		part def Car {
			part wheel[4] : Root::Lib::W;
			attribute width = wheel.d + 2 [m];
			@Root::Lib::Tag { note = "a"; }
		}
		part def Sports :> Lib::Car { :>> wheel; attribute :>> width = Root::Lib::Deep::Wheel::d; }
		requirement def <'L-1'> Narrow { subject c : $::Root::Lib::Car; require constraint { c.width < 3 [m] } }
		part car : Sports;
		requirement narrow : Narrow;
		satisfy narrow by Root::Lib::car;
	}
}
`);
    const lib = await extract(files, 'Root::Lib');
    expect(lib.missing).toEqual([]);
    expect(lib.text).not.toContain('Root');
    expect(await checkPackages(files, 'hand')).toMatchObject({ complete: expect.any(Number) });
  });
  it('quotes names and keeps comments, documentation and layout', async () => {
    const files = one(`package 'My Models' {
	package 'Big Things' {
		/* about them */
		doc /*
		 * Big ones.
		 */
		part def 'Heavy Part'; // weighed
		part def 'part' :> 'My Models'::'Big Things'::'Heavy Part';
	}
}
`);
    const lib = await extract(files, "'My Models'::'Big Things'");
    expect(lib.name).toBe('Big Things');
    expect(lib.missing).toEqual([]);
    expect(lib.text).toContain("library package 'Big Things' {");
    expect(lib.text).toContain('\n\t// weighed'.slice(2));
    expect(lib.text).toContain("part def 'part' :> 'Heavy Part';");
    expect(lib.text).toContain('\n\tdoc /*\n\t * Big ones.');
  });
  it('reports every element it cannot take, and where it is used', async () => {
    const files = one(`package R {
	package O { part def A; attribute x = 1; }
	private import O::*;
	package P { part a : A; attribute y = x + 1; }
	package Q { private import R::O::*; part def B; }
}
`);
    const p = await extract(files, 'R::P');
    expect(p.missing.map((m: any) => m.qualifiedName).sort()).toEqual(['R::O::A', 'R::O::x']);
    const q = await extract(files, 'R::Q');
    expect(q.missing.map((m: any) => m.qualifiedName)).toEqual(['R::O']);
  });
  it('refuses library packages of the project, unnamed things and standard names', async () => {
    const files = [...one('package M { package SI { part def A; } part def B; }\n'), { path: libPath('L'), text: 'library package L { part def C; }\n' }];
    const r = await analyze(files);
    for (const [q, code] of [['M::SI', 'NAME_CONFLICT'], ['L', 'LIBRARY_READ_ONLY'], ['M::B', 'NOT_A_PACKAGE']] as const) {
      const reply = await post('library/extract', { files, elementId: idOf(r, q) }, 422);
      expect(reply.error.code, q).toBe(code);
      expect(reply.error.fix).toBeTruthy();
    }
  });
});

const LIB_TEXT = `library package Base1 {
	private import ScalarValues::*;
	part def Item1 { attribute n : Integer = 1; }
	requirement def Limit { subject i : Item1; require constraint { i.n < 3 } }
}
`;

describe('a used library in a model', () => {
  const files: F[] = [
    { path: 'model.sysml', text: 'package M { private import Base1::*; part x : Item1; requirement <\'R1\'> r : Limit { doc /* It shall. */ } satisfy r by x; }\n' },
    { path: libPath('Base1'), text: LIB_TEXT },
  ];
  it('is left as it is by formatting and repairs', async () => {
    const messy = [files[0], { path: files[1].path, text: 'library package Base1 {\n      part def Item1;\n}\n' }];
    const out = await post('format', { files: messy });
    expect(out.files[1].text).toBe(messy[1].text);
    const broken = await analyze([files[0], { path: files[1].path, text: 'library package Base1 { part def Item1 part def B; }\n' }]);
    for (const d of broken.diagnostics.filter((x: any) => x.file === files[1].path)) expect(d.repairs).toBeUndefined();
  });
  it('gives rows only for what the model claims, and library cases only for those', async () => {
    const lib = { path: libPath('V'), text: 'library package V { requirement <\'V1\'> a; requirement <\'V2\'> b; part def P; verification def T { subject p : P; objective { verify b; } } verification t : T; }\n' };
    const none = await post('matrix', { files: [{ path: 'm.sysml', text: 'package M { }\n' }, lib] });
    expect(none.rows).toEqual([]);
    expect(none.cases).toEqual([]);
    const some = await post('matrix', { files: [{ path: 'm.sysml', text: 'package M { part p : V::P; satisfy V::a by p; }\n' }, lib] });
    expect(some.rows.map((r: any) => r.reqId)).toEqual(['V1']);
  });
  it('keeps model remarks on the model and none inside the library', async () => {
    const r = await post('analyze', { files, checks: ['method'] });
    expect(r.diagnostics.filter((d: any) => d.file.startsWith('@libraries/'))).toEqual([]);
    const clash = await analyze([{ path: 'm.sysml', text: "package M { requirement <'V1'> mine; }\n" }, { path: libPath('V'), text: "library package V { requirement <'V1'> a; }\n" }]);
    expect(clash.diagnostics.filter((d: any) => d.code === 'REQUIREMENT_ID_DUPLICATE').map((d: any) => d.file)).toEqual(['m.sysml']);
  });
  it('creates at the top of a model file, never of a library file', async () => {
    const lib = [files[1], files[0]];
    const out = await post('edit', { files: lib, op: { type: 'create', kind: 'package', name: 'N' } });
    expect(out.files[0].text).toBe(LIB_TEXT);
    const reply = await post('edit', { files: lib, op: { type: 'create', kind: 'package', name: 'N', file: files[1].path } }, 422);
    expect(reply.error.code).toBe('LIBRARY_READ_ONLY');
  });
  it('is carried by the digital thread and by formatting', async () => {
    const at = await analyze(files);
    const thread = await post('thread', { files, id: idOf(at, 'M::r'), direction: 'both' });
    expect(thread.nodes.length).toBeGreaterThan(0);
    const impact = await post('impact', { files, id: idOf(at, 'Base1::Item1'), direction: 'both' });
    expect(impact.nodes.length).toBeGreaterThan(0);
  });
});

describe('more shapes', () => {
  it('takes libraries that use libraries, a package without a body, and CRLF text', async () => {
    const low = { path: libPath('Low'), text: 'library package Low { part def Base { attribute n : ScalarValues::Integer = 1; } }\n' };
    const mid = { path: libPath('Mid'), text: 'library package Mid { public import Low::*; part def Middle :> Base; }\n' };
    const files = [...one("package App {\r\n\tprivate import Mid::*;\r\n\tpackage Kit {\r\n\t\tpart def Top :> Middle { :>> n = 2; }\r\n\t}\r\n\tpackage Empty;\r\n}\r\n"), mid, low];
    const kit = await extract(files, 'App::Kit');
    expect(kit.missing).toEqual([]);
    expect(kit.uses.map((u: any) => u.name)).toEqual(expect.arrayContaining(['Mid']));
    expect(kit.text).toContain('private import Mid::*;');
    expect(errorsOf(await analyze([{ path: 'x.sysml', text: kit.text }, mid, low]))).toEqual([]);
    const empty = await extract(files, 'App::Empty');
    expect(empty.text.trim()).toBe('library package Empty {\n}');
    expect(empty).toMatchObject({ uses: [], missing: [] });
  });
  it('commits and merges a project that carries a library', async () => {
    const lib = { path: libPath('Base1'), text: LIB_TEXT };
    const model = 'package M {\n\tprivate import Base1::*;\n\tpart a : Item1;\n}\n';
    const project = (await k.call('POST', '/projects', { '@type': 'Project', name: 'm' })).body['@id'];
    const main = (await k.call('GET', `/projects/${project}/branches`)).body[0]['@id'];
    const commit = async (branchId: string, text: string) => (await k.call('POST', `/adia/v1/projects/${project}/commits`,
      { branchId, description: 'c', author: 't', files: [{ path: 'm.sysml', text }, lib] })).body['@id'];
    const first = await commit(main, model);
    const dev = (await k.call('POST', `/projects/${project}/branches`, { '@type': 'Branch', name: 'dev', head: { '@id': first } })).body['@id'];
    await commit(dev, model.replace('}', '\tpart b : Item1;\n}'));
    await commit(main, model.replace('part a', '// kept\n\tpart a'));
    const merged = await k.call('POST', `/adia/v1/projects/${project}/merge`, { sourceBranchId: dev, targetBranchId: main, author: 't' });
    expect(merged.status, JSON.stringify(merged.body)).toBe(201);
    const files = (await k.call('GET', `/adia/v1/projects/${project}/commits/${merged.body['@id']}/files`)).body.files;
    expect(files.map((f: F) => f.path).sort()).toEqual([lib.path, 'm.sysml']);
    expect(files.find((f: F) => f.path === lib.path).text).toBe(LIB_TEXT);
  });
});

/** A seeded generator of models whose packages refer to each other in many ways. */
const generate = (seed: number) => {
  let s = seed * 7919 + 11;
  const rnd = (n: number) => { s = (s * 48271) % 2147483647; return s % n; };
  const names = ['P0', 'P1', 'P2'];
  const root = `Sys${seed}`;
  const defs: { pkg: number; name: string }[] = [];
  const bodies = names.map((pkg, i) => {
    const lines: string[] = [];
    if (rnd(3) === 0) lines.push('private import ScalarValues::*;');
    const at = (): string => {
      const earlier = defs.filter((d) => d.pkg === i || rnd(3) === 0);
      const d = earlier.length ? earlier[rnd(earlier.length)] : null;
      if (!d) return 'Own';
      if (d.pkg === i) return [d.name, `${pkg}::${d.name}`, `${root}::${pkg}::${d.name}`, `$::${root}::${pkg}::${d.name}`][rnd(4)];
      return [`P${d.pkg}::${d.name}`, `${root}::P${d.pkg}::${d.name}`][rnd(2)];
    };
    lines.push('part def Own { attribute q : ISQ::MassValue = 2 [kg]; attribute n : ScalarValues::Integer = 1; }');
    lines.push('metadata def Mark { attribute k : ScalarValues::Integer; }');
    for (let j = 0; j < 2 + rnd(3); j++) {
      const name = `D${i}_${j}`;
      const base = at();
      const kind = rnd(6);
      if (kind === 0) lines.push(`part def ${name} :> ${base} { :>> q = 3 [kg]; attribute m = q + 1 [SI::kg]; @Mark { k = 2; } }`);
      else if (kind === 1) lines.push(`part def ${name} :> Own { part a : ${base}; attribute t = a.q * 2; attribute u : MassValue = a.q; }`);
      else if (kind === 2) lines.push(`alias ${name}A for ${base}; part def ${name} :> ${name}A { part b : ${name}A; }`);
      else if (kind === 3) lines.push(`part def ${name} :> ${base}; part x${j} : ${name}; requirement <'R${i}${j}'> r${j} { subject s : ${name}; require constraint { s.q <= 5 [kg] } } satisfy r${j} by x${j};`);
      else if (kind === 4) lines.push(`part def ${name} :> Own { ref part other : ${base}; attribute k : Integer = other.n + 1; #Mark part c : ${base} { :>> n = 4; } }`);
      else lines.push(`part def ${name} :> ${base} { attribute :>> n = ${base}::n + 0; }`);
      defs.push({ pkg: i, name });
    }
    if (rnd(4) === 0) lines.push(`private import ${root}::P${rnd(3)}::*;`);
    return `\tpackage ${pkg} {\n${lines.map((l) => `\t\t${l}`).join('\n')}\n\t}`;
  });
  const outer = ['private import ScalarValues::*;', 'private import ISQ::*;', 'private import SI::*;'];
  return `package ${root} {\n${outer.map((l) => `\t${l}`).join('\n')}\n${bodies.join('\n')}\n}\n`;
};

describe('generated check of the extraction', () => {
  it('holds for the example models', async () => {
    const repo = path.resolve(__dirname, '../../../..');
    const examples = [...['models/mr_pld/MR_PLD_Model.sysml', 'models/mr_pld_a5414465340/MR_PLD_A5414465340.sysml']
      .map((f) => one(readFileSync(path.join(repo, f), 'utf8'))), demoFiles];
    let packages = 0;
    for (const files of examples) packages += (await checkPackages(files, 'example')).packages;
    expect(packages).toBeGreaterThan(3);
  }, 120_000);
  it('holds for 200 generated models', async () => {
    let complete = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const files = one(generate(seed));
      // A generated model has no errors of its own.
      expect(errorsOf(await analyze(files)), files[0].text).toEqual([]);
      complete += (await checkPackages(files, `seed ${seed}`)).complete;
    }
    expect(complete).toBeGreaterThan(150);
  }, 560_000);
});
