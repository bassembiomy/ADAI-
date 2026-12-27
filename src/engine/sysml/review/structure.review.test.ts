/**
 * SysML v1.6 final review — BDD, inheritance and model tree (acceptance suite).
 *
 * Every expectation is taken from OMG SysML 1.6 / UML 2.5.1 and Cameo practice,
 * not from the current behaviour of the tool. Cases drive the same command
 * gateway the editor dispatches (results merged into the state as the editor
 * does) or the pure rule functions the canvas uses to offer tools.
 */
import { describe, expect, it } from 'vitest';
import {
  computeImpactHash,
  createSysmlGatewayState,
  executeSysmlCommand,
  projectLegacyDiagram,
  type SysmlGatewayState,
} from '../../../services/sysmlCommandGateway';
import * as F from '../../../features/modelExplorer/adapters/modelExplorerFactories';
import { getCanvasRelationshipKinds } from '../../../services/sysmlConnectionUi';
import { OWNERSHIP_MATRIX, evaluateOwnership } from '../capabilities/ownershipPolicy';
import type { SemanticElement } from '../domain/base';
import { resolveInheritedFeatures, validateBlockDefinition } from '../bdd';
import { validateSysmlRepository } from '../validation';
import type {
  BlockDefinition,
  Multiplicity,
  PropertyDefinition,
  SysmlRelationship,
  ValueTypeDefinition,
} from '../model';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

type Command = Record<string, unknown> & { type: string };

function run(state: SysmlGatewayState, command: Command) {
  const result = executeSysmlCommand(state, command as never);
  if (result.committed) Object.assign(state, result);
  return result;
}

function commit(state: SysmlGatewayState, command: Command) {
  const result = run(state, command);
  expect(result.committed, `${command.type}: ${JSON.stringify(result.diagnostics)}`).toBe(true);
  return result;
}

function make(state: SysmlGatewayState, element: unknown) {
  return commit(state, { type: 'createElement', element });
}

/** Illegal command: not committed, at least one error diagnostic, repository untouched. */
function expectRejected(state: SysmlGatewayState, command: Command) {
  const before = state.repository;
  const revision = before.revision;
  const snapshot = JSON.stringify(before);
  const result = run(state, command);
  expect(result.committed, `expected rejection of ${command.type}`).toBe(false);
  expect(result.diagnostics.filter(d => d.severity === 'error').length).toBeGreaterThan(0);
  expect(state.repository).toBe(before);
  expect(state.repository.revision).toBe(revision);
  expect(JSON.stringify(state.repository)).toBe(snapshot);
  return result;
}

/** Delete as the editor does: confirm the impact the gateway reports. */
function deleteConfirmed(state: SysmlGatewayState, elementIds: string[]) {
  let result = run(state, { type: 'deleteElements', elementIds });
  if (!result.committed && result.impact) {
    result = run(state, { type: 'deleteElements', elementIds, confirmedImpactHash: computeImpactHash(result.impact) });
  }
  return result;
}

const one: Multiplicity = { lower: 1, upper: 1, ordered: false, unique: true };
const mult = (lower: number, upper: number | '*'): Multiplicity => ({ lower, upper, ordered: false, unique: true });

const blk = (state: SysmlGatewayState, id: string) => state.repository.definitions[id] as BlockDefinition;

function addBlock(state: SysmlGatewayState, id: string, ownerId = 'model', extra: Partial<BlockDefinition> = {}) {
  make(state, { ...F.createBlock({ id, name: id.charAt(0).toUpperCase() + id.slice(1), ownerId }), ...extra });
}
function addPackage(state: SysmlGatewayState, id: string, ownerId = 'model') {
  make(state, F.createPackage({ id, name: id.toUpperCase(), ownerId }));
}
function addValueType(state: SysmlGatewayState, id: string, ownerId = 'model', extra: Partial<ValueTypeDefinition> = {}) {
  make(state, { ...F.createValueType({ id, name: id.charAt(0).toUpperCase() + id.slice(1), ownerId }), ...extra });
}
let reqCounter = 0;
function addRequirement(state: SysmlGatewayState, id: string, ownerId = 'model') {
  reqCounter += 1;
  make(state, { ...F.createRequirement({ id, name: id.toUpperCase(), ownerId, text: 'The system shall work.' }), requirementId: `REQ-${reqCounter}-${id}` });
}

function rel(id: string, kind: SysmlRelationship['kind'], sourceId: string, targetId: string, extra: Partial<SysmlRelationship> = {}): SysmlRelationship {
  return { id, kind, sourceId, targetId, name: '', ...extra };
}

function ownProperty(state: SysmlGatewayState, ownerBlockId: string, propertyKind: 'part' | 'reference' | 'value', featureId: string, typeId?: string, name?: string) {
  return run(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId, propertyKind, typeId, name: name ?? featureId, featureId } });
}

function setProperties(state: SysmlGatewayState, blockId: string, properties: PropertyDefinition[]) {
  return run(state, { type: 'updateElement', elementId: blockId, patch: { properties } });
}

function errorsOf(state: SysmlGatewayState) {
  return validateSysmlRepository(state.repository).diagnostics.filter(d => d.severity === 'error');
}

function fresh(): SysmlGatewayState {
  return createSysmlGatewayState();
}

/** Two blocks Whole / Part plus a ValueType Real and a Requirement R1 in package P. */
function bddFixture() {
  const state = fresh();
  addPackage(state, 'p');
  addBlock(state, 'whole', 'p');
  addBlock(state, 'part', 'p');
  addValueType(state, 'real', 'p');
  addRequirement(state, 'r1', 'p');
  return state;
}

// ---------------------------------------------------------------------------
// 1. Block definition elements
// ---------------------------------------------------------------------------

