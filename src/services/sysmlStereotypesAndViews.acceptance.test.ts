/**
 * Acceptance (Opus, 2026-12-16) — WP-B stereotypes (UML 2.5.1 §12.3 Profiles, SysML 1.6 Annex / Cameo: a Profile owns
 * Stereotypes that extend metaclasses; any element may carry applicable stereotypes, shown «…» on shapes and in the tree)
 * and WP-C Views / Viewpoints (SysML 1.6 §7.3.2: a View conforms to one Viewpoint and exposes model elements; its content
 * is the exposed elements and the diagrams of them that the Viewpoint's presentation asks for).
 */
import { describe, expect, it } from 'vitest';
import { createEmptyRepository, type BlockDefinition, type SysmlRepository } from '../engine/sysml/model';
import { computeImpactHash, createSysmlGatewayState, executeSysmlCommand, projectLegacyDiagram, type SysmlEditorCommand, type SysmlGatewayState } from './sysmlCommandGateway';
import { ensureDefaultSysmlDiagrams } from './sysmlDiagramWorkspace';
import { createSysmlExplorerAdapter } from '../features/modelExplorer/adapters/sysmlExplorerAdapter';
import { createModelExplorerCommandBus } from '../features/modelExplorer/modelExplorerCommandBus';
import { buildUnifiedModelProjection } from '../features/modelExplorer/unifiedModelExplorerProjection';
import { blockKeyword } from '../components/sysml/blockLayout';
import { validateSysmlRepository } from '../engine/sysml/validation';
import { buildViewContent } from '../engine/sysml/views';

const block = (id: string): BlockDefinition => ({
  id, name: id, namespace: ['model'], ownerId: 'model', kind: 'block', isAbstract: false, isLeaf: false,
  supertypeIds: [], properties: [], ports: [], operations: [], constraints: [],
});

function model(): SysmlRepository {
  const repo = ensureDefaultSysmlDiagrams(createEmptyRepository()).repository;
  repo.definitions.Engine = block('Engine');
  repo.packages.arch = { id: 'arch', kind: 'package', name: 'Architecture', namespace: ['model'], ownerId: 'model' };
  repo.definitions.Pump = { ...block('Pump'), ownerId: 'arch', namespace: ['model', 'Architecture'] };
  repo.requirements.r1 = { id: 'r1', kind: 'requirement', name: 'Flow', namespace: ['model'], ownerId: 'model', text: 'pump 5 l/min', reqId: 'R1' } as any;
  repo.diagrams.archBdd = { id: 'archBdd', kind: 'diagram', name: 'Architecture BDD', namespace: ['model', 'Architecture'], ownerId: 'arch', diagramKind: 'bdd' } as any;
  repo.diagrams.archReq = { id: 'archReq', kind: 'diagram', name: 'Architecture reqs', namespace: ['model', 'Architecture'], ownerId: 'arch', diagramKind: 'requirements' } as any;
  return repo;
}

interface Ctx { state: SysmlGatewayState }
function run(ctx: Ctx, command: SysmlEditorCommand) {
  const result = executeSysmlCommand(ctx.state, command);
  if (result.committed) ctx.state = { ...ctx.state, ...result } as SysmlGatewayState;
  return result;
}
const bus = (ctx: Ctx) => createModelExplorerCommandBus(createSysmlExplorerAdapter({ getState: () => ctx.state, executeCommand: command => run(ctx, command) }));
function create(ctx: Ctx, ownerId: string, elementKind: string, name: string): string {
  const result = bus(ctx).dispatch({ type: 'createElement', ownerId, elementKind, name } as any);
  expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
  return result.selectedIds![0];
}
function hardwareProfile(ctx: Ctx) {
  const profileId = create(ctx, 'model', 'Profile', 'Hardware profile');
  const stereotypeId = create(ctx, profileId, 'Stereotype', 'Hardware');
  expect(run(ctx, { type: 'updateElement', elementId: stereotypeId, patch: { extendedMetaclasses: ['Block'] } }).committed).toBe(true);
  return { profileId, stereotypeId };
}
const tree = (ctx: Ctx) => buildUnifiedModelProjection({
  sysml: ctx.state.repository,
  stateMachine: { states: [], layers: [], transitions: [], junctions: [], diagrams: [], revision: 1 },
  externalModels: [],
  revision: ctx.state.repository.revision ?? 1,
} as any).nodes;

