/** Which relationships may be made from one element to another, by a drag, a drop or the relationship dialog. */
import type { CreateOp, EditOp, KernelElement, KernelFile, KindInfo } from '../../client/types';
import { ancestors, canOwn, childrenOf, isDefinition, isPackage, isReadOnly, quoteName, referenceName } from '../model';
import { notationFor } from '../notation/notation';
import type { DiagramEdge } from './projection';

export interface RelationOption {
    id: string;
    label: string;
    op: EditOp;
    /** The new usage has a name and a multiplicity to ask for first. */
    ask?: KindInfo;
}

type Index = Map<string, KernelElement>;

const base = (element: KernelElement) => element['@type'].replace(/(Definition|Usage)$/, '');
const usage = (element: KernelElement) => !isDefinition(element) && !isPackage(element) && notationFor(element['@type']).shape !== 'note';
const occurs = (element: KernelElement) => usage(element) && /^(Part|Item|Occurrence|Port|Action|State|Calculation|Case|UseCase|AnalysisCase|VerificationCase|Reference)$|Node$/.test(base(element));

/** Metaclass of a relationship kind → whether it may join source to target. */
const RULES: Record<string, (source: KernelElement, target: KernelElement) => boolean> = {
    ConnectionUsage: (a, b) => usage(a) && usage(b) && !/^(Attribute|Requirement|Action|State)/.test(a['@type']) && !/^(Attribute|Requirement|Action|State)/.test(b['@type']),
    InterfaceUsage: (a, b) => a['@type'] === 'PortUsage' && b['@type'] === 'PortUsage',
    BindingConnectorAsUsage: (a, b) => usage(a) && usage(b),
    FlowUsage: (a, b) => occurs(a) && occurs(b),
    SuccessionFlowUsage: (a, b) => occurs(a) && occurs(b),
    SuccessionAsUsage: (a, b) => usage(a) && usage(b) && /Action|Node$|State|Occurrence/.test(a['@type']) && /Action|Node$|State|Occurrence/.test(b['@type']),
    TransitionUsage: (a, b) => a['@type'] === 'StateUsage' && b['@type'] === 'StateUsage' && a.ownerId === b.ownerId,
    AllocationUsage: (a, b) => usage(a) && usage(b),
    SatisfyRequirementUsage: (a, b) => a['@type'] === 'RequirementUsage' && usage(b) && b['@type'] !== 'RequirementUsage',
    Dependency: () => true,
};

/** Every part is an item and every item an occurrence, so a kind may be defined by, or specialize, what follows it. */
const GENERAL: Record<string, string[]> = {
    Part: ['Part'], Item: ['Item', 'Part'], Occurrence: ['Occurrence', 'Item', 'Part'], Attribute: ['Attribute', 'Enumeration'],
    Reference: ['Occurrence', 'Item', 'Part', 'Attribute', 'Enumeration', 'Port', 'Action', 'State'],
    PerformAction: ['Action'], ExhibitState: ['State'], IncludeUseCase: ['UseCase'], AssertConstraint: ['Constraint'],
};
const typedBy = (element: KernelElement, definition: KernelElement) => (GENERAL[base(element)] ?? [base(element)]).includes(base(definition));
const WIDER: Record<string, string[]> = { Part: ['Item', 'Occurrence'], Item: ['Occurrence'] };
const specializes = (special: KernelElement, general: KernelElement) => base(special) === base(general) || !!WIDER[base(special)]?.includes(base(general));

const STRUCTURE = ['part', 'ref-part', 'item', 'ref-item', 'occurrence', 'port', 'action', 'state', 'attribute', 'constraint', 'calc'];
/** Usages an element may own, by its kind. */
const OWNS: Record<string, string[]> = {
    Part: STRUCTURE, Item: STRUCTURE, Occurrence: STRUCTURE,
    Port: ['item', 'ref-item', 'attribute', 'port'], Attribute: ['attribute'],
    Action: ['action', 'item', 'ref-item', 'ref-part', 'attribute'], State: ['state', 'action', 'attribute'],
    Requirement: ['subject', 'actor', 'stakeholder', 'attribute', 'requirement', 'constraint'],
    Concern: ['subject', 'actor', 'stakeholder'],
    UseCase: ['subject', 'actor'], Case: ['subject', 'actor'], AnalysisCase: ['subject', 'actor', 'attribute', 'calc'], VerificationCase: ['subject', 'actor', 'attribute'],
};
/** Usages a definition can define. */
const DEFINES: Record<string, string[]> = {
    Part: ['part', 'ref-part', 'subject', 'actor', 'stakeholder'], Item: ['item', 'ref-item', 'subject'], Occurrence: ['occurrence'], Port: ['port'],
    Action: ['action', 'subject'], State: ['state'], Attribute: ['attribute'], Enumeration: ['attribute'], Constraint: ['constraint'], Calculation: ['calc'], Requirement: ['requirement'],
};

