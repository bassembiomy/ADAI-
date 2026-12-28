/** Configuration management over the kernel's OMG Systems Modeling API repository. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { KernelError } from '../../client/kernelClient';
import { ExternalAccessCard } from '../../client/ExternalAccessCard';
import { ToolsCard } from '../../design/ToolsCard';
import type { ApiRecord } from '../../client/types';
import { useSysmlV2Model } from '../store';
import type { PanelProps } from './types';
import { hasNews, type Bundle } from './history';
import type { ModelExtras, RepositoryBase } from '../store';
import { unappliedPaths } from '../../project/drafts';

/** Kept in the project file: which repository project this is, and its whole history. */
/** `baseCommitId`: the commit the open model started from; the kernel refuses a commit whose base is not the branch head. */
export interface RepositoryState { projectId: string; branchId: string; baseCommitId?: string; bundle?: unknown }
export const repositoryOf = (value: unknown): RepositoryState | null => {
    const state = value as RepositoryState | undefined;
    return state && typeof state.projectId === 'string' ? state : null;
};

const link = (value: unknown): string | undefined => (value as { '@id'?: string } | null | undefined)?.['@id'];
const label = (record: ApiRecord) => String(record.name ?? record.description ?? record['@id']);
const short = (id: string | undefined) => id?.slice(0, 8) ?? '';

interface Conflict { file?: string; qualifiedName?: string; message?: string }
interface Difference { id: string; change: string; name: string; type: string }
/** What the kernel did with each branch and tag of the history it was given. */
interface Joined { name: string; action: 'unchanged' | 'fast-forwarded' | 'added' | 'imported-as'; importedName?: string }
/** A branch or tag of the project file that had to be kept under another name. */
interface Kept { kind: 'branch' | 'tag'; name: string; importedName: string }

