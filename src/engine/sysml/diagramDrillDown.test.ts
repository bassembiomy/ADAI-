import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createSysmlGatewayState,
  executeSysmlCommand,
  loadCanonicalSysmlProject,
} from '../../services/sysmlCommandGateway';
import { projectStateEndpoints } from './workers/projectIoPayload';
import { blockIbdDiagramIds, planBlockIbd, resolveSymbolDrillDown } from './diagramDrillDown';
import { findBlockProperty } from './connectorEnds';
import type { SysmlRepository } from './model';

/**
 * Acceptance (Opus, 2026-12-10) for WP1 of docs/superpowers/plans/2026-12-10-diagram-drilldown-cameo.md:
 * a double-click on a diagram symbol opens the symbol's next layer, as in Cameo.
 *
 *  - A Block (on a BDD, Requirements, Package diagram, or as the type of an IBD part) opens its IBD: the
 *    diagram an explicit diagram reference names, else the IBD whose context is the Block; several → the
 *    user chooses; none → a new IBD owned by the Block (Cameo containment) is created and opened.
 *  - An IBD part (or nested part, id = property path `a/b`) opens the IBD of the Block that types it.
 *  - A Package / Requirement opens the diagram it owns (several → choose; none → nothing).
 *  - The IBD frame (context Block), ports, and a part typed by the context Block itself do nothing.
 *
 * planBlockIbd builds the creation as ONE gateway `batch` (createDiagram + addToDiagram), so it is one undo
 * step, and shows what Cameo's "Display parts/ports" shows on a new IBD: the frame, every part and reference
 * property of the Block, and every connector the Block owns — laid out inside the frame without overlap.
 */
const ROOT = resolve(__dirname, '../../..');

function loadProject(file: string) {
  const project = JSON.parse(readFileSync(resolve(ROOT, file), 'utf8'));
  return loadCanonicalSysmlProject(project, { externalEndpoints: projectStateEndpoints(project.states ?? []) });
}

const mrPld = loadProject('MR_PLD_A5414465340.adia');
const repo = mrPld.repository;

interface Bounds { x: number; y: number; width: number; height: number }
const boundsOf = (state: ReturnType<typeof createSysmlGatewayState>, diagramId: string, id: string): Bounds =>
  (state.diagramPresentations?.[diagramId]?.presentations?.[id]?.bounds ?? {}) as Bounds;
const inside = (inner: Bounds, outer: Bounds) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
const overlap = (a: Bounds, b: Bounds) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

type GatewayState = ReturnType<typeof createSysmlGatewayState>;
/** The gateway returns the next state; merge it, as the editor does (see gatewayStoreConsistency.test.ts). */
function run(state: GatewayState, command: unknown) {
  const result = executeSysmlCommand(state, command as never);
  if (result.committed) Object.assign(state, result);
  return result;
}

function freshState(source = mrPld) {
  return createSysmlGatewayState(
    structuredClone(source.repository),
    structuredClone(source.coordinates),
    structuredClone(source.diagramPresentations) as never,
  );
}

function withoutDiagram(diagramId: string) {
  const r = structuredClone(repo) as SysmlRepository;
  delete r.diagrams[diagramId];
  const presentations = structuredClone(mrPld.diagramPresentations) as Record<string, unknown>;
  delete presentations[diagramId];
  return createSysmlGatewayState(r, structuredClone(mrPld.coordinates), presentations as never);
}

