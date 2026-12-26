/**
 * The ADIA editor's own operations for the State Machine, the Variables panel and the HMI Dashboard,
 * for model build scripts. Nothing is written as raw project data:
 *
 *   states, regions, transitions, renames  -> the State Machine model-explorer adapter (its commands)
 *   state / transition properties          -> only the fields the State and Transition panels edit,
 *                                             with the panel's AutoStart rule (one per region, all parallel states)
 *   variables                              -> the Variables panel's "Add" (name rule, unique name, initial value)
 *   HMI widgets                            -> the HMI Dashboard's palette (createHmiComponent) and the fields its
 *                                             Properties panel edits
 */
import { createStateMachineExplorerAdapter, ensureRootStateMachineDiagram } from '../../src/features/modelExplorer/adapters/stateMachineExplorerAdapter';
import type { ModelExplorerCommand } from '../../src/features/modelExplorer/modelExplorerTypes';
import type { StateMachineExplorerSnapshot } from '../../src/utils/stateMachine/smStatePruner';
import type { StateData, TransitionData, VariableDef, VariableType } from '../../src/types/sm_types';
import { validateInitialValue } from '../../src/utils/stateMachineCodeGenerator';
import { createHmiComponent } from '../../src/features/hmi/hmiCatalog';
import { applyAutostartEdit } from '../../src/utils/stateMachine/smOrthogonalRegions';
import type { HmiComponent, HmiComponentType } from '../../src/types/sysml_types';
import { applyStateHistoryChange, type StateHistoryType } from '../../src/utils/stateMachine/smHistoryRegion';
import { createXBBoundaryMapping, listXBBoundaryTargets, pruneXBBoundaryMappings, syncXBBoundaryNodeMetadata } from '../../src/utils/stateMachine/xbBoundaryMappings';
import type { XBMappingV1 } from '../../src/utils/stateMachine/xbModel';
import { BLOCK_LIBRARY } from '../../src/engine/xbridges/BlockDefinitions';
import { addEdge } from '@xyflow/react';

/** State panel fields, plus the geometry a state gets by moving / resizing it on the canvas. */
const STATE_FIELDS = ['name', 'entry', 'during', 'exit', 'autostart', 'historyType', 'internalTransitions', 'isParallel',
  'isSafeState', 'isTerminalState', 'priority', 'regionId', 'x', 'y', 'width', 'height'] as const;
export type StatePanelEdit = Partial<Pick<StateData, typeof STATE_FIELDS[number]>>;
/** Transition panel fields. */
const TRANSITION_FIELDS = ['condition', 'action', 'type', 'afterTicks', 'order', 'isInternal', 'name', 'trigger'] as const;
export type TransitionPanelEdit = Partial<Pick<TransitionData, typeof TRANSITION_FIELDS[number]>>;

const only = <T extends object>(patch: T, fields: readonly string[], what: string): T => {
  const extra = Object.keys(patch).filter(key => !fields.includes(key));
  if (extra.length) throw new Error(`${what}: ${extra.join(', ')} cannot be edited in the editor`);
  return patch;
};

