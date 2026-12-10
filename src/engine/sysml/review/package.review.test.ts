/**
 * SysML v1.6 final review — Package diagram and cross-cutting rules (acceptance, Opus 2026-12-10).
 *
 * Expected outcomes come from UML 2.5.1 / SysML 1.6 and Cameo practice, never from current code:
 *   UML 2.5 §12.2 / §12.4.5 Package: Packages own PackageableElements (containment by ownership); the Model is the root.
 *   UML 2.5 §7.4.3.2 / §7.8.12 Namespace: members must be distinguishable (same metaclass ⇒ different names);
 *     qualified names follow the owner chain (§7.8.9 NamedElement::qualifiedName).
 *   UML 2.5 §7.4.4 / §7.8.11 PackageImport, §7.8.10 ElementImport (alias), §12.2.3 / §12.4.4 PackageMerge.
 *   UML 2.5 §7.8.4 Dependency: between any NamedElements. SysML 1.6 §15.3.2.1 Allocate: Abstraction between NamedElements.
 *   UML 2.5 §12.3.4 / SysML 1.6 Annex A: a Package diagram shows packages, packageable elements and the paths among them.
 *   Deletion / undo / persistence are tool rules (Cameo practice): deleting an owner deletes what it owns and the
 *   relationships touching it; undo restores the prior model exactly; save → open preserves the model.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildCanonicalSysmlProjectPayload,
  computeImpactHash,
  createSysmlGatewayState,
  executeSysmlCommand,
  loadCanonicalSysmlProject,
  previewDeletionImpact,
  projectLegacyDiagram,
  type SysmlCommandResult,
  type SysmlEditorCommand,
  type SysmlGatewayState,
} from '../../../services/sysmlCommandGateway';
import {
  createActor,
  createBlock,
  createDiagramDefinition,
  createInteraction,
  createPackage,
  createRequirement,
  createUseCase,
  createVerificationCase,
  createActivity,
} from '../../../features/modelExplorer/adapters/modelExplorerFactories';
import { buildPackageRelationship } from '../../../features/sysml/packageRelationshipNotation';
import { buildCreateUseCaseRelationshipCommand } from '../../../services/sysmlUseCaseCommands';
import { buildAddInteractionMessageCommand, buildAddLifelineCommand, type InteractionCommandPlan } from '../../../services/sysmlInteractionCommands';
import { buildCreateIbdConnectorCommand } from '../../../services/sysmlIbdConnectorCommands';
import { buildCreateAllocationCommand } from '../../../services/sysmlAllocationCommands';
import { validateSysmlRepository } from '../validation';
import { projectStateEndpoints } from '../workers/projectIoPayload';
import { createEmptyRepository, type BlockDefinition, type SysmlRelationship, type SysmlRepository } from '../model';

const ROOT = resolve(__dirname, '../../../..');
const PROJECTS = ['MR_PLD_A5414465340.adia', 'MR_PLD_ECU.adia', 'TRUCK.adia', 'TRUCK_v2.adia'];

// ---------------------------------------------------------------- helpers

function run(state: SysmlGatewayState, command: SysmlEditorCommand): SysmlCommandResult {
  const r = executeSysmlCommand(state, command as never);
  if (r.committed) Object.assign(state, r);
  return r;
}

function ok(state: SysmlGatewayState, command: SysmlEditorCommand): SysmlCommandResult {
  const r = run(state, command);
  expect(r.committed, `${command.type}: ${JSON.stringify(r.diagnostics)}`).toBe(true);
  return r;
}

function plan(state: SysmlGatewayState, p: InteractionCommandPlan): SysmlCommandResult {
  if (!p.ok) throw new Error(`plan refused: ${p.diagnostics.map(d => d.code).join(',')}`);
  return ok(state, p.command);
}

/** Delete with the confirmation the explorer asks for (impact preview → confirmed hash). */
function confirmedDelete(state: SysmlGatewayState, elementIds: string[]): SysmlCommandResult {
  const first = run(state, { type: 'deleteElements', elementIds });
  if (first.committed) return first;
  expect(first.impact, JSON.stringify(first.diagnostics)).toBeDefined();
  return ok(state, { type: 'deleteElements', elementIds, confirmedImpactHash: computeImpactHash(first.impact!) });
}

/** The semantic part of the repository (what undo must restore and save must preserve). */
function semantic(repo: SysmlRepository) {
  return {
    packages: repo.packages,
    diagrams: repo.diagrams,
    definitions: repo.definitions,
    usages: repo.usages,
    connectors: repo.connectors,
    relationships: repo.relationships,
    requirements: repo.requirements,
    verificationCases: repo.verificationCases,
    actors: repo.actors,
    subjects: repo.subjects,
    useCases: repo.useCases,
    extensionPoints: repo.extensionPoints,
  };
}
const snap = (repo: SysmlRepository) => JSON.parse(JSON.stringify(semantic(repo)));

const errors = (r: { diagnostics: { severity: string }[] }) => r.diagnostics.filter(d => d.severity === 'error');

/** A small model: Model ⊃ A ⊃ A1 ⊃ A11; Model ⊃ B; blocks in A and B; a package diagram owned by the Model. */
function fixture(): SysmlGatewayState {
  const s = createSysmlGatewayState(createEmptyRepository());
  ok(s, { type: 'createElement', element: createPackage({ id: 'A', name: 'A', ownerId: 'model' }) });
  ok(s, { type: 'createElement', element: createPackage({ id: 'A1', name: 'A1', ownerId: 'A' }) });
  ok(s, { type: 'createElement', element: createPackage({ id: 'A11', name: 'A11', ownerId: 'A1' }) });
  ok(s, { type: 'createElement', element: createPackage({ id: 'B', name: 'B', ownerId: 'model' }) });
  ok(s, { type: 'createElement', element: createBlock({ id: 'blkA', name: 'Engine', ownerId: 'A1' }) });
  ok(s, { type: 'createElement', element: createBlock({ id: 'blkB', name: 'Vehicle', ownerId: 'B' }) });
  ok(s, { type: 'createElement', element: createRequirement({ id: 'reqA', name: 'Mass', ownerId: 'A', text: 'm < 10 kg' }) });
  ok(s, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'pd', name: 'Packages', ownerId: 'model', diagramKind: 'package' }) });
  return s;
}

