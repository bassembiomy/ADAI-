/**
 * Keeps the values of linked designs current. It belongs to the model store, so it goes on while another tab or
 * workspace is shown. It asks the kernel which designs the model has, reads a design again only when the file or what is
 * asked of it changed, and hands the kernel either the values read or the reason why there are none.
 */
import type { DesignName, ToolClient, ToolReply } from '../client/toolClient';
import type { KernelClient } from '../client/kernelClient';
import type { Design, DesignValues, KernelFile, MatrixResult } from '../client/types';
import type { DesignEvidence, SysmlV2Project } from '../project/types';
import { feedbackItems, inputsOf, runKey, runRequest, valuesFor, filePath } from './model';

export type DesignState = 'checking' | 'current' | 'stale' | 'not-allowed' | 'unknown-tool' | 'tool-missing' | 'file-missing' | 'unsaved' | 'waiting' | 'idle' | 'error';

export interface DesignStatus {
    state: DesignState;
    /** Why there is no verdict and what to do; empty when current. */
    message: string;
    /** When the values were read. */
    at?: string;
    /** The person allowed ADIA to change this design. */
    change?: boolean;
}

/** What a linked design offers, as last listed. */
export interface DesignList {
    /** Tool, file and configuration the list was made for. */
    source: string;
    names: DesignName[] | null;
    /** Names that appeared after the first listing. */
    added: string[];
    /** Of the file when it was listed; another one means listing again. */
    hash: string;
    /** `names` are those of the file as it is now. */
    current: boolean;
    reading: boolean;
    error: string;
}

export interface LinkState {
    lists: Record<string, DesignList>;
    /** The files `designs`, `values` and `matrix` belong to. */
    files: KernelFile[] | null;
    designs: Design[];
    values: DesignValues;
    matrix: MatrixResult | null;
    status: Record<string, DesignStatus>;
    evidence: Record<string, DesignEvidence>;
    /** `matrix` answers `files` and `values`; false while the kernel has not answered for them. */
    fresh: boolean;
    /** Why the kernel gave no matrix. */
    failed: string;
    /** Why the last results could not be written into a design. */
    feedbackError: string;
}

export const EMPTY_LINK: LinkState = { files: null, designs: [], values: {}, matrix: null, status: {}, evidence: {}, feedbackError: '', fresh: false, failed: '', lists: {} };

export interface DesignLinkOptions {
    kernel: Pick<KernelClient, 'matrix'>;
    tools: ToolClient;
    publish(state: LinkState): void;
    /** Writes into the project the current files belong to, and into no other. */
    persist(update: (project: SysmlV2Project) => SysmlV2Project): void;
    /** Notices that the host has another project by now, also when no view is open. */
    probe?(): void;
    report(error: unknown): void;
    pollMs?: number;
    retryMs?: number[];
    debounceMs?: number;
}

const FAILURES: Record<string, { state: DesignState; fix: string }> = {
    NOT_APPROVED: { state: 'not-allowed', fix: 'Choose "Allow…" to let ADIA open it on this machine.' },
    UNKNOWN_TOOL: { state: 'unknown-tool', fix: 'Add the tool in Configuration, under "Design tools on this machine".' },
    TOOL_MISSING: { state: 'tool-missing', fix: 'Configuration, under "Design tools on this machine", shows what this computer has.' },
    FILE_MISSING: { state: 'file-missing', fix: 'Put the file back, or choose "Choose file…" and link the file where it is now.' },
    UNSAVED: { state: 'unsaved', fix: 'Save the design in its tool, then it is read again by itself.' },
    CHANGE_NOT_APPROVED: { state: 'error', fix: 'Edit the link and tick "Let ADIA change the design", or give the model the value the design has.' },
    TOOL_BUSY: { state: 'waiting', fix: 'ADIA tries again by itself.' },
    NO_HOST: { state: 'error', fix: '' },
};

