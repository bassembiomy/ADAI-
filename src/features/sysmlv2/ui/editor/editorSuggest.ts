/** When the list of predictions is open and what it holds. */
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { KernelElement, KindInfo } from '../../client/types';
import type { ModelStore } from '../store';
import { completionsAt, type Completion, type CompletionList } from './completion';

export interface OpenList { items: Completion[]; index: number; caret: number; text: string; forced: boolean }

const LIBRARY_PAUSE_MS = 150;

export function useSuggestions({ area, path, readOnly, elements, kinds, store, predict }: {
    area: RefObject<HTMLTextAreaElement | HTMLInputElement>; path: string; readOnly: boolean; elements: KernelElement[]; kinds: KindInfo[]; store: ModelStore;
    /** For a field that is only a piece of the file: what is predicted in it. */
    predict?: (text: string, caret: number, library?: KernelElement[]) => CompletionList;
}) {
    const [list, setList] = useState<OpenList | null>(null);
    const memory = useRef({
        list: null as OpenList | null,
        /** Start of the word the list was closed for with Escape. */
        dismissed: null as number | null,
        /** Where typing asked for a list that had nothing to show yet. */
        waiting: null as { caret: number; text: string } | null,
        timer: undefined as ReturnType<typeof setTimeout> | undefined,
        search: undefined as ReturnType<typeof setTimeout> | undefined,
        library: null as { query: string; elements: KernelElement[] } | null,
        /** Changes when the list is closed: later answers of the library are dropped. */
        session: 0,
    }).current;
    const show = (next: OpenList | null) => { memory.list = next; setList(next); };

    const cancel = () => { clearTimeout(memory.timer); memory.timer = undefined; };
    const close = () => {
        cancel();
        clearTimeout(memory.search);
        memory.session++;
        memory.waiting = null;
        show(null);
    };

    const compute = (node: HTMLTextAreaElement | HTMLInputElement) => (predict
        ? predict(node.value, node.selectionStart!, memory.library?.elements)
        : completionsAt(node.value, node.selectionStart!, { path, kinds, elements, quantities: store.getState().quantities }, memory.library?.elements));

    const run = (forced: boolean) => {
        cancel();
        const node = area.current;
        if (!node || readOnly || node.selectionStart !== node.selectionEnd) return close();
        const caret = node.selectionStart!, text = node.value;
        const result = compute(node);
        const wanted = forced || result.auto;
        if (!forced && memory.dismissed === (result.items[0]?.start ?? caret)) return close();
        const previous = memory.list;
        const chosen = previous?.items[previous.index];
        const kept = result.items.findIndex(item => item.label === chosen?.label && item.detail === chosen.detail);
        show(wanted && result.items.length ? { items: result.items, index: Math.max(0, kept), caret, text, forced } : null);
        // Also where nothing opens yet: the model may only learn with the next check that a list is expected here.
        memory.waiting = { caret, text };
        clearTimeout(memory.search);
        const query = result.libraryQuery;
        if (!wanted || query === null || memory.library?.query === query) return;
        const session = memory.session;
        memory.search = setTimeout(() => {
            store.client.searchLibrary(query, undefined, 50).then(reply => {
                if (session !== memory.session || node.value !== text || node.selectionStart !== caret) return;
                memory.library = { query, elements: reply.elements };
                run(forced);
            }, () => { /* the model alone predicts */ });
        }, LIBRARY_PAUSE_MS);
    };

    // A new check can know more than the one the list was made from.
    useEffect(() => {
        const node = area.current;
        const { waiting } = memory;
        if (node && waiting && node.value === waiting.text && node.selectionStart === waiting.caret && document.activeElement === node) run(!!memory.list?.forced);
    }, [elements]);
    useEffect(() => () => { cancel(); clearTimeout(memory.search); memory.session++; }, []);

    return {
        list,
        current: () => memory.list,
        pending: () => memory.timer !== undefined,
        cancel,
        close,
        run,
        /** After an input of the user; the caret has its final place only after the event. */
        typed() {
            cancel();
            memory.timer = setTimeout(() => run(false), 0);
        },
        /** Closed until another word is begun. */
        dismiss() {
            const open = memory.list;
            if (open) memory.dismissed = open.items[open.index].start;
            close();
        },
        /** The text was not just typed on: an earlier Escape no longer counts. */
        forget() { memory.dismissed = null; },
        move(step: number) {
            const open = memory.list;
            if (open) show({ ...open, index: (open.index + step + open.items.length) % open.items.length });
        },
        /** The entry to insert, made for the text as it is now. */
        pick(index: number): Completion | null {
            const open = memory.list;
            const node = area.current;
            if (!open || !node) return null;
            const item = open.items[index];
            if (node.value === open.text && node.selectionStart === open.caret) return item;
            return compute(node).items.find(other => other.label === item.label && other.detail === item.detail) ?? null;
        },
    };
}