describe('BDD definition elements (SysML 1.6 §8.3.2)', () => {
  it('§8.3.2.1 Block: a Block created in a Package is owned by it and is neither abstract nor leaf by default', () => {
    const state = fresh();
    addPackage(state, 'p');
    addBlock(state, 'vehicle', 'p');
    expect(blk(state, 'vehicle')).toMatchObject({ kind: 'block', ownerId: 'p', isAbstract: false, isLeaf: false });
    expect(errorsOf(state)).toEqual([]);
  });

  it('undo of Block creation restores the previous model', () => {
    const state = fresh();
    addPackage(state, 'p');
    const before = JSON.stringify(state.repository.definitions);
    addBlock(state, 'vehicle', 'p');
    commit(state, { type: 'undo' });
    expect(state.repository.definitions.vehicle).toBeUndefined();
    expect(JSON.stringify(state.repository.definitions)).toBe(before);
  });

  it('§8.3.2.10/§8.3.2.11 ValueType with Unit and QuantityKind (QUDV) is stored with both references', () => {
    const state = fresh();
    make(state, F.createQuantityKind({ id: 'qk-length', name: 'Length', ownerId: 'model' }));
    make(state, F.createUnit({ id: 'u-m', name: 'metre', symbol: 'm', quantityKindId: 'qk-length', ownerId: 'model' }));
    addValueType(state, 'length', 'model', { name: 'LengthInMetres', unitId: 'u-m', quantityKindId: 'qk-length' });
    expect(state.repository.definitions.length).toMatchObject({ kind: 'valueType', unitId: 'u-m', quantityKindId: 'qk-length' });
    expect(errorsOf(state)).toEqual([]);
  });

  it('§8.3.2.10 ValueType.unit must be a Unit: a ValueType whose unit is a Block is rejected', () => {
    const state = fresh();
    addBlock(state, 'notAUnit');
    expectRejected(state, { type: 'createElement', element: { ...F.createValueType({ id: 'bad', name: 'Bad', ownerId: 'model' }), unitId: 'notAUnit' } });
  });

  it('UML §10.2 Enumeration is created with its literals', () => {
    const state = fresh();
    make(state, F.createEnumeration({ id: 'mode', name: 'Mode', ownerId: 'model', literals: ['off', 'on'] }));
    expect(state.repository.definitions.mode).toMatchObject({ kind: 'enumeration', literals: ['off', 'on'] });
  });

  it('§8.3.2.9 InterfaceBlock is created as its own definition kind', () => {
    const state = fresh();
    make(state, F.createInterface({ id: 'ifc', name: 'PowerIF', ownerId: 'model' }));
    expect(state.repository.definitions.ifc).toMatchObject({ kind: 'interface', ownerId: 'model' });
  });

  it('§10.3.2.1 ConstraintBlock is created with its parameters and constraint expression', () => {
    const state = fresh();
    addValueType(state, 'real');
    make(state, F.createConstraintBlock({
      id: 'newton', name: 'Newton', ownerId: 'model',
      parameters: [{ id: 'f', name: 'f', typeId: 'real' }, { id: 'm', name: 'm', typeId: 'real' }, { id: 'a', name: 'a', typeId: 'real' }],
      constraints: ['f = m * a'],
    }));
    expect(state.repository.definitions.newton).toMatchObject({ kind: 'constraintBlock', constraints: ['f = m * a'] });
    expect((state.repository.definitions.newton as { parameters: unknown[] }).parameters).toHaveLength(3);
  });

  it('UML §9.2.3 isAbstract can be set on a Block (property panel) and undone', () => {
    const state = fresh();
    addBlock(state, 'vehicle');
    commit(state, { type: 'updateElement', elementId: 'vehicle', patch: { isAbstract: true } });
    expect(blk(state, 'vehicle').isAbstract).toBe(true);
    commit(state, { type: 'undo' });
    expect(blk(state, 'vehicle').isAbstract).toBe(false);
  });

  it('UML §9.2.3 isLeaf can be set on a Block that has no specializations', () => {
    const state = fresh();
    addBlock(state, 'vehicle');
    commit(state, { type: 'updateElement', elementId: 'vehicle', patch: { isLeaf: true } });
    expect(blk(state, 'vehicle').isLeaf).toBe(true);
  });

  it('UML §9.9.7 isLeaf: a Block that is already specialized cannot be made leaf', () => {
    const state = fresh();
    addBlock(state, 'vehicle');
    addBlock(state, 'car');
    make(state, rel('g', 'generalization', 'car', 'vehicle'));
    expectRejected(state, { type: 'updateElement', elementId: 'vehicle', patch: { isLeaf: true } });
  });
});

// ---------------------------------------------------------------------------
// 2. Properties
// ---------------------------------------------------------------------------

describe('Block properties (SysML 1.6 §8.3.2.1 / UML §9.5)', () => {
  it('§8.3.2.1 part property typed by a Block is owned by the Block with kind part', () => {
    const state = bddFixture();
    expect(ownProperty(state, 'whole', 'part', 'p-engine', 'part', 'engine').committed).toBe(true);
    expect(blk(state, 'whole').properties).toEqual([expect.objectContaining({ id: 'p-engine', kind: 'part', typeId: 'part', name: 'engine' })]);
    expect(errorsOf(state)).toEqual([]);
  });

  it('undo of part property creation removes the property', () => {
    const state = bddFixture();
    expect(ownProperty(state, 'whole', 'part', 'p-engine', 'part').committed).toBe(true);
    commit(state, { type: 'undo' });
    expect(blk(state, 'whole').properties).toEqual([]);
  });

  it('§8.3.2.1 reference property typed by a Block is accepted', () => {
    const state = bddFixture();
    expect(ownProperty(state, 'whole', 'reference', 'p-ref', 'part').committed).toBe(true);
    expect(blk(state, 'whole').properties[0]).toMatchObject({ kind: 'reference', typeId: 'part' });
  });

  it('§8.3.2.15 value property typed by a ValueType is accepted', () => {
    const state = bddFixture();
    expect(ownProperty(state, 'whole', 'value', 'p-mass', 'real', 'mass').committed).toBe(true);
    expect(blk(state, 'whole').properties[0]).toMatchObject({ kind: 'value', typeId: 'real' });
  });

  it('§8.3.2.15 value property typed by an Enumeration (a DataType value type, Cameo "values") is accepted', () => {
    const state = bddFixture();
    make(state, F.createEnumeration({ id: 'mode', name: 'Mode', ownerId: 'p', literals: ['off', 'on'] }));
    const result = ownProperty(state, 'whole', 'value', 'p-mode', 'mode', 'mode');
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
  });

  it('§8.3.2.15 a value property typed by a Block is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'whole', propertyKind: 'value', typeId: 'part', name: 'v', featureId: 'p-v' } });
  });

  it('§8.3.2.1 a part property typed by a ValueType is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'whole', propertyKind: 'part', typeId: 'real', name: 'x', featureId: 'p-x' } });
  });

  it('§8.3.2.1 a part property typed by a Requirement is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'whole', propertyKind: 'part', typeId: 'r1', name: 'x', featureId: 'p-x' } });
  });

  it('UML §7.5.3 multiplicity [0..*] on a part property is accepted', () => {
    const state = bddFixture();
    const result = setProperties(state, 'whole', [{ id: 'p-wheels', name: 'wheels', kind: 'part', typeId: 'part', multiplicity: mult(0, '*') }]);
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
    expect(blk(state, 'whole').properties[0].multiplicity).toMatchObject({ lower: 0, upper: '*' });
  });

  it('UML §7.5.3 multiplicity upper < lower ([3..1]) is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'updateElement', elementId: 'whole', patch: { properties: [{ id: 'p-w', name: 'w', kind: 'part', typeId: 'part', multiplicity: mult(3, 1) }] } });
  });

  it('UML §7.5.3 multiplicity with negative lower bound is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'updateElement', elementId: 'whole', patch: { properties: [{ id: 'p-w', name: 'w', kind: 'part', typeId: 'part', multiplicity: mult(-1, 2) }] } });
  });

  it('UML §9.9.4 / §7.8.2.4 two features of one Block with the same name are not distinguishable — rejected', () => {
    const state = bddFixture();
    expect(ownProperty(state, 'whole', 'part', 'p-a', 'part', 'engine').committed).toBe(true);
    expectRejected(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'whole', propertyKind: 'reference', typeId: 'part', name: 'engine', featureId: 'p-b' } });
  });
});

