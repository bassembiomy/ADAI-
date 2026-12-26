/** A renamed state in the paths of the `send(Event, State)` texts of a chart. */
import type { Layer, StateData, TransitionData } from '../../types/sm_types';
import { createStateResolver } from './smExpressions';
import { mapStateActionTexts } from './smStateActions';

export interface SendRenameChart {
  states: StateData[];
  transitions: TransitionData[];
  layers: Layer[];
}

export interface SendRenamePatches {
  states: Map<string, Partial<StateData>>;
  transitions: Map<string, Partial<TransitionData>>;
}

const SEND = /(\bsend\s*\(\s*[A-Za-z_]\w*\s*,\s*)([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)(?=\s*\))/g;

/**
 * The texts of every element that sends to `stateId` (or through it in a path), with its name replaced. `chart` is
 * the chart before the typing started; a name that is not an identifier keeps the old texts.
 */
export const renameStateInSends = (chart: SendRenameChart, stateId: string, name: string): SendRenamePatches => {
  const resolve = createStateResolver(chart);
  const parentOf = new Map<string, string>();
  for (const layer of chart.layers) {
    for (const id of layer.stateIds) if (layer.parentStateId) parentOf.set(id, layer.parentStateId);
  }
  let touched = false;
  const rename = (text: string): string => text.replace(SEND, (whole, head: string, path: string) => {
    const parts = path.split('.');
    let current: string | undefined;
    try {
      current = resolve(parts.map((part) => part.trim()).join('.'));
    } catch {
      return whole;
    }
    for (let at = parts.length - 1; at >= 0 && current !== undefined; at -= 1) {
      if (current === stateId) {
        touched = true;
        if (/^[A-Za-z_]\w*$/.test(name)) parts[at] = parts[at].replace(/[A-Za-z_]\w*/, name);
      }
      current = parentOf.get(current);
    }
    return head + parts.join('.');
  });
  const patches: SendRenamePatches = { states: new Map(), transitions: new Map() };
  for (const state of chart.states) {
    touched = false;
    const { entry, during, exit, eventActions } = mapStateActionTexts(state, rename);
    const internalTransitions = state.internalTransitions === undefined ? undefined : rename(state.internalTransitions);
    if (touched) {
      patches.states.set(state.id, {
        entry, during, exit,
        ...(eventActions === undefined ? {} : { eventActions }),
        ...(internalTransitions === undefined ? {} : { internalTransitions }),
      });
    }
  }
  for (const transition of chart.transitions) {
    touched = false;
    const action = rename(transition.action ?? '');
    const conditionAction = transition.conditionAction === undefined ? undefined : rename(transition.conditionAction);
    if (touched) {
      patches.transitions.set(transition.id, { action, ...(conditionAction === undefined ? {} : { conditionAction }) });
    }
  }
  return patches;
};