const written = (refs: KernelElement['types']) => refs.map(ref => `${ref.conjugated ? '~' : ''}${ref.name}`);

/** A name for the first usage of a definition inside `owner`: `Propeller` gives `propeller`, then `propeller2`. */
export function usageName(definition: KernelElement, owner: KernelElement, byId: Index): string {
    const name = definition.name ?? '';
    const lead = /^[A-Z]+(?![a-z])/.exec(name)?.[0] ?? name.slice(0, 1);
    const stem = lead.toLowerCase() + name.slice(lead.length);
    const taken = new Set([name, ...childrenOf(owner, byId).map(child => child.name)]);
    let free = stem;
    for (let i = 2; taken.has(free); i++) free = `${stem}${i}`;
    return free;
}

/** `files`: with them, relationships written as a statement in a body (perform, exhibit, include, verify) are offered too. */
export function relationOptions(
    source: KernelElement, target: KernelElement, kinds: KindInfo[], byId: Index,
    context: KernelElement | null = null, files: KernelFile[] = [],
): RelationOption[] {
    // A library element is a type or an end of a relationship, never the one that is changed.
    if (source.id === target.id || isReadOnly(source)) return [];
    const name = (element: KernelElement) => referenceName(element, byId);
    const options: RelationOption[] = [];
    const set = (id: string, label: string, field: 'specializes' | 'typedBy' | 'redefines', present: KernelElement['types']) => {
        if (present.some(ref => ref.targetId === target.id)) return;
        // What is already stated stays.
        const value = present.length ? [...written(present), target.id] : target.id;
        options.push({ id, label, op: { type: 'set', id: source.id, field, value } });
    };
    if (isDefinition(source) && isDefinition(target) && specializes(source, target)) set('subclassification', 'Specialize (:>)', 'specializes', source.specializes);
    if (usage(source) && !source.ends.length && isDefinition(target) && typedBy(source, target)) set('typing', 'Define by (:)', 'typedBy', source.types);
    if (usage(source) && usage(target) && base(source) === base(target)) {
        set('subsetting', 'Subset (:>)', 'specializes', source.specializes);
        set('redefinition', 'Redefine (:>>)', 'redefines', source.redefines);
    }
    const sourceOwners = ancestors(source, byId);
    const owns = OWNS[base(source)] ?? [];
    if (isDefinition(target)) {
        for (const id of owns.filter(item => DEFINES[base(target)]?.includes(item))) {
            const kind = kinds.find(item => item.kind === id);
            if (!kind || !canOwn(kind, source, kinds) || (id === 'subject' && childrenOf(source, byId).some(child => child.role === 'subject'))) continue;
            options.push({
                id: `own-${id}`, label: `Own «${kind.keyword}» : ${target.name}`, ask: kind,
                op: { type: 'create', ownerId: source.id, kind: id, name: usageName(target, source, byId), typedBy: target.id },
            });
        }
    } else if (usage(target) && !isReadOnly(target) && !target.role && !target.ends.length && (isPackage(byId.get(target.ownerId ?? '') ?? target) || !target.ownerId)
        && !sourceOwners.some(item => item.id === target.id) && owns.some(id => kinds.find(kind => kind.kind === id)?.metaclass === target['@type'])) {
        options.push({ id: 'own', label: `Own ${target.name} (moves it into ${source.name})`, op: { type: 'move', id: target.id, ownerId: source.id } });
    }
    const chain = [source, ...sourceOwners];
    const common = [target, ...ancestors(target, byId)].map(element => element.id);
    const ownerOf = context ?? chain.slice(1).find(element => common.includes(element.id)) ?? null;
    /** Inside a context the ends are feature chains such as `battery.out1`. */
    const endName = (element: KernelElement, holder: KernelElement | null) => {
        const within = context ?? (holder && !isPackage(holder) ? holder : null);
        if (!within) return name(element);
        const path = [element, ...ancestors(element, byId)];
        const stop = path.findIndex(item => item.id === within.id);
        return stop > 0 ? path.slice(0, stop).reverse().map(item => quoteName(item.name ?? '')).join('.') : name(element);
    };
    for (const kind of kinds) {
        const rule = RULES[kind.metaclass];
        // A message joins lifelines: only the sequence diagram draws one.
        if (kind.kind === 'message') continue;
        if (!rule || !(kind.needsEnds || kind.metaclass === 'Dependency' || kind.metaclass === 'SatisfyRequirementUsage')) continue;
        const holder = canOwn(kind, ownerOf, kinds) ? ownerOf : chain.slice(1).find(element => canOwn(kind, element, kinds)) ?? null;
        // A satisfaction may be drawn from either side; its source is always the requirement.
        const swapped = kind.metaclass === 'SatisfyRequirementUsage' && rule(target, source);
        if (!swapped && !rule(source, target)) continue;
        options.push({
            id: kind.kind, label: kind.title ?? kind.label,
            op: { type: 'create', ownerId: holder?.id ?? null, ...(holder ? {} : { file: source.file }), kind: kind.kind, source: endName(swapped ? target : source, holder), target: endName(swapped ? source : target, holder) },
        });
    }
    if (files.length) {
        const create = (id: string, label: string, holder: KernelElement, fields: Omit<CreateOp, 'type' | 'ownerId' | 'kind'>, kind: string) =>
            options.push({ id, label, op: { type: 'create', ownerId: holder.id, kind, ...fields } });
        /** The short form of a usage that stands for an existing one. */
        const referring = { fields: { references: [{ name: name(target) }] } };
        const kind = target['@type'];
        if (/^(Part|Item|Occurrence)(Definition|Usage)$/.test(source['@type'])) {
            if (kind === 'ActionUsage' && !target.role) create('perform', 'Perform this action', source, referring, 'perform');
            if (kind === 'StateUsage' && !target.role) create('exhibit', 'Exhibit this state', source, referring, 'exhibit-state');
        }
        if (base(source) === 'UseCase' && kind === 'UseCaseUsage') create('include', 'Include this use case', source, referring, 'include-use-case');
        if (base(source) === 'VerificationCase' && kind === 'RequirementUsage' && !target.role) {
            // The kernel puts a verification into the objective of the case, which it makes when there is none.
            const objective = childrenOf(source, byId).find(child => child.role === 'objective');
            create('verify', 'Verify this requirement', objective ?? source, { target: name(target) }, 'verify');
        }
        if (/^(Requirement|Viewpoint)$/.test(base(source)) && kind === 'ConcernUsage') create('frame', 'Frame this concern', source, referring, 'frame');
    }
    return options;
}

