/**
 * One shared view of the v2 model for the explorer and the workspace. The text files are the model: the store
 * only caches what the kernel answered for them and never stores anything the kernel did not return.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { kernelClient, KernelError, type KernelClient } from '../client/kernelClient';
import type { Diagnostic, EditOp, EditResult, KernelElement, KernelFile, KernelStatus, KindInfo, Quantity, Repair } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';
import { reportUnapplied } from '../project/drafts';
import type { SysmlV2Project } from '../project/types';
import { createToolClient, type ToolClient } from '../client/toolClient';
import { createDesignLink, EMPTY_LINK, type LinkState } from '../design/link';
import { causeFirst, newErrors, problemKey } from './problemList';

export type WorkspaceTab = 'diagram' | 'text' | 'problems' | 'parameters' | 'libraries' | 'matrix' | 'thread' | 'cm';

/** The key of the diagram without a view in `project.layouts`. */
export const OVERVIEW = '__overview__';

export interface RunProgress { done: number; total: number; name: string }

export interface Notice { text: string; diagnostics: Diagnostic[]; code?: string; references?: unknown[]; reason?: string; fix?: string; field?: string }

export interface ModelState {
    files: KernelFile[];
    elements: KernelElement[];
    byId: Map<string, KernelElement>;
    diagnostics: Diagnostic[];
    kinds: KindInfo[];
    quantities: Quantity[];
    status: KernelStatus;
    busy: boolean;
    /** True once the current files have been analyzed. */
    analyzed: boolean;
    /** The files `diagnostics` speak about; their positions are only good for that text. */
    analyzedFiles: KernelFile[];
    notice: Notice | null;
    /** The highest place now open that shows the notice: a dialog over the workspace over the model tree. */
    noticeRank: number;
    canUndo: boolean;
    canRedo: boolean;
    selectionId: string | null;
    /** The selection was made by creating an element, not picked by the user. */
    selectionAuto: boolean;
    viewId: string | null;
    tab: WorkspaceTab;
    /** Text editor jump request. */
    reveal: { file: string; start: number; end: number; seq: number } | null;
    /** Element whose impact was requested from the explorer. */
    impactId: string | null;
    /** The verification run in progress. It belongs to the model, not to the panel that started it. */
    run: RunProgress | null;
    /** Unapplied editor text by file path, with the file text it started from. */
    drafts: Record<string, { base: string; value: string }>;
    /** The project asks for the checks of the modelling method. */
    method: boolean;
    /** Errors the user's edits brought in and has not closed, by `problemKey`. */
    alert: string[] | null;
    /** The message the alert asked to see in the Problems tab. */
    problem: { key: string; seq: number } | null;
    /** Element the diagram is asked to bring into sight. */
    show: { id: string; seq: number } | null;
    /** A package the Libraries tab is asked to save. */
    saving: { id: string; seq: number } | null;
    /** Linked designs: what was read of them and the verdicts that follow. */
    link: LinkState;
}

/** The project content besides the text that history and versions carry with it. */
export type ModelExtras = Pick<SysmlV2Project, 'stateMachines' | 'layouts'>;

/** Where the next commit goes and what it continues from. */
export interface RepositoryBase { projectId: string; branchId: string; baseCommitId?: string }

/** A step that moved the base (a merge, a branch switch): undo goes back to `from`, redo to `to`. */
export interface BaseChange { from: RepositoryBase; to: RepositoryBase }

/** `project.repository` moved to `base`; unchanged when it belongs to another repository project. */
const withBase = (project: SysmlV2Project, base: RepositoryBase): SysmlV2Project => {
    const repository = project.repository as RepositoryBase | undefined;
    return repository?.projectId === base.projectId
        ? { ...project, repository: { ...repository, branchId: base.branchId, baseCommitId: base.baseCommitId } } : project;
};

export interface ModelStoreOptions { debounceMs?: number; tools?: ToolClient; pollMs?: number; designDebounceMs?: number }

