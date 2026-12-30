/**
 * Table-driven SysML v2 graphical notation (clause 8.2.3). Every metaclass the kernel can create has an explicit
 * entry; an unknown metaclass is rendered under its own metaclass name (never silently as something else).
 */
export type NodeShape =
    | 'definition' | 'usage' | 'package' | 'note' | 'bar' | 'diamond' | 'start' | 'done' | 'terminate'
    | 'send' | 'accept' | 'port' | 'edge-only'
    // Diagram symbols that are not a metaclass of their own: containment boundary, swimlane, actor, n-ary dot.
    | 'frame' | 'lane' | 'actor' | 'dot';

export type EdgeKind =
    | 'subclassification' | 'typing' | 'subsetting' | 'redefinition' | 'reference' | 'composite' | 'noncomposite'
    | 'import' | 'dependency' | 'connection' | 'binding' | 'flow' | 'succession' | 'transition'
    | 'satisfy' | 'verify' | 'allocate' | 'frame' | 'expose' | 'perform' | 'exhibit' | 'include';

export interface NotationEntry {
    keyword: string;
    shape: NodeShape;
    /** Set when the element is (also) drawn as a line between its ends. */
    edge?: EdgeKind;
}

export interface EdgeStyle {
    kind: EdgeKind;
    dashed: boolean;
    markerStart?: MarkerName;
    markerEnd?: MarkerName;
    label?: string;
}

export type MarkerName =
    | 'hollow-triangle' | 'typing-triangle' | 'redefinition-triangle' | 'filled-diamond' | 'hollow-diamond'
    | 'open-arrow' | 'filled-arrow' | 'reference-arrow';

const e = (keyword: string, shape: NodeShape, edge?: EdgeKind): NotationEntry => ({ keyword, shape, edge });

const table: Record<string, NotationEntry> = {};
const pair = (base: string, word: string) => {
    table[`${base}Definition`] = e(`${word} def`, 'definition');
    table[`${base}Usage`] = e(word, 'usage');
};

pair('Attribute', 'attribute');
pair('Enumeration', 'enum');
pair('Occurrence', 'occurrence');
pair('Item', 'item');
pair('Part', 'part');
pair('Port', 'port');
pair('Connection', 'connection');
pair('Interface', 'interface');
pair('Allocation', 'allocation');
pair('Flow', 'flow');
pair('Action', 'action');
pair('State', 'state');
pair('Calculation', 'calc');
pair('Constraint', 'constraint');
pair('Requirement', 'requirement');
pair('Concern', 'concern');
pair('Case', 'case');
pair('AnalysisCase', 'analysis');
pair('VerificationCase', 'verification');
pair('UseCase', 'use case');
pair('View', 'view');
pair('Viewpoint', 'viewpoint');
pair('Rendering', 'rendering');
pair('Metadata', 'metadata');

table.PortUsage = e('port', 'port');
table.ConnectionUsage = e('connection', 'usage', 'connection');
table.InterfaceUsage = e('interface', 'usage', 'connection');
table.AllocationUsage = e('allocation', 'usage', 'allocate');
table.FlowUsage = e('flow', 'usage', 'flow');
table.SuccessionFlowUsage = e('succession flow', 'edge-only', 'flow');
table.BindingConnectorAsUsage = e('binding', 'edge-only', 'binding');
table.SuccessionAsUsage = e('succession', 'edge-only', 'succession');
table.TransitionUsage = e('transition', 'edge-only', 'transition');
table.Package = e('package', 'package');
table.LibraryPackage = e('library package', 'package');
table.Namespace = e('namespace', 'package');
table.NamespaceImport = e('import', 'edge-only', 'import');
table.MembershipImport = e('import', 'edge-only', 'import');
table.NamespaceExpose = e('expose', 'edge-only', 'expose');
table.MembershipExpose = e('expose', 'edge-only', 'expose');
table.Documentation = e('doc', 'note');
table.Comment = e('comment', 'note');
table.ElementFilterMembership = e('filter', 'note');
table.TextualRepresentation = e('rep', 'note');
table.Membership = e('alias', 'usage');
table.Dependency = e('dependency', 'edge-only', 'dependency');
table.ReferenceUsage = e('ref', 'usage');
table.PerformActionUsage = e('perform action', 'usage');
table.AcceptActionUsage = e('accept action', 'accept');
table.SendActionUsage = e('send action', 'send');
table.AssignmentActionUsage = e('assign action', 'usage');
table.IfActionUsage = e('if action', 'usage');
table.WhileLoopActionUsage = e('while loop action', 'usage');
table.ForLoopActionUsage = e('for loop action', 'usage');
table.TerminateActionUsage = e('terminate', 'terminate');
table.ForkNode = e('fork', 'bar');
table.JoinNode = e('join', 'bar');
table.DecisionNode = e('decide', 'diamond');
table.MergeNode = e('merge', 'diamond');
table.ExhibitStateUsage = e('exhibit state', 'usage');
table.AssertConstraintUsage = e('assert constraint', 'usage');
table.SatisfyRequirementUsage = e('satisfy requirement', 'edge-only', 'satisfy');
table.IncludeUseCaseUsage = e('include use case', 'usage');
table.EventOccurrenceUsage = e('event occurrence', 'usage');
table.Subclassification = e('specializes', 'edge-only', 'subclassification');
table.Specialization = e('specialization', 'edge-only', 'subclassification');
table.FeatureTyping = e('defined by', 'edge-only', 'typing');
table.Subsetting = e('subsets', 'edge-only', 'subsetting');
table.Redefinition = e('redefines', 'edge-only', 'redefinition');
table.ReferenceSubsetting = e('references', 'edge-only', 'reference');

