/**
 * MISRA C:2012 (with Amendments 1 and 2) guideline categories and the reviewed deviation list.
 * Rule texts are licensed and deliberately not included.
 */
export type MisraCategory = 'Mandatory' | 'Required' | 'Advisory';

const M = 'Mandatory';
const R = 'Required';
const A = 'Advisory';

/** Keys: '17.2' for rules, 'D4.1' for directives. */
export const MISRA_C2012_CATEGORIES: Readonly<Record<string, MisraCategory>> = Object.freeze({
  'D1.1': R,
  'D2.1': R,
  'D3.1': R,
  'D4.1': R, 'D4.2': A, 'D4.3': R, 'D4.4': A, 'D4.5': A, 'D4.6': A, 'D4.7': R,
  'D4.8': A, 'D4.9': A, 'D4.10': R, 'D4.11': R, 'D4.12': R, 'D4.13': A, 'D4.14': R,
  '1.1': R, '1.2': A, '1.3': R, '1.4': R,
  '2.1': R, '2.2': R, '2.3': A, '2.4': A, '2.5': A, '2.6': A, '2.7': A,
  '3.1': R, '3.2': R,
  '4.1': R, '4.2': A,
  '5.1': R, '5.2': R, '5.3': R, '5.4': R, '5.5': R, '5.6': R, '5.7': R,
  '5.8': R, '5.9': A,
  '6.1': R, '6.2': R,
  '7.1': R, '7.2': R, '7.3': R, '7.4': R,
  '8.1': R, '8.2': R, '8.3': R, '8.4': R, '8.5': R, '8.6': R, '8.7': A,
  '8.8': R, '8.9': A, '8.10': R, '8.11': A, '8.12': R, '8.13': A, '8.14': R,
  '9.1': M, '9.2': R, '9.3': R, '9.4': R, '9.5': R,
  '10.1': R, '10.2': R, '10.3': R, '10.4': R, '10.5': A, '10.6': R, '10.7': R,
  '10.8': R,
  '11.1': R, '11.2': R, '11.3': R, '11.4': A, '11.5': A, '11.6': R, '11.7': R,
  '11.8': R, '11.9': R,
  '12.1': A, '12.2': R, '12.3': A, '12.4': A, '12.5': M,
  '13.1': R, '13.2': R, '13.3': A, '13.4': A, '13.5': R, '13.6': M,
  '14.1': R, '14.2': R, '14.3': R, '14.4': R,
  '15.1': A, '15.2': R, '15.3': R, '15.4': A, '15.5': A, '15.6': R, '15.7': R,
  '16.1': R, '16.2': R, '16.3': R, '16.4': R, '16.5': R, '16.6': R, '16.7': R,
  '17.1': R, '17.2': R, '17.3': M, '17.4': M, '17.5': A, '17.6': M, '17.7': R,
  '17.8': A,
  '18.1': R, '18.2': R, '18.3': R, '18.4': A, '18.5': A, '18.6': R, '18.7': R,
  '18.8': R,
  '19.1': M, '19.2': A,
  '20.1': A, '20.2': R, '20.3': R, '20.4': R, '20.5': A, '20.6': R, '20.7': R,
  '20.8': R, '20.9': R, '20.10': A, '20.11': R, '20.12': R, '20.13': R, '20.14': R,
  '21.1': R, '21.2': R, '21.3': R, '21.4': R, '21.5': R, '21.6': R, '21.7': R,
  '21.8': R, '21.9': R, '21.10': R, '21.11': R, '21.12': A, '21.13': M, '21.14': R,
  '21.15': R, '21.16': R, '21.17': M, '21.18': M, '21.19': M, '21.20': M, '21.21': R,
  '22.1': R, '22.2': M, '22.3': R, '22.4': M, '22.5': M, '22.6': M, '22.7': R,
  '22.8': R, '22.9': R, '22.10': R,
});

export interface MisraDeviation {
  id: string;
  /** 'Rule 8.7' or 'Dir 4.6'. */
  guideline: string;
  category: MisraCategory;
  scope: string;
  rationale: string;
  riskMitigation: string;
}

/**
 * Reviewed deviations applied by the MISRA gate. Empty until a deviation is justified.
 * Never deviate: Mandatory guidelines, or Rules 2.1, 5.5, 10.8, 15.5, 15.7, 16.3, 17.2, 17.3
 * (certificationReadiness CR-1).
 */
export const MISRA_DEVIATIONS: readonly MisraDeviation[] = Object.freeze([]);

