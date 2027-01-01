/** Types of the ADIA SysML v2 kernel API, exactly as docs/sysmlv2/PLAN.md states them. */

export interface KernelFile { path: string; text: string }
export interface SourceRange { start: number; end: number } // UTF-16 offsets

export interface Ref { name: string; targetId: string | null; conjugated?: boolean }

export type ElementRole =
  | 'subject' | 'actor' | 'stakeholder' | 'objective' | 'assume' | 'require' | 'frame' | 'verify'
  | 'entry' | 'do' | 'exit' | 'return' | 'variant' | 'render' | 'expose' | 'filter';

export interface ElementEnd {
  role: 'source' | 'target' | 'by' | 'trigger' | 'guard' | 'effect' | 'item' | 'end';
  name: string;
  targetId: string | null;
  text?: string;
  /** Imports and exposes. */
  isRecursive?: boolean;
  isNamespace?: boolean;
}

export interface ElementMetadata { type: string; targetId: string | null; values: Record<string, unknown> }

export interface KernelElement {
  id: string;
  '@type': string;
  declaredName: string | null;
  declaredShortName: string | null;
  name: string | null;
  shortName: string | null;
  qualifiedName: string | null;
  ownerId: string | null;
  childIds: string[];
  file: string;
  range: SourceRange;
  nameRange: SourceRange | null;
  bodyRange: SourceRange | null;
  isAbstract: boolean;
  isVariation: boolean;
  isReference: boolean;
  isComposite: boolean;
  isEnd: boolean;
  isDerived: boolean;
  isConstant: boolean;
  isIndividual: boolean;
  isOrdered: boolean;
  isNonunique: boolean;
  portionKind: string | null;
  direction: 'in' | 'out' | 'inout' | null;
  visibility: 'public' | 'private' | 'protected';
  multiplicity: string | null;
  role: ElementRole | null;
  types: Ref[];
  specializes: Ref[];
  redefines: Ref[];
  references: Ref[];
  value: { kind: '=' | ':=' | 'default'; text: string } | null;
  expression: string | null;
  doc: string | null;
  body: string | null;
  ends: ElementEnd[];
  metadata: ElementMetadata[];
  isLibrary: boolean;
  /** On an expose: ids of the exposed elements that a view condition leaves out. */
  hidden?: string[];
  /** On an expose: texts of the view conditions that could not be decided, and so hide nothing. */
  undecidedFilters?: string[];
}

export type KindGroup =
  | 'package' | 'structure' | 'connection' | 'behavior' | 'state' | 'case' | 'requirement'
  | 'analysis' | 'verification' | 'view' | 'metadata' | 'annotation' | 'kerml';

/** A quantity of the standard library: its definition, the features it defines and its units. */
export interface Quantity {
  id: string;
  name: string;
  qualifiedName: string;
  features: string[];
  units: { id: string; symbol: string; name: string }[];
}

export interface KindInfo {
  kind: string;
  keyword: string;
  metaclass: string;
  label: string;
  group: KindGroup;
  language: 'sysml' | 'kerml';
  isDefinition: boolean;
  needsEnds: boolean;
  ownerKinds?: string[];
  symbol: string;
  /** The label shown in menus, and one plain sentence about it. */
  title?: string;
  description?: string;
  /** One member in textual notation with the placeholders {name}, {source} and {target}. */
  template?: string;
}

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  file: string;
  range: SourceRange;
  line: number;
  column: number;
  elementId: string | null;
  /** What the message means, why it matters and how to repair it. */
  title?: string;
  category?: 'language' | 'correctness' | 'completeness' | 'method';
  reason?: string;
  fix?: string;
  /** Changes of the text that remove the message, the best first; absent when there is none. */
  repairs?: Repair[];
}

/** One repair of a message: replacements in the text, with offsets like those of a `SourceRange`. */
export interface Repair {
  label: string;
  edits: { file: string; start: number; end: number; text: string }[];
}

/** An entry of GET /adia/v1/rules. */
export type RuleInfo = Required<Pick<Diagnostic, 'code' | 'title' | 'category' | 'reason' | 'fix'>>;

/** The 'error' of a refused request; a refused edit also says why and what to do instead. */
export interface KernelErrorBody { code: string; message: string; reason?: string; fix?: string; field?: string }

export interface HealthInfo {
  status: 'ok';
  version: string;
  java: string;
  libraryFiles: number;
  libraryElements: number;
  libraryDiagnostics: number | Diagnostic[];
}

