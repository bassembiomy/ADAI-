/**
 * SysML v1.6 review (W5) — Parametrics (SysML 1.6 Clause 10 "Constraint Blocks"; §8.3.2.3 BindingConnector).
 *
 * Expected outcomes come from SysML 1.6 §10 (ConstraintBlock, constraint properties, constraint parameters,
 * parametric diagram), §8.3.2.3 / §8.3.2.4 (BindingConnector, NestedConnectorEnd) and UML 2.5.1 §11.8 (Connector),
 * and from Cameo Systems Modeler / CATIA Magic practice — never from the current code.
 *
 * ADIA has no parametric canvas (CLAUDE.md). The engine rules are driven through the command gateway with the
 * explorer factories, `createOwnedFeature` (the property-creation command the BDD / IBD / explorer use), the
 * parametric binding planner (sysmlParametricCommands) and `deleteElements` / `undo`. Where the app offers no
 * command at all, the case states what Cameo does and is recorded as a GAP in the W5 report, with the parametric
 * diagram feature brief.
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
  type BlockDefinition,
  type ConstraintBlockDefinition,
  type ParametricEnd,
  type PropertyDefinition,
  type SysmlRelationship,
} from '../model';
import {
  createBlock,
  createConstraintBlock,
  createDiagramDefinition,
  createPackage,
  createRequirement,
  createValueType,
} from '../../../features/modelExplorer/adapters/modelExplorerFactories';
import { createSysmlExplorerAdapter } from '../../../features/modelExplorer/adapters/sysmlExplorerAdapter';
import { buildCreateParametricBindingCommand } from '../../../services/sysmlParametricCommands';
import { OWNERSHIP_MATRIX, evaluateOwnership } from '../capabilities/ownershipPolicy';
import type { SemanticElement } from '../domain/base';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

function run(state: SysmlGatewayState, command: SysmlEditorCommand): SysmlCommandResult {
  const result = executeSysmlCommand(state, command as never);
  if (result.committed) Object.assign(state, result);
  return result;
}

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

function deleteConfirmed(state: SysmlGatewayState, elementIds: string[]): SysmlCommandResult {
  const first = run(state, { type: 'deleteElements', elementIds });
  if (first.committed || !first.impact) return first;
  return run(state, { type: 'deleteElements', elementIds, confirmedImpactHash: computeImpactHash(first.impact) });
}

const errorCodes = (state: SysmlGatewayState) =>
  validateSysmlRepository(state.repository).diagnostics.filter(d => d.severity === 'error').map(d => d.code);

const one = { lower: 1, upper: 1 as const, ordered: false, unique: true };
const owner = (metaclass: string): SemanticElement => ({ id: 'o', name: 'o', metaclass, namespace: [], ownerId: null } as unknown as SemanticElement);

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------

const PKG = 'pkg';

/**
 * Package pkg with ValueTypes Real, Text, Mass (specialises Real), Length (specialises Real); ConstraintBlock
 * Newton { F, m, a : Real; F = m * a }; Blocks Car (values mass : Real, thrust : Real, label : Text, part
 * engine : Engine) and Engine (value engineMass : Real); Requirement R1. Car owns the constraint property
 * `law : Newton` (added through the Block's properties, the only path the gateway has; see GAP P-G1).
 */
