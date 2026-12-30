/** The libraries of the model, of this machine's shelf, and the standard ones (docs/sysmlv2/LIBRARIES-GUIDE.md). */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { KernelElement } from '../client/types';
import type { PanelProps } from '../ui/panels/types';
import { isLibraryPath, isPackage, isReadOnly, quoteName } from '../ui/model';
import { createShelfClient, isDesktop, type LibraryInfo, type LibraryRef, type ShelfClient, type ShelfReply } from './shelfClient';
import {
    compareVersions, importLibrary, isImported, newLibrary, nextPatch, openForEditing, prepareChange, rootPackages, usedLibraries, useLibrary,
} from './actions';

const GROUPS = [['Systems', 'Systems Library/'], ['Domain', 'Domain Libraries/'], ['Kernel', 'Kernel Libraries/'], ['ADIA', '']] as const;
const shared = createShelfClient();

const toBase64 = async (file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
};
function download(fileName: string, base64: string) {
    const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: 'application/zip' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
}
const firstSentence = (doc: string | null) => (doc ?? '').replace(/\s+/g, ' ').trim().split(/(?<=\.)\s/)[0];
const lossText = (names: string[]) => `${names.slice(0, 10).join(', ')}${names.length > 10 ? ` and ${names.length - 10} more` : ''}`;

interface Question { title: string; text: string; yes: string; run: () => Promise<void> }

function Confirm({ question, onClose, onYes }: { question: Question; onClose: () => void; onYes: () => void }) {
    return (
        <div data-help-topic="sysml-v2-libraries" className="v2-modal" role="alertdialog" aria-label={question.title} data-testid="v2-lib-confirm">
            <div className="v2-modal-card ui-card">
                <strong>{question.title}</strong>
                <p>{question.text}</p>
                <div className="v2-actions">
                    <button type="button" className="ui-control v2-button" data-testid="v2-lib-cancel" autoFocus onClick={onClose}>Cancel</button>
                    <button type="button" className="ui-control v2-button v2-danger" data-testid="v2-lib-confirm-yes" onClick={onYes}>{question.yes}</button>
                </div>
            </div>
        </div>
    );
}

