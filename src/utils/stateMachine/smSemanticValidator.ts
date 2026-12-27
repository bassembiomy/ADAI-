import { getTypeBounds } from './smTypedValue';
import { fractionOf, roundToFraction } from './smFixedPoint';
import { cDataMemberName } from './smCIdentifierPolicy';
import { isTrivialGuard } from './smPseudostateRules';
import {
  eventEnumName,
  parseTimeTrigger,
  resolveEventName,
  unwrapChangeExpression,
} from './smEventTriggers';
import { panelTimerMs } from './smTiming';
import { createLiteralResolver, isReadOnlyData } from './smData';
import { validateDataScope } from './smDataValidator';
import { functionSignatures } from './smFunctions';
import { validateFunctions } from './smFunctionValidator';
import { resolveCallTriggerOperation } from './smCallTriggerOperations';
import type {
  JunctionData,
  StateData,
  TransitionData,
} from '../../types/sm_types';
import {
  type ActionNode,
  type ExpressionNode,
  parseActions,
  isAssign,
  parseCondition,
  parseInternalTransitions,
  createStateResolver,
  expressionChildren,
  expressionNodes,
  temporalLimitMs,
  temporalOperatorName,
  type StateResolver,
  toCIdentifier,
} from './smExpressions';
import { actionExpressions } from './smArrays';
import { validateArrays } from './smArrayValidator';
import { requiredFeaturesOf } from './smFeatures';
import type {
  AnyStateMachineModel,
  ModelDiagnostic,
  StateMachineLayerV4,
} from './smModel';

type StateMachineModelV4 = AnyStateMachineModel;
import type { SemanticVariable } from './smSemanticModel';
import { DEFAULT_XB_EMBEDDED_LIMITS } from './xbEmbeddedProfile';
import type { XBTargetCapabilities } from './xbModel';
import { adaptXBModel } from './xbModelAdapter';
import { validateXBModel } from './xbSemanticValidator';

const diagnostic = (
  code: string,
  message: string,
  elementId?: string,
): ModelDiagnostic => ({
  code,
  message,
  elementId,
  severity: 'error',
});

export const STATE_MACHINE_XB_TARGET_CAPABILITIES:
Readonly<XBTargetCapabilities> = Object.freeze({
  supportsFloat16: false,
  supportsFloat32: true,
  supportsFloat64: false,
  supportsMathLibrary: true,
  maxVectorLength: 16,
  maxMatrixDimension: 8,
  embeddedLimits: DEFAULT_XB_EMBEDDED_LIMITS,
});

const prefixXBDiagnostic = (
  stateId: string,
  item: ModelDiagnostic,
): ModelDiagnostic => ({
  ...item,
  message: `State '${stateId}': ${item.message}`,
  elementId: item.elementId ?? stateId,
});

const validateXBridges = (
  model: StateMachineModelV4,
): ModelDiagnostic[] => {
  const variables: Record<string, SemanticVariable> = Object.fromEntries(
    model.variables.map((variable) => [
      variable.id,
      {
        id: variable.id,
        name: variable.name,
        cName: cDataMemberName(variable.name),
        type: variable.type,
        initialValue: variable.currentValue,
      },
    ]),
  );
  const diagnostics: ModelDiagnostic[] = [];

  for (const state of model.states) {
    if (state.isXBridges !== true) continue;
    const adapted = adaptXBModel(state.xBridgesModel);
    diagnostics.push(
      ...adapted.diagnostics.map((item) =>
        prefixXBDiagnostic(state.id, item)),
    );
    if (adapted.model === null) continue;
    diagnostics.push(
      ...validateXBModel(
        adapted.model,
        variables,
        STATE_MACHINE_XB_TARGET_CAPABILITIES,
      ).map((item) => prefixXBDiagnostic(state.id, item)),
    );
  }

  return diagnostics;
};

type SemanticValueType = 'boolean' | 'number' | `enum:${string}`;

const valueTypeOf = (variable: { type: string; enumType?: string }): SemanticValueType =>
  (variable.enumType !== undefined ? `enum:${variable.enumType}` : variable.type === 'bool' ? 'boolean' : 'number');

/** What a type refusal adds when an enumeration is involved. */
const enumHint = (expressions: readonly ExpressionNode[], symbolTypes: ReadonlyMap<string, SemanticValueType>): string => {
  const names = new Set(expressions.flatMap((expression) => expressionNodes(expression)).flatMap((node) => {
    if (node.kind === 'literal') return node.enumType === undefined ? [] : [node.enumType];
    if (node.kind !== 'variable' && node.kind !== 'changed') return [];
    const type = symbolTypes.get(node.name);
    return type?.startsWith('enum:') === true ? [type.slice(5)] : [];
  }));
  return names.size === 0 ? ''
    : ` An enumeration (${[...names].join(', ')}) is only assigned, and compared with == or != to a value of the same type.`;
};

const inferExpressionType = (
  expression: ExpressionNode,
  symbolTypes: ReadonlyMap<string, SemanticValueType>,
): SemanticValueType | null => {
  if (expression.kind === 'literal') {
    if (expression.enumType !== undefined) return `enum:${expression.enumType}`;
    return typeof expression.value === 'boolean' ? 'boolean' : 'number';
  }
  if (expression.kind === 'variable') {
    return symbolTypes.get(expression.name) ?? null;
  }
  if (expression.kind === 'unary') {
    const operand = inferExpressionType(expression.operand, symbolTypes);
    if (expression.operator === '!') {
      return operand === 'boolean' ? 'boolean' : null;
    }
    return operand === 'number' ? 'number' : null;
  }
  if (expression.kind === 'call') {
    return expressionChildren(expression).every((argument) => inferExpressionType(argument, symbolTypes) === 'number')
      ? 'number'
      : null;
  }
  if (expression.kind === 'element') {
    return expression.indices.every((index) => inferExpressionType(index, symbolTypes) === 'number')
      ? symbolTypes.get(expression.name) ?? null
      : null;
  }
  if (expression.kind === 'userCall') {
    return expression.args.every((argument, index) => inferExpressionType(argument, symbolTypes)
      === (expression.inputTypes[index] === 'bool' ? 'boolean' : 'number'))
      ? (expression.type === 'bool' ? 'boolean' : 'number')
      : null;
  }
  if (expression.kind === 'temporal') {
    return expression.operator === 'count' || expression.operator === 'elapsed' ? 'number' : 'boolean';
  }
  if (expression.kind === 'stateActive') return 'boolean';
  if (expression.kind === 'changed') {
    const watched = symbolTypes.get(expression.name) ?? null;
    return expressionChildren(expression).every((value) => inferExpressionType(value, symbolTypes) === watched)
      ? 'boolean'
      : null;
  }
  if (expression.kind === 'binary') {
    const left = inferExpressionType(expression.left, symbolTypes);
    const right = inferExpressionType(expression.right, symbolTypes);
    if (['+', '-', '*', '/', '%'].includes(expression.operator)) {
      return left === 'number' && right === 'number' ? 'number' : null;
    }
    if (['<', '<=', '>', '>='].includes(expression.operator)) {
      return left === 'number' && right === 'number' ? 'boolean' : null;
    }
    if (expression.operator === '&&' || expression.operator === '||') {
      return left === 'boolean' && right === 'boolean' ? 'boolean' : null;
    }
    return left !== null && left === right ? 'boolean' : null;
  }
  return null;
};

const duplicateIds = <T extends { id: string }>(
  values: readonly T[],
  kind: string,
): ModelDiagnostic[] => {
  const seen = new Set<string>();
  const diagnostics: ModelDiagnostic[] = [];
  for (const value of values) {
    if (seen.has(value.id)) {
      diagnostics.push(diagnostic(
        `${kind}_ID_DUPLICATE`,
        `${kind.toLowerCase()} ID '${value.id}' is duplicated.`,
        value.id,
      ));
    }
    seen.add(value.id);
  }
  return diagnostics;
};

