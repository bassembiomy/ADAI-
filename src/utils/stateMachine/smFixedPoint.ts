/**
 * Fixed point (plan 2026-12-25, WP-7): an integer variable of 8, 16 or 32 bit with a `fractionLength` 1..31 holds the
 * stored integer; its real-world value is stored / 2^fractionLength. The one definition of the types of expressions, of
 * the refusals and of the exact arithmetic for the validator, the interpreter and the C generator.
 *
 * It only acts in a chart that has such data. There, every expression of integers is exact (integers are fixed point with
 * fraction 0); an operation with a float, double or decimal literal is in double.
 */
import type { VariableType } from '../../types/sm_types';
import { expressionNodes, type ActionNode, type ExpressionNode } from './smExpressions';
import { getTypeBounds } from './smTypedValue';

export const MAX_FRACTION_LENGTH = 31;

const FIXED_TYPES: ReadonlySet<string> = new Set(['int8', 'uint8', 'int16', 'uint16', 'int32', 'uint32', 'int', 'uint']);

export const canHaveFraction = (type: string, enumType?: string): boolean => FIXED_TYPES.has(type) && enumType === undefined;

export const fractionOf = (data: { fractionLength?: number } | undefined): number => data?.fractionLength ?? 0;

export const isValidFraction = (value: unknown): boolean =>
  value === undefined || (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_FRACTION_LENGTH);

/** The type an initial value or a typed value of the data is read as: a fixed-point one takes decimals. */
export const entryType = (data: { type: VariableType; fractionLength?: number }): VariableType =>
  (fractionOf(data) === 0 ? data.type : 'double');

/** The data without a fraction its type cannot have, and without a fraction of 0. */
export const withoutUnusableFraction = <T extends { type: VariableType; enumType?: string; fractionLength?: number }>(data: T): T => {
  if (data.fractionLength === undefined || (data.fractionLength !== 0 && canHaveFraction(data.type, data.enumType))) return data;
  const { fractionLength: _fraction, ...rest } = data;
  return rest as T;
};

/** `fractionLength` as a property: absent for plain integers, so older charts keep their model hash and file. */
export const fractionField = (data: { fractionLength?: number }): { fractionLength?: number } =>
  (fractionOf(data) === 0 ? {} : { fractionLength: data.fractionLength });

interface Data { type: VariableType; fractionLength?: number; dimensions?: readonly number[] }
type Variables = Readonly<Record<string, Data | undefined>>;

interface FixedChart {
  variables: Readonly<Record<string, Data>>;
  functions?: Readonly<Record<string, { variables: Readonly<Record<string, Data>> }>>;
}

const fixedCharts = new WeakMap<object, boolean>();

/** Some data of the chart or of its functions is fixed point. */
export const usesFixedPoint = (ir: FixedChart): boolean => {
  let result = fixedCharts.get(ir);
  if (result === undefined) {
    result = [ir, ...Object.values(ir.functions ?? {})]
      .some((owner) => Object.values(owner.variables).some((variable) => fractionOf(variable) > 0));
    fixedCharts.set(ir, result);
  }
  return result;
};

/** The stored integer of a real-world value that the data can hold, and back. */
export const storedOf = (data: { fractionLength?: number } | undefined, value: number): number => value * 2 ** fractionOf(data);

export const realOfStored = (data: { fractionLength?: number } | undefined, value: number): number => value / 2 ** fractionOf(data);

/** What a C harness appends to a stored integer (as double) to print the real-world value. */
export const realScale = (data: { fractionLength?: number }): string =>
  (fractionOf(data) === 0 ? '' : ` / ${2 ** fractionOf(data)}.0`);

/** The nearest representable value, ties away from zero (initial values). */
export const roundToFraction = (value: number, fraction: number): number => {
  if (fraction === 0 || !Number.isFinite(value)) return value;
  const scaled = Math.abs(value) * 2 ** fraction;
  const whole = Math.floor(scaled);
  return (Math.sign(value) * (scaled - whole >= 0.5 ? whole + 1 : whole)) / 2 ** fraction + 0;
};

/** fixdt(signed, word length, fraction length), as Stateflow writes the type. */
export const fixdtText = (type: VariableType, fraction: number): string => {
  const bounds = getTypeBounds(type)!;
  const bits = Math.round(Math.log2(bounds.max - bounds.min + 1));
  return `fixdt(${bounds.min < 0 ? 1 : 0},${bits},${fraction})`;
};

/** What the editor shows next to a fraction length. */
export const fixedDescription = (type: VariableType, fraction: number): { name: string; resolution: string; range: string } => {
  const bounds = getTypeBounds(type)!;
  const scale = 2 ** fraction;
  const text = (value: number): string => String(value / scale);
  return { name: fixdtText(type, fraction), resolution: text(1), range: `${text(bounds.min)} … ${text(bounds.max)}` };
};