export const isCreation = (op: EditOp): op is CreateOp => op.type === 'create';

/** What taking a drawn relationship away means in the model, and how to call it; null for lines that state nothing. */
export function removalOf(edge: DiagramEdge, byId: Index): { label: string; op: EditOp } | null {
    const element = byId.get(edge.elementId ?? '');
    if (!element) return null;
    const without = (field: 'typedBy' | 'specializes' | 'redefines', refs: KernelElement['types'], label: string) => ({
        label, op: { type: 'set', id: element.id, field, value: written(refs.filter(ref => ref.targetId !== edge.refId)) } as EditOp,
    });
    if (edge.kind === 'typing') return without('typedBy', element.types, 'Remove “defined by”');
    if (edge.kind === 'subclassification' || edge.kind === 'subsetting') return without('specializes', element.specializes, 'Remove specialization');
    if (edge.kind === 'redefinition') return without('redefines', element.redefines, 'Remove redefinition');
    if (edge.kind === 'composite' || edge.kind === 'noncomposite') return { label: `Delete ${element.name ?? 'this usage'}`, op: { type: 'delete', id: element.id } };
    return { label: 'Delete relationship', op: { type: 'delete', id: element.id } };
}

/** `verify <requirement>` in the objective of a case, which is made first when it has none. */
export function verifySteps(testCase: KernelElement, requirement: string, byId: Index): ((made: string | null) => EditOp)[] {
    const objective = childrenOf(testCase, byId).find(child => child.role === 'objective');
    const verify = (ownerId: string): EditOp => ({ type: 'create', ownerId, kind: 'verify', target: requirement });
    return objective ? [() => verify(objective.id)]
        : [() => ({ type: 'create', ownerId: testCase.id, kind: 'objective' }), made => verify(made!)];
}