export function createStateMachineEditor() {
  let snapshot: StateMachineExplorerSnapshot = ensureRootStateMachineDiagram({
    states: [], transitions: [], junctions: [], diagrams: [], revision: 1,
    // a new project's root region
    layers: [{ id: 'root', name: 'Root', parentStateId: null, stateIds: [], transitionIds: [], junctionIds: [] }],
  });
  const adapter = createStateMachineExplorerAdapter({
    getSnapshot: () => snapshot,
    onCommit: next => { snapshot = { ...next, revision: (snapshot.revision ?? 1) + 1 }; },
  });
  const execute = (command: ModelExplorerCommand): string => {
    const result = adapter.execute(command);
    if (!result.committed) throw new Error(`${command.type} refused: ${JSON.stringify(result.diagnostics)}`);
    return result.selectedIds?.[0] ?? '';
  };
  const rename = (id: string, name: string) => execute({ type: 'rename', elementId: id, name });

  const editState = (id: string, edit: StatePanelEdit) => {
    only(edit, STATE_FIELDS, 'state');
    if (!snapshot.states.some(s => s.id === id)) throw new Error(`no state ${id}`);
    const states = snapshot.states.map(s => s.id === id ? { ...s, ...edit } : s);
    // the panel keeps one AutoStart state per region, except among parallel states
    snapshot = { ...snapshot, states: edit.autostart ? applyAutostartEdit(states, id, true) : states };
  };
  const editTransition = (id: string, edit: TransitionPanelEdit) => {
    only(edit, TRANSITION_FIELDS, 'transition');
    if (!snapshot.transitions.some(t => t.id === id)) throw new Error(`no transition ${id}`);
    snapshot = { ...snapshot, transitions: snapshot.transitions.map(t => t.id === id ? { ...t, ...edit } : t) };
  };

  /** State panel "History" (App.tsx setStateHistory): the history junction of the state's own region, then historyType. */
  const setHistory = (stateId: string, history: Exclude<StateHistoryType, 'none'>): string => {
    const state = snapshot.states.find(s => s.id === stateId);
    if (!state) throw new Error(`no state ${stateId}`);
    const next = applyStateHistoryChange(
      { layers: snapshot.layers, junctions: snapshot.junctions, transitions: snapshot.transitions },
      { id: state.id, name: state.name }, history,
      { newLayerId: crypto.randomUUID(), newJunctionId: crypto.randomUUID() }, { x: 60, y: 60 }, '#ff9900',
    );
    snapshot = {
      ...snapshot, layers: next.layers, junctions: next.junctions, transitions: next.transitions,
      states: snapshot.states.map(s => s.id === stateId ? { ...s, historyType: history } : s),
    };
    const region = next.layers.find(l => l.parentStateId === stateId);
    const junction = next.junctions.find(j => region?.junctionIds.includes(j.id) && (j.type === 'history' || j.type === 'deep-history'));
    if (!junction) throw new Error(`no history junction for ${state.name}`);
    return junction.id;
  };
  /** The X-Bridges canvas Save (App handleXBridgesSave): nodes, edges and the pruned boundary mappings of the state. */
  const commitXBridges = (stateId: string, nodes: any[], edges: any[], mappings: readonly XBMappingV1[]) => {
    const state = snapshot.states.find(s => s.id === stateId);
    if (!state?.isXBridges) throw new Error(`no X-Bridges state ${stateId}`);
    const pruned = pruneXBBoundaryMappings(mappings, nodes);
    snapshot = {
      ...snapshot,
      states: snapshot.states.map(s => s.id === stateId
        ? { ...s, xBridgesModel: { ...s.xBridgesModel, nodes, edges, mappings: Array.from(pruned) } as StateData['xBridgesModel'] }
        : s),
    };
  };

  return {
    /** "New X-Bridges State" in a region. */
    createXBridgesState: (regionId: string, name: string) => execute({ type: 'createElement', ownerId: regionId, elementKind: 'xBridgesState', name }),
    setHistory,
    commitXBridges,
    /** "New State" in a region; the name is typed in the dialog. */
    createState: (regionId: string, name: string) => execute({ type: 'createElement', ownerId: regionId, elementKind: 'state', name }),
    /** "New Region" on a state, renamed after the state as the canvas names the region it opens. */
    createRegion: (stateId: string, name: string) => {
      const id = execute({ type: 'createElement', ownerId: stateId, elementKind: 'region' });
      rename(id, name);
      return id;
    },
    /** "Transition" from a state to a state. */
    createTransition: (sourceId: string, targetId: string) =>
      execute({ type: 'createRelationship', relationshipKind: 'transition', sourceId, targetId }),
    rename,
    editState,
    editTransition,
    get snapshot() { return snapshot; },
  };
}

/** The Variables panel: name, type, initial value, then "Add". */
export function createVariablesPanel() {
  const variables: VariableDef[] = [];
  const parse = (type: VariableType, value: string): number | boolean => type === 'bool' ? value === 'true' : Number(value);
  return {
    add(name: string, type: VariableType, initialValue: string) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) throw new Error(`invalid variable name ${name}`);
      if (variables.some(v => v.name === name)) throw new Error(`variable ${name} already exists`);
      if (validateInitialValue({ type, initialValue }) === null) throw new Error(`invalid initial value ${initialValue} for ${name}`);
      const variable: VariableDef = {
        id: crypto.randomUUID(), name, type, overflowPolicy: 'saturate', initialValue,
        currentValue: parse(type, initialValue), visibleInScope: true,
      };
      variables.push(variable);
      return variable;
    },
    idOf(name: string) {
      const found = variables.find(v => v.name === name);
      if (!found) throw new Error(`no variable ${name}`);
      return found.id;
    },
    variables,
  };
}

