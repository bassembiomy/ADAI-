/**
 * SysML v1.6 final review — Use Case and Sequence diagrams (behavioural acceptance).
 *
 * Expected outcomes come from UML 2.5.1 (Clause 18 Use Cases, Clause 17 Interactions,
 * Clause 10.3 Signals/Receptions) as reused by SysML 1.6 (Clause 16 "Use Cases" and
 * Clause 12 "Interactions"), and from Cameo practice — never from the current code.
 *
 * The model is driven the way the editor drives it: model-explorer factories, the
 * Use Case canvas command builders (sysmlUseCaseCommands) and the Sequence canvas
 * command builders (sysmlInteractionCommands), all executed by the command gateway.
 */
import { describe, expect, it } from 'vitest';
import {
  computeImpactHash,
  createSysmlGatewayState,
  executeSysmlCommand,
  type SysmlCommandResult,
  type SysmlEditorCommand,
  type SysmlGatewayState,
} from '../../../services/sysmlCommandGateway';
import { validateSysmlRepository } from '../validation';
import { loadRepository, serializeRepository } from '../persistence';
import {
  createEmptyRepository,
  type InteractionDefinition,
  type InteractionMessage,
  type SysmlRelationship,
  type SysmlRepository,
  type UseCaseRelationshipKind,
} from '../model';
import {
  createActor,
  createBlock,
  createDiagramDefinition,
  createInteraction,
  createPackage,
  createRequirement,
  createSignal,
  createSubject,
  createUseCase,
} from '../../../features/modelExplorer/adapters/modelExplorerFactories';
import {
  buildCreateExtensionPointCommand,
  buildCreateUseCaseRelationshipCommand,
  type UseCaseRelationshipInput,
} from '../../../services/sysmlUseCaseCommands';
import { USE_CASE_RELATIONSHIP_TOOLS, checkUseCaseConnection } from '../../../features/sysml/useCaseDiagramView';
import { actorGeneralizationIds } from '../useCases';
import {
  buildAddFragmentCommand,
  buildAddFragmentOperandCommand,
  buildAddInteractionMessageCommand,
  buildAddLifelineCommand,
  buildCreateInteractionFromContextCommand,
  buildMoveInteractionMessageCommand,
  buildRemoveLifelineCommand,
  buildSetOperandGuardCommand,
  type InteractionCommandPlan,
} from '../../../services/sysmlInteractionCommands';
import { orderedMessages } from '../interaction';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

function run(state: SysmlGatewayState, command: SysmlEditorCommand): SysmlCommandResult {
  const result = executeSysmlCommand(state, command as never);
  if (result.committed) Object.assign(state, result);
  return result;
}

/** JSON with object keys sorted, so a restored collection compares equal whatever its key order. */
function canon(value: unknown): string {
  const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map(k => [k, sort((v as Record<string, unknown>)[k])])) : v;
  return JSON.stringify(sort(value));
}

const errorsOf = (result: { diagnostics: Array<{ severity: string; code: string }> }) =>
  result.diagnostics.filter(d => d.severity === 'error');

function mustCommit(state: SysmlGatewayState, command: SysmlEditorCommand): SysmlCommandResult {
  const result = run(state, command);
  if (!result.committed) throw new Error(`expected commit, got ${errorsOf(result).map(d => d.code).join(',') || 'not committed'}`);
  return result;
}

/** Runs a gateway command that must be refused: not committed, an error diagnostic, repository unchanged. */
function expectRefused(state: SysmlGatewayState, command: SysmlEditorCommand): SysmlCommandResult {
  const before = state.repository;
  const revision = before.revision;
  const snapshot = JSON.stringify(before);
  const result = run(state, command);
  expect(result.committed).toBe(false);
  expect(errorsOf(result).length).toBeGreaterThan(0);
  expect(state.repository.revision).toBe(revision);
  expect(JSON.stringify(state.repository)).toBe(snapshot);
  return result;
}

/** Deletes through the gateway, confirming the impact the way the editor's dialog does. */
function deleteConfirmed(state: SysmlGatewayState, elementIds: string[]): SysmlCommandResult {
  const first = run(state, { type: 'deleteElements', elementIds });
  if (first.committed || !first.impact) return first;
  return run(state, { type: 'deleteElements', elementIds, confirmedImpactHash: computeImpactHash(first.impact) });
}

const UC_DIAGRAM = 'ucd';
const PKG = 'pkg';

/**
 * Use-case fixture, built with the explorer factories and the canvas `createAndPresent` command:
 * Package pkg (owns the Use Case Diagram) with Block System, Actors Pilot / Operator / Maintainer,
 * Use Cases Fly / Navigate / Refuel / Divert, Requirement R1 and Subject S (realised by System).
 */
function useCaseModel(): SysmlGatewayState {
  const state = createSysmlGatewayState(createEmptyRepository());
  mustCommit(state, { type: 'createElement', element: createPackage({ id: PKG, name: 'Ops', ownerId: 'model' }) });
  mustCommit(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: UC_DIAGRAM, name: 'Ops UC', ownerId: PKG, diagramKind: 'useCase' }) });
  mustCommit(state, { type: 'createElement', element: createBlock({ id: 'System', name: 'System', ownerId: PKG }) });
  const box = (x: number) => ({ x, y: 40, width: 120, height: 60 });
  for (const [id, name, x] of [['pilot', 'Pilot', 0], ['operator', 'Operator', 150], ['maint', 'Maintainer', 300]] as const) {
    mustCommit(state, { type: 'createAndPresent', element: createActor({ id, name, ownerId: PKG }), diagramId: UC_DIAGRAM, presentation: box(x) });
  }
  for (const [id, name, x] of [['fly', 'Fly', 500], ['nav', 'Navigate', 650], ['refuel', 'Refuel', 800], ['divert', 'Divert', 950]] as const) {
    mustCommit(state, { type: 'createAndPresent', element: createUseCase({ id, name, ownerId: PKG }), diagramId: UC_DIAGRAM, presentation: box(x) });
  }
  mustCommit(state, { type: 'createElement', element: createRequirement({ id: 'R1', name: 'R1', ownerId: PKG, text: 'Shall fly.' }) });
  mustCommit(state, { type: 'createAndPresent', element: createSubject({ id: 'S', name: 'System boundary', ownerId: PKG }), diagramId: UC_DIAGRAM, presentation: { x: 450, y: 0, width: 700, height: 400 } });
  return state;
}

/** The canvas path: plan with the builder, then execute it. A refused plan counts as "not committed". */
function connect(state: SysmlGatewayState, input: UseCaseRelationshipInput): { committed: boolean; codes: string[]; result?: SysmlCommandResult } {
  const plan = buildCreateUseCaseRelationshipCommand(state.repository, input);
  if (!plan.ok) return { committed: false, codes: plan.diagnostics.map(d => d.code) };
  const result = run(state, plan.command);
  return { committed: result.committed, codes: errorsOf(result).map(d => d.code), result };
}

const rel = (id: string, kind: UseCaseRelationshipKind | SysmlRelationship['kind'], sourceId: string, targetId: string, extra: Partial<SysmlRelationship> = {}): SysmlRelationship =>
  ({ id, kind, sourceId, targetId, ...extra }) as SysmlRelationship;

const relationshipsBetween = (repo: SysmlRepository, kind: string, sourceId: string, targetId: string) =>
  Object.values(repo.relationships).filter(r => r.kind === kind && r.sourceId === sourceId && r.targetId === targetId);

/** Kinds the Use Case canvas would accept for a click source → target (the tool set filtered by the rule). */
const offeredKinds = (repo: SysmlRepository, sourceId: string, targetId: string) =>
  USE_CASE_RELATIONSHIP_TOOLS.map(tool => tool.kind).filter(kind => checkUseCaseConnection(repo, kind, sourceId, targetId).allowed).sort();

