/**
 * Loops at a junction that Stateflow does not accept (R2026b, measured with the 500-state chart). ADIA runs them, with a limit on
 * the number of passes, so these are warnings.
 */
import type { ModelDiagnostic } from './smModel';
import type { SemanticModel, SemanticTransition } from './smSemanticModel';

const isUnconditional = (item: SemanticTransition): boolean => item.triggerMode === 'condition'
  && item.guard.kind === 'literal' && item.guard.value === true && item.eventEnum === undefined && item.changeIndex === undefined;

export const validateJunctionLoops = (ir: SemanticModel): ModelDiagnostic[] => {
  const junctions = Object.values(ir.junctions).filter((junction) => junction.kind === 'junction');
  const known = new Set(junctions.map((junction) => junction.id));
  const outgoing = (id: string): SemanticTransition[] => (ir.transitionsBySource[id] ?? []).map((item) => ir.transitions[item]);
  /** The junctions reached from `start` by the transitions that `follow` accepts; `start` itself only through a loop. */
  const reached = (start: string, follow: (item: SemanticTransition) => boolean = () => true): Set<string> => {
    const found = new Set<string>();
    const pending = [start];
    while (pending.length > 0) {
      for (const item of outgoing(pending.pop()!)) {
        if (!follow(item) || !known.has(item.destinationStateId) || found.has(item.destinationStateId)) continue;
        found.add(item.destinationStateId);
        pending.push(item.destinationStateId);
      }
    }
    return found;
  };
  const looping = new Set(junctions.filter((junction) => reached(junction.id).has(junction.id)).map((junction) => junction.id));
  const diagnostics: ModelDiagnostic[] = [];
  const warn = (code: string, message: string, elementId: string): void => {
    diagnostics.push({ code, message, elementId, severity: 'warning' });
  };
  for (const id of looping) {
    const ways = [id, ...reached(id, isUnconditional)];
    const leaves = ways.some((way) => outgoing(way).length === 0
      || outgoing(way).some((item) => isUnconditional(item) && !known.has(item.destinationStateId)));
    if (!leaves) {
      warn('LOOP_WITHOUT_ESCAPE', `Junction '${id}' is in a loop without an unconditional way out to a state or to a junction where the path ends. Stateflow does not accept such a loop.`, id);
    }
  }
  for (const item of Object.values(ir.transitions)) {
    if (item.actions.length === 0 || !looping.has(item.destinationStateId)) continue;
    warn('LOOP_TRANSITION_ACTION', `Transition '${item.id}' leads to a junction in a loop and has a transition action. Stateflow does not accept it: use a condition action, or put the action after the loop.`, item.id);
  }
  return diagnostics;
};
