/**
 * SysML v1.6 final review — Requirements diagram (SysML 1.6 Clause 16).
 *
 * Expected outcomes come from SysML 1.6 §16 (Requirement, Copy, DeriveReqt, Refine, Satisfy, Trace, Verify,
 * TestCase) and UML 2.5.1, plus Cameo practice where the spec leaves tool policy open. The model is driven
 * the way the editor drives it: model-explorer factories + gateway commands (executeSysmlCommand), and the
 * canvas tool offering (getCanvasRelationshipKinds) / requirements diagram scope functions.
 */
import { describe, expect, it } from 'vitest';
import {
  computeImpactHash,
  createSysmlGatewayState,
  executeSysmlCommand,
  type SysmlCommandResult,
  type SysmlGatewayState,
} from '../../../services/sysmlCommandGateway';
import { createEmptyRepository, type RequirementDefinition, type SysmlRelationship, type SysmlRepository } from '../model';
import {
  createBlock,
  createPackage,
  createRequirement,
  createVerificationCase,
  createActivity,
} from '../../../features/modelExplorer/adapters/modelExplorerFactories';
import { getCanvasRelationshipKinds } from '../../../services/sysmlConnectionUi';
import { getRequirementsDiagramScope, REQUIREMENT_DIAGRAM_RELATIONSHIP_TYPES } from '../requirementsDiagramScope';
import { validateSysmlRepository } from '../validation';
import { deriveRequirementView } from '../requirements';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

type State = SysmlGatewayState;

function run(state: State, command: unknown): SysmlCommandResult {
  const r = executeSysmlCommand(state, command as never);
  if (r.committed) Object.assign(state, r);
  return r;
}

const codes = (r: { diagnostics: { code: string }[] }) => r.diagnostics.map(d => d.code);

function req(id: string, ownerId: string, requirementId: string, text = `${id} shall work`): RequirementDefinition {
  // The model-explorer factory, then the fields the requirement property panel edits.
  const base = createRequirement({ id, name: id, ownerId, text });
  return { ...base, requirementId, owner: 'alice' };
}

/** pkg Reqs { R1, R2, R3 }, pkg Design { Engine, Wheel, TC1 (test case), Act (activity) }. */
function fixture(): State {
  const state = createSysmlGatewayState(createEmptyRepository());
  const mustCommit = (cmd: unknown) => {
    const r = run(state, cmd);
    if (!r.committed) throw new Error(`fixture command failed: ${JSON.stringify(cmd)} -> ${codes(r).join(',')}`);
  };
  mustCommit({ type: 'createElement', element: createPackage({ id: 'reqs', name: 'Reqs', ownerId: 'model' }) });
  mustCommit({ type: 'createElement', element: createPackage({ id: 'design', name: 'Design', ownerId: 'model' }) });
  mustCommit({ type: 'createElement', element: req('R1', 'reqs', 'REQ-1', 'The system shall stop within 40 m.') });
  mustCommit({ type: 'createElement', element: req('R2', 'reqs', 'REQ-2', 'The brake shall apply 5 kN.') });
  mustCommit({ type: 'createElement', element: req('R3', 'reqs', 'REQ-3', 'The pedal shall travel 60 mm.') });
  mustCommit({ type: 'createElement', element: createBlock({ id: 'Engine', name: 'Engine', ownerId: 'design' }) });
  mustCommit({ type: 'createElement', element: createBlock({ id: 'Wheel', name: 'Wheel', ownerId: 'design' }) });
  mustCommit({ type: 'createElement', element: createVerificationCase({ id: 'TC1', name: 'BrakeTest', ownerId: 'design' }) });
  mustCommit({ type: 'createElement', element: createActivity({ id: 'Act', name: 'Brake', ownerId: 'design' }) });
  return state;
}

const rel = (id: string, kind: SysmlRelationship['kind'], sourceId: string, targetId: string): SysmlRelationship =>
  ({ id, kind, sourceId, targetId });

function createRel(state: State, id: string, kind: SysmlRelationship['kind'], sourceId: string, targetId: string) {
  return run(state, { type: 'createElement', element: rel(id, kind, sourceId, targetId) });
}

/** Illegal mutation: not committed, a diagnostic, repository untouched. */
function expectRejected(state: State, r: SysmlCommandResult, before: SysmlRepository) {
  expect(r.committed).toBe(false);
  expect(r.diagnostics.length).toBeGreaterThan(0);
  expect(state.repository).toBe(before);
  expect(state.repository.revision).toBe(before.revision);
}

function errorCodes(repo: SysmlRepository): string[] {
  return validateSysmlRepository(repo).diagnostics.filter(d => d.severity === 'error').map(d => d.code);
}

function deleteConfirmed(state: State, elementIds: string[]) {
  const proposed = executeSysmlCommand(state, { type: 'deleteElements', elementIds } as never);
  if (proposed.committed) { Object.assign(state, proposed); return { proposed, done: proposed }; }
  const done = run(state, { type: 'deleteElements', elementIds, confirmedImpactHash: computeImpactHash(proposed.impact!) });
  return { proposed, done };
}

