import { describe, expect, it } from 'vitest';
import { createEmptyRepository } from '../../engine/sysml/model';
import { buildUnifiedModelProjection } from './unifiedModelExplorerProjection';
import { buildExposeTreeFromProjection } from './exposeTreeFromProjection';
import type { ExposeNode } from '../../engine/sysml/views';

const flat = (nodes: ExposeNode[]): ExposeNode[] => nodes.flatMap(node => [node, ...flat(node.children)]);

describe('buildExposeTreeFromProjection', () => {
  it('mirrors the model tree: pillars as folders, elements and diagrams tickable, the state machine standing for its states', () => {
    const repo = createEmptyRepository();
    repo.definitions.Pump = { id: 'Pump', name: 'Pump', namespace: ['model'], ownerId: 'model', kind: 'block', isAbstract: false, isLeaf: false, supertypeIds: [], properties: [], ports: [], operations: [], constraints: [] } as any;
    repo.definitions.view = { id: 'view', kind: 'view', name: 'V', namespace: ['model'], ownerId: 'model' } as any;
    repo.requirements.r1 = { id: 'r1', kind: 'requirement', name: 'Flow', namespace: ['model'], ownerId: 'model', requirementId: 'R-1', text: 't', status: 'draft', version: '1' } as any;
    const state = (id: string, name: string) => ({ id, name } as any);
    const projection = buildUnifiedModelProjection({
      sysml: repo,
      stateMachine: {
        states: [state('st-1', 'Idle'), state('st-2', 'Run')], transitions: [], junctions: [], diagrams: [], revision: 0,
        layers: [{ id: 'root', name: 'Root', parentStateId: null, stateIds: ['st-1', 'st-2'], transitionIds: [], junctionIds: [] }],
      },
      externalModels: [], revision: 0,
    });
    const tree = buildExposeTreeFromProjection(projection, repo, { excludeId: 'view', stateIds: new Set(['st-1', 'st-2']) });
    const all = flat(tree);
    const byLabel = (label: string) => all.find(node => node.label === label);
    expect(byLabel('Pump')?.tickable).not.toBe(false);
    expect(byLabel('Flow')?.id).toBe('r1');
    expect(byLabel('V')).toBeUndefined();
    expect(byLabel('Behavior')?.tickable).toBe(false);
    expect(byLabel('Idle')?.id).toBe('st-1');
    expect(byLabel('State Machine')?.selectIds).toEqual(['st-1', 'st-2']);
    expect(byLabel('Root')?.tickable).toBe(false);
  });
});
