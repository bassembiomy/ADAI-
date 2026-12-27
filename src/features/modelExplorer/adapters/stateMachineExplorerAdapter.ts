import type {
  ModelExplorerAdapter,
  ModelTreeProjection,
  ModelTreeNode,
  ExplorerCapability,
  ModelExplorerCommand,
  ExplorerCommandResult,
  ExplorerView,
  ExplorerDiagnostic,
} from '../modelExplorerTypes';
import { hashImpact } from '../modelExplorerTypes';
import { sysmlObjectLabel } from '../../sysml/sysmlDisplayLabel';
import {
  getElementKindLabel,
  getRelationshipKindLabel,
} from '../modelExplorerCapabilities';
import { generateId, generateUniqueName } from './modelExplorerFactories';
import { copyOwnershipForest, remapClipboardPayload } from '../modelExplorerClipboard';
import type {
  StateData,
  Layer,
  JunctionData,
  TransitionData,
  StateMachineDiagramData,
  PseudostateKind,
} from '../../../types/sm_types';
import { checkTransitionEndpoints } from '../../../utils/stateMachine/smPseudostateRules';
import { MAIN_STATE_MACHINE_ID, createRootRegion } from '../../../utils/stateMachine/smRootRegion';
import {
  type StateMachineExplorerSnapshot,
  analyzeStateMove,
  moveStateMachineElements,
  pruneMultipleStatesHierarchy,
} from '../../../utils/stateMachine/smStatePruner';

export { type StateMachineExplorerSnapshot };

export const ROOT_STATE_MACHINE_DIAGRAM_ID = 'adia-default-state-machine';

/**
 * Guarantees the Behavior default State Machine Diagram metadata. Adds exactly
 * one `{ id: 'adia-default-state-machine', ownerId: 'root', contextRegionId: 'root' }`
 * record only when no diagram is owned by root; otherwise returns the
 * snapshot untouched so user diagrams are preserved. Idempotent.
 */
export function ensureRootStateMachineDiagram(
  snapshot: StateMachineExplorerSnapshot,
): StateMachineExplorerSnapshot {
  const diagrams = snapshot.diagrams ?? [];
  const rootOwnsDiagram = diagrams.some(diagram => diagram.ownerId === 'root');
  if (rootOwnsDiagram) return snapshot;
  return {
    ...snapshot,
    diagrams: [
      ...diagrams,
      {
        id: ROOT_STATE_MACHINE_DIAGRAM_ID,
        name: 'Main State Machine Diagram',
        ownerId: 'root',
        contextRegionId: 'root',
      },
    ],
  };
}

/**
 * The state-machine diagrams a project file holds, for saving and for reading back: well-formed records whose region
 * exists. Empty when only the default diagram is there, which every project gets on its own.
 */
export function projectStateMachineDiagrams(diagrams: unknown, layers: readonly Layer[]): StateMachineDiagramData[] {
  if (!Array.isArray(diagrams)) return [];
  const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
  const seen = new Set<string>();
  const valid = diagrams.filter((d): d is StateMachineDiagramData => {
    if (!d || !isText(d.id) || !isText(d.name) || !isText(d.ownerId) || seen.has(d.id)) return false;
    if (d.contextRegionId !== 'root' && !layers.some(layer => layer.id === d.contextRegionId)) return false;
    seen.add(d.id);
    return true;
  });
  return valid.some(d => d.id !== ROOT_STATE_MACHINE_DIAGRAM_ID) ? valid : [];
}

export interface StateMachineAdapterHarness {
  getSnapshot: () => StateMachineExplorerSnapshot;
  onCommit: (nextSnapshot: StateMachineExplorerSnapshot, description: string) => void;
  snapshot?: StateMachineExplorerSnapshot;
}

const STATE_MACHINE_CHILDREN: Record<string, readonly string[]> = {
  stateMachine: ['region'],
  region: [
    'state',
    // UML 2.5.1 §14.5.6 pseudostates and §14.5.4 FinalState (Cameo palette: Initial, Final State, Choice, Junction).
    'initial',
    'final',
    'choice',
    'junction',
    'xBridgesState',
  ],
  state: ['region'],
};

