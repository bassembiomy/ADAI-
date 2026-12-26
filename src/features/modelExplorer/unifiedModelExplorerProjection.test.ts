import { describe, expect, it } from 'vitest';
import { createEmptyRepository, type SysmlRepository } from '../../engine/sysml/model';
import { generateScalabilityFixture } from '../../engine/sysml/largeModelGenerator';
import { fromRepository } from '../../engine/sysml/normalizedStore';
import { ensureDefaultSysmlDiagrams } from '../../services/sysmlDiagramWorkspace';
import { buildUnifiedModelProjection, type UnifiedExplorerInput } from './unifiedModelExplorerProjection';
import { ensureRootStateMachineDiagram } from './adapters/stateMachineExplorerAdapter';

function emptyStateMachine(): UnifiedExplorerInput['stateMachine'] {
  return { states: [], layers: [], transitions: [], junctions: [], diagrams: [], revision: 1 };
}

function defaultWorkspaceInput(): UnifiedExplorerInput {
  const { repository } = ensureDefaultSysmlDiagrams(createEmptyRepository());
  return {
    sysml: repository,
    stateMachine: ensureRootStateMachineDiagram({
      states: [],
      layers: [{ id: 'root', name: 'Root Region', parentStateId: null, stateIds: [], transitionIds: [], junctionIds: [] }],
      transitions: [],
      junctions: [],
      diagrams: [],
      revision: 1,
    }),
    externalModels: [],
    revision: 1,
  };
}

