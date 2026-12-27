/**
 * Arrays of a chart (plan 2026-12-25, WP-5): fixed size, one or two dimensions, stored row by row. The one definition
 * of sizes, initial values, element references and constant indices for the parser, the validator, the interpreter,
 * the C generator, the test generation and the editor.
 */
import { entryType } from './smFixedPoint';
import type { VariableType } from '../../types/sm_types';
import { expressionNodes, type ActionNode, type ExpressionNode } from './smExpressions';
import type { SemanticModel, SemanticVariable } from './smSemanticModel';
import { getTypeBounds } from './smTypedValue';

export const MAX_ARRAY_ELEMENTS = 1024;
/** Above this many elements the editor offers one text field instead of the grid. */
export const MAX_GRID_ELEMENTS = 64;

type Sized = { readonly size?: readonly number[] };

/** One or two positive whole numbers, together at most MAX_ARRAY_ELEMENTS. */
export const isValidSize = (size: unknown): size is number[] => Array.isArray(size)
  && (size.length === 1 || size.length === 2)
  && size.every((extent) => Number.isInteger(extent) && extent >= 1)
  && elementCount(size as number[]) <= MAX_ARRAY_ELEMENTS;

export const elementCount = (dimensions: readonly number[]): number => dimensions.reduce((a, b) => a * b, 1);

/** '' = a scalar (undefined); `4` or `2, 3`; null when the text is neither. */
export const parseSizeText = (text: string): number[] | undefined | null => {
  const source = text.trim();
  if (source === '') return undefined;
  if (!/^\d+(\s*[,xX]\s*\d+)?$/.test(source)) return null;
  const size = source.split(/\s*[,xX]\s*/).map(Number);
  return isValidSize(size) ? size : null;
};

export const sizeText = (variable: Sized): string => (variable.size ?? []).join(', ');

/** `[i]` or `[r][c]` of the element at a flat position. */
export const elementSuffix = (dimensions: readonly number[], at: number): string =>
  (dimensions.length === 1 ? `[${at}]` : `[${Math.floor(at / dimensions[1])}][${at % dimensions[1]}]`);

const BOOLEAN_WORDS = new Set(['true', 'false']);

const valueOf = (type: VariableType, text: string): number | null => {
  const source = text.trim();
  if (type === 'bool') {
    const word = source.toLowerCase();
    if (!BOOLEAN_WORDS.has(word) && word !== '0' && word !== '1') return null;
    return word === 'true' || word === '1' ? 1 : 0;
  }
  const value = Number(source.replace(/[uUlLfF]+$/, ''));
  return source !== '' && Number.isFinite(value) ? value : null;
};

/** The elements of an initial value: one value for all, `[1 2 3]` or `[1 2; 3 4]`; null when it does not fit. */
export const parseArrayInitial = (text: string, dimensions: readonly number[], type: VariableType): number[] | null => {
  const source = String(text ?? '').trim();
  if (!source.startsWith('[')) {
    const value = valueOf(type, source);
    return value === null ? null : new Array<number>(elementCount(dimensions)).fill(value);
  }
  if (!source.endsWith(']')) return null;
  const rows = source.slice(1, -1).split(';').map((row) => row.trim().split(/[\s,]+/).filter(Boolean));
  const expectedRows = dimensions.length === 1 ? 1 : dimensions[0];
  const columns = dimensions[dimensions.length - 1];
  if (rows.length !== expectedRows || rows.some((row) => row.length !== columns)) return null;
  const values = rows.flat().map((item) => valueOf(type, item));
  return values.includes(null) ? null : values as number[];
};

/** MATLAB notation of the elements; one value when all are equal. */
export const formatArrayInitial = (values: ReadonlyArray<string | number>, dimensions: readonly number[]): string => {
  const texts = values.map(String);
  if (texts.every((text) => text === texts[0])) return texts[0];
  if (dimensions.length === 1) return `[${texts.join(' ')}]`;
  return `[${Array.from({ length: dimensions[0] }, (_, row) =>
    texts.slice(row * dimensions[1], (row + 1) * dimensions[1]).join(' ')).join('; ')}]`;
};

/** The elements an editor shows for the stored initial value; the text itself is repeated when it does not fit. */
export const initialTexts = (text: string, dimensions: readonly number[]): string[] => {
  const count = elementCount(dimensions);
  const source = String(text ?? '').trim();
  if (!source.startsWith('[')) return new Array<string>(count).fill(source === '' ? '0' : source);
  const items = source.replace(/[[\]]/g, ' ').split(/[\s,;]+/).filter(Boolean);
  return Array.from({ length: count }, (_, at) => items[at] ?? '0');
};

/** A numeric constant (with its sign) used as an index, truncated as a store in an integer truncates; else null. */
export const constantIndex = (node: ExpressionNode): number | null => {
  if (node.kind === 'literal') return typeof node.value === 'number' ? Math.trunc(node.value) + 0 : null;
  if (node.kind === 'unary' && (node.operator === '-' || node.operator === '+')) {
    const operand = constantIndex(node.operand);
    return operand === null ? null : (node.operator === '-' ? -operand + 0 : operand);
  }
  return null;
};

