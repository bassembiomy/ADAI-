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
 * The next unused Id in the numbering style of `like` (its text before the trailing digits; `REQ-` if it has none):
 * one above the highest in use, in that Id's digit width. Gaps are not filled, and Ids of other schemes are ignored.
 */
export function nextRequirementId(existingIds: Iterable<string>, like?: string): string {
  const prefix = /^(.*?)\d+$/s.exec(like?.trim() ?? '')?.[1] ?? 'REQ-';
  let highest = BigInt(0);
  let width = 0;
  for (const id of existingIds) {
    const trimmed = id.trim();
    const digits = trimmed.slice(prefix.length);
    if (trimmed.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase() || !/^\d+$/.test(digits)) continue;
    const value = BigInt(digits);
    if (value > highest || (value === highest && digits.length > width)) {
      highest = value;
      width = digits.length;
    }
  }
  return `${prefix}${String(highest + BigInt(1)).padStart(width || 3, '0')}`;
}

/**
 * For copies about to be added to a model: each requirement among `copies` keeps its Id if it is unused, and is
 * otherwise given the next unused one in the same style. Changes the copies in place.
 */
export function assignUnusedRequirementIds(copies: Iterable<unknown>, existingIds: Iterable<string>): void {
  const used = [...existingIds];
  const taken = new Set(used.map(id => id.trim().toLowerCase()));
  for (const copy of copies as Iterable<{ kind?: string; requirementId?: string }>) {
    if (copy.kind !== 'requirement' || !copy.requirementId) continue;
    if (taken.has(copy.requirementId.trim().toLowerCase())) {
      copy.requirementId = nextRequirementId(used, copy.requirementId);
    }
    used.push(copy.requirementId);
    taken.add(copy.requirementId.trim().toLowerCase());
  }
}
