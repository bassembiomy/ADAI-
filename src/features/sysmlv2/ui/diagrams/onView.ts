/** Makes elements appear on the open view by exposing them, the way a view states its content in the model. */
import type { KernelElement } from '../../client/types';
import type { ModelStore } from '../store';
import { childrenOf, isDefinition, isPackage, referenceName } from '../model';
import { contextFor, exposedElements, isStructural, viewKindOf } from './projection';

/** Where new elements go on an open view: the behaviour it shows, or the owner of a general view. */
export function viewHome(view: KernelElement, byId: Map<string, KernelElement>): KernelElement | null {
    const kind = viewKindOf(view);
    if (kind !== 'GeneralView') return contextFor(kind, exposedElements(view, byId), byId, view);
    const owner = byId.get(view.ownerId ?? '');
    // `Views` is where diagrams of the whole model are kept, not what they are of.
    return owner && !(isPackage(owner) && owner.name === 'Views') ? owner : null;
}

/** Exposes what the open view does not show yet, in one step. */
export async function exposeOnView(store: ModelStore, ids: string[]): Promise<void> {
    const now = store.getState();
    const view = now.viewId ? now.byId.get(now.viewId) : undefined;
    if (!view) return;
    const exposed = new Set(exposedElements(view, now.byId).map(item => item.id));
    const missing = [...new Set(ids)].filter(id => !exposed.has(id) && id !== view.id).map(id => now.byId.get(id)).filter((item): item is KernelElement => !!item);
    if (!missing.length) return;
    await store.editAll(missing.flatMap(element => [
        () => ({ type: 'create' as const, ownerId: view.id, kind: 'membership-expose', target: referenceName(element, now.byId) }),
        // A package is shown with everything in it.
        ...(isPackage(element) ? [(made: string | null) => ({ type: 'set' as const, id: made!, field: 'recursive', value: true })] : []),
    ]));
}

/** What a new element needs on the open general view: itself, and for a part or an item its owner and definitions. */
export async function showCreated(store: ModelStore, id: string): Promise<void> {
    const now = store.getState();
    const element = now.byId.get(id);
    const view = now.viewId ? now.byId.get(now.viewId) : undefined;
    if (!element || !view || now.tab !== 'diagram' || viewKindOf(view) !== 'GeneralView') return;
    const owner = now.byId.get(element.ownerId ?? '');
    if (isStructural(element)) {
        const types = element.types.map(ref => now.byId.get(ref.targetId ?? '')).filter((type): type is KernelElement => !!type && !type.isLibrary);
        return exposeOnView(store, [...(owner && !isPackage(owner) ? [owner.id] : []), id, ...types.map(type => type.id)]);
    }
    // Any other feature of an exposed element already shows in its compartments.
    const exposed = new Set(exposedElements(view, now.byId).map(item => item.id));
    if (owner && !isPackage(owner) && !isDefinition(element) && exposed.has(owner.id) && childrenOf(owner, now.byId).includes(element)) return;
    await exposeOnView(store, [id]);
}
