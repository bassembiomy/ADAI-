import { sha256Hex } from '../../engine/opm/canonicalHash';
import { getTypeBounds } from './smTypedValue';
import { fractionField, fractionOf, roundToFraction } from './smFixedPoint';
import { validateJunctionLoops } from './smLoopValidator';
import { validateFixedDeclarations, validateFixedExpressions } from './smFixedValidator';
import { cDataMemberName, cStateEnumName, cStateIndexSymbol } from './smCIdentifierPolicy';
import type { StateData } from '../../types/sm_types';
import {
  parseActions,
  parseCondition,
  parseInternalTransitions,
  isAssign,
  markIntegerDivision,
  toCIdentifier,
  createStateResolver,
  expressionNodes,
  temporalLimitMs,
  type ExpressionNode,
} from './smExpressions';
import { actionExpressions, annotateElements, parseArrayInitial, usesArrays } from './smArrays';
import { unknownFeaturesOf, unsupportedFeatureMessage } from './smFeatures';
import { createLiteralResolver, enumLiteralValue, isCalibration, isReadOnlyData } from './smData';
import { panelTimerMs } from './smTiming';
import { functionSignatures } from './smFunctions';
import { buildFunction } from './smFunctionBuilder';
import {
  defaultSMVerificationConfig,
  type ModelDiagnostic,
  type SMInvalidInputPolicy,
  type SMVerificationConfig,
  type StateMachineLayerV4,
  type StateMachineModelV4,
  type StateMachineModelV5,
} from './smModel';
import type {
  ResolvedSMVerificationConfig,
  SemanticBuildResult,
  SemanticChangeTrigger,
  SemanticEvent,
  SemanticIOMapping,
  SemanticJunction,
  SemanticLayer,
  SemanticModel,
  SemanticState,
  SemanticTransition,
  SemanticType,
  SemanticVariable,
  SemanticVariableSymbol,
  TraceableElement,
  XBOwnerState,
} from './smSemanticModel';
import { isTrivialGuard } from './smPseudostateRules';
import {
  eventEnumName,
  parseTimeTrigger,
  resolveEventName,
  unwrapChangeExpression,
} from './smEventTriggers';
import { sendSites, validateSends } from './smSends';
import { allStateActions, stateActionLists } from './smStateActions';
import { adaptXBModel } from './xbModelAdapter';
import { buildXBSemanticModel } from './xbSemanticBuilder';
import {
  STATE_MACHINE_XB_TARGET_CAPABILITIES,
  validateModelStructure,
} from './smSemanticValidator';
import { resolveTargetSelection } from '../../engine/hil/hilTypes';

interface HierarchyIndex {
  rootLayerId: string;
  orderedLayerIds: string[];
  orderedStateIds: string[];
  stateById: Map<string, StateData>;
  layerById: Map<string, StateMachineLayerV4>;
  layerByStateId: Map<string, StateMachineLayerV4>;
  parentByStateId: Map<string, string | null>;
  childLayerIdsByStateId: Map<string, string[]>;
}

const byPriorityThenId = (
  left: StateData,
  right: StateData,
): number => left.priority - right.priority || left.id.localeCompare(right.id);

const buildHierarchyIndex = (
  model: StateMachineModelV4 | StateMachineModelV5,
): HierarchyIndex => {
  const stateById = new Map(model.states.map((state) => [state.id, state]));
  const layerById = new Map(model.layers.map((layer) => [layer.id, layer]));
  const layerByStateId = new Map<string, StateMachineLayerV4>();
  const parentByStateId = new Map<string, string | null>();
  const childLayerIdsByStateId = new Map<string, string[]>();

  for (const layer of model.layers) {
    for (const stateId of layer.stateIds) {
      layerByStateId.set(stateId, layer);
      parentByStateId.set(stateId, layer.parentStateId);
    }
    if (layer.parentStateId !== null) {
      const childLayers = childLayerIdsByStateId.get(layer.parentStateId) ?? [];
      childLayers.push(layer.id);
      childLayerIdsByStateId.set(layer.parentStateId, childLayers);
    }
  }
  for (const childLayers of childLayerIdsByStateId.values()) {
    childLayers.sort((left, right) => left.localeCompare(right));
  }

  const rootLayer = model.layers.find((layer) => layer.parentStateId === null)!;
  const orderedLayerIds: string[] = [];
  const orderedStateIds: string[] = [];
  const visitedLayers = new Set<string>();

  const visitLayer = (layerId: string): void => {
    if (visitedLayers.has(layerId)) return;
    visitedLayers.add(layerId);
    orderedLayerIds.push(layerId);
    const layer = layerById.get(layerId)!;
    const children = layer.stateIds
      .map((id) => stateById.get(id)!)
      .sort(byPriorityThenId);
    for (const child of children) {
      orderedStateIds.push(child.id);
      for (const childLayerId of childLayerIdsByStateId.get(child.id) ?? []) {
        visitLayer(childLayerId);
      }
    }
  };
  visitLayer(rootLayer.id);

  return {
    rootLayerId: rootLayer.id,
    orderedLayerIds,
    orderedStateIds,
    stateById,
    layerById,
    layerByStateId,
    parentByStateId,
    childLayerIdsByStateId,
  };
};

const allocateActiveSlots = (
  hierarchy: HierarchyIndex,
): Map<string, number | null> => {
  const slots = new Map<string, number | null>();
  let nextSlot = 0;
  for (const layerId of hierarchy.orderedLayerIds) {
    const layer = hierarchy.layerById.get(layerId)!;
    if (layer.decomposition === 'OR' && layer.stateIds.length > 0) {
      slots.set(layerId, nextSlot);
      nextSlot += 1;
    } else {
      slots.set(layerId, null);
    }
  }
  return slots;
};

const ancestorsFromSelf = (
  stateId: string,
  parentByStateId: ReadonlyMap<string, string | null>,
): string[] => {
  const ancestors: string[] = [];
  let current: string | null = stateId;
  while (current !== null) {
    ancestors.push(current);
    current = parentByStateId.get(current) ?? null;
  }
  return ancestors;
};

