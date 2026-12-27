/**
 * Inherited flow properties of InterfaceBlocks / Blocks (SysML 1.6 §9.3.2.7 FlowProperty, UML 2.5.1 §9.9.7
 * Generalization, §9.2.3.3 hiding). An InterfaceBlock that specializes another inherits its flow properties for port
 * direction, assembly flow compatibility, item-flow matching and the BDD flow properties compartment, where inherited
 * rows are prefixed '^' (Cameo notation).
 */
import { describe, expect, it } from 'vitest';
import type { PortDefinition } from './model';
import {
  createSysmlGatewayState,
  executeSysmlCommand,
  projectLegacyDiagram,
  type SysmlCommandResult,
  type SysmlGatewayState,
} from '../../services/sysmlCommandGateway';
import { buildCreateIbdConnectorCommand, type IbdEndpointSpec } from '../../services/sysmlIbdConnectorCommands';
import { buildPartUpdateCommand } from '../../services/sysmlPropertyCommands';
import { flowPropertyCompartmentLines } from '../../components/sysml/blockLayout';
import * as connectorEnds from './connectorEnds';
import * as ibd from './ibd';
import * as F from '../../features/modelExplorer/adapters/modelExplorerFactories';

type Dir = 'in' | 'out' | 'inout';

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

const addBlock = (s: SysmlGatewayState, id: string) => { ok(s, { type: 'createElement', element: F.createBlock({ id, name: id, ownerId: 'model' }) }); };
const addInterface = (s: SysmlGatewayState, id: string) => { ok(s, { type: 'createElement', element: F.createInterface({ id, name: id, ownerId: 'model' }) }); };
const addValueType = (s: SysmlGatewayState, id: string) => { ok(s, { type: 'createElement', element: F.createValueType({ id, name: id, ownerId: 'model' }) }); };
const specialize = (s: SysmlGatewayState, sub: string, base: string) => {
  ok(s, { type: 'createElement', element: { id: `gen-${sub}-${base}`, kind: 'generalization', sourceId: sub, targetId: base } });
};
const addFlow = (s: SysmlGatewayState, owner: string, id: string, name: string, typeId: string, direction: Dir) => {
  ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: owner, propertyKind: 'flow', typeId, name, featureId: id, direction } });
};
function addPort(s: SysmlGatewayState, owner: string, id: string, typeId: string, isConjugated?: boolean): void {
  ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'port', ownerBlockId: owner, portKind: 'proxyPort', typeId, name: id, featureId: id } });
  if (isConjugated) ok(s, buildPartUpdateCommand(s.repository, id, { isConjugated }));
}
const P = (path: string[], portId: string): IbdEndpointSpec => ({ path, portId });
function connect(s: SysmlGatewayState, id: string, source: IbdEndpointSpec, target: IbdEndpointSpec, itemFlowId?: string) {
  const plan = buildCreateIbdConnectorCommand(s.repository, { contextId: 'Car', connectorId: id, kind: 'assembly', source, target, ...(itemFlowId ? { itemFlowId } : {}) });
  if (!plan.ok || !plan.command) return { committed: false, diagnostics: plan.diagnostics };
  const r = run(s, plan.command);
  return { committed: r.committed, diagnostics: r.diagnostics };
}
const portOf = (s: SysmlGatewayState, owner: string, portId: string): PortDefinition =>
  (s.repository.definitions[owner] as unknown as { ports: PortDefinition[] }).ports.find(p => p.id === portId)!;
const direction = (s: SysmlGatewayState, owner: string, portId: string): string =>
  connectorEnds.effectivePortDirection(portOf(s, owner, portId), s.repository);

// IFBase { out tq : Torque } <- IFChild (owns nothing) <- IFGrand (owns nothing)
// IFOverride <- IFBase, owning `in tq : Torque` (same name hides the parent's)
// IFTorqueIn { in tq : Torque }
// Car { engine: Engine, gearbox: Gearbox }; Engine.eOut : IFChild ; gOut : IFGrand ; oOut : IFOverride
// Gearbox.gIn : ~IFBase ; gIn2 : IFTorqueIn ; gChildIn : ~IFChild
function fixture(): SysmlGatewayState {
  const s = createSysmlGatewayState();
  for (const v of ['Torque', 'Speed']) addValueType(s, v);
  for (const b of ['Car', 'Engine', 'Gearbox']) addBlock(s, b);
  for (const i of ['IFBase', 'IFChild', 'IFGrand', 'IFOverride', 'IFTorqueIn']) addInterface(s, i);
  specialize(s, 'IFChild', 'IFBase');
  specialize(s, 'IFGrand', 'IFChild');
  specialize(s, 'IFOverride', 'IFBase');
  addFlow(s, 'IFBase', 'baseTq', 'tq', 'Torque', 'out');
  addFlow(s, 'IFOverride', 'ovTq', 'tq', 'Torque', 'in');
  addFlow(s, 'IFTorqueIn', 'tqIn', 'tq', 'Torque', 'in');
  addPort(s, 'Engine', 'eOut', 'IFChild');
  addPort(s, 'Engine', 'gOut', 'IFGrand');
  addPort(s, 'Engine', 'oOut', 'IFOverride');
  addPort(s, 'Gearbox', 'gIn', 'IFBase', true);
  addPort(s, 'Gearbox', 'gIn2', 'IFTorqueIn');
  addPort(s, 'Gearbox', 'gChildIn', 'IFChild', true);
  ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'Car', propertyKind: 'part', typeId: 'Engine', name: 'engine', featureId: 'engine' } });
  ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'Car', propertyKind: 'part', typeId: 'Gearbox', name: 'gearbox', featureId: 'gearbox' } });
  return s;
}

