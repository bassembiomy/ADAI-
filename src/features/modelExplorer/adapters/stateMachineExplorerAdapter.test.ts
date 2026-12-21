import { describe, expect, it } from 'vitest';
import {
  createStateMachineExplorerAdapter,
  ensureRootStateMachineDiagram,
  projectStateMachineDiagrams,
  type StateMachineExplorerSnapshot,
  type StateMachineAdapterHarness,
} from './stateMachineExplorerAdapter';
import { hashImpact } from '../modelExplorerTypes';
import type { StateData, Layer, JunctionData, TransitionData } from '../../../types/sm_types';

function createSmHarness(initialSnapshot?: Partial<StateMachineExplorerSnapshot>): StateMachineAdapterHarness {
  let snapshot: StateMachineExplorerSnapshot = {
    states: initialSnapshot?.states ?? [],
    transitions: initialSnapshot?.transitions ?? [],
    junctions: initialSnapshot?.junctions ?? [],
    layers: initialSnapshot?.layers ?? [
      { id: 'root', name: 'Root Region', parentStateId: null, stateIds: [], transitionIds: [], junctionIds: [] },
    ],
    diagrams: initialSnapshot?.diagrams ?? [],
    revision: initialSnapshot?.revision ?? 1,
  };

  return {
    get snapshot() {
      return snapshot;
    },
    set snapshot(next) {
      snapshot = next;
    },
    getSnapshot: () => snapshot,
    onCommit: (nextSnapshot: StateMachineExplorerSnapshot, _description: string) => {
      snapshot = {
        ...nextSnapshot,
        revision: (snapshot.revision ?? 1) + 1,
      };
    },
  };
}

