/** An expression put together by choosing: features, values, functions, numbers with units, and signs in words. */
import React, { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Undo2 } from 'lucide-react';
import type { ChoiceGroup, ChoiceItem, ChoiceTarget } from '../../client/types';
import type { ModelStore } from '../store';
import { useExpressionCheck } from './expressionCheck';
import { place, SLOT, type Draft, type Item } from './expressionEdit';

const NUMBER = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
const KINDS: Record<string, Item['kind']> = { operators: 'operator', functions: 'function' };
const HINT = 'Choose a sign first, or mark what to replace.';

/** The choices of the field, and of the feature that was gone into. Late answers are dropped. */
function useChoices(store: ModelStore, target: ChoiceTarget, field: string, path: string[]) {
    const files = useSyncExternalStore(store.subscribe, () => store.getState().files);
    const [answers, setAnswers] = useState<Record<string, { groups: ChoiceGroup[]; error?: string }>>({});
    const key = path.join('.');
    useEffect(() => { setAnswers({}); }, [files]);
    useEffect(() => {
        let stale = false;
        const keep = (answer: { groups: ChoiceGroup[]; error?: string }) => { if (!stale) setAnswers(all => ({ ...all, [key]: answer })); };
        store.client.choices(files, target, field, path).then(
            reply => keep({ groups: Array.isArray(reply?.groups) ? reply.groups : [] }),
            (error: Error) => keep({ groups: [], error: `The choices could not be read: ${error.message}` }),
        );
        return () => { stale = true; };
    }, [store, files, JSON.stringify(target), field, key]);
    return { root: answers[''], here: answers[key] };
}

