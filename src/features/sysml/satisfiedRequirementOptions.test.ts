import { describe, expect, it } from 'vitest';
import { createEmptyRepository } from '../../engine/sysml/model';
import { satisfiedRequirementOptions } from './satisfiedRequirementOptions';

describe('satisfiedRequirementOptions', () => {
  it('offers every repository Requirement even when none is shown on the open diagram', () => {
    const repo = createEmptyRepository();
    repo.requirements.r1 = { id: 'r1', name: 'Range', kind: 'requirement', namespace: [], requirementId: 'REQ-1', text: 't', status: 'draft', version: '1.0' } as never;
    repo.requirements.r2 = { id: 'r2', name: 'Mass', kind: 'requirement', namespace: [], requirementId: 'REQ-2', text: 't', status: 'draft', version: '1.0' } as never;
    expect(satisfiedRequirementOptions(repo, [])).toEqual([
      { id: 'r1', label: 'REQ-1: Range' },
      { id: 'r2', label: 'REQ-2: Mass' },
    ]);
  });

  it('keeps legacy requirement blocks without duplicating repository ones', () => {
    const repo = createEmptyRepository();
    repo.requirements.r1 = { id: 'r1', name: 'Range', kind: 'requirement', namespace: [], requirementId: 'REQ-1', text: 't', status: 'draft', version: '1.0' } as never;
    const options = satisfiedRequirementOptions(repo, [
      { id: 'r1', name: 'Range', reqId: 'REQ-1', stereotype: 'requirement' },
      { id: 'legacy', name: 'Old', reqId: 'REQ-9', stereotype: 'requirement' },
      { id: 'blk', name: 'Block', stereotype: 'block' },
    ]);
    expect(options.map(o => o.id)).toEqual(['r1', 'legacy']);
  });
});
