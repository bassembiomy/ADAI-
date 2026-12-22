/**
 * One shared view of the v2 model for the explorer and the workspace. The text files are the model: the store
 * only caches what the kernel answered for them and never stores anything the kernel did not return.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { kernelClient, KernelError, type KernelClient } from '../client/kernelClient';
import type { Diagnostic, EditOp, EditResult, KernelElement, KernelFile, KernelStatus, KindInfo } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';

export type WorkspaceTab = 'diagram' | 'text' | 'matrix' | 'thread' | 'cm';

export interface Notice { text: string; diagnostics: Diagnostic[]; code?: string; references?: unknown[] }

export interface ModelState {
    files: KernelFile[];
    elements: KernelElement[];
    byId: Map<string, KernelElement>;
    diagnostics: Diagnostic[];
    kinds: KindInfo[];
    status: KernelStatus;
    busy: boolean;
    /** True once the current files have been analyzed. */
    analyzed: boolean;
    notice: Notice | null;
    canUndo: boolean;
    canRedo: boolean;
    selectionId: string | null;
    viewId: string | null;
    tab: WorkspaceTab;
    /** Text editor jump request. */
    reveal: { file: string; start: number; end: number; seq: number } | null;
    /** Element whose impact was requested from the explorer. */
    impactId: string | null;
}

export interface ModelStoreOptions { debounceMs?: number }