describe('buildUnifiedModelProjection', () => {
  it('projects 10,000 sibling blocks within a responsive tree-building budget', () => {
    const repository = createEmptyRepository();
    for (let index = 0; index < 10_000; index++) {
      const id = `wide-block-${index}`;
      repository.definitions[id] = {
        id, name: `Block ${index}`, namespace: [], ownerId: 'model', kind: 'block',
        isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
      };
    }
    const start = performance.now();
    const projection = buildUnifiedModelProjection({
      sysml: repository,
      stateMachine: emptyStateMachine(),
      externalModels: [],
      revision: 1,
    });
    const elapsedMs = performance.now() - start;
    const children = projection.nodes['project:pillar:structural'].childNodeIds;
    expect(children).toHaveLength(10_000);
    expect(new Set(children).size).toBe(10_000);
    expect(children[0]).toBe('sysml:element:wide-block-0');
    expect(children.at(-1)).toBe('sysml:element:wide-block-9999');
    expect(elapsedMs).toBeLessThan(1_500);
  });

  it('creates ordered pillars and classifies owned external models', () => {
    const repository = createEmptyRepository();
    repository.definitions['block-1'] = {
      id: 'block-1', name: 'Engine', namespace: ['model'], ownerId: 'model', kind: 'block',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    repository.requirements['req-1'] = {
      id: 'req-1', name: 'Safety', namespace: ['model'], ownerId: 'model', kind: 'requirement',
      requirementId: 'REQ-1', text: 'safe', status: 'draft', version: '1',
    };
    const projection = buildUnifiedModelProjection({
      sysml: repository,
      stateMachine: {
        states: [{ id: 'run', name: 'Run', x: 0, y: 0, width: 1, height: 1, entry: '', during: '', exit: '', isActive: false, color: '#000', parentId: null, children: [], priority: 0, isParallel: false, regionId: null, autostart: false }],
        layers: [{ id: 'root', name: 'Root', parentStateId: null, stateIds: ['run'], transitionIds: [], junctionIds: [] }],
        transitions: [], junctions: [], diagrams: [], revision: 1,
      },
      externalModels: [
        { id: 'global-xb', name: 'Global XBridge', domain: 'xbridges', diagramId: 'xb-diagram' },
        { id: 'state-vlab', name: 'State VLab', domain: 'vlab', ownerStateId: 'run', diagramId: 'vlab-diagram' },
      ],
      revision: 1,
    });

    expect(projection.nodes['project:model'].childNodeIds).toEqual([
      'project:pillar:structural', 'project:pillar:behavior', 'project:pillar:parametric', 'project:pillar:requirements',
    ]);
    expect(projection.nodes['project:pillar:structural'].childNodeIds).toContain('sysml:element:block-1');
    expect(projection.nodes['project:pillar:behavior'].childNodeIds).toContain('sm:machine:main');
    expect(projection.nodes['project:pillar:parametric'].childNodeIds).toEqual([
      'project:folder:xbridges', 'project:folder:vlab',
    ]);
    expect(projection.nodes['project:folder:xbridges'].label).toBe('X-Bridges');
    expect(projection.nodes['project:folder:vlab'].label).toBe('V-Lab');
    expect(projection.nodes['project:folder:xbridges'].childNodeIds).toContain('xbridges:model:global-xb');
    expect(projection.nodes['sm:state:run'].childNodeIds).toContain('vlab:model:state-vlab');
    expect(projection.nodes['project:pillar:parametric'].childNodeIds).not.toContain('vlab:model:state-vlab');
    expect(projection.nodes['project:pillar:requirements'].childNodeIds).toContain('sysml:element:req-1');
  });

  it('groups external models in Parametric folders in the lazy store projection', () => {
    const repository = createEmptyRepository();
    const projection = buildUnifiedModelProjection({
      sysml: repository,
      sysmlStore: fromRepository(repository, {}, {}),
      stateMachine: emptyStateMachine(),
      externalModels: [
        { id: 'xb', name: 'Controller', domain: 'xbridges', diagramId: 'xb-diagram' },
        { id: 'vl', name: 'Plant', domain: 'vlab', diagramId: 'vl-diagram' },
      ],
      expandedNodeIds: new Set(['project:model', 'project:pillar:parametric', 'project:folder:xbridges', 'project:folder:vlab']),
      revision: 1,
    });
    expect(projection.nodes['project:pillar:parametric'].childNodeIds).toEqual([
      'project:folder:xbridges', 'project:folder:vlab',
    ]);
    expect(projection.nodes['project:folder:xbridges'].childNodeIds).toEqual(['xbridges:model:xb']);
    expect(projection.nodes['project:folder:vlab'].childNodeIds).toEqual(['vlab:model:vl']);
    expect(projection.nodes['vlab:model:vl'].diagramId).toBe('vl-diagram');
  });

  it('places a top-level package under the pillar of its content and keeps diagram content under its owner', () => {
    const repository = createEmptyRepository();
    const pkg = (id: string, name: string) => ({ id, name, kind: 'package' as const, namespace: [], ownerId: 'model' });
    repository.packages.reqs = pkg('reqs', 'Requirements');
    repository.packages.hw = pkg('hw', 'Hardware');
    repository.requirements.r1 = {
      id: 'r1', name: 'R1', namespace: [], ownerId: 'reqs', kind: 'requirement', requirementId: 'REQ-1', text: 't', status: 'draft', version: '1',
    };
    repository.definitions.b1 = {
      id: 'b1', name: 'B1', namespace: [], ownerId: 'hw', kind: 'block', isAbstract: false, isLeaf: false,
      properties: [], ports: [], operations: [], constraints: [],
    };
    repository.diagrams.rd = { id: 'rd', name: 'REQ - B1', namespace: [], ownerId: 'reqs', kind: 'diagram', diagramKind: 'requirements' };
    repository.diagrams.pd = { id: 'pd', name: 'PKG', namespace: [], ownerId: 'hw', kind: 'diagram', diagramKind: 'package' };
    repository.relationships.sat = { id: 'sat', kind: 'satisfy', sourceId: 'b1', targetId: 'r1' };
    const diagramPresentations = { rd: { elementIds: ['b1', 'r1'] }, pd: { elementIds: ['reqs', 'hw'] } };
    const base = { sysml: repository, stateMachine: emptyStateMachine(), externalModels: [], revision: 1, diagramPresentations };

    const full = buildUnifiedModelProjection(base);
    expect(full.nodes['sysml:element:reqs'].parentNodeId).toBe('project:pillar:requirements');
    expect(full.nodes['sysml:element:hw'].parentNodeId).toBe('project:pillar:structural');
    expect(full.nodes['sysml:element:reqs'].childNodeIds).toEqual(expect.arrayContaining(['sysml:element:r1', 'sysml:element:rd']));
    expect(full.nodes['sysml:element:rd'].childNodeIds).toEqual([]);
    expect(full.nodes['sysml:element:sat'].parentNodeId).toBe('sysml:element:b1');

    const lazy = buildUnifiedModelProjection({
      ...base,
      sysmlStore: fromRepository(repository, {}, {}),
      expandedNodeIds: new Set(['project:model', 'project:pillar:requirements', 'project:pillar:structural',
        'sysml:element:reqs', 'sysml:element:hw', 'sysml:element:b1']),
    });
    expect(lazy.nodes['sysml:element:reqs'].parentNodeId).toBe('project:pillar:requirements');
    expect(lazy.nodes['sysml:element:reqs'].childNodeIds).toEqual(expect.arrayContaining(['sysml:element:r1', 'sysml:element:rd']));
    expect(lazy.nodes['sysml:element:hw'].childNodeIds).toEqual(expect.arrayContaining(['sysml:element:b1', 'sysml:element:pd']));
    expect(lazy.nodes['sysml:element:b1'].parentNodeId).toBe('sysml:element:hw');
    expect(lazy.nodes['sysml:element:sat'].parentNodeId).toBe('sysml:element:b1');
  });

  it('lists what an expanded diagram presents as reference rows, without taking ownership', () => {
    const repository = createEmptyRepository();
    repository.packages.reqs = { id: 'reqs', name: 'Requirements', kind: 'package', namespace: [], ownerId: 'model' };
    repository.requirements.r1 = {
      id: 'r1', name: 'R1', namespace: [], ownerId: 'reqs', kind: 'requirement', requirementId: 'REQ-1', text: 't', status: 'draft', version: '1',
    };
    repository.diagrams.rd = { id: 'rd', name: 'REQ', namespace: [], ownerId: 'reqs', kind: 'diagram', diagramKind: 'requirements' };
    const tree = buildUnifiedModelProjection({
      sysml: repository, sysmlStore: fromRepository(repository, {}, {}), stateMachine: emptyStateMachine(), externalModels: [], revision: 1,
      diagramPresentations: { rd: { elementIds: ['r1', 'gone'] } },
      expandedNodeIds: new Set(['project:model', 'project:pillar:requirements', 'sysml:element:reqs', 'sysml:element:rd']),
    });
    expect(tree.nodes['sysml:element:rd'].childNodeIds).toEqual(['sysml:ref:rd:r1']);
    expect(tree.nodes['sysml:ref:rd:r1']).toMatchObject({ semanticId: 'r1', presentedOnDiagramId: 'rd', ownerSemanticId: 'reqs', readOnly: true });
    // the requirement keeps its own row under its owner
    expect(tree.nodes['sysml:element:r1'].parentNodeId).toBe('sysml:element:reqs');
  });

  it('nests requirements according to requirement containment relationships', () => {
    const repository = createEmptyRepository();
    repository.requirements.parent = {
      id: 'parent', name: 'Parent', namespace: ['model'], ownerId: 'model', kind: 'requirement',
      requirementId: 'REQ-P', text: 'parent', status: 'draft', version: '1',
    };
    repository.requirements.child = {
      id: 'child', name: 'Child', namespace: ['model'], ownerId: 'model', kind: 'requirement',
      requirementId: 'REQ-C', text: 'child', status: 'draft', version: '1',
    };
    repository.relationships.contains = {
      id: 'contains', kind: 'requirementContainment', sourceId: 'parent', targetId: 'child',
    };
    const projection = buildUnifiedModelProjection({
      sysml: repository,
      stateMachine: { states: [], layers: [], transitions: [], junctions: [], diagrams: [], revision: 1 },
      externalModels: [],
      revision: 1,
    });

    const parent = projection.nodes['sysml:element:parent'];
    const child = projection.nodes['sysml:element:child'];
    const requirements = projection.nodes['project:pillar:requirements'];
    expect(parent.parentNodeId).toBe(requirements.nodeId);
    expect(parent.childNodeIds).toContain(child.nodeId);
    expect(child.parentNodeId).toBe(parent.nodeId);
    expect(requirements.childNodeIds).not.toContain(child.nodeId);
  });

  it('shows a port usage name with its resolved type and direction', () => {
    const repository = createEmptyRepository();
    repository.definitions.block = {
      id: 'block', name: 'Controller', namespace: ['model'], ownerId: 'model', kind: 'block',
      isAbstract: false, isLeaf: false, properties: [], operations: [], constraints: [],
      ports: [{ id: 'port-def', name: 'command', kind: 'proxy', typeId: 'signal', direction: 'in', isConjugated: false, multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } }],
    };
    repository.definitions.signal = { id: 'signal', name: 'CommandSignal', namespace: ['model'], ownerId: 'model', kind: 'interface', features: [] };
    repository.usages.part = { id: 'part', name: 'controller', kind: 'part', ownerId: 'model', typeId: 'block', aggregation: 'composite', multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } };
    repository.usages.port = { id: 'port', name: 'port', kind: 'port', ownerId: 'part', definitionId: 'port-def' };
    const projection = buildUnifiedModelProjection({
      sysml: repository,
      stateMachine: { states: [], layers: [], transitions: [], junctions: [], diagrams: [], revision: 1 },
      externalModels: [],
      revision: 1,
    });

    expect(projection.nodes['sysml:element:port']).toMatchObject({
      label: 'port',
      secondaryLabel: ': CommandSignal · in',
    });
  });

  it('projects BlockDefinition ports as children of their owning Block', () => {
    const repository = createEmptyRepository();
    repository.definitions.block = {
      id: 'block', name: 'Vehicle', kind: 'block', namespace: [], ownerId: 'model',
      isAbstract: false, isLeaf: false, properties: [],
      ports: [{ id: 'port-standard', name: 'power', kind: 'standard', typeId: '', direction: 'in', isConjugated: false, multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } }],
      operations: [], constraints: [],
    };

    const projection = buildUnifiedModelProjection({
      sysml: repository,
      stateMachine: { states: [], layers: [], transitions: [], junctions: [], diagrams: [] },
      externalModels: [],
      revision: 0,
    });

    expect(projection.nodes['sysml:element:port-standard']).toMatchObject({
      semanticId: 'port-standard', kind: 'port', label: 'power', parentNodeId: 'sysml:element:block', ownerSemanticId: 'block',
    });
    expect(projection.nodes['sysml:element:block'].childNodeIds).toContain('sysml:element:port-standard');
    expect(projection.nodes['sysml:element:block'].hasChildren).toBe(true);
  });

  it('places default diagrams under Structural, Requirements, and Behavior', () => {
    const projection = buildUnifiedModelProjection(defaultWorkspaceInput());
    expect(projection.nodes['sysml:element:adia-default-bdd'].parentNodeId).toBe('project:pillar:structural');
    expect(projection.nodes['sysml:element:adia-default-requirements'].parentNodeId).toBe('project:pillar:requirements');
    expect(projection.nodes['sm:diagram:adia-default-state-machine'].parentNodeId).toBe('project:pillar:behavior');
  });

  it('lazy: lists state-machine diagrams under Behavior and under their open Region', () => {
    const input = defaultWorkspaceInput();
    const stateMachine: UnifiedExplorerInput['stateMachine'] = {
      ...input.stateMachine,
      states: [{ id: 's1', name: 'S1' } as any],
      layers: [
        { id: 'root', name: 'Root', parentStateId: null, stateIds: ['s1'], transitionIds: [], junctionIds: [] },
        { id: 'region-1', name: 'R1', parentStateId: 's1', stateIds: [], transitionIds: [], junctionIds: [] },
      ],
      diagrams: [
        ...(input.stateMachine.diagrams ?? []),
        { id: 'sm-new', name: 'State Machine Diagram', ownerId: 'root', contextRegionId: 'root' },
        { id: 'sm-nested', name: 'Nested', ownerId: 'region-1', contextRegionId: 'region-1' },
      ],
    };
    const behavior = 'project:pillar:behavior';
    const project = (open: string[]) => buildUnifiedModelProjection({
      ...input, stateMachine, sysmlStore: fromRepository(input.sysml, {}, {}), expandedNodeIds: new Set(['project:model', ...open]),
    }).nodes;

    const top = project([behavior]);
    expect(top[behavior].childNodeIds).toEqual(['sm:machine:main', 'sm:diagram:adia-default-state-machine', 'sm:diagram:sm-new']);
    expect(top['sm:diagram:sm-nested']).toBeUndefined();

    const toRegion = [behavior, 'sm:machine:main', 'sm:region:root', 'sm:state:s1'];
    const closed = project(toRegion);
    expect(closed['sm:region:region-1'].hasChildren).toBe(true);
    expect(closed['sm:diagram:sm-nested']).toBeUndefined();
    expect(project([...toRegion, 'sm:region:region-1'])['sm:diagram:sm-nested'].parentNodeId).toBe('sm:region:region-1');
  });

  it('keeps nested state-machine diagrams under their Region', () => {
    const input = defaultWorkspaceInput();
    input.stateMachine = {
      ...input.stateMachine,
      states: [
        {
          id: 's1', name: 'S1', x: 0, y: 0, width: 1, height: 1, entry: '', during: '', exit: '',
          isActive: false, color: '#000', parentId: 'root', children: ['region-1'], priority: 0,
          isParallel: false, regionId: 'root', autostart: false,
        },
      ],
      layers: [
        { id: 'root', name: 'Root Region', parentStateId: null, stateIds: ['s1'], transitionIds: [], junctionIds: [] },
        { id: 'region-1', name: 'Region 1', parentStateId: 's1', stateIds: [], transitionIds: [], junctionIds: [] },
      ],
      diagrams: [
        ...(input.stateMachine.diagrams ?? []),
        { id: 'nested-sm', name: 'Nested SM', ownerId: 'region-1', contextRegionId: 'region-1' },
      ],
    };
    const projection = buildUnifiedModelProjection(input);
    expect(projection.nodes['sm:diagram:nested-sm'].parentNodeId).toBe('sm:region:region-1');
    expect(projection.nodes['sm:diagram:adia-default-state-machine'].parentNodeId).toBe('project:pillar:behavior');
  });

  it('keeps a BDD-presented element under its owner: a diagram owns nothing (Cameo containment)', () => {
    const repository = createEmptyRepository();
    repository.definitions['block-1'] = {
      id: 'block-1', name: 'Engine', namespace: ['model'], ownerId: 'model', kind: 'block',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    repository.diagrams['bdd-1'] = {
      id: 'bdd-1', name: 'Engine BDD', namespace: ['model'], ownerId: 'model', kind: 'diagram', diagramKind: 'bdd',
    };
    const projection = buildUnifiedModelProjection({
      sysml: repository,
      stateMachine: emptyStateMachine(),
      externalModels: [],
      revision: 1,
      diagramPresentations: { 'bdd-1': { elementIds: ['block-1'] } },
    });

    expect(projection.nodes['sysml:element:block-1']).toMatchObject({
      parentNodeId: 'project:pillar:structural',
      ownerSemanticId: 'model',
    });
    expect(projection.nodes['sysml:element:bdd-1'].childNodeIds).toEqual([]);
    expect(projection.nodes['project:pillar:structural'].childNodeIds)
      .toEqual(expect.arrayContaining(['sysml:element:block-1', 'sysml:element:bdd-1']));
  });

  it('keeps requirements-diagram content under its owner', () => {
    const repository = createEmptyRepository();
    repository.requirements['req-1'] = {
      id: 'req-1', name: 'Safety', namespace: ['model'], ownerId: 'model', kind: 'requirement',
      requirementId: 'REQ-1', text: 'safe', status: 'draft', version: '1',
    };
    repository.diagrams['req-diagram-1'] = {
      id: 'req-diagram-1', name: 'Safety Requirements', namespace: ['model'], ownerId: 'model',
      kind: 'diagram', diagramKind: 'requirements',
    };
    const projection = buildUnifiedModelProjection({
      sysml: repository,
      stateMachine: emptyStateMachine(),
      externalModels: [],
      revision: 1,
      diagramPresentations: { 'req-diagram-1': { elementIds: ['req-1'] } },
    });

    expect(projection.nodes['sysml:element:req-1']).toMatchObject({
      parentNodeId: 'project:pillar:requirements',
      ownerSemanticId: 'model',
    });
    expect(projection.nodes['project:pillar:requirements'].childNodeIds)
      .toEqual(expect.arrayContaining(['sysml:element:req-1', 'sysml:element:req-diagram-1']));
  });

  it('keeps parametric-diagram content under its owner and classifies parametric diagrams under the Parametric pillar', () => {
    const repository = createEmptyRepository();
    repository.definitions['block-1'] = {
      id: 'block-1', name: 'Engine', namespace: ['model'], ownerId: 'model', kind: 'block',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    repository.usages['constraint-1'] = {
      id: 'constraint-1', name: 'Torque Constraint', kind: 'part', ownerId: 'block-1', typeId: 'block-1',
      aggregation: 'composite', multiplicity: { lower: 1, upper: 1, ordered: false, unique: true },
    };
    // The canonical SysML domain accepts a parametric DiagramKind; the legacy V3
    // record type is narrower than the domain it serializes.
    repository.diagrams['parametric-1'] = {
      id: 'parametric-1', name: 'Engine Parametric', namespace: ['model'], ownerId: 'block-1',
      kind: 'diagram', diagramKind: 'parametric',
    } as unknown as SysmlRepository['diagrams'][string];
    repository.diagrams['parametric-orphan'] = {
      id: 'parametric-orphan', name: 'Orphan Parametric', namespace: ['model'], ownerId: 'missing-owner',
      kind: 'diagram', diagramKind: 'parametric',
    } as unknown as SysmlRepository['diagrams'][string];
    const projection = buildUnifiedModelProjection({
      sysml: repository,
      stateMachine: emptyStateMachine(),
      externalModels: [],
      revision: 1,
      diagramPresentations: { 'parametric-1': { elementIds: ['constraint-1'] } },
    });

    expect(projection.nodes['sysml:element:constraint-1']).toMatchObject({
      parentNodeId: 'sysml:element:block-1',
      ownerSemanticId: 'block-1',
    });
    expect(projection.nodes['sysml:element:parametric-1'].parentNodeId).toBe('sysml:element:block-1');
    expect(projection.nodes['project:pillar:parametric'].childNodeIds)
      .toContain('sysml:element:parametric-orphan');
    expect(projection.nodes['project:pillar:structural'].childNodeIds)
      .not.toContain('sysml:element:parametric-orphan');
  });

  it('keeps state-machine states and junctions under their region, not under the diagram', () => {
    const input = defaultWorkspaceInput();
    input.stateMachine = ensureRootStateMachineDiagram({
      states: [
        {
          id: 's1', name: 'S1', x: 0, y: 0, width: 1, height: 1, entry: '', during: '', exit: '',
          isActive: false, color: '#000', parentId: 'root', children: ['region-1'], priority: 0,
          isParallel: false, regionId: 'root', autostart: false,
        },
        {
          id: 's2', name: 'S2', x: 0, y: 0, width: 1, height: 1, entry: '', during: '', exit: '',
          isActive: false, color: '#000', parentId: 'region-1', children: [], priority: 0,
          isParallel: false, regionId: 'region-1', autostart: false,
        },
      ],
      layers: [
        { id: 'root', name: 'Root Region', parentStateId: null, stateIds: ['s1'], transitionIds: [], junctionIds: [] },
        { id: 'region-1', name: 'Region 1', parentStateId: 's1', stateIds: ['s2'], transitionIds: [], junctionIds: ['j1'] },
      ],
      transitions: [],
      junctions: [{ id: 'j1', name: 'J1', type: 'junction', x: 0, y: 0, color: '#000', parentId: 'region-1' }],
      diagrams: [{ id: 'nested-sm-1', name: 'Nested SM', ownerId: 'region-1', contextRegionId: 'region-1' }],
      revision: 1,
    });
    const projection = buildUnifiedModelProjection(input);

    expect(projection.nodes['sm:state:s1']).toMatchObject({ parentNodeId: 'sm:region:root', ownerSemanticId: 'root' });
    expect(projection.nodes['sm:state:s2']).toMatchObject({ parentNodeId: 'sm:region:region-1', ownerSemanticId: 'region-1' });
    expect(projection.nodes['sm:junction:j1']).toMatchObject({ parentNodeId: 'sm:region:region-1', ownerSemanticId: 'region-1' });
    expect(projection.nodes['sm:diagram:nested-sm-1'].childNodeIds).toEqual([]);
    // The diagram is a leaf under the region it renders.
    expect(projection.nodes['sm:diagram:nested-sm-1'].parentNodeId).toBe('sm:region:region-1');
    expect(projection.nodes['sm:region:region-1'].parentNodeId).toBe('sm:state:s1');
  });

  it('ignores stale presentation IDs and never nests a diagram inside its own presenter', () => {
    const repository = createEmptyRepository();
    repository.definitions['block-1'] = {
      id: 'block-1', name: 'Engine', namespace: ['model'], ownerId: 'model', kind: 'block',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    // A block-owned diagram that also presents its owner must not become the
    // parent of that owner: the two would form a containment cycle.
    repository.diagrams['bdd-1'] = {
      id: 'bdd-1', name: 'Engine BDD', namespace: ['model'], ownerId: 'block-1', kind: 'diagram', diagramKind: 'bdd',
    };
    const projection = buildUnifiedModelProjection({
      sysml: repository,
      stateMachine: emptyStateMachine(),
      externalModels: [],
      revision: 1,
      diagramPresentations: { 'bdd-1': { elementIds: ['block-1', 'deleted-element'] } },
    });

    expect(projection.nodes['sysml:element:deleted-element']).toBeUndefined();
    expect(projection.nodes['sysml:element:block-1'].parentNodeId).toBe('project:pillar:structural');
    expect(projection.nodes['sysml:element:bdd-1'].parentNodeId).toBe('sysml:element:block-1');
    expect(projection.nodes['sysml:element:block-1'].childNodeIds).toContain('sysml:element:bdd-1');
  });

  it('preserves an explicit UUID-like port name without adding an ID suffix', () => {
    const repository = createEmptyRepository();
    const uuid = 'e6871056-81d2-429a-9597-48ce068bcdef';
    repository.definitions.block = {
      id: 'block', name: 'Controller', namespace: ['model'], ownerId: 'model', kind: 'block',
      isAbstract: false, isLeaf: false, properties: [], operations: [], constraints: [],
      ports: [{ id: uuid, name: uuid, kind: 'proxy', typeId: 'signal', direction: 'in', isConjugated: false, multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } }],
    };
    repository.definitions.signal = { id: 'signal', name: 'CommandSignal', namespace: ['model'], ownerId: 'model', kind: 'interface', features: [] };
    repository.usages.part = { id: 'part', name: 'part_3', kind: 'part', ownerId: 'block', typeId: 'block', aggregation: 'composite', multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } };
    repository.usages[uuid] = { id: uuid, name: uuid, kind: 'port', ownerId: 'part', definitionId: uuid };
    const projection = buildUnifiedModelProjection({
      sysml: repository,
      stateMachine: { states: [], layers: [], transitions: [], junctions: [], diagrams: [], revision: 1 },
      externalModels: [],
      revision: 1,
    });

    expect(projection.nodes[`sysml:element:${uuid}`]).toMatchObject({
      label: uuid,
      secondaryLabel: ': CommandSignal · in',
    });
  });

  it('projects unnamed objects and resolved references without ID fallbacks', () => {
    const repository = createEmptyRepository();
    repository.definitions['block-a'] = {
      id: 'block-a', name: ' Source Block ', namespace: [], ownerId: 'model', kind: 'block',
      isAbstract: false, isLeaf: false, properties: [
        { id: 'property-a', name: '', kind: 'part', typeId: 'block-b', multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } },
        { id: 'property-missing', name: '', kind: 'part', typeId: 'missing-type', multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } },
      ], ports: [], operations: [], constraints: [],
    };
    repository.definitions['block-b'] = {
      id: 'block-b', name: 'Target Block', namespace: [], ownerId: 'model', kind: 'block',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    repository.definitions['block-unnamed'] = {
      id: 'block-unnamed', name: '  ', namespace: [], ownerId: 'model', kind: 'block',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    repository.relationships['26bce7fc-f3ae-4030-95a3-917a620a36a4'] = {
      id: '26bce7fc-f3ae-4030-95a3-917a620a36a4', kind: 'association', name: '',
      sourceId: 'block-a', targetId: 'block-b',
    } as any;
    const projection = buildUnifiedModelProjection({ sysml: repository, stateMachine: emptyStateMachine(), externalModels: [], revision: 1 });

    expect(projection.nodes['sysml:element:block-unnamed'].label).toBe('Block');
    expect(projection.nodes['sysml:element:block-a'].label).toBe('Source Block');
    expect(projection.nodes['sysml:element:property-a']).toMatchObject({ label: 'Part Property', secondaryLabel: ': Target Block' });
    expect(projection.nodes['sysml:element:property-a'].badges).toBeUndefined();
    expect(projection.nodes['sysml:element:property-missing']).toMatchObject({
      label: 'Part Property', secondaryLabel: ': Type', badges: [{ kind: 'warning', label: 'Unresolved type' }],
    });
    expect(projection.nodes['sysml:element:26bce7fc-f3ae-4030-95a3-917a620a36a4']).toMatchObject({
      label: 'Association', secondaryLabel: 'Source Block -> Target Block',
    });
  });

  it('resolves connector ends and item flows, using Element and Type for missing references', () => {
    const repository = createEmptyRepository();
    repository.definitions.source = {
      id: 'source', name: 'Source Block', namespace: [], ownerId: 'model', kind: 'block',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    repository.definitions.conveyed = { id: 'conveyed', name: 'Signal', namespace: [], ownerId: 'model', kind: 'interface', features: [] };
    repository.relationships.connector = {
      id: 'connector', name: '', metaclass: 'Connector', sourceId: 'source', targetId: 'missing-target',
      sourceEnd: { id: 'end-a', roleId: 'source' }, targetEnd: { id: 'end-b', roleId: 'missing-role' },
    } as any;
    (repository as any).itemFlows = {
      flow: { id: 'flow', name: '', realizingRelationshipId: 'connector', conveyedClassifierIds: ['conveyed', 'missing-type'], sourceId: 'source', targetId: 'missing-target' },
    };
    repository.usages['port-usage'] = { id: 'port-usage', name: '', kind: 'port', ownerId: 'source', definitionId: 'missing-port' };
    const projection = buildUnifiedModelProjection({ sysml: repository, stateMachine: emptyStateMachine(), externalModels: [], revision: 1 });

    expect(projection.nodes['sysml:element:connector']).toMatchObject({
      label: 'Connector', secondaryLabel: 'Source Block -> Element', badges: [{ kind: 'warning', label: 'Unresolved endpoint' }],
    });
    expect(projection.nodes['sysml:element:end-a']).toMatchObject({ label: 'Source Block', secondaryLabel: ': Source Block' });
    expect(projection.nodes['sysml:element:end-a'].badges).toBeUndefined();
    expect(projection.nodes['sysml:element:end-b']).toMatchObject({
      label: 'Element', secondaryLabel: ': Element', badges: [{ kind: 'warning', label: 'Unresolved role' }],
    });
    expect(projection.nodes['sysml:element:flow']).toMatchObject({
      label: 'Item Flow', secondaryLabel: 'Source Block -> Element : Signal, Type',
      badges: [{ kind: 'warning', label: 'Unresolved endpoint' }, { kind: 'warning', label: 'Unresolved conveyed type' }],
    });
    expect(projection.nodes['sysml:element:port-usage']).toMatchObject({ label: 'Port', secondaryLabel: '[unresolved port definition]' });
  });

  it('projects structural, behavioral, requirement, and relationship elements', () => {
    const fullRepositoryFixture: UnifiedExplorerInput = {
      sysml: {
        ...createEmptyRepository(),
        definitions: {
          'block-1': {
            id: 'block-1',
            name: 'Block1',
            namespace: ['model'],
            ownerId: 'model',
            kind: 'block',
            isAbstract: false,
            isLeaf: false,
            properties: [
              { id: 'property-1', name: 'prop1', kind: 'part', typeId: 'block-1', multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } },
            ],
            ports: [
              { id: 'port-1', name: 'port1', kind: 'proxy', typeId: 'signal', direction: 'in', isConjugated: false, multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } },
            ],
            operations: ['operation-1'],
            constraints: [],
          },
        },
        elements: {
          'block-1': { id: 'block-1', name: 'Block1', metaclass: 'Block', namespace: [], ownerId: 'pkg-root' },
          'port-1': { id: 'port-1', name: 'port1', metaclass: 'Port', namespace: [], ownerId: 'block-1', typeId: 'signal', direction: 'in', isConjugated: false, multiplicity: { lower: 1, upper: 1, ordered: false, unique: true }, portKind: 'proxyPort' },
          'property-1': { id: 'property-1', name: 'prop1', metaclass: 'PartProperty', namespace: [], ownerId: 'block-1', typeId: 'block-1', multiplicity: { lower: 1, upper: 1, ordered: false, unique: true }, aggregation: 'composite' },
          'operation-1': { id: 'operation-1', name: 'op1', metaclass: 'Operation', namespace: [], ownerId: 'block-1', parameterIds: [] },
          'transition-1': { id: 'transition-1', name: 'trans1', metaclass: 'Transition', namespace: [], ownerId: 'block-1' },
          'activity-edge-1': { id: 'activity-edge-1', name: 'edge1', metaclass: 'ControlFlow', namespace: [], ownerId: 'block-1' },
        },
        relationships: {
          'connector-1': {
            id: 'connector-1',
            name: 'connector1',
            metaclass: 'Connector',
            sourceId: 'port-1',
            targetId: 'port-2',
            sourceEnd: { id: 'connector-end-a', roleId: 'port-1' },
            targetEnd: { id: 'connector-end-b', roleId: 'port-2' },
          },
          'allocate-1': {
            id: 'allocate-1',
            name: 'allocate1',
            metaclass: 'Allocate',
            sourceId: 'block-1',
            targetId: 'subsystem-1',
          },
          'satisfy-1': {
            id: 'satisfy-1',
            name: 'satisfy1',
            metaclass: 'Satisfy',
            sourceId: 'block-1',
            targetId: 'req-1',
          },
        },
        itemFlows: {
          'item-flow-1': {
            id: 'item-flow-1',
            name: 'itemFlow1',
            realizingRelationshipId: 'connector-1',
            conveyedClassifierIds: ['signal-1'],
            sourceId: 'port-1',
            targetId: 'port-2',
          },
        },
        diagrams: {
          'diagram-2': {
            id: 'diagram-2',
            name: 'Other Diagram',
            namespace: [],
            ownerId: 'model',
            kind: 'diagram',
            diagramKind: 'bdd',
          },
        },
      } as any,
      stateMachine: emptyStateMachine(),
      externalModels: [],
      revision: 1,
      diagramPresentations: {
        'diagram-2': { elementIds: ['port-1'] },
      },
    };

    const projection = buildUnifiedModelProjection(fullRepositoryFixture);
    for (const id of ['port-1', 'property-1', 'operation-1', 'connector-1', 'connector-end-a', 'item-flow-1', 'allocate-1', 'transition-1', 'activity-edge-1', 'satisfy-1']) {
      expect(projection.nodes[`sysml:element:${id}`], id).toBeDefined();
    }
  });

  it('nests by semantic owner even when presented on another diagram', () => {
    const fullRepositoryFixture: UnifiedExplorerInput = {
      sysml: {
        ...createEmptyRepository(),
        definitions: {
          'block-1': {
            id: 'block-1',
            name: 'Block1',
            namespace: ['model'],
            ownerId: 'model',
            kind: 'block',
            isAbstract: false,
            isLeaf: false,
            properties: [],
            ports: [
              { id: 'port-1', name: 'port1', kind: 'proxy', typeId: 'signal', direction: 'in', isConjugated: false, multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } },
            ],
            operations: [],
            constraints: [],
          },
        },
        diagrams: {
          'diagram-2': {
            id: 'diagram-2',
            name: 'Other Diagram',
            namespace: [],
            ownerId: 'model',
            kind: 'diagram',
            diagramKind: 'bdd',
          },
        },
      } as any,
      stateMachine: emptyStateMachine(),
      externalModels: [],
      revision: 1,
      diagramPresentations: {
        'diagram-2': { elementIds: ['port-1'] },
      },
    };

    const projection = buildUnifiedModelProjection(fullRepositoryFixture);
    expect(projection.nodes['sysml:element:port-1'].ownerSemanticId).toBe('block-1');
    expect(projection.nodes['sysml:element:port-1'].parentNodeId).toBe('sysml:element:block-1');
  });

  it('lazily projects only expanded working set when expandedNodeIds is provided, matching full tree output', () => {
    const repository = createEmptyRepository();
    // 5 packages, each with 20 blocks
    for (let p = 0; p < 5; p++) {
      const pkgId = `pkg-${p}`;
      repository.packages[pkgId] = {
        id: pkgId, name: `Package ${p}`, namespace: ['model'], ownerId: 'model', kind: 'package',
      };
      for (let b = 0; b < 20; b++) {
        const blkId = `blk-${p}-${b}`;
        repository.definitions[blkId] = {
          id: blkId, name: `Block ${p}-${b}`, namespace: ['model', `Package ${p}`], ownerId: pkgId, kind: 'block',
          isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
        };
      }
    }

    const input = {
      sysml: repository,
      stateMachine: emptyStateMachine(),
      externalModels: [],
      revision: 1,
    };

    const fullProjection = buildUnifiedModelProjection(input);
    expect(Object.keys(fullProjection.nodes).length).toBeGreaterThan(100);

    const expanded = new Set([
      'project:model',
      'project:pillar:structural',
      'project:pillar:behavior',
      'project:pillar:parametric',
      'project:pillar:requirements',
    ]);

    const lazyProjection = buildUnifiedModelProjection({
      ...input,
      expandedNodeIds: expanded,
    });

    // In lazy projection with only pillars expanded, individual blocks inside collapsed packages must NOT be allocated
    expect(Object.keys(lazyProjection.nodes).length).toBeLessThan(20);
    // But the packages under the structural pillar must be present and marked hasChildren: true
    const structuralChildren = lazyProjection.nodes['project:pillar:structural'].childNodeIds;
    expect(structuralChildren).toEqual(fullProjection.nodes['project:pillar:structural'].childNodeIds);
    for (let p = 0; p < 5; p++) {
      const pkgNode = lazyProjection.nodes[`sysml:element:pkg-${p}`];
      expect(pkgNode).toBeDefined();
      expect(pkgNode.hasChildren).toBe(true);
    }
  });

  it('projects 50,000 entities in under 10ms with sysmlStore and expandedNodeIds', () => {
    const fixture = generateScalabilityFixture({ semanticCount: 50_000, seed: 42, topology: 'distributed' });
    const store = fromRepository(fixture.repository, fixture.coordinates, fixture.diagramPresentations);

    const expanded = new Set([
      'project:model',
      'project:pillar:structural',
      'project:pillar:behavior',
      'project:pillar:parametric',
      'project:pillar:requirements',
    ]);

    // Warm-up
    buildUnifiedModelProjection({
      sysml: fixture.repository,
      sysmlStore: store,
      stateMachine: emptyStateMachine(),
      externalModels: [],
      revision: store.revision,
      expandedNodeIds: expanded,
    });

    const t0 = performance.now();
    const projection = buildUnifiedModelProjection({
      sysml: fixture.repository,
      sysmlStore: store,
      stateMachine: emptyStateMachine(),
      externalModels: [],
      revision: store.revision,
      expandedNodeIds: expanded,
    });
    const duration = performance.now() - t0;

    expect(duration).toBeLessThan(10);
    expect(projection.roots).toEqual(['project:model']);
    // With only top-level pillars expanded, number of nodes should be small (< 100)
    expect(Object.keys(projection.nodes).length).toBeLessThan(100);

    // Expand first package
    const pkgNodeId = projection.nodes['project:pillar:structural'].childNodeIds.find(id => id.startsWith('sysml:element:pkg_'));
    if (pkgNodeId) {
      const nextExpanded = new Set([...expanded, pkgNodeId]);
      const t1 = performance.now();
      const nextProjection = buildUnifiedModelProjection({
        sysml: fixture.repository,
        sysmlStore: store,
        stateMachine: emptyStateMachine(),
        externalModels: [],
        revision: store.revision,
        expandedNodeIds: nextExpanded,
      });
      const expandDuration = performance.now() - t1;
      expect(expandDuration).toBeLessThan(10);
      expect(nextProjection.nodes[pkgNodeId].childNodeIds.length).toBeGreaterThan(0);
    }
  });
  it('lazy: a test case with only an outgoing verify relationship expands to it, and a sourceless allocation stays reachable', () => {
    const repository = createEmptyRepository();
    repository.packages.pkg = { id: 'pkg', name: 'Pkg', kind: 'package', namespace: [], ownerId: 'model' };
    repository.requirements.r1 = {
      id: 'r1', name: 'R1', namespace: [], ownerId: 'pkg', kind: 'requirement', requirementId: 'REQ-1', text: 't', status: 'draft', version: '1',
    };
    repository.verificationCases.tc1 = { id: 'tc1', name: 'TC1', kind: 'verificationCase', method: 'test', verifiesRequirementIds: [], namespace: [], ownerId: 'pkg' } as any;
    repository.relationships.ver = { id: 'ver', kind: 'verify', sourceId: 'tc1', targetId: 'r1' } as any;
    repository.relationships.alloc = { id: 'alloc', kind: 'allocate', sourceId: 'activity-node-x', targetId: 'r1' } as any;
    const base = { sysml: repository, sysmlStore: fromRepository(repository, {}, {}), stateMachine: emptyStateMachine(), externalModels: [], revision: 1 };
    const collapsed = buildUnifiedModelProjection({ ...base, expandedNodeIds: new Set(['project:model', 'project:pillar:requirements', 'project:pillar:structural', 'sysml:element:pkg']) });
    expect(collapsed.nodes['sysml:element:tc1']?.hasChildren).toBe(true);
    expect(collapsed.nodes['sysml:element:alloc']?.parentNodeId).toBe('project:pillar:structural');
    const open = buildUnifiedModelProjection({ ...base, expandedNodeIds: new Set(['project:model', 'project:pillar:requirements', 'project:pillar:structural', 'sysml:element:pkg', 'sysml:element:tc1']) });
    expect(open.nodes['sysml:element:ver']?.parentNodeId).toBe('sysml:element:tc1');
  });
  it('lists an allocation from an activity node under the Activity owning the node (lazy and full)', () => {
    const repository = createEmptyRepository();
    repository.packages.pkg = { id: 'pkg', name: 'Pkg', kind: 'package', namespace: [], ownerId: 'model' };
    repository.definitions.blk = { id: 'blk', name: 'Blk', kind: 'block', namespace: [], ownerId: 'pkg', properties: [], ports: [], operations: [] } as any;
    repository.definitions.act = {
      id: 'act', name: 'Act', kind: 'activity', namespace: [], ownerId: 'blk', nodes: [{ id: 'act_node', kind: 'action', name: 'Do' }], edges: [], partitions: [], parameters: [],
    } as any;
    repository.relationships.alloc = { id: 'alloc', kind: 'allocate', sourceId: 'act_node', targetId: 'blk' } as any;
    const base = { sysml: repository, sysmlStore: fromRepository(repository, {}, {}), stateMachine: emptyStateMachine(), externalModels: [], revision: 1 };
    const pillarOnly = buildUnifiedModelProjection({ ...base, expandedNodeIds: new Set(['project:model', 'project:pillar:structural', 'project:pillar:behavior', 'sysml:element:pkg', 'sysml:element:blk']) });
    expect(pillarOnly.nodes['sysml:element:alloc']).toBeUndefined();
    expect(pillarOnly.nodes['sysml:element:act']?.hasChildren).toBe(true);
    const lazy = buildUnifiedModelProjection({ ...base, expandedNodeIds: new Set(['project:model', 'project:pillar:structural', 'project:pillar:behavior', 'sysml:element:pkg', 'sysml:element:blk', 'sysml:element:act']) });
    expect(lazy.nodes['sysml:element:alloc']?.parentNodeId).toBe('sysml:element:act');
    const full = buildUnifiedModelProjection({ sysml: repository, stateMachine: emptyStateMachine(), externalModels: [], revision: 1 });
    expect(full.nodes['sysml:element:alloc']?.parentNodeId).toBe('sysml:element:act');
  });
});
