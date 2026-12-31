/** The requirement loop in the text: conditions, `satisfy … by`, and what a usage still has to be given. */
import type { KernelElement } from '../../client/types';
import { ancestors, childrenOf, isDefinition, isPackage } from '../model';
import { fixed, named, nearness, visibleFeatures, type Candidate, type Found } from './candidates';
import { conforms, generals, isFeature, members, written, type Index, type Scope } from './completionScope';
import type { Token } from './completionText';
import { find } from './enumValues';
import { chain } from './expected';

/** A body to write the condition into, the caret between its two blanks. */
function body(head: string, name: string): Candidate {
    const insert = `${head}{  }`;
    const at = insert.length - 2;
    return { name, order: -100, item: () => ({ label: insert.replace('{  }', '{ }'), detail: 'Condition', kind: 'keyword', insert, select: [at, at], again: true }) };
}

/** Behind `require`, `assume` and `assert`; null where the statement is something else. */
export function conditionHead(scope: Scope, statement: Token[]): Found | null {
    const [head, second] = statement.map(token => token.text);
    if (!/^(require|assume|assert)$/.test(head)) return null;
    // Behind `constraint` a name may still be typed, so nothing opens by itself.
    if (statement.length === 2 && second === 'constraint') return { candidates: [body('', '{ }')] };
    if (statement.length !== 1) return null;
    const referred = visibleFeatures(scope, undefined, null).filter(element => /(Constraint|Requirement)Usage$/.test(element['@type']) && element.declaredName)
        .map(element => named(element, scope, nearness(element, scope), 'feature'));
    return { candidates: [body('constraint ', 'constraint'), ...referred], open: true };
}

/* ---- what meets a requirement ---- */

const MEETS = /^(Part|Item|Port|Occurrence|EventOccurrence|Connection|Interface|Allocation|Flow|Action|PerformAction|State|ExhibitState|Reference)Usage$|Node$/;

/** The definitions a feature is of, also through what it specializes or redefines. */
export function definitionsOf(element: KernelElement, index: Index, seen = new Set<KernelElement>()): KernelElement[] {
    seen.add(element);
    return generals(element, index).filter(item => !seen.has(item))
        .flatMap(item => (isDefinition(item) ? [item] : definitionsOf(item, index, seen)));
}

/** What the subject has to be: of the element itself, else of its definition. */
export function subjectTypes(element: KernelElement | undefined, index: Index, seen = new Set<KernelElement>()): KernelElement[] {
    if (!element || seen.has(element)) return [];
    seen.add(element);
    const own = childrenOf(element, index.byId).filter(child => child.role === 'subject').flatMap(child => definitionsOf(child, index));
    return own.length ? own : generals(element, index).flatMap(general => subjectTypes(general, index, seen));
}

/** Usages of the whole model that could meet a requirement; `fits`: it conforms to every type in `required`. */
export function mayMeet(scope: Scope, required: KernelElement[]): { element: KernelElement; fits: boolean }[] {
    const { index } = scope;
    const usable = (element: KernelElement) => !element.isLibrary && isFeature(element) && MEETS.test(element['@type'])
        && !/^(subject|objective)$/.test(element.role ?? '');
    const reachable = index.all.filter(element => element.declaredName && usable(element)
        && ancestors(element, index.byId).every(owner => isPackage(owner) || usable(owner)));
    const conforming = (element: KernelElement) => required.length > 0 && required.every(type => conforms(element, type, index));
    return [...new Set([...scope.visible.values(), ...reachable])]
        .filter(element => usable(element) && !scope.owners.includes(element))
        .map(element => ({ element, fits: conforming(element) }));
}

/** Those that fit come first and are marked. */
export function meeting(scope: Scope, required: KernelElement[]): Found {
    const candidates = mayMeet(scope, required).map(({ element, fits }) => {
        const candidate = named(element, scope, nearness(element, scope) - (fits ? 6000 : 0), 'feature');
        return fits ? { ...candidate, item: () => { const item = candidate.item(); return item && { ...item, expected: true }; } } : candidate;
    });
    return { candidates, open: true };
}

/** `satisfy r`: `by` is what follows. */
export function byAfter(statement: Token[], before: string, after: string): Found | null {
    const texts = statement.map(token => token.text);
    const last = statement.at(-1);
    if (texts[0] !== 'satisfy' || texts.includes('by') || !last || !/^(name|quoted)$/.test(last.kind)) return null;
    if (!/\s$/.test(before) || /^\s*by\b/.test(after)) return null;
    return { candidates: [fixed('by', 'by ', 'keyword', 'Who meets it', 0)], open: true };
}

/** Behind `satisfy … by`. */
export function satisfiers(scope: Scope, statement: Token[]): Found {
    const texts = statement.map(token => token.text);
    const typed = texts.indexOf(':');
    const from = typed >= 0 ? typed + 1 : texts[1] === 'requirement' ? 2 : 1;
    return meeting(scope, subjectTypes(find(chain(statement, from, 1), scope), scope.index));
}

/* ---- what a usage is still to be given ---- */

const GIVEN_IN = /^(Requirement|Concern|Viewpoint)Usage$|CaseUsage$/;

const writtenName = (element: KernelElement) => written(element.name!);

/** At the start of a statement: inherited attributes without a value, and in a case the unbound subject. */
export function leftOpen(scope: Scope): Candidate[] {
    const { owner, index } = scope;
    if (!owner || !GIVEN_IN.test(owner['@type'])) return [];
    const own = childrenOf(owner, index.byId);
    const taken = new Set(own.flatMap(child => [child.declaredName, ...child.redefines.map(ref => ref.name.split(/::|\./).pop())]));
    const inherited = [...new Set(generals(owner, index).flatMap(general => [...members(general, index).values()]))]
        .filter(element => element.name && !element.value && !taken.has(element.name));
    const given = (name: string, label: string, insert: string, order: number): Candidate =>
        ({ name, order, item: () => ({ label, detail: 'Value to give', kind: 'feature', insert }) });
    const attributes = inherited.filter(element => element['@type'] === 'AttributeUsage')
        .map((element, i) => given(element.name!, `:>> ${element.name} =`, `attribute :>> ${writtenName(element)} = `, -50 + i));
    const bound = own.some(child => child.role === 'subject');
    const subject = /CaseUsage$/.test(owner['@type']) && !bound ? inherited.find(element => element.role === 'subject') : undefined;
    return subject ? [given(`subject ${subject.name}`, `subject ${subject.name} =`, `subject ${writtenName(subject)} = `, -60), ...attributes] : attributes;
}
