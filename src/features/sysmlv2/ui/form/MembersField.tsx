/** What an element owns, by group: open one, change its short value in place, add another, take it away. */
import React, { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { FormMember, KindInfo } from '../../client/types';
import { CreateDialog } from '../CreateDialog';
import { TypePicker } from '../TypePicker';
import { ExpressionInput } from './ExpressionInput';
import { readRefs } from './ReferenceField';
import { writtenPlace } from './standInPlace';
import type { Ref } from '../../client/types';
import { TextBox } from './TextBox';
import { applyEdit, nameWanted, useCommit, type FieldProps } from './fields';

function Refusal({ error }: { error: ReturnType<typeof useCommit>['error'] }) {
    return error && <p role="alert" className="v2-refusal">{[error.message, error.reason, error.fix].filter(Boolean).join(' ')}</p>;
}

function Member({ member, store, disabled }: { member: FormMember; store: FieldProps['store']; disabled: boolean }) {
    const quick = member.quick;
    const { error, send } = useCommit(value => applyEdit(store, { type: 'set', id: member.id, field: quick!.field, value }));
    const removal = useCommit(() => applyEdit(store, { type: 'delete', id: member.id }));
    const label = member.label || '(unnamed)';
    const { elements, byId, files } = useSyncExternalStore(store.subscribe, store.getState);
    const element = byId.get(member.id);
    const owner = byId.get(element?.ownerId ?? '') ?? null;
    const value = typeof quick?.value === 'string' ? quick.value : null;
    const place = useMemo(() => (value === null ? undefined : writtenPlace(element, value, files)), [element, value, elements, files]);
    const refs = quick?.kind === 'references' && Array.isArray(quick.value) ? quick.value as Ref[] : null;
    return (
        <li data-help-topic="sysml-v2">
            <div className="v2-member">
                <button type="button" className="v2-link" data-testid={`v2-member-${member.id}`} data-help-topic="sysml-v2" onClick={() => store.select(member.id)}>{label}</button>
                <button type="button" className="v2-link v2-member-remove" aria-label={`Remove ${label}`} title={`Remove ${label}`} data-help-topic="sysml-v2" disabled={disabled}
                    onClick={() => { void removal.send(member.id); }}><X size={12} aria-hidden="true" /></button>
            </div>
            {quick && value !== null && (quick.kind === 'expression'
                ? <ExpressionInput data-help-topic="sysml-v2" compact store={store} target={{ id: member.id }} field={quick.field} testId={`v2-quick-${member.id}`} label={`${quick.field} of ${label}`}
                    value={value} place={place} disabled={disabled} onCommit={send} />
                : <TextBox testId={`v2-quick-${member.id}`} label={`${quick.field} of ${label}`} value={value} disabled={disabled} onCommit={send} />)}
            {refs && (
                <TypePicker data-help-topic="sysml-v2" label={`Defines ${label}`} testId={`v2-quick-${member.id}`} store={store} scope={owner} from={element} metaclass={element?.['@type']}
                    value={refs.map(ref => `${ref.conjugated ? '~' : ''}${ref.name}`).join(', ')} onCommit={text => { void send(readRefs(text)); }} />
            )}
            {quick && value === null && !refs && <output className="v2-raw">{JSON.stringify(quick.value)}</output>}
            <Refusal error={error ?? removal.error} />
        </li>
    );
}

export function MembersField({ field, form, store, disabled }: FieldProps) {
    const members = field.value as FormMember[];
    const kindList = useSyncExternalStore(store.subscribe, () => store.getState().kinds);
    const [creating, setCreating] = useState<KindInfo | null>(null);
    const asking = useRef(false);
    const adding = useCommit(kind => applyEdit(store, { type: 'create', ownerId: form.id, kind: kind as string }, result => {
        if (!result.createdId) return;
        nameWanted.id = result.createdId;
        store.select(result.createdId);
    }));
    /** A kind that has something to ask gets the creation dialog; the others are made at once. */
    const addKind = async (kind: string) => {
        if (!kind || asking.current) return;
        asking.current = true;
        const draft = await store.client.draftForm(store.getState().files, form.id, kind).catch(() => null);
        asking.current = false;
        const info = kindList.find(item => item.kind === kind);
        const asks = draft?.sections?.some(section => section.fields.some(item => item.required || item.ask));
        if (info && asks) setCreating(info);
        else await adding.send(kind);
    };
    const kinds = field.add ?? [];
    const title = (kind: string) => {
        const info = kindList.find(item => item.kind === kind);
        return info?.title ?? info?.label ?? kind;
    };
    const add = `v2-members-${field.name}-add`;
    return (
        <div data-help-topic="sysml-v2" className="v2-field">
            <span>{field.label}</span>
            <ul className="v2-members">{members.map(member => <Member key={member.id} member={member} store={store} disabled={disabled} />)}</ul>
            {form.id && kinds.length === 1 && (
                <button type="button" className="ui-control v2-button v2-add" data-testid={add} data-help-topic="sysml-v2" disabled={disabled}
                    onClick={() => { void addKind(kinds[0]); }}>Add {title(kinds[0]).toLowerCase()}</button>
            )}
            {form.id && kinds.length > 1 && (
                <select aria-label={`Add to ${field.label}`} data-testid={add} value="" disabled={disabled} onChange={event => { void addKind(event.target.value); }}>
                    <option value="">Add…</option>{kinds.map(kind => <option key={kind} value={kind}>{title(kind)}</option>)}
                </select>
            )}
            <Refusal error={adding.error} />
            {creating && createPortal(<CreateDialog data-help-topic="sysml-v2" kind={creating} ownerId={form.id} store={store} onClose={() => setCreating(null)} />, document.body)}
        </div>
    );
}