const C_KEYWORDS = new Set([
  'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do',
  'double', 'else', 'enum', 'extern', 'float', 'for', 'goto', 'if', 'inline',
  'int', 'long', 'register', 'restrict', 'return', 'short', 'signed',
  'sizeof', 'static', 'struct', 'switch', 'typedef', 'union', 'unsigned',
  'void', 'volatile', 'while', '_Alignas', '_Alignof', '_Atomic', '_Bool',
  '_Complex', '_Generic', '_Imaginary', '_Noreturn', '_Static_assert',
  '_Thread_local',
]);

/** C++ keywords and the macros and functions of the C headers the generated code includes. */
const C_HEADER_NAMES = new Set([
  'alignas', 'alignof', 'and', 'and_eq', 'asm', 'bitand', 'bitor', 'bool', 'catch', 'char16_t', 'char32_t', 'class',
  'compl', 'const_cast', 'constexpr', 'decltype', 'delete', 'dynamic_cast', 'explicit', 'export', 'false', 'friend',
  'mutable', 'namespace', 'new', 'noexcept', 'not', 'not_eq', 'nullptr', 'operator', 'or', 'or_eq', 'private',
  'protected', 'public', 'reinterpret_cast', 'static_assert', 'static_cast', 'template', 'this', 'thread_local',
  'throw', 'true', 'try', 'typeid', 'typename', 'using', 'virtual', 'wchar_t', 'xor', 'xor_eq',
  'NULL', 'offsetof', 'size_t', 'ptrdiff_t', 'memset', 'memcpy', 'float_t', 'double_t',
  'CHAR_BIT', 'CHAR_MIN', 'CHAR_MAX', 'SCHAR_MIN', 'SCHAR_MAX', 'UCHAR_MAX', 'SHRT_MIN', 'SHRT_MAX', 'USHRT_MAX',
  'INT_MIN', 'INT_MAX', 'UINT_MAX', 'LONG_MIN', 'LONG_MAX', 'ULONG_MAX', 'LLONG_MIN', 'LLONG_MAX', 'ULLONG_MAX',
  'MB_LEN_MAX', 'SIZE_MAX', 'DECIMAL_DIG', 'HUGE_VAL', 'HUGE_VALF', 'HUGE_VALL', 'INFINITY', 'NAN',
  'MATH_ERRNO', 'MATH_ERREXCEPT', 'math_errhandling',
  'abs', 'fabs', 'fabsf', 'fmod', 'trunc', 'sin', 'cos', 'exp', 'sqrt', 'copysign', 'copysignf',
  'isnan', 'isinf', 'isfinite', 'signbit',
]);

/** <float.h>, <math.h> and <stdint.h> macro and type families. */
const C_HEADER_NAME_PATTERN = /^(?:(?:FLT|DBL|LDBL|FP)_[A-Z0-9_]+|U?INT(?:_LEAST|_FAST)?\d*_(?:MIN|MAX|C)|U?INT(?:MAX|PTR)_(?:MIN|MAX|C)|(?:PTRDIFF|SIG_ATOMIC|WCHAR|WINT)_(?:MIN|MAX)|u?int(?:_least|_fast)?\d+_t|u?int(?:ptr|max)_t)$/;

const validateIdentifierNamespaces = (
  model: StateMachineModelV4,
): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  const stateIds = new Set(model.states.map((state) => state.id));
  for (const junction of model.junctions) {
    if (stateIds.has(junction.id)) {
      diagnostics.push(diagnostic(
        'ENDPOINT_ID_COLLISION',
        `State and junction endpoint ID '${junction.id}' collide.`,
        junction.id,
      ));
    }
  }

  const aliases = new Map<string, string>();
  for (const variable of model.variables) {
    for (const alias of [variable.id, variable.name]) {
      const owner = aliases.get(alias);
      if (owner !== undefined && owner !== variable.id) {
        diagnostics.push(diagnostic(
          'SYMBOL_ALIAS_COLLISION',
          `Duplicate symbol '${alias}' ambiguously refers to variables '${owner}' and '${variable.id}'.`,
          variable.id,
        ));
      }
      aliases.set(alias, variable.id);
    }
  }

  const generatedNames = new Map<string, string>();
  const register = (generated: string, sourceId: string): void => {
    const previous = generatedNames.get(generated);
    if (previous !== undefined && previous !== sourceId) {
      diagnostics.push(diagnostic(
        'C_IDENTIFIER_COLLISION',
        `Elements '${previous}' and '${sourceId}' normalize to C identifier '${generated}'.`,
        sourceId,
      ));
    }
    generatedNames.set(generated, sourceId);
  };
  for (const state of model.states) {
    register(`SM_ST_${toCIdentifier(state.id).toUpperCase()}`, state.id);
  }
  for (const variable of model.variables) {
    const cName = cDataMemberName(variable.name);
    register(`DATA_${cName}`, variable.id);
    const runtimeReserved = new Set([
      'active_states',
      'data',
      'deep_history',
      'error_status',
      'history_states',
      'instance',
      'state_active',
      'state_timer',
      'state_timers',
    ]);
    if (
      C_KEYWORDS.has(cName) || runtimeReserved.has(cName)
      || [cName, variable.name].some((name) => C_HEADER_NAMES.has(name) || C_HEADER_NAME_PATTERN.test(name))
    ) {
      diagnostics.push(diagnostic(
        'C_IDENTIFIER_RESERVED',
        `Variable '${variable.id}' normalizes to reserved C identifier '${cName}'.`,
        variable.id,
      ));
    }
    if (toCIdentifier(variable.name) !== variable.name) {
      diagnostics.push(diagnostic(
        'C_IDENTIFIER_INVALID',
        `Variable '${variable.id}' has invalid C identifier '${variable.name}'.`,
        variable.id,
      ));
    }
  }
  for (const element of [
    ...model.states,
    ...model.junctions,
    ...model.transitions,
    ...model.layers,
    ...model.variables,
  ]) {
    if (
      element.id === '__proto__'
      || element.id === 'prototype'
      || element.id === 'constructor'
    ) {
      diagnostics.push(diagnostic(
        'MODEL_ID_RESERVED',
        `Element ID '${element.id}' is reserved by the semantic record format.`,
        element.id,
      ));
    }
  }
  return diagnostics;
};

const buildMembership = (
  model: StateMachineModelV4,
): {
  stateLayers: Map<string, StateMachineLayerV4[]>;
  junctionLayers: Map<string, StateMachineLayerV4[]>;
} => {
  const stateLayers = new Map<string, StateMachineLayerV4[]>();
  const junctionLayers = new Map<string, StateMachineLayerV4[]>();
  for (const layer of model.layers) {
    for (const stateId of layer.stateIds) {
      const memberships = stateLayers.get(stateId) ?? [];
      memberships.push(layer);
      stateLayers.set(stateId, memberships);
    }
    for (const junctionId of layer.junctionIds) {
      const memberships = junctionLayers.get(junctionId) ?? [];
      memberships.push(layer);
      junctionLayers.set(junctionId, memberships);
    }
  }
  return { stateLayers, junctionLayers };
};

