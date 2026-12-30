/** Chooses the new owner of an element. */
import React, { useState } from 'react';
import type { KernelElement } from '../client/types';
import type { ModelStore } from './store';
import { canOwn, childrenOf, displayName, isReadOnly, referenceName } from './model';
import { EditDialog } from './DefinitionDialog';

/** The owners this element could have instead of its present one; `''` is the top level. */
export function newOwners(store: ModelStore, element: KernelElement): { id: string; label: string }[] {
    const { elements, byId, kinds } = store.getState();
    const own = kinds.filter(kind => kind.metaclass === element['@type']);
    const holds = (owner: KernelElement | null) => !own.length || own.some(kind => canOwn(kind, owner, kinds));
    const inside = new Set<string>();
    const walk = (item: KernelElement) => { inside.add(item.id); childrenOf(item, byId).forEach(walk); };
    walk(element);
    return [
        ...(element.ownerId && holds(null) ? [{ id: '', label: 'Top level' }] : []),
        ...elements.filter(owner => !isReadOnly(owner) && !inside.has(owner.id) && owner.id !== element.ownerId && holds(owner))
            .map(owner => ({ id: owner.id, label: referenceName(owner, byId) || displayName(owner, byId) })),
    ];
}

export function MoveDialog({ store, element, onClose, onMoved }: { 'data-help-topic'?: string; store: ModelStore; element: KernelElement; onClose: () => void; onMoved: (id: string) => void }) {
    const owners = newOwners(store, element);
    const [owner, setOwner] = useState(owners[0]?.id);
    return (
        <EditDialog data-help-topic="sysml-v2" store={store} title={`Move ${displayName(element, store.getState().byId)}`} confirm="Move" testId="v2-move-confirm" disabled={owner === undefined} onClose={onClose}
            op={() => ({ type: 'move', id: element.id, ownerId: owner || null })} onDone={result => onMoved(result.idMap?.[element.id] ?? element.id)}>
            {!owners.length ? <p className="v2-empty">Nothing else in the model can own this.</p> : (
                <label className="v2-field"><span>New owner</span>
                    <select data-help-topic="sysml-v2" autoFocus data-testid="v2-move-owner" value={owner} onChange={event => setOwner(event.target.value)}>
                        {owners.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                    </select>
                </label>
            )}
        </EditDialog>
    );
}
