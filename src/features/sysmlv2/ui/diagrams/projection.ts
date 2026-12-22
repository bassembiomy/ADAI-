/** Turns kernel elements into the nodes and edges of one standard view. Pure: nothing is added to the model. */
import type { ElementEnd, KernelElement } from '../../client/types';
import { childrenOf, displayName, featureLine, isDefinition, isPackage, typingSuffix } from '../model';
import { keywordLabel, notationFor, type EdgeKind, type NodeShape } from '../notation/notation';

export const VIEW_KINDS = [
    { id: 'GeneralView', label: 'General View' },
    { id: 'InterconnectionView', label: 'Interconnection View' },
    { id: 'ActionFlowView', label: 'Action Flow View' },
    { id: 'StateTransitionView', label: 'State Transition View' },
    { id: 'SequenceView', label: 'Sequence View' },
    { id: 'GeometryView', label: 'Geometry View' },
    { id: 'GridView', label: 'Grid View' },
    { id: 'BrowserView', label: 'Browser View' },
] as const;
export type ViewKind = typeof VIEW_KINDS[number]['id'];

export interface PortData { id: string; name: string; direction: 'in' | 'out' | 'inout' | null; conjugated: boolean; elementId: string }
export interface Compartment { title: string; lines: { id: string; text: string }[] }
export interface DiagramNode {
    id: string;
    element: KernelElement | null;
    shape: NodeShape;
    keyword: string;
    title: string;
    suffix: string;
    compartments: Compartment[];
    ports: PortData[];
}
export interface DiagramEdge {
    id: string;
    source: string;
    target: string;
    kind: EdgeKind;
    label?: string;
    sourceHandle?: string;
    targetHandle?: string;
}
export interface Projection { nodes: DiagramNode[]; edges: DiagramEdge[] }

type Index = Map<string, KernelElement>;

export function viewKindOf(view: KernelElement | null): ViewKind {
    const name = view?.types[0]?.name.split('::').pop();
    return VIEW_KINDS.find(kind => kind.id === name)?.id ?? 'GeneralView';
}

const unquote = (name: string) => name.replace(/^'(.*)'$/, '$1');

/** Elements a view exposes, following the recursive (`::**`) and namespace (`::*`) forms. */
export function exposedElements(view: KernelElement, byId: Index): KernelElement[] {
    const found = new Map<string, KernelElement>();
    const addChildren = (element: KernelElement, deep: boolean) => {
        for (const child of childrenOf(element, byId)) {
            if (child.isLibrary || child.id === view.id || /Import$|Expose$/.test(child['@type'])) continue;
            found.set(child.id, child);
            if (deep) addChildren(child, true);
        }
    };
    for (const child of childrenOf(view, byId)) {
        if (!/Expose$/.test(child['@type'])) continue;
        const { isRecursive, isNamespace } = child as KernelElement & { isRecursive?: boolean; isNamespace?: boolean };
        for (const end of child.ends) {
            const target = byId.get(end.targetId ?? '');
            if (!target) continue;
            if (!isNamespace) found.set(target.id, target);
            if (isNamespace || isRecursive) addChildren(target, !!isRecursive);
        }
    }
    return [...found.values()];
}