const rel = (id: string, tool: Parameters<typeof buildPackageRelationship>[1], sourceId: string, targetId: string, extra: Partial<SysmlRelationship> = {}) =>
  ({ ...buildPackageRelationship(id, tool, sourceId, targetId), ...extra });

/** Asserts a command is refused, explains why, and leaves the model as it was. */
function refused(state: SysmlGatewayState, command: SysmlEditorCommand) {
  const before = snap(state.repository);
  const revision = state.repository.revision;
  const r = run(state, command);
  expect(r.committed).toBe(false);
  expect(errors(r).length, 'a refusal carries an error diagnostic').toBeGreaterThan(0);
  expect(state.repository.revision).toBe(revision);
  expect(snap(state.repository)).toEqual(before);
  return r;
}

// ---------------------------------------------------------------- 1. containment

describe('UML 2.5 §12.2 Package containment and namespaces', () => {
  it('§12.4.5 nested Packages: a Package owned by a Package is legal and its namespace is the owner path', () => {
    const s = fixture();
    expect(s.repository.packages.A11.ownerId).toBe('A1');
    expect(s.repository.packages.A11.namespace).toEqual(['A', 'A1']);
    expect(s.repository.definitions.blkA.namespace).toEqual(['A', 'A1']);
  });

  it('§12.4.6 Model is the root: the root package exists and has no owner', () => {
    const s = fixture();
    expect(s.repository.packages.model).toBeDefined();
    expect(s.repository.packages.model.ownerId || undefined).toBeUndefined();
  });

  it('§12.4.6 the root Model cannot be moved into a Package', () => {
    refused(fixture(), { type: 'moveElements', elementIds: ['model'], targetOwnerId: 'A' });
  });

  it('§7.4.3 ownership is acyclic: a Package cannot be moved into itself', () => {
    refused(fixture(), { type: 'moveElements', elementIds: ['A'], targetOwnerId: 'A' });
  });

  it('§7.4.3 ownership is acyclic: a Package cannot be moved into its own descendant', () => {
    refused(fixture(), { type: 'moveElements', elementIds: ['A'], targetOwnerId: 'A11' });
  });

  it('§12.2 a Package created with a missing owner is rejected', () => {
    refused(fixture(), { type: 'createElement', element: createPackage({ id: 'X', name: 'X', ownerId: 'nowhere' }) });
  });

  it('§12.2 a Package cannot be owned by a Block (Package is owned only by a Package)', () => {
    refused(fixture(), { type: 'createElement', element: createPackage({ id: 'X', name: 'X', ownerId: 'blkA' }) });
  });

  it('§7.8.12 Namespace: two Blocks with the same name in one Package are not distinguishable → rejected', () => {
    refused(fixture(), { type: 'createElement', element: createBlock({ id: 'dup', name: 'Engine', ownerId: 'A1' }) });
  });

  it('§7.8.12 Namespace: two Packages with the same name in one Package are not distinguishable → rejected', () => {
    refused(fixture(), { type: 'createElement', element: createPackage({ id: 'dupPkg', name: 'A1', ownerId: 'A' }) });
  });

  it('§7.8.12 Namespace: the same Block name in different Packages is legal', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: createBlock({ id: 'blk2', name: 'Engine', ownerId: 'B' }) });
  });

  it('§7.8.12 Namespace: renaming a Block to a sibling name is rejected', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: createBlock({ id: 'blk3', name: 'Gearbox', ownerId: 'A1' }) });
    refused(s, { type: 'updateElement', elementId: 'blk3', patch: { name: 'Engine' } });
  });

  it('§7.8.12 Namespace: moving a Block into a Package that already has a same-named Block is rejected', () => {
    // Fixture written with correct qualified names (independent of the create-time namespace defect).
    const repo = createEmptyRepository();
    repo.packages.A = { ...createPackage({ id: 'A', name: 'A', ownerId: 'model' }), namespace: [] };
    repo.packages.B = { ...createPackage({ id: 'B', name: 'B', ownerId: 'model' }), namespace: [] };
    repo.definitions.e1 = { ...createBlock({ id: 'e1', name: 'Engine', ownerId: 'A' }), namespace: ['A'] };
    repo.definitions.e2 = { ...createBlock({ id: 'e2', name: 'Engine', ownerId: 'B' }), namespace: ['B'] };
    expect(errors(validateSysmlRepository(repo))).toEqual([]);
    refused(createSysmlGatewayState(repo), { type: 'moveElements', elementIds: ['e2'], targetOwnerId: 'A' });
  });

  it('§7.8.9 qualifiedName: moving a Package updates the namespace path of the Package and everything it owns', () => {
    const s = fixture();
    ok(s, { type: 'moveElements', elementIds: ['A1'], targetOwnerId: 'B' });
    expect(s.repository.packages.A1.ownerId).toBe('B');
    expect(s.repository.packages.A1.namespace).toEqual(['B']);
    expect(s.repository.packages.A11.namespace).toEqual(['B', 'A1']);
    expect(s.repository.definitions.blkA.namespace).toEqual(['B', 'A1']);
  });

  it('§7.8.9 qualifiedName: renaming a Package updates the namespace path of its members', () => {
    const s = fixture();
    ok(s, { type: 'updateElement', elementId: 'A1', patch: { name: 'Propulsion' } });
    expect(s.repository.packages.A1.name).toBe('Propulsion');
    expect(s.repository.definitions.blkA.namespace).toEqual(['A', 'Propulsion']);
    expect(s.repository.packages.A11.namespace).toEqual(['A', 'Propulsion']);
  });

  it('§12.2 moving a Block and a Requirement into another Package changes only ownership', () => {
    const s = fixture();
    ok(s, { type: 'moveElements', elementIds: ['blkA', 'reqA'], targetOwnerId: 'B' });
    expect(s.repository.definitions.blkA.ownerId).toBe('B');
    expect(s.repository.requirements.reqA.ownerId).toBe('B');
    expect(s.repository.definitions.blkA.namespace).toEqual(['B']);
  });

  it('§12.2 a Package cannot be moved under a Block (only a Package owns a Package)', () => {
    refused(fixture(), { type: 'moveElements', elementIds: ['A11'], targetOwnerId: 'blkB' });
  });
});

