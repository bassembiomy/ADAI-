import type { SysmlRepository, StereotypeDefinition } from './model';

/**
 * UML 2.5.1 §12.3 Profiles: a Stereotype extends metaclasses and may be applied to elements of those metaclasses.
 * `Element` extends everything; a stereotype extending a generalization (Class, Classifier, Package, Relationship)
 * applies to every metaclass below it.
 */

/** Metaclasses ADIA has that a Stereotype can extend, in the order the Stereotype panel lists them. */
export const EXTENDABLE_METACLASSES: readonly string[] = [
  'Element', 'Classifier', 'Class', 'Package', 'Model', 'Profile', 'Relationship',
  'Block', 'InterfaceBlock', 'ConstraintBlock', 'ValueType', 'Enumeration', 'Signal', 'Unit', 'QuantityKind',
  'Requirement', 'TestCase', 'UseCase', 'Actor', 'Activity', 'Interaction', 'StateMachine',
  'View', 'Viewpoint', 'Stakeholder', 'Stereotype',
];

/** Direct generalization of each metaclass beyond `Element` (the chain is walked upwards). */
const PARENT: Record<string, string> = {
  Block: 'Class', InterfaceBlock: 'Class', ConstraintBlock: 'Class',
  Class: 'Classifier',
  Requirement: 'Classifier', UseCase: 'Classifier', Actor: 'Classifier', ValueType: 'Classifier', Signal: 'Classifier',
  Enumeration: 'Classifier', View: 'Classifier', Viewpoint: 'Classifier', Stakeholder: 'Classifier', Stereotype: 'Classifier',
  TestCase: 'Classifier', Activity: 'Classifier', Interaction: 'Classifier', StateMachine: 'Classifier',
  Unit: 'Classifier', QuantityKind: 'Classifier',
  Model: 'Package', Profile: 'Package', ModelLibrary: 'Package',
  Generalization: 'Relationship', Dependency: 'Relationship', Association: 'Relationship', Include: 'Relationship',
  Extend: 'Relationship', Containment: 'Relationship', PackageImport: 'Relationship', ElementImport: 'Relationship',
  PackageMerge: 'Relationship', ItemFlow: 'Relationship', BindingConnector: 'Relationship', Conform: 'Relationship',
  Expose: 'Relationship',
  Satisfy: 'Dependency', Verify: 'Dependency', Refine: 'Dependency', Trace: 'Dependency', DeriveReqt: 'Dependency',
  Allocate: 'Dependency', Copy: 'Dependency',
};

/** Metaclass plus every generalization of it, ending in `Element`. */
export function metaclassAncestry(metaclass: string): string[] {
  const chain = [metaclass];
  let current = metaclass;
  for (let guard = 0; guard < 8 && PARENT[current]; guard++) {
    current = PARENT[current];
    chain.push(current);
  }
  if (!chain.includes('Element')) chain.push('Element');
  return chain;
}

const RELATIONSHIP_METACLASS: Record<string, string> = {
  allocation: 'Allocate', binding: 'BindingConnector', requirementContainment: 'Containment', deriveReqt: 'DeriveReqt',
  sharedAggregation: 'Association', composition: 'Association', useCaseAssociation: 'Association',
  useCaseGeneralization: 'Generalization', useCaseRefine: 'Refine', useCaseSatisfy: 'Satisfy', useCaseTrace: 'Trace',
};

const DEFINITION_METACLASS: Record<string, string> = {
  block: 'Block', interface: 'InterfaceBlock', constraintBlock: 'ConstraintBlock', valueType: 'ValueType',
  enumeration: 'Enumeration', signal: 'Signal', unit: 'Unit', quantityKind: 'QuantityKind', view: 'View',
  viewpoint: 'Viewpoint', stakeholder: 'Stakeholder', stereotype: 'Stereotype', activity: 'Activity',
  interaction: 'Interaction', stateMachine: 'StateMachine',
};

/** UML metaclass of a stored element that can carry applied stereotypes, or undefined when it cannot. */
export function metaclassOfElement(repo: SysmlRepository, id: string): string | undefined {
  const definition = repo.definitions[id];
  if (definition) return DEFINITION_METACLASS[definition.kind];
  const pkg = repo.packages[id];
  if (pkg) return id === 'model' ? 'Model' : pkg.stereotype === 'profile' ? 'Profile' : 'Package';
  if (repo.requirements[id]) return 'Requirement';
  if (repo.useCases?.[id]) return 'UseCase';
  if (repo.actors?.[id]) return 'Actor';
  if (repo.verificationCases[id]) return 'TestCase';
  const relationship = repo.relationships[id];
  if (relationship) return RELATIONSHIP_METACLASS[relationship.kind] ?? (relationship.kind[0].toUpperCase() + relationship.kind.slice(1));
  return undefined;
}

export function isStereotypeApplicable(stereotype: StereotypeDefinition, metaclass: string): boolean {
  const extended = new Set(stereotype.extendedMetaclasses ?? []);
  return metaclassAncestry(metaclass).some(candidate => extended.has(candidate));
}

export function stereotypesOf(repo: SysmlRepository): StereotypeDefinition[] {
  return Object.values(repo.definitions).filter((definition): definition is StereotypeDefinition => definition.kind === 'stereotype');
}

/** Names of the stereotypes applied to an element that still resolve, in application order. */
export function appliedStereotypeNames(repo: SysmlRepository, appliedIds: readonly string[] | undefined): string[] {
  return (appliedIds ?? []).flatMap(id => {
    const definition = repo.definitions[id];
    return definition?.kind === 'stereotype' ? [definition.name] : [];
  });
}

