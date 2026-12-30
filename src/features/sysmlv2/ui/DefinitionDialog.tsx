/** Names the definition a usage is turned into; and the frame of the small dialogs that send one edit. */
import React, { useRef, useState } from 'react';
import type { EditOp, EditResult, KernelElement } from '../client/types';
import type { ModelStore, Notice } from './store';
import { displayName } from './model';
import { Refusal, useNoticeSlot } from './Problems';

/** One edit: sent once, closed when done; a refusal stays in the dialog. */
export function EditDialog({ store, title, confirm, testId, disabled, op, onDone, onClose, children }: {
    store: ModelStore;
    title: string;
    confirm: string;
    testId: string;
    disabled?: boolean;
    op: () => EditOp;
    onDone: (result: EditResult) => void;
    onClose: () => void;
    children: React.ReactNode;
}) {
    const [refused, setRefused] = useState<Notice | null>(null);
    const [busy, setBusy] = useState(false);
    const sending = useRef(false);
    useNoticeSlot(store, 3);
    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        if (sending.current || disabled) return;
        sending.current = true;
        setBusy(true);
        setRefused(null);
        const result = await store.edit(op());
        sending.current = false;
        setBusy(false);
        if (!result) return setRefused(store.getState().notice ?? { text: 'The kernel refused this change.', diagnostics: [] });
        onDone(result);
        onClose();
    };
    return (
        <div data-help-topic="sysml-v2-diagrams" className="v2-modal" role="dialog" aria-modal="true" aria-label={title}
            onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') onClose(); }} onClick={event => event.stopPropagation()}>
            <form className="v2-modal-card ui-card" onSubmit={submit}>
                <strong>{title}</strong>
                {children}
                {refused && <div className="v2-error" role="alert"><Refusal notice={refused} /></div>}
                <div className="v2-actions">
                    <button type="button" className="ui-control v2-button" onClick={onClose}>Cancel</button>
                    <button type="submit" className="ui-control v2-button v2-primary" data-testid={testId} aria-disabled={busy} disabled={disabled}>{confirm}</button>
                </div>
            </form>
        </div>
    );
}

export function DefinitionDialog({ store, element, onClose, onDone }: { 'data-help-topic'?: string; store: ModelStore; element: KernelElement; onClose: () => void; onDone: (id: string) => void }) {
    const [name, setName] = useState(() => (element.name ?? '').replace(/^./, first => first.toUpperCase()));
    return (
        <EditDialog data-help-topic="sysml-v2" store={store} title={`Make a definition from ${displayName(element, store.getState().byId)}`} confirm="Make definition" testId="v2-definition-confirm"
            disabled={!name.trim()} onClose={onClose} op={() => ({ type: 'definitionFrom', id: element.id, name: name.trim() })}
            onDone={result => onDone(result.idMap?.[element.id] ?? element.id)}>
            <label className="v2-field"><span>Name of the definition</span>
                <input data-help-topic="sysml-v2" autoFocus data-testid="v2-definition-name" value={name} onChange={event => setName(event.target.value)} />
            </label>
        </EditDialog>
    );
}

export function RenameDialog({ store, element, onClose }: { 'data-help-topic'?: string; store: ModelStore; element: KernelElement; onClose: () => void }) {
    const [name, setName] = useState(element.name ?? '');
    return (
        <EditDialog data-help-topic="sysml-v2" store={store} title={`Rename ${displayName(element, store.getState().byId)}`} confirm="Rename" testId="v2-rename-confirm"
            disabled={!name.trim()} onClose={onClose} op={() => ({ type: 'rename', id: element.id, name: name.trim() })} onDone={() => {}}>
            <label className="v2-field"><span>Name</span>
                <input data-help-topic="sysml-v2" autoFocus data-testid="v2-rename-name" value={name} onChange={event => setName(event.target.value)} />
            </label>
        </EditDialog>
    );
}
