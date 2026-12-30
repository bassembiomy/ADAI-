/**
 * Using, updating, removing and importing libraries. A used library is files of the project under `@libraries/`, so
 * every change is a replacement of files: it is prepared completely, then made as one undoable step or not at all.
 */
import type { AnalyzeResult, KernelElement, KernelFile } from '../client/types';
import type { ModelStore } from '../ui/store';
import { displayName, isLibraryPath, isPackage, isReadOnly, quoteName, userFiles } from '../ui/model';
import { newErrors, problemKey } from '../ui/problemList';
import type { Library, LibraryRef, ShelfClient } from './shelfClient';

export interface UsedLibrary extends LibraryRef { files: KernelFile[] }

export function usedLibraries(files: KernelFile[]): UsedLibrary[] {
    const found = new Map<string, UsedLibrary>();
    for (const file of files) {
        const match = /^@libraries\/(.+?)@(\d+\.\d+\.\d+)\//.exec(file.path);
        if (!match) continue;
        const [, name, version] = match;
        const library = found.get(name) ?? { name, version, files: [] };
        library.files.push(file);
        found.set(name, library);
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function compareVersions(a: string, b: string) {
    const left = a.split('.').map(Number);
    const right = b.split('.').map(Number);
    return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}
export const nextPatch = (version: string) => version.replace(/\d+$/, patch => String(Number(patch) + 1));

const without = (files: KernelFile[], name: string) => {
    const gone = new Set(usedLibraries(files).find(library => library.name === name)?.files ?? []);
    return files.filter(file => !gone.has(file));
};
const copyOf = (library: Library): KernelFile[] =>
    library.files.map(file => ({ path: `@libraries/${library.name}@${library.version}/${file.path}`, text: file.text }));

/** The kernel's view of the model as it is now. */
export async function analysisOf(store: ModelStore): Promise<AnalyzeResult & { byId: Map<string, KernelElement> }> {
    const state = store.getState();
    if (state.analyzed && state.analyzedFiles === state.files) return state;
    const result = await store.client.preview(state.files);
    return { ...result, byId: new Map(result.elements.map(element => [element.id, element])) };
}

export const rootsOf = (elements: KernelElement[], byId: Map<string, KernelElement>) =>
    elements.filter(element => !isReadOnly(element) && (!element.ownerId || !byId.has(element.ownerId)));

async function ownRootNames(store: ModelStore) {
    const { elements, byId } = await analysisOf(store);
    return new Set(rootsOf(elements, byId).map(element => element.name).filter(Boolean));
}

/** The files to add for a library and everything it uses; all of them or an error. */
async function collect(shelf: ShelfClient, wanted: LibraryRef, files: KernelFile[], roots: Set<string | null>): Promise<KernelFile[]> {
    const present = new Map(usedLibraries(files).map(library => [library.name, library.version]));
    const added: KernelFile[] = [];
    const visit = async (ref: LibraryRef, neededBy: string | null) => {
        const have = present.get(ref.name);
        if (have === ref.version) return;
        const who = neededBy ? `${neededBy} needs ${ref.name} ${ref.version}` : `${ref.name} ${ref.version} was chosen`;
        if (have) throw new Error(`${who}, but the model already uses ${ref.name} ${have}. Nothing was changed.`);
        if (roots.has(ref.name)) throw new Error(`The model already has a package "${ref.name}" of its own, so the library cannot be used. Rename that package first.`);
        const reply = await shelf.request({ action: 'read', name: ref.name, version: ref.version });
        if (!reply.ok || !reply.library) {
            throw new Error(`${who}, but it cannot be read from the shelf: ${reply.message ?? 'no reason given'}. Nothing was changed.`);
        }
        present.set(ref.name, ref.version);
        added.push(...copyOf(reply.library));
        for (const used of reply.library.uses) await visit(used, `${ref.name} ${ref.version}`);
    };
    await visit(wanted, null);
    return added;
}

async function apply(store: ModelStore, base: KernelFile[], next: KernelFile[]) {
    if (!await store.replaceFiles(base, next)) throw new Error('The model changed meanwhile. Try again.');
}

export async function useLibrary(store: ModelStore, shelf: ShelfClient, wanted: LibraryRef) {
    const base = store.getState().files;
    const added = await collect(shelf, wanted, base, await ownRootNames(store));
    if (added.length) await apply(store, base, [...base, ...added]);
}

export interface Change {
    /** Elements that would have a new error. */
    lost: string[];
    apply(): Promise<void>;
}

/** Elements of the model that would have an error after the change. */
async function lostBy(store: ModelStore, next: KernelFile[]): Promise<string[]> {
    const before = await analysisOf(store);
    const after = await store.client.preview(next);
    const byId = new Map(after.elements.map(element => [element.id, element]));
    const brought = new Set(newErrors(before.diagnostics, after.diagnostics));
    const names = after.diagnostics.filter(item => item.severity === 'error' && brought.has(problemKey(item))).map(item => {
        let element = byId.get(item.elementId ?? '');
        if (element && isLibraryPath(element.file) || !element && isLibraryPath(item.file)) {
            return `library ${usedLibraries(next).find(library => library.files.some(file => file.path === item.file))?.name ?? item.file}`;
        }
        while (element && !element.name) element = byId.get(element.ownerId ?? '');
        return element ? displayName(element, byId) : item.file;
    });
    return [...new Set(names)];
}

/** Another version in place of the used one (`version: null`: none), not yet made. */
export async function prepareChange(store: ModelStore, shelf: ShelfClient, name: string, version: string | null): Promise<Change> {
    const base = store.getState().files;
    let next = without(base, name);
    if (version) next = [...next, ...await collect(shelf, { name, version }, next, await ownRootNames(store))];
    return { lost: await lostBy(store, next), apply: () => apply(store, base, next) };
}

const fileName = (name: string) => name.replace(/[\\/:*?"<>|@]/g, '_').replace(/^\.+/, '_');
function freePath(path: string, files: KernelFile[]) {
    const [, stem, extension] = /^(.*?)(\.(?:sysml|kerml))$/i.exec(path)!;
    const taken = new Set(files.map(file => file.path.toLowerCase()));
    let free = path;
    for (let i = 2; taken.has(free.toLowerCase()); i++) free = `${stem}-${i}${extension}`;
    return free;
}

/** Puts the library into the model as files of its own, in place of a used copy. */
export async function openForEditing(store: ModelStore, shelf: ShelfClient, wanted: LibraryRef) {
    const reply = await shelf.request({ action: 'read', ...wanted });
    if (!reply.ok || !reply.library) throw new Error(reply.message ?? 'The library cannot be read.');
    const base = store.getState().files;
    const roots = await ownRootNames(store);
    if (roots.has(wanted.name)) throw new Error(`The model already has a package "${wanted.name}" of its own. It is that one you edit and save.`);
    let next = without(base, wanted.name);
    for (const used of reply.library.uses) next = [...next, ...await collect(shelf, used, next, roots)];
    for (const file of reply.library.files) {
        next = [...next, { path: freePath(fileName(file.path.split('/').pop()!), next), text: file.text }];
    }
    await apply(store, base, next);
}

/** An empty library package in a file of its own. */
export async function newLibrary(store: ModelStore, name: string) {
    const base = store.getState().files;
    if ((await ownRootNames(store)).has(name) || usedLibraries(base).some(library => library.name === name)) {
        throw new Error(`The model already has a package "${name}".`);
    }
    const path = freePath(`${fileName(name)}.sysml`, base);
    const added = await store.client.edit(base, { type: 'addFile', path });
    const made = await store.client.edit(added.files, { type: 'create', ownerId: null, file: path, kind: 'library-package', name });
    await apply(store, base, made.files);
}

/** Where imports go unless another package is chosen. */
export function rootPackages(files: KernelFile[], elements: KernelElement[], byId: Map<string, KernelElement>) {
    const order = userFiles(files).map(file => file.path);
    return rootsOf(elements, byId).filter(isPackage)
        .sort((a, b) => order.indexOf(a.file) - order.indexOf(b.file) || a.range.start - b.range.start);
}

const imports = (element: KernelElement, name: string) => /Import$/.test(element['@type'])
    && element.ends.some(end => end.name.replace(/(::\*{1,2})+$/, '').replace(/^'(.*)'$/, '$1') === name);

/** `into`: a package of the model; null: the top of the first file. */
export const isImported = (name: string, into: KernelElement | null, elements: KernelElement[], byId: Map<string, KernelElement>) =>
    (into ? into.childIds.map(id => byId.get(id)!).filter(Boolean) : rootsOf(elements, byId)).some(element => imports(element, name));

export async function importLibrary(store: ModelStore, name: string, intoId?: string) {
    const { elements, byId } = await analysisOf(store);
    const { files } = store.getState();
    const into = (intoId ? byId.get(intoId) : undefined) ?? rootPackages(files, elements, byId)[0] ?? null;
    if (isImported(name, into, elements, byId)) return;
    const result = await store.edit({
        type: 'create', ownerId: into?.id ?? null, ...(into ? {} : { file: userFiles(files)[0].path }), kind: 'import', target: quoteName(name),
    });
    if (!result) throw new Error(store.getState().notice?.text ?? 'The import was not made.');
}
