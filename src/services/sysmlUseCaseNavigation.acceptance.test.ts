/**
 * Acceptance (Opus, 2026-12-16) — WP-E: a Use Case and its scenarios (UML 2.5.1 §18.1.3 ownedBehavior,
 * SysML 1.6 Clause 16, Cameo practice: "Create Diagram > Sequence Diagram" on a use case creates an Interaction
 * owned by the use case and opens its diagram; double-click on a use case opens its diagram, a chooser when there
 * are several, else its Specification) — from the model tree, a Use Case diagram and a Requirements diagram.
 */
import { describe, expect, it } from 'vitest';
import { createEmptyRepository, type InteractionDefinition, type SysmlRepository } from '../engine/sysml/model';
import { createSysmlGatewayState, executeSysmlCommand, type SysmlEditorCommand, type SysmlGatewayState } from './sysmlCommandGateway';
import { ensureDefaultSysmlDiagrams } from './sysmlDiagramWorkspace';
import { createSysmlExplorerAdapter } from '../features/modelExplorer/adapters/sysmlExplorerAdapter';
import { createModelExplorerCommandBus } from '../features/modelExplorer/modelExplorerCommandBus';
import { allowedDiagramKinds, SYSML_DIAGRAM_KINDS } from '../features/modelExplorer/modelExplorerCapabilities';
import { resolveSymbolDrillDown } from '../engine/sysml/diagramDrillDown';

function model(): SysmlRepository {
  const repo = ensureDefaultSysmlDiagrams(createEmptyRepository()).repository;
  repo.useCases.withdraw = { id: 'withdraw', kind: 'useCase', name: 'Withdraw', namespace: ['model'], ownerId: 'model', extensionPointIds: [], behaviorArtifactIds: [] } as any;
  repo.actors.customer = { id: 'customer', kind: 'actor', name: 'Customer', namespace: ['model'], ownerId: 'model', isExternal: true, generalizationIds: [] } as any;
  repo.relationships.assoc = { id: 'assoc', kind: 'useCaseAssociation', sourceId: 'customer', targetId: 'withdraw' } as any;
  repo.requirements.r1 = { id: 'r1', kind: 'requirement', name: 'Cash', namespace: ['model'], ownerId: 'model', text: 'dispense cash', reqId: 'R1' } as any;
  repo.diagrams.ucd = { id: 'ucd', kind: 'diagram', name: 'ATM use cases', namespace: ['model'], ownerId: 'model', diagramKind: 'useCase' } as any;
  repo.diagrams.req = { id: 'req', kind: 'diagram', name: 'ATM requirements', namespace: ['model'], ownerId: 'model', diagramKind: 'requirements' } as any;
  return repo;
}

interface Ctx { state: SysmlGatewayState }
function run(ctx: Ctx, command: SysmlEditorCommand) {
  const result = executeSysmlCommand(ctx.state, command);
  if (result.committed) ctx.state = { ...ctx.state, ...result } as SysmlGatewayState;
  return result;
}
const bus = (ctx: Ctx) => createModelExplorerCommandBus(createSysmlExplorerAdapter({ getState: () => ctx.state, executeCommand: command => run(ctx, command) }));
const presentations = (ctx: Ctx) => ({
  ...(ctx.state.diagramPresentations ?? {}),
  ucd: { elementIds: ['withdraw', 'customer'] },
  req: { elementIds: ['withdraw', 'r1'] },
});

function withSequenceFromUseCase(ctx: Ctx, name?: string) {
  const created = bus(ctx).dispatch({ type: 'createDiagram', ownerId: 'withdraw', diagramKind: 'sequence', ...(name ? { name } : {}) } as any);
  expect(created.committed, JSON.stringify(created.diagnostics)).toBe(true);
  const diagramId = created.selectedIds![0];
  return { diagramId, diagram: ctx.state.repository.diagrams[diagramId] };
}