const validateMembership = (
  model: StateMachineModelV4,
  stateLayers: ReadonlyMap<string, StateMachineLayerV4[]>,
  junctionLayers: ReadonlyMap<string, StateMachineLayerV4[]>,
): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  const statesById = new Map(model.states.map((state) => [state.id, state]));
  const junctionsById = new Map(
    model.junctions.map((junction) => [junction.id, junction]),
  );

  for (const layer of model.layers) {
    for (const stateId of layer.stateIds) {
      if (!statesById.has(stateId)) {
        diagnostics.push(diagnostic(
          'STATE_MEMBERSHIP_UNKNOWN',
          `Layer '${layer.id}' contains unknown state '${stateId}'.`,
          stateId,
        ));
      }
    }
    for (const junctionId of layer.junctionIds) {
      if (!junctionsById.has(junctionId)) {
        diagnostics.push(diagnostic(
          'JUNCTION_MEMBERSHIP_UNKNOWN',
          `Layer '${layer.id}' contains unknown junction '${junctionId}'.`,
          junctionId,
        ));
      }
    }
  }

  for (const state of model.states) {
    const memberships = stateLayers.get(state.id) ?? [];
    if (memberships.length === 0) {
      diagnostics.push(diagnostic(
        'STATE_MEMBERSHIP_MISSING',
        `State '${state.id}' does not belong to a layer.`,
        state.id,
      ));
    } else if (memberships.length > 1) {
      diagnostics.push(diagnostic(
        'STATE_DUPLICATE_MEMBERSHIP',
        `State '${state.id}' belongs to multiple layers.`,
        state.id,
      ));
    }
  }

  for (const junction of model.junctions) {
    const memberships = junctionLayers.get(junction.id) ?? [];
    if (memberships.length === 0) {
      diagnostics.push(diagnostic(
        'JUNCTION_MEMBERSHIP_MISSING',
        `Junction '${junction.id}' does not belong to a layer.`,
        junction.id,
      ));
    } else if (memberships.length > 1) {
      diagnostics.push(diagnostic(
        'JUNCTION_DUPLICATE_MEMBERSHIP',
        `Junction '${junction.id}' belongs to multiple layers.`,
        junction.id,
      ));
    }
  }
  return diagnostics;
};

const validateHierarchy = (
  model: StateMachineModelV4,
  stateLayers: ReadonlyMap<string, StateMachineLayerV4[]>,
): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  const statesById = new Map(model.states.map((state) => [state.id, state]));
  const rootLayers = model.layers.filter((layer) => layer.parentStateId === null);
  if (rootLayers.length !== 1) {
    diagnostics.push(diagnostic(
      'ROOT_LAYER_REQUIRED',
      `A model requires exactly one root layer; found ${rootLayers.length}.`,
    ));
  }

  for (const layer of model.layers) {
    if (layer.parentStateId !== null && !statesById.has(layer.parentStateId)) {
      diagnostics.push(diagnostic(
        'LAYER_PARENT_INVALID',
        `Layer '${layer.id}' has unknown parent state '${layer.parentStateId}'.`,
        layer.id,
      ));
    }
  }

  const parentOf = (stateId: string): string | null =>
    stateLayers.get(stateId)?.[0]?.parentStateId ?? null;
  const reported = new Set<string>();
  for (const state of model.states) {
    const path = new Set<string>();
    let current: string | null = state.id;
    while (current !== null) {
      if (path.has(current)) {
        if (!reported.has(current)) {
          diagnostics.push(diagnostic(
            'PARENT_HIERARCHY_CYCLE',
            `State parent ownership contains a cycle at '${current}'.`,
            current,
          ));
          reported.add(current);
        }
        break;
      }
      path.add(current);
      current = parentOf(current);
    }
  }
  return diagnostics;
};

const validateDecomposition = (
  model: StateMachineModelV4,
): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  const statesById = new Map(model.states.map((state) => [state.id, state]));
  const junctionsById = new Map(
    model.junctions.map((junction) => [junction.id, junction]),
  );

  for (const layer of model.layers) {
    const childStates = layer.stateIds
      .map((id) => statesById.get(id))
      .filter((state): state is StateData => state !== undefined);
    if (layer.decomposition === 'OR' && childStates.length > 0) {
      const defaultStateCount = childStates.filter((state) => state.autostart).length;
      const defaultJunctionCount = layer.junctionIds
        .map((id) => junctionsById.get(id))
        .filter((junction): junction is JunctionData => junction !== undefined)
        .filter((junction) => junction.autostart === true)
        .length;
      if (defaultStateCount + defaultJunctionCount !== 1) {
        diagnostics.push(diagnostic(
          'OR_DEFAULT_PATH_REQUIRED',
          `OR layer '${layer.id}' requires exactly one default path.`,
          layer.id,
        ));
      }
    }

    if (layer.decomposition === 'AND') {
      const priorities = new Set<number>();
      for (const state of childStates) {
        if (!Number.isInteger(state.priority) || state.priority < 0) {
          diagnostics.push(diagnostic(
            'AND_PRIORITY_INVALID',
            `AND child '${state.id}' has invalid priority '${state.priority}'.`,
            state.id,
          ));
        }
        if (priorities.has(state.priority)) {
          diagnostics.push(diagnostic(
            'AND_PRIORITY_DUPLICATE',
            `AND layer '${layer.id}' has duplicate priority '${state.priority}'.`,
            layer.id,
          ));
        }
        priorities.add(state.priority);
      }
    }
  }
  return diagnostics;
};

const MAX_TIMER_MS = 0xFFFF_FFFF;

const timerTooLong = (ticks: number | null | undefined, tickMs: number): boolean =>
  typeof ticks === 'number' && ticks * tickMs > MAX_TIMER_MS;

/** Constructs the engine has no semantics for. */
const validateUnsupported = (model: StateMachineModelV4): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = model.junctions
    .filter((junction) => ['fork', 'join', 'terminate'].includes(junction.type as string))
    .map((junction) => diagnostic(
      'PSEUDOSTATE_UNSUPPORTED',
      `Pseudostate '${junction.id}' of type '${junction.type}' is not supported.`,
      junction.id,
    ));
  const tooLong = (elementId: string): ModelDiagnostic => diagnostic(
    'TEMPORAL_THRESHOLD_TOO_LARGE',
    `The time threshold on '${elementId}' exceeds the 32-bit millisecond timer (${MAX_TIMER_MS} ms).`,
    elementId,
  );
  for (const transition of model.transitions) {
    const time = transition.trigger?.kind === 'time'
      ? parseTimeTrigger(transition.trigger.expression ?? '', model.tickMs)
      : null;
    const panelMs = typeof transition.afterTicks === 'number'
      ? panelTimerMs(transition.afterTicks, transition.temporalUnit ?? 'tick', model.tickMs)
      : 0;
    if (panelMs > MAX_TIMER_MS || (time?.ok === true && time.thresholdMs > MAX_TIMER_MS)) {
      diagnostics.push(tooLong(transition.id));
    }
  }
  for (const state of model.states) {
    const lines = (state.internalTransitions ?? '').match(/after\s*\(\s*\d+\s*\)/g) ?? [];
    if (lines.some((text) => timerTooLong(Number(text.replace(/\D/g, '')), model.tickMs))) diagnostics.push(tooLong(state.id));
  }
  // A default path is taken while its parent is entered: there is no source state whose timer it could read.
  const visited = new Set<string>();
  const pending = model.junctions.filter((junction) => junction.autostart === true).map((junction) => junction.id);
  while (pending.length > 0) {
    const junctionId = pending.pop()!;
    if (visited.has(junctionId)) continue;
    visited.add(junctionId);
    for (const transition of model.transitions.filter((item) => item.sourceId === junctionId)) {
      if (transition.type === 'after' || transition.type === 'and' || transition.type === 'or' || transition.afterTicks !== null) {
        diagnostics.push(diagnostic(
          'TEMPORAL_ON_DEFAULT_PATH',
          `Transition '${transition.id}' is on a default path and cannot use after(): no state timer runs there.`,
          transition.id,
        ));
      }
      pending.push(transition.targetId);
    }
  }
  return diagnostics;
};

