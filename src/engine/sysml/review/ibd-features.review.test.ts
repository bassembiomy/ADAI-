/**
 * Acceptance suite (Opus, 2026-12-11) for docs/superpowers/plans/2026-12-11-ibd-value-ends-flow-properties.md
 *   F1 — value properties as connector ends on an IBD (SysML 1.6 §8.3.2.3 BindingConnector, §8.3.2.2,
 *        UML 2.5.1 §11.8 ConnectableElement / ConnectorEnd.role);
 *   F2 — flow properties on InterfaceBlocks and Blocks (SysML 1.6 §9.3.2.7 FlowProperty, §9.3.2.12 ProxyPort,
 *        §9.3.2.9 ItemFlow, §9.4 constraints).
 *
 * Every case drives what the editor does: gateway commands (createElement with model-explorer factories,
 * createOwnedFeature, updateElement through the property-panel builder, deleteElements, undo), the IBD Connect
 * tool planner (buildCreateIbdConnectorCommand) and the IBD planners. Expected values come from the spec and the
 * design, never from the current code.
 *
 * ===========================================================================================================
 * API CONTRACT the implementation must provide (new fields are reached through casts so tsc stays clean today)
 * ===========================================================================================================
 * F1 (src/engine/sysml/connectorEnds.ts, src/services/sysmlIbdConnectorCommands.ts)
 *  - `ConnectorEnd.propertyId?: string` — the end's role is a value property; `path` is the part chain
 *    ([] = a value property of the context Block). Mutually exclusive with `portId`.
 *  - `IbdEndpointSpec.propertyId?: string`; `buildCreateIbdConnectorCommand(repo, { contextId, kind, source:
 *    { path, propertyId }, target: { path, propertyId } })` stores `sourceEnd/targetEnd = { path, propertyId }`
 *    (no portId) on a connector owned by `contextId`.
 *  - `resolveConnectorEnd(repo, ctx, { path, propertyId })` → `resolved.valueProperty` (the PropertyDefinition,
 *    own or inherited), `resolved.ownerTypeId` = the Block whose feature it is (context or type of the last part),
 *    `resolved.part` = the last path property (undefined for path []), no `port`, no `effectiveDirection`.
 *  - Unknown property, or a property that is not a value property → `UNKNOWN_CONNECTOR_PROPERTY` (error).
 *    `propertyId` together with `portId` → rejected (any error diagnostic).
 *  - Binding between value-property ends: `typesBindable` (same type / subtype); otherwise
 *    `INCOMPATIBLE_BINDING_TYPE`. Value-property ends may also end an assembly (no port direction rules).
 *  - Deleting a value property (deleteElements [propertyId]) needs impact confirmation; the impact lists the
 *    connectors ending on it; undo restores both.
 *  - Load migration (loadCanonicalSysmlProject): a binding whose ends are parts and that names
 *    `sourceParameterId` / `targetParameterId` becomes `sourceEnd = { path, propertyId: sourceParameterId }` (same
 *    for target).
 *  - IBD presentation ids of value properties: `propertyId` for the context (`sysSpeed`), `<part path>/<propertyId>`
 *    for a part (`motor/speed`, `motor/rotor/rpm`).
 *  - `planBlockIbd` presents the value properties that are ends of the context's connectors, and those connectors
 *    (bindings included); value properties that end no connector are not presented.
 *  - NEW in src/engine/sysml/diagramDrillDown.ts:
 *      `valuePropertySymbolsOf(repo, contextId, symbolPath: string[]):
 *         Array<{ id: string; path: string[]; propertyId: string; label: string }>`
 *        the value properties (own + inherited) of the context (symbolPath []) or of the part at symbolPath,
 *        `label` = `name : TypeName` (Cameo notation).
 *      `planShowValueProperties(repo, diagramPresentations, diagramId, symbolPath: string[]):
 *         { ok: true; command: <gateway command> } | { ok: false; reason: string }`
 *        "Show value properties" on the frame / a part symbol: the command adds those ids to the IBD.
 *  - Value Property palette tool = createOwnedFeature { featureKind:'property', propertyKind:'value' } with
 *    `diagramId` of the IBD + presentation: the property id is added to the IBD's elementIds.
 *  - src/components/sysml/IbdConnectorEditor.tsx: new prop
 *      `valueProperties?: { source: Array<{ id; name; typeName? }>; target: Array<{ id; name; typeName? }> }`;
 *    for a binding it renders `<select aria-label="Source bound property">` / `"Target bound property"` whose
 *    options read `name : TypeName` and whose value is the end's `propertyId`.
 *
 * F2 (src/engine/sysml/model.ts, src/services/sysmlOwnedFeatureCommands.ts, src/services/sysmlCommandGateway.ts)
 *  - `InterfaceDefinition.properties?: PropertyDefinition[]` (kind 'flow'); `PropertyDefinition.direction?:
 *    'in' | 'out' | 'inout'` on flow properties (Block and InterfaceBlock).
 *  - createOwnedFeature intent (existing shape extended with `direction`):
 *      { featureKind: 'property', ownerBlockId: <Block or InterfaceBlock id>, propertyKind: 'flow',
 *        typeId, name, featureId, direction?: 'in' | 'out' | 'inout' }   (direction omitted → 'inout')
 *    Legal flow property types: ValueType, Enumeration, Signal, Block. Anything else (e.g. a Requirement) rejected.
 *  - Property panel edit: `buildPartUpdateCommand(repo, flowPropertyId, { direction, typeId, name })` edits the
 *    flow property in its owning Block or InterfaceBlock (one updateElement, undoable).
 *  - `effectivePortDirection(port, repo?)` in src/engine/sysml/connectorEnds.ts (existing function, new optional
 *    `repo` argument): with repo, a port typed by an InterfaceBlock that has flow properties takes its direction
 *    from them (all in → in, all out → out, mixed → inout), each flipped by `isConjugated`; without flow
 *    properties the port's own direction (flipped by conjugation) as today. `resolveConnectorEnd(...).resolved
 *    .effectiveDirection` uses it.
 *  - Assembly between two ports whose InterfaceBlocks have flow properties: every out flow property of one end
 *    needs an in flow property of the same name and bindable type on the other (after conjugation); then the
 *    connector is legal even if the two InterfaceBlocks differ. Otherwise `INCOMPATIBLE_FLOW_PROPERTIES` (error).
 *  - Item flow (updateElement itemFlowId): the conveyed classifier must be bindable to a flow property flowing out
 *    of the source end and into the target end; none → `ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY` (error, rejected).
 *    Ports whose interface has no flow properties → the same code as a warning (committed;
 *    `validateItemFlow(repo, connectorId)` in src/engine/sysml/ibd.ts reports it).
 *  - Free-text `InterfaceDefinition.features` is never rewritten.
 *  - BDD: `projectLegacyDiagram(repo).blocks` carries an InterfaceBlock's flow properties in `properties`
 *    ({ name, kind: 'flow', direction, type }); NEW `flowPropertyCompartmentLines(block: BlockData): string[]` in
 *    src/components/sysml/blockLayout.ts returns the `flow properties` compartment rows, `direction name : Type`
 *    (e.g. `in rx : TorqueRequest`), for Blocks and InterfaceBlocks.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BlockDefinition, ConnectorUsage, PortDefinition, SysmlRepository } from '../model';
import {
  buildCanonicalSysmlProjectPayload,
  computeImpactHash,
  createSysmlGatewayState,
  executeSysmlCommand,
  loadCanonicalSysmlProject,
  projectLegacyDiagram,
  type SysmlCommandResult,
  type SysmlGatewayState,
} from '../../../services/sysmlCommandGateway';
import { buildCreateIbdConnectorCommand, type CreateIbdConnectorIntent, type IbdEndpointSpec } from '../../../services/sysmlIbdConnectorCommands';
import { buildPartUpdateCommand } from '../../../services/sysmlPropertyCommands';
import * as connectorEnds from '../connectorEnds';
import * as drill from '../diagramDrillDown';
import * as ibd from '../ibd';
import * as blockLayout from '../../../components/sysml/blockLayout';
import { IbdConnectorEditor } from '../../../components/sysml/IbdConnectorEditor';
import * as F from '../../../features/modelExplorer/adapters/modelExplorerFactories';
import { validateSysmlRepository } from '../validation';
import { projectStateEndpoints } from '../workers/projectIoPayload';

// ---------------------------------------------------------------------------
// Driving helpers (same style as ibd.review.test.ts)
// ---------------------------------------------------------------------------

type Outcome = { committed: boolean; diagnostics: Array<{ code: string; severity?: string; message?: string }>; result?: SysmlCommandResult };
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function run(state: SysmlGatewayState, command: unknown): SysmlCommandResult {
  const r = executeSysmlCommand(state, command as never);
  if (r.committed) Object.assign(state, r);
  return r;
}

function ok(state: SysmlGatewayState, command: unknown): SysmlCommandResult {
  const r = run(state, command);
  expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
  return r;
}

const codes = (o: { diagnostics: Array<{ code: string }> }) => o.diagnostics.map(d => d.code);
const errorsOf = (repo: SysmlRepository) => validateSysmlRepository(repo).diagnostics.filter(d => d.severity === 'error');
const snapshot = (state: SysmlGatewayState) => JSON.stringify({ r: state.repository.revision, c: state.repository.connectors, d: state.repository.definitions, g: state.repository.diagrams });

function addBlock(state: SysmlGatewayState, id: string): void {
  ok(state, { type: 'createElement', element: F.createBlock({ id, name: id, ownerId: 'model' }) });
}
function addInterface(state: SysmlGatewayState, id: string): void {
  ok(state, { type: 'createElement', element: F.createInterface({ id, name: id, ownerId: 'model' }) });
}
function addValueType(state: SysmlGatewayState, id: string): void {
  ok(state, { type: 'createElement', element: F.createValueType({ id, name: id, ownerId: 'model' }) });
}
function addGeneralization(state: SysmlGatewayState, sub: string, base: string): void {
  ok(state, { type: 'createElement', element: { id: `gen-${sub}-${base}`, kind: 'generalization', sourceId: sub, targetId: base } });
}

function addPort(
  state: SysmlGatewayState, owner: string, id: string, typeId: string,
  direction?: PortDefinition['direction'], isConjugated?: boolean,
): void {
  ok(state, { type: 'createOwnedFeature', intent: { featureKind: 'port', ownerBlockId: owner, portKind: 'proxyPort', typeId, name: id, featureId: id } });
  if (direction || isConjugated !== undefined) {
    const patch: Record<string, unknown> = {};
    if (direction) patch.direction = direction;
    if (isConjugated !== undefined) patch.isConjugated = isConjugated;
    ok(state, buildPartUpdateCommand(state.repository, id, patch));
  }
}

function addProperty(
  state: SysmlGatewayState, owner: string, id: string, propertyKind: 'part' | 'reference' | 'value', typeId: string, diagramId?: string,
): SysmlCommandResult {
  return run(state, {
    type: 'createOwnedFeature',
    intent: { featureKind: 'property', ownerBlockId: owner, propertyKind, typeId, name: id, featureId: id },
    ...(diagramId ? { diagramId, presentation: { x: 100, y: 100, width: 160, height: 60 } } : {}),
  });
}

/** F2 contract: a flow property created through createOwnedFeature with the extended intent. */
function addFlow(
  state: SysmlGatewayState, owner: string, id: string, name: string, typeId: string, direction?: 'in' | 'out' | 'inout',
): SysmlCommandResult {
  return run(state, {
    type: 'createOwnedFeature',
    intent: { featureKind: 'property', ownerBlockId: owner, propertyKind: 'flow', typeId, name, featureId: id, ...(direction ? { direction } : {}) },
  });
}
function mustFlow(state: SysmlGatewayState, owner: string, id: string, name: string, typeId: string, direction?: 'in' | 'out' | 'inout'): void {
  const r = addFlow(state, owner, id, name, typeId, direction);
  if (!r.committed) throw new Error(`flow property ${owner}.${id} not created: ${JSON.stringify(r.diagnostics)}`);
}