// ---------------------------------------------------------------- 2. imports and merge

describe('UML 2.5 §7.4.4 PackageImport / §7.8.10 ElementImport / §12.2.3 PackageMerge', () => {
  it('§7.8.11 PackageImport public («import») between two Packages is legal and keeps its roles', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: rel('pi', 'packageImport', 'B', 'A') });
    expect(s.repository.relationships.pi).toMatchObject({ kind: 'packageImport', importingNamespaceId: 'B', importedPackageId: 'A', visibility: 'public' });
  });

  it('§7.8.11 PackageImport private («access») is legal and stored as visibility private', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: rel('pa', 'access', 'B', 'A') });
    expect(s.repository.relationships.pa).toMatchObject({ kind: 'packageImport', visibility: 'private' });
    expect(projectLegacyDiagram(s.repository).relationships.find(r => r.id === 'pa')?.label).toContain('«access»');
  });

  it('§7.8.11 PackageImport visibility other than public/private is rejected', () => {
    refused(fixture(), { type: 'createElement', element: rel('pv', 'packageImport', 'B', 'A', { visibility: 'protected' as never }) });
  });

  it('§7.8.11 a Package cannot import itself (importedPackage ≠ importingNamespace)', () => {
    refused(fixture(), { type: 'createElement', element: rel('self', 'packageImport', 'A', 'A') });
  });

  it('tool policy (Cameo): a Package importing its own ancestor is rejected — its members are already visible', () => {
    refused(fixture(), { type: 'createElement', element: rel('anc', 'packageImport', 'A11', 'A') });
  });

  it('tool policy (Cameo): a Package importing its own nested Package is rejected — the members are already owned', () => {
    refused(fixture(), { type: 'createElement', element: rel('own', 'packageImport', 'A', 'A1') });
  });

  it('§7.8.11 duplicate PackageImport of the same Package is rejected', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: rel('pi', 'packageImport', 'B', 'A') });
    refused(s, { type: 'createElement', element: rel('pi2', 'packageImport', 'B', 'A') });
  });

  it('§7.8.11 PackageImport target must be a Package (a Block is not)', () => {
    refused(fixture(), { type: 'createElement', element: rel('pb', 'packageImport', 'B', 'blkA') });
  });

  it('§7.8.11 PackageImport source must be a Namespace Package (a Requirement is not an importing package here)', () => {
    refused(fixture(), { type: 'createElement', element: rel('pr', 'packageImport', 'reqA', 'B') });
  });

  it('§7.8.10 ElementImport of a Block with an alias is legal and keeps the alias', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: rel('ei', 'elementImport', 'B', 'blkA', { alias: 'Motor' }) });
    expect(s.repository.relationships.ei).toMatchObject({ importingNamespaceId: 'B', importedElementId: 'blkA', alias: 'Motor', visibility: 'public' });
    expect(projectLegacyDiagram(s.repository).relationships.find(r => r.id === 'ei')?.label).toBe('«import» Motor');
  });

  it('§7.8.10 ElementImport with an empty alias is rejected', () => {
    refused(fixture(), { type: 'createElement', element: rel('ei', 'elementImport', 'B', 'blkA', { alias: '  ' }) });
  });

  it('§7.8.10 duplicate ElementImport (same element, same alias) is rejected', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: rel('ei', 'elementImport', 'B', 'blkA', { alias: 'Motor' }) });
    refused(s, { type: 'createElement', element: rel('ei2', 'elementImport', 'B', 'blkA', { alias: 'Motor' }) });
  });

  it('§7.8.10 a Package cannot element-import an element it already owns', () => {
    refused(fixture(), { type: 'createElement', element: rel('eio', 'elementImport', 'A1', 'blkA') });
  });

  it('§7.8.10 the imported element must be a PackageableElement (a diagram is not)', () => {
    refused(fixture(), { type: 'createElement', element: rel('eid', 'elementImport', 'B', 'pd') });
  });

  it('§12.2.3 PackageMerge between two Packages is legal', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: rel('pm', 'packageMerge', 'B', 'A') });
    expect(s.repository.relationships.pm).toMatchObject({ mergingPackageId: 'B', mergedPackageId: 'A' });
  });

  it('§12.2.3 a Package cannot merge itself', () => {
    refused(fixture(), { type: 'createElement', element: rel('pm', 'packageMerge', 'A', 'A') });
  });

  it('§12.2.3 PackageMerge cycles are rejected (B merges A, then A merges B)', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: rel('pm1', 'packageMerge', 'B', 'A') });
    refused(s, { type: 'createElement', element: rel('pm2', 'packageMerge', 'A', 'B') });
  });

  it('§12.2.3 PackageMerge endpoints must be Packages', () => {
    refused(fixture(), { type: 'createElement', element: rel('pmb', 'packageMerge', 'B', 'blkA') });
  });

  it('package relationships whose role fields disagree with source/target are rejected', () => {
    refused(fixture(), { type: 'createElement', element: { id: 'bad', kind: 'packageImport', sourceId: 'B', targetId: 'A', importingNamespaceId: 'A', importedPackageId: 'B', visibility: 'public' } });
  });

  it('undo of a PackageImport removes it; redo restores it', () => {
    const s = fixture();
    const before = snap(s.repository);
    ok(s, { type: 'createElement', element: rel('pi', 'packageImport', 'B', 'A') });
    const after = snap(s.repository);
    ok(s, { type: 'undo' });
    expect(snap(s.repository)).toEqual(before);
    ok(s, { type: 'redo' });
    expect(snap(s.repository)).toEqual(after);
  });
});

