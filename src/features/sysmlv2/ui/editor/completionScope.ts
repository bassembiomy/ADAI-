/** What the names of the model mean at a place: owners, members, visible names and how to write them. */
import type { KernelElement, Ref } from '../../client/types';
import { ancestors, childrenOf, isDefinition, isPackage, quoteName } from '../model';
import { KERML_KEYWORDS, SYSML_KEYWORDS } from './syntax';
import type { Frame, ImportedPath } from './completionText';

export interface Index {
    byId: Map<string, KernelElement>;
    /** Top-level elements of all files. */
    roots: KernelElement[];
    all: KernelElement[];
}

const indexes = new WeakMap<KernelElement[], Index>();
export function indexOf(elements: KernelElement[]): Index {
    let index = indexes.get(elements);
    if (!index) {
        const byId = new Map(elements.map(element => [element.id, element]));
        const all = elements.filter(element => !element.isLibrary);
        index = { byId, all, roots: all.filter(element => !element.ownerId || !byId.has(element.ownerId)) };
        indexes.set(elements, index);
    }
    return index;
}

const NOT_A_MEMBER = /Import$|Expose$|^(Documentation|Comment|TextualRepresentation|MetadataUsage|Dependency)$/;
export const isFeature = (element: KernelElement) =>
    !isDefinition(element) && !isPackage(element) && !NOT_A_MEMBER.test(element['@type']);

export const written = (name: string) => (SYSML_KEYWORDS.has(name) || KERML_KEYWORDS.has(name) ? `'${name}'` : quoteName(name));

const targets = (refs: Ref[], index: Index) => refs.map(ref => index.byId.get(ref.targetId ?? '')).filter((item): item is KernelElement => !!item);
/** What an element takes members from: its types and what it specializes or redefines. */
export const generals = (element: KernelElement, index: Index) =>
    targets([...element.types, ...element.specializes, ...element.redefines, ...element.references], index).filter(item => item !== element);

export function conforms(element: KernelElement, general: KernelElement, index: Index, seen = new Set<string>()): boolean {
    if (element === general) return true;
    if (seen.has(element.id)) return false;
    seen.add(element.id);
    return generals(element, index).some(item => conforms(item, general, index, seen));
}

export type Names = Map<string, KernelElement>;
const add = (names: Names, element: KernelElement) => {
    for (const name of [element.name, element.shortName]) if (name && !names.has(name)) names.set(name, element);
};

/** Members by name, own before inherited before imported. `inside`: seen from within, private ones too. */
export function members(namespace: KernelElement, index: Index, inside = false, seen = new Set<string>()): Names {
    const names: Names = new Map();
    if (seen.has(namespace.id)) return names;
    seen.add(namespace.id);
    const owned = childrenOf(namespace, index.byId);
    for (const child of owned) if (!NOT_A_MEMBER.test(child['@type']) && (inside || child.visibility !== 'private')) add(names, child);
    for (const general of generals(namespace, index)) members(general, index, false, seen).forEach(item => add(names, item));
    addImported(names, owned.filter(child => inside || child.visibility === 'public'), index, seen);
    return names;
}

function addImported(names: Names, owned: KernelElement[], index: Index, seen: Set<string>) {
    for (const imported of owned) {
        if (!/Import$/.test(imported['@type'])) continue;
        for (const end of imported.ends) {
            const target = index.byId.get(end.targetId ?? '');
            if (!target) continue;
            if (!/^Namespace/.test(imported['@type'])) add(names, target);
            if (/^Namespace/.test(imported['@type']) || end.isNamespace) members(target, index, false, seen).forEach(item => add(names, item));
        }
    }
}

/** The elements of the open blocks, outermost first. A block the model does not know gets a stand-in. */
export function ownersOf(frames: Frame[], path: string, index: Index): KernelElement[] {
    const owners: KernelElement[] = [];
    for (const frame of frames) {
        const parent = owners.at(-1);
        const candidates = (parent ? childrenOf(parent, index.byId) : index.roots).filter(element => element.file === path
            && (frame.name ? element.name === frame.name || element.shortName === frame.name
                : element['@type'] === frame.type && !element.declaredName && (!frame.redefined || element.name === frame.redefined)));
        const distance = (element: KernelElement) => Math.abs(element.range.start - frame.start);
        const found = candidates.sort((a, b) => distance(a) - distance(b))[0];
        owners.push(found ?? {
            id: `~${owners.length}`, '@type': frame.type, name: frame.name, declaredName: frame.name, shortName: null,
            ownerId: parent?.id ?? null, childIds: [], file: path, range: { start: frame.start, end: frame.start },
            types: [], specializes: [], redefines: [], references: [], ends: [], isLibrary: false, visibility: 'public',
        } as unknown as KernelElement);
    }
    return owners;
}

export interface Scope {
    index: Index;
    /** Innermost last. */
    owners: KernelElement[];
    owner: KernelElement | null;
    /** Every import in force, innermost first. */
    imports: ImportedPath[];
    /** Simple name to what it means here. */
    visible: Names;
    /** How many blocks further out than the caret a visible element is found. */
    distance: Map<KernelElement, number>;
}

export function scopeAt(path: string, frames: Frame[], fileImports: ImportedPath[], index: Index): Scope {
    const imports = [...frames.map(frame => frame.imports).reverse().flat(), ...fileImports];
    return scopeOf(ownersOf(frames, path, index), path, imports, index);
}

/** The scope inside the innermost of `owners`, in the file `path`. */
export function scopeOf(owners: KernelElement[], path: string, imports: ImportedPath[], index: Index): Scope {
    const visible: Names = new Map();
    const distance = new Map<KernelElement, number>();
    const merge = (names: Names, depth: number) => names.forEach((element, name) => {
        if (visible.has(name)) return;
        visible.set(name, element);
        if (!distance.has(element)) distance.set(element, depth);
    });
    for (let i = owners.length - 1; i >= 0; i--) merge(members(owners[i], index, true), owners.length - 1 - i);
    const top: Names = new Map();
    index.roots.forEach(element => { if (!NOT_A_MEMBER.test(element['@type'])) add(top, element); });
    addImported(top, index.roots.filter(element => element.file === path), index, new Set());
    merge(top, owners.length);
    return { index, owners, owner: owners.at(-1) ?? null, imports, visible, distance };
}

/** How to write a reference to `element`: its name where that means it, else qualified from the nearest visible namespace. */
export function nameAt(element: KernelElement, scope: Scope): string | null {
    const chain = [...ancestors(element, scope.index.byId).reverse(), element];
    const segments: string[] = [];
    for (let i = chain.length - 1; i >= 0; i--) {
        const name = chain[i].name ?? chain[i].shortName;
        if (!name) return null;
        segments.unshift(written(name));
        if (scope.visible.get(name) === chain[i]) return segments.join('::');
        // Further out the segment is read from outside, where a private member cannot be named.
        if (chain[i].visibility === 'private') return null;
    }
    return null;
}

/** Whether `import path::*` is in force, so that the members of that library package are simple names. */
export const importsAll = (scope: Scope, path: string) => scope.imports.some(item => item.all
    && (item.path.join('::') === path || item.path.join('::') === 'ISQ' && path.startsWith('ISQ')));