// ---- the types of expressions ----------------------------------------------------------------------------------------

export type ExpressionKind =
  /** An integer or fixed-point value: stored integer with `f` fraction bits, within min .. max. */
  | { kind: 'fixed'; f: number; min: bigint; max: bigint; involved: boolean }
  /** `wide`: int64 / uint64, which keep their arithmetic and do not mix with fixed point. */
  | { kind: 'double' | 'bool' | 'wide' };

export type FixedKind = Extract<ExpressionKind, { kind: 'fixed' }>;

export class FixedPointError extends Error {}

export const INT64_MAX = 9223372036854775807n;

const DOUBLE: ExpressionKind = { kind: 'double' };
const BOOL: ExpressionKind = { kind: 'bool' };
const WIDE: ExpressionKind = { kind: 'wide' };
const COMPARISONS: ReadonlySet<string> = new Set(['<', '<=', '>', '>=', '==', '!=']);

const absolute = (value: bigint): bigint => (value < 0n ? -value : value);
const greatest = (...values: bigint[]): bigint => values.reduce((a, b) => (b > a ? b : a));
const least = (...values: bigint[]): bigint => values.reduce((a, b) => (b < a ? b : a));

const fixed = (f: number, min: bigint, max: bigint, involved: boolean): FixedKind =>
  ({ kind: 'fixed', f, min, max, involved: involved || f !== 0 });

/** A boolean in arithmetic is 0 or 1. */
const numeric = (kind: ExpressionKind): ExpressionKind => (kind.kind === 'bool' ? fixed(0, 0n, 1n, false) : kind);

const PRECEDENCE: Readonly<Record<string, number>> = {
  '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6,
};

/** The expression as the user would write it, for messages. */
export const expressionText = (node: ExpressionNode, parent = 0): string => {
  switch (node.kind) {
    case 'literal': return String(node.value);
    case 'variable': return node.name;
    case 'element': return `${node.name}${node.indices.map((index) => `[${expressionText(index)}]`).join('')}`;
    case 'unary': return `${node.operator}${expressionText(node.operand, 7)}`;
    case 'call': return `${node.functionName}(${[node.argument, ...(node.extraArguments ?? [])].map((item) => expressionText(item)).join(', ')})`;
    case 'userCall': return `${node.name}(${node.args.map((item) => expressionText(item)).join(', ')})`;
    case 'binary': {
      const own = PRECEDENCE[node.operator];
      const text = `${expressionText(node.left, own)} ${node.operator} ${expressionText(node.right, own + 1)}`;
      return own < parent ? `(${text})` : text;
    }
    default: return node.kind;
  }
};

/** Both operands at the finer fraction; refused (or, without fixed-point operands, double) when that may not fit. */
const aligned = (a: FixedKind, b: FixedKind): { f: number; a: [bigint, bigint]; b: [bigint, bigint] } => {
  const f = Math.max(a.f, b.f);
  const scale = (kind: FixedKind): [bigint, bigint] => [kind.min << BigInt(f - kind.f), kind.max << BigInt(f - kind.f)];
  return { f, a: scale(a), b: scale(b) };
};

const fits64 = (...values: bigint[]): boolean => values.every((value) => absolute(value) <= INT64_MAX);

const checked = (node: ExpressionNode, involved: boolean, bounds: bigint[], result: () => ExpressionKind): ExpressionKind => {
  if (fits64(...bounds)) return result();
  if (!involved) return DOUBLE;
  throw new FixedPointError(`the fixed-point expression '${expressionText(node)}' may need more than 64 bits`);
};

/** Operands of one operation: null when both are fixed point (or integers), otherwise the kind of the result. */
const mixed = (node: ExpressionNode, operands: readonly ExpressionKind[]): ExpressionKind | null => {
  if (operands.some((item) => item.kind === 'wide')) {
    if (operands.some((item) => item.kind === 'fixed' && item.involved)) {
      throw new FixedPointError(`int64 and uint64 do not mix with fixed point: '${expressionText(node)}'`);
    }
    return operands.some((item) => item.kind === 'double') ? DOUBLE : WIDE;
  }
  return operands.some((item) => item.kind === 'double') ? DOUBLE : null;
};

