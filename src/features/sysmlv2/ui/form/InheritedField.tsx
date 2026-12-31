/** What a usage gets from its definition: a value is given in place, a condition is only shown. */
import React, { useSyncExternalStore } from 'react';
import type { FormInherited } from '../../client/types';
import { ExpressionInput } from './ExpressionInput';
import { applyEdit, useCommit, type FieldProps } from './fields';

function Entry({ entry, form, store, disabled }: { entry: FormInherited } & Pick<FieldProps, 'form' | 'store' | 'disabled'>) {
    const { error, send } = useCommit(value => applyEdit(store, { type: 'set', id: form.id!, field: entry.field, value }));
    const name = useSyncExternalStore(store.subscribe, () => store.getState().byId.get(entry.id)?.name) ?? entry.label.split(' ')[0];
    const condition = !entry.editable && !entry.expects;
    return (
        <li data-help-topic="sysml-v2">
            {condition ? <code>{entry.label}</code> : (
                <ExpressionInput data-help-topic="sysml-v2" store={store} target={{ id: form.id! }} field={entry.field} label={entry.label} testId={`v2-inherited-${name}`}
                    value={entry.value} expects={entry.expects} disabled={disabled || !entry.editable} onCommit={send} />
            )}
            {condition && ' '}<small className="v2-muted">from {entry.from}</small>
            {error && <p role="alert" className="v2-refusal">{[error.message, error.reason, error.fix].filter(Boolean).join(' ')}</p>}
        </li>
    );
}

export function InheritedField({ field, form, store, disabled }: FieldProps) {
    return (
        <div data-help-topic="sysml-v2" className="v2-field">
            <span>{field.label}</span>
            <ul className="v2-members">
                {(field.value as FormInherited[]).map(entry => <Entry key={entry.id} entry={entry} form={form} store={store} disabled={disabled} />)}
            </ul>
        </div>
    );
}