function compartmentsOf(element: KernelElement, byId: Index): Compartment[] {
    const groups = new Map<string, Compartment['lines']>();
    const add = (title: string, id: string, text: string) => groups.set(title, [...(groups.get(title) ?? []), { id, text }]);
    if (element.shortName && /Requirement|Concern/.test(element['@type'])) add('id', `${element.id}:id`, element.shortName);
    if (element.doc) add('doc', `${element.id}:doc`, element.doc);
    for (const child of childrenOf(element, byId)) {
        const meta = child['@type'];
        const entry = notationFor(meta);
        if (child.role === 'subject') add('subject', child.id, featureLine(child, byId));
        else if (child.role === 'actor') add('actors', child.id, featureLine(child, byId));
        else if (child.role === 'stakeholder') add('stakeholders', child.id, featureLine(child, byId));
        else if (child.role === 'assume') add('assume constraints', child.id, child.expression ?? displayName(child, byId));
        else if (child.role === 'require') add('require constraints', child.id, child.expression ?? displayName(child, byId));
        else if (child.role === 'verify') add('verified requirements', child.id, displayName(child, byId));
        else if (child.role === 'frame') add('framed concerns', child.id, displayName(child, byId));
        else if (child.role === 'entry' || child.role === 'do' || child.role === 'exit') add('actions', child.id, `${child.role} ${displayName(child, byId)}`);
        else if (child.role === 'objective') add('objective', child.id, child.doc ?? displayName(child, byId));
        else if (child.role === 'expose') add('expose', child.id, displayName(child, byId));
        else if (meta === 'Membership' || entry.shape === 'note' || entry.shape === 'edge-only' || isPackage(child) || isDefinition(child)) continue;
        else if (/^Attribute|^Enumeration/.test(meta)) add(meta === 'EnumerationUsage' ? 'enums' : 'attributes', child.id, featureLine(child, byId));
        else if (/^Port/.test(meta)) add('ports', child.id, featureLine(child, byId));
        else if (/Constraint/.test(meta)) add('constraints', child.id, child.expression ?? featureLine(child, byId));
        else if (meta === 'MetadataUsage') add('metadata', child.id, `@${child.types.map(ref => ref.name).join(', ')}`);
        else add(`${entry.keyword}s`, child.id, featureLine(child, byId));
    }
    return [...groups].map(([title, lines]) => ({ title, lines }));
}

/** Ports of a part: its own and those of its definition. A conjugated typing reverses directions. */
export function portsOf(element: KernelElement, byId: Index): PortData[] {
    const definition = element.types.map(ref => byId.get(ref.targetId ?? '')).find(Boolean);
    const list = [...childrenOf(element, byId), ...(definition ? childrenOf(definition, byId) : [])].filter(child => child['@type'] === 'PortUsage');
    const seen = new Set<string>();
    return list.flatMap(port => {
        const name = displayName(port, byId);
        if (seen.has(name)) return [];
        seen.add(name);
        const ref = port.types[0];
        const conjugated = !!ref?.conjugated;
        let direction = port.direction;
        if (!direction) {
            const portDefinition = byId.get(ref?.targetId ?? '');
            const directions = new Set(portDefinition ? childrenOf(portDefinition, byId).map(item => item.direction).filter(Boolean) : []);
            direction = directions.size > 1 ? 'inout' : (directions.values().next().value ?? null) as PortData['direction'];
        }
        if (conjugated && direction) direction = direction === 'in' ? 'out' : direction === 'out' ? 'in' : 'inout';
        return [{ id: name, name, direction, conjugated, elementId: port.id }];
    });
}

export function nodeFor(element: KernelElement, byId: Index, options: { compartments?: boolean; ports?: boolean } = {}): DiagramNode {
    const entry = notationFor(element['@type']);
    const shape: NodeShape = entry.shape === 'edge-only' ? 'usage' : entry.shape === 'port' ? 'usage' : entry.shape;
    const prefix = [element.isAbstract ? 'abstract' : '', element.isVariation ? 'variation' : ''].filter(Boolean).join(' ');
    return {
        id: element.id,
        element,
        shape,
        keyword: `${prefix ? `${prefix} ` : ''}${keywordLabel(element['@type'])}`,
        title: shape === 'note' ? element.body ?? element.doc ?? '' : displayName(element, byId),
        suffix: shape === 'note' ? '' : typingSuffix(element),
        compartments: options.compartments === false || ['note', 'bar', 'diamond', 'start', 'done', 'terminate', 'package'].includes(shape) ? [] : compartmentsOf(element, byId),
        ports: options.ports === false ? [] : /^(Part|Item|Occurrence)(Usage|Definition)$/.test(element['@type']) ? portsOf(element, byId) : [],
    };
}

const endOf = (element: KernelElement, role: ElementEnd['role']) => element.ends.find(end => end.role === role);
const endPair = (element: KernelElement): [ElementEnd | undefined, ElementEnd | undefined] => {
    const source = endOf(element, 'source');
    const target = endOf(element, 'target');
    if (source || target) return [source, target];
    const plain = element.ends.filter(end => end.role === 'end');
    return [plain[0], plain[1]];
};

