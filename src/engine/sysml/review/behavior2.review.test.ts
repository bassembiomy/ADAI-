/**
 * SysML v1.6 review (W5) — Activity diagrams and State Machines (behavioural acceptance).
 *
 * Expected outcomes come from SysML 1.6 Clause 11 (Activities) and Clause 13 (State Machines), which reuse
 * UML 2.5.1 Clauses 15–16 (Activities, Actions) and Clause 14 (StateMachines), and from Cameo Systems Modeler /
 * CATIA Magic practice — never from the current code.
 *
 * Activities are driven the way the Activity workspace drives them: the model-explorer factories and bus, the
 * Activity command builders (sysmlActivityCommands), the «allocate» tool (sysmlAllocationCommands) and the drill-down
 * rule, all executed by the command gateway.
 *
 * State machines are ADIA's core (Stateflow-like) editor. It predates the SysML repository: one project-level
 * machine of layers (regions), states, junctions and transitions held in App state. It is driven here through the
 * State Machine explorer adapter (the commands the tree dispatches), the pure helpers the canvas calls
 * (applyAutostartEdit, applyStateHistoryChange, canTransitionBeInternal, findUnreachableStates) and the shared
 * Validate / Generate C/H front end (runSmFrontEnd → migration → semantic build).
 *
 * Failing-case classification is recorded in the W5 report (plan 2026-12-11-close-remaining-issues.md).
 */
import { describe, expect, it } from 'vitest';
import {
  computeImpactHash,
  createSysmlGatewayState,
  executeSysmlCommand,
  type SysmlCommandResult,
  type SysmlEditorCommand,
  type SysmlGatewayState,
} from '../../../services/sysmlCommandGateway';
import { validateSysmlRepository } from '../validation';
import { createEmptyRepository, type ActivityDefinition, type SysmlRelationship } from '../model';
import {
  createActivity,
  createBlock,
  createDiagramDefinition,
  createInteraction,
  createPackage,
  createRequirement,
  createSignal,
  createValueType,
} from '../../../features/modelExplorer/adapters/modelExplorerFactories';
import { createSysmlExplorerAdapter } from '../../../features/modelExplorer/adapters/sysmlExplorerAdapter';
import { createModelExplorerCommandBus } from '../../../features/modelExplorer/modelExplorerCommandBus';
import {
  buildAddActivityEdgeCommand,
  buildAddActivityNodeCommand,
  buildAddActivityParameterCommand,
  buildAddActivityPinCommand,
  buildAddPartitionCommand,
  buildRemoveActivityNodeCommand,
  buildRemovePartitionCommand,
  buildSetEdgeGuardCommand,
  buildSetPartitionRepresentsCommand,
  buildUpdateActivityNodeCommand,
  type ActivityCommandPlan,
} from '../../../services/sysmlActivityCommands';
import { buildCreateAllocationCommand } from '../../../services/sysmlAllocationCommands';
import { allocatedTo } from '../allocation';
import { resolveSymbolDrillDown } from '../diagramDrillDown';
import { ACTIVITY_PALETTE } from '../../../features/sysml/activityDiagramView';
import { validateActivity } from '../activity';
import { SYSML_DIAGRAM_KINDS } from '../../../features/modelExplorer/modelExplorerCapabilities';

import {
  createStateMachineExplorerAdapter,
  type StateMachineAdapterHarness,
  type StateMachineExplorerSnapshot,
} from '../../../features/modelExplorer/adapters/stateMachineExplorerAdapter';
import type { ModelExplorerCommand } from '../../../features/modelExplorer/modelExplorerTypes';
import { applyAutostartEdit, canTransitionBeInternal, findUnreachableStates } from '../../../utils/stateMachine/smOrthogonalRegions';
import { applyStateHistoryChange, getStateHistoryType } from '../../../utils/stateMachine/smHistoryRegion';
import { runSmFrontEnd } from '../../../utils/stateMachine/smFrontEnd';
import type { StateData, TransitionData } from '../../../types/sm_types';

// ---------------------------------------------------------------------------
// Harness (gateway)
// ---------------------------------------------------------------------------

function run(state: SysmlGatewayState, command: SysmlEditorCommand): SysmlCommandResult {
  const result = executeSysmlCommand(state, command as never);
  if (result.committed) Object.assign(state, result);
  return result;
}

/** JSON with object keys sorted, so a restored collection compares equal whatever its key order. */
function canon(value: unknown): string {
  const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map(k => [k, sort((v as Record<string, unknown>)[k])])) : v;
  return JSON.stringify(sort(value));
}

const errorsOf = (result: { diagnostics: Array<{ severity: string; code: string }> }) =>
  result.diagnostics.filter(d => d.severity === 'error');

function mustCommit(state: SysmlGatewayState, command: SysmlEditorCommand): SysmlCommandResult {
  const result = run(state, command);
  if (!result.committed) throw new Error(`expected commit, got ${errorsOf(result).map(d => d.code).join(',') || 'not committed'}`);
  return result;
}

/** Runs a gateway command that must be refused: not committed, an error diagnostic, repository unchanged. */
function expectRefused(state: SysmlGatewayState, command: SysmlEditorCommand): SysmlCommandResult {
  const before = state.repository;
  const revision = before.revision;
  const snapshot = JSON.stringify(before);
  const result = run(state, command);
  expect(result.committed).toBe(false);
  expect(errorsOf(result).length).toBeGreaterThan(0);
  expect(state.repository.revision).toBe(revision);
  expect(JSON.stringify(state.repository)).toBe(snapshot);
  return result;
}

/** Deletes through the gateway, confirming the impact the way the editor's dialog does. */
function deleteConfirmed(state: SysmlGatewayState, elementIds: string[]): SysmlCommandResult {
  const first = run(state, { type: 'deleteElements', elementIds });
  if (first.committed || !first.impact) return first;
  return run(state, { type: 'deleteElements', elementIds, confirmedImpactHash: computeImpactHash(first.impact) });
}

/** The canvas path: plan with a builder, then execute. A refused plan counts as "not committed"; the model is unchanged. */
function attempt(state: SysmlGatewayState, plan: ActivityCommandPlan): { committed: boolean; codes: string[] } {
  const before = JSON.stringify(state.repository);
  if (!plan.ok) {
    expect(JSON.stringify(state.repository)).toBe(before);
    return { committed: false, codes: plan.diagnostics.map(d => d.code) };
  }
  const result = run(state, plan.command);
  if (!result.committed) expect(JSON.stringify(state.repository)).toBe(before);
  return { committed: result.committed, codes: errorsOf(result).map(d => d.code) };
}

function applyPlan(state: SysmlGatewayState, plan: ActivityCommandPlan): void {
  if (!plan.ok) throw new Error(`plan refused: ${plan.diagnostics.map(d => d.code).join(',')}`);
  mustCommit(state, plan.command);
}

// ---------------------------------------------------------------------------
// Activity fixture
// ---------------------------------------------------------------------------

const PKG = 'pkg';
const ACT = 'drive';
const AD = 'ad';

/**
 * Package pkg with Blocks Vehicle, Car (specialises Vehicle), Wheel, Engine; Car owns part `engine : Engine`;
 * ValueType Real; Signal Start; Requirement R1; Activity Drive owned by Car (ownedBehavior) with its
 * Activity Diagram; Activity Brake in pkg (a callable behaviour) with its diagram.
 */
function activityModel(): SysmlGatewayState {
  const state = createSysmlGatewayState(createEmptyRepository());
  mustCommit(state, { type: 'createElement', element: createPackage({ id: PKG, name: 'Behaviour', ownerId: 'model' }) });
  for (const [id, name] of [['Vehicle', 'Vehicle'], ['Car', 'Car'], ['Wheel', 'Wheel'], ['Engine', 'Engine']] as const) {
    mustCommit(state, { type: 'createElement', element: createBlock({ id, name, ownerId: PKG }) });
  }
  mustCommit(state, { type: 'createElement', element: { id: 'gCar', kind: 'generalization', sourceId: 'Car', targetId: 'Vehicle' } as SysmlRelationship });
  mustCommit(state, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'Car', propertyKind: 'part', typeId: 'Engine', name: 'engine', featureId: 'Car.engine' } });
  mustCommit(state, { type: 'createElement', element: createValueType({ id: 'Real', name: 'Real', ownerId: PKG }) });
  mustCommit(state, { type: 'createElement', element: createSignal({ id: 'Start', name: 'Start', ownerId: PKG }) });
  mustCommit(state, { type: 'createElement', element: createRequirement({ id: 'R1', name: 'R1', ownerId: PKG, text: 'Shall drive.' }) });
  mustCommit(state, { type: 'createElement', element: createActivity({ id: ACT, name: 'Drive', ownerId: 'Car' }) });
  mustCommit(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: AD, name: 'Drive', ownerId: ACT, diagramKind: 'activity' }) });
  mustCommit(state, { type: 'createElement', element: createActivity({ id: 'brake', name: 'Brake', ownerId: PKG }) });
  mustCommit(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'adBrake', name: 'Brake', ownerId: 'brake', diagramKind: 'activity' }) });
  return state;
}