/** The IBD Connect tool: plan with buildCreateIbdConnectorCommand, then dispatch the planned command. */
function connect(state: SysmlGatewayState, intent: CreateIbdConnectorIntent): Outcome {
  const plan = buildCreateIbdConnectorCommand(state.repository, intent);
  if (!plan.ok || !plan.command) return { committed: false, diagnostics: plan.diagnostics };
  const result = run(state, plan.command);
  return { committed: result.committed, diagnostics: result.diagnostics, result };
}

function createIbd(state: SysmlGatewayState, blockId: string): string {
  const plan = drill.planBlockIbd(state.repository, (state.diagramPresentations ?? {}) as Parameters<typeof drill.planBlockIbd>[1], blockId);
  if (!plan.ok) throw new Error(plan.reason);
  ok(state, plan.command);
  return plan.diagramId;
}

function deleteConfirmed(state: SysmlGatewayState, elementIds: string[]): SysmlCommandResult {
  const first = run(state, { type: 'deleteElements', elementIds });
  if (first.committed) return first;
  expect(first.impact, JSON.stringify(first.diagnostics)).toBeDefined();
  return ok(state, { type: 'deleteElements', elementIds, confirmedImpactHash: computeImpactHash(first.impact!) });
}

const P = (path: string[], portId?: string): IbdEndpointSpec => ({ path, ...(portId ? { portId } : {}) });
/** F1 contract: a value-property end (path + propertyId). */
const V = (path: string[], propertyId: string): IbdEndpointSpec => ({ path, propertyId } as IbdEndpointSpec);

const def = (repo: SysmlRepository, id: string) => repo.definitions[id] as unknown as Loose;
const end = (c: ConnectorUsage | undefined, side: 'sourceEnd' | 'targetEnd') => (c as unknown as Loose | undefined)?.[side];

// ===========================================================================
// F1 fixture
//   System { motor: Motor, pump: Pump, sysSpeed: Real, sysFlag: Bool, sysFine: FineReal }
//   Machine { hours: Real } ◁— Motor { rotor: Rotor, speed: Real }
//   Rotor { rpm: Real }, Pump { flowRate: Real, running: Bool }
//   FineReal specializes Real (ValueType generalization, UML 2.5 §9.9.7).
// ===========================================================================

