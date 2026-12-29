/** Asks the kernel what setting a text would say, and throws the result away: the model is not touched. */
import { useEffect, useState } from 'react';
import { KernelError } from '../../client/kernelClient';
import type { ChoiceTarget, Diagnostic, KernelErrorBody } from '../../client/types';
import { newErrors, problemKey } from '../problemList';
import type { ModelStore } from '../store';

export const CHECK_PAUSE_MS = 300;

/** `error`: the kernel would refuse the text or finds it wrong. `failed`: it could not be asked. */
export interface Check { state: 'none' | 'checking' | 'ok' | 'error' | 'failed'; message: string }

const NONE: Check = { state: 'none', message: '' };
const words = (item: { message: string; reason?: string; fix?: string }) => [item.message, item.reason, item.fix].filter(Boolean).join(' ');

export function useExpressionCheck({ store, target, field, text, toValue, active }: {
    store: ModelStore;
    target: ChoiceTarget;
    /** The field `set` takes; a part of a composite is put into it by `toValue`. */
    field: string;
    text: string;
    toValue?: (text: string) => unknown;
    /** There is something new to check. */
    active: boolean;
}): Check {
    const [answer, setAnswer] = useState<Check & { text: string }>({ ...NONE, text: '' });
    const id = 'id' in target ? target.id : null;
    useEffect(() => {
        if (!active || !id) return;
        let stale = false;
        const timer = setTimeout(() => {
            const say = (check: Check) => { if (!stale) setAnswer({ ...check, text }); };
            const before: Diagnostic[] = store.getState().diagnostics;
            const set = toValue ? field.split('.')[0] : field;
            const value = toValue ? toValue(text) : text;
            // Other parts of the composite are still missing: there is nothing that could be set.
            if (value === undefined) { say({ state: 'none', message: '' }); return; }
            store.client.edit(store.getState().files, { type: 'set', id, field: set, value }).then(
                result => {
                    const added = new Set(newErrors(before, result.diagnostics ?? [], result.idMap));
                    const wrong = (result.diagnostics ?? []).filter(item => added.has(problemKey(item)));
                    say(wrong.length ? { state: 'error', message: wrong.map(words).join(' ') } : { state: 'ok', message: '' });
                },
                (error: Error) => {
                    const refusal = error instanceof KernelError && error.kind === 'refused' ? (error.body as { error?: KernelErrorBody } | undefined)?.error : undefined;
                    say(refusal ? { state: 'error', message: words(refusal) } : { state: 'failed', message: `This could not be checked: ${error.message}` });
                },
            );
        }, CHECK_PAUSE_MS);
        return () => { stale = true; clearTimeout(timer); };
    }, [store, id, field, text, active]);
    if (!active || !id) return NONE;
    return answer.text === text ? answer : { state: 'checking', message: '' };
}
