/** Name picker that searches the model and the standard libraries. */
import React, { useEffect, useId, useState } from 'react';
import type { KernelElement } from '../client/types';
import type { ModelStore } from './store';
import { isDefinition, referenceName, resolveTypeName } from './model';

/**
 * The names as they have to be written inside `from`: a type that is not visible there is qualified. Null when a
 * name is ambiguous; `report` then gets the candidates.
 */
export async function writtenTypes(text: string, from: KernelElement | null, store: ModelStore, report: (message: string) => void): Promise<string | null> {
    const out: string[] = [];
    for (const item of text.split(',').map(part => part.trim()).filter(Boolean)) {
        const conjugated = item.startsWith('~') ? '~' : '';
        const name = item.slice(conjugated.length).trim();
        const { elements, byId } = store.getState();
        const found = resolveTypeName(name, from, elements, byId);
        if (found.kind === 'ambiguous') {
            report(`"${name}" is ambiguous here. Choose one of: ${found.candidates.join(', ')}.`);
            return null;
        }
        // A library the scope imports may be what the name means.
        const inLibrary = found.kind === 'qualified' && found.libraryImport
            && (await store.client.searchLibrary(name, undefined, 20)).elements.some(element => element.name === name);
        out.push(found.kind === 'qualified' && !inLibrary ? `${conjugated}${found.name}` : item);
    }
    return out.join(', ');
}

export function TypePicker({ label, value, store, onCommit, onDraft, testId, accepts = isDefinition, from }: {
    label: string;
    value: string;
    store: ModelStore;
    onCommit: (name: string) => void;
    /** Every keystroke, before it is committed. */
    onDraft?: (name: string) => void;
    testId?: string;
    accepts?: (element: KernelElement) => boolean;
    /** Where a type name is written; with it, a name not visible there is qualified. */
    from?: KernelElement | null;
}) {
    const [text, setText] = useState(value);
    const [library, setLibrary] = useState<KernelElement[]>([]);
    const [editing, setEditing] = useState(false);
    const listId = useId();
    useEffect(() => { setText(value); }, [value]);
    useEffect(() => {
        const query = text.split(',').pop()!.trim();
        if (!editing || query.length < 2) { setLibrary([]); return; }
        let stale = false;
        const timer = setTimeout(() => {
            store.client.searchLibrary(query, undefined, 20)
                .then(reply => { if (!stale) setLibrary(reply.elements.filter(accepts)); })
                .catch(error => { if (!stale) store.report(error); });
        }, 200);
        return () => { stale = true; clearTimeout(timer); };
    }, [text, editing, store, accepts]);

    const { elements, byId } = store.getState();
    const model = elements.filter(element => !element.isLibrary && element.name && accepts(element))
        .map(element => referenceName(element, byId));
    const names = [...new Set([...model, ...library.map(element => element.qualifiedName ?? element.name ?? '')])].filter(Boolean);
    const commit = () => {
        setEditing(false);
        if (text.trim() === value) return;
        if (from === undefined) return onCommit(text.trim());
        writtenTypes(text, from, store, store.notify)
            .then(written => { if (written !== null) onCommit(written); })
            .catch(error => store.report(error));
    };
    return (
        <label data-help-topic="sysml-v2" className="v2-field">
            <span>{label}</span>
            <input list={listId} data-testid={testId} value={text}
                onFocus={() => setEditing(true)}
                onChange={event => { setEditing(true); setText(event.target.value); onDraft?.(event.target.value); }}
                onBlur={commit}
                onKeyDown={event => { if (event.key === 'Enter') commit(); }} />
            <datalist id={listId}>{names.map(name => <option key={name} value={name} />)}</datalist>
        </label>
    );
}
