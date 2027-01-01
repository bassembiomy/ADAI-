import { expect, test } from 'vitest';
import { createPersistedAppSimulationModel } from './smAppAdapter';

test('the state a simulation highlights is not saved', () => {
  const model = { states: [{ id: 'a', name: 'A', isActive: true }, { id: 'b', name: 'B', isActive: false }], transitions: [], junctions: [], variables: [] } as any;
  const saved = createPersistedAppSimulationModel(model) as any;
  expect(saved.states.map((state: any) => state.isActive)).toEqual([false, false]);
  expect(model.states[0].isActive).toBe(true);
});
