/** One expression: a text field with prediction and a live check, and Build to put it together by choosing. */
import React, { useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { Blocks, ChevronDown } from 'lucide-react';
import type { ChoiceTarget, FormField, KernelElement } from '../../client/types';
import type { Choice } from '../editor/expected';
import { completionsAt, match, type Completion, type CompletionList } from '../editor/completion';
import { CompletionPopup } from '../editor/editorPopups';
import { useSuggestions } from '../editor/editorSuggest';
import type { ModelStore } from '../store';
import { ExpressionBuilder } from './ExpressionBuilder';
import { useExpressionCheck } from './expressionCheck';
import { ChoiceList } from './FeaturePicker';
import { useText } from './fields';
import { standInPlace } from './standInPlace';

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
    /** The definition chosen for a value still to be made, and what a step sets: for where the form names no place. */
    type?: string;
    assigned?: string;
    /** The type of the subject a requirement still to be made gets: its features are predicted. */
    subject?: string;
    /** Every change of the text, before it is sent. */
    onDraft?: (text: string) => void;
    /** In a row of a list: the input alone, called by `label`. */
    compact?: boolean;
    /** The value only stands in for one that is still to be chosen: Build starts from nothing. */
    standIn?: boolean;
    /** The value of the whole field with this text in it, when the text is only a part of it; undefined while that is incomplete. */
    toValue?: (text: string) => unknown;
}

/** A number with its unit, either of them: all that choosing a unit keeps. */
const QUANTITY = /^\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)?\s*(\[[^\]]*\])?\s*$/;

/** What the text editor would predict if the field's text stood at its place in the file. */
function predictAt(store: ModelStore, at: NonNullable<FormField['place']>) {
    return (typed: string, caret: number, library?: KernelElement[]): CompletionList => {
        const { files, elements, kinds, quantities } = store.getState();
        const text = at.text ?? files.find(item => item.path === at.file)?.text;
        if (text === undefined) return { items: [], libraryQuery: null, auto: false };
        const head = at.start + at.prefix.length;
        const whole = text.slice(0, at.start) + at.prefix + typed + at.suffix + text.slice(at.end);
        const found = completionsAt(whole, head + caret, { path: at.file, kinds, elements, quantities }, library);
        return {
            ...found,
            // Enter in a field that was emptied takes the value away; it does not take the first of a list.
            auto: found.auto && !!typed.trim(),
            items: found.items.filter(item => item.start >= head && item.end <= head + typed.length)
                .map(item => ({ ...item, start: item.start - head, end: item.end - head })),
        };
    };
}

/** Of what the place expects, what can be chosen: values, and units; for a subject the usages that fit it. */
function placeChoices(items: Completion[], subject = false): Choice[] {
    return items.flatMap((item): Choice[] => {
        if (!item.expected || item.insert === '""') return [];
        if (subject && item.kind === 'feature') return [{ insert: item.insert, name: item.insert, of: 'the subject' }];
        if (item.kind === 'value') return [{ insert: item.insert, name: item.insert.split('::').pop()!, of: item.of ?? '' }];
        if (item.kind !== 'unit') return [];
        return [{ insert: item.insert.replace(/^0 \[(.*)\]$/, '$1'), name: item.label.replace(/^0 \[(.*)\]$/, '$1'), of: item.of ?? '', detail: item.detail, unit: true }];
    });
}

