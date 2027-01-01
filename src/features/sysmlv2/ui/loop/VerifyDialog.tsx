/** Verifies a requirement by a case of the model or by a new one: definition, usage and the element it tests. */
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import type { EditOp, FormLink, KernelElement } from '../../client/types';
import type { ModelStore } from '../store';
import { childrenOf, displayName, isPackage, isReadOnly, referenceName } from '../model';
import { elementKeyword } from '../notation/notation';
import { verifySteps, usageName } from '../diagrams/relations';
import { indexOf } from '../editor/completionScope';
import { definitionsOf, subjectTypes } from '../editor/loop';
import { Refusal, useNoticeSlot } from '../Problems';
import { candidatesFor, nameFrom, packageOf } from './loopModel';

const CASE = /^VerificationCase(Definition|Usage)$/;
/** The row that makes a case instead of choosing one. */
const NEW = 'new';

/** The elements that are already stated to meet the requirement. */
function useSatisfier(store: ModelStore, id: string) {
    const files = useSyncExternalStore(store.subscribe, () => store.getState().files);
    const [satisfier, setSatisfier] = useState<string | null | undefined>(undefined);
    useEffect(() => {
        let stale = false;
        store.client.form(files, id).then(
            form => {
                const links = form.sections.flatMap(section => section.fields).find(field => field.name === 'satisfiedBy')?.value as FormLink[] | undefined;
                if (!stale) setSatisfier(links?.[0]?.targetId ?? null);
            },
            () => { if (!stale) setSatisfier(null); },
        );
        return () => { stale = true; };
    }, [store, files, id]);
    return satisfier;
}

/** A name no member of the owner has yet. */
function freeName(stem: string, owner: KernelElement | null, byId: Map<string, KernelElement>) {
    const taken = new Set(owner ? childrenOf(owner, byId).map(child => child.name) : []);
    let name = stem;
    for (let i = 2; taken.has(name); i++) name = `${stem}${i}`;
    return name;
}

