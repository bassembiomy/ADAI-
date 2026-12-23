import type { SysmlRepository } from '../model';
import type { SysmlRepositoryV4 } from '../domain';

/** The requirement Ids already used in a canonical or V4 repository. */
export function collectRequirementIds(repo: SysmlRepository | SysmlRepositoryV4): string[] {
  const { requirements, elements } = repo as {
    requirements?: Record<string, { requirementId?: string }>;
    elements?: Record<string, { metaclass?: string; requirementId?: string }>;
  };
  const found = [
    ...Object.values(requirements ?? {}),
    ...Object.values(elements ?? {}).filter(element => element.metaclass === 'Requirement'),
  ];
  return found.flatMap(element => (element.requirementId ? [element.requirementId] : []));
}

/**
 * The next unused `REQ-<n>` Id: one above the highest in use, in that Id's digit width. Gaps are not filled,
 * and Ids of other schemes are ignored.
 */
export function nextRequirementId(existingIds: Iterable<string>): string {
  let highest = BigInt(0);
  let width = 0;
  for (const id of existingIds) {
    const digits = /^REQ-(\d+)$/i.exec(id.trim())?.[1];
    if (digits === undefined) continue;
    const value = BigInt(digits);
    if (value > highest || (value === highest && digits.length > width)) {
      highest = value;
      width = digits.length;
    }
  }
  return `REQ-${String(highest + BigInt(1)).padStart(width || 3, '0')}`;
}