// KerML
for (const [meta, word] of [
    ['Type', 'type'], ['Classifier', 'classifier'], ['Class', 'class'], ['Structure', 'struct'], ['DataType', 'datatype'],
    ['Association', 'assoc'], ['AssociationStructure', 'assoc struct'], ['Behavior', 'behavior'], ['Function', 'function'],
    ['Predicate', 'predicate'], ['Interaction', 'interaction'], ['Metaclass', 'metaclass'],
] as const) table[meta] = e(word, 'definition');
for (const [meta, word] of [
    ['Feature', 'feature'], ['Step', 'step'], ['Expression', 'expr'], ['BooleanExpression', 'bool'], ['Invariant', 'inv'],
] as const) table[meta] = e(word, 'usage');
table.Connector = e('connector', 'usage', 'connection');
table.BindingConnector = e('binding', 'edge-only', 'binding');
table.Succession = e('succession', 'edge-only', 'succession');
table.Flow = e('flow', 'usage', 'flow');

export const NOTATION: Readonly<Record<string, NotationEntry>> = table;

export const hasNotation = (metaclass: string): boolean => Object.prototype.hasOwnProperty.call(NOTATION, metaclass);

/** Entry for a metaclass. Unknown metaclasses keep their own name so nothing is disguised. */
export function notationFor(metaclass: string): NotationEntry {
    return hasNotation(metaclass) ? NOTATION[metaclass] : e(metaclass, /Definition$/.test(metaclass) ? 'definition' : 'usage');
}

export const keywordLabel = (metaclass: string): string => `«${notationFor(metaclass).keyword}»`;

/** `ref` is part of the keyword of a usage that could also be composite; attributes are always referential. */
export const COMPOSABLE = /^(Part|Item|Occurrence|Port|Action|State)Usage$/;
export const elementKeyword = (element: { '@type': string; isReference: boolean }): string =>
    `${element.isReference && COMPOSABLE.test(element['@type']) ? 'ref ' : ''}${notationFor(element['@type']).keyword}`;

export const EDGE_STYLES: Readonly<Record<EdgeKind, EdgeStyle>> = {
    subclassification: { kind: 'subclassification', dashed: false, markerEnd: 'hollow-triangle' },
    typing: { kind: 'typing', dashed: false, markerEnd: 'typing-triangle' },
    subsetting: { kind: 'subsetting', dashed: false, markerEnd: 'hollow-triangle' },
    redefinition: { kind: 'redefinition', dashed: false, markerEnd: 'redefinition-triangle' },
    reference: { kind: 'reference', dashed: false, markerEnd: 'reference-arrow' },
    composite: { kind: 'composite', dashed: false, markerStart: 'filled-diamond' },
    noncomposite: { kind: 'noncomposite', dashed: false, markerStart: 'hollow-diamond' },
    import: { kind: 'import', dashed: true, markerEnd: 'open-arrow', label: '«import»' },
    dependency: { kind: 'dependency', dashed: true, markerEnd: 'open-arrow' },
    connection: { kind: 'connection', dashed: false },
    binding: { kind: 'binding', dashed: false, label: '=' },
    flow: { kind: 'flow', dashed: false, markerEnd: 'filled-arrow' },
    succession: { kind: 'succession', dashed: true, markerEnd: 'open-arrow' },
    transition: { kind: 'transition', dashed: false, markerEnd: 'open-arrow' },
    satisfy: { kind: 'satisfy', dashed: true, markerEnd: 'open-arrow', label: '«satisfy»' },
    verify: { kind: 'verify', dashed: true, markerEnd: 'open-arrow', label: '«verify»' },
    allocate: { kind: 'allocate', dashed: true, markerEnd: 'open-arrow', label: '«allocate»' },
    frame: { kind: 'frame', dashed: true, markerEnd: 'open-arrow', label: '«frame»' },
    expose: { kind: 'expose', dashed: true, markerEnd: 'open-arrow', label: '«expose»' },
    perform: { kind: 'perform', dashed: true, markerEnd: 'open-arrow', label: '«perform»' },
    exhibit: { kind: 'exhibit', dashed: true, markerEnd: 'open-arrow', label: '«exhibit»' },
    include: { kind: 'include', dashed: true, markerEnd: 'open-arrow', label: '«include»' },
};
