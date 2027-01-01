/** Pure helpers over kernel elements: tree areas, labels and text snippets. */
import type { KernelElement, KernelFile, KindInfo } from '../client/types';
import { hasNotation, notationFor } from './notation/notation';

export const AREAS = ['Structure', 'Behavior', 'Requirements', 'Analysis', 'Verification', 'Views & Viewpoints', 'Digital Thread'] as const;
export type Area = typeof AREAS[number];

const AREA_BY_BASE: Record<string, Area> = {
    Requirement: 'Requirements', Concern: 'Requirements', SatisfyRequirement: 'Requirements',
    AnalysisCase: 'Analysis', Case: 'Analysis', Calculation: 'Analysis',
    VerificationCase: 'Verification',
    View: 'Views & Viewpoints', Viewpoint: 'Views & Viewpoints', Rendering: 'Views & Viewpoints',
    Action: 'Behavior', State: 'Behavior', Constraint: 'Analysis', UseCase: 'Behavior', PerformAction: 'Behavior',
    AcceptAction: 'Behavior', SendAction: 'Behavior', AssignmentAction: 'Behavior', IfAction: 'Behavior',
    WhileLoopAction: 'Behavior', ForLoopAction: 'Behavior', TerminateAction: 'Behavior', ExhibitState: 'Behavior',
    Transition: 'Behavior', AssertConstraint: 'Requirements', IncludeUseCase: 'Behavior', EventOccurrence: 'Behavior',
    Attribute: 'Structure', Enumeration: 'Structure', Occurrence: 'Structure', Item: 'Structure', Part: 'Structure',
    Port: 'Structure', Connection: 'Structure', Interface: 'Structure', Flow: 'Structure', Reference: 'Structure',
};
const AREA_EXACT: Record<string, Area> = {
    ForkNode: 'Behavior', JoinNode: 'Behavior', DecisionNode: 'Behavior', MergeNode: 'Behavior', Behavior: 'Behavior',
    Function: 'Behavior', Predicate: 'Behavior', Interaction: 'Behavior', Step: 'Behavior', SuccessionAsUsage: 'Behavior',
    Succession: 'Behavior', SuccessionFlowUsage: 'Behavior',
    Type: 'Structure', Classifier: 'Structure', Class: 'Structure', Structure: 'Structure', DataType: 'Structure',
    Association: 'Structure', AssociationStructure: 'Structure', Feature: 'Structure', Connector: 'Structure',
    BindingConnector: 'Structure', BindingConnectorAsUsage: 'Structure',
    Dependency: 'Digital Thread', AllocationDefinition: 'Digital Thread', AllocationUsage: 'Digital Thread',
    MetadataDefinition: 'Digital Thread', MetadataUsage: 'Digital Thread',
};

export function areaOf(element: Pick<KernelElement, '@type'>): Area | null {
    const type = element['@type'];
    return AREA_EXACT[type] ?? AREA_BY_BASE[type.replace(/(Definition|Usage)$/, '')] ?? null;
}

/** A file of a used library: `@libraries/<Name>@<version>/<file>` (docs/sysmlv2/LIBRARIES.md). */
export const isLibraryPath = (path: string) => path.startsWith('@libraries/');
/** The files of the model itself. */
export const userFiles = (files: KernelFile[]) => files.filter(file => !isLibraryPath(file.path));
/** Of a standard or a used library: shown and referred to, never changed. */
export const isReadOnly = (element: Pick<KernelElement, 'isLibrary' | 'file'>) => element.isLibrary || isLibraryPath(element.file);

export const isDefinition = (element: KernelElement) =>
    notationFor(element['@type']).shape === 'definition';
export const isPackage = (element: KernelElement) => /^(Library)?Package$|^Namespace$/.test(element['@type']);

