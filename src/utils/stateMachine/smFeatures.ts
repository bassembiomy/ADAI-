/**
 * Chart features newer than the first release (plan 2026-12-25, rule 4). A chart that uses one names it in
 * `requiredFeatures`, and ADIA refuses a chart that needs a feature it does not know instead of running it without.
 */
import type { TransitionData } from '../../types/sm_types';
import { EXPRESSION_FUNCTIONS } from './smExpressions';
import { withoutEnumLiterals } from './smData';
import { fractionOf } from './smFixedPoint';

export type SMConsumer =
  | 'simulation' | 'c' | 'autosar' | 'hil' | 'hmiRuntime' | 'vlab' | 'trmSim' | 'sysmlv2Text' | 'report' | 'scope';

export interface SMFeature {
  name: string;
  /** 'supported', or what the consumer does instead. */
  consumers: Readonly<Record<SMConsumer, string>>;
}

const supportedEverywhere = (name: string, overrides: Partial<Record<SMConsumer, string>> = {}): SMFeature => ({
  name,
  consumers: {
    simulation: 'supported', c: 'supported', autosar: 'supported', hil: 'supported', hmiRuntime: 'supported',
    vlab: 'supported', trmSim: 'supported', sysmlv2Text: 'supported', report: 'supported', scope: 'supported', ...overrides,
  },
});

const WRITTEN_AS_DOCUMENTATION = 'written as SysML documentation text unless the kernel accepts it as an expression';

export const SM_FEATURES: Readonly<Record<string, SMFeature>> = {
  'condition-actions': supportedEverywhere('Condition actions and flow charts', {
    sysmlv2Text: 'written as SysML documentation text: SysML v2 has no condition action',
  }),
  'data-scope': supportedEverywhere('Data scope and ranges', {
    hil: 'supported; a mapping that writes a constant, parameter or output, or that uses an input as output, is refused',
    sysmlv2Text: 'the text does not declare variables: scope, range and unit are not written',
  }),
  enumerations: supportedEverywhere('Enumeration types', {
    hil: 'a mapping of an enumeration variable is refused',
    sysmlv2Text: WRITTEN_AS_DOCUMENTATION,
    scope: 'literal values are recorded and plotted as numbers',
  }),
  arrays: supportedEverywhere('Arrays', {
    autosar: 'refused: AUTOSAR output of a chart with arrays is not generated',
    hil: 'a mapping of an array is refused',
    hmiRuntime: 'arrays are computed; a component bound to an array is refused at export',
    trmSim: 'arrays are computed; they are not signals of the interface',
    sysmlv2Text: WRITTEN_AS_DOCUMENTATION,
    report: 'the analysis reads the arrays; the report has no list of chart variables',
    scope: 'every element is recorded and plotted as name[i] or name[r][c]',
  }),
  'fixed-point': supportedEverywhere('Fixed-point data (fraction length)', {
    autosar: 'refused: AUTOSAR output of a chart with fixed-point data is not generated',
    hil: 'a mapping of a fixed-point variable is refused',
    hmiRuntime: 'computed exactly; components show the real-world values',
    trmSim: 'computed exactly; signals carry the real-world values',
    sysmlv2Text: 'the text does not declare variables: the fraction length is not written',
    report: 'the analysis computes real-world values; the report has no list of chart variables',
    scope: 'real-world values are recorded and plotted',
  }),
  'temporal-operators': supportedEverywhere('Temporal operators and time units', {
    sysmlv2Text: 'after is written as accept after in seconds; before, every and counts are documentation text',
  }),
  'state-queries': supportedEverywhere('State activity query in()', { sysmlv2Text: WRITTEN_AS_DOCUMENTATION }),
  'graphical-functions': supportedEverywhere('Graphical functions', {
    sysmlv2Text: 'the functions are not written; a call is written as documentation text unless the kernel accepts it',
  }),
  'truth-tables': supportedEverywhere('Truth tables', {
    sysmlv2Text: 'the tables are not written; a call is written as documentation text unless the kernel accepts it',
  }),
  'change-detection': supportedEverywhere('Change detection hasChanged', { sysmlv2Text: WRITTEN_AS_DOCUMENTATION }),
  'state-event-actions': supportedEverywhere('State event actions (on Event:)', {
    autosar: 'refused: AUTOSAR output of a chart with event actions is not generated (no RTE event port)',
    sysmlv2Text: WRITTEN_AS_DOCUMENTATION,
  }),
  send: supportedEverywhere('Directed event send(Event, State)', {
    autosar: 'refused: AUTOSAR output of a chart that sends events is not generated',
    sysmlv2Text: WRITTEN_AS_DOCUMENTATION,
  }),
  'math-functions': supportedEverywhere('Math functions min, max, floor, ceil, round, pow, atan2, tan, log', {
    sysmlv2Text: WRITTEN_AS_DOCUMENTATION,
  }),
};