export function LibrariesPanel({ store, shelf = shared }: PanelProps & { shelf?: ShelfClient }) {
    const { files, elements, byId, diagnostics, busy, saving } = useSyncExternalStore(store.subscribe, store.getState, store.getState);
    const [list, setList] = useState<ShelfReply>({ ok: true });
    const [standard, setStandard] = useState<KernelElement[]>([]);
    const [query, setQuery] = useState('');
    /** Files of the standard libraries that hold something called like the search. */
    const [holding, setHolding] = useState<Set<string>>(new Set());
    const [chosen, setChosen] = useState<Record<string, string>>({});
    const [into, setInto] = useState('');
    const [message, setMessage] = useState('');
    const [question, setQuestion] = useState<Question | null>(null);
    const [working, setWorking] = useState(false);
    const [folderDraft, setFolderDraft] = useState<string | null>(null);
    const [newName, setNewName] = useState<string | null>(null);
    /** The save form; values the person did not change are proposed. */
    const [form, setForm] = useState<{ id?: string; version?: string; description?: string } | null>(null);
    const [formError, setFormError] = useState<{ text: string; exists?: boolean } | null>(null);
    const alive = useRef(true);

    const refresh = useCallback(async () => {
        const reply = await shelf.request({ action: 'list' });
        if (alive.current) setList(reply);
    }, [shelf]);
    useEffect(() => {
        alive.current = true;
        void refresh();
        window.addEventListener('focus', refresh);
        return () => { alive.current = false; window.removeEventListener('focus', refresh); };
    }, [refresh]);
    useEffect(() => {
        store.client.library().then(reply => { if (alive.current) setStandard(reply.elements); }, error => store.report(error));
    }, [store]);
    useEffect(() => {
        const words = query.trim();
        setHolding(new Set());
        if (words.length < 2) return;
        let stale = false;
        const timer = setTimeout(() => {
            store.client.searchLibrary(words, undefined, 500).then(reply => { if (!stale) setHolding(new Set(reply.elements.map(element => element.file))); }, () => {});
        }, 200);
        return () => { stale = true; clearTimeout(timer); };
    }, [query, store]);
    useEffect(() => {
        if (!saving) return;
        setForm({ id: saving.id });
        setFormError(null);
        store.savingShown();
    }, [saving, store]);

    /** Runs one action; its reason for failing is shown, and the shelf is listed again. */
    const act = async (job: () => Promise<void>) => {
        setMessage('');
        setWorking(true);
        try {
            await job();
        } catch (error) {
            setMessage((error as Error).message);
        } finally {
            setWorking(false);
            await refresh();
        }
    };
    const must = (reply: ShelfReply) => {
        if (!reply.ok) throw new Error(reply.message ?? 'The library shelf did not answer.');
        return reply;
    };

    const used = usedLibraries(files);
    const onShelf = useMemo(() => {
        const byName = new Map<string, LibraryInfo[]>();
        for (const item of list.libraries ?? []) byName.set(item.name, [...byName.get(item.name) ?? [], item]);
        byName.forEach(versions => versions.sort((a, b) => compareVersions(b.version, a.version)));
        return byName;
    }, [list]);

    /** Update and remove: at once when nothing would be lost, else after the question. */
    const change = (name: string, version: string | null) => act(async () => {
        const prepared = await prepareChange(store, shelf, name, version);
        if (!prepared.lost.length) return prepared.apply();
        setQuestion({
            title: version ? `Update ${name} to ${version}?` : `Remove ${name}?`,
            text: `These would get errors: ${lossText(prepared.lost)}.`,
            yes: version ? 'Update anyway' : 'Remove anyway',
            run: prepared.apply,
        });
    });

    // ---- the save form ----
    const packages = elements.filter(element => !isReadOnly(element) && isPackage(element) && element['@type'] !== 'Namespace' && element.name);
    const labelOf = (element: KernelElement) => packages.filter(item => item.name === element.name).length > 1 ? element.qualifiedName! : element.name!;
    const selected = packages.find(element => element.id === form?.id) ?? packages[0];
    const newest = selected ? onShelf.get(selected.name!)?.[0] : undefined;
    const version = form?.version ?? (newest ? nextPatch(newest.version) : '1.0.0');
    const description = form?.description ?? selected?.doc ?? '';
    /** Errors in the package itself would travel with the library. */
    const faults = !form || !selected ? 0 : diagnostics.filter(item => {
        if (item.severity !== 'error') return false;
        for (let element = byId.get(item.elementId ?? ''); element; element = byId.get(element.ownerId ?? '')) if (element.id === selected.id) return true;
        return false;
    }).length;

    const save = (replace: boolean) => act(async () => {
        setFormError(null);
        if (!selected) return;
        if (!/^\d+\.\d+\.\d+$/.test(version)) return setFormError({ text: 'Write the version as three numbers, such as 1.0.0.' });
        let extracted;
        try {
            extracted = await store.client.extractLibrary(store.getState().files, selected.id);
        } catch (error) {
            const body = (error as { body?: { error?: { reason?: string; fix?: string } } }).body?.error;
            return setFormError({ text: [(error as Error).message, body?.reason, body?.fix].filter(Boolean).join(' ') });
        }
        if (extracted.missing.length) {
            const needed = extracted.missing.map(item => `${item.qualifiedName || item.name} (used by ${[item.usedBy].flat().join(', ')})`);
            return setFormError({ text: `${extracted.name} was not saved. It needs what is neither in it nor in a library: ${lossText(needed)}. Move that into the package, or save it as a library first.` });
        }
        const file = `${extracted.name.replace(/[\\/:*?"<>|@]/g, '_').replace(/^\.+/, '_')}.sysml`;
        const reply = await shelf.request({
            action: 'save', replace,
            library: { name: extracted.name, version, description, uses: extracted.uses, files: [{ path: file, text: extracted.text }] },
        });
        if (reply.code === 'EXISTS') return setFormError({ text: `${extracted.name} ${version} is already on the shelf. Give a new version, or choose Replace.`, exists: true });
        if (!reply.ok) return setFormError({ text: reply.message ?? 'The library was not saved.' });
        setForm(null);
        setMessage(`${extracted.name} ${version} is saved.`);
    });

    // ---- import of a file ----
    const importFile = (file: File) => act(async () => {
        const { library } = must(await shelf.request({ action: 'unpack', fileName: file.name, base64: await toBase64(file) }));
        const reply = await shelf.request({ action: 'save', library: library! });
        if (reply.code === 'EXISTS') {
            setQuestion({
                title: `Replace ${library!.name} ${library!.version}?`, text: 'This version is already on the shelf.', yes: 'Replace',
                run: async () => { must(await shelf.request({ action: 'save', library: library!, replace: true })); },
            });
        } else must(reply);
    });

    const chooseFolder = () => {
        if (isDesktop()) return void act(async () => { const reply = await shelf.request({ action: 'folder' }); if (reply.code !== 'CANCELLED') must(reply); });
        setFolderDraft(list.folder ?? '');
    };

    // ---- standard libraries ----
    const targets = rootPackages(files, elements, byId);
    const everyPackage = [...targets, ...packages.filter(element => !targets.includes(element))];
    const target = everyPackage.find(element => element.id === into) ?? targets[0] ?? null;
    const words = query.trim().toLowerCase();
    const shown = standard.filter(element => !words || element.name?.toLowerCase().includes(words) || holding.has(element.file));
    const groupOf = (element: KernelElement) => GROUPS.find(([, prefix]) => element.file.startsWith(prefix))![0];

    const rootDoc = (name: string) => elements.find(element => isLibraryPath(element.file) && element.name === name && !byId.has(element.ownerId ?? ''));
    const off = working || busy;

    return (
        <div data-help-topic="sysml-v2-libraries" className="v2-lib">
            {message && <div className="v2-message" role="status" data-testid="v2-lib-message"><span>{message}</span><button type="button" onClick={() => setMessage('')}>Dismiss</button></div>}

            <section aria-label="Used in this model">
                <h4>Used in this model</h4>
                {!used.length && <p className="v2-muted">No library of yours is used yet.</p>}
                <ul>
                    {used.map(item => {
                        const info = onShelf.get(item.name)?.find(entry => entry.version === item.version);
                        const latest = onShelf.get(item.name)?.[0];
                        return (
                            <li key={item.name} data-testid={`v2-lib-used-${item.name}`}>
                                <strong>{item.name}</strong><span>{item.version}</span>
                                <span className="v2-lib-doc">{firstSentence(rootDoc(item.name)?.doc ?? info?.description ?? null)}</span>
                                {latest && compareVersions(latest.version, item.version) > 0 && (
                                    <button type="button" className="ui-control v2-button v2-primary" data-testid={`v2-lib-update-${item.name}`} disabled={off}
                                        onClick={() => { void change(item.name, latest.version); }}>Update to {latest.version}</button>
                                )}
                                <button type="button" className="ui-control v2-button" data-testid={`v2-lib-remove-${item.name}`} disabled={off}
                                    aria-label={`Remove ${item.name} from the model`} onClick={() => { void change(item.name, null); }}>Remove</button>
                            </li>
                        );
                    })}
                </ul>
            </section>

            <section aria-label="My libraries">
                <h4>My libraries</h4>
                <div className="v2-inline">
                    <span className="v2-muted v2-lib-folder" data-testid="v2-lib-folder">{list.folder}</span>
                    <button type="button" className="ui-control v2-button" disabled={off} onClick={chooseFolder}>Change folder…</button>
                </div>
                {folderDraft !== null && (
                    <form className="v2-inline" onSubmit={event => {
                        event.preventDefault();
                        void act(async () => { must(await shelf.request({ action: 'folder', path: folderDraft.trim() })); setFolderDraft(null); });
                    }}>
                        <input aria-label="Folder of your libraries" value={folderDraft} onChange={event => setFolderDraft(event.target.value)} />
                        <button type="submit" className="ui-control v2-button">Use this folder</button>
                        <button type="button" className="ui-control v2-button" onClick={() => setFolderDraft(null)}>Cancel</button>
                    </form>
                )}
                {!list.ok && <p className="v2-error" role="alert">{list.message}</p>}
                <div className="v2-inline">
                    <button type="button" className="ui-control v2-button v2-primary" data-testid="v2-lib-save-new" onClick={() => { setForm({}); setFormError(null); }}>Save a package as library…</button>
                    <button type="button" className="ui-control v2-button" data-testid="v2-lib-new" onClick={() => setNewName('')}>New library…</button>
                    <label className="ui-control v2-button">Import a file…
                        <input type="file" accept=".kpar,.sysml,.kerml" className="v2-hidden" data-testid="v2-lib-import" onChange={event => {
                            const file = event.target.files?.[0];
                            event.target.value = '';
                            if (file) void importFile(file);
                        }} />
                    </label>
                </div>
                {newName !== null && (
                    <form className="v2-inline" onSubmit={event => {
                        event.preventDefault();
                        const name = newName.trim();
                        if (!name) return;
                        void act(async () => {
                            await newLibrary(store, name);
                            setNewName(null);
                            setMessage(`The library package ${quoteName(name)} is in the model. Fill it with the normal tools, then save it here.`);
                        });
                    }}>
                        <input aria-label="Name of the new library" placeholder="name of the library" data-testid="v2-lib-new-name" autoFocus value={newName} onChange={event => setNewName(event.target.value)} />
                        <button type="submit" className="ui-control v2-button" data-testid="v2-lib-new-create" disabled={!newName.trim() || off}>Create</button>
                        <button type="button" className="ui-control v2-button" onClick={() => setNewName(null)}>Cancel</button>
                    </form>
                )}
                {form && (
                    <form className="v2-lib-form" aria-label="Save as library" onSubmit={event => { event.preventDefault(); void save(false); }}>
                        {!selected ? <p className="v2-muted">The model has no package to save. Create a package first.</p> : (
                            <>
                                <label className="v2-field"><span>Package</span>
                                    <select data-testid="v2-lib-package" value={selected.id} onChange={event => { setForm({ id: event.target.value }); setFormError(null); }}>
                                        {packages.map(element => <option key={element.id} value={element.id}>{labelOf(element)}</option>)}
                                    </select>
                                </label>
                                <label className="v2-field"><span>Version</span>
                                    <input data-testid="v2-lib-version" value={version} onChange={event => { setForm({ ...form, id: selected.id, version: event.target.value.trim() }); setFormError(null); }} />
                                </label>
                                <label className="v2-field v2-lib-wide"><span>Description</span>
                                    <textarea value={description} data-testid="v2-lib-description" onChange={event => setForm({ ...form, id: selected.id, description: event.target.value })} />
                                </label>
                            </>
                        )}
                        {faults > 0 && <p className="v2-warning v2-lib-wide" role="alert" data-testid="v2-lib-warning">This package has {faults} {faults === 1 ? 'error' : 'errors'} of its own (see Problems). They would be saved with the library.</p>}
                        {formError && <p className="v2-error v2-lib-wide" role="alert" data-testid="v2-lib-error">{formError.text}</p>}
                        <div className="v2-inline v2-lib-wide">
                            {selected && <button type="submit" className="ui-control v2-button v2-primary" data-testid="v2-lib-save" disabled={off}>{faults ? 'Save anyway' : 'Save'}</button>}
                            {formError?.exists && <button type="button" className="ui-control v2-button v2-danger" data-testid="v2-lib-replace" disabled={off} onClick={() => { void save(true); }}>Replace</button>}
                            <button type="button" className="ui-control v2-button" onClick={() => setForm(null)}>Cancel</button>
                        </div>
                    </form>
                )}
                {list.ok && !onShelf.size && <p className="v2-muted">No library is saved yet.</p>}
                <ul>
                    {[...onShelf].map(([name, versions]) => {
                        const picked = versions.find(item => item.version === chosen[name]) ?? versions[0];
                        const ref: LibraryRef = { name, version: picked.version };
                        const usedVersion = used.find(item => item.name === name)?.version;
                        return (
                            <li key={name} data-testid={`v2-lib-shelf-${name}`}>
                                <strong>{name}</strong><span>{picked.version}</span>
                                <span className="v2-lib-doc">{firstSentence(picked.description)}</span>
                                {versions.length > 1 && (
                                    <select aria-label={`Version of ${name}`} value={picked.version} onChange={event => setChosen({ ...chosen, [name]: event.target.value })}>
                                        {versions.map(item => <option key={item.version}>{item.version}</option>)}
                                    </select>
                                )}
                                <button type="button" className="ui-control v2-button v2-primary" data-testid={`v2-lib-use-${name}`} disabled={off || usedVersion === picked.version}
                                    onClick={() => { void act(() => useLibrary(store, shelf, ref)); }}>{usedVersion === picked.version ? 'Used' : 'Use'}</button>
                                <button type="button" className="ui-control v2-button" data-testid={`v2-lib-edit-${name}`} disabled={off}
                                    onClick={() => { void act(async () => { await openForEditing(store, shelf, ref); setMessage(`${name} is in the model now and can be changed. Save it here with a new version.`); }); }}>Open for editing</button>
                                <button type="button" className="ui-control v2-button" data-testid={`v2-lib-export-${name}`} disabled={off}
                                    aria-label={`Export ${name} as a file`} onClick={() => {
                                        void act(async () => {
                                            const { library } = must(await shelf.request({ action: 'read', ...ref }));
                                            const packed = must(await shelf.request({ action: 'pack', library: library! }));
                                            download(packed.fileName!, packed.base64!);
                                        });
                                    }}>Export</button>
                                <button type="button" className="ui-control v2-button" data-testid={`v2-lib-delete-${name}`} disabled={off}
                                    aria-label={`Delete ${name} from the shelf`} onClick={() => setQuestion({
                                        title: `Delete ${name} ${picked.version}?`, text: 'It is deleted from the library folder. Models that use it keep their copy.', yes: 'Delete',
                                        run: async () => { must(await shelf.request({ action: 'remove', ...ref })); },
                                    })}>Delete</button>
                            </li>
                        );
                    })}
                </ul>
                {!!list.problems?.length && (
                    <ul className="v2-lib-problems" aria-label="Files that cannot be read">
                        {list.problems.map(item => <li key={item.file} className="v2-warning">{item.file}: {item.message}</li>)}
                    </ul>
                )}
            </section>

            <section aria-label="Standard libraries" data-testid="v2-lib-standard">
                <h4>Standard libraries</h4>
                <div className="v2-inline">
                    <input aria-label="Search the standard libraries" placeholder="Search names and contents" data-testid="v2-lib-search" value={query} onChange={event => setQuery(event.target.value)} />
                    {target && (
                        <label className="v2-inline">Import into
                            <select data-testid="v2-lib-into" value={target.id} onChange={event => setInto(event.target.value)}>
                                {everyPackage.map(element => <option key={element.id} value={element.id}>{labelOf(element)}</option>)}
                            </select>
                        </label>
                    )}
                </div>
                {GROUPS.map(([group]) => {
                    const rows = shown.filter(element => groupOf(element) === group);
                    if (!rows.length) return null;
                    return (
                        <React.Fragment key={group}>
                            <h5>{group}</h5>
                            <ul>
                                {rows.map(element => {
                                    const name = element.name!;
                                    const done = isImported(name, target, elements, byId);
                                    return (
                                        <li key={element.id} data-testid={`v2-lib-std-${name}`}>
                                            <strong>{name}</strong>
                                            <span className="v2-lib-doc" title={element.doc ?? ''}>{firstSentence(element.doc)}</span>
                                            {done ? <span className="v2-lib-done">imported</span> : (
                                                <button type="button" className="ui-control v2-button" data-testid={`v2-lib-import-${name}`} disabled={off}
                                                    aria-label={`Import ${name} into the model`} onClick={() => { void act(() => importLibrary(store, name, target?.id)); }}>Import into model</button>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        </React.Fragment>
                    );
                })}
                {!!standard.length && !shown.length && <p className="v2-muted">Nothing is called like that.</p>}
            </section>

            {question && <Confirm question={question} onClose={() => setQuestion(null)} onYes={() => { const run = question.run; setQuestion(null); void act(run); }} />}
        </div>
    );
}
