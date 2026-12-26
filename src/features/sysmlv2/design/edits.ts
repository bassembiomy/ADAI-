/**
 * Writes a design link into the model text, as one undoable step: the first edit enters the history, the others
 * continue it. Parts of the link that already read as wanted are left alone.
 */
import type { EditOp, EditResult, KernelElement } from '../client/types';
import type { ModelStore } from '../ui/store';
import { attributesOfPart, metadataOf, sourceOf, SOURCE_TYPE, VALUE_TYPE, type SourceLink } from './model';

/** `unit`: only for a number the tool reports without one. */
export interface MappedValue { attribute: string; name: string; direction: 'fromDesign' | 'toDesign'; unit?: string }

const nameOf = (element: KernelElement) => element.name ?? element.redefines[0]?.name.split('::').pop();

/** Gives up what belonged to an earlier link of the part, once no part uses its file any more. */
async function release(store: ModelStore, partId: string, before: SourceLink) {
    const shared = store.getState().elements.some(element => {
        const source = element.id !== partId && !element.isLibrary && sourceOf(element);
        return !!source && source.uri === before.uri && source.toolName === before.toolName;
    });
    await store.releaseDesign(partId, before, shared);
}

/** Removes the link as one undoable step and takes back what it was allowed on this machine. */
export async function removeLink(store: ModelStore, partId: string): Promise<boolean> {
    const element = store.getState().byId.get(partId);
    const before = element && sourceOf(element);
    if (!before || !await writeLink(store, partId, null, [])) return false;
    await release(store, partId, before);
    return true;
}

/** `link: null` removes the link. Returns false when the kernel refused; nothing is changed then. */
export async function writeLink(store: ModelStore, partId: string, link: SourceLink | null, values: MappedValue[]): Promise<boolean> {
    let id = partId;
    let steps = 0;
    const apply = async (op: EditOp): Promise<EditResult | null> => {
        const result = await store.edit(op, { history: steps === 0 });
        if (result) {
            steps++;
            id = result.idMap?.[id] ?? id;
        }
        return result;
    };
    const failed = () => {
        if (steps) store.undo();
        return false;
    };
    const part = () => store.getState().byId.get(id);
    const own = (name: string) => part()?.childIds.map(child => store.getState().byId.get(child))
        .find(child => child?.['@type'] === 'AttributeUsage' && nameOf(child) === name);
    if (!part()) return false;

    const before = sourceOf(part()!);
    if (link && JSON.stringify(before) !== JSON.stringify(link)) {
        const { configuration, ...rest } = link;
        if (!await apply({ type: 'setMetadata', id, metadataType: `ADIA::${SOURCE_TYPE}`, values: { ...rest, ...(configuration ? { configuration } : {}) } })) return failed();
    }
    const attributes = attributesOfPart(part()!, store.getState().byId).map(item => item.name);
    for (const attribute of attributes) {
        const wanted = link ? values.find(item => item.attribute === attribute) : undefined;
        let element = own(attribute);
        const present = element && metadataOf(element, VALUE_TYPE)?.values;
        if (wanted) {
            const direction = String(present?.direction ?? 'fromDesign').split('::').pop();
            if (present && present.name === wanted.name && direction === wanted.direction && String(present.unit ?? '') === (wanted.unit ?? '')) continue;
            if (!element) {
                const created = await apply({ type: 'create', ownerId: id, kind: 'attribute', redefines: attribute });
                const made = created?.elements.find(item => item.id === created.createdId);
                if (!made) return failed();
                element = made;
            }
            if (!await apply({
                type: 'setMetadata', id: element.id, metadataType: `ADIA::${VALUE_TYPE}`,
                values: {
                    name: wanted.name,
                    ...(wanted.direction === 'toDesign' ? { direction: { expr: 'ADIA::DesignDirection::toDesign' } } : {}),
                    ...(wanted.unit ? { unit: wanted.unit } : {}),
                },
            })) return failed();
        } else if (element && present) {
            const removed = await apply({ type: 'removeMetadata', id: element.id, metadataType: `ADIA::${VALUE_TYPE}` });
            if (!removed) return failed();
            // A redefinition that only carried the link goes with it.
            const rest = own(attribute);
            if (rest && !rest.declaredName && rest.redefines.length && !rest.value && !rest.doc && !rest.metadata.length
                && !await apply({ type: 'delete', id: rest.id })) return failed();
        }
    }
    if (!link && before && !await apply({ type: 'removeMetadata', id, metadataType: `ADIA::${SOURCE_TYPE}` })) return failed();
    // Linked to another file or tool now: the earlier one is given up like a removed link.
    if (link && before && (before.uri !== link.uri || before.toolName !== link.toolName)) await release(store, id, before);
    return true;
}
