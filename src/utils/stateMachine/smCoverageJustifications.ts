/**
 * Generated code the generated unit tests cannot execute: defensive code only, named by function with the reason it
 * cannot be reached. Behaviour of the chart is never listed here.
 */
import type { GapJustifier, UncoveredCode } from './smCoverageRunner';
import { cDataMemberName } from './smCIdentifierPolicy';
import { fractionOf } from './smFixedPoint';
import { settledFaultTestRows } from './smCSettledFaultTests';
import type { SemanticModel } from './smSemanticModel';

export interface CoverageJustification {
  readonly functionName: string;
  readonly reason: string;
}

export const COVERAGE_JUSTIFICATIONS: readonly CoverageJustification[] = Object.freeze([
  {
    functionName: 'SM_Validate_Mapping_Configuration',
    reason: 'Defensive check of the constant layer and state mapping tables. The generator writes them consistently and they '
      + 'are read-only, so no test input can make a rejecting condition true; it guards against a corrupted program memory '
      + 'or a build that mixes files of different models. The caller\'s reaction to a failed check is tested by fault injection.',
  },
]);

const byFunction = new Map(COVERAGE_JUSTIFICATIONS.map((entry) => [entry.functionName, entry.reason]));

export const justificationOf = (gap: UncoveredCode): string | null => byFunction.get(gap.functionName) ?? null;

export const isJustifiedGap = (gap: UncoveredCode): boolean => justificationOf(gap) !== null;

export const unjustifiedCoverageGaps = (gaps: readonly UncoveredCode[]): UncoveredCode[] =>
  gaps.filter((gap) => !isJustifiedGap(gap));

/** One reviewed gap of a project: the code is quoted, so the entry is void as soon as that code changes. */
export interface ProjectJustification {
  readonly functionName: string;
  readonly kind: UncoveredCode['kind'];
  /** The uncovered source line, without the blanks around it. */
  readonly code: string;
  readonly reason: string;
  readonly reviewedBy: string;
}

export interface ProjectJustificationFile {
  readonly schemaVersion: 1;
  readonly modelHash: string;
  readonly entries: readonly ProjectJustification[];
}

/** Reads a justification file; the problems make every entry of it void. */
export const parseProjectJustifications = (
  text: string,
  modelHash: string | undefined,
): { entries: readonly ProjectJustification[]; problems: string[] } => {
  let file: Partial<ProjectJustificationFile>;
  try {
    file = JSON.parse(text) as Partial<ProjectJustificationFile>;
  } catch (error) {
    return { entries: [], problems: [`not readable as JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const problems: string[] = [];
  if (file?.schemaVersion !== 1 || !Array.isArray(file.entries)) return { entries: [], problems: ['schemaVersion 1 with a list "entries" is expected'] };
  if (file.modelHash !== modelHash) problems.push('it was written for another version of the model (modelHash differs): review the gaps again');
  file.entries.forEach((entry, index) => {
    const filled = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';
    if (!filled(entry?.functionName) || !filled(entry?.code) || !['statement', 'branch', 'condition'].includes(entry?.kind)) {
      problems.push(`entry ${index + 1} names no uncovered code (functionName, kind, code)`);
    } else if (!filled(entry.reason) || !filled(entry.reviewedBy)) {
      problems.push(`entry ${index + 1} (${entry.functionName}) has no reason or no reviewer`);
    }
  });
  return { entries: problems.length > 0 ? [] : file.entries, problems };
};

/** What holds for this chart alone, by its structure. */
const structuralReason = (ir: SemanticModel, gap: UncoveredCode, code: string): string | null => {
  // Only a parallel layer below a state is inactive without a slot of its own.
  const nestedParallel = Object.values(ir.layers).some((layer) => layer.activeSlot === null && layer.parentStateId !== null);
  if (gap.functionName === 'SM_Validate_State_Consistency' && gap.kind !== 'statement' && !nestedParallel
    && code === '} else if ((active_slot >= 0)') {
    return 'The chart has no parallel layer below a state, so an inactive layer always has a slot and the first condition is always true.';
  }
  const elapsed = /^(?:\} )?(?:else )?if \(instance->state_timers\[\w+\] >= (\d+)U\) \{$/.exec(code);
  if (elapsed !== null && gap.kind !== 'statement' && Number(elapsed[1]) <= ir.tickMs && (ir.events ?? []).length === 0) {
    return `The time (${elapsed[1]} ms) is not longer than one tick (${ir.tickMs} ms) and the chart has no events, so it has always passed at the first wake-up in the state.`;
  }
  return null;
};

export interface GapReview {
  readonly justify: GapJustifier;
  /** Entries that matched nothing: the gap is covered now, or the entry quotes other code. */
  readonly unused: () => ProjectJustification[];
}

export const reviewGaps = (
  ir: SemanticModel,
  entries: readonly ProjectJustification[],
  sourceOf: (file: string) => string | null,
): GapReview => {
  const sourceLine = (file: string, line: number): string => (sourceOf(file) ?? '').split('\n')[line - 1] ?? '';
  const analysed = ['production/sm_core.c', 'production/sm_user_logic.c'];
  const settled = settledFaultTestRows(analysed.map((name) => sourceOf(name) ?? ''), new Set(Object.values(ir.variables)
    .filter((variable) => (variable.type === 'bool' || /int/.test(variable.type)) && variable.dimensions === undefined && !fractionOf(variable))
    .map((variable) => cDataMemberName(variable.name))));
  const used = new Set<ProjectJustification>();
  return {
    justify: (gap) => {
      const code = sourceLine(gap.file, gap.line).trim();
      const structural = structuralReason(ir, gap, code);
      if (structural !== null) return structural;
      const position = analysed.findIndex((name) => gap.file.replace(/\\/g, '/').endsWith(name));
      if (position >= 0 && gap.kind !== 'statement' && settled[position].has(gap.line)) {
        return 'Defensive test for a latched fault. By the fault analysis of the generated code no statement on a path to it can latch one, so it never fails.';
      }
      const entry = entries.find((item) => item.functionName === gap.functionName && item.kind === gap.kind && item.code.trim() === code);
      if (entry === undefined) return null;
      used.add(entry);
      return `${entry.reason} (reviewed by ${entry.reviewedBy})`;
    },
    unused: () => entries.filter((entry) => !used.has(entry)),
  };
};