// ---------------------------------------------------------------- 3. dependency and allocate

describe('UML 2.5 §7.8.4 Dependency and SysML 1.6 §15.3.2.1 «allocate»', () => {
  it('§7.8.4 Dependency Package → Package is legal', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: { id: 'd1', kind: 'dependency', sourceId: 'B', targetId: 'A' } });
  });

  it('§7.8.4 Dependency Block → Package is legal', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: { id: 'd2', kind: 'dependency', sourceId: 'blkB', targetId: 'A' } });
  });

  it('§7.8.4 Dependency Block → Requirement is legal', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: { id: 'd3', kind: 'dependency', sourceId: 'blkB', targetId: 'reqA' } });
  });

  it('§7.8.4 Dependency Block → Block is legal', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: { id: 'd4', kind: 'dependency', sourceId: 'blkB', targetId: 'blkA' } });
  });

  it('§7.8.4 a Dependency to a missing element is rejected', () => {
    refused(fixture(), { type: 'createElement', element: { id: 'd5', kind: 'dependency', sourceId: 'blkB', targetId: 'ghost' } });
  });

  it('§7.8.4 a Dependency from an element to itself is rejected (tool policy, Cameo forbids self dependency)', () => {
    refused(fixture(), { type: 'createElement', element: { id: 'd6', kind: 'dependency', sourceId: 'A', targetId: 'A' } });
  });

  it('SysML §15.3.2.1 «allocate» Block → Block is legal', () => {
    const s = fixture();
    ok(s, buildCreateAllocationCommand(s.repository, 'blkB', 'blkA'));
    expect(Object.values(s.repository.relationships).some(r => r.kind === 'allocation' && r.sourceId === 'blkB' && r.targetId === 'blkA')).toBe(true);
  });

  it('SysML §15.3.2.1 «allocate» Activity → Block is legal', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: createActivity({ id: 'act', name: 'Propel', ownerId: 'A' }) });
    ok(s, buildCreateAllocationCommand(s.repository, 'act', 'blkB'));
  });

  it('SysML §15.3.2.1 «allocate» Block → Package is legal (Allocate ends are NamedElements; Cameo allows it)', () => {
    const s = fixture();
    const r = run(s, buildCreateAllocationCommand(s.repository, 'blkB', 'A'));
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
  });
});

// ---------------------------------------------------------------- 4. package diagram content

describe('UML 2.5 §12.3.4 Package diagram content', () => {
  it('shows Packages, Blocks and Requirements on a Package diagram', () => {
    const s = fixture();
    ok(s, { type: 'addToDiagram', diagramId: 'pd', elementIds: ['A', 'B', 'blkA', 'reqA'] });
    expect(s.diagramPresentations!.pd.elementIds).toEqual(expect.arrayContaining(['A', 'B', 'blkA', 'reqA']));
  });

  it('shows another diagram as a shortcut, never the diagram itself', () => {
    const s = fixture();
    ok(s, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'bdd', name: 'Structure', ownerId: 'A', diagramKind: 'bdd' }) });
    ok(s, { type: 'addToDiagram', diagramId: 'pd', elementIds: ['bdd'] });
    refused(s, { type: 'addToDiagram', diagramId: 'pd', elementIds: ['pd'] });
  });

  it('a relationship whose both ends are shown is displayed with them', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: rel('pi', 'packageImport', 'B', 'A') });
    ok(s, { type: 'addToDiagram', diagramId: 'pd', elementIds: ['A', 'B'] });
    expect(projectLegacyDiagram(s.repository, s.coordinates, s.diagramPresentations!, 'pd').relationships.map(r => r.id)).toContain('pi');
  });

  it('a relationship with only one end shown is not drawn', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: rel('pi', 'packageImport', 'B', 'A') });
    ok(s, { type: 'addToDiagram', diagramId: 'pd', elementIds: ['A'] });
    expect(projectLegacyDiagram(s.repository, s.coordinates, s.diagramPresentations!, 'pd').relationships.map(r => r.id)).not.toContain('pi');
  });

  it('addToDiagram of an element that does not exist is rejected', () => {
    refused(fixture(), { type: 'addToDiagram', diagramId: 'pd', elementIds: ['ghost'] });
  });

  for (const mode of ['direct', 'packages', 'packageable', 'recursive'] as const) {
    it(`showPackageContents(${mode}) is presentation only: ownership and the semantic model are unchanged`, () => {
      const s = fixture();
      ok(s, { type: 'addToDiagram', diagramId: 'pd', elementIds: ['A'] });
      const before = snap(s.repository);
      ok(s, { type: 'showPackageContents', diagramId: 'pd', packageId: 'A', mode });
      expect(snap(s.repository)).toEqual(before);
      expect(s.diagramPresentations!.pd.elementIds.length).toBeGreaterThan(1);
    });
  }

  it('showPackageContents(direct) shows the direct members only, (recursive) shows nested ones too', () => {
    const s = fixture();
    const direct = run(s, { type: 'showPackageContents', diagramId: 'pd', packageId: 'A', mode: 'direct' });
    expect(direct.diagramPresentations.pd.elementIds).toEqual(expect.arrayContaining(['A1', 'reqA']));
    expect(direct.diagramPresentations.pd.elementIds).not.toContain('A11');
    const s2 = fixture();
    const recursive = run(s2, { type: 'showPackageContents', diagramId: 'pd', packageId: 'A', mode: 'recursive' });
    expect(recursive.diagramPresentations.pd.elementIds).toEqual(expect.arrayContaining(['A1', 'A11', 'blkA', 'reqA']));
  });

  it('removeFromDiagram never deletes the element', () => {
    const s = fixture();
    ok(s, { type: 'addToDiagram', diagramId: 'pd', elementIds: ['A', 'blkA'] });
    const before = snap(s.repository);
    ok(s, { type: 'removeFromDiagram', diagramId: 'pd', elementIds: ['A', 'blkA'] });
    expect(s.diagramPresentations!.pd.elementIds).not.toContain('A');
    expect(s.repository.packages.A).toBeDefined();
    expect(s.repository.definitions.blkA).toBeDefined();
    expect(snap(s.repository)).toEqual(before);
  });

  it('removeFromDiagram of a relationship hides it but keeps it in the model', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: rel('pi', 'packageImport', 'B', 'A') });
    ok(s, { type: 'addToDiagram', diagramId: 'pd', elementIds: ['A', 'B'] });
    ok(s, { type: 'removeFromDiagram', diagramId: 'pd', elementIds: ['pi'] });
    expect(s.repository.relationships.pi).toBeDefined();
    expect(projectLegacyDiagram(s.repository, s.coordinates, s.diagramPresentations!, 'pd').relationships.map(r => r.id)).not.toContain('pi');
  });
});

