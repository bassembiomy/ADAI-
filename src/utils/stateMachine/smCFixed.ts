/**
 * C of the fixed-point and integer operations of a chart with fixed-point data (smFixedPoint): int64_t arithmetic on the
 * stored integers, scaled by multiplications and divisions with powers of two (no shift of a signed value).
 */
import { kindOf, type FixedKind } from './smFixedPoint';
import type { ExpressionNode } from './smExpressions';
import type { SemanticVariable } from './smSemanticModel';
import { getTypeBounds } from './smTypedValue';
import { cEnumLiteralName, cVariableRef, isRangeChecked } from './smData';

type Variables = Readonly<Record<string, SemanticVariable>>;
export type ResolveVariable = (node: Extract<ExpressionNode, { kind: 'variable' }>) => string | undefined;

/** What this module needs from the expression renderer. */
export interface FixedRenderer {
  variables: Variables;
  resolve?: ResolveVariable;
  /** A node as the other generated code reads it: its real-world value, or a boolean. */
  value(node: ExpressionNode): string;
  subscripts(node: Extract<ExpressionNode, { kind: 'element' }>): string;
  call(node: Extract<ExpressionNode, { kind: 'userCall' }>): string;
}

const INT32_MAX = 2147483647n;

export const int64Literal = (value: bigint): string => {
  const magnitude = value < 0n ? -value : value;
  const text = magnitude <= INT32_MAX ? `(int64_t)${magnitude}` : `INT64_C(${magnitude})`;
  return value < 0n ? `(-${text})` : text;
};

/** 2^k as an int64 constant; a factor above 2^62 cannot be told from 2^62 by any value that is scaled with it. */
export const powerOfTwo = (k: number): string => {
  const exponent = Math.min(k, 62);
  if (exponent <= 30) return `(int64_t)${2 ** exponent}`;
  return `((int64_t)1073741824 * ${powerOfTwo(exponent - 30)})`;
};

/** A C floating constant. */
const realText = (value: number): string => {
  const text = String(value);
  return /[.eE]/.test(text) ? text : `${text}.0`;
};

const scaled = (text: string, k: number): string => (k <= 0 ? text : `(${text} * ${powerOfTwo(k)})`);

const fixedKind = (node: ExpressionNode, variables: Variables): FixedKind => {
  const kind = kindOf(node, variables);
  return kind.kind === 'fixed' ? kind : { kind: 'fixed', f: 0, min: 0n, max: 1n, involved: false };
};

/** A divisor that is never zero, known when the code is generated: a literal or a constant. */
const neverZero = (node: ExpressionNode, variables: Variables): boolean => {
  if (node.kind === 'literal') return Number(node.value) !== 0;
  if (node.kind !== 'variable') return false;
  const variable = variables[node.name];
  return variable?.scope === 'constant' && Number(variable.initialValue) !== 0;
};

/** The stored integer of an integer, fixed-point or boolean node, as int64_t. */
export const renderRaw = (node: ExpressionNode, renderer: FixedRenderer): string => {
  const { variables } = renderer;
  const of = (child: ExpressionNode): string => renderRaw(child, renderer);
  if (kindOf(node, variables).kind === 'bool') return `(${renderer.value(node)} ? (int64_t)1 : (int64_t)0)`;
  switch (node.kind) {
    case 'literal': return node.enumType === undefined ? int64Literal(BigInt(node.value))
      : `(int64_t)${cEnumLiteralName(node.enumType, node.enumLiteral!)}`;
    case 'variable': return `(int64_t)${renderer.resolve?.(node) ?? cVariableRef(variables[node.name] ?? node)}`;
    case 'element': return `(int64_t)${cVariableRef(variables[node.name])}${renderer.subscripts(node)}`;
    case 'userCall': return `(int64_t)${renderer.call(node)}`;
    case 'unary': return node.operator === '-' ? `(-${of(node.operand)})` : of(node.operand);
    case 'binary': {
      const left = fixedKind(node.left, variables);
      const right = fixedKind(node.right, variables);
      const f = Math.max(left.f, right.f);
      switch (node.operator) {
        case '*': return `(${of(node.left)} * ${of(node.right)})`;
        case '/':
        case '%':
          if (neverZero(node.right, variables)) return `(${of(node.left)} ${node.operator} ${of(node.right)})`;
          return `${node.operator === '/' ? 'SM_Fx_Div' : 'SM_Fx_Rem'}(instance, ${of(node.left)}, ${of(node.right)})`;
        default: return `(${scaled(of(node.left), f - left.f)} ${node.operator} ${scaled(of(node.right), f - right.f)})`;
      }
    }
    case 'call': {
      const operands = [node.argument, ...(node.extraArguments ?? [])];
      if (node.functionName === 'abs') return `SM_Fx_Abs(${of(operands[0])})`;
      const f = Math.max(...operands.map((item) => fixedKind(item, variables).f));
      const args = operands.map((item) => scaled(of(item), f - fixedKind(item, variables).f));
      return `${node.functionName === 'min' ? 'SM_Fx_Min' : 'SM_Fx_Max'}(${args.join(', ')})`;
    }
    default: throw new Error(`no integer form of '${node.kind}'`);
  }
};

const COMPARISONS: ReadonlySet<string> = new Set(['<', '<=', '>', '>=', '==', '!=']);

/**
 * The C of a node that differs in a chart with fixed point: comparisons of integers, and every operation or datum whose
 * value is an integer, as the double of its real-world value. Undefined: the normal rendering is right.
 */