export function failure(design: Design, code: string | undefined, message: string | undefined): DesignStatus {
    const known = FAILURES[code ?? ''] ?? { state: 'error' as const, fix: 'Correct the cause in the design or the tool, then choose "Check again".' };
    const defaults: Record<string, string> = {
        NOT_APPROVED: `ADIA is not allowed to open ${filePath(design.uri)} with ${design.toolName} on this machine.`,
        FILE_MISSING: `The file ${filePath(design.uri)} does not exist.`,
        UNKNOWN_TOOL: `The tool "${design.toolName}" is not known on this machine.`,
    };
    return { state: known.state, message: [message || defaults[code ?? ''] || `${design.toolName} gave no result.`, known.fix].filter(Boolean).join(' ') };
}

/** Pauses before a busy tool (SolidWorks opening or closing) is asked again; the last one repeats up to `RETRIES`. */
const RETRY_MS = [3000, 5000, 10_000, 20_000, 30_000];
const RETRIES = 30;

const NOT_CHECKED = 'NOT CHECKED: the model no longer judges this requirement on this design.';

const sameDesignText = (files: KernelFile[]) => files.some(file => file.text.includes('DesignSource'));

export function createDesignLink({ kernel, tools, publish, persist, probe, report, pollMs = 3000, retryMs = RETRY_MS, debounceMs = 1000 }: DesignLinkOptions) {
    let files: KernelFile[] = [];
    let designs: Design[] = [];
    let matrix: MatrixResult | null = null;
    let matrixFiles: KernelFile[] | null = null;
    let values: DesignValues = {};
    let evidence: Record<string, DesignEvidence> = {};
    let status: Record<string, DesignStatus> = {};
    let feedbackError = '';
    let fresh = false;
    let failedMatrix = '';
    let lists: Record<string, DesignList> = {};
    /** The lists are asked for only while they are shown. */
    let watching = false;
    /** Lists a busy tool could not give yet. */
    const listLater = new Map<string, { count: number; at: number }>();
    /** Designs whose evidence was compared with the file on this machine. */
    const verified = new Set<string>();
    /** A failed run is not repeated until what it depends on changes. */
    const failed = new Map<string, string>();
    /** Designs whose tool was busy: how often it was asked, and when it is asked again. */
    const later = new Map<string, { count: number; at: number }>();
    /** Results that a busy tool could not take yet. */
    let untold = 0;
    /** A check in flight, by element id, with the run key it works for. */
    const busy = new Map<string, string>();
    /** What was last sent per design file, so that a refused write is not repeated. */
    const told = new Map<string, string>();
    /** Files ADIA is writing results into, and how often it started to: what a poll saw meanwhile is not a change of the design. */
    const writing = new Set<string>();
    let writes = 0;
    /** Bumped when the project is replaced: answers for the old one are dropped. */
    let epoch = 0;
    let asked = 0;
    /** The files `designs` was listed from. */
    let listedFor: KernelFile[] | null = null;
    let poll: ReturnType<typeof setInterval> | undefined;
    let wait: ReturnType<typeof setTimeout> | undefined;

    const emit = () => publish({ files: matrixFiles, designs, values, matrix, status, evidence, feedbackError, fresh, failed: failedMatrix, lists });
    const unanswered = (why = '') => {
        fresh = false;
        failedMatrix = why;
        emit();
    };
    const whyNot = (error: unknown) => `The kernel did not answer: ${(error as Error).message}`;

    const stop = () => {
        clearInterval(poll);
        clearTimeout(wait);
        poll = undefined;
    };

    const problemOf = (design: Design) => {
        const now = status[design.elementId];
        const read = evidence[design.elementId];
        // Without a chosen value nothing is read and nothing can be wrong.
        if (!design.values.length && now?.state === 'idle') return '';
        if (verified.has(design.elementId) && read?.key === runKey(design) && now?.state === 'current') return '';
        // `idle` of a design that has values by now: they were not read yet, whatever an earlier link had read.
        if (now && now.state !== 'current' && now.state !== 'checking' && now.state !== 'idle') return now.message;
        return now ? `${design.toolName} is reading the design again.` : 'The design has not been read yet.';
    };

    /** Asks the kernel for the verdicts with what is known about the designs now. */
    async function judge() {
        // The designs of these files are still being asked for; the listing judges when it has them.
        if (listedFor !== files) return;
        const mine = ++asked;
        const at = epoch;
        const judged = files;
        const next: DesignValues = Object.assign({}, ...designs.map(design => valuesFor(design, evidence[design.elementId], problemOf(design))));
        // Nothing new is asked: the verdicts shown still answer these values.
        const answered = fresh && matrixFiles === judged && JSON.stringify(next) === JSON.stringify(values);
        values = next;
        if (!answered) unanswered();
        try {
            const result = await kernel.matrix(judged, undefined, values);
            if (at !== epoch || mine !== asked) return;
            matrix = result;
            matrixFiles = judged;
            fresh = true;
            emit();
            await tell();
        } catch (error) {
            if (at !== epoch || mine !== asked) return;
            matrix = null;
            unanswered(whyNot(error));
            report(error);
        }
    }

    let telling = false;
    /** Verdicts arrived while results were being written: look at them afterwards. */
    let again = false;
    /** Writes requirement results into the designs the person allowed to be changed, when they differ from the last ones. */
    async function tell() {
        if (telling) {
            again = true;
            return;
        }
        if (!matrix || matrixFiles !== files) return;
        telling = true;
        const at = epoch;
        try {
            for (const uri of new Set(designs.map(design => design.uri))) {
                // A part with nothing chosen counts only to take back results written while something was.
                const sharing = designs.filter(design => design.uri === uri && (design.values.length || evidence[design.elementId]?.uri === uri));
                if (!sharing.length) continue;
                const first = sharing.find(design => design.values.length) ?? sharing[0];
                // One write per file: two parts in one design must not overwrite each other in turn.
                if (!sharing.every(design => !problemOf(design)) || !status[first.elementId]?.change) continue;
                const items = feedbackItems(matrix, sharing, id => evidence[id]);
                const written = sharing.flatMap(design => evidence[design.elementId]?.told ?? []);
                // A result the model no longer gives (requirement deleted, or no longer on this part) is not left standing.
                const gone = [...new Set(written.map(item => item.name))].filter(name => !items.some(item => item.name === name))
                    .map(name => ({ name, text: NOT_CHECKED }));
                const same = !gone.length && items.every(item => written.some(old => old.name === item.name && old.text === item.text));
                const all = [...items, ...gone];
                const text = JSON.stringify(all);
                if (same || !all.length || told.get(uri) === text) continue;
                const read = evidence[first.elementId];
                // A change that was not read yet must not be hidden behind the hash of this write.
                const state = await tools.request({ action: 'state', tool: first.toolName, uri, files: read.files });
                if (at !== epoch) return;
                if (!state.ok || !state.change || state.hash !== read.hash) continue;
                writing.add(uri);
                writes++;
                const reply = await tools.request({ action: 'feedback', tool: first.toolName, uri, items: all });
                if (at !== epoch) return;
                // A busy tool is told with a later poll.
                if (reply.code === 'TOOL_BUSY') untold = Date.now() + retryMs[Math.min(1, retryMs.length - 1)];
                else told.set(uri, text);
                // NO_RESULTS: files of this tool have no place for them, which is no fault.
                feedbackError = reply.ok || reply.code === 'TOOL_BUSY' || reply.code === 'NO_RESULTS' ? '' : `The results could not be written into ${filePath(uri)}: ${reply.message ?? 'no reason given'}`;
                if (reply.ok) {
                    for (const { elementId } of sharing) {
                        evidence = { ...evidence, [elementId]: { ...evidence[elementId], hash: reply.hash ?? evidence[elementId].hash, told: items } };
                    }
                    if (reply.hash) carry(uri, read.hash, reply.hash);
                    save(sharing.map(design => design.elementId));
                }
                writing.delete(uri);
                emit();
            }
        } finally {
            telling = false;
        }
        if (again) {
            again = false;
            await tell();
        }
    }

    const save = (ids: string[]) => persist(project => ({
        ...project, designs: { ...project.designs, ...Object.fromEntries(ids.filter(id => evidence[id]).map(id => [id, evidence[id]])) },
    }));

    /**
     * ADIA's own write (or a run that learned which files count) is not a change of the designer: a list made for the file
     * before it stays the list of the file after it, with the values the tool just reported or was given.
     */
    function carry(uri: string, from: string, to: string, values: { name: string; value: number; unit?: string | null }[] = []) {
        const given = new Map(values.map(value => [value.name, value]));
        for (const design of designs.filter(item => item.uri === uri)) {
            const list = lists[design.elementId];
            if (!list?.names || (list.hash !== from && list.hash !== to)) continue;
            lists = { ...lists, [design.elementId]: { ...list, hash: to, names: list.names.map(item => {
                const value = given.get(item.name);
                return value ? { ...item, value: value.value, unit: value.unit ?? item.unit } : item;
            }) } };
        }
    }

    const put = (id: string, list: DesignList) => {
        lists = { ...lists, [id]: list };
        emit();
    };

    /** Asks what the design offers, once for each content of the file. */
    async function list(design: Design, hash: string) {
        const id = design.elementId;
        const source = JSON.stringify([design.toolName, design.uri, design.configuration ?? '']);
        const last: DesignList = lists[id]?.source === source ? lists[id] : { source, names: null, added: [], hash: '', current: false, reading: false, error: '' };
        const waiting = listLater.get(id);
        if (last.hash === hash && !(waiting && waiting.count <= RETRIES && Date.now() >= waiting.at)) {
            if (!last.current && !last.error && last.names) put(id, { ...last, current: true });
            return;
        }
        const at = epoch;
        put(id, { ...last, current: false, reading: true });
        const reply = await tools.request({ action: 'names', tool: design.toolName, uri: design.uri, ...(design.configuration ? { configuration: design.configuration } : {}) });
        if (at !== epoch) return;
        if (reply.ok && reply.names) {
            const before = last.names && new Set(last.names.map(item => item.name));
            listLater.delete(id);
            put(id, {
                source, names: reply.names, hash, current: true, reading: false, error: '',
                added: before ? reply.names.map(item => item.name).filter(name => !before.has(name) || last.added.includes(name)) : [],
            });
        } else if (reply.code === 'CANCELLED') {
            put(id, { ...last, current: false, reading: false });
        } else {
            const count = reply.code === 'TOOL_BUSY' ? (waiting?.count ?? 0) + 1 : 0;
            if (count) listLater.set(id, { count, at: Date.now() + retryMs[Math.min(count, retryMs.length) - 1] });
            else listLater.delete(id);
            put(id, { ...last, hash, current: false, reading: false, error: failure(design, reply.code, reply.message).message });
        }
    }

    /** Sets the state of a design; the kernel is asked again only when something it sees changed. */
    async function settle(design: Design, next: DesignStatus) {
        const before = status[design.elementId];
        if (before?.state === next.state && before.message === next.message && before.at === next.at && before.change === next.change) return;
        status = { ...status, [design.elementId]: next };
        emit();
        if (before?.state !== next.state || before.message !== next.message || before.change !== next.change) await judge();
    }

    async function check(id: string) {
        const design = designs.find(item => item.elementId === id);
        if (!design) return;
        const key = runKey(design);
        const running = busy.get(id);
        if (running !== undefined) {
            // The newest request wins: a run for older values is stopped.
            if (running !== key) void tools.request({ action: 'cancel', tool: design.toolName, uri: design.uri });
            return;
        }
        const at = epoch;
        busy.set(id, key);
        const outdated = () => at !== epoch || runKey(designs.find(item => item.elementId === id) ?? design) !== key;
        try {
            if (writing.has(design.uri)) return;
            const seen = writes;
            const read = evidence[id];
            const state = await tools.request({ action: 'state', tool: design.toolName, uri: design.uri, ...(read?.files && read.uri === design.uri ? { files: read.files } : {}) });
            // The next poll looks again, with the hash the write returned.
            if (outdated() || seen !== writes) return;
            const refused: ToolReply | null = !state.ok ? state : state.exists === false ? { ok: false, code: 'FILE_MISSING' }
                : state.approved === false ? { ok: false, code: 'NOT_APPROVED' } : null;
            if (refused) {
                verified.delete(id);
                failed.delete(id);
                if (lists[id]?.current) put(id, { ...lists[id], current: false, hash: '' });
                await settle(design, { ...failure(design, refused.code, refused.message), at: read?.at });
                return;
            }
            const change = !!state.change;
            if (!change) told.delete(design.uri);
            if (watching) {
                await list(design, state.hash ?? '');
                if (outdated() || seen !== writes) return;
            }
            // Only the file is linked: it is watched, and no tool is run for it.
            if (!design.values.length) {
                await settle(design, { state: 'idle', message: '', change });
                return;
            }
            if (read && read.key === key && read.hash === state.hash) {
                verified.add(id);
                await settle(design, { state: 'current', message: '', at: read.at, change });
                if (untold && Date.now() >= untold) {
                    untold = 0;
                    await tell();
                }
                return;
            }
            const attempt = `${key}\n${state.hash}\n${change}`;
            const waiting = later.get(id);
            if (failed.get(id) === attempt && !(waiting && waiting.count <= RETRIES && Date.now() >= waiting.at)) return;
            const retrying = failed.get(id) === attempt;
            verified.delete(id);
            if (!retrying) await settle(design, { state: 'checking', message: '', at: read?.at, change });
            const reply = await tools.request(runRequest(design));
            if (outdated()) return;
            if (!reply.ok || !reply.values || !reply.hash) {
                if (reply.code !== 'CANCELLED') failed.set(id, attempt);
                const count = reply.code === 'TOOL_BUSY' ? (retrying ? waiting!.count : 0) + 1 : 0;
                if (count) later.set(id, { count, at: Date.now() + retryMs[Math.min(count, retryMs.length) - 1] });
                else later.delete(id);
                const given = count > RETRIES
                    ? { state: 'error' as const, message: `${reply.message} ADIA stopped trying. Close the tool or start it without administrator rights, then choose "Check again".` }
                    : failure(design, reply.code, reply.message);
                await settle(design, { ...given, at: read?.at, change });
                return;
            }
            failed.delete(id);
            later.delete(id);
            const next: DesignEvidence = {
                key, hash: reply.hash, files: reply.files ?? [], at: new Date().toISOString(), values: reply.values,
                toolVersion: reply.toolVersion ?? '', tool: design.toolName, uri: design.uri,
                // The file is another one now: the results are written again (the host writes only what differs).
                ...(evidence[id]?.told ? { told: evidence[id].told!.map(item => ({ name: item.name, text: '' })) } : {}),
            };
            told.delete(design.uri);
            const sameFiles = JSON.stringify(read?.files ?? []) === JSON.stringify(next.files);
            // Values of a list are those the tool reported, and after a write those it was given.
            if (reply.changed || !sameFiles) carry(design.uri, state.hash ?? '', next.hash, [...reply.values, ...(reply.changed ? inputsOf(design) : [])]);
            else carry(design.uri, next.hash, next.hash, reply.values);
            evidence = { ...evidence, [id]: next };
            save([id]);
            verified.add(id);
            status = { ...status, [id]: { state: 'current', message: '', at: next.at, change } };
            emit();
            await judge();
        } finally {
            if (at === epoch) busy.delete(id);
        }
    }

    const checkAll = () => Promise.all(designs.map(design => check(design.elementId)));

    return {
        /** The kernel has analyzed these files. */
        async modelChanged(next: KernelFile[]) {
            if (next === files) return;
            files = next;
            if (!sameDesignText(next)) {
                stop();
                asked++;
                designs = [];
                values = {};
                matrix = null;
                matrixFiles = null;
                status = {};
                unanswered();
                return;
            }
            const at = epoch;
            // Answers for the earlier files are dropped. A verdict asked for meanwhile must not drop this listing.
            asked++;
            unanswered();
            try {
                const listed = await kernel.matrix(next);
                if (at !== epoch || next !== files) return;
                listedFor = next;
                designs = listed.designs ?? [];
                const present = new Set(designs.map(design => design.elementId));
                status = Object.fromEntries(Object.entries(status).filter(([id]) => present.has(id)));
                // What is asked of a design changed: its last values no longer answer it.
                for (const design of designs) {
                    const before = status[design.elementId];
                    if (before?.state === 'current' && evidence[design.elementId]?.key !== runKey(design)) status[design.elementId] = { ...before, state: 'checking' };
                }
                await judge();
                if (at !== epoch) return;
                clearTimeout(wait);
                if (!designs.length) return stop();
                // Edits that follow each other start one run.
                wait = setTimeout(() => { void checkAll(); }, debounceMs);
                poll ??= setInterval(() => { probe?.(); void checkAll(); }, pollMs);
            } catch (error) {
                if (at !== epoch || next !== files) return;
                matrix = null;
                unanswered(whyNot(error));
                report(error);
            }
        },
        /** Whether the parameter lists are on screen. */
        watch(on: boolean) {
            watching = on;
            if (on) void checkAll();
        },
        /** "Refresh": list the design again, whether it changed or not. */
        refresh(id: string) {
            if (lists[id]) lists = { ...lists, [id]: { ...lists[id], hash: '' } };
            return this.checkAgain(id);
        },
        /** "Check again", or a tool or permission changed. */
        async checkAgain(id?: string) {
            const ids = id ? [id] : designs.map(design => design.elementId);
            ids.forEach(item => {
                failed.delete(item);
                later.delete(item);
                listLater.delete(item);
                if (lists[item]?.error) lists = { ...lists, [item]: { ...lists[item], hash: '' } };
            });
            told.clear();
            await Promise.all(ids.map(item => check(item)));
        },
        /**
         * A link was removed: what was read is forgotten, its results in the design are marked as no longer checked,
         * and the permission of the file is taken back unless another link (`shared`) still uses it.
         */
        async release(id: string, source: { toolName: string; uri: string }, shared: boolean) {
            const kept = Object.entries(evidence).filter(([other, item]) => other !== id && item.uri === source.uri && designs.some(design => design.elementId === other))
                .flatMap(([, item]) => item.told ?? []);
            const gone = [...new Set((evidence[id]?.uri === source.uri ? evidence[id].told ?? [] : []).map(item => item.name))]
                .filter(name => !kept.some(item => item.name === name));
            const at = epoch;
            const { [id]: _list, ...otherLists } = lists;
            lists = otherLists;
            const { [id]: _old, ...rest } = evidence;
            evidence = rest;
            verified.delete(id);
            told.delete(source.uri);
            persist(project => {
                const { [id]: _gone, ...others } = project.designs ?? {};
                return { ...project, designs: others };
            });
            if (gone.length) {
                const reply = await tools.request({ action: 'feedback', tool: source.toolName, uri: source.uri, items: gone.map(name => ({ name, text: NOT_CHECKED })) });
                // Without the permission to change the design nothing can be written; that is not an error to report.
                if (!reply.ok && reply.code !== 'CHANGE_NOT_APPROVED' && at === epoch) {
                    report(new Error(`The earlier results in ${filePath(source.uri)} could not be marked as no longer checked: ${reply.message ?? 'no reason given'}`));
                }
            }
            if (!shared) await tools.request({ action: 'revoke', tool: source.toolName, uri: source.uri });
        },
        /** Another project: nothing of the old one is kept or written any more. `saved` is what the new one carries. */
        reset(saved: Record<string, DesignEvidence> = {}) {
            epoch++;
            stop();
            files = [];
            designs = [];
            values = {};
            matrix = null;
            matrixFiles = null;
            status = {};
            feedbackError = '';
            fresh = false;
            failedMatrix = '';
            lists = {};
            listLater.clear();
            evidence = { ...saved };
            verified.clear();
            failed.clear();
            later.clear();
            untold = 0;
            busy.clear();
            told.clear();
            writing.clear();
            emit();
        },
    };
}

export type DesignLink = ReturnType<typeof createDesignLink>;