function f1(): SysmlGatewayState {
  const state = createSysmlGatewayState();
  addValueType(state, 'Real');
  addValueType(state, 'Bool');
  addValueType(state, 'FineReal');
  addGeneralization(state, 'FineReal', 'Real');
  for (const id of ['System', 'Machine', 'Motor', 'Pump', 'Rotor']) addBlock(state, id);
  addGeneralization(state, 'Motor', 'Machine');
  const props: Array<[string, string, 'part' | 'value', string]> = [
    ['Machine', 'hours', 'value', 'Real'],
    ['Rotor', 'rpm', 'value', 'Real'],
    ['Motor', 'rotor', 'part', 'Rotor'],
    ['Motor', 'speed', 'value', 'Real'],
    ['Pump', 'flowRate', 'value', 'Real'],
    ['Pump', 'running', 'value', 'Bool'],
    ['System', 'motor', 'part', 'Motor'],
    ['System', 'pump', 'part', 'Pump'],
    ['System', 'sysSpeed', 'value', 'Real'],
    ['System', 'sysFlag', 'value', 'Bool'],
    ['System', 'sysFine', 'value', 'FineReal'],
  ];
  for (const [owner, id, kind, type] of props) {
    const r = addProperty(state, owner, id, kind, type);
    expect(r.committed, `${owner}.${id}: ${JSON.stringify(r.diagnostics)}`).toBe(true);
  }
  return state;
}

function bindValues(state: SysmlGatewayState, id: string, source: IbdEndpointSpec, target: IbdEndpointSpec, kind: ConnectorUsage['kind'] = 'binding'): Outcome {
  return connect(state, { contextId: 'System', connectorId: id, kind, source, target });
}

// ===========================================================================
// F1.1 Value-property connector ends
// ===========================================================================

describe('F1 value properties as connector ends (SysML 1.6 §8.3.2.3, UML 2.5.1 §11.8.2 ConnectorEnd.role)', () => {
  it('§8.3.2.3 binding between a context value property (path []) and a value property of a part (sysSpeed = motor.speed) stores both ends as value-property ends', () => {
    const state = f1();
    const o = bindValues(state, 'b1', V([], 'sysSpeed'), V(['motor'], 'speed'));
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    const c = state.repository.connectors.b1;
    expect(c).toMatchObject({ kind: 'binding', ownerId: 'System' });
    expect(end(c, 'sourceEnd')).toMatchObject({ path: [], propertyId: 'sysSpeed' });
    expect(end(c, 'targetEnd')).toMatchObject({ path: ['motor'], propertyId: 'speed' });
    expect(end(c, 'sourceEnd')?.portId).toBeUndefined();
    expect(end(c, 'targetEnd')?.portId).toBeUndefined();
    expect(errorsOf(state.repository)).toEqual([]);
  });

  it('UML 2.5.1 §11.8.1 the connector between value-property ends is owned by the context Block (the IBD\'s Block)', () => {
    const state = f1();
    expect(bindValues(state, 'b1', V(['motor'], 'speed'), V(['pump'], 'flowRate')).committed).toBe(true);
    expect(end(state.repository.connectors.b1, 'sourceEnd')).toMatchObject({ path: ['motor'], propertyId: 'speed' });
    expect(state.repository.connectors.b1.ownerId).toBe('System');
    expect(ibd.deriveIbdView(state.repository, 'System').connectors.map(c => c.id)).toContain('b1');
    expect(ibd.deriveIbdView(state.repository, 'Motor').connectors.map(c => c.id)).not.toContain('b1');
  });

  it('§8.3.2.3 Real = Real binding between value properties of two parts is legal and validates clean', () => {
    const state = f1();
    const o = bindValues(state, 'b1', V(['motor'], 'speed'), V(['pump'], 'flowRate'));
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    expect(end(state.repository.connectors.b1, 'targetEnd')).toMatchObject({ path: ['pump'], propertyId: 'flowRate' });
    expect(ibd.validateConnector(state.repository, 'b1')).toEqual([]);
  });

  it('§8.3.2.3 Real = Bool binding is rejected with INCOMPATIBLE_BINDING_TYPE and leaves the model untouched', () => {
    const state = f1();
    const before = snapshot(state);
    const o = bindValues(state, 'b1', V(['motor'], 'speed'), V(['pump'], 'running'));
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('INCOMPATIBLE_BINDING_TYPE');
    expect(snapshot(state)).toBe(before);
  });

  it('§8.3.2.3 / UML §9.9.7 binding a subtype value (FineReal) to its supertype (Real) is legal', () => {
    const state = f1();
    const o = bindValues(state, 'b1', V([], 'sysFine'), V(['motor'], 'speed'));
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
  });

  it('UML §9.9.7 an inherited value property of a part (motor.hours from Machine) is a legal end', () => {
    const state = f1();
    const o = bindValues(state, 'b1', V([], 'sysSpeed'), V(['motor'], 'hours'));
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    expect(end(state.repository.connectors.b1, 'targetEnd')).toMatchObject({ path: ['motor'], propertyId: 'hours' });
  });

  it('§8.3.2.2 NestedConnectorEnd: a value property of a nested part (motor/rotor.rpm) is a legal end with its property path stored', () => {
    const state = f1();
    const o = bindValues(state, 'b1', V(['motor', 'rotor'], 'rpm'), V(['pump'], 'flowRate'));
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    expect(end(state.repository.connectors.b1, 'sourceEnd')).toMatchObject({ path: ['motor', 'rotor'], propertyId: 'rpm' });
  });

  it('UML 2.5.1 §11.8.2 an end naming a property that does not exist on the part type is rejected (UNKNOWN_CONNECTOR_PROPERTY)', () => {
    const state = f1();
    const before = snapshot(state);
    const o = bindValues(state, 'b1', V(['motor'], 'noSuchValue'), V(['pump'], 'flowRate'));
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('UNKNOWN_CONNECTOR_PROPERTY');
    expect(snapshot(state)).toBe(before);
  });

  it('§8.3.2.3 a part property named as propertyId (not a value property) is rejected (UNKNOWN_CONNECTOR_PROPERTY)', () => {
    const state = f1();
    const o = bindValues(state, 'b1', V(['motor'], 'rotor'), V(['pump'], 'flowRate'));
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('UNKNOWN_CONNECTOR_PROPERTY');
  });

  it('UML 2.5.1 §11.8.2 an end cannot be both a port and a value property (propertyId with portId is rejected)', () => {
    const state = f1();
    addInterface(state, 'IFX');
    addPort(state, 'Motor', 'mPort', 'IFX', 'out');
    const before = snapshot(state);
    const o = bindValues(state, 'b1', { path: ['motor'], portId: 'mPort', propertyId: 'speed' } as IbdEndpointSpec, V(['pump'], 'flowRate'));
    expect(o.committed).toBe(false);
    expect(o.diagnostics.length).toBeGreaterThan(0);
    expect(snapshot(state)).toBe(before);
    // the end resolver refuses the same end on its own
    const resolution = connectorEnds.resolveConnectorEnd(state.repository, 'System', { path: ['motor'], portId: 'mPort', propertyId: 'speed' } as connectorEnds.ConnectorEnd);
    expect(resolution.resolved).toBeUndefined();
    expect(resolution.diagnostics.length).toBeGreaterThan(0);
  });

  it('§8.3.2.3 Cameo: a value-property end may also end an assembly connector (no port direction rules apply)', () => {
    const state = f1();
    const o = bindValues(state, 'a1', V(['motor'], 'speed'), V(['pump'], 'flowRate'), 'assembly');
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    expect(state.repository.connectors.a1.kind).toBe('assembly');
    expect(end(state.repository.connectors.a1, 'sourceEnd')).toMatchObject({ path: ['motor'], propertyId: 'speed' });
    expect(end(state.repository.connectors.a1, 'targetEnd')).toMatchObject({ path: ['pump'], propertyId: 'flowRate' });
  });

  it('undo after creating a value-property binding removes it', () => {
    const state = f1();
    expect(bindValues(state, 'b1', V([], 'sysSpeed'), V(['motor'], 'speed')).committed).toBe(true);
    ok(state, { type: 'undo' });
    expect(state.repository.connectors.b1).toBeUndefined();
  });
});