export function createModelStore(client: KernelClient, options: ModelStoreOptions = {}) {
    const debounceMs = options.debounceMs ?? 250;
    let state: ModelState = {
        files: [], elements: [], byId: new Map(), diagnostics: [], kinds: [], status: { state: 'starting' }, busy: false,
        analyzed: false, notice: null, canUndo: false, canRedo: false, selectionId: null, viewId: null, tab: 'diagram', reveal: null, impactId: null,
    };
    const listeners = new Set<() => void>();
    const set = (patch: Partial<ModelState>) => {
        state = { ...state, ...patch };
        listeners.forEach(listener => listener());
    };
    let emit: SysmlV2HostProps['onProjectChange'] | null = null;
    let seenHostFiles: KernelFile[] | null = null;
    /** `idMap` (old id to new id) is what the edit did to element ids, so layouts can follow them back and forth. */
    type Step = { files: KernelFile[]; idMap?: Record<string, string> };
    let past: Step[] = [];
    let future: Step[] = [];
    /** Bumped whenever the files change; answers computed for older files are dropped. */
    let revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let queue: Promise<unknown> = Promise.resolve();
    let reveals = 0;
    let connecting = false;

    const fail = (error: unknown) => {
        if (error instanceof KernelError) {
            if (error.kind === 'cancelled') return;
            if (error.kind === 'kernel-missing' || error.kind === 'java-missing' || error.kind === 'unavailable') {
                set({ status: { state: 'unavailable', reason: error.kind === 'unavailable' ? 'no-host' : error.kind, message: error.message } });
                return;
            }
            const body = error.body as { references?: unknown[]; error?: { references?: unknown[] } } | undefined;
            set({ notice: { text: error.message, diagnostics: error.diagnostics, code: error.code, references: body?.references ?? body?.error?.references } });
            return;
        }
        set({ notice: { text: (error as Error).message, diagnostics: [] } });
    };

    const applyModel = (elements: KernelElement[], diagnostics: Diagnostic[]) => {
        const byId = new Map(elements.map(element => [element.id, element]));
        set({
            elements, byId, diagnostics, analyzed: true,
            selectionId: state.selectionId && byId.has(state.selectionId) ? state.selectionId : null,
            viewId: state.viewId && byId.has(state.viewId) ? state.viewId : null,
        });
    };

    async function analyzeNow() {
        const mine = revision;
        try {
            const result = await client.analyze(state.files);
            if (mine !== revision) return;
            applyModel(result.elements, result.diagnostics);
        } catch (error) {
            if (mine === revision) fail(error);
        }
    }

    function scheduleAnalyze() {
        clearTimeout(timer);
        if (state.status.state !== 'ready') return;
        timer = setTimeout(() => { void analyzeNow(); }, debounceMs);
    }

    /** Stores new files in the project and in the cache; layouts and selection follow renamed ids. */
    function commit(files: KernelFile[], idMap?: Record<string, string>) {
        revision++;
        // Nested diagram symbols are keyed `owner/child`.
        const moved = (id: string) => idMap ? id.split('/').map(part => idMap[part] ?? part).join('/') : id;
        set({
            files, canUndo: past.length > 0, canRedo: future.length > 0,
            selectionId: state.selectionId && moved(state.selectionId), viewId: state.viewId && moved(state.viewId),
        });
        emit?.(project => ({
            ...project, files,
            layouts: idMap ? Object.fromEntries(Object.entries(project.layouts).map(([view, boxes]) =>
                [moved(view), Object.fromEntries(Object.entries(boxes).map(([id, box]) => [moved(id), box]))])) : project.layouts,
        }));
    }

    const inverse = (idMap?: Record<string, string>) => idMap && Object.fromEntries(Object.entries(idMap).map(([from, to]) => [to, from]));

    const store = {
        client,
        getState: () => state,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        async connect() {
            if (connecting) return;
            connecting = true;
            try {
                const status = await client.refreshStatus();
                set({ status });
                if (status.state === 'ready') {
                    set({ kinds: await client.kinds() });
                    await analyzeNow();
                } else if (status.state === 'starting') {
                    setTimeout(() => { void store.connect(); }, 1000);
                }
            } catch (error) {
                fail(error);
            } finally {
                connecting = false;
            }
        },
        /** Called by every consumer with what the host currently holds. */
        sync(host: SysmlV2HostProps) {
            emit = host.onProjectChange;
            const files = host.project.files;
            if (files === seenHostFiles) return;
            seenHostFiles = files;
            if (files === state.files) return;
            // A project was opened, created or changed outside this editor: its history does not apply.
            past = [];
            future = [];
            revision++;
            set({ files, elements: [], byId: new Map(), diagnostics: [], analyzed: false, notice: null, canUndo: false, canRedo: false, selectionId: null, viewId: null });
            scheduleAnalyze();
        },
        /** Applies one kernel edit. Resolves to null when it was refused. `history: false` for derived text. */
        edit(op: EditOp, { history = true }: { history?: boolean } = {}): Promise<EditResult | null> {
            const run = async (): Promise<EditResult | null> => {
                const base = state.files;
                const mine = revision;
                set({ busy: true, notice: null });
                try {
                    const result = await client.edit(base, op);
                    if (mine !== revision) return null;
                    if (history) past = [...past.slice(-99), { files: base, idMap: result.idMap }];
                    future = [];
                    clearTimeout(timer);
                    commit(result.files, result.idMap);
                    applyModel(result.elements, result.diagnostics);
                    return result;
                } catch (error) {
                    fail(error);
                    return null;
                } finally {
                    set({ busy: false });
                }
            };
            const next = queue.then(run, run);
            queue = next;
            return next;
        },
        undo() {
            const previous = past.pop();
            if (!previous) return;
            future.push({ files: state.files, idMap: previous.idMap });
            commit(previous.files, inverse(previous.idMap));
            scheduleAnalyze();
        },
        redo() {
            const next = future.pop();
            if (!next) return;
            past.push({ files: state.files, idMap: next.idMap });
            commit(next.files, next.idMap);
            scheduleAnalyze();
        },
        select: (selectionId: string | null) => set({ selectionId }),
        openView: (viewId: string | null) => set({ viewId, tab: 'diagram' }),
        setTab: (tab: WorkspaceTab) => set({ tab }),
        goToText(element: { file: string; range: { start: number; end: number }; nameRange?: { start: number; end: number } | null }) {
            const range = element.nameRange ?? element.range;
            set({ tab: 'text', reveal: { file: element.file, start: range.start, end: range.end, seq: ++reveals } });
        },
        showImpact: (impactId: string) => set({ impactId, tab: 'thread' }),
        dismissNotice: () => set({ notice: null }),
        notify: (text: string) => set({ notice: { text, diagnostics: [] } }),
        report: fail,
    };
    return store;
}

export type ModelStore = ReturnType<typeof createModelStore>;

let shared: ModelStore | null = null;
export const sharedModelStore = (): ModelStore => (shared ??= createModelStore(kernelClient()));

export function useSysmlV2Model(host: SysmlV2HostProps, store: ModelStore = sharedModelStore()) {
    const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
    const hostRef = useRef(host);
    hostRef.current = host;
    useEffect(() => { store.sync(hostRef.current); }, [store, host.project.files]);
    useEffect(() => {
        if (store.getState().status.state !== 'ready') void store.connect();
    }, [store]);
    const edit = useCallback((op: EditOp) => store.edit(op), [store]);
    return { ...state, store, edit };
}
