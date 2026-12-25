/**
 * Generated code the generated unit tests cannot execute: defensive code only, named by function with the reason it
 * cannot be reached. Behaviour of the chart is never listed here.
 */
import type { UncoveredCode } from './smCoverageRunner';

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

const justified = new Set(COVERAGE_JUSTIFICATIONS.map((entry) => entry.functionName));

export const isJustifiedGap = (gap: UncoveredCode): boolean => justified.has(gap.functionName);

export const unjustifiedCoverageGaps = (gaps: readonly UncoveredCode[]): UncoveredCode[] =>
  gaps.filter((gap) => !isJustifiedGap(gap));