// ---------------------------------------------------------------------------
// Use Case diagrams (UML 2.5.1 Clause 18, SysML 1.6 Clause 16)
// ---------------------------------------------------------------------------

describe('Use Case diagram — elements and ownership (UML 2.5.1 §18.1, §18.2)', () => {
  it('UML §18.2.1 Actor: an Actor created on the diagram is owned by the diagram\'s Package and shown on it', () => {
    const state = useCaseModel();
    expect(state.repository.actors.pilot).toMatchObject({ kind: 'actor', name: 'Pilot', ownerId: PKG });
    expect(state.diagramPresentations?.[UC_DIAGRAM]?.elementIds).toContain('pilot');
  });

  it('UML §18.2.5 UseCase: a UseCase created on the diagram is owned by the Package (PackageableElement)', () => {
    const state = useCaseModel();
    expect(state.repository.useCases.fly).toMatchObject({ kind: 'useCase', name: 'Fly', ownerId: PKG, extensionPointIds: [] });
  });

  it('SysML §16 / Cameo: the Use Case Diagram is owned by its Package', () => {
    const state = useCaseModel();
    expect(state.repository.diagrams[UC_DIAGRAM]).toMatchObject({ diagramKind: 'useCase', ownerId: PKG });
  });

  it('UML §18.1.3 Classifier::ownedUseCase: a UseCase may be owned by its subject Block', () => {
    const state = useCaseModel();
    const result = run(state, { type: 'createElement', element: createUseCase({ id: 'selfTest', name: 'Self test', ownerId: 'System' }) });
    expect(errorsOf(result)).toEqual([]);
    expect(result.committed).toBe(true);
    expect(state.repository.useCases.selfTest?.ownerId).toBe('System');
  });

  it('UML §18.1.3 subject: a Subject (system boundary) is realised by a Block and validates clean', () => {
    const state = useCaseModel();
    mustCommit(state, { type: 'updateElement', elementId: 'S', patch: { realizedByBlockId: 'System' } });
    expect(state.repository.subjects.S.realizedByBlockId).toBe('System');
    expect(validateSysmlRepository(state.repository).diagnostics.filter(d => d.severity === 'error' && d.elementId === 'S')).toEqual([]);
  });

  it('UML §18.1.3 subject is a Classifier: a Subject realised by a Requirement is refused', () => {
    const state = useCaseModel();
    expectRefused(state, { type: 'updateElement', elementId: 'S', patch: { realizedByBlockId: 'R1' } });
  });

  it('UML §18.1.3 UseCase::subject: assigning a use case to the subject is committed', () => {
    const state = useCaseModel();
    mustCommit(state, { type: 'updateElement', elementId: 'fly', patch: { subjectIds: ['S'] } });
    expect(state.repository.useCases.fly.subjectIds).toEqual(['S']);
  });

  it('UML §18.1.3 UseCase::subject must resolve: assigning a non-existent subject is refused', () => {
    const state = useCaseModel();
    expectRefused(state, { type: 'updateElement', elementId: 'fly', patch: { subjectIds: ['nowhere'] } });
  });

  it('UML §18.1.3 subject is a reference: deleting the subject leaves the use case without a dangling subject', () => {
    const state = useCaseModel();
    mustCommit(state, { type: 'updateElement', elementId: 'fly', patch: { subjectIds: ['S'] } });
    const result = deleteConfirmed(state, ['S']);
    expect(result.committed).toBe(true);
    expect(state.repository.subjects.S).toBeUndefined();
    expect(state.repository.useCases.fly).toBeDefined();
    expect(state.repository.useCases.fly.subjectIds ?? []).toEqual([]);
  });

  it('UML §7.4 Element::owner must exist: an Actor whose owner does not exist is refused', () => {
    const state = useCaseModel();
    expectRefused(state, { type: 'createElement', element: createActor({ id: 'orphan', name: 'Orphan', ownerId: 'ghostPackage' }) });
  });

  it('UML §12.2 Package::packagedElement: moving an Actor to another Package is committed', () => {
    const state = useCaseModel();
    mustCommit(state, { type: 'createElement', element: createPackage({ id: 'pkg2', name: 'Stakeholders', ownerId: 'model' }) });
    const result = run(state, { type: 'moveElements', elementIds: ['pilot'], targetOwnerId: 'pkg2' });
    expect(errorsOf(result)).toEqual([]);
    expect(state.repository.actors.pilot.ownerId).toBe('pkg2');
  });

  it('UML §18.1.3 Classifier::ownedUseCase / Cameo: moving a use case into its subject Block is committed', () => {
    const state = useCaseModel();
    const result = run(state, { type: 'moveElements', elementIds: ['fly'], targetOwnerId: 'System' });
    expect(errorsOf(result)).toEqual([]);
    expect(state.repository.useCases.fly.ownerId).toBe('System');
  });

  it('UML §18.2.5: a use case cannot be moved into a Requirement — refused', () => {
    const state = useCaseModel();
    expectRefused(state, { type: 'moveElements', elementIds: ['fly'], targetOwnerId: 'R1' });
  });

  it('UML §18.2.5 UseCase constraint must_have_name: clearing a use case name is refused or flagged', () => {
    const state = useCaseModel();
    const result = run(state, { type: 'updateElement', elementId: 'fly', patch: { name: '' } });
    const flagged = !result.committed
      || validateSysmlRepository(state.repository).diagnostics.some(d => d.elementId === 'fly' && (d.severity === 'error' || d.severity === 'warning'));
    expect(flagged).toBe(true);
  });

  it('UML §18.2.1 Actor constraint must_have_name: clearing an actor name is refused or flagged', () => {
    const state = useCaseModel();
    const result = run(state, { type: 'updateElement', elementId: 'pilot', patch: { name: '' } });
    const flagged = !result.committed
      || validateSysmlRepository(state.repository).diagnostics.some(d => d.elementId === 'pilot' && (d.severity === 'error' || d.severity === 'warning'));
    expect(flagged).toBe(true);
  });

  it('a well-formed use case model validates without errors (repository validator)', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseAssociation', sourceId: 'pilot', targetId: 'fly' }).committed).toBe(true);
    expect(connect(state, { kind: 'include', sourceId: 'fly', targetId: 'nav' }).committed).toBe(true);
    expect(connect(state, { kind: 'extend', sourceId: 'divert', targetId: 'fly', newExtensionPointName: 'emergency' }).committed).toBe(true);
    expect(connect(state, { kind: 'useCaseGeneralization', sourceId: 'operator', targetId: 'pilot' }).committed).toBe(true);
    expect(validateSysmlRepository(state.repository).diagnostics.filter(d => d.severity === 'error')).toEqual([]);
  });
});

