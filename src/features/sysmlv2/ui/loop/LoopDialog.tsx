/** The next step of the requirement loop from one element, asked for from its menu or from its properties. */
import React from 'react';
import type { KernelElement } from '../../client/types';
import type { ModelStore } from '../store';
import { referenceName } from '../model';
import { CreateDialog } from '../CreateDialog';
import { nameFrom, packageOf } from './loopModel';
import { SatisfyDialog } from './SatisfyDialog';
import { VerifyDialog } from './VerifyDialog';

export interface LoopStep { step: 'satisfy' | 'verify' | 'usage'; element: KernelElement }

export function LoopDialog({ store, step, element, onClose, onCreated }: LoopStep & { store: ModelStore; onClose: () => void; onCreated?: (id: string) => void }) {
    if (step === 'satisfy') return <SatisfyDialog store={store} requirement={element} onClose={onClose} />;
    if (step === 'verify') return <VerifyDialog store={store} requirement={element} onClose={onClose} />;
    const { byId, elements, kinds } = store.getState();
    const kind = kinds.find(item => item.kind === (element['@type'] === 'RequirementDefinition' ? 'requirement' : 'verification'));
    const owner = packageOf(element, byId);
    if (!kind || !element.name) return null;
    return <CreateDialog kind={kind} ownerId={owner?.id ?? null} preset={{ typedBy: nameFrom(element, owner, elements) || referenceName(element, byId) }}
        store={store} onClose={onClose} onCreated={onCreated} />;
}
