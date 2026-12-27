// Planner-owned acceptance tests for K1. Executors must not edit this file.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { demoFiles, demoText } from './demoModel';
import { one, startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle; let model: any;
const analyze = async (text: string) => (await k.call('POST', '/adia/v1/analyze', { files: [{ path: 'm.sysml', text }] })).body;
const errors = (r: any) => r.diagnostics.filter((d: any) => d.severity === 'error');
const codes = (r: any) => r.diagnostics.map((d: any) => d.code);
beforeAll(async () => { k = await startKernel(); model = (await k.call('POST', '/adia/v1/analyze', { files: demoFiles })).body; }, 90_000);
afterAll(async () => { await k?.stop(); });

describe('process and security', () => {
  it('reports health', async () => {
    const h = (await k.call('GET', '/adia/v1/health')).body;
    expect(h).toMatchObject({ status: 'ok' });
  });
  it('refuses a missing token, a foreign host and an unknown route; never 500 on bad input', async () => {
    expect((await k.call('GET', '/adia/v1/health', undefined, { authorization: '' })).status).toBe(401);
    expect((await k.call('GET', '/projects', undefined, { authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await k.call('GET', '/adia/v1/nope')).status).toBe(404);
    expect((await k.call('POST', '/adia/v1/analyze', '{bad json')).status).toBe(400);
    expect((await k.call('POST', '/adia/v1/analyze', { files: 'x' })).status).toBe(400);
  });
});

describe('OMG standard library conformance', () => {
  it('parses all 94 library files and resolves every name in them', async () => {
    const files: string[] = [];
    const walk = (d: string) => readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (/\.(sysml|kerml)$/.test(e.name)) files.push(p);
    });
    walk(path.resolve(__dirname, '../../../../sysmlv2-kernel/library'));
    expect(files.length).toBe(94);
    const h = (await k.call('GET', '/adia/v1/health')).body;
    expect(h.libraryFiles).toBeGreaterThanOrEqual(95);
    expect(h.libraryDiagnostics.filter((d: any) => d.severity === 'error')).toEqual([]);
    expect(h.libraryElements).toBeGreaterThan(5000);
    // independent count: every "def" keyword of a definition in ISQBase must exist as an element
    const text = readFileSync(files.find((f) => f.endsWith('ISQBase.sysml'))!, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '');
    const names = [...text.matchAll(/\bdef\s+(?:<[^>]+>\s+)?([A-Za-z]\w*)/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(10);
    const root = (await k.call('GET', '/adia/v1/library')).body.elements.find((e: any) => e.name === 'ISQBase');
    const kids = (await k.call('GET', `/adia/v1/library?parentId=${root.id}`)).body.elements.map((e: any) => e.name);
    for (const n of names) expect(kids).toContain(n);
  });
  it('rejects a library file with one character removed (the parser is not permissive)', async () => {
    const text = readFileSync(path.resolve(__dirname, '../../../../sysmlv2-kernel/library/Systems Library/Parts.sysml'), 'utf8');
    const cut = text.lastIndexOf('}');
    expect(codes(await analyze(text.slice(0, cut) + text.slice(cut + 1)))).toContain('SYNTAX');
  });
});

describe('model', () => {
  it('accepts the demo model without errors', () => { expect(errors(model)).toEqual([]); });
  it.each([
    ['Demo', 'Package'], ['Demo::PowerPort', 'PortDefinition'], ['Demo::PowerItem', 'ItemDefinition'], ['Demo::Mode', 'AttributeDefinition'],
    ['Demo::Colour', 'EnumerationDefinition'], ['Demo::Colour::red', 'EnumerationUsage'], ['Demo::Vehicle', 'PartDefinition'],
    ['Demo::Vehicle::battery', 'PartUsage'], ['Demo::Vehicle::link', 'ConnectionUsage'], ['Demo::Vehicle::mass', 'AttributeUsage'],
    ['Demo::Vehicle::massOk', 'AssertConstraintUsage'], ['Demo::Battery::out1', 'PortUsage'], ['Demo::MassReq', 'RequirementDefinition'],
    ['Demo::massReq', 'RequirementUsage'], ['Demo::Drive', 'ActionDefinition'], ['Demo::Drive::f1', 'ForkNode'], ['Demo::Drive::j1', 'JoinNode'],
    ['Demo::Controller', 'StateDefinition'], ['Demo::Controller::on', 'StateUsage'], ['Demo::Controller::t1', 'TransitionUsage'],
    ['Demo::Alloc', 'AllocationDefinition'], ['Demo::Travel', 'UseCaseDefinition'], ['Demo::KE', 'CalculationDefinition'],
    ['Demo::MassAnalysis', 'AnalysisCaseDefinition'], ['Demo::MassTest', 'VerificationCaseDefinition'], ['Demo::Safety', 'ConcernDefinition'],
    ['Demo::SafetyView', 'ViewpointDefinition'], ['Demo::structure', 'ViewUsage'],
  ])('%s is a %s', (qn, type) => { expect(one(model.elements, qn)['@type']).toBe(type); });
  it('has the unnamed relationships', () => {
    const n = (t: string) => model.elements.filter((e: any) => e['@type'] === t).length;
    expect(n('SatisfyRequirementUsage')).toBe(2);
    expect(n('AllocationUsage')).toBe(1);
    expect(n('Dependency')).toBe(1);
    expect(n('FlowUsage')).toBe(1);
  });
  it('resolves types, conjugation, multiplicity, ends, ids, statements and roles', () => {
    const e = (q: string) => one(model.elements, q);
    expect(e('Demo::car').types[0].targetId).toBe(e('Demo::Vehicle').id);
    expect(e('Demo::Motor::in1').types[0]).toMatchObject({ conjugated: true, targetId: e('Demo::PowerPort').id });
    expect(e('Demo::Vehicle::motor').multiplicity).toBe('1..4');
    expect(e('Demo::Vehicle::link').ends.map((x: any) => x.targetId)).toEqual([e('Demo::Battery::out1').id, e('Demo::Motor::in1').id]);
    expect(e('Demo::massReq')).toMatchObject({ declaredShortName: 'R-1.1', doc: 'The car shall weigh no more than 2000 kg.' });
    expect(e('Demo::MassReq::v').role).toBe('subject');
    expect(e('Demo::Travel::driver').role).toBe('actor');
    const t1 = e('Demo::Controller::t1').ends;
    expect(t1.find((x: any) => x.role === 'source').targetId).toBe(e('Demo::Controller::off').id);
    expect(t1.find((x: any) => x.role === 'target').targetId).toBe(e('Demo::Controller::on').id);
    const sat = model.elements.filter((x: any) => x['@type'] === 'SatisfyRequirementUsage')[0].ends;
    expect(sat.map((x: any) => x.targetId)).toEqual(expect.arrayContaining([e('Demo::massReq').id, e('Demo::car').id]));
    expect(e('Demo::SpeedTest').metadata[0]).toMatchObject({ type: 'ToolExecution', values: { toolName: 'X-Bridges', uri: 'adia://xbridges/main' } });
  });
  it('gives exact source ranges and stable ids', async () => {
    const car = one(model.elements, 'Demo::car');
    expect(demoText.slice(car.range.start, car.range.end)).toBe('part car : Vehicle { :>> mass = 1500.0; }');
    expect(demoText.slice(car.nameRange.start, car.nameRange.end)).toBe('car');
    const again = await analyze(demoText);
    expect(one(again.elements, 'Demo::car').id).toBe(car.id);
    expect(new Set(model.elements.map((e: any) => e.id)).size).toBe(model.elements.length);
  });
  it('handles unrestricted names, unicode, CRLF and an empty file', async () => {
    const r = await analyze("package 'My pkg é' {\r\n\tpart def 'A b';\r\n\tpart x : 'A b';\r\n}\r\n");
    expect(errors(r)).toEqual([]);
    expect(r.elements.find((e: any) => e.name === 'x').types[0].targetId).toBe(r.elements.find((e: any) => e.name === 'A b').id);
    expect(errors(await analyze(''))).toEqual([]);
  });
  it('resolves names across files', async () => {
    const r = (await k.call('POST', '/adia/v1/analyze', { files: [{ path: 'a.sysml', text: 'package A { part def P; }' }, { path: 'b.sysml', text: 'package B { import A::*; part p : P; }' }] })).body;
    expect(errors(r)).toEqual([]);
    expect(one(r.elements, 'B::p').types[0].targetId).toBe(one(r.elements, 'A::P').id);
  });
});

describe('validation', () => {
  it.each([
    ['SYNTAX', 'package P { part def ; ; ] }'], ['SYNTAX', 'package P { part def A {'], ['UNRESOLVED', 'package P { part x : Missing; }'],
    ['DUPLICATE_NAME', 'package P { part def A; part def A; }'], ['TYPE_KIND', 'package P { port def Q; part x : Q; }'],
    ['CYCLIC_SPECIALIZATION', 'package P { part def A :> B; part def B :> A; }'],
    ['REDEFINITION', 'package P { part def A { part a; } part def B { part b :>> a; } }'],
    ['REQUIREMENT_ID_DUPLICATE', "package P { requirement <'1'> a { doc /* It shall. */ } requirement <'1'> b { doc /* It shall. */ } }"],
    ['REQUIREMENT_ID_MISSING', 'package P { requirement a { doc /* It shall work. */ } }'],
    ['REQUIREMENT_TEXT_MISSING', "package P { requirement <'1'> a; }"],
    ['REQUIREMENT_SHALL', "package P { requirement <'1'> a { doc /* It works. */ } }"],
    ['MULTIPLICITY', 'package P { part def A; part a[3..1] : A; }'],
  ])('%s', async (code, text) => {
    const r = await analyze(text);
    expect(codes(r)).toContain(code);
    const d = r.diagnostics.find((x: any) => x.code === code);
    expect(d.line).toBeGreaterThanOrEqual(1);
    expect(d.file).toBe('m.sysml');
  });
  it('recovers after a syntax error so the rest of the tree stays usable', async () => {
    const r = await analyze('package P { part def A; part def %%; part def C; }');
    expect(r.elements.map((e: any) => e.name)).toEqual(expect.arrayContaining(['P', 'A', 'C']));
  });
});

it('publishes a catalogue of creatable kinds that covers every SysML v2 definition and usage', async () => {
  const kinds = (await k.call('GET', '/adia/v1/kinds')).body;
  const metas = new Set(kinds.map((x: any) => x.metaclass));
  for (const base of ['Attribute', 'Enumeration', 'Occurrence', 'Item', 'Part', 'Port', 'Connection', 'Interface', 'Allocation', 'Flow', 'Action', 'State',
    'Calculation', 'Constraint', 'Requirement', 'Concern', 'Case', 'AnalysisCase', 'VerificationCase', 'UseCase', 'View', 'Viewpoint', 'Rendering', 'Metadata']) {
    expect(metas).toContain(`${base}Definition`);
    expect(metas).toContain(`${base}Usage`);
  }
  for (const m of ['Package', 'LibraryPackage', 'NamespaceImport', 'Documentation', 'Comment', 'TextualRepresentation', 'Dependency', 'ReferenceUsage', 'BindingConnectorAsUsage',
    'SuccessionAsUsage', 'SuccessionFlowUsage', 'PerformActionUsage', 'AcceptActionUsage', 'SendActionUsage', 'AssignmentActionUsage', 'IfActionUsage', 'WhileLoopActionUsage',
    'ForLoopActionUsage', 'TerminateActionUsage', 'ForkNode', 'JoinNode', 'DecisionNode', 'MergeNode', 'ExhibitStateUsage', 'TransitionUsage', 'AssertConstraintUsage',
    'SatisfyRequirementUsage', 'IncludeUseCaseUsage', 'EventOccurrenceUsage',
    'Type', 'Classifier', 'Class', 'Structure', 'DataType', 'Association', 'AssociationStructure', 'Behavior', 'Function', 'Predicate', 'Interaction', 'Feature',
    'Step', 'Expression', 'BooleanExpression', 'Invariant', 'Connector', 'BindingConnector', 'Succession', 'Flow', 'Metaclass']) expect(metas).toContain(m);
});
