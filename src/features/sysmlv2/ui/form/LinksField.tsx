/** What a requirement leads to, or where a definition is used: each opens its target, and one more can be added. */
import React, { useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { FormLink } from '../../client/types';
import { LoopDialog, type LoopStep } from '../loop/LoopDialog';
import type { FieldProps } from './fields';

const ADD: Record<string, { step: LoopStep['step']; label: string }> = {
    satisfiedBy: { step: 'satisfy', label: 'Satisfied by…' },
    verifiedBy: { step: 'verify', label: 'Verify with…' },
    usages: { step: 'usage', label: 'New…' },
};

export function LinksField({ field, form, store, disabled }: FieldProps) {
    const links = field.value as FormLink[];
    const element = useSyncExternalStore(store.subscribe, () => store.getState().byId.get(form.id ?? ''));
    const [asking, setAsking] = useState<LoopStep | null>(null);
    const add = ADD[field.name];
    return (
        <div data-help-topic="sysml-v2" className="v2-field" data-testid={`v2-links-${field.name}`}>
            <span>{field.label}</span>
            <ul className="v2-members">
                {links.map(link => (
                    <li key={link.id} data-help-topic="sysml-v2">
                        <button type="button" className="v2-link" data-testid={`v2-link-${link.id}`} data-help-topic="sysml-v2" onClick={() => store.select(link.targetId)}>{link.label}</button>
                    </li>
                ))}
            </ul>
            {add && element && (
                <button type="button" className="ui-control v2-button v2-add" data-testid={`v2-links-${field.name}-add`} data-help-topic="sysml-v2"
                    disabled={disabled || !element.name} onClick={() => setAsking({ step: add.step, element })}>{add.label}</button>
            )}
            {asking && createPortal(<LoopDialog store={store} {...asking} onClose={() => setAsking(null)} />, document.body)}
        </div>
    );
}