export function CmPanel({ host, store }: PanelProps) {
    useSysmlV2Model(host, store);
    const repository = repositoryOf(host.project.repository);
    const [branches, setBranches] = useState<ApiRecord[]>([]);
    const [commits, setCommits] = useState<ApiRecord[]>([]);
    const [tags, setTags] = useState<ApiRecord[]>([]);
    const [loaded, setLoaded] = useState(false);
    const [name, setName] = useState('');
    const [author, setAuthor] = useState('');
    const [description, setDescription] = useState('');
    const [branchName, setBranchName] = useState('');
    const [tagName, setTagName] = useState('');
    const [source, setSource] = useState('');
    const [base, setBase] = useState('');
    const [compare, setCompare] = useState('');
    const [differences, setDifferences] = useState<Difference[] | null>(null);
    const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
    const [error, setError] = useState('');
    const [kept, setKept] = useState<Kept[]>([]);
    /** A commit the kernel refused because the branch has moved on. */
    const [stale, setStale] = useState<{ message: string } | null>(null);
    const [running, setRunning] = useState(0);
    const busy = running > 0;
    /** Repository work runs one step at a time: a refresh that overlaps an action would write back what it read before it. */
    const queue = useRef<Promise<unknown>>(Promise.resolve());
    const refreshed = useRef<unknown>(null);
    const inTurn = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
        setRunning(n => n + 1);
        const turn = queue.current.then(work).finally(() => setRunning(n => n - 1));
        queue.current = turn.catch(() => undefined);
        return turn;
    }, []);
    const client = store.client;
    const projectId = repository?.projectId;

    const all = useCallback(async (read: (after: string | null) => Promise<{ items: ApiRecord[]; next: string | null }>) => {
        const out: ApiRecord[] = [];
        let after: string | null = null;
        do {
            const page: { items: ApiRecord[]; next: string | null } = await read(after);
            out.push(...page.items);
            after = page.next;
        } while (after);
        return out;
    }, []);

    const localBundle = useCallback(async (p: string): Promise<Bundle | null> => {
        try {
            return await client.getBundle(p) as Bundle;
        } catch (failure) {
            if (failure instanceof KernelError && failure.status === 404) return null;
            throw failure;
        }
    }, [client]);

    const refresh = useCallback(async (state: RepositoryState) => {
        const p = state.projectId;
        const file = state.bundle as Bundle | undefined;
        // The history travels in the project file: give the kernel whatever it lacks.
        const local = await localBundle(p);
        let joined: Kept[] = [];
        let branchId = state.branchId;
        if (file && (!local || hasNews(file, local))) {
            const report = await client.putBundle(p, file) as { branches?: Joined[]; tags?: Joined[] };
            const renamed = (kind: Kept['kind'], list: Joined[] | undefined) => (list ?? [])
                .filter(item => item.action === 'imported-as' && item.importedName)
                .map(item => ({ kind, name: item.name, importedName: item.importedName! }));
            joined = [...renamed('branch', report.branches), ...renamed('tag', report.tags)];
        }
        const [b, c, t] = await Promise.all([
            all(after => client.listBranches(p, { after })), all(after => client.listCommits(p, { after })), all(after => client.listTags(p, { after })),
        ]);
        setBranches(b);
        setCommits([...c].sort((x, y) => String(y.created ?? '').localeCompare(String(x.created ?? ''))));
        setTags(t);
        if (joined.length) {
            setKept(joined);
            // The open model is the file's: its next commit belongs on the branch that holds the file's history.
            const current = b.find(item => item['@id'] === state.branchId);
            const moved = current && joined.find(item => item.kind === 'branch' && item.name === current.name);
            branchId = b.find(item => moved && item.name === moved.importedName)?.['@id'] ?? branchId;
        }
        setLoaded(true);
        // Keep the file up to date, but never put an older history in place of a newer one.
        const merged = await localBundle(p);
        const newer = !!merged && (!file || hasNews(merged, file));
        const moved = branchId !== state.branchId;
        refreshed.current = newer ? merged : state.bundle;
        if (newer || moved) {
            host.onProjectChange(project => ({ ...project, repository: { ...(repositoryOf(project.repository) ?? state), ...(moved ? { branchId } : {}), ...(newer ? { bundle: merged } : {}) } }));
        }
    }, [client, all, localBundle, host.onProjectChange]);

    useEffect(() => { setLoaded(false); setKept([]); setStale(null); }, [projectId]);
    useEffect(() => {
        const state = repositoryOf(host.project.repository);
        // An action has already refreshed the history that it stored.
        if (!state || (state.bundle && state.bundle === refreshed.current)) return;
        inTurn(() => refresh(state)).catch(failure => setError((failure as Error).message));
    }, [projectId, repository?.bundle]); // eslint-disable-line react-hooks/exhaustive-deps

    /** Runs a repository change, then stores the new history in the project. */
    const change = (action: () => Promise<RepositoryState | void>) => inTurn(async () => {
        setError('');
        setConflicts(null);
        setStale(null);
        try {
            const next = (await action()) ?? repository!;
            const stored = { ...next, bundle: await client.getBundle(next.projectId) };
            refreshed.current = stored.bundle;
            host.onProjectChange(project => ({ ...project, repository: stored }));
            await refresh(stored);
        } catch (failure) {
            if (failure instanceof KernelError && failure.code === 'STALE_BASE') {
                setStale({ message: description.trim() });
            } else if (failure instanceof KernelError && failure.kind === 'conflict') {
                setConflicts((failure.body as { conflicts?: Conflict[] } | undefined)?.conflicts ?? []);
            }
            setError((failure as Error).message);
        }
    });

    const authorName = () => author.trim() || 'ADIA user';
    const commitTo = async (p: string, branchId: string, message: string, baseCommitId?: string) => (await client.commitFiles(p, {
        branchId, description: message, author: authorName(), files: store.getState().files, baseCommitId,
        attachments: { stateMachines: host.project.stateMachines, layouts: host.project.layouts },
    }))['@id'];

    /** As Save does: text typed and not applied is not part of the model. */
    const confirmDrafts = () => {
        const paths = unappliedPaths();
        return !paths.length || window.confirm(`The text typed in ${paths.join(', ')} has not been applied to the model and will not be committed. Continue?`);
    };

    const create = () => {
        if (!confirmDrafts()) return;
        void change(async () => {
            const made = await client.createProject({ '@type': 'Project', name: name.trim(), description: '' });
            const p = made['@id'];
            const branch = (await client.listBranches(p)).items[0]['@id'];
            return { projectId: p, branchId: branch, baseCommitId: await commitTo(p, branch, 'Initial version') };
        });
    };

    const commit = () => {
        if (!confirmDrafts()) return;
        void change(async () => {
            const made = await commitTo(projectId!, repository!.branchId, description.trim(), repository!.baseCommitId);
            setDescription('');
            return { ...repository!, baseCommitId: made };
        });
    };

    const baseNow = (): RepositoryBase => ({ projectId: projectId!, branchId: repository!.branchId, baseCommitId: repository!.baseCommitId });

    /**
     * Puts a commit's files, charts and layouts back in one step, so it can be undone. With `branchId` the commit
     * also becomes the base on that branch, and undoing the step puts `from` back.
     */
    const load = async (commitId: string, branchId?: string, from: RepositoryBase = baseNow()) => {
        const version = await client.commitFilesOf(projectId!, commitId);
        const attached = version.attachments as Partial<ModelExtras> | null | undefined;
        store.restore(version.files, attached
            ? { stateMachines: attached.stateMachines ?? {}, layouts: attached.layouts ?? {} } : undefined,
        branchId ? { from, to: { projectId: projectId!, branchId, baseCommitId: commitId } } : undefined);
    };

    /** True when the open model differs from the commit it started from (or that is not known). */
    const uncommitted = async () => !repository?.baseCommitId
        || JSON.stringify((await client.commitFilesOf(projectId!, repository.baseCommitId)).files) !== JSON.stringify(store.getState().files);

    const headOf = (branchId: string) => link(branches.find(branch => branch['@id'] === branchId)?.head);

    /** Loads the head of a branch and works from it. */
    const workFrom = (branchId: string) => change(async () => {
        const head = headOf(branchId)!;
        await load(head, branchId);
        return { ...repository!, branchId, baseCommitId: head };
    });

    const loadNewest = async () => {
        if (await uncommitted() && !window.confirm('The open model has changes that are not in any commit. Load the newest version over them? Undo brings them back.')) return;
        await workFrom(repository!.branchId);
    };

    const selectBranch = async (branchId: string) => {
        const clean = !unappliedPaths().length && !await uncommitted();
        // With nothing to lose the model follows the branch; otherwise the work stays and is checked at commit.
        if (clean) await workFrom(branchId);
        else host.onProjectChange(project => ({ ...project, repository: { ...repository!, branchId } }));
    };

    /** Restoring an older version keeps the base: committing it is a deliberate step back on top of the head. */
    const restore = async (commitId: string) => {
        setError('');
        try {
            await load(commitId, commitId === headOf(repository!.branchId) ? repository!.branchId : undefined);
        } catch (failure) {
            setError((failure as Error).message);
        }
    };

    /** Merges into a branch and opens the result at once, so the next commit cannot undo the merge. */
    const mergeInto = async (sourceBranchId: string, targetBranchId: string, from?: RepositoryBase): Promise<RepositoryState> => {
        const made = await client.merge(projectId!, { sourceBranchId, targetBranchId, author: authorName() });
        const merged = (made as unknown as ApiRecord)['@id'];
        await load(merged, targetBranchId, from);
        return { ...repository!, branchId: targetBranchId, baseCommitId: merged };
    };

    /** Uncommitted work is committed to the current branch before a merge replaces the open model. */
    const merge = async (sourceBranchId: string, targetBranchId: string, done?: () => void) => {
        if (!confirmDrafts()) return;
        let dirty: boolean;
        try {
            dirty = await uncommitted();
        } catch (failure) {
            return setError((failure as Error).message);
        }
        if (dirty && !window.confirm('The open model has uncommitted changes. Commit them to the current branch first, then merge? Cancel leaves everything as it is.')) return;
        await change(async () => {
            let from = baseNow();
            if (dirty) {
                const made = await commitTo(projectId!, repository!.branchId, 'Work before merge', repository!.baseCommitId);
                // The source of the merge is read again by the kernel, so it includes this commit.
                host.onProjectChange(project => ({ ...project, repository: { ...repository!, baseCommitId: made } }));
                from = { ...from, baseCommitId: made };
            }
            const next = await mergeInto(sourceBranchId, targetBranchId, from);
            done?.();
            return next;
        });
    };

    /** The way out of a refused commit: keep the work on a branch of its own and merge that. */
    const commitAside = () => change(async () => {
        const current = branches.find(branch => branch['@id'] === repository!.branchId)!;
        const taken = new Set(branches.map(label));
        let aside = `${label(current)}-work`;
        for (let i = 2; taken.has(aside); i++) aside = `${label(current)}-work-${i}`;
        const made = await client.createBranch(projectId!, { '@type': 'Branch', name: aside, head: { '@id': repository!.baseCommitId ?? link(current.head) } });
        await commitTo(projectId!, made['@id'], stale!.message || 'Work before merge', link(made.head));
        return mergeInto(made['@id'], current['@id']);
    });

    /** Merges a branch kept aside back into the branch of the same name. */
    const mergeKept = (item: Kept) => {
        const find = (name: string) => branches.find(branch => branch.name === name)?.['@id'];
        const from = find(item.importedName);
        const into = find(item.name);
        if (!from || !into) return setError('The branch no longer exists.');
        void merge(from, into, () => setKept(list => list.filter(other => other !== item)));
    };

    const behind = () => {
        const base = repository?.baseCommitId;
        const head = repository && headOf(repository.branchId);
        if (!base || !head || base === head) return false;
        const open = [head];
        const seen = new Set<string>();
        while (open.length) {
            const id = open.pop()!;
            if (id === base) return true;
            if (seen.has(id)) continue;
            seen.add(id);
            const previous = commits.find(item => item['@id'] === id)?.previousCommit as unknown[] | undefined;
            open.push(...(previous ?? []).map(item => link(item)!));
        }
        return false;
    };

    const diff = async () => {
        setError('');
        try {
            const records = await all(after => client.diff(projectId!, compare, base, { after }));
            setDifferences(records.map(record => {
                const before = (record.baseData as any)?.payload;
                const now = (record.compareData as any)?.payload;
                const payload = now ?? before ?? {};
                return { id: record['@id'], change: !before ? 'added' : !now ? 'removed' : 'changed', name: payload.qualifiedName ?? payload.name ?? '', type: payload['@type'] ?? '' };
            }).filter(item => item.name));
        } catch (failure) {
            setError((failure as Error).message);
        }
    };

    const apiText = projectId ? `/projects/${projectId}` : '/projects/{projectId}';
    const field = (text: string, value: string, set: (v: string) => void, testId: string) =>
        <input data-help-topic="sysml-v2-versions" aria-label={text} placeholder={text} data-testid={testId} value={value} onChange={event => set(event.target.value)} />;
    const button = (text: string, onClick: () => void, testId: string, disabled = false) =>
        <button data-help-topic="sysml-v2-versions" type="button" className="ui-control v2-button" data-testid={testId} disabled={busy || disabled} onClick={onClick}>{text}</button>;
    const options = (list: ApiRecord[]) => <><option value="">Choose…</option>{list.map(item => <option key={item['@id']} value={item['@id']}>{label(item)} ({short(item['@id'])})</option>)}</>;

    return (
        <div data-help-topic="sysml-v2-versions" className="v2-scroll v2-cm" data-testid="v2-cm">
            {error && <div className="v2-message" role="alert">{error}</div>}
            {conflicts && (
                <section data-testid="v2-cm-conflicts">
                    <h4>Merge conflicts: nothing was merged</h4>
                    <table className="v2-table"><thead><tr><th>File</th><th>Element</th><th>Conflict</th></tr></thead>
                        <tbody>{conflicts.map((item, i) => <tr key={i}><td>{item.file}</td><td>{item.qualifiedName}</td><td>{item.message}</td></tr>)}</tbody></table>
                    <p>Edit the model on one of the branches to agree with the other, commit, and merge again.</p>
                </section>
            )}
            {stale && (
                <div className="v2-message" role="status" data-testid="v2-cm-stale">
                    <span>The branch has newer commits than the version this model started from, so nothing was committed.</span>
                    {button('Commit to a new branch and merge', () => { void commitAside(); }, 'v2-cm-aside')}
                </div>
            )}
            {loaded && behind() && (
                <div className="v2-message" role="status" data-testid="v2-cm-behind">
                    <span>This model is behind the newest version of its branch.</span>
                    {button('Load the newest', () => { void loadNewest().catch(failure => setError((failure as Error).message)); }, 'v2-cm-load-newest')}
                </div>
            )}
            {kept.length > 0 && (
                <div className="v2-message" role="status" data-testid="v2-cm-imported">
                    {kept.map(item => (
                        <div className="v2-inline" key={`${item.kind}-${item.importedName}`}>
                            <span>This file had other changes, kept as {item.kind} {item.importedName}.</span>
                            {item.kind === 'branch' && button('Merge', () => { void mergeKept(item); }, 'v2-cm-imported-merge')}
                        </div>
                    ))}
                </div>
            )}
            {!repository ? (
                <section>
                    <h4>Version this model</h4>
                    <p className="v2-muted">Creates a repository project with a first commit. Its history is saved inside the project file.</p>
                    <div className="v2-inline">{field('Repository project name', name, setName, 'v2-cm-name')}{field('Author', author, setAuthor, 'v2-cm-author')}
                        {button('Create repository', create, 'v2-cm-create', !name.trim())}</div>
                </section>
            ) : !loaded ? <p className="v2-empty">Reading the history…</p> : (
                <>
                    <section>
                        <h4>Commit</h4>
                        <div className="v2-inline">
                            <label>Branch{' '}
                                <select data-testid="v2-cm-branch" value={repository.branchId}
                                    disabled={busy} onChange={event => { void selectBranch(event.target.value).catch(failure => setError((failure as Error).message)); }}>
                                    {branches.map(item => <option key={item['@id']} value={item['@id']}>{label(item)}</option>)}
                                </select>
                            </label>
                            {field('Description', description, setDescription, 'v2-cm-description')}
                            {field('Author', author, setAuthor, 'v2-cm-author')}
                            {button('Commit', commit, 'v2-cm-commit', !description.trim())}
                        </div>
                        <p className="v2-muted">Choosing a branch opens its newest version, unless the model has uncommitted changes.</p>
                    </section>
                    <section>
                        <h4>History</h4>
                        <table className="v2-table" data-testid="v2-cm-history">
                            <thead><tr><th>Commit</th><th>Description</th><th>Author</th><th>Created</th><th>Heads and tags</th><th /></tr></thead>
                            <tbody>{commits.map(item => (
                                <tr key={item['@id']}>
                                    <td><code>{short(item['@id'])}</code></td><td>{String(item.description ?? '')}</td><td>{String(item.author ?? '')}</td><td>{String(item.created ?? '')}</td>
                                    <td>{[...branches.filter(b => link(b.head) === item['@id']).map(label), ...tags.filter(t => link(t.taggedCommit) === item['@id']).map(t => `tag ${label(t)}`)].join(', ')}</td>
                                    <td><button type="button" className="ui-control v2-button" onClick={() => { void restore(item['@id']); }}>Restore</button></td>
                                </tr>
                            ))}</tbody>
                        </table>
                    </section>
                    <section>
                        <h4>Branch and tag</h4>
                        <div className="v2-inline">
                            {field('New branch name', branchName, setBranchName, 'v2-cm-branch-name')}
                            {button('Create branch', () => { void change(async () => {
                                const head = link(branches.find(b => b['@id'] === repository.branchId)?.head);
                                const made = await client.createBranch(projectId!, { '@type': 'Branch', name: branchName.trim(), head: { '@id': head } });
                                setBranchName('');
                                return { ...repository, branchId: made['@id'] };
                            }); }, 'v2-cm-branch-create', !branchName.trim())}
                            {field('New tag name', tagName, setTagName, 'v2-cm-tag-name')}
                            {button('Tag branch head', () => { void change(async () => {
                                const head = link(branches.find(b => b['@id'] === repository.branchId)?.head);
                                await client.createTag(projectId!, { '@type': 'Tag', name: tagName.trim(), taggedCommit: { '@id': head } });
                                setTagName('');
                            }); }, 'v2-cm-tag-create', !tagName.trim())}
                        </div>
                        <div className="v2-inline">
                            <label>Merge branch{' '}<select data-testid="v2-cm-merge-source" value={source} onChange={event => setSource(event.target.value)}>{options(branches.filter(b => b['@id'] !== repository.branchId))}</select></label>
                            {button('Merge into current branch', () => { void merge(source, repository.branchId); }, 'v2-cm-merge', !source)}
                        </div>
                    </section>
                    <section>
                        <h4>Compare</h4>
                        <div className="v2-inline">
                            <label>From{' '}<select data-testid="v2-cm-base" value={base} onChange={event => setBase(event.target.value)}>{options(commits)}</select></label>
                            <label>To{' '}<select data-testid="v2-cm-compare" value={compare} onChange={event => setCompare(event.target.value)}>{options(commits)}</select></label>
                            {button('Show differences', () => { void diff(); }, 'v2-cm-diff', !base || !compare)}
                        </div>
                        {differences && (differences.length === 0 ? <p className="v2-muted">No differences in named elements.</p> : (
                            <table className="v2-table" data-testid="v2-cm-differences"><thead><tr><th>Change</th><th>Element</th><th>Kind</th></tr></thead>
                                <tbody>{differences.map(item => <tr key={item.id}><td>{item.change}</td><td>{item.name}</td><td>{item.type}</td></tr>)}</tbody></table>
                        ))}
                    </section>
                </>
            )}
            <section>
                <h4>Systems Modeling API</h4>
                <p className="v2-muted">The kernel serves the OMG API paths below on this computer only. Outside tools reach them when external access is switched on.</p>
                <div className="v2-inline">
                    <code>{apiText}/branches · /tags · /commits/{'{commitId}'}/elements · /queries</code>
                    {button('Copy base path', () => { void navigator.clipboard?.writeText(apiText); }, 'v2-cm-copy')}
                </div>
            </section>
            <ExternalAccessCard client={store.client} projectId={repository?.projectId} />
            <ToolsCard store={store} />
        </div>
    );
}