const canvas = (state: State, sourceId: string, targetId: string) =>
  getCanvasRelationshipKinds(viewOf(state), sourceId, targetId, 'requirements');
function viewOf(state: State) {
  // createSysmlGatewayState does not return a view; a harmless rejected command does.
  const probe = executeSysmlCommand(state, { type: 'updateElement', elementId: '__none__', patch: {} } as never);
  return probe.view;
}

// ---------------------------------------------------------------------------
// §16.3.2.4 Requirement: id and text
// ---------------------------------------------------------------------------

describe('§16.3.2.4 Requirement — id and text properties', () => {
  it('a new Requirement carries the id and text properties (§16.3.2.4 attributes id: String, text: String)', () => {
    const state = fixture();
    const r1 = state.repository.requirements.R1;
    expect(r1.kind).toBe('requirement');
    expect(r1.requirementId).toBe('REQ-1');
    expect(r1.text).toBe('The system shall stop within 40 m.');
    expect(r1.ownerId).toBe('reqs');
  });

  it('the property panel edits id and text through updateElement; undo restores them', () => {
    const state = fixture();
    const before = state.repository;
    const r = run(state, { type: 'updateElement', elementId: 'R1', patch: { requirementId: 'REQ-10', text: 'New text' } });
    expect(r.committed).toBe(true);
    expect(state.repository.requirements.R1).toMatchObject({ requirementId: 'REQ-10', text: 'New text' });
    const u = run(state, { type: 'undo' });
    expect(u.committed).toBe(true);
    expect(state.repository.requirements.R1).toEqual(before.requirements.R1);
  });

  it('two requirements created from the model explorer get distinct ids (Cameo auto-numbers REQ ids)', () => {
    const a = createRequirement({ ownerId: 'model', existingNames: [] });
    const b = createRequirement({ ownerId: 'model', existingNames: [a.name], existingRequirementIds: [a.requirementId] });
    expect(a.requirementId).not.toBe('');
    expect(a.requirementId).not.toBe(b.requirementId);
  });

  it('requirement id uniqueness: validation reports a duplicate id in the model (tool policy; Cameo warns)', () => {
    const state = fixture();
    // Give R2 the same id as R1, as a user typing in the property panel would.
    const r = run(state, { type: 'updateElement', elementId: 'R2', patch: { requirementId: 'REQ-1' } });
    const reported = r.committed
      ? validateSysmlRepository(state.repository).diagnostics.map(d => d.code)
      : codes(r);
    expect(reported).toContain('DUPLICATE_REQUIREMENT_ID');
  });

  it('requirement id uniqueness is case/whitespace insensitive (REQ-1 vs " req-1 ")', () => {
    const state = fixture();
    const view = deriveRequirementView({
      ...state.repository,
      requirements: { ...state.repository.requirements, R2: { ...state.repository.requirements.R2, requirementId: ' req-1 ' } },
    });
    expect(view.diagnostics.map(d => d.code)).toContain('DUPLICATE_REQUIREMENT_ID');
  });
});

// ---------------------------------------------------------------------------
// §16.3.2.4 Requirement constraints: no attributes, no operations, no generalization, no associations
// ---------------------------------------------------------------------------

describe('§16.3.2.4 Requirement constraints [1]-[4]', () => {
  it('[1] ownedOperation must be empty / [2] ownedAttribute must be empty: a value property cannot be added to a Requirement', () => {
    const state = fixture();
    const before = state.repository;
    const r = run(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'R1', propertyKind: 'value', name: 'mass' } });
    expectRejected(state, r, before);
  });

  it('[2] ownedAttribute must be empty: a part property cannot be added to a Requirement', () => {
    const state = fixture();
    const before = state.repository;
    const r = run(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'R1', propertyKind: 'part', typeId: 'Engine', name: 'e' } });
    expectRejected(state, r, before);
  });

  it('[2] ownedAttribute must be empty: a port cannot be added to a Requirement', () => {
    const state = fixture();
    const before = state.repository;
    const r = run(state, { type: 'createOwnedPort', ownerBlockId: 'R1', portKind: 'proxy', name: 'p' });
    expectRejected(state, r, before);
  });

  it('[1] ownedOperation must be empty: updateElement cannot give a Requirement operations', () => {
    const state = fixture();
    const before = state.repository;
    const r = run(state, { type: 'updateElement', elementId: 'R1', patch: { operations: [{ id: 'op1', name: 'run', parameters: [] }] } });
    // Either rejected, or the key is not stored (the requirement has no operations field).
    if (r.committed) expect(state.repository.requirements.R1).not.toHaveProperty('operations');
    else expectRejected(state, r, before);
  });

  it('[3] a Requirement may not participate in a generalization (Requirement → Requirement)', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 'g1', 'generalization', 'R2', 'R1'), before);
  });

  it('[2] a Requirement may not participate in an association (Block — Requirement)', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 'a1', 'association', 'Engine', 'R1'), before);
  });

  it('a Requirement may not be a composition end (sub-requirements are containment, not composite parts)', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 'c1', 'composition', 'R1', 'R2'), before);
  });
});