const NEW_FUNCTIONS = Object.keys(EXPRESSION_FUNCTIONS).filter((name) => !['sin', 'cos', 'exp', 'sqrt', 'abs'].includes(name));

const TEXT_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  // after(n) without a unit is the old trigger of internal transitions and time events.
  ['temporal-operators', /\b(?:before|every|temporalCount|elapsed)\s*\(|\bafter\s*\(\s*[^(),]*,/],
  ['state-queries', /\bin\s*\(/],
  ['send', /\bsend\s*\(/],
  ['change-detection', /\bhasChanged(?:From|To)?\s*\(/],
  ['math-functions', new RegExp(`\\b(?:${NEW_FUNCTIONS.join('|')})\\s*\\(`)],
];

interface FeatureChart {
  requiredFeatures?: readonly string[];
  states?: ReadonlyArray<{
    entry?: string; during?: string; exit?: string; internalTransitions?: string;
    eventActions?: ReadonlyArray<{ signalId?: string; action?: string }>;
  }>;
  transitions?: ReadonlyArray<Partial<TransitionData>>;
  hilConfig?: { mappings?: ReadonlyArray<{ conversionExpr?: string }> };
  variables?: ReadonlyArray<{
    scope?: string; minimum?: number; maximum?: number; enumType?: string; size?: readonly number[]; fractionLength?: number;
  }>;
  enumTypes?: readonly unknown[];
  functions?: ReadonlyArray<{
    kind?: string;
    inputs?: ReadonlyArray<{ fractionLength?: number }>;
    output?: { fractionLength?: number };
    locals?: ReadonlyArray<{ fractionLength?: number }>;
    conditions?: ReadonlyArray<{ expression?: string }>;
    decisions?: ReadonlyArray<{ action?: string }>;
    transitions?: ReadonlyArray<{ condition?: string; conditionAction?: string }>;
  }>;
}

const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');

/**
 * The text without the words the newer operators add (operator and function names, time units, in() paths), for scans
 * that expect every other word to be a variable. A variable of the same name is kept: the words count only before '('.
 */
export const withoutNewExpressionWords = (text: string): string => text
  .replace(/\bin\s*\([^()]*\)/g, ' true ')
  .replace(/\bsend\s*\([^()]*\)/g, ' ')
  .replace(/[^]+/, withoutEnumLiterals)
  .replace(/\b(?:before|after|every|temporalCount|elapsed)\s*\(([^()]*)\)/g,
    (_match, args: string) => `(${args.replace(/\b(?:tick|msec|sec)\b/g, ' ')})`)
  .replace(new RegExp(`\\b(?:hasChanged(?:From|To)?|${NEW_FUNCTIONS.join('|')})\\s*\\(`, 'g'), '(');

/** Comments and separators alone are not a condition action. */
const hasConditionAction = (transition: Partial<TransitionData>): boolean =>
  withoutComments(transition.conditionAction ?? '').replace(/[;\s]/g, '') !== '';

const usesTimer = (type: unknown): boolean => type === 'after' || type === 'and' || type === 'or';

/** The features the chart uses, sorted. */
export const requiredFeaturesOf = (chart: FeatureChart): string[] => {
  const texts: string[] = [];
  const found = new Set<string>();
  for (const state of chart.states ?? []) {
    texts.push(state.entry ?? '', state.during ?? '', state.exit ?? '', state.internalTransitions ?? '');
    texts.push(...(state.eventActions ?? []).map((item) => item.action ?? ''));
    if ((state.eventActions?.length ?? 0) > 0) found.add('state-event-actions');
  }
  for (const transition of chart.transitions ?? []) {
    texts.push(transition.condition ?? '', transition.action ?? '', transition.conditionAction ?? '');
    if (hasConditionAction(transition)) found.add('condition-actions');
    if (transition.trigger?.kind === 'change') texts.push(transition.trigger.expression ?? '');
    if (usesTimer(transition.type)
      && ((transition.temporalOperator ?? 'after') !== 'after' || (transition.temporalUnit ?? 'tick') !== 'tick')) {
      found.add('temporal-operators');
    }
  }
  for (const mapping of chart.hilConfig?.mappings ?? []) texts.push(mapping.conversionExpr ?? '');
  for (const variable of chart.variables ?? []) {
    if (variable.scope !== undefined || variable.minimum !== undefined || variable.maximum !== undefined) found.add('data-scope');
    if (variable.enumType !== undefined) found.add('enumerations');
    if (variable.size !== undefined) found.add('arrays');
    if (fractionOf(variable) !== 0) found.add('fixed-point');
  }
  if ((chart.enumTypes?.length ?? 0) > 0) found.add('enumerations');
  for (const item of chart.functions ?? []) {
    if ([...(item.inputs ?? []), item.output, ...(item.locals ?? [])].some((data) => fractionOf(data) !== 0)) found.add('fixed-point');
    found.add(item.kind === 'truthTable' ? 'truth-tables' : 'graphical-functions');
    for (const condition of item.conditions ?? []) texts.push(condition.expression ?? '');
    for (const decision of item.decisions ?? []) texts.push(decision.action ?? '');
    for (const transition of item.transitions ?? []) texts.push(transition.condition ?? '', transition.conditionAction ?? '');
  }
  const text = texts.map(withoutComments).join('\n;\n');
  for (const [feature, pattern] of TEXT_PATTERNS) {
    if (pattern.test(text)) found.add(feature);
  }
  return [...found].sort();
};

/** Features a stored chart names that this ADIA does not know. */
export const unknownFeaturesOf = (chart: unknown): string[] => {
  const stored = (chart as { requiredFeatures?: unknown } | null | undefined)?.requiredFeatures;
  if (stored === undefined || stored === null) return [];
  const list = Array.isArray(stored) ? stored : [stored];
  return list.map(String).filter((id) => !Object.prototype.hasOwnProperty.call(SM_FEATURES, id));
};

export const unsupportedFeatureMessage = (unknown: readonly string[]): string =>
  `This chart needs a feature this version of ADIA does not know (${unknown.join(', ')}). Open it with a newer ADIA.`;

/**
 * The chart as it is saved: `requiredFeatures` names what it uses and is absent otherwise. The same object comes back
 * when there is nothing to add or remove. Unknown entries are never dropped.
 */
export const withRequiredFeatures = <T extends object>(chart: T): T => {
  const features = [...new Set([...requiredFeaturesOf(chart as FeatureChart), ...unknownFeaturesOf(chart)])].sort();
  if (features.length === 0) {
    if (!('requiredFeatures' in chart)) return chart;
    const { requiredFeatures: _dropped, ...rest } = chart as T & { requiredFeatures?: unknown };
    return rest as T;
  }
  return { ...chart, requiredFeatures: features };
};