export const renderFixedNode = (node: ExpressionNode, renderer: FixedRenderer): string | undefined => {
  const { variables } = renderer;
  if (node.kind === 'literal') return undefined;
  if (node.kind === 'binary' && COMPARISONS.has(node.operator)) {
    const sides = [node.left, node.right].map((side) => kindOf(side, variables));
    if (sides.some((side) => side.kind === 'wide') || sides.every((side) => side.kind === 'bool')) return undefined;
    if (sides.every((side) => side.kind === 'fixed' || side.kind === 'bool')) {
      const left = fixedKind(node.left, variables);
      const right = fixedKind(node.right, variables);
      const f = Math.max(left.f, right.f);
      return `(${scaled(renderRaw(node.left, renderer), f - left.f)} ${node.operator} ${scaled(renderRaw(node.right, renderer), f - right.f)})`;
    }
    const real = (side: ExpressionNode): string => (side.kind === 'literal' && side.enumType === undefined
      && typeof side.value === 'number' ? realText(side.value) : `(double)(${renderer.value(side)})`);
    return `(${real(node.left)} ${node.operator} ${real(node.right)})`;
  }
  const kind = kindOf(node, variables);
  if (kind.kind !== 'fixed') return undefined;
  // Plain integer data read as they are.
  if ((node.kind === 'variable' || node.kind === 'element' || node.kind === 'userCall') && kind.f === 0) return undefined;
  return `SM_Fx_Real(${renderRaw(node, renderer)}, ${realText(2 ** -kind.f)})`;
};

/** floor(value / 2^k). */
const floored = (text: string, k: number): string => {
  if (k <= 0) return text;
  const once = `SM_Fx_Floor(${text}, ${powerOfTwo(Math.min(k, 62))})`;
  return k <= 62 ? once : floored(once, k - 62);
};

/**
 * The value of an integer, fixed-point or boolean expression at the fraction of an integer `target`: rounded down, then
 * saturated or, with `fault`, latching. `text` is an int64_t expression (not yet the type of the target).
 */
export const convertToStored = (
  node: ExpressionNode, target: Pick<SemanticVariable, 'type' | 'fractionLength'>, fault: boolean, renderer: FixedRenderer,
): { text: string; min: bigint; max: bigint; plain: boolean } => {
  const kind = fixedKind(node, renderer.variables);
  const fraction = target.fractionLength ?? 0;
  const bounds = getTypeBounds(target.type)!;
  const [low, high] = [BigInt(bounds.min), BigInt(bounds.max)];
  const shift = kind.f - fraction;
  const move = (value: bigint): bigint => (shift > 0 ? value >> BigInt(shift) : value << BigInt(-shift));
  const [min, max] = [move(kind.min), move(kind.max)];
  const fits = min >= low && max <= high;
  let text = floored(renderRaw(node, renderer), shift);
  if (!fits) {
    const factor = shift < 0 ? powerOfTwo(-shift) : '(int64_t)1';
    const range = `${factor}, ${int64Literal(low)}, ${int64Literal(high)}`;
    text = fault ? `SM_Fx_Store(instance, ${text}, ${range})` : `SM_Fx_Saturate(${text}, ${range})`;
  } else if (shift < 0) {
    text = `(${text} * ${powerOfTwo(-shift)})`;
  }
  return {
    text, min: min < low ? low : min > high ? high : min, max: max > high ? high : max < low ? low : max,
    plain: fits && shift === 0,
  };
};

/** The stored integers a range allows: from the smallest at or above the minimum to the largest at or below the maximum. */
export const storedRange = (variable: SemanticVariable): { low: bigint; high: bigint } => {
  const scale = 2 ** (variable.fractionLength ?? 0);
  const limit = 9223372036854775807n;
  return {
    low: variable.minimum === undefined ? -limit : BigInt(Math.ceil(variable.minimum * scale)),
    high: variable.maximum === undefined ? limit : BigInt(Math.floor(variable.maximum * scale)),
  };
};

/** A store of an integer, fixed-point or boolean value into integer data. */
export const renderFixedStore = (
  value: ExpressionNode, target: SemanticVariable, renderer: FixedRenderer, cType: string,
): string => {
  const store = cVariableRef(target);
  const fraction = target.fractionLength ?? 0;
  const converted = convertToStored(value, target, target.overflowPolicy === 'error', renderer);
  const range = isRangeChecked(target) ? storedRange(target) : undefined;
  if (range !== undefined && (converted.min < range.low || converted.max > range.high)) {
    return `${store} = (${cType})(SM_Fx_Range(instance, ${converted.text}, ${int64Literal(range.low)}, ${int64Literal(range.high)}, (int64_t)${store}));`;
  }
  const guarded = (assigned: string): string => [
    'if (instance->error_status == SM_ERR_NONE) {', `    ${store} = ${assigned};`, '}',
  ].join('\n');
  const kind = fixedKind(value, renderer.variables);
  // A constant that the target holds, and a copy of data of the same scaling, need no conversion.
  if (value.kind === 'literal' && value.enumType === undefined && kind.min === kind.max) {
    const bounds = getTypeBounds(target.type)!;
    const stored = fraction >= 0 ? kind.min << BigInt(fraction) : kind.min;
    if (stored >= BigInt(bounds.min) && stored <= BigInt(bounds.max)) {
      return guarded(`(${cType})(${int64Literal(stored)})`);
    }
  }
  // (A call can latch a fault itself: its result is tested after it, below.)
  if (value.kind === 'variable' && converted.plain && kindOf(value, renderer.variables).kind === 'fixed') {
    return guarded(`(${cType})(${converted.text})`);
  }
  return [
    '{', `    const int64_t sm_value = ${converted.text};`,
    '    if (instance->error_status == SM_ERR_NONE) {', `        ${store} = (${cType})(sm_value);`, '    }', '}',
  ].join('\n');
};
