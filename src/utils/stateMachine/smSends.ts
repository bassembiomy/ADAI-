/**
 * `send(Event, State)` (plan 2026-12-25, WP-6). A send runs the receiver at once, so the C code calls the receiver's
 * state function from within the sender's. Only sends are accepted for which that cannot recurse and cannot take the
 * sender's own state away: the receiver is a branch of a parallel state beside the sender, no transition leaves it, and
 * the sends between receivers form no cycle.
 */
import type { SendNode } from './smExpressions';
import { eventEnumName } from './smEventTriggers';
import { cStateEnumName, limitCIdentifierLength } from './smCIdentifierPolicy';
import type { ModelDiagnostic } from './smModel';
import type { SemanticModel, SemanticTransition } from './smSemanticModel';
import { allStateActions } from './smStateActions';

export const sentEventEnum = (send: SendNode): string => eventEnumName('signal', send.event);

/** The C function of one (receiver, event) pair. */
export const cSendFunction = (send: SendNode): string => limitCIdentifierLength(
  `SM_Send_${cStateEnumName(send.stateId).replace(/^SM_ST_/, '')}_${sentEventEnum(send).replace(/^SM_EVT_SIG_/, '')}`);

export interface SendSite {
  send: SendNode;
  /** The state in whose context the send runs; null for the default path of the chart. */
  senderId: string | null;
  elementId: string;
}

/** The transitions taken on behalf of one source: its own and the segments after their junctions. */
const pathSegments = (ir: SemanticModel, roots: readonly string[]): SemanticTransition[] => {
  const reached = new Set(roots);
  for (const id of reached) {
    const transition = ir.transitions[id];
    if (transition.destinationKind === 'junction') {
      (ir.transitionsBySource[transition.destinationStateId] ?? []).forEach((next) => reached.add(next));
    }
  }
  return [...reached].map((id) => ir.transitions[id]);
};

export const sendSites = (ir: SemanticModel): SendSite[] => {
  const sites: SendSite[] = [];
  const add = (senderId: string | null, elementId: string, actions: ReadonlyArray<ReturnType<typeof allStateActions>[number]>) => {
    for (const action of actions) if (action.kind === 'send') sites.push({ send: action, senderId, elementId });
  };
  const addSegments = (senderId: string | null, roots: readonly string[]) => pathSegments(ir, roots)
    .forEach((segment) => add(senderId, segment.id, [...segment.actions, ...(segment.conditionActions ?? [])]));
  for (const state of Object.values(ir.states)) {
    add(state.id, state.id, allStateActions(state));
    addSegments(state.id, ir.transitionsBySource[state.id] ?? []);
  }
  for (const layer of Object.values(ir.layers)) {
    if (layer.defaultEntryKind === 'junction' && layer.defaultEntryId !== null) {
      addSegments(layer.parentStateId, ir.transitionsBySource[layer.defaultEntryId] ?? []);
    }
  }
  return sites;
};

/** The (receiver, event) pairs the chart sends, one each, in the order of their C names. */
export const sentPairs = (ir: SemanticModel): SendNode[] => [...new Map(sendSites(ir)
  .map(({ send }) => [cSendFunction(send), send] as const)).entries()]
  .sort(([left], [right]) => left.localeCompare(right))
  .map(([, send]) => send);

/** The state and every state that contains it, outermost first. */
const chainOf = (ir: SemanticModel, stateId: string | null): string[] => (stateId === null
  ? [] : [...[...ir.states[stateId].ancestorStateIds].reverse(), stateId]);

const subtreeOf = (ir: SemanticModel, stateId: string): Set<string> => new Set(Object.values(ir.states)
  .filter((state) => state.id === stateId || state.ancestorStateIds.includes(stateId))
  .map((state) => state.id));

/** A transition out of `receiverId`, which a send must never be able to take. */
const transitionOut = (ir: SemanticModel, receiverId: string, inside: ReadonlySet<string>): SemanticTransition | undefined =>
  Object.values(ir.transitions).find((transition) => inside.has(transition.sourceStateId) && transition.routes.some((route) => {
    if (route.exitStateIds.includes(receiverId)) return true;
    const destination = route.destinationStateId
      ?? ir.layers[ir.junctions[route.destinationJunctionId!].layerId].parentStateId;
    return destination === null || !inside.has(destination);
  }));

