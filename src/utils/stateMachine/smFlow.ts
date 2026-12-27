/**
 * Path evaluation of charts with condition actions (plan 2026-12-25, WP-2), shared by the interpreter and the C
 * generator. Every other chart keeps the flattened junction routes.
 */
import type { SemanticModel, SemanticTransition } from './smSemanticModel';

/**
 * Loop segments one evaluation may take before it latches the flow limit error: a loop that does not end. Only segments
 * on a junction cycle are counted, and the limit is tested where a cycle closes.
 */
export const SM_FLOW_LIMIT = 1000;

export const usesFlowEvaluation = (ir: SemanticModel): boolean => {
  // Asked for every state of every wake-up: the answer is kept per transition table.
  let found = flowCharts.get(ir.transitions);
  if (found === undefined) {
    found = Object.values(ir.transitions).some((transition) => (transition.conditionActions?.length ?? 0) > 0);
    flowCharts.set(ir.transitions, found);
  }
  return found;
};

const flowCharts = new WeakMap<SemanticModel['transitions'], boolean>();

/** Priority order of the segments leaving one node. */
export const byFlowOrder = (left: SemanticTransition, right: SemanticTransition): number =>
  left.priority - right.priority || left.id.localeCompare(right.id);

/** A path ends here: at a state, or (from a state) at a history junction. */
export const completesPath = (ir: SemanticModel, transition: SemanticTransition): boolean =>
  transition.destinationKind === 'state' || ir.junctions[transition.destinationStateId]?.kind !== 'junction';

/** The segments tried at a junction. A default path cannot end at a history junction. */
export const segmentsOfJunction = (ir: SemanticModel, junctionId: string, defaultPath: boolean): SemanticTransition[] =>
  (ir.transitionsBySource[junctionId] ?? [])
    .map((id) => ir.transitions[id])
    .filter((transition) => !defaultPath || transition.destinationKind === 'state'
      || ir.junctions[transition.destinationStateId]?.kind === 'junction')
    .sort(byFlowOrder);

export interface FlowLoops {
  /** Segments on a junction cycle: each one taken counts. */
  readonly counted: ReadonlySet<string>;
  /** The counted segments that close a cycle in the order of evaluation: the limit is tested before them. */
  readonly checked: ReadonlySet<string>;
}

/** The loops one evaluation can run, from the transitions tried first. */
export const flowLoops = (
  ir: SemanticModel,
  roots: readonly SemanticTransition[],
  defaultPath: boolean,
): FlowLoops => {
  const counted = new Set<string>();
  const checked = new Set<string>();
  const next = (segment: SemanticTransition): SemanticTransition[] => (completesPath(ir, segment)
    ? [] : segmentsOfJunction(ir, segment.destinationStateId, defaultPath));
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const pending = [from];
    while (pending.length > 0) {
      const junction = pending.pop()!;
      if (junction === to) return true;
      if (seen.has(junction)) continue;
      seen.add(junction);
      for (const segment of segmentsOfJunction(ir, junction, defaultPath)) {
        if (!completesPath(ir, segment)) pending.push(segment.destinationStateId);
      }
    }
    return false;
  };
  const open = new Set<string>();
  const done = new Set<string>();
  const visit = (segment: SemanticTransition): void => {
    if (completesPath(ir, segment)) return;
    const junction = segment.destinationStateId;
    if (segment.sourceKind === 'junction' && reaches(junction, segment.sourceStateId)) counted.add(segment.id);
    if (open.has(junction)) checked.add(segment.id);
    if (open.has(junction) || done.has(junction)) return;
    open.add(junction);
    next(segment).forEach(visit);
    open.delete(junction);
    done.add(junction);
  };
  roots.forEach((root) => {
    // A default path starts at its junction.
    if (root.sourceKind === 'junction') open.add(root.sourceStateId);
    visit(root);
    open.delete(root.sourceStateId);
  });
  return { counted, checked };
};