/** Relationships of the whole model, as pairs of element ids. */
export function relationshipsOf(elements: KernelElement[], byId: Index): (DiagramEdge & { element: KernelElement })[] {
    const out: (DiagramEdge & { element: KernelElement })[] = [];
    const push = (element: KernelElement, kind: EdgeKind, source?: string | null, target?: string | null, label?: string, tag: string = kind) => {
        if (source && target && source !== target) out.push({ id: `${element.id}:${tag}:${target}`, element, source, target, kind, label });
    };
    for (const element of elements) {
        if (element.isLibrary) continue;
        const entry = notationFor(element['@type']);
        const owner = byId.get(element.ownerId ?? '');
        element.specializes.forEach(ref => push(element, isDefinition(element) ? 'subclassification' : 'subsetting', element.id, ref.targetId));
        element.redefines.forEach(ref => push(element, 'redefinition', element.id, ref.targetId));
        if (element.role === 'verify' || element.role === 'frame') {
            const target = element.references[0]?.targetId ?? element.types[0]?.targetId ?? element.ends[0]?.targetId;
            let caseElement = owner;
            while (caseElement && (caseElement.role === 'objective' || !caseElement.name)) caseElement = byId.get(caseElement.ownerId ?? '');
            push(element, element.role, caseElement?.id, target);
            continue;
        }
        if (element['@type'] === 'SatisfyRequirementUsage') {
            const by = endOf(element, 'by');
            const other = element.ends.find(end => end !== by);
            push(element, 'satisfy', by?.targetId, other?.targetId ?? element.references[0]?.targetId);
            continue;
        }
        if (entry.edge) {
            const [source, target] = endPair(element);
            const item = endOf(element, 'item');
            const text = [element.name, item?.name].filter(Boolean).join(' ');
            push(element, entry.edge, source?.targetId, target?.targetId, text || undefined);
        }
    }
    return out;
}

const DRAWN_AS_NODE = new Set<NodeShape>(['definition', 'usage', 'package', 'note', 'bar', 'diamond', 'terminate', 'send', 'accept', 'port']);

/** General view: definitions, usages and the relationships between what is shown. */
export function generalProjection(shown: KernelElement[], elements: KernelElement[], byId: Index): Projection {
    const nodes = shown.filter(element => {
        const entry = notationFor(element['@type']);
        return !element.isLibrary && DRAWN_AS_NODE.has(entry.shape) && !element.role && (!!element.name || entry.shape === 'note');
    });
    const ids = new Set(nodes.map(node => node.id));
    /** An end that is not on the view is shown on its nearest owner that is. */
    const visible = (id: string | null | undefined): string | null => {
        for (let element = byId.get(id ?? ''); element; element = byId.get(element.ownerId ?? '')) if (ids.has(element.id)) return element.id;
        return null;
    };
    const edges: DiagramEdge[] = [];
    for (const relation of relationshipsOf(elements, byId)) {
        const source = visible(relation.source);
        const target = visible(relation.target);
        const exact = relation.kind === 'subclassification' || relation.kind === 'subsetting' || relation.kind === 'redefinition';
        if (exact && (source !== relation.source || target !== relation.target)) continue;
        if (source && target && source !== target) edges.push({ id: relation.id, source, target, kind: relation.kind, label: relation.label });
    }
    for (const element of elements) {
        if (element.isLibrary || isDefinition(element) || element.role || notationFor(element['@type']).edge) continue;
        const type = element.types.map(ref => ref.targetId).find(id => id && ids.has(id));
        if (!type) continue;
        if (ids.has(element.id)) edges.push({ id: `${element.id}:typing`, source: element.id, target: type, kind: 'typing' });
        const owner = element.ownerId;
        if (owner && ids.has(owner) && owner !== type && !ids.has(element.id) && /^(Part|Item|Occurrence|Reference)Usage$/.test(element['@type'])) {
            edges.push({
                id: `${element.id}:membership`, source: owner, target: type,
                kind: element.isComposite && !element.isReference ? 'composite' : 'noncomposite',
                label: `${displayName(element, byId)}${element.multiplicity ? ` [${element.multiplicity}]` : ''}`,
            });
        }
    }
    return { nodes: nodes.map(element => nodeFor(element, byId, { ports: false })), edges };
}