const activityOf = (state: SysmlGatewayState, id = ACT): ActivityDefinition => state.repository.definitions[id] as ActivityDefinition;

type NodeKind = Parameters<typeof buildAddActivityNodeCommand>[1]['kind'];
const node = (state: SysmlGatewayState, kind: NodeKind, id: string, extra: Record<string, unknown> = {}, activityId = ACT) =>
  attempt(state, buildAddActivityNodeCommand(state.repository, { activityId, kind, id, ...(activityId === ACT ? { diagramId: AD, position: { x: 80, y: 80 } } : {}), ...extra } as never));
const pin = (state: SysmlGatewayState, nodeId: string, id: string, direction: 'in' | 'out', typeId?: string) =>
  attempt(state, buildAddActivityPinCommand(state.repository, { activityId: ACT, nodeId, id, direction, ...(typeId ? { typeId } : {}) }));
const flow = (state: SysmlGatewayState, sourceId: string, targetId: string, id: string, kind?: 'controlFlow' | 'objectFlow', guard?: string) =>
  attempt(state, buildAddActivityEdgeCommand(state.repository, { activityId: ACT, sourceId, targetId, id, ...(kind ? { kind } : {}), ...(guard ? { guard } : {}) }));

/** Raw gateway edit of the activity's edges (the Specification-table path): what the gateway itself accepts. */
const patchEdges = (state: SysmlGatewayState, edges: ActivityDefinition['edges']): SysmlEditorCommand =>
  ({ type: 'updateElement', elementId: ACT, patch: { edges } });

const activityErrors = (state: SysmlGatewayState, id = ACT) =>
  validateActivity(state.repository, activityOf(state, id)).filter(d => d.severity === 'error').map(d => d.code);
const activityFindings = (state: SysmlGatewayState, id = ACT) =>
  validateActivity(state.repository, activityOf(state, id)).map(d => d.code);

/** Initial → a1 → a2 → Final: the smallest well-formed flow. */
function simpleFlow(state: SysmlGatewayState): void {
  expect(node(state, 'initial', 'i0').committed).toBe(true);
  expect(node(state, 'action', 'a1', { name: 'Start engine' }).committed).toBe(true);
  expect(node(state, 'action', 'a2', { name: 'Accelerate' }).committed).toBe(true);
  expect(node(state, 'activityFinal', 'f0').committed).toBe(true);
  expect(flow(state, 'i0', 'a1', 'e1').committed).toBe(true);
  expect(flow(state, 'a1', 'a2', 'e2').committed).toBe(true);
  expect(flow(state, 'a2', 'f0', 'e3').committed).toBe(true);
}

// ---------------------------------------------------------------------------
// Activities — ownership and diagram (SysML 1.6 §11.1, UML 2.5.1 §13.2, §15.2)
// ---------------------------------------------------------------------------

