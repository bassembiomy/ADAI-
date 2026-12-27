import type { SysmlRepository } from '../../engine/sysml/model';

export interface SatisfiedRequirementOption {
  id: string;
  label: string;
}

interface LegacyRequirementBlock {
  id: string;
  name: string;
  reqId?: string;
  stereotype?: string;
}

/**
 * Options of the inspector's "Satisfied Requirements" picker. As in Cameo's Satisfy picker, every
 * Requirement of the repository is offered, whatever diagram is open. Requirements that exist only as
 * legacy diagram blocks are kept so nothing already selectable disappears.
 */
export function satisfiedRequirementOptions(
  repository: Pick<SysmlRepository, 'requirements'> | undefined,
  legacyBlocks: readonly LegacyRequirementBlock[] = [],
): SatisfiedRequirementOption[] {
  const options = new Map<string, SatisfiedRequirementOption>();
  for (const requirement of Object.values(repository?.requirements ?? {})) {
    options.set(requirement.id, { id: requirement.id, label: `${requirement.requirementId}: ${requirement.name}` });
  }
  for (const block of legacyBlocks) {
    if (block.stereotype !== 'requirement' || options.has(block.id)) continue;
    options.set(block.id, { id: block.id, label: `${block.reqId ?? block.id}: ${block.name}` });
  }
  return [...options.values()];
}