const validateTransitionPaths = (
  model: StateMachineModelV4,
): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  const stateIds = new Set(model.states.map((state) => state.id));
  const junctionIds = new Set(model.junctions.map((junction) => junction.id));
  const junctionsById = new Map(
    model.junctions.map((junction) => [junction.id, junction]),
  );
  const knownIds = new Set([...stateIds, ...junctionIds]);
  const parentByStateId = new Map<string, string | null>();
  for (const layer of model.layers) {
    for (const stateId of layer.stateIds) {
      parentByStateId.set(stateId, layer.parentStateId);
    }
  }
  const outgoing = new Map<string, TransitionData[]>();
  for (const transition of model.transitions) {
    const transitions = outgoing.get(transition.sourceId) ?? [];
    transitions.push(transition);
    outgoing.set(transition.sourceId, transitions);
  }

  const reachesState = (id: string, path: ReadonlySet<string>): boolean => {
    if (stateIds.has(id)) return true;
    const junction = junctionsById.get(id);
    if (junction?.type === 'history' || junction?.type === 'deep-history') {
      return true;
    }
    if (!junctionIds.has(id) || path.has(id)) return false;
    const nextPath = new Set(path);
    nextPath.add(id);
    return (outgoing.get(id) ?? []).some((item) =>
      reachesState(item.targetId, nextPath));
  };

  const reachableStateIds = (
    id: string,
    path: ReadonlySet<string>,
  ): Set<string> => {
    if (stateIds.has(id)) return new Set([id]);
    if (!junctionIds.has(id) || path.has(id)) return new Set();
    const nextPath = new Set(path);
    nextPath.add(id);
    const reachable = new Set<string>();
    for (const transition of outgoing.get(id) ?? []) {
      for (const stateId of reachableStateIds(transition.targetId, nextPath)) {
        reachable.add(stateId);
      }
    }
    return reachable;
  };

  const reachableHistoryJunctionIds = (
    id: string,
    path: ReadonlySet<string>,
  ): Set<string> => {
    const junction = junctionsById.get(id);
    if (junction?.type === 'history' || junction?.type === 'deep-history') {
      return new Set([id]);
    }
    if (!junctionIds.has(id) || path.has(id)) return new Set();
    const nextPath = new Set(path);
    nextPath.add(id);
    const reachable = new Set<string>();
    for (const transition of outgoing.get(id) ?? []) {
      for (
        const historyId of reachableHistoryJunctionIds(
          transition.targetId,
          nextPath,
        )
      ) {
        reachable.add(historyId);
      }
    }
    return reachable;
  };

  // With condition actions the path is evaluated segment by segment: junction loops are bounded at run time, and a
  // junction without outgoing transitions ends the evaluation.
  const flow = requiredFeaturesOf({ transitions: model.transitions }).includes('condition-actions');
  const cycleState = new Map<string, 'visiting' | 'visited'>();
  const cyclicJunctions = new Set<string>();
  const visitJunction = (junctionId: string, path: string[]): void => {
    if (cycleState.get(junctionId) === 'visiting') {
      const cycleStart = path.indexOf(junctionId);
      for (const id of path.slice(cycleStart)) cyclicJunctions.add(id);
      return;
    }
    if (cycleState.get(junctionId) === 'visited') return;
    cycleState.set(junctionId, 'visiting');
    for (const edge of outgoing.get(junctionId) ?? []) {
      if (junctionIds.has(edge.targetId)) {
        visitJunction(edge.targetId, [...path, junctionId]);
      }
    }
    cycleState.set(junctionId, 'visited');
  };
  if (!flow) for (const junctionId of junctionIds) visitJunction(junctionId, []);
  for (const junctionId of [...cyclicJunctions].sort()) {
    diagnostics.push(diagnostic(
      'JUNCTION_PATH_CYCLE',
      `Junction '${junctionId}' participates in an unbounded cycle.`,
      junctionId,
    ));
  }

  const isDescendant = (candidateId: string, ancestorId: string): boolean => {
    let current = parentByStateId.get(candidateId) ?? null;
    const visited = new Set<string>();
    while (current !== null && !visited.has(current)) {
      if (current === ancestorId) return true;
      visited.add(current);
      current = parentByStateId.get(current) ?? null;
    }
    return false;
  };

  for (const transition of model.transitions) {
    if (
      (transition.type === 'after'
        || transition.type === 'and'
        || transition.type === 'or')
      && transition.afterTicks === null
    ) {
      diagnostics.push(diagnostic(
        'TEMPORAL_THRESHOLD_REQUIRED',
        `Transition '${transition.id}' requires afterTicks for '${transition.type}' mode.`,
        transition.id,
      ));
    }
    const operator = transition.temporalOperator ?? 'after';
    const unit = transition.temporalUnit ?? 'tick';
    if (!['after', 'before', 'every'].includes(operator) || !['tick', 'msec', 'sec'].includes(unit)) {
      diagnostics.push(diagnostic(
        'TEMPORAL_OPERATOR_INVALID',
        `Transition '${transition.id}' has an unknown timer operator or unit ('${operator}', '${unit}').`,
        transition.id,
      ));
    } else if (transition.afterTicks !== null) {
      const ms = panelTimerMs(transition.afterTicks, unit, model.tickMs);
      // Seconds may be written with decimals; ticks and milliseconds are whole numbers.
      if (!(transition.afterTicks > 0) || (unit !== 'sec' && !Number.isInteger(transition.afterTicks)) || !Number.isInteger(ms)) {
        diagnostics.push(diagnostic(
          'TEMPORAL_THRESHOLD_INVALID',
          unit === 'tick' && operator === 'after'
            ? `Transition '${transition.id}' has invalid afterTicks '${transition.afterTicks}'.`
            : `Transition '${transition.id}' has an invalid time '${transition.afterTicks}' for ${operator} in ${unit}.`,
          transition.id,
        ));
      } else if (unit !== 'tick' && model.tickMs > 0 && ms % model.tickMs !== 0) {
        diagnostics.push(diagnostic(
          'TEMPORAL_THRESHOLD_INVALID',
          `Transition '${transition.id}': ${operator}(${transition.afterTicks}, ${unit}) is not a whole number of ticks (tick = ${model.tickMs} ms).`,
          transition.id,
        ));
      }
    }
    if (
      !knownIds.has(transition.sourceId)
      || !knownIds.has(transition.targetId)
      || (!flow && !reachesState(transition.targetId, new Set()))
    ) {
      diagnostics.push(diagnostic(
        'TRANSITION_PATH_DANGLING',
        `Transition '${transition.id}' does not form a path to a state.`,
        transition.id,
      ));
    }
    const isInternal = transition.isInternal === true || transition.type === 'internal';
    const reachableInternalDestinations = junctionIds.has(transition.targetId)
      ? reachableStateIds(transition.targetId, new Set())
      : new Set<string>();
    const reachableInternalHistories = junctionIds.has(transition.targetId)
      ? reachableHistoryJunctionIds(transition.targetId, new Set())
      : new Set<string>();
    const targetJunction = junctionsById.get(transition.targetId);
    const historyOwnerLayer = targetJunction
      ? model.layers.find((layer) => layer.junctionIds.includes(targetJunction.id))
      : undefined;
    const validHistoryTarget = (
      targetJunction?.type === 'history'
      || targetJunction?.type === 'deep-history'
    ) && historyOwnerLayer?.parentStateId !== null
      && historyOwnerLayer?.parentStateId !== undefined
      && (
        historyOwnerLayer.parentStateId === transition.sourceId
        || isDescendant(historyOwnerLayer.parentStateId, transition.sourceId)
      );
    const historiesStayWithinSource = [...reachableInternalHistories].every(
      (historyId) => {
        const ownerLayer = model.layers.find((layer) =>
          layer.junctionIds.includes(historyId));
        const ownerStateId = ownerLayer?.parentStateId;
        return ownerStateId !== null
          && ownerStateId !== undefined
          && (
            ownerStateId === transition.sourceId
            || isDescendant(ownerStateId, transition.sourceId)
          );
      },
    );
    const validInternalJunctionTarget = junctionIds.has(transition.targetId)
      && (
        validHistoryTarget
        || (
          (
            flow
            || reachableInternalDestinations.size > 0
            || reachableInternalHistories.size > 0
          )
          && [...reachableInternalDestinations].every((stateId) =>
            isDescendant(stateId, transition.sourceId))
          && historiesStayWithinSource
        )
      );
    if (
      isInternal
      && (
        !stateIds.has(transition.sourceId)
        || (
          !validInternalJunctionTarget
          && (
            !stateIds.has(transition.targetId)
            || (
              transition.sourceId !== transition.targetId
              && !isDescendant(transition.targetId, transition.sourceId)
            )
          )
        )
      )
    ) {
      diagnostics.push(diagnostic(
        'INNER_DESTINATION_INVALID',
        `Internal transition '${transition.id}' must target its source or a descendant.`,
        transition.id,
      ));
    }
  }
  // A transition between two regions of a parallel decomposition would leave one of them without an active state.
  const layerByStateId = new Map<string, StateMachineLayerV4>();
  for (const layer of model.layers) {
    for (const stateId of layer.stateIds) layerByStateId.set(stateId, layer);
  }
  const chain = (stateId: string): string[] => {
    const ids: string[] = [];
    for (let id: string | null = stateId; id !== null && !ids.includes(id); id = parentByStateId.get(id) ?? null) ids.push(id);
    return ids;
  };
  const crossesParallel = (sourceId: string, targetId: string): boolean => {
    const source = chain(sourceId).reverse();
    const target = chain(targetId).reverse();
    const fork = source.findIndex((id, index) => target[index] !== id);
    if (fork < 0 || target[fork] === undefined) return false;
    const left = layerByStateId.get(source[fork]);
    const right = layerByStateId.get(target[fork]);
    return left?.decomposition === 'AND' || right?.decomposition === 'AND' || left?.id !== right?.id;
  };
  for (const transition of model.transitions) {
    if (!stateIds.has(transition.sourceId)) continue;
    const historyOwners = [...reachableHistoryJunctionIds(transition.targetId, new Set())]
      .map((id) => model.layers.find((layer) => layer.junctionIds.includes(id))?.parentStateId)
      .filter((id): id is string => typeof id === 'string');
    const targets = [...reachableStateIds(transition.targetId, new Set()), ...historyOwners];
    if (targets.some((targetId) => crossesParallel(transition.sourceId, targetId))) {
      diagnostics.push(diagnostic(
        'TRANSITION_CROSSES_PARALLEL_STATES',
        `Transition '${transition.id}' connects different parallel (AND) states; it must stay inside one of them.`,
        transition.id,
      ));
    }
  }
  const childLayersByParent = new Map<string, StateMachineLayerV4[]>();
  for (const layer of model.layers) {
    if (layer.parentStateId === null) continue;
    const childLayers = childLayersByParent.get(layer.parentStateId) ?? [];
    childLayers.push(layer);
    childLayersByParent.set(layer.parentStateId, childLayers);
  }
  const collectStateSubtree = (
    stateId: string,
    collected: Set<string>,
  ): void => {
    if (collected.has(stateId)) return;
    collected.add(stateId);
    for (const childLayer of childLayersByParent.get(stateId) ?? []) {
      for (const childStateId of childLayer.stateIds) {
        collectStateSubtree(childStateId, collected);
      }
    }
  };
  for (const layer of model.layers) {
    if (layer.decomposition !== 'OR') continue;
    const defaultJunction = layer.junctionIds
      .map((id) => model.junctions.find((junction) => junction.id === id))
      .find((junction) => junction?.autostart === true);
    if (
      defaultJunction
      && !reachesState(defaultJunction.id, new Set())
    ) {
      diagnostics.push(diagnostic(
        'OR_DEFAULT_PATH_DANGLING',
        `Default junction '${defaultJunction.id}' does not reach a state.`,
        defaultJunction.id,
      ));
    }
    if (defaultJunction) {
      const allowedStates = new Set<string>();
      for (const stateId of layer.stateIds) {
        collectStateSubtree(stateId, allowedStates);
      }
      const destinations = reachableStateIds(defaultJunction.id, new Set());
      if ([...destinations].some((stateId) => !allowedStates.has(stateId))) {
        diagnostics.push(diagnostic(
          'OR_DEFAULT_PATH_ESCAPES_CONTAINER',
          `Default junction '${defaultJunction.id}' leaves OR layer '${layer.id}'.`,
          defaultJunction.id,
        ));
      }
    }
  }
  return diagnostics;
};

