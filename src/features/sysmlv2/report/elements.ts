/** Structure, Behavior and Analysis: a card for each definition and package-level usage. */
import type { ElementEnd, KernelElement } from '../client/types';
import { childrenOf, displayName, isDefinition, isPackage } from '../ui/model';
import { elementKeyword, notationFor } from '../ui/notation/notation';
import { cardArea as areaOfCard, esc, isAnnotation, readable, type Area, type Context } from './context';

const TITLES: Record<Area, string> = { structure: 'Structure', behavior: 'Behavior', analysis: 'Analysis' };
const isStep = (element: KernelElement) => /(Action|State)Usage$|Node$/.test(element['@type']);
const RELATION = ['connection', 'binding', 'flow', 'allocate'];

/** Kept on one line in a narrow column. */
export const kindOf = (element: KernelElement) => `«${elementKeyword(element).replace(/ /g, '\u00a0')}»`;
const described = (element: KernelElement) => esc(element.doc);
const typed = (context: Context, element: KernelElement) => context.refs(element.types);
const valueOf = (element: KernelElement) => element.value ? esc(`${element.value.kind} ${element.value.text}`)
    : element.expression ? esc(readable(element.expression)) : '';

/** The features of a card with their dotted names, nested ones after their owner. */
function features(context: Context, owner: KernelElement, prefix = '', depth = 0): { element: KernelElement; name: string }[] {
    return childrenOf(owner, context.byId).flatMap(element => {
        const relation = !!notationFor(element['@type']).edge;
        if (isAnnotation(element) || isDefinition(element) || isPackage(element) || /^View/.test(element['@type'])) return [];
        // `entry;` only marks where a state machine starts.
        const named = element.declaredName || element.name || element.redefines.length || element.expression || relation
            || (element.role && (element.role !== 'entry' || element.childIds.length || element.references.length));
        if (!named) return [];
        const own = element.declaredName || element.name || element.redefines.length ? displayName(element, context.byId) : '';
        const name = `${prefix}${own || element.role || ''}`;
        const inner = depth < 2 && !relation && !/^Port/.test(element['@type']) && own ? features(context, element, `${name}.`, depth + 1) : [];
        return [{ element, name }, ...inner];
    });
}

function endText(context: Context, end: ElementEnd | undefined) {
    if (!end) return '';
    const target = context.byId.get(end.targetId ?? '');
    if (target?.role === 'entry' && !target.declaredName) return 'start';
    const name = end.name || target?.role || '';
    return name ? context.link(end.targetId, name) : esc(end.text);
}