function parametricModel(): SysmlGatewayState {
  const state = createSysmlGatewayState(createEmptyRepository());
  mustCommit(state, { type: 'createElement', element: createPackage({ id: PKG, name: 'Physics', ownerId: 'model' }) });
  for (const [id, name] of [['Real', 'Real'], ['Text', 'Text'], ['Mass', 'Mass'], ['Length', 'Length']] as const) {
    mustCommit(state, { type: 'createElement', element: createValueType({ id, name, ownerId: PKG }) });
  }
  mustCommit(state, { type: 'createElement', element: { id: 'gMass', kind: 'generalization', sourceId: 'Mass', targetId: 'Real' } as SysmlRelationship });
  mustCommit(state, { type: 'createElement', element: { id: 'gLength', kind: 'generalization', sourceId: 'Length', targetId: 'Real' } as SysmlRelationship });
  mustCommit(state, {
    type: 'createElement',
    element: createConstraintBlock({
      id: 'Newton', name: 'Newton', ownerId: PKG, constraints: ['F = m * a'],
      parameters: [{ id: 'Newton.F', name: 'F', typeId: 'Real' }, { id: 'Newton.m', name: 'm', typeId: 'Real' }, { id: 'Newton.a', name: 'a', typeId: 'Real' }],
    }),
  });
  for (const [id, name] of [['Car', 'Car'], ['Engine', 'Engine']] as const) {
    mustCommit(state, { type: 'createElement', element: createBlock({ id, name, ownerId: PKG }) });
  }
  const value = (ownerBlockId: string, featureId: string, typeId: string) =>
    mustCommit(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId, propertyKind: 'value', typeId, name: featureId.split('.')[1], featureId } });
  value('Car', 'Car.mass', 'Real');
  value('Car', 'Car.thrust', 'Real');
  value('Car', 'Car.label', 'Text');
  value('Car', 'Car.m2', 'Mass');
  value('Car', 'Car.len', 'Length');
  value('Engine', 'Engine.engineMass', 'Real');
  mustCommit(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'Car', propertyKind: 'part', typeId: 'Engine', name: 'engine', featureId: 'Car.engine' } });
  addConstraintProperty(state, 'Car', 'Car.law', 'law', 'Newton');
  mustCommit(state, { type: 'createElement', element: createRequirement({ id: 'R1', name: 'R1', ownerId: PKG, text: 'Shall accelerate.' }) });
  return state;
}

/** The Specification path: the Block's property list with one more constraint property. */
function constraintPropertyPatch(state: SysmlGatewayState, blockId: string, id: string, name: string, typeId: string): SysmlEditorCommand {
  const block = state.repository.definitions[blockId] as BlockDefinition;
  const property: PropertyDefinition = { id, name, kind: 'constraint', typeId, multiplicity: one };
  return { type: 'updateElement', elementId: blockId, patch: { properties: [...block.properties, property] } };
}
function addConstraintProperty(state: SysmlGatewayState, blockId: string, id: string, name: string, typeId: string): void {
  mustCommit(state, constraintPropertyPatch(state, blockId, id, name, typeId));
}

function bind(state: SysmlGatewayState, source: ParametricEnd, target: ParametricEnd, connectorId: string, contextId = 'Car') {
  const plan = buildCreateParametricBindingCommand(state.repository, { contextId, source, target, connectorId });
  if (!plan.ok || !plan.command) return { committed: false, codes: plan.diagnostics.map(d => d.code) };
  const result = run(state, plan.command);
  return { committed: result.committed, codes: errorsOf(result).map(d => d.code) };
}

const law = (parameterId: string): ParametricEnd => ({ propertyId: 'Car.law', parameterId });

// ---------------------------------------------------------------------------
// ConstraintBlocks and parameters (SysML 1.6 §10.3.2.1)
// ---------------------------------------------------------------------------

