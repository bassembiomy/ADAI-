/** Makes elements appear on the open view by exposing them, the way a view states its content in the model. */
import type { KernelElement } from '../../client/types';
import type { ModelStore } from '../store';
import { appendedBody, childrenOf, isDefinition, isPackage, referenceName } from '../model';
import { exposedElements, isStructural, viewKindOf } from './projection';

/** Exposes what the open view does not show yet, in one step. */
export async function exposeOnView(store: ModelStore, ids: string[]): Promise<void> {
    const now = store.getState();
    const view = now.viewId ? now.byId.get(now.viewId) : undefined;
    if (!view) return;
    const exposed = new Set(exposedElements(view, now.byId).map(item => item.id));
    const missing = [...new Set(ids)].filter(id => !exposed.has(id) && id !== view.id).map(id => now.byId.get(id)).filter((item): item is KernelElement => !!item);
    if (!missing.length) return;
    const lines = missing.map(element => `expose ${referenceName(element, now.byId)}${isPackage(element) ? '::**' : ''};`);
    await store.edit({ type: 'replaceBody', id: view.id, text: appendedBody(view, now.files, lines) });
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
