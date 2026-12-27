import { getTypeBounds } from './smTypedValue';
import { portFilesToC90 } from './smC90Portability';
import { fixdtText, fractionOf, usesFixedPoint } from './smFixedPoint';
import { int64Literal, storedRange } from './smCFixed';
import { withFloatTests } from './smFloatTests';
import { directedCases } from './smDirectedTests';
import { sortSMTestCases, type SMTestManifest } from './smTestManifest';
import { createCaseStrengthener } from './smTestObservation';
import { cDataMemberName, cMcalChannelMacro, cStateActionSymbol, cStateIndexSymbol, limitCIdentifierLength } from './smCIdentifierPolicy';
import type { ErrorItem } from '../../types/sm_types';
import type { ModelDiagnostic } from './smModel';
import { analyzeSemanticModel } from '../smAnalysisEngine';

import { expressionNodes, toCIdentifier } from './smExpressions';
import { usesNewOperators } from './smNewOperators';
import {
  cEnumLiteralName, cEnumTypeName, cVariableRef, isCalibration, isCheckedInput, isRangeChecked, usesRangeErrors,
} from './smData';
import {
  actionExpressions, actionHasCheckedIndex, elementSuffix, hasCheckedElement, usesArrays,
} from './smArrays';
import {
  byFlowOrder, completesPath, flowLoops, segmentsOfJunction, SM_FLOW_LIMIT, usesFlowEvaluation, type FlowLoops,
} from './smFlow';
import { dropSettledFaultTests } from './smCSettledFaultTests';
import type { SendNode } from './smExpressions';
import { cSendFunction, sentEventEnum, sentPairs } from './smSends';
import { allStateActions, stateActionLists } from './smStateActions';
import { calledFunctions, functionExpressions, functionModel, functionsCanLoop } from './smFunctions';
import type { SemanticFunction } from './smSemanticModel';
import {
  expressionHasDivision,
  actionStoreIsTrivial,
  withStoreProof,
  expressionNeedsModelArithmetic,
  isDivisionGuarded,
  renderCAction,
  renderCExpression,
  renderCInitialValue,
  renderCoercedStore,
  renderCType,
  withFixedPoint,
  renderEvery,
  cFunctionName,
  type CStateScope,
  usesCMath,
  unwrapTopLevelCondition,
  withGuardedDivision,
} from './smCExpressions';
import {
  deepHistoryEntries, hasHistoryJunction, historyOfLayer, layersEnteredAgain, statesBelowState,
} from './smSemanticModel';
import { computeSemanticModelHash } from './smSemanticBuilder';
import type { ExpressionNode } from './smExpressions';
import type { VariableType } from '../../types/sm_types';
import type {
  SemanticIOMapping,
  SemanticVariable,
  SemanticLayer,
  SemanticModel,
  SemanticState,
  SemanticTransition,
  SemanticTransitionRoute,
} from './smSemanticModel';
import {
  renderXBHeader,
  renderXBInstanceMembers,
  renderXBLifecycleSource,
  renderXBSource,
  usesChartTime,
} from './xbCGenerator';
import { pruneXBridgesC } from './xbCPruning';
import {
  DEFAULT_VERIFICATION_EVIDENCE,
  renderStaticMetricsReport,
  renderTestingReport as renderSemanticTestingReport,
  type VerificationEvidence,
} from './smReports';
import { renderHostSmokeHarness } from './smHostHarness';
import { buildSMTestManifest, transitionsLeftOut } from './smTestPlanBuilder';
import { renderSMCTestPackage } from './smCTestSuiteRenderer';
import { renderIntegrationGuide } from './smIntegrationGuide';
import { renderWorkProducts } from './smWorkProducts';

/** Version of this code generator, named in the banner of every generated production file. */
export const SM_CODER_VERSION = '2.0';

export interface CGeneratorOptions {
  includeTestShims?: boolean;
  includeHostHarness?: boolean;
  includeVerificationPackage?: boolean;
  /**
   * The verification command only: adds the cases of smDirectedTests (wake-ups from every state, single action
   * functions, injected faults) to the unit-test package. An export never sets it.
   */
  directedTests?: boolean;
  vectorCount?: number;
  reportSourceFiles?: readonly GeneratedCFile[];
  verificationEvidence?: VerificationEvidence;
  /**
   * Target platform of the rendered core. 'generic' (default) keeps the MCAL
   * based output. 'autosar' omits every MCAL include/call: I/O belongs to the
   * RTE and the safe-output hook SM_Platform_ApplySafeOutputs() is provided by
   * the AUTOSAR software component.
   */
  platform?: 'generic' | 'autosar';
  /**
   * The caller reads errors and warnings only (the editor's live validation): the generated unit-test package,
   * whose planning drives the reference interpreter through every transition, is not rendered. Errors, warnings and
   * every other file are those of the same call without this option.
   */
  diagnosticsOnly?: boolean;
  /** Called with the finished share (0 to 1) of planning the unit tests, which is nearly all of the time. */
  onProgress?: (share: number) => void;
}


export interface GeneratedCFile {
  name: string;
  content: string;
}

export interface CGeneratorResult {
  files: GeneratedCFile[];
  errors: ErrorItem[];
  warnings: string[];
}

type RenderIndex = {
  stateNumber: ReadonlyMap<string, number>;
  layerNumber: ReadonlyMap<string, number>;
};

const lines = (...parts: Array<string | false | null | undefined>): string =>
  `${parts.filter((part): part is string => typeof part === 'string')
    .join('\n')}\n`;

const orderedStates = (ir: SemanticModel): SemanticState[] =>
  Object.values(ir.states).sort((left, right) =>
    left.activityIndex - right.activityIndex);

const orderedLayers = (ir: SemanticModel): SemanticLayer[] =>
  Object.values(ir.layers).sort((left, right) => {
    const leftSlot = left.activeSlot ?? Number.MAX_SAFE_INTEGER;
    const rightSlot = right.activeSlot ?? Number.MAX_SAFE_INTEGER;
    return leftSlot - rightSlot || left.id.localeCompare(right.id);
  });

const buildIndex = (ir: SemanticModel): RenderIndex => {
  const states = orderedStates(ir);
  const layers = orderedLayers(ir);
  return {
    stateNumber: new Map(states.map((state, index) => [state.id, index + 1])),
    layerNumber: new Map(layers.map((layer, index) => [layer.id, index])),
  };
};

const stateNode = (ir: SemanticModel, stateId: string): string =>
  ir.states[stateId].enumName;

const stateIndex = (ir: SemanticModel, stateId: string): string =>
  cStateIndexSymbol(stateNode(ir, stateId));

/** Undefined for a junction: no state timer runs there. */
const scopeOf = (ir: SemanticModel, stateId: string | undefined): CStateScope | undefined =>
  (stateId === undefined || ir.states[stateId] === undefined ? undefined : {
    stateIndex: stateIndex(ir, stateId),
    everySlot: (ticks) => ir.everyCounters!.findIndex((counter) => counter.stateId === stateId && counter.ticks === ticks),
    tickMs: ir.tickMs,
    hasEvents: (ir.events ?? []).length > 0,
  });

const xbStateFunction = (
  state: SemanticState,
  phase: 'Init' | 'Enter' | 'Step',
): string => {
  const suffix = toCIdentifier(
    state.enumName.replace(/^SM_ST_/, ''),
  ).toUpperCase();
  return limitCIdentifierLength(`SM_XB_${suffix}_${phase}`);
};

const stateFunction = (
  index: RenderIndex,
  prefix: string,
  stateId: string,
): string => `${prefix}_${index.stateNumber.get(stateId)!}`;

const layerFunction = (
  index: RenderIndex,
  prefix: string,
  layerId: string,
): string => `${prefix}_${index.layerNumber.get(layerId)!}`;

const layerMacro = (layer: SemanticLayer): string =>
  limitCIdentifierLength(`SM_LYR_${toCIdentifier(layer.id).toUpperCase()}_IDX`);

const descendantsOfLayer = (
  ir: SemanticModel,
  layerId: string,
): SemanticState[] => orderedStates(ir).filter((state) => {
  let currentLayer = ir.layers[state.layerId];
  while (currentLayer !== undefined) {
    if (currentLayer.id === layerId) return true;
    if (currentLayer.parentStateId === null) return false;
    currentLayer = ir.layers[ir.states[currentLayer.parentStateId].layerId];
  }
  return false;
});

const descendantsOfState = (
  ir: SemanticModel,
  stateId: string,
): SemanticState[] => orderedStates(ir).filter((state) =>
  state.id === stateId || state.ancestorStateIds.includes(stateId));

const topmostExitStateIds = (
  ir: SemanticModel,
  stateIds: readonly string[],
): string[] => {
  const exits = new Set(stateIds);
  return stateIds.filter((stateId) =>
    !ir.states[stateId].ancestorStateIds.some((ancestorId) =>
      exits.has(ancestorId)));
};

const renderCStringLiteral = (value: string): string => {
  const escaped = Array.from(value).map((character) => {
    if (character === '\\') return '\\\\';
    if (character === '"') return '\\"';
    if (character === '\n') return '\\n';
    if (character === '\r') return '\\r';
    if (character === '\t') return '\\t';
    const code = character.charCodeAt(0);
    return code < 32 || code === 127
      ? `\\${code.toString(8).padStart(3, '0')}`
      : character;
  }).join('');
  return `"${escaped}"`;
};

const renderActions = (
  ir: SemanticModel,
  actions: SemanticState['entryActions'],
  traceLabel: string,
  indent = '    ',
  stateId?: string,
): string => lines(
  actions.map((action) =>
    renderCAction(action, ir.variables, scopeOf(ir, stateId)).split('\n')
      .map((row) => `${indent}${row}`).join('\n')).join('\n'),
  actions.length === 0
    ? null
    : `${indent}SM_TraceAction(instance, ${renderCStringLiteral(traceLabel)});`,
).trimEnd();

const stateActionLabel = (state: SemanticState): string =>
  state.enumName.startsWith('SM_ST_') ? state.enumName.slice(6) : state.enumName;

const NO_FAULT = 'instance->error_status == SM_ERR_NONE';

const isAlways = (condition: string): boolean => condition === '(true)' || condition === 'true';

/** A default junction without a path that is always enabled can leave its layer without an active state. */
const hasUnconditionalDefaultPath = (ir: SemanticModel, junctionId: string): boolean =>
  usesFlowEvaluation(ir) ? defaultFlowAlwaysEnters(ir, junctionId) : collectDefaultJunctionPaths(ir, junctionId).some((transitionIds) => transitionIds.every((id) =>
    isAlways(renderTransitionEnabled(ir, ir.transitions[id], ir.transitions[id].sourceStateId))));

/**
 * The chart can latch an error while it executes (arithmetic, or no enabled default path). The interpreter aborts the
 * step there, so the C code then guards every guard, entry, exit and trace against a latched error.
 */
const chartCanFault = (ir: SemanticModel): boolean => isDivisionGuarded()
  || Object.values(ir.layers).some((layer) => layer.defaultEntryKind === 'junction'
    && layer.defaultEntryId !== null && !hasUnconditionalDefaultPath(ir, layer.defaultEntryId));