const validateHistory = (
  model: StateMachineModelV4,
  junctionLayers: ReadonlyMap<string, StateMachineLayerV4[]>,
): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  const historyIdsByOwnerState = new Map<string, string[]>();
  for (const junction of model.junctions) {
    if (junction.type !== 'history' && junction.type !== 'deep-history') {
      continue;
    }
    const owners = junctionLayers.get(junction.id) ?? [];
    const owner = owners.length === 1 ? owners[0] : undefined;
    if (
      !owner
      || owner.parentStateId === null
      || (
        junction.parentId !== owner.id
        && junction.parentId !== owner.parentStateId
      )
    ) {
      diagnostics.push(diagnostic(
        'HISTORY_OWNERSHIP_INVALID',
        `History junction '${junction.id}' must belong to one non-root layer.`,
        junction.id,
      ));
    } else {
      const ownerHistoryIds = historyIdsByOwnerState.get(owner.parentStateId)
        ?? [];
      ownerHistoryIds.push(junction.id);
      historyIdsByOwnerState.set(owner.parentStateId, ownerHistoryIds);
    }
  }
  for (const [ownerStateId, historyIds] of historyIdsByOwnerState) {
    if (historyIds.length > 1) {
      diagnostics.push(diagnostic(
        'HISTORY_OWNER_AMBIGUOUS',
        `State '${ownerStateId}' has multiple history junctions (${historyIds.join(', ')}).`,
        ownerStateId,
      ));
    }
  }
  return diagnostics;
};

