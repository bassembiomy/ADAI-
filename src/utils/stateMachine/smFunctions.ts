import { allStateActions } from './smStateActions';
/**
 * Graphical functions and truth tables (plan 2026-12-25, WP-4): what the parser, the validator, the interpreter, the C
 * generator and the test generation share. A call has no side effect: a function reads chart data and writes only its
 * own output and locals.
 */
import type { SMFunctionDef } from '../../types/sm_types';
import { expressionNodes, type ExpressionNode, type FunctionSignatures } from './smExpressions';
import { flowLoops, segmentsOfJunction } from './smFlow';
import type { SemanticFunction, SemanticModel } from './smSemanticModel';
import { actionExpressions } from './smArrays';
import { fractionOf } from './smFixedPoint';

export const functionSignatures = (functions: readonly SMFunctionDef[] | undefined): FunctionSignatures =>
  new Map((functions ?? []).map((item) => {
    const inputFractions = (item.inputs ?? []).map((input) => fractionOf(input));
    return [String(item.name), {
      inputs: (item.inputs ?? []).map((input) => input.type), output: item.output?.type,
      ...(inputFractions.some((fraction) => fraction > 0) ? { inputFractions } : {}),
      ...(fractionOf(item.output) > 0 ? { fraction: item.output.fractionLength } : {}),
    }];
  }));

/** The model a function body runs on: its own data and flow chart in front of the chart's data. */
export const functionModel = (ir: SemanticModel, name: string): SemanticModel => {
  const item = ir.functions![name];
  let found = models.get(item);
  if (found === undefined) {
    found = {
      ...ir, states: {}, layers: {}, variables: { ...ir.variables, ...item.variables }, junctions: item.junctions,
      transitions: item.transitions, transitionsBySource: item.transitionsBySource,
    };
    models.set(item, found);
  }
  return found;
};

const models = new WeakMap<SemanticFunction, SemanticModel>();

/** Every expression a function evaluates. */
export const functionExpressions = (item: SemanticFunction): ExpressionNode[] => [
  ...item.conditions.map((condition) => condition.value),
  ...item.decisions.flatMap((decision) => decision.actions.flatMap(actionExpressions)),
  ...Object.values(item.transitions).flatMap((transition) =>
    [transition.guard, ...(transition.conditionActions ?? []).flatMap(actionExpressions)]),
];

/** The names of the functions an expression calls. */
export const calledIn = (expression: ExpressionNode): string[] =>
  expressionNodes(expression).flatMap((node) => (node.kind === 'userCall' ? [node.name] : []));

const chartExpressionsOf = (ir: SemanticModel): ExpressionNode[] => [
  ...Object.values(ir.states).flatMap(allStateActions).flatMap(actionExpressions),
  ...Object.values(ir.transitions).flatMap((transition) =>
    [transition.guard, ...[...transition.actions, ...(transition.conditionActions ?? [])].flatMap(actionExpressions)]),
  ...(ir.changeTriggers ?? []).map((change) => change.expression),
];

/** The functions the chart calls, directly or through another one: callees first. */
export const calledFunctions = (ir: SemanticModel): SemanticFunction[] => {
  let found = called.get(ir);
  if (found !== undefined) return found;
  const order: SemanticFunction[] = [];
  const seen = new Set<string>();
  const visit = (name: string): void => {
    const item = ir.functions?.[name];
    if (item === undefined || seen.has(name)) return;
    seen.add(name);
    functionExpressions(item).flatMap(calledIn).forEach(visit);
    order.push(item);
  };
  if (ir.functions !== undefined) chartExpressionsOf(ir).flatMap(calledIn).forEach(visit);
  found = order;
  called.set(ir, found);
  return found;
};

const called = new WeakMap<SemanticModel, SemanticFunction[]>();

/** A called graphical function has a junction loop, so it can run into the segment limit. */
export const functionsCanLoop = (ir: SemanticModel): boolean => calledFunctions(ir).some((item) => item.start !== null
  && flowLoops(functionModel(ir, item.name), segmentsOfJunction(functionModel(ir, item.name), item.start, true), true).checked.size > 0);