// ---------------------------------------------------------------- 5. deletion

describe('Deletion (cross-cutting; UML 2.5 §7.4.3 ownership: deleting an owner deletes what it owns)', () => {
  it('deleting a Package with contents without the confirmed hash is refused with an impact and changes nothing', () => {
    const s = fixture();
    const before = snap(s.repository);
    const r = run(s, { type: 'deleteElements', elementIds: ['A'] });
    expect(r.committed).toBe(false);
    expect(r.impact).toBeDefined();
    expect(r.impact!.deletedElementIds).toEqual(expect.arrayContaining(['A', 'A1', 'A11', 'blkA', 'reqA']));
    expect(snap(s.repository)).toEqual(before);
  });

  it('deleting a Package with a wrong hash is refused', () => {
    const s = fixture();
    const r = run(s, { type: 'deleteElements', elementIds: ['A'], confirmedImpactHash: 'deadbeef' });
    expect(r.committed).toBe(false);
    expect(s.repository.packages.A).toBeDefined();
  });

  it('previewDeletionImpact gives the same impact (and hash) as the gateway refusal', () => {
    const s = fixture();
    const preview = previewDeletionImpact(s.repository, ['A'], [], s.diagramPresentations);
    const r = run(s, { type: 'deleteElements', elementIds: ['A'] });
    expect(computeImpactHash(preview!)).toBe(computeImpactHash(r.impact!));
  });

  it('confirmed deletion of a Package removes all its contents transitively', () => {
    const s = fixture();
    confirmedDelete(s, ['A']);
    for (const id of ['A', 'A1', 'A11']) expect(s.repository.packages[id]).toBeUndefined();
    expect(s.repository.definitions.blkA).toBeUndefined();
    expect(s.repository.requirements.reqA).toBeUndefined();
    expect(s.repository.packages.B).toBeDefined();
  });

  it('confirmed deletion of a Package removes the relationships touching its contents', () => {
    const s = fixture();
    ok(s, { type: 'createElement', element: rel('pi', 'packageImport', 'B', 'A') });
    ok(s, { type: 'createElement', element: rel('ei', 'elementImport', 'B', 'blkA') });
    ok(s, { type: 'createElement', element: { id: 'sat', kind: 'satisfy', sourceId: 'blkB', targetId: 'reqA' } });
    ok(s, { type: 'createElement', element: { id: 'dep', kind: 'dependency', sourceId: 'blkB', targetId: 'blkA' } });
    const r = run(s, { type: 'deleteElements', elementIds: ['A'] });
    expect(r.impact!.removedRelationshipIds).toEqual(expect.arrayContaining(['pi', 'ei', 'sat', 'dep']));
    confirmedDelete(s, ['A']);
    for (const id of ['pi', 'ei', 'sat', 'dep']) expect(s.repository.relationships[id]).toBeUndefined();
    const ids = new Set([...Object.keys(s.repository.packages), ...Object.keys(s.repository.definitions), ...Object.keys(s.repository.requirements)]);
    for (const r2 of Object.values(s.repository.relationships)) {
      expect(ids.has(r2.sourceId) && ids.has(r2.targetId), `dangling ${r2.id}`).toBe(true);
    }
  });

  it('confirmed deletion of a Package removes its presentations from diagrams', () => {
    const s = fixture();
    ok(s, { type: 'addToDiagram', diagramId: 'pd', elementIds: ['A', 'blkA', 'B'] });
    confirmedDelete(s, ['A']);
    expect(s.diagramPresentations!.pd.elementIds).toEqual(['B']);
  });

  it('deleting a Block that types parts elsewhere lists those parts in the impact', () => {
    const s = fixture();
    ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'blkB', propertyKind: 'part', typeId: 'blkA', name: 'engine', featureId: 'p-eng' } });
    const r = run(s, { type: 'deleteElements', elementIds: ['blkA'] });
    expect(r.committed).toBe(false);
    expect(r.impact).toBeDefined();
    const listed = [...r.impact!.unresolvedUsageIds, ...r.impact!.deletedElementIds, ...(r.impact!.affectedPresentationIds ?? [])];
    expect(listed.some(id => id.includes('p-eng'))).toBe(true);
  });

  it('after deleting a Block no property keeps a dangling typeId to it', () => {
    const s = fixture();
    ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'blkB', propertyKind: 'part', typeId: 'blkA', name: 'engine', featureId: 'p-eng' } });
    confirmedDelete(s, ['blkA']);
    const owners = Object.values(s.repository.definitions).filter((d): d is BlockDefinition => d.kind === 'block');
    for (const b of owners) for (const p of b.properties) expect(p.typeId, `${b.id}.${p.id}`).not.toBe('blkA');
    expect(errors(validateSysmlRepository(s.repository))).toEqual([]);
  });

  it('deleting a missing element is rejected', () => {
    refused(fixture(), { type: 'deleteElements', elementIds: ['ghost'] });
  });

  it('the root Model cannot be deleted', () => {
    const s = fixture();
    const r = run(s, { type: 'deleteElements', elementIds: ['model'] });
    if (!r.committed && r.impact) {
      const again = run(s, { type: 'deleteElements', elementIds: ['model'], confirmedImpactHash: computeImpactHash(r.impact) });
      expect(again.committed).toBe(false);
    } else expect(r.committed).toBe(false);
    expect(s.repository.packages.model).toBeDefined();
  });
});