describe('F1 resolveConnectorEnd semantics of a value-property end (UML 2.5.1 §11.8.2, SysML 1.6 §8.3.2.2)', () => {
  it('path [] + propertyId resolves to the context value property, owned by the context Block, without port or direction', () => {
    const state = f1();
    const r = connectorEnds.resolveConnectorEnd(state.repository, 'System', { path: [], propertyId: 'sysSpeed' } as connectorEnds.ConnectorEnd);
    expect(r.diagnostics).toEqual([]);
    const resolved = r.resolved as unknown as Loose;
    expect(resolved.valueProperty).toMatchObject({ id: 'sysSpeed', kind: 'value', typeId: 'Real' });
    expect(resolved.ownerTypeId).toBe('System');
    expect(resolved.part).toBeUndefined();
    expect(resolved.port).toBeUndefined();
    expect(resolved.effectiveDirection).toBeUndefined();
  });

  it('path [motor] + propertyId resolves through the part to the value property of its type', () => {
    const state = f1();
    const r = connectorEnds.resolveConnectorEnd(state.repository, 'System', { path: ['motor'], propertyId: 'speed' } as connectorEnds.ConnectorEnd);
    expect(r.diagnostics).toEqual([]);
    const resolved = r.resolved as unknown as Loose;
    expect(resolved.valueProperty).toMatchObject({ id: 'speed', kind: 'value', typeId: 'Real' });
    expect(resolved.part).toMatchObject({ id: 'motor' });
    expect(resolved.ownerTypeId).toBe('Motor');
    expect(resolved.port).toBeUndefined();
  });

  it('an inherited value property (motor.hours from Machine) resolves', () => {
    const state = f1();
    const r = connectorEnds.resolveConnectorEnd(state.repository, 'System', { path: ['motor'], propertyId: 'hours' } as connectorEnds.ConnectorEnd);
    expect(r.diagnostics).toEqual([]);
    expect((r.resolved as unknown as Loose).valueProperty).toMatchObject({ id: 'hours', typeId: 'Real' });
  });

  it('a part property named as propertyId is not a value-property end (UNKNOWN_CONNECTOR_PROPERTY)', () => {
    const state = f1();
    const r = connectorEnds.resolveConnectorEnd(state.repository, 'System', { path: [], propertyId: 'motor' } as connectorEnds.ConnectorEnd);
    expect(r.resolved).toBeUndefined();
    expect(codes(r)).toContain('UNKNOWN_CONNECTOR_PROPERTY');
  });
});

describe('F1 deleting a value property removes the connectors that end on it (UML 2.5.1 §11.8.1 ends must exist)', () => {
  it('delete motor.speed asks for impact confirmation listing the binding, deletes both, undo restores both', () => {
    const state = f1();
    expect(bindValues(state, 'b1', V([], 'sysSpeed'), V(['motor'], 'speed')).committed).toBe(true);
    const first = run(state, { type: 'deleteElements', elementIds: ['speed'] });
    expect(first.committed).toBe(false);
    expect(first.impact?.deletedElementIds).toEqual(expect.arrayContaining(['speed', 'b1']));
    deleteConfirmed(state, ['speed']);
    expect((state.repository.definitions.Motor as BlockDefinition).properties.map(p => p.id)).not.toContain('speed');
    expect(state.repository.connectors.b1).toBeUndefined();
    expect(errorsOf(state.repository)).toEqual([]);
    ok(state, { type: 'undo' });
    expect((state.repository.definitions.Motor as BlockDefinition).properties.map(p => p.id)).toContain('speed');
    expect(state.repository.connectors.b1).toBeDefined();
    expect(end(state.repository.connectors.b1, 'targetEnd')).toMatchObject({ path: ['motor'], propertyId: 'speed' });
  });

  it('deleting the context value property removes the binding to it', () => {
    const state = f1();
    expect(bindValues(state, 'b1', V([], 'sysSpeed'), V(['motor'], 'speed')).committed).toBe(true);
    deleteConfirmed(state, ['sysSpeed']);
    expect(state.repository.connectors.b1).toBeUndefined();
  });
});

describe('F1 persistence (Save → Open)', () => {
  it('a save → load round trip keeps the value-property ends', () => {
    const state = f1();
    expect(bindValues(state, 'b1', V([], 'sysSpeed'), V(['motor'], 'speed')).committed).toBe(true);
    expect(bindValues(state, 'b2', V(['motor', 'rotor'], 'rpm'), V(['pump'], 'flowRate')).committed).toBe(true);
    const payload = buildCanonicalSysmlProjectPayload(state, { version: '1', projectName: 'F1' });
    const loaded = loadCanonicalSysmlProject(JSON.parse(JSON.stringify(payload)));
    expect(loaded.valid, JSON.stringify(loaded.diagnostics.filter(d => d.severity === 'error'))).toBe(true);
    expect(end(loaded.repository.connectors.b1, 'sourceEnd')).toMatchObject({ path: [], propertyId: 'sysSpeed' });
    expect(end(loaded.repository.connectors.b1, 'targetEnd')).toMatchObject({ path: ['motor'], propertyId: 'speed' });
    expect(end(loaded.repository.connectors.b2, 'sourceEnd')).toMatchObject({ path: ['motor', 'rotor'], propertyId: 'rpm' });
    expect(errorsOf(loaded.repository)).toEqual([]);
  });

  it('a legacy binding between parts naming sourceParameterId / targetParameterId loads as value-property ends', () => {
    // A file written by the earlier app: the Connect tool drew a binding between the parts (no longer accepted for
    // unrelated part types, SysML 1.6 §8.3.2.3) and the connector editor wrote the bound property ids into
    // sourceParameterId / targetParameterId. Build that file shape directly from a part-to-part connector.
    const state = f1();
    expect(connect(state, { contextId: 'System', connectorId: 'lb', kind: 'assembly', source: P(['motor']), target: P(['pump']) }).committed).toBe(true);
    const legacy = JSON.parse(JSON.stringify(state.repository)) as SysmlRepository;
    Object.assign(legacy.connectors.lb, { kind: 'binding', sourceParameterId: 'speed', targetParameterId: 'flowRate' });
    const payload = JSON.parse(JSON.stringify(buildCanonicalSysmlProjectPayload({ ...state, repository: legacy }, { version: '1', projectName: 'Legacy' }))) as Loose;
    const loaded = loadCanonicalSysmlProject(payload);
    const c = loaded.repository.connectors.lb;
    expect(c.kind).toBe('binding');
    expect(end(c, 'sourceEnd')).toMatchObject({ path: ['motor'], propertyId: 'speed' });
    expect(end(c, 'targetEnd')).toMatchObject({ path: ['pump'], propertyId: 'flowRate' });
    expect(errorsOf(loaded.repository)).toEqual([]);
  });
});