/** Why a repair of this file cannot be applied now, or undefined if it can. */
export function repairBlocked(state: ModelState, path: string): string | undefined {
    if (state.busy) return 'Wait until the current change is finished.';
    if (state.drafts[path]) return `${path} has text that is not applied. Apply or discard it first.`;
    const now = state.files.find(file => file.path === path)?.text;
    if (now === undefined || now !== state.analyzedFiles.find(file => file.path === path)?.text) {
        return 'The text changed since this repair was offered. Wait for the new analysis.';
    }
    return undefined;
}

export function createModelStore(client: KernelClient, options: ModelStoreOptions = {}) {
    const debounceMs = options.debounceMs ?? 250;
    let state: ModelState = {
        files: [], elements: [], byId: new Map(), diagnostics: [], kinds: [], quantities: [], status: { state: 'starting' }, busy: false,
        analyzed: false, analyzedFiles: [], notice: null, noticeRank: 0, canUndo: false, canRedo: false, selectionId: null, selectionAuto: false, viewId: null, tab: 'diagram', reveal: null, impactId: null, run: null, drafts: {},
        method: false, alert: null, problem: null, show: null, saving: null, link: EMPTY_LINK,
    };
    const listeners = new Set<() => void>();
    const set = (patch: Partial<ModelState>) => {
        state = { ...state, ...patch };
        listeners.forEach(listener => listener());
    };
    let emit: SysmlV2HostProps['onProjectChange'] | null = null;
    let seenHostFiles: KernelFile[] | null = null;
    /** Files handed to the host that it has not shown yet, oldest first. */
    let sent: KernelFile[][] = [];
    /** `idMap` (old id to new id) is what the edit did to element ids, so layouts can follow them back and forth. */
    type ViewLayout = SysmlV2Project['layouts'][string];
    /** `layout`: only symbols or lines of one view were arranged; `other` is that view on the other side of the step. */
    type LayoutChange = { view: string; other?: ViewLayout };
    type Step = { files: KernelFile[]; idMap?: Record<string, string>; extras?: ModelExtras; base?: BaseChange; layout?: LayoutChange };
    let past: Step[] = [];
    let future: Step[] = [];
    /** Bumped whenever the files change; answers computed for older files are dropped. */
    let revision = 0;
    /** Bumped when another project (or an outside change) replaces the files: pending edits no longer apply. */
    let epoch = 0;
    let hostProject: SysmlV2Project | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let queue: Promise<unknown> = Promise.resolve();
    let reveals = 0;
    let connecting = false;
    let running: AbortController | null = null;

    const holders: number[] = [];
    /** The kernel's general advice names the text; who builds from the panel and menus is told where to go there. */
    const advice = (fix: string | undefined, field: string | undefined) => (fix && /edit the text of the file/i.test(fix)
        ? field ? 'Choose another value for this field in the Properties panel.' : 'Check the values in the Properties panel, or right-click the element in the model tree for what can be done with it.'
        : fix);
    const fail = (error: unknown) => {
        if (error instanceof KernelError) {
            if (error.kind === 'cancelled') return;
            if (error.kind === 'kernel-missing' || error.kind === 'java-missing' || error.kind === 'unavailable') {
                set({ status: { state: 'unavailable', reason: error.kind === 'unavailable' ? 'no-host' : error.kind, message: error.message } });
                return;
            }
            const body = error.body as { references?: unknown[]; error?: { references?: unknown[]; reason?: string; fix?: string; field?: string } } | undefined;
            set({ notice: { text: error.message, diagnostics: error.diagnostics, code: error.code, references: body?.references ?? body?.error?.references, reason: body?.error?.reason, fix: advice(body?.error?.fix, body?.error?.field), field: body?.error?.field } });
            return;
        }
        set({ notice: { text: (error as Error).message, diagnostics: [] } });
    };

    const tools = options.tools ?? createToolClient();
    const designs = createDesignLink({
        kernel: client, tools, pollMs: options.pollMs, debounceMs: options.designDebounceMs,
        publish: link => set({ link }),
        persist(update) {
            const files = state.files;
            const same = (other: KernelFile[]) => other.length === files.length && other.every((file, i) => file.path === files[i].path && file.text === files[i].text);
            emit?.(project => (same(project.files) ? update(project) : project));
        },
        // With every view closed nothing calls `sync`; reading the project this way finds another one.
        probe: () => {
            emit?.(project => {
                if (lastHost && project.files !== seenHostFiles) queueMicrotask(() => store.sync({ ...lastHost!, project }));
                return project;
            });
        },
        report: error => fail(error),
    });
    let lastHost: SysmlV2HostProps | null = null;

    const applyModel = (elements: KernelElement[], diagnostics: Diagnostic[]) => {
        const byId = new Map(elements.map(element => [element.id, element]));
        // A repaired mistake is no longer announced.
        const present = state.alert && new Set(diagnostics.map(problemKey));
        const alert = state.alert?.filter(key => present!.has(key));
        set({
            elements, byId, diagnostics, analyzed: true, analyzedFiles: state.files, alert: alert?.length ? alert : null,
            selectionId: state.selectionId && byId.has(state.selectionId) ? state.selectionId : null,
            viewId: state.viewId && byId.has(state.viewId) ? state.viewId : null,
        });
        void designs.modelChanged(state.files);
    };

    async function analyzeNow() {
        const mine = revision;
        try {
            const result = await client.analyze(state.files, state.method);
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

    const setDrafts = (drafts: ModelState['drafts']) => {
        reportUnapplied(Object.keys(drafts));
        set({ drafts });
    };

    /** The text an edit would overwrite; null when it only adds. */
    const overwritten = (op: EditOp, files: KernelFile[]): string | null => {
        const textOf = (path: string) => files.find(file => file.path === path)?.text ?? '';
        if (op.type === 'replaceText') return textOf(op.file);
        if (op.type !== 'replaceBody') return null;
        const element = state.byId.get(op.id);
        const range = element?.bodyRange ?? element?.range;
        return element && range ? textOf(element.file).slice(range.start, range.end) : null;
    };

    /** Stores new files in the project and in the cache; layouts and selection follow renamed ids. */
    function commit(files: KernelFile[], idMap?: Record<string, string>, extras?: ModelExtras, rebase?: (project: SysmlV2Project) => SysmlV2Project) {
        revision++;
        // Nested diagram symbols are keyed `owner/child`, lines `line:<element>:<end>`.
        const moved = (id: string) => idMap ? id.split(/([/:])/).map(part => idMap[part] ?? part).join('') : id;
        set({
            files, canUndo: past.length > 0, canRedo: future.length > 0,
            selectionId: state.selectionId && moved(state.selectionId), viewId: state.viewId && moved(state.viewId),
        });
        if (emit) sent.push(files);
        emit?.(project => ({
            ...(rebase ? rebase(project) : project), ...extras, files,
            layouts: idMap ? Object.fromEntries(Object.entries(project.layouts).map(([view, boxes]) =>
                [moved(view), Object.fromEntries(Object.entries(boxes).map(([id, box]) => [moved(id), box]))])) : extras?.layouts ?? project.layouts,
        }));
    }

    /**
     * Puts the base of an undone or redone step back. The base it replaces is read at that moment (commits move it
     * without a step), so that going the other way returns exactly there.
     */
    const rebase = (change: BaseChange | undefined, side: 'from' | 'to') => change && ((project: SysmlV2Project) => {
        const now = project.repository as RepositoryBase | undefined;
        const other = side === 'from' ? 'to' : 'from';
        if (now?.projectId === change[side].projectId) {
            change[other] = { projectId: now.projectId, branchId: now.branchId, baseCommitId: now.baseCommitId };
        }
        return withBase(project, change[side]);
    });

    const extrasNow = (): ModelExtras | undefined => hostProject
        ? { stateMachines: hostProject.stateMachines, layouts: hostProject.layouts } : undefined;

    /** Exchanges the arrangement of a view with the one of `from`; the step for the way back is returned. */
    const swapLayout = (from: LayoutChange): Step => {
        const back: LayoutChange = { view: from.view };
        emit?.(project => {
            const { [from.view]: now, ...others } = project.layouts;
            back.other = now;
            return { ...project, layouts: from.other ? { ...others, [from.view]: from.other } : others };
        });
        return { files: state.files, layout: back };
    };
    /** Undo and redo of an arrangement show the view they change. */
    const showArranged = (view: string) => {
        const viewId = view === OVERVIEW ? null : state.byId.has(view) ? view : state.viewId;
        set({ canUndo: past.length > 0, canRedo: future.length > 0, viewId, tab: 'diagram' });
    };

    const inverse = (idMap?: Record<string, string>) => idMap && Object.fromEntries(Object.entries(idMap).map(([from, to]) => [to, from]));

    const afterEdits = (job: () => void) => {
        const at = epoch;
        const run = () => { if (at === epoch) job(); };
        queue = queue.then(run, run);
    };

    const store = {
        client,
        tools,
        checkDesigns: (id?: string) => designs.checkAgain(id),
        watchDesigns: (on: boolean) => designs.watch(on),
        refreshDesign: (id: string) => designs.refresh(id),
        releaseDesign: (id: string, source: { toolName: string; uri: string }, shared: boolean) => designs.release(id, source, shared),
        getState: () => state,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        /** `retry`: start the kernel again (the Retry button). */
        async connect(retry?: boolean) {
            if (connecting) return;
            connecting = true;
            try {
                const status = await client.refreshStatus(retry);
                set({ status });
                if (status.state === 'ready') {
                    const [kinds, quantities] = await Promise.all([client.kinds(), client.quantities()]);
                    set({ kinds, quantities });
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
            hostProject = host.project;
            lastHost = host;
            const method = !!host.project.methodChecks;
            if (method !== state.method) {
                set({ method });
                scheduleAnalyze();
            }
            const files = host.project.files;
            if (files === seenHostFiles) return;
            seenHostFiles = files;
            // The host shows this editor's own work with a delay: that is not another project.
            const own = sent.indexOf(files);
            sent = sent.slice(own + 1);
            if (own >= 0 || files === state.files) return;
            sent = [];
            // A project was opened, created or changed outside this editor: its history does not apply.
            past = [];
            future = [];
            revision++;
            epoch++;
            running?.abort();
            designs.reset(host.project.designs);
            setDrafts({});
            set({ files, elements: [], byId: new Map(), diagnostics: [], analyzed: false, notice: null, canUndo: false, canRedo: false, selectionId: null, viewId: null, alert: null, problem: null, show: null, saving: null });
            scheduleAnalyze();
        },
        /** Applies one kernel edit. Resolves to null when it was refused. `history: false` for derived text. */
        edit(op: EditOp, { history = true }: { history?: boolean } = {}): Promise<EditResult | null> {
            const at = epoch;
            const seen = overwritten(op, state.files);
            const run = async (): Promise<EditResult | null> => {
                // Queued behind another edit: never write into another project, or over text the caller has not seen.
                if (at !== epoch || (seen !== null && overwritten(op, state.files) !== seen)) {
                    if (history) set({ notice: { text: 'The model changed before this edit could be applied, so it was not applied.', diagnostics: [] } });
                    return null;
                }
                const base = state.files;
                const mine = revision;
                set({ busy: true, notice: null });
                try {
                    const result = await client.edit(base, op);
                    // Edit answers carry no method messages, so the new text is analyzed once more for them.
                    const diagnostics = state.method && mine === revision
                        ? await client.analyze(result.files, true).then(reply => reply.diagnostics, () => result.diagnostics) : result.diagnostics;
                    if (mine !== revision) return null;
                    // Nothing to compare with before the first analysis; derived text (history: false) announces nothing.
                    const brought = history && state.analyzed ? newErrors(state.diagnostics, diagnostics, result.idMap) : [];
                    // The newest mistake comes first, and of what it brought, the cause.
                    const ordered = brought.length ? causeFirst(brought, diagnostics, new Map(result.elements.map(item => [item.id, item]))) : [];
                    if (ordered.length) set({ alert: [...new Set([...ordered, ...state.alert ?? []])] });
                    if (history) past = [...past.slice(-99), { files: base, idMap: result.idMap }];
                    future = [];
                    clearTimeout(timer);
                    commit(result.files, result.idMap);
                    applyModel(result.elements, diagnostics);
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
        /** Applies the repair of a message as one undoable step; only to the text it was offered for. */
        applyRepair(repair: Repair): Promise<EditResult | null> {
            const path = repair.edits[0].file;
            if (repairBlocked(state, path)) return Promise.resolve(null);
            const text = [...repair.edits].sort((a, b) => b.start - a.start).reduce(
                (done, edit) => done.slice(0, edit.start) + edit.text + done.slice(edit.end),
                state.files.find(file => file.path === path)!.text);
            return store.edit({ type: 'replaceText', file: path, text });
        },
        /** Moves symbols or forms lines of a view, as one undoable step. The text stays as it is. */
        arrange(view: string, change: (now: ViewLayout) => ViewLayout) {
            const shown = hostProject?.layouts[view] ?? {};
            if (!emit || JSON.stringify(change(shown)) === JSON.stringify(shown)) return;
            const layout: LayoutChange = { view };
            past = [...past.slice(-99), { files: state.files, layout }];
            future = [];
            set({ canUndo: true, canRedo: false });
            emit(project => {
                layout.other = project.layouts[view];
                return { ...project, layouts: { ...project.layouts, [view]: change(project.layouts[view] ?? {}) } };
            });
        },
        /** During an edit it waits for its end, so that a click is not lost. */
        undo() {
            if (state.busy) return void afterEdits(store.undo);
            const previous = past.pop();
            if (!previous) return;
            if (previous.layout) {
                future.push(swapLayout(previous.layout));
                return showArranged(previous.layout.view);
            }
            const base = previous.base && { ...previous.base };
            future.push({ files: state.files, idMap: previous.idMap, extras: previous.extras && extrasNow(), base });
            commit(previous.files, inverse(previous.idMap), previous.extras, rebase(base, 'from'));
            scheduleAnalyze();
        },
        redo() {
            if (state.busy) return void afterEdits(store.redo);
            const next = future.pop();
            if (!next) return;
            if (next.layout) {
                past.push(swapLayout(next.layout));
                return showArranged(next.layout.view);
            }
            const base = next.base && { ...next.base };
            past.push({ files: state.files, idMap: next.idMap, extras: next.extras && extrasNow(), base });
            commit(next.files, next.idMap, next.extras, rebase(base, 'to'));
            scheduleAnalyze();
        },
        /**
         * Replaces the files, and with them the charts and layouts, as one undoable step (a repository version).
         * `base`: the version also becomes what the next commit continues from.
         */
        restore(files: KernelFile[], extras?: ModelExtras, base?: BaseChange) {
            past = [...past.slice(-99), { files: state.files, extras: extras && extrasNow(), base: base && { ...base } }];
            future = [];
            set({ analyzed: false, alert: null });
            commit(files, undefined, extras, base && (project => withBase(project, base.to)));
            scheduleAnalyze();
        },
        /** Uses, updates and removes libraries: one undoable step, after the edits under way. False: `base` is not the model any more. */
        replaceFiles(base: KernelFile[], files: KernelFile[]): Promise<boolean> {
            const run = () => {
                if (state.files !== base) return false;
                store.restore(files);
                return true;
            };
            const next = queue.then(run, run);
            queue = next;
            return next;
        },
        saveAsLibrary: (id: string) => set({ saving: { id, seq: ++reveals }, tab: 'libraries' }),
        savingShown: () => set({ saving: null }),
        /** Keeps editor text until it is applied or discarded; `null` discards. */
        setDraft(path: string, draft: { base: string; value: string } | null) {
            const { [path]: _old, ...rest } = state.drafts;
            const current = state.files.find(file => file.path === path)?.text;
            setDrafts(draft && draft.value !== current ? { ...rest, [path]: draft } : rest);
        },
        /** Runs `job` once at a time, whichever panel is open; it ends by itself, by Cancel or with the project. */
        async startRun(job: (signal: AbortSignal, progress: (at: RunProgress) => void) => Promise<void>) {
            if (running) return;
            const controller = running = new AbortController();
            set({ run: { done: 0, total: 0, name: '' } });
            try {
                await job(controller.signal, at => { if (!controller.signal.aborted) set({ run: at }); });
            } catch (error) {
                if ((error as Error).name !== 'AbortError') fail(error);
            } finally {
                running = null;
                set({ run: null });
            }
        },
        cancelRun: () => running?.abort(),
        select: (selectionId: string | null, options: { auto?: boolean } = {}) => set({ selectionId, selectionAuto: !!options.auto }),
        openView: (viewId: string | null) => set({ viewId, tab: 'diagram' }),
        setTab: (tab: WorkspaceTab) => set({ tab }),
        goToText(element: { file: string; range: { start: number; end: number }; nameRange?: { start: number; end: number } | null }) {
            const range = element.nameRange ?? element.range;
            set({ tab: 'text', reveal: { file: element.file, start: range.start, end: range.end, seq: ++reveals } });
        },
        showImpact: (impactId: string) => set({ impactId, tab: 'thread' }),
        dismissNotice: () => set({ notice: null }),
        /**
         * Says that a place of this rank shows the notice, so that lower ones keep quiet. The returned function gives the
         * place up; what a dialog was told is gone with it.
         */
        holdNotice(rank: number): () => void {
            const before = state.notice;
            holders.push(rank);
            set({ noticeRank: Math.max(0, ...holders) });
            return () => {
                holders.splice(holders.indexOf(rank), 1);
                set({ noticeRank: Math.max(0, ...holders), ...(rank > 2 && state.notice !== before ? { notice: null } : {}) });
            };
        },
        /** Several edits as one undoable step; each is given what the one before made. A refusal takes all of them back. */
        async editAll(steps: ((made: string | null) => EditOp)[]): Promise<EditResult | null> {
            const mark = past[past.length - 1];
            let result: EditResult | null = null;
            let made: string | null = null;
            for (const step of steps) {
                result = await store.edit(step(made));
                if (!result) break;
                made = result.createdId ?? made;
            }
            const start = mark ? past.indexOf(mark) + 1 : 0;
            if (past.length > start) {
                const first = past[start];
                if (result) past.length = start + 1;
                else {
                    const { notice } = state;
                    past.length = start;
                    commit(first.files);
                    set({ notice, analyzed: false });
                    scheduleAnalyze();
                }
            }
            return result && { ...result, createdId: made ?? undefined };
        },
        dismissAlert: () => set({ alert: null }),
        showProblem: (key: string) => set({ problem: { key, seq: ++reveals }, tab: 'problems', alert: null }),
        showInDiagram: (id: string) => set({ selectionId: id, selectionAuto: false, show: { id, seq: ++reveals }, tab: 'diagram' }),
        shown: () => set({ show: null }),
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
    useEffect(() => { store.sync(hostRef.current); }, [store, host.project.files, host.project.stateMachines, host.project.layouts, host.project.methodChecks]);
    useEffect(() => {
        if (store.getState().status.state !== 'ready') void store.connect();
    }, [store]);
    const edit = useCallback((op: EditOp) => store.edit(op), [store]);
    return { ...state, store, edit };
}