// ---------------------------------------------------------------- 6. undo / redo

describe('Undo / redo restore the exact prior model', () => {
  const cases: Array<[string, (s: SysmlGatewayState) => void]> = [
    ['createElement Block', s => ok(s, { type: 'createElement', element: createBlock({ id: 'nb', name: 'New', ownerId: 'B' }) })],
    ['createElement Package', s => ok(s, { type: 'createElement', element: createPackage({ id: 'np', name: 'New', ownerId: 'A' }) })],
    ['createElement relationship (dependency)', s => ok(s, { type: 'createElement', element: { id: 'nd', kind: 'dependency', sourceId: 'blkB', targetId: 'blkA' } })],
    ['moveElements Package', s => ok(s, { type: 'moveElements', elementIds: ['A1'], targetOwnerId: 'B' })],
    ['updateElement rename Package', s => ok(s, { type: 'updateElement', elementId: 'A1', patch: { name: 'Renamed' } })],
    ['updateElement rename Block', s => ok(s, { type: 'updateElement', elementId: 'blkA', patch: { name: 'Motor' } })],
    ['deleteElements Package (confirmed)', s => { confirmedDelete(s, ['A']); }],
  ];
  for (const [name, mutate] of cases) {
    it(`undo of ${name} restores the prior repository; redo re-applies it`, () => {
      const s = fixture();
      ok(s, { type: 'createElement', element: { id: 'sat', kind: 'satisfy', sourceId: 'blkB', targetId: 'reqA' } });
      const before = snap(s.repository);
      mutate(s);
      const after = snap(s.repository);
      expect(after).not.toEqual(before);
      ok(s, { type: 'undo' });
      expect(snap(s.repository)).toEqual(before);
      ok(s, { type: 'redo' });
      expect(snap(s.repository)).toEqual(after);
    });
  }

  it('undo of a Package deletion restores its diagram presentations', () => {
    const s = fixture();
    ok(s, { type: 'addToDiagram', diagramId: 'pd', elementIds: ['A', 'blkA', 'B'] });
    const before = JSON.parse(JSON.stringify(s.diagramPresentations!.pd.elementIds));
    confirmedDelete(s, ['A']);
    ok(s, { type: 'undo' });
    expect(s.diagramPresentations!.pd.elementIds).toEqual(before);
  });
});

// ---------------------------------------------------------------- 7. persistence round trip