describe('F1 IBD presentation of value properties (SysML 1.6 §8.3.1.2, Cameo "Display Parts/Ports")', () => {
  it('planBlockIbd presents the value properties that end the context\'s connectors (sysSpeed, motor/speed) and the binding', () => {
    const state = f1();
    expect(bindValues(state, 'b1', V([], 'sysSpeed'), V(['motor'], 'speed')).committed).toBe(true);
    const id = createIbd(state, 'System');
    const ids = state.diagramPresentations![id].elementIds;
    expect(ids).toEqual(expect.arrayContaining(['System', 'motor', 'pump', 'sysSpeed', 'motor/speed', 'b1']));
  });

  it('planBlockIbd does not present value properties that end no connector', () => {
    const state = f1();
    expect(bindValues(state, 'b1', V([], 'sysSpeed'), V(['motor'], 'speed')).committed).toBe(true);
    const id = createIbd(state, 'System');
    const ids = state.diagramPresentations![id].elementIds;
    expect(ids).not.toContain('pump/running');
    expect(ids).not.toContain('sysFlag');
  });

  it('valuePropertySymbolsOf lists a part\'s value properties (own + inherited) as `name : Type` symbols with path ids', () => {
    const state = f1();
    expect(typeof (drill as Loose).valuePropertySymbolsOf).toBe('function');
    const symbols = (drill as Loose).valuePropertySymbolsOf(state.repository, 'System', ['motor']) as Array<Loose>;
    expect(symbols).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'motor/speed', path: ['motor'], propertyId: 'speed', label: 'speed : Real' }),
      expect.objectContaining({ id: 'motor/hours', path: ['motor'], propertyId: 'hours', label: 'hours : Real' }),
    ]));
    expect(symbols.map(s => s.propertyId)).not.toContain('rotor');
  });

  it('valuePropertySymbolsOf on the frame (path []) lists the context value properties by their own id', () => {
    const state = f1();
    expect(typeof (drill as Loose).valuePropertySymbolsOf).toBe('function');
    const symbols = (drill as Loose).valuePropertySymbolsOf(state.repository, 'System', []) as Array<Loose>;
    expect(symbols.map(s => s.id).sort()).toEqual(['sysFine', 'sysFlag', 'sysSpeed']);
    expect(symbols.find(s => s.id === 'sysFlag')?.label).toBe('sysFlag : Bool');
  });

  it('"Show value properties" on a part symbol adds the part\'s value properties to the IBD (pump/flowRate, pump/running)', () => {
    const state = f1();
    const id = createIbd(state, 'System');
    expect(typeof (drill as Loose).planShowValueProperties).toBe('function');
    const plan = (drill as Loose).planShowValueProperties(state.repository, state.diagramPresentations ?? {}, id, ['pump']);
    expect(plan.ok, plan.reason).toBe(true);
    ok(state, plan.command);
    expect(state.diagramPresentations![id].elementIds).toEqual(expect.arrayContaining(['pump/flowRate', 'pump/running']));
    expect(state.diagramPresentations![id].elementIds).not.toContain('motor/speed');
  });

  it('"Show value properties" on a nested part symbol (motor/rotor) adds motor/rotor/rpm', () => {
    const state = f1();
    const id = createIbd(state, 'System');
    expect(typeof (drill as Loose).planShowValueProperties).toBe('function');
    const plan = (drill as Loose).planShowValueProperties(state.repository, state.diagramPresentations ?? {}, id, ['motor', 'rotor']);
    expect(plan.ok, plan.reason).toBe(true);
    ok(state, plan.command);
    expect(state.diagramPresentations![id].elementIds).toContain('motor/rotor/rpm');
  });

  it('"Show value properties" on the frame adds the context value properties; undo removes them', () => {
    const state = f1();
    const id = createIbd(state, 'System');
    expect(typeof (drill as Loose).planShowValueProperties).toBe('function');
    const plan = (drill as Loose).planShowValueProperties(state.repository, state.diagramPresentations ?? {}, id, []);
    expect(plan.ok, plan.reason).toBe(true);
    ok(state, plan.command);
    expect(state.diagramPresentations![id].elementIds).toEqual(expect.arrayContaining(['sysSpeed', 'sysFlag', 'sysFine']));
    ok(state, { type: 'undo' });
    expect(state.diagramPresentations![id].elementIds).not.toContain('sysSpeed');
  });

  it('the Value Property palette tool creates a value property owned by the context Block and presents it on the IBD', () => {
    const state = f1();
    const id = createIbd(state, 'System');
    const r = addProperty(state, 'System', 'sysTemp', 'value', 'Real', id);
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect((state.repository.definitions.System as BlockDefinition).properties.find(p => p.id === 'sysTemp')).toMatchObject({ kind: 'value', typeId: 'Real' });
    expect(state.diagramPresentations![id].elementIds).toContain('sysTemp');
  });

  it('the Value Property palette tool on the IBD of System cannot create the property on another Block', () => {
    const state = f1();
    const id = createIbd(state, 'System');
    const before = snapshot(state);
    expect(addProperty(state, 'Pump', 'stray', 'value', 'Real', id).committed).toBe(false);
    expect(snapshot(state)).toBe(before);
  });
});

describe('F1 connector editor lists the value properties of the bound ends (UI, SysML 1.6 §8.3.2.3)', () => {
  it('a binding shows Source / Target bound-property pickers with `name : Type` options and the end\'s propertyId selected', () => {
    const connector = {
      id: 'b1', kind: 'binding', ownerId: 'System', sourcePortId: 'sysSpeed', targetPortId: 'motor/speed',
      sourceEnd: { path: [], propertyId: 'sysSpeed' }, targetEnd: { path: ['motor'], propertyId: 'speed' },
    } as unknown as ConnectorUsage;
    const html = renderToStaticMarkup(React.createElement(IbdConnectorEditor, {
      connector,
      availablePorts: [],
      definitions: {},
      onChange: () => undefined,
      valueProperties: {
        source: [{ id: 'sysSpeed', name: 'sysSpeed', typeName: 'Real' }, { id: 'sysFlag', name: 'sysFlag', typeName: 'Bool' }],
        target: [{ id: 'speed', name: 'speed', typeName: 'Real' }, { id: 'hours', name: 'hours', typeName: 'Real' }],
      },
    } as unknown as Parameters<typeof IbdConnectorEditor>[0]));
    expect(html).toContain('aria-label="Source bound property"');
    expect(html).toContain('aria-label="Target bound property"');
    expect(html).toContain('sysFlag : Bool');
    expect(html).toContain('hours : Real');
    expect(html).toMatch(/<option[^>]*value="speed"[^>]*selected=""|<option[^>]*selected=""[^>]*value="speed"/);
  });
});

