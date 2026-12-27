/**
 * Validation of graphical functions and truth tables (WP-4). Every message names the function. A function writes only
 * its own output and locals, has no temporal, event or state words, and takes part in no call cycle.
 */
import type { SMFunctionDef, VariableType } from '../../types/sm_types';
import { createLiteralResolver } from './smData';
import {
  EXPRESSION_FUNCTIONS, expressionNodes, parseActions, parseCondition, parseInternalTransitions, temporalOperatorName,
  type ActionNode, type ExpressionNode, type FunctionSignatures,
} from './smExpressions';
import { stateActionSources } from './smStateActions';
import type { AnyStateMachineModel, ModelDiagnostic } from './smModel';
import { calledIn, functionSignatures } from './smFunctions';
import { checkTruthTable, MAX_CONDITIONS } from './smTruthTable';
import { actionExpressions } from './smArrays';

export type ValueType = 'boolean' | 'number' | `enum:${string}`;

export const FUNCTION_DATA_TYPES: ReadonlyArray<VariableType> = [
  'bool', 'int8', 'uint8', 'int16', 'uint16', 'int32', 'uint32', 'int', 'uint', 'single', 'float', 'double',
];

const IDENTIFIER = /^[A-Za-z_]\w*$/;
/** C keywords, the words of the expression language and the C library names the generated code includes. */
const RESERVED = new Set([
  'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extern', 'float',
  'for', 'goto', 'if', 'inline', 'int', 'long', 'register', 'restrict', 'return', 'short', 'signed', 'sizeof', 'static',
  'struct', 'switch', 'typedef', 'union', 'unsigned', 'void', 'volatile', 'while', 'bool', 'true', 'false', 'and', 'or',
  'not', 'in', 'before', 'after', 'every', 'temporalCount', 'elapsed', 'tick', 'msec', 'sec', 'hasChanged',
  'hasChangedFrom', 'hasChangedTo', 'NULL', 'fabs', 'fmod', 'trunc', 'instance',
  ...Object.keys(EXPRESSION_FUNCTIONS),
]);

const error = (message: string, elementId: string): ModelDiagnostic =>
  ({ code: 'FUNCTION_INVALID', message, elementId, severity: 'error' });

export const functionTitle = (item: Pick<SMFunctionDef, 'kind' | 'name'>): string =>
  `${item.kind === 'truthTable' ? 'Truth table' : 'Function'} '${item.name}'`;

const chartTexts = (model: AnyStateMachineModel): { actions: string[]; conditions: string[]; internal: string[] } => ({
  actions: [
    ...model.states.flatMap(stateActionSources),
    ...model.transitions.flatMap((transition) => [transition.action, transition.conditionAction ?? '']),
  ],
  conditions: model.transitions.flatMap((transition) => [transition.condition,
    transition.trigger?.kind === 'change' ? (transition.trigger.expression ?? '').replace(/^\s*when\b/, '') : '']),
  internal: model.states.map((state) => state.internalTransitions ?? ''),
});

