/** Turns kernel elements into the nodes and edges of one standard view. Pure: nothing is added to the model. */
import type { ElementEnd, KernelElement } from '../../client/types';
import { childrenOf, displayName, featureLine, isDefinition, isPackage, typingSuffix } from '../model';
import { elementKeyword, keywordLabel, notationFor, type EdgeKind, type NodeShape } from '../notation/notation';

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
    /** Containing symbol (graphical containment); positions are relative to it. */
    parentId?: string;
    /** A region of a parallel state, drawn with a dashed outline. */
    region?: boolean;
    /** Number of compartment lines left out of a large overview. */
    hidden?: number;
}
export interface DiagramEdge {
    id: string;
    source: string;
    target: string;
    kind: EdgeKind;
    label?: string;
    sourceHandle?: string;
    targetHandle?: string;
    /** The element that states this relationship, and what it points at. */
    elementId?: string;
    refId?: string;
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
    const addChildren = (element: KernelElement, deep: boolean, hidden: Set<string>) => {
        for (const child of childrenOf(element, byId)) {
            if (child.isLibrary || child.id === view.id || /Import$|Expose$/.test(child['@type'])) continue;
            if (!hidden.has(child.id)) found.set(child.id, child);
            if (deep) addChildren(child, true, hidden);
        }
    };
    for (const child of childrenOf(view, byId)) {
        if (!/Expose$/.test(child['@type'])) continue;
        const { isRecursive, isNamespace } = child as KernelElement & { isRecursive?: boolean; isNamespace?: boolean };
        const hidden = new Set(child.hidden);
        for (const end of child.ends) {
            const target = byId.get(end.targetId ?? '');
            if (!target) continue;
            if (!isNamespace && !hidden.has(target.id)) found.set(target.id, target);
            if (isNamespace || isRecursive) addChildren(target, !!isRecursive, hidden);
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
        // The diagrams of an element are not among its features.
        if (meta === 'ViewUsage' && !isPackage(element)) continue;
        if (child.role === 'subject') add('subject', child.id, featureLine(child, byId));
        else if (child.role === 'actor') add('actors', child.id, featureLine(child, byId));
        else if (child.role === 'stakeholder') add('stakeholders', child.id, featureLine(child, byId));
        else if (child.role === 'assume') add('assume constraints', child.id, child.expression ?? displayName(child, byId));
        else if (child.role === 'require') add('require constraints', child.id, child.expression ?? displayName(child, byId));
        else if (child.role === 'verify') add('verified requirements', child.id, displayName(child, byId));
        else if (child.role === 'frame') add('framed concerns', child.id, displayName(child, byId));
        else if (child.role === 'entry' || child.role === 'do' || child.role === 'exit') {
            // `entry;` says nothing but its role.
            const bare = !child.name && !child.types.length && !child.references.length && !child.body && !child.childIds.length;
            add('actions', child.id, bare ? child.role : `${child.role} ${displayName(child, byId)}`);
        }
        else if (child.role === 'objective') {
            // An objective without a name says what it verifies.
            const verified = childrenOf(child, byId).filter(item => item.role === 'verify').map(item => displayName(item, byId).replace(/^verify /, ''));
            add('objective', child.id, child.doc ?? (child.declaredName || !verified.length ? displayName(child, byId) : `verify ${verified.join(', ')}`));
        }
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
        keyword: `${prefix ? `${prefix} ` : ''}«${elementKeyword(element)}»`,
        title: shape === 'note' ? element.body ?? element.doc ?? '' : displayName(element, byId),
        suffix: shape === 'note' ? '' : typingSuffix(element).replace('StandardViewDefinitions::', ''),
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

/** `perform drive;` says that the owner performs an action declared elsewhere: a line, as long as the action is drawn. */
const REFERRED: Record<string, EdgeKind | undefined> = { PerformActionUsage: 'perform', ExhibitStateUsage: 'exhibit', IncludeUseCaseUsage: 'include' };

/** Relationships of the whole model, as pairs of element ids. */
export function relationshipsOf(elements: KernelElement[], byId: Index): (DiagramEdge & { element: KernelElement })[] {
    const out: (DiagramEdge & { element: KernelElement })[] = [];
    const push = (element: KernelElement, kind: EdgeKind, source?: string | null, target?: string | null, label?: string, tag: string = kind) => {
        if (source && target && source !== target) out.push({ id: `${element.id}:${tag}:${target}`, element, source, target, kind, label, elementId: element.id, refId: target });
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
        const behaviour = REFERRED[element['@type']];
        if (behaviour) {
            push(element, behaviour, element.declaredName ? element.id : owner?.id, element.references[0]?.targetId);
            continue;
        }
        if (entry.edge) {
            const [source, target] = endPair(element);
            const item = endOf(element, 'item');
            const text = [element.name, item?.name].filter(Boolean).join(' ');
            push(element, entry.edge, source?.targetId, target?.targetId, text || undefined);
        }
    }
    // A relationship written twice (`:> B, B`) is drawn once: ids are the keys of the lines.
    return [...new Map(out.map(relation => [relation.id, relation])).values()];
}

const DRAWN_AS_NODE = new Set<NodeShape>(['definition', 'usage', 'package', 'note', 'bar', 'diamond', 'terminate', 'send', 'accept', 'port']);

const endsOfConnector = (element: KernelElement) => element.ends.filter(end => end.role === 'source' || end.role === 'target' || end.role === 'end');

const symbol = (id: string, element: KernelElement | null, shape: NodeShape, title: string, parentId?: string): DiagramNode =>
    ({ id, element, shape, keyword: '', title, suffix: '', compartments: [], ports: [], parentId });

const STRUCTURAL = /^(Part|Item|Occurrence|Reference)Usage$/;
export const isStructural = (element: KernelElement) => STRUCTURAL.test(element['@type']) && !element.role;

/** `listed` and the parts, items and references inside them, at every level. */
export function withOwnedUsages(listed: KernelElement[], byId: Index): KernelElement[] {
    const found = new Map(listed.map(element => [element.id, element]));
    const add = (owner: KernelElement) => childrenOf(owner, byId).filter(isStructural).forEach(child => {
        found.set(child.id, child);
        add(child);
    });
    listed.filter(element => !isPackage(element)).forEach(add);
    return [...found.values()];
}

/** What a view needs for an element and its relationships: its owner, its definitions and what it owns. */
export function relatedTo(element: KernelElement, byId: Index): KernelElement[] {
    const found = new Map<string, KernelElement>();
    const add = (item: KernelElement | undefined) => { if (item && !item.isLibrary && !isPackage(item)) found.set(item.id, item); };
    const pointed = (item: KernelElement) => [...item.types, ...item.specializes, ...item.redefines].forEach(ref => add(byId.get(ref.targetId ?? '')));
    add(byId.get(element.ownerId ?? ''));
    add(element);
    pointed(element);
    for (const child of childrenOf(element, byId).filter(isStructural)) {
        add(child);
        pointed(child);
    }
    return [...found.values()];
}

/** General view: definitions, usages and the relationships between what is shown. */
export function generalProjection(shown: KernelElement[], elements: KernelElement[], byId: Index): Projection {
    const asked = new Set(shown.map(element => element.id));
    const nodes = shown.filter(element => {
        const entry = notationFor(element['@type']);
        if (REFERRED[element['@type']] && !element.declaredName && asked.has(element.references[0]?.targetId ?? '')) return false;
        return !element.isLibrary && DRAWN_AS_NODE.has(entry.shape) && !element.role && (!!element.declaredName || (!!element.name && entry.shape !== 'usage') || entry.shape === 'note'
            || (!!element.name && !entry.edge));
    });
    const ids = new Set(nodes.map(node => node.id));
    /** An end that is not on the view is shown on its nearest owner that is. */
    const visible = (id: string | null | undefined): string | null => {
        for (let element = byId.get(id ?? ''); element; element = byId.get(element.ownerId ?? '')) if (ids.has(element.id)) return element.id;
        return null;
    };
    const edges: DiagramEdge[] = [];
    const dots: DiagramNode[] = [];
    for (const relation of relationshipsOf(elements, byId)) {
        if (endsOfConnector(relation.element).length > 2) continue;
        const source = visible(relation.source);
        const target = visible(relation.target);
        const exact = relation.kind === 'subclassification' || relation.kind === 'subsetting' || relation.kind === 'redefinition';
        if (exact && (source !== relation.source || target !== relation.target)) continue;
        if (source && target && source !== target) edges.push({ id: relation.id, source, target, kind: relation.kind, label: relation.label, elementId: relation.elementId, refId: relation.refId });
    }
    // Connections with more than two ends meet in a dot.
    for (const element of elements) {
        const kind = notationFor(element['@type']).edge;
        const ends = endsOfConnector(element);
        if (element.isLibrary || !kind || ends.length <= 2) continue;
        const targets = [...new Set(ends.map(end => visible(end.targetId)).filter((id): id is string => !!id && id !== element.id))];
        if (targets.length < 2) continue;
        dots.push(symbol(element.id, element, 'dot', element.declaredName ?? ''));
        targets.forEach(target => edges.push({ id: `${element.id}:${target}`, source: element.id, target, kind, elementId: element.id }));
    }
    for (const element of elements) {
        if (element.isLibrary || isDefinition(element) || element.role || notationFor(element['@type']).edge) continue;
        const type = element.types.map(ref => ref.targetId).find((id): id is string => !!id && ids.has(id));
        const owner = byId.get(element.ownerId ?? '');
        const owned = owner && ids.has(owner.id) && !isPackage(owner);
        const kind = element.isComposite && !element.isReference ? 'composite' : 'noncomposite';
        if (ids.has(element.id)) {
            // A usage drawn as a symbol of its own hangs on its owner and points at each definition it has.
            if (owned) edges.push({ id: `${element.id}:membership`, source: owner.id, target: element.id, kind, elementId: element.id });
            for (const ref of element.types) {
                if (ref.targetId && ids.has(ref.targetId)) edges.push({ id: `${element.id}:typing${ref.targetId === type ? '' : `:${ref.targetId}`}`, source: element.id, target: ref.targetId, kind: 'typing', elementId: element.id, refId: ref.targetId });
            }
        } else if (type && owned && owner.id !== type && STRUCTURAL.test(element['@type'])) {
            edges.push({
                id: `${element.id}:membership`, source: owner.id, target: type, kind, elementId: element.id,
                label: `${displayName(element, byId)}${element.multiplicity ? ` [${element.multiplicity}]` : ''}`,
            });
        }
    }
    const boxes = nodes.map(element => nodeFor(element, byId, { ports: false }));
    // What is drawn as a symbol of its own is not listed in its owner as well.
    for (const box of boxes) {
        box.compartments = box.compartments
            .map(compartment => ({ ...compartment, lines: compartment.lines.filter(line => !ids.has(line.id)) }))
            .filter(compartment => compartment.lines.length);
    }
    // Actors of use cases are stick figures joined to the use case.
    const actors: DiagramNode[] = [];
    for (const box of boxes) {
        if (!/^UseCase/.test(box.element!['@type'])) continue;
        for (const actor of childrenOf(box.element!, byId).filter(child => child.role === 'actor')) {
            const id = `${box.id}/${actor.id}`;
            actors.push(symbol(id, actor, 'actor', displayName(actor, byId)));
            edges.push({ id: `${id}:actor`, source: id, target: box.id, kind: 'connection', elementId: actor.id });
        }
        box.compartments = box.compartments.filter(compartment => compartment.title !== 'actors');
    }
    return { nodes: [...boxes, ...dots, ...actors], edges };
}

/** The kernel leaves an end's name empty when it points at an unnamed element (such as `entry`). */
const segments = (name: string | null | undefined) => (name ?? '').split(/\.|::/).map(part => unquote(part.trim()));

/** Features a usage has: its own and those of its definition. */
function featuresOf(element: KernelElement, byId: Index): KernelElement[] {
    const definition = element.types.map(ref => byId.get(ref.targetId ?? '')).find(Boolean);
    return [...childrenOf(element, byId), ...(definition ? childrenOf(definition, byId) : [])];
}

/**
 * Interconnection view of one context: the context is the boundary (its ports sit on it), its parts are drawn
 * inside with their own parts nested in them, joined by connections, bindings and flows.
 */
export function interconnectionProjection(context: KernelElement, byId: Index): Projection {
    const frame: DiagramNode = {
        ...nodeFor(context, byId, { compartments: false, ports: false }),
        shape: 'frame',
        ports: portsOf(context, byId),
    };
    const nodes: DiagramNode[] = [frame];
    const dots: DiagramNode[] = [];
    const edges: DiagramEdge[] = [];
    /** Children by containing symbol, for name lookup. */
    const inside = new Map<string, DiagramNode[]>();
    const locate = (scope: DiagramNode, end: ElementEnd): { node: string; handle?: string } | null => {
        const path = segments(end.name);
        let at = scope;
        let index = 0;
        for (let next = inside.get(at.id)?.find(node => node.title === path[index]); next; next = inside.get(at.id)?.find(node => node.title === path[index])) {
            at = next;
            index++;
        }
        const port = at.ports.find(item => item.name === path[index]);
        if (at === scope) return port ? { node: at.id, handle: port.id } : null;
        return { node: at.id, handle: port?.id };
    };
    const fill = (scope: DiagramNode, features: KernelElement[], seen: Set<string>, depth: number) => {
        const own: DiagramNode[] = [];
        inside.set(scope.id, own);
        for (const part of features.filter(child => STRUCTURAL.test(child['@type']) && !child.role)) {
            // The same definition may be used twice, so nested symbols are identified by their path.
            const id = depth === 0 ? part.id : `${scope.id}/${part.id}`;
            const node = { ...nodeFor(part, byId), id, parentId: scope.id };
            own.push(node);
            nodes.push(node);
            const definition = part.types.map(ref => ref.targetId).find(Boolean) ?? part.id;
            if (depth < 3 && !seen.has(definition)) {
                fill(node, featuresOf(part, byId), new Set([...seen, definition]), depth + 1);
                if (inside.get(id)!.length) node.compartments = node.compartments.filter(compartment => !/^(part|item|connection|binding|flow)s?$/.test(compartment.title));
            }
        }
        for (const connector of features) {
            const kind = notationFor(connector['@type']).edge;
            if (!kind || !['connection', 'binding', 'flow'].includes(kind)) continue;
            const ends = endsOfConnector(connector);
            const id = depth === 0 ? connector.id : `${scope.id}/${connector.id}`;
            const item = endOf(connector, 'item')?.name;
            if (ends.length > 2) {
                const points = ends.map(end => locate(scope, end)).filter((point): point is { node: string; handle?: string } => !!point);
                if (points.length < 2) continue;
                dots.push(symbol(id, connector, 'dot', connector.declaredName ?? '', scope.id));
                points.forEach((point, index) => edges.push({ id: `${id}:${index}`, source: id, target: point.node, targetHandle: point.handle, kind, elementId: connector.id }));
                continue;
            }
            const [first, second] = endPair(connector);
            const source = first && locate(scope, first);
            const target = second && locate(scope, second);
            if (!source || !target) continue;
            const flowing = item ?? (kind === 'flow' && first ? segments(first.name)[2] : undefined);
            edges.push({
                id, source: source.node, target: target.node, kind, sourceHandle: source.handle, targetHandle: target.handle, elementId: connector.id,
                label: [connector.declaredName, flowing].filter(Boolean).join(' ') || undefined,
            });
        }
    };
    fill(frame, featuresOf(context, byId), new Set(), 0);
    return { nodes: [...nodes, ...dots], edges };
}

const pseudo = (context: KernelElement, shape: 'start' | 'done' | 'terminate', title: string): DiagramNode =>
    ({ id: `${context.id}:${title}`, element: null, shape, keyword: '', title, suffix: '', compartments: [], ports: [] });

type ParallelTest = (element: KernelElement) => boolean;

/**
 * Nodes of a behaviour, with nested actions or states drawn inside their owner, and `start` / `done` pseudo nodes
 * where successions name them.
 */
function behaviourGraph(context: KernelElement, byId: Index, isStep: (child: KernelElement) => boolean, isParallel: ParallelTest): Projection {
    const nodes: DiagramNode[] = [];
    const edges: DiagramEdge[] = [];
    const fill = (owner: KernelElement, parentId: string | undefined, depth: number) => {
        const children = childrenOf(owner, byId);
        const own = children.filter(isStep).map(element => ({
            ...nodeFor(element, byId, { ports: false }), parentId, region: !!parentId && isParallel(owner),
        }));
        nodes.push(...own);
        for (const node of own) {
            if (depth < 3 && childrenOf(node.element!, byId).some(isStep)) {
                node.compartments = [];
                fill(node.element!, node.id, depth + 1);
            }
        }
        const resolve = (end: ElementEnd | undefined): string | null => {
            if (!end) return null;
            if (end.targetId && own.some(node => node.id === end.targetId)) return end.targetId;
            const target = byId.get(end.targetId ?? '');
            const name = target?.role === 'entry' ? 'entry' : segments(end.name).pop()!;
            // `film.picture` names a feature of the step `film`: the line ends at the last step on its path.
            const path = name === 'entry' ? [name] : segments(end.name);
            for (let at = path.length - 1; at >= 0; at--) {
                const step = own.find(node => node.element?.name === path[at]);
                if (step) return step.id;
            }
            if (name === 'start' || name === 'entry' || name === 'done' || name === 'terminate') {
                const shape = name === 'done' ? 'done' : name === 'terminate' ? 'terminate' : 'start';
                const id = `${owner.id}:${shape}`;
                if (!nodes.some(item => item.id === id)) nodes.push(symbol(id, null, shape, shape, parentId));
                return id;
            }
            return null;
        };
        for (const relation of children.filter(child => ['succession', 'flow', 'transition', 'binding'].includes(notationFor(child['@type']).edge ?? ''))) {
            const [first, second] = endPair(relation);
            const source = resolve(first);
            const target = resolve(second);
            if (!source || !target) continue;
            const text = (end?: ElementEnd) => end ? end.text ?? end.name ?? '' : '';
            const trigger = text(endOf(relation, 'trigger'));
            const guard = text(endOf(relation, 'guard')) || (endOf(relation, 'guard') ? relation.expression ?? '' : '');
            const effect = text(endOf(relation, 'effect'));
            const kind = notationFor(relation['@type']).edge ?? 'succession';
            // A flow says its name and what flows: the declared item, else the feature it starts from.
            const parts = kind === 'flow'
                ? [relation.declaredName, endOf(relation, 'item')?.name || (first && segments(first.name).slice(1).join('.'))]
                : [trigger, guard && `[${guard}]`, effect && `/ ${effect}`];
            edges.push({ id: relation.id, source, target, kind, label: parts.filter(Boolean).join(' ') || undefined, elementId: relation.id });
        }
    };
    fill(context, undefined, 0);
    return { nodes, edges };
}

/** Which part performs each action: `perform` usages of parts and allocations of actions to parts. */
function performers(steps: Set<string>, elements: KernelElement[], byId: Index): Map<string, KernelElement> {
    const out = new Map<string, KernelElement>();
    const part = (element: KernelElement | undefined) => element && /^(Part|Item|Occurrence)(Usage|Definition)$/.test(element['@type']) ? element : null;
    for (const element of elements) {
        if (element.isLibrary) continue;
        if (element['@type'] === 'PerformActionUsage') {
            const action = element.references[0]?.targetId;
            const by = part(byId.get(element.ownerId ?? ''));
            if (action && steps.has(action) && by) out.set(action, by);
        } else if (element['@type'] === 'AllocationUsage') {
            const [source, target] = endPair(element);
            const by = part(byId.get(target?.targetId ?? ''));
            if (source?.targetId && steps.has(source.targetId) && by) out.set(source.targetId, by);
        }
    }
    return out;
}

const isAction = (child: KernelElement) => /Action(Usage|Definition)$|Node$/.test(child['@type']) && child['@type'] !== 'PerformActionUsage';

export function actionFlowProjection(context: KernelElement, byId: Index, elements: KernelElement[] = []): Projection {
    const isStep = (child: KernelElement) => isAction(child) || (child['@type'] === 'PerformActionUsage' && !!child.declaredName);
    const graph = behaviourGraph(context, byId, isStep, () => false);
    const by = performers(new Set(graph.nodes.filter(node => !node.parentId && node.element).map(node => node.id)), elements, byId);
    if (!by.size) return graph;
    const lanes = [...new Set(by.values())].map(part => ({
        ...symbol(`lane:${part.id}`, part, 'lane', `${displayName(part, byId)} ${typingSuffix(part)}`.trim()),
        keyword: keywordLabel(part['@type']),
    }));
    for (const node of graph.nodes) {
        const part = by.get(node.id);
        if (part) node.parentId = `lane:${part.id}`;
    }
    return { nodes: [...lanes, ...graph.nodes], edges: graph.edges };
}

export function stateProjection(context: KernelElement, byId: Index, isParallel: ParallelTest = () => false): Projection {
    const isStep = (child: KernelElement) => /^(State|ExhibitState)Usage$/.test(child['@type']) && !child.role;
    const graph = behaviourGraph(context, byId, isStep, isParallel);
    if (!isParallel(context)) return graph;
    return { ...graph, nodes: graph.nodes.map(node => node.parentId ? node : { ...node, region: !!node.element }) };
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

/** What a view of this kind can be drawn for, and what has something to draw. */
const CONTEXTS: Partial<Record<ViewKind, { type: RegExp; content: (child: KernelElement) => boolean }>> = {
    StateTransitionView: { type: /^(State(Definition|Usage)|ExhibitStateUsage)$/, content: child => /^(State|ExhibitState)Usage$/.test(child['@type']) },
    ActionFlowView: { type: /^(Action(Definition|Usage)|PerformActionUsage)$/, content: child => /Action|Node$/.test(child['@type']) },
    SequenceView: { type: /^(Occurrence|Part|Item)(Definition|Usage)$/, content: child => STRUCTURAL.test(child['@type']) && !child.role },
    InterconnectionView: { type: /^(Occurrence|Part|Item)(Definition|Usage)$/, content: child => STRUCTURAL.test(child['@type']) && !child.role },
};

/**
 * The element a view is drawn for: the first with content; else, though it is still empty, the one that owns the
 * view, or the only suitable one that is exposed.
 */
export function contextFor(kind: ViewKind, candidates: KernelElement[], byId: Index, view?: KernelElement): KernelElement | null {
    const rule = CONTEXTS[kind];
    if (!rule) return null;
    const own = candidates.filter(element => !element.isLibrary);
    const suited = own.filter(element => rule.type.test(element['@type']));
    const owner = suited.find(element => element.id === view?.ownerId);
    if (owner) return owner;
    // Structure views also draw what is not a part: anything that has parts.
    const structural = kind === 'SequenceView' || kind === 'InterconnectionView';
    const filled = (structural ? own.filter(element => !isPackage(element)) : suited).find(element => childrenOf(element, byId).some(rule.content));
    return filled ?? (suited.length === 1 ? suited[0] : null);
}