// ---------------------------------------------------------------------------
// 3. Associations on a BDD
// ---------------------------------------------------------------------------

describe('Associations on a BDD (UML 2.5 §11.5, SysML 1.6 §8.3.1.2)', () => {
  it('composition Block→Block is committed with the whole at the source (diamond) end', () => {
    const state = bddFixture();
    make(state, rel('c1', 'composition', 'whole', 'part'));
    expect(state.repository.relationships.c1).toMatchObject({ kind: 'composition', sourceId: 'whole', targetId: 'part' });
    expect(errorsOf(state)).toEqual([]);
  });

  it('UML §11.5.3 / SysML §8.3.1.2: a composition gives the whole a part property typed by the part (Cameo creates the member end)', () => {
    const state = bddFixture();
    make(state, rel('c1', 'composition', 'whole', 'part', { targetRole: 'engine', targetMultiplicity: mult(1, 1) }));
    const partProps = blk(state, 'whole').properties.filter(p => p.typeId === 'part');
    expect(partProps).toHaveLength(1);
    expect(partProps[0].kind).toBe('part');
  });

  it('UML §11.5.3: the composition part-end role name and multiplicity are those of the whole\'s part property', () => {
    const state = bddFixture();
    make(state, rel('c1', 'composition', 'whole', 'part', { targetRole: 'wheels', targetMultiplicity: mult(0, 4) }));
    const end = blk(state, 'whole').properties.find(p => p.typeId === 'part');
    expect(end).toMatchObject({ name: 'wheels', multiplicity: expect.objectContaining({ lower: 0, upper: 4 }) });
  });

  it('UML §9.5.3: the composite (whole) end of a composition has upper multiplicity ≤ 1', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createElement', element: rel('c1', 'composition', 'whole', 'part', { sourceMultiplicity: mult(0, 2) }) });
  });

  it('UML §7.5.3: a composition part end [0..*] is accepted', () => {
    const state = bddFixture();
    make(state, rel('c1', 'composition', 'whole', 'part', { sourceMultiplicity: mult(1, 1), targetMultiplicity: mult(0, '*') }));
    expect(state.repository.relationships.c1.targetMultiplicity).toMatchObject({ lower: 0, upper: '*' });
  });

  it('UML §7.5.3: an association end with upper < lower is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createElement', element: rel('a1', 'association', 'whole', 'part', { targetMultiplicity: mult(5, 2) }) });
  });

  it('UML §11.5.3: a reflexive composition (Folder ◆ Folder [0..*]) is legal', () => {
    const state = fresh();
    addBlock(state, 'folder');
    const result = run(state, { type: 'createElement', element: rel('c1', 'composition', 'folder', 'folder', { sourceMultiplicity: mult(0, 1), targetMultiplicity: mult(0, '*') }) });
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
  });

  it('UML §11.5.3: a reflexive association (Person–Person) is legal', () => {
    const state = fresh();
    addBlock(state, 'person');
    const result = run(state, { type: 'createElement', element: rel('a1', 'association', 'person', 'person', { sourceRole: 'manager', targetRole: 'reports' }) });
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
  });

  it('shared aggregation Block→Block is committed', () => {
    const state = bddFixture();
    make(state, rel('s1', 'sharedAggregation', 'whole', 'part'));
    expect(state.repository.relationships.s1).toMatchObject({ kind: 'sharedAggregation', sourceId: 'whole', targetId: 'part' });
  });

  it('SysML §8.3.2.1: a shared aggregation gives the whole a reference property typed by the part (Cameo)', () => {
    const state = bddFixture();
    make(state, rel('s1', 'sharedAggregation', 'whole', 'part', { targetRole: 'user' }));
    const ends = blk(state, 'whole').properties.filter(p => p.typeId === 'part');
    expect(ends).toHaveLength(1);
    expect(ends[0].kind).toBe('reference');
  });

  it('UML §11.5.3: a plain association keeps its role names and navigability', () => {
    const state = bddFixture();
    make(state, rel('a1', 'association', 'whole', 'part', { sourceRole: 'owner', targetRole: 'item', sourceNavigable: false, targetNavigable: true }));
    expect(state.repository.relationships.a1).toMatchObject({ sourceRole: 'owner', targetRole: 'item', sourceNavigable: false, targetNavigable: true });
  });

  it('association from a part property to the Block that types it (property member end) is legal', () => {
    const state = bddFixture();
    expect(ownProperty(state, 'whole', 'part', 'p-engine', 'part', 'engine').committed).toBe(true);
    make(state, rel('a1', 'association', 'p-engine', 'part'));
    expect(state.repository.relationships.a1).toMatchObject({ sourceId: 'p-engine', targetId: 'part' });
  });

  it('association from a part property to a Block that does not type it is illegal', () => {
    const state = bddFixture();
    addBlock(state, 'other', 'p');
    expect(ownProperty(state, 'whole', 'part', 'p-engine', 'part', 'engine').committed).toBe(true);
    expectRejected(state, { type: 'createElement', element: rel('a1', 'association', 'p-engine', 'other') });
  });

  it('SysML §16.3.2.4 Requirement constraint: a Requirement may not participate in an Association', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createElement', element: rel('a1', 'association', 'whole', 'r1') });
  });

  it('SysML §8.3.2.1: composition Block→ValueType is illegal (a part is typed by a Block)', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createElement', element: rel('c1', 'composition', 'whole', 'real') });
  });

  it('SysML §16.3.2.4: composition Block→Requirement is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createElement', element: rel('c1', 'composition', 'whole', 'r1') });
  });

  it('shared aggregation Block→ValueType is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createElement', element: rel('s1', 'sharedAggregation', 'whole', 'real') });
  });

  it('a duplicate composition between the same Blocks with the same role is rejected', () => {
    const state = bddFixture();
    make(state, rel('c1', 'composition', 'whole', 'part', { targetRole: 'engine' }));
    expectRejected(state, { type: 'createElement', element: rel('c2', 'composition', 'whole', 'part', { targetRole: 'engine' }) });
  });

  it('undo of a composition removes the relationship and any end it created', () => {
    const state = bddFixture();
    const before = JSON.stringify({ d: state.repository.definitions, r: state.repository.relationships });
    make(state, rel('c1', 'composition', 'whole', 'part', { targetRole: 'engine' }));
    commit(state, { type: 'undo' });
    expect(JSON.stringify({ d: state.repository.definitions, r: state.repository.relationships })).toBe(before);
  });

  it('Cameo: deleting a composition removes its member-end part property from the whole (association and property stay in sync)', () => {
    const state = bddFixture();
    const propsBefore = JSON.stringify(blk(state, 'whole').properties);
    make(state, rel('c1', 'composition', 'whole', 'part', { targetRole: 'engine' }));
    const result = deleteConfirmed(state, ['c1']);
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
    expect(state.repository.relationships.c1).toBeUndefined();
    expect(JSON.stringify(blk(state, 'whole').properties)).toBe(propsBefore);
  });

  it('Cameo: deleting the member-end property also removes (or refuses while) its association — no dangling association', () => {
    const state = bddFixture();
    expect(ownProperty(state, 'whole', 'part', 'p-engine', 'part', 'engine').committed).toBe(true);
    make(state, rel('a1', 'association', 'p-engine', 'part'));
    const result = deleteConfirmed(state, ['p-engine']);
    const propertyGone = !blk(state, 'whole').properties.some(p => p.id === 'p-engine');
    const associationGone = !state.repository.relationships.a1;
    // Either both are gone (cascade) or neither (refused); never a dangling association.
    expect(propertyGone).toBe(associationGone);
    if (result.committed) expect(propertyGone).toBe(true);
    expect(errorsOf(state)).toEqual([]);
  });

  it('removing the member-end property through the Block property list keeps model and association consistent', () => {
    const state = bddFixture();
    expect(ownProperty(state, 'whole', 'part', 'p-engine', 'part', 'engine').committed).toBe(true);
    make(state, rel('a1', 'association', 'p-engine', 'part'));
    run(state, { type: 'updateElement', elementId: 'whole', patch: { properties: [] } });
    const propertyGone = !blk(state, 'whole').properties.some(p => p.id === 'p-engine');
    const associationGone = !state.repository.relationships.a1;
    expect(propertyGone).toBe(associationGone);
    expect(errorsOf(state)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 4. Generalization
// ---------------------------------------------------------------------------

describe('Generalization (UML 2.5 §9.9.7, SysML 1.6 §8.3.2)', () => {
  function inheritanceFixture() {
    const state = fresh();
    addBlock(state, 'vehicle');
    addBlock(state, 'car');
    addBlock(state, 'engine');
    expect(ownProperty(state, 'vehicle', 'part', 'p-engine', 'engine', 'engine').committed).toBe(true);
    commit(state, { type: 'createOwnedPort', ownerBlockId: 'vehicle', portKind: 'umlPort', name: 'power' });
    commit(state, { type: 'updateElement', elementId: 'vehicle', patch: { operations: ['start()'] } });
    return state;
  }

  it('Block→Block generalization is legal and the subtype inherits properties, ports and operations', () => {
    const state = inheritanceFixture();
    make(state, rel('g', 'generalization', 'car', 'vehicle'));
    const features = resolveInheritedFeatures(state.repository, 'car');
    expect(features.properties.map(p => p.id)).toContain('p-engine');
    expect(features.ports.map(p => p.name)).toContain('power');
    expect(features.operations).toContain('start()');
    expect(features.properties.find(p => p.id === 'p-engine')?.inheritedFromId).toBe('vehicle');
    expect(errorsOf(state)).toEqual([]);
  });

  it('undo of a generalization removes the inherited features', () => {
    const state = inheritanceFixture();
    make(state, rel('g', 'generalization', 'car', 'vehicle'));
    commit(state, { type: 'undo' });
    expect(state.repository.relationships.g).toBeUndefined();
    expect(resolveInheritedFeatures(state.repository, 'car').properties).toEqual([]);
  });

  it('transitive inheritance: C→B→A gives C the features of A', () => {
    const state = inheritanceFixture();
    addBlock(state, 'sportsCar');
    make(state, rel('g1', 'generalization', 'car', 'vehicle'));
    make(state, rel('g2', 'generalization', 'sportsCar', 'car'));
    expect(resolveInheritedFeatures(state.repository, 'sportsCar').properties.map(p => p.id)).toContain('p-engine');
  });

  it('multiple inheritance (UML §9.9.7 allows several generals) is legal and merges both features', () => {
    const state = inheritanceFixture();
    addBlock(state, 'boat');
    addBlock(state, 'hull');
    expect(ownProperty(state, 'boat', 'part', 'p-hull', 'hull', 'hull').committed).toBe(true);
    addBlock(state, 'amphibian');
    make(state, rel('g1', 'generalization', 'amphibian', 'vehicle'));
    make(state, rel('g2', 'generalization', 'amphibian', 'boat'));
    const ids = resolveInheritedFeatures(state.repository, 'amphibian').properties.map(p => p.id);
    expect(ids).toEqual(expect.arrayContaining(['p-engine', 'p-hull']));
  });

  it('an abstract Block can be specialized', () => {
    const state = inheritanceFixture();
    commit(state, { type: 'updateElement', elementId: 'vehicle', patch: { isAbstract: true } });
    make(state, rel('g', 'generalization', 'car', 'vehicle'));
    expect(state.repository.relationships.g).toBeDefined();
  });

  it('ValueType→ValueType generalization is legal', () => {
    const state = fresh();
    addValueType(state, 'real');
    addValueType(state, 'length');
    make(state, rel('g', 'generalization', 'length', 'real'));
    expect(state.repository.relationships.g).toMatchObject({ kind: 'generalization' });
  });

  it('InterfaceBlock→InterfaceBlock generalization is legal', () => {
    const state = fresh();
    make(state, F.createInterface({ id: 'if1', name: 'If1', ownerId: 'model' }));
    make(state, F.createInterface({ id: 'if2', name: 'If2', ownerId: 'model' }));
    make(state, rel('g', 'generalization', 'if2', 'if1'));
    expect(state.repository.relationships.g).toBeDefined();
  });

  it('UML §9.9.7 (general must be conformant metaclass): Block→ValueType generalization is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createElement', element: rel('g', 'generalization', 'whole', 'real') });
  });

  it('ValueType→Block generalization is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createElement', element: rel('g', 'generalization', 'real', 'whole') });
  });

  it('SysML §16.3.2.4: Block→Requirement generalization is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createElement', element: rel('g', 'generalization', 'whole', 'r1') });
  });

  it('SysML §16.3.2.4 [5]: a Requirement may not participate in a generalization (Requirement→Requirement)', () => {
    const state = bddFixture();
    addRequirement(state, 'r2', 'p');
    expectRejected(state, { type: 'createElement', element: rel('g', 'generalization', 'r2', 'r1') });
  });

  it('Actor→Block generalization is illegal', () => {
    const state = bddFixture();
    make(state, F.createActor({ id: 'driver', name: 'Driver', ownerId: 'p' }));
    expectRejected(state, { type: 'createElement', element: rel('g', 'generalization', 'driver', 'whole') });
  });

  it('UML §9.9.7 Classifier constraint non_final_parents / no cycles: self-generalization is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createElement', element: rel('g', 'generalization', 'whole', 'whole') });
  });

  it('UML §9.9.7 no_cycles_in_generalization: A→B then B→A is illegal', () => {
    const state = bddFixture();
    make(state, rel('g1', 'generalization', 'whole', 'part'));
    expectRejected(state, { type: 'createElement', element: rel('g2', 'generalization', 'part', 'whole') });
  });

  it('UML §9.9.7 no_cycles_in_generalization: a three-element cycle A→B→C→A is illegal', () => {
    const state = bddFixture();
    addBlock(state, 'c', 'p');
    make(state, rel('g1', 'generalization', 'whole', 'part'));
    make(state, rel('g2', 'generalization', 'part', 'c'));
    expectRejected(state, { type: 'createElement', element: rel('g3', 'generalization', 'c', 'whole') });
  });

  it('UML §9.9.7 non_final_parents: specializing an isLeaf Block is illegal', () => {
    const state = bddFixture();
    commit(state, { type: 'updateElement', elementId: 'part', patch: { isLeaf: true } });
    expectRejected(state, { type: 'createElement', element: rel('g', 'generalization', 'whole', 'part') });
  });

  it('a duplicate generalization between the same specific and general is illegal', () => {
    const state = bddFixture();
    make(state, rel('g1', 'generalization', 'whole', 'part'));
    expectRejected(state, { type: 'createElement', element: rel('g2', 'generalization', 'whole', 'part') });
  });

  it('UML §9.5.3 redefinition: a subtype property may redefine an inherited property with the same type', () => {
    const state = inheritanceFixture();
    make(state, rel('g', 'generalization', 'car', 'vehicle'));
    const result = setProperties(state, 'car', [{ id: 'p-car-engine', name: 'engine', kind: 'part', typeId: 'engine', multiplicity: one, redefinesId: 'p-engine' }]);
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
    const props = resolveInheritedFeatures(state.repository, 'car').properties;
    expect(props.map(p => p.id)).toContain('p-car-engine');
    expect(props.map(p => p.id)).not.toContain('p-engine');
  });

  it('UML §9.9.17 redefinition consistency: narrowing the type to a subtype of the original is legal', () => {
    const state = inheritanceFixture();
    addBlock(state, 'v8');
    make(state, rel('g', 'generalization', 'car', 'vehicle'));
    make(state, rel('gv8', 'generalization', 'v8', 'engine'));
    const result = setProperties(state, 'car', [{ id: 'p-car-engine', name: 'engine', kind: 'part', typeId: 'v8', multiplicity: one, redefinesId: 'p-engine' }]);
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
  });

  it('UML §9.9.17 redefinition consistency: redefining with an unrelated type is illegal', () => {
    const state = inheritanceFixture();
    addBlock(state, 'battery');
    make(state, rel('g', 'generalization', 'car', 'vehicle'));
    expectRejected(state, { type: 'updateElement', elementId: 'car', patch: { properties: [{ id: 'p-car-engine', name: 'engine', kind: 'part', typeId: 'battery', multiplicity: one, redefinesId: 'p-engine' }] } });
  });

  it('UML §9.5.3 redefinedProperty must be inherited: redefining a property of an unrelated Block is illegal', () => {
    const state = inheritanceFixture();
    // car does NOT specialize vehicle here.
    expectRejected(state, { type: 'updateElement', elementId: 'car', patch: { properties: [{ id: 'p-car-engine', name: 'engine', kind: 'part', typeId: 'engine', multiplicity: one, redefinesId: 'p-engine' }] } });
  });

  it('UML §9.9.17: a redefining property cannot widen the multiplicity of the redefined one', () => {
    const state = inheritanceFixture();
    make(state, rel('g', 'generalization', 'car', 'vehicle'));
    expectRejected(state, { type: 'updateElement', elementId: 'car', patch: { properties: [{ id: 'p-car-engine', name: 'engine', kind: 'part', typeId: 'engine', multiplicity: mult(0, '*'), redefinesId: 'p-engine' }] } });
  });

  it('UML §9.2.3.3 hiding: an owned property named like an inherited one hides it — the subtype shows one "engine"', () => {
    const state = inheritanceFixture();
    make(state, rel('g', 'generalization', 'car', 'vehicle'));
    commit(state, { type: 'updateElement', elementId: 'car', patch: { properties: [{ id: 'p-car-engine', name: 'engine', kind: 'part', typeId: 'engine', multiplicity: one }] } });
    const named = resolveInheritedFeatures(state.repository, 'car').properties.filter(p => p.name === 'engine');
    expect(named.map(p => p.id)).toEqual(['p-car-engine']);
  });
});