describe('Activity — ownership and diagram (UML 2.5.1 §13.2.3 ownedBehavior, SysML 1.6 §11)', () => {
  it('UML §13.2 BehavioredClassifier::ownedBehavior: an Activity owned by a Block is committed', () => {
    const state = activityModel();
    expect(state.repository.definitions[ACT]).toMatchObject({ kind: 'activity', ownerId: 'Car' });
  });

  it('UML §12.2 packagedElement: an Activity in a Package is committed (explorer bus)', () => {
    const state = activityModel();
    const bus = createModelExplorerCommandBus(createSysmlExplorerAdapter({ getState: () => state, executeCommand: command => run(state, command) }));
    const result = bus.dispatch({ type: 'createElement', ownerId: PKG, elementKind: 'Activity', name: 'Steer' });
    expect(result.committed).toBe(true);
    expect(Object.values(state.repository.definitions).some(d => d.kind === 'activity' && d.name === 'Steer' && d.ownerId === PKG)).toBe(true);
  });

  it('UML §7.4 ownership: an Activity cannot be owned by a Requirement — refused, repository unchanged', () => {
    const state = activityModel();
    expectRefused(state, { type: 'createElement', element: createActivity({ id: 'bad', name: 'Bad', ownerId: 'R1' }) });
  });

  it('SysML 1.6 §11 / Cameo: the Activity Diagram is owned by its Activity and its context is that Activity', () => {
    const state = activityModel();
    expect(state.repository.diagrams[AD]).toMatchObject({ diagramKind: 'activity', ownerId: ACT, contextElementId: ACT });
  });

  it('SysML 1.6 Annex A act frame: an Activity Diagram owned by a Block (not an Activity) is refused', () => {
    const state = activityModel();
    expectRefused(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'adBad', ownerId: 'Car', diagramKind: 'activity' }) });
  });

  it('UML §13.2.3 BehavioredClassifier::classifierBehavior: an owned Activity can be set as the Block\'s classifier behaviour', () => {
    const state = activityModel();
    const result = run(state, { type: 'updateElement', elementId: 'Car', patch: { classifierBehaviorId: ACT } });
    expect(result.committed).toBe(true);
    expect((state.repository.definitions.Car as unknown as { classifierBehaviorId?: string }).classifierBehaviorId).toBe(ACT);
  });

  it('UML §13.2.3 classifierBehavior "must be an ownedBehavior of the classifier": a Requirement / another Block\'s Activity is refused', () => {
    const state = activityModel();
    expectRefused(state, { type: 'updateElement', elementId: 'Car', patch: { classifierBehaviorId: 'R1' } });
    expectRefused(state, { type: 'updateElement', elementId: 'Car', patch: { classifierBehaviorId: 'brake' } });
  });

  it('a well-formed activity validates without errors (repository validator)', () => {
    const state = activityModel();
    simpleFlow(state);
    expect(validateSysmlRepository(state.repository).diagnostics.filter(d => d.severity === 'error')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Activities — nodes (UML 2.5.1 §15.3 control nodes, §16 actions)
// ---------------------------------------------------------------------------

describe('Activity — control nodes (UML 2.5.1 §15.3)', () => {
  it('UML §15.3.3.4 InitialNode: no incoming edges — an edge into the initial node is refused (canvas and gateway)', () => {
    const state = activityModel();
    simpleFlow(state);
    expect(flow(state, 'a2', 'i0', 'bad').committed).toBe(false);
    expectRefused(state, patchEdges(state, [...activityOf(state).edges, { id: 'bad', kind: 'controlFlow', sourceId: 'a2', targetId: 'i0' }]));
  });

  it('UML §15.3.3.4 InitialNode::control_edges: an object flow out of an initial node is refused', () => {
    const state = activityModel();
    expect(node(state, 'initial', 'i0').committed).toBe(true);
    expect(node(state, 'objectNode', 'o1', { typeId: 'Real' }).committed).toBe(true);
    expect(flow(state, 'i0', 'o1', 'bad', 'objectFlow').committed).toBe(false);
  });

  it('UML §15.3.3.4: "An Activity may have more than one InitialNode" — a second initial node is committed', () => {
    const state = activityModel();
    expect(node(state, 'initial', 'i0').committed).toBe(true);
    const second = node(state, 'initial', 'i1');
    expect(second.committed).toBe(true);
    expect(activityErrors(state)).toEqual([]);
  });

  it('UML §15.3.3.5 FinalNode::no_outgoing_edges: an edge out of an Activity Final is refused (canvas and gateway)', () => {
    const state = activityModel();
    simpleFlow(state);
    expect(flow(state, 'f0', 'a1', 'bad').committed).toBe(false);
    expectRefused(state, patchEdges(state, [...activityOf(state).edges, { id: 'bad', kind: 'controlFlow', sourceId: 'f0', targetId: 'a1' }]));
  });

  it('UML §15.3.3.5 FinalNode: an edge out of a Flow Final is refused', () => {
    const state = activityModel();
    simpleFlow(state);
    expect(node(state, 'flowFinal', 'ff').committed).toBe(true);
    expect(flow(state, 'ff', 'a1', 'bad').committed).toBe(false);
  });

  it('UML §15.3.3.5: several final nodes (activity final and flow final) are legal', () => {
    const state = activityModel();
    simpleFlow(state);
    expect(node(state, 'fork', 'fk').committed).toBe(true);
    expect(node(state, 'flowFinal', 'ff').committed).toBe(true);
    expect(node(state, 'activityFinal', 'f1').committed).toBe(true);
    expect(flow(state, 'a1', 'fk', 'x1').committed).toBe(true);
    expect(flow(state, 'fk', 'ff', 'x2').committed).toBe(true);
    expect(flow(state, 'fk', 'f1', 'x3').committed).toBe(true);
    expect(activityErrors(state)).toEqual([]);
  });

  it('UML §15.3.3.3 DecisionNode: two guarded outgoing control flows from one incoming are committed and clean', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(node(state, 'decision', 'd').committed).toBe(true);
    expect(node(state, 'action', 'yes').committed).toBe(true);
    expect(node(state, 'action', 'no').committed).toBe(true);
    expect(flow(state, 'a1', 'd', 'in').committed).toBe(true);
    expect(flow(state, 'd', 'yes', 'g1', undefined, 'speed > 50').committed).toBe(true);
    expect(flow(state, 'd', 'no', 'g2', undefined, 'else').committed).toBe(true);
    const findings = activityFindings(state);
    expect(findings).not.toContain('DECISION_MISSING_GUARD');
    expect(findings).not.toContain('DECISION_NEEDS_BRANCHES');
    expect(activityOf(state).edges.find(e => e.id === 'g1')?.guard).toBe('speed > 50');
  });

  it('UML §15.3.3.3 / Cameo: an unguarded outgoing edge of a decision is flagged', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(node(state, 'decision', 'd').committed).toBe(true);
    expect(node(state, 'action', 'yes').committed).toBe(true);
    expect(node(state, 'action', 'no').committed).toBe(true);
    expect(flow(state, 'a1', 'd', 'in').committed).toBe(true);
    expect(flow(state, 'd', 'yes', 'g1').committed).toBe(true);
    expect(flow(state, 'd', 'no', 'g2').committed).toBe(true);
    expect(activityFindings(state)).toContain('DECISION_MISSING_GUARD');
  });

  it('UML §15.3.3.3 DecisionNode::edges: incoming and outgoing edges must be all control or all object flows — mixing is refused or flagged', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(node(state, 'decision', 'd').committed).toBe(true);
    expect(node(state, 'objectNode', 'o1', { typeId: 'Real' }).committed).toBe(true);
    expect(flow(state, 'a1', 'd', 'in', 'controlFlow').committed).toBe(true);
    const out = flow(state, 'd', 'o1', 'mixed', 'objectFlow');
    expect(!out.committed || activityFindings(state).length > 0).toBe(true);
  });

  it('UML §15.3.3.6 MergeNode::one_outgoing_edge: a merge with two outgoing edges is refused or flagged', () => {
    const state = activityModel();
    for (const id of ['a1', 'a2', 'a3', 'a4']) expect(node(state, 'action', id).committed).toBe(true);
    expect(node(state, 'merge', 'm').committed).toBe(true);
    expect(flow(state, 'a1', 'm', 'x1').committed).toBe(true);
    expect(flow(state, 'a2', 'm', 'x2').committed).toBe(true);
    expect(flow(state, 'm', 'a3', 'x3').committed).toBe(true);
    const second = flow(state, 'm', 'a4', 'x4');
    expect(!second.committed || activityFindings(state).includes('MERGE_ARITY')).toBe(true);
  });

  it('UML §15.3.3.2 ForkNode::one_incoming_edge and §15.3.3.5 JoinNode::one_outgoing_edge: arity is checked', () => {
    const state = activityModel();
    for (const id of ['a1', 'a2', 'a3', 'a4']) expect(node(state, 'action', id).committed).toBe(true);
    expect(node(state, 'fork', 'fk').committed).toBe(true);
    expect(node(state, 'join', 'jn').committed).toBe(true);
    expect(flow(state, 'a1', 'fk', 'x1').committed).toBe(true);
    expect(flow(state, 'fk', 'a2', 'x2').committed).toBe(true);
    expect(flow(state, 'fk', 'a3', 'x3').committed).toBe(true);
    expect(flow(state, 'a2', 'jn', 'x4').committed).toBe(true);
    expect(flow(state, 'a3', 'jn', 'x5').committed).toBe(true);
    expect(flow(state, 'jn', 'a4', 'x6').committed).toBe(true);
    const findings = activityFindings(state);
    expect(findings).not.toContain('FORK_ARITY');
    expect(findings).not.toContain('JOIN_ARITY');
    expect(activityErrors(state)).toEqual([]);
    // A second incoming edge into the fork is no longer a fork (§15.3.3.2): flagged.
    expect(node(state, 'action', 'a5').committed).toBe(true);
    const extra = flow(state, 'a5', 'fk', 'x7');
    expect(!extra.committed || activityFindings(state).includes('FORK_ARITY')).toBe(true);
  });

  it('UML §15.7.? ActivityEdge::source_and_target: an edge to a node of another activity is refused', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(node(state, 'action', 'b1', {}, 'brake').committed).toBe(true);
    expect(flow(state, 'a1', 'b1', 'cross').committed).toBe(false);
  });

  it('UML §15.2.3.1 ActivityEdge: an edge from a node to itself is refused', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(flow(state, 'a1', 'a1', 'loop').committed).toBe(false);
  });

  it('a guard on an edge is set and cleared in one undoable command each', () => {
    const state = activityModel();
    simpleFlow(state);
    applyPlan(state, buildSetEdgeGuardCommand(state.repository, { activityId: ACT, edgeId: 'e2', guard: 'ready' }));
    expect(activityOf(state).edges.find(e => e.id === 'e2')?.guard).toBe('ready');
    mustCommit(state, { type: 'undo' } as SysmlEditorCommand);
    expect(activityOf(state).edges.find(e => e.id === 'e2')?.guard).toBeUndefined();
  });
});

describe('Activity — actions (UML 2.5.1 §16.2–16.3, §16.10)', () => {
  it('UML §16.3 OpaqueAction: an action without a called behaviour is committed and named', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1', { name: 'Check fuel' }).committed).toBe(true);
    expect(activityOf(state).nodes.find(n => n.id === 'a1')).toMatchObject({ kind: 'action', name: 'Check fuel' });
    expect(activityOf(state).nodes.find(n => n.id === 'a1')?.behaviorId).toBeUndefined();
  });

  it('UML §16.3.4 CallBehaviorAction::behavior: an action calling an Activity is committed', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1', { behaviorId: 'brake' }).committed).toBe(true);
    expect(activityOf(state).nodes.find(n => n.id === 'a1')?.behaviorId).toBe('brake');
  });

  it('UML §16.3.4 CallBehaviorAction::behavior is a Behavior: calling a Block is refused (canvas and gateway)', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(attempt(state, buildUpdateActivityNodeCommand(state.repository, { activityId: ACT, nodeId: 'a1', behaviorId: 'Car' })).committed).toBe(false);
    const nodes = activityOf(state).nodes.map(n => n.id === 'a1' ? { ...n, behaviorId: 'Car' } : n);
    expectRefused(state, { type: 'updateElement', elementId: ACT, patch: { nodes } });
  });

  it('UML §16.3.4 CallBehaviorAction may call an Interaction (a Behavior)', () => {
    const state = activityModel();
    mustCommit(state, { type: 'createElement', element: createInteraction({ id: 'scn', name: 'Scenario', ownerId: PKG }) });
    expect(node(state, 'action', 'a1', { behaviorId: 'scn' }).committed).toBe(true);
  });

  it('UML §16.3.3 CallAction::argument_pins / result_pins: calling an Activity with parameters gives the action matching pins', () => {
    const state = activityModel();
    applyPlan(state, buildAddActivityParameterCommand(state.repository, { activityId: 'brake', name: 'force', direction: 'in', typeId: 'Real', id: 'brake.force' }));
    applyPlan(state, buildAddActivityParameterCommand(state.repository, { activityId: 'brake', name: 'done', direction: 'out', typeId: 'Real', id: 'brake.done' }));
    expect(node(state, 'action', 'a1').committed).toBe(true);
    applyPlan(state, buildUpdateActivityNodeCommand(state.repository, { activityId: ACT, nodeId: 'a1', behaviorId: 'brake' }));
    const pins = activityOf(state).nodes.find(n => n.id === 'a1')?.pins ?? [];
    expect(pins.map(p => ({ name: p.name, direction: p.direction, typeId: p.typeId })).sort((a, b) => a.name.localeCompare(b.name)))
      .toEqual([{ name: 'done', direction: 'out', typeId: 'Real' }, { name: 'force', direction: 'in', typeId: 'Real' }]);
  });

  it('UML §16.3.3 CallAction: pins that do not match the called behaviour\'s parameters are flagged', () => {
    const state = activityModel();
    applyPlan(state, buildAddActivityParameterCommand(state.repository, { activityId: 'brake', name: 'force', direction: 'in', typeId: 'Real', id: 'brake.force' }));
    expect(node(state, 'action', 'a1', { behaviorId: 'brake' }).committed).toBe(true);
    // The action calls Brake(in force: Real) but has an output pin of type Wheel and no input pin.
    const added = pin(state, 'a1', 'p1', 'out', 'Wheel');
    expect(!added.committed || validateActivity(state.repository, activityOf(state)).some(d => d.elementId === 'a1' || d.elementId === 'p1')).toBe(true);
  });

  it('UML §16.10 SendSignalAction: the Activity palette offers a Send Signal action targeting a Signal', () => {
    const state = activityModel();
    expect(ACTIVITY_PALETTE.map(entry => entry.kind)).toContain('sendSignalAction');
    expect(node(state, 'sendSignalAction' as NodeKind, 'snd', { signalId: 'Start' }).committed).toBe(true);
  });

  it('UML §16.10 AcceptEventAction: the Activity palette offers an Accept Event action with a signal trigger', () => {
    const state = activityModel();
    expect(ACTIVITY_PALETTE.map(entry => entry.kind)).toContain('acceptEventAction');
    expect(node(state, 'acceptEventAction' as NodeKind, 'acc', { signalId: 'Start' }).committed).toBe(true);
  });

  it('Cameo: double-click on a call behaviour action opens the called Activity\'s diagram (drill-down)', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1', { behaviorId: 'brake' }).committed).toBe(true);
    const calledId = activityOf(state).nodes.find(n => n.id === 'a1')!.behaviorId!;
    expect(resolveSymbolDrillDown(state.repository, { diagramKind: 'activity', symbolId: calledId })).toEqual({ kind: 'open', diagramId: 'adBrake' });
  });

  it('only an action has pins — a pin on a decision node is refused', () => {
    const state = activityModel();
    expect(node(state, 'decision', 'd').committed).toBe(true);
    expect(pin(state, 'd', 'p', 'in', 'Real').committed).toBe(false);
  });
});

