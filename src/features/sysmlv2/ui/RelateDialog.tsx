/** Joins a chosen element to another one: every relationship the language allows from it, each with the elements it may reach. */
import React, { useMemo, useState } from 'react';
import type { KernelElement } from '../client/types';
import type { ModelStore } from './store';
import { displayName, quoteName, referenceName, resolveTypeName, typingSuffix } from './model';
import { elementKeyword, notationFor } from './notation/notation';
import { CreateDialog } from './CreateDialog';
import { Refusal, useNoticeSlot } from './Problems';
import { exposeOnView, showCreated } from './diagrams/onView';
import { viewKindOf } from './diagrams/projection';
import { isCreation, relationOptions, type RelationOption } from './diagrams/relations';

/** Carries out a relationship. A usage that is still to be named is handed to `ask`. */
export async function relate(store: ModelStore, option: RelationOption, joined: KernelElement[], ask: (option: RelationOption) => void): Promise<boolean> {
    if (option.ask) {
        ask(option);
        return true;
    }
    const result = await store.edit(option.op);
    if (!result) return false;
    const { viewId, byId, tab } = store.getState();
    const view = viewId ? byId.get(viewId) : undefined;
    // Both ends have to be on the open view for the line to be seen.
    if (view && tab === 'diagram' && viewKindOf(view) === 'GeneralView') {
        await exposeOnView(store, joined.map(element => result.idMap?.[element.id] ?? element.id).filter(id => byId.has(id)));
    }
    return true;
}

/** The name and multiplicity of the usage a relationship makes. */
export function AskUsage({ option, store, onClose, onCreated }: { option: RelationOption; store: ModelStore; onClose: () => void; onCreated?: (id: string) => void }) {
    if (!option.ask || !isCreation(option.op)) return null;
    const { elements, byId } = store.getState();
    const type = byId.get(option.op.typedBy as string);
    const owner = byId.get(option.op.ownerId ?? '') ?? null;
    if (!type?.name) return null;
    // The plain name where it can only mean this definition.
    const plain = elements.filter(element => element.name === type.name && !element.isLibrary).length === 1 && resolveTypeName(quoteName(type.name), owner, elements, byId).kind === 'keep';
    return <CreateDialog kind={option.ask} ownerId={option.op.ownerId} preset={{ name: option.op.name, typedBy: plain ? quoteName(type.name) : referenceName(type, byId) }} store={store} onClose={onClose}
        onCreated={onCreated ?? (id => { void showCreated(store, id); })} />;
}

/** What a relationship is called in the list, without the name of the element at its other end. */
const GENERIC: Record<string, string> = { own: 'Own an existing usage (moves it)' };
const genericLabel = (option: RelationOption) => GENERIC[option.id] ?? (option.ask ? `Own a «${option.ask.keyword}» defined by` : option.label);

export function RelateDialog({ store, sourceId, onClose }: { store: ModelStore; sourceId: string; onClose: () => void }) {
    const { elements, byId, kinds, files, busy } = store.getState();
    const source = byId.get(sourceId);
    const [chosen, setChosen] = useState('');
    const [query, setQuery] = useState('');
    const [target, setTarget] = useState('');
    const [asking, setAsking] = useState<RelationOption | null>(null);
    const [failed, setFailed] = useState(false);
    useNoticeSlot(store, 3);

    /** Relationship → element at the other end → what it does. */
    const offers = useMemo(() => {
        const found = new Map<string, { label: string; targets: Map<string, RelationOption> }>();
        if (!source) return found;
        for (const element of elements) {
            if (element.isLibrary || !element.name || notationFor(element['@type']).shape === 'note') continue;
            for (const option of relationOptions(source, element, kinds, byId, null, files)) {
                const entry = found.get(option.id) ?? { label: genericLabel(option), targets: new Map() };
                entry.targets.set(element.id, option);
                found.set(option.id, entry);
            }
        }
        return found;
    }, [source, elements, kinds, byId, files]);

    if (!source) return null;
    if (asking) return <AskUsage option={asking} store={store} onClose={onClose} />;
    const relation = offers.has(chosen) ? chosen : offers.keys().next().value ?? '';
    const words = query.trim().toLowerCase();
    const targets = [...offers.get(relation)?.targets.keys() ?? []].map(id => byId.get(id)!)
        .filter(element => `${element.qualifiedName ?? element.name} ${elementKeyword(element)}`.toLowerCase().includes(words));
    const option = targets.some(element => element.id === target) ? offers.get(relation)!.targets.get(target) : undefined;
    const run = async () => {
        if (!option) return;
        setFailed(false);
        if (!await relate(store, option, [source, byId.get(target)!], setAsking)) return setFailed(true);
        if (!option.ask) onClose();
    };
    const notice = store.getState().notice;

    return (
        <div data-help-topic="sysml-v2-diagrams" className="v2-modal" role="dialog" aria-modal="true" aria-label="New relationship" data-testid="v2-relate-dialog"
            onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
            <form className="v2-modal-card ui-card" onSubmit={event => { event.preventDefault(); void run(); }}>
                <strong>New relationship from «{elementKeyword(source)}» {displayName(source, byId)}</strong>
                {!offers.size ? <p className="v2-empty">No element of the model can be joined to this one yet.</p> : (
                    <>
                        <label className="v2-field"><span>Relationship</span>
                            <select autoFocus data-testid="v2-relate-kind" value={relation} onChange={event => { setChosen(event.target.value); setTarget(''); }}>
                                {[...offers].map(([id, entry]) => <option key={id} value={id}>{entry.label}</option>)}
                            </select>
                        </label>
                        <label className="v2-field"><span>To</span>
                            <input data-testid="v2-relate-search" placeholder="Search element" value={query} onChange={event => setQuery(event.target.value)} />
                        </label>
                        <div className="v2-picker-list v2-relate-list" role="listbox" aria-label="Element at the other end">
                            {!targets.length && <p className="v2-empty">No element matches.</p>}
                            {targets.map(element => (
                                <button key={element.id} type="button" role="option" aria-selected={element.id === target} className="v2-picker-item" data-cursor={element.id === target ? '' : undefined}
                                    title={element.qualifiedName ?? ''} onClick={() => setTarget(element.id)} onDoubleClick={() => { void run(); }}>
                                    {displayName(element, byId)} {typingSuffix(element)} <span className="v2-keyword">«{elementKeyword(element)}»</span>
                                </button>
                            ))}
                        </div>
                    </>
                )}
                {failed && notice && <div className="v2-error" role="alert"><Refusal notice={notice} /></div>}
                <div className="v2-actions">
                    <button type="button" className="ui-control v2-button" onClick={onClose}>Cancel</button>
                    <button type="submit" className="ui-control v2-button v2-primary" data-testid="v2-relate-confirm" disabled={!option || busy}>{option?.ask ? 'Next…' : 'Create'}</button>
                </div>
            </form>
        </div>
    );
}