/** HMI Dashboard Properties panel fields (and the canvas drag / resize). */
const HMI_FIELDS = ['name', 'variableId', 'x', 'y', 'width', 'height', 'min', 'max', 'step', 'precision', 'alarmThreshold', 'activeValue',
  'inactiveValue', 'unit', 'text', 'imageUrl', 'iconEmoji', 'targetValue', 'oledTitle', 'oledModeNames', 'color', 'writable', 'stateId',
  'command', 'parentId', 'tabId', 'variableIds', 'options', 'tabs', 'encoderValues', 'hybridValues', 'soundType'] as const;
export type HmiPanelEdit = Partial<Pick<HmiComponent, typeof HMI_FIELDS[number]>>;

export function createHmiDashboard() {
  const components: HmiComponent[] = [];
  return {
    /** A palette entry, then its properties. */
    add(type: HmiComponentType, edit: HmiPanelEdit) {
      only(edit, HMI_FIELDS, `HMI ${type}`);
      const component = { ...createHmiComponent(type, crypto.randomUUID()), ...edit };
      for (const key of ['x', 'y', 'width', 'height'] as const) {
        component[key] = Math.max(key === 'width' || key === 'height' ? 40 : 0, component[key]);
      }
      components.push(component);
      return component.id;
    },
    components,
  };
}

/** The X-Bridges canvas of one state: palette drop, wire, Inport / Outport variable mapping, Save. */
export function createXBridgesCanvas(editor: ReturnType<typeof createStateMachineEditor>) {
  const nodes: any[] = [];
  let edges: any[] = [];
  const mappings: XBMappingV1[] = [];
  return {
    /** XbridgesWorkspace onDrop; `params` are the block Properties panel fields, `parentId` the subsystem that is open. */
    addBlock(type: string, id: string, x: number, y: number, params: Record<string, unknown> = {}, parentId?: string) {
      const factory = (BLOCK_LIBRARY as Record<string, (id: string, params: Record<string, unknown>) => any>)[type];
      if (!factory) throw new Error(`no X-Bridges block ${type}`);
      const def = factory(id, params);
      nodes.push({ id: def.id, type: 'xblock', position: { x, y }, data: { ...def, parentId, selected: false } });
      return def.id as string;
    },
    /** The workspace gives a Subsystem the ports of the Inport and Outport blocks inside it (its port synchronization). */
    syncSubsystemPorts() {
      const ports = (parent: string, type: string, direction: string, position: string) => nodes
        .filter(n => n.data.parentId === parent && n.data.type === type)
        .sort((a, b) => (a.data.params.port_index || 0) - (b.data.params.port_index || 0))
        .map(n => ({ id: n.id, name: n.data.params.name, type: n.data.params.data_type || 'auto', direction, value: 0, position }));
      for (const node of nodes) {
        if (node.data.type !== 'Subsystem') continue;
        node.data = { ...node.data, label: node.data.params.name, inputs: ports(node.id, 'Inport', 'input', 'left'), outputs: ports(node.id, 'Outport', 'output', 'right') };
      }
    },
    /** XbridgesWorkspace onConnect. */
    connect(source: string, sourceHandle: string, target: string, targetHandle: string) {
      edges = addEdge({ source, sourceHandle, target, targetHandle, type: 'smoothstep', animated: false, style: { stroke: '#4caf50', strokeWidth: 3 } } as never, edges);
    },
    /** State panel "+ Input" / "+ Output". */
    map(direction: 'in' | 'out', variableId: string, blockId: string) {
      const target = listXBBoundaryTargets(nodes, direction).find(t => t.blockId === blockId);
      if (!target) throw new Error(`no ${direction} boundary ${blockId}`);
      mappings.push(createXBBoundaryMapping(variableId, target));
    },
    // the canvas persists the nodes with the mapped variable written into each boundary block (persistWorkspace)
    commit: (stateId: string) => editor.commitXBridges(stateId, syncXBBoundaryNodeMetadata(nodes, mappings), edges, mappings),
  };
}
