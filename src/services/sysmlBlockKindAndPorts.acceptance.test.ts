/**
 * Acceptance (Opus, 2026-12-16) — WP-A: Block <-> InterfaceBlock conversion and port rules.
 * SysML 1.6 §9.3.2.10 InterfaceBlock (ports of an InterfaceBlock are proxy ports; no composite parts),
 * §9.3.2.12 ProxyPort (typed by an InterfaceBlock), §9.3.2.8 FullPort (not typed by an InterfaceBlock).
 * Cameo practice: "Refactor > Convert To" keeps the element id, its features and every reference.
 */
import { describe, expect, it } from 'vitest';
import { createEmptyRepository, type BlockDefinition, type SysmlRepository } from '../engine/sysml/model';
import { createSysmlGatewayState, executeSysmlCommand, projectLegacyDiagram, type SysmlEditorCommand, type SysmlGatewayState } from './sysmlCommandGateway';
import { validateSysmlRepository } from '../engine/sysml/validation';
import { buildUnifiedModelProjection } from '../features/modelExplorer/unifiedModelExplorerProjection';

const one = { lower: 1, upper: 1 as const, ordered: false, unique: true };
const block = (id: string, extra: Partial<BlockDefinition> = {}): BlockDefinition => ({
  id, name: id, namespace: [], ownerId: 'model', kind: 'block', isAbstract: false, isLeaf: false,
  supertypeIds: [], properties: [], ports: [], operations: [], constraints: [], ...extra,
});

function fixture(): SysmlRepository {
  const repo = createEmptyRepository();
  repo.definitions.Vehicle = block('Vehicle');
  repo.definitions.Engine = block('Engine');
  repo.definitions.CanIf = { id: 'CanIf', name: 'CanIf', namespace: [], ownerId: 'model', kind: 'interface', features: [], properties: [] };
  repo.definitions.Volt = { id: 'Volt', name: 'Volt', namespace: [], ownerId: 'model', kind: 'valueType' };
  repo.definitions.Signals = block('Signals', { operations: ['send()'], properties: [
    { id: 'p-flow', name: 'data', kind: 'flow', typeId: 'Volt', direction: 'out', multiplicity: one },
  ] });
  return repo;
}

interface Ctx { state: SysmlGatewayState }
function run(ctx: Ctx, command: SysmlEditorCommand) {
  const result = executeSysmlCommand(ctx.state, command);
  if (result.committed) ctx.state = { ...ctx.state, ...result } as SysmlGatewayState;
  return result;
}
const codes = (result: { diagnostics: Array<{ code: string }> }) => result.diagnostics.map(d => d.code);
const ctxOf = (repo = fixture()): Ctx => ({ state: createSysmlGatewayState(repo) });