export const validateFunctions = (
  model: AnyStateMachineModel,
  inferType: (expression: ExpressionNode, types: ReadonlyMap<string, ValueType>) => ValueType | null,
): ModelDiagnostic[] => {
  const functions = model.functions ?? [];
  if (functions.length === 0) return [];
  const diagnostics: ModelDiagnostic[] = [];
  const signatures: FunctionSignatures = functionSignatures(functions);
  const chartSymbols = new Set<string>();
  const chartTypes = new Map<string, ValueType>();
  for (const variable of model.variables) {
    for (const key of [variable.id, variable.name]) {
      chartSymbols.add(key);
      chartTypes.set(key, variable.enumType !== undefined ? `enum:${variable.enumType}`
        : variable.type === 'bool' ? 'boolean' : 'number');
    }
  }
  const resolveLiteral = createLiteralResolver(model.enumTypes);
  const typeOf = (type: VariableType): ValueType => (type === 'bool' ? 'boolean' : 'number');
  const usable = (name: string): boolean => IDENTIFIER.test(name) && !RESERVED.has(name) && !/^sm_/i.test(name);
  const names = new Set<string>();
  const calls = new Map<string, Set<string>>();

  for (const item of functions) {
    const title = functionTitle(item);
    const fail = (message: string): void => { diagnostics.push(error(`${title}: ${message}`, item.id)); };
    const name = String(item.name);
    if (!usable(name)) fail(`'${name}' cannot be the name of a function (a C keyword, a built-in word or not a name).`);
    if (names.has(name)) fail(`two functions are named '${name}'.`);
    names.add(name);
    if (chartSymbols.has(name)) fail(`'${name}' is already the name of a variable.`);
    if ((model.enumTypes ?? []).some((type) => type.name === name)) fail(`'${name}' is already the name of an enumeration.`);
    if (item.kind !== 'graphical' && item.kind !== 'truthTable') {
      fail('unknown kind of function.');
      continue;
    }

    const symbols = new Set(chartSymbols);
    const types = new Map(chartTypes);
    const own = new Set<string>();
    const writable = new Set<string>();
    const data = [
      ...item.inputs.map((entry) => ({ ...entry, role: 'input' })), { ...item.output, role: 'output' },
      ...(item.locals ?? []).map((entry) => ({ ...entry, role: 'local variable' })),
    ];
    for (const entry of data) {
      if (!usable(entry.name)) fail(`'${entry.name}' cannot be the name of an ${entry.role}.`);
      if (own.has(entry.name)) fail(`'${entry.name}' is declared twice.`);
      if (chartSymbols.has(entry.name)) fail(`the ${entry.role} '${entry.name}' hides the chart variable of that name.`);
      if (signatures.has(entry.name)) fail(`the ${entry.role} '${entry.name}' has the name of a function.`);
      if (!FUNCTION_DATA_TYPES.includes(entry.type) || (entry as { enumType?: string }).enumType !== undefined) {
        fail(`the ${entry.role} '${entry.name}': the type '${(entry as { enumType?: string }).enumType ?? entry.type}' is not supported in a function (boolean, integers up to 32 bit, single, double).`);
      }
      own.add(entry.name);
      symbols.add(entry.name);
      types.set(entry.name, typeOf(entry.type));
      if (entry.role !== 'input') writable.add(entry.name);
    }

    const called = new Set<string>();
    calls.set(name, called);
    const inspect = (expression: ExpressionNode, place: string): void => {
      calledIn(expression).forEach((callee) => called.add(callee));
      for (const node of expressionNodes(expression)) {
        if (node.kind === 'temporal') fail(`${place} uses ${temporalOperatorName(node)}(...): a function has no time.`);
        if (node.kind === 'stateActive') fail(`${place} uses in(${node.path}): a function has no states.`);
        if (node.kind === 'changed') fail(`${place} uses hasChanged(...), which only a chart can use.`);
      }
    };
    const checkCondition = (source: string, place: string): void => {
      try {
        const expression = parseCondition(source, symbols, undefined, resolveLiteral, signatures);
        inspect(expression, place);
        if (expressionNodes(expression).every((node) => !['temporal', 'stateActive', 'changed'].includes(node.kind))
          && inferType(expression, types) !== 'boolean') fail(`${place} must be a boolean expression.`);
      } catch (problem) {
        fail(`${place} is invalid: ${String(problem)}`);
      }
    };
    const checkActions = (source: string, place: string): void => {
      let actions: ActionNode[];
      try {
        actions = parseActions(source, symbols, undefined, resolveLiteral, signatures);
      } catch (problem) {
        fail(`${place} is invalid: ${String(problem)}`);
        return;
      }
      for (const action of actions) {
        if (action.kind === 'send') {
          fail(`${place} sends an event: a function cannot send.`);
          continue;
        }
        actionExpressions(action).forEach((value) => inspect(value, place));
        if (!writable.has(action.target)) {
          fail(`${place} writes '${action.target}': a function writes only its output and local variables.`);
        } else if (inferType(action.value, types) !== types.get(action.target)) {
          fail(`${place} assigns an incompatible expression type to '${action.target}'.`);
        }
      }
    };

    if (item.kind === 'truthTable') {
      const count = item.conditions.length;
      if (count < 1 || count > MAX_CONDITIONS) {
        fail(`a truth table has 1 to ${MAX_CONDITIONS} conditions (it has ${count}).`);
        continue;
      }
      item.conditions.forEach((condition, index) => {
        if (condition.expression.trim() === '') fail(`condition ${index + 1} is empty.`);
        else checkCondition(condition.expression, `condition ${index + 1}`);
      });
      let columns = true;
      item.decisions.forEach((decision, index) => {
        if (decision.entries.length !== count || decision.entries.some((entry) => !['T', 'F', '-'].includes(entry))) {
          fail(`decision D${index + 1} needs one of T, F or - for each of the ${count} conditions.`);
          columns = false;
        }
        checkActions(decision.action, `the action of decision D${index + 1}`);
      });
      if (!columns) continue;
      const { missing, unreachable } = checkTruthTable(item);
      if (missing.length > 0) {
        fail(`the table is not complete: no decision matches ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ', ...' : ''}.`);
      }
      for (const index of unreachable) fail(`decision D${index} can never run: the decisions before it match all it matches.`);
      continue;
    }

    const junctions = new Set(item.junctions.map((junction) => junction.id));
    if (junctions.size !== item.junctions.length) fail('two junctions have the same ID.');
    if (item.junctions.some((junction) => junction.type !== 'junction')) fail('only connective junctions can be used.');
    if (item.junctions.filter((junction) => junction.autostart === true).length !== 1) {
      fail('it needs exactly one default (start) junction.');
    }
    const ids = new Set<string>();
    for (const transition of item.transitions) {
      if (ids.has(transition.id)) fail(`two transitions have the ID '${transition.id}'.`);
      ids.add(transition.id);
      const place = `transition '${transition.id}'`;
      if (!junctions.has(transition.sourceId) || !junctions.has(transition.targetId)) {
        fail(`${place} must lead from a junction to a junction of the function.`);
      }
      if (transition.action.trim() !== '') fail(`${place} has a transition action: use the condition action.`);
      if (transition.type !== 'condition' || transition.afterTicks !== null || transition.trigger !== undefined
        || transition.isInternal === true) {
        fail(`${place} has a timer or trigger, which a function does not have.`);
      }
      checkCondition(transition.condition, `the condition of ${place}`);
      checkActions(transition.conditionAction ?? '', `the condition action of ${place}`);
    }
  }

  // Calls of the chart itself: argument counts, unknown names and the types of the arguments.
  const chart = chartTexts(model);
  const seen = new Set<string>();
  const report = (problem: unknown): void => {
    const message = String(problem);
    // Other faults of these texts are reported by the chart checks.
    if (!/function \w+\(\.\.\.\) takes/.test(message) || seen.has(message)) return;
    seen.add(message);
    diagnostics.push(error(message, functions[0].id));
  };
  for (const source of chart.actions) {
    try { parseActions(source, chartSymbols, (path) => path, resolveLiteral, signatures); } catch (problem) { report(problem); }
  }
  for (const source of chart.conditions) {
    try { parseCondition(source, chartSymbols, (path) => path, resolveLiteral, signatures); } catch (problem) { report(problem); }
  }
  for (const source of chart.internal) {
    try { parseInternalTransitions(source, chartSymbols, (path) => path, resolveLiteral, signatures); } catch (problem) { report(problem); }
  }

  // No recursion (MISRA C:2012 17.2): the first cycle is refused with its path.
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (name: string): string[] | null => {
    if (path.includes(name)) return [...path.slice(path.indexOf(name)), name];
    if (done.has(name)) return null;
    path.push(name);
    for (const callee of calls.get(name) ?? []) {
      const cycle = visit(callee);
      if (cycle !== null) return cycle;
    }
    path.pop();
    done.add(name);
    return null;
  };
  for (const item of functions) {
    const cycle = visit(item.name);
    if (cycle !== null) {
      diagnostics.push(error(`Recursive function call is not supported: ${cycle.join(' -> ')}.`, item.id));
      break;
    }
  }
  return diagnostics;
};