// ===========================================================================
// F2 fixture
//   ValueTypes Torque, Real, Bool; Enumeration Gear; Signal Start; Blocks Fluid ◁— Oil
//   IFTorqueOut { out tq : Torque }        IFTorqueIn { in tq : Torque }
//   IFBoolIn    { in tq : Bool }           IFSpeedIn  { in speed : Torque }
//   IFMixed     { in cmd : Torque, out fb : Real }
//   IFFluidOut  { out oil : Fluid }        IFFluidIn  { in oil : Fluid }
//   IFPlain     (no flow properties; free-text features)
//   Car { engine: Engine, gearbox: Gearbox }
//   Engine.eOut : IFTorqueOut (port direction left at default)   Engine.fOut : IFFluidOut   Engine.plainOut : IFPlain (out)
//   Gearbox.gIn : ~IFTorqueOut (conjugated)   gIn2 : IFTorqueIn   gBad : IFBoolIn   gName : IFSpeedIn
//   Gearbox.fIn : IFFluidIn   plainIn : IFPlain (in)
// ===========================================================================

function f2Types(): SysmlGatewayState {
  const state = createSysmlGatewayState();
  for (const vt of ['Torque', 'Real', 'Bool', 'TorqueRequest']) addValueType(state, vt);
  ok(state, { type: 'createElement', element: F.createEnumeration({ id: 'Gear', name: 'Gear', ownerId: 'model', literals: ['P', 'D'] }) });
  ok(state, { type: 'createElement', element: F.createSignal({ id: 'Start', name: 'Start', ownerId: 'model' }) });
  ok(state, { type: 'createElement', element: F.createRequirement({ id: 'R1', name: 'R1', ownerId: 'model', text: 'shall' }) });
  for (const b of ['Fluid', 'Oil', 'Car', 'Engine', 'Gearbox']) addBlock(state, b);
  addGeneralization(state, 'Oil', 'Fluid');
  for (const i of ['IFTorqueOut', 'IFTorqueIn', 'IFBoolIn', 'IFSpeedIn', 'IFMixed', 'IFFluidOut', 'IFFluidIn', 'IFPlain']) addInterface(state, i);
  return state;
}

function f2(): SysmlGatewayState {
  const state = f2Types();
  mustFlow(state, 'IFTorqueOut', 'tqOut', 'tq', 'Torque', 'out');
  mustFlow(state, 'IFTorqueIn', 'tqIn', 'tq', 'Torque', 'in');
  mustFlow(state, 'IFBoolIn', 'tqBool', 'tq', 'Bool', 'in');
  mustFlow(state, 'IFSpeedIn', 'speedIn', 'speed', 'Torque', 'in');
  mustFlow(state, 'IFMixed', 'cmd', 'cmd', 'Torque', 'in');
  mustFlow(state, 'IFMixed', 'fb', 'fb', 'Real', 'out');
  mustFlow(state, 'IFFluidOut', 'oilOut', 'oil', 'Fluid', 'out');
  mustFlow(state, 'IFFluidIn', 'oilIn', 'oil', 'Fluid', 'in');
  addPort(state, 'Engine', 'eOut', 'IFTorqueOut');
  addPort(state, 'Engine', 'fOut', 'IFFluidOut');
  addPort(state, 'Engine', 'plainOut', 'IFPlain', 'out');
  addPort(state, 'Gearbox', 'gIn', 'IFTorqueOut', undefined, true);
  addPort(state, 'Gearbox', 'gIn2', 'IFTorqueIn');
  addPort(state, 'Gearbox', 'gBad', 'IFBoolIn');
  addPort(state, 'Gearbox', 'gName', 'IFSpeedIn');
  addPort(state, 'Gearbox', 'fIn', 'IFFluidIn');
  addPort(state, 'Gearbox', 'plainIn', 'IFPlain', 'in');
  expect(addProperty(state, 'Car', 'engine', 'part', 'Engine').committed).toBe(true);
  expect(addProperty(state, 'Car', 'gearbox', 'part', 'Gearbox').committed).toBe(true);
  return state;
}

const flowProps = (repo: SysmlRepository, owner: string): Loose[] => (def(repo, owner)?.properties ?? []) as Loose[];
const carConnect = (state: SysmlGatewayState, id: string, source: IbdEndpointSpec, target: IbdEndpointSpec): Outcome =>
  connect(state, { contextId: 'Car', connectorId: id, kind: 'assembly', source, target });