/* ------------------------------------------------------------------------------------------------------------------
 * MISRA Compliance:2020 document of an exported package.
 * ---------------------------------------------------------------------------------------------------------------- */

/** Version the enforcement table below was taken from (addons/misra.py of that installation). */
export const MISRA_ENFORCEMENT_CPPCHECK_VERSION = '2.13.0';

/** Rules the cppcheck misra addon runs: the `executeCheck` calls of addons/misra.py. It runs no directive. */
export const CPPCHECK_MISRA_ADDON_RULES: ReadonlySet<string> = new Set((
  '1.2 1.4 2.2 2.3 2.4 2.5 2.7 3.1 3.2 4.1 4.2 5.1 5.2 5.4 5.5 5.6 5.7 5.8 5.9 6.1 6.2 7.1 7.2 7.3 7.4 '
  + '8.1 8.2 8.4 8.5 8.6 8.7 8.8 8.9 8.10 8.11 8.12 8.14 9.2 9.3 9.4 9.5 10.1 10.2 10.3 10.4 10.5 10.6 10.7 10.8 '
  + '11.1 11.2 11.3 11.4 11.5 11.6 11.7 11.8 11.9 12.1 12.2 12.3 12.4 13.1 13.3 13.4 13.5 13.6 14.1 14.2 14.4 '
  + '15.1 15.2 15.3 15.4 15.5 15.6 15.7 16.1 16.2 16.3 16.4 16.5 16.6 16.7 17.1 17.2 17.3 17.6 17.7 17.8 '
  + '18.4 18.5 18.7 18.8 19.2 20.1 20.2 20.3 20.4 20.5 20.7 20.8 20.9 20.10 20.11 20.12 20.13 20.14 '
  + '21.1 21.2 21.3 21.4 21.5 21.6 21.7 21.8 21.9 21.10 21.11 21.12 21.14 21.15 21.16 21.19 21.20 21.21 '
  + '22.5 22.7 22.8 22.9 22.10'
).split(' '));

/**
 * Cppcheck core checks that find some violations of a rule the addon does not implement. Each is partial. The MISRA
 * gate keeps core findings of severity error only; the style and warning ones show in the static-analysis run.
 */
export const CPPCHECK_CORE_PARTIAL_CHECKS: Readonly<Record<string, string>> = Object.freeze({
  '1.3': 'arrayIndexOutOfBounds, uninitvar',
  '2.1': 'unreachableCode, duplicateBreak',
  '2.6': 'unusedLabel',
  '8.3': 'funcArgNamesDifferent',
  '8.13': 'constParameterPointer',
  '9.1': 'uninitvar',
  '12.5': 'sizeofwithsilentarraypointer',
  '13.2': 'unknownEvaluationOrder',
  '14.3': 'knownConditionTrueFalse',
  '17.4': 'missingReturn',
  '17.5': 'arrayIndexOutOfBounds',
  '18.1': 'arrayIndexOutOfBounds',
  '18.2': 'comparePointers',
  '18.3': 'comparePointers',
  '18.6': 'autoVariables, returnDanglingLifetime',
  '19.1': 'overlappingWriteUnion',
  '21.13': 'invalidFunctionArg',
  '21.17': 'bufferAccessOutOfBounds',
  '21.18': 'bufferAccessOutOfBounds',
  '22.1': 'memleak, resourceLeak',
  '22.2': 'doubleFree',
  '22.4': 'writeReadOnlyFile',
  '22.6': 'useClosedFile',
});

/** gcc / clang diagnostics (with -std=<c> -pedantic-errors -Wall -Wextra) that cover part of a guideline. */
const COMPILER_PARTIAL_CHECKS: Readonly<Record<string, string>> = Object.freeze({
  'D2.1': 'compilation of every translation unit',
  '1.1': '-std -pedantic-errors',
  '2.6': '-Wunused-label',
  '9.1': '-Wuninitialized, -Wmaybe-uninitialized',
  '17.3': '-Wimplicit-function-declaration',
  '17.4': '-Wreturn-type',
});

export const misraEnforcementMethod = (key: string): string => {
  const parts: string[] = [];
  const addon = CPPCHECK_MISRA_ADDON_RULES.has(key);
  if (addon) parts.push('cppcheck misra addon');
  if (CPPCHECK_CORE_PARTIAL_CHECKS[key]) parts.push(`cppcheck core ${CPPCHECK_CORE_PARTIAL_CHECKS[key]} (partial)`);
  if (COMPILER_PARTIAL_CHECKS[key]) parts.push(`gcc/clang ${COMPILER_PARTIAL_CHECKS[key]} (partial)`);
  if (!addon) parts.push('manual review (not implemented by the cppcheck misra addon)');
  return parts.join('; ');
};

