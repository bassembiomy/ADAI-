/** What may be chosen where a definition is assigned, grouped by the library it comes from. */
import type { KernelElement } from '../client/types';
import type { KernelClient } from '../client/kernelClient';
import { compareVersions, usedLibraries } from '../libraries/actions';
import type { LibraryInfo } from '../libraries/shelfClient';
import { match } from './editor/completion';
import { indexOf, scopeOf, written, type Scope } from './editor/completionScope';
import { ancestors, childrenOf, isDefinition, isLibraryPath, isPackage, referenceName } from './model';
import type { ModelStore } from './store';
import { keywordOf, SCALARS, TYPES } from './typeRules';

export interface TypeChoice {
    element: KernelElement;
    name: string;
    /** The package of the library it is in, where that is not the one of the group. */
    section: string | null;
    /** What is written when it is chosen. */
    insert: string;
    detail: string;
}
export interface TypeGroup {
    id: string; title: string; badge?: string;
    source: 'model' | 'library' | 'standard' | 'basic' | 'shelf' | 'search';
    choices: TypeChoice[];
    note?: string;
}
type Accepts = (element: KernelElement) => boolean;

/* ---- the standard libraries, read once per client ---- */

interface Standard { roots: () => Promise<KernelElement[]>; contents: (id: string) => Promise<KernelElement[]> }
const cache = new WeakMap<KernelClient, Standard>();

function standardOf(client: KernelClient): Standard {
    let found = cache.get(client);
    if (!found) {
        const read = new Map<string, Promise<KernelElement[]>>();
        const load = (id: string) => {
            let reply = read.get(id);
            if (!reply) {
                reply = client.library(id || undefined).then(body => body.elements);
                reply.catch(() => read.delete(id));
                read.set(id, reply);
            }
            return reply;
        };
        cache.set(client, found = { roots: () => load(''), contents: load });
    }
    return found;
}

const isImport = (element: KernelElement) => /Import$/.test(element['@type']);
const isType = (element: KernelElement) => isDefinition(element) || element['@type'] === 'DataType';
/** The first segment of the name an import was written with. */
const packageOf = (name: string) => name.split('::')[0].replace(/^'(.*)'$/, '$1');

/* ---- what a name means at the place ---- */

interface Place {
    scope: Scope;
    /** What the imports of standard libraries make visible: name to the elements that carry it. */
    imported: Map<string, Set<string>>;
    insert: (element: KernelElement) => string | null;
}

async function placeOf(store: ModelStore, namespace: KernelElement | null): Promise<Place> {
    const { elements, byId } = store.getState();
    const index = indexOf(elements);
    const owners = namespace ? [...ancestors(namespace, byId).reverse(), namespace] : [];
    const path = namespace?.file ?? index.roots.find(element => !isLibraryPath(element.file))?.file ?? '';
    const scope = scopeOf(owners, path, [], index);
    const standard = standardOf(store.client);
    const imported = new Map<string, Set<string>>();
    const see = (name: string | null, id: string) => { if (name) imported.set(name, (imported.get(name) ?? new Set()).add(id)); };
    const seen = new Set<string>();
    /** Public members of a standard package and of what it passes on. */
    const exported = async (id: string) => {
        if (seen.has(id)) return;
        seen.add(id);
        for (const child of await standard.contents(id)) {
            if (child.visibility !== 'public') continue;
            if (!isImport(child)) { see(child.name, child.id); see(child.shortName, child.id); continue; }
            for (const end of child.ends) {
                if (!end.targetId) continue;
                if (/^Namespace/.test(child['@type'])) await exported(end.targetId);
                else see(end.name.split('::').pop()!, end.targetId);
            }
        }
    };
    const follow = async (imports: KernelElement[]) => {
        for (const item of imports.filter(isImport)) {
            for (const end of item.ends) {
                const target = byId.get(end.targetId ?? '');
                if (target) {
                    if (!seen.has(target.id) && /^Namespace/.test(item['@type'])) {
                        seen.add(target.id);
                        await follow(childrenOf(target, byId).filter(child => child.visibility === 'public'));
                    }
                } else if (end.targetId) {
                    if (/^Namespace/.test(item['@type'])) await exported(end.targetId);
                    else see(end.name.split('::').pop()!, end.targetId);
                }
            }
        }
    };
    // Without the standard libraries everything of them is written qualified.
    await follow([...owners.flatMap(owner => childrenOf(owner, byId)), ...index.roots.filter(element => element.file === path)]).catch(() => {});

    const insert = (element: KernelElement): string | null => {
        const name = element.name!;
        if (element.isLibrary) {
            const ids = imported.get(name);
            const clear = ids?.size === 1 && ids.has(element.id) && !scope.visible.has(name);
            return clear ? written(name) : element.qualifiedName;
        }
        const chain = [...ancestors(element, byId).reverse(), element];
        for (let i = chain.length - 1; i >= 0; i--) {
            const segment = chain[i].name ?? chain[i].shortName;
            if (!segment) return null;
            if (scope.visible.get(segment) === chain[i]) {
                // A library may bring the same name in; only an own member wins over it.
                if (imported.has(segment) && !owners.some(owner => owner.id === chain[i].ownerId)) return referenceName(element, byId);
                return chain.slice(i).map(item => written((item.name ?? item.shortName)!)).join('::');
            }
            if (chain[i].visibility === 'private') return null;
        }
        return null;
    };
    return { scope, imported, insert };
}