// ---------------------------------------------------------------------------
// §16.3.2.4 nested requirements = containment (ownership)
// ---------------------------------------------------------------------------

describe('§16.3.2.4 Requirement containment (nesting is ownership)', () => {
  it('a Package owns Requirements (UML 2.5 §12.4.5 packagedElement)', () => {
    const state = fixture();
    const r = run(state, { type: 'createElement', element: req('R9', 'reqs', 'REQ-9') });
    expect(r.committed).toBe(true);
    expect(state.repository.requirements.R9.ownerId).toBe('reqs');
  });

  it('a Requirement can be created directly inside another Requirement (sub-requirement)', () => {
    const state = fixture();
    const r = run(state, { type: 'createElement', element: req('R1a', 'R1', 'REQ-1.1') });
    expect(r.committed).toBe(true);
    expect(state.repository.requirements.R1a.ownerId).toBe('R1');
    expect(errorCodes(state.repository)).not.toContain('MULTIPLE_REQUIREMENT_CONTAINERS');
  });

  it('the containment tool Requirement → sub-Requirement makes the parent the owner, one undo step reverts both', () => {
    const state = fixture();
    const before = state.repository;
    const r = createRel(state, 'cont1', 'requirementContainment', 'R1', 'R2');
    expect(r.committed).toBe(true);
    expect(state.repository.requirements.R2.ownerId).toBe('R1');
    run(state, { type: 'undo' });
    expect(state.repository.requirements.R2.ownerId).toBe('reqs');
    expect(state.repository.relationships.cont1).toBeUndefined();
    expect(Object.keys(state.repository.relationships)).toEqual(Object.keys(before.relationships));
  });

  it('moving a Requirement into a Requirement (explorer drag) reparents it', () => {
    const state = fixture();
    const r = run(state, { type: 'moveElements', elementIds: ['R2'], targetOwnerId: 'R1' });
    expect(r.committed).toBe(true);
    expect(state.repository.requirements.R2.ownerId).toBe('R1');
  });

  it('moving a sub-requirement from one parent to another keeps exactly one owner', () => {
    const state = fixture();
    run(state, { type: 'moveElements', elementIds: ['R3'], targetOwnerId: 'R1' });
    const r = run(state, { type: 'moveElements', elementIds: ['R3'], targetOwnerId: 'R2' });
    expect(r.committed).toBe(true);
    expect(state.repository.requirements.R3.ownerId).toBe('R2');
    const parents = Object.values(state.repository.relationships).filter(x => x.kind === 'requirementContainment' && x.targetId === 'R3');
    expect(parents.map(p => p.sourceId)).toEqual(['R2']);
  });

  it('moving a sub-requirement back to a Package removes its nesting', () => {
    const state = fixture();
    run(state, { type: 'moveElements', elementIds: ['R3'], targetOwnerId: 'R1' });
    const r = run(state, { type: 'moveElements', elementIds: ['R3'], targetOwnerId: 'reqs' });
    expect(r.committed).toBe(true);
    expect(state.repository.requirements.R3.ownerId).toBe('reqs');
    expect(Object.values(state.repository.relationships).filter(x => x.kind === 'requirementContainment')).toHaveLength(0);
  });

  it('a requirement has one owner: a second containment line to the same child is rejected (UML §7.2 one owner)', () => {
    const state = fixture();
    createRel(state, 'cont1', 'requirementContainment', 'R1', 'R3');
    const before = state.repository;
    const r = createRel(state, 'cont2', 'requirementContainment', 'R2', 'R3');
    // Either rejected, or the tool treats it as a move (Cameo: drawing a new containment reparents). Never two owners.
    if (r.committed) {
      const parents = Object.values(state.repository.relationships).filter(x => x.kind === 'requirementContainment' && x.targetId === 'R3');
      expect(parents).toHaveLength(1);
      expect(state.repository.requirements.R3.ownerId).toBe('R2');
    } else {
      expectRejected(state, r, before);
    }
  });

  it('containment self-loop (Requirement contains itself) is rejected', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 'self', 'requirementContainment', 'R1', 'R1'), before);
  });

  it('containment cycle via containment line (R1 ⊃ R2, then R2 ⊃ R1) is rejected', () => {
    const state = fixture();
    createRel(state, 'cont1', 'requirementContainment', 'R1', 'R2');
    const before = state.repository;
    expectRejected(state, createRel(state, 'cont2', 'requirementContainment', 'R2', 'R1'), before);
  });

  it('containment cycle via move (R1 into its own grandchild) is rejected', () => {
    const state = fixture();
    run(state, { type: 'moveElements', elementIds: ['R2'], targetOwnerId: 'R1' });
    run(state, { type: 'moveElements', elementIds: ['R3'], targetOwnerId: 'R2' });
    const before = state.repository;
    expectRejected(state, run(state, { type: 'moveElements', elementIds: ['R1'], targetOwnerId: 'R3' }), before);
  });

  it('containment line from a Block to a Requirement is rejected (both ends must be Requirements)', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 'bad', 'requirementContainment', 'Engine', 'R1'), before);
  });

  it('§16.3.2.4 [4] a Requirement cannot own a Block (nested classifier must be a «requirement») — create', () => {
    const state = fixture();
    const before = state.repository;
    const r = run(state, { type: 'createElement', element: createBlock({ id: 'Nested', name: 'Nested', ownerId: 'R1' }) });
    expectRejected(state, r, before);
  });

  it('§16.3.2.4 [4] a Requirement cannot own a Block — move', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, run(state, { type: 'moveElements', elementIds: ['Engine'], targetOwnerId: 'R1' }), before);
  });

  it('a Requirement cannot own a Package (UML: a Class does not own Packages)', () => {
    const state = fixture();
    const before = state.repository;
    const r = run(state, { type: 'createElement', element: createPackage({ id: 'subpkg', name: 'Sub', ownerId: 'R1' }) });
    expectRejected(state, r, before);
  });

  it('a Requirement cannot own a Package — move', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, run(state, { type: 'moveElements', elementIds: ['design'], targetOwnerId: 'R1' }), before);
  });
});

