/**
 * Truth tables (plan 2026-12-25, WP-4): the check of a table and the decision chain the interpreter and the C
 * generator run. The one definition of "which decision matches".
 */
import type { TruthTableDef } from '../../types/sm_types';

export const MAX_CONDITIONS = 12;

export interface TruthTableCheck {
  /** Combinations no decision matches, one letter per condition, for example 'FT'. */
  missing: string[];
  /** Decisions (1-based) that can never run. */
  unreachable: number[];
  /** Pairs of decisions (1-based) that match the same combination; a default column of dashes is not counted. */
  overlapping: [number, number][];
}

type Columns = ReadonlyArray<readonly string[]>;

const combinations = (count: number): string[] => Array.from({ length: 2 ** count }, (_, index) =>
  Array.from({ length: count }, (__, at) => ((index >> (count - 1 - at)) & 1 ? 'F' : 'T')).join(''));

const matches = (combination: string, column: readonly string[]): boolean =>
  [...combination].every((value, at) => column[at] === '-' || column[at] === value);

const columnsOf = (table: Pick<TruthTableDef, 'conditions' | 'decisions'>): Columns => table.decisions.map((decision) =>
  Array.from({ length: table.conditions.length }, (_, at) => String(decision.entries[at] ?? '-')));

export const checkTruthTable = (table: Pick<TruthTableDef, 'conditions' | 'decisions'>): TruthTableCheck => {
  const count = table.conditions.length;
  if (count > MAX_CONDITIONS) return { missing: [], unreachable: [], overlapping: [] };
  const columns = columnsOf(table);
  let remaining = combinations(count);
  const unreachable: number[] = [];
  columns.forEach((column, index) => {
    const left = remaining.filter((combination) => !matches(combination, column));
    if (left.length === remaining.length) unreachable.push(index + 1);
    remaining = left;
  });
  const all = combinations(count);
  const overlapping: [number, number][] = [];
  const isDefault = (column: readonly string[]): boolean => column.every((value) => value === '-');
  columns.forEach((first, index) => columns.slice(index + 1).forEach((second, offset) => {
    if (isDefault(first) || isDefault(second)) return;
    if (all.some((combination) => matches(combination, first) && matches(combination, second))) {
      overlapping.push([index + 1, index + offset + 2]);
    }
  }));
  return { missing: remaining, unreachable, overlapping };
};

export interface DecisionTerm {
  /** Index of the condition. */
  readonly condition: number;
  readonly value: boolean;
}

/**
 * The test of each decision of a complete table, in order, without the terms that the failure of the decisions before
 * it already settles (so that every term of the generated code can be true and false). The last one has no term.
 */
export const decisionTerms = (table: Pick<TruthTableDef, 'conditions' | 'decisions'>): DecisionTerm[][] => {
  let remaining = combinations(table.conditions.length);
  return columnsOf(table).map((column) => {
    const taken = remaining.filter((combination) => matches(combination, column));
    const kept = column.map((value) => value);
    kept.forEach((value, at) => {
      if (value === '-') return;
      kept[at] = '-';
      // Without this term the test would match more of what is left: the term stays.
      if (remaining.filter((combination) => matches(combination, kept)).length !== taken.length) kept[at] = value;
    });
    remaining = remaining.filter((combination) => !matches(combination, column));
    return kept.flatMap((value, condition) => (value === '-' ? [] : [{ condition, value: value === 'T' }]));
  });
};