describe('stateMachineExplorerAdapter', () => {
  it('labels an unnamed region without its internal ID', () => {
    const id = '65cb033e-421d-41e0-b789-87931d991010';
    const harness = createSmHarness({ layers: [{ id, name: ' ', parentStateId: null, stateIds: [], transitionIds: [], junctionIds: [] }] });
    const adapter = createStateMachineExplorerAdapter(harness);
    const tree = adapter.project('containment');
    expect(tree.nodes[`sm:region:${id}`].label).toBe('Region');
  });
  it('projects regions, vertices, and transitions under their semantic owners', () => {
    const rootLayer: Layer = {
      id: 'root',
      name: 'Root Region',
      parentStateId: null,
      stateIds: ['idle'],
      transitionIds: ['t1'],
      junctionIds: [],
    };
    const idleState: StateData = {
      id: 'idle',
      name: 'Idle',
      x: 100,
      y: 100,
      width: 120,
      height: 60,
      entry: '',
      during: '',
      exit: '',
      isActive: false,
      color: '#fff',
      parentId: 'root',
      children: [],
      priority: 0,
      isParallel: false,
      regionId: 'root',
      autostart: false,
    };
    const runningState: StateData = {
      id: 'running',
      name: 'Running',
      x: 300,
      y: 100,
      width: 120,
      height: 60,
      entry: '',
      during: '',
      exit: '',
      isActive: false,
      color: '#fff',
      parentId: 'root',
      children: [],
      priority: 1,
      isParallel: false,
      regionId: 'root',
      autostart: false,
    };
    rootLayer.stateIds.push('running');
    const t1: TransitionData = {
      id: 't1',
      sourceId: 'idle',
      targetId: 'running',
      condition: 'start',
      action: '',
      afterTicks: null,
      type: 'condition',
      hasControlPoint: false,
      order: 0,
    };

    const harness = createSmHarness({
      layers: [rootLayer],
      states: [idleState, runningState],
      transitions: [t1],
    });

    const adapter = createStateMachineExplorerAdapter(harness);
    const projection = adapter.project('containment');

    expect(projection.nodes['sm:region:root']).toBeDefined();
    expect(projection.nodes['sm:region:root'].childNodeIds).toContain('sm:state:idle');
    expect(projection.nodes['sm:group:root:transitions'].childNodeIds).toContain('sm:transition:t1');
  });

  it('moves a state atomically and reports invalid connected transitions', () => {
    const rootLayer: Layer = {
      id: 'root',
      name: 'Root',
      parentStateId: null,
      stateIds: ['idle'],
      transitionIds: ['t1'],
      junctionIds: [],
    };
    const regionB: Layer = {
      id: 'region-b',
      name: 'Region B',
      parentStateId: null,
      stateIds: [],
      transitionIds: [],
      junctionIds: [],
    };
    const idleState: StateData = {
      id: 'idle',
      name: 'Idle',
      x: 100,
      y: 100,
      width: 120,
      height: 60,
      entry: '',
      during: '',
      exit: '',
      isActive: false,
      color: '#fff',
      parentId: 'root',
      children: [],
      priority: 0,
      isParallel: false,
      regionId: 'root',
      autostart: false,
    };
    const otherState: StateData = {
      id: 'other',
      name: 'Other',
      x: 300,
      y: 100,
      width: 120,
      height: 60,
      entry: '',
      during: '',
      exit: '',
      isActive: false,
      color: '#fff',
      parentId: 'root',
      children: [],
      priority: 1,
      isParallel: false,
      regionId: 'root',
      autostart: false,
    };
    rootLayer.stateIds.push('other');
    const t1: TransitionData = {
      id: 't1',
      sourceId: 'idle',
      targetId: 'other',
      condition: '',
      action: '',
      afterTicks: null,
      type: 'condition',
      hasControlPoint: false,
      order: 0,
    };

    const harness = createSmHarness({
      layers: [rootLayer, regionB],
      states: [idleState, otherState],
      transitions: [t1],
    });

    const adapter = createStateMachineExplorerAdapter(harness);
    const preflight = adapter.preflight({ type: 'move', elementIds: ['idle'], targetOwnerId: 'region-b' });
    expect(preflight.committed).toBe(false);
    expect(preflight.impact?.invalidated).toEqual(['t1']);

    const result = adapter.execute({
      type: 'move',
      elementIds: ['idle'],
      targetOwnerId: 'region-b',
      confirmedImpactHash: hashImpact(preflight.impact!),
    });
    expect(result.committed).toBe(true);
    expect(harness.snapshot!.layers.find((x: any) => x.id === 'region-b')?.stateIds).toContain('idle');
    expect(harness.snapshot!.transitions.map((t: any) => t.id)).not.toContain('t1');
  });

  it('ensures exactly one root state-machine diagram and stays idempotent', () => {
    const ensured = ensureRootStateMachineDiagram(createSmHarness().snapshot!);
    expect(ensured.diagrams).toHaveLength(1);
    expect(ensured.diagrams![0]).toMatchObject({
      id: 'adia-default-state-machine',
      name: 'Main State Machine Diagram',
      ownerId: 'root',
      contextRegionId: 'root',
    });
    expect(ensureRootStateMachineDiagram(ensured).diagrams).toHaveLength(1);
  });

  it('does not add a root default when root already owns a diagram', () => {
    const harness = createSmHarness({
      diagrams: [{ id: 'custom-sm', name: 'Custom', ownerId: 'root', contextRegionId: 'root' }],
    });
    const ensured = ensureRootStateMachineDiagram(harness.snapshot!);
    expect(ensured.diagrams!.map(diagram => diagram.id)).toEqual(['custom-sm']);
  });

  it('preserves nested-only diagrams while still adding the root default', () => {
    const harness = createSmHarness({
      layers: [
        { id: 'root', name: 'Root Region', parentStateId: null, stateIds: ['s1'], transitionIds: [], junctionIds: [] },
        { id: 'region-1', name: 'Region 1', parentStateId: 's1', stateIds: [], transitionIds: [], junctionIds: [] },
      ],
      diagrams: [{ id: 'nested-sm', name: 'Nested SM', ownerId: 'region-1', contextRegionId: 'region-1' }],
    });
    const ensured = ensureRootStateMachineDiagram(harness.snapshot!);
    expect(ensured.diagrams!.map(diagram => diagram.id)).toEqual(['nested-sm', 'adia-default-state-machine']);
    expect(ensured.diagrams![0]).toMatchObject({ ownerId: 'region-1', contextRegionId: 'region-1' });
    expect(ensured.diagrams![1]).toMatchObject({ ownerId: 'root', contextRegionId: 'root' });
  });

  it('appends root default for divergent owner/context diagram (owner-based guard)', () => {
    const harness = createSmHarness({
      diagrams: [{ id: 'divergent-sm', name: 'Divergent SM', ownerId: 'region-1', contextRegionId: 'root' }],
    });
    const ensured = ensureRootStateMachineDiagram(harness.snapshot!);
    expect(ensured.diagrams!.map(diagram => diagram.id)).toEqual(['divergent-sm', 'adia-default-state-machine']);
    expect(ensured.diagrams![1]).toMatchObject({ ownerId: 'root', contextRegionId: 'root' });
  });

  it('returns the exact new diagram ID when creating a state-machine diagram', () => {
    const harness = createSmHarness();
    const adapter = createStateMachineExplorerAdapter(harness);
    const result = adapter.execute({ type: 'createDiagram', ownerId: 'root', diagramKind: 'stateMachine' });
    expect(result.committed).toBe(true);
    const createdId = result.selectedIds![0];
    expect(harness.snapshot!.diagrams!.some(diagram => diagram.id === createdId)).toBe(true);
  });

  it('returns strictly State, the pseudostates (Initial, Final State, Choice, Junction) and X-Bridges State as creatable children for regions', () => {
    const harness = createSmHarness();
    const adapter = createStateMachineExplorerAdapter(harness);

    const caps = adapter.capabilities(['root']);
    const createCaps = caps.filter(c => c.kind === 'createElement').map(c => c.elementKind);
    expect(createCaps).toEqual(['state', 'initial', 'final', 'choice', 'junction', 'xBridgesState']);
  });

  it('creates an X-Bridges state with isXBridges: true', () => {
    const harness = createSmHarness();
    const adapter = createStateMachineExplorerAdapter(harness);

    const res = adapter.execute({
      type: 'createElement',
      ownerId: 'root',
      elementKind: 'xBridgesState',
    });

    expect(res.committed).toBe(true);
    expect(harness.snapshot!.states).toHaveLength(1);
    expect(harness.snapshot!.states[0]).toMatchObject({
      isXBridges: true,
      parentId: 'root',
      regionId: null,
    });
  });

  it('creates a state like the canvas does: in its region, without a region label', () => {
    const harness = createSmHarness();
    const adapter = createStateMachineExplorerAdapter(harness);
    expect(adapter.execute({ type: 'createElement', ownerId: 'root', elementKind: 'state', name: 'Idle' }).committed).toBe(true);
    expect(harness.snapshot!.states[0]).toMatchObject({ name: 'Idle', parentId: 'root', regionId: null });
  });

  it('sets autostart and priority like the canvas: first state starts the region, priority steps by 10', () => {
    const harness = createSmHarness();
    const adapter = createStateMachineExplorerAdapter(harness);
    for (const name of ['A', 'B', 'C']) adapter.execute({ type: 'createElement', ownerId: 'root', elementKind: 'state', name });
    const [a, b, c] = harness.snapshot!.states;
    expect([a.autostart, b.autostart, c.autostart]).toEqual([true, false, false]);
    expect([a.priority, b.priority, c.priority]).toEqual([10, 20, 30]);
  });

  it('numbers a new transition after the source\'s outgoing transitions, like the canvas', () => {
    const harness = createSmHarness();
    const adapter = createStateMachineExplorerAdapter(harness);
    for (const name of ['A', 'B']) adapter.execute({ type: 'createElement', ownerId: 'root', elementKind: 'state', name });
    const [a, b] = harness.snapshot!.states;
    const make = (from: string, to: string) => adapter.execute({ type: 'createRelationship', relationshipKind: 'transition', sourceId: from, targetId: to } as any);
    make(a.id, b.id);
    make(b.id, a.id);
    make(a.id, b.id);
    make(a.id, a.id);
    expect(harness.snapshot!.transitions.map(t => [t.sourceId === a.id ? 'A' : 'B', t.order])).toEqual([['A', 0], ['B', 0], ['A', 1], ['A', 2]]);
  });

  it('creates a junction with the canvas defaults', () => {
    const harness = createSmHarness();
    const adapter = createStateMachineExplorerAdapter(harness);
    adapter.execute({ type: 'createElement', ownerId: 'root', elementKind: 'junction' });
    expect(harness.snapshot!.junctions[0]).toMatchObject({ name: 'J1', color: '#ff9900', parentId: null, type: 'junction', autostart: false });
  });

  it('offers Add Region on a state that already has one (orthogonal state, UML 2.5.1 §14.2.3.4.3)', () => {
    const harness = createSmHarness();
    const adapter = createStateMachineExplorerAdapter(harness);
    adapter.execute({ type: 'createElement', ownerId: 'root', elementKind: 'state', name: 'P' });
    const p = harness.snapshot!.states[0];
    const region = () => adapter.capabilities([p.id]).find(c => c.id === 'create:region')!;
    expect(region().enabled).toBe(true);
    expect(adapter.execute({ type: 'createElement', ownerId: p.id, elementKind: 'region' }).committed).toBe(true);
    expect(region().enabled).toBe(true);
    expect(region().label).toBe('Add Region');
    expect(adapter.execute({ type: 'createElement', ownerId: p.id, elementKind: 'region' }).committed).toBe(true);
    expect(harness.snapshot!.layers.filter(l => l.parentStateId === p.id)).toHaveLength(2);
  });

});