// ---------------------------------------------------------------------------
// §16.3.2.2 DeriveReqt
// ---------------------------------------------------------------------------

describe('§16.3.2.2 DeriveReqt', () => {
  it('derived Requirement (client) → original Requirement (supplier) is committed with the ends as drawn', () => {
    const state = fixture();
    const r = createRel(state, 'd1', 'deriveReqt', 'R2', 'R1');
    expect(r.committed).toBe(true);
    expect(state.repository.relationships.d1).toMatchObject({ kind: 'deriveReqt', sourceId: 'R2', targetId: 'R1' });
    expect(errorCodes(state.repository)).toEqual([]);
  });

  it('undo of a deriveReqt restores the prior model', () => {
    const state = fixture();
    const before = state.repository;
    createRel(state, 'd1', 'deriveReqt', 'R2', 'R1');
    run(state, { type: 'undo' });
    expect(state.repository.relationships).toEqual(before.relationships);
  });

  it('deriveReqt with a Block client is rejected (client must be a «requirement»)', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 'd1', 'deriveReqt', 'Engine', 'R1'), before);
  });

  it('deriveReqt with a Block supplier is rejected (supplier must be a «requirement»)', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 'd1', 'deriveReqt', 'R1', 'Engine'), before);
  });

  it('deriveReqt from a Requirement to itself is rejected', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 'd1', 'deriveReqt', 'R1', 'R1'), before);
  });

  it('a duplicate deriveReqt between the same ends is rejected', () => {
    const state = fixture();
    createRel(state, 'd1', 'deriveReqt', 'R2', 'R1');
    const before = state.repository;
    expectRejected(state, createRel(state, 'd2', 'deriveReqt', 'R2', 'R1'), before);
  });

  it('a derivation cycle (R2 derives R1, R1 derives R2) is rejected (a requirement cannot be derived from itself)', () => {
    const state = fixture();
    createRel(state, 'd1', 'deriveReqt', 'R2', 'R1');
    const before = state.repository;
    expectRejected(state, createRel(state, 'd2', 'deriveReqt', 'R1', 'R2'), before);
  });
});

// ---------------------------------------------------------------------------
// §16.3.2.6 Satisfy
// ---------------------------------------------------------------------------