describe('Activity — object nodes, pins, control and object flows (UML 2.5.1 §15.4, §15.2.3, §16.2.3)', () => {
  it('UML §16.2.3 Pin: input and output pins with types are committed on an action', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(pin(state, 'a1', 'a1.in', 'in', 'Real').committed).toBe(true);
    expect(pin(state, 'a1', 'a1.out', 'out', 'Car').committed).toBe(true);
    expect(activityOf(state).nodes.find(n => n.id === 'a1')?.pins).toEqual([
      { id: 'a1.in', name: expect.any(String), direction: 'in', typeId: 'Real' },
      { id: 'a1.out', name: expect.any(String), direction: 'out', typeId: 'Car' },
    ]);
  });

  it('UML §16.2.3 Pin type must exist: a pin typed by a Requirement is refused', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(pin(state, 'a1', 'p', 'in', 'R1').committed).toBe(false);
  });

  it('UML §15.4.3 ObjectNode type: an object node typed by a ValueType / Block is committed; by a Requirement is refused', () => {
    const state = activityModel();
    expect(node(state, 'objectNode', 'o1', { typeId: 'Real' }).committed).toBe(true);
    expect(node(state, 'objectNode', 'o2', { typeId: 'Car' }).committed).toBe(true);
    expect(node(state, 'objectNode', 'o3', { typeId: 'R1' }).committed).toBe(false);
  });

  it('UML §15.2.3.4 ObjectFlow: output pin → input pin of the same type is committed (kind inferred as object flow)', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(node(state, 'action', 'a2').committed).toBe(true);
    expect(pin(state, 'a1', 'a1.out', 'out', 'Real').committed).toBe(true);
    expect(pin(state, 'a2', 'a2.in', 'in', 'Real').committed).toBe(true);
    expect(flow(state, 'a1.out', 'a2.in', 'of').committed).toBe(true);
    expect(activityOf(state).edges.find(e => e.id === 'of')?.kind).toBe('objectFlow');
  });

  it('UML §15.2.3.4 ObjectFlow::compatible_types: subtype → supertype is legal (Car → Vehicle)', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(node(state, 'action', 'a2').committed).toBe(true);
    expect(pin(state, 'a1', 'a1.out', 'out', 'Car').committed).toBe(true);
    expect(pin(state, 'a2', 'a2.in', 'in', 'Vehicle').committed).toBe(true);
    expect(flow(state, 'a1.out', 'a2.in', 'of').committed).toBe(true);
  });

  it('UML §15.2.3.4 ObjectFlow::compatible_types: supertype → subtype is refused (downstream must be same or supertype)', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(node(state, 'action', 'a2').committed).toBe(true);
    expect(pin(state, 'a1', 'a1.out', 'out', 'Vehicle').committed).toBe(true);
    expect(pin(state, 'a2', 'a2.in', 'in', 'Car').committed).toBe(true);
    expect(flow(state, 'a1.out', 'a2.in', 'of').committed).toBe(false);
  });

  it('UML §15.2.3.4 ObjectFlow::compatible_types: unrelated types are refused (canvas and gateway)', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(node(state, 'action', 'a2').committed).toBe(true);
    expect(pin(state, 'a1', 'a1.out', 'out', 'Car').committed).toBe(true);
    expect(pin(state, 'a2', 'a2.in', 'in', 'Wheel').committed).toBe(true);
    expect(flow(state, 'a1.out', 'a2.in', 'of').committed).toBe(false);
    expectRefused(state, patchEdges(state, [...activityOf(state).edges, { id: 'of', kind: 'objectFlow', sourceId: 'a1.out', targetId: 'a2.in' }]));
  });

  it('UML §15.2.3.4 compatible_types "with optionally intervening ControlNodes": Car → decision → Wheel pin is refused or flagged', () => {
    const state = activityModel();
    expect(node(state, 'objectNode', 'o1', { typeId: 'Car' }).committed).toBe(true);
    expect(node(state, 'decision', 'd').committed).toBe(true);
    expect(node(state, 'action', 'a2').committed).toBe(true);
    expect(node(state, 'action', 'a3').committed).toBe(true);
    expect(pin(state, 'a2', 'a2.in', 'in', 'Wheel').committed).toBe(true);
    expect(pin(state, 'a3', 'a3.in', 'in', 'Car').committed).toBe(true);
    expect(flow(state, 'o1', 'd', 'x1', 'objectFlow').committed).toBe(true);
    expect(flow(state, 'd', 'a3.in', 'x2', 'objectFlow', 'ok').committed).toBe(true);
    const bad = flow(state, 'd', 'a2.in', 'x3', 'objectFlow', 'else');
    expect(!bad.committed || activityErrors(state).includes('OBJECT_FLOW_TYPE_MISMATCH')).toBe(true);
  });

  it('UML §16.2.3 OutputPin: an object flow cannot enter an output pin, nor leave an input pin', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(node(state, 'action', 'a2').committed).toBe(true);
    expect(pin(state, 'a1', 'a1.in', 'in', 'Real').committed).toBe(true);
    expect(pin(state, 'a2', 'a2.out', 'out', 'Real').committed).toBe(true);
    expect(flow(state, 'a1.in', 'a2.out', 'bad', 'objectFlow').committed).toBe(false);
  });

  it('UML §15.2.3.4 ObjectFlow: an object flow between two actions without pins is refused (it needs object nodes/pins)', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(node(state, 'action', 'a2').committed).toBe(true);
    expect(flow(state, 'a1', 'a2', 'bad', 'objectFlow').committed).toBe(false);
  });

  it('UML §15.2.3.3 ControlFlow: a control flow to or from a pin is refused', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(node(state, 'action', 'a2').committed).toBe(true);
    expect(pin(state, 'a2', 'a2.in', 'in', 'Real').committed).toBe(true);
    expect(flow(state, 'a1', 'a2.in', 'bad', 'controlFlow').committed).toBe(false);
  });

  it('UML §15.2.3.3 ControlFlow::object_nodes: "ControlFlows may not have ObjectNodes at either end" — control flow into an object node is refused (canvas and gateway)', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(node(state, 'objectNode', 'o1', { typeId: 'Real' }).committed).toBe(true);
    expect(flow(state, 'a1', 'o1', 'bad', 'controlFlow').committed).toBe(false);
    expectRefused(state, patchEdges(state, [...activityOf(state).edges, { id: 'bad', kind: 'controlFlow', sourceId: 'a1', targetId: 'o1' }]));
  });

  it('UML §15.2.3.3 ControlFlow::object_nodes: control flow out of an object node is refused', () => {
    const state = activityModel();
    expect(node(state, 'objectNode', 'o1', { typeId: 'Real' }).committed).toBe(true);
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(flow(state, 'o1', 'a1', 'bad', 'controlFlow').committed).toBe(false);
  });

  it('UML §15.4.3.2 ActivityParameterNode: a parameter node is bound to a parameter of its Activity with that parameter\'s type', () => {
    const state = activityModel();
    expect(node(state, 'activityParameterNode', 'apn', { name: 'speed', typeId: 'Real', newParameterId: 'p.speed' }).committed).toBe(true);
    const activity = activityOf(state);
    expect(activity.parameters).toEqual([expect.objectContaining({ id: 'p.speed', name: 'speed', typeId: 'Real' })]);
    expect(activity.nodes.find(n => n.id === 'apn')).toMatchObject({ parameterId: 'p.speed' });
  });

  it('UML §15.4.3.2 ActivityParameterNode::type: a node whose type differs from its parameter\'s type is refused or flagged', () => {
    const state = activityModel();
    expect(node(state, 'activityParameterNode', 'apn', { name: 'speed', typeId: 'Real', newParameterId: 'p.speed' }).committed).toBe(true);
    const changed = attempt(state, buildUpdateActivityNodeCommand(state.repository, { activityId: ACT, nodeId: 'apn', typeId: 'Wheel' }));
    expect(!changed.committed || activityFindings(state).length > 0).toBe(true);
  });

  it('UML §15.4.3.2 ActivityParameterNode::has_parameters: an "in" parameter node with an incoming edge is refused or flagged', () => {
    const state = activityModel();
    expect(node(state, 'activityParameterNode', 'apn', { name: 'speed', typeId: 'Real', newParameterId: 'p.speed' }).committed).toBe(true);
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(pin(state, 'a1', 'a1.out', 'out', 'Real').committed).toBe(true);
    const into = flow(state, 'a1.out', 'apn', 'bad', 'objectFlow');
    expect(!into.committed || activityFindings(state).length > 0).toBe(true);
  });

  it('UML §16.2.3 Pin::isStream / SysML 1.6 §11.3.2 «continuous»/«rate»: a pin can be marked streaming', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(pin(state, 'a1', 'a1.in', 'in', 'Real').committed).toBe(true);
    const nodes = activityOf(state).nodes.map(n => n.id === 'a1' ? { ...n, pins: n.pins!.map(p => ({ ...p, isStream: true })) } : n);
    mustCommit(state, { type: 'updateElement', elementId: ACT, patch: { nodes } });
    expect((activityOf(state).nodes.find(n => n.id === 'a1')!.pins![0] as unknown as { isStream?: boolean }).isStream).toBe(true);
    // The Activity workspace offers a streaming toggle only if the field is part of the model.
    expect(Object.keys(activityOf(state).nodes.find(n => n.id === 'a1')!.pins![0])).toContain('isStream');
    const fresh = activityModel();
    expect(node(fresh, 'action', 'a1').committed).toBe(true);
    expect(attempt(fresh, buildAddActivityPinCommand(fresh.repository, { activityId: ACT, nodeId: 'a1', id: 'sp', direction: 'in', typeId: 'Real', isStream: true } as never)).committed).toBe(true);
    expect((activityOf(fresh).nodes[0].pins![0] as unknown as { isStream?: boolean }).isStream).toBe(true);
  });
});