/** How an unnamed relationship reads, e.g. `satisfy massReq by car`. */
function relationshipLabel(element: KernelElement, byId: Map<string, KernelElement>): string | null {
    const meta = element['@type'];
    const endName = (end: KernelElement['ends'][number] | undefined) => end?.name ?? byId.get(end?.targetId ?? '')?.name ?? null;
    const pointed = element.references[0] ?? element.types[0];
    const reference = pointed ? byId.get(pointed.targetId ?? '')?.name ?? pointed.name : null;
    if (meta === 'SatisfyRequirementUsage') {
        const by = element.ends.find(end => end.role === 'by');
        const what = endName(element.ends.find(end => end !== by)) ?? reference;
        return what ? `satisfy ${what}${by ? ` by ${endName(by)}` : ''}` : null;
    }
    if (element.role === 'verify' || element.role === 'frame') {
        const what = reference ?? endName(element.ends[0]);
        return what ? `${element.role} ${what}` : null;
    }
    const ends = element.ends.filter(end => end.role === 'source' || end.role === 'target' || end.role === 'end')
        .sort((a, b) => Number(a.role === 'target') - Number(b.role === 'target')).map(endName).filter(Boolean) as string[];
    if (/Import$|Expose$/.test(meta)) return ends.length ? `${meta.endsWith('Expose') ? 'expose' : 'import'} ${ends.join(', ')}` : null;
    if (ends.length < 2) return null;
    const joined = (word: string, between: string) => `${word} ${ends.join(between)}`;
    if (/^(Connection|Interface)Usage$|^Connector$/.test(meta)) return joined('connect', ends.length > 2 ? ', ' : ' to ');
    if (/Binding/.test(meta)) return joined('bind', ' = ');
    if (/Flow/.test(meta)) return joined('flow', ' to ');
    if (/Succession/.test(meta)) return joined('succession', ' → ');
    if (meta === 'TransitionUsage') return joined('transition', ' → ');
    if (/Allocation/.test(meta)) return joined('allocate', ' to ');
    if (meta === 'Dependency') return joined('dependency', ' → ');
    return null;
}

export function displayName(element: KernelElement, byId: Map<string, KernelElement>): string {
    // The kernel gives a satisfaction the requirement's name; unless one was declared, say what it is.
    if (!element.declaredName) {
        const label = relationshipLabel(element, byId);
        if (label) return label;
    }
    const name = element.name ?? element.declaredName;
    if (name) return name;
    if (element.redefines[0]) return `:>> ${element.redefines[0].name}`;
    const ends = element.ends.filter(end => end.name).map(end => end.name);
    if (ends.length) return ends.join(' → ');
    const target = element.references[0] ?? element.types[0];
    if (target) return byId.get(target.targetId ?? '')?.name ?? target.name;
    return element.shortName ?? unnamed(element);
}

/** `unnamed action`: the keyword of the notation, never the name of a metaclass. */
export const unnamed = (element: KernelElement) =>
    `unnamed ${hasNotation(element['@type']) ? notationFor(element['@type']).keyword : 'element'}`;

/** `: Type [mult]` part of a usage label. */
export function typingSuffix(element: KernelElement): string {
    const types = element.types.map(ref => `${ref.conjugated ? '~' : ''}${ref.name}`).join(', ');
    return `${types ? `: ${types}` : ''}${element.multiplicity ? ` [${element.multiplicity}]` : ''}`.trim();
}

export function featureLine(element: KernelElement, byId: Map<string, KernelElement>): string {
    const prefix = [element.direction, element.isAbstract ? 'abstract' : '', element.isReference && element['@type'] !== 'ReferenceUsage' ? 'ref' : '']
        .filter(Boolean).join(' ');
    const value = element.value ? ` ${element.value.kind} ${element.value.text}` : element.expression ? ` { ${element.expression} }` : '';
    return [prefix, displayName(element, byId), typingSuffix(element)].filter(Boolean).join(' ') + value;
}

export const childrenOf = (element: KernelElement, byId: Map<string, KernelElement>): KernelElement[] =>
    element.childIds.map(id => byId.get(id)).filter((child): child is KernelElement => !!child);

