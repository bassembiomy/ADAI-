import type { JunctionData, Layer, StateData, TransitionData } from '../../types/sm_types';

/** Tree id of the project's state machine: the owner of the root region, shown directly below Behavior. */
export const MAIN_STATE_MACHINE_ID = 'sm:machine:main';

export function createRootRegion(content: Partial<Pick<Layer, 'stateIds' | 'junctionIds' | 'transitionIds'>> = {}): Layer {
  return { id: 'root', name: 'Root', parentStateId: null, stateIds: [], transitionIds: [], junctionIds: [], ...content };
}

/**
 * A state machine owns at least one region (UML 2.5.1 §14.2.4 StateMachine::region [1..*]). Without a root region the
 * tree has no State Machine row and whatever is drawn belongs to no region. Adds the missing root region, holding the
 * vertices and transitions no other region owns; a machine that has its root region is returned as it is.
 */
export function ensureRootRegion(model: {
  layers?: Layer[];
  states?: readonly StateData[];
  junctions?: readonly JunctionData[];
  transitions?: readonly TransitionData[];
}): Layer[] {
  const layers = model.layers ?? [];
  if (layers.some(layer => layer.id === 'root' || !layer.parentStateId)) return layers;
  const unowned = (items: readonly { id: string }[] | undefined, key: 'stateIds' | 'junctionIds' | 'transitionIds') => {
    const owned = new Set(layers.flatMap(layer => layer[key] ?? []));
    return (items ?? []).filter(item => !owned.has(item.id)).map(item => item.id);
  };
  return [createRootRegion({
    stateIds: unowned(model.states, 'stateIds'),
    junctionIds: unowned(model.junctions, 'junctionIds'),
    transitionIds: unowned(model.transitions, 'transitionIds'),
  }), ...layers];
}