export function ExpressionInput({ store, target, field, label, testId, value, onCommit, expects, place, disabled, type, assigned, subject, onDraft, compact, standIn, toValue }: ExpressionInputProps) {
    const id = useId();
    const input = useRef<HTMLInputElement>(null);
    const build = useRef<HTMLButtonElement>(null);
    const text = useText(value, onCommit);
    const [building, setBuilding] = useState(false);
    /** Read by the blur that opening the builder causes, before the next render. */
    const builderOpen = useRef(false);
    /** The marked row while the values are listed; -1: none. */
    const [marked, setMarked] = useState<number | null>(null);
    const elements = useSyncExternalStore(store.subscribe, () => store.getState().elements);
    const files = useSyncExternalStore(store.subscribe, () => store.getState().files);
    const quantities = useSyncExternalStore(store.subscribe, () => store.getState().quantities);
    const at = useMemo(() => place ?? standInPlace({ target, field, expects, type, assigned, subject, elements, files, kinds: store.getState().kinds }),
        [place, JSON.stringify(target), field, expects, type, assigned, subject, elements, files]);
    const choices = useMemo(() => (at ? placeChoices(predictAt(store, at)('', 0).items, expects === 'feature') : []), [at, quantities, expects]);
    const suggest = useSuggestions({
        area: input, path: at?.file ?? '', readOnly: !at || !!disabled, elements, kinds: store.getState().kinds, store,
        predict: at ? predictAt(store, at) : undefined,
    });
    /** The number and the unit of the field, when it holds no more than that. */
    const units = !!choices[0]?.unit;
    const quantity = QUANTITY.exec(text.draft);
    const listed = units && !quantity ? [] : choices;
    const what = `${units ? 'units' : 'values'} of ${choices[0]?.of}`;
    const check = useExpressionCheck({ store, target, field, toValue, text: text.draft, active: !building && !disabled && text.draft !== value });
    /** A body with parameters is not taken apart. */
    const whole = text.draft.includes('{');

    const write = (next: string) => { text.type(next); onDraft?.(next); };

    const accept = (index: number) => {
        const item = suggest.pick(index);
        suggest.close();
        if (!item) return;
        const next = text.draft.slice(0, item.start) + item.insert + text.draft.slice(item.end);
        const [from, to] = item.select ?? [item.insert.length, item.insert.length];
        // At once: a key may follow before the next frame.
        flushSync(() => write(next));
        input.current?.setSelectionRange(item.start + from, item.start + to);
        // Behind a sign the next operand is wanted at once.
        if (item.insert.endsWith(' ')) suggest.typed();
    };
    const listChoices = () => {
        suggest.close();
        input.current?.focus();
        setMarked(listed.findIndex(item => (item.unit ? quantity?.[2] === `[${item.insert}]` : item.insert === text.draft.trim())));
    };
    const choose = (item: Choice) => {
        setMarked(null);
        const number = item.unit ? quantity?.[1] : undefined;
        const next = item.unit ? `${number ?? 0} [${item.insert}]` : item.insert;
        // A unit alone is not a value: the number is still to be typed.
        if (item.unit && !number) {
            flushSync(() => write(next));
            input.current?.setSelectionRange(0, 1);
        } else {
            write(next);
            text.commit(next);
        }
    };
    const onKeyDown = (event: React.KeyboardEvent) => {
        const stop = () => { event.preventDefault(); event.stopPropagation(); };
        const open = suggest.current();
        if (marked !== null) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { stop(); setMarked(Math.max(0, Math.min(listed.length - 1, marked + (event.key === 'ArrowDown' ? 1 : -1)))); return; }
            if (event.key === 'Escape') { stop(); setMarked(null); return; }
            if (event.key === 'Enter' && listed[marked]) { stop(); choose(listed[marked]); return; }
        } else if (event.key === 'ArrowDown' && !open && listed.length) { stop(); listChoices(); return; }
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
    const open = () => { builderOpen.current = true; suggest.close(); setMarked(null); setBuilding(true); };
    const close = () => {
        builderOpen.current = false;
        setBuilding(false);
        build.current?.focus();
    };

    return (
        <div data-help-topic="sysml-v2" className="v2-field">
            {compact ? null : listed.length ? (
                <div className="v2-type-label">
                    <label htmlFor={id}>{label}</label>
                    <button type="button" data-testid={`${testId}-open`} data-help-topic="sysml-v2" title={`Show the ${what}`} aria-label={`Show the ${what}`} tabIndex={-1} disabled={disabled}
                        onMouseDown={event => event.preventDefault()} onClick={() => (marked === null ? listChoices() : setMarked(null))}>
                        Choose <ChevronDown size={11} aria-hidden="true" />
                    </button>
                </div>
            ) : <label htmlFor={id}>{label}</label>}
            <div data-help-topic="sysml-v2" className="v2-expression">
                <input ref={input} id={id} data-testid={testId} value={text.draft} disabled={disabled} autoComplete="off" spellCheck={false}
                    role={at ? 'combobox' : undefined} aria-expanded={at ? !!suggest.list || marked !== null : undefined} aria-label={compact ? label : undefined}
                    aria-controls={suggest.list ? `${id}-list` : marked !== null ? `${id}-choices` : undefined}
                    aria-activedescendant={suggest.list ? `${id}-list-${suggest.list.index}` : marked !== null && marked >= 0 ? `${id}-choices-${marked}` : undefined}
                    onChange={event => { setMarked(null); write(event.target.value); suggest.typed(); }}
                    onBlur={event => { suggest.close(); setMarked(null); leave(event, null); }} onKeyDown={onKeyDown} />
                {!compact && (
                    <button ref={build} type="button" className="ui-control v2-button" data-testid={`${testId}-build`} data-help-topic="sysml-v2" aria-label={`Build ${label}`}
                        title={whole ? 'This expression has a body and can only be changed as text.' : 'Put it together by choosing'} disabled={disabled || whole}
                        onMouseDown={event => event.preventDefault()} onClick={open} onBlur={event => leave(event, input.current)}>
                        <Blocks size={12} aria-hidden="true" /> Build
                    </button>
                )}
            </div>
            {(check.state === 'error' || check.state === 'failed') && (
                <small className={check.state === 'error' ? 'v2-refusal' : 'v2-muted'} role="status" data-testid={testId.replace(/^v2-(field|new|quick)-/, 'v2-check-')}>{check.message}</small>
            )}
            {suggest.list && (
                <CompletionPopup id={`${id}-list`} items={suggest.list.items} index={suggest.list.index} onPick={accept} anchor={() => {
                    const box = input.current?.getBoundingClientRect();
                    return box ? { left: box.left, top: box.top, bottom: box.bottom } : null;
                }} />
            )}
            {marked !== null && (
                <ChoiceList id={`${id}-choices`} field={input} marked={marked}>
                    <p className="v2-type-note">{what.charAt(0).toUpperCase() + what.slice(1)}</p>
                    {listed.map((item, index) => (
                        <div key={item.insert} data-help-topic="sysml-v2" className="v2-choice">
                            <div id={`${id}-choices-${index}`} role="option" aria-selected={index === marked} data-help-topic="sysml-v2" title={item.insert} onClick={() => choose(item)}>
                                <span className="v2-type-name">{item.name}</span>
                                {item.detail && <span className="v2-type-detail">{item.detail}</span>}
                            </div>
                        </div>
                    ))}
                </ChoiceList>
            )}
            {building && (
                <ExpressionBuilder store={store} target={target} field={field} label={label} value={standIn && text.draft === value ? '' : text.draft} saved={value} toValue={toValue} onCancel={close}
                    unitFor={at ? before => placeChoices(predictAt(store, at)(before, before.length).items).find(item => item.unit)?.insert : undefined}
                    onDone={next => { close(); write(next); text.commit(next); }} />
            )}
        </div>
    );
}