/** Builds a model with every SysML element kind ADIA supports, through the editor's commands. */
function richModel(): SysmlGatewayState {
  const s = fixture();
  // Blocks with part / reference / value properties and ports
  ok(s, { type: 'createElement', element: createBlock({ id: 'wheel', name: 'Wheel', ownerId: 'B' }) });
  ok(s, { type: 'createElement', element: createBlock({ id: 'driverB', name: 'Driver', ownerId: 'B' }) });
  ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'blkB', propertyKind: 'part', typeId: 'blkA', name: 'engine', featureId: 'p-eng' } });
  ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'blkB', propertyKind: 'part', typeId: 'wheel', name: 'wheel', featureId: 'p-whl' } });
  ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'blkB', propertyKind: 'reference', typeId: 'driverB', name: 'driver', featureId: 'r-drv' } });
  ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'blkB', propertyKind: 'value', name: 'mass', featureId: 'v-mass' } });
  ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'port', ownerBlockId: 'blkA', portKind: 'umlPort', name: 'shaft', featureId: 'po-eng' } });
  ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'port', ownerBlockId: 'wheel', portKind: 'umlPort', name: 'hub', featureId: 'po-whl' } });
  // Connector between the two part ports
  const conn = buildCreateIbdConnectorCommand(s.repository, {
    contextId: 'blkB', connectorId: 'c1',
    source: { occurrenceId: 'p-eng', portDefinitionId: 'po-eng' },
    target: { occurrenceId: 'p-whl', portDefinitionId: 'po-whl' },
  });
  expect(conn.ok, JSON.stringify(conn.diagnostics)).toBe(true);
  ok(s, conn.command!);
  // Generalization and composition association
  ok(s, { type: 'createElement', element: createBlock({ id: 'diesel', name: 'Diesel', ownerId: 'A1' }) });
  ok(s, { type: 'createElement', element: { id: 'gen', kind: 'generalization', sourceId: 'diesel', targetId: 'blkA' } });
  // Requirements: containment, satisfy, deriveReqt, verify
  ok(s, { type: 'createElement', element: createRequirement({ id: 'reqTop', name: 'Top', ownerId: 'A', text: 'top' }) });
  ok(s, { type: 'createElement', element: createRequirement({ id: 'reqDer', name: 'Derived', ownerId: 'A', text: 'derived' }) });
  ok(s, { type: 'createElement', element: { id: 'rc', kind: 'requirementContainment', sourceId: 'reqTop', targetId: 'reqA' } });
  ok(s, { type: 'createElement', element: { id: 'sat', kind: 'satisfy', sourceId: 'blkB', targetId: 'reqA' } });
  ok(s, { type: 'createElement', element: { id: 'der', kind: 'deriveReqt', sourceId: 'reqDer', targetId: 'reqTop' } });
  ok(s, { type: 'createElement', element: createVerificationCase({ id: 'tc', name: 'MassTest', ownerId: 'A' }) });
  ok(s, { type: 'createElement', element: { id: 'ver', kind: 'verify', sourceId: 'tc', targetId: 'reqA' } });
  // Use cases: actor, use cases, include, extend
  ok(s, { type: 'createElement', element: createActor({ id: 'act1', name: 'Operator', ownerId: 'B' }) });
  ok(s, { type: 'createElement', element: createUseCase({ id: 'ucBase', name: 'Drive', ownerId: 'B' }) });
  ok(s, { type: 'createElement', element: createUseCase({ id: 'ucInc', name: 'Start', ownerId: 'B' }) });
  ok(s, { type: 'createElement', element: createUseCase({ id: 'ucExt', name: 'Tow', ownerId: 'B' }) });
  ok(s, { type: 'createElement', element: { id: 'assoc', kind: 'useCaseAssociation', sourceId: 'act1', targetId: 'ucBase' } });
  const inc = buildCreateUseCaseRelationshipCommand(s.repository, { kind: 'include', sourceId: 'ucBase', targetId: 'ucInc' } as never);
  if (!inc.ok) throw new Error(JSON.stringify(inc.diagnostics));
  ok(s, inc.command);
  const ext = buildCreateUseCaseRelationshipCommand(s.repository, { kind: 'extend', sourceId: 'ucExt', targetId: 'ucBase', newExtensionPointName: 'breakdown' } as never);
  if (!ext.ok) throw new Error(JSON.stringify(ext.diagnostics));
  ok(s, ext.command);
  // Interaction with lifelines and messages
  ok(s, { type: 'createElement', element: createInteraction({ id: 'int1', name: 'StartUp', ownerId: 'B' }) });
  plan(s, buildAddLifelineCommand(s.repository, { interactionId: 'int1', name: 'drv', representsId: 'driverB', id: 'll1' }));
  plan(s, buildAddLifelineCommand(s.repository, { interactionId: 'int1', name: 'veh', representsId: 'blkB', id: 'll2' }));
  plan(s, buildAddInteractionMessageCommand(s.repository, { interactionId: 'int1', sort: 'asynchCall', sourceLifelineId: 'll1', targetLifelineId: 'll2', id: 'm1', name: 'start' } as never));
  // Package relationships
  ok(s, { type: 'createElement', element: rel('pi', 'packageImport', 'B', 'A') });
  ok(s, { type: 'createElement', element: rel('ei', 'elementImport', 'B', 'diesel', { alias: 'DieselEngine' }) });
  ok(s, { type: 'createElement', element: rel('pm', 'packageMerge', 'B', 'A1') });
  ok(s, { type: 'createElement', element: { id: 'dep', kind: 'dependency', sourceId: 'B', targetId: 'A' } });
  // Diagrams with presentations
  ok(s, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'bdd', name: 'Structure', ownerId: 'B', diagramKind: 'bdd' }) });
  ok(s, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'ibd', name: 'Vehicle IBD', ownerId: 'blkB', diagramKind: 'ibd', contextElementId: 'blkB' }) });
  ok(s, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'req', name: 'Reqs', ownerId: 'A', diagramKind: 'requirements' }) });
  ok(s, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'ucd', name: 'Use Cases', ownerId: 'B', diagramKind: 'useCase' }) });
  ok(s, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'sd', name: 'StartUp', ownerId: 'int1', diagramKind: 'sequence' }) });
  ok(s, { type: 'addToDiagram', diagramId: 'pd', elementIds: ['A', 'B', 'A1'], coordinates: { A: { x: 10, y: 10, width: 300, height: 200 }, B: { x: 400, y: 10, width: 300, height: 200 } } });
  ok(s, { type: 'addToDiagram', diagramId: 'bdd', elementIds: ['blkA', 'blkB', 'wheel', 'diesel'], coordinates: { blkA: { x: 20, y: 30 } } });
  ok(s, { type: 'addToDiagram', diagramId: 'req', elementIds: ['reqTop', 'reqA', 'reqDer', 'blkB', 'tc'] });
  ok(s, { type: 'addToDiagram', diagramId: 'ucd', elementIds: ['act1', 'ucBase', 'ucInc', 'ucExt'] });
  ok(s, { type: 'addToDiagram', diagramId: 'ibd', elementIds: ['p-eng', 'p-whl', 'c1'] });
  return s;
}