describe('§16.3.2.6 Satisfy', () => {
  it('Block (client) satisfies Requirement (supplier) is committed', () => {
    const state = fixture();
    const r = createRel(state, 's1', 'satisfy', 'Engine', 'R1');
    expect(r.committed).toBe(true);
    expect(state.repository.relationships.s1).toMatchObject({ kind: 'satisfy', sourceId: 'Engine', targetId: 'R1' });
    expect(errorCodes(state.repository)).toEqual([]);
  });

  it('undo of a satisfy restores the prior model', () => {
    const state = fixture();
    const before = state.repository;
    createRel(state, 's1', 'satisfy', 'Engine', 'R1');
    run(state, { type: 'undo' });
    expect(state.repository.relationships).toEqual(before.relationships);
    expect(state.repository.revision).toBe(before.revision);
  });

  it('a part property (NamedElement) satisfies a Requirement', () => {
    const state = fixture();
    const f = run(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'Engine', propertyKind: 'part', typeId: 'Wheel', name: 'wheel', featureId: 'Engine_wheel' } });
    expect(f.committed).toBe(true);
    const partId = state.repository.definitions.Engine.kind === 'block'
      ? (state.repository.definitions.Engine as { properties: { id: string; name: string }[] }).properties.find(p => p.name === 'wheel')!.id
      : '';
    const r = createRel(state, 's1', 'satisfy', partId, 'R1');
    expect(r.committed).toBe(true);
  });

  it('an Activity (behaviour) satisfies a Requirement', () => {
    const state = fixture();
    expect(createRel(state, 's1', 'satisfy', 'Act', 'R1').committed).toBe(true);
  });

  it('reversed satisfy (Requirement → Block) is rejected with INVALID_SATISFY_DIRECTION', () => {
    const state = fixture();
    const before = state.repository;
    const r = createRel(state, 's1', 'satisfy', 'R1', 'Engine');
    expectRejected(state, r, before);
    expect(codes(r)).toContain('INVALID_SATISFY_DIRECTION');
  });

  it('satisfy between two Requirements is rejected (a requirement does not satisfy a requirement; use deriveReqt)', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 's1', 'satisfy', 'R2', 'R1'), before);
  });

  it('satisfy whose supplier is a Block is rejected (supplier must be a «requirement»)', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 's1', 'satisfy', 'Engine', 'Wheel'), before);
  });

  it('a duplicate satisfy (same Block, same Requirement) is rejected', () => {
    const state = fixture();
    createRel(state, 's1', 'satisfy', 'Engine', 'R1');
    const before = state.repository;
    expectRejected(state, createRel(state, 's2', 'satisfy', 'Engine', 'R1'), before);
  });

  it('a Package is a NamedElement and may satisfy a Requirement (§16.3.2.6 client: NamedElement; Cameo allows)', () => {
    const state = fixture();
    // §16.3.2.6: "client: NamedElement". Packages are NamedElements.
    expect(createRel(state, 's1', 'satisfy', 'design', 'R1').committed).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// §16.3.2.8 Verify, §16.3.2.9 TestCase
// ---------------------------------------------------------------------------

describe('§16.3.2.8 Verify', () => {
  it('a TestCase (client) verifies a Requirement (supplier)', () => {
    const state = fixture();
    const r = createRel(state, 'v1', 'verify', 'TC1', 'R1');
    expect(r.committed).toBe(true);
    expect(state.repository.relationships.v1).toMatchObject({ kind: 'verify', sourceId: 'TC1', targetId: 'R1' });
    expect(errorCodes(state.repository)).toEqual([]);
  });

  it('undo of a verify restores the prior model', () => {
    const state = fixture();
    const before = state.repository;
    createRel(state, 'v1', 'verify', 'TC1', 'R1');
    run(state, { type: 'undo' });
    expect(state.repository.relationships).toEqual(before.relationships);
  });

  it('an Activity (behaviour realising a test case) verifies a Requirement', () => {
    const state = fixture();
    const r = createRel(state, 'v1', 'verify', 'Act', 'R1');
    expect(r.committed).toBe(true);
    expect(errorCodes(state.repository)).toEqual([]);
  });

  it('reversed verify (Requirement → TestCase) is rejected', () => {
    const state = fixture();
    const before = state.repository;
    const r = createRel(state, 'v1', 'verify', 'R1', 'TC1');
    expectRejected(state, r, before);
    expect(codes(r).some(c => c.includes('VERIFY') || c.includes('DIRECTION'))).toBe(true);
  });

  it('verify whose supplier is not a Requirement (TestCase → Block) is rejected', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 'v1', 'verify', 'TC1', 'Engine'), before);
  });

  it('§16.3.2.8 "a test case or other named element": a Block may verify a Requirement (Cameo allows any NamedElement)', () => {
    const state = fixture();
    expect(createRel(state, 'v1', 'verify', 'Engine', 'R1').committed).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// §16.3.2.5 Refine, §16.3.2.7 Trace
// ---------------------------------------------------------------------------

describe('§16.3.2.5 Refine', () => {
  it('a model element (Activity) refines a Requirement', () => {
    const state = fixture();
    const r = createRel(state, 'rf1', 'refine', 'Act', 'R1');
    expect(r.committed).toBe(true);
    expect(errorCodes(state.repository)).toEqual([]);
  });

  it('Requirement refines Requirement (both NamedElements) is legal; the canvas offers it so the gateway must accept it', () => {
    const state = fixture();
    const r = createRel(state, 'rf1', 'refine', 'R2', 'R1');
    expect(r.committed).toBe(true);
    expect(errorCodes(state.repository)).toEqual([]);
  });

  it('a Requirement refines a model element (Requirement → Activity) is legal per §16.3.2.5 (client/supplier any NamedElement)', () => {
    const state = fixture();
    expect(createRel(state, 'rf1', 'refine', 'R1', 'Act').committed).toBe(true);
  });

  it('refine from a Requirement to itself is rejected', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 'rf1', 'refine', 'R1', 'R1'), before);
  });
});

