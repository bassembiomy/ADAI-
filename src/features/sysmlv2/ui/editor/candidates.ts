/** An entry before it is ranked, and the features that can be referred to at a place. */
import type { KernelElement } from '../../client/types';
import { isPackage } from '../model';
import { isFeature, nameAt, type Scope } from './completionScope';
import type { Completion } from './completion';

/** An item before ranking; `name` is what the typed word is matched against. */
export interface Candidate {
    name: string;
    order: number;
    item: () => (Omit<Completion, 'start' | 'end'> | null);
    /** How loosely the word may match, when stricter than the place is. */
    loose?: number;
}
export interface Found { candidates: Candidate[]; libraryQuery?: string; fromLibrary?: (element: KernelElement) => string | null;
    /** Open without a typed word. */
    open?: boolean }

export const detailOf = (element: KernelElement) => element['@type'].replace(/(?<=[a-z])(?=[A-Z])/g, ' ');

export function named(element: KernelElement, scope: Scope, order: number, kind: Completion['kind'], write = () => nameAt(element, scope)): Candidate {
    return {
        name: element.name ?? element.shortName ?? '', order,
        item: () => {
            const text = write();
            return text ? { label: text, detail: detailOf(element), kind, insert: text } : null;
        },
    };
}
export const fixed = (name: string, insert: string, kind: Completion['kind'], detail: string, order: number, label = insert): Candidate =>
    ({ name, order, item: () => ({ label, detail, kind, insert }) });

/** Nearer scopes first; what has to be qualified comes after what is visible. */
export const nearness = (element: KernelElement, scope: Scope) => scope.distance.get(element) ?? 1000;

const PERFORMED = /^(Action|PerformAction|Calculation|AcceptAction|SendAction|AssignmentAction|IfAction|WhileLoopAction|ForLoopAction|TerminateAction)Usage$|Node$/;
/** What a reference behind this keyword may point at. */
export const REFERENCED: Record<string, RegExp> = {
    satisfy: /^(Requirement|Concern|Viewpoint)Usage$/, verify: /^RequirementUsage$/, frame: /^ConcernUsage$/,
    perform: PERFORMED, exhibit: /^(State|ExhibitState)Usage$/, include: /UseCaseUsage$/, render: /^RenderingUsage$/,
    then: /^(Action|State|PerformAction|ExhibitState)Usage$|ActionUsage$|Node$/,
    first: /^(Action|State|PerformAction|ExhibitState)Usage$|ActionUsage$|Node$/,
};
/** What happens has no value to calculate with. */
export const NO_VALUE = /^(State|ExhibitState|Transition|Succession)Usage$/;
export const CONNECTABLE = /^(Part|Port|Item|Occurrence)Usage$/;
export const CONNECTING = /^(connect|to|from|bind|allocate)$/;
const REQUIREMENT_LIKE = /(Requirement|Concern|Viewpoint|Constraint)Usage$/;

/** Features visible at the caret, inner ones first. */
export function visibleFeatures(scope: Scope, clause: string | undefined, declared: string | null, calculating = false): KernelElement[] {
    const only = clause ? REFERENCED[clause] : undefined;
    const itself = (element: KernelElement) => !!declared && element.ownerId === scope.owner?.id && element.name === declared;
    // Requirements and the like are also reached across packages, by their qualified name.
    const reachable = clause && /^(satisfy|verify|frame)$/.test(clause)
        ? scope.index.all.filter(element => element.ownerId && isPackage(scope.index.byId.get(element.ownerId) ?? element)) : [];
    return [...new Set([...scope.visible.values(), ...reachable])]
        .filter(element => !element.isLibrary && isFeature(element) && !itself(element) && !scope.owners.includes(element)
            && (!only || only.test(element['@type'])) && !(calculating && NO_VALUE.test(element['@type'])));
}

export function features(scope: Scope, clause: string | undefined, declared: string | null, calculating = false): Found {
    const only = clause ? REFERENCED[clause] : undefined;
    const candidates = visibleFeatures(scope, clause, declared, calculating).map(element => {
        const second = (clause === 'by' || CONNECTING.test(clause ?? '')) && !CONNECTABLE.test(element['@type']);
        return named(element, scope, nearness(element, scope) + (second ? 500 : 0) + (REQUIREMENT_LIKE.test(element['@type']) && !only ? 700 : 0), 'feature');
    });
    return { candidates };
}
