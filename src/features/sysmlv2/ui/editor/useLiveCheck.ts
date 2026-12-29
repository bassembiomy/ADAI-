/** Checks the unapplied text while it is typed: after a pause, one request at a time, the newest text wins. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Diagnostic, KernelElement, KernelFile } from '../../client/types';
import type { ModelState, ModelStore } from '../store';

export const PAUSE_MS = 300;

export interface LiveCheck {
    state: 'applied' | 'checking' | 'checked' | 'failed';
    /** The checked text of this file; positions of its diagnostics are only good for it. */
    text: string;
    /** All files. */
    diagnostics: Diagnostic[];
    elements: KernelElement[];
}

/** A textarea holds line feeds only; positions have to count the same text. */
export const lineFeeds = (text: string) => text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;

interface Answer { files: KernelFile[]; method: boolean; diagnostics: Diagnostic[]; elements: KernelElement[] }
interface Request { files: KernelFile[]; method: boolean }

const same = (a: Request, b: Request) => a.method === b.method && a.files.length === b.files.length
    && a.files.every((file, i) => file.path === b.files[i].path && file.text === b.files[i].text);

export function useLiveCheck(store: ModelStore, model: ModelState, file: KernelFile | undefined): LiveCheck {
    const { files, drafts, method } = model;
    const ready = model.status.state === 'ready';
    /** The files with the text of the editor; null while that is the text of the model. */
    const request = useMemo<Request | null>(() => {
        const unapplied = files.map(item => {
            const text = lineFeeds(drafts[item.path]?.value ?? item.text);
            return text !== item.text ? { path: item.path, text } : item;
        });
        return unapplied.some((item, i) => item !== files[i]) ? { files: unapplied, method } : null;
    }, [files, drafts, method]);
    const [answer, setAnswer] = useState<Answer | null>(null);
    const [failed, setFailed] = useState<Request | null>(null);
    const work = useRef<{ wanted: Request | null; timer?: ReturnType<typeof setTimeout>; inFlight: boolean; alive: boolean }>({ wanted: null, inFlight: false, alive: true });

    useEffect(() => {
        const job = work.current;
        job.alive = true;
        return () => { job.alive = false; clearTimeout(job.timer); };
    }, []);

    const current = !!request && !!answer && same(answer, request);

    useEffect(() => {
        const job = work.current;
        clearTimeout(job.timer);
        job.timer = undefined;
        job.wanted = ready && !current ? request : null;
        if (!request) { setAnswer(null); setFailed(null); }
        if (!job.wanted) return;
        const send = () => {
            job.timer = undefined;
            const asked = job.wanted;
            if (!asked || job.inFlight || !job.alive) return;
            job.inFlight = true;
            const done = (apply: () => void) => {
                job.inFlight = false;
                if (!job.alive) return;
                // An answer for older text is dropped; the newer text goes out once its pause is over.
                if (job.wanted && same(job.wanted, asked)) { job.wanted = null; apply(); }
                else if (!job.timer) send();
            };
            store.client.preview(asked.files, asked.method).then(
                reply => done(() => { setAnswer({ ...asked, diagnostics: reply.diagnostics, elements: reply.elements }); setFailed(null); }),
                () => done(() => setFailed(asked)));
        };
        job.timer = setTimeout(send, PAUSE_MS);
    }, [request, current, ready, store]);

    const textOf = (list: KernelFile[]) => list.find(item => item.path === file?.path)?.text;
    if (!request) {
        return {
            state: model.analyzed ? 'applied' : ready || model.status.state === 'starting' ? 'checking' : 'failed',
            text: textOf(model.analyzedFiles) ?? file?.text ?? '', diagnostics: model.diagnostics, elements: model.elements,
        };
    }
    // Until the new answer is there the last one stays; its marks move with the text.
    const last = answer ?? { files: model.analyzedFiles, diagnostics: model.diagnostics, elements: model.elements };
    const state = current ? 'checked' : !ready || (failed && same(failed, request)) ? 'failed' : 'checking';
    return { state, text: textOf(last.files) ?? file?.text ?? '', diagnostics: last.diagnostics, elements: last.elements };
}