describe('F2 flow properties are created the way the user does it (SysML 1.6 §9.3.2.7 FlowProperty)', () => {
  it('§9.3.2.7 createOwnedFeature with a flow intent on an InterfaceBlock stores { kind: flow, typeId, direction } on the InterfaceBlock', () => {
    const state = f2Types();
    const r = addFlow(state, 'IFTorqueOut', 'tqOut', 'tq', 'Torque', 'out');
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect(flowProps(state.repository, 'IFTorqueOut')).toEqual([
      expect.objectContaining({ id: 'tqOut', name: 'tq', kind: 'flow', typeId: 'Torque', direction: 'out', multiplicity: expect.objectContaining({ lower: 1, upper: 1 }) }),
    ]);
    expect(errorsOf(state.repository)).toEqual([]);
  });

  it('§9.3.2.7 a flow property created without a direction defaults to inout', () => {
    const state = f2Types();
    expect(addFlow(state, 'IFMixed', 'x', 'x', 'Torque').committed).toBe(true);
    expect(flowProps(state.repository, 'IFMixed').find(p => p.id === 'x')).toMatchObject({ kind: 'flow', direction: 'inout' });
  });

  it('§9.3.2.7 a Block flow property carries its direction (Block.properties kind flow + direction)', () => {
    const state = f2Types();
    const r = addFlow(state, 'Engine', 'rx', 'rx', 'TorqueRequest', 'in');
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect((state.repository.definitions.Engine as BlockDefinition).properties.find(p => p.id === 'rx')).toMatchObject({ kind: 'flow', typeId: 'TorqueRequest', direction: 'in' });
  });

  it.each([
    ['ValueType', 'Torque'],
    ['Enumeration', 'Gear'],
    ['Signal', 'Start'],
    ['Block', 'Fluid'],
  ])('§9.3.2.7 a flow property may be typed by a %s', (_kind, typeId) => {
    const state = f2Types();
    const r = addFlow(state, 'IFMixed', `fp${typeId}`, `fp${typeId}`, typeId, 'in');
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect(flowProps(state.repository, 'IFMixed').find(p => p.id === `fp${typeId}`)).toMatchObject({ typeId, direction: 'in' });
  });

  it('§9.3.2.7 a flow property typed by a Requirement is rejected and the InterfaceBlock is unchanged', () => {
    const state = f2Types();
    // precondition: the InterfaceBlock accepts a legal flow property, so the rejection below is about the type
    expect(addFlow(state, 'IFMixed', 'good', 'good', 'Torque', 'in').committed).toBe(true);
    const before = snapshot(state);
    const r = addFlow(state, 'IFMixed', 'bad', 'bad', 'R1', 'in');
    expect(r.committed).toBe(false);
    expect(r.diagnostics.length).toBeGreaterThan(0);
    expect(snapshot(state)).toBe(before);
  });

  it('§9.3.2.7 the property panel edits direction and type (buildPartUpdateCommand → one undoable updateElement)', () => {
    const state = f2Types();
    expect(addFlow(state, 'IFTorqueOut', 'tqOut', 'tq', 'Torque', 'out').committed).toBe(true);
    ok(state, buildPartUpdateCommand(state.repository, 'tqOut', { direction: 'in', typeId: 'Real' }));
    expect(flowProps(state.repository, 'IFTorqueOut').find(p => p.id === 'tqOut')).toMatchObject({ direction: 'in', typeId: 'Real' });
    ok(state, { type: 'undo' });
    expect(flowProps(state.repository, 'IFTorqueOut').find(p => p.id === 'tqOut')).toMatchObject({ direction: 'out', typeId: 'Torque' });
  });

  it('§9.3.2.7 the property panel edits the direction of a Block flow property', () => {
    const state = f2Types();
    expect(addFlow(state, 'Engine', 'rx', 'rx', 'TorqueRequest', 'in').committed).toBe(true);
    ok(state, buildPartUpdateCommand(state.repository, 'rx', { direction: 'out' }));
    expect((state.repository.definitions.Engine as BlockDefinition).properties.find(p => p.id === 'rx')).toMatchObject({ direction: 'out' });
  });

  it('undo after creating a flow property removes it from the InterfaceBlock', () => {
    const state = f2Types();
    expect(addFlow(state, 'IFTorqueOut', 'tqOut', 'tq', 'Torque', 'out').committed).toBe(true);
    ok(state, { type: 'undo' });
    expect(flowProps(state.repository, 'IFTorqueOut').map(p => p.id)).not.toContain('tqOut');
  });

  it('the free-text features of an InterfaceBlock are kept untouched when flow properties are added', () => {
    const state = f2Types();
    ok(state, { type: 'updateElement', elementId: 'IFPlain', patch: { features: ['voltage : Real', 'free note'] } });
    expect(addFlow(state, 'IFPlain', 'v', 'v', 'Real', 'in').committed).toBe(true);
    expect(def(state.repository, 'IFPlain').features).toEqual(['voltage : Real', 'free note']);
  });

  it('a save → load round trip keeps InterfaceBlock and Block flow properties with their direction', () => {
    const state = f2();
    expect(addFlow(state, 'Engine', 'rx', 'rx', 'TorqueRequest', 'in').committed).toBe(true);
    const payload = buildCanonicalSysmlProjectPayload(state, { version: '1', projectName: 'F2' });
    const loaded = loadCanonicalSysmlProject(JSON.parse(JSON.stringify(payload)));
    expect(loaded.valid, JSON.stringify(loaded.diagnostics.filter(d => d.severity === 'error'))).toBe(true);
    expect(flowProps(loaded.repository, 'IFMixed')).toEqual(flowProps(state.repository, 'IFMixed'));
    expect(flowProps(loaded.repository, 'IFMixed').map(p => [p.name, p.direction])).toEqual([['cmd', 'in'], ['fb', 'out']]);
    expect((loaded.repository.definitions.Engine as BlockDefinition).properties.find(p => p.id === 'rx')).toMatchObject({ kind: 'flow', direction: 'in' });
  });
});

describe('F2 effective port direction from flow properties (SysML 1.6 §9.3.2.12 ProxyPort, §9.3.2.7, conjugation)', () => {
  const direction = (state: SysmlGatewayState, owner: string, portId: string): string => {
    const port = (state.repository.definitions[owner] as BlockDefinition).ports.find(p => p.id === portId)!;
    const fn = connectorEnds.effectivePortDirection as unknown as (p: PortDefinition, repo?: SysmlRepository) => string;
    return fn(port, state.repository);
  };

  it('§9.3.2.12 a proxy port typed by an InterfaceBlock whose flow properties are all out is out', () => {
    expect(direction(f2(), 'Engine', 'eOut')).toBe('out');
  });
  it('§9.3.2.12 all in → in', () => {
    expect(direction(f2(), 'Gearbox', 'gIn2')).toBe('in');
  });
  it('§9.3.2.12 mixed in / out flow properties → inout', () => {
    const state = f2();
    addPort(state, 'Engine', 'mix', 'IFMixed');
    expect(direction(state, 'Engine', 'mix')).toBe('inout');
  });
  it('§9.3.2.12 conjugation flips each flow property: ~IFTorqueOut is in', () => {
    expect(direction(f2(), 'Gearbox', 'gIn')).toBe('in');
  });
  it('§9.3.2.12 the flow properties win over the port\'s own direction field', () => {
    const state = f2();
    addPort(state, 'Engine', 'contrary', 'IFTorqueOut', 'in');
    expect(direction(state, 'Engine', 'contrary')).toBe('out');
  });
  it('§9.3.2.12 without flow properties the port\'s own direction (and its conjugation) is used, as today', () => {
    const state = f2();
    expect(direction(state, 'Gearbox', 'plainIn')).toBe('in');
    addPort(state, 'Gearbox', 'plainConj', 'IFPlain', 'in', true);
    expect(direction(state, 'Gearbox', 'plainConj')).toBe('out');
  });
  it('resolveConnectorEnd reports the flow-derived effective direction of a port end', () => {
    const state = f2();
    expect(connectorEnds.resolveConnectorEnd(state.repository, 'Car', { path: ['engine'], portId: 'eOut' }).resolved?.effectiveDirection).toBe('out');
    expect(connectorEnds.resolveConnectorEnd(state.repository, 'Car', { path: ['gearbox'], portId: 'gIn' }).resolved?.effectiveDirection).toBe('in');
  });
});

describe('F2 assembly compatibility by flow properties (SysML 1.6 §9.3.2.7, §9.4 port compatibility)', () => {
  it('§9.3.2.12 conjugated ports of the same InterfaceBlock (eOut → ~gIn) are a legal assembly', () => {
    const state = f2();
    const o = carConnect(state, 'c1', P(['engine'], 'eOut'), P(['gearbox'], 'gIn'));
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    expect(ibd.validateConnector(state.repository, 'c1')).toEqual([]);
  });

  it('§9.3.2.7 ports of different InterfaceBlocks with matching flow properties (out tq:Torque → in tq:Torque) are a legal assembly', () => {
    const state = f2();
    const o = carConnect(state, 'c2', P(['engine'], 'eOut'), P(['gearbox'], 'gIn2'));
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
  });

  it('§9.3.2.7 an out flow property with no type-compatible in flow property on the other end is INCOMPATIBLE_FLOW_PROPERTIES (Torque → Bool)', () => {
    const state = f2();
    const before = snapshot(state);
    const o = carConnect(state, 'c3', P(['engine'], 'eOut'), P(['gearbox'], 'gBad'));
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('INCOMPATIBLE_FLOW_PROPERTIES');
    expect(snapshot(state)).toBe(before);
  });

  it('§9.3.2.7 an out flow property with no in flow property of the same name is INCOMPATIBLE_FLOW_PROPERTIES (tq → speed)', () => {
    const state = f2();
    const o = carConnect(state, 'c4', P(['engine'], 'eOut'), P(['gearbox'], 'gName'));
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('INCOMPATIBLE_FLOW_PROPERTIES');
  });
});

