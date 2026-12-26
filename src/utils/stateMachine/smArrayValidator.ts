/**
 * Validation of arrays (WP-5): sizes and initial values, and every use of a name in the chart and its functions. A
 * whole array is only copied or set (`a = b;`, `a = 0;`); everything else reads or writes one element.
 */
import { createLiteralResolver } from './smData';
import { elementSuffix, isValidSize, MAX_ARRAY_ELEMENTS, constantIndex, parseArrayInitial } from './smArrays';
import {
  expressionChildren, parseActions, parseCondition, parseInternalTransitions, type ActionNode, type ExpressionNode,
} from './smExpressions';
import { stateActionSources } from './smStateActions';
import { functionSignatures } from './smFunctions';
import type { AnyStateMachineModel, ModelDiagnostic } from './smModel';
import { getTypeBounds } from './smTypedValue';
import { fractionOf, roundToFraction } from './smFixedPoint';
import { unwrapChangeExpression } from './smEventTriggers';

const FLOAT32_MAX = 3.4028234663852886e38;

const error = (message: string, elementId: string): ModelDiagnostic =>
  ({ code: 'ARRAY_INVALID', message, elementId, severity: 'error' });

const declarationProblems = (model: AnyStateMachineModel): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  for (const variable of model.variables) {
    if (variable.size === undefined) continue;
    const fail = (message: string): void => { diagnostics.push(error(`Variable '${variable.name}': ${message}`, variable.id)); };
    if (!isValidSize(variable.size)) {
      fail(`the size must be [n] or [rows, columns] with whole numbers from 1 and at most ${MAX_ARRAY_ELEMENTS} elements.`);
      continue;
    }
    if (variable.enumType !== undefined) {
      fail('an array of an enumeration is not supported.');
      continue;
    }
    const values = parseArrayInitial(variable.initialValue, variable.size, variable.type);
    if (values === null) {
      fail(`the initial value '${variable.initialValue}' is not one value or a list of ${variable.size.join(' x ')} values ([1 2 3] or [1 2; 3 4]).`);
      continue;
    }
    const bounds = getTypeBounds(variable.type);
    const single = variable.type === 'float' || variable.type === 'single';
    const fraction = fractionOf(variable);
    values.forEach((written, at) => {
      const value = fraction > 0 ? roundToFraction(written, fraction) * 2 ** fraction : written;
      const place = `initial value of ${variable.name}${elementSuffix(variable.size!, at)}`;
      if (variable.type === 'bool') return;
      if (bounds !== null ? !Number.isInteger(value) || value < bounds.min || value > bounds.max
        : single && Math.abs(value) > FLOAT32_MAX) {
        fail(`the ${place} (${written}) is not a ${variable.type} value.`);
        return;
      }
      const stored = single ? Math.fround(value) : value / 2 ** fraction;
      if ((variable.minimum !== undefined && !(stored >= variable.minimum))
        || (variable.maximum !== undefined && !(stored <= variable.maximum))) {
        fail(`the ${place} (${written}) is outside the range.`);
      }
    });
  }
  for (const item of model.functions ?? []) {
    const data = [...(item.inputs ?? []), ...(item.output ? [item.output] : []), ...(item.locals ?? [])];
    for (const entry of data) {
      if ((entry as { size?: unknown }).size === undefined) continue;
      diagnostics.push(error(
        `Function '${item.name}': '${entry.name}' is an array; inputs, output and local variables of a function cannot be arrays.`,
        item.id));
    }
  }
  return diagnostics;
};

