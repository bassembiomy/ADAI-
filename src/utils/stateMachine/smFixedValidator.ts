/** Refusals of fixed point (smFixedPoint): declarations of the model, then every expression of the semantic model. */
import type { AnyStateMachineModel, ModelDiagnostic } from './smModel';
import type { SemanticModel, SemanticTransition, SemanticVariable } from './smSemanticModel';
import {
  checkFixedAction, checkFixedExpression, checkFixedStore, isValidFraction, canHaveFraction, fractionOf,
  MAX_FRACTION_LENGTH, settledComparisons, usesFixedPoint,
} from './smFixedPoint';
import { allStateActions } from './smStateActions';
import { functionModel } from './smFunctions';
import type { ActionNode, ExpressionNode } from './smExpressions';

const error = (code: string, message: string, elementId?: string): ModelDiagnostic =>
  ({ code, message, elementId, severity: 'error' });

/** The message for a `fractionLength` a declaration cannot have, or null. */
export const fractionProblem = (data: { type: string; enumType?: string; fractionLength?: unknown }): string | null => {
  const value = data.fractionLength;
  if (value === undefined || value === 0) return null;
  if (!isValidFraction(value)) return `the fraction length ${String(value)} must be a whole number from 0 to ${MAX_FRACTION_LENGTH}.`;
  return canHaveFraction(data.type, data.enumType) ? null
    : `${data.enumType !== undefined ? 'an enumeration' : `the type ${data.type}`} cannot have a fraction length (only integers of 8, 16 or 32 bit).`;
};

export const validateFixedDeclarations = (model: AnyStateMachineModel): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  for (const variable of model.variables) {
    const problem = fractionProblem(variable);
    if (problem !== null) {
      diagnostics.push(error('FIXED_FRACTION_INVALID', `Variable '${variable.name}': ${problem}`, variable.id));
    }
  }
  for (const item of model.functions ?? []) {
    for (const entry of [...(item.inputs ?? []), ...(item.output ? [item.output] : []), ...(item.locals ?? [])]) {
      const problem = fractionProblem(entry);
      if (problem !== null) {
        diagnostics.push(error('FIXED_FRACTION_INVALID', `Function '${item.name}', '${entry.name}': ${problem}`, item.id));
      }
    }
  }
  return diagnostics;
};

/** Every store and every expression: intermediates that may not fit int64, `%` and int64 data with fixed point. */
export const validateFixedExpressions = (ir: SemanticModel): ModelDiagnostic[] => {
  if (!usesFixedPoint(ir)) return [];
  const diagnostics: ModelDiagnostic[] = [];
  const found = new Set<string>();
  const run = (elementId: string, place: string, check: () => void): void => {
    try {
      check();
    } catch (problem) {
      const message = `${place}: ${(problem as Error).message}.`;
      if (!found.has(message)) diagnostics.push(error('FIXED_EXPRESSION_UNSUPPORTED', message, elementId));
      found.add(message);
    }
  };
  type Variables = Readonly<Record<string, SemanticVariable>>;
  const actions = (list: readonly ActionNode[], variables: Variables, elementId: string, place: string): void =>
    list.forEach((action) => run(elementId, place, () => checkFixedAction(action, variables)));
  const guard = (node: ExpressionNode, variables: Variables, elementId: string, place: string): void =>
    run(elementId, place, () => {
      checkFixedExpression(node, variables);
      for (const text of settledComparisons(node, variables)) {
        const message = `${place}: ${text}.`;
        if (!found.has(message)) {
          diagnostics.push({ code: 'FIXED_COMPARISON_SETTLED', message, elementId, severity: 'warning' });
        }
        found.add(message);
      }
    });
  const transition = (item: SemanticTransition, variables: Variables, elementId: string, place: string): void => {
    guard(item.guard, variables, elementId, place);
    actions([...(item.conditionActions ?? []), ...item.actions], variables, elementId, place);
  };

  for (const state of Object.values(ir.states)) {
    actions(allStateActions(state), ir.variables, state.id, `State '${state.name}'`);
  }
  for (const item of Object.values(ir.transitions)) transition(item, ir.variables, item.id, `Transition '${item.id}'`);
  for (const change of ir.changeTriggers ?? []) guard(change.expression, ir.variables, change.transitionId, `Transition '${change.transitionId}'`);
  for (const item of Object.values(ir.functions ?? {})) {
    const variables = functionModel(ir, item.name).variables;
    const place = `Function '${item.name}'`;
    Object.values(item.transitions).forEach((segment) => transition(segment, variables, item.name, place));
    item.conditions.forEach((condition) => run(item.name, place,
      () => checkFixedStore(condition.value, variables[condition.target], variables)));
    item.decisions.forEach((decision) => actions(decision.actions, variables, item.name, place));
  }
  return diagnostics;
};
