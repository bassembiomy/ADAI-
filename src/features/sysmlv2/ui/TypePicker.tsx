/** Text field for a definition (or feature) name, with the choices of the model and its libraries. */
import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown } from 'lucide-react';
import type { KernelElement } from '../client/types';
import type { ModelStore } from './store';
import { resolveTypeName } from './model';
import { createShelfClient, type LibraryInfo } from '../libraries/shelfClient';
import { useLibrary as addLibrary } from '../libraries/actions';
import { filterGroups, listGroups, searchGroups, type TypeChoice, type TypeGroup } from './typeChoices';
import { openRows, TypeList } from './TypeList';

const shelfClient = createShelfClient();
/** The part of a list of names that is being typed, and what stays in front of it. */
const PARTS = /^((?:.*,)?\s*)(~\s*)?(.*)$/s;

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

export function TypePicker({ label, value, store, onCommit, onDraft, testId, accepts, from, scope, metaclass = null }: {
    label: string;
    value: string;
    store: ModelStore;
    onCommit: (name: string) => void;
    /** Every keystroke, before it is committed. */
    onDraft?: (name: string) => void;
    testId?: string;
    /** Features are chosen instead of definitions: those it accepts. */
    accepts?: (element: KernelElement) => boolean;
    /** Where a type name is written; with it, a name not visible there is qualified. */
    from?: KernelElement | null;
    /** The namespace the choices are seen from. */
    scope?: KernelElement | null;
    /** Of the element that gets the definition. */
    metaclass?: string | null;
}) {
    const [text, setText] = useState(value);
    /** Open with the part that was there then; it does not filter. */
    const [open, setOpen] = useState<{ before: string } | null>(null);
    const [listed, setListed] = useState<TypeGroup[] | null>(null);
    const [found, setFound] = useState<{ query: string; groups: TypeGroup[] }>({ query: '', groups: [] });
    const [shelf, setShelf] = useState<LibraryInfo[]>([]);
    const [folded, setFolded] = useState<Record<string, boolean>>({});
    const [marked, setMarked] = useState(-1);
    const input = useRef<HTMLInputElement>(null);
    const committed = useRef<string | null>(null);
    const id = useId();
    const elements = useSyncExternalStore(store.subscribe, () => store.getState().elements);
    const isOpen = !!open;
    const scopeId = scope?.id ?? null;
    const selfId = from?.id;
    const segment = PARTS.exec(text)![3].trim();
    const query = open && segment !== open.before ? segment : '';

    useEffect(() => { setText(value); committed.current = null; }, [value]);
    useEffect(() => {
        if (!isOpen || accepts) return;
        let stale = false;
        void shelfClient.request({ action: 'list' }).then(reply => { if (!stale) setShelf(reply.libraries ?? []); });
        return () => { stale = true; };
    }, [isOpen, accepts]);
    useEffect(() => {
        if (!isOpen) return;
        let stale = false;
        listGroups(store, store.getState().byId.get(scopeId ?? '') ?? null, metaclass, shelf, accepts)
            .then(groups => {
                // An element does not specialize itself.
                if (!stale) setListed(groups.map(group => ({ ...group, choices: group.choices.filter(choice => choice.element.id !== selfId) })));
            })
            .catch(error => { if (!stale) { setListed([]); store.report(error); } });
        return () => { stale = true; };
    }, [isOpen, store, elements, scopeId, selfId, metaclass, shelf, accepts]);
    useEffect(() => {
        if (query.length < 2 || !listed) return;
        let stale = false;
        const timer = setTimeout(() => {
            searchGroups(store, store.getState().byId.get(scopeId ?? '') ?? null, metaclass, query, listed, accepts)
                .then(groups => { if (!stale) setFound({ query, groups }); })
                .catch(error => { if (!stale) store.report(error); });
        }, 200);
        return () => { stale = true; clearTimeout(timer); };
    }, [query, listed, store, scopeId, metaclass, accepts]);

    const groups = listed ? [...filterGroups(listed, query), ...(found.query === query && query ? found.groups : [])] : [];
    const rows = openRows(groups, folded, !!query);

    const show = (before: string) => { setOpen({ before }); setFolded({}); setMarked(-1); };
    const close = () => { setOpen(null); setMarked(-1); };
    /** Opened by the user rather than by typing: what is there is selected, so that typing replaces it. */
    const openChoices = () => {
        const field = input.current!;
        field.focus();
        field.setSelectionRange(field.value.length - segment.length, field.value.length);
        show(segment);
    };
    const commit = (next = text) => {
        const name = next.trim();
        if (name === value || name === committed.current) return;
        committed.current = name;
        if (from === undefined) return onCommit(name);
        writtenTypes(next, from, store, store.notify)
            .then(written => { if (written !== null) onCommit(written); })
            .catch(error => store.report(error));
    };
    const type = (next: string) => { committed.current = null; setText(next); onDraft?.(next); };
    const choose = (chosen: TypeChoice) => {
        const [, head, tilde = ''] = PARTS.exec(text)!;
        // ISQ passes on what its parts define, and is how a quantity is written.
        const next = `${head}${tilde}${chosen.insert.replace(/^ISQ\w+::/, 'ISQ::')}`;
        type(next);
        close();
        commit(next);
    };
    const use = (group: TypeGroup) => {
        addLibrary(store, shelfClient, { name: group.title, version: group.badge! })
            .then(() => setFolded(state => ({ ...state, [`library:${group.title}`]: true })))
            .catch(error => store.notify((error as Error).message));
    };
    const onKeyDown = (event: React.KeyboardEvent) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (!open) {
                if (event.key === 'ArrowDown') { event.preventDefault(); openChoices(); }
                return;
            }
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            setMarked(at => Math.max(0, Math.min(rows.length - 1, at + step)));
        } else if (event.key === 'Enter') {
            if (open && rows[marked]) { event.preventDefault(); choose(rows[marked]); return; }
            close();
            commit();
        } else if (event.key === 'Escape' && (open || text !== value)) {
            // Closes the choices; pressed again, takes back what was typed.
            event.preventDefault();
            event.stopPropagation();
            if (open) return close();
            committed.current = null;
            setText(value);
            onDraft?.(value);
        }
    };

    return (
        <div data-help-topic="sysml-v2" className="v2-field">
            {/* The button stands by the label: the far end of the panel lies under the app's floating tabs. */}
            <div className="v2-type-label">
                <label htmlFor={id}>{label}</label>
                <button type="button" data-help-topic="sysml-v2-libraries" data-testid={testId && `${testId}-open`}
                    title="Show choices" aria-label="Show choices" tabIndex={-1}
                    onMouseDown={event => event.preventDefault()} onClick={() => (open ? close() : openChoices())}>
                    Choose <ChevronDown size={11} aria-hidden="true" />
                </button>
            </div>
            <input ref={input} id={id} data-testid={testId} value={text} autoComplete="off" spellCheck={false}
                role="combobox" aria-expanded={isOpen} aria-controls={isOpen ? `${id}-list` : undefined}
                aria-activedescendant={isOpen && rows[marked] ? `${id}-list-${marked}` : undefined}
                onChange={event => {
                    type(event.target.value);
                    if (!open) show(segment);
                    else { setMarked(-1); setFolded({}); }
                }}
                onBlur={() => { close(); commit(); }}
                onKeyDown={onKeyDown} />
            {open && (
                <TypeList id={`${id}-list`} groups={groups} folded={folded} searching={!!query} marked={marked} loading={!listed} field={input}
                    onFold={(group, wasOpen) => { setFolded(state => ({ ...state, [group]: !wasOpen })); setMarked(-1); }}
                    onPick={choose} onUse={use} />
            )}
        </div>
    );
}