const INNER = /^(Part|Item|Occurrence|Reference)Usage$/;
/** The kernel leaves an end's name empty when it points at an unnamed element (such as `entry`). */
const segments = (name: string | null | undefined) => (name ?? '').split(/\.|::/).map(part => unquote(part.trim()));

/** Interconnection view of one context: parts with their ports, joined by connections, bindings and flows. */
export function interconnectionProjection(context: KernelElement, byId: Index): Projection {
    let children = childrenOf(context, byId);
    const definition = context.types.map(ref => byId.get(ref.targetId ?? '')).find(Boolean);
    if (definition) children = [...children, ...childrenOf(definition, byId)];
    const parts = children.filter(child => INNER.test(child['@type']) && !child.role);
    const nodes = parts.map(part => nodeFor(part, byId));
    for (const port of children.filter(child => child['@type'] === 'PortUsage')) {
        const node = nodeFor(port, byId, { compartments: false });
        const data = portsOf(context, byId).find(item => item.elementId === port.id);
        nodes.push({ ...node, shape: 'port', ports: data ? [data] : [] });
    }
    const edges: DiagramEdge[] = [];
    const locate = (end: ElementEnd) => {
        const path = segments(end.name);
        const part = nodes.find(node => node.title === path[0]);
        if (!part) return null;
        const port = part.shape === 'port' ? part.ports[0] : part.ports.find(item => item.name === path[1]);
        return { node: part.id, handle: port?.id };
    };
    for (const connector of children) {
        const kind = notationFor(connector['@type']).edge;
        if (!kind || !['connection', 'binding', 'flow'].includes(kind)) continue;
        const [first, second] = endPair(connector);
        const source = first && locate(first);
        const target = second && locate(second);
        if (!source || !target) continue;
        const item = endOf(connector, 'item')?.name ?? (kind === 'flow' && first ? segments(first.name)[2] : undefined);
        edges.push({
            id: connector.id, source: source.node, target: target.node, kind, sourceHandle: source.handle, targetHandle: target.handle,
            label: [connector.name, item].filter(Boolean).join(' ') || undefined,
        });
    }
    return { nodes, edges };
}

const pseudo = (context: KernelElement, shape: 'start' | 'done' | 'terminate', title: string): DiagramNode =>
    ({ id: `${context.id}:${title}`, element: null, shape, keyword: '', title, suffix: '', compartments: [], ports: [] });

/** Nodes of a behaviour with `start` / `done` pseudo nodes where successions name them. */
function behaviourGraph(context: KernelElement, byId: Index, nodeElements: KernelElement[], relations: KernelElement[]): Projection {
    const nodes = nodeElements.map(element => nodeFor(element, byId, { ports: false }));
    const edges: DiagramEdge[] = [];
    const resolve = (end: ElementEnd | undefined): string | null => {
        if (!end) return null;
        if (end.targetId && nodes.some(node => node.id === end.targetId)) return end.targetId;
        const target = byId.get(end.targetId ?? '');
        const name = target?.role === 'entry' ? 'entry' : segments(end.name).pop()!;
        const named = nodes.find(node => node.element?.name === name);
        if (named) return named.id;
        if (name === 'start' || name === 'entry' || name === 'done' || name === 'terminate') {
            const shape = name === 'done' ? 'done' : name === 'terminate' ? 'terminate' : 'start';
            const node = pseudo(context, shape, shape);
            if (!nodes.some(item => item.id === node.id)) nodes.push(node);
            return node.id;
        }
        return null;
    };
    for (const relation of relations) {
        const [first, second] = endPair(relation);
        const source = resolve(first);
        const target = resolve(second);
        if (!source || !target) continue;
        const text = (end?: ElementEnd) => end ? end.text ?? end.name ?? '' : '';
        const trigger = text(endOf(relation, 'trigger'));
        const guard = text(endOf(relation, 'guard')) || (endOf(relation, 'guard') ? relation.expression ?? '' : '');
        const effect = text(endOf(relation, 'effect'));
        const label = [trigger, guard && `[${guard}]`, effect && `/ ${effect}`].filter(Boolean).join(' ') || undefined;
        edges.push({ id: relation.id, source, target, kind: notationFor(relation['@type']).edge ?? 'succession', label });
    }
    return { nodes, edges };
}

