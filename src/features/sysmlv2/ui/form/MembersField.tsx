/** What an element owns, by group: open one, change its short value in place, add another, take it away. */
import React from 'react';
import { X } from 'lucide-react';
import type { FormMember } from '../../client/types';
import { TextBox } from './TextBox';
import { applyEdit, useCommit, type FieldProps } from './fields';

function Refusal({ error }: { error: ReturnType<typeof useCommit>['error'] }) {
    return error && <p role="alert" className="v2-refusal">{[error.message, error.reason, error.fix].filter(Boolean).join(' ')}</p>;
}

function Member({ member, store, disabled }: { member: FormMember; store: FieldProps['store']; disabled: boolean }) {
    const quick = member.quick;
    const { error, send } = useCommit(value => applyEdit(store, { type: 'set', id: member.id, field: quick!.field, value }));
    const removal = useCommit(() => applyEdit(store, { type: 'delete', id: member.id }));
    const label = member.label || '(unnamed)';
    return (
        <li data-help-topic="sysml-v2">
            <div className="v2-member">
                <button type="button" className="v2-link" data-testid={`v2-member-${member.id}`} data-help-topic="sysml-v2" onClick={() => store.select(member.id)}>{label}</button>
                <button type="button" className="v2-link v2-member-remove" aria-label={`Remove ${label}`} title={`Remove ${label}`} data-help-topic="sysml-v2" disabled={disabled}
                    onClick={() => { void removal.send(member.id); }}><X size={12} aria-hidden="true" /></button>
            </div>
            {quick && typeof quick.value === 'string' && (
                <TextBox testId={`v2-quick-${member.id}`} label={`${quick.field} of ${label}`} value={quick.value} disabled={disabled} onCommit={send} />
            )}
            {quick && typeof quick.value !== 'string' && <output className="v2-raw">{JSON.stringify(quick.value)}</output>}
            <Refusal error={error ?? removal.error} />
        </li>
    );
}

export function MembersField({ field, form, store, disabled }: FieldProps) {
    const members = field.value as FormMember[];
    const adding = useCommit(kind => applyEdit(store, { type: 'create', ownerId: form.id, kind: kind as string }));
    const kinds = field.add ?? [];
    const title = (kind: string) => {
        const info = store.getState().kinds.find(item => item.kind === kind);
        return info?.title ?? info?.label ?? kind;
    };
    const add = `v2-members-${field.name}-add`;
    return (
        <div data-help-topic="sysml-v2" className="v2-field">
            <span>{field.label}</span>
            <ul className="v2-members">{members.map(member => <Member key={member.id} member={member} store={store} disabled={disabled} />)}</ul>
            {form.id && kinds.length === 1 && (
                <button type="button" className="ui-control v2-button v2-add" data-testid={add} data-help-topic="sysml-v2" disabled={disabled}
                    onClick={() => { void adding.send(kinds[0]); }}>Add {title(kinds[0]).toLowerCase()}</button>
            )}
            {form.id && kinds.length > 1 && (
                <select aria-label={`Add to ${field.label}`} data-testid={add} value="" disabled={disabled} onChange={event => { void adding.send(event.target.value); }}>
                    <option value="">Add…</option>{kinds.map(kind => <option key={kind} value={kind}>{title(kind)}</option>)}
                </select>
            )}
            <Refusal error={adding.error} />
        </div>
    );
}