describe('Use Case diagram — Association (UML 2.5.1 §18.2.1, §11.5)', () => {
  it('UML §18.2.1: Actor → UseCase association is committed with both ends recorded', () => {
    const state = useCaseModel();
    const outcome = connect(state, { kind: 'useCaseAssociation', sourceId: 'pilot', targetId: 'fly' });
    expect(outcome.committed).toBe(true);
    const [created] = relationshipsBetween(state.repository, 'useCaseAssociation', 'pilot', 'fly');
    expect(created).toMatchObject({ sourceId: 'pilot', targetId: 'fly' });
  });

  it('UML §18.2.5 binary_associations: the association is binary and undirected — UseCase → Actor is equally legal', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseAssociation', sourceId: 'refuel', targetId: 'maint' }).committed).toBe(true);
  });

  it('UML §18.2.1 Actor::associations: Actor ↔ Actor association is refused (canvas and gateway)', () => {
    const state = useCaseModel();
    const outcome = connect(state, { kind: 'useCaseAssociation', sourceId: 'pilot', targetId: 'operator' });
    expect(outcome.committed).toBe(false);
    expect(outcome.codes.length).toBeGreaterThan(0);
    expectRefused(state, { type: 'createElement', element: rel('aa', 'useCaseAssociation', 'pilot', 'operator') });
  });

  it('UML §18.2.1 Actor::associations: a BDD association between two Actors is refused as well', () => {
    const state = useCaseModel();
    expectRefused(state, { type: 'createElement', element: rel('aa2', 'association', 'pilot', 'operator') });
  });

  it('Cameo (UML §18.2.5 no_association_to_use_case): UseCase ↔ UseCase association is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseAssociation', sourceId: 'fly', targetId: 'nav' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('uu', 'useCaseAssociation', 'fly', 'nav') });
  });

  it('UML §18.2.1: an association from an Actor to a Requirement is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseAssociation', sourceId: 'pilot', targetId: 'R1' }).committed).toBe(false);
  });

  it('undo after creating an association restores the prior model', () => {
    const state = useCaseModel();
    const before = JSON.stringify(state.repository.relationships);
    expect(connect(state, { kind: 'useCaseAssociation', sourceId: 'pilot', targetId: 'fly' }).committed).toBe(true);
    mustCommit(state, { type: 'undo' });
    expect(JSON.stringify(state.repository.relationships)).toBe(before);
  });
});

describe('Use Case diagram — Include (UML 2.5.1 §18.2.4, §18.2.5)', () => {
  it('UML §18.2.4: UseCase «include» UseCase is committed (source = includingCase, target = addition)', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'include', sourceId: 'fly', targetId: 'nav' }).committed).toBe(true);
    const [include] = relationshipsBetween(state.repository, 'include', 'fly', 'nav');
    expect(include).toMatchObject({ kind: 'include', sourceId: 'fly', targetId: 'nav' });
  });

  it('UML §18.2.5 cannot_include_self: a use case including itself is refused (canvas and gateway)', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'include', sourceId: 'fly', targetId: 'fly' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('selfInc', 'include', 'fly', 'fly') });
  });

  it('UML §18.2.5 cannot_include_self (directly): A includes B, then B includes A is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'include', sourceId: 'fly', targetId: 'nav' }).committed).toBe(true);
    expect(connect(state, { kind: 'include', sourceId: 'nav', targetId: 'fly' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('back', 'include', 'nav', 'fly') });
  });

  it('UML §18.2.5 cannot_include_self (indirectly): A→B→C then C→A include is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'include', sourceId: 'fly', targetId: 'nav' }).committed).toBe(true);
    expect(connect(state, { kind: 'include', sourceId: 'nav', targetId: 'refuel' }).committed).toBe(true);
    expectRefused(state, { type: 'createElement', element: rel('cyc', 'include', 'refuel', 'fly') });
  });

  it('UML §18.2.4 Include.includingCase is a UseCase: «include» from an Actor is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'include', sourceId: 'pilot', targetId: 'fly' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('incA', 'include', 'pilot', 'fly') });
  });

  it('UML §18.2.4 Include.addition is a UseCase: «include» to an Actor is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'include', sourceId: 'fly', targetId: 'pilot' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('incB', 'include', 'fly', 'pilot') });
  });

  it('undo after «include» restores the prior relationships', () => {
    const state = useCaseModel();
    const before = JSON.stringify(state.repository.relationships);
    expect(connect(state, { kind: 'include', sourceId: 'fly', targetId: 'nav' }).committed).toBe(true);
    mustCommit(state, { type: 'undo' });
    expect(JSON.stringify(state.repository.relationships)).toBe(before);
  });
});

describe('Use Case diagram — Extend and ExtensionPoint (UML 2.5.1 §18.2.2, §18.2.3)', () => {
  it('UML §18.2.3: an ExtensionPoint added to a use case is owned by that use case', () => {
    const state = useCaseModel();
    const command = buildCreateExtensionPointCommand(state.repository, 'fly', 'lowFuel', { extensionPointId: 'ep1' });
    expect(command).toBeDefined();
    mustCommit(state, command!);
    expect(state.repository.extensionPoints.ep1).toMatchObject({ name: 'lowFuel', useCaseId: 'fly' });
    expect(state.repository.useCases.fly.extensionPointIds).toContain('ep1');
  });

  it('UML §18.2.2: «extend» with a new extension point creates it on the EXTENDED (target) use case', () => {
    const state = useCaseModel();
    const outcome = connect(state, { kind: 'extend', sourceId: 'divert', targetId: 'fly', newExtensionPointName: 'emergency', extensionPointNewId: 'epE' });
    expect(outcome.committed).toBe(true);
    const [extend] = relationshipsBetween(state.repository, 'extend', 'divert', 'fly');
    expect(extend.extensionPointId).toBe('epE');
    expect(state.repository.extensionPoints.epE.useCaseId).toBe('fly');
    expect(state.repository.useCases.fly.extensionPointIds).toContain('epE');
    expect(state.repository.useCases.divert.extensionPointIds).not.toContain('epE');
  });

  it('UML §18.2.2: «extend» referring to an existing extension point of the extended use case is committed', () => {
    const state = useCaseModel();
    mustCommit(state, buildCreateExtensionPointCommand(state.repository, 'fly', 'lowFuel', { extensionPointId: 'ep1' })!);
    expect(connect(state, { kind: 'extend', sourceId: 'refuel', targetId: 'fly', extensionPointId: 'ep1' }).committed).toBe(true);
  });

  it('UML §18.2.2 Extend::extension_points: an extension point of ANOTHER use case is refused (canvas and gateway)', () => {
    const state = useCaseModel();
    mustCommit(state, buildCreateExtensionPointCommand(state.repository, 'nav', 'reroute', { extensionPointId: 'epNav' })!);
    expect(connect(state, { kind: 'extend', sourceId: 'divert', targetId: 'fly', extensionPointId: 'epNav' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('badExt', 'extend', 'divert', 'fly', { extensionPointId: 'epNav' }) });
  });

  it('UML §18.2.2 Extend::extensionLocation [1..*]: «extend» naming no extension point is not committed', () => {
    const state = useCaseModel();
    const plan = buildCreateUseCaseRelationshipCommand(state.repository, { kind: 'extend', sourceId: 'divert', targetId: 'fly' });
    expect(plan.ok).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('noEp', 'extend', 'divert', 'fly') });
  });

  it('UML §18.2.2: a use case extending itself is refused', () => {
    const state = useCaseModel();
    mustCommit(state, buildCreateExtensionPointCommand(state.repository, 'fly', 'x', { extensionPointId: 'epX' })!);
    expect(connect(state, { kind: 'extend', sourceId: 'fly', targetId: 'fly', extensionPointId: 'epX' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('selfExt', 'extend', 'fly', 'fly', { extensionPointId: 'epX' }) });
  });

  it('UML §18.2.2 Extend.extension is a UseCase: «extend» from an Actor is refused', () => {
    const state = useCaseModel();
    mustCommit(state, buildCreateExtensionPointCommand(state.repository, 'fly', 'x', { extensionPointId: 'epX' })!);
    expect(connect(state, { kind: 'extend', sourceId: 'pilot', targetId: 'fly', extensionPointId: 'epX' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('extA', 'extend', 'pilot', 'fly', { extensionPointId: 'epX' }) });
  });

  it('UML §18.2.2 Extend.extendedCase is a UseCase: «extend» to an Actor is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'extend', sourceId: 'fly', targetId: 'pilot', newExtensionPointName: 'p' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('extB', 'extend', 'fly', 'pilot') });
  });

  it('UML §18.2.2 Extend::condition [0..1]: «extend» without a condition is committed', () => {
    const state = useCaseModel();
    const outcome = connect(state, { kind: 'extend', sourceId: 'divert', targetId: 'fly', newExtensionPointName: 'emergency' });
    expect(outcome.committed).toBe(true);
  });

  it('UML §18.2.2 Extend::condition is its own Constraint, not the Extend\'s name', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'extend', sourceId: 'divert', targetId: 'fly', newExtensionPointName: 'emergency', condition: 'fuel < 10%' }).committed).toBe(true);
    const [extend] = relationshipsBetween(state.repository, 'extend', 'divert', 'fly') as Array<SysmlRelationship & { condition?: unknown }>;
    // The condition must be recorded as the Extend's condition; the Extend's name is a separate property.
    expect(extend.condition).toBeDefined();
    expect(extend.name).not.toBe('fuel < 10%');
  });

  it('«extend» with a new extension point is ONE undo step: undo removes the Extend and the extension point', () => {
    const state = useCaseModel();
    const before = { rel: JSON.stringify(state.repository.relationships), ep: JSON.stringify(state.repository.extensionPoints), fly: JSON.stringify(state.repository.useCases.fly) };
    expect(connect(state, { kind: 'extend', sourceId: 'divert', targetId: 'fly', newExtensionPointName: 'emergency' }).committed).toBe(true);
    mustCommit(state, { type: 'undo' });
    expect(JSON.stringify(state.repository.relationships)).toBe(before.rel);
    expect(JSON.stringify(state.repository.extensionPoints)).toBe(before.ep);
    expect(JSON.stringify(state.repository.useCases.fly)).toBe(before.fly);
  });

  it('UML §18.2.2: deleting an extension point never leaves an «extend» referring to it', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'extend', sourceId: 'divert', targetId: 'fly', newExtensionPointName: 'emergency', extensionPointNewId: 'epE' }).committed).toBe(true);
    deleteConfirmed(state, ['epE']);
    const dangling = Object.values(state.repository.relationships).filter(r => r.kind === 'extend' && r.extensionPointId && !state.repository.extensionPoints[r.extensionPointId]);
    expect(dangling).toEqual([]);
    expect(validateSysmlRepository(state.repository).diagnostics.filter(d => d.severity === 'error')).toEqual([]);
  });
});

