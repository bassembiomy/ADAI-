/** Which viewpoints a view answers, and what each viewpoint asks (docs/sysmlv2/REPORT.md). Pure. */
import type { KernelElement, Ref } from '../client/types';
import { childrenOf, displayName, isDefinition, isReadOnly } from '../ui/model';

type Index = Map<string, KernelElement>;

export interface Concern { name: string; text: string; stakeholders: Ref[] }
export interface Framing {
    /** The viewpoint definition when the usage has one, else the usage. */
    viewpoint: KernelElement;
    purpose: string;
    stakeholders: Ref[];
    concerns: Concern[];
}

const isViewpoint = (element: KernelElement | undefined): element is KernelElement => !!element && /^Viewpoint(Definition|Usage)$/.test(element['@type']);

/** The element and everything it is typed by, specializes or redefines, at any depth; library elements left out. */
export function lineage(element: KernelElement, byId: Index): KernelElement[] {
    const found = new Map<string, KernelElement>();
    const add = (item: KernelElement | undefined) => {
        if (!item || isReadOnly(item) || found.has(item.id)) return;
        found.set(item.id, item);
        [...item.types, ...item.specializes, ...item.redefines].forEach(ref => add(byId.get(ref.targetId ?? '')));
    };
    add(element);
    return [...found.values()];
}

const canonical = (viewpoint: KernelElement, byId: Index) =>
    viewpoint['@type'] === 'ViewpointDefinition' ? viewpoint : lineage(viewpoint, byId).find(item => item['@type'] === 'ViewpointDefinition') ?? viewpoint;

const unique = <T>(list: T[], key: (item: T) => string) => [...new Map(list.map(item => [key(item), item])).values()];

const stakeholdersOf = (owners: KernelElement[], byId: Index): Ref[] => unique(owners.flatMap(owner => childrenOf(owner, byId)
    .filter(child => child.role === 'stakeholder')
    .flatMap(child => child.types.length ? child.types : [{ name: displayName(child, byId), targetId: null }])), ref => ref.targetId ?? ref.name);

/** What a viewpoint states, with what its definition and its other usages state. */
function frame(viewpoint: KernelElement, elements: KernelElement[], byId: Index): Framing {
    const usages = elements.filter(element => element['@type'] === 'ViewpointUsage' && !isReadOnly(element) && canonical(element, byId) === viewpoint);
    const owners = unique([viewpoint, ...usages].flatMap(item => lineage(item, byId)), item => item.id);
    const concerns = owners.flatMap(owner => childrenOf(owner, byId).filter(child => child.role === 'frame')).map(child => {
        const referred = child.references[0] ?? (child.declaredName ? undefined : child.types[0]) ?? (child.ends[0] && { targetId: child.ends[0].targetId, name: child.ends[0].name });
        const target = byId.get(referred?.targetId ?? '');
        const chain = unique([...lineage(child, byId), ...(target ? lineage(target, byId) : [])], item => item.id);
        return {
            name: child.declaredName ?? target?.name ?? displayName(child, byId),
            text: chain.map(item => item.doc).find(Boolean) ?? '',
            stakeholders: stakeholdersOf(chain, byId),
        };
    });
    return {
        viewpoint,
        purpose: unique(owners.map(item => item.doc ?? '').filter(Boolean), text => text).join(' '),
        stakeholders: stakeholdersOf(owners, byId),
        concerns: unique(concerns, item => `${item.name}\n${item.text}`),
    };
}