describe('inherited flow properties of InterfaceBlocks (SysML 1.6 §9.3.2.7, UML §9.9.7)', () => {
  it('a port typed by IFChild (owns nothing) has the direction of the inherited out flow property; conjugated it is in', () => {
    const s = fixture();
    expect(direction(s, 'Engine', 'eOut')).toBe('out');
    expect(direction(s, 'Gearbox', 'gChildIn')).toBe('in');
  });

  it('multi-level inheritance: IFGrand inherits through IFChild from IFBase', () => {
    expect(direction(fixture(), 'Engine', 'gOut')).toBe('out');
  });

  it('a same-named flow property in the child hides the parent\'s (UML §9.2.3.3): IFOverride is in', () => {
    const s = fixture();
    expect(direction(s, 'Engine', 'oOut')).toBe('in');
    expect(connectorEnds.portFlowProperties(s.repository, portOf(s, 'Engine', 'oOut')).map(f => f.id)).toEqual(['ovTq']);
  });

  it('an assembly between a port typed by IFChild and a conjugated port typed by IFBase is legal', () => {
    const s = fixture();
    const o = connect(s, 'c1', P(['engine'], 'eOut'), P(['gearbox'], 'gIn'));
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
    expect(ibd.validateConnector(s.repository, 'c1')).toEqual([]);
  });

  it('an item flow conveying Torque is accepted; Speed is rejected with ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY', () => {
    const s = fixture();
    expect(connect(s, 'c1', P(['engine'], 'eOut'), P(['gearbox'], 'gIn')).committed).toBe(true);
    const good = run(s, { type: 'updateElement', elementId: 'c1', patch: { itemFlowId: 'Torque' } });
    expect(good.committed, JSON.stringify(good.diagnostics)).toBe(true);
    const bad = run(s, { type: 'updateElement', elementId: 'c1', patch: { itemFlowId: 'Speed' } });
    expect(bad.committed).toBe(false);
    expect(bad.diagnostics.find(d => d.code === 'ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY')?.severity).toBe('error');
    expect(codes(bad)).toContain('ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY');
  });

  it('flow compatibility sees inherited properties: IFChild (out tq) to IFTorqueIn (in tq) is legal', () => {
    const s = fixture();
    const o = connect(s, 'c2', P(['engine'], 'eOut'), P(['gearbox'], 'gIn2'));
    expect(o.committed, JSON.stringify(o.diagnostics)).toBe(true);
  });

  it('inherited flow properties are listed on the BDD symbol prefixed ^, own ones are not', () => {
    const s = fixture();
    const view = projectLegacyDiagram(s.repository);
    expect(flowPropertyCompartmentLines(view.blocks.find(b => b.id === 'IFBase')!)).toEqual(['out tq : Torque']);
    expect(flowPropertyCompartmentLines(view.blocks.find(b => b.id === 'IFChild')!)).toEqual(['^out tq : Torque']);
    expect(flowPropertyCompartmentLines(view.blocks.find(b => b.id === 'IFGrand')!)).toEqual(['^out tq : Torque']);
    expect(flowPropertyCompartmentLines(view.blocks.find(b => b.id === 'IFOverride')!)).toEqual(['in tq : Torque']);
  });

  it('Block flow properties inherited from a Block supertype go through the same helper and the BDD', () => {
    const s = fixture();
    addBlock(s, 'BaseBlk');
    addBlock(s, 'SubBlk');
    specialize(s, 'SubBlk', 'BaseBlk');
    addFlow(s, 'BaseBlk', 'bf', 'rx', 'Torque', 'in');
    const view = projectLegacyDiagram(s.repository);
    expect(flowPropertyCompartmentLines(view.blocks.find(b => b.id === 'SubBlk')!)).toEqual(['^in rx : Torque']);
    expect(connectorEnds.allFlowPropertiesOf(s.repository, 'SubBlk').map(f => f.id)).toEqual(['bf']);
  });

  it('a generalization cycle between InterfaceBlocks does not hang the helper', () => {
    const s = fixture();
    const r = run(s, { type: 'createElement', element: { id: 'gen-cyc', kind: 'generalization', sourceId: 'IFBase', targetId: 'IFGrand' } });
    expect(connectorEnds.allFlowPropertiesOf(s.repository, 'IFBase').length).toBeGreaterThan(0);
    expect(typeof r.committed).toBe('boolean');
  });
});
