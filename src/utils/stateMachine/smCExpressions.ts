import type { VariableType } from '../../types/sm_types';
import { expressionChildren, expressionNodes, type ActionNode, type AssignNode, type ExpressionNode, type TemporalNode } from './smExpressions';
import { cStateEnumName, cStateIndexSymbol, limitCIdentifierLength } from './smCIdentifierPolicy';
import type { SemanticVariable } from './smSemanticModel';
import { getTypeBounds } from './smTypedValue';
import { cEnumLiteralName, cVariableRef, isRangeChecked, outOfRange } from './smData';
import { constantIndex, isProvenIndex } from './smArrays';
import { cSendFunction } from './smSends';
import { fractionOf, hasFraction, kindOf } from './smFixedPoint';
import {
  convertToStored, powerOfTwo, renderFixedNode, renderFixedStore, renderRaw, storedRange,
  type FixedRenderer,
} from './smCFixed';

const UNSIGNED_TYPES = new Set<VariableType>([
  'uint',
  'uint8',
  'uint16',
  'uint32',
  'uint64',
]);

const FLOAT_TYPES = new Set<VariableType>(['float', 'single']);

/** The state in whose wake-up an expression runs: its timer and `every` counters. */
export interface CStateScope {
  /** Index macro of the state. */
  readonly stateIndex: string;
  /** Slot in `every_phase` of the counter of this period. */
  everySlot(ticks: number): number;
  readonly tickMs: number;
  readonly hasEvents: boolean;
}

let stateScope: CStateScope | undefined;

const withScope = <T>(scope: CStateScope | undefined, body: () => T): T => {
  const previous = stateScope;
  stateScope = scope;
  try {
    return body();
  } finally {
    stateScope = previous;
  }
};

/** A rising count of the `every` counter; false in an event wake-up, in which no time passes, unless `inSentEvents`. */
export const renderEvery = (ticks: number, scope: CStateScope, inSentEvents = false): string => {
  const phase = `(instance->every_phase[${scope.everySlot(ticks)}U] == ${ticks}U)`;
  return scope.hasEvents && !inSentEvents ? `(${phase} && (instance->current_event == SM_EVT_NONE))` : phase;
};

const renderTemporal = (node: TemporalNode): string => {
  // Without a state (only while scanning for divisions) the text must not compile.
  if (stateScope === undefined) return 'SM_NO_STATE_TIMER';
  const timer = `instance->state_timers[${stateScope.stateIndex}]`;
  switch (node.operator) {
    case 'before': return `(${timer} < ${node.limitMs}U)`;
    case 'after': return `(${timer} >= ${node.limitMs}U)`;
    case 'every': return renderEvery(node.limitMs! / stateScope.tickMs, stateScope, node.inSentEvents);
    case 'elapsed': return `((double)${timer} / 1000.0)`;
    case 'count':
      if (node.unit === 'msec') return `((double)${timer})`;
      return `floor((double)${timer} / ${node.unit === 'sec' ? '1000.0' : '(double)SM_TICK_MS'})`;
  }
};

const isBooleanNode = (node: ExpressionNode): boolean => node.kind === 'stateActive' || node.kind === 'changed'
  || (node.kind === 'temporal' && node.operator !== 'count' && node.operator !== 'elapsed');

const variableType = (
  node: ExpressionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
): VariableType | undefined => {
  if (node.kind === 'variable' || node.kind === 'element') {
    return Object.values(variables).find((variable) =>
      variable.id === node.name
      || variable.name === node.name
      || variable.cName === node.cName)?.type;
  }
  if (node.kind === 'unary') return variableType(node.operand, variables);
  if (node.kind === 'binary') {
    return variableType(node.left, variables)
      ?? variableType(node.right, variables);
  }
  if (node.kind === 'call') return variableType(node.argument, variables);
  if (node.kind === 'userCall') return node.type;
  return undefined;
};

/**
 * AUTOSAR platform mode: `/` and `%` are rendered through guarded helpers (SM_Div, SM_Rem) and assignments through
 * coercing stores, so a zero divisor faults like the semantic interpreter and no value is undefined behaviour.
 * The default (Generate C/H) output is unaffected. Set only for the duration of one synchronous generation.
 */
let guardedDivision = false;

export const isDivisionGuarded = (): boolean => guardedDivision;

export const withGuardedDivision = <T>(enabled: boolean, body: () => T): T => {
  const previous = guardedDivision;
  guardedDivision = enabled;
  try {
    return body();
  } finally {
    guardedDivision = previous;
  }
};

export const expressionHasDivision = (node: ExpressionNode): boolean =>
  (node.kind === 'binary' && (node.operator === '/' || node.operator === '%'))
  || expressionChildren(node).some(expressionHasDivision);

/** Charts with fixed-point data (smCFixed): integers and fixed-point values are computed in int64_t. */
let fixedPoint = false;

export const withFixedPoint = <T>(enabled: boolean, body: () => T): T => {
  const previous = fixedPoint;
  fixedPoint = enabled;
  try {
    return body();
  } finally {
    fixedPoint = previous;
  }
};