describe('resolveSymbolDrillDown — Blocks open their IBD', () => {
  it('a Block with one IBD opens it from a BDD', () => {
    expect(resolveSymbolDrillDown(repo, { diagramKind: 'bdd', symbolId: 'blk_OM501LA_EngineSystem' }))
      .toEqual({ kind: 'open', diagramId: 'ibd_engine_system' });
  });

  it('the same Block opens the same IBD from a Requirements diagram and a Package diagram', () => {
    for (const diagramKind of ['requirements', 'package']) {
      expect(resolveSymbolDrillDown(repo, { diagramKind, symbolId: 'blk_ComputeCore' })).toEqual({ kind: 'open', diagramId: 'ibd_compute_core' });
    }
  });

  it('a Block with parts but no IBD opens its Specification (Cameo; no IBD is created on double-click)', () => {
    expect(resolveSymbolDrillDown(repo, { diagramKind: 'bdd', symbolId: 'blk_EngineConfiguration' }))
      .toEqual({ kind: 'openSpecification', elementId: 'blk_EngineConfiguration' });
  });

  it('a leaf Block (no parts) without an IBD also opens its Specification', () => {
    expect(resolveSymbolDrillDown(repo, { diagramKind: 'bdd', symbolId: 'blk_SAK_C167CS_LM' }))
      .toEqual({ kind: 'openSpecification', elementId: 'blk_SAK_C167CS_LM' });
  });

  it('a Block with two IBDs lets the user choose (stable order)', () => {
    const state = freshState();
    const created = run(state, { type: 'createDiagram', diagram: { id: 'ibd_compute_core_alt', kind: 'diagram', name: 'IBD - ComputeCore (power)', diagramKind: 'ibd', ownerId: 'blk_ComputeCore', contextElementId: 'blk_ComputeCore', namespace: [] } } as never);
    expect(created.committed).toBe(true);
    const decision = resolveSymbolDrillDown(state.repository, { diagramKind: 'bdd', symbolId: 'blk_ComputeCore' });
    expect(decision.kind).toBe('choose');
    expect(decision.kind === 'choose' && [...decision.diagramIds].sort()).toEqual(['ibd_compute_core', 'ibd_compute_core_alt']);
    expect(blockIbdDiagramIds(state.repository, 'blk_ComputeCore')).toEqual(decision.kind === 'choose' ? decision.diagramIds : []);
  });

  it('an explicit diagram reference wins over the IBD', () => {
    const r = structuredClone(repo) as SysmlRepository;
    r.diagramReferences = { ref1: { id: 'ref1', sourceElementId: 'blk_ComputeCore', diagramId: 'bdd_03_compute_core' } as never };
    expect(resolveSymbolDrillDown(r, { diagramKind: 'bdd', symbolId: 'blk_ComputeCore' })).toEqual({ kind: 'open', diagramId: 'bdd_03_compute_core' });
  });
});

describe('resolveSymbolDrillDown — IBD parts open the IBD of their type', () => {
  it('a part opens the IBD of the Block that types it', () => {
    expect(resolveSymbolDrillDown(repo, { diagramKind: 'ibd', contextElementId: 'blk_OM501LA_EngineSystem', symbolId: 'blk_OM501LA_EngineSystem.ecu' }))
      .toEqual({ kind: 'open', diagramId: 'ibd_ecu' });
  });

  it('a nested part (property path) opens the IBD of the Block at the end of the path', () => {
    expect(resolveSymbolDrillDown(repo, { diagramKind: 'ibd', contextElementId: 'blk_OM501LA_EngineSystem', symbolId: 'blk_OM501LA_EngineSystem.ecu/blk_MR_PLD_ECU.core' }))
      .toEqual({ kind: 'open', diagramId: 'ibd_compute_core' });
  });

  it('a part typed by a Block without an IBD opens the Specification of the part', () => {
    expect(resolveSymbolDrillDown(repo, { diagramKind: 'ibd', contextElementId: 'blk_ComputeCore', symbolId: 'blk_ComputeCore.mcu' }))
      .toEqual({ kind: 'openSpecification', elementId: 'blk_ComputeCore.mcu' });
  });

  it('the IBD frame (the context Block) does nothing', () => {
    expect(resolveSymbolDrillDown(repo, { diagramKind: 'ibd', contextElementId: 'blk_ComputeCore', symbolId: 'blk_ComputeCore' }).kind).toBe('none');
  });

  it('an unknown symbol does nothing', () => {
    expect(resolveSymbolDrillDown(repo, { diagramKind: 'ibd', contextElementId: 'blk_ComputeCore', symbolId: 'no-such-part' }).kind).toBe('none');
    expect(resolveSymbolDrillDown(repo, { diagramKind: 'bdd', symbolId: 'no-such-block' }).kind).toBe('none');
  });
});

