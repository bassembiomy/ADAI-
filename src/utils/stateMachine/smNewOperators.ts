import { expressionNodes } from './smExpressions';
import { usesDataFeatures } from './smData';
import { usesFlowEvaluation } from './smFlow';
import { calledFunctions } from './smFunctions';
import type { SemanticModel } from './smSemanticModel';
import { actionExpressions, usesArrays } from './smArrays';
import { allStateActions } from './smStateActions';
import { usesFixedPoint } from './smFixedPoint';

/**
 * The chart uses an operator or function added after the first release. Only such charts get the newer code and test
 * generation; the output of every other chart is unchanged.
 */
export const usesNewOperators = (ir: SemanticModel): boolean => {
  const actions = [
    ...Object.values(ir.states).flatMap(allStateActions),
    ...Object.values(ir.transitions).flatMap((transition) => transition.actions),
    ...Object.values(ir.transitions).flatMap((transition) => transition.conditionActions ?? []),
  ];
  const expressions = [
    ...actions.flatMap(actionExpressions),
    ...Object.values(ir.transitions).map((transition) => transition.guard),
    ...(ir.changeTriggers ?? []).map((change) => change.expression),
    ...ir.ioMappings.flatMap((mapping) => (mapping.conversionExpression === null ? [] : [mapping.conversionExpression])),
  ];
  return usesFixedPoint(ir) || actions.some((action) => action.kind === 'send')
    || Object.values(ir.states).some((state) => state.eventActions !== undefined)
    || usesArrays(ir) || calledFunctions(ir).length > 0 || usesFlowEvaluation(ir) || usesDataFeatures(ir) || Object.values(ir.transitions).some((transition) => transition.temporalComparison === 'lt'
      || transition.temporalComparison === 'every')
    || expressions.flatMap((expression) => expressionNodes(expression)).some((node) => node.kind === 'temporal'
      || node.kind === 'stateActive' || node.kind === 'changed'
      || (node.kind === 'call' && !['sin', 'cos', 'exp', 'sqrt', 'abs'].includes(node.functionName)));
};