describe('Activity — partitions / swimlanes and «allocate» (UML 2.5.1 §15.6, SysML 1.6 §15.3.2.1)', () => {
  it('UML §15.6.3.1 ActivityPartition::represents: a swimlane representing a Block is committed', () => {
    const state = activityModel();
    expect(attempt(state, buildAddPartitionCommand(state.repository, { activityId: ACT, id: 'lane1', name: 'Car', representsId: 'Car' })).committed).toBe(true);
    expect(activityOf(state).partitions[0]).toMatchObject({ id: 'lane1', representsId: 'Car' });
  });

  it('SysML 1.6 §11.3.2 / Cameo allocation swimlanes: a swimlane representing a part property is committed', () => {
    const state = activityModel();
    expect(attempt(state, buildAddPartitionCommand(state.repository, { activityId: ACT, id: 'lane1', name: 'engine', representsId: 'Car.engine' })).committed).toBe(true);
  });

  it('UML §15.6.3.1 represents is a Classifier or Property: a swimlane representing a Requirement is refused (canvas and gateway)', () => {
    const state = activityModel();
    expect(attempt(state, buildAddPartitionCommand(state.repository, { activityId: ACT, id: 'lane1', name: 'L' })).committed).toBe(true);
    expect(attempt(state, buildSetPartitionRepresentsCommand(state.repository, { activityId: ACT, partitionId: 'lane1', representsId: 'R1' })).committed).toBe(false);
    const partitions = activityOf(state).partitions.map(p => ({ ...p, representsId: 'R1' }));
    expectRefused(state, { type: 'updateElement', elementId: ACT, patch: { partitions } });
  });

  it('UML §15.6.3.1: a node placed in a swimlane is recorded in the partition', () => {
    const state = activityModel();
    expect(attempt(state, buildAddPartitionCommand(state.repository, { activityId: ACT, id: 'lane1', name: 'Car', representsId: 'Car' })).committed).toBe(true);
    expect(node(state, 'action', 'a1', { partitionId: 'lane1' }).committed).toBe(true);
    expect(activityOf(state).partitions[0].nodeIds).toEqual(['a1']);
  });

  it('UML §15.6.3.1 partitions do not own nodes: removing a swimlane keeps its nodes', () => {
    const state = activityModel();
    expect(attempt(state, buildAddPartitionCommand(state.repository, { activityId: ACT, id: 'lane1', name: 'Car', representsId: 'Car' })).committed).toBe(true);
    expect(node(state, 'action', 'a1', { partitionId: 'lane1' }).committed).toBe(true);
    applyPlan(state, buildRemovePartitionCommand(state.repository, { activityId: ACT, partitionId: 'lane1' }));
    expect(activityOf(state).partitions).toEqual([]);
    expect(activityOf(state).nodes.map(n => n.id)).toEqual(['a1']);
  });

  it('SysML 1.6 §15.3.2.1 «allocate»: action → Block allocation is committed and listed as allocatedTo', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    mustCommit(state, buildCreateAllocationCommand(state.repository, 'a1', 'Engine'));
    expect(allocatedTo(state.repository, 'a1').map(link => link.element.id)).toContain('Engine');
  });

  it('SysML 1.6 §15.3.2.1 «allocate»: Activity → Block allocation is committed', () => {
    const state = activityModel();
    mustCommit(state, buildCreateAllocationCommand(state.repository, ACT, 'Engine'));
    expect(Object.values(state.repository.relationships).some(r => r.kind === 'allocation' && r.sourceId === ACT && r.targetId === 'Engine')).toBe(true);
  });

  it('Cameo delete: deleting the Block a swimlane represents leaves no dangling represents (repository validates)', () => {
    const state = activityModel();
    mustCommit(state, { type: 'createElement', element: createBlock({ id: 'Driver', name: 'Driver', ownerId: PKG }) });
    expect(attempt(state, buildAddPartitionCommand(state.repository, { activityId: ACT, id: 'lane1', name: 'Driver', representsId: 'Driver' })).committed).toBe(true);
    const result = deleteConfirmed(state, ['Driver']);
    expect(result.committed).toBe(true);
    expect(state.repository.definitions.Driver).toBeUndefined();
    expect(validateSysmlRepository(state.repository).diagnostics.filter(d => d.severity === 'error')).toEqual([]);
  });

  it('Cameo delete: deleting the type of a pin leaves no dangling pin type (repository validates)', () => {
    const state = activityModel();
    mustCommit(state, { type: 'createElement', element: createBlock({ id: 'Cargo', name: 'Cargo', ownerId: PKG }) });
    expect(node(state, 'action', 'a1').committed).toBe(true);
    expect(pin(state, 'a1', 'a1.in', 'in', 'Cargo').committed).toBe(true);
    const result = deleteConfirmed(state, ['Cargo']);
    expect(result.committed).toBe(true);
    expect(validateSysmlRepository(state.repository).diagnostics.filter(d => d.severity === 'error')).toEqual([]);
  });

  it('Cameo delete: deleting an allocated action also deletes its «allocate»; one undo restores both', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1').committed).toBe(true);
    mustCommit(state, buildCreateAllocationCommand(state.repository, 'a1', 'Engine'));
    const before = canon({ activity: activityOf(state), relationships: state.repository.relationships });
    const plan = buildRemoveActivityNodeCommand(state.repository, { activityId: ACT, nodeId: 'a1', diagramPresentations: state.diagramPresentations });
    const removed = plan.ok ? run(state, plan.command).committed : deleteConfirmed(state, ['a1']).committed;
    expect(removed).toBe(true);
    expect(activityOf(state).nodes.some(n => n.id === 'a1')).toBe(false);
    expect(Object.values(state.repository.relationships).some(r => r.kind === 'allocation')).toBe(false);
    mustCommit(state, { type: 'undo' } as SysmlEditorCommand);
    expect(canon({ activity: activityOf(state), relationships: state.repository.relationships })).toBe(before);
  });
});