/* ---- groups ---- */

/** ISQ documents a quantity as `source: item 4-1 mass`, then its symbols: only what it is called is of use here. */
const firstSentence = (doc: string | null) => /^\s*source: item \S+ (.*)/.exec(doc ?? '')?.[1].trim() ?? (doc ?? '').trim().split(/(?<=[.!?])\s|\n\s*(?=[A-Z\n])/)[0].replace(/\s+/g, ' ');

function choice(element: KernelElement, place: Place, name = element.name!, section: string | null = null): TypeChoice[] {
    const insert = place.insert(element);
    return insert ? [{ element, name, section, insert, detail: firstSentence(element.doc) }] : [];
}

const isUnit = (item: TypeChoice) => Number(/Unit$/.test(item.element.name ?? ''));
const byName = (a: TypeChoice, b: TypeChoice) => isUnit(a) - isUnit(b) || a.name.localeCompare(b.name);

const emptyNote = (metaclass: string | null) => {
    if (!metaclass) return 'Nothing here fits.';
    const keyword = keywordOf(metaclass);
    return `Nothing here fits ${/^[aeio]/.test(keyword) ? 'an' : 'a'} ${keyword}.`;
};

/** Model and used libraries: the elements of the files. */
function ownGroups(store: ModelStore, place: Place, fits: Accepts, metaclass: string | null, feature: boolean): TypeGroup[] {
    const { elements, byId, files } = store.getState();
    const candidates = elements.filter(element => !element.isLibrary && element.name && fits(element));

    const model = new Map<string, TypeGroup>();
    for (const element of candidates.filter(item => !isLibraryPath(item.file))) {
        const owner = byId.get(element.ownerId ?? '');
        const title = owner ? owner.qualifiedName ?? owner.name ?? '(unnamed)' : 'Top level';
        const id = `model:${owner?.id ?? ''}`;
        const group = model.get(id) ?? { id, title, source: 'model' as const, choices: [] };
        group.choices.push(...choice(element, place));
        model.set(id, group);
    }

    const used = usedLibraries(files).map(library => {
        const paths = new Set(library.files.map(file => file.path));
        const choices = candidates.filter(element => paths.has(element.file)).flatMap(element => {
            const chain = [...ancestors(element, byId).reverse(), element];
            if (chain.slice(1).some(item => item.visibility === 'private')) return [];
            const names = chain.map(item => item.name ?? item.shortName);
            if (names.length > 1 && names[0] === library.name) names.shift();
            return choice(element, place, names.join('::'));
        });
        return {
            id: `library:${library.name}`, title: library.name, badge: library.version, source: 'library' as const, choices,
            ...(choices.length ? {} : { note: emptyNote(metaclass) }),
        };
    });
    // A used library is always shown, so that it is seen to be there; of features only what there is.
    return [...[...model.values()].filter(group => group.choices.length), ...used.filter(group => !feature || group.choices.length)];
}

/** The imported standard libraries, and the basic types where they are not among them. */
async function standardGroups(store: ModelStore, place: Place, fits: Accepts, metaclass: string | null): Promise<TypeGroup[]> {
    const { elements, byId } = store.getState();
    const standard = standardOf(store.client);
    const roots = await standard.roots();
    const direct = new Map<string, KernelElement>();
    const imports = elements.filter(element => !element.isLibrary && !isLibraryPath(element.file) && isImport(element))
        .sort((a, b) => a.file.localeCompare(b.file) || a.range.start - b.range.start);
    for (const end of imports.flatMap(item => item.ends)) {
        if (byId.has(end.targetId ?? '')) continue;
        const root = roots.find(item => item.id === end.targetId || item.name === packageOf(end.name));
        if (root) direct.set(root.id, root);
    }
    const listed = new Set(direct.keys());

    const offered = async (id: string, section: string | null): Promise<TypeChoice[]> => {
        const children = await standard.contents(id);
        const out = children.filter(child => child.visibility === 'public' && child.name && isType(child) && fits(child))
            .flatMap(child => choice(child, place, child.name!, section)).sort(byName);
        for (const item of children.filter(child => isImport(child) && child.visibility === 'public' && /^Namespace/.test(child['@type']))) {
            for (const end of item.ends) {
                if (!end.targetId || listed.has(end.targetId)) continue;
                listed.add(end.targetId);
                out.push(...await offered(end.targetId, end.name));
            }
        }
        return out;
    };

    const groups: TypeGroup[] = [];
    for (const root of direct.values()) {
        const choices = await offered(root.id, null);
        const units = root.name === 'SI' && metaclass === 'AttributeUsage' ? ' Its units go into Value, for example 5 [kg].' : '';
        groups.push({ id: `standard:${root.name}`, title: root.name!, source: 'standard', choices, ...(choices.length ? {} : { note: emptyNote(metaclass) + units }) });
    }
    const scalars = roots.find(item => item.name === 'ScalarValues');
    if (scalars && !listed.has(scalars.id)) {
        const rank = (item: TypeChoice) => (SCALARS.indexOf(item.name) + 1) || SCALARS.length + 1;
        const choices = (await offered(scalars.id, null)).sort((a, b) => rank(a) - rank(b));
        if (choices.length) groups.push({ id: 'basic', title: 'Basic types', source: 'basic', choices });
    }
    return groups;
}