describe('WP-A1 convert Block <-> InterfaceBlock (Cameo "Convert To")', () => {
  it('converts a Block to an InterfaceBlock keeping id, name, owner, flow properties and operations, in one undo step', () => {
    const ctx = ctxOf();
    const result = run(ctx, { type: 'convertDefinitionKind', elementId: 'Signals', targetKind: 'interface' } as SysmlEditorCommand);
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
    const def = ctx.state.repository.definitions.Signals as any;
    expect(def.kind).toBe('interface');
    expect(def.name).toBe('Signals');
    expect(def.ownerId).toBe('model');
    expect(def.properties.map((p: any) => p.id)).toEqual(['p-flow']);
    expect(def.operations).toEqual(['send()']);
    const undone = run(ctx, { type: 'undo' });
    expect(undone.committed).toBe(true);
    expect(ctx.state.repository.definitions.Signals.kind).toBe('block');
  });

  it('converts an InterfaceBlock back to a Block', () => {
    const ctx = ctxOf();
    const result = run(ctx, { type: 'convertDefinitionKind', elementId: 'CanIf', targetKind: 'block' } as SysmlEditorCommand);
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
    const def = ctx.state.repository.definitions.CanIf as BlockDefinition;
    expect(def.kind).toBe('block');
    expect(Array.isArray(def.ports)).toBe(true);
    expect(Array.isArray(def.properties)).toBe(true);
  });

  it('refuses Block -> InterfaceBlock while the Block owns a part property, naming the part', () => {
    const repo = fixture();
    (repo.definitions.Vehicle as BlockDefinition).properties.push({ id: 'p-eng', name: 'engine', kind: 'part', typeId: 'Engine', multiplicity: one });
    const ctx = ctxOf(repo);
    const result = run(ctx, { type: 'convertDefinitionKind', elementId: 'Vehicle', targetKind: 'interface' } as SysmlEditorCommand);
    expect(result.committed).toBe(false);
    expect(codes(result)).toContain('INVALID_KIND_CONVERSION');
    expect(result.diagnostics[0].message).toMatch(/engine/);
    expect(ctx.state.repository.definitions.Vehicle.kind).toBe('block');
  });

  it('refuses Block -> InterfaceBlock while the Block owns a non-proxy port', () => {
    const repo = fixture();
    (repo.definitions.Vehicle as BlockDefinition).ports.push({ id: 'fp', name: 'fp', kind: 'full', portKind: 'fullPort', typeId: 'Engine', direction: 'inout', isConjugated: false, multiplicity: one });
    const result = run(ctxOf(repo), { type: 'convertDefinitionKind', elementId: 'Vehicle', targetKind: 'interface' } as SysmlEditorCommand);
    expect(result.committed).toBe(false);
    expect(codes(result)).toContain('INVALID_KIND_CONVERSION');
  });

  it('refuses Block -> InterfaceBlock while a FullPort is typed by the Block', () => {
    const repo = fixture();
    (repo.definitions.Vehicle as BlockDefinition).ports.push({ id: 'fp', name: 'fp', kind: 'full', portKind: 'fullPort', typeId: 'Engine', direction: 'inout', isConjugated: false, multiplicity: one });
    const result = run(ctxOf(repo), { type: 'convertDefinitionKind', elementId: 'Engine', targetKind: 'interface' } as SysmlEditorCommand);
    expect(result.committed).toBe(false);
    expect(result.diagnostics[0].message).toMatch(/fp/);
  });

  it('refuses InterfaceBlock -> Block while a ProxyPort is typed by it', () => {
    const repo = fixture();
    (repo.definitions.Vehicle as BlockDefinition).ports.push({ id: 'pp', name: 'can', kind: 'proxy', portKind: 'proxyPort', appliedStereotypeIds: ['ProxyPort'], typeId: 'CanIf', direction: 'inout', isConjugated: false, multiplicity: one });
    const result = run(ctxOf(repo), { type: 'convertDefinitionKind', elementId: 'CanIf', targetKind: 'block' } as SysmlEditorCommand);
    expect(result.committed).toBe(false);
    expect(codes(result)).toContain('INVALID_KIND_CONVERSION');
    expect(result.diagnostics[0].message).toMatch(/can/);
  });

  it('refuses kinds other than block <-> interface', () => {
    const result = run(ctxOf(), { type: 'convertDefinitionKind', elementId: 'Volt', targetKind: 'block' } as SysmlEditorCommand);
    expect(result.committed).toBe(false);
    expect(codes(result)).toContain('INVALID_KIND_CONVERSION');
  });

  it('the converted element shows as an InterfaceBlock in the model tree and as «interfaceBlock» on the BDD', () => {
    const ctx = ctxOf();
    run(ctx, { type: 'convertDefinitionKind', elementId: 'Signals', targetKind: 'interface' } as SysmlEditorCommand);
    const { nodes } = buildUnifiedModelProjection({
      sysml: ctx.state.repository,
      stateMachine: { states: [], layers: [], transitions: [], junctions: [], diagrams: [], revision: 1 },
      externalModels: [],
      revision: 2,
    } as any);
    const node = nodes['sysml:element:Signals'] as any;
    expect(node, 'tree node for Signals').toBeTruthy();
    expect(String(node.kind)).toMatch(/interface/i);
    const shape = projectLegacyDiagram(ctx.state.repository).blocks.find(b => b.id === 'Signals');
    expect(shape?.stereotype).toMatch(/^interface/);
  });
});