export interface StereotypeApplicationIssue { code: 'STEREOTYPE_NOT_FOUND' | 'STEREOTYPE_NOT_APPLICABLE'; elementId: string; stereotypeId: string; message: string; }

/** Checks the stereotype ids one element is about to carry (or carries). */
export function checkStereotypeApplication(
  repo: SysmlRepository, elementId: string, appliedIds: readonly string[],
): StereotypeApplicationIssue[] {
  const issues: StereotypeApplicationIssue[] = [];
  const metaclass = metaclassOfElement(repo, elementId);
  const name = repo.definitions[elementId]?.name ?? repo.packages[elementId]?.name ?? repo.requirements[elementId]?.name
    ?? repo.useCases?.[elementId]?.name ?? repo.actors?.[elementId]?.name ?? repo.verificationCases[elementId]?.name ?? elementId;
  for (const stereotypeId of appliedIds) {
    const stereotype = repo.definitions[stereotypeId];
    if (stereotype?.kind !== 'stereotype') {
      issues.push({ code: 'STEREOTYPE_NOT_FOUND', elementId, stereotypeId, message: `${name} applies stereotype ${stereotypeId}, which does not exist (UML 2.5.1 §12.3.3).` });
      continue;
    }
    if (!metaclass || !isStereotypeApplicable(stereotype, metaclass)) {
      issues.push({
        code: 'STEREOTYPE_NOT_APPLICABLE', elementId, stereotypeId,
        message: `Stereotype «${stereotype.name}» extends ${(stereotype.extendedMetaclasses ?? []).join(', ') || 'no metaclass'} and cannot be applied to ${name}, a ${metaclass ?? 'element'} (UML 2.5.1 §12.3.3).`,
      });
    }
  }
  return issues;
}

type Carrier = { id: string; appliedStereotypeIds?: string[] };

/** Every stored element that carries applied stereotypes. */
export function elementsWithApplications(repo: SysmlRepository): Array<{ collection: 'packages' | 'definitions' | 'requirements' | 'useCases' | 'actors' | 'verificationCases' | 'relationships'; element: Carrier }> {
  const collections = ['packages', 'definitions', 'requirements', 'useCases', 'actors', 'verificationCases', 'relationships'] as const;
  const found: Array<{ collection: (typeof collections)[number]; element: Carrier }> = [];
  for (const collection of collections) {
    for (const element of Object.values((repo[collection] ?? {}) as Record<string, Carrier>)) {
      if (element.appliedStereotypeIds?.length) found.push({ collection, element });
    }
  }
  return found;
}

/** Diagnostics for dangling or non-applicable stereotype applications in a loaded repository. */
export function validateStereotypeApplications(repo: SysmlRepository): Array<{ code: string; severity: 'error'; elementId: string; propertyPath: string; message: string }> {
  return elementsWithApplications(repo).flatMap(({ element }) =>
    checkStereotypeApplication(repo, element.id, element.appliedStereotypeIds ?? []).map(issue => ({
      code: issue.code, severity: 'error' as const, elementId: issue.elementId, propertyPath: 'appliedStereotypeIds', message: issue.message,
    })));
}

/** A Stereotype may only be owned by a Profile. */
export function isProfilePackage(repo: SysmlRepository, id: string | undefined): boolean {
  return Boolean(id && repo.packages[id]?.stereotype === 'profile');
}

export const LEGACY_STEREOTYPES_PROFILE_ID = 'legacy-stereotypes';
export const LEGACY_STEREOTYPES_PROFILE_NAME = 'Legacy stereotypes';

/**
 * Files written before stereotypes were model elements carry `customStereotypes`, a list of names no element used.
 * Each name becomes a Stereotype extending `Element`, owned by a "Legacy stereotypes" Profile (idempotent: names that
 * already exist there are skipped). Returns the repository unchanged and no names when there is nothing to add.
 */
export function migrateLegacyStereotypes(
  repo: SysmlRepository, names: readonly unknown[] | undefined,
): { repository: SysmlRepository; migratedNames: string[] } {
  const wanted = [...new Set((names ?? []).filter((name): name is string => typeof name === 'string').map(name => name.trim()).filter(Boolean))];
  const profile = repo.packages[LEGACY_STEREOTYPES_PROFILE_ID];
  const present = new Set(Object.values(repo.definitions)
    .filter(definition => definition.kind === 'stereotype' && definition.ownerId === LEGACY_STEREOTYPES_PROFILE_ID)
    .map(definition => definition.name));
  const missing = wanted.filter(name => !present.has(name));
  if (missing.length === 0) return { repository: repo, migratedNames: [] };
  const definitions = { ...repo.definitions };
  const taken = new Set(Object.keys(definitions).concat(Object.keys(repo.packages)));
  for (const name of missing) {
    let id = `legacy-stereotype-${name.replace(/[^A-Za-z0-9_-]+/g, '-')}`;
    for (let n = 2; taken.has(id); n++) id = `legacy-stereotype-${name.replace(/[^A-Za-z0-9_-]+/g, '-')}-${n}`;
    taken.add(id);
    definitions[id] = { id, kind: 'stereotype', name, namespace: [LEGACY_STEREOTYPES_PROFILE_NAME], ownerId: LEGACY_STEREOTYPES_PROFILE_ID, extendedMetaclasses: ['Element'] };
  }
  return {
    repository: {
      ...repo,
      packages: profile ? repo.packages : {
        ...repo.packages,
        [LEGACY_STEREOTYPES_PROFILE_ID]: { id: LEGACY_STEREOTYPES_PROFILE_ID, kind: 'package', name: LEGACY_STEREOTYPES_PROFILE_NAME, namespace: [], ownerId: 'model', stereotype: 'profile' },
      },
      definitions,
    },
    migratedNames: missing,
  };
}
