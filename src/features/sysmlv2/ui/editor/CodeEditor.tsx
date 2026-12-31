/** The text while it is typed: colours, zigzag lines, explanations, predictions and typing help over a plain textarea. */
import React, { useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { KernelElement, KindInfo, Repair } from '../../client/types';
import type { ModelStore } from '../store';
import { repairedText, type TextMark } from './marks';
import { typedAt, typingHelp, type TextChange } from './editorKeys';
import { drawnMarks, LINE_HEIGHT, lineOf, LineNumbers, PADDING, TextLayer, useTextLines, visibleLines } from './editorLayer';
import { CompletionPopup, MarkCard, type Anchor } from './editorPopups';
import { useSuggestions } from './editorSuggest';
import { afterEdit, nextPlace, pendingOf, type Pending } from './placeholders';

const HOVER_MS = 300;

/** Opened by the pointer, or by a key with the caret at `caret`. */
interface Card { at: number; caret: number | null }

export interface CodeEditorProps {
    area: RefObject<HTMLTextAreaElement>;
    path: string;
    value: string;
    readOnly: boolean;
    onChange: (value: string) => void;
    onSave: () => void;
    /** Lets a button outside repair the text as the card does. */
    repairs: RefObject<((repair: Repair) => void) | null>;
    /** Marks of this file, in offsets of `value`. */
    marks: TextMark[];
    /** True while the repairs of the diagnostics still fit `value`. */
    repairable: boolean;
    elements: KernelElement[];
    kinds: KindInfo[];
    store: ModelStore;
}

/** Changes `value` as typing would, so that Ctrl+Z takes it back. */
export function changeText(node: HTMLTextAreaElement, change: TextChange, onChange: (value: string) => void) {
    node.focus();
    if (change.end > change.start || change.text) {
        node.setSelectionRange(change.start, change.end);
        if (!document.execCommand?.(change.text ? 'insertText' : 'delete', false, change.text)) {
            node.setRangeText(change.text, change.start, change.end, 'end');
            onChange(node.value);
        }
    }
    node.setSelectionRange(...change.select);
}

/** A repair as one change, from its first to its last edit. */
export function repairChange(value: string, repair: Repair): TextChange {
    const start = Math.min(...repair.edits.map(edit => edit.start));
    const end = Math.max(...repair.edits.map(edit => edit.end));
    const fixed = repairedText(value, repair);
    const text = fixed.slice(start, fixed.length - (value.length - end));
    return { start, end, text, select: [start + text.length, start + text.length] };
}

export function CodeEditor({ area, path, value, readOnly, onChange, onSave, repairs, marks, repairable, elements, kinds, store }: CodeEditorProps) {
    const id = useId();
    const layer = useRef<HTMLDivElement>(null);
    const numbers = useRef<HTMLDivElement>(null);
    const [view, setView] = useState({ top: 0, left: 0, width: 0, height: 0 });
    const [card, setCard] = useState<Card | null>(null);
    const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    /** Set while this component inserts text: that is not typing. */
    const quiet = useRef(false);
    const pending = useRef<Pending | null>(null);
    const suggest = useSuggestions({ area, path, readOnly, elements, kinds, store, placeholder: () => pending.current?.at ?? null });

    const lines = useTextLines(value, path);
    const drawn = useMemo(() => drawnMarks(marks), [marks]);
    const errorLines = useMemo(() => new Set(marks.filter(mark => mark.severity === 'error').map(mark => lineOf(lines.starts, mark.start))), [marks, lines]);
    const shown = visibleLines(lines.starts.length, view.top, view.height);

    /** Puts the layer and the numbers where the textarea has scrolled its text. */
    const follow = () => {
        const node = area.current;
        if (!node) return;
        const next = { top: node.scrollTop, left: node.scrollLeft, width: node.clientWidth, height: node.clientHeight };
        if (layer.current) layer.current.style.transform = `translate(${-next.left}px, ${-next.top}px)`;
        if (numbers.current) numbers.current.style.transform = `translateY(${-next.top}px)`;
        setView(old => old.top === next.top && old.left === next.left && old.width === next.width && old.height === next.height ? old : next);
    };
    useLayoutEffect(follow);
    useLayoutEffect(() => {
        const node = area.current;
        if (!node || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(follow);
        observer.observe(node);
        return () => { observer.disconnect(); clearTimeout(hover.current); };
    }, []);

    /** Where a position of the text is in the window, measured in the layer (tabs have their own width). */
    const anchorOf = (offset: number): Anchor | null => {
        const line = lineOf(lines.starts, offset);
        const row = layer.current?.querySelector(`[data-line="${line}"]`);
        if (!row) return null;
        const box = row.getBoundingClientRect();
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        let rest = offset - lines.starts[line];
        for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
            if (rest <= text.length) {
                const range = document.createRange();
                range.setStart(text, rest);
                const caret = range.getBoundingClientRect?.();
                return { left: caret?.left ?? box.left, top: box.top, bottom: box.bottom };
            }
            rest -= text.length;
        }
        return { left: box.left, top: box.top, bottom: box.bottom };
    };

    const change = (next: TextChange) => {
        quiet.current = true;
        changeText(area.current!, next, onChange);
        quiet.current = false;
    };
    const accept = (index: number) => {
        const item = suggest.pick(index);
        suggest.close();
        if (!item) return;
        const [from, to] = item.select ?? [item.insert.length, item.insert.length];
        const next = item.places ? pendingOf(item.places, item.start) : nextPlace(pending.current, item.start, item.end, item.insert.length);
        pending.current = null;
        change({ start: item.start, end: item.end, text: item.insert, select: [item.start + from, item.start + to] });
        pending.current = next;
        if (next) area.current!.setSelectionRange(...next.at);
        // Behind a sign the next operand is wanted at once, and so is what stands open.
        if (next || item.again || item.insert.endsWith(' ')) suggest.typed();
    };

    const repair = (offered: Repair) => {
        pending.current = null;
        setCard(null);
        suggest.close();
        change(repairChange(value, offered));
    };
    useImperativeHandle(repairs, () => repair);

    const cardMarks = card ? marks.filter(mark => mark.start <= card.at && card.at <= mark.end) : [];
    const openCard = (offset: number) => {
        const found = marks.find(mark => mark.start <= offset && offset <= mark.end);
        setCard(found ? { at: offset, caret: offset } : null);
    };
    /** F8: the next (or previous) error, brought into sight and explained. */
    const goError = (back: boolean) => {
        const node = area.current!;
        const errors = marks.filter(mark => mark.severity === 'error').sort((a, b) => a.start - b.start);
        if (!errors.length) return;
        const from = node.selectionStart;
        const found = back ? [...errors].reverse().find(mark => mark.start < from) ?? errors.at(-1)! : errors.find(mark => mark.start > from) ?? errors[0];
        node.setSelectionRange(found.start, found.start);
        const top = PADDING + lineOf(lines.starts, found.start) * LINE_HEIGHT;
        if (top < node.scrollTop || top + LINE_HEIGHT > node.scrollTop + node.clientHeight) node.scrollTop = Math.max(0, top - node.clientHeight / 2);
        setCard({ at: found.start, caret: found.start });
        follow();
    };

    // A card opened by a key may belong to a place far to the right.
    useLayoutEffect(() => {
        const node = area.current;
        if (!node || !card || card.caret === null) return;
        const at = anchorOf(card.at);
        const box = node.getBoundingClientRect();
        if (!at || (at.left >= box.left && at.left <= box.right - 40)) return;
        node.scrollLeft += at.left - box.left - box.width / 2;
        follow();
    }, [card]);

    /** The mark under the pointer; the textarea lies on top, so its rectangles are compared. */
    const markAt = (x: number, y: number) => {
        for (const node of layer.current?.querySelectorAll<HTMLElement>('[data-mark]') ?? []) {
            for (const box of node.getClientRects()) {
                if (x >= box.left && x <= box.right && y >= box.top - 3 && y <= box.bottom + 3) return drawn[Number(node.dataset.mark)];
            }
        }
        return null;
    };
    const leave = () => {
        clearTimeout(hover.current);
        hover.current = setTimeout(() => setCard(open => open?.caret === null ? null : open), HOVER_MS);
    };
    const point = (event: React.MouseEvent) => {
        const { clientX, clientY, buttons } = event;
        clearTimeout(hover.current);
        if (buttons) return;
        hover.current = setTimeout(() => {
            const found = markAt(clientX, clientY);
            if (found) setCard({ at: found.start, caret: null });
            else leave();
        }, HOVER_MS);
    };

    const keyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        const node = event.currentTarget;
        const { key, shiftKey } = event;
        const command = event.ctrlKey || event.metaKey;
        const stop = () => { event.preventDefault(); event.stopPropagation(); };
        if (event.nativeEvent.isComposing) return;
        if (command && key === 's') { stop(); onSave(); return; }
        if (key === 'F8') { stop(); suggest.close(); goError(shiftKey); return; }
        if (command && key === '.') { stop(); suggest.close(); openCard(node.selectionStart); return; }
        if (key === 'Escape') {
            pending.current = null;
            if (suggest.current() || card) stop();
            if (suggest.current()) suggest.dismiss();
            else { suggest.cancel(); setCard(null); }
            return;
        }
        if (readOnly) return;
        if (event.ctrlKey && key === ' ') { stop(); setCard(null); suggest.run(true); return; }
        const plain = !command && !event.altKey && !shiftKey;
        if (suggest.current() && suggest.pending() && (key === 'Enter' || key === 'Tab' || key.startsWith('Arrow'))) suggest.run(false);
        const open = suggest.current();
        if (open && plain) {
            if (key === 'ArrowDown' || key === 'ArrowUp') { stop(); suggest.move(key === 'ArrowDown' ? 1 : -1); return; }
            if (key === 'Enter' || key === 'Tab') { stop(); accept(open.index); return; }
        }
        if (key === 'Enter' || key === 'Tab' || key.startsWith('Arrow')) suggest.cancel();
        // AltGr writes brackets on many keyboards and arrives as Ctrl+Alt.
        if (event.metaKey || (event.ctrlKey && !event.altKey) || (key === 'Enter' && shiftKey)) return;
        const help = typingHelp(key, shiftKey, node.value, node.selectionStart, node.selectionEnd);
        if (!help) return;
        event.preventDefault();
        suggest.close();
        setCard(null);
        pending.current = null;
        change(help);
        // A bracket is typed text too: after `[` the units are offered.
        if (key === '[') suggest.typed();
    };

    const input = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
        const node = event.currentTarget;
        const next = node.value;
        onChange(next);
        if (quiet.current) return;
        pending.current = afterEdit(pending.current, value, next);
        setCard(null);
        if (!typedAt(value, next, node.selectionStart)) suggest.forget();
        const { inputType, data } = event.nativeEvent as InputEvent;
        // Pasted, dropped or restored text asks for nothing.
        const typing = !inputType || inputType.startsWith('delete') || inputType === 'insertCompositionText' || (inputType === 'insertText' && (data?.length ?? 0) <= 2);
        if (typing && !readOnly) suggest.typed();
        else suggest.close();
    };

    const caretMoved = () => {
        const node = area.current!;
        const open = suggest.current();
        // A placeholder is left behind once the caret moves away from it.
        const at = pending.current?.at;
        if (at && (node.selectionStart < at[0] || node.selectionEnd > at[1])) pending.current = null;
        if (open && !suggest.pending() && (node.selectionStart !== open.caret || node.selectionEnd !== open.end)) suggest.close();
        setCard(was => was && was.caret !== null && was.caret !== node.selectionStart ? null : was);
    };

    const scrolled = () => {
        follow();
        clearTimeout(hover.current);
        const node = area.current!;
        // A card stays only while the place it explains is in sight.
        const at = card && card.caret !== null ? anchorOf(card.at) : null;
        const box = node.getBoundingClientRect();
        if (card && (!at || (box.height && (at.bottom < box.top || at.top > box.bottom || at.left < box.left || at.left > box.right)))) setCard(null);
        const open = suggest.current();
        if (!open) return;
        const top = PADDING + lineOf(lines.starts, open.caret) * LINE_HEIGHT - node.scrollTop;
        if (node.clientHeight && (top < -LINE_HEIGHT || top > node.clientHeight)) suggest.close();
    };

    const list = suggest.list;
    const gutterWidth = `max(44px, calc(${String(lines.starts.length).length}ch + 14px))`;
    return (
        <div data-help-topic="sysml-v2-text" className="v2-code">
            <div className="v2-gutter" aria-hidden="true" style={{ width: gutterWidth }}>
                <div ref={numbers}><LineNumbers shown={shown} errors={errorLines} /></div>
            </div>
            <div className="v2-area">
                <pre className="v2-layer" aria-hidden="true" style={view.width ? { width: view.width, height: view.height } : undefined}>
                    <div ref={layer}><TextLayer value={value} lines={lines} shown={shown} marks={drawn} /></div>
                </pre>
                <textarea ref={area} data-testid="v2-text-editor" aria-label="SysML v2 text" spellCheck={false} wrap="off" value={value} readOnly={readOnly}
                    autoCapitalize="off" autoComplete="off" autoCorrect="off"
                    aria-autocomplete="list" aria-expanded={!!list} aria-controls={list ? id : undefined} aria-activedescendant={list ? `${id}-${list.index}` : undefined}
                    onChange={input} onKeyDown={keyDown} onSelect={caretMoved} onScroll={scrolled} onMouseMove={point} onMouseLeave={leave}
                    onMouseDown={() => { clearTimeout(hover.current); setCard(null); }}
                    onClick={caretMoved} onKeyUp={caretMoved}
                    onBlur={() => { suggest.close(); setCard(null); }} />
            </div>
            {list && <CompletionPopup id={id} items={list.items} index={list.index} anchor={() => anchorOf(list.items[list.index].start)} onPick={accept} />}
            {!list && cardMarks.length > 0 && (
                <MarkCard diagnostics={cardMarks.map(mark => mark.diagnostic)} anchor={() => anchorOf(cardMarks[0].start)}
                    blocked={offered => readOnly || !repairable || offered.edits[0].file !== path}
                    onRepair={repair}
                    onPointer={inside => { if (inside) clearTimeout(hover.current); else leave(); }} />
            )}
        </div>
    );
}