export function ExpressionBuilder({ store, target, field, label, value, saved, toValue, unitFor, onDone, onCancel }: {
    store: ModelStore;
    target: ChoiceTarget;
    field: string;
    label: string;
    /** The text to start from. */
    value: string;
    /** The text of the model: it is not checked again. */
    saved: string;
    toValue?: (text: string) => unknown;
    /** The unit that fits behind this much of the expression, as in a condition. */
    unitFor?: (before: string) => string | undefined;
    onDone: (text: string) => void;
    onCancel: () => void;
}) {
    const titleId = useId();
    const [draft, setDraft] = useState<Draft>(() => ({ text: value, start: value.length, end: value.length }));
    /** The drafts before each step; typing on counts as one step. */
    const [steps, setSteps] = useState<Draft[]>([]);
    const typing = useRef(false);
    const [path, setPath] = useState<string[]>([]);
    const [query, setQuery] = useState('');
    const [number, setNumber] = useState('');
    /** Null until the user picks one: the fitting unit stands there. */
    const [picked, setUnit] = useState<string | null>(null);
    const [hint, setHint] = useState('');
    const area = useRef<HTMLTextAreaElement>(null);
    const card = useRef<HTMLDivElement>(null);
    const search = useRef<HTMLInputElement>(null);
    const { root, here } = useChoices(store, target, field, path);

    const gap = draft.text.includes(SLOT);
    const check = useExpressionCheck({ store, target, field, toValue, text: draft.text, active: !gap && draft.text !== saved });

    // Also after a step that takes away what had the focus: the keys stay in the dialog.
    useEffect(() => {
        const active = document.activeElement as HTMLButtonElement | null;
        if (!active || active.disabled || !card.current?.contains(active)) search.current?.focus();
    });
    // The text is replaced by a step: what is marked has to be marked again.
    useLayoutEffect(() => { area.current?.setSelectionRange(draft.start, draft.end); }, [draft]);

    const step = (next: Draft) => {
        typing.current = false;
        setSteps(all => [...all, draft]);
        setDraft(next);
        setHint('');
    };
    const undo = () => {
        if (!steps.length) return;
        typing.current = false;
        setDraft(steps[steps.length - 1]);
        setSteps(steps.slice(0, -1));
        setHint('');
    };
    const operators = root?.groups.find(group => group.id === 'operators')?.items ?? [];
    const put = (item: Item) => {
        const next = place(draft, item, operators);
        if (next === draft) setHint(HINT); else step(next);
    };
    const type = (text: string, start: number, end: number) => {
        if (!typing.current) setSteps(all => [...all, draft]);
        typing.current = true;
        setDraft({ text, start, end });
        setHint('');
    };

    const listed = [...(query && path.length ? root?.groups.filter(group => group.id !== 'features') ?? [] : []), ...(here?.groups ?? []), ...(query && path.length ? root?.groups.filter(group => group.id === 'features') ?? [] : [])]
        .filter(group => group.id !== 'units')
        .map(group => ({ ...group, items: group.items.filter(item => `${item.label} ${item.insert}`.toLowerCase().includes(query.trim().toLowerCase())) }))
        .filter(group => group.items.length);
    const unitGroup = root?.groups.find(group => group.id === 'units');
    const units = unitGroup?.items ?? [];
    // The kernel names the quantity of a value; in a condition it is what stands before the gap.
    const fitting = unitGroup?.title.startsWith('Units of') ? units[0]?.insert : unitFor?.(draft.text.slice(0, draft.start));
    const unit = picked ?? (units.some(item => item.insert === fitting) ? fitting! : '');

    const options = () => Array.from(card.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    const choose = (groupId: string, item: ChoiceItem) => { put({ kind: KINDS[groupId] ?? 'value', insert: item.insert }); setQuery(''); };
    const addNumber = () => {
        if (!NUMBER.test(number.trim())) return;
        put({ kind: 'value', insert: unit ? `${number.trim()} [${unit}]` : number.trim() });
        setNumber('');
    };
    const onKeyDown = (event: React.KeyboardEvent) => {
        // Keys of the dialog are not those of the panel or the tree behind it.
        event.stopPropagation();
        const active = document.activeElement as HTMLElement;
        if (event.key === 'Escape') { event.preventDefault(); onCancel(); return; }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); return; }
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); if (!blocked) onDone(draft.text); return; }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const rows = options();
            const at = rows.indexOf(active);
            if (at < 0 && active !== search.current) return;
            event.preventDefault();
            const next = event.key === 'ArrowDown' ? at + 1 : at - 1;
            (next < 0 ? search.current : rows[Math.min(next, rows.length - 1)])?.focus();
        }
        if (event.key === 'Enter' && active === search.current) { event.preventDefault(); options()[0]?.click(); }
        if (event.key === 'Tab') {
            // Focus stays in the dialog.
            const all = Array.from(card.current!.querySelectorAll<HTMLElement>('button, input, select, textarea')).filter(node => !(node as HTMLButtonElement).disabled);
            const edge = event.shiftKey ? all[0] : all[all.length - 1];
            if (active === edge) { event.preventDefault(); (event.shiftKey ? all[all.length - 1] : all[0]).focus(); }
        }
    };

    const blocked = gap || check.state === 'error';
    const said = hint || (gap ? `Something is still missing where ${SLOT} stands: choose what belongs there.` : check.message);

    return createPortal(
        <div className="v2-modal" data-help-topic="sysml-v2" onClick={event => event.stopPropagation()}>
            <div ref={card} className="v2-modal-card v2-builder ui-card" role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="v2-builder" data-help-topic="sysml-v2" onKeyDown={onKeyDown}>
                <h3 id={titleId}>Build: {label}</h3>
                <textarea ref={area} data-testid="v2-builder-text" aria-label="Expression" rows={2} spellCheck={false} value={draft.text}
                    onChange={event => type(event.target.value, event.target.selectionStart, event.target.selectionEnd)}
                    onSelect={event => {
                        const { selectionStart: start, selectionEnd: end } = event.currentTarget;
                        setDraft(now => (now.start === start && now.end === end ? now : { ...now, start, end }));
                    }} />
                <p className={check.state === 'error' ? 'v2-refusal' : 'v2-muted'} data-testid="v2-builder-check" role="status">{said || (check.state === 'checking' ? 'Checking…' : ' ')}</p>
                <div data-help-topic="sysml-v2" className="v2-inline">
                    <input data-testid="v2-builder-number" aria-label="Number" placeholder="number" inputMode="decimal" value={number}
                        onChange={event => setNumber(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addNumber(); } }} />
                    <select data-testid="v2-builder-unit" aria-label="Unit" value={unit} onChange={event => setUnit(event.target.value)}>
                        <option value="">no unit</option>
                        {units.map(item => <option key={item.insert} value={item.insert}>{item.label}</option>)}
                    </select>
                    <button type="button" className="ui-control v2-button" data-testid="v2-builder-number-add" data-help-topic="sysml-v2" disabled={!NUMBER.test(number.trim())} onClick={addNumber}>Put number</button>
                </div>
                <div data-help-topic="sysml-v2" className="v2-inline">
                    <button type="button" className="ui-control v2-button" data-testid="v2-builder-home" data-help-topic="sysml-v2" disabled={!path.length} onClick={() => setPath([])}>
                        <ChevronLeft size={12} aria-hidden="true" /> {path.length ? `Back from ${path.join('.')}` : 'All'}
                    </button>
                    <input ref={search} data-testid="v2-builder-search" aria-label="Search the choices" placeholder="search" value={query} onChange={event => setQuery(event.target.value)} />
                </div>
                <div data-help-topic="sysml-v2" className="v2-builder-list" role="listbox" aria-label="Choices">
                    {listed.map((group, index) => (
                        <div key={`${group.id}:${index}`} role="group" aria-label={group.title} data-group={group.id}>
                            <p className="v2-type-note">{group.title}</p>
                            {group.items.map(item => (
                                <div key={`${item.insert}:${item.targetId}`} data-help-topic="sysml-v2" className="v2-choice">
                                    <button type="button" role="option" aria-selected={false} data-help-topic="sysml-v2" title={item.insert} onClick={() => choose(group.id, item)}>
                                        <span className="v2-type-name">{item.label}</span>
                                        <span className="v2-type-detail">{group.id === 'operators' ? item.insert : item.detail}</span>
                                    </button>
                                    {item.more && (
                                        <button type="button" data-help-topic="sysml-v2" aria-label={`Show what is inside ${item.label}`} title={`Show what is inside ${item.label}`}
                                            onClick={() => { setPath(now => [...now, item.label]); setQuery(''); search.current?.focus(); }}><ChevronRight size={12} aria-hidden="true" /></button>
                                    )}
                                </div>
                            ))}
                        </div>
                    ))}
                    {!here && <p className="v2-type-note" role="status">Loading…</p>}
                    {here && !listed.length && <p className="v2-type-note">{here.error ?? 'Nothing matches.'}</p>}
                </div>
                <div data-help-topic="sysml-v2" className="v2-actions">
                    <button type="button" className="ui-control v2-button" data-testid="v2-builder-undo" data-help-topic="sysml-v2" disabled={!steps.length} onClick={undo}>
                        <Undo2 size={12} aria-hidden="true" /> Undo step
                    </button>
                    <button type="button" className="ui-control v2-button" data-testid="v2-builder-cancel" data-help-topic="sysml-v2" onClick={onCancel}>Cancel</button>
                    <button type="button" className="ui-control v2-button v2-primary" data-testid="v2-builder-done" data-help-topic="sysml-v2" disabled={blocked} onClick={() => onDone(draft.text)}>Done</button>
                </div>
            </div>
        </div>,
        document.body,
    );
}