/** The viewpoint elements a view states to satisfy, itself or through its definitions, or is stated to satisfy. */
export function satisfiedBy(view: KernelElement, elements: KernelElement[], byId: Index): KernelElement[] {
    const own = new Set(lineage(view, byId).map(item => item.id));
    return elements.flatMap(element => {
        if (element['@type'] !== 'SatisfyRequirementUsage' || isReadOnly(element)) return [];
        const by = element.ends.find(end => end.role === 'by');
        if (by ? !own.has(by.targetId ?? '') : !own.has(element.ownerId ?? '')) return [];
        const targets = [...element.ends.filter(end => end !== by), ...element.references, ...element.types, ...element.specializes];
        const viewpoint = targets.map(item => byId.get(item.targetId ?? '')).find(isViewpoint);
        return viewpoint && !isReadOnly(viewpoint) ? [viewpoint] : [];
    });
}

export function framingOf(view: KernelElement, elements: KernelElement[], byId: Index): Framing[] {
    const found = satisfiedBy(view, elements, byId).map(viewpoint => canonical(viewpoint, byId));
    return unique(found, item => item.id).map(viewpoint => frame(viewpoint, elements, byId));
}

/** Concerns of the model that no viewpoint frames, with their question. */
export function unframedConcerns(elements: KernelElement[], byId: Index) {
    const framed = new Set(elements.filter(item => item.role === 'frame' && !isReadOnly(item)).flatMap(item => {
        const referred = byId.get(item.references[0]?.targetId ?? item.ends[0]?.targetId ?? '');
        return [...lineage(item, byId), ...(referred ? lineage(referred, byId) : [])].map(found => found.id);
    }));
    return elements
        .filter(item => /^Concern(Definition|Usage)$/.test(item['@type']) && !item.role && !isReadOnly(item) && !!item.name && !framed.has(item.id))
        .map(item => ({ element: item, text: lineage(item, byId).map(found => found.doc).find(Boolean) ?? '' }));
}

/** Every viewpoint of the model with its views, and every view with its viewpoints. */
export function viewpointsOf(elements: KernelElement[], byId: Index) {
    const own = elements.filter(element => !isReadOnly(element));
    const views = own.filter(element => element['@type'] === 'ViewUsage');
    const framing = new Map(views.map(view => [view.id, framingOf(view, elements, byId)]));
    const viewpoints = unique(own.filter(isViewpoint).map(item => canonical(item, byId)), item => item.id).map(viewpoint => ({
        ...frame(viewpoint, elements, byId),
        views: views.filter(view => framing.get(view.id)!.some(item => item.viewpoint.id === viewpoint.id)),
    }));
    return { viewpoints, views, framing };
}

/** Those of the viewpoint and of the concerns it frames: who reads its views. */
export const interested = (framing: Framing) =>
    unique([framing, ...framing.concerns].flatMap(item => item.stakeholders), ref => ref.targetId ?? ref.name);

/** The "Generate … report" of an element's properties: what it is called and the views it opens with. */
export function reportFor(element: KernelElement, elements: KernelElement[], byId: Index): { title: string; viewIds: string[]; none: string } | null {
    if (element['@type'] === 'ViewUsage') return { title: 'Generate view report', viewIds: [element.id], none: '' };
    const { viewpoints } = viewpointsOf(elements, byId);
    const of = (list: typeof viewpoints) => [...new Set(list.flatMap(item => item.views.map(view => view.id)))];
    // A stakeholder is a feature of a viewpoint or concern; its definition stands for every such feature.
    const usage = element.role === 'stakeholder';
    const key = usage ? element.types[0]?.targetId ?? displayName(element, byId) : element.id;
    const reads = viewpoints.filter(item => interested(item).some(ref => (ref.targetId ?? ref.name) === key));
    const stakeholder = usage || isDefinition(element) && elements.some(item => item.role === 'stakeholder' && item.types.some(ref => ref.targetId === element.id));
    if (stakeholder) return { title: 'Generate stakeholder report', viewIds: of(reads), none: 'No view answers a viewpoint of this stakeholder.' };
    if (!isViewpoint(element)) return null;
    const own = canonical(element, byId).id;
    return { title: 'Generate viewpoint report', viewIds: of(viewpoints.filter(item => item.viewpoint.id === own)), none: 'No view satisfies this viewpoint.' };
}
