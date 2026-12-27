// Planner-owned acceptance tests for K2. Executors must not edit this file.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demoFiles, demoText } from './demoModel';
import { one, startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle; let els: any[];
const post = (route: string, body: unknown) => k.call('POST', `/adia/v1${route}`, body);
const edit = (files: any, op: any) => post('/edit', { files, op });
const id = (q: string) => one(els, q).id;
const errs = (r: any) => r.body.diagnostics.filter((d: any) => d.severity === 'error');
beforeAll(async () => { k = await startKernel(); els = (await post('/analyze', { files: demoFiles })).body.elements; }, 90_000);
afterAll(async () => { await k?.stop(); });

describe('edits act on the text', () => {
  it('creates every catalogue kind that is not a relationship, each re-parsed as the metaclass it claims', async () => {
    const kinds = (await k.call('GET', '/adia/v1/kinds')).body.filter((x: any) => !x.needsEnds);
    const bad: string[] = [];
    for (const kd of kinds) {
      const ext = kd.language === 'kerml' ? 'kerml' : 'sysml';
      const files = [{ path: `m.${ext}`, text: ext === 'kerml' ? 'package P {\n}\n' : 'package P {\n\taction def A;\n\tstate def S;\n\trequirement def R;\n\tuse case def U;\n\tenum def E;\n\tview def V;\n}\n' }];
      const base = (await post('/analyze', { files })).body.elements;
      const owner = kd.ownerKinds?.length ? base.find((e: any) => kd.ownerKinds.includes(e['@type'])) : one(base, 'P');
      if (!owner) { bad.push(`${kd.kind}: no owner of ${kd.ownerKinds}`); continue; }
      const r = await edit(files, { type: 'create', ownerId: owner.id, kind: kd.kind, name: 'x1' });
      if (r.status !== 200) { bad.push(`${kd.kind}: ${JSON.stringify(r.body.error)}`); continue; }
      const made = r.body.elements.find((e: any) => e.id === r.body.createdId);
      if (made?.['@type'] !== kd.metaclass) bad.push(`${kd.kind}: ${made?.['@type']} instead of ${kd.metaclass}`);
    }
    expect(bad).toEqual([]);
  }, 120_000);
  it('creates a requirement with id, statement and constraint', async () => {
    const r = await edit(demoFiles, { type: 'create', ownerId: id('Demo'), kind: 'requirement', name: 'range', shortName: 'R-3', doc: 'The car shall drive 400 km.', expression: '1.0 <= 2.0' });
    expect(r.status).toBe(200);
    const q = r.body.elements.find((e: any) => e.id === r.body.createdId);
    expect(q).toMatchObject({ '@type': 'RequirementUsage', declaredShortName: 'R-3', doc: 'The car shall drive 400 km.' });
    expect(r.body.elements.some((e: any) => e.ownerId === q.id && e.role === 'require' && e.expression === '1.0 <= 2.0')).toBe(true);
    expect(errs(r)).toEqual([]);
    expect(r.body.files[0].text).toContain('// a line comment that must survive every edit');
  });
  it('creates relationships between chosen elements', async () => {
    for (const [kind, source, target, meta] of [['satisfy', 'Demo::speedReq', 'Demo::car', 'SatisfyRequirementUsage'], ['allocation', 'Demo::Drive', 'Demo::Motor', 'AllocationUsage'], ['dependency', 'Demo::car', 'Demo::truck', 'Dependency']]) {
      const r = await edit(demoFiles, { type: 'create', ownerId: id('Demo'), kind, source: id(source), target: id(target) });
      expect(r.status).toBe(200); expect(errs(r)).toEqual([]);
      const made = r.body.elements.find((e: any) => e.id === r.body.createdId);
      expect(made['@type']).toBe(meta);
      expect(made.ends.map((x: any) => x.targetId)).toEqual(expect.arrayContaining([id(source), id(target)]));
    }
  });
  it('renames across the model, quoting where needed', async () => {
    const r = await edit(demoFiles, { type: 'rename', id: id('Demo::Vehicle'), name: 'Road vehicle' });
    expect(r.status).toBe(200); expect(errs(r)).toEqual([]);
    expect(r.body.files[0].text).toContain("part car : 'Road vehicle' {");
    expect(r.body.files[0].text).toContain('The vehicle shall weigh no more than the limit.');
    const back = await edit(r.body.files, { type: 'rename', id: r.body.elements.find((e: any) => e.name === 'Road vehicle').id, name: 'Vehicle' });
    expect(back.body.files[0].text).toBe(demoText);
  });
  it('refuses to delete a referenced element unless forced, and deletes cleanly otherwise', async () => {
    const no = await edit(demoFiles, { type: 'delete', id: id('Demo::Battery') });
    expect(no.status).toBe(422); expect(no.body.error.code).toBe('HAS_REFERENCES');
    const yes = await edit(demoFiles, { type: 'delete', id: id('Demo::Alloc') });
    expect(yes.status).toBe(200); expect(yes.body.files[0].text).toBe(demoText.replace('\tallocation def Alloc { end l; end r; }\n', ''));
  });
  it('sets values and refuses text that does not parse, leaving the files alone', async () => {
    const r = await edit(demoFiles, { type: 'set', id: id('Demo::Battery::capacity'), field: 'value', value: '75.5' });
    expect(r.body.files[0].text).toBe(demoText.replace('capacity : Real = 60.0', 'capacity : Real = 75.5'));
    const bad = await edit(demoFiles, { type: 'set', id: id('Demo::Battery::capacity'), field: 'value', value: '75.5 } part def Evil {' });
    expect(bad.status).toBe(422);
  });
  it('writes and replaces tool metadata', async () => {
    const r = await edit(demoFiles, { type: 'setMetadata', id: id('Demo::MassTest'), metadataType: 'AnalysisTooling::ToolExecution', values: { toolName: 'V-Lab', uri: 'adia://vlab/main' } });
    expect(r.status).toBe(200); expect(errs(r)).toEqual([]);
    const again = await edit(r.body.files, { type: 'setMetadata', id: one(r.body.elements, 'Demo::MassTest').id, metadataType: 'AnalysisTooling::ToolExecution', values: { toolName: 'X-Bridges', uri: 'adia://xbridges/a"b' } });
    expect(one(again.body.elements, 'Demo::MassTest').metadata).toHaveLength(1);
    expect(one(again.body.elements, 'Demo::MassTest').metadata[0].values).toEqual({ toolName: 'X-Bridges', uri: 'adia://xbridges/a"b' });
  });
});

describe('evaluation is three-valued and computed', () => {
  const val = async (expression: string, contextId = id('Demo::car'), overrides?: any) => (await post('/expression', { files: demoFiles, contextId, expression, overrides })).body;
  it.each([['mass', 1500], ['doubled', 3000], ['mass <= 2000.0', true], ['1 + 2 * 3 ** 2', 19], ['(7 - 2) / 2', 2.5], ['7 % 4', 3], ['true and not false', true], ['false implies true', true],
    ['if mass > 1000.0 ? 1 else 2', 1], ['battery.capacity * 2', 120], ['KE(2.0, 3.0)', 9], ['(1,2,3)->NumericalFunctions::sum()', 6], ['"a" == "a"', true], ['1 [km] == 1000 [m]', true],
    ['len <= 3 [m]', true], ['NumericalFunctions::max(3, 5)', 5], ['mass != 1500.0', false]])('%s = %s', async (e, v) => {
    const r = await val(e as string);
    expect(r.undetermined, r.message).toBe(false);
    if (typeof v === 'number') expect(r.value).toBeCloseTo(v, 9); else expect(r.value).toBe(v);
  });
  it('does not invent values', async () => {
    expect((await val('mass <= 1.0', id('Demo::Vehicle'))).undetermined).toBe(true);
    expect((await val('1.0 / 0.0')).undetermined).toBe(true);
    expect((await val('1 [m] + 1 [kg]')).undetermined).toBe(true);
  });
  it('decides requirements', async () => {
    const v = async (q: string, overrides?: any) => (await post('/evaluate', { files: demoFiles, targetId: id(q), overrides })).body;
    expect((await v('Demo::massReq')).verdict).toBe('true');
    const t = await v('Demo::truckReq');
    expect(t.verdict).toBe('false');
    const c = t.constraints.find((x: any) => x.role === 'require');
    expect(c).toMatchObject({ result: 'false' });
    expect(c.operands).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'v.mass', value: 2500 }), expect.objectContaining({ name: 'lim', value: 2000 })]));
    expect((await v('Demo::speedReq')).verdict).toBe('undetermined');
    expect((await v('Demo::speedReq', { speed: 99 })).verdict).toBe('true');
    expect((await v('Demo::speedReq', { speed: 100.5 })).verdict).toBe('false');
    expect((await v('Demo::car')).verdict).toBe('true');
    expect((await v('Demo::truck')).verdict).toBe('false');
  });
  it('builds the verification matrix from the model and measured values', async () => {
    const m = async (results?: any) => (await post('/matrix', { files: demoFiles, results })).body;
    const cell = (x: any, req: string, c: string) => x.rows.find((r: any) => r.reqId === req).cells.find((y: any) => y.caseId === id(c));
    const a = await m();
    expect(cell(a, 'R-1.1', 'Demo::MassTest').verdict).toBe('true');
    expect(cell(a, 'R-1.2', 'Demo::MassTest').verdict).toBe('false');
    expect(cell(a, 'R-2', 'Demo::SpeedTest').verdict).toBe('undetermined');
    expect(a.rows.find((r: any) => r.reqId === 'R-1.1')).toMatchObject({ statement: 'The car shall weigh no more than 2000 kg.', satisfiedBy: [id('Demo::car')], verifiedBy: [id('Demo::MassTest')] });
    const run = (measured: number) => ({ [id('Demo::SpeedTest')]: { overrides: { measured } } });
    expect(cell(await m(run(80)), 'R-2', 'Demo::SpeedTest').verdict).toBe('true');
    expect(cell(await m(run(120)), 'R-2', 'Demo::SpeedTest').verdict).toBe('false');
    expect(cell(await m({ [id('Demo::SpeedTest')]: { overrides: {}, error: 'solver failed' } }), 'R-2', 'Demo::SpeedTest').verdict).toBe('undetermined');
    expect(a.cases.find((c: any) => c.id === id('Demo::SpeedTest'))).toMatchObject({ tool: { toolName: 'X-Bridges', uri: 'adia://xbridges/main' }, variables: [{ feature: 'measured', name: 'Scope1.in1', measure: 'max' }] });
  });
});

