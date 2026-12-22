/** Which relationships a drag from one element to another may create. */
import type { EditOp, KernelElement, KindInfo } from '../../client/types';
import { ancestors, canOwn, isDefinition, isPackage, referenceName } from '../model';
import { notationFor } from '../notation/notation';

export interface RelationOption { id: string; label: string; op: EditOp }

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

export function relationOptions(
    source: KernelElement, target: KernelElement, kinds: KindInfo[], byId: Map<string, KernelElement>,
    context: KernelElement | null = null,
): RelationOption[] {
    if (source.id === target.id || source.isLibrary) return [];
    const name = (element: KernelElement) => referenceName(element, byId);
    const options: RelationOption[] = [];
    const set = (id: string, label: string, field: 'specializes' | 'typedBy' | 'redefines') =>
        options.push({ id, label, op: { type: 'set', id: source.id, field, value: name(target) } });
    const compatible = base(source) === base(target);
    if (isDefinition(source) && isDefinition(target) && compatible) set('subclassification', 'Specialize (:>)', 'specializes');
    if (usage(source) && isDefinition(target) && compatible) set('typing', 'Define by (:)', 'typedBy');
    if (usage(source) && usage(target) && compatible) {
        set('subsetting', 'Subset (:>)', 'specializes');
        set('redefinition', 'Redefine (:>>)', 'redefines');
    }
    const chain = [source, ...ancestors(source, byId)];
    const common = [target, ...ancestors(target, byId)].map(element => element.id);
    const ownerOf = context ?? chain.slice(1).find(element => common.includes(element.id)) ?? null;
    /** Inside a context the ends are feature chains such as `battery.out1`. */
    const endName = (element: KernelElement) => {
        if (!context) return name(element);
        const path = [element, ...ancestors(element, byId)];
        const stop = path.findIndex(item => item.id === context.id);
        return stop > 0 ? path.slice(0, stop).reverse().map(item => item.name).join('.') : name(element);
    };
    for (const kind of kinds) {
        const rule = RULES[kind.metaclass];
        if (!rule || !(kind.needsEnds || kind.metaclass === 'Dependency' || kind.metaclass === 'SatisfyRequirementUsage')) continue;
        const holder = canOwn(kind, ownerOf, kinds) ? ownerOf : chain.slice(1).find(element => canOwn(kind, element, kinds)) ?? null;
        // A satisfaction may be drawn from either side; its source is always the requirement.
        const swapped = kind.metaclass === 'SatisfyRequirementUsage' && rule(target, source);
        if (!swapped && !rule(source, target)) continue;
        options.push({
            id: kind.kind, label: kind.label,
            op: { type: 'create', ownerId: holder?.id ?? null, ...(holder ? {} : { file: source.file }), kind: kind.kind, source: endName(swapped ? target : source), target: endName(swapped ? source : target) },
        });
    }
    return options;
}