describe('§16.3.2.7 Trace', () => {
  it('Block → Requirement trace is committed', () => {
    const state = fixture();
    expect(createRel(state, 't1', 'trace', 'Engine', 'R1').committed).toBe(true);
    expect(errorCodes(state.repository)).toEqual([]);
  });

  it('Requirement → Block trace is committed (trace is direction-neutral in meaning)', () => {
    const state = fixture();
    expect(createRel(state, 't1', 'trace', 'R1', 'Engine').committed).toBe(true);
    expect(errorCodes(state.repository)).toEqual([]);
  });

  it('Requirement → Requirement trace is committed', () => {
    const state = fixture();
    expect(createRel(state, 't1', 'trace', 'R1', 'R2').committed).toBe(true);
  });

  it('a duplicate trace is rejected', () => {
    const state = fixture();
    createRel(state, 't1', 'trace', 'Engine', 'R1');
    const before = state.repository;
    expectRejected(state, createRel(state, 't2', 'trace', 'Engine', 'R1'), before);
  });
});

// ---------------------------------------------------------------------------
// §16.3.2.1 Copy
// ---------------------------------------------------------------------------

describe('§16.3.2.1 Copy', () => {
  it('copy (client) → master (supplier) between Requirements is committed', () => {
    const state = fixture();
    const r = createRel(state, 'cp1', 'copy', 'R2', 'R1');
    expect(r.committed).toBe(true);
    expect(state.repository.relationships.cp1).toMatchObject({ kind: 'copy', sourceId: 'R2', targetId: 'R1' });
  });

  it('copy with a Block end is rejected (both ends must be Requirements)', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 'cp1', 'copy', 'Engine', 'R1'), before);
  });

  it('copy from a Requirement to itself is rejected', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, createRel(state, 'cp1', 'copy', 'R1', 'R1'), before);
  });

  it("the copy's text equals the master's text once the «copy» exists (constraint [1]: text is a read-only copy)", () => {
    const state = fixture();
    createRel(state, 'cp1', 'copy', 'R2', 'R1');
    // The governance panel's "Synchronize from master" action, if the tool does not copy the text at creation.
    if (state.repository.requirements.R2.text !== state.repository.requirements.R1.text) {
      run(state, { type: 'synchronizeRequirementCopy', requirementId: 'R2' });
    }
    expect(state.repository.requirements.R2.text).toBe(state.repository.requirements.R1.text);
  });

  it("the copy's text is read-only: editing it to differ from the master is rejected", () => {
    const state = fixture();
    createRel(state, 'cp1', 'copy', 'R2', 'R1');
    if (state.repository.requirements.R2.text !== state.repository.requirements.R1.text) {
      run(state, { type: 'synchronizeRequirementCopy', requirementId: 'R2' });
    }
    const before = state.repository;
    expectRejected(state, run(state, { type: 'updateElement', elementId: 'R2', patch: { text: 'Edited copy' } }), before);
  });

  it('synchronising a copy only copies text; id, name and status stay the copy\'s own', () => {
    const state = fixture();
    run(state, { type: 'updateElement', elementId: 'R2', patch: { copiedFromId: 'R1' } });
    const r = run(state, { type: 'synchronizeRequirementCopy', requirementId: 'R2' });
    expect(r.committed).toBe(true);
    expect(state.repository.requirements.R2).toMatchObject({ text: 'The system shall stop within 40 m.', requirementId: 'REQ-2', name: 'R2' });
  });
});

// ---------------------------------------------------------------------------
// Suspect links (tool feature, Cameo "suspect links")
// ---------------------------------------------------------------------------

describe('Suspect links (tool feature)', () => {
  it("changing a requirement's text marks its satisfy link suspect", () => {
    const state = fixture();
    createRel(state, 's1', 'satisfy', 'Engine', 'R1');
    run(state, { type: 'updateElement', elementId: 'R1', patch: { text: 'The system shall stop within 35 m.' } });
    expect(state.repository.relationships.s1.suspect).toBe(true);
  });

  it("changing a requirement's text marks its verify link suspect", () => {
    const state = fixture();
    createRel(state, 'v1', 'verify', 'TC1', 'R1');
    run(state, { type: 'updateElement', elementId: 'R1', patch: { text: 'The system shall stop within 35 m.' } });
    expect(state.repository.relationships.v1.suspect).toBe(true);
  });

  it("changing only a requirement's name does not mark links suspect", () => {
    const state = fixture();
    createRel(state, 's1', 'satisfy', 'Engine', 'R1');
    run(state, { type: 'updateElement', elementId: 'R1', patch: { name: 'Stopping distance' } });
    expect(state.repository.relationships.s1.suspect ?? false).toBe(false);
  });

  it('clearSuspectLink clears the flag, records the validated revision and is undoable', () => {
    const state = fixture();
    createRel(state, 's1', 'satisfy', 'Engine', 'R1');
    // Make it suspect by the tool path if available; otherwise mark via a satisfy relationship update.
    run(state, { type: 'updateElement', elementId: 'R1', patch: { text: 'Changed' } });
    if (!state.repository.relationships.s1.suspect) run(state, { type: 'updateElement', elementId: 's1', patch: { suspect: true } });
    expect(state.repository.relationships.s1.suspect).toBe(true);
    const r = run(state, { type: 'clearSuspectLink', relationshipId: 's1' });
    expect(r.committed).toBe(true);
    expect(state.repository.relationships.s1.suspect).toBe(false);
    expect(state.repository.relationships.s1.lastValidatedRevision).toBeTypeOf('number');
    run(state, { type: 'undo' });
    expect(state.repository.relationships.s1.suspect).toBe(true);
  });

  it('clearSuspectLink on an unknown relationship is rejected and changes nothing', () => {
    const state = fixture();
    const before = state.repository;
    expectRejected(state, run(state, { type: 'clearSuspectLink', relationshipId: 'nope' }), before);
  });
});