describe('F2 item flows match flow properties (SysML 1.6 §9.3.2.9 ItemFlow [constraints 1–2])', () => {
  function withConnectors(): SysmlGatewayState {
    const state = f2();
    expect(carConnect(state, 'c1', P(['engine'], 'eOut'), P(['gearbox'], 'gIn')).committed).toBe(true);
    expect(carConnect(state, 'cf', P(['engine'], 'fOut'), P(['gearbox'], 'fIn')).committed).toBe(true);
    expect(carConnect(state, 'cp', P(['engine'], 'plainOut'), P(['gearbox'], 'plainIn')).committed).toBe(true);
    return state;
  }

  it('§9.3.2.9 conveying the type of an out → in flow property (Torque over tq) is committed with no flow-property diagnostic', () => {
    const state = withConnectors();
    const r = run(state, { type: 'updateElement', elementId: 'c1', patch: { itemFlowId: 'Torque' } });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect(codes({ diagnostics: (ibd as Loose).validateItemFlow(state.repository, 'c1') })).not.toContain('ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY');
  });

  it('§9.3.2.9 conveying a subtype of the flow property type (Oil ◁ Fluid) is committed', () => {
    const state = withConnectors();
    const r = run(state, { type: 'updateElement', elementId: 'cf', patch: { itemFlowId: 'Oil' } });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect(codes({ diagnostics: (ibd as Loose).validateItemFlow(state.repository, 'cf') })).not.toContain('ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY');
  });

  it('§9.3.2.9 conveying a type no flow property carries (Bool over tq:Torque) is rejected with ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY', () => {
    const state = withConnectors();
    const before = snapshot(state);
    const r = run(state, { type: 'updateElement', elementId: 'c1', patch: { itemFlowId: 'Bool' } });
    expect(r.committed).toBe(false);
    expect(r.diagnostics.find(d => d.code === 'ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY')?.severity).toBe('error');
    expect(snapshot(state)).toBe(before);
  });

  it('§9.3.2.9 an item flow drawn with the Connect tool conveying a non-matching type is refused by the planner', () => {
    const state = f2();
    const o = connect(state, { contextId: 'Car', kind: 'assembly', source: P(['engine'], 'eOut'), target: P(['gearbox'], 'gIn'), itemFlowId: 'Bool' });
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY');
  });

  it('§9.3.2.9 ports whose InterfaceBlock has no flow properties: ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY as a warning, still committed', () => {
    const state = withConnectors();
    const r = run(state, { type: 'updateElement', elementId: 'cp', patch: { itemFlowId: 'Torque' } });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect(state.repository.connectors.cp.itemFlowId).toBe('Torque');
    const warning = ((ibd as Loose).validateItemFlow(state.repository, 'cp') as Array<{ code: string; severity: string }>)
      .find(d => d.code === 'ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY');
    expect(warning?.severity).toBe('warning');
    expect(errorsOf(state.repository)).toEqual([]);
  });
});

describe('F2 BDD notation: flow properties compartment (SysML 1.6 §9.3.1.1, Cameo `flow properties` compartment)', () => {
  it('projectLegacyDiagram carries an InterfaceBlock\'s flow properties with direction and type name', () => {
    const state = f2();
    const view = projectLegacyDiagram(state.repository);
    const ifMixed = view.blocks.find(b => b.id === 'IFMixed') as unknown as Loose;
    expect(ifMixed.properties).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'cmd', kind: 'flow', direction: 'in', type: 'Torque' }),
      expect.objectContaining({ name: 'fb', kind: 'flow', direction: 'out', type: 'Real' }),
    ]));
  });

  it('flowPropertyCompartmentLines renders `direction name : Type` rows for an InterfaceBlock', () => {
    const state = f2();
    const view = projectLegacyDiagram(state.repository);
    expect(typeof (blockLayout as Loose).flowPropertyCompartmentLines).toBe('function');
    const lines = (blockLayout as Loose).flowPropertyCompartmentLines(view.blocks.find(b => b.id === 'IFMixed'));
    expect(lines).toEqual(['in cmd : Torque', 'out fb : Real']);
  });

  it('flowPropertyCompartmentLines renders a Block flow property (`in rx : TorqueRequest`) and no value properties', () => {
    const state = f2Types();
    expect(addFlow(state, 'Engine', 'rx', 'rx', 'TorqueRequest', 'in').committed).toBe(true);
    expect(addProperty(state, 'Engine', 'mass', 'value', 'Real').committed).toBe(true);
    const view = projectLegacyDiagram(state.repository);
    expect(typeof (blockLayout as Loose).flowPropertyCompartmentLines).toBe('function');
    expect((blockLayout as Loose).flowPropertyCompartmentLines(view.blocks.find(b => b.id === 'Engine'))).toEqual(['in rx : TorqueRequest']);
  });

  it('an InterfaceBlock without flow properties has an empty flow properties compartment', () => {
    const state = f2();
    const view = projectLegacyDiagram(state.repository);
    expect(typeof (blockLayout as Loose).flowPropertyCompartmentLines).toBe('function');
    expect((blockLayout as Loose).flowPropertyCompartmentLines(view.blocks.find(b => b.id === 'IFPlain'))).toEqual([]);
  });
});

// ===========================================================================
// Both — the user's projects still load clean
// ===========================================================================

const ROOT = resolve(__dirname, '../../../..');
const PROJECTS = ['MR_PLD_A5414465340.adia', 'MR_PLD_ECU.adia', 'TRUCK.adia', 'TRUCK_v2.adia'];

describe.each(PROJECTS)('user project %s still loads under F1/F2', file => {
  const project = JSON.parse(readFileSync(resolve(ROOT, file), 'utf8')) as Loose;
  const loaded = loadCanonicalSysmlProject(project, { externalEndpoints: projectStateEndpoints(project.states ?? []) });

  it('validateSysmlRepository reports 0 errors', () => {
    const errors = errorsOf(loaded.repository);
    expect(errors.map(e => `${e.code} ${e.elementId}: ${e.message}`)).toEqual([]);
  });

  it('the free-text features of every InterfaceBlock are kept as saved', () => {
    const raw = typeof project.sysmlRepository === 'string' ? JSON.parse(project.sysmlRepository) : project.sysmlRepository;
    const saved = ((raw?.repository ?? raw)?.definitions ?? {}) as Record<string, Loose>;
    const interfaces = Object.entries(saved).filter(([, d]) => d.kind === 'interface');
    expect(interfaces.length).toBeGreaterThan(0);
    for (const [id, d] of interfaces) {
      expect(def(loaded.repository, id)?.features, id).toEqual(d.features);
    }
  });
});
