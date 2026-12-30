/** One expression: a text field with prediction and a live check, and Build to put it together by choosing. */
import React, { useId, useRef, useState, useSyncExternalStore } from 'react';
import { Blocks } from 'lucide-react';
import type { ChoiceTarget, FormField, KernelElement } from '../../client/types';
import { completionsAt, type CompletionList } from '../editor/completion';
import { CompletionPopup } from '../editor/editorPopups';
import { useSuggestions } from '../editor/editorSuggest';
import type { ModelStore } from '../store';
import { ExpressionBuilder } from './ExpressionBuilder';
import { useExpressionCheck } from './expressionCheck';
import { useText } from './fields';

export interface ExpressionInputProps {
    store: ModelStore;
    target: ChoiceTarget;
    /** The form field it is, or with a dot the part of one; `/choices` is asked with it. */
    field: string;
    label: string;
    testId: string;
    value: string;
    onCommit: (text: string) => unknown;
    expects?: string;
    place?: FormField['place'];
    disabled?: boolean;
    /** The value only stands in for one that is still to be chosen: Build starts from nothing. */
    standIn?: boolean;
    /** The value of the whole field with this text in it, when the text is only a part of it; undefined while that is incomplete. */
    toValue?: (text: string) => unknown;
}

const NO_ELEMENTS: KernelElement[] = [];

/** What the text editor would predict if the field's text stood at its place in the file. */
function predictAt(store: ModelStore, at: NonNullable<FormField['place']>) {
    return (typed: string, caret: number, library?: KernelElement[]): CompletionList => {
        const { files, elements, kinds } = store.getState();
        const file = files.find(item => item.path === at.file);
        if (!file) return { items: [], libraryQuery: null, auto: false };
        const head = at.start + at.prefix.length;
        const whole = file.text.slice(0, at.start) + at.prefix + typed + at.suffix + file.text.slice(at.end);
        const found = completionsAt(whole, head + caret, { path: at.file, kinds, elements }, library);
        return {
            ...found,
            items: found.items.filter(item => item.start >= head && item.end <= head + typed.length)
                .map(item => ({ ...item, start: item.start - head, end: item.end - head })),
        };
    };
}

export function ExpressionInput({ store, target, field, label, testId, value, onCommit, place, disabled, standIn, toValue }: ExpressionInputProps) {
    const id = useId();
    const input = useRef<HTMLInputElement>(null);
    const build = useRef<HTMLButtonElement>(null);
    const text = useText(value, onCommit);
    const [building, setBuilding] = useState(false);
    /** Read by the blur that opening the builder causes, before the next render. */
    const builderOpen = useRef(false);
    const elements = useSyncExternalStore(store.subscribe, () => (place ? store.getState().elements : NO_ELEMENTS));
    const suggest = useSuggestions({
        area: input, path: place?.file ?? '', readOnly: !place || !!disabled, elements, kinds: store.getState().kinds, store,
        predict: place && predictAt(store, place),
    });
    const check = useExpressionCheck({ store, target, field, toValue, text: text.draft, active: !building && !disabled && text.draft !== value });
    /** A body with parameters is not taken apart. */
    const whole = text.draft.includes('{');

    const accept = (index: number) => {
        const item = suggest.pick(index);
        suggest.close();
        if (!item) return;
        const next = text.draft.slice(0, item.start) + item.insert + text.draft.slice(item.end);
        const [from, to] = item.select ?? [item.insert.length, item.insert.length];
        text.type(next);
        requestAnimationFrame(() => input.current?.setSelectionRange(item.start + from, item.start + to));
    };
    const onKeyDown = (event: React.KeyboardEvent) => {
        const stop = () => { event.preventDefault(); event.stopPropagation(); };
        const open = suggest.current();
        if (event.ctrlKey && event.key === ' ') { stop(); suggest.run(true); return; }
        if (open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { stop(); suggest.move(event.key === 'ArrowDown' ? 1 : -1); return; }
        if (open && (event.key === 'Enter' || event.key === 'Tab')) { stop(); accept(open.index); return; }
        if (event.key === 'Escape') {
            if (open) { stop(); suggest.dismiss(); } else if (text.reset()) stop();
            return;
        }
        if (event.key === 'Enter') { suggest.cancel(); text.commit(undefined, true); }
    };
    /** Leaving the field keeps the text (a click on Build does not leave it); opening the builder does not. */
    const leave = (event: React.FocusEvent, other: HTMLElement | null) => { if (!builderOpen.current && (!other || event.relatedTarget !== other)) text.commit(); };
    const open = () => { builderOpen.current = true; suggest.close(); setBuilding(true); };
    const close = () => {
        builderOpen.current = false;
        setBuilding(false);
        build.current?.focus();
    };

    return (
        <div data-help-topic="sysml-v2" className="v2-field">
            <label htmlFor={id}>{label}</label>
            <div data-help-topic="sysml-v2" className="v2-expression">
                <input ref={input} id={id} data-testid={testId} value={text.draft} disabled={disabled} autoComplete="off" spellCheck={false}
                    role={place ? 'combobox' : undefined} aria-expanded={place ? !!suggest.list : undefined} aria-controls={suggest.list ? `${id}-list` : undefined}
                    aria-activedescendant={suggest.list ? `${id}-list-${suggest.list.index}` : undefined}
                    onChange={event => { text.type(event.target.value); suggest.typed(); }}
                    onBlur={event => { suggest.close(); leave(event, null); }} onKeyDown={onKeyDown} />
                <button ref={build} type="button" className="ui-control v2-button" data-testid={`${testId}-build`} data-help-topic="sysml-v2" aria-label={`Build ${label}`}
                    title={whole ? 'This expression has a body and can only be changed as text.' : 'Put it together by choosing'} disabled={disabled || whole}
                    onMouseDown={event => event.preventDefault()} onClick={open} onBlur={event => leave(event, input.current)}>
                    <Blocks size={12} aria-hidden="true" /> Build
                </button>
            </div>
            {(check.state === 'error' || check.state === 'failed') && (
                <small className={check.state === 'error' ? 'v2-refusal' : 'v2-muted'} role="status" data-testid={testId.replace(/^v2-(field|new)-/, 'v2-check-')}>{check.message}</small>
            )}
            {suggest.list && (
                <CompletionPopup id={`${id}-list`} items={suggest.list.items} index={suggest.list.index} onPick={accept} anchor={() => {
                    const box = input.current?.getBoundingClientRect();
                    return box ? { left: box.left, top: box.top, bottom: box.bottom } : null;
                }} />
            )}
            {building && (
                <ExpressionBuilder store={store} target={target} field={field} label={label} value={standIn && text.draft === value ? '' : text.draft} saved={value} toValue={toValue} onCancel={close}
                    onDone={next => { close(); text.type(next); text.commit(next); }} />
            )}
        </div>
    );
}
