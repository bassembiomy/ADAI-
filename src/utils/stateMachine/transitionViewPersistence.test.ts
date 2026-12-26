import { describe, expect, it } from 'vitest';
import { flatOrFixture } from './smFixtures';
import { createPersistedAppSimulationModel, restorePersistedAppSimulationModel } from './smAppAdapter';

describe('transition view fields survive save -> load', () => {
  it('keeps labelOffset, sourceAnchor and targetAnchor through persist, JSON and restore', () => {
    const model = flatOrFixture();
    model.transitions[0] = {
      ...model.transitions[0],
      labelOffset: { x: 4, y: -12 },
      sourceAnchor: { side: 'right', t: 0.25 },
      targetAnchor: { side: 'left', t: 0.75 },
    };
    const saved = JSON.parse(JSON.stringify(createPersistedAppSimulationModel(model)));
    const restored = restorePersistedAppSimulationModel(saved);
    expect(restored.transitions[0].labelOffset).toEqual({ x: 4, y: -12 });
    expect(restored.transitions[0].sourceAnchor).toEqual({ side: 'right', t: 0.25 });
    expect(restored.transitions[0].targetAnchor).toEqual({ side: 'left', t: 0.75 });
  });
});