const usesEvent = (ir: SemanticModel, inside: ReadonlySet<string>, eventEnum: string): boolean =>
  [...inside].some((id) => (ir.states[id].eventActions ?? []).some((item) => item.eventEnum === eventEnum)
    || pathSegments(ir, ir.transitionsBySource[id] ?? []).some((transition) => transition.eventEnum === eventEnum));

export const validateSends = (ir: SemanticModel): ModelDiagnostic[] => {
  const sites = sendSites(ir);
  const diagnostics: ModelDiagnostic[] = [];
  const name = (id: string): string => ir.states[id].name;
  const receivers = new Set<string>();
  for (const { send, senderId, elementId } of sites) {
    const refuse = (code: string, reason: string): void => {
      diagnostics.push({
        code, elementId, severity: 'error',
        message: `send(${send.event}, ${send.path}) of '${ir.states[elementId]?.name ?? elementId}' is not supported: ${reason}`,
      });
    };
    const receiver = ir.states[send.stateId];
    if (receiver === undefined) {
      refuse('SEND_RECEIVER', `'${send.path}' is not a state.`);
      continue;
    }
    if (ir.layers[receiver.layerId].decomposition !== 'AND') {
      refuse('SEND_RECEIVER', `'${receiver.name}' is not a child of a parallel (AND) state.`);
      continue;
    }
    const from = chainOf(ir, senderId);
    const to = chainOf(ir, receiver.id);
    let depth = 0;
    while (depth < from.length && depth < to.length && from[depth] === to[depth]) depth += 1;
    if (depth === to.length) {
      refuse('SEND_RECEIVER', `the receiver '${receiver.name}' contains the sender.`);
      continue;
    }
    if (depth === from.length || ir.states[from[depth]].layerId !== ir.states[to[depth]].layerId
      || ir.layers[ir.states[to[depth]].layerId].decomposition !== 'AND') {
      refuse('SEND_RECEIVER', `the receiver '${receiver.name}' is not in a parallel branch beside the sender.`);
      continue;
    }
    const inside = subtreeOf(ir, receiver.id);
    const out = transitionOut(ir, receiver.id, inside);
    if (out !== undefined) {
      refuse('SEND_RECEIVER_LEFT', `a transition leaves the receiver '${receiver.name}' (from '${name(out.sourceStateId)}'), so handling the event could leave it.`);
      continue;
    }
    if (!usesEvent(ir, inside, sentEventEnum(send))) {
      refuse('SEND_EVENT_UNUSED', `'${receiver.name}' has no transition trigger and no event action for the signal event '${send.event}'.`);
      continue;
    }
    receivers.add(receiver.id);
  }
  if (diagnostics.length > 0) return diagnostics;

  // What handling an event in a receiver can run lies inside it: no transition leaves it. So the calls between the
  // receivers are the sends made from inside one of them to another.
  const edges = new Map<string, Set<string>>();
  for (const { send, senderId } of sites) {
    for (const id of chainOf(ir, senderId)) {
      if (!receivers.has(id)) continue;
      edges.set(id, (edges.get(id) ?? new Set()).add(send.stateId));
    }
  }
  const done = new Set<string>();
  const path: string[] = [];
  const cycleFrom = (id: string): string[] | null => {
    if (path.includes(id)) return [...path.slice(path.indexOf(id)), id];
    if (done.has(id)) return null;
    path.push(id);
    for (const next of [...(edges.get(id) ?? [])].sort()) {
      const cycle = cycleFrom(next);
      if (cycle !== null) return cycle;
    }
    path.pop();
    done.add(id);
    return null;
  };
  for (const id of [...edges.keys()].sort()) {
    const cycle = cycleFrom(id);
    if (cycle !== null) {
      return [{
        code: 'SEND_CYCLE', elementId: id, severity: 'error',
        message: `send is not supported here: the sends would recurse, ${cycle.map(name).join(' -> ')}.`,
      }];
    }
  }
  return diagnostics;
};
