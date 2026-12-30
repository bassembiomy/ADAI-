/** What can be added where: the offered kinds, how a search ranks them and what is listed first for an owner. */
import type { KernelElement, KernelFile, KindGroup, KindInfo } from '../client/types';
import { canOwn, isPackage, isReadOnly, userFiles } from './model';

export const GROUP_NAMES: Record<KindGroup, string> = {
    package: 'Packages', structure: 'Structure', connection: 'Connections', behavior: 'Behavior', state: 'States', case: 'Cases',
    requirement: 'Requirements', analysis: 'Analysis', verification: 'Verification', view: 'Views', metadata: 'Metadata',
    annotation: 'Annotation', kerml: 'KerML',
};

const isKermlPath = (path: string) => /\.kerml$/.test(path);
export const kermlFile = (files: KernelFile[]) => userFiles(files).find(file => isKermlPath(file.path))?.path;
/** The file a top-level element of this kind goes to. */
export const targetFile = (kind: KindInfo, files: KernelFile[]) => (kind.language === 'kerml' ? kermlFile(files) : undefined) ?? userFiles(files)[0]?.path;

/** `filePath`: where the new text would go. The kernel refuses KerML outside .kerml files. */
export function offeredKinds(owner: KernelElement | null, kinds: KindInfo[], filePath: string | undefined): KindInfo[] {
    if (owner && isReadOnly(owner)) return [];
    return kinds.filter(kind => canOwn(kind, owner, kinds) && (kind.language !== 'kerml' || isKermlPath(filePath ?? '')));
}

/** Kinds that have somewhere to go in this model, at the top level or inside one of its elements. */
export function creatableKinds(kinds: KindInfo[], elements: KernelElement[], files: KernelFile[]): KindInfo[] {
    // One element per metaclass and file is enough to decide.
    const owners = [...new Map(elements.filter(element => !isReadOnly(element)).map(element => [`${element['@type']} ${element.file}`, element])).values()];
    return kinds.filter(kind => offeredKinds(null, kinds, targetFile(kind, files)).includes(kind)
        || owners.some(owner => offeredKinds(owner, kinds, owner.file).includes(kind)));
}

const wordsOf = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Every word typed must start a word of the label or keyword; closer names come first, a definition before its usage. */
export function rankKinds(kinds: KindInfo[], query: string): KindInfo[] {
    const typed = wordsOf(query);
    if (!typed.length) return kinds;
    const text = typed.join(' ');
    const closeness = (kind: KindInfo) => {
        const names = [kind.title ?? kind.label, kind.label, kind.keyword].map(name => wordsOf(name).join(' '));
        return names.includes(text) ? 0 : names.some(name => name.startsWith(text)) ? 1 : 2;
    };
    return kinds
        .filter(kind => {
            const words = [...wordsOf(kind.title ?? ''), ...wordsOf(kind.label), ...wordsOf(kind.keyword)];
            return typed.every(part => words.some(word => word.startsWith(part)));
        })
        .sort((a, b) => closeness(a) - closeness(b) || Number(b.isDefinition) - Number(a.isDefinition));
}

const TOP = ['package', 'part-def', 'part', 'requirement-def', 'requirement', 'attribute-def', 'port-def', 'item-def', 'item', 'interface-def',
    'connection-def', 'action-def', 'state-def', 'constraint-def', 'use-case-def', 'verification-def', 'import'];
const STRUCTURE = ['attribute', 'part', 'ref-part', 'port', 'item', 'ref-item', 'reference', 'action', 'state', 'constraint', 'connection', 'interface', 'binding'];
const ACTION = ['action', 'input', 'output', 'fork', 'join', 'decide', 'merge', 'accept', 'send', 'succession', 'flow', 'item'];
const STATE = ['state', 'transition', 'entry-action', 'do-action', 'exit-action'];
const REQUIREMENT = ['doc', 'subject', 'attribute', 'assume-constraint', 'require-constraint', 'requirement', 'actor', 'stakeholder', 'frame'];
const CASE = ['subject', 'objective', 'actor', 'action', 'return'];

/** Kinds usually added inside this owner (null = top level), listed first. */
export function commonFor(owner: KernelElement | null): string[] {
    if (!owner || isPackage(owner)) return TOP;
    const base = owner['@type'].replace(/(Definition|Usage)$/, '');
    if (/^(Part|Item|Occurrence)$/.test(base)) return STRUCTURE;
    if (/Action$/.test(base)) return ACTION;
    if (/State$/.test(base)) return STATE;
    if (/Requirement$|^Concern$|^Viewpoint$/.test(base)) return REQUIREMENT;
    if (base === 'VerificationCase') return [...CASE, 'verify'];
    if (/Case$/.test(base)) return CASE;
    if (base === 'View') return ['expose', 'render'];
    if (base === 'Port') return ['input', 'output', 'ref-item', 'attribute', 'port', 'reference'];
    if (base === 'Enumeration') return ['enum'];
    if (/^(Connection|Interface|Allocation|Flow)$/.test(base)) return ['attribute', 'port', 'part', 'ref-part', 'reference'];
    if (/^(Attribute|Constraint|Calculation)$/.test(base)) return ['attribute'];
    return [];
}

export interface KindSection { title: string; kinds: KindInfo[] }

/** "Common" first, then the other offered kinds in their catalogue groups. */
export function sectionsFor(owner: KernelElement | null, offered: KindInfo[]): KindSection[] {
    const common = commonFor(owner).map(id => offered.find(kind => kind.kind === id)).filter((kind): kind is KindInfo => !!kind);
    const groups = new Map<KindGroup, KindInfo[]>();
    offered.filter(kind => !common.includes(kind)).forEach(kind => groups.set(kind.group, [...(groups.get(kind.group) ?? []), kind]));
    return [
        ...(common.length ? [{ title: 'Common', kinds: common }] : []),
        ...[...groups].map(([group, kinds]) => ({ title: GROUP_NAMES[group], kinds })),
    ];
}
