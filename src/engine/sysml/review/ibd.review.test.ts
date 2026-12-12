/**
 * SysML v1.6 final review — IBD acceptance suite.
 *
 * Every case drives the command gateway the editor uses (executeSysmlCommand, result merged into the
 * state) or the pure planners/rules the IBD canvas uses (planBlockIbd, buildCreateIbdConnectorCommand,
 * resolveSymbolDrillDown, deriveIbdView). Expected outcomes come from OMG SysML 1.6 / UML 2.5.1 and
 * Cameo practice, never from the current implementation.
 */
import { describe, expect, it } from 'vitest';
import type {
  BlockDefinition,
  ConnectorUsage,
  PortDefinition,
  SysmlRepository,
} from '../model';
import {
  computeImpactHash,
  createSysmlGatewayState,
  executeSysmlCommand,
  projectLegacyDiagram,
  type SysmlCommandResult,
  type SysmlGatewayState,
} from '../../../services/sysmlCommandGateway';
import { buildCreateIbdConnectorCommand, type CreateIbdConnectorIntent } from '../../../services/sysmlIbdConnectorCommands';
import { buildPartUpdateCommand } from '../../../services/sysmlPropertyCommands';
import { deriveIbdView, validateConnector, validateItemFlow } from '../ibd';
import { connectorEndOf, resolveConnectorEnd } from '../connectorEnds';
import { planBlockIbd, resolveSymbolDrillDown } from '../diagramDrillDown';
import { structuralPropertiesOf } from '../../../features/sysml/ibdNestedParts';

// ---------------------------------------------------------------------------
// Driving helpers
// ---------------------------------------------------------------------------

type Outcome = { committed: boolean; diagnostics: Array<{ code: string; message?: string }>; result?: SysmlCommandResult };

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

const blockEl = (id: string, extra: Partial<BlockDefinition> = {}): BlockDefinition => ({
  id, name: id, kind: 'block', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false,
  properties: [], ports: [], operations: [], constraints: [], ...extra,
});

function addBlock(state: SysmlGatewayState, id: string): void {
  ok(state, { type: 'createElement', element: blockEl(id) });
}
function addInterface(state: SysmlGatewayState, id: string): void {
  ok(state, { type: 'createElement', element: { id, name: id, kind: 'interface', namespace: [], ownerId: 'model', features: [] } });
}
function addValueType(state: SysmlGatewayState, id: string): void {
  ok(state, { type: 'createElement', element: { id, name: id, kind: 'valueType', namespace: [], ownerId: 'model' } });
}
function addGeneralization(state: SysmlGatewayState, sub: string, base: string): void {
  ok(state, { type: 'createElement', element: { id: `gen-${sub}-${base}`, kind: 'generalization', sourceId: sub, targetId: base } });
}

type PortKindName = 'umlPort' | 'proxyPort' | 'fullPort' | 'flowPort';

/** Creates a port through createOwnedFeature, then sets direction / conjugation through the property panel command. */
function addPort(
  state: SysmlGatewayState, owner: string, id: string, portKind: PortKindName, typeId?: string,
  direction?: PortDefinition['direction'], isConjugated?: boolean,
): void {
  ok(state, { type: 'createOwnedFeature', intent: { featureKind: 'port', ownerBlockId: owner, portKind, ...(typeId ? { typeId } : {}), name: id, featureId: id } });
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
    ...(diagramId ? { diagramId, presentation: { x: 100, y: 100, width: 160, height: 100 } } : {}),
  });
}

/** The IBD Connect tool: plan with buildCreateIbdConnectorCommand, then dispatch the planned command. */
function connect(state: SysmlGatewayState, intent: CreateIbdConnectorIntent): Outcome {
  const plan = buildCreateIbdConnectorCommand(state.repository, intent);
  if (!plan.ok || !plan.command) return { committed: false, diagnostics: plan.diagnostics };
  const result = run(state, plan.command);
  return { committed: result.committed, diagnostics: result.diagnostics, result };
}