/** Of the guard helpers a division and an array index can latch a fault. */
const conditionCanFault = (condition: string): boolean => /\bSM_(?:Div|IDiv|Rem|Index|Fx_Div|Fx_Rem|Fx_Index)\(/.test(condition)
  || callsLatching(condition);

/** The C names of the functions of the chart that can latch a fault. Set for one synchronous generation. */
let latchingFunctions: readonly string[] = [];
const callsLatching = (code: string): boolean => latchingFunctions.some((name) => code.includes(`${name}(`));

/** The chart or one of its functions can run into the segment limit of a flow chart. */
const hasFlowLimit = (ir: SemanticModel): boolean => usesFlowEvaluation(ir) || functionsCanLoop(ir);

/** Code that calls a guarded helper can latch SM_ERR_ARITHMETIC. */
const isLatchingCall = (code: string): boolean =>
  /\bSM_(?:Div|IDiv|Rem|Coerce_Integer|Coerce_Real|Range|Index|Fx_Div|Fx_Rem|Fx_Store|Fx_Range|Fx_Index)\(/.test(code)
  || callsLatching(code);

/**
 * Where a latched fault can be present, so that the generated code tests for one only there: a test that can never fail
 * is unreachable code.
 */
interface FaultSites {
  /** Something in a wake-up can latch a fault. */
  readonly any: boolean;
  /** An exit action can latch, so a later exit of the same commit can see the fault. */
  readonly exits: boolean;
  /** The default entry of the chart can latch. */
  readonly init: boolean;
  /** The state can be entered while a fault is latched. */
  entered(stateId: string): boolean;
  /** The state can be executed in a wake-up in which a fault is already latched. */
  executed(stateId: string): boolean;
}

/** Stateflow runs a Simulink based state already in the wake-up that enters it. */
const stepsAtEntry = (state: SemanticState): boolean => state.xBridges !== null && !state.terminal;

const analyzeFaultSites = (ir: SemanticModel): FaultSites => {
  const latching = (actions: SemanticState['entryActions']): boolean =>
    actions.some((action) => isLatchingCall(renderCAction(action, ir.variables)));
  const divides = (guard: ExpressionNode): boolean => conditionCanFault(renderCExpression(guard, ir.variables));
  const flow = usesFlowEvaluation(ir);
  /** An evaluation that can run into the segment limit latches as an action does. */
  const reachesLimit = (roots: readonly SemanticTransition[], timerStateId: string | undefined): boolean =>
    flow && flowGraph(ir, roots, timerStateId).limited;
  const defaultLatches = (layer: SemanticLayer): boolean => layer.defaultEntryKind === 'junction'
    && layer.defaultEntryId !== null
    && (!hasUnconditionalDefaultPath(ir, layer.defaultEntryId)
      || collectDefaultJunctionPaths(ir, layer.defaultEntryId).some((ids) => ids.some((id) =>
        latching(ir.transitions[id].actions) || divides(ir.transitions[id].guard)))
      || reachesLimit(segmentsOfJunction(ir, layer.defaultEntryId, true), undefined)
      || (flow && flowSegments(ir, layer.defaultEntryId).some((segment) => conditionLatches(segment.id)
        || latching(segment.actions) || divides(segment.guard))));
  const conditionLatches = (id: string): boolean => latching(ir.transitions[id].conditionActions ?? []);
  const states = orderedStates(ir);
  const layers = orderedLayers(ir);
  const transitions = Object.values(ir.transitions);
  const exits = states.some((state) => latching(state.exitActions));
  const changes = (ir.changeTriggers ?? []).some((change) => divides(change.expression));
  const stateRoots = (stateId: string): SemanticTransition[] => (ir.transitionsBySource[stateId] ?? [])
    .map((id) => ir.transitions[id]);
  const stepLatches = (state: SemanticState): boolean => state.xBridges !== null || latching(state.duringActions)
    || (state.eventActions ?? []).some((item) => latching(item.actions));
  /** The entry action, or the first step of the diagram of an X-Bridges state. */
  const entryLatches = (state: SemanticState): boolean => latching(state.entryActions) || stepsAtEntry(state);
  const ownLatches = (state: SemanticState): boolean => stepLatches(state)
    || latching(state.entryActions) || latching(state.exitActions)
    || state.childLayerIds.some((layerId) => defaultLatches(ir.layers[layerId]))
    || reachesLimit(stateRoots(state.id), state.id)
    || (flow && (ir.transitionsBySource[state.id] ?? []).some((id) => flowSegments(ir, id)
      .some((segment) => conditionLatches(segment.id) || latching(segment.actions) || divides(segment.guard))))
    || (ir.transitionsBySource[state.id] ?? []).some((id) => divides(ir.transitions[id].guard)
      || ir.transitions[id].routes.some((route) => route.transitionIds.some((routeId) =>
        latching(ir.transitions[routeId].actions) || divides(ir.transitions[routeId].guard))));
  const subtreeLatches = (stateId: string): boolean => descendantsOfState(ir, stateId).some(ownLatches);
  const any = changes || layers.some(defaultLatches) || states.some(ownLatches)
    || transitions.some((transition) => latching(transition.actions) || conditionLatches(transition.id));

  const dirty = new Set<string>();
  const addSubtree = (stateId: string): void => {
    descendantsOfState(ir, stateId).forEach((state) => dirty.add(state.id));
  };
  /** Parallel regions entered after `stateId`, at any level. */
  const addLaterRegions = (stateId: string): void => {
    for (const id of [stateId, ...ir.states[stateId].ancestorStateIds]) {
      const layer = ir.layers[ir.states[id].layerId];
      if (layer.decomposition === 'AND') layer.children.slice(layer.children.indexOf(id) + 1).forEach(addSubtree);
    }
  };
  if (exits) states.forEach((state) => dirty.add(state.id));
  for (const transition of transitions) {
    for (const route of transition.routes) {
      const latches = route.transitionIds.some((id) => latching(ir.transitions[id].actions));
      if (!latches) continue;
      route.entryStateIds.forEach(addSubtree);
      if (route.destinationStateId !== null && ir.states[route.destinationStateId] !== undefined) {
        addSubtree(route.destinationStateId);
      } else if (route.destinationJunctionId) {
        const layer = ir.layers[ir.junctions[route.destinationJunctionId].layerId];
        descendantsOfLayer(ir, layer.id).forEach((state) => dirty.add(state.id));
      }
    }
  }
  for (const state of states) {
    if (entryLatches(state)) {
      descendantsOfState(ir, state.id).filter((child) => child.id !== state.id).forEach((child) => dirty.add(child.id));
      addLaterRegions(state.id);
    }
  }
  for (const layer of layers) {
    if (!defaultLatches(layer)) continue;
    descendantsOfLayer(ir, layer.id).forEach((state) => dirty.add(state.id));
    if (layer.parentStateId !== null) addLaterRegions(layer.parentStateId);
  }

  const executed = (stateId: string): boolean => {
    if (changes) return true;
    return [stateId, ...ir.states[stateId].ancestorStateIds].some((id) => {
      const state = ir.states[id];
      const layer = ir.layers[state.layerId];
      if (layer.decomposition === 'AND'
        && layer.children.slice(0, layer.children.indexOf(id)).some(subtreeLatches)) return true;
      return id !== stateId && (stepLatches(state) || reachesLimit(stateRoots(id), id) || (ir.transitionsBySource[id] ?? []).some((transitionId) =>
        latching(ir.transitions[transitionId].actions) || conditionLatches(transitionId)));
    });
  };

  const fromDefault = new Set<string>();
  let initLatches = false;
  const visitLayer = (layer: SemanticLayer): void => {
    if (defaultLatches(layer)) initLatches = true;
    const targets = layer.decomposition === 'AND' ? layer.children
      : layer.defaultEntryId === null ? []
        : layer.defaultEntryKind === 'state' ? [layer.defaultEntryId]
          : collectDefaultJunctionPaths(ir, layer.defaultEntryId)
            .map((ids) => ir.transitions[ids[ids.length - 1]].destinationStateId);
    for (const id of targets) {
      if (fromDefault.has(id)) continue;
      fromDefault.add(id);
      if (entryLatches(ir.states[id])) initLatches = true;
      ir.states[id].childLayerIds.forEach((layerId) => visitLayer(ir.layers[layerId]));
    }
  };
  visitLayer(ir.layers[ir.rootLayerId]);

  return {
    any,
    exits,
    init: initLatches || changes,
    entered: (stateId) => dirty.has(stateId),
    executed,
  };
};

/** `afterFault`: this condition, or one tried before it, can have latched a fault; nothing may fire then. */
const andNoFault = (condition: string, afterFault: boolean): string => {
  if (!afterFault) return condition;
  return isAlways(condition) ? NO_FAULT : `(${unwrapTopLevelCondition(condition)}) && (${NO_FAULT})`;
};

/** `a && b` without constant operands; an operand that can fault is never dropped. */
const andCondition = (left: string, right: string): string => {
  if (left === 'false' || right === 'true') return left;
  if (left === 'true') return right;
  if (right === 'false' && !conditionCanFault(left)) return 'false';
  return `(${unwrapTopLevelCondition(left)}) && (${unwrapTopLevelCondition(right)})`;
};

/** `a || b` without constant operands; an operand that can fault is never dropped. */
const orCondition = (left: string, right: string): string => {
  if (left === 'true' || right === 'false') return left;
  if (left === 'false') return right;
  if (right === 'true' && !conditionCanFault(left)) return 'true';
  return `(${unwrapTopLevelCondition(left)}) || (${unwrapTopLevelCondition(right)})`;
};

/** 'true', 'false' or a C condition without outer parentheses. */
const renderTransitionEnabled = (
  ir: SemanticModel,
  transition: SemanticTransition,
  timerStateId: string,
): string => {
  const scope = scopeOf(ir, timerStateId);
  const guard = unwrapTopLevelCondition(renderCExpression(transition.guard, ir.variables, undefined, undefined, scope));
  const threshold = transition.temporalThresholdMs;
  let temporal = 'false';
  if (threshold !== null) {
    // An unsigned timer is never below zero: `>= 0U` is constant.
    temporal = transition.temporalComparison !== 'eq' && threshold === 0
      ? 'true'
      : transition.temporalComparison === 'every'
        ? unwrapTopLevelCondition(renderEvery(threshold / ir.tickMs, scope!, ir.everyInSentEvents === true && transition.triggerMode === 'or'))
        : `instance->state_timers[${stateIndex(ir, timerStateId)}] ${
          transition.temporalComparison === 'eq' ? '==' : transition.temporalComparison === 'lt' ? '<' : '>='} ${threshold}U`;
  }
  let base: string;
  switch (transition.triggerMode) {
    case 'condition': base = guard; break;
    case 'after': base = temporal; break;
    case 'and': base = andCondition(guard, temporal); break;
    case 'or': base = orCondition(guard, temporal); break;
  }
  if (transition.onTickOnly === true) base = andCondition('instance->current_event == SM_EVT_NONE', base);
  if (transition.eventEnum === undefined && transition.changeIndex === undefined) return base;
  // UML trigger of the transition: the signal / call event of this wake-up, or the change edge, and the guard.
  const terms: string[] = [];
  if (transition.eventEnum !== undefined) {
    terms.push(`instance->current_event == ${transition.eventEnum}`);
  }
  if (transition.changeIndex !== undefined) {
    terms.push(`instance->change_edge[${transition.changeIndex}U]`);
  }
  return andCondition(terms.reduce(andCondition), base);
};

const renderRouteEnabled = (
  ir: SemanticModel,
  route: SemanticTransitionRoute,
  timerStateId: string,
): string => route.transitionIds
  .map((transitionId) => renderTransitionEnabled(ir, ir.transitions[transitionId], timerStateId))
  .reduce(andCondition, 'true');

/**
 * `if` / `else if` / `else` from the branches in priority order. A branch that is always enabled ends the chain as the
 * `else`; a chain with `else if` always has a final `else` (Rule 15.7). `rest` runs when no branch is enabled.
 */
const renderIfChain = (
  branches: ReadonlyArray<{ condition: string; body: string; before?: string; after?: string }>,
  rest: string,
  indent: string,
): string => {
  const out: string[] = [];
  let count = 0;
  let closed = false;
  const seen = new Set<string>();
  for (const branch of branches) {
    const always = isAlways(branch.condition);
    // A branch that is never enabled (or repeats a condition that cannot fault) leaves its trace comment only.
    if (branch.condition === 'false' || (seen.has(branch.condition) && !conditionCanFault(branch.condition))) {
      if (branch.before) out.push(`${indent}${branch.before}`, `${indent}/* Never enabled. */`);
      if (branch.after) out.push(`${indent}${branch.after}`);
      continue;
    }
    seen.add(branch.condition);
    const body = branch.body === '' ? '    /* No action. */' : branch.body;
    if (branch.before) out.push(`${indent}${branch.before}`);
    if (always && count === 0) {
      if (branch.body !== '') out.push(indentBlock(branch.body, indent));
    } else {
      const head = always ? 'else {' : `${count === 0 ? 'if' : 'else if'} (${branch.condition}) {`;
      out.push(`${indent}${head}`, indentBlock(body, `${indent}    `), `${indent}}`);
    }
    if (branch.after) out.push(`${indent}${branch.after}`);
    count += 1;
    if (always) {
      closed = true;
      break;
    }
  }
  if (!closed) {
    if (count === 0) {
      if (rest !== '') out.push(indentBlock(rest, indent));
    } else if (rest !== '') {
      out.push(`${indent}else {`, indentBlock(rest, `${indent}    `), `${indent}}`);
    } else if (count > 1) {
      out.push(`${indent}else {`, `${indent}    /* No further branch is enabled. */`, `${indent}}`);
    }
  }
  return out.join('\n');
};

const indentBlock = (code: string, indent: string): string =>
  code.split('\n').map((row) => (row === '' ? row : `${indent}${row}`)).join('\n');

const joinCode = (...parts: Array<string | null | undefined>): string =>
  parts.filter((part): part is string => typeof part === 'string' && part !== '').join('\n');

/** Runs `code` only while no arithmetic fault is latched (charts that can fault). */
const unlessFaulted = (guard: boolean, code: string): string => (guard && code !== ''
  ? joinCode(`if (${NO_FAULT}) {`, indentBlock(code, '    '), '}')
  : code);

/** One step of the diagram of an X-Bridges state, reported when it did not fault. */
const renderDiagramStep = (state: SemanticState): string => joinCode(
  `${xbStateFunction(state, 'Step')}(instance);`,
  unlessFaulted(true, `SM_TraceAction(instance, ${renderCStringLiteral(`xbridges:${stateActionLabel(state)}`)});`),
);

const renderMarkEntered = (
  core: CoreFunctions,
  stateId: string,
  indent: string,
): string => {
  const { ir } = core;
  const state = ir.states[stateId];
  if (core.faults.entered(stateId)) {
    return lines(
      `${indent}if (${NO_FAULT}) {`,
      renderEnteredStatements(ir, state, `${indent}    `),
      `${indent}}`,
    ).trimEnd();
  }
  return renderEnteredStatements(ir, state, indent);
};

const renderEnteredStatements = (
  ir: SemanticModel,
  state: SemanticState,
  indent: string,
): string => {
  const stateId = state.id;
  return lines(
    `${indent}instance->state_active[${stateIndex(ir, stateId)}] = true;`,
    `${indent}instance->state_timers[${stateIndex(ir, stateId)}] = 0U;`,
    ...(ir.everyCounters ?? []).map((counter, slot) => (counter.stateId === stateId
      ? `${indent}instance->every_phase[${slot}U] = 0U;`
      : null)),
    state.activeSlot >= 0
      ? `${indent}instance->active_states[${state.activeSlot}U] = ${stateNode(ir, stateId)};`
      : null,
    state.xBridges?.policy.memory === 'reset'
      ? `${indent}${xbStateFunction(state, 'Enter')}(instance);`
      : null,
    state.entryActions.length > 0
      ? `${indent}${cStateActionSymbol(stateNode(ir, stateId), 'Entry')}(instance);`
      : null,
    stepsAtEntry(state)
      ? indentBlock(unlessFaulted(state.entryActions.some((action) => isLatchingCall(renderCAction(action, ir.variables))), renderDiagramStep(state)), indent)
      : null,
  ).trimEnd();
};

/** True when a state is certainly inactive at the point of a commit where it is about to be entered. */
type KnownInactive = (stateId: string) => boolean;

/** `stateId` cannot be active together with `sourceId`: they sit in different substates of an exclusive layer. */
const exclusiveStates = (ir: SemanticModel, stateId: string, sourceId: string): boolean => {
  const chain = (id: string): string[] => [...[...ir.states[id].ancestorStateIds].reverse(), id];
  const left = chain(stateId);
  const right = chain(sourceId);
  for (let depth = 0; depth < Math.min(left.length, right.length); depth += 1) {
    if (left[depth] === right[depth]) continue;
    const layer = ir.layers[ir.states[left[depth]].layerId];
    return layer.id === ir.states[right[depth]].layerId && layer.decomposition === 'OR';
  }
  return false;
};

const renderEnterLayerAlongPath = (
  core: CoreFunctions,
  layerId: string,
  path: readonly string[],
  pathIndex: number,
  excludedLayerId: string | null,
  indent: string,
  knownInactive: KnownInactive,
): string => {
  const { ir } = core;
  const layer = ir.layers[layerId];
  const selectedStateId = path[pathIndex];
  if (layer.decomposition === 'OR' || layer.children.length === 1) {
    return renderEnterStateAlongPath(core, path, pathIndex, excludedLayerId, indent, knownInactive);
  }
  if (layer.parentStateId !== null && knownInactive(layer.parentStateId)) {
    return layer.children.map((childId) => (childId === selectedStateId
      ? renderEnterStateAlongPath(core, path, pathIndex, excludedLayerId, indent, knownInactive)
      : `${indent}${core.enterState(childId)}(instance);`)).join('\n');
  }
  const activeSibling = layer.children
    .map((childId) => `instance->state_active[${stateIndex(ir, childId)}]`)
    .join(' || ');
  const along = renderEnterStateAlongPath(core, path, pathIndex, excludedLayerId, `${indent}    `, knownInactive);
  const fresh = layer.children.map((childId) =>
    childId === selectedStateId
      ? along
      : `${indent}    ${core.enterState(childId)}(instance);`)
    .join('\n');
  return lines(
    `${indent}if (${activeSibling}) {`,
    along,
    `${indent}} else {`,
    fresh,
    `${indent}}`,
  ).trimEnd();
};

function renderEnterStateAlongPath(
  core: CoreFunctions,
  path: readonly string[],
  pathIndex: number,
  excludedLayerId: string | null,
  indent: string,
  knownInactive: KnownInactive = () => false,
): string {
  const { ir } = core;
  const stateId = path[pathIndex];
  const state = ir.states[stateId];
  const nextStateId = path[pathIndex + 1];
  const selectedLayerId = nextStateId === undefined
    ? null
    : ir.states[nextStateId].layerId;
  const childEntries = state.childLayerIds
    .filter((layerId) => layerId !== excludedLayerId)
    .map((layerId) => {
      if (layerId === selectedLayerId) {
        return renderEnterLayerAlongPath(core, layerId, path, pathIndex + 1, excludedLayerId, indent, knownInactive);
      }
      const enter = core.enterLayer(layerId);
      return enter === null ? '' : `${indent}${enter}(instance);`;
    })
    .filter((entry) => entry !== '')
    .join('\n');
  return lines(
    renderMarkEntered(core, stateId, indent),
    childEntries || null,
  ).trimEnd();
}

const collectDefaultJunctionPaths = (
  ir: SemanticModel,
  junctionId: string,
  visited = new Set<string>(),
): string[][] => {
  if (visited.has(junctionId)) return [];
  const nextVisited = new Set(visited);
  nextVisited.add(junctionId);
  const transitions = [...(ir.transitionsBySource[junctionId] ?? [])]
    .map((id) => ir.transitions[id])
    .sort((left, right) =>
      left.priority - right.priority || left.id.localeCompare(right.id));
  return transitions.flatMap((transition) => {
    if (transition.destinationKind === 'state') return [[transition.id]];
    const destination = ir.junctions[transition.destinationStateId];
    if (destination?.kind !== 'junction') return [];
    return collectDefaultJunctionPaths(
      ir,
      transition.destinationStateId,
      nextVisited,
    ).map((suffix) => [transition.id, ...suffix]);
  });
};

const renderDefaultJunction = (
  core: CoreFunctions,
  junctionId: string,
  indent = '    ',
): string => {
  const { ir } = core;
  const noPath = hasUnconditionalDefaultPath(ir, junctionId) ? '' : lines(
    `if (${NO_FAULT}) {`,
    '    instance->error_status = SM_ERR_CONFIGURATION;',
    '}',
  ).trimEnd();
  if (usesFlowEvaluation(ir)) return renderDefaultFlow(core, junctionId, noPath, indent);
  let afterFault = false;
  const branches: Array<{ condition: string; body: string }> = [];
  for (const transitionIds of collectDefaultJunctionPaths(ir, junctionId)) {
    const transitions = transitionIds.map((id) => ir.transitions[id]);
    const enabled = transitions
      .map((transition) => renderTransitionEnabled(ir, transition, transition.sourceStateId))
      .reduce(andCondition, 'true');
    if (enabled === 'false') continue;
    afterFault = afterFault || conditionCanFault(enabled);
    const destination = transitions[transitions.length - 1];
    branches.push({
      condition: andNoFault(enabled, afterFault),
      body: joinCode(
        ...transitions.map((transition) =>
          renderActions(ir, transition.actions, `transition:${transition.id}`, '')),
        `${core.enterState(destination.destinationStateId)}(instance);`,
      ),
    });
  }
  return renderIfChain(branches, noPath, indent);
};

const renderRestoreLayer = (
  core: CoreFunctions,
  layerId: string,
  deep: boolean,
  indent: string,
  /** The state whose restore function this is; absent: the layer restores from its own memory. */
  restoredStateId?: string,
): string => {
  // Without a stored substate: the default entry; a layer below the one that remembers may have a history of its own.
  const { ir } = core;
  const layer = ir.layers[layerId];
  const enterDefault = restoredStateId !== undefined ? core.enterLayer(layerId) : core.enterLayerDefault(layerId);
  const fallback = enterDefault === null ? '' : `${enterDefault}(instance);`;
  // A restore function serves every layer that remembers the state: it gets the entry of the state itself.
  const entryOf = (stateId: string): string => (restoredStateId === undefined
    ? `${core.deepEntry(layerId, stateId)}U`
    : `first_entry + ${statesBelowState(ir, restoredStateId).indexOf(stateId) + 1}U`);
  if (deep && layer.decomposition === 'AND') {
    return layer.children.map((childId) => {
      const restore = core.restoreState(childId, entryOf(childId));
      const enter = `${core.enterState(childId)}(instance);`;
      if (restore === enter) return `${indent}${enter}`;
      return lines(
        `${indent}if (instance->deep_history[${entryOf(childId)}]) {`,
        `${indent}    ${restore}`,
        `${indent}} else {`,
        `${indent}    ${enter}`,
        `${indent}}`,
      ).trimEnd();
    }).join('\n');
  }
  if (!deep && (layer.decomposition !== 'OR' || layer.activeSlot === null)) return `${indent}${fallback}`;
  return renderIfChain(layer.children.map((childId) => (deep
    ? {
      condition: `instance->deep_history[${entryOf(childId)}]`,
      body: core.restoreState(childId, entryOf(childId)),
    }
    : {
      condition: `instance->history_states[${layer.activeSlot}U] == ${stateNode(ir, childId)}`,
      body: `${core.enterState(childId)}(instance);`,
    })), fallback, indent);
};

const renderCommitRoute = (
  core: CoreFunctions,
  transition: SemanticTransition,
  route: SemanticTransitionRoute,
  indent: string,
  /** The transition actions of a flow chart path; absent: those of the route. */
  pathActions?: string,
): string => {
  const { ir } = core;
  const statements: string[] = [];
  // Inactive before the transition: the chart's invariant keeps it so until the route enters it.
  const knownInactive: KnownInactive = (stateId) => ir.states[transition.sourceStateId] !== undefined
    && exclusiveStates(ir, stateId, transition.sourceStateId);
  const exitState = (stateId: string): void => {
    const record = core.recordHistory(ir.states[stateId].layerId);
    if (record !== null) statements.push(`${indent}${record}(instance);`);
    statements.push(`${indent}${core.exitState(stateId)}(instance);`);
  };
  if (transition.kind !== 'internal-action') {
    const exitedActiveSlots = new Set<number>();
    const exited = new Set<string>();
    for (const stateId of topmostExitStateIds(ir, route.exitStateIds)) {
      descendantsOfState(ir, stateId).forEach((state) => exited.add(state.id));
      exitState(stateId);
      const exitedState = ir.states[stateId];
      if (exitedState.activeSlot >= 0) {
        exitedActiveSlots.add(exitedState.activeSlot);
      }
      for (const childLayerId of exitedState.childLayerIds) {
        const childLayer = ir.layers[childLayerId];
        if (childLayer.activeSlot !== null) {
          exitedActiveSlots.add(childLayer.activeSlot);
        }
      }
    }
    // An inner transition exits the active substate of its source, also when it is the one entered again.
    if (transition.kind === 'inner' && route.entryStateIds.length > 0) {
      const first = ir.states[route.entryStateIds[0]];
      if (first.activeSlot < 0) {
        exitState(first.id);
      } else {
        // A layer of the source itself always has an active state while the source runs.
        statements.push(ir.states[transition.sourceStateId]?.childLayerIds.includes(first.layerId)
          ? `${indent}${core.exitLayer(first.layerId)}(instance);`
          : lines(
            `${indent}if (instance->active_states[${first.activeSlot}U] != SM_NODE_INVALID) {`,
            `${indent}    ${core.exitLayer(first.layerId)}(instance);`,
            `${indent}}`,
          ).trimEnd());
        exitedActiveSlots.add(first.activeSlot);
      }
    }
    for (const stateId of route.entryStateIds) {
      const state = ir.states[stateId];
      if (state.activeSlot < 0) continue;
      if (exitedActiveSlots.has(state.activeSlot)) continue;
      // Nothing to leave below a state that was not active, nor in the slot of an active state on the source path.
      const parent = ir.layers[state.layerId].parentStateId;
      if (parent !== null && knownInactive(parent)) continue;
      if (!exited.has(stateId) && ir.states[transition.sourceStateId] !== undefined
        && (stateId === transition.sourceStateId
          || ir.states[transition.sourceStateId].ancestorStateIds.includes(stateId))) continue;
      statements.push(lines(
        `${indent}if ((instance->active_states[${state.activeSlot}U] != SM_NODE_INVALID) &&`,
        `${indent}    (instance->active_states[${state.activeSlot}U] != ${stateNode(ir, stateId)})) {`,
        `${indent}    ${core.exitLayer(state.layerId)}(instance);`,
        `${indent}}`,
      ).trimEnd());
    }
    const exitActiveLayer = (layer: SemanticLayer): void => {
      if (layer.children.length === 0) return;
      const active = layer.decomposition === 'OR' && layer.activeSlot !== null
        ? `instance->active_states[${layer.activeSlot}U] != SM_NODE_INVALID`
        : layer.children.map((childId) => `instance->state_active[${stateIndex(ir, childId)}]`).join(' || ');
      statements.push(lines(
        `${indent}if (${active}) {`,
        `${indent}    ${core.exitLayer(layer.id)}(instance);`,
        `${indent}}`,
      ).trimEnd());
    };
    // A history route that stays inside the history owner leaves its active child first, which records it.
    if (route.destinationKind === 'history' && route.destinationJunctionId && route.entryStateIds.length === 0) {
      const layer = ir.layers[ir.junctions[route.destinationJunctionId].layerId];
      if (layer.parentStateId !== null) exitActiveLayer(layer);
    }
    // To the containing state: its parallel substates that are still active leave before the default entry.
    if (route.destinationKind === 'state' && route.entryStateIds.length === 0 && route.destinationStateId !== null) {
      for (const layerId of [...ir.states[route.destinationStateId].childLayerIds].reverse()) {
        exitActiveLayer(ir.layers[layerId]);
      }
    }
  }
  if (pathActions !== undefined && pathActions !== '') statements.push(indentBlock(pathActions, indent));
  for (const transitionId of pathActions === undefined ? route.transitionIds : []) {
    const actionCode = renderActions(
      ir,
      ir.transitions[transitionId].actions,
      `transition:${transitionId}`,
      indent,
      transition.sourceStateId,
    );
    if (actionCode) statements.push(actionCode);
  }
  if (transition.kind !== 'internal-action') {
    if (route.destinationKind === 'history' && route.destinationJunctionId) {
      const junction = ir.junctions[route.destinationJunctionId];
      const historyLayer = ir.layers[junction.layerId];
      if (route.entryStateIds.length > 0) {
        statements.push(renderEnterStateAlongPath(
          core,
          route.entryStateIds,
          0,
          historyLayer.id,
          indent,
          knownInactive,
        ));
      }
      statements.push(renderRestoreLayer(
        core,
        historyLayer.id,
        junction.kind === 'deep-history',
        indent,
      ));
    } else if (route.entryStateIds.length > 0) {
      statements.push(renderEnterStateAlongPath(
        core,
        route.entryStateIds,
        0,
        null,
        indent,
        knownInactive,
      ));
    } else if (route.destinationStateId !== null) {
      const destination = ir.states[route.destinationStateId];
      for (const layerId of destination.childLayerIds) {
        const enter = core.enterLayer(layerId);
        if (enter === null) continue;
        // A containing state that the route does not leave stays active.
        statements.push(!route.exitStateIds.includes(destination.id)
          ? `${indent}${enter}(instance);`
          : lines(
            `${indent}if (instance->state_active[${stateIndex(ir, destination.id)}]) {`,
            `${indent}    ${enter}(instance);`,
            `${indent}}`,
          ).trimEnd());
      }
    }
  }
  return statements.join('\n');
};

/** Layer -> state -> place in the deep history memory of the instance. */
const deepHistoryIndex = (ir: SemanticModel): ReadonlyMap<string, ReadonlyMap<string, number>> => {
  const result = new Map<string, Map<string, number>>();
  deepHistoryEntries(ir).forEach(({ layerId, stateId }, entry) => {
    if (!result.has(layerId)) result.set(layerId, new Map());
    result.get(layerId)!.set(stateId, entry);
  });
  return result;
};

/** Refuses a layer that remembers nothing and a state that is not below the layer: the instance has no place for them. */
const renderDeepHistoryTestSetter = (ir: SemanticModel): string => {
  const entries = deepHistoryEntries(ir);
  return joinCode(
    'SM_Error_t SM_Test_SetDeepHistory(ADIA_Instance_t *instance, uint32_t layer, SM_Node_t state, bool active)',
    '{',
    '    static const uint32_t entry_layer[SM_NUM_DEEP_HISTORY] = {',
    ...entries.map(({ layerId }) => `        ${layerMacro(ir.layers[layerId])},`),
    '    };',
    '    static const SM_Node_t entry_state[SM_NUM_DEEP_HISTORY] = {',
    ...entries.map(({ stateId }) => `        ${stateNode(ir, stateId)},`),
    '    };',
    '    SM_Error_t result = SM_ERR_INVALID_ARGUMENT;',
    '    uint32_t entry_index;',
    '    if (instance == NULL) {',
    '        result = SM_ERR_NULL_INSTANCE;',
    '    } else {',
    '        for (entry_index = 0U; entry_index < SM_NUM_DEEP_HISTORY; ++entry_index) {',
    '            if ((entry_layer[entry_index] == layer) && (entry_state[entry_index] == state)) {',
    '                instance->deep_history[entry_index] = active;',
    '                result = SM_ERR_NONE;',
    '            }',
    '        }',
    '    }',
    '    return result;',
    '}',
    '',
  );
};

/**
 * The chart's private functions. Each state and layer has its own function (no dispatcher, so the call graph is a tree
 * and Rule 17.2 holds); a function is rendered only when something calls it, callees before callers. A layer function
 * with nothing to do does not exist (null).
 */
interface CoreFunctions {
  readonly ir: SemanticModel;
  /** Numbers used in the names of the private functions. */
  stateNumber(stateId: string): number;
  junctionNumber(junctionId: string): number;
  readonly faults: FaultSites;
  readonly definitions: string[];
  enterState(stateId: string): string;
  /** Entry without a named substate: by the history junction of the layer, or its default entry. */
  enterLayer(layerId: string): string | null;
  enterLayerDefault(layerId: string): string | null;
  exitState(stateId: string): string;
  exitLayer(layerId: string): string | null;
  recordHistory(layerId: string): string | null;
  /** The place of a state in the deep history memory of a layer; undefined: the layer does not remember it. */
  deepEntry(layerId: string, stateId: string): number | undefined;
  /** The call statement that restores a state from the deep history memory, given the place of the state in it. */
  restoreState(stateId: string, entry: string): string;
  executeState(stateId: string): string | null;
  executeLayer(layerId: string): string | null;
}

const createCoreFunctions = (ir: SemanticModel, index: RenderIndex): CoreFunctions => {
  const definitions: string[] = [];
  const names = new Map<string, string | null>();
  const building = new Set<string>();
  const history = hasHistoryJunction(ir);
  const deepEntries = deepHistoryIndex(ir);
  const enteredAgain = layersEnteredAgain(ir);
  const faults = analyzeFaultSites(ir);
  const fault = faults.exits;
  const define = (name: string, build: () => string | null): string | null => {
    const known = names.get(name);
    if (known !== undefined) return known;
    if (building.has(name)) throw new Error(`generated C would recurse through ${name}`);
    building.add(name);
    const definition = build();
    building.delete(name);
    const result = definition === null ? null : name;
    if (definition !== null) definitions.push(definition);
    names.set(name, result);
    return result;
  };
  const procedure = (signature: string, body: string): string =>
    lines(`static void ${signature}`, '{', body, '}');
  const instanceOnly = (name: string): string => `${name}(ADIA_Instance_t *instance)`;

  const core: CoreFunctions = {
    ir,
    faults,
    definitions,
    stateNumber: (stateId) => index.stateNumber.get(stateId)!,
    junctionNumber: (junctionId) => Object.keys(ir.junctions).sort().indexOf(junctionId) + 1,

    deepEntry: (layerId, stateId) => deepEntries.get(layerId)?.get(stateId),

    enterState: (stateId) => {
      const name = stateFunction(index, 'SM_Enter_Deep', stateId);
      define(name, () => procedure(instanceOnly(name), joinCode(
        renderMarkEntered(core, stateId, '    '),
        ...ir.states[stateId].childLayerIds.map((layerId) => {
          const enter = core.enterLayer(layerId);
          return enter === null ? null : `    ${enter}(instance);`;
        }),
      )));
      return name;
    },

    enterLayer: (layerId) => {
      const junction = historyOfLayer(ir, layerId);
      if (junction === undefined || !enteredAgain.has(layerId)) return core.enterLayerDefault(layerId);
      const name = layerFunction(index, 'SM_Enter_Layer_History', layerId);
      return define(name, () => {
        const body = renderRestoreLayer(core, layerId, junction.kind === 'deep-history', '    ');
        return body.trim() === '' ? null : procedure(instanceOnly(name), body);
      });
    },

    enterLayerDefault: (layerId) => {
      const layer = ir.layers[layerId];
      const name = layerFunction(index, 'SM_Enter_Layer_Default', layerId);
      return define(name, () => {
        let body = '';
        if (layer.decomposition === 'AND') {
          body = layer.children.map((childId) => `    ${core.enterState(childId)}(instance);`).join('\n');
        } else if (layer.defaultEntryId !== null) {
          body = layer.defaultEntryKind === 'state'
            ? `    ${core.enterState(layer.defaultEntryId)}(instance);`
            : renderDefaultJunction(core, layer.defaultEntryId);
        }
        return body === '' ? null : procedure(instanceOnly(name), body);
      });
    },

    recordHistory: (layerId) => {
      if (!history) return null;
      const layer = ir.layers[layerId];
      const name = layerFunction(index, 'SM_Record_History', layerId);
      const remembered = deepEntries.get(layerId);
      if (layer.activeSlot === null && remembered === undefined) return null;
      return define(name, () => procedure(instanceOnly(name), joinCode(
        layer.activeSlot === null
          ? null
          : `    instance->history_states[${layer.activeSlot}U] = instance->active_states[${layer.activeSlot}U];`,
        ...[...(remembered ?? [])].map(([stateId, entry]) =>
          `    instance->deep_history[${entry}U] = instance->state_active[${stateIndex(ir, stateId)}];`),
      )));
    },

    exitState: (stateId) => {
      const state = ir.states[stateId];
      const name = stateFunction(index, 'SM_Exit_State', stateId);
      define(name, () => {
        const before = joinCode(
          ...[...state.childLayerIds].reverse().map((layerId) => {
            const exit = core.exitLayer(layerId);
            return exit === null ? null : `${exit}(instance);`;
          }),
          state.exitActions.length > 0 ? `${cStateActionSymbol(stateNode(ir, stateId), 'Exit')}(instance);` : null,
        );
        const clear = joinCode(
          `instance->state_active[${stateIndex(ir, stateId)}] = false;`,
          `instance->state_timers[${stateIndex(ir, stateId)}] = 0U;`,
          // While a state is active, the slot of its layer names it.
          state.activeSlot >= 0 ? `instance->active_states[${state.activeSlot}U] = SM_NODE_INVALID;` : null,
        );
        const active = `instance->state_active[${stateIndex(ir, stateId)}]`;
        return procedure(instanceOnly(name), joinCode(
          `    if (${fault ? `(${active}) && (${NO_FAULT})` : active}) {`,
          indentBlock(joinCode(before, unlessFaulted(fault && before !== '', clear)), '        '),
          '    }',
        ));
      });
      return name;
    },

    exitLayer: (layerId) => {
      const layer = ir.layers[layerId];
      const name = layerFunction(index, 'SM_Exit_Layer', layerId);
      return define(name, () => {
        if (layer.children.length === 0) return null;
        let exits: string;
        if (layer.decomposition === 'OR' && layer.activeSlot !== null) {
          exits = joinCode(
            `    switch (instance->active_states[${layer.activeSlot}U]) {`,
            ...layer.children.map((childId) => joinCode(
              `        case ${stateNode(ir, childId)}:`,
              `            ${core.exitState(childId)}(instance);`,
              '            break;',
            )),
            '        default:',
            '            /* No substate of this layer is active. */',
            '            break;',
            '    }',
          );
        } else {
          exits = [...layer.children].reverse()
            .map((childId) => `    ${core.exitState(childId)}(instance);`)
            .join('\n');
        }
        const record = core.recordHistory(layerId);
        return procedure(instanceOnly(name), joinCode(record === null ? null : `    ${record}(instance);`, exits));
      });
    },

    restoreState: (stateId, entry) => {
      const state = ir.states[stateId];
      const enter = (): string => `${core.enterState(stateId)}(instance);`;
      if (state.childLayerIds.length === 0) return enter();
      const name = stateFunction(index, 'SM_Restore_State', stateId);
      const restore = define(name, () => {
        const children = state.childLayerIds
          .map((layerId) => renderRestoreLayer(core, layerId, true, '    ', stateId))
          .join('\n');
        // Nothing to take from the memory: the state is simply entered.
        return children.includes('first_entry')
          ? procedure(`${name}(ADIA_Instance_t *instance, uint32_t first_entry)`,
            joinCode(renderMarkEntered(core, stateId, '    '), children))
          : null;
      });
      return restore === null ? enter() : `${restore}(instance, ${entry});`;
    },

    executeLayer: (layerId) => {
      const layer = ir.layers[layerId];
      const name = layerFunction(index, 'SM_Execute_Layer', layerId);
      return define(name, () => {
        const children = layer.children
          .map((childId) => ({ childId, execute: core.executeState(childId) }))
          .filter((child): child is { childId: string; execute: string } => child.execute !== null);
        if (children.length === 0) return null;
        if (layer.decomposition === 'OR' && layer.activeSlot !== null) {
          // With behaviour in every substate and a default entry that always succeeds there is no other case: an
          // if-chain over one read of the slot has no branch that can never be taken.
          const complete = children.length === layer.children.length && layer.defaultEntryId !== null
            && (layer.defaultEntryKind !== 'junction' || hasUnconditionalDefaultPath(ir, layer.defaultEntryId));
          if (complete && children.length === 1) {
            return procedure(instanceOnly(name), `    ${children[0].execute}(instance);`);
          }
          if (complete) {
            return procedure(instanceOnly(name), joinCode(
              `    const SM_Node_t active_state = instance->active_states[${layer.activeSlot}U];`,
              ...children.map(({ childId, execute }) => joinCode(
                `    if (active_state == ${stateNode(ir, childId)}) {`,
                `        ${execute}(instance);`,
                '    }',
              )),
            ));
          }
          return procedure(instanceOnly(name), joinCode(
            `    switch (instance->active_states[${layer.activeSlot}U]) {`,
            ...children.map(({ childId, execute }) => joinCode(
              `        case ${stateNode(ir, childId)}:`,
              `            ${execute}(instance);`,
              '            break;',
            )),
            '        default:',
            '            /* No active substate of this layer has behaviour. */',
            '            break;',
            '    }',
          ));
        }
        // A region only needs the test when an earlier region can leave the parallel state within the same wake-up.
        const leftBySibling = (childId: string): boolean => layer.parentStateId !== null
          && layer.children.slice(0, layer.children.indexOf(childId)).some((earlier) =>
            descendantsOfState(ir, earlier).some((state) => (ir.transitionsBySource[state.id] ?? []).some((id) =>
              ir.transitions[id].routes.some((route) => route.exitStateIds.includes(layer.parentStateId!)))));
        return procedure(instanceOnly(name), joinCode(...children.map(({ childId, execute }) => (leftBySibling(childId)
          ? joinCode(
            `    if (instance->state_active[${stateIndex(ir, childId)}]) {`,
            `        ${execute}(instance);`,
            '    }',
          )
          : `    ${execute}(instance);`))));
      });
    },

    executeState: (stateId) => {
      const state = ir.states[stateId];
      const name = stateFunction(index, 'SM_Execute_State', stateId);
      return define(name, () => {
        const stateTraceId = `TRACE-STATE-${toCIdentifier(state.id).toUpperCase()}`;
        const begin = `/* TRACE-BEGIN: traceId=${stateTraceId} symbol=SM_ST_${toCIdentifier(state.id).toUpperCase()}${traceRequirementsSuffix(ir, state.id)} */`;
        const end = `/* TRACE-END: traceId=${stateTraceId} */`;
        const body = state.terminal ? '' : renderStateStep(core, state);
        if (body === '') {
          // Traceability: the state is still located in the source, without a function that would do nothing.
          definitions.push(lines(begin, `/* State ${cCommentText(state.name)}: nothing to execute in a wake-up. */`, end));
          return null;
        }
        return lines(begin, `static void ${instanceOnly(name)}`, '{', indentBlock(body, '    '), '}', end);
      });
    },
  };
  return core;
};

/**
 * Removes the private functions no public function reaches: a function is requested while a caller is rendered, and the
 * caller can then drop the call (a transition that is always taken). An unused static function fails a -Werror build.
 * The trace comment of a state stays.
 */
const pruneUnreached = (definitions: string[], roots: readonly string[]): void => {
  const nameOf = (code: string): string | undefined => /^static (?:void|uint32_t) (\w+)\(/m.exec(code)?.[1];
  const byName = new Map(definitions.flatMap((code) => {
    const name = nameOf(code);
    return name === undefined ? [] : [[name, code] as const];
  }));
  const reached = new Set<string>();
  const pending = [...roots];
  while (pending.length > 0) {
    for (const [, name] of pending.pop()!.matchAll(/\b(\w+)\(/g)) {
      const code = byName.get(name);
      if (code === undefined || reached.has(name)) continue;
      reached.add(name);
      pending.push(code);
    }
  }
  const kept = definitions.flatMap((code) => {
    const name = nameOf(code);
    if (name === undefined || reached.has(name)) return [code];
    const rows = code.trimEnd().split('\n');
    return rows[0].startsWith('/* TRACE-BEGIN:')
      ? [lines(rows[0], '/* Never reached in a wake-up: no function. */', rows[rows.length - 1])]
      : [];
  });
  definitions.splice(0, definitions.length, ...kept);
};

/** A term of a condition: `[C expression or Boolean variable id, value it must have, is a variable]`. */
type Literal = [string, boolean, boolean];
type Conjunction = Literal[];

/** The route's condition as a conjunction of terms without side effects; null when it has another shape. */
const booleanConjunction = (ir: SemanticModel, route: SemanticTransitionRoute, stateId: string): Conjunction | null => {
  const literals: Conjunction = [];
  const isBool = (name: string): boolean => ir.variables[name]?.type === 'bool';
  const variable = (name: string, value: boolean): boolean => literals.push([name, value, true]) > 0;
  const visit = (node: ExpressionNode): boolean => {
    if (node.kind === 'literal') return node.value === true;
    if (node.kind === 'variable') return isBool(node.name) && variable(node.name, true);
    if (node.kind === 'unary') {
      return node.operator === '!' && node.operand.kind === 'variable' && isBool(node.operand.name)
        && variable(node.operand.name, false);
    }
    if (node.kind !== 'binary') return false;
    if (node.operator === '&&') return visit(node.left) && visit(node.right);
    if ((node.operator === '==' || node.operator === '!=') && node.left.kind === 'variable' && isBool(node.left.name)
      && node.right.kind === 'literal' && typeof node.right.value === 'boolean') {
      return variable(node.left.name, node.operator === '==' ? node.right.value : !node.right.value);
    }
    // Any other comparison is one opaque term.
    if (node.operator === '||') return false;
    const text = unwrapTopLevelCondition(renderCExpression(node, ir.variables, undefined, undefined, scopeOf(ir, stateId)));
    return !conditionCanFault(text) && literals.push([text, true, false]) > 0;
  };
  const plain = route.transitionIds.every((id) => {
    const transition = ir.transitions[id];
    return transition.triggerMode === 'condition' && transition.eventEnum === undefined
      && transition.changeIndex === undefined && visit(transition.guard);
  });
  return plain ? literals : null;
};

/** The terms of `current` that are not already known to hold because the `earlier` branches were not taken. */
const undecidedTerms = (current: Conjunction, earlier: readonly Conjunction[]): Conjunction =>
  current.filter(([term, value]) => !earlier.some((previous) =>
    previous.some(([other, wanted]) => other === term && wanted !== value)
    && previous.every(([other, wanted]) => other === term
      || current.some(([name, held]) => name === other && held === wanted))));

/** The enabled transitions of one phase of a state, in priority order; literally disabled routes are left out. */
const transitionBranches = (
  core: CoreFunctions,
  stateId: string,
  phase: 'outer' | 'inner',
): Array<{ transition: SemanticTransition; route: SemanticTransitionRoute; condition: string; canFault: boolean }> => {
  const { ir } = core;
  const kinds = phase === 'outer'
    ? new Set<SemanticTransition['kind']>(['outer', 'external-self'])
    : new Set<SemanticTransition['kind']>(['inner', 'internal-action']);
  const candidates = [...(ir.transitionsBySource[stateId] ?? [])]
    .map((id) => ir.transitions[id])
    .filter((transition) => kinds.has(transition.kind))
    .sort((left, right) =>
      left.priority - right.priority || left.id.localeCompare(right.id))
    .flatMap((transition) => transition.routes.map((route) => ({ transition, route })));
  const out: ReturnType<typeof transitionBranches> = [];
  let afterFault = false;
  const earlier: Conjunction[] = [];
  for (const { transition, route } of candidates) {
    let enabled = renderRouteEnabled(ir, route, stateId);
    const conjunction = booleanConjunction(ir, route, stateId);
    if (conjunction !== null) {
      // A term whose negation completes an earlier condition that was not taken is true here.
      const needed = undecidedTerms(conjunction, earlier);
      if (needed.length < conjunction.length) {
        enabled = unwrapTopLevelCondition(needed
          .map(([term, value, isVariable]) => (isVariable
            ? `(${cVariableRef(ir.variables[term])} == ${value ? 'true' : 'false'})`
            : `(${term})`))
          .reduce(andCondition, 'true'));
      }
      earlier.push(conjunction);
    }
    afterFault = afterFault || conditionCanFault(enabled);
    const condition = enabled === 'false' ? enabled : andNoFault(enabled, afterFault);
    out.push({ transition, route, condition, canFault: afterFault });
    if (isAlways(condition)) break;
  }
  return out;
};

/** Every segment an evaluation starting with this transition (or at this default junction) can try. */
const flowSegments = (ir: SemanticModel, id: string): SemanticTransition[] => {
  const found = new Map<string, SemanticTransition>();
  const pending = ir.transitions[id] === undefined ? segmentsOfJunction(ir, id, true) : [ir.transitions[id]];
  while (pending.length > 0) {
    const segment = pending.pop()!;
    if (found.has(segment.id)) continue;
    found.set(segment.id, segment);
    if (!completesPath(ir, segment)) {
      pending.push(...segmentsOfJunction(ir, segment.destinationStateId, ir.transitions[id] === undefined));
    }
  }
  return [...found.values()];
};

interface FlowSegment {
  readonly transition: SemanticTransition;
  /** Number in the generated code: 1.. ; 0 means that the node has no further segment. */
  readonly number: number;
  readonly condition: string;
  /** Junction the segment leads to; null when it completes a path. */
  readonly junction: string | null;
  after: number;
}

interface FlowGraph {
  readonly segments: readonly FlowSegment[];
  readonly nodes: ReadonlyMap<string, readonly FlowSegment[]>;
  /** The evaluation can end with no path / at a junction without transitions. */
  readonly canExhaust: boolean;
  readonly canStop: boolean;
  /** Some junction can run out of segments, so that the evaluation returns to the segment before it. */
  readonly backtracks: boolean;
  /** Loop segments, counted against the segment limit. */
  readonly loops: FlowLoops;
  /** The segment limit can be reached. */
  readonly limited: boolean;
  /** Longest stack of segments. */
  readonly depth: number;
}

const FLOW_ROOT = '';

/** The segments the C code needs: those that are never tried are left out, so that no code is unreachable. */
const flowGraph = (
  ir: SemanticModel,
  roots: readonly SemanticTransition[],
  timerStateId: string | undefined,
): FlowGraph => {
  const raw = new Map<string, Array<{ transition: SemanticTransition; condition: string; junction: string | null }>>();
  const load = (node: string, transitions: readonly SemanticTransition[]): void => {
    const list = transitions.map((transition) => ({
      transition,
      condition: renderTransitionEnabled(ir, transition, timerStateId ?? transition.sourceStateId),
      junction: completesPath(ir, transition) ? null : transition.destinationStateId,
    })).filter((item) => item.condition !== 'false');
    raw.set(node, list);
    for (const item of list) {
      if (item.junction !== null && !raw.has(item.junction)) {
        load(item.junction, segmentsOfJunction(ir, item.junction, timerStateId === undefined));
      }
    }
  };
  load(FLOW_ROOT, roots);
  const deadEnd = (junction: string): boolean => segmentsOfJunction(ir, junction, timerStateId === undefined).length === 0;

  // A node can run out of segments when each of them can be disabled or lead to a node that runs out.
  const exhausts = new Set<string>();
  for (let changed = true; changed;) {
    changed = false;
    for (const [node, list] of raw) {
      if (exhausts.has(node) || (node !== FLOW_ROOT && deadEnd(node))) continue;
      if (list.every((item) => !isAlways(item.condition) || (item.junction !== null && exhausts.has(item.junction)))) {
        exhausts.add(node);
        changed = true;
      }
    }
  }
  const nodes = new Map<string, FlowSegment[]>();
  const segments: FlowSegment[] = [];
  const visit = (node: string): void => {
    const list: FlowSegment[] = [];
    nodes.set(node, list);
    for (const item of raw.get(node)!) {
      const segment: FlowSegment = { ...item, number: segments.length + 1, after: 0 };
      segments.push(segment);
      list.push(segment);
      // Nothing returns from an unconditional segment whose destination cannot run out.
      if (isAlways(item.condition) && (item.junction === null || !exhausts.has(item.junction))) break;
    }
    list.forEach((segment, at) => { segment.after = list[at + 1]?.number ?? 0; });
    for (const segment of list) {
      if (segment.junction !== null && !nodes.has(segment.junction)) visit(segment.junction);
    }
  };
  visit(FLOW_ROOT);

  const loops = flowLoops(ir, roots, timerStateId === undefined);
  const limited = segments.some((segment) => loops.checked.has(segment.transition.id));
  const open = new Set<string>();
  const longest = (node: string): number => {
    if (open.has(node)) return 0;
    open.add(node);
    const below = nodes.get(node)!.map((segment) => (segment.junction === null ? 0 : longest(segment.junction)) + 1);
    open.delete(node);
    return Math.max(0, ...below);
  };
  // A loop adds its counted segments to the longest path without one; the last pass can run past the test.
  const depth = limited ? SM_FLOW_LIMIT + 2 * segments.length : longest(FLOW_ROOT);
  return {
    segments,
    nodes,
    canExhaust: exhausts.has(FLOW_ROOT),
    canStop: segments.some((segment) => segment.junction !== null && deadEnd(segment.junction)),
    backtracks: segments.some((segment) => segment.junction !== null && exhausts.has(segment.junction)),
    loops,
    limited,
    depth,
  };
};

const defaultFlowAlwaysEnters = (ir: SemanticModel, junctionId: string): boolean => {
  const graph = flowGraph(ir, segmentsOfJunction(ir, junctionId, true), undefined);
  return !graph.canExhaust && !graph.canStop && !graph.limited;
};

interface FlowCode {
  /** Declarations and the call of the evaluation. */
  readonly prelude: string;
  /** Result of each complete path: the number of its last segment. */
  readonly finals: ReadonlyArray<{ result: number; segment: FlowSegment }>;
  /** The transition actions of the path, run at the commit; undefined when the last segment has them all. */
  actionsOf(final: FlowSegment): string;
  readonly graph: FlowGraph;
  readonly canFault: boolean;
}

/**
 * The evaluation of one source as a function of its own: a bounded loop over the segments, with the path as a stack.
 * It returns the number of the segment that completed a path, 0 when there is none and, after the last segment number,
 * the value for a path that ended at a junction without transitions.
 */
const renderFlow = (
  core: CoreFunctions,
  name: string,
  result: string,
  graph: FlowGraph,
  timerStateId: string | undefined,
  stopValue: boolean,
  /** A function body: the flow is the whole function, with its own signature, data and condition actions. */
  body?: {
    readonly signature: string;
    readonly declarations: string;
    readonly result: string;
    /** `(void)` of what nothing reads: the first statements. */
    readonly voids: readonly string[];
    actions(transition: SemanticTransition): string;
  },
): FlowCode => {
  const { ir } = core;
  const { segments } = graph;
  const stopped = segments.length + 1;
  const goesOn = new Set<number>();
  for (let changed = true; changed;) {
    changed = false;
    for (const segment of segments) {
      if (goesOn.has(segment.number)) continue;
      if (segment.junction === null || graph.nodes.get(segment.junction)!.some((next) => goesOn.has(next.number))) {
        goesOn.add(segment.number);
        changed = true;
      }
    }
  }
  const onPaths = segments.filter((segment) => goesOn.has(segment.number));
  const replay = onPaths.some((segment) => segment.junction !== null && segment.transition.actions.length > 0);
  const stack = replay || graph.backtracks;
  const pathType = segments.length < 256 ? 'uint8_t' : 'uint16_t';
  const latches = (actions: SemanticState['entryActions']): boolean =>
    actions.some((action) => isLatchingCall(renderCAction(action, ir.variables)));
  let canFault = false;
  const to = (after: number): string => (after !== 0 ? `sm_segment = ${after}U;`
    : graph.backtracks ? 'sm_segment = 0U;' : 'sm_search = false;');

  const cases = segments.map((segment) => {
    const { transition, junction } = segment;
    const conditionActions = transition.conditionActions ?? [];
    const guardFaults = conditionCanFault(segment.condition);
    const actionFaults = latches(conditionActions);
    canFault = canFault || guardFaults || actionFaults;
    const next = junction === null ? [] : graph.nodes.get(junction)!;
    let onward: string;
    if (junction === null) {
      onward = joinCode(`sm_result = ${segment.number}U;`, 'sm_search = false;');
    } else if (next.length > 0) {
      onward = `sm_segment = ${next[0].number}U;`;
    } else if (segmentsOfJunction(ir, junction, timerStateId === undefined).length === 0) {
      onward = joinCode(stopValue ? `sm_result = ${stopped}U;` : null, 'sm_search = false;');
    } else {
      // Every segment of the junction is never enabled: it runs out at once.
      onward = to(segment.after);
    }
    let taken = joinCode(
      conditionActions.length === 0 ? null
        : body?.actions(transition) ?? `${conditionFunction(ir, transition, timerStateId)}(instance);`,
      stack ? 'sm_path[sm_depth] = ' + `${segment.number}U;` : null,
      stack ? '++sm_depth;' : null,
    );
    if (actionFaults) {
      taken = joinCode(taken, `if (${NO_FAULT}) {`, indentBlock(onward, '    '), '}', 'else {', '    sm_search = false;', '}');
    } else {
      taken = joinCode(taken, onward);
    }
    if (graph.limited && graph.loops.counted.has(transition.id)) taken = joinCode('++sm_taken;', taken);
    if (graph.limited && graph.loops.checked.has(transition.id)) {
      taken = joinCode(
        'if (sm_taken >= SM_FLOW_LIMIT) {',
        '    instance->error_status = SM_ERR_FLOW_LIMIT;',
        '    sm_search = false;',
        '}',
        'else {',
        indentBlock(taken, '    '),
        '}',
      );
    }
    let code: string;
    if (guardFaults) {
      const always = isAlways(segment.condition);
      code = joinCode(
        `const bool sm_enabled = ${segment.condition};`,
        `if (${NO_FAULT}) {`,
        indentBlock(always ? taken : joinCode('if (sm_enabled) {', indentBlock(taken, '    '), '}',
          'else {', `    ${to(segment.after)}`, '}'), '    '),
        '}', 'else {', '    sm_search = false;', '}',
      );
      code = joinCode('{', indentBlock(code, '    '), '}');
    } else {
      code = isAlways(segment.condition) ? taken : joinCode(
        `if (${segment.condition}) {`, indentBlock(taken, '    '), '}',
        'else {', `    ${to(segment.after)}`, '}');
    }
    const trace = body === undefined ? transitionTrace(ir, transition) : { before: '', after: '' };
    // The last case is the default one: the segment number is always one of the cases.
    const label = segment.number === segments.length && !graph.backtracks ? 'default:' : `case ${segment.number}U:`;
    return joinCode(label, indentBlock(joinCode(trace.before, code, trace.after, 'break;'), '    '));
  });
  if (graph.backtracks) {
    const pop = joinCode('--sm_depth;', 'sm_segment = sm_after[sm_path[sm_depth]];');
    cases.push(joinCode('default:', indentBlock(joinCode(
      '/* The junction has no further segment: back to the one after the segment that led to it. */',
      graph.canExhaust
        ? joinCode('if (sm_depth == 0U) {', '    sm_search = false;', '}', 'else {', indentBlock(pop, '    '), '}')
        : pop,
      'break;'), '    ')));
  }
  const single = segments.length === 1 && !graph.backtracks;
  const loopBody = single
    ? indentBlock(cases[0].split('\n').slice(1, -1).join('\n'), '')
    : joinCode('switch (sm_segment) {', indentBlock(cases.join('\n'), '    '), '}');
  const parameters = stack ? `ADIA_Instance_t *instance, ${pathType} *sm_path, uint32_t *sm_length` : 'ADIA_Instance_t *instance';
  core.definitions.push(lines(
    body === undefined ? `static uint32_t ${name}(${parameters})` : body.signature,
    '{',
    body === undefined ? null : body.declarations,
    body !== undefined && stack ? `    ${pathType} sm_path[${graph.depth}U] = { 0 };` : null,
    single ? null : '    uint32_t sm_segment = 1U;',
    body === undefined ? '    uint32_t sm_result = 0U;' : null,
    stack ? '    uint32_t sm_depth = 0U;' : null,
    graph.limited ? '    uint32_t sm_taken = 0U;' : null,
    graph.backtracks
      ? `    static const ${pathType} sm_after[${segments.length + 1}U] = { 0U, ${segments.map((s) => `${s.after}U`).join(', ')} };`
      : null,
    '    bool sm_search = true;',
    body !== undefined || /\binstance\b/.test(loopBody) ? null : '    (void)instance;',
    ...(body?.voids ?? []),
    '    while (sm_search) {',
    indentBlock(loopBody, '        '),
    '    }',
    stack && body === undefined ? '    *sm_length = sm_depth;' : null,
    `    return ${body?.result ?? 'sm_result'};`,
    '}',
  ));

  const withActions = onPaths.filter((segment) => segment.transition.actions.length > 0);
  const replayName = `${name}_Actions`;
  if (replay) {
    const branches = withActions.map((segment) => ({
      segment,
      body: renderActions(ir, segment.transition.actions, `transition:${segment.transition.id}`, '    ', timerStateId),
    }));
    const complete = withActions.length === onPaths.length;
    const chain = branches.map((branch, at) => {
      const head = at === 0 ? `if (segment == ${branch.segment.number}U) {`
        : complete && at === branches.length - 1 ? 'else {' : `else if (segment == ${branch.segment.number}U) {`;
      return joinCode(head, branch.body, '}');
    });
    if (!complete) chain.push(joinCode('else {', '    /* The segment has no transition action. */', '}'));
    core.definitions.push(lines(
      `static void ${replayName}(ADIA_Instance_t *instance, uint32_t segment)`,
      '{',
      indentBlock(branches.length === 1 && complete
        ? branches[0].body.split('\n').map((row) => row.slice(4)).join('\n') : joinCode(...chain), '    '),
      '}',
    ));
  }

  const finals = segments.filter((segment) => segment.junction === null)
    .map((segment) => ({ result: segment.number, segment }));
  const prelude = joinCode(
    stack ? `${pathType} sm_path[${graph.depth}U] = { 0 };` : null,
    stack ? 'uint32_t sm_length = 0U;' : null,
    segments.some((segment) => segment.junction === null) || stopValue
      ? `const uint32_t ${result} = ${name}(instance${stack ? ', sm_path, &sm_length' : ''});`
      // No path completes: only the condition actions count.
      : `(void)${name}(instance${stack ? ', sm_path, &sm_length' : ''});`,
  );
  return {
    prelude,
    finals,
    graph,
    canFault,
    actionsOf: (final) => (replay
      ? joinCode(
        '{',
        '    uint32_t sm_index;',
        '    for (sm_index = 0U; sm_index < sm_length; ++sm_index) {',
        `        ${replayName}(instance, (uint32_t)sm_path[sm_index]);`,
        '    }',
        '}')
      : renderActions(ir, final.transition.actions, `transition:${final.transition.id}`, '', timerStateId)),
  };
};

/** The C function of a graphical function or truth table: inputs by value, output and locals new on every call. */
const renderFunction = (chart: SemanticModel, item: SemanticFunction, isStatic: boolean): { signature: string; code: string } => {
  const ir = functionModel(chart, item.name);
  const data = (id: string): SemanticVariable => item.variables[id];
  const output = data(item.output);
  const parameters = ['ADIA_Instance_t *instance',
    ...item.inputs.map((id) => `${renderCType(data(id).type)} ${data(id).cName}`)];
  const signature = `${isStatic ? 'static ' : ''}${renderCType(output.type)} ${cFunctionName(item.name)}(${parameters.join(', ')})`;
  const assign = (actions: SemanticState['entryActions']): string => actions
    .map((action) => renderCAction(action, ir.variables)).join('\n');
  const own = [item.output, ...item.locals].map(data);
  const declarations = own.map((variable) =>
    `    ${renderCType(variable.type)} ${variable.cName} = (${renderCType(variable.type)})(${renderCInitialValue(variable)});`);
  const conditions = item.conditions.map((condition) => data(condition.target));
  declarations.push(...conditions.map((variable) => `    bool ${variable.cName};`));
  const scalings = [...item.inputs, item.output, ...item.locals].map(data).filter((variable) => fractionOf(variable) > 0)
    .map((variable) => ` ${cCommentText(variable.name)}: ${fixdtText(variable.type, variable.fractionLength!)}.`).join('');
  const comment = `/* ${item.kind === 'truthTable' ? 'Truth table' : 'Function'} ${cCommentText(item.name)}.${scalings} */`;

  /**
   * A parameter or local nothing reads would not compile with -Werror. The instance is always named: the settled-fault
   * pass can remove the only use of it.
   */
  const unread = (body: string): string[] => ['instance', ...item.inputs.map((id) => data(id).cName),
    ...item.locals.map((id) => data(id).cName)].filter((name) => name === 'instance'
    || !new RegExp(`\\b${name}\\b(?!\\s*=[^=])`).test(body)).map((name) => `    (void)${name};`);

  if (item.kind === 'graphical') {
    const roots = segmentsOfJunction(ir, item.start!, true);
    const graph = flowGraph(ir, roots, undefined);
    const core = { ir, definitions: [] as string[] } as unknown as CoreFunctions;
    let text = '';
    if (graph.segments.length > 0) {
      const flow = (voids: readonly string[]): string => {
        core.definitions.length = 0;
        renderFlow(core, cFunctionName(item.name), 'sm_flow', graph, undefined, false, {
          signature, declarations: declarations.join('\n'), result: output.cName, voids,
          actions: (transition) => assign(transition.conditionActions!),
        });
        return core.definitions[0];
      };
      const first = flow([]);
      text = flow(unread(first.slice(first.indexOf('{')).split('\n').filter((row) => !declarations.includes(row)).join('\n')));
    } else {
      text = lines(signature, '{', ...declarations, ...unread(''), `    return ${output.cName};`, '}');
    }
    return { signature, code: `${comment}\n${text}` };
  }

  const test = (terms: SemanticFunction['decisions'][number]['terms']): string => {
    const parts = terms.map((term) => (term.value ? data(term.variable).cName : `!${data(term.variable).cName}`));
    return parts.length === 1 ? parts[0] : parts.map((part) => `(${part})`).join(' && ');
  };
  const branch = (index: number): string => indentBlock(joinCode(
    `/* ${cCommentText(item.name)} D${index + 1} */`, assign(item.decisions[index].actions)), '    ');
  let chain = item.decisions.length === 1
    ? joinCode(`/* ${cCommentText(item.name)} D1 */`, assign(item.decisions[0].actions))
    : joinCode(...item.decisions.map((decision, index) => {
      const head = index === 0 ? `if (${test(decision.terms)}) {`
        : decision.terms.length === 0 ? '} else {' : `} else if (${test(decision.terms)}) {`;
      return joinCode(head, branch(index));
    }), '}');
  const evaluated = item.conditions.map((condition) =>
    `${data(condition.target).cName} = ${unwrapTopLevelCondition(renderCExpression(condition.value, ir.variables))};`);
  if (evaluated.some(conditionCanFault)) {
    chain = joinCode(`if (${NO_FAULT}) {`, indentBlock(chain, '    '), '}');
  }
  const statements = joinCode(...evaluated, chain);
  return {
    signature,
    code: `${comment}\n${lines(signature, '{', ...declarations, ...unread(statements),
      indentBlock(statements, '    '), `    return ${output.cName};`, '}')}`,
  };
};

/**
 * Puts each called function into the file that calls it: static there when only that file does, otherwise in the user
 * logic with a prototype in its header. A function nothing calls gives no code.
 */
const withFunctions = (ir: SemanticModel, files: readonly GeneratedCFile[]): GeneratedCFile[] => {
  const functions = calledFunctions(ir);
  if (functions.length === 0) return [...files];
  const textOf = (name: string): string => files.find((file) => file.name === name)!.content;
  const calls = (text: string, name: string): boolean => text.includes(`${cFunctionName(name)}(`);
  const inCore = new Set(functions.filter((item) => calls(textOf('sm_core.c'), item.name)).map((item) => item.name));
  const inLogic = new Set(functions.filter((item) => calls(textOf('sm_user_logic.c'), item.name)).map((item) => item.name));
  // Callers come after their callees: from the last one on, a callee follows its caller into its file.
  const code = new Map<string, string>();
  for (const item of [...functions].reverse()) {
    if (!inCore.has(item.name) && !inLogic.has(item.name)) continue;
    const body = renderFunction(ir, item, false).code;
    for (const callee of functions) {
      if (callee === item || !calls(body.slice(body.indexOf('{')), callee.name)) continue;
      (inLogic.has(item.name) ? inLogic : inCore).add(callee.name);
    }
  }
  const prototypes: string[] = [];
  const core: string[] = [];
  const logic: string[] = [];
  for (const item of functions) {
    const shared = inCore.has(item.name) && inLogic.has(item.name);
    if (shared) prototypes.push(`${renderFunction(ir, item, false).signature};`);
    if (inLogic.has(item.name)) logic.push(renderFunction(ir, item, !shared).code);
    else if (inCore.has(item.name)) core.push(renderFunction(ir, item, true).code);
    code.set(item.name, '');
  }
  if (functionsCanLoop(ir)) {
    core.unshift(lines('#ifdef ADIA_TESTING', `uint32_t SM_Test_FlowLimit = ${SM_FLOW_LIMIT}U;`, '#endif'));
  }
  const insert = (content: string, blocks: readonly string[]): string => {
    if (blocks.length === 0) return content;
    const rows = content.split('\n');
    let at = rows.findIndex((row, index) => rows[index + 1] === '{' && /^[A-Za-z_].*\(.*\)$/.test(row));
    if (at < 0) at = rows.length - 1;
    while (at > 0 && /^\s*(\/\*|\*)/.test(rows[at - 1])) at -= 1;
    rows.splice(at, 0, ...blocks.join('\n').split('\n'));
    const text = rows.join('\n');
    return usesCMath(blocks.join('\n')) && !text.includes('#include <math.h>') ? `#include <math.h>\n${text}` : text;
  };
  return files.map((file) => {
    if (file.name === 'sm_core.c') return { ...file, content: insert(file.content, core) };
    if (file.name === 'sm_user_logic.c') return { ...file, content: insert(file.content, logic) };
    if (file.name === 'sm_user_logic.h' && prototypes.length > 0) {
      return { ...file, content: file.content.replace('#endif /* SM_USER_LOGIC_H */', `${prototypes.join('\n')}\n\n#endif /* SM_USER_LOGIC_H */`) };
    }
    return file;
  });
};

/** The transitions of one phase of a state, in the order they are tried. */
const phaseRoots = (ir: SemanticModel, stateId: string, phase: 'outer' | 'inner'): SemanticTransition[] => {
  const kinds: ReadonlyArray<SemanticTransition['kind']> = phase === 'outer'
    ? ['outer', 'external-self'] : ['inner', 'internal-action'];
  return (ir.transitionsBySource[stateId] ?? []).map((id) => ir.transitions[id])
    .filter((transition) => kinds.includes(transition.kind)).sort(byFlowOrder);
};

/** An evaluation whose result no branch tests (there is only one outcome) is called for its effect. */
const withoutUnreadResult = (prelude: string, result: string, branches: ReadonlyArray<{ condition: string }>): string =>
  (branches.some((branch) => branch.condition !== 'true') ? prelude
    : prelude.replace(`const uint32_t ${result} = `, '(void)'));

/**
 * The transitions of one phase of a state in a flow chart, when some of them go through a junction or have a condition
 * action; otherwise null and the plain branches are rendered.
 */
const renderStateFlow = (
  core: CoreFunctions,
  stateId: string,
  phase: 'outer' | 'inner',
): { prelude: string; branches: StepBranch[]; canStop: boolean; canExhaust: boolean; stopValue: boolean } | null => {
  const { ir } = core;
  if (!usesFlowEvaluation(ir)) return null;
  const roots = phaseRoots(ir, stateId, phase);
  if (!roots.some((root) => root.destinationKind === 'junction' || root.conditionActions !== undefined)) return null;
  const graph = flowGraph(ir, roots, stateId);
  if (graph.segments.length === 0) return null;
  const result = phase === 'outer' ? 'sm_flow_outer' : 'sm_flow_inner';
  // Only an outer evaluation tells a junction that goes nowhere from no path at all, and only where both can happen
  // before inner transitions.
  const stopValue = phase === 'outer' && graph.canStop && graph.canExhaust && (ir.transitionsBySource[stateId] ?? [])
    .some((id) => ir.transitions[id].kind === 'inner' || ir.transitions[id].kind === 'internal-action');
  const name = `SM_Flow_${phase === 'outer' ? 'Outer' : 'Inner'}_${core.stateNumber(stateId)}`;
  const flow = renderFlow(core, name, result, graph, stateId, stopValue);
  const branches: StepBranch[] = flow.finals.map(({ result: number, segment }) => {
    // Exit and entry lists depend on the source and the final destination only.
    const owner = roots.find((root) => root.routes.some((route) =>
      route.transitionIds[route.transitionIds.length - 1] === segment.transition.id))!;
    const route = owner.routes.find((item) => item.transitionIds[item.transitionIds.length - 1] === segment.transition.id)!;
    return {
      transition: owner,
      route,
      condition: `${result} == ${number}U`,
      canFault: flow.canFault || graph.limited,
      body: renderCommitRoute(core, owner, route, '', flow.actionsOf(segment)),
    };
  });
  // Without any other outcome the last path needs no test.
  if (branches.length > 0 && !graph.canExhaust && !graph.canStop && !graph.limited && !flow.canFault) {
    branches[branches.length - 1] = { ...branches[branches.length - 1], condition: 'true' };
  }
  const prelude = stopValue ? flow.prelude : withoutUnreadResult(flow.prelude, result, branches);
  return { prelude, branches, canStop: graph.canStop, canExhaust: graph.canExhaust, stopValue };
};

const renderDefaultFlow = (core: CoreFunctions, junctionId: string, noPath: string, indent: string): string => {
  const { ir } = core;
  const roots = segmentsOfJunction(ir, junctionId, true);
  const graph = flowGraph(ir, roots, undefined);
  if (graph.segments.length === 0) return renderIfChain([], noPath, indent);
  const flow = renderFlow(core, `SM_Flow_Default_${core.junctionNumber(junctionId)}`, 'sm_flow', graph, undefined, false);
  const branches = flow.finals.map(({ result, segment }) => ({
    condition: `sm_flow == ${result}U`,
    body: joinCode(flow.actionsOf(segment), `${core.enterState(segment.transition.destinationStateId)}(instance);`),
  }));
  if (branches.length > 0 && noPath === '' && !flow.canFault) {
    branches[branches.length - 1] = { ...branches[branches.length - 1], condition: 'true' };
  }
  return indentBlock(joinCode(withoutUnreadResult(flow.prelude, 'sm_flow', branches), renderIfChain(branches, noPath, '')), indent);
};

const transitionTrace = (ir: SemanticModel, transition: SemanticTransition): { before: string; after: string } => {
  const traceId = `TRACE-TRANS-${toCIdentifier(transition.id).toUpperCase()}`;
  return {
    before: `/* TRACE-BEGIN: traceId=${traceId} symbol=sm_trans_${toCIdentifier(transition.id).toLowerCase()}${traceRequirementsSuffix(ir, transition.id)} */`,
    after: `/* TRACE-END: traceId=${traceId} */`,
  };
};

/** A branch of a step; `body` replaces the commit of the route (flow charts). */
type StepBranch = ReturnType<typeof transitionBranches>[number] & { body?: string };

/**
 * One wake-up of a state as a single-exit structure: outer transitions; when none fires, during actions, X-Bridges
 * step, inner transitions, substates.
 */
const renderStateStep = (core: CoreFunctions, state: SemanticState): string => {
  const { ir } = core;
  const fault = core.faults.any;
  const latches = (actions: SemanticState['entryActions']): boolean =>
    actions.some((action) => isLatchingCall(renderCAction(action, ir.variables)));
  const eventActions = state.eventActions ?? [];
  const duringCanFault = latches(state.duringActions) || eventActions.some((item) => latches(item.actions));

  const children = joinCode(...state.childLayerIds.map((layerId) => {
    const execute = core.executeLayer(layerId);
    return execute === null ? null : `${execute}(instance);`;
  }));
  const flowOuter = renderStateFlow(core, state.id, 'outer');
  // Where every way past the outer transitions ends at a junction, the inner transitions are never tried.
  const innerSkipped = flowOuter?.canStop === true && !flowOuter.canExhaust;
  const flowInner = innerSkipped ? null : renderStateFlow(core, state.id, 'inner');
  const inner: StepBranch[] = innerSkipped ? [] : flowInner?.branches ?? transitionBranches(core, state.id, 'inner');
  // A transition that enters a substate ends the step of this state; an internal action does not.
  const needsStay = children !== ''
    && inner.some((branch) => branch.transition.kind === 'internal-action')
    && inner.some((branch) => branch.transition.kind !== 'internal-action');
  const onlyLeaving = inner.every((branch) => branch.transition.kind !== 'internal-action');
  let innerChain = renderIfChain(inner.map((branch) => ({
    condition: branch.condition,
    body: joinCode(
      branch.body ?? renderCommitRoute(core, branch.transition, branch.route, ''),
      needsStay && branch.transition.kind !== 'internal-action' ? 'sm_stay = false;' : null,
    ),
    ...(branch.body === undefined ? transitionTrace(ir, branch.transition) : {}),
  })), onlyLeaving ? children : '', '');
  if (flowInner !== null) innerChain = joinCode('{', indentBlock(joinCode(flowInner.prelude, innerChain), '    '), '}');
  // A transition whose guard is always false has no code, so nothing ends the step.
  const canLeave = needsStay && innerChain.includes('sm_stay = false;');
  let afterDuring = onlyLeaving
    ? (inner.length === 0 && flowInner === null ? children : innerChain)
    : joinCode(innerChain, canLeave ? joinCode('if (sm_stay) {', indentBlock(children, '    '), '}') : children);
  // An outer path that ended at a junction leaves the inner transitions untried.
  if (flowOuter?.canStop === true && !innerSkipped && (inner.length > 0 || flowInner !== null)) {
    afterDuring = joinCode(
      'if (sm_flow_outer == 0U) {', indentBlock(afterDuring, '    '), '}',
      'else {', indentBlock(children === '' ? '/* Ended at a junction. */' : children, '    '), '}',
    );
  }

  // The during action, then the event actions of the event of this wake-up.
  const during = joinCode(
    state.duringActions.length > 0 ? `${cStateActionSymbol(stateNode(ir, state.id), 'During')}(instance);` : null,
    ...eventActions.map((item, at) => (item.actions.length === 0 ? null : joinCode(
      `if (instance->current_event == ${item.eventEnum}) {`,
      `    ${cStateActionSymbol(stateNode(ir, state.id), `On_${at + 1}`)}(instance);`,
      '}',
    ))),
  );
  let rest: string;
  if (state.xBridges === null) {
    rest = joinCode(during, unlessFaulted(duringCanFault && inner.length > 0, afterDuring));
  } else {
    const step = `${xbStateFunction(state, 'Step')}(instance);`;
    const trace = `SM_TraceAction(instance, ${renderCStringLiteral(`xbridges:${stateActionLabel(state)}`)});`;
    // The X-Bridges dataflow is sample-time driven: it steps on tick wake-ups only, never on events.
    const stepped = (ir.events ?? []).length > 0
      ? joinCode(
        'if (instance->current_event == SM_EVT_NONE) {',
        `    ${step}`,
        indentBlock(unlessFaulted(true, trace), '    '),
        '}',
        unlessFaulted(true, afterDuring),
      )
      : joinCode(step, unlessFaulted(true, joinCode(trace, afterDuring)));
    rest = joinCode(during, unlessFaulted(fault && during !== '', stepped));
  }

  const outer: StepBranch[] = flowOuter?.branches ?? transitionBranches(core, state.id, 'outer');
  let outerChain = renderIfChain(outer.map((branch) => ({
    condition: branch.condition,
    body: branch.body ?? renderCommitRoute(core, branch.transition, branch.route, ''),
    ...(branch.body === undefined ? transitionTrace(ir, branch.transition) : {}),
  })), unlessFaulted(fault && outer.some((branch) => branch.canFault), rest), '');
  if (flowOuter !== null) outerChain = joinCode('{', indentBlock(joinCode(flowOuter.prelude, outerChain), '    '), '}');
  const body = unlessFaulted(fault && core.faults.executed(state.id), outerChain);
  return body.includes('if (sm_stay) {') ? joinCode('bool sm_stay = true;', body) : body;
};

/**
 * `send(Event, State)`: the receiver handles the event as an event wake-up handles that state, then the event (or tick)
 * of the sender is back. An inactive receiver gets nothing. The sends form no cycle (smSends), so nothing recurses.
 */
const renderSendFunction = (core: CoreFunctions, send: SendNode): string => {
  const execute = core.executeState(send.stateId);
  return lines(
    `/* send(${cCommentText(send.event)}, ${cCommentText(core.ir.states[send.stateId].name)}) */`,
    `void ${cSendFunction(send)}(ADIA_Instance_t *instance)`,
    '{',
    execute === null ? '    (void)instance;' : lines(
      `    if (instance->state_active[${stateIndex(core.ir, send.stateId)}]) {`,
      '        const SM_Event_t sm_previous = instance->current_event;',
      `        instance->current_event = ${sentEventEnum(send)};`,
      `        ${execute}(instance);`,
      '        instance->current_event = sm_previous;',
      '    }',
    ).trimEnd(),
    '}',
  );
};

const traceRequirementsSuffix = (ir: SemanticModel, id: string): string => {
  const ids = ir.traceableElements?.find((element) => element.id === id)?.requirementIds ?? [];
  return ids.length > 0
    ? ` requirements=${ids.map((id) => id.replace(/[^A-Za-z0-9_.:-]/g, '_')).join(',')}`
    : '';
};

const cCommentText = (value: string): string => value
  .replaceAll('*/', '* /')
  .replace(/[\r\n]+/g, ' ');

const stateTraceComment = (state: SemanticState): string =>
  `/* State: ${cCommentText(state.name)} | Model ID: ${cCommentText(state.id)} | C enum: ${state.enumName} */`;

/** SM_Event_t: SM_EVT_NONE, the signal events, then the call events (only for charts with signal / call triggers). */
const renderEventEnum = (ir: SemanticModel): string[] => {
  const events = [...(ir.events ?? [])].sort((left, right) =>
    (left.kind === right.kind ? 0 : left.kind === 'signal' ? -1 : 1)
    || left.enumName.localeCompare(right.enumName));
  if (events.length === 0) return [];
  return [
    'typedef enum {',
    '    SM_EVT_NONE = 0,',
    ...events.map((event, eventIndex) =>
      `    ${event.enumName}${eventIndex === events.length - 1 ? '' : ','}`),
    '} SM_Event_t;',
    `#define SM_NUM_EVENTS ${events.length + 1}U`,
    '',
  ];
};

const tickToleranceOf = (ir: SemanticModel): number => (ir.verification.tickToleranceMs > 0
  ? ir.verification.tickToleranceMs
  : Math.max(1, Math.floor(ir.tickMs / 10)));

/** The last enumerators of SM_Error_t: the ones only some charts need follow SM_ERR_INVALID_ARGUMENT. */
const renderErrorTail = (ir: SemanticModel): string[] => {
  const names = [
    'SM_ERR_INVALID_ARGUMENT',
    ...(isDivisionGuarded() ? ['SM_ERR_ARITHMETIC'] : []),
    ...(hasFlowLimit(ir) ? ['SM_ERR_FLOW_LIMIT'] : []),
    ...(usesRangeErrors(ir) ? ['SM_ERR_RANGE'] : []),
    ...(usesIndexErrors(ir) ? ['SM_ERR_INDEX'] : []),
  ];
  return names.map((name, at) => `    ${name}${at === names.length - 1 ? '' : ','}`);
};

/** Some element is read or written with an index checked at run time. */
const usesIndexErrors = (ir: SemanticModel): boolean => {
  if (!usesArrays(ir)) return false;
  const actions = [
    ...Object.values(ir.states).flatMap(allStateActions),
    ...Object.values(ir.transitions).flatMap((transition) => [...transition.actions, ...(transition.conditionActions ?? [])]),
    ...calledFunctions(ir).flatMap((item) => [...item.decisions.flatMap((decision) => decision.actions),
      ...Object.values(item.transitions).flatMap((transition) => transition.conditionActions ?? [])]),
  ];
  const guards = [
    ...Object.values(ir.transitions).map((transition) => transition.guard),
    ...(ir.changeTriggers ?? []).map((change) => change.expression),
    ...calledFunctions(ir).flatMap(functionExpressions),
  ];
  return actions.some((action) => actionHasCheckedIndex(ir, action)) || guards.some((guard) => hasCheckedElement(ir, guard));
};

const sortedVariables = (ir: SemanticModel): SemanticVariable[] =>
  Object.values(ir.variables).sort((left, right) => left.id.localeCompare(right.id));

const renderEnumTypes = (ir: SemanticModel): string[] => (ir.enumTypes ?? []).flatMap((type) => [
  `/* Enumeration ${cCommentText(type.name)}. A variable of it is stored as int32_t. */`,
  'typedef enum {',
  ...type.literals.map((literal, at) => `    ${cEnumLiteralName(type.name, literal.name)} = ${literal.value === -2147483648
    ? '(-2147483647 - 1)' : literal.value}${at === type.literals.length - 1 ? '' : ','}`),
  `} ${cEnumTypeName(type.name)};`,
  '',
]);

/** A struct member; unit and description of the data are its comment. */
const dataMember = (variable: SemanticVariable): string => {
  const scaling = fractionOf(variable) > 0 ? fixdtText(variable.type, variable.fractionLength!) : '';
  const note = [scaling, variable.unit ? `[${variable.unit}]` : '', variable.description ?? ''].join(' ').trim();
  const text = cCommentText(note).replace(/\/(?=[*/])/g, '/ ').replace(/[^\x20-\x7e]/g, '?');
  const extents = (variable.dimensions ?? []).map((extent) => `[${extent}U]`).join('');
  return `    ${renderCType(variable.type)} ${variable.cName}${extents};${note === '' ? '' : ` /* ${text} */`}`;
};

/** Constants and parameters stand outside the instance, in const data. */
const CALIBRATION = [
  { scope: 'constant', type: 'SM_Constants_t', object: 'SM_Constants', brief: 'Constants of the chart.' },
  { scope: 'parameter', type: 'SM_Parameters_t', object: 'SM_Parameters', brief: 'Calibration parameters of the chart.' },
] as const;

const renderCalibrationDeclarations = (ir: SemanticModel): string[] => CALIBRATION.flatMap((group) => {
  const members = sortedVariables(ir).filter((variable) => variable.scope === group.scope);
  return members.length === 0 ? [] : [
    `/* ${group.brief} */`,
    'typedef struct {',
    ...members.map(dataMember),
    `} ${group.type};`,
    `extern const ${group.type} ${group.object};`,
    '',
  ];
});

/** The value of one member, or the braces of an array row by row. */
const initializerOf = (variable: SemanticVariable): string => {
  const { dimensions, initialElements } = variable;
  if (dimensions === undefined) return renderCInitialValue(variable);
  const elements = initialElements!.map((initialValue) => renderCInitialValue({ ...variable, initialValue }));
  const braces = (items: readonly string[]): string => `{${items.join(', ')}}`;
  return dimensions.length === 1 ? braces(elements) : braces(Array.from({ length: dimensions[0] }, (_, row) =>
    braces(elements.slice(row * dimensions[1], (row + 1) * dimensions[1]))));
};

/** `body` for every element of an array, in a block with its own counters. */
const forEachElement = (dimensions: readonly number[], body: (subscripts: string) => string[], indent: string): string[] => {
  const counters = dimensions.length === 1 ? ['sm_i'] : ['sm_row', 'sm_column'];
  const rows = counters.reduceRight((inner, name, at) => [
    `for (${name} = 0U; ${name} < ${dimensions[at]}U; ++${name}) {`, ...inner.map((row) => `    ${row}`), '}',
  ], body(counters.map((name) => `[${name}]`).join('')));
  return ['{', ...counters.map((name) => `    uint32_t ${name};`), ...rows.map((row) => `    ${row}`), '}']
    .map((row) => `${indent}${row}`);
};

/** The statements that give a variable of the instance its initial value. */
const initialStatements = (variable: SemanticVariable): string[] => {
  const member = `instance->data.${variable.cName}`;
  const value = (initialValue: number | boolean): string =>
    `(${renderCType(variable.type)})(${renderCInitialValue({ ...variable, initialValue })})`;
  const { dimensions, initialElements } = variable;
  if (dimensions === undefined) return [`        ${member} = ${value(variable.initialValue)};`];
  if (initialElements!.every((item) => item === initialElements![0])) {
    return forEachElement(dimensions, (subscripts) => [`${member}${subscripts} = ${value(initialElements![0])};`], '        ');
  }
  return initialElements!.map((item, at) => `        ${member}${elementSuffixU(dimensions, at)} = ${value(item)};`);
};

const elementSuffixU = (dimensions: readonly number[], at: number): string =>
  elementSuffix(dimensions, at).replace(/\d+/g, (index) => `${index}U`);

const renderCalibrationDefinitions = (ir: SemanticModel): string[] => CALIBRATION.flatMap((group) => {
  const members = sortedVariables(ir).filter((variable) => variable.scope === group.scope);
  return members.length === 0 ? [] : [
    `const ${group.type} ${group.object} = {`,
    ...members.map((variable, at) => `    ${initializerOf(variable)}${at === members.length - 1 ? '' : ','}`),
    '};',
    '',
  ];
});

/** Inputs with a range or an enumeration type, checked at the start of every wake-up. */
const renderInputCheck = (ir: SemanticModel): string[] => {
  const fixed = usesFixedPoint(ir);
  const inputs = sortedVariables(ir).filter(isCheckedInput);
  if (inputs.length === 0) return [];
  const bound = (value: number): string => (/[.eE]/.test(String(value)) ? String(value) : `${value}.0`);
  const tests = inputs.flatMap((variable) => {
    const test = (member: string): string[] => {
      // With fixed point, integer data are compared as the stored integers.
      const integers = fixed && getTypeBounds(variable.type) !== null && variable.enumType === undefined;
      const stored = integers ? storedRange(variable) : undefined;
      const valid = integers ? [
        variable.minimum === undefined ? null : `((int64_t)${member} >= ${int64Literal(stored!.low)})`,
        variable.maximum === undefined ? null : `((int64_t)${member} <= ${int64Literal(stored!.high)})`,
      ].filter((item) => item !== null).join(' && ') : variable.enumType !== undefined
        ? (ir.enumTypes ?? []).find((type) => type.name === variable.enumType)!.literals
          .map((literal) => `(${member} == (int32_t)${cEnumLiteralName(variable.enumType!, literal.name)})`).join(' || ')
        : [
          variable.minimum === undefined ? null : `((double)${member} >= ${bound(variable.minimum)})`,
          variable.maximum === undefined ? null : `((double)${member} <= ${bound(variable.maximum)})`,
        ].filter((item) => item !== null).join(' && ');
      return [`if (!(${valid})) {`, '    valid = false;', '}'];
    };
    const member = `instance->data.${variable.cName}`;
    return variable.dimensions === undefined
      ? test(member).map((row) => `    ${row}`)
      : forEachElement(variable.dimensions, (subscripts) => test(`${member}${subscripts}`), '    ');
  });
  return [
    '/* Inputs outside their range, or holding no literal of their enumeration (also NaN). */',
    'static void SM_Check_Inputs(ADIA_Instance_t *instance)',
    '{',
    '    bool valid = true;',
    ...tests,
    '    if (!valid) {',
    '        instance->error_status = SM_ERR_RANGE;',
    '    }',
    '}',
    '',
  ];
};

export const renderConfigHeader = (ir: SemanticModel): string => {
  const remembered = deepHistoryEntries(ir);
  const index = buildIndex(ir);
  const states = orderedStates(ir);
  const layers = orderedLayers(ir);
  const variables = sortedVariables(ir).filter((variable) => !isCalibration(variable));
  return lines(
    '#ifndef SM_CONFIG_H',
    '#define SM_CONFIG_H',
    '',
    ir.verification.cStandard === 'c90'
      ? '#include "sm_c90_types.h"'
      : lines(
          '#include <stdbool.h>',
          '#include <stdint.h>',
        ),
    // Exactly one declaration of the instance type: sm_xbridges.h declares it when the chart has X-Bridges states.
    orderedStates(ir).some((state) => state.xBridges !== null)
      ? '#include "sm_xbridges.h"'
      : 'typedef struct ADIA_Instance ADIA_Instance_t;',
    '',
    `#define SM_TICK_MS ${ir.tickMs}U`,
    `#define SM_TICK_TOLERANCE_MS ${ir.verification.tickToleranceMs > 0 ? ir.verification.tickToleranceMs : Math.max(1, Math.floor(ir.tickMs / 10))}U`,
    `#define SM_TICK_MIN_MS ${Math.max(0, ir.tickMs - (ir.verification.tickToleranceMs > 0 ? ir.verification.tickToleranceMs : Math.max(1, Math.floor(ir.tickMs / 10))))}U`,
    `#define SM_TICK_MAX_MS ${ir.tickMs + (ir.verification.tickToleranceMs > 0 ? ir.verification.tickToleranceMs : Math.max(1, Math.floor(ir.tickMs / 10)))}U`,
    '#if (SM_TICK_MAX_MS != (SM_TICK_MS + SM_TICK_TOLERANCE_MS)) || (SM_TICK_MIN_MS > SM_TICK_MS)',
    '#error "The tick window does not match the tick period and tolerance"',
    '#endif',
    `#define SM_NUM_STATES ${states.length}U`,
    `#define SM_NUM_LAYERS ${layers.length}U`,
    `#define SM_NUM_ACTIVE_SLOTS ${ir.activeSlotCount}U`,
    ...(remembered.length > 0 ? [`#define SM_NUM_DEEP_HISTORY ${remembered.length}U`] : []),
    ...layers.map((layer) =>
      `#define ${layerMacro(layer)} ${index.layerNumber.get(layer.id)!}U`),
    ...states.flatMap((state) => [
      stateTraceComment(state),
      `#define ${stateIndex(ir, state.id)} ${index.stateNumber.get(state.id)!}U`,
    ]),
    '',
    'typedef enum {',
    '    SM_NODE_INVALID = 0,',
    ...states.map((state, stateOffset) =>
      `    ${stateNode(ir, state.id)} = ${stateOffset + 1}${stateOffset === states.length - 1 ? '' : ','}`),
    '} SM_Node_t;',
    '',
    'typedef enum {',
    '    SM_ERR_NONE = 0,',
    '    SM_ERR_NULL_INSTANCE,',
    '    SM_ERR_TIMING,',
    '    SM_ERR_CONFIGURATION,',
    '    SM_ERR_SAFETY_VIOLATION,',
    '    SM_ERR_XBRIDGES_NUMERIC,',
    ...renderErrorTail(ir),
    '} SM_Error_t;',
    ...(hasFlowLimit(ir) ? [
      '',
      '/* Segments one evaluation of a flow chart may take before SM_ERR_FLOW_LIMIT is latched. */',
      ...(functionsCanLoop(ir) ? [
        '#ifdef ADIA_TESTING',
        '/* Fault injection: a unit test lowers the limit to run the reaction of a loop no input makes endless. */',
        'extern uint32_t SM_Test_FlowLimit;',
        '#define SM_FLOW_LIMIT SM_Test_FlowLimit',
        '#else',
        `#define SM_FLOW_LIMIT ${SM_FLOW_LIMIT}U`,
        '#endif',
      ] : [`#define SM_FLOW_LIMIT ${SM_FLOW_LIMIT}U`]),
    ] : []),
    '',
    ...renderEventEnum(ir),
    ...renderEnumTypes(ir),
    'typedef uint32_t SM_Group_t;',
    '',
    '#ifdef SM_TRACE_ENABLED',
    'typedef struct {',
    '    const char *action;',
    '} SM_TraceEvent_t;',
    'typedef void (*SM_TraceSink_t)(const SM_TraceEvent_t *event);',
    '#endif',
    '',
    'typedef struct {',
    variables.length === 0
      ? '    uint8_t reserved;'
      : variables.map(dataMember).join('\n'),
    '} SM_Data_t;',
    '',
    ...renderCalibrationDeclarations(ir),
    ...(ir.watchedVariables === undefined ? [] : [
      '/* Variables hasChanged... watches, sampled at the start of each wake-up. */',
      'typedef struct {',
      ...ir.watchedVariables.map((id) => `    ${renderCType(ir.variables[id].type)} ${ir.variables[id].cName};`),
      '} SM_Watched_t;',
      '',
    ]),
    'struct ADIA_Instance {',
    '    SM_Data_t data;',
    ...renderXBInstanceMembers(ir).map((member) => `    ${member}`),
    '    SM_Node_t active_states[(SM_NUM_ACTIVE_SLOTS > 0U) ? SM_NUM_ACTIVE_SLOTS : 1U];',
    ...(hasHistoryJunction(ir)
      ? ['    SM_Node_t history_states[(SM_NUM_ACTIVE_SLOTS > 0U) ? SM_NUM_ACTIVE_SLOTS : 1U];']
      : []),
    '    bool state_active[SM_NUM_STATES + 1U];',
    '    uint32_t state_timers[SM_NUM_STATES + 1U];',
    ...(usesChartTime(ir) ? ['    /* Time since SM_Init or SM_Reset, for the diagrams with held block states. */', '    double chart_time_ms;'] : []),
    ...(ir.everyCounters === undefined ? [] : [`    uint32_t every_phase[${ir.everyCounters.length}U];`]),
    ...(ir.watchedVariables === undefined ? [] : [
      '    SM_Watched_t watched_previous;',
      '    SM_Watched_t watched_current;',
    ]),
    ...(deepHistoryEntries(ir).length > 0 ? [
      '    /* One entry for each state below a layer with a deep history junction: active when the layer was last left. */',
      '    bool deep_history[SM_NUM_DEEP_HISTORY];',
    ] : []),
    '    SM_Error_t error_status;',
    '    bool fault_latched;',
    ...((ir.events ?? []).length > 0 ? ['    SM_Event_t current_event;'] : []),
    ...((ir.changeTriggers ?? []).length > 0
      ? [
        `    bool change_prev[${ir.changeTriggers!.length}U];`,
        `    bool change_edge[${ir.changeTriggers!.length}U];`,
      ]
      : []),
    '#ifdef SM_TRACE_ENABLED',
    '    SM_TraceSink_t trace_sink;',
    '#endif',
    '};',
    '',
    '#endif /* SM_CONFIG_H */',
  );
};

const documented = (brief: string, declaration: string): string => `/** @brief ${brief} */\n${declaration}`;

export const renderCoreHeader = (
  options: CGeneratorOptions = {},
  ir?: SemanticModel,
  helpers: readonly string[] = [],
): string => {
  const history = ir === undefined || hasHistoryJunction(ir);
  const traces = ir === undefined || renderCoreSource(ir, options, []).includes('void SM_Trace_Emit(');
  return lines(
    '#ifndef SM_CORE_H',
    '#define SM_CORE_H',
    '',
    '#include "sm_config.h"',
    '',
    documented('Initialises the instance and performs the default entry of the chart.',
      'SM_Error_t SM_Init(ADIA_Instance_t *instance);'),
    documented('Exits every state, restores the initial data and enters the chart again.',
      'SM_Error_t SM_Reset(ADIA_Instance_t *instance);'),
    documented('Copies the mapped input channels into the model variables.',
      'SM_Error_t SM_ReadInputs(ADIA_Instance_t *instance);'),
    documented('Executes one periodic wake-up; delta_ms is checked against the tick window.',
      'SM_Error_t SM_Step(ADIA_Instance_t *instance, uint32_t delta_ms);'),
    ...((ir?.events ?? []).length > 0
      ? [documented('Executes one event wake-up.', 'SM_Error_t SM_Dispatch(ADIA_Instance_t *instance, SM_Event_t event);')]
      : []),
    ...(ir === undefined ? [] : sentPairs(ir).map((send) => documented(
      'send() of the chart: the receiver handles the event at once. Called by the chart itself.',
      `void ${cSendFunction(send)}(ADIA_Instance_t *instance);`))),
    documented('Writes the mapped model variables to the output channels.',
      'SM_Error_t SM_WriteOutputs(ADIA_Instance_t *instance);'),
    documented('SM_ReadInputs() followed by SM_WriteOutputs().', 'SM_Error_t SM_Sync_IO(ADIA_Instance_t *instance);'),
    documented('Active state of an active slot, or SM_NODE_INVALID.',
      'SM_Node_t SM_GetActiveSlot(const ADIA_Instance_t *instance, uint32_t slot);'),
    documented('Active state of an exclusive layer, or SM_NODE_INVALID.',
      'SM_Node_t SM_GetLayerActive(const ADIA_Instance_t *instance, uint32_t layer);'),
    documented('True when the state is active.', 'bool SM_IsStateActive(const ADIA_Instance_t *instance, SM_Node_t state);'),
    documented('Deprecated: use SM_GetActiveSlot(). The argument is an active-slot ID.',
      'SM_Node_t SM_GetActive(const ADIA_Instance_t *instance, SM_Group_t slot);'),
    documented('The latched error of the instance.', 'SM_Error_t SM_GetError(const ADIA_Instance_t *instance);'),
    ...(options.platform === 'autosar'
      ? [
        '/* AUTOSAR platform: latches an externally detected fault (e.g. persistent loss of a required input) as SM_ERR_SAFETY_VIOLATION, */',
        '/* exactly like a fault the core detects itself: every state is exited and, in safety mode, the safe state is entered. */',
        'SM_Error_t SM_Report_External_Fault(ADIA_Instance_t *instance);',
      ]
      : []),
    ...(helpers.length > 0
      ? [
        '/* Guarded arithmetic: a zero divisor or a non-finite result latches SM_ERR_ARITHMETIC. */',
        ...helpers.map((name) => (FIXED_HELPERS[name] !== undefined ? fixedPrototype(name) : name === 'SM_Coerce_Integer'
          ? 'double SM_Coerce_Integer(ADIA_Instance_t *instance, double value, double minimum, double maximum, bool fault_on_overflow);'
          : name === 'SM_Coerce_Real'
            ? 'double SM_Coerce_Real(ADIA_Instance_t *instance, double value, bool single_precision, bool fault_on_overflow);'
          : name === 'SM_Min' || name === 'SM_Max'
            ? `double ${name}(double left, double right);`
          : name === 'SM_Saturate'
            ? 'double SM_Saturate(double value, double minimum, double maximum);'
          : name === 'SM_Round'
            ? 'double SM_Round(double value);'
          : name === 'SM_Index'
            ? 'uint32_t SM_Index(ADIA_Instance_t *instance, double value, uint32_t size);'
          : name === 'SM_Range'
            ? 'double SM_Range(ADIA_Instance_t *instance, double value, double low, double high, double kept);'
            : `double ${name}(ADIA_Instance_t *instance, double dividend, double divisor);`)),
      ]
      : []),
    '#ifdef SM_TRACE_ENABLED',
    'void SM_SetTraceSink(ADIA_Instance_t *instance, SM_TraceSink_t sink);',
    ...(traces
      ? [
        'void SM_Trace_Emit(ADIA_Instance_t *instance, const char *action);',
        '#define SM_TraceAction(instance, action) SM_Trace_Emit((instance), (action))',
        '#else',
        '#define SM_TraceAction(instance, action) ((void)0)',
      ]
      : []),
    '#endif',
    '',
    '#ifdef ADIA_TESTING',
    'SM_Error_t SM_Test_SetActiveState(ADIA_Instance_t *instance, uint32_t slot, SM_Node_t state);',
    'SM_Error_t SM_Test_SetStateActive(ADIA_Instance_t *instance, SM_Node_t state, bool active);',
    'SM_Error_t SM_Test_SetStateTimer(ADIA_Instance_t *instance, SM_Node_t state, uint32_t timer_ms);',
    ...(history
      ? [
        'SM_Error_t SM_Test_SetHistoryState(ADIA_Instance_t *instance, uint32_t slot, SM_Node_t state);',
      ]
      : []),
    ...(ir === undefined || deepHistoryEntries(ir).length > 0
      ? [
        'SM_Error_t SM_Test_SetDeepHistory(ADIA_Instance_t *instance, uint32_t layer, SM_Node_t state, bool active);',
      ]
      : []),
    '#endif',
    '',
    '#endif /* SM_CORE_H */',
  );
};

const userActions = (state: SemanticState): Array<{
  suffix: 'Entry' | 'During' | 'Exit' | `On_${number}`; label: string; actions: SemanticState['entryActions'];
}> => [
  { suffix: 'Entry' as const, label: `entry:${stateActionLabel(state)}`, actions: state.entryActions },
  // A terminal state is never executed.
  { suffix: 'During' as const, label: `during:${stateActionLabel(state)}`, actions: state.terminal ? [] : state.duringActions },
  { suffix: 'Exit' as const, label: `exit:${stateActionLabel(state)}`, actions: state.exitActions },
  ...(state.eventActions ?? []).map((item, at) => ({
    suffix: `On_${at + 1}` as const,
    label: `on:${stateActionLabel(state)}:${item.eventEnum.replace(/^SM_EVT_SIG_/, '')}`,
    actions: item.actions,
  })),
].filter((item) => item.actions.length > 0);

/**
 * The function of a condition action. One that reads the time of the source state exists once per source, the others
 * once per transition.
 */
const conditionFunction = (ir: SemanticModel, transition: SemanticTransition, timerStateId: string | undefined): string => {
  const timed = (transition.conditionActions ?? []).some((action) => actionExpressions(action).flatMap((value) => expressionNodes(value))
    .some((node) => node.kind === 'temporal'));
  const source = timed && timerStateId !== undefined ? `_${stateNode(ir, timerStateId).replace(/^SM_ST_/, '')}` : '';
  return limitCIdentifierLength(`SM_CA_${toCIdentifier(transition.id).toUpperCase()}${source}`);
};

/** The condition action functions the evaluations of a flow chart call, in the order of their names. */
const conditionFunctions = (
  ir: SemanticModel,
): Array<{ name: string; transition: SemanticTransition; timerStateId: string | undefined }> => {
  if (!usesFlowEvaluation(ir)) return [];
  const found = new Map<string, { name: string; transition: SemanticTransition; timerStateId: string | undefined }>();
  const collect = (roots: readonly SemanticTransition[], timerStateId: string | undefined): void => {
    for (const { transition } of flowGraph(ir, roots, timerStateId).segments) {
      if ((transition.conditionActions?.length ?? 0) === 0) continue;
      const name = conditionFunction(ir, transition, timerStateId);
      found.set(name, { name, transition, timerStateId });
    }
  };
  // Phase by phase, as renderStateFlow builds the evaluations.
  for (const state of orderedStates(ir)) {
    if (state.terminal) continue;
    const outer = phaseRoots(ir, state.id, 'outer');
    collect(outer, state.id);
    if (outer.some((root) => root.destinationKind === 'junction' || root.conditionActions !== undefined)) {
      const graph = flowGraph(ir, outer, state.id);
      if (graph.canStop && !graph.canExhaust) continue;
    }
    collect(phaseRoots(ir, state.id, 'inner'), state.id);
  }
  for (const layer of orderedLayers(ir)) {
    if (layer.defaultEntryKind === 'junction' && layer.defaultEntryId !== null) {
      collect(segmentsOfJunction(ir, layer.defaultEntryId, true), undefined);
    }
  }
  return [...found.values()].sort((left, right) => left.name.localeCompare(right.name));
};

export const renderUserLogicHeader = (ir: SemanticModel): string => lines(
  '#ifndef SM_USER_LOGIC_H',
  '#define SM_USER_LOGIC_H',
  '',
  '#include "sm_config.h"',
  '',
  ...orderedStates(ir).flatMap((state) => [
    stateTraceComment(state),
    ...userActions(state).map(({ suffix }) =>
      `void ${cStateActionSymbol(stateNode(ir, state.id), suffix)}(ADIA_Instance_t *instance);`),
  ]),
  ...conditionFunctions(ir).map(({ name }) => `void ${name}(ADIA_Instance_t *instance);`),
  '',
  '#endif /* SM_USER_LOGIC_H */',
);

export const renderUserLogicSource = (ir: SemanticModel): string => {
  const body = renderUserLogicBody(ir);
  return `${lines(
    usesCMath(body) ? '#include <math.h>' : null,
    '#include "sm_core.h"',
    '#include "sm_user_logic.h"',
  )}\n${body}`;
};

const renderUserLogicBody = (ir: SemanticModel): string => lines(
  ...orderedStates(ir).flatMap((state) => (userActions(state).length === 0 ? [] : [
    stateTraceComment(state),
    ...userActions(state).map(({ suffix, label, actions }) => lines(
      `void ${cStateActionSymbol(stateNode(ir, state.id), suffix)}(ADIA_Instance_t *instance)`,
      '{',
      renderActions(ir, actions, label, '    ', state.id),
      '}',
    )),
  ])),
  ...conditionFunctions(ir).map(({ name, transition, timerStateId }) => lines(
    `/* Condition action of transition ${cCommentText(transition.id)}. */`,
    `void ${name}(ADIA_Instance_t *instance)`,
    '{',
    renderActions(ir, transition.conditionActions!, `condition:${transition.id}`, '    ', timerStateId),
    '}',
  )),
);

/** Which hierarchy tables another file reads; a table only sm_mapping.c reads has internal linkage (Rule 8.7). */
const sharedMappingTables = (ir: SemanticModel): { parentLayer: boolean; layerParent: boolean } => ({
  parentLayer: Object.keys(ir.layers).length > 1 || hasHistoryJunction(ir)
    || Object.values(ir.layers).some((layer) => layer.activeSlot === null),
  layerParent: Object.values(ir.states).some((state) => state.parentStateId !== null),
});

export const renderMappingHeader = (ir: SemanticModel): string => lines(
  '#ifndef SM_MAPPING_H',
  '#define SM_MAPPING_H',
  '',
  '#include "sm_config.h"',
  '',
  sharedMappingTables(ir).parentLayer ? 'extern const uint32_t SM_State_Parent_Layer_Map[SM_NUM_STATES + 1U];' : null,
  'extern const int32_t SM_State_Active_Slot_Map[SM_NUM_STATES + 1U];',
  sharedMappingTables(ir).layerParent ? 'extern const SM_Node_t SM_Layer_Parent_State_Map[SM_NUM_LAYERS];' : null,
  'extern const int32_t SM_Layer_Active_Slot_Map[SM_NUM_LAYERS];',
  '',
  'SM_Error_t SM_Validate_Mapping_Configuration(void);',
  '#ifdef ADIA_TESTING',
  'void SM_Test_SetMappingStatus(SM_Error_t status);',
  '#endif',
  '',
  '#endif /* SM_MAPPING_H */',
);

export const renderMappingSource = (ir: SemanticModel): string => {
  const states = orderedStates(ir);
  const layers = orderedLayers(ir);
  const mappingRows = layers.map((layer) => {
    const slot = layer.activeSlot === null ? 'NONE' : layer.activeSlot.toString();
    return ` * ${cCommentText(layer.name || layer.id)} | ${slot}`;
  });
  const shared = sharedMappingTables(ir);
  const c90 = ir.verification.cStandard === 'c90';
  const parentLayerTable = (indent: string): string[] => [
    `${indent}${indent === '' ? '' : 'static '}const uint32_t SM_State_Parent_Layer_Map[SM_NUM_STATES + 1U] = {`,
    ...(c90
      ? [`${indent}    0U,`, ...states.map((state) => `${indent}    ${layerMacro(ir.layers[state.layerId])},`)]
      : [`${indent}    [0] = 0U,`, ...states.map((state) => `${indent}    [${stateIndex(ir, state.id)}] = ${layerMacro(ir.layers[state.layerId])},`)]),
    `${indent}};`,
    ...(indent === '' ? [''] : []),
  ];
  const layerParentTable = (indent: string): string[] => {
    const parentOf = (layer: SemanticLayer): string =>
      (layer.parentStateId === null ? 'SM_NODE_INVALID' : stateNode(ir, layer.parentStateId));
    return [
      `${indent}${indent === '' ? '' : 'static '}const SM_Node_t SM_Layer_Parent_State_Map[SM_NUM_LAYERS] = {`,
      ...layers.map((layer) => `${indent}    ${c90 ? '' : `[${layerMacro(layer)}] = `}${parentOf(layer)},`),
      `${indent}};`,
      ...(indent === '' ? [''] : []),
    ];
  };
  return lines(
    '#include "sm_mapping.h"',
    '',
    '/*',
    ' * Active State Mapping',
    ' *',
    ' * Layer | Slot',
    ' * ------------------------------',
    ...mappingRows,
    ' *',
    ' * Parallel child states are tracked using state_active[].',
    ' * Layer IDs, active-slot IDs, and state IDs are distinct.',
    ' */',
    ...(shared.parentLayer ? parentLayerTable('') : []),
    'const int32_t SM_State_Active_Slot_Map[SM_NUM_STATES + 1U] = {',
    ...(ir.verification.cStandard === 'c90'
      ? ['    -1,', ...states.map((state) => `    ${state.activeSlot},`)]
      : ['    [0] = -1,', ...states.map((state) => `    [${stateIndex(ir, state.id)}] = ${state.activeSlot},`)]),
    '};',
    '',
    ...(shared.layerParent ? layerParentTable('') : []),
    'const int32_t SM_Layer_Active_Slot_Map[SM_NUM_LAYERS] = {',
    ...(ir.verification.cStandard === 'c90'
      ? layers.map((layer) => `    ${layer.activeSlot ?? -1},`)
      : layers.map((layer) => `    [${layerMacro(layer)}] = ${layer.activeSlot ?? -1},`)),
    '};',
    '',
    '#ifdef ADIA_TESTING',
    '/* Fault injection: the tables are constants, so a test cannot damage them. */',
    'static SM_Error_t sm_test_mapping_status = SM_ERR_NONE;',
    '',
    'void SM_Test_SetMappingStatus(SM_Error_t status)',
    '{',
    '    sm_test_mapping_status = status;',
    '}',
    '#endif',
    '',
    'SM_Error_t SM_Validate_Mapping_Configuration(void)',
    '{',
    '#ifdef ADIA_TESTING',
    '    SM_Error_t result = sm_test_mapping_status;',
    '#else',
    '    SM_Error_t result = SM_ERR_NONE;',
    '#endif',
    '    uint32_t layer_index;',
    '    uint32_t state_index;',
    '    uint32_t parent_layer;',
    '    int32_t slot;',
    '    SM_Node_t parent_state;',
    ...(shared.parentLayer ? [] : parentLayerTable('    ')),
    ...(shared.layerParent ? [] : layerParentTable('    ')),
    '    for (layer_index = 0U; layer_index < SM_NUM_LAYERS; ++layer_index) {',
    '        slot = SM_Layer_Active_Slot_Map[layer_index];',
    '        if ((slot < -1) || (slot >= (int32_t)SM_NUM_ACTIVE_SLOTS)) {',
    '            result = SM_ERR_CONFIGURATION;',
    '        }',
    '        parent_state = SM_Layer_Parent_State_Map[layer_index];',
    '        if ((uint32_t)parent_state > SM_NUM_STATES) {',
    '            result = SM_ERR_CONFIGURATION;',
    '        }',
    '    }',
    '    for (state_index = 1U; state_index <= SM_NUM_STATES; ++state_index) {',
    '        parent_layer = SM_State_Parent_Layer_Map[state_index];',
    '        if (parent_layer >= SM_NUM_LAYERS) {',
    '            result = SM_ERR_CONFIGURATION;',
    '        } else {',
    '            slot = SM_State_Active_Slot_Map[state_index];',
    '            if ((slot < -1) || (slot >= (int32_t)SM_NUM_ACTIVE_SLOTS)) {',
    '                result = SM_ERR_CONFIGURATION;',
    '            }',
    '            if (slot != SM_Layer_Active_Slot_Map[parent_layer]) {',
    '                result = SM_ERR_CONFIGURATION;',
    '            }',
    '        }',
    '    }',
    '    return result;',
    '}',
  );
};

export const renderSafetyHeader = (
  options: CGeneratorOptions = {},
  safetyMode = true,
): string => lines(
  '#ifndef SM_SAFETY_H',
  '#define SM_SAFETY_H',
  '',
  '#include "sm_config.h"',
  '',
  'SM_Error_t SM_Validate_State_Consistency(const ADIA_Instance_t *instance);',
  'void SM_ApplySafeOutputs(ADIA_Instance_t *instance);',
  (options.platform === 'autosar' && safetyMode)
    ? '/* Platform hook, defined by the AUTOSAR software component (safety mode only). */'
    : null,
  (options.platform === 'autosar' && safetyMode)
    ? 'void SM_Platform_ApplySafeOutputs(ADIA_Instance_t *instance);'
    : null,
  '',
  '#endif /* SM_SAFETY_H */',
);

export const renderSafetySource = (
  ir: SemanticModel,
  options: CGeneratorOptions = {},
): string => {
  const autosar = options.platform === 'autosar';
  const states = orderedStates(ir);
  const layers = orderedLayers(ir);
  const history = hasHistoryJunction(ir);
  const c90 = ir.verification.cStandard === 'c90';
  const mappedOutputs = ir.ioMappings.filter(
    (mapping) => mapping.direction === 'write',
  );
  // A check that no instance of this chart can fail is not generated: it would be unreachable code.
  const nested = states.some((state) => state.parentStateId !== null);
  const slotless = layers.filter((layer) => layer.activeSlot === null);
  const slotlessStates = states.some((state) => state.activeSlot < 0);
  const slotted = layers.length > slotless.length;
  const emptySlotless = slotless.some((layer) => layer.children.length === 0);
  const manyLayers = layers.length > 1;
  const slotOwnership = ir.activeSlotCount > 1 || slotlessStates;
  const fail = 'result = SM_ERR_CONFIGURATION;';
  return lines(
    '#include <stddef.h>',
    '#include "sm_safety.h"',
    '#include "sm_mapping.h"',
    (!autosar && (ir.safetyMode || mappedOutputs.length > 0))
      ? '#include "mcal_dio.h"'
      : null,
    '',
    'SM_Error_t SM_Validate_State_Consistency(const ADIA_Instance_t *instance)',
    '{',
    nested ? joinCode(
      '    static const SM_Node_t SM_State_Parent_Map[SM_NUM_STATES + 1U] = {',
      ...(c90
        ? ['        SM_NODE_INVALID,', ...states.map((state) => `        ${state.parentStateId === null ? 'SM_NODE_INVALID' : stateNode(ir, state.parentStateId)},`)]
        : ['        [0] = SM_NODE_INVALID,', ...states.map((state) => `        [${stateIndex(ir, state.id)}] = ${state.parentStateId === null ? 'SM_NODE_INVALID' : stateNode(ir, state.parentStateId)},`)]),
      '    };',
    ) : null,
    emptySlotless ? joinCode(
      '    static const bool SM_Layer_Has_Children_Map[SM_NUM_LAYERS] = {',
      ...(c90
        ? layers.map((layer) => `        ${layer.children.length > 0 ? 'true' : 'false'},`)
        : layers.map((layer) => `        [${layerMacro(layer)}] = ${layer.children.length > 0 ? 'true' : 'false'},`)),
      '    };',
    ) : null,
    '    SM_Error_t result = SM_ERR_NONE;',
    '    uint32_t layer_index;',
    '    uint32_t state_index;',
    ir.activeSlotCount > 0 ? '    uint32_t slot_index;' : null,
    ir.activeSlotCount > 0 ? '    SM_Node_t active_node;' : null,
    history && slotted ? '    SM_Node_t history_node;' : null,
    ir.activeSlotCount > 0 ? '    int32_t active_slot;' : null,
    nested ? '    SM_Node_t parent;' : null,
    nested ? '    bool container_active;' : null,
    '    if (instance == NULL) {',
    '        result = SM_ERR_NULL_INSTANCE;',
    '    } else {',
    '        for (state_index = 1U; state_index <= SM_NUM_STATES; ++state_index) {',
    '            if (instance->state_active[state_index]) {',
    nested ? joinCode(
      '                parent = SM_State_Parent_Map[state_index];',
      '                if ((parent != SM_NODE_INVALID)',
      '                    && (!instance->state_active[(uint32_t)parent])) {',
      `                    ${fail}`,
      '                }',
    ) : null,
    ir.activeSlotCount === 0 ? null : '                active_slot = SM_State_Active_Slot_Map[state_index];',
    ir.activeSlotCount === 0 ? null : slotlessStates
      ? joinCode(
        '                if ((active_slot >= 0)',
        '                    && (instance->active_states[(uint32_t)active_slot]',
        '                        != (SM_Node_t)state_index)) {',
      )
      : '                if (instance->active_states[(uint32_t)active_slot] != (SM_Node_t)state_index) {',
    ir.activeSlotCount === 0 ? null : `                    ${fail}`,
    ir.activeSlotCount === 0 ? null : '                }',
    '            }',
    '        }',
    '        for (layer_index = 0U; layer_index < SM_NUM_LAYERS; ++layer_index) {',
    ir.activeSlotCount === 0 ? null : '            active_slot = SM_Layer_Active_Slot_Map[layer_index];',
    ...(() => {
      const checkSlot = joinCode(
        'active_node = instance->active_states[(uint32_t)active_slot];',
        'if ((active_node == SM_NODE_INVALID)',
        '    || ((uint32_t)active_node > SM_NUM_STATES)',
        manyLayers ? '    || (SM_State_Parent_Layer_Map[(uint32_t)active_node] != layer_index)' : null,
        '    || (!instance->state_active[(uint32_t)active_node])) {',
        `    ${fail}`,
        '}',
      );
      const allChildrenActive = joinCode(
        'for (state_index = 1U; state_index <= SM_NUM_STATES; ++state_index) {',
        '    if ((SM_State_Parent_Layer_Map[state_index] == layer_index)',
        '        && (!instance->state_active[state_index])) {',
        `        ${fail}`,
        '    }',
        '}',
      );
      const parallel = !emptySlotless ? allChildrenActive : joinCode(
        'if (SM_Layer_Has_Children_Map[layer_index]) {',
        indentBlock(allChildrenActive, '    '),
        '} else {',
        '    /* A layer without states has nothing to check. */',
        '}',
      );
      const active = slotless.length === 0 ? checkSlot
        : !slotted ? parallel
          : joinCode(
            'if (active_slot >= 0) {',
            indentBlock(checkSlot, '    '),
            '} else {',
            indentBlock(parallel, '    '),
            '}',
          );
      if (!nested) return [indentBlock(active, '            ')];
      return [
        '            parent = SM_Layer_Parent_State_Map[layer_index];',
        '            container_active = (parent == SM_NODE_INVALID)',
        '                || instance->state_active[(uint32_t)parent];',
        '            if (container_active) {',
        indentBlock(active, '                '),
        // Only a nested exclusive layer has a slot that must be empty while its state is inactive.
        ...(layers.some((layer) => layer.parentStateId !== null && layer.activeSlot !== null)
          ? [
            slotless.length === 0
              ? '            } else if (instance->active_states[(uint32_t)active_slot] != SM_NODE_INVALID) {'
              : joinCode(
                '            } else if ((active_slot >= 0)',
                '                && (instance->active_states[(uint32_t)active_slot] != SM_NODE_INVALID)) {',
              ),
            `                ${fail}`,
            '            } else {',
            '                /* An inactive layer has no active state. */',
            '            }',
          ]
          : ['            }']),
      ];
    })(),
    history && slotted ? joinCode(
      slotless.length === 0 ? null : '            if (active_slot >= 0) {',
      indentBlock(joinCode(
        'history_node = instance->history_states[(uint32_t)active_slot];',
        'if ((history_node != SM_NODE_INVALID)',
        '    && (((uint32_t)history_node > SM_NUM_STATES)',
        '        || (SM_State_Parent_Layer_Map[(uint32_t)history_node] != layer_index))) {',
        `    ${fail}`,
        '}',
      ), slotless.length === 0 ? '            ' : '                '),
      slotless.length === 0 ? null : '            }',
    ) : null,
    '        }',
    ir.activeSlotCount > 0
      ? lines(
        '        for (slot_index = 0U; slot_index < SM_NUM_ACTIVE_SLOTS; ++slot_index) {',
        '            active_node = instance->active_states[slot_index];',
        '            if (active_node != SM_NODE_INVALID) {',
        '                if (((uint32_t)active_node > SM_NUM_STATES)',
        slotOwnership
          ? joinCode(
            '                    || (!instance->state_active[(uint32_t)active_node])',
            '                    || (SM_State_Active_Slot_Map[(uint32_t)active_node]',
            '                        != (int32_t)slot_index)) {',
          )
          : '                    || (!instance->state_active[(uint32_t)active_node])) {',
        `                    ${fail}`,
        '                }',
        '            }',
        '        }',
      ).trimEnd()
      : null,
    '    }',
    '    return result;',
    '}',
    '',
    'void SM_ApplySafeOutputs(ADIA_Instance_t *instance)',
    '{',
    (autosar && ir.safetyMode) ? null : '    (void)instance;',
    mappedOutputs.length === 0
      ? null
      : mappedOutputs.map((mapping) =>
        mapping.channelDataType === 'bool'
          ? `    MCAL_Dio_WriteChannel(${channelMacro(mapping.channelId)}, ${mapping.safeValue === true ? 'true' : 'false'});`
          : `    MCAL_WriteChannelValue(${channelMacro(mapping.channelId)}, ${mapping.safeValue === null ? '0.0' : Number(mapping.safeValue).toString()});`).join('\n'),
    (!autosar && (ir.safetyMode || mappedOutputs.length > 0))
      ? '    MCAL_ApplySafeOutputs();'
      : null,
    (autosar && ir.safetyMode)
      ? '    SM_Platform_ApplySafeOutputs(instance);'
      : null,
    '}',
  );
};

const channelMacro = (channelId: string): string =>
  cMcalChannelMacro(channelId);

export const renderMcalHeader = (
  ir: SemanticModel,
  options: CGeneratorOptions = {},
): string => {
  const channels = [...new Set(ir.ioMappings.map((mapping) =>
    mapping.channelId))].sort((left, right) => left.localeCompare(right));
  return lines(
    '#ifndef MCAL_DIO_H',
    '#define MCAL_DIO_H',
    '',
    '#include "sm_config.h"',
    '',
    ...channels.map((channel, index) =>
      `#define ${channelMacro(channel)} ${index}U`),
    '',
    'bool MCAL_Dio_ReadChannel(uint32_t channel);',
    'void MCAL_Dio_WriteChannel(uint32_t channel, bool level);',
    'double MCAL_ReadChannelValue(uint32_t channel);',
    'void MCAL_WriteChannelValue(uint32_t channel, double value);',
    'void MCAL_ApplySafeOutputs(void);',
    'void MCAL_Watchdog_Kick(void);',
    '',
    '#endif /* MCAL_DIO_H */',
  );
};

export const renderMcalTestStubs = (): string => lines(
  '#include "mcal_dio.h"',
  '',
  'bool MCAL_Dio_ReadChannel(uint32_t channel)',
  '{',
  '    (void)channel;',
  '    return false;',
  '}',
  '',
  'void MCAL_Dio_WriteChannel(uint32_t channel, bool level)',
  '{',
  '    (void)channel;',
  '    (void)level;',
  '}',
  '',
  'double MCAL_ReadChannelValue(uint32_t channel)',
  '{',
  '    (void)channel;',
  '    return 0.0;',
  '}',
  '',
  'void MCAL_WriteChannelValue(uint32_t channel, double value)',
  '{',
  '    (void)channel;',
  '    (void)value;',
  '}',
  '',
  'void MCAL_ApplySafeOutputs(void)',
  '{',
  '}',
  '',
  'void MCAL_Watchdog_Kick(void)',
  '{',
  '}',
);

/** int64_t helpers of charts with fixed-point data (smCFixed). C division truncates toward zero (C99; gcc in C90). */
const fxScaleHelper = (name: string, comment: string, instance: boolean, over: readonly string[], under: readonly string[]): string[] => [
  comment,
  `int64_t ${name}(${instance ? 'ADIA_Instance_t *instance, ' : ''}int64_t value, int64_t factor, int64_t minimum, int64_t maximum)`,
  '{',
  '    int64_t result = 0;',
  '    if (value > (maximum / factor)) {',
  ...over,
  '    } else if (value < (minimum / factor)) {',
  ...under,
  '    } else {',
  '        result = value * factor;',
  '    }',
  '    return result;',
  '}',
  '',
];

const fxChoice = (name: string, comment: string, operator: string): string[] => [
  comment,
  `int64_t ${name}(int64_t left, int64_t right)`,
  '{',
  `    return (left ${operator} right) ? left : right;`,
  '}',
  '',
];

const fxDivision = (name: string, comment: string, operator: string): string[] => [
  comment,
  `int64_t ${name}(ADIA_Instance_t *instance, int64_t dividend, int64_t divisor)`,
  '{',
  '    int64_t result = 0;',
  '    if (divisor == 0) {',
  '        SM_Latch_Arithmetic(instance);',
  '    } else {',
  `        result = dividend ${operator} divisor;`,
  '    }',
  '    return result;',
  '}',
  '',
];

const FIXED_HELPERS: Readonly<Record<string, readonly string[]>> = {
  SM_Fx_Real: [
    '/* The real-world value of a stored integer; scale is a power of two. */',
    'double SM_Fx_Real(int64_t stored, double scale)',
    '{',
    '    return (double)stored * scale;',
    '}',
    '',
  ],
  SM_Fx_Floor: [
    '/* value / divisor rounded toward minus infinity, divisor > 0. */',
    'int64_t SM_Fx_Floor(int64_t value, int64_t divisor)',
    '{',
    '    int64_t result = value / divisor;',
    '    if ((value % divisor) < 0) {',
    '        result -= 1;',
    '    }',
    '    return result;',
    '}',
    '',
  ],
  SM_Fx_Saturate: fxScaleHelper('SM_Fx_Saturate', '/* value * factor limited to minimum .. maximum, without overflow. */', false,
    ['        result = maximum;'], ['        result = minimum;']),
  SM_Fx_Store: fxScaleHelper('SM_Fx_Store', '/* value * factor; outside minimum .. maximum latches SM_ERR_ARITHMETIC. */', true,
    ['        SM_Latch_Arithmetic(instance);'], ['        SM_Latch_Arithmetic(instance);']),
  SM_Fx_Div: fxDivision('SM_Fx_Div', '/* Quotient of stored integers truncated toward zero. */', '/'),
  SM_Fx_Rem: fxDivision('SM_Fx_Rem', '/* Remainder of integers. */', '%'),
  SM_Fx_Mul: [
    '/* Product of two unsigned 32-bit values, limited to their type. */',
    'int64_t SM_Fx_Mul(int64_t left, int64_t right)',
    '{',
    '    int64_t result = INT64_C(4294967295);',
    '    if ((right == 0) || (left <= (result / right))) {',
    '        result = left * right;',
    '    }',
    '    return result;',
    '}',
    '',
  ],
  SM_Fx_Abs: [
    'int64_t SM_Fx_Abs(int64_t value)',
    '{',
    '    return (value < 0) ? (-value) : value;',
    '}',
    '',
  ],
  SM_Fx_Min: fxChoice('SM_Fx_Min', '/* The smaller of two values of one scaling. */', '<'),
  SM_Fx_Max: fxChoice('SM_Fx_Max', '/* The larger of two values of one scaling. */', '>'),
  SM_Fx_Range: [
    '/* A stored value outside its range latches SM_ERR_RANGE. With a latched fault the target keeps what it holds. */',
    'int64_t SM_Fx_Range(ADIA_Instance_t *instance, int64_t value, int64_t low, int64_t high, int64_t kept)',
    '{',
    '    int64_t result = kept;',
    '    if (instance->error_status == SM_ERR_NONE) {',
    '        if ((value >= low) && (value <= high)) {',
    '            result = value;',
    '        } else {',
    '            instance->error_status = SM_ERR_RANGE;',
    '        }',
    '    }',
    '    return result;',
    '}',
    '',
  ],
  SM_Fx_Index: [
    '/* A fixed-point subscript, truncated toward zero; outside 0 .. size - 1 latches SM_ERR_INDEX and gives 0. */',
    'uint32_t SM_Fx_Index(ADIA_Instance_t *instance, int64_t stored, int64_t one, uint32_t size)',
    '{',
    '    uint32_t result = 0U;',
    '    if ((stored > (-one)) && (stored < (one * (int64_t)size))) {',
    '        const int64_t position = stored / one;',
    '        result = (uint32_t)position;',
    '    } else if (instance->error_status == SM_ERR_NONE) {',
    '        instance->error_status = SM_ERR_INDEX;',
    '    } else {',
    '        /* The first fault is kept. */',
    '    }',
    '    return result;',
    '}',
    '',
  ],
};

/** The declaration of an int64_t helper: its definition line. */
const fixedPrototype = (name: string): string => `${FIXED_HELPERS[name].find((row) => row.includes(` ${name}(`))!};`;

const ARITHMETIC_HELPERS: Readonly<Record<string, readonly string[]>> = {
  ...FIXED_HELPERS,
  SM_Saturate: [
  '/* A finite value limited to the range of its integer target. The caller truncates. */',
  'double SM_Saturate(double value, double minimum, double maximum)',
  '{',
  '    double result = value;',
  '    if (value < minimum) {',
  '        result = minimum;',
  '    } else if (value > maximum) {',
  '        result = maximum;',
  '    } else {',
  '        /* In range. */',
  '    }',
  '    return result;',
  '}',
  '',
  ],
  SM_Min: [
  '/* A NaN operand gives NaN. */',
  'double SM_Min(double left, double right)',
  '{',
  '    double result;',
  '    if (left < right) {',
  '        result = left;',
  '    } else if (right <= left) {',
  '        result = right;',
  '    } else {',
  '        result = left + right;',
  '    }',
  '    return result;',
  '}',
  '',
  ],
  SM_Max: [
  '/* A NaN operand gives NaN. */',
  'double SM_Max(double left, double right)',
  '{',
  '    double result;',
  '    if (left > right) {',
  '        result = left;',
  '    } else if (right >= left) {',
  '        result = right;',
  '    } else {',
  '        result = left + right;',
  '    }',
  '    return result;',
  '}',
  '',
  ],
  SM_Round: [
  '/* C99 round(): halves away from zero (C90 has no round). */',
  'double SM_Round(double value)',
  '{',
  '    const double magnitude = fabs(value);',
  '    double result = floor(magnitude);',
  '    if ((magnitude - result) >= 0.5) {',
  '        result += 1.0;',
  '    }',
  '    if (value < 0.0) {',
  '        result = -result;',
  '    }',
  '    return result;',
  '}',
  '',
  ],
  SM_Div: [
  'double SM_Div(ADIA_Instance_t *instance, double dividend, double divisor)',
  '{',
  '    double result = 0.0;',
  '    if (divisor == 0.0) {',
  '        SM_Latch_Arithmetic(instance);',
  '    } else {',
  '        result = dividend / divisor;',
  '    }',
  '    return result;',
  '}',
  '',
  ],
  SM_IDiv: [
  'double SM_IDiv(ADIA_Instance_t *instance, double dividend, double divisor)',
  '{',
  '    double result = 0.0;',
  '    if (divisor == 0.0) {',
  '        SM_Latch_Arithmetic(instance);',
  '    } else {',
  '        result = trunc(dividend / divisor);',
  '    }',
  '    return result;',
  '}',
  '',
  ],
  SM_Rem: [
  'double SM_Rem(ADIA_Instance_t *instance, double dividend, double divisor)',
  '{',
  '    double result = 0.0;',
  '    if (divisor == 0.0) {',
  '        SM_Latch_Arithmetic(instance);',
  '    } else {',
  '        result = fmod(dividend, divisor);',
  '    }',
  '    return result;',
  '}',
  '',
  ],
  SM_Coerce_Integer: [
  '/* Model semantics: saturate (or fault) outside the type range; non-finite values fault. The caller truncates. */',
  'double SM_Coerce_Integer(ADIA_Instance_t *instance, double value, double minimum, double maximum, bool fault_on_overflow)',
  '{',
  '    double result = 0.0;',
  '    if (SM_isfinite(value) == 0) {',
  '        SM_Latch_Arithmetic(instance);',
  '    } else if ((value < minimum) || (value > maximum)) {',
  '        if (fault_on_overflow) {',
  '            SM_Latch_Arithmetic(instance);',
  '        } else if (value < minimum) {',
  '            result = minimum;',
  '        } else {',
  '            result = maximum;',
  '        }',
  '    } else {',
  '        /* The cast of the store truncates toward zero. */',
  '        result = value;',
  '    }',
  '    return result;',
  '}',
  '',
  ],
  SM_Coerce_Real: [
  'double SM_Coerce_Real(ADIA_Instance_t *instance, double value, bool single_precision, bool fault_on_overflow)',
  '{',
  '    double result = 0.0;',
  '    if (SM_isfinite(value) == 0) {',
  '        SM_Latch_Arithmetic(instance);',
  '    } else if (single_precision && (fabs(value) > (double)FLT_MAX)) {',
  '        if (fault_on_overflow) {',
  '            SM_Latch_Arithmetic(instance);',
  '        } else if (value < 0.0) {',
  '            result = -(double)FLT_MAX;',
  '        } else {',
  '            result = (double)FLT_MAX;',
  '        }',
  '    } else {',
  '        result = value;',
  '    }',
  '    return result;',
  '}',
  '',
  ],
  SM_Index: [
    '/* A subscript outside 0 .. size - 1 (or NaN) latches SM_ERR_INDEX and gives 0, which is inside the array. */',
    'uint32_t SM_Index(ADIA_Instance_t *instance, double value, uint32_t size)',
    '{',
    '    uint32_t result = 0U;',
    '    if ((value > -1.0) && (value < (double)size)) {',
    '        /* The cast truncates toward zero. */',
    '        result = (uint32_t)value;',
    '    } else if (instance->error_status == SM_ERR_NONE) {',
    '        instance->error_status = SM_ERR_INDEX;',
    '    } else {',
    '        /* The first fault is kept. */',
    '    }',
    '    return result;',
    '}',
    '',
  ],
  SM_Range: [
    '/* A value outside its range latches SM_ERR_RANGE. With a latched fault the target keeps what it holds. */',
    'double SM_Range(ADIA_Instance_t *instance, double value, double low, double high, double kept)',
    '{',
    '    double result = kept;',
    '    if (instance->error_status == SM_ERR_NONE) {',
    '        if ((value >= low) && (value <= high)) {',
    '            result = value;',
    '        } else {',
    '            instance->error_status = SM_ERR_RANGE;',
    '        }',
    '    }',
    '    return result;',
    '}',
    '',
  ],
};

const renderGuardedArithmetic = (used: readonly string[]): string[] => (used.length === 0 ? [] : [
  // Only the helpers that can fault latch: a chart with min / max alone would leave the function unused.
  ...(used.some((name) => ARITHMETIC_HELPERS[name].some((row) => row.includes('SM_Latch_Arithmetic'))) ? [
    'static void SM_Latch_Arithmetic(ADIA_Instance_t *instance)',
    '{',
    '    if (instance->error_status == SM_ERR_NONE) {',
    '        instance->error_status = SM_ERR_ARITHMETIC;',
    '    }',
    '}',
    '',
  ] : []),
  ...used.flatMap((name) => ARITHMETIC_HELPERS[name]),
]);

/** The guarded helpers the rendered code calls; only those are declared and defined. */
const usedArithmeticHelpers = (ir: SemanticModel, options: CGeneratorOptions): string[] => {
  if (!isDivisionGuarded()) return [];
  const code = renderUserLogicSource(ir) + renderCoreSource(ir, options, [])
    + calledFunctions(ir).map((item) => renderFunction(ir, item, true).code).join('');
  return Object.keys(ARITHMETIC_HELPERS).filter((name) => code.includes(`${name}(`));
};

/** The IO conversions of the model with the type of their `x`: the channel value (real) or the written variable. */
const conversions = (ir: SemanticModel): Array<{
  mapping: SemanticIOMapping;
  expression: ExpressionNode;
  variables: Record<string, SemanticVariable>;
}> => ir.ioMappings.flatMap((mapping) => {
  if (mapping.conversionExpression === null) return [];
  const type: VariableType = mapping.direction === 'write'
    ? ir.variables[mapping.variableId].type
    : mapping.channelDataType === 'bool' ? 'bool' : 'double';
  const x = { ...ir.variables[mapping.variableId], id: 'x', name: 'x', cName: 'x', type };
  return [{ mapping, expression: mapping.conversionExpression, variables: { x } }];
});

/**
 * The model needs the model-exact arithmetic (division, arithmetic that can leave the range of its target, comparisons
 * C would convert, non-trivial narrowing stores). Without it the plain C casts are exact, so the output stays lean.
 */
export const modelNeedsGuardedArithmetic = (ir: SemanticModel): boolean => {
  const actions = [
    ...Object.values(ir.states).flatMap(allStateActions),
    ...Object.values(ir.transitions).flatMap((transition) => [...transition.actions, ...(transition.conditionActions ?? [])]),
  ];
  return modelHasDivision(ir)
    || usesFixedPoint(ir)
    || usesArrays(ir)
    || calledFunctions(ir).length > 0
    || usesRangeErrors(ir)
    || actions.some((action) => !actionStoreIsTrivial(action, ir.variables)
      || actionExpressions(action).some((value) => expressionNeedsModelArithmetic(value, ir.variables)))
    || Object.values(ir.transitions).some((transition) => expressionNeedsModelArithmetic(transition.guard, ir.variables))
    || (ir.changeTriggers ?? []).some((change) => expressionNeedsModelArithmetic(change.expression, ir.variables))
    || conversions(ir).some((item) => expressionNeedsModelArithmetic(item.expression, item.variables));
};

export const modelHasDivision = (ir: SemanticModel): boolean => {
  const actions = [
    ...Object.values(ir.states).flatMap(allStateActions),
    ...Object.values(ir.transitions).flatMap((transition) => [...transition.actions, ...(transition.conditionActions ?? [])]),
  ];
  return actions.some((action) => actionExpressions(action).some(expressionHasDivision))
    || Object.values(ir.transitions).some((transition) => expressionHasDivision(transition.guard))
    || (ir.changeTriggers ?? []).some((change) => expressionHasDivision(change.expression))
    || conversions(ir).some((item) => expressionHasDivision(item.expression));
};

export const renderCoreSource = (
  ir: SemanticModel,
  options: CGeneratorOptions = {},
  helpers: readonly string[] = usedArithmeticHelpers(ir, options),
): string => {
  const index = buildIndex(ir);
  const states = orderedStates(ir);
  const rootLayer = ir.layers[ir.rootLayerId];
  const history = hasHistoryJunction(ir);
  const deepHistory = deepHistoryEntries(ir).length > 0;
  const core = createCoreFunctions(ir, index);
  const convert = (mapping: SemanticIOMapping, raw: string, expectedType: VariableType): { value: string; guarded: boolean } => {
    const item = conversions(ir).find((candidate) => candidate.mapping.id === mapping.id);
    if (item === undefined) return { value: raw, guarded: false };
    return {
      value: renderCExpression(item.expression, item.variables, expectedType, (node) => node.name === 'x' ? raw : undefined),
      guarded: isDivisionGuarded() && expressionNeedsModelArithmetic(item.expression, item.variables),
    };
  };
  let guardedReads = false;
  let guardedWrites = false;
  const indented = (code: string): string => code.split('\n').map((row) => `    ${row}`).join('\n');
  const readMappings = ir.ioMappings.filter((mapping) =>
    mapping.direction === 'read').map((mapping) => {
    const variable = ir.variables[mapping.variableId];
    const rawRead = mapping.channelDataType === 'bool'
      ? `MCAL_Dio_ReadChannel(${channelMacro(mapping.channelId)})`
      : `MCAL_ReadChannelValue(${channelMacro(mapping.channelId)})`;
    const { value, guarded } = convert(mapping, rawRead, variable.type);
    const store = `instance->data.${variable.cName}`;
    if (!guarded) return `    ${store} = (${renderCType(variable.type)})(${value});`;
    guardedReads = true;
    return indented(renderCoercedStore(store, variable.type, 'saturate', value));
  });
  const writeMappings = ir.ioMappings.filter((mapping) =>
    mapping.direction === 'write').map((mapping) => {
    const variable = ir.variables[mapping.variableId];
    const { value, guarded } = convert(mapping, `instance->data.${variable.cName}`, 'bool');
    const channel = channelMacro(mapping.channelId);
    const [type, write] = mapping.channelDataType === 'bool'
      ? ['bool', 'MCAL_Dio_WriteChannel']
      : ['double', 'MCAL_WriteChannelValue'];
    if (!guarded) return `    ${write}(${channel}, (${type})(${value}));`;
    guardedWrites = true;
    return lines(
      '    {',
      `        ${type} sm_output = (${type})(${value});`,
      `        if (${NO_FAULT}) {`,
      `            ${write}(${channel}, sm_output);`,
      '        }',
      '    }',
    ).trimEnd();
  });
  const conversionFault = lines(
    '        if (instance->error_status != SM_ERR_NONE) {',
    '            SM_Enter_Fault(instance);',
    '            result = instance->error_status;',
    '        }',
  ).trimEnd();
  // Requested in the order the definitions are written: exits, default entries, execution.
  const rootExit = core.exitLayer(rootLayer.id);
  const safeState = ir.safetyMode && ir.safeStateId !== null ? ir.safeStateId : null;
  const faultEntry = safeState === null
    ? ''
    : lines(
      `    if (!instance->state_active[${stateIndex(ir, safeState)}]) {`,
      renderEnterStateAlongPath(
        core,
        [...[...ir.states[safeState].ancestorStateIds].reverse(), safeState],
        0,
        null,
        '        ',
      ),
      '    }',
    ).trimEnd();
  const rootEnter = core.enterLayer(rootLayer.id);
  const rootExecute = core.executeLayer(rootLayer.id);
  const senders = sentPairs(ir).map((send) => renderSendFunction(core, send));
  core.definitions.push(...senders);
  pruneUnreached(core.definitions, [
    ...[rootExit, rootEnter, rootExecute].map((name) => (name === null ? '' : `${name}(`)),
    faultEntry,
    ...senders,
  ]);
  const changeTriggers = ir.changeTriggers ?? [];
  const changeHelpers = changeTriggers.length === 0
    ? []
    : [
      '/* Change triggers when(expr): rising edge of the Boolean expression between two wake-ups. */',
      'static void SM_Sample_Change_Triggers(ADIA_Instance_t *instance)',
      '{',
      '    bool current;',
      ...changeTriggers.flatMap((change, changeIndex) => [
        `    current = ${renderCExpression(change.expression, ir.variables)};`,
        `    instance->change_edge[${changeIndex}U] = current && (!instance->change_prev[${changeIndex}U]);`,
        `    instance->change_prev[${changeIndex}U] = current;`,
      ]),
      '}',
      '',
      '/* An expression that is already true at initialisation is not an edge. */',
      'static void SM_Init_Change_Triggers(ADIA_Instance_t *instance)',
      '{',
      ...changeTriggers.flatMap((change, changeIndex) => [
        `    instance->change_prev[${changeIndex}U] = ${renderCExpression(change.expression, ir.variables)};`,
        `    instance->change_edge[${changeIndex}U] = false;`,
      ]),
      '}',
      '',
    ];
  const everyCounters = ir.everyCounters ?? [];
  const watched = (ir.watchedVariables ?? []).map((id) => ir.variables[id].cName);
  const watchedSources = new Map((ir.watchedVariables ?? []).map((id) => [ir.variables[id].cName, cVariableRef(ir.variables[id])]));
  const inputCheck = renderInputCheck(ir);
  const wakeUpHelpers = [
    ...(everyCounters.length === 0 ? [] : [
      '/* every(): the phase of each counter whose state is active advances by one tick, 1..period. */',
      'static void SM_Advance_Every(ADIA_Instance_t *instance)',
      '{',
      ...everyCounters.flatMap((counter, slot) => [
        `    if (instance->state_active[${stateIndex(ir, counter.stateId)}]) {`,
        `        if (instance->every_phase[${slot}U] >= ${counter.ticks}U) {`,
        `            instance->every_phase[${slot}U] = 1U;`,
        '        } else {',
        `            instance->every_phase[${slot}U] += 1U;`,
        '        }',
        '    }',
      ]),
      '}',
      '',
    ]),
    ...(ir.everyInSentEvents !== true ? [] : [
      '/* every(): an event from outside is not in the tick in which a period ended. */',
      'static void SM_End_Every(ADIA_Instance_t *instance)',
      '{',
      ...everyCounters.flatMap((counter, slot) => [
        `    if (instance->every_phase[${slot}U] >= ${counter.ticks}U) {`,
        `        instance->every_phase[${slot}U] = 0U;`,
        '    }',
      ]),
      '}',
      '',
    ]),
    ...(watched.length === 0 ? [] : [
      '/* hasChanged(): the watched values at the start of the previous and of this wake-up. */',
      'static void SM_Sample_Watched(ADIA_Instance_t *instance)',
      '{',
      ...watched.flatMap((member) => [
        `    instance->watched_previous.${member} = instance->watched_current.${member};`,
        `    instance->watched_current.${member} = ${watchedSources.get(member)};`,
      ]),
      '}',
      '',
      '/* At initialisation nothing has changed. */',
      'static void SM_Init_Watched(ADIA_Instance_t *instance)',
      '{',
      ...watched.flatMap((member) => [
        `    instance->watched_current.${member} = ${watchedSources.get(member)};`,
        `    instance->watched_previous.${member} = ${watchedSources.get(member)};`,
      ]),
      '}',
      '',
    ]),
  ];
  const faultHelpers = lines(
    faultEntry === '' ? null : lines(
      'static void SM_Enter_Safe_State(ADIA_Instance_t *instance)',
      '{',
      faultEntry,
      '}',
    ),
    'static void SM_Enter_Fault(ADIA_Instance_t *instance)',
    '{',
    '    if (!instance->fault_latched) {',
    ...(chartCanFault(ir)
      ? [
        '        /* Fault handling is not part of the aborted step: exit and safe-state actions assign normally. */',
        '        SM_Error_t latched_error = instance->error_status;',
        '        instance->error_status = SM_ERR_NONE;',
      ]
      : []),
    rootExit === null ? null : `        ${rootExit}(instance);`,
    faultEntry === '' ? null : '        SM_Enter_Safe_State(instance);',
    '        SM_ApplySafeOutputs(instance);',
    ...(chartCanFault(ir) ? ['        instance->error_status = latched_error;'] : []),
    '        instance->fault_latched = true;',
    '    }',
    '}',
  ).trimEnd();
  const variables = Object.values(ir.variables).sort((left, right) => left.id.localeCompare(right.id));
  // The trace function exists only when something reports an action.
  const traced = [...core.definitions, renderUserLogicSource(ir)].some((code) => code.includes('SM_TraceAction('));
  const xbInits = states
    .filter((state) => state.xBridges !== null)
    .map((state) => `        ${xbStateFunction(state, 'Init')}(instance);`);
  const initialData = variables.filter((variable) => !isCalibration(variable)).flatMap(initialStatements);
  const loopDeclarations = [
    ...(deepHistory ? ['    uint32_t entry_index;'] : []),
    ...(ir.activeSlotCount > 0 ? ['    uint32_t slot_index;'] : []),
    '    uint32_t state_index;',
  ];
  const clearState = joinCode(
    ir.activeSlotCount > 0
      ? joinCode(
        '        for (slot_index = 0U; slot_index < SM_NUM_ACTIVE_SLOTS; ++slot_index) {',
        '            instance->active_states[slot_index] = SM_NODE_INVALID;',
        history ? '            instance->history_states[slot_index] = SM_NODE_INVALID;' : null,
        '        }',
      )
      : null,
    deepHistory
      ? joinCode(
        '        for (entry_index = 0U; entry_index < SM_NUM_DEEP_HISTORY; ++entry_index) {',
        '            instance->deep_history[entry_index] = false;',
        '        }',
      )
      : null,
    '        for (state_index = 0U; state_index <= SM_NUM_STATES; ++state_index) {',
    '            instance->state_active[state_index] = false;',
    '            instance->state_timers[state_index] = 0U;',
    '        }',
    usesChartTime(ir) ? '        instance->chart_time_ms = 0.0;' : null,
    '        instance->error_status = SM_ERR_NONE;',
    '        instance->fault_latched = false;',
  );
  const enterRoot = rootEnter === null ? null : `${rootEnter}(instance);`;
  const initWatched = (indent: string): string | null => (watched.length === 0 ? null : `${indent}SM_Init_Watched(instance);`);
  /** The single exit of a public function: `result` starts as the null-instance answer. */
  const guardedFunction = (
    signature: string,
    declarations: readonly string[],
    body: string,
    initial = 'SM_ERR_NULL_INSTANCE',
  ): string[] => [
    `${signature}`,
    '{',
    `    SM_Error_t result = ${initial};`,
    ...declarations,
    '    if (instance != NULL) {',
    body,
    '    }',
    '    return result;',
    '}',
    '',
  ];
  const latchedCheck = [
    '        if (instance->fault_latched || (instance->error_status != SM_ERR_NONE)) {',
    '            SM_Enter_Fault(instance);',
    '            result = (instance->error_status != SM_ERR_NONE) ? instance->error_status : SM_ERR_SAFETY_VIOLATION;',
  ];
  /** Runs `code` when the instance has no latched fault and its configuration is consistent. */
  const whenConsistent = (code: string): string => joinCode(
    '            instance->error_status = SM_Validate_State_Consistency(instance);',
    '            if (instance->error_status != SM_ERR_NONE) {',
    '                SM_Enter_Fault(instance);',
    '                result = instance->error_status;',
    '            } else {',
    code,
    '            }',
  );
  // Without a choice between states every state is always active.
  const allAlwaysActive = Object.values(ir.layers).every((layer) => layer.decomposition === 'AND'
    || (layer.children.length === 1 && layer.defaultEntryKind === 'state' && layer.defaultEntryId !== null));
  const incrementTimer = lines(
    'if (SM_TICK_MS > (UINT32_MAX - instance->state_timers[state_index])) {',
    '    instance->state_timers[state_index] = UINT32_MAX;',
    '} else {',
    '    instance->state_timers[state_index] += SM_TICK_MS;',
    '}',
  ).trimEnd();
  const execute = joinCode(
    watched.length > 0 ? '                SM_Sample_Watched(instance);' : null,
    changeTriggers.length > 0 ? '                SM_Sample_Change_Triggers(instance);' : null,
    rootExecute === null ? null : `                ${rootExecute}(instance);`,
  );
  /** An invalid input latches before anything of the wake-up runs. */
  const afterInputs = (code: string): string => (inputCheck.length === 0 ? code : joinCode(
    '                SM_Check_Inputs(instance);',
    `                if (instance->error_status != SM_ERR_NONE) {`,
    '                    SM_Enter_Fault(instance);',
    '                    result = instance->error_status;',
    '                } else {',
    indentBlock(code, '    '),
    '                }',
  ));
  const canLatchInStep = core.faults.any && (isLatchingCall(renderUserLogicSource(ir))
    || core.definitions.some((definition) => isLatchingCall(definition)
      || definition.includes('instance->error_status = SM_ERR_FLOW_LIMIT;')
      || definition.includes('instance->error_status = SM_ERR_CONFIGURATION;'))
    || changeTriggers.some((change) => isLatchingCall(renderCExpression(change.expression, ir.variables)))
    || orderedStates(ir).some((state) => state.xBridges !== null));
  const afterExecute = canLatchInStep
    ? joinCode(
      '                if (instance->error_status != SM_ERR_NONE) {',
      '                    SM_Enter_Fault(instance);',
      '                }',
      '                result = instance->error_status;',
    )
    : '                result = instance->error_status;';
  const writes = joinCode(
    writeMappings.length === 0 ? null : writeMappings.map((code) => indentBlock(code, '            ')).join('\n'),
    ir.ioMappings.length > 0 ? '                MCAL_Watchdog_Kick();' : null,
  );
  const testSetter = (signature: string, invalid: string, statement: string): string[] => [
    signature,
    '{',
    '    SM_Error_t result = SM_ERR_NONE;',
    '    if (instance == NULL) {',
    '        result = SM_ERR_NULL_INSTANCE;',
    `    } else if (${invalid}) {`,
    '        result = SM_ERR_INVALID_ARGUMENT;',
    '    } else {',
    `        ${statement}`,
    '    }',
    '    return result;',
    '}',
    '',
  ];
  return withFloatTests(lines(
    '#include <float.h>',
    '#include <limits.h>',
    '#include <math.h>',
    '#include <stddef.h>',
    '#include <string.h>',
    '#include "sm_core.h"',
    '#include "sm_mapping.h"',
    '#include "sm_safety.h"',
    '#include "sm_user_logic.h"',
    options.platform === 'autosar' ? null : '#include "mcal_dio.h"',
    '',
    ...renderCalibrationDefinitions(ir),
    ...renderGuardedArithmetic(helpers),
    '#ifdef SM_TRACE_ENABLED',
    'void SM_SetTraceSink(ADIA_Instance_t *instance, SM_TraceSink_t sink)',
    '{',
    '    if (instance != NULL) {',
    '        instance->trace_sink = sink;',
    '    }',
    '}',
    ...(traced
      ? [
        '',
        'void SM_Trace_Emit(ADIA_Instance_t *instance, const char *action)',
        '{',
        chartCanFault(ir)
          ? `    if ((instance != NULL) && (instance->trace_sink != NULL) && (${NO_FAULT})) {`
          : '    if ((instance != NULL) && (instance->trace_sink != NULL)) {',
        '        SM_TraceEvent_t event;',
        '        event.action = action;',
        '        instance->trace_sink(&event);',
        '    }',
        '}',
      ]
      : []),
    '#endif',
    '',
    renderXBLifecycleSource(ir) || null,
    orderedStates(ir).some((state) => state.xBridges !== null) ? '' : null,
    core.definitions.join('\n'),
    faultHelpers,
    '',
    ...wakeUpHelpers,
    ...changeHelpers,
    ...inputCheck,
    ...guardedFunction('SM_Error_t SM_Init(ADIA_Instance_t *instance)', loopDeclarations, joinCode(
      '        (void)memset(instance, 0, sizeof(*instance));',
      '#ifdef SM_TRACE_ENABLED',
      '        instance->trace_sink = NULL;',
      '#endif',
      ...xbInits,
      ...initialData,
      clearState,
      '        instance->error_status = SM_Validate_Mapping_Configuration();',
      '        if (instance->error_status != SM_ERR_NONE) {',
      '            result = SM_ERR_CONFIGURATION;',
      '        } else {',
      initWatched('            '),
      enterRoot === null ? null : `            ${enterRoot}`,
      initWatched('            '),
      core.faults.init
        ? joinCode(
          '            if (instance->error_status != SM_ERR_NONE) {',
          '                SM_Enter_Fault(instance);',
          '                result = instance->error_status;',
          '            } else {',
          changeTriggers.length > 0 ? '                SM_Init_Change_Triggers(instance);' : null,
          // A change condition that cannot be evaluated yet faults at the first wake-up, as in the simulator.
          changeTriggers.length > 0 ? '                instance->error_status = SM_ERR_NONE;' : null,
          '                result = SM_ERR_NONE;',
          '            }',
        )
        : joinCode(
          changeTriggers.length > 0 ? '            SM_Init_Change_Triggers(instance);' : null,
          '            result = SM_ERR_NONE;',
        ),
      '        }',
    )),
    ...guardedFunction('SM_Error_t SM_Reset(ADIA_Instance_t *instance)', loopDeclarations, joinCode(
      chartCanFault(ir) ? '        instance->error_status = SM_ERR_NONE;' : null,
      rootExit === null ? null : `        ${rootExit}(instance);`,
      ...xbInits,
      ...initialData,
      clearState,
      initWatched('        '),
      enterRoot === null ? null : `        ${enterRoot}`,
      initWatched('        '),
      changeTriggers.length > 0 ? '        SM_Init_Change_Triggers(instance);' : null,
      '        result = SM_WriteOutputs(instance);',
    )),
    ...guardedFunction('SM_Error_t SM_ReadInputs(ADIA_Instance_t *instance)', [], joinCode(
      readMappings.length === 0 ? null : readMappings.map((code) => indentBlock(code, '    ')).join('\n'),
      '        result = SM_ERR_NONE;',
      guardedReads ? conversionFault : null,
    )),
    ...guardedFunction('SM_Error_t SM_Step(ADIA_Instance_t *instance, uint32_t delta_ms)', ['    uint32_t state_index;'], joinCode(
      ...latchedCheck,
      `        } else if (${Math.max(0, ir.tickMs - tickToleranceOf(ir)) > 0 ? '(delta_ms < SM_TICK_MIN_MS) || (delta_ms > SM_TICK_MAX_MS)' : 'delta_ms > SM_TICK_MAX_MS'}) {`,
      '            instance->error_status = SM_ERR_TIMING;',
      '            SM_Enter_Fault(instance);',
      '            result = instance->error_status;',
      '        } else {',
      whenConsistent(afterInputs(joinCode(
        '                /* delta_ms is observed physical jitter; SM_TICK_MS is behavioral logical time. */',
        '                for (state_index = 1U; state_index <= SM_NUM_STATES; ++state_index) {',
        allAlwaysActive
          ? indentBlock(incrementTimer, '                    ')
          : joinCode(
            '                    if (instance->state_active[state_index]) {',
            indentBlock(incrementTimer, '                        '),
            '                    }',
          ),
        '                }',
        everyCounters.length > 0 ? '                SM_Advance_Every(instance);' : null,
        usesChartTime(ir) ? '                instance->chart_time_ms += (double)SM_TICK_MS;' : null,
        execute,
        afterExecute,
      ))),
      '        }',
    )),
    ...((ir.events ?? []).length > 0
      ? [
        '/* Event wake-up (Stateflow input event): executes the chart once for `event`; no time passes. */',
        ...guardedFunction('SM_Error_t SM_Dispatch(ADIA_Instance_t *instance, SM_Event_t event)', [], joinCode(
          '        if ((event == SM_EVT_NONE) || ((uint32_t)event >= SM_NUM_EVENTS)) {',
          '            result = SM_ERR_INVALID_ARGUMENT;',
          '        } else if (instance->fault_latched || (instance->error_status != SM_ERR_NONE)) {',
          '            SM_Enter_Fault(instance);',
          '            result = (instance->error_status != SM_ERR_NONE) ? instance->error_status : SM_ERR_SAFETY_VIOLATION;',
          '        } else {',
          whenConsistent(afterInputs(joinCode(
            ir.everyInSentEvents === true ? '                SM_End_Every(instance);' : null,
            '                instance->current_event = event;',
            execute,
            '                instance->current_event = SM_EVT_NONE;',
            afterExecute,
          ))),
          '        }',
        )),
      ]
      : []),
    ...guardedFunction('SM_Error_t SM_WriteOutputs(ADIA_Instance_t *instance)', [], joinCode(
      ...latchedCheck,
      '        } else {',
      whenConsistent(joinCode(
        writes,
        '                result = SM_ERR_NONE;',
        guardedWrites ? indentBlock(conversionFault, '        ') : null,
      )),
      '        }',
    )),
    'SM_Error_t SM_Sync_IO(ADIA_Instance_t *instance)',
    '{',
    '    SM_Error_t error = SM_ReadInputs(instance);',
    '    if (error == SM_ERR_NONE) {',
    '        error = SM_WriteOutputs(instance);',
    '    }',
    '    return error;',
    '}',
    '',
    'SM_Node_t SM_GetActiveSlot(const ADIA_Instance_t *instance, uint32_t slot)',
    '{',
    '    SM_Node_t result = SM_NODE_INVALID;',
    ir.activeSlotCount > 0
      ? joinCode(
        '    if ((instance != NULL) && (slot < SM_NUM_ACTIVE_SLOTS)) {',
        '        result = instance->active_states[slot];',
        '    }',
      )
      : joinCode('    (void)instance;', '    (void)slot;'),
    '    return result;',
    '}',
    '',
    'SM_Node_t SM_GetLayerActive(const ADIA_Instance_t *instance, uint32_t layer)',
    '{',
    '    SM_Node_t result = SM_NODE_INVALID;',
    '    if ((instance != NULL) && (layer < SM_NUM_LAYERS)) {',
    ...(orderedLayers(ir).every((layer) => layer.activeSlot !== null)
      ? ['        result = SM_GetActiveSlot(instance, (uint32_t)SM_Layer_Active_Slot_Map[layer]);']
      : [
        '        const int32_t slot = SM_Layer_Active_Slot_Map[layer];',
        '        if (slot >= 0) {',
        '            result = SM_GetActiveSlot(instance, (uint32_t)slot);',
        '        }',
      ]),
    '    }',
    '    return result;',
    '}',
    '',
    'bool SM_IsStateActive(const ADIA_Instance_t *instance, SM_Node_t state)',
    '{',
    '    bool result = false;',
    '    if ((instance != NULL)',
    '        && (state > SM_NODE_INVALID)',
    '        && ((uint32_t)state <= SM_NUM_STATES)) {',
    '        result = instance->state_active[(uint32_t)state];',
    '    }',
    '    return result;',
    '}',
    '',
    'SM_Node_t SM_GetActive(const ADIA_Instance_t *instance, SM_Group_t slot)',
    '{',
    '    return SM_GetActiveSlot(instance, (uint32_t)slot);',
    '}',
    '',
    'SM_Error_t SM_GetError(const ADIA_Instance_t *instance)',
    '{',
    '    return (instance == NULL) ? SM_ERR_NULL_INSTANCE : instance->error_status;',
    '}',
    '',
    ...(options.platform === 'autosar'
      ? guardedFunction('SM_Error_t SM_Report_External_Fault(ADIA_Instance_t *instance)', [], joinCode(
        '        if (instance->error_status == SM_ERR_NONE) {',
        '            instance->error_status = SM_ERR_SAFETY_VIOLATION;',
        '        }',
        '        SM_Enter_Fault(instance);',
        '        result = instance->error_status;',
      ))
      : []),
    '#ifdef ADIA_TESTING',
    ...testSetter('SM_Error_t SM_Test_SetActiveState(ADIA_Instance_t *instance, uint32_t slot, SM_Node_t state)',
      '(slot >= SM_NUM_ACTIVE_SLOTS) || ((uint32_t)state > SM_NUM_STATES)', 'instance->active_states[slot] = state;'),
    ...testSetter('SM_Error_t SM_Test_SetStateActive(ADIA_Instance_t *instance, SM_Node_t state, bool active)',
      '(state <= SM_NODE_INVALID) || ((uint32_t)state > SM_NUM_STATES)', 'instance->state_active[(uint32_t)state] = active;'),
    ...testSetter('SM_Error_t SM_Test_SetStateTimer(ADIA_Instance_t *instance, SM_Node_t state, uint32_t timer_ms)',
      '(state <= SM_NODE_INVALID) || ((uint32_t)state > SM_NUM_STATES)', joinCode(
        'instance->state_timers[(uint32_t)state] = timer_ms;',
        // The every() counters stand where that many ticks in the state would have put them.
        ...everyCounters.map((counter, slot) => joinCode(
          `        if (state == ${stateNode(ir, counter.stateId)}) {`,
          `            instance->every_phase[${slot}U] = ((timer_ms / SM_TICK_MS) == 0U) ? 0U`,
          `                : ((((timer_ms / SM_TICK_MS) - 1U) % ${counter.ticks}U) + 1U);`,
          '        }',
        )),
      )),
    ...(history
      ? [
        ...testSetter('SM_Error_t SM_Test_SetHistoryState(ADIA_Instance_t *instance, uint32_t slot, SM_Node_t state)',
          '(slot >= SM_NUM_ACTIVE_SLOTS) || ((uint32_t)state > SM_NUM_STATES)', 'instance->history_states[slot] = state;'),
      ]
      : []),
    deepHistory ? renderDeepHistoryTestSetter(ir) : null,
    '#endif',
  ));
};

export const renderTestingReport = (
  ir: SemanticModel,
  evidence?: VerificationEvidence,
): string =>
  renderSemanticTestingReport(analyzeSemanticModel(ir), evidence, ir);

/** Something a receiver runs while it handles an event can latch a fault. */
const receiverLatches = (ir: SemanticModel, receiverId: string): boolean => {
  const states = descendantsOfState(ir, receiverId);
  const latching = (actions: SemanticState['entryActions']): boolean =>
    actions.some((action) => isLatchingCall(renderCAction(action, ir.variables)));
  const transitionLatches = (transition: SemanticTransition): boolean => latching(transition.actions)
    || latching(transition.conditionActions ?? []) || conditionCanFault(renderCExpression(transition.guard, ir.variables));
  const segments = (roots: readonly string[]): SemanticTransition[] => {
    const reached = new Set(roots);
    for (const id of reached) {
      const next = ir.transitions[id];
      if (next.destinationKind === 'junction') (ir.transitionsBySource[next.destinationStateId] ?? []).forEach((item) => reached.add(item));
    }
    return [...reached].map((id) => ir.transitions[id]);
  };
  return states.some((state) => state.xBridges !== null
    || latching(allStateActions(state))
    || segments(ir.transitionsBySource[state.id] ?? []).some(transitionLatches)
    || (usesFlowEvaluation(ir) && flowGraph(ir, phaseRoots(ir, state.id, 'outer'), state.id).limited)
    || (usesFlowEvaluation(ir) && flowGraph(ir, phaseRoots(ir, state.id, 'inner'), state.id).limited)
    || state.childLayerIds.some((layerId) => {
      const layer = ir.layers[layerId];
      return layer.defaultEntryKind === 'junction' && layer.defaultEntryId !== null
        && (!hasUnconditionalDefaultPath(ir, layer.defaultEntryId)
          || segments(ir.transitionsBySource[layer.defaultEntryId] ?? []).some(transitionLatches)
          || (usesFlowEvaluation(ir) && flowGraph(ir, segmentsOfJunction(ir, layer.defaultEntryId, true), undefined).limited));
    }));
};

const testManifest = (ir: SemanticModel, helpers: readonly string[], directedFor: readonly GeneratedCFile[] | null, onProgress?: (share: number) => void): SMTestManifest => {
  const manifest = buildSMTestManifest(ir, { arithmeticHelpers: helpers, onProgress });
  if (directedFor === null) return manifest;
  const source = (name: string): string => directedFor.find((file) => file.name === name)?.content ?? '';
  const added = directedCases(ir, manifest.modelId, { core: source('sm_core.c'), userLogic: source('sm_user_logic.c') });
  return { ...manifest, cases: sortSMTestCases([...manifest.cases, ...added.map(createCaseStrengthener(ir))]) };
};

export const generateCArtifacts = (
  ir: SemanticModel,
  options: CGeneratorOptions = {},
): CGeneratorResult => {
  const fixed = usesFixedPoint(ir);
  const newOperators = usesNewOperators(ir);
  const guarded = modelNeedsGuardedArithmetic(ir);
  const result = withFixedPoint(fixed, () => withStoreProof(newOperators, () => withGuardedDivision(guarded, () => {
    // Callees first: a function latches by what it does itself or through one it calls.
    latchingFunctions = [];
    for (const item of calledFunctions(ir)) {
      const { code } = renderFunction(ir, item, true);
      const body = code.slice(code.indexOf('{'));
      if (isLatchingCall(body) || body.includes('SM_ERR_FLOW_LIMIT')) latchingFunctions = [...latchingFunctions, cFunctionName(item.name)];
    }
    // A send latches what its receiver can latch; a receiver may send on, so this is repeated until nothing changes.
    const pairs = sentPairs(ir);
    for (let found = guarded; found;) {
      const added = pairs.filter((send) => !latchingFunctions.includes(cSendFunction(send)) && receiverLatches(ir, send.stateId));
      latchingFunctions = [...latchingFunctions, ...added.map(cSendFunction)];
      found = added.length > 0;
    }
    try {
      return generateCArtifactsUnguarded(ir, options);
    } finally {
      latchingFunctions = [];
    }
  })));
  // ISO C90 only: no <stdint.h>/<stdbool.h>, one width-correct type header, C90 math replacements.
  const settled = newOperators ? withoutSettledFaultTests(result.files, usesRangeErrors(ir) || usesArrays(ir), usesArrays(ir)) : result.files;
  const lean = fixed ? withoutUnusedChannelValues(withoutUnusedMathHeaders(withUnusedInstanceNamed(settled))) : settled;
  const files = ir.verification.cStandard === 'c90' ? portFilesToC90(lean) : lean;
  const banneredFiles = withBanners(ir, files);
  // Assessment work products of the verification package: rendered last, so their line numbers are those exported.
  const workProducts = options.includeVerificationPackage && !options.diagnosticsOnly && options.platform !== 'autosar'
    ? renderWorkProducts(ir, banneredFiles, { generatorVersion: SM_CODER_VERSION, evidence: options.verificationEvidence }).concat({
      name: 'INTEGRATION_GUIDE.md',
      content: renderIntegrationGuide(ir, banneredFiles.filter((file) => file.name.startsWith('production/'))),
    })
    : [];
  return { ...result, files: [...banneredFiles, ...workProducts] };
};

/** Identification of every production C file: deterministic, no time stamp and no claim about a standard. */
const withBanners = (ir: SemanticModel, files: readonly GeneratedCFile[]): GeneratedCFile[] => {
  const hash = ir.modelHash ?? computeSemanticModelHash(ir);
  return files.map((file) => {
    if (!/^(?:production\/)?[^/]+\.[ch]$/.test(file.name)) return file;
    const banner = lines(
      '/*',
      ` * File: ${file.name.slice(file.name.lastIndexOf('/') + 1)}`,
      ` * Generator: ADIA State Machine Coder ${SM_CODER_VERSION}`,
      ` * Model hash (SHA-256): ${hash}`,
      ` * C standard: ${ir.verification.cStandard.toUpperCase()}`,
      ` * Tick: ${ir.tickMs} ms`,
      ' * MISRA status: see verification/misra_compliance_report.md',
      ' */',
    );
    return { ...file, content: `${banner}${file.content}` };
  });
};

/** Once the settled tests are removed, a function may no longer use its instance: it is then named, as -Werror needs. */
const withUnusedInstanceNamed = (files: GeneratedCFile[]): GeneratedCFile[] => files.map((file) => {
  if (!/(^|\/)sm_(core|user_logic)\.c$/.test(file.name)) return file;
  const content = file.content.replace(/^([^\n]*\bADIA_Instance_t \*instance\b[^\n]*\)\n\{\n)([\s\S]*?)(?=^\}$)/gm,
    (match, head: string, body: string) => (/\binstance\b/.test(body) ? match : `${head}    (void)instance;\n${body}`));
  return { ...file, content };
});

/** Channel access by value is declared with double; code of a fixed-point chart without such mappings does not call it. */
const withoutUnusedChannelValues = (files: GeneratedCFile[]): GeneratedCFile[] => {
  const called = files.some((file) => /(^|\/)sm_\w+\.c$/.test(file.name)
    && /\bMCAL_(?:Read|Write)ChannelValue\(/.test(file.content));
  return called ? files : files.map((file) => (/(^|\/)mcal_dio\.h$/.test(file.name)
    ? { ...file, content: file.content.replace(/^.*\bMCAL_(?:Read|Write)ChannelValue\(.*\n/gm, '') } : file));
};

/** A chart with fixed point includes <math.h> and <float.h> only where the code uses them (integer code needs neither). */
const withoutUnusedMathHeaders = (files: GeneratedCFile[]): GeneratedCFile[] => files.map((file) => {
  const code = file.content.replace(/\/\*[\s\S]*?\*\//g, ' ');
  let content = file.content;
  if (!/\b(?:sin|cos|exp|sqrt|fabs|fmod|trunc|tan|log|pow|atan2|floor|ceil|isfinite|isnan|isinf|SM_isfinite)\s*\(|\b(?:HUGE_VAL|NAN|INFINITY)\b/.test(code)) {
    content = content.replace('#include <math.h>\n', '');
  }
  if (!/\b(?:FLT|DBL)_(?:MAX|MIN|EPSILON)\b/.test(code)) content = content.replace('#include <float.h>\n', '');
  return content === file.content ? file : { ...file, content };
});

const withoutSettledFaultTests = (files: GeneratedCFile[], casesBreak: boolean, dispatchExclusive: boolean): GeneratedCFile[] => {
  const sources = files.filter((file) => /(^|\/)sm_(core|user_logic)\.c$/.test(file.name));
  const settled = dropSettledFaultTests(sources.map((file) => file.content), casesBreak, dispatchExclusive);
  return files.map((file) => (sources.includes(file) ? { ...file, content: settled[sources.indexOf(file)] } : file));
};

const generateCArtifactsUnguarded = (
  ir: SemanticModel,
  options: CGeneratorOptions = {},
): CGeneratorResult => {
  const helpers = usedArithmeticHelpers(ir, options);
  const renderedFiles: GeneratedCFile[] = withFunctions(ir, [
    { name: 'sm_config.h', content: renderConfigHeader(ir) },
    { name: 'sm_mapping.h', content: renderMappingHeader(ir) },
    { name: 'sm_mapping.c', content: renderMappingSource(ir) },
    { name: 'sm_core.h', content: renderCoreHeader(options, ir, helpers) },
    { name: 'sm_core.c', content: renderCoreSource(ir, options, helpers) },
    { name: 'sm_safety.h', content: renderSafetyHeader(options, ir.safetyMode) },
    { name: 'sm_safety.c', content: renderSafetySource(ir, options) },
    { name: 'sm_user_logic.h', content: renderUserLogicHeader(ir) },
    { name: 'sm_user_logic.c', content: renderUserLogicSource(ir) },
    ...(options.platform === 'autosar'
      ? []
      : [{ name: 'mcal_dio.h', content: renderMcalHeader(ir, options) }]),
    ...(orderedStates(ir).some((state) => state.xBridges !== null)
      ? [
          { name: 'sm_xbridges.h', content: renderXBHeader(ir) },
          { name: 'sm_xbridges.c', content: renderXBSource(ir, options) },
        ]
      : []),
    ...(options.includeTestShims && options.platform !== 'autosar'
      ? [{ name: 'mcal_dio_test_stubs.c', content: renderMcalTestStubs() }]
      : []),
    ...(options.includeHostHarness
      ? [{ name: 'sm_host_test.c', content: renderHostSmokeHarness(ir, options.vectorCount) }]
      : []),

  ]);
  const implementationFiles = options.includeTestShims ? renderedFiles : pruneXBridgesC(renderedFiles);
  const analysis = analyzeSemanticModel(ir);
  const measuredSourceFiles = [
    ...implementationFiles,
    ...(options.reportSourceFiles ?? []),
  ].filter((file) => /\.(?:c|h|cpp|ino)$/i.test(file.name));

  if (options.includeVerificationPackage) {
    const manifest = options.diagnosticsOnly === true ? null : testManifest(ir, helpers, options.directedTests !== true ? null
      : usesNewOperators(ir)
        ? withoutSettledFaultTests(implementationFiles, usesRangeErrors(ir) || usesArrays(ir), usesArrays(ir))
        : implementationFiles, options.onProgress);
    const testPackage = manifest === null ? [] : renderSMCTestPackage(ir, manifest, { standard: ir.verification.cStandard });
    const leftOut = manifest === null ? [] : transitionsLeftOut(manifest);

    const productionFiles: GeneratedCFile[] = implementationFiles.map((file) => ({
      name: `production/${file.name}`,
      content: file.content,
    }));

    const reportFiles: GeneratedCFile[] = [
      {
        name: 'verification/sm_testing_report.md',
        content: renderSemanticTestingReport(
          analysis,
          options.verificationEvidence ?? DEFAULT_VERIFICATION_EVIDENCE,
          ir,
        ),
      },
      {
        name: 'verification/static_metrics_report.md',
        content: renderStaticMetricsReport(analysis, measuredSourceFiles, ir),
      },
    ];

    const packageFiles: GeneratedCFile[] = [
      ...productionFiles,
      ...testPackage,
      ...reportFiles,
    ];

    return {
      files: packageFiles,
      errors: [],
      warnings: leftOut.length === 0 ? [] : [
        `[TESTS] The work limit for planning unit tests was reached: ${leftOut.length} of ${Object.keys(ir.transitions).length} transitions have no generated test that fires them. The C code itself is complete; verification/test_manifest.json names them.`,
      ],
    };
  }

  const allFiles = [
    ...implementationFiles,
    {
      name: 'sm_testing_report.md',
      content: renderSemanticTestingReport(
        analysis,
        options.verificationEvidence ?? DEFAULT_VERIFICATION_EVIDENCE,
        ir,
      ),
    },
    {
      name: 'static_metrics_report.md',
      content: renderStaticMetricsReport(analysis, measuredSourceFiles, ir),
    },
  ];

  const structCheck = verifyGeneratedCStructure(allFiles);
  const errors: ErrorItem[] = structCheck.diagnostics.map((diag, index) => ({
    id: `cgen-struct-${index}`,
    type: 'error',
    message: diag.message,
    timestamp: new Date(),
  }));

  return {
    files: allFiles,
    errors,
    warnings: [],
  };
};

export interface StructureVerificationResult {
  valid: boolean;
  diagnostics: ModelDiagnostic[];
  declaredMembers: string[];
  usedMembers: string[];
  undeclaredMembers: string[];
}

export function verifyGeneratedCStructure(
  files: readonly GeneratedCFile[]
): StructureVerificationResult {
  const diagnostics: ModelDiagnostic[] = [];
  const headerFile = files.find((f) => f.name.endsWith('.h') && f.content.includes('SM_Data_t'));
  const declaredMembers = new Set<string>();

  if (headerFile) {
    const structMatch = /typedef\s+struct\s*\{([\s\S]*?)\}\s*SM_Data_t;/m.exec(headerFile.content);
    if (structMatch) {
      const structBody = structMatch[1];
      const memberRegex = /\s*(?:[a-zA-Z_][a-zA-Z0-9_]*\s+)+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*\[[^\]]+\])*\s*;/g;
      let match: RegExpExecArray | null;
      while ((match = memberRegex.exec(structBody)) !== null) {
        declaredMembers.add(match[1]);
      }
    }
  }

  const usedMembers = new Set<string>();
  const undeclaredMembers = new Set<string>();
  const dataAccessRegex = /[a-zA-Z_][a-zA-Z0-9_]*->data\.([a-zA-Z_][a-zA-Z0-9_]*)/g;

  for (const file of files) {
    if (!file.name.endsWith('.c') && !file.name.endsWith('.h')) continue;
    let match: RegExpExecArray | null;
    while ((match = dataAccessRegex.exec(file.content)) !== null) {
      const member = match[1];
      usedMembers.add(member);
      if (headerFile && !declaredMembers.has(member)) {
        undeclaredMembers.add(member);
      }
    }
  }

  if (undeclaredMembers.size > 0) {
    for (const member of undeclaredMembers) {
      diagnostics.push({
        code: 'GEN_C_UNDECLARED_DATA_MEMBER',
        message: `Generated data access "instance->data.${member}" references undeclared field in SM_Data_t`,
        severity: 'error',
      });
    }
  }

  return {
    valid: diagnostics.length === 0,
    diagnostics,
    declaredMembers: Array.from(declaredMembers),
    usedMembers: Array.from(usedMembers),
    undeclaredMembers: Array.from(undeclaredMembers),
  };
}

