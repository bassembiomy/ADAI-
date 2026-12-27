import { describe, expect, it } from 'vitest';
import type { Layer, StateData, TransitionData } from '../../types/sm_types';
import { createRootRegion, ensureRootRegion } from './smRootRegion';

const state = (id: string) => ({ id }) as StateData;

describe('ensureRootRegion', () => {
  it('gives a machine without regions an empty root region', () => {
    expect(ensureRootRegion({ layers: [] })).toEqual([createRootRegion()]);
    expect(ensureRootRegion({})).toEqual([createRootRegion()]);
  });

  it('returns a machine that has its root region unchanged, also when the root has another id', () => {
    const root: Layer[] = [createRootRegion()];
    const other: Layer[] = [{ ...createRootRegion(), id: 'uuid-1' }];
    expect(ensureRootRegion({ layers: root, states: [state('s')] })).toBe(root);
    expect(ensureRootRegion({ layers: other })).toBe(other);
  });

  it('puts what was drawn while the root was missing into it, and leaves nested regions alone', () => {
    const nested: Layer = { id: 'r1', name: 'R1', parentStateId: 's1', stateIds: ['s2'], transitionIds: [], junctionIds: [] };
    const layers = ensureRootRegion({
      layers: [nested],
      states: [state('s1'), state('s2'), state('s3')],
      transitions: [{ id: 't1', sourceId: 's1', targetId: 's3' } as TransitionData],
    });
    expect(layers[0]).toMatchObject({ id: 'root', stateIds: ['s1', 's3'], transitionIds: ['t1'] });
    expect(layers[1]).toBe(nested);
  });
});
