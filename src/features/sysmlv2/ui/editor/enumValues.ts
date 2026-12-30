/** The values of the enumeration a place expects: what it is, and how each value is written there. */
import type { KernelElement } from '../../client/types';
import { ancestors, childrenOf } from '../model';
import { plainName, type Token } from './completionText';
import { generals, indexOf, members, nameAt, scopeOf, written, type Index, type Scope } from './completionScope';

export interface EnumValue { name: string; list: string; insert: string }

const isList = (element: KernelElement) => element['@type'] === 'EnumerationDefinition';

/** The enumeration whose values a feature takes; for one of the values, the enumeration it is of. */
export function enumOf(element: KernelElement | undefined, index: Index): KernelElement | null {
    const pending = element ? [element] : [];
    for (const item of pending) {
        if (isList(item)) return item;
        const owner = index.byId.get(item.ownerId ?? '');
        if (item['@type'] === 'EnumerationUsage' && owner && isList(owner)) return owner;
        for (const general of generals(item, index)) if (!pending.includes(general)) pending.push(general);
    }
    return null;
}

/** Written with the name of the enumeration: a value alone is not visible outside it. */
export function valuesOf(list: KernelElement, scope: Scope): EnumValue[] {
    const prefix = nameAt(list, scope);
    if (!prefix) return [];
    return childrenOf(list, scope.index.byId).filter(item => item['@type'] === 'EnumerationUsage' && item.name)
        .map(item => ({ name: item.name!, list: list.name!, insert: `${prefix}::${written(item.name!)}` }));
}

const isName = (token: Token | undefined) => token?.kind === 'name' || token?.kind === 'quoted';
const isStep = (token: Token | undefined) => token?.text === '.' || token?.text === '::';

function find(names: string[], scope: Scope): KernelElement | undefined {
    let element = scope.visible.get(names[0]);
    for (const name of names.slice(1)) element = element && members(element, scope.index).get(name);
    return element;
}
/** `a.b` or `A::b` that begins at a token, or (backwards) that ends there. */
function chain(tokens: Token[], at: number, step: 1 | -1): string[] {
    const names: string[] = [];
    while (isName(tokens[at])) {
        names[step > 0 ? 'push' : 'unshift'](plainName(tokens[at]));
        if (!isStep(tokens[at + step])) break;
        at += 2 * step;
    }
    return names;
}

const COMPARING = /^[!=]==?$/;
/** The enumeration of what is compared or given a value just before the caret. `declared`: the feature this statement declares. */
export function expectedEnum(statement: Token[], scope: Scope, declared: KernelElement | undefined): KernelElement | null {
    const last = statement.length - 1;
    const operator = statement[last]?.text ?? '';
    if (COMPARING.test(operator)) return enumOf(find(chain(statement, last - 1, -1), scope), scope.index);
    // Both branches of `if … ? … else …` are the value.
    const conditional = operator === '?' || operator === 'else';
    if (!conditional && !/^(=|:=|default)$/.test(operator)) return null;
    const texts = statement.map(token => token.text);
    const at = conditional ? texts.findIndex(text => /^(=|:=|default)$/.test(text)) : last;
    if (at < 0) return null;
    // `f(a = …`: the argument of a call, not the value of the feature.
    const before = texts.slice(0, conditional ? last : at);
    if (before.filter(text => text === '(').length > before.filter(text => text === ')').length) return null;
    const assigned = texts.lastIndexOf('assign', at);
    if (assigned >= 0) return enumOf(find(chain(statement, assigned + 1, 1), scope), scope.index);
    // The type as it is typed now, before what the model knew of the feature.
    const typed = texts.findIndex((text, i) => i < at && (text === ':' || text === 'by' && /^(defined|typed)$/.test(texts[i - 1])));
    if (typed >= 0) return enumOf(find(chain(statement, typed + 1, 1), scope), scope.index);
    const redefined = texts.findIndex((text, i) => i < at && /^(:>>|redefines|:>|subsets)$/.test(text));
    if (redefined < 0) return enumOf(declared, scope.index);
    const names = chain(statement, redefined + 1, 1);
    // An own feature of the same name is the redefinition itself, which leads on to what it redefines.
    return enumOf(find(names, scope), scope.index);
}

/** The values for something still to be made, or set, in a namespace: by the name of its type or of the feature. */
export function valuesFor(name: string, namespace: KernelElement | null, elements: KernelElement[]): EnumValue[] {
    const index = indexOf(elements);
    const names = name.split(/::|\./).map(part => part.trim().replace(/^'(.*)'$/, '$1'));
    if (!names[0]) return [];
    const owners = namespace ? [...ancestors(namespace, index.byId).reverse(), namespace] : [];
    const scope = scopeOf(owners, namespace?.file ?? index.roots[0]?.file ?? '', [], index);
    const list = enumOf(find(names, scope), index);
    return list ? valuesOf(list, scope) : [];
}