describe('Activity — deletion cascade and undo', () => {
  it('UML §15.2 ActivityEdge ends: removing an action removes the edges at it and its pins; one undo restores all', () => {
    const state = activityModel();
    simpleFlow(state);
    expect(pin(state, 'a1', 'a1.out', 'out', 'Real').committed).toBe(true);
    const before = canon(activityOf(state));
    applyPlan(state, buildRemoveActivityNodeCommand(state.repository, { activityId: ACT, nodeId: 'a1', diagramPresentations: state.diagramPresentations }));
    expect(activityOf(state).nodes.some(n => n.id === 'a1')).toBe(false);
    expect(activityOf(state).edges.map(e => e.id)).toEqual(['e3']);
    expect(state.diagramPresentations?.[AD]?.elementIds ?? []).not.toContain('a1');
    mustCommit(state, { type: 'undo' } as SysmlEditorCommand);
    expect(canon(activityOf(state))).toBe(before);
  });

  it('deleting a called Activity turns the calling action into an opaque action (no dangling call)', () => {
    const state = activityModel();
    expect(node(state, 'action', 'a1', { behaviorId: 'brake' }).committed).toBe(true);
    const result = deleteConfirmed(state, ['brake']);
    expect(result.committed).toBe(true);
    expect(state.repository.definitions.brake).toBeUndefined();
    expect(state.repository.diagrams.adBrake).toBeUndefined();
    expect(activityOf(state).nodes.find(n => n.id === 'a1')?.behaviorId).toBeUndefined();
    expect(validateSysmlRepository(state.repository).diagnostics.filter(d => d.severity === 'error')).toEqual([]);
  });

  it('UML §7.4 ownership cascade: deleting the owning Block deletes its owned Activity and the Activity Diagram; one undo restores them', () => {
    const state = activityModel();
    simpleFlow(state);
    const before = canon({ act: state.repository.definitions[ACT], diag: state.repository.diagrams[AD], car: state.repository.definitions.Car });
    const result = deleteConfirmed(state, ['Car']);
    expect(result.committed).toBe(true);
    expect(state.repository.definitions[ACT]).toBeUndefined();
    expect(state.repository.diagrams[AD]).toBeUndefined();
    mustCommit(state, { type: 'undo' } as SysmlEditorCommand);
    expect(canon({ act: state.repository.definitions[ACT], diag: state.repository.diagrams[AD], car: state.repository.definitions.Car })).toBe(before);
  });

  it('a refused edge leaves the repository unchanged (revision included)', () => {
    const state = activityModel();
    simpleFlow(state);
    expectRefused(state, patchEdges(state, [...activityOf(state).edges, { id: 'bad', kind: 'controlFlow', sourceId: 'missing', targetId: 'a1' }]));
  });
});

// ---------------------------------------------------------------------------
// State machines (UML 2.5.1 Clause 14, SysML 1.6 Clause 13)
// ---------------------------------------------------------------------------

interface SmHarness extends StateMachineAdapterHarness { commits: number }

function smHarness(): SmHarness {
  let snapshot: StateMachineExplorerSnapshot = {
    states: [], transitions: [], junctions: [],
    layers: [{ id: 'root', name: 'Root Region', parentStateId: null, stateIds: [], transitionIds: [], junctionIds: [] }],
    diagrams: [], revision: 1,
  };
  const harness: SmHarness = {
    commits: 0,
    getSnapshot: () => snapshot,
    onCommit: next => { harness.commits += 1; snapshot = { ...next, revision: (snapshot.revision ?? 1) + 1 }; },
  };
  return harness;
}

function smBus(harness: SmHarness) {
  const adapter = createStateMachineExplorerAdapter(harness);
  return {
    adapter,
    dispatch(command: ModelExplorerCommand) {
      const pre = adapter.preflight(command);
      if (pre.diagnostics.some(d => d.severity === 'error') || pre.impact) return pre;
      return adapter.execute(command);
    },
  };
}

function created(result: { committed: boolean; selectedIds?: string[]; diagnostics: Array<{ code: string }> }): string {
  if (!result.committed || !result.selectedIds?.[0]) throw new Error(`expected commit, got ${result.diagnostics.map(d => d.code).join(',')}`);
  return result.selectedIds[0];
}

/** The shared Validate / Generate C/H front end, as the app runs it on the current editor state. */
function frontEnd(snapshot: StateMachineExplorerSnapshot) {
  return runSmFrontEnd({
    tickMs: 10, states: snapshot.states, junctions: snapshot.junctions, transitions: snapshot.transitions,
    variables: [{ id: 'go', name: 'go', type: 'bool', initialValue: 'false', currentValue: false, visibleInScope: true }],
    layers: snapshot.layers, safetyMode: false,
  });
}
const frontEndErrorIds = (snapshot: StateMachineExplorerSnapshot) => frontEnd(snapshot).errors.map(e => e.id);

/** Root region: Idle (initial) → Running ⟷ Idle, with guards on `go`. */
function smModel() {
  const harness = smHarness();
  const bus = smBus(harness);
  const idle = created(bus.dispatch({ type: 'createElement', ownerId: 'root', elementKind: 'state', name: 'Idle' }));
  const running = created(bus.dispatch({ type: 'createElement', ownerId: 'root', elementKind: 'state', name: 'Running' }));
  const t1 = created(bus.dispatch({ type: 'createRelationship', relationshipKind: 'transition', sourceId: idle, targetId: running }));
  const t2 = created(bus.dispatch({ type: 'createRelationship', relationshipKind: 'transition', sourceId: running, targetId: idle }));
  const setTransition = (id: string, patch: Partial<TransitionData>) => {
    const snap = harness.getSnapshot();
    harness.onCommit({ ...snap, transitions: snap.transitions.map(t => t.id === id ? { ...t, ...patch } : t) }, 'update transition');
  };
  setTransition(t1, { condition: 'go' });
  setTransition(t2, { condition: '!go' });
  return { harness, bus, idle, running, t1, t2, setTransition };
}

const setState = (harness: SmHarness, id: string, patch: Partial<StateData>) => {
  const snap = harness.getSnapshot();
  harness.onCommit({ ...snap, states: snap.states.map(s => s.id === id ? { ...s, ...patch } : s) }, 'update state');
};

