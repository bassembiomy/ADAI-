/** A text field with the choices of the kernel for one field of one element: what can be referred to there, and what is inside it. */
import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { ChoiceGroup, ChoiceItem, ChoiceTarget } from '../../client/types';
import { usePlacement } from '../editor/editorPopups';
import type { ModelStore } from '../store';
import { useText } from './fields';

/** What stands in front of the name being typed, and that name. */
const PARTS = /^((?:.*,)?\s*)(.*)$/s;

export function FeaturePicker({ store, target, field, label, value, testId, multiple, disabled, onCommit }: {
    store: ModelStore;
    target: ChoiceTarget;
    field: string;
    label: string;
    value: string;
    testId: string;
    /** Several names separated by commas. */
    multiple?: boolean;
    disabled?: boolean;
    onCommit: (text: string) => unknown;
}) {
    const id = useId();
    const input = useRef<HTMLInputElement>(null);
    const text = useText(value, onCommit);
    /** Open with the name that was there then; it does not filter. */
    const [open, setOpen] = useState<{ before: string } | null>(null);
    /** The names of the features opened on the way in. */
    const [path, setPath] = useState<string[]>([]);
    const [listed, setListed] = useState<{ groups: ChoiceGroup[]; note?: string } | null>(null);
    const [marked, setMarked] = useState(-1);
    const files = useSyncExternalStore(store.subscribe, () => store.getState().files);
    const segment = PARTS.exec(text.draft)![2].trim();
    const query = open && segment !== open.before ? segment.toLowerCase() : '';
    const isOpen = !!open;
    const key = `${JSON.stringify(target)}/${field}/${path.join('.')}`;

    useEffect(() => {
        if (!isOpen) return;
        let stale = false;
        setListed(null);
        store.client.choices(files, target, field, path).then(
            reply => { if (!stale) setListed({ groups: Array.isArray(reply?.groups) ? reply.groups : [] }); },
            (error: Error) => { if (!stale) setListed({ groups: [], note: `The choices could not be read: ${error.message}` }); },
        );
        return () => { stale = true; };
    }, [isOpen, store, files, key]);

    const groups = (listed?.groups ?? []).map(group => ({ ...group, items: group.items.filter(item => item.label.toLowerCase().includes(query)) }))
        .filter(group => group.items.length);
    const rows = groups.flatMap(group => group.items);

    const show = (before: string) => { setOpen({ before }); setPath([]); setMarked(-1); };
    const close = () => { setOpen(null); setMarked(-1); };
    const openChoices = () => {
        const node = input.current!;
        node.focus();
        node.setSelectionRange(node.value.length - segment.length, node.value.length);
        show(segment);
    };
    const choose = (item: ChoiceItem) => {
        const next = `${multiple ? PARTS.exec(text.draft)![1] : ''}${item.insert}`;
        text.type(next);
        close();
        text.commit(next);
    };
    const enter = (item: ChoiceItem) => { setPath(now => [...now, item.label]); setMarked(-1); };
    const back = () => { setPath(now => now.slice(0, -1)); setMarked(-1); };
    const onKeyDown = (event: React.KeyboardEvent) => {
        const current = open ? rows[marked] : undefined;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) { if (event.key === 'ArrowDown') openChoices(); return; }
            setMarked(at => Math.max(0, Math.min(rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1))));
        } else if (event.key === 'ArrowRight' && current?.more) {
            event.preventDefault();
            enter(current);
        } else if (event.key === 'ArrowLeft' && current && path.length) {
            event.preventDefault();
            back();
        } else if (event.key === 'Enter') {
            if (current) { event.preventDefault(); choose(current); return; }
            close();
            text.commit(undefined, true);
        } else if (event.key === 'Escape' && (open || text.draft !== value)) {
            event.preventDefault();
            event.stopPropagation();
            if (open) close(); else text.reset();
        }
    };

    let index = 0;
    return (
        <div data-help-topic="sysml-v2" className="v2-field">
            <div className="v2-type-label">
                <label htmlFor={id}>{label}</label>
                <button type="button" data-testid={`${testId}-open`} title="Show choices" aria-label="Show choices" tabIndex={-1} disabled={disabled}
                    onMouseDown={event => event.preventDefault()} onClick={() => (open ? close() : openChoices())}>
                    Choose <ChevronDown size={11} aria-hidden="true" />
                </button>
            </div>
            <input ref={input} id={id} data-testid={testId} value={text.draft} disabled={disabled} autoComplete="off" spellCheck={false}
                role="combobox" aria-expanded={isOpen} aria-controls={isOpen ? `${id}-list` : undefined}
                aria-activedescendant={isOpen && rows[marked] ? `${id}-list-${marked}` : undefined}
                onChange={event => { text.type(event.target.value); if (!open) show(segment); else setMarked(-1); }}
                onBlur={() => { close(); text.commit(); }} onKeyDown={onKeyDown} />
            {open && (
                <ChoiceList id={`${id}-list`} field={input} marked={marked}>
                    {path.length > 0 && (
                        <button type="button" tabIndex={-1} className="v2-type-section" data-help-topic="sysml-v2" onClick={back}>
                            <ChevronLeft size={11} aria-hidden="true" /> Back from {path.join('.')}
                        </button>
                    )}
                    {groups.map(group => (
                        <div key={group.id} role="group" aria-label={group.title}>
                            <p className="v2-type-note">{group.title}</p>
                            {group.items.map(item => {
                                const at = index++;
                                return (
                                    <div key={`${item.insert}:${item.targetId}`} data-help-topic="sysml-v2" className="v2-choice">
                                        <div id={`${id}-list-${at}`} role="option" aria-selected={at === marked} data-help-topic="sysml-v2" title={item.insert} onClick={() => choose(item)}>
                                            <span className="v2-type-name">{item.label}</span>
                                            <span className="v2-type-detail">{item.detail}</span>
                                        </div>
                                        {item.more && (
                                            <button type="button" tabIndex={-1} data-help-topic="sysml-v2" aria-label={`Show what is inside ${item.label}`} title={`Show what is inside ${item.label}`}
                                                onClick={() => enter(item)}><ChevronRight size={12} aria-hidden="true" /></button>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    ))}
                    {!listed && <p className="v2-type-note" role="status">Loading…</p>}
                    {listed && !rows.length && <p className="v2-type-note">{listed.note ?? 'Nothing matches. The typed name is kept.'}</p>}
                </ChoiceList>
            )}
        </div>
    );
}

/** The popup, placed like the one of the TypePicker. */
export function ChoiceList({ id, field, marked, children }: { id: string; field: React.RefObject<HTMLInputElement | null>; marked: number; children: React.ReactNode }) {
    const ref = usePlacement(() => {
        const input = field.current;
        if (!input) return null;
        const { left, top, bottom } = input.getBoundingClientRect();
        return { left, top, bottom: input.closest('.v2-modal-card')?.getBoundingClientRect().bottom ?? bottom };
    });
    useEffect(() => { document.getElementById(`${id}-${marked}`)?.scrollIntoView?.({ block: 'nearest' }); }, [id, marked]);
    return createPortal(
        <div ref={ref} id={id} role="listbox" aria-label="Choices" data-testid="v2-choices" className="v2-types ui-card" data-help-topic="sysml-v2"
            onMouseDown={event => event.preventDefault()} onClick={event => event.stopPropagation()}>
            {children}
        </div>,
        document.body,
    );
}
