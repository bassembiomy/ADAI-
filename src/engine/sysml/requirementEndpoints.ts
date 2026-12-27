/**
 * The one table of legal client / supplier ends for the SysML 1.6 §16 requirement relationships.
 * connectionPolicy, policy, validation and requirements all read it, so they cannot disagree.
 *
 * - requirementContainment, deriveReqt, copy: Requirement to Requirement (§16.3.2.1-3).
 * - satisfy (§16.3.2.6): client is any NamedElement that is not a Requirement (Block, Package, Activity, ...),
 *   supplier a Requirement.
 * - verify (§16.3.2.8): client is any NamedElement (test case, behaviour, Block, ...), supplier a Requirement.
 * - refine (§16.3.2.5): client / supplier any NamedElement, one of them a Requirement (Requirement to
 *   Requirement is legal).
 * - trace (§16.3.2.7): at least one end is a Requirement.
 */
export type RequirementRelationKind = 'requirementContainment' | 'deriveReqt' | 'copy' | 'satisfy' | 'verify' | 'refine' | 'trace';

export interface RequirementEnd {
  /** The end is a Requirement. */
  isRequirement: boolean;
  /** The end resolves to a NamedElement of the model (an unresolved end is never legal). */
  known: boolean;
}

export function isRequirementRelationKind(kind: string): kind is RequirementRelationKind {
  return kind === 'requirementContainment' || kind === 'deriveReqt' || kind === 'copy' || kind === 'satisfy'
    || kind === 'verify' || kind === 'refine' || kind === 'trace';
}

export function requirementRelationEndsLegal(kind: RequirementRelationKind, source: RequirementEnd, target: RequirementEnd): boolean {
  if (!source.known || !target.known) return false;
  switch (kind) {
    case 'requirementContainment':
    case 'deriveReqt':
    case 'copy':
      return source.isRequirement && target.isRequirement;
    case 'satisfy':
    case 'verify':
      return !source.isRequirement && target.isRequirement;
    case 'refine':
    case 'trace':
      return source.isRequirement || target.isRequirement;
  }
}
