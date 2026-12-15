import type { JunctionData, StateData, TransitionData } from '../../types/sm_types';

/**
 * UML 2.5.1 §14.5.6 / §14.5.4 / §14.5.11 rules that decide, when a transition is drawn, whether its ends are legal:
 *  - nothing enters an initial pseudostate;
 *  - an initial pseudostate has at most one outgoing transition;
 *  - a final state has no outgoing transition.
 * The same rules are reported at Validate (smSemanticValidator) for files that were built another way.
 */
export interface TransitionEndpointViolation {
  code: 'INITIAL_HAS_INCOMING' | 'INITIAL_MULTIPLE_OUTGOING' | 'FINAL_STATE_HAS_OUTGOING';
  message: string;
}

export function checkTransitionEndpoints(
  sourceId: string,
  targetId: string,
  model: {
    states: ReadonlyArray<Pick<StateData, 'id' | 'name' | 'isTerminalState' | 'isTerminal'>>;
    junctions: ReadonlyArray<Pick<JunctionData, 'id' | 'type'>>;
    transitions: ReadonlyArray<Pick<TransitionData, 'sourceId' | 'type' | 'isInternal'>>;
  },
): TransitionEndpointViolation | null {
  const target = model.junctions.find(j => j.id === targetId);
  if (target?.type === 'initial') {
    return { code: 'INITIAL_HAS_INCOMING', message: 'A transition cannot enter an initial pseudostate.' };
  }
  const sourceJunction = model.junctions.find(j => j.id === sourceId);
  if (sourceJunction?.type === 'initial' && model.transitions.some(t => t.sourceId === sourceId)) {
    return { code: 'INITIAL_MULTIPLE_OUTGOING', message: 'An initial pseudostate can have at most one outgoing transition.' };
  }
  const sourceState = model.states.find(s => s.id === sourceId);
  if (sourceState && (sourceState.isTerminalState === true || sourceState.isTerminal === true)) {
    return { code: 'FINAL_STATE_HAS_OUTGOING', message: `Final state '${sourceState.name}' cannot have an outgoing transition.` };
  }
  return null;
}

/** A guard that is empty or the constant `true` is no guard (UML: a transition with no guard always passes). */
export const isTrivialGuard = (condition: string | undefined): boolean => {
  const text = (condition ?? '').trim();
  return text === '' || text === 'true';
};