function createIbd(state: SysmlGatewayState, blockId: string): string {
  const plan = planBlockIbd(state.repository, (state.diagramPresentations ?? {}) as Parameters<typeof planBlockIbd>[1], blockId);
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

const block = (repo: SysmlRepository, id: string) => repo.definitions[id] as BlockDefinition;
const port = (repo: SysmlRepository, owner: string, id: string) => block(repo, owner).ports.find(p => p.id === id)!;

/** Snapshot used to prove a rejected command left the repository untouched. */
const snapshot = (state: SysmlGatewayState) => JSON.stringify({ r: state.repository.revision, c: state.repository.connectors, d: state.repository.definitions, g: state.repository.diagrams });

// ---------------------------------------------------------------------------
// Fixture: System { motor: Motor, pump: Pump, sIn (in), sOut (out) }, Motor { rotor: Rotor, mOut (out) }, Pump { pIn (in), pOut (out) }
// all proxy ports typed by the InterfaceBlock IFPower.
// ---------------------------------------------------------------------------

function fixture(): SysmlGatewayState {
  const state = createSysmlGatewayState();
  addInterface(state, 'IFPower');
  addInterface(state, 'IFData');
  addValueType(state, 'Real');
  addValueType(state, 'Bool');
  for (const id of ['System', 'Motor', 'Pump', 'Rotor', 'Other']) addBlock(state, id);
  addPort(state, 'Rotor', 'rShaft', 'proxyPort', 'IFPower', 'out');
  addPort(state, 'Motor', 'mOut', 'proxyPort', 'IFPower', 'out');
  addPort(state, 'Motor', 'mIn', 'proxyPort', 'IFPower', 'in');
  addPort(state, 'Pump', 'pIn', 'proxyPort', 'IFPower', 'in');
  addPort(state, 'Pump', 'pIn2', 'proxyPort', 'IFPower', 'in');
  addPort(state, 'Pump', 'pOut', 'proxyPort', 'IFPower', 'out');
  addPort(state, 'Pump', 'pData', 'proxyPort', 'IFData', 'in');
  addPort(state, 'System', 'sIn', 'proxyPort', 'IFPower', 'in');
  addPort(state, 'System', 'sOut', 'proxyPort', 'IFPower', 'out');
  expect(addProperty(state, 'Motor', 'rotor', 'part', 'Rotor').committed).toBe(true);
  expect(addProperty(state, 'System', 'motor', 'part', 'Motor').committed).toBe(true);
  expect(addProperty(state, 'System', 'pump', 'part', 'Pump').committed).toBe(true);
  expect(addProperty(state, 'Other', 'foreignPump', 'part', 'Pump').committed).toBe(true);
  return state;
}

const P = (path: string[], portId?: string) => ({ path, ...(portId ? { portId } : {}) });

// ===========================================================================
// 1. IBD diagram, frame and symbols
// ===========================================================================

describe('IBD diagram: ownership, frame and symbols (SysML 1.6 §8.3.1.2, Cameo)', () => {
  it('§8.3.1.2 an IBD created for a Block is owned by that Block and has it as context', () => {
    const state = fixture();
    const id = createIbd(state, 'System');
    expect(state.repository.diagrams[id]).toMatchObject({ diagramKind: 'ibd', ownerId: 'System', contextElementId: 'System' });
  });

  it('§8.3.1.2 the IBD frame is the context Block itself', () => {
    const state = fixture();
    const id = createIbd(state, 'System');
    const presentation = state.diagramPresentations![id];
    expect(presentation.elementIds[0]).toBe('System');
    expect(presentation.presentations.System).toBeDefined();
  });

  it('§8.3.1.2 the IBD shows the part properties of the context Block as symbols', () => {
    const state = fixture();
    const id = createIbd(state, 'System');
    expect(state.diagramPresentations![id].elementIds).toEqual(expect.arrayContaining(['motor', 'pump']));
  });

  it('§8.3.2.2 reference properties are shown as (dashed) property symbols in the IBD', () => {
    const state = fixture();
    expect(addProperty(state, 'System', 'ctrlRef', 'reference', 'Other').committed).toBe(true);
    const id = createIbd(state, 'System');
    expect(state.diagramPresentations![id].elementIds).toContain('ctrlRef');
  });

  it('§8.3.2.2 value properties are not drawn as part symbols', () => {
    const state = fixture();
    expect(addProperty(state, 'System', 'mass', 'value', 'Real').committed).toBe(true);
    expect(structuralPropertiesOf(state.repository, 'System').map(p => p.id)).not.toContain('mass');
  });

  it('§8.3.2.2 nested property paths (motor/rotor) are symbols of the context IBD', () => {
    const state = fixture();
    const view = deriveIbdView(state.repository, 'System');
    expect(view.parts.map(p => p.id)).toEqual(expect.arrayContaining(['motor', 'pump', 'motor/rotor']));
  });

  it('§8.3.1.2 an IBD cannot be planned for a non-Block (InterfaceBlock / ValueType context)', () => {
    const state = fixture();
    expect(planBlockIbd(state.repository, {}, 'Real').ok).toBe(false);
  });

  it('§8.3.1.2 createDiagram ibd owned by a Package is rejected', () => {
    const state = fixture();
    const before = snapshot(state);
    const r = run(state, { type: 'createDiagram', diagram: { id: 'ibd-bad', kind: 'diagram', name: 'bad', diagramKind: 'ibd', ownerId: 'model', namespace: [] } });
    expect(r.committed).toBe(false);
    expect(r.diagnostics.length).toBeGreaterThan(0);
    expect(snapshot(state)).toBe(before);
  });

  it('§8.3.1.2 createDiagram ibd owned by a ValueType is rejected', () => {
    const state = fixture();
    const r = run(state, { type: 'createDiagram', diagram: { id: 'ibd-vt', kind: 'diagram', name: 'bad', diagramKind: 'ibd', ownerId: 'Real', contextElementId: 'Real', namespace: [] } });
    expect(r.committed).toBe(false);
  });

  it('§8.3.1.2 an IBD whose context element is not a Block is rejected (context must be the owning Block)', () => {
    const state = fixture();
    const before = snapshot(state);
    const r = run(state, { type: 'createDiagram', diagram: { id: 'ibd-ctx', kind: 'diagram', name: 'bad', diagramKind: 'ibd', ownerId: 'System', contextElementId: 'model', namespace: [] } });
    expect(r.committed).toBe(false);
    expect(snapshot(state)).toBe(before);
  });

  it('undo after creating an IBD removes the diagram', () => {
    const state = fixture();
    const id = createIbd(state, 'System');
    ok(state, { type: 'undo' }); // the planned batch is one undo step
    expect(state.repository.diagrams[id]).toBeUndefined();
    expect(block(state.repository, 'System').properties.map(p => p.id)).toEqual(['motor', 'pump']);
  });
});

// ===========================================================================
// 2. Part properties created on the IBD
// ===========================================================================

describe('Parts created on the IBD (SysML 1.6 §8.3.1.2, §8.3.2.2)', () => {
  it('§8.3.1.2 a part created on the IBD is a part property owned by the context Block, presented on that IBD', () => {
    const state = fixture();
    const ibd = createIbd(state, 'System');
    const r = addProperty(state, 'System', 'valve', 'part', 'Other', ibd);
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    const property = block(state.repository, 'System').properties.find(p => p.id === 'valve');
    expect(property).toMatchObject({ kind: 'part', typeId: 'Other', multiplicity: { lower: 1, upper: 1 } });
    expect(Object.keys(state.repository.usages)).toEqual([]);
    expect(state.diagramPresentations![ibd].elementIds).toContain('valve');
  });

  it('§8.3.1.2 a part cannot be created on an IBD for an owner other than its context Block', () => {
    const state = fixture();
    const ibd = createIbd(state, 'System');
    const before = snapshot(state);
    const r = addProperty(state, 'Motor', 'stray', 'part', 'Other', ibd);
    expect(r.committed).toBe(false);
    expect(snapshot(state)).toBe(before);
  });

  it('§8.3.2.2 a part property must be typed by a Block (ValueType type rejected)', () => {
    const state = fixture();
    const before = snapshot(state);
    const r = addProperty(state, 'System', 'badPart', 'part', 'Real');
    expect(r.committed).toBe(false);
    expect(codes(r)).toContain('INVALID_PROPERTY_TYPE');
    expect(snapshot(state)).toBe(before);
  });

  it('UML 2.5 §11.2/§9.5.3 a Block composing itself with lower bound 1 (infinite containment) is rejected or flagged', () => {
    const state = fixture();
    const r = addProperty(state, 'Pump', 'selfPart', 'part', 'Pump');
    const flagged = !r.committed || r.diagnostics.some(d => /CYCLE|RECURS|SELF/i.test(d.code));
    expect(flagged, `committed=${r.committed} diagnostics=${JSON.stringify(r.diagnostics)}`).toBe(true);
  });

  it('UML 2.5 §7.5.3 part multiplicity edited from the property panel (0..*) is stored on the property', () => {
    const state = fixture();
    ok(state, buildPartUpdateCommand(state.repository, 'pump', { multiplicity: '0..*' }));
    expect(block(state.repository, 'System').properties.find(p => p.id === 'pump')!.multiplicity).toMatchObject({ lower: 0, upper: '*' });
  });

  it('UML 2.5 §7.5.3.2 a part multiplicity with lower > upper (3..1) is rejected', () => {
    const state = fixture();
    const before = snapshot(state);
    const r = run(state, buildPartUpdateCommand(state.repository, 'pump', { multiplicity: { lower: 3, upper: 1, ordered: false, unique: true } }));
    expect(r.committed).toBe(false);
    expect(snapshot(state)).toBe(before);
  });

  it('§8.3.1.2 the part property is the same element shown on the BDD in the owner block\'s parts compartment (Cameo: no association is created)', () => {
    // Corrected in triage: Cameo does not create a composite association when a part is
    // created on an IBD; the BDD shows the same property in the owning block's parts compartment.
    const state = fixture();
    const view = projectLegacyDiagram(state.repository);
    const system = view.blocks.find(b => b.id === 'System');
    const pump = system?.properties.find(p => p.id === 'pump');
    expect(pump).toBeDefined();
    expect(pump).toMatchObject({ type: 'Pump' });
  });

  it('undo after creating a part on the IBD removes the property and its presentation', () => {
    const state = fixture();
    const ibd = createIbd(state, 'System');
    expect(addProperty(state, 'System', 'valve', 'part', 'Other', ibd).committed).toBe(true);
    ok(state, { type: 'undo' });
    expect(block(state.repository, 'System').properties.map(p => p.id)).not.toContain('valve');
  });
});

// ===========================================================================
// 3. Ports
// ===========================================================================

describe('Ports on Blocks and on parts (SysML 1.6 §9.3.2)', () => {
  it.each([
    ['umlPort', 'standard'],
    ['proxyPort', 'proxy'],
    ['fullPort', 'full'],
    ['flowPort', 'flow'],
  ] as const)('§9.3.2 a %s created on a Block is stored with kind %s', (portKind, kind) => {
    const state = fixture();
    const typeId = portKind === 'proxyPort' ? 'IFPower' : portKind === 'fullPort' ? 'Other' : undefined;
    addPort(state, 'Other', `x-${portKind}`, portKind, typeId);
    expect(port(state.repository, 'Other', `x-${portKind}`)).toMatchObject({ kind, portKind });
  });

  it('§9.3.2 a port of a Block appears on every part typed by that Block', () => {
    const state = fixture();
    expect(addProperty(state, 'System', 'pump2', 'part', 'Pump').committed).toBe(true);
    for (const part of ['pump', 'pump2']) {
      const resolved = resolveConnectorEnd(state.repository, 'System', P([part], 'pIn'));
      expect(resolved.resolved?.port?.id, part).toBe('pIn');
    }
  });

  it('§9.3.2 a port of the context Block appears on the frame of its own IBD (boundary port)', () => {
    const state = fixture();
    const resolved = resolveConnectorEnd(state.repository, 'System', P([], 'sIn'));
    expect(resolved.resolved).toMatchObject({ isBoundary: true, port: { id: 'sIn' } });
  });

  it('§9.3.2.12 a proxy port typed by an InterfaceBlock is accepted', () => {
    const state = fixture();
    addPort(state, 'Other', 'okProxy', 'proxyPort', 'IFData');
    expect(port(state.repository, 'Other', 'okProxy')).toMatchObject({ kind: 'proxy', typeId: 'IFData' });
  });

  it('§9.3.2.12 a proxy port typed by a Block is rejected', () => {
    const state = fixture();
    const before = snapshot(state);
    const r = run(state, { type: 'createOwnedFeature', intent: { featureKind: 'port', ownerBlockId: 'Other', portKind: 'proxyPort', typeId: 'Motor', name: 'bad', featureId: 'bad' } });
    expect(r.committed).toBe(false);
    expect(codes(r)).toContain('INVALID_PROXY_PORT_TYPE');
    expect(snapshot(state)).toBe(before);
  });

  it('§9.3.2.12 retyping an existing proxy port to a Block from the property panel is rejected by the gateway', () => {
    const state = fixture();
    const before = snapshot(state);
    const r = run(state, buildPartUpdateCommand(state.repository, 'pIn', { typeId: 'Motor' }));
    expect(r.committed).toBe(false);
    expect(snapshot(state)).toBe(before);
  });

  it('§9.3.2.8 a full port typed by a Block is accepted', () => {
    const state = fixture();
    addPort(state, 'Other', 'fp', 'fullPort', 'Rotor');
    expect(port(state.repository, 'Other', 'fp')).toMatchObject({ kind: 'full', typeId: 'Rotor' });
  });

  it.each(['in', 'out', 'inout'] as const)('§9.3.2.4 flow port direction %s set from the panel is stored', direction => {
    const state = fixture();
    addPort(state, 'Other', 'fl', 'flowPort', 'Real', direction);
    expect(port(state.repository, 'Other', 'fl').direction).toBe(direction);
  });

  it('§9.3.2.12 a conjugated port inverts its effective direction (in → out)', () => {
    const state = fixture();
    ok(state, buildPartUpdateCommand(state.repository, 'pIn2', { isConjugated: true }));
    expect(port(state.repository, 'Pump', 'pIn2').isConjugated).toBe(true);
    expect(resolveConnectorEnd(state.repository, 'System', P(['pump'], 'pIn2')).resolved?.effectiveDirection).toBe('out');
  });

  it('UML 2.5 §9.9.7 a port inherited from a supertype appears on parts typed by the subtype', () => {
    const state = fixture();
    addBlock(state, 'TurboPump');
    addGeneralization(state, 'TurboPump', 'Pump');
    expect(addProperty(state, 'System', 'turbo', 'part', 'TurboPump').committed).toBe(true);
    expect(resolveConnectorEnd(state.repository, 'System', P(['turbo'], 'pIn')).resolved?.port?.id).toBe('pIn');
  });

  it('undo after creating a port removes it from the Block', () => {
    const state = fixture();
    addPort(state, 'Other', 'tmp', 'umlPort');
    ok(state, { type: 'undo' });
    expect(block(state.repository, 'Other').ports.map(p => p.id)).not.toContain('tmp');
  });
});

// ===========================================================================
// 4. Connectors
// ===========================================================================

describe('Connectors: assembly and delegation (UML 2.5 §11.8.1, SysML 1.6 §8.3.2.2, §9)', () => {
  it('§11.8.1 assembly between ports of two parts (out → in) is committed and owned by the context Block', () => {
    const state = fixture();
    const o = connect(state, { contextId: 'System', connectorId: 'c1', source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    const c = state.repository.connectors.c1;
    expect(c).toMatchObject({ kind: 'assembly', ownerId: 'System' });
    expect(connectorEndOf(c, 'source')).toEqual({ path: ['motor'], portId: 'mOut' });
    expect(connectorEndOf(c, 'target')).toEqual({ path: ['pump'], portId: 'pIn' });
  });

  it('§11.8.1 the connector belongs to the context Block IBD only (not to the part types)', () => {
    const state = fixture();
    expect(connect(state, { contextId: 'System', connectorId: 'c1', source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') }).committed).toBe(true);
    expect(deriveIbdView(state.repository, 'System').connectors.map(c => c.id)).toContain('c1');
    expect(deriveIbdView(state.repository, 'Pump').connectors.map(c => c.id)).not.toContain('c1');
  });

  it('undo after creating a connector removes it', () => {
    const state = fixture();
    expect(connect(state, { contextId: 'System', connectorId: 'c1', source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') }).committed).toBe(true);
    ok(state, { type: 'undo' });
    expect(state.repository.connectors.c1).toBeUndefined();
  });

  it('§11.8.1 delegation between a boundary port (in) and a part port (in) is committed as a delegation', () => {
    const state = fixture();
    const o = connect(state, { contextId: 'System', connectorId: 'd1', source: P([], 'sIn'), target: P(['pump'], 'pIn') });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    expect(state.repository.connectors.d1).toMatchObject({ kind: 'delegation', ownerId: 'System' });
  });

  it('§9.3.2 delegation requires the same direction: boundary out → part out is legal', () => {
    const state = fixture();
    const o = connect(state, { contextId: 'System', connectorId: 'd2', source: P([], 'sOut'), target: P(['motor'], 'mOut') });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
  });

  it('§9.3.2 delegation boundary in → part out (opposite directions) is rejected', () => {
    const state = fixture();
    const before = snapshot(state);
    const o = connect(state, { contextId: 'System', source: P([], 'sIn'), target: P(['motor'], 'mOut') });
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('INCOMPATIBLE_PORT_DIRECTION');
    expect(snapshot(state)).toBe(before);
  });

  it('§9.3.2 assembly in → in is rejected', () => {
    const state = fixture();
    const before = snapshot(state);
    const o = connect(state, { contextId: 'System', source: P(['motor'], 'mIn'), target: P(['pump'], 'pIn') });
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('INCOMPATIBLE_PORT_DIRECTION');
    expect(snapshot(state)).toBe(before);
  });

  it('§9.3.2 assembly out → out is rejected', () => {
    const state = fixture();
    const o = connect(state, { contextId: 'System', source: P(['motor'], 'mOut'), target: P(['pump'], 'pOut') });
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('INCOMPATIBLE_PORT_DIRECTION');
  });

  it('§9.3.2 inout joins any direction (inout → in assembly legal)', () => {
    const state = fixture();
    addPort(state, 'Motor', 'mBoth', 'proxyPort', 'IFPower', 'inout');
    const o = connect(state, { contextId: 'System', source: P(['motor'], 'mBoth'), target: P(['pump'], 'pIn') });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
  });

  it('§9.3.2.12 conjugation flips direction: in → conjugated in is a legal assembly', () => {
    const state = fixture();
    ok(state, buildPartUpdateCommand(state.repository, 'mIn', { isConjugated: true }));
    const o = connect(state, { contextId: 'System', source: P(['motor'], 'mIn'), target: P(['pump'], 'pIn') });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
  });

  it('§9.3.2.12 conjugation flips direction on delegation: boundary in → conjugated in (effective out) is rejected', () => {
    const state = fixture();
    ok(state, buildPartUpdateCommand(state.repository, 'pIn2', { isConjugated: true }));
    const o = connect(state, { contextId: 'System', source: P([], 'sIn'), target: P(['pump'], 'pIn2') });
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('INCOMPATIBLE_PORT_DIRECTION');
  });

  it('§9.3.2.12 ports typed by different, incompatible InterfaceBlocks cannot be assembled', () => {
    const state = fixture();
    const o = connect(state, { contextId: 'System', source: P(['motor'], 'mOut'), target: P(['pump'], 'pData') });
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('INCOMPATIBLE_INTERFACE');
  });

  it('§8.3.2.2 a connector between a port and a part property directly is allowed', () => {
    const state = fixture();
    const o = connect(state, { contextId: 'System', connectorId: 'pp', source: P(['motor'], 'mOut'), target: P(['pump']) });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    expect(connectorEndOf(state.repository.connectors.pp, 'target')).toEqual({ path: ['pump'] });
  });

  it('§8.3.2.2 a connector between two part properties (no ports) is allowed', () => {
    const state = fixture();
    const o = connect(state, { contextId: 'System', connectorId: 'pp2', source: P(['motor']), target: P(['pump']) });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    expect(state.repository.connectors.pp2.kind).toBe('assembly');
  });

  it('§8.3.2.2 NestedConnectorEnd: a nested part port (motor/rotor.rShaft) connects to pump.pIn with the property path stored', () => {
    const state = fixture();
    const o = connect(state, { contextId: 'System', connectorId: 'n1', source: P(['motor', 'rotor'], 'rShaft'), target: P(['pump'], 'pIn') });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    expect(connectorEndOf(state.repository.connectors.n1, 'source')).toEqual({ path: ['motor', 'rotor'], portId: 'rShaft' });
  });

  it('§8.3.2.2 NestedConnectorEnd: a boundary port may connect to a port of a nested part (sOut → motor/rotor.rShaft)', () => {
    const state = fixture();
    const o = connect(state, { contextId: 'System', source: P([], 'sOut'), target: P(['motor', 'rotor'], 'rShaft') });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
  });

  it('§11.8.1 a connector end that is not a part of the context Block is rejected (planner)', () => {
    const state = fixture();
    const before = snapshot(state);
    const o = connect(state, { contextId: 'System', source: P(['foreignPump'], 'pOut'), target: P(['pump'], 'pIn') });
    expect(o.committed).toBe(false);
    expect(o.diagnostics.length).toBeGreaterThan(0);
    expect(snapshot(state)).toBe(before);
  });

  it('§11.8.1 a raw connector whose end is not a part of its owning Block is rejected by the gateway', () => {
    const state = fixture();
    const before = snapshot(state);
    const connector: ConnectorUsage = {
      id: 'raw', kind: 'assembly', ownerId: 'System', sourcePortId: 'foreignPump#pOut', targetPortId: 'pump#pIn',
      sourceEnd: P(['foreignPump'], 'pOut'), targetEnd: P(['pump'], 'pIn'),
    };
    const r = run(state, { type: 'createElement', element: connector });
    expect(r.committed).toBe(false);
    expect(snapshot(state)).toBe(before);
  });

  it('§11.8.1 a connector presented on the IBD of another Block is rejected', () => {
    const state = fixture();
    const otherIbd = createIbd(state, 'Other');
    const o = connect(state, { contextId: 'System', diagramId: otherIbd, source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') });
    expect(o.committed).toBe(false);
  });

  it('UML 2.5 §11.8.1 a self-connector (the same port at both ends) is rejected', () => {
    const state = fixture();
    const before = snapshot(state);
    const o = connect(state, { contextId: 'System', source: P(['pump'], 'pIn'), target: P(['pump'], 'pIn') });
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('SELF_CONNECTOR');
    expect(snapshot(state)).toBe(before);
  });

  it('§11.8.1 retargeting an existing connector to a port outside the context is rejected', () => {
    const state = fixture();
    expect(connect(state, { contextId: 'System', connectorId: 'c1', source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') }).committed).toBe(true);
    const before = snapshot(state);
    const r = run(state, { type: 'updateElement', elementId: 'c1', patch: { targetEnd: P(['foreignPump'], 'pIn'), targetPortId: 'foreignPump#pIn' } });
    expect(r.committed).toBe(false);
    expect(snapshot(state)).toBe(before);
  });

  it('UML 2.5 §11.8.1 a connector between two ports on the frame of the same context (pass-through) is legal', () => {
    const state = fixture();
    const o = connect(state, { contextId: 'System', kind: 'assembly', source: P([], 'sIn'), target: P([], 'sOut') });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
  });
});

// ===========================================================================
// 5. Binding connectors
// ===========================================================================

describe('Binding connectors (SysML 1.6 §8.3.2.3)', () => {
  function bindingFixture(): SysmlGatewayState {
    const state = fixture();
    expect(addProperty(state, 'Motor', 'speed', 'value', 'Real').committed).toBe(true);
    expect(addProperty(state, 'Pump', 'flowRate', 'value', 'Real').committed).toBe(true);
    expect(addProperty(state, 'Pump', 'running', 'value', 'Bool').committed).toBe(true);
    expect(addProperty(state, 'System', 'sysSpeed', 'value', 'Real').committed).toBe(true);
    return state;
  }

  /**
   * Binding Connector between the value properties of two parts. (Drawing a binding between the parts themselves,
   * Motor and Pump, is refused: §8.3.2.3 constraint [1] needs ends of the same type or a specialization of it.)
   */
  function bind(state: SysmlGatewayState, id: string, sourceProp: string, targetProp: string): Outcome {
    return connect(state, {
      contextId: 'System', connectorId: id, kind: 'binding',
      source: { path: ['motor'], propertyId: sourceProp }, target: { path: ['pump'], propertyId: targetProp },
    } as any);
  }

  it('§8.3.2.3 a binding between value properties of the same ValueType is committed', () => {
    const state = bindingFixture();
    const o = bind(state, 'b1', 'speed', 'flowRate');
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    expect(state.repository.connectors.b1).toMatchObject({ kind: 'binding', ownerId: 'System', sourceEnd: { path: ['motor'], propertyId: 'speed' }, targetEnd: { path: ['pump'], propertyId: 'flowRate' } });
  });

  it('§8.3.2.3 a binding between value properties of incompatible types (Real ≠ Bool) is rejected', () => {
    const state = bindingFixture();
    const o = bind(state, 'b2', 'speed', 'running');
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('INCOMPATIBLE_BINDING_TYPE');
  });

  it('§8.3.2.3 a binding naming a property that does not exist on the bound part is rejected', () => {
    const state = bindingFixture();
    const o = bind(state, 'b3', 'speed', 'noSuchProperty');
    expect(o.committed).toBe(false);
  });

  it('§8.3.2.3 a binding between a value property of the context and one of a part (sysSpeed = motor.speed) is legal', () => {
    const state = bindingFixture();
    // Corrected in verification: the target end is the value property motor.speed, not the part motor.
    const o = connect(state, { contextId: 'System', kind: 'binding', source: { path: [], propertyId: 'sysSpeed' }, target: { path: ['motor'], propertyId: 'speed' } } as any);
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
  });

  it('§8.3.2.3 a binding between a value property (Real) and a part (Motor) is rejected: the types are not compatible', () => {
    const state = bindingFixture();
    const o = connect(state, { contextId: 'System', kind: 'binding', source: { path: [], propertyId: 'sysSpeed' }, target: P(['motor']) } as any);
    expect(o.committed).toBe(false);
    expect(codes(o)).toContain('INCOMPATIBLE_BINDING_TYPE');
  });
});

// ===========================================================================
// 6. Inheritance in the IBD
// ===========================================================================

describe('Inheritance in the IBD (UML 2.5 §9.9.7, SysML 1.6 §8.3.1.2)', () => {
  function inheritanceFixture(): SysmlGatewayState {
    const state = fixture();
    addBlock(state, 'SubSystem');
    addGeneralization(state, 'SubSystem', 'System');
    return state;
  }

  it('§9.9.7 the IBD of a subtype shows the inherited parts', () => {
    const state = inheritanceFixture();
    const id = createIbd(state, 'SubSystem');
    expect(state.diagramPresentations![id].elementIds).toEqual(expect.arrayContaining(['motor', 'pump']));
  });

  it('§9.9.7 an inherited boundary port appears on the subtype IBD frame', () => {
    const state = inheritanceFixture();
    expect(resolveConnectorEnd(state.repository, 'SubSystem', P([], 'sIn')).resolved).toMatchObject({ isBoundary: true, port: { id: 'sIn' } });
  });

  it('§9.9.7 connecting inherited parts from the subtype IBD is legal and the connector is owned by the subtype', () => {
    const state = inheritanceFixture();
    const o = connect(state, { contextId: 'SubSystem', connectorId: 'ci', source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    expect(state.repository.connectors.ci.ownerId).toBe('SubSystem');
    expect(deriveIbdView(state.repository, 'System').connectors.map(c => c.id)).not.toContain('ci');
  });

  it('§9.9.7 delegation from an inherited boundary port to an inherited part port is legal in the subtype IBD', () => {
    const state = inheritanceFixture();
    const o = connect(state, { contextId: 'SubSystem', source: P([], 'sIn'), target: P(['pump'], 'pIn') });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
  });

  it('§9.9.7 a connector of the supertype is inherited and valid in the subtype context', () => {
    const state = inheritanceFixture();
    expect(connect(state, { contextId: 'System', connectorId: 'cb', source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') }).committed).toBe(true);
    expect(validateConnector(state.repository, 'cb')).toEqual([]);
  });
});

// ===========================================================================
// 7. Item flows
// ===========================================================================

describe('Item flows on connectors (SysML 1.6 §9.3.2.9)', () => {
  function withConnector(): SysmlGatewayState {
    const state = fixture();
    expect(connect(state, { contextId: 'System', connectorId: 'c1', source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') }).committed).toBe(true);
    return state;
  }

  it('§9.3.2.9 an item flow conveying a ValueType on an out → in assembly is committed', () => {
    const state = withConnector();
    const r = run(state, { type: 'updateElement', elementId: 'c1', patch: { itemFlowId: 'Real' } });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect(state.repository.connectors.c1.itemFlowId).toBe('Real');
  });

  it('§9.3.2.9 an item flow conveying the InterfaceBlock that types the ports is committed', () => {
    const state = withConnector();
    expect(run(state, { type: 'updateElement', elementId: 'c1', patch: { itemFlowId: 'IFPower' } }).committed).toBe(true);
  });

  it('§9.3.2.9 an item flow conveying an InterfaceBlock is checked against flow properties like any classifier: ports whose InterfaceBlocks have none give a warning, not INCOMPATIBLE_INTERFACE', () => {
    // Superseded 2026-12-11 (W6h, remaining.review.test.ts): an InterfaceBlock is a Block and may type a flow property.
    const state = withConnector();
    const r = run(state, { type: 'updateElement', elementId: 'c1', patch: { itemFlowId: 'IFData' } });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    const found = validateItemFlow(state.repository, 'c1');
    expect(found.map(d => d.code)).not.toContain('INCOMPATIBLE_INTERFACE');
    expect(found.find(d => d.code === 'ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY')?.severity).toBe('warning');
  });

  it('§9.3.2.9 an item flow conveying an element that does not exist is rejected', () => {
    const state = withConnector();
    const r = run(state, { type: 'updateElement', elementId: 'c1', patch: { itemFlowId: 'ghost' } });
    expect(r.committed).toBe(false);
  });

  it('§9.3.2.9 an item flow may convey a Block (conveyed classifier is any Classifier)', () => {
    const state = withConnector();
    const r = run(state, { type: 'updateElement', elementId: 'c1', patch: { itemFlowId: 'Rotor' } });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
  });

  it('§9.3.2.9 an item flow may convey a Signal', () => {
    const state = withConnector();
    ok(state, { type: 'createElement', element: { id: 'Start', kind: 'signal', name: 'Start', namespace: [], ownerId: 'model' } });
    const r = run(state, { type: 'updateElement', elementId: 'c1', patch: { itemFlowId: 'Start' } });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
  });

  it('§9.3.2.9 an item flow drawn with the connector on a same-direction delegation is committed', () => {
    const state = fixture();
    const o = connect(state, { contextId: 'System', source: P([], 'sIn'), target: P(['pump'], 'pIn'), itemFlowId: 'Real' });
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
  });

  it('§9.3.2.9 an item flow conveying a ValueType between ports typed by an InterfaceBlock with no flow property of it is flagged', () => {
    // IFData has no flow property; nothing can flow on it. SysML 1.6 §9.3.2.9 [constraint]: the conveyed
    // classifier must be compatible with the flow properties of the connected ports.
    const state = fixture();
    addPort(state, 'Motor', 'mData', 'proxyPort', 'IFData', 'out');
    expect(connect(state, { contextId: 'System', connectorId: 'cd', source: P(['motor'], 'mData'), target: P(['pump'], 'pData') }).committed).toBe(true);
    const r = run(state, { type: 'updateElement', elementId: 'cd', patch: { itemFlowId: 'Bool' } });
    const flagged = !r.committed || r.diagnostics.some(d => /ITEM_FLOW|INCOMPATIBLE/.test(d.code));
    expect(flagged).toBe(true);
  });
});

// ===========================================================================
// 8. Deletion impact
// ===========================================================================

describe('Deleting parts and ports removes the attached connectors (UML 2.5 §11.8.1 ends must exist)', () => {
  it('deleting a part property removes connectors attached to it (incl. nested ends through it); undo restores both', () => {
    const state = fixture();
    expect(connect(state, { contextId: 'System', connectorId: 'c1', source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') }).committed).toBe(true);
    expect(connect(state, { contextId: 'System', connectorId: 'n1', source: P(['motor', 'rotor'], 'rShaft'), target: P(['pump'], 'pIn2') }).committed).toBe(true);
    const first = run(state, { type: 'deleteElements', elementIds: ['motor'] });
    if (!first.committed) expect(first.impact?.deletedElementIds).toEqual(expect.arrayContaining(['motor', 'c1', 'n1']));
    deleteConfirmed(state, ['motor']);
    expect(block(state.repository, 'System').properties.map(p => p.id)).not.toContain('motor');
    expect(state.repository.connectors.c1).toBeUndefined();
    expect(state.repository.connectors.n1).toBeUndefined();
    ok(state, { type: 'undo' });
    expect(block(state.repository, 'System').properties.map(p => p.id)).toContain('motor');
    expect(state.repository.connectors.c1).toBeDefined();
    expect(state.repository.connectors.n1).toBeDefined();
  });

  it('deleting a port removes connectors to it on every part typed by its Block', () => {
    const state = fixture();
    expect(addProperty(state, 'System', 'pump2', 'part', 'Pump').committed).toBe(true);
    expect(connect(state, { contextId: 'System', connectorId: 'c1', source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') }).committed).toBe(true);
    expect(connect(state, { contextId: 'System', connectorId: 'd1', source: P([], 'sIn'), target: P(['pump2'], 'pIn') }).committed).toBe(true);
    deleteConfirmed(state, ['pIn']);
    expect(block(state.repository, 'Pump').ports.map(p => p.id)).not.toContain('pIn');
    expect(state.repository.connectors.c1).toBeUndefined();
    expect(state.repository.connectors.d1).toBeUndefined();
  });

  it('deleting a boundary port removes the delegation connectors to it', () => {
    const state = fixture();
    expect(connect(state, { contextId: 'System', connectorId: 'd1', source: P([], 'sIn'), target: P(['pump'], 'pIn') }).committed).toBe(true);
    deleteConfirmed(state, ['sIn']);
    expect(state.repository.connectors.d1).toBeUndefined();
  });

  it('deleting an inherited port removes the subtype connectors that use it', () => {
    const state = fixture();
    addBlock(state, 'SubSystem');
    addGeneralization(state, 'SubSystem', 'System');
    expect(connect(state, { contextId: 'SubSystem', connectorId: 'ci', source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') }).committed).toBe(true);
    deleteConfirmed(state, ['mOut']);
    expect(state.repository.connectors.ci).toBeUndefined();
  });

  it('after deleting a part the repository validates with no dangling connector ends', () => {
    const state = fixture();
    expect(connect(state, { contextId: 'System', connectorId: 'c1', source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') }).committed).toBe(true);
    deleteConfirmed(state, ['pump']);
    expect(deriveIbdView(state.repository, 'System').diagnostics).toEqual([]);
  });
});

// ===========================================================================
// 9. Drill-down
// ===========================================================================

describe('Drill-down from IBD symbols (Cameo practice, SysML 1.6 §8.3.1.2)', () => {
  it('double-click on a part opens the IBD of its type', () => {
    const state = fixture();
    const pumpIbd = createIbd(state, 'Pump');
    expect(resolveSymbolDrillDown(state.repository, { diagramKind: 'ibd', symbolId: 'pump', contextElementId: 'System' }))
      .toEqual({ kind: 'open', diagramId: pumpIbd });
  });

  it('double-click on a part whose type has no IBD opens its Specification (Cameo; no IBD is created)', () => {
    const state = fixture();
    expect(resolveSymbolDrillDown(state.repository, { diagramKind: 'ibd', symbolId: 'pump', contextElementId: 'System' }))
      .toEqual({ kind: 'openSpecification', elementId: 'pump' });
  });

  it('double-click on a nested part (motor/rotor) resolves the type of the last property; with no IBD it opens the part Specification', () => {
    const state = fixture();
    expect(resolveSymbolDrillDown(state.repository, { diagramKind: 'ibd', symbolId: 'motor/rotor', contextElementId: 'System' }))
      .toEqual({ kind: 'openSpecification', elementId: 'motor/rotor' });
  });

  it('a type with two IBDs asks which to open', () => {
    const state = fixture();
    createIbd(state, 'Pump');
    createIbd(state, 'Pump');
    const decision = resolveSymbolDrillDown(state.repository, { diagramKind: 'ibd', symbolId: 'pump', contextElementId: 'System' });
    expect(decision.kind).toBe('choose');
  });

  it('the frame and connectors have no next layer', () => {
    const state = fixture();
    expect(connect(state, { contextId: 'System', connectorId: 'c1', source: P(['motor'], 'mOut'), target: P(['pump'], 'pIn') }).committed).toBe(true);
    expect(resolveSymbolDrillDown(state.repository, { diagramKind: 'ibd', symbolId: 'System', contextElementId: 'System' }).kind).toBe('none');
    expect(resolveSymbolDrillDown(state.repository, { diagramKind: 'ibd', symbolId: 'c1', contextElementId: 'System' }).kind).toBe('none');
  });

  it('a symbol that is not a part of the context has no next layer', () => {
    const state = fixture();
    expect(resolveSymbolDrillDown(state.repository, { diagramKind: 'ibd', symbolId: 'foreignPump', contextElementId: 'System' }).kind).toBe('none');
  });
});