describe('resolveSymbolDrillDown — Packages and Requirements open the diagram they own', () => {
  it('a Package owning one diagram opens it', () => {
    const owned = Object.values(repo.diagrams).filter(diagram => diagram.ownerId === 'pkg_Signals');
    expect(owned).toHaveLength(1);
    expect(resolveSymbolDrillDown(repo, { diagramKind: 'bdd', symbolId: 'pkg_Signals' })).toEqual({ kind: 'open', diagramId: owned[0].id });
  });

  it('a Package owning several diagrams lets the user choose', () => {
    const decision = resolveSymbolDrillDown(repo, { diagramKind: 'package', symbolId: 'pkg_HardwareStructure' });
    expect(decision.kind).toBe('choose');
    expect(decision.kind === 'choose' && decision.diagramIds).toHaveLength(8);
  });

  // Cameo (2026-12-13, user request): a Requirement is a Class, so it can own a Requirements diagram / table; a
  // double-click opens the diagram it owns, and a Requirement owning none opens its Specification (like a Block).
  it('a Requirement owning a diagram opens it; one owning none opens its Specification', () => {
    expect(resolveSymbolDrillDown(repo, { diagramKind: 'requirements', symbolId: 'req_REQ_ADC_12' })).toEqual({ kind: 'openSpecification', elementId: 'req_REQ_ADC_12' });
    const state = freshState();
    const created = run(state, { type: 'createDiagram', diagram: { id: 'req_adc_detail', kind: 'diagram', name: 'REQ - ADC detail', diagramKind: 'requirements', ownerId: 'req_REQ_ADC_12', namespace: [] } } as never);
    expect(created.committed).toBe(true);
    expect(resolveSymbolDrillDown(state.repository, { diagramKind: 'requirements', symbolId: 'req_REQ_ADC_12' })).toEqual({ kind: 'open', diagramId: 'req_adc_detail' });
  });
});

describe('planBlockIbd — creates the IBD Cameo would show for the Block, as one undo step', () => {
  it('creates an IBD owned by the Block, showing the frame and every part, laid out inside the frame', () => {
    const state = freshState();
    const plan = planBlockIbd(state.repository, state.diagramPresentations as never, 'blk_EngineConfiguration');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.command.type).toBe('batch');
    const result = run(state, plan.command as never);
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);

    const diagram = state.repository.diagrams[plan.diagramId];
    expect(diagram).toMatchObject({ diagramKind: 'ibd', ownerId: 'blk_EngineConfiguration', contextElementId: 'blk_EngineConfiguration', name: 'IBD - EngineConfiguration' });

    const block = state.repository.definitions.blk_EngineConfiguration;
    const partIds = block.kind === 'block' ? block.properties.filter(p => p.kind === 'part' || p.kind === 'reference').map(p => p.id) : [];
    expect(partIds.length).toBeGreaterThan(0);
    const shown = state.diagramPresentations![plan.diagramId].elementIds;
    expect(shown).toEqual(expect.arrayContaining(['blk_EngineConfiguration', ...partIds]));

    const frame = boundsOf(state, plan.diagramId, 'blk_EngineConfiguration');
    expect(frame.width).toBeGreaterThan(0);
    const partBounds = partIds.map(id => boundsOf(state, plan.diagramId, id));
    for (const bounds of partBounds) expect(inside(bounds, frame), JSON.stringify({ bounds, frame })).toBe(true);
    for (let i = 0; i < partBounds.length; i++) for (let j = i + 1; j < partBounds.length; j++) expect(overlap(partBounds[i], partBounds[j])).toBe(false);

    // Now the Block's IBD exists, double-click opens it.
    expect(resolveSymbolDrillDown(state.repository, { diagramKind: 'bdd', symbolId: 'blk_EngineConfiguration' })).toEqual({ kind: 'open', diagramId: plan.diagramId });

    // One undo removes the diagram again.
    const undo = run(state, { type: 'undo' } as never);
    expect(undo.committed).toBe(true);
    expect(state.repository.diagrams[plan.diagramId]).toBeUndefined();
  });

  it('shows every connector the Block owns, with every part they join, on a Block that had its IBD removed', () => {
    const state = withoutDiagram('ibd_engine_system');
    expect(resolveSymbolDrillDown(state.repository, { diagramKind: 'bdd', symbolId: 'blk_OM501LA_EngineSystem' }))
      .toEqual({ kind: 'openSpecification', elementId: 'blk_OM501LA_EngineSystem' });
    const plan = planBlockIbd(state.repository, state.diagramPresentations as never, 'blk_OM501LA_EngineSystem');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const result = run(state, plan.command as never);
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
    const shown = new Set(state.diagramPresentations![plan.diagramId].elementIds);
    const owned = Object.values(state.repository.connectors).filter(c => c.ownerId === 'blk_OM501LA_EngineSystem' && c.kind !== 'binding');
    expect(owned.length).toBe(32);
    expect(owned.filter(c => !shown.has(c.id)).map(c => c.id)).toEqual([]);
    const block = state.repository.definitions.blk_OM501LA_EngineSystem;
    const parts = block.kind === 'block' ? block.properties.filter(p => (p.kind === 'part' || p.kind === 'reference') && state.repository.definitions[p.typeId]?.kind === 'block') : [];
    expect(parts).toHaveLength(19);
    expect(parts.filter(p => !shown.has(p.id)).map(p => p.name)).toEqual([]);
    // every shown symbol other than the frame and connectors is a part path of the Block
    for (const id of shown) {
      if (id === 'blk_OM501LA_EngineSystem' || state.repository.connectors[id]) continue;
      expect(findBlockProperty(state.repository, 'blk_OM501LA_EngineSystem', id.split('/')[0]), id).toBeTruthy();
    }
  });

  it('a leaf Block gets an IBD with only its frame, big enough to show its ports', () => {
    const state = freshState();
    const plan = planBlockIbd(state.repository, state.diagramPresentations as never, 'blk_SAK_C167CS_LM');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(run(state, plan.command as never).committed).toBe(true);
    expect(state.diagramPresentations![plan.diagramId].elementIds).toEqual(['blk_SAK_C167CS_LM']);
    const frame = boundsOf(state, plan.diagramId, 'blk_SAK_C167CS_LM');
    expect(frame.width).toBeGreaterThanOrEqual(400);
    expect(frame.height).toBeGreaterThanOrEqual(250);
  });

  it('never reuses an id that is taken, and refuses a non-Block', () => {
    const state = freshState();
    const first = planBlockIbd(state.repository, state.diagramPresentations as never, 'blk_TEMIC_845AW');
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(run(state, first.command as never).committed).toBe(true);
    const second = planBlockIbd(state.repository, state.diagramPresentations as never, 'blk_TEMIC_845AW');
    expect(second.ok && second.diagramId).not.toBe(first.diagramId);
    expect(planBlockIbd(state.repository, state.diagramPresentations as never, 'pkg_Signals').ok).toBe(false);
    expect(planBlockIbd(state.repository, state.diagramPresentations as never, 'req_REQ_ADC_12').ok).toBe(false);
  });
});

