/** The semantic form of the chart functions; the model is validated before (smFunctionValidator). */
import type { SMFunctionData, SMFunctionDef } from '../../types/sm_types';
import { cDataMemberName } from './smCIdentifierPolicy';
import {
  markIntegerDivision, parseActions, parseCondition, isAssign, type AssignNode, type FunctionSignatures, type SymbolReference,
} from './smExpressions';
import type { LiteralResolver } from './smData';
import { getTypeBounds } from './smTypedValue';
import type { SemanticFunction, SemanticTransition, SemanticVariable } from './smSemanticModel';
import { decisionTerms } from './smTruthTable';
import { actionExpressions, annotateElements } from './smArrays';
import { fractionField, fractionOf, roundToFraction } from './smFixedPoint';

const initialValueOf = (type: SMFunctionData['type'], text: string): number | boolean => {
  if (type === 'bool') return text.trim().toLowerCase() === 'true' || text.trim() === '1';
  const parsed = Number(text.trim().replace(/[uUlLfF]+$/, ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

export const buildFunction = (
  definition: SMFunctionDef,
  chartSymbols: ReadonlyMap<string, SymbolReference>,
  chartVariables: Readonly<Record<string, SemanticVariable>>,
  resolveLiteral: LiteralResolver,
  signatures: FunctionSignatures,
): SemanticFunction => {
  const symbols = new Map<string, SymbolReference>(chartSymbols);
  const variables: Record<string, SemanticVariable> = {};
  const declare = (data: SMFunctionData, initial: number | boolean): string => {
    const { name, type } = data;
    const initialValue = typeof initial === 'number' ? roundToFraction(initial, fractionOf(data)) : initial;
    const id = `$${definition.name}.${name}`;
    const cName = `sm_l_${cDataMemberName(name)}`;
    variables[id] = { id, name, cName, type, overflowPolicy: 'saturate', initialValue, local: true, ...fractionField(data) };
    symbols.set(name, { id, cName });
    return id;
  };
  const zero = (type: SMFunctionData['type']): number | boolean => (type === 'bool' ? false : 0);
  const inputs = definition.inputs.map((input) => declare(input, zero(input.type)));
  const output = declare(definition.output, zero(definition.output.type));
  const locals = (definition.locals ?? []).map((local) => declare(local, initialValueOf(local.type, local.initialValue)));
  const isInteger = (id: string): boolean => {
    const variable = variables[id] ?? chartVariables[id];
    return variable !== undefined && getTypeBounds(variable.type) !== null && fractionOf(variable) === 0;
  };
  const condition = (source: string) => {
    const node = parseCondition(source, symbols, undefined, resolveLiteral, signatures);
    markIntegerDivision(node, isInteger);
    annotateElements(node, chartVariables);
    return node;
  };
  const actions = (source: string): AssignNode[] => {
    // A function cannot send (smFunctionValidator).
    const list = parseActions(source, symbols, undefined, resolveLiteral, signatures).filter(isAssign);
    list.forEach((action) => actionExpressions(action).forEach((value) => {
      markIntegerDivision(value, isInteger);
      annotateElements(value, chartVariables);
    }));
    return list;
  };
  const result: SemanticFunction = {
    name: definition.name, kind: definition.kind, inputs, output, locals, variables,
    start: null, junctions: {}, transitions: {}, transitionsBySource: {}, conditions: [], decisions: [],
  };
  if (definition.kind === 'truthTable') {
    const tests = decisionTerms(definition);
    const used = new Set(tests.flatMap((terms) => terms.map((term) => term.condition)));
    const flags = new Map<number, string>();
    definition.conditions.forEach((item, index) => {
      if (!used.has(index)) return;
      const id = `$${definition.name}.$c${index + 1}`;
      variables[id] = { id, name: id, cName: `sm_c${index + 1}`, type: 'bool', initialValue: false, local: true };
      flags.set(index, id);
      result.conditions.push({ kind: 'assign', target: id, value: condition(item.expression) });
    });
    result.decisions = definition.decisions.map((decision, index) => ({
      terms: tests[index].map((term) => ({ variable: flags.get(term.condition)!, value: term.value })),
      actions: actions(decision.action),
    }));
    return result;
  }
  const junctionIds = definition.junctions.map((junction) => junction.id).sort();
  junctionIds.forEach((id) => { result.transitionsBySource[id] = []; });
  result.start = definition.junctions.find((junction) => junction.autostart === true)!.id;
  for (const transition of [...definition.transitions].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))) {
    const conditionActions = actions(transition.conditionAction ?? '');
    const semantic: SemanticTransition = {
      id: transition.id, guardSource: transition.condition, actionSource: '',
      sourceStateId: transition.sourceId, destinationStateId: transition.targetId,
      kind: 'outer', transitionKind: 'external', lcaStateId: null, priority: transition.order,
      triggerMode: 'condition', afterTicks: null, temporalThresholdMs: null,
      sourceKind: 'junction', destinationKind: 'junction',
      guard: condition(transition.condition), actions: [],
      ...(conditionActions.length === 0 ? {} : { conditionActions, conditionActionSource: transition.conditionAction }),
      exitStateIds: [], entryStateIds: [], routes: [],
    };
    result.transitions[transition.id] = semantic;
    result.transitionsBySource[transition.sourceId].push(transition.id);
  }
  for (const id of junctionIds) {
    result.junctions[id] = { id, layerId: '', kind: 'junction', outgoingTransitionIds: [...result.transitionsBySource[id]] };
  }
  return result;
};