export function actionFlowProjection(context: KernelElement, byId: Index): Projection {
    const children = childrenOf(context, byId);
    const relations = children.filter(child => ['succession', 'flow', 'transition', 'binding'].includes(notationFor(child['@type']).edge ?? ''));
    const steps = children.filter(child => /Action(Usage|Definition)$|Node$/.test(child['@type']));
    return behaviourGraph(context, byId, steps, relations);
}

export function stateProjection(context: KernelElement, byId: Index): Projection {
    const children = childrenOf(context, byId);
    const states = children.filter(child => /^(State|ExhibitState)Usage$/.test(child['@type']) && !child.role);
    const relations = children.filter(child => child['@type'] === 'TransitionUsage' || child['@type'] === 'SuccessionAsUsage');
    return behaviourGraph(context, byId, states, relations);
}

export interface Message { id: string; from: string; to: string; label: string }

/**
 * Lifelines are the parts and occurrences of the context; messages are its `message` / `flow` usages. Successions
 * between messages, or between the events they join, give the order; otherwise the order of the text does.
 */
export function sequenceModel(context: KernelElement, byId: Index) {
    const children = childrenOf(context, byId);
    const lifelines = children.filter(child => /^(Part|Item|Occurrence)Usage$/.test(child['@type']));
    const flows = children.filter(child => notationFor(child['@type']).edge === 'flow').sort((a, b) => a.range.start - b.range.start);
    const keysOf = (flow: KernelElement) => [flow.name, ...endPair(flow).map(end => end?.name)].filter(Boolean) as string[];
    const after = new Map(flows.map(flow => [flow.id, new Set<string>()]));
    for (const succession of children.filter(child => notationFor(child['@type']).edge === 'succession')) {
        const [first, then] = endPair(succession);
        for (const from of flows.filter(flow => first?.name && keysOf(flow).includes(first.name))) {
            for (const to of flows.filter(flow => then?.name && keysOf(flow).includes(then.name))) {
                if (from !== to) after.get(to.id)!.add(from.id);
            }
        }
    }
    const ordered: KernelElement[] = [];
    const rest = [...flows];
    while (rest.length) {
        // A cycle of successions has no order: fall back to the text order.
        const next = rest.findIndex(flow => [...after.get(flow.id)!].every(id => ordered.some(done => done.id === id)));
        ordered.push(...rest.splice(Math.max(0, next), 1));
    }
    const messages: Message[] = ordered.flatMap(flow => {
        const [first, second] = endPair(flow);
        const find = (end?: ElementEnd) => end && lifelines.find(line => line.name === segments(end.name)[0]);
        const from = find(first);
        const to = find(second);
        const item = endOf(flow, 'item');
        const label = [flow.name, item?.name ?? item?.text ?? (first ? segments(first.name).slice(1).join('.') : '')].filter(Boolean).join(' : ');
        return from && to ? [{ id: flow.id, from: from.id, to: to.id, label }] : [];
    });
    return { lifelines, messages };
}

/** First element a view of this kind can be drawn for. */
export function contextFor(kind: ViewKind, candidates: KernelElement[], byId: Index): KernelElement | null {
    const own = candidates.filter(element => !element.isLibrary);
    const has = (element: KernelElement, test: (child: KernelElement) => boolean) => childrenOf(element, byId).some(test);
    if (kind === 'StateTransitionView') {
        return own.find(element => /^State(Definition|Usage)$/.test(element['@type']) && has(element, child => child['@type'] === 'StateUsage')) ?? null;
    }
    if (kind === 'ActionFlowView') {
        return own.find(element => /^Action(Definition|Usage)$/.test(element['@type']) && has(element, child => /Action|Node$/.test(child['@type']))) ?? null;
    }
    return own.find(element => !isPackage(element) && has(element, child => INNER.test(child['@type']) && !child.role)) ?? null;
}
