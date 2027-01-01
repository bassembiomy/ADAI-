/** Chooses what meets a requirement; one `satisfy … by …;` is written where both can be named. */
import React, { useState, useSyncExternalStore } from 'react';
import type { KernelElement } from '../../client/types';
import type { ModelStore } from '../store';
import { displayName, typingSuffix } from '../model';
import { elementKeyword } from '../notation/notation';
import { Refusal, useNoticeSlot } from '../Problems';
import { candidatesFor, commonPackage, nameFrom, packageOf } from './loopModel';

export function SatisfyDialog({ store, requirement, onClose }: { store: ModelStore; requirement: KernelElement; onClose: () => void }) {
    const { elements, byId, notice, busy } = useSyncExternalStore(store.subscribe, store.getState);
    const [query, setQuery] = useState('');
    const [chosen, setChosen] = useState('');
    useNoticeSlot(store, 3);

    const words = query.trim().toLowerCase();
    const all = candidatesFor(requirement, packageOf(requirement, byId), elements)
        .filter(item => `${item.element.qualifiedName ?? item.element.name} ${elementKeyword(item.element)}`.toLowerCase().includes(words));
    const groups = [['Fits the subject', all.filter(item => item.fits)], ['Other elements', all.filter(item => !item.fits)]] as const;
    const target = all.find(item => item.element.id === chosen)?.element;

    const run = async () => {
        if (!target) return;
        const owner = commonPackage(requirement, target, byId);
        const done = await store.edit({
            type: 'create', ownerId: owner?.id ?? null, ...(owner ? {} : { file: requirement.file }), kind: 'satisfy',
            source: nameFrom(requirement, owner, elements), target: nameFrom(target, owner, elements),
        });
        if (done) onClose();
    };

    return (
        <div data-help-topic="sysml-v2-diagrams" className="v2-modal" role="dialog" aria-modal="true" aria-label="Satisfied by" data-testid="v2-satisfy-dialog"
            onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') onClose(); }} onClick={event => event.stopPropagation()}>
            <form className="v2-modal-card ui-card" onSubmit={event => { event.preventDefault(); void run(); }}>
                <strong>What meets {displayName(requirement, byId)}?</strong>
                <label className="v2-field"><span>Element</span>
                    <input autoFocus data-testid="v2-satisfy-search" placeholder="Search element" value={query} onChange={event => setQuery(event.target.value)} />
                </label>
                <div className="v2-picker-list v2-relate-list" role="listbox" aria-label="Elements that can meet it">
                    {!all.length && <p className="v2-empty">No element matches.</p>}
                    {groups.filter(([, items]) => items.length).map(([title, items]) => (
                        <div key={title} role="group" aria-label={title}>
                            <div className="v2-picker-title">{title}</div>
                            {items.map(({ element }) => (
                                <button key={element.id} type="button" role="option" aria-selected={element.id === chosen} className="v2-picker-item" data-cursor={element.id === chosen ? '' : undefined}
                                    title={element.qualifiedName ?? ''} onClick={() => setChosen(element.id)}>
                                    {displayName(element, byId)} {typingSuffix(element)} <span className="v2-keyword">«{elementKeyword(element)}»</span>
                                </button>
                            ))}
                        </div>
                    ))}
                </div>
                {notice && <div className="v2-error" role="alert"><Refusal notice={notice} /></div>}
                <div className="v2-actions">
                    <button type="button" className="ui-control v2-button" onClick={onClose}>Cancel</button>
                    <button type="submit" className="ui-control v2-button v2-primary" data-testid="v2-satisfy-confirm" disabled={!target || busy}>Satisfy</button>
                </div>
            </form>
        </div>
    );
}