describe.each(['MR_PLD_A5414465340.adia', 'MR_PLD_ECU.adia', 'TRUCK.adia', 'TRUCK_v2.adia'])('every symbol of %s has a next layer', file => {
  const loaded = file === 'MR_PLD_A5414465340.adia' ? mrPld : loadProject(file);
  const r = loaded.repository;
  const presentations = loaded.diagramPresentations as unknown as Record<string, { elementIds: string[] }>;

  it('every Block shown on a BDD or Requirements diagram opens its IBD or its Specification', () => {
    const dead: string[] = [];
    for (const diagram of Object.values(r.diagrams)) {
      if (diagram.diagramKind !== 'bdd' && diagram.diagramKind !== 'requirements') continue;
      for (const id of presentations[diagram.id]?.elementIds ?? []) {
        if (r.definitions[id]?.kind !== 'block') continue;
        const decision = resolveSymbolDrillDown(r, { diagramKind: diagram.diagramKind, symbolId: id });
        if (decision.kind === 'none') dead.push(`${diagram.name}: ${r.definitions[id].name}`);
        if (decision.kind === 'openSpecification') expect(decision.elementId).toBe(id);
        if (decision.kind === 'open') expect(r.diagrams[decision.diagramId]?.diagramKind, `${id} → ${decision.diagramId}`).toBe('ibd');
      }
    }
    expect(dead).toEqual([]);
  });

  it('every part shown on an IBD opens the IBD of its type or its own Specification', () => {
    const dead: string[] = [];
    for (const diagram of Object.values(r.diagrams)) {
      if (diagram.diagramKind !== 'ibd') continue;
      for (const id of presentations[diagram.id]?.elementIds ?? []) {
        if (id === diagram.contextElementId || r.connectors[id]) continue;
        const decision = resolveSymbolDrillDown(r, { diagramKind: 'ibd', contextElementId: diagram.contextElementId, symbolId: id });
        if (decision.kind === 'none') dead.push(`${diagram.name}: ${id}`);
      }
    }
    expect(dead).toEqual([]);
  });
});