const validateMappings = (
  model: StateMachineModelV4,
): ModelDiagnostic[] => {
  if (!model.hilConfig) return [];
  const diagnostics: ModelDiagnostic[] = [];
  const variables = new Map<string, string>();
  for (const variable of model.variables) {
    variables.set(variable.id, variable.id);
    variables.set(variable.name, variable.id);
  }
  const channels = new Map(
    model.hilConfig.channels.map((channel) => [channel.id, channel]),
  );
  const mappingKeys = new Set<string>();
  const mappingIds = new Set<string>();
  const variablesById = new Map(
    model.variables.map((variable) => [variable.id, variable]),
  );

  for (const mapping of model.hilConfig.mappings) {
    if (mappingIds.has(mapping.id)) {
      diagnostics.push(diagnostic(
        'IO_MAPPING_ID_DUPLICATE',
        `I/O mapping ID '${mapping.id}' is duplicated.`,
        mapping.id,
      ));
    }
    mappingIds.add(mapping.id);
    const variableId = variables.get(mapping.adiaVarId);
    const key = `${variableId ?? mapping.adiaVarId}:${mapping.direction}`;
    if (mappingKeys.has(key)) {
      diagnostics.push(diagnostic(
        'IO_MAPPING_DUPLICATE',
        `Variable '${mapping.adiaVarId}' has duplicate '${mapping.direction}' mappings.`,
        mapping.id,
      ));
    }
    mappingKeys.add(key);

    const channel = channels.get(mapping.channelId);
    if (!variableId || !channel) {
      diagnostics.push(diagnostic(
        'IO_MAPPING_INVALID',
        `Mapping '${mapping.id}' references an unknown variable or channel.`,
        mapping.id,
      ));
      continue;
    }

    const expectedDirection = mapping.direction === 'read' ? 'In' : 'Out';
    if (channel.direction !== expectedDirection) {
      diagnostics.push(diagnostic(
        'IO_MAPPING_DIRECTION_INVALID',
        `Mapping '${mapping.id}' direction conflicts with channel '${channel.id}'.`,
        mapping.id,
      ));
    }

    const data = model.variables.find((item) => item.id === variableId)!;
    const refusal = data.size !== undefined ? 'an array cannot be mapped to a hardware channel'
      : data.enumType !== undefined ? 'an enumeration cannot be mapped to a hardware channel'
      : fractionOf(data) > 0 ? 'a fixed-point variable cannot be mapped to a hardware channel'
      : data.scope === 'constant' || data.scope === 'parameter' ? `a ${data.scope} is calibration data and is not mapped to a channel`
        : mapping.direction === 'read' && data.scope === 'output' ? 'an output cannot be written by an input channel'
          : mapping.direction === 'write' && data.scope === 'input' ? 'an input cannot drive an output channel'
            : mapping.direction === 'read' && data.scope !== 'input' && (data.minimum !== undefined || data.maximum !== undefined)
              ? 'a channel that writes ranged data needs the scope Input, so that the range is checked' : null;
    if (refusal !== null) {
      diagnostics.push(diagnostic(
        'IO_MAPPING_SCOPE_INVALID',
        `Mapping '${mapping.id}' of variable '${data.name}': ${refusal}.`,
        mapping.id,
      ));
    }

    if (mapping.conversionExpr?.trim()) {
      try {
        const conversion = parseCondition(
          mapping.conversionExpr,
          new Set(['x']),
        );
        if (expressionNodes(conversion).some((node) => node.kind === 'temporal' || node.kind === 'stateActive' || node.kind === 'changed')) {
          throw new SyntaxError('a conversion may use x, constants and functions only');
        }
        const variable = variablesById.get(variableId);
        const variableType: SemanticValueType =
          variable?.type === 'bool' ? 'boolean' : 'number';
        const channelType: SemanticValueType =
          channel.dataType === 'bool' ? 'boolean' : 'number';
        const sourceType = mapping.direction === 'read'
          ? channelType
          : variableType;
        const targetType = mapping.direction === 'read'
          ? variableType
          : channelType;
        if (
          inferExpressionType(
            conversion,
            new Map([['x', sourceType]]),
          ) !== targetType
        ) {
          diagnostics.push(diagnostic(
            'IO_MAPPING_CONVERSION_TYPE_INVALID',
            `Mapping '${mapping.id}' conversion output type is incompatible.`,
            mapping.id,
          ));
        }
      } catch (error) {
        diagnostics.push(diagnostic(
          'IO_MAPPING_CONVERSION_INVALID',
          `Mapping '${mapping.id}' conversion is invalid: ${String(error)}`,
          mapping.id,
        ));
      }
    }

    if (mapping.safeValue !== undefined && mapping.direction !== 'write') {
      diagnostics.push(diagnostic(
        'IO_MAPPING_SAFE_VALUE_DIRECTION_INVALID',
        `Mapping '${mapping.id}' supplies a safe value but is not an output mapping.`,
        mapping.id,
      ));
    }
    if (mapping.safeValue !== undefined && channel) {
      const isBooleanChannel = channel.dataType === 'bool';
      const isIntegerChannel = channel.dataType !== 'bool'
        && channel.dataType !== 'float'
        && channel.dataType !== 'double';
      const typeValid = isBooleanChannel
        ? typeof mapping.safeValue === 'boolean'
        : typeof mapping.safeValue === 'number'
          && Number.isFinite(mapping.safeValue)
          && (!isIntegerChannel || Number.isInteger(mapping.safeValue))
          && mapping.safeValue >= channel.rangeMin
          && mapping.safeValue <= channel.rangeMax;
      if (!typeValid) {
        diagnostics.push(diagnostic(
          'IO_MAPPING_SAFE_VALUE_INVALID',
          `Mapping '${mapping.id}' has a safe value incompatible with channel '${channel.id}'.`,
          mapping.id,
        ));
      }
    }
  }
  return diagnostics;
};

