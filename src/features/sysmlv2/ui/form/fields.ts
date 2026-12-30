/** What every control of a property form shares: its props, how typed text is kept and how an edit is sent once. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ElementForm, EditOp, EditResult, FormField, KernelElement, KernelErrorBody, ChoiceTarget } from '../../client/types';
import type { ModelStore } from '../store';

/** Sends a new value of the field; false when it was refused. */
export type Send = (value: unknown) => Promise<boolean>;

export interface FieldProps {
    field: FormField;
    form: ElementForm;
    store: ModelStore;
    /** `<prefix>-<field>`. */
    testId: string;
    disabled: boolean;
    /** The element of the form (none for one still to be made) and the namespace it is in. */
    element: KernelElement | null;
    scope: KernelElement | null;
    target: ChoiceTarget;
    /** For an element still to be made: the definition chosen for it so far. */
    definedBy?: string;
    send: Send;
}

/**
 * One edit at a time of one value: the same value is not sent again while it is under way, and only the answer of
 * the latest one says what is shown.
 */
export function useCommit(commit: (value: unknown) => Promise<KernelErrorBody | null>) {
    const [error, setError] = useState<KernelErrorBody | null>(null);
    const flying = useRef<string | null>(null);
    const ticket = useRef(0);
    const send: Send = async value => {
        const key = JSON.stringify(value) ?? '';
        if (flying.current === key) return true;
        flying.current = key;
        const mine = ++ticket.current;
        setError(null);
        let refusal: KernelErrorBody | null;
        try {
            refusal = await commit(value);
        } catch (thrown) {
            refusal = { code: '', message: (thrown as Error).message };
        }
        if (mine === ticket.current) {
            flying.current = null;
            setError(refusal);
        }
        return !refusal;
    };
    const clear = useCallback(() => setError(null), []);
    return { error, send, clear };
}

/** The element just made from the panel, whose name is to be typed next. */
export const nameWanted = { id: null as string | null };

/** One kernel edit; a refusal is returned, to be shown where the value was entered. */
export async function applyEdit(store: ModelStore, op: EditOp, done?: (result: EditResult) => void): Promise<KernelErrorBody | null> {
    const selected = store.getState().selectionId;
    const result = await store.edit(op);
    if (result) { done?.(result); return null; }
    const notice = store.getState().notice;
    // Shown at the field instead, as long as that is still there.
    if (notice && store.getState().selectionId === selected) store.dismissNotice();
    return notice ? { code: notice.code ?? '', message: notice.text, reason: notice.reason, fix: notice.fix, field: notice.field }
        : { code: '', message: 'The change was not made.' };
}

/**
 * Text being typed. A new value from the model replaces it only when nothing else is being typed, and the same text
 * is not sent twice. `onCommit` may resolve to false: refused, the text stays.
 */
export function useText(value: string, onCommit: (text: string) => unknown) {
    const [draft, setDraft] = useState(value);
    const base = useRef(value);
    const sent = useRef<string | null>(null);
    const refused = useRef<string | null>(null);
    /** Texts sent and not answered yet. */
    const flying = useRef(0);
    useEffect(() => {
        const old = base.current;
        if (old === value) return;
        const was = sent.current;
        base.current = value;
        // The late answer of an earlier edit: the text under way is newer.
        if (flying.current && was !== null && value !== was) return;
        sent.current = null;
        // What was refused stays refused: leaving the field does not send it again, Enter does.
        setDraft(now => (now === old || now === was ? value : now));
    }, [value]);
    return {
        draft,
        type: (next: string) => { refused.current = null; setDraft(next); },
        commit(next = draft, again = false) {
            if ((next === refused.current && !again) || next === (sent.current ?? value)) return;
            sent.current = next;
            flying.current++;
            void Promise.resolve(onCommit(next)).then(accepted => {
                flying.current--;
                if (accepted === false && sent.current === next) { sent.current = null; refused.current = next; }
            });
        },
        /** True when there was something to take back. */
        reset() {
            const dirty = draft !== value;
            refused.current = null;
            sent.current = null;
            setDraft(value);
            return dirty;
        },
    };
}