const isDescendant = (
  candidateId: string,
  ancestorId: string,
  parentByStateId: ReadonlyMap<string, string | null>,
): boolean => {
  let current = parentByStateId.get(candidateId) ?? null;
  while (current !== null) {
    if (current === ancestorId) return true;
    current = parentByStateId.get(current) ?? null;
  }
  return false;
};

const transitionPaths = (
  sourceId: string,
  targetId: string,
  kind: SemanticTransition['kind'],
  parentByStateId: ReadonlyMap<string, string | null>,
): Pick<SemanticTransition, 'exitStateIds' | 'entryStateIds' | 'lcaStateId' | 'transitionKind'> => {
  if (kind === 'internal-action') {
    return { exitStateIds: [], entryStateIds: [], lcaStateId: sourceId, transitionKind: 'internal' };
  }
  if (kind === 'external-self') {
    return { exitStateIds: [sourceId], entryStateIds: [targetId], lcaStateId: parentByStateId.get(sourceId) ?? null, transitionKind: 'external' };
  }

  const sourceAncestors = ancestorsFromSelf(sourceId, parentByStateId);
  const targetAncestors = ancestorsFromSelf(targetId, parentByStateId);
  const targetSet = new Set(targetAncestors);
  const lca = sourceAncestors.find((id) => targetSet.has(id)) ?? null;
  const transitionKind: SemanticTransition['transitionKind'] = (kind as any) === 'local' ? 'local' : 'external';

  if (kind === 'outer' && lca === sourceId) {
    const descendants = targetAncestors
      .slice(0, targetAncestors.indexOf(sourceId))
      .reverse();
    return {
      exitStateIds: [sourceId],
      entryStateIds: [sourceId, ...descendants],
      lcaStateId: lca,
      transitionKind,
    };
  }
  const exitStateIds = sourceAncestors.slice(
    0,
    lca === null ? sourceAncestors.length : sourceAncestors.indexOf(lca),
  );
  const targetToLca = targetAncestors.slice(
    0,
    lca === null ? targetAncestors.length : targetAncestors.indexOf(lca),
  );
  return {
    exitStateIds,
    entryStateIds: targetToLca.reverse(),
    lcaStateId: lca,
    transitionKind,
  };
};

const classifyTransition = (
  sourceId: string,
  targetId: string,
  isInternal: boolean,
  parentByStateId: ReadonlyMap<string, string | null>,
): SemanticTransition['kind'] => {
  if (isInternal && sourceId === targetId) return 'internal-action';
  if (isInternal && isDescendant(targetId, sourceId, parentByStateId)) {
    return 'inner';
  }
  if (sourceId === targetId) return 'external-self';
  return 'outer';
};

const normalizeTriggerMode = (
  type: 'condition' | 'after' | 'and' | 'or' | 'internal',
): SemanticTransition['triggerMode'] =>
  type === 'internal' ? 'condition' : type;

const conditionActionsOf = (
  source: string,
  symbols: Parameters<typeof parseActions>[1],
  resolveState: Parameters<typeof parseActions>[2],
  resolveLiteral: Parameters<typeof parseActions>[3],
  signatures: Parameters<typeof parseActions>[4],
): Pick<SemanticTransition, 'conditionActions' | 'conditionActionSource'> => {
  const conditionActions = parseActions(source, symbols, resolveState, resolveLiteral, signatures);
  return conditionActions.length === 0 ? {} : { conditionActions, conditionActionSource: source };
};

const parseInitialValue = (
  type: SemanticVariable['type'],
  source: string,
  fallback: number | boolean,
): number | boolean => {
  if (type === 'bool') {
    if (source.trim().toLowerCase() === 'true' || source.trim() === '1') return true;
    if (source.trim().toLowerCase() === 'false' || source.trim() === '0') return false;
    return Boolean(fallback);
  }
  const parsed = Number(source.replace(/[uUlLfF]+$/, ''));
  return Number.isFinite(parsed) ? parsed : fallback;
};

const roundedInitial = (value: number | boolean, fraction: number): number | boolean =>
  (typeof value === 'number' ? roundToFraction(value, fraction) : value);

const deepFreeze = <T>(value: T, seen = new WeakSet<object>()): T => {
  if (value === null || typeof value !== 'object') return value;
  const object = value as object;
  if (seen.has(object)) return value;
  seen.add(object);
  for (const child of Object.values(object)) {
    deepFreeze(child, seen);
  }
  return Object.freeze(value);
};

export const freezeSemanticModel = (
  model: SemanticModel,
): SemanticModel => deepFreeze(model);

/** JSON with sorted object keys, so that the text does not depend on insertion order. */
const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value instanceof Map) return canonicalJson(Object.fromEntries(value));
  if (value instanceof Set) return canonicalJson([...value]);
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};

/**
 * SHA-256 of the behaviour of the model: the IR without trace links and without the settings that only steer
 * verification tools. Layout never enters the IR.
 */
export const computeSemanticModelHash = (ir: SemanticModel): string => {
  const { modelHash: _hash, traceableElements: _trace, verification, ...behaviour } = ir;
  const { tickToleranceMs, timerPolicy, resetPolicy, watchdogAfterCriticalFault, invalidInputPolicies } = verification;
  return sha256Hex(canonicalJson({
    ...behaviour,
    policies: { tickToleranceMs, timerPolicy, resetPolicy, watchdogAfterCriticalFault, invalidInputPolicies },
  }));
};