describe('Use Case diagram — Generalization (UML 2.5.1 §9.9.7, §18.1)', () => {
  it('UML §9.9.7: Actor → Actor generalization is committed (source = specific, target = general)', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseGeneralization', sourceId: 'operator', targetId: 'pilot' }).committed).toBe(true);
    expect(actorGeneralizationIds(state.repository, 'operator')).toEqual(['pilot']);
  });

  it('UML §9.9.7: UseCase → UseCase generalization is committed', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseGeneralization', sourceId: 'divert', targetId: 'nav' }).committed).toBe(true);
    expect(relationshipsBetween(state.repository, 'useCaseGeneralization', 'divert', 'nav')).toHaveLength(1);
  });

  it('UML §9.9.7 Classifier::maps_to_generalization_set / same kind: Actor → UseCase generalization is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseGeneralization', sourceId: 'pilot', targetId: 'fly' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('gAU', 'useCaseGeneralization', 'pilot', 'fly') });
  });

  it('UML §9.9.7: UseCase → Actor generalization is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseGeneralization', sourceId: 'fly', targetId: 'pilot' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('gUA', 'useCaseGeneralization', 'fly', 'pilot') });
  });

  it('UML §9.9.7 Classifier::no_cycles_in_generalization: Actor generalization cycle is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseGeneralization', sourceId: 'operator', targetId: 'pilot' }).committed).toBe(true);
    expect(connect(state, { kind: 'useCaseGeneralization', sourceId: 'pilot', targetId: 'operator' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('gCyc', 'useCaseGeneralization', 'pilot', 'operator') });
  });

  it('UML §9.9.7 no_cycles_in_generalization: indirect UseCase generalization cycle is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseGeneralization', sourceId: 'divert', targetId: 'nav' }).committed).toBe(true);
    expect(connect(state, { kind: 'useCaseGeneralization', sourceId: 'nav', targetId: 'fly' }).committed).toBe(true);
    expectRefused(state, { type: 'createElement', element: rel('gCyc2', 'useCaseGeneralization', 'fly', 'divert') });
  });

  it('UML §9.9.7: an Actor generalizing itself is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseGeneralization', sourceId: 'pilot', targetId: 'pilot' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('gSelf', 'useCaseGeneralization', 'pilot', 'pilot') });
  });

  it('undo after an Actor generalization restores the prior model', () => {
    const state = useCaseModel();
    const before = JSON.stringify(state.repository.relationships);
    expect(connect(state, { kind: 'useCaseGeneralization', sourceId: 'operator', targetId: 'pilot' }).committed).toBe(true);
    mustCommit(state, { type: 'undo' });
    expect(JSON.stringify(state.repository.relationships)).toBe(before);
    expect(actorGeneralizationIds(state.repository, 'operator')).toEqual([]);
  });
});

describe('Use Case diagram — requirement links and tool offering', () => {
  it('SysML §16.3.2.6 Satisfy / §16.3.2.4 Refine: UseCase → Requirement satisfy and refine are committed', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseSatisfy', sourceId: 'fly', targetId: 'R1' }).committed).toBe(true);
    expect(connect(state, { kind: 'useCaseRefine', sourceId: 'nav', targetId: 'R1' }).committed).toBe(true);
  });

  it('SysML §16.3.2.4 Refine: Requirement → UseCase «refine» (reversed) is refused', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseRefine', sourceId: 'R1', targetId: 'fly' }).committed).toBe(false);
    expectRefused(state, { type: 'createElement', element: rel('refRev', 'useCaseRefine', 'R1', 'fly') });
  });

  it('canvas offering Actor → Actor: only Generalization', () => {
    const state = useCaseModel();
    expect(offeredKinds(state.repository, 'pilot', 'operator')).toEqual(['useCaseGeneralization']);
  });

  it('canvas offering Actor → UseCase: only Association', () => {
    const state = useCaseModel();
    expect(offeredKinds(state.repository, 'pilot', 'fly')).toEqual(['useCaseAssociation']);
  });

  it('canvas offering UseCase → Actor: only Association', () => {
    const state = useCaseModel();
    expect(offeredKinds(state.repository, 'fly', 'pilot')).toEqual(['useCaseAssociation']);
  });

  it('canvas offering UseCase → UseCase: Include, Extend, Generalization — never Association', () => {
    const state = useCaseModel();
    expect(offeredKinds(state.repository, 'fly', 'nav')).toEqual(['extend', 'include', 'useCaseGeneralization']);
  });

  it('canvas offering UseCase → Requirement: Satisfy, Refine, Trace', () => {
    const state = useCaseModel();
    expect(offeredKinds(state.repository, 'fly', 'R1')).toEqual(['useCaseRefine', 'useCaseSatisfy', 'useCaseTrace']);
  });

  it('canvas offering UseCase → itself: nothing (no self include/extend/generalization)', () => {
    const state = useCaseModel();
    expect(offeredKinds(state.repository, 'fly', 'fly')).toEqual([]);
  });

  it('canvas offering after A includes B: B → A no longer offers Include (cycle)', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'include', sourceId: 'fly', targetId: 'nav' }).committed).toBe(true);
    expect(offeredKinds(state.repository, 'nav', 'fly')).not.toContain('include');
  });
});