/** The index cannot leave 0 .. extent - 1: a constant inside it, or unsigned data whose whole type is inside it. */
export const isProvenIndex = (
  node: ExpressionNode,
  extent: number,
  variables: Readonly<Record<string, { readonly type: VariableType; readonly dimensions?: readonly number[] }>>,
): boolean => {
  const constant = constantIndex(node);
  if (constant !== null) return constant >= 0 && constant < extent;
  if (node.kind !== 'variable' && node.kind !== 'element') return false;
  const type = variables[node.name]?.type;
  if (type === 'bool') return extent >= 2;
  if (type === undefined || !type.startsWith('uint')) return false;
  const bounds = getTypeBounds(type);
  return bounds !== null && bounds.max < extent;
};

// ---- element references: `id` of a scalar, `id[k]` (flat position) of an array element ----------------------------

const REFERENCE = /^(.*)\[(\d+)\]$/s;

export const splitReference = (reference: string): { id: string; at: number | null } => {
  const match = REFERENCE.exec(reference);
  return match === null ? { id: reference, at: null } : { id: match[1], at: Number(match[2]) };
};

export const referenceOf = (id: string, at: number): string => `${id}[${at}]`;

type Arrays = Readonly<Record<string, { readonly dimensions?: readonly number[] }>>;

/** The references of one variable: itself, or one for each element. */
export const referencesOf = (variables: Arrays, id: string): string[] => {
  const dimensions = variables[id]?.dimensions;
  return dimensions === undefined ? [id] : Array.from({ length: elementCount(dimensions) }, (_, at) => referenceOf(id, at));
};

/** Every value of the chart data as a reference, variables sorted by id. */
export const dataReferences = (variables: Arrays): string[] =>
  Object.keys(variables).sort().flatMap((id) => referencesOf(variables, id));

/**
 * The reference as a scalar variable: the element type, and the C name with its constant index. Null for an unknown one.
 */
export const referenceVariable = (
  variables: Readonly<Record<string, SemanticVariable>>,
  reference: string,
): SemanticVariable | undefined => {
  const whole = variables[reference];
  if (whole !== undefined) return whole;
  const { id, at } = splitReference(reference);
  const variable = variables[id];
  if (at === null || variable?.dimensions === undefined) return undefined;
  const { dimensions, initialElements, ...scalar } = variable;
  const suffix = elementSuffix(dimensions, at);
  return {
    ...scalar, id: reference, name: `${variable.name}${suffix}`, cName: `${variable.cName}${suffix}`,
    initialValue: initialElements?.[at] ?? variable.initialValue,
  };
};

type Data = Readonly<Record<string, number | boolean>>;

/** The value a reference holds. */
export const readData = (data: Data, reference: string): number | boolean => {
  if (Object.prototype.hasOwnProperty.call(data, reference)) return data[reference];
  const { id, at } = splitReference(reference);
  return at === null ? data[reference] : (data[id] as unknown as ReadonlyArray<number>)[at];
};

/** Stores one value. An array is never changed in place: the runtime, snapshots and traces may still hold the list. */
export const writeData = (data: Record<string, number | boolean>, reference: string, value: number | boolean): void => {
  const { id, at } = Object.prototype.hasOwnProperty.call(data, reference) ? { id: reference, at: null } : splitReference(reference);
  if (at === null) {
    data[id] = value;
    return;
  }
  const list = [...(data[id] as unknown as number[])];
  list[at] = Number(value);
  data[id] = list as unknown as number;
};

/** A copy whose arrays are its own. */
export const copyData = (data: Data): Record<string, number | boolean> => Object.fromEntries(Object.entries(data)
  .map(([id, value]) => [id, Array.isArray(value) ? [...value] as unknown as number : value]));

export const sameDatum = (left: unknown, right: unknown): boolean => (Array.isArray(left) && Array.isArray(right)
  ? left.length === right.length && left.every((value, at) => Object.is(value, right[at]))
  : left === right);

// ---- the model ---------------------------------------------------------------------------------------------------

export const usesArrays = (ir: { variables: Arrays }): boolean =>
  Object.values(ir.variables).some((variable) => variable.dimensions !== undefined);

/** Every expression an action evaluates: the indices of its target, then the value. */
export const actionExpressions = (action: ActionNode): ExpressionNode[] =>
  (action.kind === 'send' ? [] : [...(action.indices ?? []), action.value]);

const hasCheckedIndex = (ir: SemanticModel, name: string, indices: readonly ExpressionNode[]): boolean => {
  const dimensions = ir.variables[name]?.dimensions;
  return dimensions !== undefined && indices.some((index, at) => !isProvenIndex(index, dimensions[at], ir.variables));
};