describe('WP-A2 port ownership and typing', () => {
  it('an InterfaceBlock may own a ProxyPort typed by an InterfaceBlock', () => {
    const repo = fixture();
    repo.definitions.Nested = { id: 'Nested', name: 'Nested', namespace: [], ownerId: 'model', kind: 'interface', features: [] };
    const ctx = ctxOf(repo);
    const result = run(ctx, { type: 'createOwnedPort', ownerBlockId: 'CanIf', portKind: 'proxyPort', typeId: 'Nested', name: 'sub' });
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
    expect((ctx.state.repository.definitions.CanIf as any).ports.map((p: any) => p.name)).toEqual(['sub']);
  });

  it.each(['umlPort', 'fullPort', 'flowPort'])('an InterfaceBlock refuses a %s with PORT_KIND_NOT_ALLOWED_ON_INTERFACE_BLOCK', portKind => {
    const result = run(ctxOf(), { type: 'createOwnedPort', ownerBlockId: 'CanIf', portKind, typeId: portKind === 'fullPort' ? 'Engine' : undefined, name: 'x' });
    expect(result.committed).toBe(false);
    expect(codes(result)).toContain('PORT_KIND_NOT_ALLOWED_ON_INTERFACE_BLOCK');
    expect(result.diagnostics[0].message).toMatch(/proxy/i);
  });

  // An untyped ProxyPort is created at once and warned about (Cameo): see sysmlCameoRound2.acceptance.test.ts WP-G.

  it('a ProxyPort typed by a plain Block is refused (INVALID_PROXY_PORT_TYPE)', () => {
    const result = run(ctxOf(), { type: 'createOwnedPort', ownerBlockId: 'Vehicle', portKind: 'proxyPort', typeId: 'Engine', name: 'p' });
    expect(result.committed).toBe(false);
    expect(codes(result)).toContain('INVALID_PROXY_PORT_TYPE');
  });

  it('a stray legacy `stereotype: "interfaceBlock"` field on a Block does not make it an InterfaceBlock', () => {
    const repo = fixture();
    (repo.definitions.Engine as any).stereotype = 'interfaceBlock';
    const result = run(ctxOf(repo), { type: 'createOwnedPort', ownerBlockId: 'Vehicle', portKind: 'proxyPort', typeId: 'Engine', name: 'p' });
    expect(result.committed).toBe(false);
    expect(codes(result)).toContain('INVALID_PROXY_PORT_TYPE');
  });

  it('a FullPort typed by an InterfaceBlock is refused at creation and at retyping', () => {
    const create = run(ctxOf(), { type: 'createOwnedPort', ownerBlockId: 'Vehicle', portKind: 'fullPort', typeId: 'CanIf', name: 'f' });
    expect(create.committed).toBe(false);
    expect(codes(create)).toContain('INVALID_FULL_PORT_TYPE');

    const ctx = ctxOf();
    expect(run(ctx, { type: 'createOwnedPort', ownerBlockId: 'Vehicle', portKind: 'fullPort', typeId: 'Engine', name: 'f' }).committed).toBe(true);
    const port = (ctx.state.repository.definitions.Vehicle as BlockDefinition).ports[0];
    const retype = run(ctx, { type: 'updateElement', elementId: port.id, patch: { typeId: 'CanIf' } });
    expect(retype.committed).toBe(false);
    expect(codes(retype)).toContain('INVALID_FULL_PORT_TYPE');
  });

  it('changing a typed standard port to proxy when its type is a Block is refused', () => {
    const ctx = ctxOf();
    expect(run(ctx, { type: 'createOwnedPort', ownerBlockId: 'Vehicle', portKind: 'umlPort', typeId: 'Engine', name: 's' }).committed).toBe(true);
    const port = (ctx.state.repository.definitions.Vehicle as BlockDefinition).ports[0];
    const result = run(ctx, { type: 'updateElement', elementId: port.id, patch: { kind: 'proxy', portKind: 'proxyPort' } });
    expect(result.committed).toBe(false);
    expect(codes(result)).toContain('INVALID_PROXY_PORT_TYPE');
  });

  it.each(['Volt', 'model'])('a port on a non-Block owner (%s) is refused with PORT_OWNER_NOT_ALLOWED, not ELEMENT_NOT_FOUND', owner => {
    const result = run(ctxOf(), { type: 'createOwnedPort', ownerBlockId: owner, portKind: 'umlPort', name: 'x' });
    expect(result.committed).toBe(false);
    expect(codes(result)).toContain('PORT_OWNER_NOT_ALLOWED');
    expect(codes(result)).not.toContain('ELEMENT_NOT_FOUND');
  });

  it('validation flags a FullPort typed by an InterfaceBlock and a non-proxy port owned by an InterfaceBlock in loaded data', () => {
    const repo = fixture();
    (repo.definitions.Vehicle as BlockDefinition).ports.push({ id: 'fp', name: 'fp', kind: 'full', portKind: 'fullPort', typeId: 'CanIf', direction: 'inout', isConjugated: false, multiplicity: one });
    (repo.definitions.CanIf as any).ports = [{ id: 'sp', name: 'sp', kind: 'standard', portKind: 'umlPort', typeId: '', direction: 'inout', isConjugated: false, multiplicity: one }];
    const found = validateSysmlRepository(repo).diagnostics.map(d => d.code);
    expect(found).toContain('INVALID_FULL_PORT_TYPE');
    expect(found).toContain('PORT_KIND_NOT_ALLOWED_ON_INTERFACE_BLOCK');
  });
});