describe('Use Case diagram — deletion impact', () => {
  it('deleting a use case removes its associations, includes, extends and own extension points', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseAssociation', sourceId: 'pilot', targetId: 'fly' }).committed).toBe(true);
    expect(connect(state, { kind: 'include', sourceId: 'fly', targetId: 'nav' }).committed).toBe(true);
    expect(connect(state, { kind: 'extend', sourceId: 'divert', targetId: 'fly', newExtensionPointName: 'emergency', extensionPointNewId: 'epE' }).committed).toBe(true);
    const result = deleteConfirmed(state, ['fly']);
    expect(result.committed).toBe(true);
    expect(state.repository.useCases.fly).toBeUndefined();
    expect(state.repository.extensionPoints.epE).toBeUndefined();
    expect(Object.values(state.repository.relationships).filter(r => r.sourceId === 'fly' || r.targetId === 'fly')).toEqual([]);
    expect(state.repository.actors.pilot).toBeDefined();
    expect(state.repository.useCases.nav).toBeDefined();
  });

  it('undo after deleting a use case restores it with its relationships', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'useCaseAssociation', sourceId: 'pilot', targetId: 'fly' }).committed).toBe(true);
    const before = { uc: canon(state.repository.useCases), rel: canon(state.repository.relationships) };
    expect(deleteConfirmed(state, ['fly']).committed).toBe(true);
    mustCommit(state, { type: 'undo' });
    expect(canon(state.repository.useCases)).toBe(before.uc);
    expect(canon(state.repository.relationships)).toBe(before.rel);
  });
});

// ---------------------------------------------------------------------------
// Sequence diagrams (UML 2.5.1 Clause 17, SysML 1.6 Clause 12)
// ---------------------------------------------------------------------------

const INT = 'int1';

/**
 * Sequence fixture: Package pkg; Block Vehicle with part `engine : Engine` and `ecu : Controller`;
 * Engine has operations start(), stop(rpm) and a reception for Signal Ignite; Controller has
 * reception for Fault; Block Outsider (not part of Vehicle); Signal Ignite, Fault, Unknown.
 * Engine specializes PowerUnit which owns operation selfTest().
 */
function sequenceModel(): { state: SysmlGatewayState; parts: { engine: string; ecu: string } } {
  const state = createSysmlGatewayState(createEmptyRepository());
  mustCommit(state, { type: 'createElement', element: createPackage({ id: PKG, name: 'Design', ownerId: 'model' }) });
  for (const id of ['Vehicle', 'Engine', 'Controller', 'Outsider', 'PowerUnit']) {
    mustCommit(state, { type: 'createElement', element: createBlock({ id, name: id, ownerId: PKG }) });
  }
  for (const id of ['Ignite', 'Fault', 'Unknown']) {
    mustCommit(state, { type: 'createElement', element: createSignal({ id, name: id, ownerId: PKG }) });
  }
  mustCommit(state, { type: 'updateElement', elementId: 'PowerUnit', patch: { operations: ['selfTest()'] } });
  mustCommit(state, { type: 'createElement', element: rel('gEngine', 'generalization', 'Engine', 'PowerUnit') });
  mustCommit(state, { type: 'updateElement', elementId: 'Engine', patch: { operations: ['start()', 'stop(rpm: Real)'], receptions: ['Ignite'] } });
  mustCommit(state, { type: 'updateElement', elementId: 'Controller', patch: { receptions: ['Fault'] } });
  mustCommit(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'Vehicle', propertyKind: 'part', typeId: 'Engine', name: 'engine', featureId: 'p_engine' } });
  mustCommit(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'Vehicle', propertyKind: 'part', typeId: 'Controller', name: 'ecu', featureId: 'p_ecu' } });
  const vehicle = state.repository.definitions.Vehicle;
  if (vehicle.kind !== 'block') throw new Error('Vehicle missing');
  const engine = vehicle.properties.find(p => p.name === 'engine')!.id;
  const ecu = vehicle.properties.find(p => p.name === 'ecu')!.id;
  return { state, parts: { engine, ecu } };
}

const interactionOf = (state: SysmlGatewayState, id = INT) => state.repository.definitions[id] as InteractionDefinition;

function applyPlan(state: SysmlGatewayState, plan: InteractionCommandPlan): SysmlCommandResult {
  if (!plan.ok) throw new Error(`plan refused: ${plan.diagnostics.map(d => d.code).join(',')}`);
  return mustCommit(state, plan.command);
}

/** Canvas path for anything that may be refused: plan, then gateway. */
function attempt(state: SysmlGatewayState, plan: InteractionCommandPlan): { committed: boolean; codes: string[] } {
  if (!plan.ok) return { committed: false, codes: plan.diagnostics.map(d => d.code) };
  const result = run(state, plan.command);
  return { committed: result.committed, codes: errorsOf(result).map(d => d.code) };
}

/** Interaction int1 owned by Vehicle, with lifelines lV (Vehicle itself), lE (engine part), lC (ecu part). */
function sequenceWithLifelines() {
  const { state, parts } = sequenceModel();
  applyPlan(state, buildCreateInteractionFromContextCommand(state.repository, { blockId: 'Vehicle', partIds: [], interactionId: INT, diagramId: 'sd1', name: 'Start' }));
  // From an empty part selection the context Block becomes the lifeline; add the parts as lifelines.
  const first = interactionOf(state).lifelines[0];
  applyPlan(state, buildAddLifelineCommand(state.repository, { interactionId: INT, representsId: parts.engine, id: 'lE', name: 'engine' }));
  applyPlan(state, buildAddLifelineCommand(state.repository, { interactionId: INT, representsId: parts.ecu, id: 'lC', name: 'ecu' }));
  return { state, parts, lV: first.id };
}

const addMsg = (state: SysmlGatewayState, input: Omit<Parameters<typeof buildAddInteractionMessageCommand>[1], 'interactionId'>) =>
  buildAddInteractionMessageCommand(state.repository, { interactionId: INT, ...input });

describe('Sequence diagram — Interaction and diagram ownership (UML 2.5.1 §17.2, SysML §12)', () => {
  it('UML §17.2.3 / Cameo: "New Sequence Diagram" on a Block creates an Interaction owned by the Block (ownedBehavior)', () => {
    const { state, parts } = sequenceModel();
    applyPlan(state, buildCreateInteractionFromContextCommand(state.repository, { blockId: 'Vehicle', interactionId: INT, diagramId: 'sd1' }));
    expect(interactionOf(state)).toMatchObject({ kind: 'interaction', ownerId: 'Vehicle' });
    expect(interactionOf(state).lifelines.map(l => l.representsId).sort()).toEqual([parts.engine, parts.ecu].sort());
  });

  it('Cameo: the Sequence Diagram is owned by its Interaction', () => {
    const { state } = sequenceModel();
    applyPlan(state, buildCreateInteractionFromContextCommand(state.repository, { blockId: 'Vehicle', interactionId: INT, diagramId: 'sd1' }));
    expect(state.repository.diagrams.sd1).toMatchObject({ diagramKind: 'sequence', ownerId: INT });
  });

  it('UML §17.2.3: an Interaction may be owned by a Package (PackageableElement)', () => {
    const { state } = sequenceModel();
    const result = run(state, { type: 'createElement', element: createInteraction({ id: 'intP', name: 'Scenario', ownerId: PKG }) });
    expect(result.committed).toBe(true);
    expect(state.repository.definitions.intP.ownerId).toBe(PKG);
  });

  it('UML §17.2.3: an Interaction cannot be owned by a Signal (no ownedBehavior on a Signal) — refused', () => {
    const { state } = sequenceModel();
    expectRefused(state, { type: 'createElement', element: createInteraction({ id: 'intS', name: 'Bad', ownerId: 'Ignite' }) });
  });

  it('UML §17.2.3: an Interaction whose owner does not exist is refused', () => {
    const { state } = sequenceModel();
    expectRefused(state, { type: 'createElement', element: createInteraction({ id: 'intG', name: 'Ghostly', ownerId: 'ghostBlock' }) });
  });

  it('a sequence diagram owned by a Package-owned Interaction is committed', () => {
    const { state } = sequenceModel();
    mustCommit(state, { type: 'createElement', element: createInteraction({ id: 'intP', name: 'Scenario', ownerId: PKG }) });
    const result = run(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'sdP', ownerId: 'intP', diagramKind: 'sequence', contextElementId: 'intP' }) });
    expect(result.committed).toBe(true);
    expect(state.repository.diagrams.sdP.ownerId).toBe('intP');
  });

  it('UML Annex A / Cameo: a sequence diagram\'s frame is an Interaction — a sequence diagram owned directly by a Package is refused', () => {
    const { state } = sequenceModel();
    expectRefused(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'sdBad', ownerId: PKG, diagramKind: 'sequence' }) });
  });

  it('UML §13.2 BehavioredClassifier::ownedBehavior: moving an Interaction to another Block is committed', () => {
    const { state } = sequenceModel();
    applyPlan(state, buildCreateInteractionFromContextCommand(state.repository, { blockId: 'Vehicle', interactionId: INT, diagramId: 'sd1' }));
    const result = run(state, { type: 'moveElements', elementIds: [INT], targetOwnerId: 'Engine' });
    expect(errorsOf(result)).toEqual([]);
    expect(state.repository.definitions[INT].ownerId).toBe('Engine');
  });

  it('UML §13.2: moving an Interaction into a Signal (not a BehavioredClassifier) is refused', () => {
    const { state } = sequenceModel();
    applyPlan(state, buildCreateInteractionFromContextCommand(state.repository, { blockId: 'Vehicle', interactionId: INT, diagramId: 'sd1' }));
    expectRefused(state, { type: 'moveElements', elementIds: [INT], targetOwnerId: 'Ignite' });
  });

  it('undo after "New Sequence Diagram" removes the Interaction and its diagram in one step', () => {
    const { state } = sequenceModel();
    applyPlan(state, buildCreateInteractionFromContextCommand(state.repository, { blockId: 'Vehicle', interactionId: INT, diagramId: 'sd1' }));
    mustCommit(state, { type: 'undo' });
    expect(state.repository.definitions[INT]).toBeUndefined();
    expect(state.repository.diagrams.sd1).toBeUndefined();
  });
});