/** An element is read or written with an index checked at run time: the chart can latch SM_ERR_INDEX. */
export const hasCheckedElement = (ir: SemanticModel, expression: ExpressionNode): boolean => expressionNodes(expression)
  .some((node) => node.kind === 'element' && hasCheckedIndex(ir, node.name, node.indices));

export const actionHasCheckedIndex = (ir: SemanticModel, action: ActionNode): boolean =>
  (action.kind === 'assign' && action.indices !== undefined && hasCheckedIndex(ir, action.target, action.indices))
  || actionExpressions(action).some((expression) => hasCheckedElement(ir, expression));

/** Records on every node that names an array how many elements it has, for the walks of the test generation. */
export const annotateElements = (
  expression: ExpressionNode,
  variables: Readonly<Record<string, { readonly dimensions?: readonly number[] } | undefined>>,
): void => {
  for (const node of expressionNodes(expression)) {
    if (node.kind !== 'element' && node.kind !== 'variable') continue;
    const dimensions = variables[node.name]?.dimensions;
    if (dimensions === undefined) continue;
    node.elements = elementCount(dimensions);
    if (node.kind !== 'element') continue;
    const constants = node.indices.map(constantIndex);
    if (constants.every((value, at) => value !== null && value >= 0 && value < dimensions[at])) {
      node.flat = constants.reduce<number>((position, value, at) => position * dimensions[at] + value!, 0);
    }
  }
};

/** The references a `variable` or `element` node can read (none for any other node). */
export const nodeReferences = (node: ExpressionNode): string[] => {
  if (node.kind !== 'variable' && node.kind !== 'element' && node.kind !== 'changed') return [];
  if (node.kind === 'element' && node.flat !== undefined) return [referenceOf(node.name, node.flat)];
  if (node.kind !== 'changed' && node.elements !== undefined) {
    return Array.from({ length: node.elements }, (_, at) => referenceOf(node.name, at));
  }
  return [node.name];
};

/** The reference of a node that names exactly one value; null for any other. */
export const singleReference = (node: ExpressionNode): string | null => {
  if (node.kind === 'variable') return node.elements === undefined ? node.name : null;
  return node.kind === 'element' && node.flat !== undefined ? referenceOf(node.name, node.flat) : null;
};

/** The references an action writes: its target, or the elements it can store. */
export const targetReferences = (variables: Arrays, action: ActionNode): string[] => {
  if (action.kind === 'send') return [];
  const dimensions = variables[action.target]?.dimensions;
  if (dimensions === undefined) return [action.target];
  if (action.indices !== undefined) {
    const constants = action.indices.map(constantIndex);
    if (constants.every((value) => value !== null)) {
      return [referenceOf(action.target, constants.reduce<number>((position, value, at) => position * dimensions[at] + value!, 0))];
    }
  }
  return referencesOf(variables, action.target);
};

/** The references used inside an index: what a test moves to reach both sides of the check. */
export const indexReferences = (expressions: readonly ExpressionNode[], actions: readonly ActionNode[]): Set<string> => {
  const indices = [
    ...[...expressions, ...actions.flatMap(actionExpressions)].flatMap((expression) => expressionNodes(expression))
      .flatMap((node) => (node.kind === 'element' ? node.indices : [])),
    ...actions.flatMap((action) => (action.kind === 'send' ? [] : action.indices ?? [])),
  ];
  return new Set(indices.flatMap((index) => expressionNodes(index)).flatMap(nodeReferences));
};

/** A large array is checked where it matters: what differs from the initial value, and both ends. */
const CHECKED_ELEMENTS = 16;

export const checkedReferences = (
  variables: Readonly<Record<string, SemanticVariable>>,
  ...datas: ReadonlyArray<Data>
): string[] => Object.keys(variables).sort().flatMap((id) => {
  const all = referencesOf(variables, id);
  if (all.length <= CHECKED_ELEMENTS) return all;
  const initial = variables[id].initialElements!;
  const changed = all.filter((reference, at) => datas.some((data) => Number(readData(data, reference)) !== Number(initial[at])));
  return [...new Set([all[0], ...changed.slice(0, CHECKED_ELEMENTS), all[all.length - 1]])];
});

/** The names a variable is recorded and plotted as: its own, or `name[i]` / `name[r][c]` for every element. */
export const seriesNames = (variable: { readonly name: string } & Sized): string[] => (variable.size === undefined
  ? [variable.name]
  : Array.from({ length: elementCount(variable.size) }, (_, at) => `${variable.name}${elementSuffix(variable.size!, at)}`));

/** The elements of a live value, row by row; the initial values when no run has set them. */
export const liveElements = (
  variable: Sized & { readonly type: VariableType; readonly initialValue: string; readonly fractionLength?: number }, value: unknown,
): number[] => (Array.isArray(value)
  ? value.map(Number)
  : parseArrayInitial(variable.initialValue, variable.size ?? [1], entryType(variable)) ?? []);
