/** The action texts and action lists of a state: entry, during, exit and its `on Event:` actions. */
import type { StateData, TransitionData } from '../../types/sm_types';
import type { ActionNode } from './smExpressions';
import type { SemanticState } from './smSemanticModel';

type TextSource = Pick<StateData, 'entry' | 'during' | 'exit' | 'eventActions'>;

export const stateActionSources = (state: Partial<TextSource>): string[] => [
  state.entry ?? '', state.during ?? '', state.exit ?? '', ...(state.eventActions ?? []).map((item) => item.action ?? ''),
];

export const stateActionLists = (state: SemanticState): ActionNode[][] => [
  state.entryActions, state.duringActions, state.exitActions, ...(state.eventActions ?? []).map((item) => item.actions),
];

export const allStateActions = (state: SemanticState): ActionNode[] => stateActionLists(state).flat();

/** The same state with every action text mapped; optional fields stay absent. */
export const mapStateActionTexts = <S extends Partial<TextSource>>(state: S, map: (text: string) => string): S => ({
  ...state,
  entry: map(state.entry ?? ''),
  during: map(state.during ?? ''),
  exit: map(state.exit ?? ''),
  ...(state.eventActions === undefined ? {}
    : { eventActions: state.eventActions.map((item) => ({ ...item, action: map(item.action ?? '') })) }),
});

/** The names of the events the chart already uses, as suggestions for an `on Event:` row. */
export const chartEventNames = (
  states: ReadonlyArray<Pick<StateData, 'eventActions'>>,
  transitions: ReadonlyArray<Pick<TransitionData, 'trigger'>>,
  signalNames: ReadonlyMap<string, string>,
): string[] => {
  const ids = [
    ...transitions.map((item) => (item.trigger?.kind === 'signal' ? item.trigger.signalId : undefined)),
    ...states.flatMap((state) => (state.eventActions ?? []).map((item) => item.signalId)),
  ];
  return [...new Set(ids.flatMap((id) => (id ? [signalNames.get(id) ?? id] : [])))].sort();
};