export function VerifyDialog({ store, requirement, onClose }: { store: ModelStore; requirement: KernelElement; onClose: () => void }) {
    const { elements, byId, notice, busy } = useSyncExternalStore(store.subscribe, store.getState);
    const cases = elements.filter(element => !isReadOnly(element) && CASE.test(element['@type']) && element.name && !element.role);
    const packages = elements.filter(element => !isReadOnly(element) && isPackage(element));
    const [chosen, setChosen] = useState(() => (cases.length ? '' : NEW));
    const [home] = useState(() => (packages.find(element => element.name === 'Verification') ?? packageOf(requirement, byId))?.id ?? '');
    const [ownerId, setOwnerId] = useState(home);
    const owner = byId.get(ownerId) ?? null;
    const [name, setName] = useState(() => freeName(`${requirement.name!.replace(/^./, first => first.toUpperCase())}Test`, byId.get(home) ?? null, byId));
    const candidates = candidatesFor(requirement, owner, elements);
    const satisfier = useSatisfier(store, requirement.id);
    /** null: the user has not chosen, the default stands. */
    const [picked, setPicked] = useState<string | null>(null);
    const tested = picked ?? (satisfier === undefined ? '' : satisfier ?? candidates.find(item => item.fits)?.element.id ?? '');
    const [sending, setSending] = useState(false);
    useNoticeSlot(store, 3);

    /** The steps that make definition and usage; each later one needs what an earlier one made. */
    const make = (): ((made: string | null) => EditOp)[] => {
        const index = indexOf(elements);
        const target = byId.get(tested);
        const type = subjectTypes(requirement, index)[0] ?? (target && definitionsOf(target, index)[0]);
        const usage = usageName({ name } as KernelElement, owner ?? requirement, byId);
        let definition = '';
        /** As written in the owner as it is by then: the earlier steps have added members to it. */
        const written = (element: KernelElement) => {
            const now = store.getState();
            return nameFrom(element, owner && now.byId.get(owner.id)!, now.elements);
        };
        const at = { ownerId: owner?.id ?? null, ...(owner ? {} : { file: requirement.file }) };
        const steps: ((made: string | null) => EditOp)[] = [
            () => ({ type: 'create', ...at, kind: 'verification-def', name: name.trim(), ...(type ? { subject: nameFrom(type, owner, elements) } : {}) }),
            made => { definition = made!; return { type: 'create', ownerId: definition, kind: 'verify', target: nameFrom(requirement, owner, elements) }; },
            () => ({ type: 'create', ...at, kind: 'verification', name: usage, typedBy: written(store.getState().byId.get(definition)!) }),
        ];
        if (target && type) {
            steps.push(made => {
                const now = store.getState();
                const subject = childrenOf(now.byId.get(definition)!, now.byId).find(child => child.role === 'subject')!;
                return { type: 'set', id: made!, field: `inherited:${subject.id}`, value: written(target) };
            });
        }
        return steps;
    };
    const run = async () => {
        const existing = byId.get(chosen);
        if (sending || (chosen !== NEW && !existing) || (chosen === NEW && !name.trim())) return;
        setSending(true);
        const steps = existing ? verifySteps(existing, nameFrom(requirement, existing, elements), byId) : make();
        const done = await store.editAll(steps);
        setSending(false);
        if (done) onClose();
    };

    return (
        <div data-help-topic="sysml-v2-diagrams" className="v2-modal" role="dialog" aria-modal="true" aria-label="Verify with" data-testid="v2-verify-dialog"
            onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') onClose(); }} onClick={event => event.stopPropagation()}>
            <form className="v2-modal-card ui-card" onSubmit={event => { event.preventDefault(); void run(); }}>
                <strong>Verify {displayName(requirement, byId)} with</strong>
                <div className="v2-picker-list v2-relate-list" role="listbox" aria-label="Verification case">
                    {[null, ...cases].map(element => {
                        const id = element?.id ?? NEW;
                        return (
                            <button key={id} type="button" role="option" aria-selected={id === chosen} className="v2-picker-item" data-cursor={id === chosen ? '' : undefined}
                                title={element?.qualifiedName ?? ''} onClick={() => setChosen(id)}>
                                {element ? <>{displayName(element, byId)} <span className="v2-keyword">«{elementKeyword(element)}»</span></> : 'New verification case'}
                            </button>
                        );
                    })}
                </div>
                {chosen === NEW && (
                    <>
                        <label className="v2-field"><span>Name</span>
                            <input autoFocus data-testid="v2-verify-name" value={name} onChange={event => setName(event.target.value)} />
                        </label>
                        <label className="v2-field"><span>Owner</span>
                            <select data-testid="v2-verify-owner" value={ownerId} onChange={event => setOwnerId(event.target.value)}>
                                {!ownerId && <option value="">top level</option>}
                                {packages.map(element => <option key={element.id} value={element.id}>package {referenceName(element, byId)}</option>)}
                            </select>
                        </label>
                        <label className="v2-field"><span>What is tested</span>
                            <select data-testid="v2-verify-subject" value={tested} onChange={event => setPicked(event.target.value)}>
                                <option value="">none</option>
                                {[['Fits the subject', true], ['Other elements', false]].map(([title, fits]) => (
                                    <optgroup key={String(title)} label={String(title)}>
                                        {candidates.filter(item => item.fits === fits).map(item => <option key={item.element.id} value={item.element.id}>{item.name}</option>)}
                                    </optgroup>
                                ))}
                            </select>
                        </label>
                    </>
                )}
                {notice && <div className="v2-error" role="alert"><Refusal notice={notice} /></div>}
                <div className="v2-actions">
                    <button type="button" className="ui-control v2-button" onClick={onClose}>Cancel</button>
                    <button type="submit" className="ui-control v2-button v2-primary" data-testid="v2-verify-confirm"
                        disabled={busy || sending || !chosen || (chosen === NEW && satisfier === undefined)}>Verify</button>
                </div>
            </form>
        </div>
    );
}
