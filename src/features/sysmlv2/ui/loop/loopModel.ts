/** What the dialogs of the requirement loop read from the model: names, owners, who fits and what is inherited. */
import type { KernelElement } from '../../client/types';
import { ancestors, isDefinition, isPackage, referenceName } from '../model';
import { nearness } from '../editor/candidates';
import { indexOf, members, nameAt, scopeOf, type Scope } from '../editor/completionScope';
import { mayMeet, subjectTypes } from '../editor/loop';

export const REQUIREMENT_USAGE = /^(Requirement|Concern|Viewpoint)Usage$/;
/** Kinds whose new body may get a subject and whose usages inherit values. */
export const HAS_SUBJECT = /^(Requirement|Concern|Viewpoint|\w*Case)(Definition|Usage)$/;

/** The scope inside `owner` (null: the top level of `file`). */
export function scopeIn(owner: KernelElement | null, elements: KernelElement[], file = owner?.file ?? ''): Scope {
    const index = indexOf(elements);
    return scopeOf(owner ? [...ancestors(owner, index.byId).reverse(), owner] : [], file, [], index);
}

/** How `element` is written inside `owner`. */
export const nameFrom = (element: KernelElement, owner: KernelElement | null, elements: KernelElement[]) =>
    nameAt(element, scopeIn(owner, elements, owner?.file ?? element.file)) ?? referenceName(element, indexOf(elements).byId);

export const packageOf = (element: KernelElement, byId: Map<string, KernelElement>) => ancestors(element, byId).find(isPackage) ?? null;

/** The nearest package that holds both, else the one of the first. */
export function commonPackage(first: KernelElement, second: KernelElement, byId: Map<string, KernelElement>): KernelElement | null {
    const around = new Set(ancestors(second, byId));
    return ancestors(first, byId).find(item => isPackage(item) && around.has(item)) ?? packageOf(first, byId);
}

/** What could meet the requirement, written from `owner`: what fits its subject first, the nearest first. */
export function candidatesFor(requirement: KernelElement, owner: KernelElement | null, elements: KernelElement[]) {
    const scope = scopeIn(owner, elements, owner?.file ?? requirement.file);
    return mayMeet(scope, subjectTypes(requirement, scope.index))
        .map(({ element, fits }) => ({ element, fits, near: nearness(element, scope) }))
        .sort((a, b) => Number(b.fits) - Number(a.fits) || a.near - b.near)
        .map(({ element, fits }) => ({ element, fits, name: nameFrom(element, owner, elements) }));
}

/** The definition a written type name means inside `owner`. */
export function definitionNamed(written: string, owner: KernelElement | null, elements: KernelElement[]): KernelElement | undefined {
    const { byId } = indexOf(elements);
    const name = written.trim();
    return name ? elements.find(element => !element.isLibrary && isDefinition(element)
        && (referenceName(element, byId) === name || nameFrom(element, owner, elements) === name)) : undefined;
}

/** What a new usage of `definition` can give a value to: the subject of a case, then the attributes. */
export function inheritedOf(definition: KernelElement, usage: string, elements: KernelElement[]): KernelElement[] {
    const all = [...new Set(members(definition, indexOf(elements)).values())].filter(element => element.name);
    const subject = /CaseUsage$/.test(usage) ? all.filter(element => element.role === 'subject').slice(0, 1) : [];
    return [...subject, ...all.filter(element => element['@type'] === 'AttributeUsage' && !element.role)];
}