export function createStateMachineExplorerAdapter(harness: StateMachineAdapterHarness): ModelExplorerAdapter {
  const getSnapshot = (): StateMachineExplorerSnapshot => {
    if (typeof harness.getSnapshot === 'function') {
      return harness.getSnapshot();
    }
    if (harness.snapshot) {
      return harness.snapshot;
    }
    throw new Error('StateMachineExplorerAdapter: Harness must provide getSnapshot() or .snapshot');
  };

  const commitSnapshot = (nextSnapshot: StateMachineExplorerSnapshot, description: string) => {
    if (typeof harness.onCommit === 'function') {
      harness.onCommit(nextSnapshot, description);
    } else if (harness.snapshot) {
      harness.snapshot = {
        ...nextSnapshot,
        revision: (harness.snapshot.revision ?? 1) + 1,
      };
    }
  };

  const getStateMachineElement = (id: string, snapshot: StateMachineExplorerSnapshot) => {
    return (
      snapshot.states.find(s => s.id === id) ||
      snapshot.layers.find(l => l.id === id) ||
      snapshot.junctions.find(j => j.id === id) ||
      snapshot.transitions.find(t => t.id === id)
    );
  };

  const getStateMachineDescendants = (id: string, snapshot: StateMachineExplorerSnapshot): any[] => {
    const descendants: any[] = [];
    const queue = [id];
    while (queue.length > 0) {
      const curId = queue.shift()!;
      const layer = snapshot.layers.find(l => l.id === curId);
      if (layer) {
        for (const sId of layer.stateIds) {
          const s = snapshot.states.find(x => x.id === sId);
          if (s) { descendants.push(s); queue.push(s.id); }
        }
        for (const jId of layer.junctionIds) {
          const j = snapshot.junctions.find(x => x.id === jId);
          if (j) descendants.push(j);
        }
        for (const tId of layer.transitionIds) {
          const t = snapshot.transitions.find(x => x.id === tId);
          if (t) descendants.push(t);
        }
      }
      const state = snapshot.states.find(s => s.id === curId);
      if (state) {
        for (const l of snapshot.layers) {
          if (l.id !== curId && (l.parentStateId === curId || (state.children && state.children.includes(l.id)))) {
            descendants.push(l);
            queue.push(l.id);
          }
        }
      }
    }
    return descendants;
  };

  return {
    domain: 'stateMachine',

    getRevision(): number {
      return getSnapshot().revision ?? 1;
    },

    project(view: ExplorerView, contextId?: string): ModelTreeProjection {
      const snapshot = getSnapshot();
      const nodes: Record<string, ModelTreeNode> = {};
      const roots: string[] = [];

      const registerNode = (node: ModelTreeNode) => {
        nodes[node.nodeId] = node;
        if (node.parentNodeId && nodes[node.parentNodeId]) {
          const parent = nodes[node.parentNodeId];
          if (!parent.childNodeIds.includes(node.nodeId)) {
            parent.childNodeIds.push(node.nodeId);
            parent.hasChildren = true;
          }
        }
      };

      // Find root layer
      const rootLayer =
        snapshot.layers.find(l => l.id === 'root') ||
        snapshot.layers.find(l => !l.parentStateId) ||
        snapshot.layers[0];

      if (!rootLayer) {
        return { roots: [], nodes: {}, revision: snapshot.revision ?? 1 };
      }

      // Recursive region projector
      const projectRegion = (layer: Layer, parentNodeId: string | null) => {
        const regionNodeId = `sm:region:${layer.id}`;
        if (!parentNodeId) {
          roots.push(regionNodeId);
        }

        registerNode({
          nodeId: regionNodeId,
          semanticId: layer.id,
          domain: 'stateMachine',
          kind: 'region',
          label: sysmlObjectLabel(layer, layer.id === 'root' ? 'Root Region' : 'Region'),
          parentNodeId,
          childNodeIds: [],
          hasChildren: false,
        });

        // 1. Child states
        for (const stateId of (layer.stateIds ?? [])) {
          const state = snapshot.states.find(s => s.id === stateId);
          if (!state) continue;
          const stateNodeId = `sm:state:${state.id}`;

          registerNode({
            nodeId: stateNodeId,
            semanticId: state.id,
            domain: 'stateMachine',
            kind: 'state',
            label: state.name,
            parentNodeId: regionNodeId,
            childNodeIds: [],
            hasChildren: false,
          });

          // Sub-regions under composite state
          const childLayers = snapshot.layers.filter(l => l.parentStateId === state.id);
          for (const childLayer of childLayers) {
            projectRegion(childLayer, stateNodeId);
          }
        }

        // 2. Child junctions / pseudostates
        for (const junctionId of (layer.junctionIds ?? [])) {
          const junction = snapshot.junctions.find(j => j.id === junctionId);
          if (!junction) continue;
          const jNodeId = `sm:junction:${junction.id}`;

          registerNode({
            nodeId: jNodeId,
            semanticId: junction.id,
            domain: 'stateMachine',
            kind: junction.type ?? 'junction',
            label: junction.name || getElementKindLabel(junction.type ?? 'junction'),
            parentNodeId: regionNodeId,
            childNodeIds: [],
            hasChildren: false,
          });
        }

        // 3. Child transitions
        if (layer.transitionIds && layer.transitionIds.length > 0) {
          const transGroupId = `sm:group:${layer.id}:transitions`;
          registerNode({
            nodeId: transGroupId,
            semanticId: layer.id,
            domain: 'stateMachine',
            kind: 'group',
            label: 'Transitions',
            parentNodeId: regionNodeId,
            childNodeIds: [],
            hasChildren: true,
          });

          for (const transId of layer.transitionIds) {
            const trans = snapshot.transitions.find(t => t.id === transId);
            if (!trans) continue;
            const source = snapshot.states.find(s => s.id === trans.sourceId) || snapshot.junctions.find(j => j.id === trans.sourceId);
            const target = snapshot.states.find(s => s.id === trans.targetId) || snapshot.junctions.find(j => j.id === trans.targetId);
            const sourceName = source?.name ?? trans.sourceId;
            const targetName = target?.name ?? trans.targetId;

            const triggerText = trans.trigger
              ? (trans.trigger.signalId ?? trans.trigger.operationId ?? trans.trigger.expression ?? trans.trigger.kind)
              : '';
            const behaviour = `${triggerText}${trans.condition ? ` [${trans.condition}]` : ''}${trans.conditionAction ? ` {${trans.conditionAction}}` : ''}${trans.action ? ` / ${trans.action}` : ''}`.trim();
            const transLabel = trans.name?.trim() || behaviour || 'Transition';
            registerNode({
              nodeId: `sm:transition:${trans.id}`,
              semanticId: trans.id,
              domain: 'stateMachine',
              kind: 'transition',
              label: transLabel,
              secondaryLabel: `${sourceName} → ${targetName}`,
              parentNodeId: transGroupId,
              childNodeIds: [],
              hasChildren: false,
            });
          }
        }

        // 4. Child diagrams
        const regionDiagrams = (snapshot.diagrams ?? []).filter(d => d.contextRegionId === layer.id || d.ownerId === layer.id);
        for (const diag of regionDiagrams) {
          registerNode({
            nodeId: `sm:diagram:${diag.id}`,
            semanticId: diag.id,
            domain: 'stateMachine',
            kind: 'diagram',
            label: diag.name,
            secondaryLabel: '[State Machine]',
            parentNodeId: regionNodeId,
            childNodeIds: [],
            hasChildren: false,
          });
        }
      };

      projectRegion(rootLayer, null);

      return {
        roots,
        nodes,
        revision: snapshot.revision ?? 1,
      };
    },

    capabilities(elementIds: readonly string[], activeDiagramId?: string): ExplorerCapability[] {
      const snapshot = getSnapshot();
      const caps: ExplorerCapability[] = [];

      if (elementIds.length === 0) return caps;

      if (elementIds.length === 1) {
        const id = elementIds[0];
        const isLayer = snapshot.layers.some(l => l.id === id);
        const isState = snapshot.states.some(s => s.id === id);
        const junction = snapshot.junctions.find(j => j.id === id);
        const isTransition = snapshot.transitions.some(t => t.id === id);

        const kind = isLayer ? 'region' : isState ? 'state' : junction ? (junction.type ?? 'junction') : isTransition ? 'transition' : 'unknown';

        const allowedChildren = STATE_MACHINE_CHILDREN[kind] ?? [];
        for (const childKind of allowedChildren) {
          // UML 2.5.1 §14.2.3.4.3: a state may own several regions (orthogonal state); Cameo "Add Region".
          const hasInitial = childKind === 'initial' && kind === 'region'
            && snapshot.junctions.some(j => j.type === 'initial' && (snapshot.layers.find(l => l.id === id)?.junctionIds ?? []).includes(j.id));
          caps.push({
            id: `create:${childKind}`,
            kind: 'createElement',
            label: childKind === 'region' && kind === 'state' && snapshot.layers.some(l => l.parentStateId === id) ? 'Add Region' : getElementKindLabel(childKind),
            enabled: !hasInitial,
            ...(hasInitial ? { reason: 'A region has at most one initial pseudostate.' } : {}),
            elementKind: childKind,
          });
        }

        if (kind === 'state' || kind === 'region') {
          caps.push({
            id: 'createDiagram:stateMachine',
            kind: 'createDiagram',
            label: 'State Machine Diagram',
            enabled: true,
            elementKind: 'stateMachine',
          });
        }

        if (kind === 'state' || junction) {
          caps.push({
            id: 'rel:transition:outgoing',
            kind: 'createRelationship',
            label: 'Transition',
            enabled: true,
            relationshipKind: 'transition',
            direction: 'outgoing',
          });
          caps.push({
            id: 'rel:transition:incoming',
            kind: 'createRelationship',
            label: 'Incoming Transition',
            enabled: true,
            relationshipKind: 'transition',
            direction: 'incoming',
          });
        }

        // The project's state machine stays under Behavior: deleting it empties it.
        const isMachine = id === MAIN_STATE_MACHINE_ID;
        const isRoot = id === 'root' || isMachine;
        caps.push({
          id: 'rename',
          kind: 'rename',
          label: 'Rename',
          enabled: !isRoot,
        });
        caps.push({
          id: 'move',
          kind: 'move',
          label: 'Move',
          enabled: !isRoot && kind !== 'transition',
        });
        caps.push({
          id: 'delete',
          kind: 'delete',
          label: 'Delete',
          enabled: isMachine ? snapshot.states.length + snapshot.junctions.length > 0 : !isRoot,
        });
        caps.push({
          id: 'copy',
          kind: 'copy',
          label: 'Copy',
          enabled: !isRoot,
        });
        caps.push({
          id: 'duplicate',
          kind: 'duplicate',
          label: 'Duplicate',
          enabled: !isRoot && kind !== 'region',
        });

        return caps;
      }

      caps.push({
        id: 'move',
        kind: 'move',
        label: 'Move',
        enabled: !elementIds.includes('root'),
      });
      caps.push({
        id: 'delete',
        kind: 'delete',
        label: 'Delete',
        enabled: !elementIds.includes('root'),
      });
      caps.push({
        id: 'copy',
        kind: 'copy',
        label: 'Copy',
        enabled: !elementIds.includes('root'),
      });

      return caps;
    },

    preflight(command: ModelExplorerCommand): ExplorerCommandResult {
      const snapshot = getSnapshot();
      const revision = snapshot.revision ?? 1;
      const diagnostics: ExplorerDiagnostic[] = [];

      switch (command.type) {
        case 'move': {
          const impactResult = analyzeStateMove(snapshot, command.elementIds, command.targetOwnerId);
          if (!impactResult.valid) {
            diagnostics.push({
              code: 'INVALID_MOVE',
              severity: 'error',
              message: impactResult.reason ?? 'Cannot perform state move',
            });
            return { committed: false, revision, diagnostics };
          }

          if (impactResult.invalid.length > 0) {
            const impact = {
              descendants: [],
              relationships: [],
              presentations: [],
              invalidated: impactResult.invalid,
            };
            if (command.confirmedImpactHash !== hashImpact(impact)) {
              return {
                committed: false,
                revision,
                diagnostics: [],
                impact,
              };
            }
          }

          return { committed: false, revision, diagnostics: [] };
        }

        case 'createElement': {
          const layer = snapshot.layers.find(l => l.id === command.ownerId);
          const state = snapshot.states.find(s => s.id === command.ownerId);
          if (!layer && !state) {
            diagnostics.push({
              code: 'OWNER_NOT_FOUND',
              severity: 'error',
              message: `Owner '${command.ownerId}' not found.`,
            });
            return { committed: false, revision, diagnostics };
          }
          if (command.elementKind === 'region' && !state) {
            diagnostics.push({
              code: 'REGION_OWNER_NOT_STATE',
              severity: 'error',
              message: 'A region is added to a state.',
            });
            return { committed: false, revision, diagnostics };
          }
          if (command.elementKind === 'initial' && layer
            && snapshot.junctions.some(j => j.type === 'initial' && layer.junctionIds.includes(j.id))) {
            diagnostics.push({
              code: 'REGION_HAS_INITIAL',
              severity: 'error',
              message: 'A region has at most one initial pseudostate.',
            });
            return { committed: false, revision, diagnostics };
          }
          return { committed: false, revision, diagnostics: [] };
        }

        case 'createRelationship': {
          if (command.relationshipKind === 'transition') {
            const violation = checkTransitionEndpoints(command.sourceId, command.targetId, snapshot);
            if (violation) {
              diagnostics.push({ code: violation.code, severity: 'error', message: violation.message });
              return { committed: false, revision, diagnostics };
            }
          }
          return { committed: false, revision, diagnostics: [] };
        }

        case 'rename': {
          if (!command.name || command.name.trim() === '') {
            diagnostics.push({
              code: 'EMPTY_NAME',
              severity: 'error',
              message: 'Name cannot be empty.',
            });
            return { committed: false, revision, diagnostics };
          }
          return { committed: false, revision, diagnostics: [] };
        }

        case 'duplicate': {
          return { committed: false, revision, diagnostics: [] };
        }

        case 'copy': {
          return { committed: false, revision, diagnostics: [] };
        }

        case 'removeFromDiagram': {
          return { committed: false, revision, diagnostics: [] };
        }

        case 'paste': {
          if (command.payload.domain !== 'stateMachine') {
            diagnostics.push({
              code: 'CROSS_DOMAIN_PASTE',
              severity: 'error',
              message: 'Cannot paste SysML elements into a State Machine.',
            });
            return { committed: false, revision, diagnostics };
          }
          return { committed: false, revision, diagnostics: [] };
        }

        default:
          return { committed: false, revision, diagnostics: [] };
      }
    },

    execute(command: ModelExplorerCommand): ExplorerCommandResult {
      const pre = this.preflight(command);
      if (pre.diagnostics.some(d => d.severity === 'error') || pre.impact) {
        return pre;
      }

      const snapshot = getSnapshot();
      const existingNames = [
        ...snapshot.states.map(s => s.name),
        ...snapshot.layers.map(l => l.name),
        ...snapshot.junctions.map(j => j.name),
      ];

      switch (command.type) {
        case 'createElement': {
          const ownerId = command.ownerId;
          if (command.elementKind === 'state' || command.elementKind === 'final') {
            // UML 2.5.1 §14.5.4 FinalState: ADIA's terminal state (Is Terminal State), drawn as a final state.
            const isFinal = command.elementKind === 'final';
            const name = command.name ?? generateUniqueName(isFinal ? 'Final' : 'State', existingNames);
            const stateId = generateId(isFinal ? 'final' : 'state');
            // As the canvas creates it: priority steps by 10 within the region, the first state starts the region.
            const regionStates = snapshot.states.filter(s => s.parentId === ownerId);
            const ownerLayer = snapshot.layers.find(l => l.id === ownerId);
            const regionHasInitial = snapshot.junctions.some(j => j.type === 'initial' && (ownerLayer?.junctionIds ?? []).includes(j.id));
            const newState: StateData = {
              id: stateId,
              name,
              x: 100,
              y: 100,
              width: 140,
              height: 70,
              entry: '',
              during: '',
              exit: '',
              isActive: false,
              color: '#ffffff',
              parentId: ownerId,
              children: [],
              priority: regionStates.length > 0 ? Math.max(...regionStates.map(s => s.priority)) + 10 : 10,
              isParallel: false,
              regionId: null, // as the canvas creates it: a region label is set only on parallel states
              autostart: !isFinal && !regionHasInitial && regionStates.filter(s => s.isTerminalState !== true).length === 0,
              ...(isFinal ? { isTerminalState: true } : {}),
            };

            const nextLayers = snapshot.layers.map(l => {
              if (l.id === ownerId) {
                return { ...l, stateIds: [...l.stateIds, stateId] };
              }
              return l;
            });

            const nextSnapshot: StateMachineExplorerSnapshot = {
              ...snapshot,
              states: [...snapshot.states, newState],
              layers: nextLayers,
            };
            commitSnapshot(nextSnapshot, `Create ${isFinal ? 'final state' : 'state'} ${name}`);
            return {
              committed: true,
              revision: this.getRevision(),
              diagnostics: [],
              selectedIds: [stateId],
            };
          }

          if (command.elementKind === 'xBridgesState') {
            const name = command.name ?? generateUniqueName('XBridges_State', existingNames);
            const stateId = generateId('xbState');
            const newState: StateData = {
              id: stateId,
              name,
              x: 100,
              y: 100,
              width: 140,
              height: 70,
              entry: '',
              during: '',
              exit: '',
              isActive: false,
              color: '#4caf50',
              parentId: ownerId,
              children: [],
              priority: 10,
              isParallel: false,
              regionId: null,
              autostart: false,
              isXBridges: true,
              xBridgesModel: {
                nodes: [],
                edges: [],
                mappings: [],
                solver: { kind: 'euler', stepSeconds: 0.01 },
                policy: { memory: 'reset', numericFault: 'escalate' },
              },
            };

            const nextLayers = snapshot.layers.map(l => {
              if (l.id === ownerId) {
                return { ...l, stateIds: [...l.stateIds, stateId] };
              }
              return l;
            });

            const nextSnapshot: StateMachineExplorerSnapshot = {
              ...snapshot,
              states: [...snapshot.states, newState],
              layers: nextLayers,
            };
            commitSnapshot(nextSnapshot, `Create X-Bridges state ${name}`);
            return {
              committed: true,
              revision: this.getRevision(),
              diagnostics: [],
              selectedIds: [stateId],
            };
          }

          if (command.elementKind === 'region') {
            const name = command.name ?? generateUniqueName('Region', existingNames);
            const layerId = generateId('region');
            const newLayer: Layer = {
              id: layerId,
              name,
              parentStateId: ownerId,
              stateIds: [],
              transitionIds: [],
              junctionIds: [],
            };

            const nextStates = snapshot.states.map(s => {
              if (s.id === ownerId) {
                return { ...s, children: [...s.children, layerId] };
              }
              return s;
            });

            const nextSnapshot: StateMachineExplorerSnapshot = {
              ...snapshot,
              layers: [...snapshot.layers, newLayer],
              states: nextStates,
            };
            commitSnapshot(nextSnapshot, `Create region ${name}`);
            return {
              committed: true,
              revision: this.getRevision(),
              diagnostics: [],
              selectedIds: [layerId],
            };
          }

          // Pseudostates
          const pseudoKind = command.elementKind as PseudostateKind;
          const jId = generateId(pseudoKind);
          // As the canvas creates it: J<n> / H / H*, the junction colour, no parent state, not an autostart.
          const canvasName = pseudoKind === 'history' ? 'H' : pseudoKind === 'deep-history' ? 'H*' : pseudoKind === 'junction' ? `J${snapshot.junctions.length + 1}` : undefined;
          const name = command.name ?? canvasName ?? generateUniqueName(getElementKindLabel(pseudoKind), existingNames);
          // An initial pseudostate is the region's default entry (UML 2.5.1 §14.5.6 Region::initial_vertex, at most one):
          // it takes over from a state that was the default entry so the region keeps exactly one.
          const isInitial = pseudoKind === 'initial';
          const newJunction: JunctionData = {
            id: jId,
            name,
            x: 50,
            y: 50,
            color: '#ff9900',
            parentId: null,
            type: pseudoKind,
            autostart: isInitial,
          };

          const ownerLayerOfJunction = snapshot.layers.find(l => l.id === ownerId);
          const nextLayers = snapshot.layers.map(l => {
            if (l.id === ownerId) {
              return { ...l, junctionIds: [...l.junctionIds, jId] };
            }
            return l;
          });

          const nextSnapshot: StateMachineExplorerSnapshot = {
            ...snapshot,
            junctions: [...snapshot.junctions.map(j => isInitial && ownerLayerOfJunction?.junctionIds.includes(j.id) && j.autostart ? { ...j, autostart: false } : j), newJunction],
            states: isInitial
              ? snapshot.states.map(st => ownerLayerOfJunction?.stateIds.includes(st.id) && st.autostart ? { ...st, autostart: false } : st)
              : snapshot.states,
            layers: nextLayers,
          };
          commitSnapshot(nextSnapshot, `Create pseudostate ${name}`);
          return {
            committed: true,
            revision: this.getRevision(),
            diagnostics: [],
            selectedIds: [jId],
          };
        }

        case 'move': {
          const impact = analyzeStateMove(snapshot, command.elementIds, command.targetOwnerId);
          const nextSnapshot = moveStateMachineElements(
            snapshot,
            command.elementIds,
            command.targetOwnerId,
            impact.invalid
          );
          commitSnapshot(nextSnapshot, 'Move elements');
          return {
            committed: true,
            revision: this.getRevision(),
            diagnostics: [],
            selectedIds: command.elementIds,
          };
        }

        case 'delete': {
          const deletedIds = new Set(command.elementIds);
          const keptDiagrams = snapshot.diagrams?.filter(d => !deletedIds.has(d.id) || d.id === ROOT_STATE_MACHINE_DIAGRAM_ID);
          if (deletedIds.has(MAIN_STATE_MACHINE_ID)) {
            const root = snapshot.layers.find(l => l.id === 'root') ?? snapshot.layers.find(l => !l.parentStateId);
            const emptyRoot = { ...(root ?? createRootRegion()), stateIds: [], junctionIds: [], transitionIds: [] };
            commitSnapshot({
              ...snapshot,
              states: [],
              junctions: [],
              transitions: [],
              layers: [emptyRoot],
              diagrams: keptDiagrams?.filter(d => d.contextRegionId === emptyRoot.id || !snapshot.layers.some(l => l.id === d.contextRegionId)),
            }, 'Delete state machine content');
            return { committed: true, revision: this.getRevision(), diagnostics: [] };
          }
          const result = pruneMultipleStatesHierarchy(command.elementIds, snapshot, {
            currentLayerId: 'root',
            layerStack: ['root'],
            layerPath: ['Root'],
          });
          const nextSnapshot: StateMachineExplorerSnapshot = {
            ...snapshot,
            states: result.states,
            layers: result.layers,
            junctions: result.junctions,
            transitions: result.transitions,
            diagrams: keptDiagrams?.filter(d => !result.deletedLayerIds.includes(d.contextRegionId)),
          };
          commitSnapshot(nextSnapshot, 'Delete elements');
          return {
            committed: true,
            revision: this.getRevision(),
            diagnostics: [],
          };
        }

        case 'rename': {
          const nextStates = snapshot.states.map(s => s.id === command.elementId ? { ...s, name: command.name } : s);
          const nextLayers = snapshot.layers.map(l => l.id === command.elementId ? { ...l, name: command.name } : l);
          const nextJunctions = snapshot.junctions.map(j => j.id === command.elementId ? { ...j, name: command.name } : j);
          // UML 2.5.1 §7.4: a transition's name is its own; the guard (`condition`) is untouched.
          const nextTransitions = snapshot.transitions.map(t => t.id === command.elementId ? { ...t, name: command.name } : t);

          const nextSnapshot: StateMachineExplorerSnapshot = {
            ...snapshot,
            states: nextStates,
            layers: nextLayers,
            junctions: nextJunctions,
            transitions: nextTransitions,
            diagrams: snapshot.diagrams?.map(d => d.id === command.elementId ? { ...d, name: command.name } : d),
          };
          commitSnapshot(nextSnapshot, `Rename ${command.elementId} to ${command.name}`);
          return {
            committed: true,
            revision: this.getRevision(),
            diagnostics: [],
            selectedIds: [command.elementId],
          };
        }

        case 'createRelationship': {
          const tId = generateId('trans');
          const outgoingOrders = snapshot.transitions.filter(t => t.sourceId === command.sourceId).map(t => t.order);
          const newTransition: TransitionData = {
            id: tId,
            sourceId: command.sourceId,
            targetId: command.targetId,
            condition: '',
            action: '',
            afterTicks: null,
            type: 'condition',
            hasControlPoint: false,
            // As the canvas creates it: after the source's last outgoing transition.
            order: outgoingOrders.length > 0 ? Math.max(...outgoingOrders) + 1 : 0,
          };

          // Find containing layer
          const containingLayer = snapshot.layers.find(l =>
            (l.stateIds.includes(command.sourceId) || l.junctionIds.includes(command.sourceId))
          ) ?? snapshot.layers[0];

          const nextLayers = snapshot.layers.map(l => {
            if (l.id === containingLayer.id) {
              return { ...l, transitionIds: [...l.transitionIds, tId] };
            }
            return l;
          });

          const nextSnapshot: StateMachineExplorerSnapshot = {
            ...snapshot,
            transitions: [...snapshot.transitions, newTransition],
            layers: nextLayers,
          };
          commitSnapshot(nextSnapshot, 'Create transition');
          return {
            committed: true,
            revision: this.getRevision(),
            diagnostics: [],
            selectedIds: [tId],
          };
        }

        case 'createDiagram': {
          const diagId = generateId('diag');
          const newDiagram: StateMachineDiagramData = {
            id: diagId,
            name: command.name ?? generateUniqueName('State Machine Diagram', (snapshot.diagrams ?? []).map(d => d.name)),
            ownerId: command.ownerId,
            contextRegionId: command.ownerId,
          };
          const nextSnapshot: StateMachineExplorerSnapshot = {
            ...snapshot,
            diagrams: [...(snapshot.diagrams ?? []), newDiagram],
          };
          commitSnapshot(nextSnapshot, `Create diagram ${newDiagram.name}`);
          return {
            committed: true,
            revision: this.getRevision(),
            diagnostics: [],
            selectedIds: [diagId],
          };
        }

        case 'duplicate': {
          const payload = copyOwnershipForest(
            'stateMachine',
            command.elementIds,
            id => getStateMachineElement(id, snapshot),
            id => getStateMachineDescendants(id, snapshot),
            this.getRevision()
          );
          const remapped = remapClipboardPayload(payload, oldId => generateId(oldId.split('-')[0] || 'copy'));
          const targetOwnerId = command.targetOwnerId || 'root';
          const targetLayer = snapshot.layers.find(l => l.id === targetOwnerId) || snapshot.layers[0];

          const newStates: StateData[] = [];
          const newLayers: Layer[] = [];
          const newJunctions: JunctionData[] = [];
          const newTransitions: TransitionData[] = [];
          const createdRootIds: string[] = [];

          for (const rootId of remapped.rootIds) {
            createdRootIds.push(rootId);
            const snap = remapped.snapshots[rootId] as any;
            if (snap) {
              snap.parentId = targetLayer.id;
              if (snap.name) {
                snap.name = generateUniqueName(snap.name, existingNames);
                existingNames.push(snap.name);
              }
            }
          }

          for (const snap of Object.values(remapped.snapshots) as any[]) {
            if (snap.x !== undefined && snap.width !== undefined) {
              newStates.push(snap);
            } else if (snap.stateIds !== undefined) {
              newLayers.push(snap);
            } else if (snap.sourceId !== undefined && snap.targetId !== undefined) {
              newTransitions.push(snap);
            } else if (snap.type !== undefined || snap.color !== undefined) {
              newJunctions.push(snap);
            }
          }

          const updatedLayers = snapshot.layers.map(l => {
            if (l.id === targetLayer.id) {
              const addedStates = newStates.filter(s => s.parentId === l.id).map(s => s.id);
              const addedJunctions = newJunctions.filter(j => j.parentId === l.id).map(j => j.id);
              const addedTransitions = newTransitions.map(t => t.id);
              return {
                ...l,
                stateIds: [...l.stateIds, ...addedStates],
                junctionIds: [...l.junctionIds, ...addedJunctions],
                transitionIds: [...l.transitionIds, ...addedTransitions],
              };
            }
            return l;
          });

          const nextSnapshot: StateMachineExplorerSnapshot = {
            ...snapshot,
            states: [...snapshot.states, ...newStates],
            layers: [...updatedLayers, ...newLayers],
            junctions: [...snapshot.junctions, ...newJunctions],
            transitions: [...snapshot.transitions, ...newTransitions],
          };

          commitSnapshot(nextSnapshot, 'Duplicate elements');
          return {
            committed: true,
            revision: this.getRevision(),
            diagnostics: [],
            selectedIds: createdRootIds,
          };
        }

        case 'paste': {
          const remapped = remapClipboardPayload(command.payload, oldId => generateId(oldId.split('-')[0] || 'paste'));
          const targetOwnerId = command.targetOwnerId || 'root';
          const targetLayer = snapshot.layers.find(l => l.id === targetOwnerId) || snapshot.layers[0];

          const newStates: StateData[] = [];
          const newLayers: Layer[] = [];
          const newJunctions: JunctionData[] = [];
          const newTransitions: TransitionData[] = [];
          const createdRootIds: string[] = [];

          for (const rootId of remapped.rootIds) {
            createdRootIds.push(rootId);
            const snap = remapped.snapshots[rootId] as any;
            if (snap) {
              snap.parentId = targetLayer.id;
              if (snap.name) {
                snap.name = generateUniqueName(snap.name, existingNames);
                existingNames.push(snap.name);
              }
            }
          }

          for (const snap of Object.values(remapped.snapshots) as any[]) {
            if (snap.x !== undefined && snap.width !== undefined) {
              newStates.push(snap);
            } else if (snap.stateIds !== undefined) {
              newLayers.push(snap);
            } else if (snap.sourceId !== undefined && snap.targetId !== undefined) {
              newTransitions.push(snap);
            } else if (snap.type !== undefined || snap.color !== undefined) {
              newJunctions.push(snap);
            }
          }

          const updatedLayers = snapshot.layers.map(l => {
            if (l.id === targetLayer.id) {
              const addedStates = newStates.filter(s => s.parentId === l.id).map(s => s.id);
              const addedJunctions = newJunctions.filter(j => j.parentId === l.id).map(j => j.id);
              const addedTransitions = newTransitions.map(t => t.id);
              return {
                ...l,
                stateIds: [...l.stateIds, ...addedStates],
                junctionIds: [...l.junctionIds, ...addedJunctions],
                transitionIds: [...l.transitionIds, ...addedTransitions],
              };
            }
            return l;
          });

          const nextSnapshot: StateMachineExplorerSnapshot = {
            ...snapshot,
            states: [...snapshot.states, ...newStates],
            layers: [...updatedLayers, ...newLayers],
            junctions: [...snapshot.junctions, ...newJunctions],
            transitions: [...snapshot.transitions, ...newTransitions],
          };

          commitSnapshot(nextSnapshot, 'Paste elements');
          return {
            committed: true,
            revision: this.getRevision(),
            diagnostics: [],
            selectedIds: createdRootIds,
          };
        }

        case 'copy': {
          return {
            committed: false,
            revision: this.getRevision(),
            diagnostics: [{ code: 'COPIED_TO_CLIPBOARD', severity: 'info', message: `Copied ${command.elementIds.length} root element(s).` }],
            clipboard: copyOwnershipForest(
              'stateMachine',
              command.elementIds,
              id => getStateMachineElement(id, snapshot),
              id => getStateMachineDescendants(id, snapshot),
              this.getRevision()
            ),
          };
        }

        case 'removeFromDiagram': {
          return {
            committed: false,
            revision: this.getRevision(),
            diagnostics: [{ code: 'UNSUPPORTED_COMMAND', severity: 'error', message: 'Remove from diagram is not supported for state machine models' }],
          };
        }

        default:
          return {
            committed: false,
            revision: this.getRevision(),
            diagnostics: [{ code: 'UNSUPPORTED_COMMAND', severity: 'error', message: 'Command not supported' }],
          };
      }
    },

    relationshipTargets(sourceId: string, relationshipKind: string, direction: 'incoming' | 'outgoing'): ModelTreeNode[] {
      const snapshot = getSnapshot();
      const candidates: ModelTreeNode[] = [];
      const projection = this.project('containment');

      for (const node of Object.values(projection.nodes)) {
        if (node.semanticId !== sourceId && (node.kind === 'state' || node.kind === 'junction' || node.kind === 'initial' || node.kind === 'final')) {
          candidates.push(node);
        }
      }

      return candidates;
    },
  };
}