// ---------------------------------------------------------------------------
// Requirements diagram scope
// ---------------------------------------------------------------------------

describe('Requirements diagram scope', () => {
  it('REQUIREMENT_DIAGRAM_RELATIONSHIP_TYPES holds the §16 relationships and not structural ones', () => {
    for (const k of ['satisfy', 'verify', 'refine', 'trace', 'deriveReqt', 'copy', 'requirementContainment'] as const) {
      expect(REQUIREMENT_DIAGRAM_RELATIONSHIP_TYPES.has(k)).toBe(true);
    }
    for (const k of ['generalization', 'association', 'composition', 'aggregation'] as const) {
      expect(REQUIREMENT_DIAGRAM_RELATIONSHIP_TYPES.has(k)).toBe(false);
    }
  });

  it('a requirements diagram shows the satisfying Block and the verifying TestCase with their links', () => {
    const state = fixture();
    createRel(state, 's1', 'satisfy', 'Engine', 'R1');
    createRel(state, 'v1', 'verify', 'TC1', 'R1');
    createRel(state, 'd1', 'deriveReqt', 'R2', 'R1');
    const view = viewOf(state);
    const scope = getRequirementsDiagramScope(view.blocks, view.relationships, undefined, ['R1', 'R2', 'Engine', 'TC1']);
    for (const id of ['R1', 'R2', 'Engine', 'TC1']) expect(scope.visibleBlockIds.has(id)).toBe(true);
    for (const id of ['s1', 'v1', 'd1']) expect(scope.visibleRelationshipIds.has(id)).toBe(true);
  });

  it('a requirements diagram does not show Block-to-Block structural relationships', () => {
    const state = fixture();
    const a = run(state, { type: 'createElement', element: rel('g1', 'generalization', 'Wheel', 'Engine') });
    expect(a.committed).toBe(true);
    createRel(state, 's1', 'satisfy', 'Engine', 'R1');
    const view = viewOf(state);
    const scope = getRequirementsDiagramScope(view.blocks, view.relationships, undefined, ['R1', 'Engine', 'Wheel']);
    expect(scope.visibleRelationshipIds.has('g1')).toBe(false);
    expect(scope.visibleRelationshipIds.has('s1')).toBe(true);
  });

  it('a link to an element not presented on the diagram is not drawn', () => {
    const state = fixture();
    createRel(state, 's1', 'satisfy', 'Engine', 'R1');
    const view = viewOf(state);
    const scope = getRequirementsDiagramScope(view.blocks, view.relationships, undefined, ['R1']);
    expect(scope.visibleBlockIds.has('Engine')).toBe(false);
    expect(scope.visibleRelationshipIds.has('s1')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Canvas tool offering on a requirements diagram
// ---------------------------------------------------------------------------

describe('Canvas relationship tools on a requirements diagram', () => {
  it('Requirement → Requirement offers deriveReqt, containment, refine, trace and copy', () => {
    const state = fixture();
    const kinds = canvas(state, 'R2', 'R1');
    for (const k of ['deriveReqt', 'requirementContainment', 'refine', 'trace', 'copy'] as const) expect(kinds).toContain(k);
  });

  it('Requirement → Requirement never offers generalization, composition, association, satisfy or verify', () => {
    const state = fixture();
    const kinds = canvas(state, 'R2', 'R1');
    for (const k of ['generalization', 'composition', 'association', 'aggregation', 'satisfy', 'verify'] as const) expect(kinds).not.toContain(k);
  });

  it('Block → Requirement offers satisfy, refine and trace', () => {
    const state = fixture();
    const kinds = canvas(state, 'Engine', 'R1');
    for (const k of ['satisfy', 'refine', 'trace'] as const) expect(kinds).toContain(k);
  });

  it('Block → Requirement never offers generalization, composition, deriveReqt, copy or containment', () => {
    const state = fixture();
    const kinds = canvas(state, 'Engine', 'R1');
    for (const k of ['generalization', 'composition', 'association', 'deriveReqt', 'copy', 'requirementContainment'] as const) expect(kinds).not.toContain(k);
  });

  it('Requirement → Block does not offer satisfy (reversed direction)', () => {
    const state = fixture();
    expect(canvas(state, 'R1', 'Engine')).not.toContain('satisfy');
  });

  it('TestCase → Requirement offers verify', () => {
    const state = fixture();
    expect(canvas(state, 'TC1', 'R1')).toContain('verify');
  });

  it('every kind the canvas offers for Requirement → Requirement is accepted by the gateway', () => {
    const offered = canvas(fixture(), 'R2', 'R1');
    const refused: string[] = [];
    for (const kind of offered) {
      const state = fixture();
      const k = (kind === 'derive' ? 'deriveReqt' : kind) as SysmlRelationship['kind'];
      const r = createRel(state, `x_${k}`, k, 'R2', 'R1');
      if (!r.committed) refused.push(`${k}:${codes(r).join('|')}`);
    }
    expect(refused).toEqual([]);
  });

  it('every kind the canvas offers for Activity → Requirement is accepted by the gateway', () => {
    const offered = canvas(fixture(), 'Act', 'R1');
    const refused: string[] = [];
    for (const kind of offered) {
      const state = fixture();
      const r = createRel(state, `x_${kind}`, kind as SysmlRelationship['kind'], 'Act', 'R1');
      if (!r.committed) refused.push(`${kind}:${codes(r).join('|')}`);
    }
    expect(refused).toEqual([]);
  });

  it('every kind the canvas offers for Block → Requirement is accepted by the gateway', () => {
    const offered = canvas(fixture(), 'Engine', 'R1');
    const refused: string[] = [];
    for (const kind of offered) {
      const state = fixture();
      const k = (kind === 'derive' ? 'deriveReqt' : kind) as SysmlRelationship['kind'];
      const r = createRel(state, `x_${k}`, k, 'Engine', 'R1');
      if (!r.committed) refused.push(`${k}:${codes(r).join('|')}`);
    }
    expect(refused).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Deleting a requirement
// ---------------------------------------------------------------------------

describe('Deleting a Requirement', () => {
  function withTree(): State {
    const state = fixture();
    run(state, { type: 'moveElements', elementIds: ['R2'], targetOwnerId: 'R1' });
    createRel(state, 's1', 'satisfy', 'Engine', 'R1');
    createRel(state, 'v1', 'verify', 'TC1', 'R2');
    createRel(state, 'd1', 'deriveReqt', 'R3', 'R2');
    return state;
  }

  it('deleting a requirement with sub-requirements and links needs a confirmed impact (not committed without the hash)', () => {
    const state = withTree();
    const before = state.repository;
    const r = executeSysmlCommand(state, { type: 'deleteElements', elementIds: ['R1'] } as never);
    expect(r.committed).toBe(false);
    expect(r.impact).toBeDefined();
    expect(state.repository).toBe(before);
  });

  it('the impact lists the sub-requirements and every relationship touching them', () => {
    const state = withTree();
    const r = executeSysmlCommand(state, { type: 'deleteElements', elementIds: ['R1'] } as never);
    const impact = r.impact!;
    expect([...impact.nestedRequirementIds, ...impact.deletedElementIds]).toContain('R2');
    for (const id of ['s1', 'v1', 'd1']) expect(impact.removedRelationshipIds).toContain(id);
  });

  it('a wrong confirmation hash is rejected and changes nothing', () => {
    const state = withTree();
    const before = state.repository;
    const r = run(state, { type: 'deleteElements', elementIds: ['R1'], confirmedImpactHash: 'not-the-hash' });
    // Not committed; the impact is presented again for confirmation (the tool's "diagnostic" for a stale hash).
    expect(r.committed).toBe(false);
    expect(r.impact).toBeDefined();
    expect(state.repository).toBe(before);
  });

  it('confirmed delete removes the requirement, its owned sub-requirements (UML: owned elements go with the owner) and their links', () => {
    const state = withTree();
    const { done } = deleteConfirmed(state, ['R1']);
    expect(done.committed).toBe(true);
    expect(state.repository.requirements.R1).toBeUndefined();
    expect(state.repository.requirements.R2).toBeUndefined();
    expect(state.repository.requirements.R3).toBeDefined();
    for (const id of ['s1', 'v1', 'd1']) expect(state.repository.relationships[id]).toBeUndefined();
    expect(state.repository.definitions.Engine).toBeDefined();
    expect(errorCodes(state.repository)).toEqual([]);
  });

  it('undo of a confirmed delete restores requirements and links', () => {
    const state = withTree();
    const before = state.repository;
    deleteConfirmed(state, ['R1']);
    run(state, { type: 'undo' });
    expect(state.repository.requirements).toEqual(before.requirements);
    expect(state.repository.relationships).toEqual(before.relationships);
  });
});