describe('Sequence diagram — Lifelines (UML 2.5.1 §17.3.3)', () => {
  it('UML §17.3.3 Lifeline::represents: a lifeline representing a part of the context Block is clean', () => {
    const { state } = sequenceWithLifelines();
    const diagnostics = validateSysmlRepository(state.repository).diagnostics.filter(d => d.elementId === 'lE' || d.elementId === 'lC');
    expect(diagnostics).toEqual([]);
  });

  it('UML §17.3.3: a lifeline representing the context Block itself (self) is clean', () => {
    const { state, lV } = sequenceWithLifelines();
    expect(interactionOf(state).lifelines.find(l => l.id === lV)?.representsId).toBe('Vehicle');
    expect(validateSysmlRepository(state.repository).diagnostics.filter(d => d.elementId === lV)).toEqual([]);
  });

  it('UML §17.3.3 Lifeline::same_classifier / Cameo: a lifeline representing an element outside the context Block is flagged', () => {
    const { state } = sequenceWithLifelines();
    applyPlan(state, buildAddLifelineCommand(state.repository, { interactionId: INT, representsId: 'Outsider', id: 'lO', name: 'out' }));
    const flagged = validateSysmlRepository(state.repository).diagnostics.filter(d => d.elementId === 'lO');
    expect(flagged.length).toBeGreaterThan(0);
  });

  it('UML §17.3.3: a lifeline representing an element that does not exist is refused (canvas and gateway)', () => {
    const { state } = sequenceWithLifelines();
    expect(attempt(state, buildAddLifelineCommand(state.repository, { interactionId: INT, representsId: 'ghost', id: 'lG' })).committed).toBe(false);
    const current = interactionOf(state);
    expectRefused(state, { type: 'updateElement', elementId: INT, patch: { lifelines: [...current.lifelines, { id: 'lG', name: 'g', representsId: 'ghost' }] } });
  });

  it('undo after adding a lifeline restores the prior interaction', () => {
    const { state } = sequenceWithLifelines();
    const before = JSON.stringify(interactionOf(state));
    applyPlan(state, buildAddLifelineCommand(state.repository, { interactionId: INT, representsId: 'Outsider', id: 'lO' }));
    mustCommit(state, { type: 'undo' });
    expect(JSON.stringify(interactionOf(state))).toBe(before);
  });
});

