/** The values of the enumeration a place expects: what it is, and how each value is written there. */
import type { KernelElement } from '../../client/types';
import { ancestors, childrenOf } from '../model';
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

export function find(names: string[], scope: Scope): KernelElement | undefined {
    let element = scope.visible.get(names[0]);
    for (const name of names.slice(1)) element = element && members(element, scope.index).get(name);
    return element;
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
