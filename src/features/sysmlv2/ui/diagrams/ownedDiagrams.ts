/**
 * Which diagrams an element can own, what makes one and which ones a double-click opens
 * (docs/sysmlv2/BEHAVIOR-DIAGRAMS.md). Pure: everything is read from the kernel's elements.
 */
import type { EditOp, KernelElement, KernelFile, KindInfo } from '../../client/types';
import { ancestors, appendedBody, childrenOf, defaultOwner, isPackage, isReadOnly, quoteName, userFiles } from '../model';
import { NATIVE_METADATA, nativeId, stateDefinitionOf } from '../stateMachine';

export type DiagramId = 'interconnection' | 'useCase' | 'activity' | 'sequence' | 'stateMachine' | 'chart';
export const DIAGRAM_LABELS: Record<DiagramId, string> = {
    interconnection: 'Internal structure diagram', useCase: 'Use case diagram', activity: 'Activity diagram',
    sequence: 'Sequence diagram', stateMachine: 'State machine diagram', chart: 'State machine for simulation and code',
};

type Index = Map<string, KernelElement>;
type Family = 'Action' | 'State' | 'UseCase' | 'Occurrence';

export function familyOf(element: KernelElement): Family | null {
    const hit = /^(Action|PerformAction|State|ExhibitState|UseCase|IncludeUseCase|Occurrence)(Definition|Usage)$/.exec(element['@type']);
    return hit ? hit[1].replace(/^(Perform|Exhibit|Include)/, '') as Family : null;
}

const definitionsOf = (element: KernelElement, byId: Index) =>
    element.types.map(ref => byId.get(ref.targetId ?? '')).filter((type): type is KernelElement => !!type && !type.isLibrary && /Definition$/.test(type['@type']));

/** The element whose diagrams are meant: a behaviour that is only referred to or typed here is defined elsewhere. */
export function meantElement(element: KernelElement, byId: Index, seen = new Set<string>()): KernelElement {
    const family = familyOf(element);
    if (!family || seen.has(element.id)) return element;
    seen.add(element.id);
    if (/^(PerformAction|ExhibitState|IncludeUseCase)/.test(element['@type']) && !element.declaredName) {
        const referred = byId.get(element.references[0]?.targetId ?? '');
        if (referred) return meantElement(referred, byId, seen);
    }
    return definitionsOf(element, byId).find(type => type['@type'] === `${family}Definition`) ?? element;
}

export function linkedChart(element: KernelElement, byId: Index): KernelElement | null {
    for (let at: KernelElement | undefined = element; at; at = byId.get(at.ownerId ?? '')) {
        const definition = stateDefinitionOf(at, byId);
        if (definition && nativeId(definition)) return definition;
    }
    return null;
}

const PACKAGE_OFFERS: DiagramId[] = ['useCase', 'activity', 'sequence', 'stateMachine', 'chart'];

function offeredIds(owner: KernelElement | null, byId: Index): DiagramId[] {
    if (!owner) return PACKAGE_OFFERS;
    if (isReadOnly(owner)) return [];
    const meant = meantElement(owner, byId);
    if (isReadOnly(meant) || ![meant, ...ancestors(meant, byId)].every(item => item.name ?? item.shortName)) return [];
    if (isPackage(meant)) return PACKAGE_OFFERS;
    if (/^(Part|Item)(Definition|Usage)$/.test(meant['@type'])) return meant.role ? [] : ['interconnection', ...PACKAGE_OFFERS];
    switch (familyOf(meant)) {
        case 'Occurrence': return ['sequence'];
        case 'Action': return ['activity'];
        case 'UseCase': return ['activity', 'sequence', 'useCase'];
        case 'State': {
            if (linkedChart(owner, byId) || linkedChart(meant, byId)) return [];
            const empty = meant['@type'] === 'StateDefinition' && !childrenOf(meant, byId).some(child => familyOf(child) === 'State');
            return empty ? ['stateMachine', 'chart'] : ['stateMachine'];
        }
        default: return [];
    }
}

export const diagramOffers = (owner: KernelElement | null, byId: Index): { id: DiagramId; label: string }[] =>
    offeredIds(owner, byId).map(id => ({ id, label: DIAGRAM_LABELS[id] }));

export interface DiagramModel { elements: KernelElement[]; byId: Index; files: KernelFile[]; kinds: KindInfo[] }

const VIEW: Partial<Record<DiagramId, string>> = {
    interconnection: 'InterconnectionView', useCase: 'GeneralView', activity: 'ActionFlowView', sequence: 'SequenceView', stateMachine: 'StateTransitionView',
};
const view = (name: string, id: DiagramId, exposed?: string) =>
    `view ${name} : StandardViewDefinitions::${VIEW[id]}${exposed ? ` { expose ${exposed}; }` : ';'}`;