const guidelineName = (key: string): string => (key.startsWith('D') ? `Dir ${key.slice(1)}` : `Rule ${key}`);

/** What the report reads of the 'misra-analysis' activity of a verification bundle. */
export interface MisraAnalysisResult {
  status: string;
  summary: string;
  command?: { toolVersion: string | null } | null;
  details?: {
    mandatoryCount?: number;
    requiredCount?: number;
    advisoryCount?: number;
    locations?: ReadonlyArray<{ file: string; line: number; ruleId: string; deviationJustification?: string }>;
  } | null;
}

const cell = (value: string): string => value.replace(/[|\r\n]+/g, ' ');

const resultLines = (result: MisraAnalysisResult | undefined): string[] => {
  if (result === undefined || result.status === 'NOT_RUN') {
    return [
      'Status: **NOT RUN**. The code generator does not run a MISRA checker; this export holds no analysis result.',
    ];
  }
  const details = result.details ?? {};
  const locations = details.locations ?? [];
  return [
    `Status of the supplied analysis run: **${result.status}** (${cell(result.summary)})`,
    `Tool version: ${result.command?.toolVersion ?? 'not recorded'}`,
    '',
    '| Category | Findings |',
    '|---|---|',
    `| Mandatory | ${details.mandatoryCount ?? 'not recorded'} |`,
    `| Required | ${details.requiredCount ?? 'not recorded'} |`,
    `| Advisory | ${details.advisoryCount ?? 'not recorded'} |`,
    ...(locations.length === 0 ? [] : [
      '',
      '| Rule | Location | Deviation |',
      '|---|---|---|',
      ...locations.map((entry) =>
        `| ${cell(entry.ruleId)} | ${cell(entry.file)}:${entry.line} | ${cell(entry.deviationJustification ?? 'none')} |`),
    ]),
  ];
};

export const renderMisraComplianceReport = (params: {
  modelHash: string;
  generatorVersion: string;
  cStandard: string;
  /** Result of a checker run on exactly this model; absent means not run. */
  analysis?: MisraAnalysisResult;
}): string => `${[
  '# MISRA C:2012 compliance documentation (MISRA Compliance:2020 structure)',
  '',
  `- Generator: ADIA State Machine Coder ${params.generatorVersion}`,
  `- Model hash (SHA-256): ${params.modelHash}`,
  `- C standard: ${params.cStandard.toUpperCase()}`,
  '- Guidelines: MISRA C:2012 with Amendments 1 and 2. Later amendments (MISRA C:2023) are not covered.',
  '- Scope: the generated C files in `production/`. Test code, MCAL implementation and hand-written code are outside.',
  '',
  'This document is input for the compliance argument of a project. It makes no compliance claim.',
  'cppcheck is not a qualified tool; an assessor may ask for a qualified MISRA checker.',
  'Guideline texts are licensed by MISRA and are not reproduced.',
  '',
  '## 1. Guideline Enforcement Plan',
  '',
  `The column "enforcement" was taken from cppcheck ${MISRA_ENFORCEMENT_CPPCHECK_VERSION} (addons/misra.py and core checks).`,
  'An implemented check can be incomplete (heuristic); a guideline marked "partial" still needs manual review.',
  'Run the checker as: `cppcheck --addon=misra --enable=style --std=<c> -Iproduction production/*.c`.',
  '',
  '| Guideline | Category | Enforcement |',
  '|---|---|---|',
  ...Object.entries(MISRA_C2012_CATEGORIES).map(([key, category]) =>
    `| ${guidelineName(key)} | ${category} | ${misraEnforcementMethod(key)} |`),
  '',
  '## 2. Guideline Re-categorization Plan',
  '',
  'None. Every guideline keeps its MISRA category. A project may re-categorize; that is a project decision.',
  '',
  '## 3. Guideline Compliance Summary',
  '',
  ...resultLines(params.analysis),
  '',
  'Guidelines without a tool check in the enforcement plan have no recorded manual review.',
  '',
  '## 4. Deviation Records',
  '',
  ...(MISRA_DEVIATIONS.length === 0 ? ['None.'] : [
    '| Id | Guideline | Category | Scope | Rationale | Risk mitigation |',
    '|---|---|---|---|---|---|',
    ...MISRA_DEVIATIONS.map((entry) => `| ${[
      entry.id, entry.guideline, entry.category, entry.scope, entry.rationale, entry.riskMitigation,
    ].map(cell).join(' | ')} |`),
  ]),
].join('\n')}\n`;