export interface AnalyzeResult { elements: KernelElement[]; diagnostics: Diagnostic[] }
export interface EditResult extends AnalyzeResult {
  files: KernelFile[];
  createdId?: string;
  /** `set`: the element after the edit. */
  elementId?: string;
  /** Rename and move: old id to new id for every element whose id changed. */
  idMap?: Record<string, string>;
}

/** A package taken out as a library (docs/sysmlv2/LIBRARIES.md). `missing` elements are in no library. */
export interface ExtractedLibrary {
  name: string;
  text: string;
  uses: { name: string; version: string }[];
  missing: { name: string; qualifiedName: string; usedBy: string | string[] }[];
}

export interface CreateOp {
  type: 'create';
  ownerId: string | null;
  file?: string;
  kind: string;
  name?: string;
  shortName?: string;
  typedBy?: string | string[];
  /** Requirement, concern, viewpoint and case kinds: the type of the subject written first in the new body. */
  subject?: string;
  specializes?: string | string[];
  redefines?: string | string[];
  multiplicity?: string;
  direction?: 'in' | 'out' | 'inout';
  modifiers?: string[];
  value?: string;
  doc?: string;
  expression?: string;
  source?: string;
  target?: string;
  item?: string;
  metadata?: unknown;
  /** Values by form field; all of them or nothing is written. */
  fields?: Record<string, unknown>;
  after?: string;
}

export type EditOp =
  | CreateOp
  | { type: 'rename'; id: string; name: string }
  | { type: 'delete'; id: string; force?: boolean }
  | { type: 'move'; id: string; ownerId: string | null }
  /** `field` and the shape of `value` are those of the element's form. */
  | { type: 'set'; id: string; field: string; value: unknown }
  | { type: 'copy'; id: string; ownerId: string | null; after?: string }
  | { type: 'reorder'; id: string; before: string | null }
  | { type: 'definitionFrom'; id: string; name: string }
  | { type: 'setMetadata'; id: string; metadataType: string; values: Record<string, unknown> }
  | { type: 'removeMetadata'; id: string; metadataType: string }
  | { type: 'replaceBody'; id: string; text: string }
  | { type: 'replaceText'; file: string; text: string }
  | { type: 'addFile'; path: string }
  | { type: 'removeFile'; path: string };

/* ---- the property form (docs/superpowers/plans/2026-12-30-sysmlv2-model-without-text.md, "Contract") ---- */

export type FieldKind =
  | 'text' | 'multiline' | 'bool' | 'choice' | 'multiplicity' | 'references' | 'expression' | 'expressions'
  | 'ends' | 'payload' | 'trigger' | 'action' | 'members' | 'inherited' | 'links';

export interface FormField {
  name: string;
  label: string;
  help?: string;
  /** One of `FieldKind`; a kind this build does not know is shown read-only. */
  kind: string;
  value: unknown;
  enabled: boolean;
  reason?: string;
  /** Nothing useful is stated yet, and what that means. */
  open?: string;
  required?: boolean;
  ask?: boolean;
  choices?: { value: string; label: string; help?: string }[];
  refers?: { metaclasses: string[]; conjugable?: boolean };
  min?: number;
  max?: number | null;
  roles?: string[];
  expects?: string;
  place?: {
    file: string; start: number; end: number; prefix: string; suffix: string;
    /** Added here: the text the positions are counted in, which an edit under way has already replaced in the model. */
    text?: string;
  };
  add?: string[];
}
export interface FormSection { id: string; title: string; open: boolean; fields: FormField[] }
export interface ElementForm {
  id: string | null;
  metaclass: string;
  kind: string | null;
  label: string;
  summary: string;
  readOnly: boolean;
  partOf: { id: string; field: string } | null;
  sections: FormSection[];
  add: { kind: string; reason: string | null }[];
}

/* The values of the composite field kinds. */
export interface FormEnd { role?: string; feature: Ref | null; name?: string; multiplicity?: string; implicit?: boolean }
export interface FormTrigger { on: string; name?: string; type?: Ref; multiplicity?: string; expression?: string; via?: string }
export interface FormAction {
  do: string; action?: Ref; sends?: string; via?: string; to?: string; target?: string; value?: string; name?: string; type?: Ref;
  on?: string; multiplicity?: string; expression?: string;
}
export interface FormPayload { name?: string; type?: Ref; multiplicity?: string }
/** One entry of an `inherited` field; `field` is what `set` and `choices` take for it. */
export interface FormInherited {
  id: string; label: string; from: string; field: string; editable: boolean; value: string; expects?: string;
}
/** One entry of a `links` field: the usage that states the link, and where it leads. */
export interface FormLink { id: string; label: string; targetId: string }
export interface FormMember { id: string; label: string; quick?: { field: string; kind: string; value: unknown; expects?: string } }