export const resolveVerificationConfig = (
  config: Partial<SMVerificationConfig> = {},
): ResolvedSMVerificationConfig => {
  const defaults = defaultSMVerificationConfig();
  return {
    cStandard: config.cStandard ?? defaults.cStandard,
    tickToleranceMs: config.tickToleranceMs ?? defaults.tickToleranceMs,
    timerPolicy: config.timerPolicy ?? defaults.timerPolicy,
    resetPolicy: config.resetPolicy ?? defaults.resetPolicy,
    watchdogAfterCriticalFault: config.watchdogAfterCriticalFault ?? defaults.watchdogAfterCriticalFault,
    statementCoverageTarget: config.statementCoverageTarget ?? defaults.statementCoverageTarget,
    branchCoverageTarget: config.branchCoverageTarget ?? defaults.branchCoverageTarget,
    requireMcdc: config.requireMcdc ?? defaults.requireMcdc,
    repeatedExecutionCycles: config.repeatedExecutionCycles ?? defaults.repeatedExecutionCycles,
    staticAnalysisToolId: config.staticAnalysisToolId ?? defaults.staticAnalysisToolId,
    misraToolId: config.misraToolId ?? defaults.misraToolId,
    targetId: config.targetId ?? defaults.targetId,
    invalidInputPolicies: Object.freeze({ ...(config.invalidInputPolicies ?? {}) }),
  };
};

export const validateVerificationConfig = (
  model: StateMachineModelV5 | StateMachineModelV4,
): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  const rawVerification = (model as Partial<StateMachineModelV5>).verification;
  const verification: SMVerificationConfig = {
    ...defaultSMVerificationConfig(),
    ...(rawVerification ?? {}),
  };

  if (
    typeof verification.tickToleranceMs !== 'number'
    || !Number.isInteger(verification.tickToleranceMs)
    || verification.tickToleranceMs < 0
  ) {
    diagnostics.push({
      code: 'SM_VERIFY_TOLERANCE_INVALID',
      message: `Verification tick tolerance '${verification.tickToleranceMs}' must be an integer >= 0.`,
      severity: 'error',
    });
  }

  if (
    typeof verification.statementCoverageTarget !== 'number'
    || !Number.isFinite(verification.statementCoverageTarget)
    || verification.statementCoverageTarget < 0
    || verification.statementCoverageTarget > 100
    || typeof verification.branchCoverageTarget !== 'number'
    || !Number.isFinite(verification.branchCoverageTarget)
    || verification.branchCoverageTarget < 0
    || verification.branchCoverageTarget > 100
  ) {
    diagnostics.push({
      code: 'SM_VERIFY_COVERAGE_INVALID',
      message: `Verification coverage targets must be between 0 and 100 (statement: ${verification.statementCoverageTarget}, branch: ${verification.branchCoverageTarget}).`,
      severity: 'error',
    });
  }

  if (
    typeof verification.repeatedExecutionCycles !== 'number'
    || !Number.isInteger(verification.repeatedExecutionCycles)
    || verification.repeatedExecutionCycles < 1
    || verification.repeatedExecutionCycles > 10_000_000
  ) {
    diagnostics.push({
      code: 'SM_VERIFY_CYCLES_INVALID',
      message: `Verification repeated execution cycles '${verification.repeatedExecutionCycles}' must be an integer between 1 and 10,000,000.`,
      severity: 'error',
    });
  }

  if (model.hilConfig?.mappings) {
    const validPolicies = new Set<SMInvalidInputPolicy>(['clamp', 'reject', 'default', 'diagnostic-fault']);
    for (const mapping of model.hilConfig.mappings) {
      if (mapping.direction === 'read') {
        const policy = verification.invalidInputPolicies?.[mapping.id]
          ?? verification.invalidInputPolicies?.[mapping.channelId]
          ?? verification.invalidInputPolicies?.[mapping.adiaVarId];
        if (!policy || !validPolicies.has(policy)) {
          diagnostics.push({
            code: 'SM_VERIFY_INPUT_POLICY_MISSING',
            message: `Input mapping '${mapping.id}' is missing a valid invalid-input policy.`,
            elementId: mapping.id,
            severity: 'error',
          });
        }
      }
    }
  }

  if (verification.targetId !== null && model.hilConfig) {
    const hilTargetId = resolveTargetSelection(model.hilConfig)?.targetId ?? null;
    if (hilTargetId !== null && verification.targetId !== hilTargetId) {
      diagnostics.push({
        code: 'SM_VERIFY_TARGET_MISMATCH',
        message: `Verification target '${verification.targetId}' does not match HIL target '${hilTargetId}'.`,
        severity: 'error',
      });
    }
  }

  return diagnostics;
};