/** The behaviour a diagram of this kind is of: its keyword where it is a usage, and the stem of its name. */
const BEHAVIOUR = {
    activity: { definition: 'action def', kind: 'action-def', stem: 'Activity', usage: 'action' },
    sequence: { definition: 'occurrence def', kind: 'occurrence-def', stem: 'Sequence', usage: 'occurrence' },
    stateMachine: { definition: 'state def', kind: 'state-def', stem: 'StateMachine', usage: 'exhibit state' },
};

export function newDiagram(id: DiagramId, owner: KernelElement | null, model: DiagramModel, chartId: string): EditOp | null {
    const { byId, files, kinds, elements } = model;
    if (!offeredIds(owner, byId).includes(id)) return null;
    let home = owner && meantElement(owner, byId);
    if (!home) {
        const stem = id === 'useCase' ? 'view' : BEHAVIOUR[id === 'activity' || id === 'sequence' ? id : 'stateMachine'].kind;
        const kind = kinds.find(item => item.kind === stem);
        home = kind ? defaultOwner(kind, null, elements, kinds) : null;
    }
    const taken = new Set((home ? childrenOf(home, byId) : elements.filter(element => !byId.has(element.ownerId ?? ''))).map(item => item.name));
    const free = (stem: string) => {
        let name = stem;
        for (let i = 2; taken.has(name); i++) name = `${stem}${i}`;
        return name;
    };
    const append = (lines: string[]): EditOp | null => {
        if (home) return { type: 'replaceBody', id: home.id, text: appendedBody(home, files, lines) };
        const file = userFiles(files)[0];
        return file ? { type: 'replaceText', file: file.path, text: `${file.text}${/(^|\n)$/.test(file.text) ? '' : '\n'}${lines.join('\n')}\n` } : null;
    };
    const family = home && familyOf(home);
    const own = home && !isPackage(home) ? quoteName(home.name ?? home.shortName!) : null;

    if (id === 'interconnection') return append([view(free('structure'), id, own!)]);
    if (id === 'useCase') return append([view(free('useCases'), id, family === 'UseCase' ? own! : undefined)]);
    if (id === 'chart') {
        const link = { id: chartId };
        if (home && family === 'State') return { type: 'setMetadata', id: home.id, metadataType: NATIVE_METADATA, values: link };
        const stem = own ? `${(home!.name ?? '').replace(/^./, first => first.toUpperCase())}Control` : 'Control';
        const name = quoteName(free(stem));
        const definition = `state def ${name} { metadata ${NATIVE_METADATA} { id = "${chartId}"; } }`;
        if (!own) return append([definition]);
        return append([definition, `exhibit state ${free('control')} : ${name};`]);
    }
    // On the behaviour itself only the view is made.
    if ((id === 'activity' && family === 'Action') || (id === 'sequence' && family === 'Occurrence') || (id === 'stateMachine' && family === 'State')) {
        return append([view(free('diagram'), id, own!)]);
    }
    const behaviour = BEHAVIOUR[id];
    const name = free(own ? behaviour.stem.replace(/^./, first => first.toLowerCase()) : behaviour.stem);
    const usage = id === 'activity' && family !== 'UseCase' ? 'perform action' : behaviour.usage;
    return append([`${own ? usage : behaviour.definition} ${name} {`, `\t${view('diagram', id, name)}`, '}']);
}

/** `all`: also the diagrams of its behaviours when it has some of its own (the menu lists them, a double-click opens the own ones). */
export function diagramsOf(element: KernelElement, byId: Index, all = false): KernelElement[] {
    if (isReadOnly(element)) return [];
    const found = new Map<string, KernelElement>();
    const views = (of: KernelElement) => childrenOf(of, byId).filter(child => child['@type'] === 'ViewUsage' && !isReadOnly(child))
        .forEach(child => found.set(child.id, child));
    const meant = [...new Set([element, meantElement(element, byId)])];
    [...meant, ...meant.flatMap(item => definitionsOf(item, byId))].forEach(views);
    if (found.size && !all) return [...found.values()];
    for (const child of meant.flatMap(item => childrenOf(item, byId)).filter(item => familyOf(item))) {
        const chart = linkedChart(child, byId);
        // A package lists the diagrams drawn in it; a chart is opened from its own element there.
        if (!chart) [child, meantElement(child, byId)].forEach(views);
        else if (!isPackage(element)) found.set(chart.id, chart);
    }
    return [...found.values()];
}