export const validateArrays = (model: AnyStateMachineModel): ModelDiagnostic[] => {
  const diagnostics = declarationProblems(model);
  const symbols = new Set<string>();
  const names = new Map<string, string>();
  const sizes = new Map<string, readonly number[]>();
  for (const variable of model.variables) {
    for (const key of [variable.id, variable.name]) {
      symbols.add(key);
      names.set(key, variable.name);
      if (variable.size !== undefined && isValidSize(variable.size)) sizes.set(key, variable.size);
    }
  }
  const resolveLiteral = createLiteralResolver(model.enumTypes);
  const signatures = functionSignatures(model.functions);

  const checkSource = (
    place: string, elementId: string, local: ReadonlySet<string>,
  ) => {
    const fail = (message: string): void => { diagnostics.push(error(`${place}: ${message}`, elementId)); };
    const title = (name: string): string => names.get(name) ?? name;
    const arrayOf = (name: string): readonly number[] | undefined => (local.has(name) ? undefined : sizes.get(name));
    const checkElement = (name: string, indices: readonly ExpressionNode[]): void => {
      const dimensions = arrayOf(name);
      if (dimensions === undefined) {
        fail(`'${title(name)}' is not an array and has no elements.`);
        return;
      }
      if (indices.length !== dimensions.length) {
        fail(`'${title(name)}' takes ${dimensions.length === 1 ? 'one index' : 'two indices'}, ${indices.length} given.`);
        return;
      }
      indices.forEach((index, at) => {
        const constant = constantIndex(index);
        if (constant !== null && (constant < 0 || constant >= dimensions[at])) {
          fail(`index ${constant} of '${title(name)}' is outside 0 .. ${dimensions[at] - 1}.`);
        }
      });
    };
    const expression = (node: ExpressionNode): void => {
      if (node.kind === 'variable' && arrayOf(node.name) !== undefined) {
        fail(`'${title(node.name)}' is an array: read one element, or copy the whole array with an assignment.`);
      } else if (node.kind === 'changed' && arrayOf(node.name) !== undefined) {
        fail(`hasChanged of the array '${title(node.name)}' is not supported.`);
      } else if (node.kind === 'element') {
        checkElement(node.name, node.indices);
      }
      expressionChildren(node).forEach(expression);
    };
    const action = (item: ActionNode): void => {
      if (item.kind === 'send') return;
      const dimensions = arrayOf(item.target);
      if (item.indices !== undefined) {
        checkElement(item.target, item.indices);
        item.indices.forEach(expression);
        expression(item.value);
        return;
      }
      if (dimensions !== undefined && item.value.kind === 'variable') {
        const source = arrayOf(item.value.name);
        if (source !== undefined) {
          if (source.join() !== dimensions.join()) {
            fail(`'${title(item.value.name)}' (${source.join(' x ')}) and '${title(item.target)}' (${dimensions.join(' x ')}) differ in size.`);
          }
          return;
        }
      }
      expression(item.value);
    };
    return { expression, action, fail };
  };

  const attempt = (parse: () => void): void => {
    // Texts that do not parse are reported by the chart checks.
    try { parse(); } catch { /* reported elsewhere */ }
  };
  const none = new Set<string>();
  for (const state of model.states) {
    const check = checkSource(`State '${state.name}'`, state.id, none);
    for (const source of stateActionSources(state)) {
      attempt(() => parseActions(source, symbols, (path) => path, resolveLiteral, signatures).forEach(check.action));
    }
    attempt(() => parseInternalTransitions(state.internalTransitions ?? '', symbols, (path) => path, resolveLiteral, signatures)
      .forEach((item) => {
        check.expression(item.guard);
        item.actions.forEach(check.action);
      }));
  }
  for (const transition of model.transitions) {
    const check = checkSource(`Transition '${transition.id}'`, transition.id, none);
    for (const source of [transition.action, transition.conditionAction ?? '']) {
      attempt(() => parseActions(source, symbols, (path) => path, resolveLiteral, signatures).forEach(check.action));
    }
    const change = transition.trigger?.kind === 'change' ? unwrapChangeExpression(transition.trigger.expression ?? '') : null;
    for (const source of [transition.condition, change ?? '']) {
      attempt(() => check.expression(parseCondition(source, symbols, (path) => path, resolveLiteral, signatures)));
    }
  }
  for (const item of model.functions ?? []) {
    const own = [...(item.inputs ?? []), ...(item.output ? [item.output] : []), ...(item.locals ?? [])].map((entry) => entry.name);
    const local = new Set(own);
    const all = new Set([...symbols, ...own]);
    const check = checkSource(`Function '${item.name}'`, item.id, local);
    const condition = (source: string): void => attempt(() =>
      check.expression(parseCondition(source, all, undefined, resolveLiteral, signatures)));
    const actions = (source: string): void => attempt(() =>
      parseActions(source, all, undefined, resolveLiteral, signatures).forEach(check.action));
    if (item.kind === 'truthTable') {
      item.conditions.forEach((entry) => condition(entry.expression));
      item.decisions.forEach((decision) => actions(decision.action));
    } else {
      item.transitions.forEach((transition) => {
        condition(transition.condition);
        actions(transition.conditionAction ?? '');
      });
    }
  }
  return diagnostics;
};
