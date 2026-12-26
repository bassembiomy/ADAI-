import { mapStateActionTexts, stateActionSources } from './smStateActions';
/**
 * Edits of graphical functions and truth tables made in the Variables sidebar and the function editors (WP-4):
 * creating, renaming (calls and uses follow) and finding who still calls a function.
 */
import type {
  SMFunctionDef, StateData, TransitionData, VariableDef,
} from '../../types/sm_types';
import { checkTruthTable, type TruthTableCheck } from './smTruthTable';

export interface FunctionChart {
  functions: SMFunctionDef[];
  variables: VariableDef[];
  states: StateData[];
  transitions: TransitionData[];
}

const IDENTIFIER = /^[A-Za-z_]\w*$/;

const free = (base: string, taken: ReadonlySet<string>, first = base): string => {
  if (!taken.has(first)) return first;
  let serial = 1;
  while (taken.has(`${base}${serial}`)) serial += 1;
  return `${base}${serial}`;
};

export const newFunction = (chart: FunctionChart, kind: SMFunctionDef['kind'], id: () => string): SMFunctionDef => {
  const taken = new Set([...chart.variables.map((variable) => variable.name), ...chart.functions.map((item) => item.name)]);
  const base = kind === 'truthTable' ? 'table' : 'func';
  const name = free(base, taken, `${base}1`);
  taken.add(name);
  const input = free('u', taken);
  taken.add(input);
  const shared = {
    id: id(), name,
    inputs: [{ name: input, type: 'int32' as const }],
    output: { name: free('r', taken), type: 'int32' as const },
  };
  if (kind === 'truthTable') return { ...shared, kind, conditions: [{ expression: '' }], decisions: [] };
  return {
    ...shared, kind,
    junctions: [{
      id: id(), x: 120, y: 120, name: 'J1', color: '#f97316', parentId: null, type: 'junction', autostart: true,
    }],
    transitions: [],
  };
};

type Rewrite = (text: string) => string;

const optional = (apply: Rewrite, text: string | undefined): string | undefined => (text === undefined ? undefined : apply(text));

const rewriteTransition = (apply: Rewrite, transition: TransitionData): TransitionData => ({
  ...transition,
  condition: apply(transition.condition),
  action: apply(transition.action),
  ...(transition.conditionAction === undefined ? {} : { conditionAction: apply(transition.conditionAction) }),
  ...(transition.trigger?.expression === undefined ? {}
    : { trigger: { ...transition.trigger, expression: optional(apply, transition.trigger.expression) } }),
});

const rewriteBody = (apply: Rewrite, item: SMFunctionDef): SMFunctionDef => (item.kind === 'truthTable'
  ? {
    ...item,
    conditions: item.conditions.map((condition) => ({ ...condition, expression: apply(condition.expression) })),
    decisions: item.decisions.map((decision) => ({ ...decision, action: apply(decision.action) })),
  }
  : { ...item, transitions: item.transitions.map((transition) => rewriteTransition(apply, transition)) });

const callPattern = (name: string): RegExp => new RegExp(`(?<![\\w.])${name}(?=\\s*\\()`, 'g');

/** The chart with the function renamed and every call following; null when the name cannot be taken. */
export const renameFunction = (chart: FunctionChart, id: string, name: string): FunctionChart | null => {
  const item = chart.functions.find((entry) => entry.id === id);
  if (item === undefined || !IDENTIFIER.test(name) || chart.variables.some((variable) => variable.name === name)
    || chart.functions.some((entry) => entry.id !== id && entry.name === name)) return null;
  const apply: Rewrite = IDENTIFIER.test(item.name)
    ? (text) => text.replace(callPattern(item.name), name) : (text) => text;
  return {
    ...chart,
    states: chart.states.map((state) => ({
      ...mapStateActionTexts(state, apply),
      ...(state.internalTransitions === undefined ? {} : { internalTransitions: apply(state.internalTransitions) }),
    })),
    transitions: chart.transitions.map((transition) => rewriteTransition(apply, transition)),
    functions: chart.functions.map((entry) => rewriteBody(apply, entry.id === id ? { ...entry, name } : entry)),
  };
};

/** Renames an input, the output or a local variable and its uses in the function. */
export const renameFunctionData = (item: SMFunctionDef, from: string, to: string): SMFunctionDef | null => {
  const all = [...item.inputs, item.output, ...(item.locals ?? [])].map((entry) => entry.name);
  if (!IDENTIFIER.test(to) || (to !== from && all.includes(to))) return null;
  const pattern = new RegExp(`(?<![\\w.])${from}(?!\\w)(?!\\s*\\()`, 'g');
  const renamed = IDENTIFIER.test(from) ? rewriteBody((text) => text.replace(pattern, to), item) : item;
  const swap = <T extends { name: string }>(entry: T): T => (entry.name === from ? { ...entry, name: to } : entry);
  return {
    ...renamed,
    inputs: renamed.inputs.map(swap),
    output: swap(renamed.output),
    ...(renamed.locals === undefined ? {} : { locals: renamed.locals.map(swap) }),
  };
};

/** Who calls the function, or null. */
export const functionUse = (chart: FunctionChart, name: string): string | null => {
  const calls = (texts: ReadonlyArray<string | undefined>): boolean =>
    texts.some((text) => callPattern(name).test(text ?? '') === true);
  const state = chart.states.find((item) => calls([...stateActionSources(item), item.internalTransitions]));
  if (state !== undefined) return `state '${state.name}'`;
  const textsOf = (item: TransitionData) => [item.condition, item.action, item.conditionAction, item.trigger?.expression];
  if (chart.transitions.some((item) => calls(textsOf(item)))) return 'a transition';
  const other = chart.functions.find((item) => item.name !== name && calls(item.kind === 'truthTable'
    ? [...item.conditions.map((entry) => entry.expression), ...item.decisions.map((entry) => entry.action)]
    : item.transitions.flatMap(textsOf)));
  return other === undefined ? null : `function '${other.name}'`;
};

const listed = (items: readonly string[]): string =>
  `${items.slice(0, 8).join(', ')}${items.length > 8 ? ', ...' : ''}`;

/** The status line of a truth table editor. */
export const truthTableStatus = (check: TruthTableCheck): string => {
  const parts: string[] = [];
  if (check.missing.length > 0) parts.push(`Missing combinations: ${listed(check.missing)}.`);
  if (check.unreachable.length > 0) parts.push(`Never reached: ${listed(check.unreachable.map((at) => `D${at}`))}.`);
  if (parts.length === 0) parts.push('Complete: every combination has a decision.');
  if (check.overlapping.length > 0) {
    parts.push(`Overlapping (the first that matches runs): ${listed(check.overlapping.map(([a, b]) => `D${a} and D${b}`))}.`);
  }
  return parts.join(' ');
};

const cell = (value: string): string => {
  // A spreadsheet must not read a text as a formula.
  const safe = /^\s*[=+@]/.test(value) || /^\s*-(?!$)/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
};

export const truthTableCsv = (table: Extract<SMFunctionDef, { kind: 'truthTable' }>): string => [
  ['Row', 'Condition', ...table.decisions.map((_, at) => `D${at + 1}`)],
  ...table.conditions.map((condition, row) => [`C${row + 1}`, condition.expression,
    ...table.decisions.map((decision) => decision.entries[row] ?? '-')]),
  ['Action', '', ...table.decisions.map((decision) => decision.action)],
].map((row) => row.map(cell).join(',')).join('\r\n');