/** An element that exists, or one still to be made. */
export type ChoiceTarget = { id: string } | { ownerId: string | null; kind: string };
export interface ChoiceItem {
  label: string; insert: string; targetId: string | null; detail: string; more: boolean; priority?: number; operands?: number;
}
export interface ChoiceGroup { id: string; title: string; items: ChoiceItem[] }

/** Three-valued: missing data is never reported as true. */
export type Verdict = 'true' | 'false' | 'undetermined' | boolean;

export interface Operand { name: string; value: unknown; unit: string | null }
export interface ConstraintResult {
  id: string;
  text: string;
  role: string | null;
  result: Verdict;
  operands: Operand[];
  message?: string;
}
export interface EvaluateResult { verdict: Verdict; constraints: ConstraintResult[] }
export interface ExpressionResult { value: unknown; unit: string | null; undetermined: boolean; message?: string }

export type Overrides = Record<string, unknown>;

export interface MatrixVariable { feature: string; name: string; measure: string | null }
export interface MatrixCase {
  id: string;
  name: string;
  qualifiedName: string;
  tool: { toolName: string; uri: string } | null;
  variables: MatrixVariable[];
}
export interface MatrixCell { caseId: string; verdict: Verdict; constraints: ConstraintResult[]; message?: string }
export interface MatrixRow {
  requirementId: string;
  reqId: string | null;
  name: string;
  statement: string | null;
  satisfiedBy: string[];
  verifiedBy: string[];
  derivedFrom: string[];
  refinedBy: string[];
  allocatedTo: string[];
  verdict: Verdict;
  cells: MatrixCell[];
  /** The requirement judged on the linked parts; null or absent when no design value reaches it. */
  design?: { verdict: Verdict; constraints: ConstraintResult[]; message?: string; elementIds: string[] } | null;
}
export interface MatrixResult { cases: MatrixCase[]; rows: MatrixRow[]; designs?: Design[] }

/** A part linked to its design (docs/sysmlv2/DESIGN-LINK.md). */
export interface Design {
  elementId: string;
  name: string;
  toolName: string;
  uri: string;
  configuration: string | null;
  values: DesignFeature[];
}
export interface DesignFeature {
  featureId: string;
  feature: string;
  /** The name in the design. */
  name: string;
  direction: 'fromDesign' | 'toDesign';
  unit: string | null;
  /** toDesign: the value the model states. */
  value: unknown;
}
/** What the kernel is told the designs have, by attribute id. */
export type DesignValues = Record<string, { value: number; unit?: string } | { error: string }>;
export type CaseResults = Record<string, { overrides: Overrides; error?: string }>;

export interface ExternalLink { id: string; kind: string; name: string; elementId: string; relation: string }
export interface ThreadNode { id: string; kind?: string; name?: string; [key: string]: unknown }
export interface ThreadEdge { source: string; target: string; relation?: string; [key: string]: unknown }
export interface ThreadResult { nodes: ThreadNode[]; edges: ThreadEdge[] }
export interface ImpactResult extends ThreadResult { paths: unknown[] }

/** OMG Systems Modeling API payloads are JSON-LD style. */
export interface ApiRecord { '@id': string; '@type': string; [key: string]: unknown }
export interface Page<T> { items: T[]; next: string | null }
export interface MergeResult { [key: string]: unknown }

/** The optional listener through which outside tools read the OMG API. Off until switched on. */
export interface ExternalAccess {
  enabled: boolean;
  port: number | null;
  readOnly: boolean;
  /** Only in the reply that created or replaced it. */
  token?: string;
}
export interface ExternalAccessOptions {
  enabled: boolean;
  /** 0 or absent: keep the current port, or take a free one. */
  port?: number;
  /** Defaults to true. */
  readOnly?: boolean;
  /** Replace the token of a listener that is already on. */
  rotate?: boolean;
}

export type KernelStatus = {
  /** Set after the kernel has crashed and been restarted. */
  restarts?: number;
  lastCrash?: string;
} & (
  | { state: 'starting' }
  | { state: 'ready'; version?: string }
  | { state: 'unavailable'; reason: 'kernel-missing' | 'java-missing' | 'no-host' | 'crashed' | 'start-failed'; message: string }
);