describe('State machine — regions, states and the initial (default) transition (UML 2.5.1 §14.2.3.2, §14.2.3.4)', () => {
  it('a well-formed machine passes Validate / Generate C/H front end', () => {
    const { harness } = smModel();
    const result = frontEnd(harness.getSnapshot());
    expect(result.errors).toEqual([]);
    expect(result.ir).toBeDefined();
  });

  it('UML §14.2.3.2 Region: a state is owned by exactly one region (the root region lists it)', () => {
    const { harness, idle } = smModel();
    const owners = harness.getSnapshot().layers.filter(l => l.stateIds.includes(idle));
    expect(owners.map(l => l.id)).toEqual(['root']);
  });

  it('UML §14.2.3.4.? default entry: the first state of a region is its initial target (AutoStart), later ones are not', () => {
    const { harness, idle, running } = smModel();
    const states = harness.getSnapshot().states;
    expect(states.find(s => s.id === idle)?.autostart).toBe(true);
    expect(states.find(s => s.id === running)?.autostart).toBe(false);
  });

  it('UML §14.5.6 Region::initial_vertex "at most one initial Vertex": making a second state AutoStart clears the first', () => {
    const { harness, idle, running } = smModel();
    const next = applyAutostartEdit(harness.getSnapshot().states, running, true);
    expect(next.filter(s => s.autostart).map(s => s.id)).toEqual([running]);
    expect(next.find(s => s.id === idle)?.autostart).toBe(false);
  });

  it('UML §14.5.6 Region::initial_vertex: two default entries in one region are an error at Validate', () => {
    const { harness, running } = smModel();
    setState(harness, running, { autostart: true });
    expect(frontEndErrorIds(harness.getSnapshot())).toContain('OR_DEFAULT_PATH_REQUIRED');
  });

  it('UML §14.2.3.4.3 / Cameo: a region with states but no initial is reported at Validate', () => {
    const { harness, idle } = smModel();
    setState(harness, idle, { autostart: false });
    expect(frontEndErrorIds(harness.getSnapshot())).toContain('OR_DEFAULT_PATH_REQUIRED');
  });

  it('UML §14.5.6 Pseudostate: the tree offers Initial, Final State and Choice in a region (Cameo palette)', () => {
    const { bus } = smModel();
    const offered = bus.adapter.capabilities(['root']).filter(c => c.kind === 'createElement').map(c => c.elementKind);
    expect(offered).toEqual(expect.arrayContaining(['initial', 'final', 'choice']));
  });

  it('UML §14.5.6 Pseudostate::initial_vertex "an initial Vertex can have at most one outgoing Transition": a second one is refused or flagged', () => {
    const { harness, bus, idle, running } = smModel();
    const init = created(bus.dispatch({ type: 'createElement', ownerId: 'root', elementKind: 'initial' }));
    created(bus.dispatch({ type: 'createRelationship', relationshipKind: 'transition', sourceId: init, targetId: idle }));
    const second = bus.dispatch({ type: 'createRelationship', relationshipKind: 'transition', sourceId: init, targetId: running });
    expect(!second.committed || frontEnd(harness.getSnapshot()).errors.length > 0).toBe(true);
  });

  it('UML §14.5.11 Transition::initial_transition: a transition out of the initial pseudostate with a guard is refused or flagged', () => {
    const { harness, bus, idle, setTransition } = smModel();
    const init = created(bus.dispatch({ type: 'createElement', ownerId: 'root', elementKind: 'initial' }));
    const t = created(bus.dispatch({ type: 'createRelationship', relationshipKind: 'transition', sourceId: init, targetId: idle }));
    setTransition(t, { condition: 'go' });
    expect(frontEnd(harness.getSnapshot()).errors.length).toBeGreaterThan(0);
  });

  it('UML §14.5.4 FinalState::no_outgoing_transitions: a final (terminal) state with an outgoing transition is flagged at Validate', () => {
    const { harness, running } = smModel();
    setState(harness, running, { isTerminalState: true });
    // Running → Idle still exists.
    expect(frontEnd(harness.getSnapshot()).errors.length).toBeGreaterThan(0);
  });

  it('UML §14.5.6 Pseudostate (initial): a transition INTO an initial pseudostate is refused', () => {
    const { bus, idle } = smModel();
    const init = created(bus.dispatch({ type: 'createElement', ownerId: 'root', elementKind: 'initial' }));
    const into = bus.dispatch({ type: 'createRelationship', relationshipKind: 'transition', sourceId: idle, targetId: init });
    expect(into.committed).toBe(false);
  });
});

describe('State machine — composite and orthogonal states (UML 2.5.1 §14.2.3.4.2–4.3)', () => {
  function composite() {
    const base = smModel();
    const region = created(base.bus.dispatch({ type: 'createElement', ownerId: base.running, elementKind: 'region', name: 'Drive' }));
    const slow = created(base.bus.dispatch({ type: 'createElement', ownerId: region, elementKind: 'state', name: 'Slow' }));
    const fast = created(base.bus.dispatch({ type: 'createElement', ownerId: region, elementKind: 'state', name: 'Fast' }));
    const inner = created(base.bus.dispatch({ type: 'createRelationship', relationshipKind: 'transition', sourceId: slow, targetId: fast }));
    base.setTransition(inner, { condition: 'go' });
    return { ...base, region, slow, fast, inner };
  }

  it('UML §14.2.3.4.2 composite state: a region created in a state makes it composite; its substates belong to that region', () => {
    const { harness, running, region, slow, fast } = composite();
    const layer = harness.getSnapshot().layers.find(l => l.id === region)!;
    expect(layer.parentStateId).toBe(running);
    expect(layer.stateIds).toEqual([slow, fast]);
    expect(harness.getSnapshot().states.find(s => s.id === slow)?.autostart).toBe(true);
    expect(frontEnd(harness.getSnapshot()).errors).toEqual([]);
  });

  it('UML §14.2.3.4.3 orthogonal state: a second region in the same state is committed (Cameo "Add Region")', () => {
    const { bus, running } = composite();
    const second = bus.dispatch({ type: 'createElement', ownerId: running, elementKind: 'region', name: 'Lights' });
    expect(second.committed).toBe(true);
  });

  it('ADIA orthogonality (AND decomposition): parallel substates are all entered with their parent', () => {
    const { harness, slow, fast } = composite();
    // Slow keeps the region's default entry; Fast is entered only because it is orthogonal to Slow.
    setState(harness, slow, { isParallel: true, autostart: true });
    setState(harness, fast, { isParallel: true, autostart: false });
    const unreachable = findUnreachableStates(harness.getSnapshot().states, harness.getSnapshot().transitions).map(s => s.id);
    expect(unreachable).not.toContain(fast);
    expect(unreachable).not.toContain(slow);
  });

  it('UML §14.2.3.4.3: a region mixing parallel and exclusive substates is ambiguous — an error at Validate', () => {
    const { harness, slow } = composite();
    setState(harness, slow, { isParallel: true });
    expect(frontEndErrorIds(harness.getSnapshot())).toContain('MIGRATION_AMBIGUOUS_DECOMPOSITION');
  });

  it('deleting a composite state cascades its region, substates and every transition at them — one commit (one undo step)', () => {
    const { harness, bus, running, region, slow, fast, inner, t1, t2 } = composite();
    // A transition from the outside into a substate (UML compound transition crossing the boundary).
    const cross = created(bus.dispatch({ type: 'createRelationship', relationshipKind: 'transition', sourceId: harness.getSnapshot().states.find(s => s.name === 'Idle')!.id, targetId: fast }));
    const before = harness.commits;
    const result = bus.dispatch({ type: 'delete', elementIds: [running] });
    expect(result.committed).toBe(true);
    expect(harness.commits - before).toBe(1);
    const snap = harness.getSnapshot();
    expect(snap.states.map(s => s.id)).not.toEqual(expect.arrayContaining([running]));
    for (const gone of [running, slow, fast]) expect(snap.states.some(s => s.id === gone)).toBe(false);
    expect(snap.layers.some(l => l.id === region)).toBe(false);
    for (const gone of [inner, t1, t2, cross]) expect(snap.transitions.some(t => t.id === gone)).toBe(false);
    for (const layer of snap.layers) {
      for (const id of layer.transitionIds) expect(snap.transitions.some(t => t.id === id)).toBe(true);
    }
  });
});