export function ancestors(element: KernelElement, byId: Map<string, KernelElement>): KernelElement[] {
    const out: KernelElement[] = [];
    for (let owner = element.ownerId ? byId.get(element.ownerId) : undefined; owner; owner = owner.ownerId ? byId.get(owner.ownerId) : undefined) out.push(owner);
    return out;
}

/** A name as written in textual notation (unrestricted names are quoted). */
export const quoteName = (name: string) =>
    /^[A-Za-z_]\w*$/.test(name) ? name : `'${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** The names of a comma-separated list as the kernel takes them: one as text, several as a list. */
export function nameList(text: string): string | string[] {
    const names = (text.match(/(?:'(?:[^'\\]|\\.)*'|[^,'])+/g) ?? []).map(name => name.trim()).filter(Boolean);
    return names.length > 1 ? names : names[0] ?? '';
}

/** Qualified name in notation form, built from the ownership chain. */
export function referenceName(element: KernelElement, byId: Map<string, KernelElement>): string {
    const chain = [...ancestors(element, byId).reverse(), element].map(item => item.name ?? item.shortName);
    return chain.every(Boolean) ? chain.map(segment => quoteName(segment as string)).join('::') : element.qualifiedName ?? '';
}

export type TypeName =
    | { kind: 'keep' }
    | { kind: 'qualified'; name: string; libraryImport: boolean }
    | { kind: 'ambiguous'; candidates: string[] };

/**
 * What a simple type name written inside `from` (null = the root) should read. A name visible there, or one the
 * model does not define, stays as typed. `libraryImport`: the scope also imports a library, which may mean this name.
 */
export function resolveTypeName(written: string, from: KernelElement | null, elements: KernelElement[], byId: Map<string, KernelElement>): TypeName {
    const plain = /^'(?:[^'\\]|\\.)*'$/.test(written) ? written.slice(1, -1).replace(/\\(.)/g, '$1') : written;
    if (!plain || (plain === written && !/^[A-Za-z_]\w*$/.test(written))) return { kind: 'keep' };
    const called = (element: KernelElement) => element.name === plain || element.shortName === plain;
    const model = elements.filter(element => !element.isLibrary);
    const matches = model.filter(element => called(element) && isDefinition(element));
    if (!matches.length) return { kind: 'keep' };
    let libraryImport = false;
    const seen = new Set<string>();
    /** Members of a namespace, of what it specializes and of what it imports. */
    const has = (namespace: KernelElement | null): boolean => {
        const members = namespace ? childrenOf(namespace, byId) : model.filter(element => !element.ownerId || !byId.has(element.ownerId));
        if (members.some(member => called(member) && !/Import$|Expose$/.test(member['@type']))) return true;
        const inherited = [...namespace?.specializes ?? [], ...namespace?.types ?? []].map(ref => byId.get(ref.targetId ?? ''));
        const imported = members.filter(member => /Import$/.test(member['@type'])).flatMap(member => member.ends.map(end => {
            const target = byId.get(end.targetId ?? '');
            if (!target || target.isLibrary) libraryImport = true;
            if (target && !target.isLibrary && /MembershipImport$/.test(member['@type']) && called(target)) return target.ownerId ? byId.get(target.ownerId) : undefined;
            return target;
        }));
        return [...inherited, ...imported].some(next => {
            if (!next || next.isLibrary || seen.has(next.id)) return false;
            seen.add(next.id);
            return has(next);
        });
    };
    for (let scope = from; scope; scope = scope.ownerId ? byId.get(scope.ownerId) ?? null : null) {
        if (has(scope)) return { kind: 'keep' };
    }
    if (has(null)) return { kind: 'keep' };
    const names = [...new Set(matches.map(element => referenceName(element, byId)))];
    return names.length === 1 ? { kind: 'qualified', name: names[0], libraryImport } : { kind: 'ambiguous', candidates: names };
}

/**
 * New text for the body of `element` with `statement` (or several) appended before the closing brace. The kernel applies it
 * with `replaceBody`; everything already in the body stays byte-identical.
 */
export function appendedBody(element: KernelElement, files: KernelFile[], statement: string | string[]): string {
    const text = files.find(file => file.path === element.file)?.text ?? '';
    const body = element.bodyRange ? text.slice(element.bodyRange.start, element.bodyRange.end) : '';
    const line = text.slice(text.lastIndexOf('\n', element.range.start) + 1, element.range.start);
    const indent = /^[\t ]*/.exec(line)![0];
    return `${body.replace(/[\t\r\n ]+$/, '')}${[statement].flat().map(line => `\n${indent}\t${line}`).join('')}\n${indent}`;
}

/** Test id stem of a catalogue kind: `part-def` is `partDef`. */
export const kindTestId = (kind: string) => kind.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());

/** Whether the catalogue allows `kind` inside `owner` (null = root of a file). */
export function canOwn(kind: KindInfo, owner: KernelElement | null, kinds: KindInfo[]): boolean {
    if (!kind.ownerKinds?.length) {
        if (!owner) return true;
        return !/Import|Expose|Documentation|Comment|Dependency/.test(owner['@type']);
    }
    if (!owner) return false;
    const names = new Set(kinds.filter(item => item.metaclass === owner['@type']).map(item => item.kind));
    return kind.ownerKinds.some(allowed => allowed === owner['@type'] || names.has(allowed));
}

const PACKAGE_FOR_AREA: Record<Area, string> = {
    Structure: 'Structure', Behavior: 'Behavior', Requirements: 'Requirements', Analysis: 'Analysis',
    Verification: 'Verification', 'Views & Viewpoints': 'Views', 'Digital Thread': 'Structure',
};

/**
 * What a relationship may join, as written in `owner`: first the part and port chains reachable inside it
 * (`bat.out1`), then the other usages, then definitions. Packages are not ends.
 */
export function endChoices(owner: KernelElement | undefined, elements: KernelElement[], byId: Map<string, KernelElement>): string[] {
    const chains: string[] = [];
    const inside = new Set<string>();
    const walk = (element: KernelElement, prefix: string, depth: number) => {
        const typed = element.types.map(ref => byId.get(ref.targetId ?? '')).filter((item): item is KernelElement => !!item && !item.isLibrary);
        for (const child of [element, ...typed].flatMap(item => childrenOf(item, byId))) {
            if (!child.name || !/^(Part|Port|Item|Occurrence)Usage$/.test(child['@type'])) continue;
            const path = `${prefix}${quoteName(child.name)}`;
            if (chains.includes(path)) continue;
            chains.push(path);
            if (!prefix) inside.add(child.id);
            if (depth < 3 && child['@type'] !== 'PortUsage') walk(child, `${path}.`, depth + 1);
        }
    };
    if (owner && !isPackage(owner)) walk(owner, '', 1);
    const others = elements.filter(element => !element.isLibrary && element.name && !isPackage(element) && !inside.has(element.id)
        && notationFor(element['@type']).shape !== 'note');
    const ordered = [...others.filter(element => !isDefinition(element)), ...others.filter(isDefinition)];
    return [...new Set([...chains, ...ordered.map(element => referenceName(element, byId))])];
}

/** Selection when it may own the new element, otherwise the package that matches its area. */
export function defaultOwner(kind: KindInfo, selectionId: string | null, elements: KernelElement[], kinds: KindInfo[]): KernelElement | null {
    const byId = new Map(elements.map(element => [element.id, element]));
    let selected = selectionId ? byId.get(selectionId) ?? null : null;
    while (selected && (isReadOnly(selected) || !canOwn(kind, selected, kinds))) selected = selected.ownerId ? byId.get(selected.ownerId) ?? null : null;
    if (selected) return selected;
    const allowed = elements.filter(element => !isReadOnly(element) && canOwn(kind, element, kinds));
    const packages = allowed.filter(isPackage);
    const area = areaOf({ '@type': kind.metaclass });
    return packages.find(element => element.name === (area && PACKAGE_FOR_AREA[area])) ?? packages[0] ?? (kind.ownerKinds?.length ? allowed[0] ?? null : null);
}