const fixedRenderer = (
  variables: Readonly<Record<string, SemanticVariable>>,
  resolveVariable?: (node: Extract<ExpressionNode, { kind: 'variable' }>) => string | undefined,
): FixedRenderer => ({
  variables,
  resolve: resolveVariable,
  value: (node) => renderNode(node, variables, undefined, resolveVariable),
  subscripts: (node) => subscriptsOf(node, variables, resolveVariable),
  call: (node) => renderCall(node, variables, resolveVariable),
});

const subscriptsOf = (
  node: Extract<ExpressionNode, { kind: 'element' }>,
  variables: Readonly<Record<string, SemanticVariable>>,
  resolveVariable?: (node: Extract<ExpressionNode, { kind: 'variable' }>) => string | undefined,
): string => node.indices
  .map((index, at) => `[${renderIndex(index, variables[node.name].dimensions![at], variables, resolveVariable)}]`).join('');

const renderCall = (
  node: Extract<ExpressionNode, { kind: 'userCall' }>,
  variables: Readonly<Record<string, SemanticVariable>>,
  resolveVariable?: (node: Extract<ExpressionNode, { kind: 'variable' }>) => string | undefined,
): string => {
  const args = node.args.map((argument, index) => renderArgument(argument, node.inputTypes[index], variables,
    resolveVariable, node.inputFractions?.[index] ?? 0));
  return `${cFunctionName(node.name)}(${['instance', ...args].join(', ')})`;
};

/** A C floating constant: `1e+30` is one, `1e+30.0` is not. */
const realText = (value: number): string => {
  const text = String(value);
  return /[.eE]/.test(text) ? text : `${text}.0`;
};

/** Operand of guarded arithmetic or comparison: a numeric literal is a plain double, exactly as the interpreter sees it. */
const doubleLiteralText = realText;

const COMPARISONS = new Set(['<', '<=', '>', '>=', '==', '!=']);

/** A numeric literal, with its sign. */
const signedLiteral = (node: ExpressionNode): number | null => {
  if (node.kind === 'literal') return typeof node.value === 'number' ? node.value : null;
  if (node.kind === 'unary' && node.operator === '-' && node.operand.kind === 'literal'
    && typeof node.operand.value === 'number') return -node.operand.value;
  return null;
};

const canonicalType = (type: VariableType): VariableType => {
  if (type === 'int') return 'int32';
  if (type === 'uint') return 'uint32';
  return type === 'float' ? 'single' : type;
};

/** Is `value` a constant of `type`, with the value the model compares with? */
const literalFits = (value: number, type: VariableType): boolean => {
  if (type === 'float' || type === 'single') return Math.fround(value) === value;
  if (type === 'double') return Number.isFinite(value);
  const bounds = getTypeBounds(type);
  // -2147483648 is not an int32 constant of C.
  return bounds !== null && Number.isInteger(value) && value >= bounds.min && value <= bounds.max && value !== -2147483648;
};

const isBooleanOperand = (node: ExpressionNode, variables: Readonly<Record<string, SemanticVariable>>): boolean =>
  (node.kind === 'literal' && typeof node.value === 'boolean')
  || isBooleanNode(node)
  || (node.kind === 'userCall' && node.type === 'bool')
  || ((node.kind === 'variable' || node.kind === 'element') && variableType(node, variables) === 'bool')
  || (node.kind === 'binary' && (COMPARISONS.has(node.operator) || node.operator === '&&' || node.operator === '||'))
  || (node.kind === 'unary' && node.operator === '!');

/** A comparison C evaluates exactly like the model without converting an operand: no double cast is needed. */
const comparesNatively = (
  left: ExpressionNode,
  right: ExpressionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
): boolean => {
  if (isBooleanOperand(left, variables) && isBooleanOperand(right, variables)) return true;
  const typeOfData = (node: ExpressionNode): VariableType | undefined =>
    (node.kind === 'variable' || node.kind === 'element' ? variableType(node, variables) : undefined);
  const leftType = typeOfData(left);
  const rightType = typeOfData(right);
  if (leftType !== undefined && rightType !== undefined) return canonicalType(leftType) === canonicalType(rightType);
  const leftValue = signedLiteral(left);
  const rightValue = signedLiteral(right);
  if (leftType !== undefined && rightValue !== null) return literalFits(rightValue, leftType);
  if (rightType !== undefined && leftValue !== null) return literalFits(leftValue, rightType);
  return leftValue !== null && rightValue !== null && literalFits(leftValue, 'int32') && literalFits(rightValue, 'int32');
};

const indicesProven = (
  node: Extract<ExpressionNode, { kind: 'element' }>,
  variables: Readonly<Record<string, SemanticVariable>>,
): boolean => node.indices.every((index, at) => isProvenIndex(index, variables[node.name].dimensions![at], variables));

/** An element whose index is checked at run time, anywhere in the expression. */
const hasCheckedRead = (node: ExpressionNode, variables: Readonly<Record<string, SemanticVariable>>): boolean =>
  expressionNodes(node).some((item) => item.kind === 'element' && !indicesProven(item, variables));

/**
 * Does this expression need the model's arithmetic (double evaluation)? Arithmetic, function calls and comparisons of
 * operands C would convert would otherwise wrap, be undefined behaviour (signed overflow, abs(INT_MIN)) or compare
 * differently from the interpreter.
 */
