import type {
  ActivityDefinition, ActivityEdge, ActivityNode, ActivityNodeKind, ActivityParameter, ActivityPartitionGroup, ActivityPin,
  SysmlRepository,
} from '../engine/sysml/model';
import type { DiagramPresentation } from '../engine/sysml/presentationState';
import {
  ACTIVITY_NODE_KIND_LABELS, SIGNAL_NODE_KINDS, activityNestedIds, checkActivityEdge, expectedCallPins, findInActivity, isActionKind,
  isObjectEndpoint, isObjectFlowRouter, nodeLabel, resolveActivityEndpoint, resolvesAsPartitionOwner, validateActivity, withActivity,
} from '../engine/sysml/activity';
import { analyzeMutation, impactSeverity } from '../engine/sysml/mutations';
import { collectAffectedPresentationIds, computeImpactHash } from './sysmlCommandGateway';
import { requiresDeletionConfirmation } from './sysmlTransactionAdapter';
import { interactionNestedIds } from '../engine/sysml/interaction';
import { ACTIVITY_NODE_SIZES, type LaneAssignmentProposal } from '../features/sysml/activityDiagramView';
import { generateId } from '../features/modelExplorer/adapters/modelExplorerFactories';
import type { SysmlEditorCommand, SysmlMutationCommand } from './sysmlCommandGateway';

/**
 * Pure command builders for activity content. Every builder returns ONE gateway
 * command (a plain `updateElement` carrying the next arrays, or a `batch` that
 * also touches the diagram presentation), so each user action is one undo step.
 * The pure rules run first: a builder never returns a command that would add an
 * error the activity did not already have.
 */

export interface ActivityPlanDiagnostic { code: string; message: string }
export type ActivityCommandPlan =
  | { ok: true; command: SysmlEditorCommand; createdIds: string[] }
  | { ok: false; diagnostics: ActivityPlanDiagnostic[] };

const fail = (code: string, message: string): ActivityCommandPlan => ({ ok: false, diagnostics: [{ code, message }] });

function activityOf(repo: SysmlRepository, activityId: string): ActivityDefinition | undefined {
  const definition = repo.definitions[activityId];
  return definition?.kind === 'activity' ? definition : undefined;
}

/** Every id already used in the repository, nested ones included. */
export function knownIds(repo: SysmlRepository): Set<string> {
  const ids = new Set<string>();
  for (const collection of [
    repo.packages, repo.diagrams, repo.definitions, repo.usages, repo.connectors, repo.relationships, repo.requirements,
    repo.verificationCases, repo.evidence, repo.baselines, repo.artifacts, repo.actors ?? {}, repo.subjects ?? {},
    repo.useCases ?? {}, repo.extensionPoints ?? {}, repo.diagramReferences ?? {},
  ]) for (const id of Object.keys(collection)) ids.add(id);
  for (const definition of Object.values(repo.definitions)) {
    if (definition.kind === 'block') [...definition.properties, ...definition.ports].forEach(feature => ids.add(feature.id));
    if (definition.kind === 'constraintBlock') definition.parameters.forEach(parameter => ids.add(parameter.id));
    if (definition.kind === 'activity') activityNestedIds(definition).forEach(id => ids.add(id));
    if (definition.kind === 'interaction') interactionNestedIds(definition).forEach(id => ids.add(id));
  }
  return ids;
}

export function freshId(repo: SysmlRepository, prefix: string, requested?: string, extra: Iterable<string> = []): string {
  const taken = knownIds(repo);
  for (const id of extra) taken.add(id);
  if (requested) return requested;
  let id = generateId(prefix);
  while (taken.has(id)) id = generateId(prefix);
  return id;
}