/** Null when there is nothing to say besides name, kind and type: such an element is a row. */
function card(context: Context, element: KernelElement): string | null {
    const { byId, table, link, refs } = context;
    const name = displayName(element, byId);
    const all = features(context, element);
    const relations = all.filter(item => notationFor(item.element['@type']).edge);
    const rest = all.filter(item => !notationFor(item.element['@type']).edge);
    const ports = rest.filter(item => /^Port/.test(item.element['@type']));
    const steps = rest.filter(item => isStep(item.element));
    const plain = rest.filter(item => !/^Port/.test(item.element['@type']) && !isStep(item.element));
    const facts = [
        ['Specializes', refs(element.specializes)],
        ['Defined by', refs(element.types)],
        ['Redefines', refs(element.redefines)],
        ['Multiplicity', esc(element.multiplicity)],
        ['Value', element.value ? valueOf(element) : ''],
        ['Expression', element.expression ? `<code>${esc(readable(element.expression))}</code>` : ''],
        ['Satisfies', context.links(context.own.filter(item => item['@type'] === 'SatisfyRequirementUsage').flatMap(item => {
            const by = item.ends.find(end => end.role === 'by');
            if ((by ? by.targetId : item.ownerId) !== element.id) return [];
            const target = item.ends.find(end => end !== by)?.targetId ?? item.references[0]?.targetId;
            return target && context.requirementIds.has(target) ? [target] : [];
        }))],
    ].filter(([, value]) => value);

    const connections = relations.filter(item => RELATION.includes(notationFor(item.element['@type']).edge!));
    const order = relations.filter(item => !RELATION.includes(notationFor(item.element['@type']).edge!));
    const end = (relation: KernelElement, role: 'source' | 'target') => {
        const plainEnds = relation.ends.filter(item => item.role === 'end');
        return endText(context, relation.ends.find(item => item.role === role) ?? plainEnds[role === 'source' ? 0 : 1]);
    };
    const clause = (relation: KernelElement, role: 'trigger' | 'guard' | 'effect') => {
        const found = relation.ends.find(item => item.role === role);
        return found ? esc(readable(found.text || found.name || (role === 'guard' ? relation.expression ?? '' : ''))) : '';
    };

    const tables = table(`Features of ${name}`, ['Name', 'Kind', 'Type', 'Multiplicity', 'Value', 'Description'], plain.map(({ element: item, name: path }) =>
            [esc(path), esc(item.role ?? elementKeyword(item)), typed(context, item), esc(item.multiplicity), valueOf(item), described(item)]))
        + table(`Ports of ${name}`, ['Port', 'Type', 'Direction', 'Multiplicity', 'Items', 'Description'], ports.map(({ element: item, name: path }) => [
            esc(path), typed(context, item), esc(item.direction), esc(item.multiplicity),
            childrenOf(item, byId).filter(child => !isAnnotation(child) && child.name).map(child => esc([child.direction, child.name].filter(Boolean).join(' '))).join(', '),
            described(item),
        ]))
        + table(`Connections of ${name}`, ['Name', 'Kind', 'From', 'To', 'Item'], connections.map(({ element: item }) => {
            const ends = item.ends.filter(found => found.role === 'end');
            return [
                esc(item.declaredName), esc(notationFor(item['@type']).edge),
                ends.length > 2 ? ends.map(found => endText(context, found)).join(', ') : end(item, 'source'),
                ends.length > 2 ? '' : end(item, 'target'), endText(context, item.ends.find(found => found.role === 'item')),
            ];
        }))
        + table(`${element['@type'].startsWith('State') ? 'States' : 'Actions'} of ${name}`, ['Name', 'Kind', 'Type', 'Description'], steps.map(({ element: item, name: path }) =>
            [esc(path), esc(item.role ?? elementKeyword(item)), typed(context, item), described(item)]))
        + table(`Order of ${name}`, ['Name', 'From', 'To', 'Trigger', 'Guard', 'Effect'], order.map(({ element: item }) => [
            item.declaredName ? link(item.id, item.declaredName) : '', end(item, 'source'), end(item, 'target'),
            clause(item, 'trigger'), clause(item, 'guard'), clause(item, 'effect'),
        ]));
    if (!element.doc && !tables && facts.every(([term]) => term === 'Defined by')) return null;

    return `<div class="card" data-element="${esc(element.qualifiedName ?? name)}" id="${context.anchors.get(element.id)}">`
        + `<h4>${esc(name)} <span class="kind">${esc(kindOf(element))}</span></h4>`
        + context.pathLine(element)
        + (element.doc ? `<p>${described(element)}</p>` : '')
        + (facts.length ? `<dl class="facts">${facts.map(([term, value]) => `<dt>${term}</dt><dd>${value}</dd>`).join('')}</dl>` : '')
        + tables
        + '</div>';
}

/** Cards grouped under the path of their package. */
export function byPackage<T>(context: Context, items: T[], elementOf: (item: T) => KernelElement, render: (group: T[]) => string, headed = context.section): string {
    const groups = new Map<string, T[]>();
    for (const item of items) {
        const path = context.packagePath(elementOf(item)) || 'Model';
        groups.set(path, [...(groups.get(path) ?? []), item]);
    }
    return [...groups].map(([path, group]) => headed(path) + render(group)).join('');
}

/** The elements of a package without a card. */
function others(context: Context, list: KernelElement[]): string {
    if (!list.length) return '';
    const path = context.packagePath(list[0]) || 'Model';
    let html = context.table(`Other elements of ${path}`, ['Name', 'Kind', 'Type', 'Shown in', 'Used in'],
        list.map(element => {
            const { shown, used } = context.trail(element);
            return [esc(displayName(element, context.byId)), esc(kindOf(element)), typed(context, element), shown, used];
        }),
        undefined, list.map(element => `row-${element.id}`));
    for (const element of list) {
        html = html.replace(`<tr class="row-${element.id}">`,
            () => `<tr data-element="${esc(element.qualifiedName ?? displayName(element, context.byId))}" id="${context.anchors.get(element.id)}">`);
    }
    return html;
}

export function elementChapters(context: Context): string {
    return (['structure', 'behavior', 'analysis'] as const).map(area => {
        const list = context.cards.filter(element => areaOfCard(element) === area);
        return list.length ? context.chapter(area, TITLES[area], () => byPackage(context, list, element => element, group => {
            const cards = group.map(element => ({ element, html: card(context, element) }));
            return cards.map(item => item.html ?? '').join('') + others(context, cards.filter(item => item.html === null).map(item => item.element));
        })) : '';
    }).join('');
}