export const expressionNeedsModelArithmetic = (
  node: ExpressionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
): boolean => {
  switch (node.kind) {
    case 'binary': {
      if (node.operator === '+' || node.operator === '-' || node.operator === '*'
        || node.operator === '/' || node.operator === '%') return true;
      if (COMPARISONS.has(node.operator) && !comparesNatively(node.left, node.right, variables)) return true;
      return expressionNeedsModelArithmetic(node.left, variables) || expressionNeedsModelArithmetic(node.right, variables);
    }
    case 'unary': return node.operator === '-'
      ? signedLiteral(node) === null
      : expressionNeedsModelArithmetic(node.operand, variables);
    case 'call': return true;
    case 'userCall': return true;
    // A checked index latches, so the store of such a value is guarded.
    case 'element': return !indicesProven(node, variables);
    case 'temporal': return node.operator === 'count' || node.operator === 'elapsed';
    case 'changed': {
      const watched: ExpressionNode = { kind: 'variable', name: node.name, cName: node.cName };
      return expressionChildren(node).some((value) => expressionNeedsModelArithmetic(value, variables)
        || !comparesNatively(watched, value, variables));
    }
    default: return false;
  }
};

/** A store that cannot overflow or change value: a bool target, an in-range literal or a same-typed variable. */
export const actionStoreIsTrivial = (
  action: ActionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
): boolean => {
  // A send stores nothing.
  if (action.kind === 'send') return true;
  const target = variables[action.target];
  const value = action.value;
  if (target === undefined) return false;
  if (target.type === 'bool') return !expressionNeedsModelArithmetic(value, variables);
  const literal = signedLiteral(value);
  // A range is checked unless the stored value is a constant inside it.
  if (isRangeChecked(target) && (literal === null || outOfRange(literal, target))) return false;
  if (literal !== null) {
    if (target.type === 'float' || target.type === 'single') return false;
    return target.type === 'double' ? Number.isFinite(literal) : literalFits(literal, target.type);
  }
  if (value.kind === 'variable' || (value.kind === 'element' && indicesProven(value, variables))) {
    const source = variableType(value, variables);
    // A float variable may hold NaN or an infinity (broken sensor): storing that is a fault.
    if (source === undefined || source === 'double' || FLOAT_TYPES.has(source)) return false;
    return source === target.type || (target.type === 'double' && source !== 'int64' && source !== 'uint64');
  }
  return false;
};