const combine = (node: Extract<ExpressionNode, { kind: 'binary' }>, left: ExpressionKind, right: ExpressionKind): ExpressionKind => {
  const operands = [numeric(left), numeric(right)];
  const other = mixed(node, operands);
  if (COMPARISONS.has(node.operator)) {
    if (other === null) {
      const [a, b] = operands as FixedKind[];
      const { a: x, b: y } = aligned(a, b);
      const result = checked(node, a.involved || b.involved, [...x, ...y], () => BOOL);
      if (result.kind !== 'bool') return BOOL;
    }
    return BOOL;
  }
  if (other !== null) return other;
  const [a, b] = operands as FixedKind[];
  const involved = a.involved || b.involved;
  switch (node.operator) {
    case '+':
    case '-': {
      const { f, a: x, b: y } = aligned(a, b);
      const min = node.operator === '+' ? x[0] + y[0] : x[0] - y[1];
      const max = node.operator === '+' ? x[1] + y[1] : x[1] - y[0];
      return checked(node, involved, [...x, ...y, min, max], () => fixed(f, min, max, involved));
    }
    case '*': {
      const corners = [a.min * b.min, a.min * b.max, a.max * b.min, a.max * b.max];
      return checked(node, involved, corners, () => fixed(a.f + b.f, least(...corners), greatest(...corners), involved));
    }
    case '/': {
      const largest = greatest(absolute(a.min), absolute(a.max));
      return checked(node, involved, [largest], () => fixed(a.f - b.f, -largest, largest, involved));
    }
    case '%': {
      if (involved) {
        throw new FixedPointError(`'%' is not supported for fixed-point values: '${expressionText(node)}'`);
      }
      const largest = greatest(absolute(a.min), absolute(a.max));
      return fixed(0, -largest, largest, false);
    }
    default: return BOOL;
  }
};

const ofData = (data: Data | undefined): ExpressionKind => {
  if (data === undefined) return DOUBLE;
  if (data.type === 'bool') return BOOL;
  if (data.type === 'int64' || data.type === 'uint64') return WIDE;
  const bounds = getTypeBounds(data.type);
  return bounds === null ? DOUBLE : fixed(fractionOf(data), BigInt(bounds.min), BigInt(bounds.max), false);
};

const kinds = new WeakMap<ExpressionNode, ExpressionKind>();

const compute = (node: ExpressionNode, variables: Variables): ExpressionKind => {
  const of = (child: ExpressionNode): ExpressionKind => kindOf(child, variables);
  switch (node.kind) {
    case 'literal': {
      if (typeof node.value === 'boolean') return BOOL;
      const whole = node.enumType !== undefined
        || (node.real !== true && Number.isSafeInteger(node.value));
      return whole ? fixed(0, BigInt(node.value), BigInt(node.value), false) : DOUBLE;
    }
    case 'variable':
    case 'element': return ofData(variables[node.name]);
    case 'userCall': return ofData({ type: node.type, ...(node.fraction === undefined ? {} : { fractionLength: node.fraction }) });
    case 'unary': {
      if (node.operator === '!') return BOOL;
      const operand = numeric(of(node.operand));
      return node.operator === '-' && operand.kind === 'fixed'
        ? checked(node, operand.involved, [-operand.min, -operand.max], () => fixed(operand.f, -operand.max, -operand.min, operand.involved))
        : operand;
    }
    case 'binary': {
      if (node.operator === '&&' || node.operator === '||') return BOOL;
      return combine(node, of(node.left), of(node.right));
    }
    case 'call': {
      const operands = [node.argument, ...(node.extraArguments ?? [])].map((item) => numeric(of(item)));
      if (!['min', 'max', 'abs'].includes(node.functionName)) return DOUBLE;
      const other = mixed(node, operands);
      if (other !== null) return other;
      const [a, b] = operands as FixedKind[];
      if (node.functionName === 'abs') {
        const largest = greatest(absolute(a.min), absolute(a.max));
        return checked(node, a.involved, [largest], () => fixed(a.f, 0n, largest, a.involved));
      }
      const { f, a: x, b: y } = aligned(a, b);
      const pick = node.functionName === 'min' ? least : greatest;
      const involved = a.involved || b.involved;
      return checked(node, involved, [...x, ...y], () => fixed(f, pick(x[0], y[0]), pick(x[1], y[1]), involved));
    }
    case 'temporal': return node.operator === 'count' || node.operator === 'elapsed' ? DOUBLE : BOOL;
    default: return BOOL;
  }
};

/** The kind of an expression; throws FixedPointError for what is not supported. A node always has the same data. */
export const kindOf = (node: ExpressionNode, variables: Variables): ExpressionKind => {
  let kind = kinds.get(node);
  if (kind === undefined) {
    kind = compute(node, variables);
    kinds.set(node, kind);
  }
  return kind;
};

/** A value or comparison that must be computed in integers: its fraction would be lost in plain arithmetic. */
export const hasFraction = (kind: ExpressionKind): boolean => kind.kind === 'fixed' && kind.involved;

