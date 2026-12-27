import { timerLabelText } from '../../../utils/stateMachine/transitionView';
import type { JunctionData, StateData, TransitionData } from '../../../types/sm_types';
import type { ViewExternalElement } from './buildViewReport';

/**
 * States of the state machine as report entries for a View that exposes them: the state, its behaviours and every
 * outgoing transition as `Source → Target on trigger [guard] / action`.
 */
export function buildStateExternalElements(
  states: readonly StateData[],
  transitions: readonly TransitionData[],
  junctions: readonly JunctionData[] = [],
): ViewExternalElement[] {
  const names = new Map<string, string>();
  for (const state of states) names.set(state.id, state.name || state.id);
  for (const junction of junctions) names.set(junction.id, junction.name || junction.id);
  return states.map(state => {
    const details: string[] = [];
    if (state.entry?.trim()) details.push(`Entry: ${state.entry.trim()}`);
    if (state.during?.trim()) details.push(`During: ${state.during.trim()}`);
    if (state.exit?.trim()) details.push(`Exit: ${state.exit.trim()}`);
    for (const item of state.eventActions ?? []) details.push(`On ${item.signalId}: ${item.action.trim()}`);
    for (const transition of transitions.filter(t => t.sourceId === state.id)) {
      const trigger = transition.trigger
        ? (transition.trigger.expression?.trim() || transition.trigger.signalId || transition.trigger.operationId || transition.trigger.kind)
        : (transition.type === 'after' && transition.afterTicks != null
          ? (transition.temporalOperator || transition.temporalUnit ? timerLabelText(transition) : `after ${transition.afterTicks}`)
          : '');
      const guard = transition.condition?.trim();
      const conditionAction = transition.conditionAction?.trim();
      const action = transition.action?.trim();
      details.push(`${names.get(state.id)} → ${names.get(transition.targetId) ?? transition.targetId}${trigger ? ` on ${trigger}` : ''}${guard ? ` [${guard}]` : ''}${conditionAction ? ` {${conditionAction}}` : ''}${action ? ` / ${action}` : ''}`);
    }
    return { id: state.id, name: state.name || state.id, kind: 'State', details };
  });
}