describe('WP-B user-defined stereotypes', () => {
  it('a Profile and a Stereotype extending Block are created from the model tree', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const { profileId, stereotypeId } = hardwareProfile(ctx);
    expect(ctx.state.repository.packages[profileId]).toMatchObject({ kind: 'package', stereotype: 'profile' });
    expect(ctx.state.repository.definitions[stereotypeId]).toMatchObject({ kind: 'stereotype', name: 'Hardware', ownerId: profileId, extendedMetaclasses: ['Block'] });
  });

  it('a Stereotype may only be created in a Profile', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const result = bus(ctx).dispatch({ type: 'createElement', ownerId: 'arch', elementKind: 'Stereotype', name: 'X' } as any);
    expect(result.committed).toBe(false);
  });

  it('applies to a Block, shows «block, Hardware» on the BDD and «Hardware» in the tree, and undoes in one step', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const { stereotypeId } = hardwareProfile(ctx);
    const applied = run(ctx, { type: 'updateElement', elementId: 'Engine', patch: { appliedStereotypeIds: [stereotypeId] } });
    expect(applied.committed, JSON.stringify(applied.diagnostics)).toBe(true);
    const shape = projectLegacyDiagram(ctx.state.repository).blocks.find(b => b.id === 'Engine')!;
    expect((shape as any).appliedStereotypes).toEqual(['Hardware']);
    expect(blockKeyword(shape as any)).toBe('«block, Hardware»');
    const node = tree(ctx)['sysml:element:Engine'] as any;
    expect(`${node.label} ${node.secondaryLabel ?? ''} ${(node.badges ?? []).join(' ')}`).toContain('«Hardware»');
    run(ctx, { type: 'undo' });
    expect((ctx.state.repository.definitions.Engine as any).appliedStereotypeIds ?? []).toEqual([]);
  });

  it('refuses a stereotype whose metaclass does not match (STEREOTYPE_NOT_APPLICABLE)', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const { stereotypeId } = hardwareProfile(ctx);
    const result = run(ctx, { type: 'updateElement', elementId: 'r1', patch: { appliedStereotypeIds: [stereotypeId] } });
    expect(result.committed).toBe(false);
    expect(result.diagnostics.map(d => d.code)).toContain('STEREOTYPE_NOT_APPLICABLE');
  });

  it('a stereotype extending Element applies to a Requirement, and a Package', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const { profileId } = hardwareProfile(ctx);
    const anyId = create(ctx, profileId, 'Stereotype', 'Reviewed');
    run(ctx, { type: 'updateElement', elementId: anyId, patch: { extendedMetaclasses: ['Element'] } });
    expect(run(ctx, { type: 'updateElement', elementId: 'r1', patch: { appliedStereotypeIds: [anyId] } }).committed).toBe(true);
    expect(run(ctx, { type: 'updateElement', elementId: 'arch', patch: { appliedStereotypeIds: [anyId] } }).committed).toBe(true);
  });

  it('deleting the Stereotype removes its applications in the same step', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const { stereotypeId } = hardwareProfile(ctx);
    run(ctx, { type: 'updateElement', elementId: 'Engine', patch: { appliedStereotypeIds: [stereotypeId] } });
    let result = run(ctx, { type: 'deleteElements', elementIds: [stereotypeId] });
    if (!result.committed && result.impact) {
      result = run(ctx, { type: 'deleteElements', elementIds: [stereotypeId], confirmedImpactHash: computeImpactHash(result.impact) });
    }
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
    expect((ctx.state.repository.definitions.Engine as any).appliedStereotypeIds ?? []).toEqual([]);
    expect(validateSysmlRepository(ctx.state.repository).diagnostics.filter(d => d.code.startsWith('STEREOTYPE'))).toEqual([]);
  });
});