// ---------------------------------------------------------------------------
// 5. Ports on Blocks (BDD ports compartment)
// ---------------------------------------------------------------------------

describe('Ports defined on Blocks (SysML 1.6 §9.3.2)', () => {
  it('§9.3.2.12 ProxyPort typed by an InterfaceBlock is created with the ProxyPort stereotype', () => {
    const state = bddFixture();
    make(state, F.createInterface({ id: 'ifc', name: 'PowerIF', ownerId: 'p' }));
    commit(state, { type: 'createOwnedPort', ownerBlockId: 'whole', portKind: 'proxyPort', typeId: 'ifc', name: 'pwr' });
    expect(blk(state, 'whole').ports[0]).toMatchObject({ kind: 'proxy', typeId: 'ifc', name: 'pwr', appliedStereotypeIds: ['ProxyPort'] });
  });

  it('§9.3.2.12 ProxyPort typed by a (non-interface) Block is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createOwnedPort', ownerBlockId: 'whole', portKind: 'proxyPort', typeId: 'part', name: 'pwr' });
  });

  it('§9.3.2.8 FullPort typed by a Block is legal', () => {
    const state = bddFixture();
    commit(state, { type: 'createOwnedPort', ownerBlockId: 'whole', portKind: 'fullPort', typeId: 'part', name: 'fp' });
    expect(blk(state, 'whole').ports[0]).toMatchObject({ kind: 'full', typeId: 'part' });
  });

  it('a standard UML port is created untyped with multiplicity 1 and direction inout', () => {
    const state = bddFixture();
    commit(state, { type: 'createOwnedPort', ownerBlockId: 'whole', portKind: 'umlPort', name: 'p1' });
    expect(blk(state, 'whole').ports[0]).toMatchObject({ kind: 'standard', multiplicity: expect.objectContaining({ lower: 1, upper: 1 }) });
  });

  it('a port cannot be owned by a ValueType (UML §11.3: ports belong to EncapsulatedClassifiers)', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createOwnedPort', ownerBlockId: 'real', portKind: 'umlPort', name: 'p1' });
  });

  it('port typed by a Requirement is illegal', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createOwnedPort', ownerBlockId: 'whole', portKind: 'fullPort', typeId: 'r1', name: 'p1' });
  });

  it('undo of port creation removes the port', () => {
    const state = bddFixture();
    commit(state, { type: 'createOwnedPort', ownerBlockId: 'whole', portKind: 'umlPort', name: 'p1' });
    commit(state, { type: 'undo' });
    expect(blk(state, 'whole').ports).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 6. Model tree / ownership
// ---------------------------------------------------------------------------

const owner = (metaclass: string): SemanticElement => ({ id: 'o', name: 'o', metaclass, namespace: [], ownerId: null } as unknown as SemanticElement);

describe('Ownership policy (UML §7.4 / §12.2 Packages, SysML §7)', () => {
  it('OWNERSHIP_MATRIX: a Package owns Packages, Blocks, Requirements and Diagrams', () => {
    for (const kind of ['Package', 'Block', 'Requirement', 'Diagram', 'ValueType', 'InterfaceBlock', 'ConstraintBlock'] as const) {
      expect(OWNERSHIP_MATRIX.Package).toContain(kind);
      expect(evaluateOwnership(owner('Package'), kind as never).allowed).toBe(true);
    }
  });

  it('evaluateOwnership: a Block cannot own a Package', () => {
    expect(evaluateOwnership(owner('Block'), 'Package' as never)).toMatchObject({ allowed: false, code: 'ILLEGAL_OWNERSHIP' });
  });

  it('evaluateOwnership: a Requirement cannot own a Block', () => {
    expect(evaluateOwnership(owner('Requirement'), 'Block' as never).allowed).toBe(false);
  });

  it('evaluateOwnership: a Requirement owns sub-Requirements (SysML §16.3.2.4 containment)', () => {
    expect(evaluateOwnership(owner('Requirement'), 'Requirement' as never).allowed).toBe(true);
  });

  it('evaluateOwnership: a ValueType cannot own a Block', () => {
    expect(evaluateOwnership(owner('ValueType'), 'Block' as never).allowed).toBe(false);
  });

  it('createElement: a Block owned by a Requirement is rejected', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createElement', element: F.createBlock({ id: 'x', name: 'X', ownerId: 'r1' }) });
  });

  it('createElement: a Package owned by a Block is rejected', () => {
    const state = bddFixture();
    expectRejected(state, { type: 'createElement', element: F.createPackage({ id: 'px', name: 'PX', ownerId: 'whole' }) });
  });

  it('createElement: an element whose owner does not exist is rejected', () => {
    const state = fresh();
    expectRejected(state, { type: 'createElement', element: F.createBlock({ id: 'x', name: 'X', ownerId: 'nowhere' }) });
  });
});

describe('moveElements and the model tree', () => {
  function treeFixture() {
    const state = fresh();
    addPackage(state, 'a');
    addPackage(state, 'b', 'a');
    addPackage(state, 'c', 'b');
    addBlock(state, 'engine', 'a');
    addRequirement(state, 'r1', 'a');
    addValueType(state, 'real', 'a');
    return state;
  }

  it('moving a Block into another Package commits and updates ownerId and qualified namespace', () => {
    const state = treeFixture();
    commit(state, { type: 'moveElements', elementIds: ['engine'], targetOwnerId: 'c' });
    expect(blk(state, 'engine').ownerId).toBe('c');
    expect(blk(state, 'engine').namespace).toEqual(['A', 'B', 'C']);
  });

  it('undo of a move restores ownerId and namespace', () => {
    const state = treeFixture();
    const before = JSON.stringify(blk(state, 'engine'));
    commit(state, { type: 'moveElements', elementIds: ['engine'], targetOwnerId: 'c' });
    commit(state, { type: 'undo' });
    expect(JSON.stringify(blk(state, 'engine'))).toBe(before);
  });

  it('moving a Package recomputes the namespace of everything it owns', () => {
    const state = treeFixture();
    addBlock(state, 'deep', 'c');
    commit(state, { type: 'moveElements', elementIds: ['c'], targetOwnerId: 'model' });
    expect(blk(state, 'deep').namespace).toEqual(['C']);
  });

  it('UML §7.4.3 (no circular ownership): moving a Package into its own descendant is illegal', () => {
    const state = treeFixture();
    expectRejected(state, { type: 'moveElements', elementIds: ['a'], targetOwnerId: 'c' });
  });

  it('moving a Package into itself is illegal', () => {
    const state = treeFixture();
    expectRejected(state, { type: 'moveElements', elementIds: ['b'], targetOwnerId: 'b' });
  });

  it('moving a Block into a ValueType (not a namespace for Blocks) is illegal', () => {
    const state = treeFixture();
    expectRejected(state, { type: 'moveElements', elementIds: ['engine'], targetOwnerId: 'real' });
  });

  it('moving a Package into a Block is illegal', () => {
    const state = treeFixture();
    addBlock(state, 'host', 'a');
    expectRejected(state, { type: 'moveElements', elementIds: ['b'], targetOwnerId: 'host' });
  });

  it('moving a Block into a Requirement is illegal', () => {
    const state = treeFixture();
    expectRejected(state, { type: 'moveElements', elementIds: ['engine'], targetOwnerId: 'r1' });
  });

  it('moving a Requirement into another Requirement is legal (requirement containment as ownership)', () => {
    const state = treeFixture();
    addRequirement(state, 'r2', 'a');
    commit(state, { type: 'moveElements', elementIds: ['r2'], targetOwnerId: 'r1' });
    expect(state.repository.requirements.r2.ownerId).toBe('r1');
  });

  it('moving into a non-existent owner is illegal', () => {
    const state = treeFixture();
    expectRejected(state, { type: 'moveElements', elementIds: ['engine'], targetOwnerId: 'ghost' });
  });

  it('the root Model cannot be moved', () => {
    const state = treeFixture();
    expectRejected(state, { type: 'moveElements', elementIds: ['model'], targetOwnerId: 'a' });
  });

  it('UML §7.8.2.4 distinguishability: two Blocks named alike in one Package are reported', () => {
    const state = fresh();
    addPackage(state, 'p');
    make(state, F.createBlock({ id: 'b1', name: 'Engine', ownerId: 'p' }));
    const result = run(state, { type: 'createElement', element: F.createBlock({ id: 'b2', name: 'Engine', ownerId: 'p' }) });
    const reported = !result.committed
      || validateSysmlRepository(state.repository).diagnostics.some(d => (d.elementId === 'b2' || d.elementId === 'b1') && /NAME|DUPLICATE|DISTINGUISH/i.test(d.code));
    expect(reported).toBe(true);
  });

  it('UML §7.4.3 qualified name: a Block created in Package P (as the model explorer creates it) gets namespace ["P"]', () => {
    const state = fresh();
    addPackage(state, 'p');
    addBlock(state, 'engine', 'p');
    expect(blk(state, 'engine').namespace).toEqual(['P']);
  });

  it('UML §7.8.2.4: Blocks with the same name created (explorer factories) in different Packages are legal', () => {
    const state = fresh();
    addPackage(state, 'p');
    addPackage(state, 'q');
    make(state, F.createBlock({ id: 'b1', name: 'Engine', ownerId: 'p' }));
    const result = run(state, { type: 'createElement', element: F.createBlock({ id: 'b2', name: 'Engine', ownerId: 'q' }) });
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
  });

  it('UML §7.8.2.4: Blocks with the same name in different Packages are legal', () => {
    const state = fresh();
    addPackage(state, 'p');
    addPackage(state, 'q');
    // Namespaces given explicitly so this case tests distinguishability only (derivation is tested separately).
    make(state, { ...F.createBlock({ id: 'b1', name: 'Engine', ownerId: 'p' }), namespace: ['P'] });
    make(state, { ...F.createBlock({ id: 'b2', name: 'Engine', ownerId: 'q' }), namespace: ['Q'] });
    expect(errorsOf(state)).toEqual([]);
  });

  it('UML §7.8.2.4: moving a Block into a Package that already has a same-named Block is reported', () => {
    const state = fresh();
    addPackage(state, 'p');
    addPackage(state, 'q');
    make(state, { ...F.createBlock({ id: 'b1', name: 'Engine', ownerId: 'p' }), namespace: ['P'] });
    make(state, { ...F.createBlock({ id: 'b2', name: 'Engine', ownerId: 'q' }), namespace: ['Q'] });
    const result = run(state, { type: 'moveElements', elementIds: ['b2'], targetOwnerId: 'p' });
    const reported = !result.committed
      || validateSysmlRepository(state.repository).diagnostics.some(d => /NAME|DUPLICATE|DISTINGUISH/i.test(d.code));
    expect(reported).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 7. Diagram ownership per diagram kind (SysML 1.6 Annex A.1 diagram frames, Cameo)
// ---------------------------------------------------------------------------

describe('Diagram ownership per kind (SysML 1.6 Annex A, Cameo)', () => {
  function diagramFixture() {
    const state = bddFixture();
    make(state, F.createActivity({ id: 'act', name: 'Drive', ownerId: 'whole' }));
    make(state, F.createInteraction({ id: 'int', name: 'Start', ownerId: 'whole' }));
    return state;
  }
  const diagram = (id: string, diagramKind: string, ownerId: string) =>
    ({ type: 'createDiagram', diagram: F.createDiagramDefinition({ id, name: id, diagramKind: diagramKind as never, ownerId }) });

  const legal: Array<[string, string, string]> = [
    ['bdd', 'p', 'Package'],
    ['bdd', 'whole', 'Block'],
    ['ibd', 'whole', 'Block'],
    ['package', 'p', 'Package'],
    ['useCase', 'p', 'Package'],
    ['requirements', 'p', 'Package'],
    ['requirements', 'r1', 'Requirement'],
    ['sequence', 'int', 'Interaction'],
    ['activity', 'act', 'Activity'],
  ];
  for (const [kind, ownerId, ownerKind] of legal) {
    it(`a ${kind} diagram owned by a ${ownerKind} is legal`, () => {
      const state = diagramFixture();
      commit(state, diagram(`d-${kind}`, kind, ownerId));
      expect(state.repository.diagrams[`d-${kind}`]).toMatchObject({ diagramKind: kind, ownerId });
    });
  }

  const illegal: Array<[string, string, string]> = [
    ['bdd', 'r1', 'Requirement'],
    ['ibd', 'p', 'Package'],
    ['ibd', 'real', 'ValueType'],
    ['package', 'whole', 'Block'],
    ['useCase', 'r1', 'Requirement'],
    ['requirements', 'whole', 'Block'],
    ['sequence', 'p', 'Package'],
    ['activity', 'whole', 'Block'],
  ];
  for (const [kind, ownerId, ownerKind] of illegal) {
    it(`a ${kind} diagram owned by a ${ownerKind} is illegal`, () => {
      const state = diagramFixture();
      expectRejected(state, diagram(`d-${kind}`, kind, ownerId));
    });
  }

  it('moving an IBD out of its Block into a Package is illegal', () => {
    const state = diagramFixture();
    commit(state, diagram('d-ibd', 'ibd', 'whole'));
    expectRejected(state, { type: 'moveElements', elementIds: ['d-ibd'], targetOwnerId: 'p' });
  });

  it('moving a BDD from a Package to a Block is legal', () => {
    const state = diagramFixture();
    commit(state, diagram('d-bdd', 'bdd', 'p'));
    commit(state, { type: 'moveElements', elementIds: ['d-bdd'], targetOwnerId: 'whole' });
    expect(state.repository.diagrams['d-bdd'].ownerId).toBe('whole');
  });
});

// ---------------------------------------------------------------------------
// 8. Canvas tool offering on a BDD
// ---------------------------------------------------------------------------

describe('BDD canvas tool offering (getCanvasRelationshipKinds)', () => {
  function uiModel(state: SysmlGatewayState) {
    const view = projectLegacyDiagram(state.repository);
    return { blocks: view.blocks, parts: view.parts, relationships: view.relationships };
  }

  it('Block↔Block offers association, composition, aggregation, generalization and dependency', () => {
    const state = bddFixture();
    const kinds = getCanvasRelationshipKinds(uiModel(state), 'whole', 'part', 'bdd');
    expect(kinds).toEqual(expect.arrayContaining(['association', 'composition', 'aggregation', 'generalization', 'dependency']));
  });

  it('Block↔Block does not offer requirement relationships or binding connectors on a BDD', () => {
    const state = bddFixture();
    const kinds = getCanvasRelationshipKinds(uiModel(state), 'whole', 'part', 'bdd');
    for (const k of ['requirementContainment', 'deriveReqt', 'copy', 'verify', 'refine', 'binding'] as const) expect(kinds).not.toContain(k);
  });

  it('every kind offered for Block↔Block is accepted by the gateway (canvas and engine agree)', () => {
    const state0 = bddFixture();
    const kinds = getCanvasRelationshipKinds(uiModel(state0), 'whole', 'part', 'bdd');
    for (const type of kinds) {
      const state = bddFixture();
      const kind = (type === 'aggregation' ? 'sharedAggregation' : type) as SysmlRelationship['kind'];
      const result = run(state, { type: 'createElement', element: rel(`r-${type}`, kind, 'whole', 'part') });
      expect(result.committed, `${type}: ${JSON.stringify(result.diagnostics)}`).toBe(true);
    }
  });

  it('Block↔ValueType does not offer composition, aggregation or generalization', () => {
    const state = bddFixture();
    const kinds = getCanvasRelationshipKinds(uiModel(state), 'whole', 'real', 'bdd');
    for (const k of ['composition', 'aggregation', 'generalization'] as const) expect(kinds).not.toContain(k);
    expect(kinds).toContain('dependency');
  });

  it('Block↔Requirement does not offer association, composition, aggregation or generalization', () => {
    const state = bddFixture();
    const kinds = getCanvasRelationshipKinds(uiModel(state), 'whole', 'r1', 'bdd');
    for (const k of ['association', 'composition', 'aggregation', 'generalization'] as const) expect(kinds).not.toContain(k);
  });

  it('ValueType↔ValueType offers generalization', () => {
    const state = bddFixture();
    addValueType(state, 'length', 'p');
    expect(getCanvasRelationshipKinds(uiModel(state), 'length', 'real', 'bdd')).toContain('generalization');
  });

  it('a Block that is isLeaf is not offered as the general of a new generalization', () => {
    const state = bddFixture();
    commit(state, { type: 'updateElement', elementId: 'part', patch: { isLeaf: true } });
    expect(getCanvasRelationshipKinds(uiModel(state), 'whole', 'part', 'bdd')).not.toContain('generalization');
  });

  it('a generalization that would close a cycle is not offered', () => {
    const state = bddFixture();
    make(state, rel('g1', 'generalization', 'whole', 'part'));
    expect(getCanvasRelationshipKinds(uiModel(state), 'part', 'whole', 'bdd')).not.toContain('generalization');
  });
});