describe('WP-E1 a Sequence Diagram is created on a Use Case', () => {
  it('the model tree offers Sequence Diagram on a Use Case', () => {
    expect(allowedDiagramKinds({ id: 'withdraw', metaclass: 'UseCase' } as any)).toContain('sequence');
    expect(SYSML_DIAGRAM_KINDS.useCase).toContain('sequence');
  });

  it('creates an Interaction owned by the use case and its Sequence Diagram in one undo step', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const { diagram } = withSequenceFromUseCase(ctx);
    expect(diagram.diagramKind).toBe('sequence');
    const interaction = ctx.state.repository.definitions[diagram.ownerId!] as InteractionDefinition;
    expect(interaction.kind).toBe('interaction');
    expect(interaction.ownerId).toBe('withdraw');
    expect(diagram.contextElementId ?? diagram.ownerId).toBe(interaction.id);
    // The associated actor starts as a lifeline (Cameo seeds the scenario with the use case participants).
    expect(interaction.lifelines.map(l => l.representsId)).toContain('customer');
    run(ctx, { type: 'undo' });
    expect(ctx.state.repository.diagrams[diagram.id]).toBeUndefined();
    expect(ctx.state.repository.definitions[interaction.id]).toBeUndefined();
  });
});

describe('WP-E2 double-click on a Use Case opens what belongs to it', () => {
  it.each(['useCase', 'requirements'])('on a %s diagram, a use case with one scenario opens it', diagramKind => {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const { diagramId } = withSequenceFromUseCase(ctx);
    const decision = resolveSymbolDrillDown(ctx.state.repository, {
      diagramKind, symbolId: 'withdraw', currentDiagramId: diagramKind === 'useCase' ? 'ucd' : 'req', diagramPresentations: presentations(ctx),
    } as any);
    expect(decision).toEqual({ kind: 'open', diagramId });
  });

  it('on a requirements diagram, a use case with no scenario opens the Use Case diagram that shows it', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const decision = resolveSymbolDrillDown(ctx.state.repository, {
      diagramKind: 'requirements', symbolId: 'withdraw', currentDiagramId: 'req', diagramPresentations: presentations(ctx),
    } as any);
    expect(decision).toEqual({ kind: 'open', diagramId: 'ucd' });
  });

  it('several scenarios give a chooser (scenario diagrams first, then use case diagrams), never the current diagram', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const first = withSequenceFromUseCase(ctx, 'A main flow').diagramId;
    const second = withSequenceFromUseCase(ctx, 'B card rejected').diagramId;
    const fromReq = resolveSymbolDrillDown(ctx.state.repository, {
      diagramKind: 'requirements', symbolId: 'withdraw', currentDiagramId: 'req', diagramPresentations: presentations(ctx),
    } as any);
    expect(fromReq).toEqual({ kind: 'choose', diagramIds: [first, second, 'ucd'] });
    const fromUcd = resolveSymbolDrillDown(ctx.state.repository, {
      diagramKind: 'useCase', symbolId: 'withdraw', currentDiagramId: 'ucd', diagramPresentations: presentations(ctx),
    } as any);
    expect(fromUcd).toEqual({ kind: 'choose', diagramIds: [first, second] });
  });

  it('on its own Use Case diagram, a use case with nothing else opens its Specification', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const decision = resolveSymbolDrillDown(ctx.state.repository, {
      diagramKind: 'useCase', symbolId: 'withdraw', currentDiagramId: 'ucd', diagramPresentations: presentations(ctx),
    } as any);
    expect(decision).toEqual({ kind: 'openSpecification', elementId: 'withdraw' });
  });

  it('from the model tree, a use case opens its scenario like a canvas double-click', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(model()) };
    const { diagramId } = withSequenceFromUseCase(ctx);
    expect(resolveSymbolDrillDown(ctx.state.repository, { diagramKind: 'tree', symbolId: 'withdraw', diagramPresentations: presentations(ctx) } as any))
      .toEqual({ kind: 'open', diagramId });
  });
});