describe('projectStateMachineDiagrams', () => {
  const layers: Layer[] = [{ id: 'root', name: 'Root', parentStateId: null, stateIds: [], transitionIds: [], junctionIds: [] }];
  const main = { id: 'adia-default-state-machine', name: 'Main', ownerId: 'root', contextRegionId: 'root' };
  const extra = { id: 'extra', name: 'Extra', ownerId: 'root', contextRegionId: 'root' };

  it('keeps user diagrams with the default one, and nothing when only the default exists', () => {
    expect(projectStateMachineDiagrams([main, extra], layers)).toEqual([main, extra]);
    expect(projectStateMachineDiagrams([main], layers)).toEqual([]);
    expect(projectStateMachineDiagrams(undefined, layers)).toEqual([]);
  });

  it('drops malformed, duplicate and region-less records', () => {
    expect(projectStateMachineDiagrams([extra, extra, null, { id: 'x' }, { ...extra, id: 'gone', contextRegionId: 'r9' }], layers)).toEqual([extra]);
  });
});

describe('deleting the state machine and its diagrams', () => {
  const machine = () => createSmHarness({
    states: [{ id: 's1', name: 'S1', parentId: 'root', children: ['r1'] } as unknown as StateData],
    junctions: [{ id: 'j1', name: 'J1' } as unknown as JunctionData],
    transitions: [{ id: 't1', sourceId: 'j1', targetId: 's1' } as unknown as TransitionData],
    layers: [
      { id: 'root', name: 'Root', parentStateId: null, stateIds: ['s1'], transitionIds: ['t1'], junctionIds: ['j1'] },
      { id: 'r1', name: 'R1', parentStateId: 's1', stateIds: [], transitionIds: [], junctionIds: [] },
    ],
    diagrams: [
      { id: 'adia-default-state-machine', name: 'Main', ownerId: 'root', contextRegionId: 'root' },
      { id: 'extra', name: 'Extra', ownerId: 'root', contextRegionId: 'root' },
      { id: 'nested', name: 'Nested', ownerId: 'r1', contextRegionId: 'r1' },
    ],
  });

  it('empties the machine but keeps its root region, so elements can be created again', () => {
    const harness = machine();
    const adapter = createStateMachineExplorerAdapter(harness);
    expect(adapter.execute({ type: 'delete', elementIds: ['sm:machine:main', 'root', 's1'] }).committed).toBe(true);
    const after = harness.getSnapshot();
    expect([after.states, after.junctions, after.transitions]).toEqual([[], [], []]);
    expect(after.layers).toEqual([{ id: 'root', name: 'Root', parentStateId: null, stateIds: [], transitionIds: [], junctionIds: [] }]);
    expect(after.diagrams?.map(d => d.id)).toEqual(['adia-default-state-machine', 'extra']);
    expect(adapter.capabilities(['sm:machine:main']).find(c => c.kind === 'delete')?.enabled).toBe(false);

    const created = adapter.execute({ type: 'createElement', ownerId: 'root', elementKind: 'state' });
    expect(harness.getSnapshot().layers[0].stateIds).toEqual(created.selectedIds);
  });

  it('renames and deletes a diagram without touching the model, and never deletes the default one', () => {
    const harness = machine();
    const adapter = createStateMachineExplorerAdapter(harness);
    adapter.execute({ type: 'rename', elementId: 'extra', name: 'Modes' });
    expect(harness.getSnapshot().diagrams?.[1].name).toBe('Modes');
    adapter.execute({ type: 'delete', elementIds: ['extra', 'adia-default-state-machine'] });
    expect(harness.getSnapshot().diagrams?.map(d => d.id)).toEqual(['adia-default-state-machine', 'nested']);
    expect(harness.getSnapshot().states).toHaveLength(1);
  });

  it('drops the diagram of a region deleted with its state', () => {
    const harness = machine();
    createStateMachineExplorerAdapter(harness).execute({ type: 'delete', elementIds: ['s1'] });
    expect(harness.getSnapshot().diagrams?.map(d => d.id)).toEqual(['adia-default-state-machine', 'extra']);
  });
});