const renderLiteral = (
  value: number | boolean,
  expectedType?: VariableType,
): string => {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (FLOAT_TYPES.has(expectedType as VariableType)) return `${realText(value)}f`;
  if (expectedType === 'double' || !Number.isInteger(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
    return realText(value);
  }
  if (value === -2147483648) return '(-2147483647 - 1)';
  if (UNSIGNED_TYPES.has(expectedType as VariableType) && value >= 0) {
    return `${value}U`;
  }
  return String(value);
};

const C_FUNCTION_NAMES: Readonly<Record<string, string>> = { min: 'SM_Min', max: 'SM_Max', round: 'SM_Round' };

const doubleOperand = (node: ExpressionNode, rendered: string): string =>
  (node.kind === 'literal' && node.enumType === undefined && typeof node.value === 'number'
    ? doubleLiteralText(node.value) : rendered);

const enumLiteralText = (node: ExpressionNode): string | null => (node.kind === 'literal' && node.enumType !== undefined
  ? `(int32_t)${cEnumLiteralName(node.enumType, node.enumLiteral!)}` : null);

const renderNode = (
  node: ExpressionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
  expectedType?: VariableType,
  resolveVariable?: (
    node: Extract<ExpressionNode, { kind: 'variable' }>,
  ) => string | undefined,
): string => {
  if (fixedPoint) {
    const own = renderFixedNode(node, fixedRenderer(variables, resolveVariable));
    if (own !== undefined) return own;
  }
  switch (node.kind) {
    case 'variable':
      return resolveVariable?.(node) ?? cVariableRef(variables[node.name] ?? node);
    case 'literal':
      return enumLiteralText(node) ?? renderLiteral(node.value, expectedType);
    case 'binary': {
      const operandType = variableType(node.left, variables)
        ?? variableType(node.right, variables)
        ?? expectedType;
      const left = renderNode(node.left, variables, operandType, resolveVariable);
      const right = renderNode(node.right, variables, operandType, resolveVariable);
      if (guardedDivision && (node.operator === '/' || node.operator === '%')) {
        const helper = node.operator === '%' ? 'SM_Rem' : node.integerDivision === true ? 'SM_IDiv' : 'SM_Div';
        return `${helper}(instance, (double)(${doubleOperand(node.left, left)}), (double)(${doubleOperand(node.right, right)}))`;
      }
      if (guardedDivision && COMPARISONS.has(node.operator) && comparesNatively(node.left, node.right, variables)) {
        const native = (side: ExpressionNode, rendered: string): string => {
          const value = enumLiteralText(side) === null ? signedLiteral(side) : null;
          return value !== null && value < 0 ? `(${renderLiteral(value, operandType)})` : rendered;
        };
        return `(${native(node.left, left)} ${node.operator} ${native(node.right, right)})`;
      }
      if (guardedDivision && (COMPARISONS.has(node.operator) || node.operator === '+' || node.operator === '-' || node.operator === '*')) {
        // Model semantics: JavaScript numbers, i.e. doubles (exact for every integer type up to 2^53).
        return `((double)(${doubleOperand(node.left, left)}) ${node.operator} (double)(${doubleOperand(node.right, right)}))`;
      }
      return `(${left} ${node.operator} ${right})`;
    }
    case 'unary':
      if (guardedDivision && node.operator === '-') {
        return `(-(double)(${doubleOperand(node.operand, renderNode(node.operand, variables, variableType(node.operand, variables) ?? expectedType, resolveVariable))}))`;
      }
      return `(${node.operator}${renderNode(
        node.operand,
        variables,
        variableType(node.operand, variables) ?? expectedType,
        resolveVariable,
      )})`;
    case 'call': {
      const args = expressionChildren(node).map((argument) => {
        const rendered = renderNode(argument, variables, variableType(argument, variables) ?? expectedType, resolveVariable);
        return guardedDivision ? `(double)(${doubleOperand(argument, rendered)})` : rendered;
      });
      const name = node.functionName === 'abs' && guardedDivision ? 'fabs'
        : C_FUNCTION_NAMES[node.functionName] ?? node.functionName;
      return `${name}(${args.join(', ')})`;
    }
    case 'temporal':
      return renderTemporal(node);
    case 'element':
      return `${cVariableRef(variables[node.name])}${subscriptsOf(node, variables, resolveVariable)}`;
    case 'userCall':
      return renderCall(node, variables, resolveVariable);
    case 'stateActive':
      return `instance->state_active[${cStateIndexSymbol(cStateEnumName(node.stateId))}]`;
    case 'changed': {
      const member = variables[node.name]?.cName ?? node.cName;
      const differs = `(instance->watched_previous.${member} != instance->watched_current.${member})`;
      const value = node.from ?? node.to;
      if (value === undefined) return differs;
      const watched: ExpressionNode = { kind: 'variable', name: node.name, cName: node.cName };
      const sample = `instance->watched_${node.from !== undefined ? 'previous' : 'current'}.${member}`;
      const compare = renderNode({ kind: 'binary', operator: '==', left: watched, right: value }, variables, expectedType,
        (item) => (item === watched ? sample : resolveVariable?.(item)));
      return `(${differs} && ${compare})`;
    }
  }
};

/**
 * A subscript: a constant or a proven unsigned value as it is, anything else through SM_Index, which hands back 0 and
 * latches when the value is outside the array, so no read or write ever leaves it.
 */
const renderIndex = (
  index: ExpressionNode,
  extent: number,
  variables: Readonly<Record<string, SemanticVariable>>,
  resolveVariable?: (node: Extract<ExpressionNode, { kind: 'variable' }>) => string | undefined,
): string => {
  const kind = fixedPoint ? kindOf(index, variables) : undefined;
  if (kind !== undefined && kind.kind === 'fixed' && constantIndex(index) === null) {
    const renderer = fixedRenderer(variables, resolveVariable);
    const raw = renderRaw(index, renderer);
    if (isProvenIndex(index, extent, variables)) {
      // Unsigned data: rounding down and truncating are the same.
      return kind.f > 0 ? `(uint32_t)(SM_Fx_Floor(${raw}, ${powerOfTwo(kind.f)}))`
        : `(uint32_t)(${renderNode(index, variables, variableType(index, variables), resolveVariable)})`;
    }
    const stored = kind.f < 0 ? `(${raw} * ${powerOfTwo(-kind.f)})` : raw;
    return `SM_Fx_Index(instance, ${stored}, ${powerOfTwo(Math.max(0, kind.f))}, ${extent}U)`;
  }
  if (isProvenIndex(index, extent, variables)) {
    const constant = constantIndex(index);
    return constant !== null ? `${constant}U`
      : `(uint32_t)(${renderNode(index, variables, variableType(index, variables), resolveVariable)})`;
  }
  const value = renderNode(index, variables, variableType(index, variables), resolveVariable);
  return `SM_Index(instance, (double)(${doubleOperand(index, value)}), ${extent}U)`;
};

export const cFunctionName = (name: string): string => limitCIdentifierLength(`SM_Fn_${name}`);

/** An argument is passed by value, coerced to the type of the input as a store coerces. */
const renderArgument = (
  node: ExpressionNode,
  type: VariableType,
  variables: Readonly<Record<string, SemanticVariable>>,
  resolveVariable?: (node: Extract<ExpressionNode, { kind: 'variable' }>) => string | undefined,
  fraction = 0,
): string => {
  const argument: SemanticVariable = {
    id: '$argument', name: '$argument', cName: '', type, initialValue: 0,
    ...(fraction === 0 ? {} : { fractionLength: fraction }),
  };
  const literal = signedLiteral(node);
  const bounded = getTypeBounds(type);
  if (fixedPoint && bounded !== null && type !== 'bool') {
    const kind = kindOf(node, variables);
    if (kind.kind === 'fixed' || kind.kind === 'bool') {
      return `(${cType(type)})(${convertToStored(node, argument, false, fixedRenderer(variables, resolveVariable)).text})`;
    }
    if (fraction > 0) {
      const value = renderNode(node, variables, type, resolveVariable);
      return `(${cType(type)})(SM_Coerce_Integer(instance, (double)(${value}) * ${realText(2 ** fraction)}, ${realText(bounded.min)}, ${realText(bounded.max)}, false))`;
    }
  }
  if (!expressionHasDivision(node) && actionStoreIsTrivial({ kind: 'assign', target: argument.id, value: node },
    { ...variables, [argument.id]: argument })) {
    const value = literal !== null ? enumLiteralText(node) ?? renderLiteral(literal, type)
      : renderNode(node, variables, type, resolveVariable);
    return `(${cType(type)})(${value})`;
  }
  const value = renderNode(node, variables, type, resolveVariable);
  if (type === 'bool') return value;
  const bounds = getTypeBounds(type);
  return bounds !== null
    ? `(${cType(type)})(SM_Coerce_Integer(instance, (double)(${value}), ${realText(bounds.min)}, ${realText(bounds.max)}, false))`
    : `(${cType(type)})(SM_Coerce_Real(instance, (double)(${value}), ${type === 'float' || type === 'single' ? 'true' : 'false'}, false))`;
};

export const renderCExpression = (
  node: ExpressionNode,
  variables: Readonly<Record<string, SemanticVariable>> = {},
  expectedType?: VariableType,
  resolveVariable?: (
    node: Extract<ExpressionNode, { kind: 'variable' }>,
  ) => string | undefined,
  scope?: CStateScope,
): string => withScope(scope, () => renderNode(node, variables, expectedType, resolveVariable));

const cType = (type: VariableType): string => {
  switch (type) {
    case 'bool': return 'bool';
    case 'int':
    case 'int32': return 'int32_t';
    case 'uint':
    case 'uint32': return 'uint32_t';
    case 'int8': return 'int8_t';
    case 'uint8': return 'uint8_t';
    case 'int16': return 'int16_t';
    case 'uint16': return 'uint16_t';
    case 'int64': return 'int64_t';
    case 'uint64': return 'uint64_t';
    case 'float':
    case 'single': return 'float';
    case 'double': return 'double';
  }
};

/** The C math functions of an expression or a helper; a file that calls one includes <math.h>. */
export const usesCMath = (source: string): boolean => /\b(?:sin|cos|exp|sqrt|fabs|fmod|trunc|tan|log|pow|atan2|floor|ceil)\(/.test(source);

/** Store of a model value into `store`: saturates or faults by the policy, and nothing is stored after a fault. */
export const renderCoercedStore = (
  store: string,
  type: VariableType,
  overflowPolicy: SemanticVariable['overflowPolicy'],
  value: string,
  range?: Pick<SemanticVariable, 'minimum' | 'maximum'>,
): string => {
  const faultOnOverflow = overflowPolicy === 'error' ? 'true' : 'false';
  const bounds = getTypeBounds(type);
  const coerced = bounds !== null
    ? `SM_Coerce_Integer(instance, (double)(${value}), ${realText(bounds.min)}, ${realText(bounds.max)}, ${faultOnOverflow})`
    : `SM_Coerce_Real(instance, (double)(${value}), ${type === 'float' || type === 'single' ? 'true' : 'false'}, ${faultOnOverflow})`;
  // The value the target would hold is checked (an integer truncates, a float rounds). A bound that is not given is the
  // widest double: the coerced value is finite.
  const converted = type === 'double' ? coerced : `(double)(${cType(type)})(${coerced})`;
  // A ranged store needs no test of its own: the helper hands back what the target holds when nothing may be stored.
  if (range !== undefined) {
    return `${store} = (${cType(type)})(SM_Range(instance, ${converted}, ${realText(range.minimum ?? -Number.MAX_VALUE)}, ${realText(range.maximum ?? Number.MAX_VALUE)}, (double)(${store})));`;
  }
  return [
    '{',
    `    double sm_value = ${coerced};`,
    '    if (instance->error_status == SM_ERR_NONE) {',
    type === 'bool'
      ? `        ${store} = (sm_value != 0.0);`
      : `        ${store} = (${cType(type)})(sm_value);`,
    '    }',
    '}',
  ].join('\n');
};

/**
 * Charts with the newer operators only (others keep their output): a store whose value is provably finite and cannot
 * be rejected is written without the latching helpers, and a value that may not be finite is always coerced.
 */
let storeProof = false;

export const withStoreProof = <T>(enabled: boolean, body: () => T): T => {
  const previous = storeProof;
  storeProof = enabled;
  try {
    return body();
  } finally {
    storeProof = previous;
  }
};

const UINT32_LIMIT = 4294967295;
/** Sums and products above this are treated as able to overflow to infinity. */
const OVERFLOW_GUARD = 1e300;

/** Largest magnitude the expression can have; Infinity when it is unknown or the value may not be finite. */
const magnitudeBound = (
  node: ExpressionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
  tickMs: number,
): number => {
  const of = (child: ExpressionNode): number => magnitudeBound(child, variables, tickMs);
  const combined = (value: number): number => (value > OVERFLOW_GUARD ? Infinity : value);
  switch (node.kind) {
    case 'literal': return Math.abs(Number(node.value));
    case 'variable': {
      const type = variables[node.name]?.type;
      if (type === undefined) return Infinity;
      if (type === 'bool') return 1;
      const bounds = getTypeBounds(type);
      // An application writes float inputs straight into the data, and copies carry them on: NaN and infinity occur.
      return bounds === null ? Infinity : Math.max(Math.abs(bounds.min), Math.abs(bounds.max));
    }
    case 'unary': return node.operator === '!' ? 1 : of(node.operand);
    case 'binary':
      if (node.operator === '+' || node.operator === '-') return combined(of(node.left) + of(node.right));
      if (node.operator === '*') return combined(of(node.left) * of(node.right));
      return node.operator === '/' || node.operator === '%' ? Infinity : 1;
    case 'call': {
      const bounds = expressionChildren(node).map(of);
      const largest = Math.max(...bounds);
      if (['min', 'max', 'abs', 'floor', 'ceil', 'round'].includes(node.functionName)) {
        return ['floor', 'ceil', 'round'].includes(node.functionName) ? largest + 1 : largest;
      }
      return ['sin', 'cos', 'atan2'].includes(node.functionName) && Number.isFinite(largest) ? 4 : Infinity;
    }
    case 'element': return of({ kind: 'variable', name: node.name, cName: node.cName });
    case 'userCall': {
      const bounds = node.type === 'bool' ? { min: 0, max: 1 } : getTypeBounds(node.type);
      return bounds === null ? Infinity : Math.max(Math.abs(bounds.min), Math.abs(bounds.max));
    }
    case 'temporal':
      if (node.operator === 'elapsed') return UINT32_LIMIT / 1000;
      if (node.operator !== 'count') return 1;
      return UINT32_LIMIT / (node.unit === 'msec' ? 1 : node.unit === 'sec' ? 1000 : tickMs);
    default: return 1;
  }
};

const isNonNegative = (node: ExpressionNode, variables: Readonly<Record<string, SemanticVariable>>): boolean => {
  const all = (): boolean => expressionChildren(node).every((child) => isNonNegative(child, variables));
  switch (node.kind) {
    case 'literal': return Number(node.value) >= 0;
    case 'userCall': return node.type === 'bool' || UNSIGNED_TYPES.has(node.type);
    case 'element':
    case 'variable': return variables[node.name]?.type === 'bool' || UNSIGNED_TYPES.has(variables[node.name]?.type as VariableType);
    case 'call': return node.functionName === 'abs' || (['min', 'max', 'floor', 'ceil', 'round'].includes(node.functionName) && all());
    case 'binary': return (node.operator !== '-' && node.operator !== '/' && node.operator !== '%') && all();
    case 'unary': return node.operator === '!' || (node.operator === '+' && all());
    default: return true;
  }
};

/** A store that can never latch: the value is finite and, where an overflow is an error, it fits the target. */
export const storeCannotLatch = (
  action: ActionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
  tickMs: number,
): boolean => {
  if (action.kind === 'send') return false;
  const target = variables[action.target];
  // A function that returns a real number may return one that is not finite. What a call itself latches is followed by
  // smCSettledFaultTests from the body of the function.
  if (target === undefined || expressionHasDivision(action.value) || isRangeChecked(target)) return false;
  if (hasCheckedRead(action.value, variables)) return false;
  if (target.type === 'bool') return Number.isFinite(magnitudeBound(action.value, variables, tickMs));
  const bound = magnitudeBound(action.value, variables, tickMs);
  if (!Number.isFinite(bound)) return false;
  if (getTypeBounds(target.type) !== null) return target.overflowPolicy !== 'error' || fitsType(action.value, variables, target.type, bound);
  return target.type === 'double' || bound <= 3.4028234663852886e38;
};

/** A plain copy that needs no coercion. With a store proof a value that may not be finite is coerced, so it latches. */
const storeIsPlain = (
  action: AssignNode,
  variables: Readonly<Record<string, SemanticVariable>>,
  tickMs: number,
): boolean => !expressionHasDivision(action.value) && actionStoreIsTrivial(action, variables)
  && Number.isFinite(magnitudeBound(action.value, variables, tickMs));

const fitsType = (
  value: ExpressionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
  type: VariableType,
  bound: number,
): boolean => bound <= getTypeBounds(type)!.max && (!UNSIGNED_TYPES.has(type) || isNonNegative(value, variables));

export const renderCAction = (
  action: ActionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
  scope?: CStateScope,
): string => {
  if (action.kind === 'send') {
    const call = `${cSendFunction(action)}(instance);`;
    // Once a fault is latched the step is aborted: nothing more is sent.
    return guardedDivision ? ['if (instance->error_status == SM_ERR_NONE) {', `    ${call}`, '}'].join('\n') : call;
  }
  const target = variables[action.target];
  if (target === undefined) {
    throw new Error(`action target '${action.target}' is absent from semantic IR`);
  }
  if (target.dimensions !== undefined) return renderArrayAction(action, variables, target, scope);
  if (fixedPoint) {
    const own = withScope(scope, () => renderScalarFixed(action.value, target, variables));
    if (own !== undefined) return own;
  }
  const trivial = !expressionHasDivision(action.value) && !hasCheckedRead(action.value, variables)
    && actionStoreIsTrivial(action, variables)
    && (!storeProof || storeIsPlain(action, variables, scope?.tickMs ?? 1));
  const literal = trivial ? signedLiteral(action.value) : null;
  const value = literal !== null
    ? enumLiteralText(action.value) ?? renderLiteral(literal, target.type)
    : renderCExpression(action.value, variables, target.type, undefined, scope);
  const store = cVariableRef(target);
  if (!guardedDivision) {
    return `${store} = (${cType(target.type)})(${value});`;
  }
  // Once an arithmetic fault is latched the step is aborted in the model: no further assignment happens.
  if (!trivial && storeProof && storeCannotLatch(action, variables, scope?.tickMs ?? 1)) {
    const tickMs = scope?.tickMs ?? 1;
    const bounds = target.type === 'bool' ? null : getTypeBounds(target.type);
    const saturates = bounds !== null && !fitsType(action.value, variables, target.type, magnitudeBound(action.value, variables, tickMs));
    const coerced = saturates
      ? `SM_Saturate((double)(${value}), ${realText(bounds.min)}, ${realText(bounds.max)})`
      : `(double)(${value})`;
    const assign = target.type === 'bool' ? `${store} = (sm_value != 0.0);` : `${store} = (${cType(target.type)})(sm_value);`;
    return [
      '{', `    double sm_value = ${coerced};`,
      '    if (instance->error_status == SM_ERR_NONE) {', `        ${assign}`, '    }', '}',
    ].join('\n');
  }
  if (trivial) {
    return [
      'if (instance->error_status == SM_ERR_NONE) {',
      `    ${store} = (${cType(target.type)})(${value});`,
      '}',
    ].join('\n');
  }
  return renderCoercedStore(store, target.type, target.overflowPolicy, value,
    isRangeChecked(target) ? target : undefined);
};

/** A store that differs in a chart with fixed point; undefined when the normal rendering is right. */
const renderScalarFixed = (
  value: ExpressionNode, target: SemanticVariable, variables: Readonly<Record<string, SemanticVariable>>,
): string | undefined => {
  const kind = kindOf(value, variables);
  if (target.type === 'bool') return undefined;
  const bounds = getTypeBounds(target.type);
  const fraction = fractionOf(target);
  if (bounds !== null) {
    if (kind.kind === 'fixed' || kind.kind === 'bool') {
      return renderFixedStore(value, target, fixedRenderer(variables), cType(target.type));
    }
    if (fraction === 0) return undefined;
  } else if (!hasFraction(kind)) {
    return undefined;
  }
  // A double into fixed point (truncated toward zero at its fraction), or a fixed-point value into floating data.
  const real = renderNode(value, variables, target.type);
  const scale = 2 ** fraction;
  const range = isRangeChecked(target) ? (fraction === 0 ? target : {
    minimum: Number(storedRange(target).low), maximum: Number(storedRange(target).high),
  }) : undefined;
  return renderCoercedStore(cVariableRef(target), target.type, target.overflowPolicy,
    fraction === 0 ? real : `(double)(${real}) * ${realText(scale)}`, range);
};

/** The element a compound assignment reads (`a[i] += 1`) is the one it stores: its index is evaluated once. */
const withOwnElement = (node: ExpressionNode): ExpressionNode => {
  if (node.kind === 'element' && node.self === true) return { kind: 'variable', name: '$element', cName: '' };
  if (node.kind === 'binary') return { ...node, left: withOwnElement(node.left), right: withOwnElement(node.right) };
  return node;
};

/** One element of an array as a scalar variable with the given subscripts. */
const elementVariable = (array: SemanticVariable, id: string, subscripts: string): SemanticVariable => {
  const { dimensions: _dimensions, initialElements: _initial, ...scalar } = array;
  return { ...scalar, id, name: id, cName: `${array.cName}${subscripts}` };
};

const block = (...rows: string[]): string => ['{', ...rows.flatMap((row) => row.split('\n')).map((row) => `    ${row}`), '}'].join('\n');

const NO_LATCHED_FAULT = 'if (instance->error_status == SM_ERR_NONE) {';
const FLOAT32_LIMIT = 3.4028234663852886e38;

const renderArrayAction = (
  action: AssignNode,
  variables: Readonly<Record<string, SemanticVariable>>,
  target: SemanticVariable,
  scope?: CStateScope,
): string => {
  const dimensions = target.dimensions!;
  if (action.indices !== undefined) {
    const names = dimensions.length === 1 ? ['sm_index'] : ['sm_row', 'sm_column'];
    const declarations: string[] = [];
    // The index of the target is evaluated before the value.
    const subscripts = action.indices.map((index, at) => {
      const text = withScope(scope, () => renderIndex(index, dimensions[at], variables));
      if (isProvenIndex(index, dimensions[at], variables)) return `[${text}]`;
      declarations.push(`const uint32_t ${names[at]} = ${text};`);
      return `[${names[at]}]`;
    }).join('');
    const element = elementVariable(target, '$element', subscripts);
    const store = renderCAction({ kind: 'assign', target: '$element', value: withOwnElement(action.value) },
      { ...variables, $element: element }, scope);
    return declarations.length === 0 ? store : block(...declarations, store);
  }

  const counters = dimensions.length === 1 ? ['sm_i'] : ['sm_row', 'sm_column'];
  const subscripts = counters.map((name) => `[${name}]`).join('');
  const declareCounters = counters.map((name) => `uint32_t ${name};`);
  const loop = (body: string): string => counters.reduceRight((inner, name, at) =>
    [`for (${name} = 0U; ${name} < ${dimensions[at]}U; ++${name}) {`,
      ...inner.split('\n').map((row) => `    ${row}`), '}'].join('\n'), body);
  const guarded = (body: string): string => [NO_LATCHED_FAULT, ...body.split('\n').map((row) => `    ${row}`), '}'].join('\n');
  const store = cVariableRef(elementVariable(target, '$element', subscripts));
  const zero = target.type === 'bool' ? 'false' : `(${cType(target.type)})(0)`;
  const source = action.value.kind === 'variable' ? variables[action.value.name] : undefined;

  const constant = signedLiteral(action.value);
  if (source?.dimensions === undefined && constant !== null && !isRangeChecked(target)
    && !(fixedPoint && fractionOf(target) > 0)
    && (target.type === 'bool' || (!FLOAT_TYPES.has(target.type) && literalFits(constant, target.type)))) {
    const text = target.type === 'bool' ? (constant === 0 ? 'false' : 'true') : `(${cType(target.type)})(${renderLiteral(constant, target.type)})`;
    return block(...declareCounters, guarded(loop(`${store} = ${text};`)));
  }

  if (source?.dimensions === undefined) {
    // One value for every element: evaluated, coerced and checked once.
    const fill: SemanticVariable = { ...elementVariable(target, '$fill', ''), cName: 'sm_fill', scope: undefined, local: true };
    const coerced = renderCAction({ kind: 'assign', target: '$fill', value: action.value }, { ...variables, $fill: fill }, scope);
    return block(...declareCounters, `${cType(target.type)} sm_fill = ${zero};`, coerced, guarded(loop(`${store} = sm_fill;`)));
  }

  const from = elementVariable(source, '$source', subscripts);
  const value = cVariableRef(from);
  if (fixedPoint) {
    const copyOf = (to: SemanticVariable): string => renderCAction(
      { kind: 'assign', target: to.id, value: { kind: 'variable', name: '$source', cName: '' } },
      { ...variables, [to.id]: to, $source: from }, scope);
    const each = copyOf(elementVariable(target, '$element', subscripts));
    const copied = loop(each);
    if (!/\bSM_(?:Fx_Store|Fx_Range|Range|Coerce_Integer|Coerce_Real)\(/.test(each)) return block(...declareCounters, copied);
    // Every element is checked before the first one is stored: all of the array is copied, or nothing.
    const probed: SemanticVariable = { ...elementVariable(target, '$sink', ''), cName: 'sm_sink', scope: undefined, local: true };
    return block(...declareCounters, `${cType(target.type)} sm_sink = ${zero};`, loop(copyOf(probed)), '(void)sm_sink;', copied);
  }
  let plain = target.type === 'bool' || canonicalType(target.type) === canonicalType(source.type)
    ? value : `(${cType(target.type)})(${value})`;
  const bounds = getTypeBounds(target.type);
  if (canonicalType(target.type) !== canonicalType(source.type)) {
    if (bounds !== null && target.type !== 'bool') {
      plain = `(${cType(target.type)})(SM_Saturate((double)(${value}), ${realText(bounds.min)}, ${realText(bounds.max)}))`;
    } else if (FLOAT_TYPES.has(target.type) && source.type === 'double') {
      plain = `(float)(SM_Saturate((double)(${value}), ${realText(-FLOAT32_LIMIT)}, ${realText(FLOAT32_LIMIT)}))`;
    }
  }
  const sink: SemanticVariable = { ...elementVariable(target, '$sink', ''), cName: 'sm_sink', scope: undefined, local: true };
  const probe: ActionNode = { kind: 'assign', target: '$sink', value: { kind: 'variable', name: '$source', cName: '' } };
  const probeVariables = { ...variables, $sink: sink, $source: from };
  const copy = guarded(loop(`${store} = ${plain};`));
  if (storeCannotLatch(probe, probeVariables, scope?.tickMs ?? 1)) return block(...declareCounters, copy);
  // Every element is checked before the first one is stored: all of the array is copied, or nothing.
  return block(...declareCounters, `${cType(target.type)} sm_sink = ${zero};`,
    loop(renderCAction(probe, probeVariables, scope)), '(void)sm_sink;', copy);
};

export const renderCType = cType;

export const renderCInitialValue = (
  variable: SemanticVariable,
): string => renderLiteral(typeof variable.initialValue === 'number' && fractionOf(variable) > 0
  ? variable.initialValue * 2 ** fractionOf(variable) : variable.initialValue, variable.type);

export function outerParenthesesWrapWholeExpression(expression: string): boolean {
  const trimmed = expression.trim();
  if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) {
    return false;
  }
  let depth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i];
    if (char === '(') {
      depth++;
    } else if (char === ')') {
      depth--;
      if (depth === 0 && i < trimmed.length - 1) {
        return false;
      }
    }
  }
  return depth === 0;
}

export function unwrapTopLevelCondition(expression: string): string {
  let value = expression.trim();
  while (
    value.startsWith('(') &&
    value.endsWith(')') &&
    outerParenthesesWrapWholeExpression(value)
  ) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