describe('ConstraintBlock — definition (SysML 1.6 §10.3.2.1)', () => {
  it('§10.3.2.1: a ConstraintBlock with typed parameters and a constraint expression is committed in a Package', () => {
    const state = parametricModel();
    const newton = state.repository.definitions.Newton as ConstraintBlockDefinition;
    expect(newton).toMatchObject({ kind: 'constraintBlock', ownerId: PKG, constraints: ['F = m * a'] });
    expect(newton.parameters.map(p => [p.name, p.typeId])).toEqual([['F', 'Real'], ['m', 'Real'], ['a', 'Real']]);
    expect(errorCodes(state)).toEqual([]);
  });

  it('§10.3.2.1 constraint parameters are typed properties: a parameter typed by a type that does not exist is refused', () => {
    const state = parametricModel();
    expectRefused(state, {
      type: 'createElement',
      element: createConstraintBlock({ id: 'Bad', name: 'Bad', ownerId: PKG, parameters: [{ id: 'Bad.x', name: 'x', typeId: 'ghost' }] }),
    });
  });

  it('§10.3.2.1 constraint parameters are value-typed: a parameter typed by a Requirement is refused', () => {
    const state = parametricModel();
    expectRefused(state, {
      type: 'createElement',
      element: createConstraintBlock({ id: 'Bad', name: 'Bad', ownerId: PKG, parameters: [{ id: 'Bad.x', name: 'x', typeId: 'R1' }] }),
    });
  });

  it('UML §7.4.3 distinguishable members: two parameters with the same name in one ConstraintBlock are refused or flagged', () => {
    const state = parametricModel();
    const result = run(state, {
      type: 'createElement',
      element: createConstraintBlock({ id: 'Dup', name: 'Dup', ownerId: PKG, parameters: [{ id: 'Dup.x', name: 'x', typeId: 'Real' }, { id: 'Dup.x2', name: 'x', typeId: 'Real' }] }),
    });
    expect(!result.committed || validateSysmlRepository(state.repository).diagnostics.some(d => d.elementId === 'Dup' || d.elementId === 'Dup.x2')).toBe(true);
  });

  it('§10.3.2.1 "shall not own any structural or behavioral elements beyond ... parameters, constraint properties, binding connectors": no Port, Part or Operation', () => {
    for (const kind of ['Port', 'PartProperty', 'Operation'] as const) {
      expect(evaluateOwnership(owner('ConstraintBlock'), kind as never).allowed, kind).toBe(false);
    }
    expect(OWNERSHIP_MATRIX.ConstraintBlock).toEqual(expect.arrayContaining(['ConstraintProperty', 'Parameter', 'Constraint']));
  });

  it('§10.3.2.1: a port created on a ConstraintBlock is refused by the gateway', () => {
    const state = parametricModel();
    expectRefused(state, { type: 'createOwnedFeature', intent: { featureKind: 'port', ownerBlockId: 'Newton', portKind: 'proxyPort', name: 'p', featureId: 'Newton.p' } } as SysmlEditorCommand);
  });

  it('§10.3.2.1: renaming a parameter keeps it bound (bindings refer to the parameter, not its name)', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Car.mass' }, law('Newton.m'), 'b1').committed).toBe(true);
    const newton = state.repository.definitions.Newton as ConstraintBlockDefinition;
    mustCommit(state, { type: 'updateElement', elementId: 'Newton', patch: { parameters: newton.parameters.map(p => p.id === 'Newton.m' ? { ...p, name: 'mass' } : p) } });
    expect(errorCodes(state)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Constraint properties (SysML 1.6 §10.3.2.1 / §10.3.1.1)
// ---------------------------------------------------------------------------

describe('Constraint property — usage of a ConstraintBlock in a Block (SysML 1.6 §10.3.1.1)', () => {
  it('§10.3.1.1: a constraint property typed by a ConstraintBlock is owned by the Block and validates clean', () => {
    const state = parametricModel();
    const property = (state.repository.definitions.Car as BlockDefinition).properties.find(p => p.id === 'Car.law');
    expect(property).toMatchObject({ kind: 'constraint', typeId: 'Newton' });
    expect(errorCodes(state)).toEqual([]);
  });

  it('Cameo: a constraint property is created with the property-creation command (createOwnedFeature), like part / value properties', () => {
    const state = parametricModel();
    const result = run(state, {
      type: 'createOwnedFeature',
      intent: { featureKind: 'property', ownerBlockId: 'Car', propertyKind: 'constraint', typeId: 'Newton', name: 'law2', featureId: 'Car.law2' },
    } as unknown as SysmlEditorCommand);
    expect(result.committed).toBe(true);
    expect((state.repository.definitions.Car as BlockDefinition).properties.find(p => p.id === 'Car.law2')).toMatchObject({ kind: 'constraint', typeId: 'Newton' });
  });

  it('Cameo: the model tree offers "Constraint Property" on a Block and it can be executed', () => {
    const state = parametricModel();
    const adapter = createSysmlExplorerAdapter({ getState: () => state, executeCommand: command => run(state, command) });
    const capability = adapter.capabilities(['Car']).find(c => c.kind === 'createElement' && /constraint ?property/i.test(String(c.elementKind)));
    expect(capability?.enabled).toBe(true);
    const result = adapter.execute({ type: 'createElement', ownerId: 'Car', elementKind: String(capability?.elementKind ?? 'constraintProperty'), typeId: 'Newton', name: 'law3' });
    expect(result.committed).toBe(true);
  });

  it('§10.3.1.1 a constraint property is typed by a ConstraintBlock: typed by a Block is refused', () => {
    const state = parametricModel();
    expectRefused(state, constraintPropertyPatch(state, 'Car', 'Car.bad', 'bad', 'Engine'));
  });

  it('§10.3.1.1: typed by a ValueType is refused', () => {
    const state = parametricModel();
    expectRefused(state, constraintPropertyPatch(state, 'Car', 'Car.bad', 'bad', 'Real'));
  });

  it('Cameo delete: deleting the ConstraintBlock that types a constraint property leaves no dangling type (repository validates)', () => {
    const state = parametricModel();
    const result = deleteConfirmed(state, ['Newton']);
    expect(result.committed).toBe(true);
    expect(state.repository.definitions.Newton).toBeUndefined();
    expect(errorCodes(state)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Binding connectors (SysML 1.6 §8.3.2.3, §10.3.1.1)
// ---------------------------------------------------------------------------

describe('Binding connector — value property ↔ constraint parameter (SysML 1.6 §8.3.2.3, §10)', () => {
  it('§8.3.2.3: binding a value property to a parameter of a constraint property of the same type is committed, owned by the context Block', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Car.mass' }, law('Newton.m'), 'b1').committed).toBe(true);
    expect(state.repository.connectors.b1).toMatchObject({
      kind: 'binding', ownerId: 'Car', sourceEnd: { propertyId: 'Car.mass' }, targetEnd: { propertyId: 'Car.law', parameterId: 'Newton.m' },
    });
    expect(errorCodes(state)).toEqual([]);
  });

  it('§8.3.2.3 binding connector is undirected: parameter → value property is equally legal', () => {
    const state = parametricModel();
    expect(bind(state, law('Newton.F'), { propertyId: 'Car.thrust' }, 'b1').committed).toBe(true);
  });

  it('§8.3.2.3 "the two ends shall have compatible types": a subtype value (Mass) binds to a Real parameter', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Car.m2' }, law('Newton.m'), 'b1').committed).toBe(true);
  });

  it('§8.3.2.3 compatible types: Text ↔ Real is refused', () => {
    const state = parametricModel();
    const outcome = bind(state, { propertyId: 'Car.label' }, law('Newton.m'), 'b1');
    expect(outcome.committed).toBe(false);
    expect(outcome.codes).toContain('INCOMPATIBLE_BINDING_TYPE');
  });

  it('§8.3.2.3 compatible types: sibling value types Mass ↔ Length are refused', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Car.m2' }, { propertyId: 'Car.len' }, 'b1').committed).toBe(false);
  });

  it('§10.3.1.1: a binding ends on a constraint PARAMETER — binding the constraint property itself is refused', () => {
    const state = parametricModel();
    const outcome = bind(state, { propertyId: 'Car.mass' }, { propertyId: 'Car.law' }, 'b1');
    expect(outcome.committed).toBe(false);
    expect(outcome.codes).toContain('PARAMETRIC_END_REQUIRES_PARAMETER');
  });

  it('§10.3.1.1: a parameter that is not a parameter of the constraint property\'s type is refused', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Car.mass' }, law('ghost'), 'b1').committed).toBe(false);
  });

  it('§10 parametric ends are value properties or parameters: binding a part property is refused', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Car.engine' }, law('Newton.m'), 'b1').committed).toBe(false);
  });

  it('§8.3.2.3: binding a value property to itself is refused', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Car.mass' }, { propertyId: 'Car.mass' }, 'b1').committed).toBe(false);
  });

  it('UML §11.8 Connector ends are features of the context: a value property of another Block (not reached by a path) is refused', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Engine.engineMass' }, law('Newton.m'), 'b1').committed).toBe(false);
  });

  it('§8.3.2.4 NestedConnectorEnd / Cameo: a nested value property (engine.engineMass) binds to a parameter in Car\'s parametric diagram', () => {
    const state = parametricModel();
    const nested = { propertyId: 'Engine.engineMass', propertyPath: ['Car.engine'] } as unknown as ParametricEnd;
    expect(bind(state, nested, law('Newton.m'), 'b1').committed).toBe(true);
  });

  it('a binding in a ConstraintBlock\'s own context (§10.3.2.1 composite constraint) is planned against that ConstraintBlock', () => {
    const state = parametricModel();
    const outcome = bind(state, { propertyId: 'Newton.F' }, { propertyId: 'Newton.m' }, 'b1', 'Newton');
    // SysML allows binding connectors inside a ConstraintBlock between its parameters and nested constraint properties.
    expect(outcome.codes).not.toContain('INVALID_PARAMETRIC_CONTEXT');
  });

  it('a duplicate binding is refused in either direction', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Car.mass' }, law('Newton.m'), 'b1').committed).toBe(true);
    expect(bind(state, { propertyId: 'Car.mass' }, law('Newton.m'), 'b2').committed).toBe(false);
    expect(bind(state, law('Newton.m'), { propertyId: 'Car.mass' }, 'b3').committed).toBe(false);
  });

  it('a binding with an end that does not resolve is refused by the gateway (repository unchanged)', () => {
    const state = parametricModel();
    expectRefused(state, {
      type: 'createElement',
      element: { id: 'bx', kind: 'binding', ownerId: 'Car', sourcePortId: 'ghost', targetPortId: 'Newton.m', sourceEnd: { propertyId: 'ghost' }, targetEnd: law('Newton.m') } as never,
    });
  });

  it('undo after creating a binding restores the prior connectors', () => {
    const state = parametricModel();
    const before = canon(state.repository.connectors);
    expect(bind(state, { propertyId: 'Car.mass' }, law('Newton.m'), 'b1').committed).toBe(true);
    mustCommit(state, { type: 'undo' } as SysmlEditorCommand);
    expect(canon(state.repository.connectors)).toBe(before);
  });

  it('a binding survives save and load with both ends', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Car.mass' }, law('Newton.m'), 'b1').committed).toBe(true);
    const loaded = loadRepository(serializeRepository(state.repository));
    expect(loaded.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    expect(loaded.repository.connectors.b1).toMatchObject({ sourceEnd: { propertyId: 'Car.mass' }, targetEnd: law('Newton.m') });
  });
});

describe('Parametric — deletion cascade and undo (UML §11.8 connector ends, Cameo delete)', () => {
  it('deleting the constraint property deletes its bindings; one undo restores both', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Car.mass' }, law('Newton.m'), 'b1').committed).toBe(true);
    expect(bind(state, { propertyId: 'Car.thrust' }, law('Newton.F'), 'b2').committed).toBe(true);
    const before = canon({ car: state.repository.definitions.Car, connectors: state.repository.connectors });
    const result = deleteConfirmed(state, ['Car.law']);
    expect(result.committed).toBe(true);
    expect((state.repository.definitions.Car as BlockDefinition).properties.some(p => p.id === 'Car.law')).toBe(false);
    expect(state.repository.connectors.b1).toBeUndefined();
    expect(state.repository.connectors.b2).toBeUndefined();
    expect(errorCodes(state)).toEqual([]);
    mustCommit(state, { type: 'undo' } as SysmlEditorCommand);
    expect(canon({ car: state.repository.definitions.Car, connectors: state.repository.connectors })).toBe(before);
  });

  it('deleting a bound value property deletes its binding', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Car.mass' }, law('Newton.m'), 'b1').committed).toBe(true);
    expect(deleteConfirmed(state, ['Car.mass']).committed).toBe(true);
    expect(state.repository.connectors.b1).toBeUndefined();
    expect(errorCodes(state)).toEqual([]);
  });

  it('removing a bound parameter from the ConstraintBlock is refused, or removes the binding (no dangling end)', () => {
    const state = parametricModel();
    expect(bind(state, { propertyId: 'Car.mass' }, law('Newton.m'), 'b1').committed).toBe(true);
    const newton = state.repository.definitions.Newton as ConstraintBlockDefinition;
    const result = run(state, { type: 'updateElement', elementId: 'Newton', patch: { parameters: newton.parameters.filter(p => p.id !== 'Newton.m') } });
    expect(!result.committed || (state.repository.connectors.b1 === undefined && errorCodes(state).length === 0)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Parametric diagram (SysML 1.6 §10.2, Annex A) — Cameo benchmark
// ---------------------------------------------------------------------------

describe('Parametric diagram (SysML 1.6 §10.2, Annex A.? par frame)', () => {
  it('§10.2: a Parametric Diagram owned by a Block is committed with that Block as its context', () => {
    const state = parametricModel();
    mustCommit(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'par', name: 'Car dynamics', ownerId: 'Car', diagramKind: 'parametric' as never }) });
    expect(state.repository.diagrams.par).toMatchObject({ diagramKind: 'parametric', ownerId: 'Car' });
    expect(state.repository.diagrams.par.contextElementId ?? state.repository.diagrams.par.ownerId).toBe('Car');
  });

  it('§10.2: a Parametric Diagram owned by a ConstraintBlock is committed', () => {
    const state = parametricModel();
    mustCommit(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'par', ownerId: 'Newton', diagramKind: 'parametric' as never }) });
  });

  it('§10.2 par frame is a Block or ConstraintBlock: a Parametric Diagram owned by a Requirement is refused', () => {
    const state = parametricModel();
    expectRefused(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'par', ownerId: 'R1', diagramKind: 'parametric' as never }) });
  });

  it('§10.2 / Cameo: a Parametric Diagram owned by the Model or a Package (no Block context) is refused', () => {
    const state = parametricModel();
    expectRefused(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'par1', ownerId: 'model', diagramKind: 'parametric' as never }) });
    expectRefused(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'par2', ownerId: PKG, diagramKind: 'parametric' as never }) });
  });

  it('Cameo: the model tree offers "Parametric Diagram" on a Block', () => {
    const state = parametricModel();
    const adapter = createSysmlExplorerAdapter({ getState: () => state, executeCommand: command => run(state, command) });
    expect(adapter.capabilities(['Car']).some(c => c.kind === 'createDiagram' && c.elementKind === 'parametric' && c.enabled)).toBe(true);
  });

  it('Cameo par canvas: the constraint property and the bound value properties are shown on the parametric diagram', () => {
    const state = parametricModel();
    mustCommit(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'par', ownerId: 'Car', diagramKind: 'parametric' as never }) });
    const result = run(state, {
      type: 'addToDiagram', diagramId: 'par', elementIds: ['Car.law', 'Car.mass'],
      coordinates: { 'Car.law': { x: 200, y: 100, width: 220, height: 120 }, 'Car.mass': { x: 20, y: 100, width: 120, height: 40 } },
    });
    expect(result.committed).toBe(true);
    expect(state.diagramPresentations?.par?.elementIds).toEqual(expect.arrayContaining(['Car.law', 'Car.mass']));
  });

  it('Cameo par canvas: a binding connector created on the diagram is shown on it', () => {
    const state = parametricModel();
    mustCommit(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'par', ownerId: 'Car', diagramKind: 'parametric' as never }) });
    expect(bind(state, { propertyId: 'Car.mass' }, law('Newton.m'), 'b1').committed).toBe(true);
    const result = run(state, { type: 'addToDiagram', diagramId: 'par', elementIds: ['b1'] });
    expect(result.committed).toBe(true);
    expect(state.diagramPresentations?.par?.elementIds).toContain('b1');
  });
});
