import { describe, expect, it } from 'vitest';
import { resolveActiveSysmlDiagramTarget } from './sysmlDiagramTarget';

describe('resolveActiveSysmlDiagramTarget', () => {
  it('uses the concrete Requirements diagram id for presentation commands', () => {
    expect(resolveActiveSysmlDiagramTarget({
      diagramMode: 'requirements',
      activeDiagramId: 'adia-default-requirements',
      currentLayerId: 'root',
    })).toBe('adia-default-requirements');
  });

  it('keeps IBD creation commands scoped to the contextual block', () => {
    expect(resolveActiveSysmlDiagramTarget({
      diagramMode: 'ibd',
      activeDiagramId: 'ibd-owned-vehicle',
      currentLayerId: 'block-vehicle',
      blockScopedCreation: true,
    })).toBe('block-vehicle');
  });

  it('targets the open IBD diagram for presentation commands such as Add to Diagram', () => {
    expect(resolveActiveSysmlDiagramTarget({
      diagramMode: 'ibd',
      activeDiagramId: 'ibd-owned-vehicle',
      currentLayerId: 'block-vehicle',
    })).toBe('ibd-owned-vehicle');
  });

  it('falls back to the block id for a legacy IBD with no diagram id', () => {
    expect(resolveActiveSysmlDiagramTarget({ diagramMode: 'ibd', currentLayerId: 'block-vehicle' })).toBe('block-vehicle');
  });
});
