/** The property form of an element, asked for again whenever the files change. */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ElementForm, KernelFile } from '../../client/types';
import type { ModelStore } from '../store';

interface Answer { id: string; files: KernelFile[]; form: ElementForm | null; error: string | null }

/** The old form stays until the answer is there; a late answer is dropped, a form of another element is never shown. */
export function useForm(store: ModelStore, id: string | null): { form: ElementForm | null; stale: boolean; error: string | null } {
    const files = useSyncExternalStore(store.subscribe, () => store.getState().files);
    const [answer, setAnswer] = useState<Answer | null>(null);
    useEffect(() => {
        if (!id || !files.length) return;
        let stale = false;
        store.client.form(files, id).then(
            form => {
                if (stale) return;
                const usable = Array.isArray(form?.sections);
                setAnswer({ id, files, form: usable ? form : null, error: usable ? null : 'The properties of this element could not be read.' });
            },
            (error: Error) => { if (!stale) setAnswer(old => ({ id, files, form: old?.id === id ? old.form : null, error: error.message })); },
        );
        return () => { stale = true; };
    }, [store, files, id]);
    const mine = answer?.id === id ? answer : null;
    return { form: mine?.form ?? null, stale: mine?.files !== files, error: mine?.error ?? null };
}