describe('Sequence diagram — Messages (UML 2.5.1 §17.4, §10.3.4 Reception)', () => {
  it('UML §17.4.3 synchCall: a call referencing an Operation of the receiver\'s type is committed', () => {
    const { state, lV } = sequenceWithLifelines();
    applyPlan(state, addMsg(state, { sort: 'synchCall', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'start()', id: 'm1' }));
    const message = interactionOf(state).messages.find(m => m.id === 'm1')!;
    expect(message).toMatchObject({ sort: 'synchCall', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'start()', order: 1 });
  });

  it('UML §17.4.3 Message::signature_refer_to: a call to an Operation the receiver does not have is refused (canvas and gateway)', () => {
    const { state, lV } = sequenceWithLifelines();
    expect(attempt(state, addMsg(state, { sort: 'synchCall', sourceLifelineId: lV, targetLifelineId: 'lC', signatureId: 'start()', id: 'mX' })).committed).toBe(false);
    const current = interactionOf(state);
    const bad: InteractionMessage = { id: 'mX', name: '', sort: 'synchCall', sourceLifelineId: lV, targetLifelineId: 'lC', order: 1, signatureId: 'start()' };
    expectRefused(state, { type: 'updateElement', elementId: INT, patch: { messages: [...current.messages, bad] } });
  });

  it('UML §9.9.7 inherited features: a call to an Operation the receiver inherits from its general Block is committed', () => {
    const { state, lV } = sequenceWithLifelines();
    expect(attempt(state, addMsg(state, { sort: 'synchCall', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'selfTest()', id: 'mInh' })).committed).toBe(true);
  });

  it('UML §17.4.3 asynchSignal: a Signal the receiver has a Reception for is committed and clean', () => {
    const { state, lV } = sequenceWithLifelines();
    applyPlan(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'Ignite', id: 'mS' }));
    expect(interactionOf(state).messages.find(m => m.id === 'mS')).toMatchObject({ sort: 'asynchSignal', signatureId: 'Ignite' });
    expect(validateSysmlRepository(state.repository).diagnostics.filter(d => d.elementId === 'mS')).toEqual([]);
  });

  it('SysML §8.3.2.1 / UML §10.3.4: a Signal the receiver has no Reception for (receiver declares others) is flagged', () => {
    const { state, lV } = sequenceWithLifelines();
    const outcome = attempt(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'Fault', id: 'mF' }));
    const flagged = !outcome.committed || validateSysmlRepository(state.repository).diagnostics.some(d => d.elementId === 'mF');
    expect(flagged).toBe(true);
  });

  it('SysML §8.3.2.1 / UML §10.3.4: a Signal sent to a Block that declares NO Reception at all is flagged', () => {
    const { state } = sequenceWithLifelines();
    applyPlan(state, buildAddLifelineCommand(state.repository, { interactionId: INT, representsId: 'Outsider', id: 'lO', name: 'out' }));
    const outcome = attempt(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: 'lE', targetLifelineId: 'lO', signatureId: 'Unknown', id: 'mU' }));
    const flagged = !outcome.committed || validateSysmlRepository(state.repository).diagnostics.some(d => d.elementId === 'mU');
    expect(flagged).toBe(true);
  });

  it('UML §17.4.3 Message::signature_is_signal: a signal message whose signature is not a Signal is refused', () => {
    const { state, lV } = sequenceWithLifelines();
    expect(attempt(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'Outsider', id: 'mB' })).committed).toBe(false);
  });

  it('UML §17.4.3 reply: a synchronous call with its reply is committed; the reply goes back, right after the call', () => {
    const { state, lV } = sequenceWithLifelines();
    applyPlan(state, addMsg(state, { sort: 'synchCall', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'start()', id: 'mc', withReply: true, replyId: 'mr' }));
    const reply = interactionOf(state).messages.find(m => m.id === 'mr')!;
    expect(reply).toMatchObject({ sort: 'reply', sourceLifelineId: 'lE', targetLifelineId: lV, order: 2 });
  });

  it('UML §17.4.3 reply: a reply with no preceding synchronous call is refused (canvas and gateway)', () => {
    const { state, lV } = sequenceWithLifelines();
    expect(attempt(state, addMsg(state, { sort: 'reply', sourceLifelineId: 'lE', targetLifelineId: lV, id: 'mOrphan' })).committed).toBe(false);
    const bad: InteractionMessage = { id: 'mOrphan', name: '', sort: 'reply', sourceLifelineId: 'lE', targetLifelineId: lV, order: 1 };
    expectRefused(state, { type: 'updateElement', elementId: INT, patch: { messages: [bad] } });
  });

  it('UML §17.4.3 reply: a reply in the same direction as the call is refused', () => {
    const { state, lV } = sequenceWithLifelines();
    applyPlan(state, addMsg(state, { sort: 'synchCall', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'start()', id: 'mc' }));
    expect(attempt(state, addMsg(state, { sort: 'reply', sourceLifelineId: lV, targetLifelineId: 'lE', id: 'mWrong' })).committed).toBe(false);
  });

  it('UML §17.4.3 reply: a reply placed BEFORE its call is refused', () => {
    const { state, lV } = sequenceWithLifelines();
    applyPlan(state, addMsg(state, { sort: 'synchCall', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'start()', id: 'mc' }));
    expect(attempt(state, addMsg(state, { sort: 'reply', sourceLifelineId: 'lE', targetLifelineId: lV, id: 'mEarly', atIndex: 0 })).committed).toBe(false);
  });

  it('UML §17.4.3 Message ends: a message to a lifeline not in this interaction is refused (canvas and gateway)', () => {
    const { state, lV } = sequenceWithLifelines();
    expect(attempt(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'nowhere', signatureId: 'Ignite', id: 'mN' })).committed).toBe(false);
    const bad: InteractionMessage = { id: 'mN', name: '', sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'nowhere', order: 1, signatureId: 'Ignite' };
    expectRefused(state, { type: 'updateElement', elementId: INT, patch: { messages: [bad] } });
  });

  it('UML §17.4.3: a message to a lifeline of ANOTHER interaction is refused', () => {
    const { state, lV } = sequenceWithLifelines();
    mustCommit(state, { type: 'createElement', element: { ...createInteraction({ id: 'int2', name: 'Other', ownerId: 'Vehicle' }), lifelines: [{ id: 'lOther', name: 'x', representsId: 'Vehicle' }] } });
    expect(attempt(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'lOther', signatureId: 'Ignite', id: 'mOther' })).committed).toBe(false);
  });

  it('UML §17.4.2 createMessage: creating a lifeline then calling it is committed', () => {
    const { state, lV } = sequenceWithLifelines();
    applyPlan(state, addMsg(state, { sort: 'createMessage', sourceLifelineId: lV, targetLifelineId: 'lC', id: 'mCreate' }));
    applyPlan(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'lC', signatureId: 'Fault', id: 'mAfter' }));
    expect(orderedMessages(interactionOf(state)).map(m => m.id)).toEqual(['mCreate', 'mAfter']);
  });

  it('UML §17.4.2 createMessage: a message to a lifeline before its creation is refused', () => {
    const { state, lV } = sequenceWithLifelines();
    applyPlan(state, addMsg(state, { sort: 'createMessage', sourceLifelineId: lV, targetLifelineId: 'lC', id: 'mCreate' }));
    expect(attempt(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'lC', signatureId: 'Fault', id: 'mBefore', atIndex: 0 })).committed).toBe(false);
  });

  it('UML §17.4.2: a lifeline cannot be created twice', () => {
    const { state, lV } = sequenceWithLifelines();
    applyPlan(state, addMsg(state, { sort: 'createMessage', sourceLifelineId: lV, targetLifelineId: 'lC', id: 'mCreate' }));
    expect(attempt(state, addMsg(state, { sort: 'createMessage', sourceLifelineId: 'lE', targetLifelineId: 'lC', id: 'mCreate2' })).committed).toBe(false);
  });

  it('UML §17.4.2 deleteMessage / DestructionOccurrenceSpecification: nothing may follow on a deleted lifeline', () => {
    const { state, lV } = sequenceWithLifelines();
    applyPlan(state, addMsg(state, { sort: 'deleteMessage', sourceLifelineId: lV, targetLifelineId: 'lC', id: 'mDel' }));
    expect(attempt(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'lC', signatureId: 'Fault', id: 'mZombie' })).committed).toBe(false);
  });

  it('undo after adding a message restores the prior interaction', () => {
    const { state, lV } = sequenceWithLifelines();
    const before = JSON.stringify(interactionOf(state));
    applyPlan(state, addMsg(state, { sort: 'synchCall', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'start()', id: 'm1', withReply: true }));
    mustCommit(state, { type: 'undo' });
    expect(JSON.stringify(interactionOf(state))).toBe(before);
  });
});

describe('Sequence diagram — ordering and lifeline deletion impact (UML 2.5.1 §17.2.3, §17.3.3)', () => {
  function threeMessages() {
    const ctx = sequenceWithLifelines();
    const { state, lV } = ctx;
    applyPlan(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'Ignite', id: 'a' }));
    applyPlan(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: 'lE', targetLifelineId: 'lC', signatureId: 'Fault', id: 'b' }));
    applyPlan(state, addMsg(state, { sort: 'synchCall', sourceLifelineId: 'lC', targetLifelineId: 'lE', signatureId: 'start()', id: 'c' }));
    return ctx;
  }

  it('UML §17.2.3 occurrence specifications are totally ordered along a lifeline: orders are 1..n without ties', () => {
    const { state } = threeMessages();
    expect(orderedMessages(interactionOf(state)).map(m => [m.id, m.order])).toEqual([['a', 1], ['b', 2], ['c', 3]]);
  });

  it('inserting a message at a position renumbers the following messages', () => {
    const { state, lV } = threeMessages();
    applyPlan(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'Ignite', id: 'x', atIndex: 1 }));
    expect(orderedMessages(interactionOf(state)).map(m => [m.id, m.order])).toEqual([['a', 1], ['x', 2], ['b', 3], ['c', 4]]);
  });

  it('moving a message keeps a contiguous order', () => {
    const { state } = threeMessages();
    applyPlan(state, buildMoveInteractionMessageCommand(state.repository, { interactionId: INT, messageId: 'c', toIndex: 0 }));
    expect(orderedMessages(interactionOf(state)).map(m => [m.id, m.order])).toEqual([['c', 1], ['a', 2], ['b', 3]]);
  });

  it('two messages at the same position are refused by the gateway', () => {
    const { state } = threeMessages();
    const current = interactionOf(state);
    expectRefused(state, { type: 'updateElement', elementId: INT, patch: { messages: current.messages.map(m => m.id === 'b' ? { ...m, order: 1 } : m) } });
  });

  it('UML §17.3.3: deleting a lifeline deletes every message that starts or ends on it', () => {
    const { state, lV } = threeMessages();
    applyPlan(state, buildRemoveLifelineCommand(state.repository, { interactionId: INT, lifelineId: 'lC' }));
    const after = interactionOf(state);
    expect(after.lifelines.map(l => l.id)).toEqual([lV, 'lE']);
    expect(after.messages.map(m => m.id)).toEqual(['a']);
    expect(after.messages[0].order).toBe(1);
    expect(validateSysmlRepository(state.repository).diagnostics.filter(d => d.severity === 'error')).toEqual([]);
  });

  it('undo after deleting a lifeline restores the lifeline and its messages', () => {
    const { state } = threeMessages();
    const before = JSON.stringify(interactionOf(state));
    applyPlan(state, buildRemoveLifelineCommand(state.repository, { interactionId: INT, lifelineId: 'lC' }));
    mustCommit(state, { type: 'undo' });
    expect(JSON.stringify(interactionOf(state))).toBe(before);
  });

  it('deleting the part a lifeline represents leaves no lifeline representing a missing element', () => {
    const { state, parts } = threeMessages();
    deleteConfirmed(state, [parts.ecu]);
    const stillThere = (state.repository.definitions.Vehicle as { properties: Array<{ id: string }> }).properties.some(p => p.id === parts.ecu);
    if (!stillThere) {
      expect(validateSysmlRepository(state.repository).diagnostics.filter(d => d.severity === 'error' && d.code === 'MISSING_LIFELINE_REPRESENTS')).toEqual([]);
    }
  });
});

