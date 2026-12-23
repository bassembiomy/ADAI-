/** A state def's content lives in the native ADIA state machine; the text keeps the link to it. */
import { v4 as uuid } from 'uuid';
import type { KernelElement } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';
import type { ModelStore } from './store';
import { isReadOnly } from './model';

export const NATIVE_METADATA = 'ADIA::NativeStateMachine';

export function stateDefinitionOf(element: KernelElement, byId: Map<string, KernelElement>): KernelElement | null {
    if (isReadOnly(element)) return null;
    if (element['@type'] === 'StateDefinition') return element;
    if (element['@type'] !== 'StateUsage' && element['@type'] !== 'ExhibitStateUsage') return null;
    const typed = element.types.map(ref => byId.get(ref.targetId ?? '')).find(type => type?.['@type'] === 'StateDefinition');
    if (typed) return typed;
    for (let owner = byId.get(element.ownerId ?? ''); owner; owner = byId.get(owner.ownerId ?? '')) {
        if (owner['@type'] === 'StateDefinition') return owner;
    }
    return null;
}

export const nativeId = (definition: KernelElement): string | null => {
    const link = definition.metadata.find(item => item.type === 'NativeStateMachine' || item.type === NATIVE_METADATA);
    const id = link?.values.id;
    return typeof id === 'string' && id ? id : null;
};

/** Opens the native editor, first writing the link into the model when the state def has none. */
export async function openNativeStateMachine(element: KernelElement, store: ModelStore, host: SysmlV2HostProps): Promise<void> {
    const definition = stateDefinitionOf(element, store.getState().byId);
    if (!definition) return;
    let id = nativeId(definition);
    if (!id) {
        id = uuid();
        const result = await store.edit({ type: 'setMetadata', id: definition.id, metadataType: NATIVE_METADATA, values: { id } });
        if (!result) return;
    }
    host.openStateMachine(id, definition.name ?? 'State machine');
}