const validateExpressions = (
  model: StateMachineModelV4,
): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  const symbols = new Set<string>();
  const symbolTypes = new Map<string, SemanticValueType>();
  for (const variable of model.variables) {
    symbols.add(variable.id);
    symbols.add(variable.name);
    const type = valueTypeOf(variable);
    symbolTypes.set(variable.id, type);
    symbolTypes.set(variable.name, type);
  }

  const resolveState: StateResolver = createStateResolver(model);
  const resolveLiteral = createLiteralResolver(model.enumTypes);
  const signatures = functionSignatures(model.functions);
  const variableByReference = new Map(model.variables.flatMap((variable) => [[variable.name, variable], [variable.id, variable]]));
  /** A chart reads inputs, constants and parameters; it never writes them. */
  const checkWrites = (actions: readonly ActionNode[], place: string, elementId: string): void => {
    for (const action of actions.filter(isAssign)) {
      const variable = variableByReference.get(action.target);
      if (!isReadOnlyData(variable)) continue;
      diagnostics.push(diagnostic(
        'DATA_SCOPE_WRITE',
        `${place} '${elementId}' writes the ${variable!.scope} '${variable!.name}': a chart never writes an input, a constant or a parameter.`,
        elementId,
      ));
    }
  };

  /** Time limits must be executable; `forbidden` names a place where no state timer runs. */
  const checkTemporal = (expression: ExpressionNode, elementId: string, forbidden: string | null): void => {
    for (const node of expressionNodes(expression)) {
      if (node.kind !== 'temporal') continue;
      const name = temporalOperatorName(node);
      if (forbidden !== null) {
        diagnostics.push(diagnostic(
          'TEMPORAL_OPERATOR_CONTEXT',
          `${name}(...) on '${elementId}' cannot be used in ${forbidden}: no state is active there.`,
          elementId,
        ));
        continue;
      }
      if (node.amount === undefined || !(model.tickMs > 0)) continue;
      const ms = temporalLimitMs(node, model.tickMs);
      if (ms > MAX_TIMER_MS) {
        diagnostics.push(diagnostic(
          'TEMPORAL_THRESHOLD_TOO_LARGE',
          `The time of ${name}(...) on '${elementId}' exceeds the 32-bit millisecond timer (${MAX_TIMER_MS} ms).`,
          elementId,
        ));
      } else if (ms % model.tickMs !== 0) {
        diagnostics.push(diagnostic(
          'TEMPORAL_THRESHOLD_INVALID',
          `The time of ${name}(...) on '${elementId}' is not a whole number of ticks (tick = ${model.tickMs} ms).`,
          elementId,
        ));
      }
    }
  };

  // Segments of default paths: taken while the parent is entered.
  const defaultPath = new Set<string>();
  const pending = model.junctions.filter((junction) => junction.autostart === true).map((junction) => junction.id);
  const visitedJunctions = new Set<string>();
  while (pending.length > 0) {
    const junctionId = pending.pop()!;
    if (visitedJunctions.has(junctionId)) continue;
    visitedJunctions.add(junctionId);
    for (const transition of model.transitions.filter((item) => item.sourceId === junctionId)) {
      defaultPath.add(transition.id);
      pending.push(transition.targetId);
    }
  }

  const actionsHaveValidTypes = (actions: readonly ActionNode[]): boolean =>
    actions.filter(isAssign).every((action) => {
      const targetType = symbolTypes.get(action.target);
      return targetType !== undefined
        && (action.indices ?? []).every((index) => inferExpressionType(index, symbolTypes) === 'number')
        && inferExpressionType(action.value, symbolTypes) === targetType;
    });

  const validateAction = (source: string, elementId: string, forbidden: string | null = null): void => {
    try {
      const actions = parseActions(source, symbols, resolveState, resolveLiteral, signatures);
      for (const action of actions.flatMap(actionExpressions)) checkTemporal(action, elementId, forbidden);
      checkWrites(actions, 'An action on', elementId);
      if (!actionsHaveValidTypes(actions)) {
        const hint = enumHint(actions.filter(isAssign).flatMap((action): ExpressionNode[] =>
          [{ kind: 'variable', name: variableByReference.get(action.target)?.name ?? '', cName: '' }, action.value]), symbolTypes);
        diagnostics.push(diagnostic(
          'ACTION_TYPE_INVALID',
          `Action on '${elementId}' assigns an incompatible expression type.${hint}`,
          elementId,
        ));
      }
    } catch (error) {
      diagnostics.push(diagnostic(
        'ACTION_SYMBOL_INVALID',
        `Action on '${elementId}' is invalid: ${String(error)}`,
        elementId,
      ));
    }
  };

  for (const state of model.states) {
    validateAction(state.entry, state.id);
    validateAction(state.during, state.id);
    validateAction(state.exit, state.id);
    for (const item of state.eventActions ?? []) validateAction(item.action, state.id);
    try {
      const parsed = parseInternalTransitions(state.internalTransitions ?? '', symbols, resolveState, resolveLiteral, signatures);
      for (const transition of parsed) {
        checkWrites(transition.actions, 'An internal transition on', state.id);
        checkTemporal(transition.guard, state.id, null);
        for (const action of transition.actions.flatMap(actionExpressions)) checkTemporal(action, state.id, null);
      }
      if (
        parsed.some((transition) =>
          inferExpressionType(transition.guard, symbolTypes) !== 'boolean'
          || !actionsHaveValidTypes(transition.actions))
      ) {
        diagnostics.push(diagnostic(
          'INTERNAL_TRANSITION_TYPE_INVALID',
          `Internal transition on '${state.id}' has incompatible expression types.${enumHint(parsed.flatMap((transition) =>
            [transition.guard, ...transition.actions.filter(isAssign).map((action) => action.value)]), symbolTypes)}`,
          state.id,
        ));
      }
    } catch (error) {
      diagnostics.push(diagnostic(
        'INTERNAL_TRANSITION_INVALID',
        `Internal transition on '${state.id}' is invalid: ${String(error)}`,
        state.id,
      ));
    }
  }

  const explicitTransitionIds = new Set(
    model.transitions.map((transition) => transition.id),
  );
  for (const state of model.states) {
    const internalCount = (state.internalTransitions ?? '')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .length;
    for (let index = 0; index < internalCount; index += 1) {
      const generatedId = `$internal_${state.id}_${index}`;
      if (explicitTransitionIds.has(generatedId)) {
        diagnostics.push(diagnostic(
          'INTERNAL_TRANSITION_ID_COLLISION',
          `Internal transition ID '${generatedId}' collides with an explicit transition.`,
          generatedId,
        ));
      }
    }
  }

  for (const transition of model.transitions) {
    validateAction(transition.action, transition.id, 'a transition action');
    // A condition action runs while its source is still active, so it may read that state's timer.
    validateAction(transition.conditionAction ?? '', transition.id,
      defaultPath.has(transition.id) ? 'a default path' : null);
    if (transition.condition.trim() !== '' && /(?:^|[^=!<>])=(?![=])/.test(transition.condition)) {
      diagnostics.push(diagnostic(
        'GUARD_ASSIGNMENT_DISALLOWED',
        `Guard on '${transition.id}' contains assignment operator '='. Assignments are forbidden in guard conditions; use '==' for equality comparison.`,
        transition.id,
      ));
    }
    try {
      const guard = parseCondition(transition.condition, symbols, resolveState, resolveLiteral, signatures);
      checkTemporal(guard, transition.id, defaultPath.has(transition.id) ? 'a default path' : null);
      if (transition.trigger?.kind === 'change') {
        const inner = unwrapChangeExpression(transition.trigger.expression ?? '');
        if (inner !== null) {
          try {
            checkTemporal(parseCondition(inner, symbols, resolveState, resolveLiteral, signatures), transition.id, 'a change trigger');
          } catch {
            // reported as TRIGGER_CHANGE_MALFORMED
          }
        }
      }
      if (inferExpressionType(guard, symbolTypes) !== 'boolean') {
        diagnostics.push(diagnostic(
          'GUARD_TYPE_INVALID',
          `Guard on '${transition.id}' must be boolean.${enumHint([guard], symbolTypes)}`,
          transition.id,
        ));
      }
    } catch (error) {
      diagnostics.push(diagnostic(
        'GUARD_EXPRESSION_INVALID',
        `Guard on '${transition.id}' is invalid: ${String(error)}`,
        transition.id,
      ));
    }
  }
  return diagnostics;
};

const validateInitialValues = (
  model: StateMachineModelV4,
): ModelDiagnostic[] => {
  const outOfType = (type: StateMachineModelV4['variables'][number]['type'], value: number, fraction: number): boolean => {
    const bounds = getTypeBounds(type);
    if (bounds !== null && fraction > 0) {
      const stored = roundToFraction(value, fraction) * 2 ** fraction;
      return stored < bounds.min || stored > bounds.max;
    }
    if (bounds !== null) return !Number.isInteger(value) || value < bounds.min || value > bounds.max;
    return (type === 'float' || type === 'single') && Math.abs(value) > 3.4028234663852886e38;
  };
  const diagnostics: ModelDiagnostic[] = [];
  for (const variable of model.variables) {
    // An enumeration's initial value is a literal (validateDataScope), those of an array are a list (validateArrays).
    if (variable.enumType !== undefined || variable.size !== undefined) continue;
    const source = variable.initialValue.trim();
    const valid = source.length > 0 && (variable.type === 'bool'
      ? ['true', 'false', '0', '1'].includes(source.toLowerCase())
      : Number.isFinite(Number(source.replace(/[uUlLfF]+$/, ''))));
    if (!valid) {
      diagnostics.push(diagnostic(
        'VARIABLE_INITIAL_VALUE_INVALID',
        `Invalid initial value '${variable.initialValue}' for variable '${variable.id}'.`,
        variable.id,
      ));
    } else if (variable.type !== 'bool' && outOfType(variable.type, Number(source.replace(/[uUlLfF]+$/, '')), fractionOf(variable))) {
      diagnostics.push(diagnostic(
        'VARIABLE_INITIAL_VALUE_OUT_OF_TYPE',
        `Initial value '${variable.initialValue}' of variable '${variable.id}' is not a ${variable.type} value.`,
        variable.id,
      ));
    }
  }
  return diagnostics;
};

const validateTickPeriod = (
  model: StateMachineModelV4,
): ModelDiagnostic[] => {
  if (
    Number.isFinite(model.tickMs)
    && Number.isInteger(model.tickMs)
    && model.tickMs > 0
    && model.tickMs <= 0xFFFF_FFFF
  ) {
    return [];
  }
  return [diagnostic(
    'TICK_MS_UNSUPPORTED',
    `Tick period '${model.tickMs}' must be a positive integer number of milliseconds no greater than UINT32_MAX.`,
  )];
};

const warning = (
  code: string,
  message: string,
  elementId?: string,
): ModelDiagnostic => ({
  code,
  message,
  elementId,
  severity: 'warning',
});

/**
 * UML 2.5.1 §14.5.6 Pseudostate (initial) and §14.5.4 FinalState well-formedness, and §14.2.3.8 Transition::trigger.
 *  - an initial pseudostate has no incoming transition, at most one outgoing transition, and that transition has no
 *    trigger and no guard (§14.5.11 initial_transition);
 *  - a final state has no outgoing transition (FinalState::no_outgoing_transitions);
 *  - a trigger names what it reacts to.
 */