describe('digital thread', () => {
  it('traces a design change to the requirement and its verification', async () => {
    const r = (await post('/impact', { files: demoFiles, id: id('Demo::car'), direction: 'both' })).body;
    const ids = r.nodes.map((n: any) => n.id);
    expect(ids).toEqual(expect.arrayContaining([id('Demo::car'), id('Demo::massReq'), id('Demo::MassTest'), id('Demo::Vehicle')]));
    expect(ids).not.toContain(id('Demo::Travel'));
  });
  it('includes external artefacts', async () => {
    const r = (await post('/thread', { files: demoFiles, external: [{ id: 'xb', kind: 'X-Bridges', name: 'main', elementId: id('Demo::SpeedTest'), relation: 'executes' }] })).body;
    expect(r.edges).toEqual(expect.arrayContaining([expect.objectContaining({ source: id('Demo::SpeedTest'), target: 'xb', kind: 'executes' })]));
  });
});

describe('configuration management through the OMG API', () => {
  let p: string; let main: string; let c1: string; let c2: string;
  const commit = (branchId: string, text: string, description: string) => post(`/projects/${p}/commits`, { branchId, description, author: 'Tester', files: [{ path: 'demo.sysml', text }] });
  it('creates a project and commits immutable versions', async () => {
    const pr = await k.call('POST', '/projects', { '@type': 'Project', name: 'Vehicle', description: 'd' });
    expect(pr.status).toBe(201); p = pr.body['@id']; expect(pr.body['@type']).toBe('Project');
    const b = (await k.call('GET', `/projects/${p}/branches`)).body; expect(b).toHaveLength(1); main = b[0]['@id'];
    c1 = (await commit(main, demoText, 'first')).body['@id'];
    c2 = (await commit(main, demoText.replace(':>> mass = 1500.0', ':>> mass = 1700.0').replace('\tallocation def Alloc { end l; end r; }\n', ''), 'second')).body['@id'];
    const list = (await k.call('GET', `/projects/${p}/commits`)).body;
    expect(list.map((c: any) => c['@id'])).toEqual(expect.arrayContaining([c1, c2]));
    expect((await k.call('GET', `/projects/${p}/commits/${c2}`)).body.previousCommit).toEqual([{ '@id': c1 }]);
    expect((await k.call('GET', `/adia/v1/projects/${p}/commits/${c1}/files`)).body.files[0].text).toBe(demoText);
  });
  it('serves elements, roots, relationships, paging and queries', async () => {
    const page = await k.call('GET', `/projects/${p}/commits/${c1}/elements?page[size]=10`);
    expect(page.body).toHaveLength(10); expect(page.headers.get('link')).toContain('rel="next"');
    const car = (await k.call('GET', `/projects/${p}/commits/${c1}/elements/${id('Demo::car')}`)).body;
    expect(car).toMatchObject({ '@id': id('Demo::car'), '@type': 'PartUsage', declaredName: 'car' });
    expect((await k.call('GET', `/projects/${p}/commits/${c1}/roots`)).body.map((e: any) => e['@id'])).toContain(id('Demo'));
    expect((await k.call('GET', `/projects/${p}/commits/${c1}/elements/${id('Demo::car')}/relationships?direction=both`)).body.length).toBeGreaterThan(0);
    const q = await k.call('POST', `/projects/${p}/query-results?commitId=${c1}`, { '@type': 'Query', select: ['declaredName'], where: { '@type': 'PrimitiveConstraint', property: '@type', operator: '=', value: 'PartDefinition', inverse: false } });
    expect(q.body.map((e: any) => e.declaredName).sort()).toEqual(['Battery', 'Motor', 'Vehicle']);
    expect((await k.call('GET', `/projects/${p}/commits/${c1}/elements/00000000-0000-0000-0000-000000000000`)).status).toBe(404);
  });
  it('diffs by element', async () => {
    const d = (await k.call('GET', `/projects/${p}/commits/${c2}/diff?baseCommitId=${c1}`)).body;
    const find = (e: string) => d.find((x: any) => (x.baseData ?? x.compareData).identity['@id'] === id(e));
    expect(find('Demo::Alloc').compareData).toBeNull();
    expect(d.some((x: any) => x.baseData && x.compareData)).toBe(true);
    expect(find('Demo::truck')).toBeUndefined();
  });
  it('branches, tags, merges, and reports conflicts instead of choosing', async () => {
    const br = (await k.call('POST', `/projects/${p}/branches`, { '@type': 'Branch', name: 'dev', head: { '@id': c2 } })).body['@id'];
    const now = (await k.call('GET', `/adia/v1/projects/${p}/commits/${c2}/files`)).body.files[0].text;
    await commit(br, now.replace('eff : Real = 0.9', 'eff : Real = 0.95'), 'dev');
    await commit(main, now.replace('capacity : Real = 60.0', 'capacity : Real = 80.0'), 'main');
    const m = await post(`/projects/${p}/merge`, { sourceBranchId: br, targetBranchId: main, author: 'Tester' });
    expect(m.status).toBe(201);
    const merged = (await k.call('GET', `/adia/v1/projects/${p}/commits/${m.body['@id']}/files`)).body.files[0].text;
    expect(merged).toContain('0.95'); expect(merged).toContain('80.0');
    await commit(br, now.replace('eff : Real = 0.9', 'eff : Real = 0.5'), 'dev2');
    await commit(main, merged.replace('0.95', '0.7'), 'main2');
    const c = await post(`/projects/${p}/merge`, { sourceBranchId: br, targetBranchId: main, author: 'Tester' });
    expect(c.status).toBe(409); expect(c.body.conflicts.length).toBeGreaterThan(0);
    const tag = await k.call('POST', `/projects/${p}/tags`, { '@type': 'Tag', name: 'v1.0', taggedCommit: { '@id': c1 } });
    expect(tag.status).toBe(201);
  });
  it('survives a restart and travels in a bundle; ids cannot escape the data folder', async () => {
    const bundle = (await k.call('GET', `/adia/v1/projects/${p}/bundle`)).body;
    await k.stop(false); k = await startKernel(k.dataDir);
    expect((await k.call('GET', `/projects/${p}/commits`)).body.length).toBeGreaterThanOrEqual(6);
    const other = await startKernel();
    try {
      expect((await other.call('PUT', `/adia/v1/projects/${p}/bundle`, bundle)).status).toBeLessThan(300);
      expect((await other.call('GET', `/adia/v1/projects/${p}/commits/${c1}/files`)).body.files[0].text).toBe(demoText);
      const forged = JSON.parse(JSON.stringify(bundle).replace('1500.0', '1501.0'));
      expect((await other.call('PUT', `/adia/v1/projects/${p}/bundle`, forged)).status).toBe(400);
      expect((await other.call('GET', '/projects/..%2F..%2Fetc')).status).toBe(404);
    } finally { await other.stop(); }
  }, 120_000);
});
