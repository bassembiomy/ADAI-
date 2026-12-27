/** What a view shows: its kind, the exposed elements, the element it is drawn for and the projection. Pure. */
import type { KernelElement, KernelFile } from '../../client/types';
import { isPackage, isReadOnly } from '../model';
import {
    actionFlowProjection, contextFor, exposedElements, generalProjection, interconnectionProjection, stateProjection, viewKindOf,
    withOwnedUsages, type Projection,
} from './projection';

export interface ViewModel { elements: KernelElement[]; byId: Map<string, KernelElement>; files: KernelFile[] }

/** `view` null is the overview of the model; `partSymbols` draws its parts as symbols. */
export function viewContent(view: KernelElement | null, { elements, byId, files }: ViewModel, partSymbols = true) {
    const kind = viewKindOf(view);
    const shown = view ? exposedElements(view, byId) : elements.filter(element => !isReadOnly(element));
    const needsContext = kind === 'InterconnectionView' || kind === 'ActionFlowView' || kind === 'StateTransitionView' || kind === 'SequenceView';
    const context = needsContext ? contextFor(kind, shown, byId, view ?? undefined) : null;
    // `parallel` is written between the name and the body.
    const isParallel = (element: KernelElement) => !!element.bodyRange && /\bparallel\s*\{?\s*$/.test(
        files.find(file => file.path === element.file)?.text.slice(element.range.start, element.bodyRange.start) ?? '');
    const project = (): Projection => {
        if (kind === 'InterconnectionView') return context ? interconnectionProjection(context, byId) : { nodes: [], edges: [] };
        if (kind === 'ActionFlowView') return context ? actionFlowProjection(context, byId, elements) : { nodes: [], edges: [] };
        if (kind === 'StateTransitionView') return context ? stateProjection(context, byId, isParallel) : { nodes: [], edges: [] };
        if (kind !== 'GeneralView') return { nodes: [], edges: [] };
        // The overview leaves features to their owners' compartments.
        // Views are diagrams of their own (listed in the selector), so the overview leaves them out.
        const listed = view ? shown : shown.filter(element => {
            if (element['@type'] === 'ViewUsage') return false;
            const owner = byId.get(element.ownerId ?? '');
            return !isPackage(element) && (!owner || isPackage(owner));
        });
        return generalProjection(!view && partSymbols ? withOwnedUsages(listed, byId) : listed, elements, byId);
    };
    return { kind, shown, needsContext, context, projection: project() };
}