export const validatePseudostates = (
  model: StateMachineModelV4,
  options: { signalNames?: ReadonlyMap<string, string>; operationSignatures?: readonly string[] } = {},
): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  const statesById = new Map(model.states.map((state) => [state.id, state]));
  for (const junction of model.junctions) {
    if (junction.type !== 'initial') continue;
    const incoming = model.transitions.filter((t) => t.targetId === junction.id);
    const outgoing = model.transitions.filter((t) => t.sourceId === junction.id);
    for (const transition of incoming) {
      diagnostics.push(diagnostic(
        'INITIAL_HAS_INCOMING',
        `Initial pseudostate '${junction.id}' cannot be the target of transition '${transition.id}'.`,
        transition.id,
      ));
    }
    if (outgoing.length > 1) {
      diagnostics.push(diagnostic(
        'INITIAL_MULTIPLE_OUTGOING',
        `Initial pseudostate '${junction.id}' can have at most one outgoing transition (has ${outgoing.length}).`,
        junction.id,
      ));
    }
    for (const transition of outgoing) {
      if (!isTrivialGuard(transition.condition) || transition.trigger !== undefined) {
        diagnostics.push(diagnostic(
          'INITIAL_TRANSITION_GUARDED',
          `The transition '${transition.id}' out of initial pseudostate '${junction.id}' cannot have a guard or a trigger.`,
          transition.id,
        ));
      }
    }
  }
  for (const state of model.states) {
    if (state.isTerminalState !== true) continue;
    for (const transition of model.transitions) {
      if (transition.sourceId === state.id && transition.isInternal !== true && transition.type !== 'internal') {
        diagnostics.push(diagnostic(
          'FINAL_STATE_HAS_OUTGOING',
          `Final state '${state.name}' cannot have the outgoing transition '${transition.id}'.`,
          transition.id,
        ));
      }
    }
  }
  const triggerSymbols = new Set<string>();
  const triggerSymbolTypes = new Map<string, SemanticValueType>();
  for (const variable of model.variables) {
    triggerSymbols.add(variable.id);
    triggerSymbols.add(variable.name);
    const type = valueTypeOf(variable);
    triggerSymbolTypes.set(variable.id, type);
    triggerSymbolTypes.set(variable.name, type);
  }
  // enumerator -> distinct source keys (signal id / operation id), per kind, for TRIGGER_EVENT_NAME_CLASH
  const enumSources = new Map<string, Map<string, string>>();
  for (const transition of model.transitions) {
    const trigger = transition.trigger;
    if (trigger === undefined) continue;
    const missing = trigger.kind === 'signal' ? trigger.signalId
      : trigger.kind === 'call' ? trigger.operationId
      : trigger.expression;
    if (missing === undefined || missing.trim().length === 0) {
      diagnostics.push(diagnostic(
        'TRIGGER_INCOMPLETE',
        `The ${trigger.kind} trigger of transition '${transition.id}' does not name its ${trigger.kind === 'signal' ? 'signal' : trigger.kind === 'call' ? 'operation' : 'expression'}.`,
        transition.id,
      ));
      continue;
    }
    const sourceJunction = model.junctions.find((j) => j.id === transition.sourceId);
    if (!statesById.has(transition.sourceId) && sourceJunction === undefined) continue;
    if (sourceJunction !== undefined) {
      // an initial pseudostate already reports INITIAL_TRANSITION_GUARDED
      if (sourceJunction.type !== 'initial') {
        diagnostics.push(diagnostic(
          'TRIGGER_ON_PSEUDOSTATE',
          `The ${trigger.kind} trigger of transition '${transition.id}' leaves the pseudostate '${sourceJunction.id}'; only the first segment (state to junction) may carry a trigger (UML 2.5.1 §14.5.11).`,
          transition.id,
        ));
      }
      continue;
    }
    if (trigger.kind === 'signal' || trigger.kind === 'call') {
      const resolved = resolveEventName(trigger, options.signalNames);
      if (resolved === undefined) continue;
      if (!resolved.ok) {
        diagnostics.push(diagnostic(
          resolved.code,
          `Transition '${transition.id}': ${resolved.message}`,
          transition.id,
        ));
        continue;
      }
      const enumName = eventEnumName(trigger.kind, resolved.name);
      const key = `${trigger.kind}:${trigger.kind === 'signal' ? (trigger.signalId ?? '').trim() : resolved.name}`;
      if (trigger.kind === 'call' && options.operationSignatures !== undefined
        && resolveCallTriggerOperation(trigger.operationId ?? '', options.operationSignatures).status === 'unknown') {
        diagnostics.push(warning(
          'TRIGGER_CALL_UNKNOWN_OPERATION',
          `Transition '${transition.id}': the call trigger names '${(trigger.operationId ?? '').trim()}', which is not an operation of the state machine's context block.`,
          transition.id,
        ));
      }
      const sources = enumSources.get(enumName) ?? new Map<string, string>();
      if (!sources.has(key)) sources.set(key, transition.id);
      enumSources.set(enumName, sources);
    } else if (trigger.kind === 'change') {
      const inner = unwrapChangeExpression(trigger.expression ?? '');
      let failure: string | null = null;
      if (inner === null) {
        failure = `'${(trigger.expression ?? '').trim()}' is not a when(<Boolean expression>) trigger.`;
      } else {
        try {
          const parsed = parseCondition(inner, triggerSymbols, createStateResolver(model), createLiteralResolver(model.enumTypes),
            functionSignatures(model.functions));
          if (inferExpressionType(parsed, triggerSymbolTypes) !== 'boolean') {
            failure = `'${inner}' is not a Boolean expression.`;
          }
        } catch (error) {
          failure = `'${inner}' is invalid: ${String(error)}`;
        }
      }
      if (failure !== null) {
        diagnostics.push(diagnostic(
          'TRIGGER_CHANGE_MALFORMED',
          `The change trigger of transition '${transition.id}' is malformed: ${failure}`,
          transition.id,
        ));
      }
    } else if (trigger.kind === 'time') {
      if (transition.type === 'after' || transition.type === 'and' || transition.type === 'or' || transition.afterTicks !== null) {
        diagnostics.push(diagnostic(
          'TRIGGER_TIME_CONFLICT',
          `Transition '${transition.id}' has a time trigger and also a legacy after() timer (type '${transition.type}'); use one of them.`,
          transition.id,
        ));
      }
      const parsed = parseTimeTrigger(trigger.expression ?? '', model.tickMs);
      if (!parsed.ok) {
        diagnostics.push(diagnostic(
          parsed.code,
          `The time trigger of transition '${transition.id}': ${parsed.message}`,
          transition.id,
        ));
      }
    }
  }
  for (const [enumName, sources] of enumSources) {
    if (sources.size < 2) continue;
    const keys = [...sources.keys()].map((key) => key.slice(key.indexOf(':') + 1));
    diagnostics.push(diagnostic(
      'TRIGGER_EVENT_NAME_CLASH',
      `The events ${keys.map((key) => `'${key}'`).join(' and ')} map to the same C enumerator ${enumName}.`,
      [...sources.values()][1],
    ));
  }
  return diagnostics;
};

export const validateModelStructure = (
  model: StateMachineModelV4,
): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [
    ...duplicateIds(model.states, 'STATE'),
    ...duplicateIds(model.layers, 'LAYER'),
    ...duplicateIds(model.junctions, 'JUNCTION'),
    ...duplicateIds(model.transitions, 'TRANSITION'),
    ...duplicateIds(model.variables, 'VARIABLE'),
    ...validateIdentifierNamespaces(model),
    ...validateTickPeriod(model),
  ];
  const { stateLayers, junctionLayers } = buildMembership(model);
  diagnostics.push(
    ...validateMembership(model, stateLayers, junctionLayers),
    ...validateHierarchy(model, stateLayers),
    ...validateDecomposition(model),
    ...validateTransitionPaths(model),
    ...validateUnsupported(model),
    ...validateHistory(model, junctionLayers),
    ...validateMappings(model),
    ...validateExpressions(model),
    ...validateInitialValues(model),
    ...validateDataScope(model),
    ...validateArrays(model),
    ...validateFunctions(model, inferExpressionType),
    ...validateXBridges(model),
  );
  return diagnostics;
};
