import type { VariableType } from '../../types/sm_types';
import type { ActionNode, ExpressionNode } from './smExpressions';
import type { SemanticVariable } from './smSemanticModel';
import { getTypeBounds } from './smTypedValue';

const UNSIGNED_TYPES = new Set<VariableType>([
  'uint',
  'uint8',
  'uint16',
  'uint32',
  'uint64',
]);

const FLOAT_TYPES = new Set<VariableType>(['float', 'single']);

const variableType = (
  node: ExpressionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
): VariableType | undefined => {
  if (node.kind === 'variable') {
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

export const expressionHasDivision = (node: ExpressionNode): boolean => {
  switch (node.kind) {
    case 'binary':
      return node.operator === '/' || node.operator === '%'
        || expressionHasDivision(node.left) || expressionHasDivision(node.right);
    case 'unary': return expressionHasDivision(node.operand);
    case 'call': return expressionHasDivision(node.argument);
    default: return false;
  }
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
  || (node.kind === 'variable' && variableType(node, variables) === 'bool')
  || (node.kind === 'binary' && (COMPARISONS.has(node.operator) || node.operator === '&&' || node.operator === '||'))
  || (node.kind === 'unary' && node.operator === '!');

/** A comparison C evaluates exactly like the model without converting an operand: no double cast is needed. */
const comparesNatively = (
  left: ExpressionNode,
  right: ExpressionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
): boolean => {
  if (isBooleanOperand(left, variables) && isBooleanOperand(right, variables)) return true;
  const leftType = left.kind === 'variable' ? variableType(left, variables) : undefined;
  const rightType = right.kind === 'variable' ? variableType(right, variables) : undefined;
  if (leftType !== undefined && rightType !== undefined) return canonicalType(leftType) === canonicalType(rightType);
  const leftValue = signedLiteral(left);
  const rightValue = signedLiteral(right);
  if (leftType !== undefined && rightValue !== null) return literalFits(rightValue, leftType);
  if (rightType !== undefined && leftValue !== null) return literalFits(leftValue, rightType);
  return leftValue !== null && rightValue !== null && literalFits(leftValue, 'int32') && literalFits(rightValue, 'int32');
};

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
    default: return false;
  }
};

/** A store that cannot overflow or change value: a bool target, an in-range literal or a same-typed variable. */
export const actionStoreIsTrivial = (
  action: ActionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
): boolean => {
  const target = variables[action.target];
  const value = action.value;
  if (target === undefined) return false;
  if (target.type === 'bool') return !expressionNeedsModelArithmetic(value, variables);
  const literal = signedLiteral(value);
  if (literal !== null) {
    if (target.type === 'float' || target.type === 'single') return false;
    return target.type === 'double' ? Number.isFinite(literal) : literalFits(literal, target.type);
  }
  if (value.kind === 'variable') {
    const source = variableType(value, variables);
    return source !== undefined && (source === target.type || (target.type === 'double' && source !== 'int64' && source !== 'uint64'));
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

const doubleOperand = (node: ExpressionNode, rendered: string): string =>
  (node.kind === 'literal' && typeof node.value === 'number' ? doubleLiteralText(node.value) : rendered);

const renderNode = (
  node: ExpressionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
  expectedType?: VariableType,
  resolveVariable?: (
    node: Extract<ExpressionNode, { kind: 'variable' }>,
  ) => string | undefined,
): string => {
  switch (node.kind) {
    case 'variable':
      return resolveVariable?.(node) ?? `instance->data.${node.cName}`;
    case 'literal':
      return renderLiteral(node.value, expectedType);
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
          const value = signedLiteral(side);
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
    case 'call':
      if (guardedDivision) {
        const argument = renderNode(node.argument, variables, variableType(node.argument, variables) ?? expectedType, resolveVariable);
        return `${node.functionName === 'abs' ? 'fabs' : node.functionName}((double)(${doubleOperand(node.argument, argument)}))`;
      }
      return `${node.functionName}(${renderNode(
        node.argument,
        variables,
        variableType(node.argument, variables) ?? expectedType,
        resolveVariable,
      )})`;
  }
};

export const renderCExpression = (
  node: ExpressionNode,
  variables: Readonly<Record<string, SemanticVariable>> = {},
  expectedType?: VariableType,
  resolveVariable?: (
    node: Extract<ExpressionNode, { kind: 'variable' }>,
  ) => string | undefined,
): string => renderNode(node, variables, expectedType, resolveVariable);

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
export const usesCMath = (source: string): boolean => /\b(?:sin|cos|exp|sqrt|fabs|fmod|trunc)\(/.test(source);

/** Store of a model value into `store`: saturates or faults by the policy, and nothing is stored after a fault. */
export const renderCoercedStore = (
  store: string,
  type: VariableType,
  overflowPolicy: SemanticVariable['overflowPolicy'],
  value: string,
): string => {
  const faultOnOverflow = overflowPolicy === 'error' ? 'true' : 'false';
  const bounds = getTypeBounds(type);
  const coerced = bounds !== null
    ? `SM_Coerce_Integer(instance, (double)(${value}), ${realText(bounds.min)}, ${realText(bounds.max)}, ${faultOnOverflow})`
    : `SM_Coerce_Real(instance, (double)(${value}), ${type === 'float' || type === 'single' ? 'true' : 'false'}, ${faultOnOverflow})`;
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

export const renderCAction = (
  action: ActionNode,
  variables: Readonly<Record<string, SemanticVariable>>,
): string => {
  const target = variables[action.target];
  if (target === undefined) {
    throw new Error(`action target '${action.target}' is absent from semantic IR`);
  }
  const trivial = !expressionHasDivision(action.value) && actionStoreIsTrivial(action, variables);
  const literal = trivial ? signedLiteral(action.value) : null;
  const value = literal !== null
    ? renderLiteral(literal, target.type)
    : renderCExpression(action.value, variables, target.type);
  const store = `instance->data.${target.cName}`;
  if (!guardedDivision) {
    return `${store} = (${cType(target.type)})(${value});`;
  }
  // Once an arithmetic fault is latched the step is aborted in the model: no further assignment happens.
  if (trivial) {
    return [
      'if (instance->error_status == SM_ERR_NONE) {',
      `    ${store} = (${cType(target.type)})(${value});`,
      '}',
    ].join('\n');
  }
  return renderCoercedStore(store, target.type, target.overflowPolicy, value);
};

export const renderCType = cType;

export const renderCInitialValue = (
  variable: SemanticVariable,
): string => renderLiteral(variable.initialValue, variable.type);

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