export function uniqueName(base: string, names: Iterable<string>): string {
  const taken = new Set(names);
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}${index}`)) index += 1;
  return `${base}${index}`;
}

/** Errors the candidate has that the current activity does not (so legacy faults never block unrelated edits). */
function introducedErrors(repo: SysmlRepository, current: ActivityDefinition, next: ActivityDefinition): ActivityPlanDiagnostic[] {
  const key = (d: { code: string; elementId?: string }) => `${d.code}|${d.elementId ?? ''}`;
  const before = new Set(validateActivity(repo, current).filter(d => d.severity === 'error').map(key));
  return validateActivity(withActivity(repo, next), next)
    .filter(d => d.severity === 'error' && !before.has(key(d)))
    .map(d => ({ code: d.code, message: d.message }));
}

function commit(
  repo: SysmlRepository,
  current: ActivityDefinition,
  patch: Partial<Pick<ActivityDefinition, 'nodes' | 'edges' | 'partitions' | 'parameters' | 'name'>>,
  createdIds: string[],
  extra: SysmlMutationCommand[] = [],
  extraBefore: SysmlMutationCommand[] = [],
): ActivityCommandPlan {
  const next: ActivityDefinition = { ...current, ...patch };
  const errors = introducedErrors(repo, current, next);
  if (errors.length > 0) return { ok: false, diagnostics: errors };
  const update: SysmlMutationCommand = { type: 'updateElement', elementId: current.id, patch: patch as Record<string, unknown> };
  const commands = [...extraBefore, update, ...extra];
  return { ok: true, command: commands.length === 1 ? update : { type: 'batch', commands }, createdIds };
}

/** Relationships (e.g. «allocate») that end on any of `ids`; removing the nested element would orphan them. */
function relationshipsTouching(repo: SysmlRepository, ids: ReadonlySet<string>): string[] {
  return Object.values(repo.relationships)
    .filter(relationship => ids.has(relationship.sourceId) || ids.has(relationship.targetId))
    .map(relationship => relationship.id);
}

/**
 * Cameo delete: removing a nested element deletes the relationships (for example «allocate») that end on it, in the same
 * command, so one undo restores both. The user already confirmed the removal; the impact hash of deleting those
 * relationships is therefore supplied here.
 */
function cascadeRelationshipDeletion(
  repo: SysmlRepository,
  ids: ReadonlySet<string>,
  diagramPresentations?: Record<string, DiagramPresentation>,
): SysmlMutationCommand[] {
  const relationshipIds = relationshipsTouching(repo, ids);
  if (relationshipIds.length === 0) return [];
  const analyzed = analyzeMutation(repo, { kind: 'deleteElements', elementIds: relationshipIds });
  const affectedPresentationIds = collectAffectedPresentationIds(analyzed.deletedElementIds, diagramPresentations);
  const impact = { ...analyzed, affectedPresentationIds, severity: impactSeverity({ ...analyzed, affectedPresentationIds }) };
  const needsConfirmation = requiresDeletionConfirmation(impact);
  return [{
    type: 'deleteElements',
    elementIds: relationshipIds,
    ...(needsConfirmation ? { confirmedImpactHash: computeImpactHash(impact) } : {}),
  }];
}

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

export interface AddActivityNodeInput {
  activityId: string;
  kind: ActivityNodeKind;
  name?: string;
  id?: string;
  typeId?: string;
  behaviorId?: string;
  /** acceptEventAction (trigger) / sendSignalAction: the Signal. */
  signalId?: string;
  /** activityParameterNode: bind to this existing parameter instead of creating one. */
  parameterId?: string;
  /** Show the node on this Activity Diagram at `position`. */
  diagramId?: string;
  position?: { x: number; y: number };
  /** Add the node to this swimlane in the same command. */
  partitionId?: string;
  /** Test seam. */
  newParameterId?: string;
}

export function buildAddActivityNodeCommand(repo: SysmlRepository, input: AddActivityNodeInput): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  if (!activity) return fail('ACTIVITY_NOT_FOUND', 'The activity does not exist.');
  if (!ACTIVITY_NODE_KIND_LABELS[input.kind]) return fail('INVALID_NODE_KIND', 'That kind of node is not supported.');
  const nodes = activity.nodes ?? [];
  const nodeId = freshId(repo, 'anode', input.id);
  let parameters = activity.parameters ?? [];
  let parameterId = input.parameterId;
  let name = input.name?.trim() ?? '';
  const createdIds = [nodeId];

  if (input.kind === 'activityParameterNode') {
    if (parameterId && !parameters.some(parameter => parameter.id === parameterId)) {
      return fail('MISSING_ACTIVITY_PARAMETER', 'The parameter does not exist in this activity.');
    }
    if (!parameterId) {
      const parameter: ActivityParameter = {
        id: freshId(repo, 'aparam', input.newParameterId, [nodeId]),
        name: name || uniqueName('parameter', parameters.map(candidate => candidate.name)),
        direction: 'in',
        ...(input.typeId ? { typeId: input.typeId } : {}),
      };
      parameters = [...parameters, parameter];
      parameterId = parameter.id;
      createdIds.push(parameter.id);
    }
    name = name || (parameters.find(parameter => parameter.id === parameterId)?.name ?? '');
  } else if (input.kind === 'action' || input.kind === 'objectNode') {
    name = name || uniqueName(input.kind === 'action' ? 'Action' : 'Object', nodes.filter(node => node.kind === input.kind).map(node => node.name));
  } else if (SIGNAL_NODE_KINDS.has(input.kind)) {
    const signalName = input.signalId ? repo.definitions[input.signalId]?.name?.trim() : '';
    name = name || signalName || uniqueName(ACTIVITY_NODE_KIND_LABELS[input.kind], nodes.filter(node => node.kind === input.kind).map(node => node.name));
  }
  if (input.signalId && (!SIGNAL_NODE_KINDS.has(input.kind) || repo.definitions[input.signalId]?.kind !== 'signal')) {
    return fail('MISSING_SIGNAL', 'An accept event or send signal action names a Signal that exists in the model.');
  }

  const node: ActivityNode = {
    id: nodeId,
    kind: input.kind,
    name,
    ...(input.kind === 'action' && input.behaviorId ? { behaviorId: input.behaviorId } : {}),
    ...(isActionKind(input.kind) ? { pins: input.kind === 'action' && input.behaviorId ? callPinsFor(repo, input.behaviorId, [], [nodeId]) : [] } : {}),
    ...(SIGNAL_NODE_KINDS.has(input.kind) && input.signalId ? { signalId: input.signalId } : {}),
    ...((input.kind === 'objectNode' || input.kind === 'activityParameterNode') && input.typeId ? { typeId: input.typeId } : {}),
    ...(input.kind === 'activityParameterNode' && parameterId ? { parameterId } : {}),
  };
  const partitions = input.partitionId
    ? (activity.partitions ?? []).map(partition => partition.id === input.partitionId
      ? { ...partition, nodeIds: [...partition.nodeIds, nodeId] } : partition)
    : undefined;
  if (input.partitionId && !(activity.partitions ?? []).some(partition => partition.id === input.partitionId)) {
    return fail('PARTITION_NOT_FOUND', 'The swimlane does not exist.');
  }

  const extra: SysmlMutationCommand[] = [];
  if (input.diagramId) {
    const size = ACTIVITY_NODE_SIZES[input.kind];
    const position = input.position ?? { x: 80, y: 80 };
    extra.push({
      type: 'addToDiagram',
      diagramId: input.diagramId,
      elementIds: [nodeId],
      coordinates: { [nodeId]: { x: position.x, y: position.y, width: size.width, height: size.height } },
    });
  }
  return commit(
    repo,
    activity,
    { nodes: [...nodes, node], ...(parameters !== activity.parameters ? { parameters } : {}), ...(partitions ? { partitions } : {}) },
    createdIds,
    extra,
  );
}

/** The pins a call-behavior action gets for the parameters of the Activity it calls (UML CallAction argument / result pins). */
function callPinsFor(repo: SysmlRepository, behaviorId: string, existing: readonly ActivityPin[], reserved: Iterable<string> = []): ActivityPin[] {
  const taken = new Set<string>(reserved);
  return expectedCallPins(repo, behaviorId)
    .filter(wanted => !existing.some(pin => pin.direction === wanted.direction && pin.name === wanted.name))
    .map(wanted => {
      const id = freshId(repo, 'apin', undefined, taken);
      taken.add(id);
      return { id, name: wanted.name, direction: wanted.direction, ...(wanted.typeId ? { typeId: wanted.typeId } : {}) };
    });
}

export interface NodeBounds { x: number; y: number; width?: number; height?: number }

/** One command that stores new positions for nodes on a diagram (presentation only). */
export function buildMoveActivityNodesCommand(diagramId: string, moves: Record<string, NodeBounds>): SysmlEditorCommand | undefined {
  const commands: SysmlMutationCommand[] = Object.entries(moves).map(([elementId, bounds]) => ({
    type: 'updatePresentation', diagramId, elementId, presentation: { ...bounds },
  }));
  if (commands.length === 0) return undefined;
  return commands.length === 1 ? commands[0] : { type: 'batch', commands };
}

export function buildRemoveActivityNodeCommand(
  repo: SysmlRepository,
  input: { activityId: string; nodeId: string; diagramPresentations?: Record<string, DiagramPresentation> },
): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  const node = activity?.nodes.find(candidate => candidate.id === input.nodeId);
  if (!activity || !node) return fail('NODE_NOT_FOUND', 'The node does not exist.');
  const endpointIds = new Set([node.id, ...(node.pins ?? []).map(pin => pin.id)]);
  const presentingDiagrams = Object.entries(input.diagramPresentations ?? {})
    .filter(([, presentation]) => presentation.elementIds.includes(node.id))
    .map(([diagramId]) => diagramId);
  return commit(repo, activity, {
    nodes: activity.nodes.filter(candidate => candidate.id !== node.id),
    edges: activity.edges.filter(edge => !endpointIds.has(edge.sourceId) && !endpointIds.has(edge.targetId)),
    partitions: activity.partitions.map(partition => partition.nodeIds.includes(node.id)
      ? { ...partition, nodeIds: partition.nodeIds.filter(id => id !== node.id) } : partition),
  }, [], [], [
    ...cascadeRelationshipDeletion(repo, endpointIds, input.diagramPresentations),
    ...presentingDiagrams.map(diagramId => ({ type: 'removeFromDiagram' as const, diagramId, elementIds: [node.id] })),
  ]);
}

/**
 * Removes several nodes as ONE command (one undo step). Each removal is planned against the
 * result of the previous one, so the whole-array patches never restore an earlier deletion.
 */
export function buildRemoveActivityNodesCommand(
  repo: SysmlRepository,
  input: { activityId: string; nodeIds: readonly string[]; diagramPresentations?: Record<string, DiagramPresentation> },
): ActivityCommandPlan {
  let working = repo;
  const commands: SysmlMutationCommand[] = [];
  for (const nodeId of input.nodeIds) {
    const current = activityOf(working, input.activityId);
    if (!current) return fail('NODE_NOT_FOUND', 'The node does not exist.');
    if (!current.nodes.some(candidate => candidate.id === nodeId)) continue;
    const plan = buildRemoveActivityNodeCommand(working, { activityId: input.activityId, nodeId, diagramPresentations: input.diagramPresentations });
    if (!plan.ok) return plan;
    const planned = plan.command;
    const steps = planned.type === 'batch' ? planned.commands : [planned as SysmlMutationCommand];
    commands.push(...steps);
    for (const step of steps) {
      if (step.type === 'updateElement' && step.elementId === current.id) {
        working = withActivity(working, { ...current, ...(step.patch as Partial<ActivityDefinition>) });
      }
    }
  }
  if (commands.length === 0) return fail('NODE_NOT_FOUND', 'The node does not exist.');
  return { ok: true, command: commands.length === 1 ? commands[0] : { type: 'batch', commands }, createdIds: [] };
}

export interface UpdateActivityNodeInput {
  activityId: string;
  nodeId: string;
  /** `null` clears. */
  behaviorId?: string | null;
  typeId?: string | null;
  parameterId?: string | null;
  signalId?: string | null;
  name?: string;
}

export function buildUpdateActivityNodeCommand(repo: SysmlRepository, input: UpdateActivityNodeInput): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  const node = activity?.nodes.find(candidate => candidate.id === input.nodeId);
  if (!activity || !node) return fail('NODE_NOT_FOUND', 'The node does not exist.');
  const next: ActivityNode = { ...node };
  const apply = <K extends 'behaviorId' | 'typeId' | 'parameterId' | 'signalId'>(key: K, value: string | null | undefined) => {
    if (value === undefined) return;
    if (value === null || value === '') delete next[key]; else (next as unknown as Record<string, unknown>)[key] = value;
  };
  apply('behaviorId', input.behaviorId);
  apply('typeId', input.typeId);
  apply('parameterId', input.parameterId);
  apply('signalId', input.signalId);
  if (input.name !== undefined) next.name = input.name.trim();
  if (input.behaviorId !== undefined && next.behaviorId !== node.behaviorId && node.kind === 'action') {
    // The pins follow the called behavior: pins that mirrored the old one and are unused go, the new parameters get pins.
    const connected = new Set(activity.edges.flatMap(edge => [edge.sourceId, edge.targetId]));
    const previous = expectedCallPins(repo, node.behaviorId);
    const kept = (node.pins ?? []).filter(pin => connected.has(pin.id)
      || !previous.some(old => old.direction === pin.direction && old.name === pin.name));
    next.pins = [...kept, ...(next.behaviorId ? callPinsFor(repo, next.behaviorId, kept) : [])];
  }
  return commit(repo, activity, { nodes: activity.nodes.map(candidate => candidate.id === node.id ? next : candidate) }, []);
}

// ---------------------------------------------------------------------------
// Pins
// ---------------------------------------------------------------------------

export function buildAddActivityPinCommand(
  repo: SysmlRepository,
  input: { activityId: string; nodeId: string; direction: ActivityPin['direction']; name?: string; typeId?: string; id?: string; isStream?: boolean },
): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  const node = activity?.nodes.find(candidate => candidate.id === input.nodeId);
  if (!activity || !node) return fail('NODE_NOT_FOUND', 'The node does not exist.');
  if (!isActionKind(node.kind)) return fail('ACTIVITY_NODE_INVALID_FEATURE', 'Only an action can have pins.');
  const pin: ActivityPin = {
    id: freshId(repo, 'apin', input.id),
    name: input.name?.trim() || uniqueName(input.direction === 'in' ? 'in' : 'out', (node.pins ?? []).map(candidate => candidate.name)),
    direction: input.direction,
    ...(input.typeId ? { typeId: input.typeId } : {}),
    ...(input.isStream ? { isStream: true } : {}),
  };
  return commit(repo, activity, {
    nodes: activity.nodes.map(candidate => candidate.id === node.id ? { ...candidate, pins: [...(candidate.pins ?? []), pin] } : candidate),
  }, [pin.id]);
}

export function buildUpdateActivityPinCommand(
  repo: SysmlRepository,
  input: { activityId: string; pinId: string; name?: string; typeId?: string | null; isStream?: boolean },
): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  const found = activity ? findInActivity(activity, input.pinId) : undefined;
  if (!activity || found?.elementKind !== 'pin') return fail('PIN_NOT_FOUND', 'The pin does not exist.');
  return commit(repo, activity, {
    nodes: activity.nodes.map(node => ({
      ...node,
      ...(node.pins?.some(pin => pin.id === input.pinId) ? {
        pins: node.pins.map(pin => {
          if (pin.id !== input.pinId) return pin;
          const next: ActivityPin = { ...pin };
          if (input.name !== undefined) next.name = input.name.trim();
          if (input.typeId !== undefined) { if (input.typeId) next.typeId = input.typeId; else delete next.typeId; }
          if (input.isStream !== undefined) { if (input.isStream) next.isStream = true; else delete next.isStream; }
          return next;
        }),
      } : {}),
    })),
  }, []);
}

export function buildRemoveActivityPinCommand(
  repo: SysmlRepository,
  input: { activityId: string; pinId: string; diagramPresentations?: Record<string, DiagramPresentation> },
): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  const found = activity ? findInActivity(activity, input.pinId) : undefined;
  if (!activity || found?.elementKind !== 'pin') return fail('PIN_NOT_FOUND', 'The pin does not exist.');
  return commit(repo, activity, {
    nodes: activity.nodes.map(node => node.pins?.some(pin => pin.id === input.pinId)
      ? { ...node, pins: node.pins.filter(pin => pin.id !== input.pinId) } : node),
    edges: activity.edges.filter(edge => edge.sourceId !== input.pinId && edge.targetId !== input.pinId),
  }, [], [], cascadeRelationshipDeletion(repo, new Set([input.pinId]), input.diagramPresentations));
}

// ---------------------------------------------------------------------------
// Edges
// ---------------------------------------------------------------------------

/** The flow kind a connection between two ends must have: pins and object nodes carry object flows. */
export function inferEdgeKind(activity: ActivityDefinition, sourceId: string, targetId: string): ActivityEdge['kind'] {
  const source = resolveActivityEndpoint(activity, sourceId);
  const target = resolveActivityEndpoint(activity, targetId);
  if (source && target && (isObjectEndpoint(source) || isObjectEndpoint(target))) return 'objectFlow';
  if (source && target && isObjectFlowRouter(source) && isObjectFlowRouter(target)
    && activity.edges.some(edge => edge.kind === 'objectFlow'
      && [edge.sourceId, edge.targetId].some(id => id === sourceId || id === targetId))) return 'objectFlow';
  return 'controlFlow';
}

export function buildAddActivityEdgeCommand(
  repo: SysmlRepository,
  input: { activityId: string; sourceId: string; targetId: string; kind?: ActivityEdge['kind']; guard?: string; id?: string },
): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  if (!activity) return fail('ACTIVITY_NOT_FOUND', 'The activity does not exist.');
  const kind = input.kind ?? inferEdgeKind(activity, input.sourceId, input.targetId);
  const verdict = checkActivityEdge(repo, activity, { kind, sourceId: input.sourceId, targetId: input.targetId });
  if (verdict) return fail(verdict.code, verdict.message);
  const edge: ActivityEdge = {
    id: freshId(repo, 'aedge', input.id),
    kind,
    sourceId: input.sourceId,
    targetId: input.targetId,
    ...(input.guard?.trim() ? { guard: input.guard.trim() } : {}),
  };
  return commit(repo, activity, { edges: [...(activity.edges ?? []), edge] }, [edge.id]);
}

export function buildRemoveActivityEdgeCommand(repo: SysmlRepository, input: { activityId: string; edgeId: string }): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  if (!activity || !activity.edges.some(edge => edge.id === input.edgeId)) return fail('EDGE_NOT_FOUND', 'The flow does not exist.');
  return commit(repo, activity, { edges: activity.edges.filter(edge => edge.id !== input.edgeId) }, []);
}

export function buildSetEdgeGuardCommand(
  repo: SysmlRepository,
  input: { activityId: string; edgeId: string; guard: string },
): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  if (!activity || !activity.edges.some(edge => edge.id === input.edgeId)) return fail('EDGE_NOT_FOUND', 'The flow does not exist.');
  const guard = input.guard.trim();
  return commit(repo, activity, {
    edges: activity.edges.map(edge => {
      if (edge.id !== input.edgeId) return edge;
      const { guard: _previous, ...rest } = edge;
      return guard ? { ...rest, guard } : rest;
    }),
  }, []);
}

// ---------------------------------------------------------------------------
// Rename, parameters
// ---------------------------------------------------------------------------

/** Renames the activity itself, a node, a pin, a swimlane or a parameter (one command). */
export function buildRenameActivityElementCommand(
  repo: SysmlRepository,
  input: { activityId: string; elementId: string; name: string },
): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  if (!activity) return fail('ACTIVITY_NOT_FOUND', 'The activity does not exist.');
  const name = input.name.trim();
  if (input.elementId === activity.id) return commit(repo, activity, { name }, []);
  const found = findInActivity(activity, input.elementId);
  if (!found || found.elementKind === 'edge') return fail('ELEMENT_NOT_FOUND', 'That element cannot be renamed.');
  switch (found.elementKind) {
    case 'node':
      return commit(repo, activity, { nodes: activity.nodes.map(node => node.id === input.elementId ? { ...node, name } : node) }, []);
    case 'pin':
      return buildUpdateActivityPinCommand(repo, { activityId: activity.id, pinId: input.elementId, name });
    case 'partition':
      return commit(repo, activity, { partitions: activity.partitions.map(partition => partition.id === input.elementId ? { ...partition, name } : partition) }, []);
    default:
      return commit(repo, activity, { parameters: activity.parameters.map(parameter => parameter.id === input.elementId ? { ...parameter, name } : parameter) }, []);
  }
}

export function buildAddActivityParameterCommand(
  repo: SysmlRepository,
  input: { activityId: string; name?: string; direction?: ActivityParameter['direction']; typeId?: string; id?: string },
): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  if (!activity) return fail('ACTIVITY_NOT_FOUND', 'The activity does not exist.');
  const parameter: ActivityParameter = {
    id: freshId(repo, 'aparam', input.id),
    name: input.name?.trim() || uniqueName('parameter', (activity.parameters ?? []).map(candidate => candidate.name)),
    direction: input.direction ?? 'in',
    ...(input.typeId ? { typeId: input.typeId } : {}),
  };
  return commit(repo, activity, { parameters: [...(activity.parameters ?? []), parameter] }, [parameter.id]);
}

// ---------------------------------------------------------------------------
// Swimlanes (partitions)
// ---------------------------------------------------------------------------

export function buildAddPartitionCommand(
  repo: SysmlRepository,
  input: { activityId: string; name?: string; representsId?: string; id?: string },
): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  if (!activity) return fail('ACTIVITY_NOT_FOUND', 'The activity does not exist.');
  const partitions = activity.partitions ?? [];
  const partition: ActivityPartitionGroup = {
    id: freshId(repo, 'apart', input.id),
    name: input.name?.trim() || uniqueName('Swimlane', partitions.map(candidate => candidate.name)),
    ...(input.representsId ? { representsId: input.representsId } : {}),
    nodeIds: [],
  };
  return commit(repo, activity, { partitions: [...partitions, partition] }, [partition.id]);
}

export function buildRemovePartitionCommand(
  repo: SysmlRepository,
  input: { activityId: string; partitionId: string; diagramPresentations?: Record<string, DiagramPresentation> },
): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  const partition = activity?.partitions.find(candidate => candidate.id === input.partitionId);
  if (!activity || !partition) return fail('PARTITION_NOT_FOUND', 'The swimlane does not exist.');
  return commit(repo, activity, { partitions: activity.partitions.filter(candidate => candidate.id !== partition.id) }, [], [],
    cascadeRelationshipDeletion(repo, new Set([partition.id]), input.diagramPresentations));
}

/** Sets (or clears, with `undefined`) the Block or part a swimlane represents: allocation in swimlane form. */
export function buildSetPartitionRepresentsCommand(
  repo: SysmlRepository,
  input: { activityId: string; partitionId: string; representsId?: string },
): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  if (!activity || !activity.partitions.some(partition => partition.id === input.partitionId)) return fail('PARTITION_NOT_FOUND', 'The swimlane does not exist.');
  if (input.representsId && !resolvesAsPartitionOwner(repo, input.representsId)) {
    return fail('MISSING_PARTITION_REPRESENTS', 'A swimlane can represent a Block or one of its parts.');
  }
  return commit(repo, activity, {
    partitions: activity.partitions.map(partition => {
      if (partition.id !== input.partitionId) return partition;
      const { representsId: _previous, ...rest } = partition;
      return input.representsId ? { ...rest, representsId: input.representsId } : rest;
    }),
  }, []);
}

/** Moves a swimlane one column left (-1) or right (+1). */
export function buildMovePartitionCommand(
  repo: SysmlRepository,
  input: { activityId: string; partitionId: string; direction: -1 | 1 },
): ActivityCommandPlan {
  const activity = activityOf(repo, input.activityId);
  const index = activity?.partitions.findIndex(partition => partition.id === input.partitionId) ?? -1;
  if (!activity || index < 0) return fail('PARTITION_NOT_FOUND', 'The swimlane does not exist.');
  const target = index + input.direction;
  if (target < 0 || target >= activity.partitions.length) return fail('PARTITION_AT_EDGE', 'The swimlane is already at the edge.');
  const partitions = [...activity.partitions];
  [partitions[index], partitions[target]] = [partitions[target], partitions[index]];
  return commit(repo, activity, { partitions }, []);
}

/** Applies confirmed lane proposals in one command: each node leaves its old swimlane and joins the new one. */
export function buildAssignNodesToPartitionsCommand(
  repo: SysmlRepository,
  activityId: string,
  proposals: readonly LaneAssignmentProposal[],
): ActivityCommandPlan {
  const activity = activityOf(repo, activityId);
  if (!activity) return fail('ACTIVITY_NOT_FOUND', 'The activity does not exist.');
  if (proposals.length === 0) return fail('NOTHING_TO_ASSIGN', 'There is no swimlane change to apply.');
  const target = new Map(proposals.map(proposal => [proposal.nodeId, proposal.toPartitionId] as const));
  const partitions = activity.partitions.map(partition => {
    const kept = partition.nodeIds.filter(id => !target.has(id));
    const added = proposals.filter(proposal => proposal.toPartitionId === partition.id).map(proposal => proposal.nodeId);
    return { ...partition, nodeIds: [...kept, ...added] };
  });
  return commit(repo, activity, { partitions }, []);
}
