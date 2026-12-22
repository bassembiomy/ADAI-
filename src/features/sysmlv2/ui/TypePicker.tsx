/** Name picker that searches the model and the standard libraries. */
import React, { useEffect, useId, useState } from 'react';
import type { KernelElement } from '../client/types';
import type { ModelStore } from './store';
import { isDefinition, referenceName } from './model';

export function TypePicker({ label, value, store, onCommit, testId, accepts = isDefinition }: {
    label: string;
    value: string;
    store: ModelStore;
    onCommit: (name: string) => void;
    testId?: string;
    accepts?: (element: KernelElement) => boolean;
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
        if (text.trim() !== value) onCommit(text.trim());
    };
    return (
        <label className="v2-field">
            <span>{label}</span>
            <input list={listId} data-testid={testId} value={text}
                onFocus={() => setEditing(true)}
                onChange={event => { setEditing(true); setText(event.target.value); }}
                onBlur={commit}
                onKeyDown={event => { if (event.key === 'Enter') commit(); }} />
            <datalist id={listId}>{names.map(name => <option key={name} value={name} />)}</datalist>
        </label>
    );
}