export const buildSemanticModel = (
  model: StateMachineModelV4 | StateMachineModelV5,
  options?: {
    requirementLinks?: ReadonlyMap<string, readonly string[]>;
    /** SysML Signal id -> name; resolves signal triggers to SM_EVT_SIG_<NAME>. */
    signalNames?: ReadonlyMap<string, string>;
  },
): SemanticBuildResult => {
  const unknown = unknownFeaturesOf(model);
  if (unknown.length > 0) {
    return { diagnostics: [{ code: 'FEATURE_NOT_SUPPORTED', message: unsupportedFeatureMessage(unknown), severity: 'error' }] };
  }
  const diagnostics = validateModelStructure(model as StateMachineModelV4);
  diagnostics.push(...validateVerificationConfig(model));
  if (diagnostics.some((item) => item.severity === 'error')) {
    return { diagnostics };
  }

  const codegenModel: StateMachineModelV4 | StateMachineModelV5 = {
    ...model,
    layers: model.layers.filter((layer) =>
      layer.parentStateId === null
      || layer.stateIds.length > 0
      || layer.junctionIds.length > 0
      || layer.transitionIds.length > 0),
  };
  const hierarchy = buildHierarchyIndex(codegenModel);
  const slots = allocateActiveSlots(hierarchy);
  const activityIndexByStateId = new Map(
    hierarchy.orderedStateIds.map((id, index) => [id, index]),
  );
  const symbols = new Map<string, { id: string; cName: string }>();
  for (const variable of model.variables) {
    const cName = cDataMemberName(variable.name);
    const symbol = { id: variable.id, cName };
    symbols.set(variable.id, symbol);
    symbols.set(variable.name, symbol);
  }

  const resolveState = createStateResolver(codegenModel);
  const resolveLiteral = createLiteralResolver(model.enumTypes);
  const signatures = functionSignatures(model.functions);
  const states: Record<string, SemanticState> = {};
  for (const stateId of hierarchy.orderedStateIds) {
    const state = hierarchy.stateById.get(stateId)!;
    const containingLayer = hierarchy.layerByStateId.get(state.id)!;
    const parentStateId = hierarchy.parentByStateId.get(state.id) ?? null;
    states[state.id] = {
      id: state.id,
      name: state.name,
      entrySource: state.entry,
      duringSource: state.during,
      exitSource: state.exit,
      enumName: cStateEnumName(state.id),
      parentStateId,
      layerId: containingLayer.id,
      depth: ancestorsFromSelf(state.id, hierarchy.parentByStateId).length - 1,
      priority: state.priority,
      activeSlot: slots.get(containingLayer.id) ?? -1,
      activityIndex: activityIndexByStateId.get(state.id)!,
      terminal: state.isTerminalState === true || state.isTerminal === true,
      ancestorStateIds: ancestorsFromSelf(
        state.id,
        hierarchy.parentByStateId,
      ).slice(1),
      childLayerIds: [...(hierarchy.childLayerIdsByStateId.get(state.id) ?? [])],
      internalTransitionIds: [],
      entryActions: parseActions(state.entry, symbols, resolveState, resolveLiteral, signatures),
      duringActions: parseActions(state.during, symbols, resolveState, resolveLiteral, signatures),
      exitActions: parseActions(state.exit, symbols, resolveState, resolveLiteral, signatures),
      xBridges: null,
    };
  }

  const transitionById = new Map(
    model.transitions.map((transition) => [transition.id, transition]),
  );
  const layerIdByJunctionId = new Map<string, string>();
  for (const layer of codegenModel.layers) {
    for (const junctionId of layer.junctionIds) {
      layerIdByJunctionId.set(junctionId, layer.id);
    }
  }
  const transitionOrder = [...model.transitions].sort((left, right) =>
    left.order - right.order || left.id.localeCompare(right.id));

  const layers: Record<string, SemanticLayer> = {};
  for (const layerId of hierarchy.orderedLayerIds) {
    const layer = hierarchy.layerById.get(layerId)!;
    const children = layer.stateIds
      .map((id) => hierarchy.stateById.get(id)!)
      .sort(byPriorityThenId)
      .map((state) => state.id);
    layers[layer.id] = {
      id: layer.id,
      name: layer.name,
      parentStateId: layer.parentStateId,
      decomposition: layer.decomposition,
      children,
      transitionIds: layer.transitionIds
        .map((id) => transitionById.get(id))
        .filter((transition): transition is NonNullable<typeof transition> =>
          transition !== undefined)
        .sort((left, right) =>
          left.order - right.order || left.id.localeCompare(right.id))
        .map((transition) => transition.id),
      junctionIds: [...layer.junctionIds].sort((left, right) =>
        left.localeCompare(right)),
      activeSlot: slots.get(layer.id) ?? null,
      defaultEntryId: layer.decomposition === 'OR'
        ? (
          layer.stateIds.find((id) => hierarchy.stateById.get(id)?.autostart)
          ?? layer.junctionIds.find((id) =>
            model.junctions.find((junction) => junction.id === id)?.autostart)
          ?? null
        )
        : null,
      defaultEntryKind: layer.decomposition === 'OR'
        ? (
          layer.stateIds.some((id) => hierarchy.stateById.get(id)?.autostart)
            ? 'state'
            : 'junction'
        )
        : null,
    };
  }

  const stateIds = new Set(model.states.map((state) => state.id));
  const junctionIds = new Set(model.junctions.map((junction) => junction.id));
  const historyJunctionByOwnerStateId = new Map(
    model.junctions
      .filter((junction) =>
        junction.type === 'history' || junction.type === 'deep-history')
      .map((junction) => {
        const layerId = layerIdByJunctionId.get(junction.id)!;
        return [layers[layerId].parentStateId!, junction] as const;
      }),
  );
  const transitions: Record<string, SemanticTransition> = {};
  const transitionsBySource: Record<string, string[]> = {};
  for (const stateId of hierarchy.orderedStateIds) {
    transitionsBySource[stateId] = [];
  }
  for (const junctionId of [...junctionIds].sort((left, right) =>
    left.localeCompare(right))) {
    transitionsBySource[junctionId] = [];
  }
  const events = new Map<string, SemanticEvent>();
  const changeTriggers: SemanticChangeTrigger[] = [];
  for (const transition of transitionOrder) {
    const sourceIsState = stateIds.has(transition.sourceId);
    const destinationIsState = stateIds.has(transition.targetId);
    const isInternal = transition.isInternal === true || transition.type === 'internal';
    const kind = sourceIsState && destinationIsState
      ? classifyTransition(
        transition.sourceId,
        transition.targetId,
        isInternal,
        hierarchy.parentByStateId,
      )
      : sourceIsState && isInternal
        ? 'inner'
      : 'outer';
    const paths = sourceIsState && destinationIsState
      ? transitionPaths(
        transition.sourceId,
        transition.targetId,
        kind,
        hierarchy.parentByStateId,
      )
      : { exitStateIds: [], entryStateIds: [], lcaStateId: null, transitionKind: 'external' as const };

    // Executable triggers (plan 2026-12-13): malformed triggers are reported by validatePseudostates, not here.
    const trigger = transition.trigger;
    let eventEnum: string | undefined;
    let changeIndex: number | undefined;
    let temporal: { kind: 'after' | 'at'; thresholdMs: number } | undefined;
    if (trigger !== undefined) {
      if (trigger.kind === 'signal' || trigger.kind === 'call') {
        const resolved = resolveEventName(trigger, options?.signalNames);
        if (resolved?.ok === true) {
          eventEnum = eventEnumName(trigger.kind, resolved.name);
          if (!events.has(eventEnum)) {
            events.set(eventEnum, { enumName: eventEnum, kind: trigger.kind, sourceName: resolved.name });
          }
        }
      } else if (trigger.kind === 'change') {
        const inner = unwrapChangeExpression(trigger.expression ?? '');
        if (inner !== null) {
          try {
            changeTriggers.push({ transitionId: transition.id, expression: parseCondition(inner, symbols, resolveState, resolveLiteral, signatures) });
            changeIndex = changeTriggers.length - 1;
          } catch {
            // reported as TRIGGER_CHANGE_MALFORMED by the validator
          }
        }
      } else if (
        trigger.kind === 'time'
        && transition.afterTicks === null
        && (transition.type === 'condition' || transition.type === 'internal')
      ) {
        const parsed = parseTimeTrigger(trigger.expression ?? '', model.tickMs);
        if (parsed.ok) temporal = { kind: parsed.kind, thresholdMs: parsed.thresholdMs };
      }
    }

    // The panel's timer operator and unit; a number in ticks keeps its old meaning.
    const unit = transition.temporalUnit ?? 'tick';
    const panelMs = transition.afterTicks === null ? null : panelTimerMs(transition.afterTicks, unit, model.tickMs);
    const operator = transition.temporalOperator ?? 'after';

    transitions[transition.id] = {
      id: transition.id,
      guardSource: transition.condition,
      actionSource: transition.action,
      sourceStateId: transition.sourceId,
      destinationStateId: transition.targetId,
      kind,
      priority: transition.order,
      triggerMode: temporal !== undefined
        ? (isTrivialGuard(transition.condition) ? 'after' : 'and')
        : normalizeTriggerMode(transition.type),
      afterTicks: temporal !== undefined
        ? temporal.thresholdMs / model.tickMs
        : panelMs === null || unit === 'tick' ? transition.afterTicks : panelMs / model.tickMs,
      temporalThresholdMs: temporal !== undefined ? temporal.thresholdMs : panelMs,
      sourceKind: sourceIsState ? 'state' : 'junction',
      destinationKind: destinationIsState ? 'state' : 'junction',
      guard: parseCondition(transition.condition, symbols, resolveState, resolveLiteral, signatures),
      actions: parseActions(transition.action, symbols, resolveState, resolveLiteral, signatures),
      ...conditionActionsOf(transition.conditionAction ?? '', symbols, resolveState, resolveLiteral, signatures),
      ...paths,
      routes: [],
      ...(transition.trigger !== undefined ? { trigger: { ...transition.trigger } } : {}),
      ...(eventEnum !== undefined ? { eventEnum } : {}),
      ...(changeIndex !== undefined ? { changeIndex } : {}),
      ...(temporal?.kind === 'at' ? { temporalComparison: 'eq' as const } : {}),
      ...(temporal === undefined && panelMs !== null && operator !== 'after' && normalizeTriggerMode(transition.type) !== 'condition'
        ? { temporalComparison: operator === 'before' ? 'lt' as const : 'every' as const }
        : {}),
    };
    transitionsBySource[transition.sourceId].push(transition.id);
  }
  for (const stateId of hierarchy.orderedStateIds) {
    const items = hierarchy.stateById.get(stateId)!.eventActions ?? [];
    if (items.length === 0) continue;
    states[stateId].eventActions = items.map((item) => {
      const signalId = (item.signalId ?? '').trim();
      const sourceName = options?.signalNames?.get(signalId) ?? signalId;
      const enumName = eventEnumName('signal', sourceName);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(sourceName)) {
        diagnostics.push({
          code: 'EVENT_ACTION_EVENT', elementId: stateId, severity: 'error',
          message: `An event action of state '${states[stateId].name}' does not name an event (letters, digits and '_').`,
        });
      } else if (states[stateId].terminal) {
        diagnostics.push({
          code: 'EVENT_ACTION_TERMINAL', elementId: stateId, severity: 'error',
          message: `State '${states[stateId].name}' is terminal and is never executed: its event action cannot run.`,
        });
      } else if (!events.has(enumName)) {
        events.set(enumName, { enumName, kind: 'signal', sourceName });
      }
      return {
        eventEnum: enumName,
        actionSource: item.action,
        actions: parseActions(item.action, symbols, resolveState, resolveLiteral, signatures),
      };
    });
  }
  for (const stateId of hierarchy.orderedStateIds) {
    const state = hierarchy.stateById.get(stateId)!;
    const internalTransitions = parseInternalTransitions(
      state.internalTransitions ?? '',
      symbols,
      resolveState,
      resolveLiteral,
      signatures,
    );
    internalTransitions.forEach((internal, index) => {
      const id = `$internal_${state.id}_${index}`;
      transitions[id] = {
        id,
        guardSource: '',
        actionSource: '',
        sourceStateId: state.id,
        destinationStateId: state.id,
        kind: 'internal-action',
        transitionKind: 'internal',
        lcaStateId: state.id,
        priority: 1000 + index,
        triggerMode: internal.triggerMode,
        afterTicks: internal.afterTicks,
        temporalThresholdMs: internal.afterTicks === null
          ? null
          : internal.afterTicks * model.tickMs,
        sourceKind: 'state',
        destinationKind: 'state',
        guard: internal.guard,
        actions: internal.actions,
        exitStateIds: [],
        entryStateIds: [],
        routes: [],
      };
      transitionsBySource[state.id].push(id);
      states[state.id].internalTransitionIds.push(id);
    });
  }

  const collectCompleteRoutes = (
    rootTransition: SemanticTransition,
    transitionId: string,
    path: string[],
    visitedJunctions: ReadonlySet<string>,
  ): SemanticTransition['routes'] => {
    const transition = transitions[transitionId];
    const transitionIds = [...path, transitionId];
    if (transition.destinationKind === 'state') {
      const ownedHistory = historyJunctionByOwnerStateId.get(
        transition.destinationStateId,
      );
      const routePaths = transitionPaths(
        rootTransition.sourceStateId,
        transition.destinationStateId,
        rootTransition.kind,
        hierarchy.parentByStateId,
      );
      return [{
        transitionIds,
        destinationKind: ownedHistory === undefined ? 'state' : 'history',
        destinationStateId: transition.destinationStateId,
        destinationJunctionId: ownedHistory?.id ?? null,
        exitStateIds: routePaths.exitStateIds,
        entryStateIds: routePaths.entryStateIds,
      }];
    }
    const destinationJunction = model.junctions.find(
      (junction) => junction.id === transition.destinationStateId,
    );
    if (
      destinationJunction?.type === 'history'
      || destinationJunction?.type === 'deep-history'
    ) {
      const ownerLayerId = layerIdByJunctionId.get(destinationJunction.id);
      const ownerStateId = ownerLayerId === undefined
        ? null
        : layers[ownerLayerId]?.parentStateId ?? null;
      const routePaths = ownerStateId === null
        ? { exitStateIds: [], entryStateIds: [] }
        : transitionPaths(
          rootTransition.sourceStateId,
          ownerStateId,
          rootTransition.kind,
          hierarchy.parentByStateId,
        );
      return [{
        transitionIds,
        destinationKind: 'history',
        destinationStateId: null,
        destinationJunctionId: destinationJunction.id,
        exitStateIds: routePaths.exitStateIds,
        entryStateIds: routePaths.entryStateIds,
      }];
    }
    if (visitedJunctions.has(transition.destinationStateId)) return [];
    const nextVisited = new Set(visitedJunctions);
    nextVisited.add(transition.destinationStateId);
    return (transitionsBySource[transition.destinationStateId] ?? [])
      .flatMap((nextTransitionId) =>
        collectCompleteRoutes(
          rootTransition,
          nextTransitionId,
          transitionIds,
          nextVisited,
        ));
  };

  for (const transition of Object.values(transitions)) {
    if (transition.sourceKind !== 'state') continue;
    transition.routes = collectCompleteRoutes(
      transition,
      transition.id,
      [],
      new Set(),
    );
    if (transition.destinationKind === 'junction' && transition.routes.length === 1) {
      transition.exitStateIds = [...transition.routes[0].exitStateIds];
      transition.entryStateIds = [...transition.routes[0].entryStateIds];
    }
  }

  const junctions: Record<string, SemanticJunction> = {};
  for (const junction of [...model.junctions].sort((left, right) =>
    left.id.localeCompare(right.id))) {
    junctions[junction.id] = {
      id: junction.id,
      layerId: layerIdByJunctionId.get(junction.id)!,
      kind: junction.type === 'history' || junction.type === 'deep-history' ? junction.type : 'junction',
      outgoingTransitionIds: [...(transitionsBySource[junction.id] ?? [])],
    };
  }

  const variables: Record<string, SemanticVariable> = {};
  const variableSymbols = new Map<string, SemanticVariableSymbol>();
  for (const variable of [...model.variables].sort((left, right) =>
    left.id.localeCompare(right.id))) {
    const cIdentifier = cDataMemberName(variable.name);
    let semanticType: SemanticType = 'float64';
    let cType = 'double';
    switch (variable.type as string) {
      case 'bool': case 'boolean': semanticType = 'boolean'; cType = 'bool'; break;
      case 'int8': semanticType = 'int8'; cType = 'int8_t'; break;
      case 'uint8': semanticType = 'uint8'; cType = 'uint8_t'; break;
      case 'int16': semanticType = 'int16'; cType = 'int16_t'; break;
      case 'uint16': semanticType = 'uint16'; cType = 'uint16_t'; break;
      case 'int32': case 'int': semanticType = 'int32'; cType = 'int32_t'; break;
      case 'uint32': case 'uint': semanticType = 'uint32'; cType = 'uint32_t'; break;
      case 'float': case 'single': case 'float32': semanticType = 'float32'; cType = 'float'; break;
      case 'double': case 'float64': default: semanticType = 'float64'; cType = 'double'; break;
    }
    const varSymbol: SemanticVariableSymbol = {
      id: variable.id,
      modelName: variable.name,
      cIdentifier,
      semanticType,
      cType,
    };
    variableSymbols.set(variable.id, varSymbol);
    if (!variableSymbols.has(variable.name)) {
      variableSymbols.set(variable.name, varSymbol);
    }

    const elements = variable.size === undefined ? undefined
      : parseArrayInitial(variable.initialValue, variable.size, variable.type)
        ?.map((value) => (variable.type === 'bool' ? value !== 0 : roundToFraction(value, fractionOf(variable))));
    variables[variable.id] = {
      id: variable.id,
      name: variable.name,
      cName: cIdentifier,
      type: variable.type,
      overflowPolicy: variable.overflowPolicy ?? 'saturate',
      initialValue: elements?.[0] ?? enumLiteralValue(variable.initialValue, model.enumTypes) ?? roundedInitial(parseInitialValue(
        variable.type,
        variable.initialValue,
        variable.currentValue,
      ), fractionOf(variable)),
      ...fractionField(variable),
      ...(variable.size === undefined ? {} : { dimensions: [...variable.size], initialElements: elements ?? [] }),
      ...(variable.scope === undefined ? {} : { scope: variable.scope }),
      ...(variable.minimum === undefined ? {} : { minimum: variable.minimum }),
      ...(variable.maximum === undefined ? {} : { maximum: variable.maximum }),
      ...(variable.unit ? { unit: variable.unit } : {}),
      ...(variable.description ? { description: variable.description } : {}),
      ...(variable.enumType === undefined ? {} : { enumType: variable.enumType }),
    };
  }

  const stateSymbols = new Map<string, XBOwnerState>();
  for (let idx = 0; idx < hierarchy.orderedStateIds.length; idx++) {
    const sId = hierarchy.orderedStateIds[idx];
    const sourceState = hierarchy.stateById.get(sId)!;
    stateSymbols.set(sId, {
      stateId: sourceState.id,
      stateName: sourceState.name,
      cIndexSymbol: cStateIndexSymbol(`SM_ST_${toCIdentifier(sourceState.id).toUpperCase()}`),
      numericIndex: idx,
    });
  }

  for (const stateId of hierarchy.orderedStateIds) {
    const sourceState = hierarchy.stateById.get(stateId)!;
    if (sourceState.isXBridges !== true) continue;
    const adapted = adaptXBModel(sourceState.xBridgesModel);
    if (adapted.model === null) {
      diagnostics.push(...adapted.diagnostics.map((item) => ({
        ...item,
        message: `State '${stateId}': ${item.message}`,
        elementId: item.elementId ?? stateId,
      })));
      continue;
    }
    const result = buildXBSemanticModel({
      stateId,
      ownerState: stateSymbols.get(stateId),
      variableSymbols,
      model: adapted.model,
      variables,
      target: STATE_MACHINE_XB_TARGET_CAPABILITIES,
      baseTickMs: model.tickMs,
    });

    diagnostics.push(...result.diagnostics.map((item) => ({
      ...item,
      message: `State '${stateId}': ${item.message}`,
      elementId: item.elementId ?? stateId,
    })));
    states[stateId].xBridges = result.ir ?? null;
  }
  if (diagnostics.some((item) => item.severity === 'error')) {
    return { diagnostics, variableSymbols, stateSymbols };
  }

  // An X-Bridges block writes its mapped variables and reads them from the instance data.
  for (const state of Object.values(states)) {
    for (const mapping of state.xBridges?.mappings ?? []) {
      const variable = variables[mapping.variableId];
      if (variable === undefined) continue;
      const refusal = variable.dimensions !== undefined ? 'is an array'
        : variable.enumType !== undefined ? 'is an enumeration'
        : fractionOf(variable) > 0 ? 'is fixed point'
        : isCalibration(variable) ? `is a ${variable.scope}`
          : mapping.direction === 'out' && isReadOnlyData(variable) ? `is an ${variable.scope}, which a chart never writes`
            : mapping.direction === 'out' && (variable.minimum !== undefined || variable.maximum !== undefined)
              ? 'has a range, which a block output does not check' : null;
      if (refusal !== null) {
        diagnostics.push({
          code: 'XB_MAPPING_DATA_SCOPE', elementId: state.id, severity: 'error',
          message: `State '${state.id}': the X-Bridges mapping of '${variable.name}' is not supported: it ${refusal}.`,
        });
      }
    }
  }
  if (diagnostics.some((item) => item.severity === 'error')) {
    return { diagnostics, variableSymbols, stateSymbols };
  }

  const variableIdByReference = new Map<string, string>();
  for (const variable of model.variables) {
    variableIdByReference.set(variable.id, variable.id);
    variableIdByReference.set(variable.name, variable.id);
  }
  const channelById = new Map(
    (model.hilConfig?.channels ?? []).map((channel) => [channel.id, channel]),
  );
  const ioMappings: SemanticIOMapping[] = (model.hilConfig?.mappings ?? [])
    .map((mapping) => ({
      id: mapping.id,
      variableId: variableIdByReference.get(mapping.adiaVarId)!,
      channelId: mapping.channelId,
      channelDataType: channelById.get(mapping.channelId)?.dataType ?? 'bool',
      direction: mapping.direction,
      conversionExpression: mapping.conversionExpr?.trim()
        ? parseCondition(mapping.conversionExpr, new Set(['x']))
        : null,
      safeValue: mapping.safeValue ?? null,
      ...(Number.isFinite(channelById.get(mapping.channelId)?.rangeMin)
        ? { channelRangeMin: channelById.get(mapping.channelId)!.rangeMin } : {}),
      ...(Number.isFinite(channelById.get(mapping.channelId)?.rangeMax)
        ? { channelRangeMax: channelById.get(mapping.channelId)!.rangeMax } : {}),
    }))
    .sort((left, right) => left.id.localeCompare(right.id));

  const enumTypes = (model.enumTypes?.length ?? 0) > 0 ? model.enumTypes : undefined;

  const isInteger = (name: string): boolean => variables[name] !== undefined && getTypeBounds(variables[name].type) !== null
    && fractionOf(variables[name]) === 0;
  const actionLists = [
    ...Object.values(states).flatMap(stateActionLists),
    ...Object.values(transitions).map((transition) => transition.actions),
    ...Object.values(transitions).map((transition) => transition.conditionActions ?? []),
  ];
  for (const action of actionLists.flat()) actionExpressions(action).forEach((value) => markIntegerDivision(value, isInteger));
  for (const transition of Object.values(transitions)) markIntegerDivision(transition.guard, isInteger);
  for (const change of changeTriggers) markIntegerDivision(change.expression, isInteger);
  // Conversions: `x` is the variable on an output; on an input it is the channel value, which the MCAL reads as real.
  for (const mapping of ioMappings) {
    if (mapping.conversionExpression === null) continue;
    markIntegerDivision(mapping.conversionExpression, () => mapping.direction === 'write' && isInteger(mapping.variableId));
  }

  if (usesArrays({ variables })) {
    [...actionLists.flat().flatMap(actionExpressions), ...Object.values(transitions).map((transition) => transition.guard),
      ...changeTriggers.map((change) => change.expression)].forEach((value) => annotateElements(value, variables));
  }

  // Time limits of the temporal operators in milliseconds, then the counters and samples they need.
  const nodesOf = (actions: SemanticState['entryActions'], guard?: ExpressionNode): ExpressionNode[] => [
    ...(guard === undefined ? [] : expressionNodes(guard)),
    ...actions.flatMap(actionExpressions).flatMap((value) => expressionNodes(value)),
  ];
  const allNodes = [
    ...Object.values(states).flatMap((state) => nodesOf(allStateActions(state))),
    ...Object.values(transitions).flatMap((transition) => nodesOf(
      [...transition.actions, ...(transition.conditionActions ?? [])], transition.guard)),
    ...changeTriggers.flatMap((change) => expressionNodes(change.expression)),
  ];
  for (const node of allNodes) {
    if (node.kind === 'temporal' && node.amount !== undefined) node.limitMs = temporalLimitMs(node, model.tickMs);
  }
  const watchedVariables = [...new Set(allNodes.flatMap((node) => (node.kind === 'changed' ? [node.name] : [])))].sort();

  const everyCounters = hierarchy.orderedStateIds.flatMap((stateId) => {
    const state = states[stateId];
    const periods = new Set<number>();
    const collect = (nodes: ExpressionNode[]): void => {
      for (const node of nodes) {
        if (node.kind === 'temporal' && node.operator === 'every') periods.add(node.limitMs! / model.tickMs);
      }
    };
    collect(nodesOf(allStateActions(state)));
    const reached = new Set(transitionsBySource[stateId]);
    for (const id of reached) {
      const next = transitions[id];
      if (next.conditionActions !== undefined || next.destinationKind === 'junction') {
        collect(nodesOf(next.conditionActions ?? [], next.guard));
      }
      if (next.destinationKind === 'junction') {
        (transitionsBySource[next.destinationStateId] ?? []).forEach((segmentId) => reached.add(segmentId));
      }
    }
    for (const id of transitionsBySource[stateId]) {
      collect(nodesOf(transitions[id].actions));
      for (const route of transitions[id].routes) {
        for (const segmentId of route.transitionIds) {
          const segment = transitions[segmentId];
          collect(expressionNodes(segment.guard));
          collect(nodesOf(segment.conditionActions ?? []));
          if (segment.temporalComparison === 'every' && segment.triggerMode !== 'condition') {
            periods.add(segment.temporalThresholdMs! / model.tickMs);
          }
        }
      }
    }
    return [...periods].sort((left, right) => left - right).map((ticks) => ({ stateId, ticks }));
  });

  // Stateflow's trigger notation: the transition is taken only while the chart handles the tick (`every` always is).
  if (events.size > 0) {
    for (const transition of model.transitions) {
      const built = transitions[transition.id];
      if (built !== undefined && built.trigger === undefined && built.eventEnum === undefined && built.temporalThresholdMs !== null
        && (transition.temporalUnit ?? 'tick') === 'tick' && (built.triggerMode === 'after' || built.triggerMode === 'and')
        && built.temporalComparison !== 'every') built.onTickOnly = true;
    }
  }

  const functions = (model.functions?.length ?? 0) === 0 ? undefined : Object.fromEntries(model.functions!
    .map((item) => [item.name, buildFunction(item, symbols, variables, resolveLiteral, signatures)]));

  const traceableElements: TraceableElement[] = [];
  for (const state of Object.values(states)) {
    traceableElements.push({
      id: state.id,
      kind: 'state',
      requirementIds: [...(options?.requirementLinks?.get(state.id) ?? [])],
      modelPath: `states.${state.id}`,
      traceId: `TRACE-STATE-${toCIdentifier(state.id).toUpperCase()}`,
    });
  }
  for (const trans of Object.values(transitions)) {
    traceableElements.push({
      id: trans.id,
      kind: 'transition',
      requirementIds: [...(options?.requirementLinks?.get(trans.id) ?? [])],
      modelPath: `transitions.${trans.id}`,
      traceId: `TRACE-TRANS-${toCIdentifier(trans.id).toUpperCase()}`,
    });
  }

  const ir: SemanticModel = {
    tickMs: model.tickMs,
    safetyMode: model.safetyMode,
    safeStateId: model.states.find((state) => state.isSafeState === true)?.id
      ?? null,
    rootLayerId: hierarchy.rootLayerId,
    states,
    layers,
    junctions,
    transitions,
    transitionsBySource,
    variables,
    ...(enumTypes === undefined ? {} : { enumTypes: enumTypes.map((type) => ({
      name: type.name, literals: type.literals.map((literal) => ({ name: literal.name, value: literal.value })),
    })) }),
    ioMappings,
    activeSlotCount: [...slots.values()].filter(
      (slot): slot is number => slot !== null,
    ).length,
    traceableElements,
    ...(events.size > 0
      ? { events: [...events.values()].sort((left, right) =>
        (left.kind === right.kind ? 0 : left.kind === 'signal' ? -1 : 1)
        || left.enumName.localeCompare(right.enumName)) }
      : {}),
    ...(changeTriggers.length > 0 ? { changeTriggers } : {}),
    ...(everyCounters.length > 0 ? { everyCounters } : {}),
    ...(watchedVariables.length > 0 ? { watchedVariables } : {}),
    ...(functions === undefined ? {} : { functions }),
    verification: resolveVerificationConfig((model as Partial<StateMachineModelV5>).verification),
  };
  if (sendSites(ir).length > 0) {
    diagnostics.push(...validateSends(ir));
    // Stateflow's condition notation `[every(n, tick)]` counts in every wake-up; `every` of an action of a state does not.
    const conditions = Object.values(ir.transitions).filter((item) => item.kind !== 'internal-action')
      .flatMap((item) => expressionNodes(item.guard)).filter((node) => node.kind === 'temporal' && node.operator === 'every');
    conditions.forEach((node) => { if (node.kind === 'temporal') node.inSentEvents = true; });
    if (conditions.length > 0 || Object.values(ir.transitions)
      .some((item) => item.triggerMode === 'or' && item.temporalComparison === 'every')) ir.everyInSentEvents = true;
  }
  diagnostics.push(...validateFixedDeclarations(model));
  if (!diagnostics.some((item) => item.severity === 'error')) diagnostics.push(...validateFixedExpressions(ir), ...validateJunctionLoops(ir));
  if (diagnostics.some((item) => item.severity === 'error')) {
    return { diagnostics, variableSymbols, stateSymbols };
  }
  return {
    diagnostics,
    variableSymbols,
    stateSymbols,
    ir: freezeSemanticModel({ ...ir, modelHash: computeSemanticModelHash(ir) }),
  };
};