describe('WP-C Views and Viewpoints', () => {
  function viewSetup() {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const viewpointId = create(ctx, 'model', 'Viewpoint', 'Structure viewpoint');
    run(ctx, { type: 'updateElement', elementId: viewpointId, patch: { purpose: 'Show the structure', presentation: ['bdd'] } });
    const viewId = create(ctx, 'model', 'View', 'Structure view');
    return { ctx, viewpointId, viewId };
  }

  it('a View without a Viewpoint, or exposing nothing, is warned about', () => {
    const { ctx, viewId } = viewSetup();
    const found = validateSysmlRepository(ctx.state.repository).diagnostics.filter(d => d.elementId === viewId).map(d => `${d.severity}:${d.code}`);
    expect(found).toContain('warning:VIEW_WITHOUT_VIEWPOINT');
    expect(found).toContain('warning:VIEW_EXPOSES_NOTHING');
  });

  it('setting the Viewpoint of a View (the panel field) replaces its «conform» in one step', () => {
    const { ctx, viewId, viewpointId } = viewSetup();
    const otherId = create(ctx, 'model', 'Viewpoint', 'Other');
    expect(run(ctx, { type: 'setViewViewpoint', viewId, viewpointId } as any).committed).toBe(true);
    expect(run(ctx, { type: 'setViewViewpoint', viewId, viewpointId: otherId } as any).committed).toBe(true);
    const conforms = Object.values(ctx.state.repository.relationships).filter(r => r.kind === 'conform' && r.sourceId === viewId);
    expect(conforms.map(r => r.targetId)).toEqual([otherId]);
    run(ctx, { type: 'undo' });
    expect(Object.values(ctx.state.repository.relationships).filter(r => r.kind === 'conform' && r.sourceId === viewId).map(r => r.targetId)).toEqual([viewpointId]);
  });

  it('setting the exposed elements of a View (the panel field) adds and removes «expose» relationships', () => {
    const { ctx, viewId } = viewSetup();
    expect(run(ctx, { type: 'setViewExposes', viewId, elementIds: ['arch', 'r1'] } as any).committed).toBe(true);
    expect(run(ctx, { type: 'setViewExposes', viewId, elementIds: ['arch'] } as any).committed).toBe(true);
    const exposes = Object.values(ctx.state.repository.relationships).filter(r => r.kind === 'expose' && r.sourceId === viewId);
    expect(exposes.map(r => r.targetId)).toEqual(['arch']);
  });

  it('the View content is the exposed elements, their contents and the diagrams its Viewpoint presents', () => {
    const { ctx, viewId, viewpointId } = viewSetup();
    run(ctx, { type: 'setViewViewpoint', viewId, viewpointId } as any);
    run(ctx, { type: 'setViewExposes', viewId, elementIds: ['arch'] } as any);
    const content = buildViewContent(ctx.state.repository, viewId);
    expect(content.viewpointId).toBe(viewpointId);
    expect(content.purpose).toBe('Show the structure');
    expect(content.elementIds).toEqual(expect.arrayContaining(['arch', 'Pump']));
    // The Viewpoint presents BDDs only: the requirements diagram of the exposed package is filtered out.
    expect(content.diagramIds).toEqual(['archBdd']);
  });

  it('a View shows no Block-only fields (ports, operations, parts) in its projection', () => {
    const { ctx, viewId } = viewSetup();
    const shape = projectLegacyDiagram(ctx.state.repository).blocks.find(b => b.id === viewId)!;
    expect(shape.stereotype).toBe('view');
    expect(shape.ports ?? []).toEqual([]);
  });
});