describe('Sequence diagram — Combined fragments (UML 2.5.1 §17.6)', () => {
  function twoSignals() {
    const ctx = sequenceWithLifelines();
    const { state, lV } = ctx;
    applyPlan(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'Ignite', id: 'a' }));
    applyPlan(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'lC', signatureId: 'Fault', id: 'b' }));
    applyPlan(state, addMsg(state, { sort: 'asynchSignal', sourceLifelineId: lV, targetLifelineId: 'lE', signatureId: 'Ignite', id: 'c' }));
    return ctx;
  }

  it('UML §17.6.3 alt: an alt fragment has a guarded first operand and an else operand, covering its lifelines', () => {
    const { state, lV } = twoSignals();
    applyPlan(state, buildAddFragmentCommand(state.repository, { interactionId: INT, operator: 'alt', messageIds: ['a'], guard: 'ok', id: 'f1' }));
    const fragment = interactionOf(state).fragments.find(f => f.id === 'f1')!;
    expect(fragment.operator).toBe('alt');
    expect(fragment.operands).toHaveLength(2);
    expect(fragment.operands[0]).toMatchObject({ guard: 'ok', messageIds: ['a'] });
    expect(fragment.operands[1].guard).toBe('else');
    expect([...fragment.coveredLifelineIds].sort()).toEqual([lV, 'lE'].sort());
  });

  it('UML §17.6.3 InteractionOperand guard: setting an operand guard (loop) is stored', () => {
    const { state } = twoSignals();
    applyPlan(state, buildAddFragmentCommand(state.repository, { interactionId: INT, operator: 'loop', messageIds: ['a', 'b'], id: 'fL' }));
    applyPlan(state, buildSetOperandGuardCommand(state.repository, { interactionId: INT, fragmentId: 'fL', operandIndex: 0, guard: 'i < 3' }));
    expect(interactionOf(state).fragments.find(f => f.id === 'fL')!.operands[0].guard).toBe('i < 3');
  });

  it('UML §17.6.3 InteractionOperatorKind opt: an opt fragment with a second operand is refused', () => {
    const { state } = twoSignals();
    applyPlan(state, buildAddFragmentCommand(state.repository, { interactionId: INT, operator: 'opt', messageIds: ['a'], id: 'fO' }));
    expect(attempt(state, buildAddFragmentOperandCommand(state.repository, { interactionId: INT, fragmentId: 'fO', guard: 'x', messageIds: [] })).committed).toBe(false);
  });

  it('UML §17.6.3 loop: a loop fragment with a second operand is refused', () => {
    const { state } = twoSignals();
    applyPlan(state, buildAddFragmentCommand(state.repository, { interactionId: INT, operator: 'loop', messageIds: ['a'], id: 'fL2' }));
    expect(attempt(state, buildAddFragmentOperandCommand(state.repository, { interactionId: INT, fragmentId: 'fL2', messageIds: [] })).committed).toBe(false);
  });

  it('UML §17.6.3 par: a par fragment with two operands is committed', () => {
    const { state } = twoSignals();
    applyPlan(state, buildAddFragmentCommand(state.repository, { interactionId: INT, operator: 'par', messageIds: ['a', 'b'], id: 'fP' }));
    applyPlan(state, buildAddFragmentOperandCommand(state.repository, { interactionId: INT, fragmentId: 'fP', messageIds: ['b'] }));
    const fragment = interactionOf(state).fragments.find(f => f.id === 'fP')!;
    expect(fragment.operands.map(o => o.messageIds)).toEqual([['a'], ['b']]);
  });

  it('UML §17.6.3: a fragment must enclose a contiguous run of messages — a gap is refused', () => {
    const { state } = twoSignals();
    expect(attempt(state, buildAddFragmentCommand(state.repository, { interactionId: INT, operator: 'opt', messageIds: ['a', 'c'], id: 'fGap' })).committed).toBe(false);
  });

  it('UML §17.6.3 covered: a fragment whose message touches an uncovered lifeline is refused by the gateway', () => {
    const { state, lV } = twoSignals();
    const current = interactionOf(state);
    const fragment = { id: 'fBad', operator: 'opt' as const, operands: [{ messageIds: ['b'] }], coveredLifelineIds: [lV] };
    expectRefused(state, { type: 'updateElement', elementId: INT, patch: { fragments: [...current.fragments, fragment] } });
  });

  it('undo after adding a fragment restores the prior interaction', () => {
    const { state } = twoSignals();
    const before = JSON.stringify(interactionOf(state));
    applyPlan(state, buildAddFragmentCommand(state.repository, { interactionId: INT, operator: 'alt', messageIds: ['a'], guard: 'ok', id: 'f1' }));
    mustCommit(state, { type: 'undo' });
    expect(JSON.stringify(interactionOf(state))).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// Follow-up cases added in verification (G4): undo of the extension-point cascade, legacy «extend» condition
// ---------------------------------------------------------------------------

describe('Use Case diagram — verification follow-ups (UML 2.5.1 §18.2.2)', () => {
  it('deleting an extension point cascades its «extend»; one undo restores the point, the «extend» and the use case', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'extend', sourceId: 'divert', targetId: 'fly', newExtensionPointName: 'emergency', extensionPointNewId: 'epE' }).committed).toBe(true);
    const before = canon({ rel: state.repository.relationships, ep: state.repository.extensionPoints, fly: state.repository.useCases.fly });
    const extendId = Object.values(state.repository.relationships).find(r => r.kind === 'extend')!.id;
    expect(deleteConfirmed(state, ['epE']).committed).toBe(true);
    expect(state.repository.relationships[extendId]).toBeUndefined();
    expect(state.repository.useCases.fly.extensionPointIds ?? []).not.toContain('epE');
    mustCommit(state, { type: 'undo' } as SysmlEditorCommand);
    expect(canon({ rel: state.repository.relationships, ep: state.repository.extensionPoints, fly: state.repository.useCases.fly })).toBe(before);
  });

  it('a model saved with the «extend» condition in the name loads with it in condition (nothing is lost)', () => {
    const state = useCaseModel();
    expect(connect(state, { kind: 'extend', sourceId: 'divert', targetId: 'fly', newExtensionPointName: 'emergency', extensionPointNewId: 'epE', condition: 'low fuel' } as UseCaseRelationshipInput).committed).toBe(true);
    const extend = Object.values(state.repository.relationships).find(r => r.kind === 'extend')!;
    expect(extend.condition).toBe('low fuel');
    const legacy = JSON.parse(serializeRepository(state.repository));
    const repo = legacy.repository ?? legacy;
    const { condition: _c, ...rest } = repo.relationships[extend.id];
    repo.relationships[extend.id] = { ...rest, name: 'low fuel' };
    const loaded = loadRepository(JSON.stringify(legacy));
    expect(loaded.repository.relationships[extend.id].condition).toBe('low fuel');
    expect(loaded.repository.relationships[extend.id].name ?? '').toBe('');
  });
});