describe('State machine — history, junction / choice (UML 2.5.1 §14.2.3.4.? history, §14.5.6)', () => {
  it('UML §14.5.6 shallowHistory: setting History on a composite state places H in the state\'s own region', () => {
    const { harness, running } = smModel();
    const snap = harness.getSnapshot();
    const next = applyStateHistoryChange({ layers: snap.layers, junctions: snap.junctions, transitions: snap.transitions },
      { id: running, name: 'Running' }, 'shallow', { newLayerId: 'runRegion', newJunctionId: 'h1' }, { x: 60, y: 60 }, '#f90');
    expect(getStateHistoryType(next.layers, next.junctions, running)).toBe('shallow');
    expect(next.layers.find(l => l.parentStateId === running)?.junctionIds).toContain('h1');
  });

  it('UML §14.5.6 deepHistory: switching to deep re-types the same junction (H → H*)', () => {
    const { harness, running } = smModel();
    const snap = harness.getSnapshot();
    const shallow = applyStateHistoryChange({ layers: snap.layers, junctions: snap.junctions, transitions: snap.transitions },
      { id: running, name: 'Running' }, 'shallow', { newLayerId: 'runRegion', newJunctionId: 'h1' }, { x: 60, y: 60 }, '#f90');
    const deep = applyStateHistoryChange(shallow, { id: running, name: 'Running' }, 'deep', { newLayerId: 'x', newJunctionId: 'h2' }, { x: 60, y: 60 }, '#f90');
    expect(getStateHistoryType(deep.layers, deep.junctions, running)).toBe('deep');
    expect(deep.junctions.filter(j => j.type === 'history' || j.type === 'deep-history').map(j => [j.id, j.type, j.name])).toEqual([['h1', 'deep-history', 'H*']]);
  });

  it('UML §14.5.6 Region: at most one shallow and one deep history vertex — two history junctions in one region are an error', () => {
    const { harness, bus, running } = smModel();
    const region = created(bus.dispatch({ type: 'createElement', ownerId: running, elementKind: 'region' }));
    created(bus.dispatch({ type: 'createElement', ownerId: region, elementKind: 'state', name: 'Inner' }));
    created(bus.dispatch({ type: 'createElement', ownerId: region, elementKind: 'history' }));
    created(bus.dispatch({ type: 'createElement', ownerId: region, elementKind: 'history' }));
    const ids = frontEndErrorIds(harness.getSnapshot());
    expect(ids.some(id => id === 'HISTORY_OWNER_AMBIGUOUS' || id === 'HISTORY_OWNERSHIP_INVALID')).toBe(true);
  });

  it('UML §14.5.6 junction: a static branch with two guarded outgoing transitions validates', () => {
    const { harness, bus, idle, running, t1, setTransition } = smModel();
    const j = created(bus.dispatch({ type: 'createElement', ownerId: 'root', elementKind: 'junction' }));
    const snap = harness.getSnapshot();
    harness.onCommit({ ...snap, transitions: snap.transitions.map(t => t.id === t1 ? { ...t, targetId: j } : t) }, 'retarget');
    const a = created(bus.dispatch({ type: 'createRelationship', relationshipKind: 'transition', sourceId: j, targetId: running }));
    const b = created(bus.dispatch({ type: 'createRelationship', relationshipKind: 'transition', sourceId: j, targetId: idle }));
    setTransition(a, { condition: 'go' });
    setTransition(b, { condition: '!go' });
    expect(frontEnd(harness.getSnapshot()).errors).toEqual([]);
  });

  it('UML §14.5.6 junction: a cycle made only of junctions (no state) is an error', () => {
    const { harness, bus } = smModel();
    const j1 = created(bus.dispatch({ type: 'createElement', ownerId: 'root', elementKind: 'junction' }));
    const j2 = created(bus.dispatch({ type: 'createElement', ownerId: 'root', elementKind: 'junction' }));
    created(bus.dispatch({ type: 'createRelationship', relationshipKind: 'transition', sourceId: j1, targetId: j2 }));
    created(bus.dispatch({ type: 'createRelationship', relationshipKind: 'transition', sourceId: j2, targetId: j1 }));
    expect(frontEnd(harness.getSnapshot()).errors.length).toBeGreaterThan(0);
  });
});

describe('State machine — behaviours and transitions (UML 2.5.1 §14.2.3.4.5 entry/exit/do, §14.2.3.8 transitions)', () => {
  it('UML §14.2.3.4.5 State::entry / doActivity / exit: the three behaviours are kept and reach the semantic model', () => {
    const { harness, running } = smModel();
    setState(harness, running, { entry: 'go = true;', during: 'go = go;', exit: 'go = false;' });
    const ir = frontEnd(harness.getSnapshot()).ir!;
    expect(ir.states[running]).toMatchObject({ entrySource: 'go = true;', duringSource: 'go = go;', exitSource: 'go = false;' });
  });

  it('UML §14.2.3.8 Transition::guard is a side-effect-free constraint: an assignment in a guard is an error', () => {
    const { harness, t1, setTransition } = smModel();
    setTransition(t1, { condition: 'go = true' });
    expect(frontEnd(harness.getSnapshot()).errors.length).toBeGreaterThan(0);
  });

  it('UML §14.2.3.8 Transition::effect: an effect behaviour on a transition is kept', () => {
    const { harness, t1, setTransition } = smModel();
    setTransition(t1, { action: 'go = false;' });
    expect(frontEnd(harness.getSnapshot()).errors).toEqual([]);
    expect(harness.getSnapshot().transitions.find(t => t.id === t1)?.action).toBe('go = false;');
  });

  it('UML §14.2.3.8.? completion transition: a transition with no trigger and no guard is legal', () => {
    const { harness, t1, setTransition } = smModel();
    setTransition(t1, { condition: '' });
    expect(frontEnd(harness.getSnapshot()).errors).toEqual([]);
  });

  it('UML §14.5.11 TransitionKind::internal: a self-transition may be internal', () => {
    const { harness, idle } = smModel();
    expect(canTransitionBeInternal({ sourceId: idle, targetId: idle }, harness.getSnapshot().states, harness.getSnapshot().layers)).toBe(true);
  });

  it('UML §14.5.11 Transition::state_is_internal "internal implies source = target": an internal transition between two states is refused', () => {
    const { harness, idle, running, t1, setTransition } = smModel();
    expect(canTransitionBeInternal({ sourceId: idle, targetId: running }, harness.getSnapshot().states, harness.getSnapshot().layers)).toBe(false);
    setTransition(t1, { isInternal: true });
    expect(frontEnd(harness.getSnapshot()).errors.length).toBeGreaterThan(0);
  });

  it('UML §14.5.11 TransitionKind::local: a transition from a composite state to its own substate may be local', () => {
    const { harness, bus, running } = smModel();
    const region = created(bus.dispatch({ type: 'createElement', ownerId: running, elementKind: 'region' }));
    const inner = created(bus.dispatch({ type: 'createElement', ownerId: region, elementKind: 'state', name: 'Inner' }));
    expect(canTransitionBeInternal({ sourceId: running, targetId: inner }, harness.getSnapshot().states, harness.getSnapshot().layers)).toBe(true);
  });

  it('UML §14.2.3.8 Transition::trigger: a transition carries a signal / call / change / time event trigger separate from its guard', () => {
    const { harness, t1, setTransition } = smModel();
    setTransition(t1, { trigger: { kind: 'signal', signalId: 'Start' } } as unknown as Partial<TransitionData>);
    const ir = frontEnd(harness.getSnapshot()).ir!;
    const semantic = JSON.stringify(ir);
    expect(semantic).toContain('Start');
  });

  it('UML §7.4 NamedElement::name is not the guard: renaming a transition in the tree leaves its guard unchanged', () => {
    const { harness, bus, t1 } = smModel();
    const result = bus.dispatch({ type: 'rename', elementId: t1, name: 'accelerate' });
    expect(result.committed).toBe(true);
    expect(harness.getSnapshot().transitions.find(t => t.id === t1)?.condition).toBe('go');
  });

  it('a transition whose source or target was deleted does not survive (no dangling transition)', () => {
    const { harness, bus, idle, t1, t2 } = smModel();
    expect(bus.dispatch({ type: 'delete', elementIds: [idle] }).committed).toBe(true);
    const ids = harness.getSnapshot().transitions.map(t => t.id);
    expect(ids).not.toContain(t1);
    expect(ids).not.toContain(t2);
  });
});

describe('State machine — context Block (UML 2.5.1 §14.2.3.1, §13.2.3 classifierBehavior; SysML 1.6 §13)', () => {
  it('Cameo: the tree offers a State Machine Diagram on a Block', () => {
    expect(SYSML_DIAGRAM_KINDS.block).toContain('stateMachine');
  });

  it('UML §13.2.3 / SysML 1.6 §13: creating a State Machine Diagram on a Block creates a StateMachine owned by that Block (its classifier behaviour)', () => {
    const state = createSysmlGatewayState(createEmptyRepository());
    mustCommit(state, { type: 'createElement', element: createBlock({ id: 'Ctrl', name: 'Controller', ownerId: 'model' }) });
    const bus = createModelExplorerCommandBus(createSysmlExplorerAdapter({ getState: () => state, executeCommand: command => run(state, command) }));
    const result = bus.dispatch({ type: 'createDiagram', ownerId: 'Ctrl', diagramKind: 'stateMachine' });
    expect(result.committed).toBe(true);
    const machine = Object.values(state.repository.definitions).find(d => (d.kind as string) === 'stateMachine');
    expect(machine).toMatchObject({ ownerId: 'Ctrl' });
  });

  it('SysML 1.6 §13 / Cameo: a State Machine Diagram cannot be owned by a Requirement — refused', () => {
    const state = createSysmlGatewayState(createEmptyRepository());
    mustCommit(state, { type: 'createElement', element: createRequirement({ id: 'R1', name: 'R1', ownerId: 'model', text: 't' }) });
    expectRefused(state, { type: 'createDiagram', diagram: createDiagramDefinition({ id: 'smd', ownerId: 'R1', diagramKind: 'stateMachine' }) });
  });
});
