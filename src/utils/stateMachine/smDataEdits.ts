import { mapStateActionTexts, stateActionSources } from './smStateActions';
/** Edits of enumeration types and of data settings that keep the chart consistent (names are referenced as text). */
import type { EnumTypeDef, StateData, TransitionData, VariableDef, VariableScope, VariableType } from '../../types/sm_types';
import { formatArrayInitial, initialTexts } from './smArrays';
import { enumLiteralValue } from './smData';
import { fractionOf, roundToFraction, withoutUnusableFraction } from './smFixedPoint';

const IDENTIFIER = /^[A-Za-z_]\w*$/;

export interface EnumChart {
  enumTypes: EnumTypeDef[];
  variables: VariableDef[];
  states: StateData[];
  transitions: TransitionData[];
}

/** `Type.Literal` (or every `Type.x`) in chart text, in(...) paths left alone. */
const renameIn = (text: string, type: string, literal: string | null, next: string): string => {
  const pattern = literal === null
    ? new RegExp(`(?<![\\w.])${type}(?=\\s*\\.\\s*[A-Za-z_])`, 'g')
    : new RegExp(`(?<![\\w.])(${type}\\s*\\.\\s*)${literal}(?!\\w)`, 'g');
  return text.replace(/\bin\s*\([^()]*\)|[^]+?(?=\bin\s*\(|$)/g, (piece) => (
    /^in\s*\(/.test(piece) ? piece : piece.replace(pattern, literal === null ? next : `$1${next}`)));
};

const renameReferences = (chart: EnumChart, type: string, literal: string | null, next: string): EnumChart => {
  const apply = (text: string): string => renameIn(text, type, literal, next);
  const optional = (text: string | undefined): string | undefined => (text === undefined ? undefined : apply(text));
  return {
    ...chart,
    states: chart.states.map((state) => ({
      ...mapStateActionTexts(state, apply),
      ...(state.internalTransitions === undefined ? {} : { internalTransitions: apply(state.internalTransitions) }),
    })),
    transitions: chart.transitions.map((transition) => ({
      ...transition,
      condition: apply(transition.condition ?? ''),
      action: apply(transition.action ?? ''),
      ...(transition.conditionAction === undefined ? {} : { conditionAction: optional(transition.conditionAction) }),
      ...(transition.trigger?.expression === undefined ? {}
        : { trigger: { ...transition.trigger, expression: apply(transition.trigger.expression) } }),
    })),
    variables: chart.variables.map((variable) => (variable.enumType === undefined ? variable
      : { ...variable, initialValue: apply(variable.initialValue) })),
  };
};

/** Null when the new name cannot be used (not an identifier, or taken). */
export const renameEnumType = (chart: EnumChart, index: number, name: string): EnumChart | null => {
  const old = chart.enumTypes[index]?.name;
  if (old === undefined || !IDENTIFIER.test(name) || chart.enumTypes.some((type, at) => at !== index && type.name === name)) return null;
  const renamed = IDENTIFIER.test(old) ? renameReferences(chart, old, null, name) : chart;
  return {
    ...renamed,
    enumTypes: renamed.enumTypes.map((type, at) => (at === index ? { ...type, name } : type)),
    variables: renamed.variables.map((variable) => (variable.enumType === old ? { ...variable, enumType: name } : variable)),
  };
};

export const renameEnumLiteral = (chart: EnumChart, typeIndex: number, literalIndex: number, name: string): EnumChart | null => {
  const type = chart.enumTypes[typeIndex];
  const old = type?.literals[literalIndex]?.name;
  if (old === undefined || !IDENTIFIER.test(name) || type.literals.some((item, at) => at !== literalIndex && item.name === name)) return null;
  const renamed = IDENTIFIER.test(old) && IDENTIFIER.test(type.name) ? renameReferences(chart, type.name, old, name) : chart;
  return {
    ...renamed,
    enumTypes: renamed.enumTypes.map((item, at) => (at !== typeIndex ? item : {
      ...item, literals: item.literals.map((literal, position) => (position === literalIndex ? { ...literal, name } : literal)),
    })),
  };
};

/** Where `Type` (or `Type.Literal`) is used; null when nowhere, so that it can be deleted. */
export const enumUse = (chart: EnumChart, type: string, literal?: string): string | null => {
  const pattern = new RegExp(`(?<![\\w.])${type}\\s*\\.\\s*${literal ?? '[A-Za-z_]'}${literal === undefined ? '' : '(?!\\w)'}`);
  const variable = chart.variables.find((item) => (literal === undefined ? item.enumType === type : pattern.test(item.initialValue)));
  if (variable !== undefined) return `variable '${variable.name}'`;
  const state = chart.states.find((item) => [...stateActionSources(item), item.internalTransitions]
    .some((text) => pattern.test(text ?? '')));
  if (state !== undefined) return `state '${state.name}'`;
  const transition = chart.transitions.find((item) => [item.condition, item.action, item.conditionAction, item.trigger?.expression]
    .some((text) => pattern.test(text ?? '')));
  return transition === undefined ? null : 'a transition';
};

export const newEnumType = (types: readonly EnumTypeDef[]): EnumTypeDef => {
  let serial = 1;
  while (types.some((type) => type.name === `Type${serial}`)) serial += 1;
  return { name: `Type${serial}`, literals: [{ name: 'Literal1', value: 0 }] };
};

export const newEnumLiteral = (type: EnumTypeDef): { name: string; value: number } => {
  let serial = type.literals.length + 1;
  while (type.literals.some((item) => item.name === `Literal${serial}`)) serial += 1;
  return { name: `Literal${serial}`, value: Math.max(-1, ...type.literals.map((item) => item.value)) + 1 };
};

/** The number an initial value stands for (literal of an enumeration, or a number / boolean text). */
export const initialNumber = (variable: VariableDef, enumTypes: readonly EnumTypeDef[]): number | undefined =>
  (variable.enumType === undefined ? undefined : enumLiteralValue(variable.initialValue, enumTypes));

/** Optional settings that are empty are removed, so that the saved file does not carry them. */
export const withSetting = <K extends 'scope' | 'minimum' | 'maximum' | 'unit' | 'description' | 'fractionLength'>(
  variable: VariableDef, key: K, value: VariableDef[K] | undefined,
): VariableDef => {
  const next = { ...variable };
  if (value === undefined || value === '' || (key === 'fractionLength' && value === 0)) delete next[key];
  else next[key] = value;
  return next;
};

export const scopeOptions: ReadonlyArray<'local' | VariableScope> = ['local', 'input', 'output', 'constant', 'parameter'];

/** The variable with another type: a built-in type, or an enumeration by its name. */
export const withType = (
  variable: VariableDef, choice: string, enumTypes: readonly EnumTypeDef[],
  builtIn: (variable: VariableDef, type: VariableType) => VariableDef,
): VariableDef => {
  const type = enumTypes.find((item) => item.name === choice);
  if (type !== undefined) {
    const { minimum: _minimum, maximum: _maximum, fractionLength: _fraction, ...rest } = variable;
    const first = type.literals[0];
    return {
      ...rest,
      type: 'int32',
      enumType: type.name,
      initialValue: first === undefined ? '' : `${type.name}.${first.name}`,
      currentValue: first?.value ?? 0,
    };
  }
  const { enumType, ...rest } = variable;
  const plain = enumType === undefined ? variable : { ...rest, initialValue: '0', currentValue: 0 };
  const next = withoutUnusableFraction(builtIn(plain, choice as VariableType));
  if (next.type !== 'bool') return next;
  const { minimum: _minimum, maximum: _maximum, ...bool } = next;
  return bool;
};

/** The initial value an array starts from in an editor: the value a scalar had, or the elements as they were. */
export interface InitialBase {
  initialValue: string;
  size?: number[];
}

/**
 * The variable with a new size (undefined = scalar; no `size` is stored then). Elements stay at their row and column
 * where both sizes have them, new ones are 0; one value for all elements stays one value.
 */
export const withSize = (variable: VariableDef, size: number[] | undefined, base: InitialBase = variable): VariableDef => {
  const { size: _previous, ...plain } = variable;
  const source = String(base.initialValue ?? '').trim();
  const list = source.startsWith('[');
  if (size === undefined) {
    const initialValue = list ? initialTexts(source, base.size ?? [1])[0] : source;
    return { ...plain, initialValue, currentValue: scalarCurrent(variable, initialValue) };
  }
  if (!list) return { ...plain, size, initialValue: source, currentValue: scalarCurrent(variable, source) };
  const from = base.size ?? [1];
  const texts = initialTexts(source, from);
  const fill = variable.type === 'bool' ? 'false' : '0';
  const [rows, columns] = size.length === 1 ? [1, size[0]] : size;
  const [oldRows, oldColumns] = from.length === 1 ? [1, from[0]] : from;
  const values = Array.from({ length: rows * columns }, (_, at) => {
    const row = Math.floor(at / columns);
    const column = at % columns;
    return row < oldRows && column < oldColumns ? texts[row * oldColumns + column] : fill;
  });
  const initialValue = formatArrayInitial(values, size);
  return { ...plain, size, initialValue, currentValue: scalarCurrent(variable, initialValue) };
};

/** The stored current value of data that no run has set; an array has none of its own, only its initial value. */
const scalarCurrent = (variable: VariableDef, text: string): number | boolean => {
  if (variable.type === 'bool') return ['1', 'true'].includes(text.trim().toLowerCase());
  const value = Number(text.trim().replace(/[uUlLfF]+$/, ''));
  return Number.isFinite(value) ? roundToFraction(value, fractionOf(variable)) : 0;
};

/** The initial value with one element replaced. */
export const withElement = (variable: VariableDef, at: number, text: string): string => {
  const size = variable.size ?? [1];
  const values = initialTexts(variable.initialValue, size);
  values[at] = text;
  return formatArrayInitial(values, size);
};
