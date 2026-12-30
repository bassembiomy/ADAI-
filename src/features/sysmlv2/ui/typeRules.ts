/** Which definitions may type which element. */

const CONNECTIONS = ['ConnectionDefinition', 'InterfaceDefinition', 'AllocationDefinition', 'FlowDefinition'];
const PARTS = ['PartDefinition', 'ViewDefinition', 'RenderingDefinition', ...CONNECTIONS];
export const ITEMS = ['ItemDefinition', 'MetadataDefinition', 'PortDefinition', ...PARTS];
const CASES = ['CaseDefinition', 'AnalysisCaseDefinition', 'VerificationCaseDefinition', 'UseCaseDefinition'];
const ACTIONS = ['ActionDefinition', 'StateDefinition', 'CalculationDefinition', 'FlowDefinition', ...CASES];
const REQUIREMENTS = ['RequirementDefinition', 'ConcernDefinition', 'ViewpointDefinition'];
export const ATTRIBUTES = ['AttributeDefinition', 'EnumerationDefinition', 'DataType'];
/** The definitions that may type a usage (the kernel's AllowedTypes), by its keyword. */
export const TYPES: Record<string, string[]> = {
    attribute: ATTRIBUTES, enum: ['EnumerationDefinition'], occurrence: ['OccurrenceDefinition', ...ITEMS], item: ITEMS,
    part: PARTS, port: ['PortDefinition'], connection: CONNECTIONS, interface: ['InterfaceDefinition'],
    allocation: ['AllocationDefinition'], flow: ['FlowDefinition', 'ConnectionDefinition'], action: ACTIONS, perform: ACTIONS,
    state: ['StateDefinition'], exhibit: ['StateDefinition'], constraint: ['ConstraintDefinition', ...REQUIREMENTS],
    requirement: REQUIREMENTS, objective: REQUIREMENTS, concern: ['ConcernDefinition'], calc: ['CalculationDefinition', ...CASES],
    case: CASES, 'use case': ['UseCaseDefinition'], analysis: ['AnalysisCaseDefinition'], verification: ['VerificationCaseDefinition'],
    view: ['ViewDefinition'], viewpoint: ['ViewpointDefinition'], rendering: ['RenderingDefinition'],
    metadata: ['MetadataDefinition'], actor: PARTS, stakeholder: PARTS, subject: ITEMS,
};

export const SCALARS = ['Real', 'Integer', 'Boolean', 'String', 'Natural'];

const KEYWORDS: Record<string, string> = {
    Enumeration: 'enum', PerformAction: 'perform', ExhibitState: 'exhibit', AssertConstraint: 'constraint',
    SatisfyRequirement: 'requirement', Calculation: 'calc', AnalysisCase: 'analysis', VerificationCase: 'verification',
    UseCase: 'use case', IncludeUseCase: 'use case',
};

/** The keyword of an element of this metaclass: `PartUsage` is `part`. */
export function keywordOf(metaclass: string): string {
    const base = metaclass.replace(/(Definition|Usage)$/, '');
    return KEYWORDS[base] ?? base.toLowerCase();
}