// ---- the checks of the validator --------------------------------------------------------------------------------------

/** Every operation inside the expression, the comparisons of hasChanged... included; throws for the first refusal. */
export const checkFixedExpression = (expression: ExpressionNode, variables: Variables): void => {
  for (const node of expressionNodes(expression)) {
    const kind = kindOf(node, variables);
    if (node.kind === 'element') {
      node.indices.forEach((index) => {
        const of = kindOf(index, variables);
        if (of.kind === 'fixed' && of.f < 0 && !fits64(of.min << BigInt(-of.f), of.max << BigInt(-of.f))) {
          throw new FixedPointError(`the fixed-point index '${expressionText(index)}' may need more than 64 bits`);
        }
      });
    }
    if (node.kind === 'changed') {
      const watched: ExpressionNode = { kind: 'variable', name: node.name, cName: node.cName };
      for (const value of [node.from, node.to]) {
        if (value !== undefined) kindOf({ kind: 'binary', operator: '==', left: watched, right: value }, variables);
      }
    }
    void kind;
  }
};

/** Comparisons whose result the types and scalings alone decide: 'always true' or 'always false', with their text. */
export const settledComparisons = (expression: ExpressionNode, variables: Variables): string[] =>
  [...expressionNodes(expression)].flatMap((node) => {
    if (node.kind !== 'binary' || !COMPARISONS.has(node.operator)) return [];
    const [left, right] = [kindOf(node.left, variables), kindOf(node.right, variables)];
    if (left.kind !== 'fixed' || right.kind !== 'fixed') return [];
    const text = expressionText(node);
    if (expressionText(node.left) === expressionText(node.right)) {
      return [`'${text}' is always ${['==', '<=', '>='].includes(node.operator)}: both sides are the same`];
    }
    const { a, b } = aligned(left, right);
    const at = (x: bigint, y: bigint): boolean => compareExact(node.operator, { s: x, f: 0 }, { s: y, f: 0 });
    const apart = a[1] < b[0] || b[1] < a[0];
    const equality = node.operator === '==' || node.operator === '!=';
    const corners = [at(a[0], b[0]), at(a[0], b[1]), at(a[1], b[0]), at(a[1], b[1])];
    if (equality ? !apart : corners.some((item) => item !== corners[0])) return [];
    return [`'${text}' is always ${corners[0]}: the values of its data are never on the other side`];
  });

/** A value and where it is stored: int64 / uint64 and fixed point do not mix there either. */
export const checkFixedStore = (value: ExpressionNode, target: Data, variables: Variables): void => {
  checkFixedExpression(value, variables);
  const kind = kindOf(value, variables);
  const wideTarget = target.type === 'int64' || target.type === 'uint64';
  if ((wideTarget && hasFraction(kind)) || (kind.kind === 'wide' && fractionOf(target) > 0)) {
    throw new FixedPointError(`int64 and uint64 do not mix with fixed point: '${expressionText(value)}'`);
  }
};

export const checkFixedAction = (action: ActionNode, variables: Variables): void => {
  if (action.kind === 'send') return;
  (action.indices ?? []).forEach((index) => checkFixedExpression({
    kind: 'element', name: action.target, cName: action.target, indices: action.indices!,
  }, variables));
  const target = variables[action.target];
  if (target !== undefined) checkFixedStore(action.value, target, variables);
};

// ---- the exact arithmetic of the interpreter ---------------------------------------------------------------------------

export interface Exact { s: bigint; f: number }

/** The stored integer of a value held by data with `f` fraction bits. */
export const exactOf = (value: number, f: number): Exact => ({ s: BigInt(Math.trunc(value * 2 ** f)), f });

export const realOf = ({ s, f }: Exact): number => Number(s) / 2 ** f;

/** The stored integer at `f` fraction bits, rounded toward minus infinity. */
export const floorTo = (value: Exact, f: number): bigint => (value.f <= f
  ? value.s << BigInt(f - value.f)
  : value.s >> BigInt(value.f - f));

export const addExact = (a: Exact, b: Exact, sign: 1n | -1n): Exact => {
  const f = Math.max(a.f, b.f);
  return { s: floorTo(a, f) + sign * floorTo(b, f), f };
};

export const compareExact = (operator: string, a: Exact, b: Exact): boolean => {
  const f = Math.max(a.f, b.f);
  const [x, y] = [floorTo(a, f), floorTo(b, f)];
  switch (operator) {
    case '==': return x === y;
    case '!=': return x !== y;
    case '<': return x < y;
    case '<=': return x <= y;
    case '>': return x > y;
    default: return x >= y;
  }
};