/** Libraries kept on this computer that the model does not use, newest version of each. */
function shelfGroups(store: ModelStore, shelf: LibraryInfo[]): TypeGroup[] {
    const { elements, files } = store.getState();
    const taken = new Set([
        ...usedLibraries(files).map(library => library.name),
        ...elements.filter(element => !element.isLibrary && !element.ownerId && isPackage(element)).map(element => element.name),
    ]);
    const newest = new Map<string, LibraryInfo>();
    for (const info of shelf) {
        const other = newest.get(info.name);
        if (!taken.has(info.name) && (!other || compareVersions(info.version, other.version) > 0)) newest.set(info.name, info);
    }
    return [...newest.values()].sort((a, b) => a.name.localeCompare(b.name)).map(info => ({
        id: `shelf:${info.name}`, title: info.name, badge: info.version, source: 'shelf', choices: [], note: info.description || undefined,
    }));
}

/** What the fitting definitions are; features are asked for with `accepts`. */
const definitionsFor = (metaclass: string | null): Accepts => {
    const allowed = metaclass ? TYPES[keywordOf(metaclass)] : undefined;
    return element => (allowed ? allowed.includes(element['@type']) : isType(element));
};

/** Everything that is there before anything is typed. `accepts`: features are chosen (Subsets, Redefines), not definitions. */
export async function listGroups(store: ModelStore, scope: KernelElement | null, metaclass: string | null, shelf: LibraryInfo[] = [], accepts?: Accepts): Promise<TypeGroup[]> {
    const place = await placeOf(store, scope);
    const fits = accepts ?? definitionsFor(metaclass);
    const own = ownGroups(store, place, fits, metaclass, !!accepts);
    if (accepts) return own;
    const standard = await standardGroups(store, place, fits, metaclass).catch((error: Error): TypeGroup[] => [
        { id: 'standard', title: 'Standard libraries', source: 'standard', choices: [], note: `They could not be read: ${error.message}` },
    ]);
    return [...own, ...standard, ...shelfGroups(store, shelf)];
}

/** The groups with a hit, the best hits first within each section. */
export function filterGroups(groups: TypeGroup[], query: string): TypeGroup[] {
    if (!query) return groups;
    return groups.flatMap(group => {
        const sections = [...new Set(group.choices.map(item => item.section))];
        const choices = group.choices
            .map(item => ({ item, score: match(query, item.element.name!) }))
            .filter(entry => entry.score !== null)
            .sort((a, b) => sections.indexOf(a.item.section) - sections.indexOf(b.item.section) || a.score! - b.score!)
            .map(entry => entry.item);
        const named = group.source === 'shelf' && match(query, group.title) !== null;
        return choices.length || named ? [{ ...group, choices }] : [];
    });
}

/** Hits of the standard libraries that are not among `listed`. */
export async function searchGroups(store: ModelStore, scope: KernelElement | null, metaclass: string | null, query: string, listed: TypeGroup[], accepts?: Accepts): Promise<TypeGroup[]> {
    if (query.length < 2) return [];
    const fits = accepts ?? definitionsFor(metaclass);
    const [place, reply] = await Promise.all([placeOf(store, scope), store.client.searchLibrary(query, undefined, 200)]);
    const known = new Set(listed.flatMap(group => group.choices.map(item => item.element.id)));
    const choices = reply.elements
        .filter(element => element.name && !known.has(element.id) && element.visibility === 'public' && fits(element))
        .flatMap(element => choice(element, place, element.name!, element.qualifiedName?.split('::').slice(0, -1).join('::') || null));
    const sorted = choices.map(item => ({ item, score: match(query, item.name) ?? 3 }))
        .sort((a, b) => a.score - b.score || byName(a.item, b.item)).map(entry => ({ ...entry.item }));
    // Sections are contiguous, in the order of their best hit.
    const sections = [...new Set(sorted.map(item => item.section))];
    sorted.sort((a, b) => sections.indexOf(a.section) - sections.indexOf(b.section));
    return sorted.length ? [{ id: 'search', title: 'Other standard libraries', source: 'search', choices: sorted }] : [];
}

/** `scope`: the namespace the name is written in. `metaclass`: of the element that gets the definition; null offers every definition. */
export async function typeGroups(store: ModelStore, scope: KernelElement | null, metaclass: string | null, query = '', shelf: LibraryInfo[] = [], accepts?: Accepts): Promise<TypeGroup[]> {
    const listed = await listGroups(store, scope, metaclass, shelf, accepts);
    // A search that fails leaves what is listed.
    const found = await searchGroups(store, scope, metaclass, query, listed, accepts).catch((): TypeGroup[] => []);
    return [...filterGroups(listed, query), ...found];
}