describe('Persistence: Save (buildCanonicalSysmlProjectPayload) → Open (loadCanonicalSysmlProject)', () => {
  it('a model with every supported SysML kind builds through the commands without validation errors', () => {
    const s = richModel();
    expect(errors(validateSysmlRepository(s.repository))).toEqual([]);
  });

  it('round trip preserves the semantic model exactly', () => {
    const s = richModel();
    const payload = buildCanonicalSysmlProjectPayload(s, { version: '1', projectName: 'Review' });
    const loaded = loadCanonicalSysmlProject(JSON.parse(JSON.stringify(payload)));
    expect(loaded.valid, JSON.stringify(errors(loaded))).toBe(true);
    expect(snap(loaded.repository)).toEqual(snap(s.repository));
  });

  it('round trip preserves every diagram presentation (element ids and bounds)', () => {
    const s = richModel();
    const payload = buildCanonicalSysmlProjectPayload(s, { version: '1', projectName: 'Review' });
    const loaded = loadCanonicalSysmlProject(JSON.parse(JSON.stringify(payload)));
    for (const [id, p] of Object.entries(s.diagramPresentations ?? {})) {
      expect(loaded.diagramPresentations[id]?.elementIds, id).toEqual(p.elementIds);
      for (const [eid, pres] of Object.entries(p.presentations)) {
        expect(loaded.diagramPresentations[id].presentations[eid]?.bounds, `${id}/${eid}`).toEqual(pres.bounds);
      }
    }
  });

  it('round trip keeps package relationship roles, visibility and alias', () => {
    const s = richModel();
    const loaded = loadCanonicalSysmlProject(JSON.parse(JSON.stringify(buildCanonicalSysmlProjectPayload(s, { version: '1', projectName: 'R' }))));
    expect(loaded.repository.relationships.pi).toMatchObject({ importingNamespaceId: 'B', importedPackageId: 'A', visibility: 'public' });
    expect(loaded.repository.relationships.ei).toMatchObject({ alias: 'DieselEngine', importedElementId: 'diesel' });
    expect(loaded.repository.relationships.pm).toMatchObject({ mergingPackageId: 'B', mergedPackageId: 'A1' });
  });

  it('save → open → save is byte-stable for the model (idempotent)', () => {
    const s = richModel();
    const p1 = buildCanonicalSysmlProjectPayload(s, { version: '1', projectName: 'R' });
    const l1 = loadCanonicalSysmlProject(JSON.parse(JSON.stringify(p1)));
    const p2 = buildCanonicalSysmlProjectPayload(createSysmlGatewayState(l1.repository, l1.coordinates, l1.diagramPresentations), { version: '1', projectName: 'R' });
    expect(p2.sysmlRepository).toEqual(p1.sysmlRepository);
    expect(p2.diagramPresentations).toEqual(p1.diagramPresentations);
  });

  for (const file of PROJECTS) {
    it(`${file}: open → save → open is stable (semantic model and presentations)`, () => {
      const project = JSON.parse(readFileSync(resolve(ROOT, file), 'utf8'));
      const context = { externalEndpoints: projectStateEndpoints(project.states ?? []) };
      const l1 = loadCanonicalSysmlProject(project, context);
      const state = createSysmlGatewayState(l1.repository, l1.coordinates, l1.diagramPresentations);
      const saved = buildCanonicalSysmlProjectPayload(state, { version: String(project.version ?? '1'), projectName: String(project.projectName ?? file) });
      const l2 = loadCanonicalSysmlProject(JSON.parse(JSON.stringify({ ...project, ...saved })), context);
      expect(l2.upgradeReport).toBeUndefined();
      expect(snap(l2.repository)).toEqual(snap(l1.repository));
      expect(JSON.parse(JSON.stringify(l2.diagramPresentations))).toEqual(JSON.parse(JSON.stringify(l1.diagramPresentations)));
    });
  }
});

// ---------------------------------------------------------------- 8. whole-model validation

describe('Whole-model validation of the user projects', () => {
  for (const file of PROJECTS) {
    it(`${file}: validateSysmlRepository reports no errors`, () => {
      const project = JSON.parse(readFileSync(resolve(ROOT, file), 'utf8'));
      const context = { externalEndpoints: projectStateEndpoints(project.states ?? []) };
      const loaded = loadCanonicalSysmlProject(project, context);
      const report = validateSysmlRepository(loaded.repository, context);
      const warnings = report.diagnostics.filter(d => d.severity === 'warning');
      // eslint-disable-next-line no-console
      console.info(`[package.review] ${file}: ${warnings.length} warnings ${JSON.stringify(warnings.map(w => `${w.code}:${w.elementId}`).slice(0, 40))}`);
      expect(errors(report)).toEqual([]);
      expect(loaded.interchangeReport.quarantinedRelationshipIds).toEqual([]);
      expect(loaded.interchangeReport.quarantinedConnectorIds).toEqual([]);
    });

    it(`${file}: §7.8.9 every stored namespace equals the owner chain (qualified names are consistent)`, () => {
      const project = JSON.parse(readFileSync(resolve(ROOT, file), 'utf8'));
      const repo = loadCanonicalSysmlProject(project, { externalEndpoints: projectStateEndpoints(project.states ?? []) }).repository;
      const mismatches: string[] = [];
      for (const collection of ['packages', 'definitions', 'requirements'] as const) {
        for (const el of Object.values(repo[collection]) as Array<{ id: string; ownerId?: string; namespace?: string[] }>) {
          if (el.id === 'model') continue;
          if (JSON.stringify(el.namespace ?? []) !== JSON.stringify(ownerChain(repo, el.ownerId))) mismatches.push(`${collection}/${el.id}`);
        }
      }
      expect(mismatches).toEqual([]);
    });
  }
});

/** Names of the owners from the Model (exclusive) down to `ownerId` (inclusive), UML §7.8.9 qualifiedName. */
function ownerChain(repo: SysmlRepository, ownerId: string | undefined): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  let current = ownerId;
  while (current && current !== 'model' && !seen.has(current)) {
    seen.add(current);
    const owner = repo.packages[current] ?? repo.definitions[current] ?? repo.requirements[current] ?? repo.useCases[current];
    if (!owner) break;
    names.unshift(owner.name);
    current = owner.ownerId;
  }
  return names;
}
