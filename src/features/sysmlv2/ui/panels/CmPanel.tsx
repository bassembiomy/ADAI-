/** Configuration management over the kernel's OMG Systems Modeling API repository. */
import React, { useCallback, useEffect, useState } from 'react';
import { KernelError } from '../../client/kernelClient';
import { ExternalAccessCard } from '../../client/ExternalAccessCard';
import type { ApiRecord } from '../../client/types';
import { useSysmlV2Model } from '../store';
import type { PanelProps } from './types';
import { hasNews, type Bundle } from './history';
import type { ModelExtras } from '../store';

/** Kept in the project file: which repository project this is, and its whole history. */
export interface RepositoryState { projectId: string; branchId: string; bundle?: unknown }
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
    const { files } = useSysmlV2Model(host, store);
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
    const [busy, setBusy] = useState(false);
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
        if (newer || branchId !== state.branchId) {
            host.onProjectChange(project => ({ ...project, repository: { ...(repositoryOf(project.repository) ?? state), branchId, ...(newer ? { bundle: merged } : {}) } }));
        }
    }, [client, all, localBundle, host.onProjectChange]);

    useEffect(() => { setLoaded(false); setKept([]); }, [projectId]);
    useEffect(() => {
        const state = repositoryOf(host.project.repository);
        if (state) refresh(state).catch(failure => setError((failure as Error).message));
    }, [projectId, repository?.bundle]); // eslint-disable-line react-hooks/exhaustive-deps

    /** Runs a repository change, then stores the new history in the project. */
    const change = async (action: () => Promise<RepositoryState | void>) => {
        setBusy(true);
        setError('');
        setConflicts(null);
        try {
            const next = (await action()) ?? repository!;
            const stored = { ...next, bundle: await client.getBundle(next.projectId) };
            host.onProjectChange(project => ({ ...project, repository: stored }));
            await refresh(stored);
        } catch (failure) {
            if (failure instanceof KernelError && failure.kind === 'conflict') {
                setConflicts((failure.body as { conflicts?: Conflict[] } | undefined)?.conflicts ?? []);
            }
            setError((failure as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const commitTo = (p: string, branchId: string, message: string) =>
        client.commitFiles(p, {
            branchId, description: message, author: author.trim() || 'ADIA user', files,
            attachments: { stateMachines: host.project.stateMachines, layouts: host.project.layouts },
        });

    const create = () => change(async () => {
        const made = await client.createProject({ '@type': 'Project', name: name.trim(), description: '' });
        const p = made['@id'];
        const branch = (await client.listBranches(p)).items[0]['@id'];
        await commitTo(p, branch, 'Initial version');
        return { projectId: p, branchId: branch };
    });

    /** Puts a commit's files, charts and layouts back in one step, so it can be undone. */
    const restore = async (commitId: string) => {
        setError('');
        try {
            const version = await client.commitFilesOf(projectId!, commitId);
            const attached = version.attachments as Partial<ModelExtras> | null | undefined;
            store.restore(version.files, attached
                ? { stateMachines: attached.stateMachines ?? {}, layouts: attached.layouts ?? {} } : undefined);
        } catch (failure) {
            setError((failure as Error).message);
        }
    };

    /** Merges a branch kept aside back into the branch of the same name, and opens the result if nothing is lost by it. */
    const mergeKept = (item: Kept) => change(async () => {
        const find = (name: string) => branches.find(branch => branch.name === name);
        const from = find(item.importedName);
        const into = find(item.name);
        if (!from || !into) throw new Error('The branch no longer exists.');
        const committed = await client.commitFilesOf(projectId!, link(from.head)!);
        const made = await client.merge(projectId!, { sourceBranchId: from['@id'], targetBranchId: into['@id'], author: author.trim() || 'ADIA user' });
        setKept(list => list.filter(other => other !== item));
        const unchanged = JSON.stringify(committed.files) === JSON.stringify(files);
        if (unchanged) await restore((made as unknown as ApiRecord)['@id']);
        return { ...repository!, branchId: into['@id'] };
    });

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
        <input aria-label={text} placeholder={text} data-testid={testId} value={value} onChange={event => set(event.target.value)} />;
    const button = (text: string, onClick: () => void, testId: string, disabled = false) =>
        <button type="button" className="ui-control v2-button" data-testid={testId} disabled={busy || disabled} onClick={onClick}>{text}</button>;
    const options = (list: ApiRecord[]) => <><option value="">Choose…</option>{list.map(item => <option key={item['@id']} value={item['@id']}>{label(item)} ({short(item['@id'])})</option>)}</>;

    return (
        <div className="v2-scroll v2-cm" data-testid="v2-cm">
            {error && <div className="v2-message" role="alert">{error}</div>}
            {conflicts && (
                <section data-testid="v2-cm-conflicts">
                    <h4>Merge conflicts: nothing was merged</h4>
                    <table className="v2-table"><thead><tr><th>File</th><th>Element</th><th>Conflict</th></tr></thead>
                        <tbody>{conflicts.map((item, i) => <tr key={i}><td>{item.file}</td><td>{item.qualifiedName}</td><td>{item.message}</td></tr>)}</tbody></table>
                    <p>Edit the model on one of the branches to agree with the other, commit, and merge again.</p>
                </section>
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
                        {button('Create repository', () => { void create(); }, 'v2-cm-create', !name.trim())}</div>
                </section>
            ) : !loaded ? <p className="v2-empty">Reading the history…</p> : (
                <>
                    <section>
                        <h4>Commit</h4>
                        <div className="v2-inline">
                            <label>Branch{' '}
                                <select data-testid="v2-cm-branch" value={repository.branchId}
                                    onChange={event => host.onProjectChange(project => ({ ...project, repository: { ...repository, branchId: event.target.value } }))}>
                                    {branches.map(item => <option key={item['@id']} value={item['@id']}>{label(item)}</option>)}
                                </select>
                            </label>
                            {field('Description', description, setDescription, 'v2-cm-description')}
                            {field('Author', author, setAuthor, 'v2-cm-author')}
                            {button('Commit', () => { void change(async () => { await commitTo(projectId!, repository.branchId, description.trim()); setDescription(''); }); }, 'v2-cm-commit', !description.trim())}
                        </div>
                        <p className="v2-muted">Choosing a branch sets where the next commit goes; restore its head to work from it.</p>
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
                            {button('Merge into current branch', () => { void change(async () => {
                                await client.merge(projectId!, { sourceBranchId: source, targetBranchId: repository.branchId, author: author.trim() || 'ADIA user' });
                            }); }, 'v2-cm-merge', !source)}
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
        </div>
    );
}
