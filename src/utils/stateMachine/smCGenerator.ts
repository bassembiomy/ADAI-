import { portFilesToC90 } from './smC90Portability';
import { withFloatTests } from './smFloatTests';
import { cDataMemberName, cMcalChannelMacro, cStateActionSymbol, cStateIndexSymbol, limitCIdentifierLength } from './smCIdentifierPolicy';
import type { ErrorItem } from '../../types/sm_types';
import type { ModelDiagnostic } from './smModel';
import { analyzeSemanticModel } from '../smAnalysisEngine';

import { toCIdentifier } from './smExpressions';
import {
  expressionHasDivision,
  actionStoreIsTrivial,
  expressionNeedsModelArithmetic,
  isDivisionGuarded,
  renderCAction,
  renderCExpression,
  renderCInitialValue,
  renderCoercedStore,
  renderCType,
  usesCMath,
  unwrapTopLevelCondition,
  withGuardedDivision,
} from './smCExpressions';
import { hasHistoryJunction } from './smSemanticModel';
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
} from './xbCGenerator';
import { pruneXBridgesC } from './xbCPruning';
import {
  DEFAULT_VERIFICATION_EVIDENCE,
  renderStaticMetricsReport,
  renderTestingReport as renderSemanticTestingReport,
  type VerificationEvidence,
} from './smReports';
import { renderHostSmokeHarness } from './smHostHarness';
import { buildSMTestManifest } from './smTestPlanBuilder';
import { renderSMCTestPackage } from './smCTestSuiteRenderer';

/** Version of this code generator, named in the banner of every generated production file. */
export const SM_CODER_VERSION = '2.0';

export interface CGeneratorOptions {
  includeTestShims?: boolean;
  includeHostHarness?: boolean;
  includeVerificationPackage?: boolean;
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
): string => lines(
  actions.map((action) =>
    renderCAction(action, ir.variables).split('\n')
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
  collectDefaultJunctionPaths(ir, junctionId).some((transitionIds) => transitionIds.every((id) =>
    isAlways(renderTransitionEnabled(ir, ir.transitions[id], ir.transitions[id].sourceStateId))));

/**
 * The chart can latch an error while it executes (arithmetic, or no enabled default path). The interpreter aborts the
 * step there, so the C code then guards every guard, entry, exit and trace against a latched error.
 */
const chartCanFault = (ir: SemanticModel): boolean => isDivisionGuarded()
  || Object.values(ir.layers).some((layer) => layer.defaultEntryKind === 'junction'
    && layer.defaultEntryId !== null && !hasUnconditionalDefaultPath(ir, layer.defaultEntryId));

/** Of the guard helpers only a division can latch a fault. */
const conditionCanFault = (condition: string): boolean => /\bSM_(?:Div|IDiv|Rem)\(/.test(condition);

/** `afterFault`: this condition, or one tried before it, can have latched a fault; nothing may fire then. */
const andNoFault = (condition: string, afterFault: boolean): string => {
  if (!afterFault) return condition;
  return isAlways(condition) ? NO_FAULT : `(${unwrapTopLevelCondition(condition)}) && (${NO_FAULT})`;
};

const returnOnFault = (ir: SemanticModel): string | null => (chartCanFault(ir)
  ? lines('    if (instance->error_status != SM_ERR_NONE) {', '        return false;', '    }').trimEnd()
  : null);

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
  const guard = unwrapTopLevelCondition(renderCExpression(transition.guard, ir.variables));
  const threshold = transition.temporalThresholdMs;
  let temporal = 'false';
  if (threshold !== null) {
    // An unsigned timer is never below zero: `>= 0U` is constant.
    temporal = transition.temporalComparison !== 'eq' && threshold === 0
      ? 'true'
      : `instance->state_timers[${stateIndex(ir, timerStateId)}] ${transition.temporalComparison === 'eq' ? '==' : '>='} ${threshold}U`;
  }
  let base: string;
  switch (transition.triggerMode) {
    case 'condition': base = guard; break;
    case 'after': base = temporal; break;
    case 'and': base = andCondition(guard, temporal); break;
    case 'or': base = orCondition(guard, temporal); break;
  }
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

const renderMarkEntered = (
  ir: SemanticModel,
  stateId: string,
  indent: string,
): string => {
  const state = ir.states[stateId];
  if (chartCanFault(ir)) {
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
    state.activeSlot >= 0
      ? `${indent}instance->active_states[${state.activeSlot}U] = ${stateNode(ir, stateId)};`
      : null,
    state.xBridges?.policy.memory === 'reset'
      ? `${indent}${xbStateFunction(state, 'Enter')}(instance);`
      : null,
    state.entryActions.length > 0
      ? `${indent}${cStateActionSymbol(stateNode(ir, stateId), 'Entry')}(instance);`
      : null,
  ).trimEnd();
};

const renderEnterLayerAlongPath = (
  core: CoreFunctions,
  layerId: string,
  path: readonly string[],
  pathIndex: number,
  excludedLayerId: string | null,
  indent: string,
): string => {
  const { ir } = core;
  const layer = ir.layers[layerId];
  const selectedStateId = path[pathIndex];
  if (layer.decomposition === 'OR' || layer.children.length === 1) {
    return renderEnterStateAlongPath(core, path, pathIndex, excludedLayerId, indent);
  }
  const activeSibling = layer.children
    .map((childId) => `instance->state_active[${stateIndex(ir, childId)}]`)
    .join(' || ');
  const along = renderEnterStateAlongPath(core, path, pathIndex, excludedLayerId, `${indent}    `);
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
        return renderEnterLayerAlongPath(core, layerId, path, pathIndex + 1, excludedLayerId, indent);
      }
      const enter = core.enterLayer(layerId);
      return enter === null ? '' : `${indent}${enter}(instance);`;
    })
    .filter((entry) => entry !== '')
    .join('\n');
  return lines(
    renderMarkEntered(ir, stateId, indent),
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
  snapshot: string = layerMacro(core.ir.layers[layerId]),
): string => {
  const { ir } = core;
  const layer = ir.layers[layerId];
  const enterDefault = core.enterLayer(layerId);
  const fallback = enterDefault === null ? '' : `${enterDefault}(instance);`;
  if (deep && layer.decomposition === 'AND') {
    return layer.children.map((childId) => {
      const restore = core.restoreState(childId, snapshot);
      const enter = `${core.enterState(childId)}(instance);`;
      if (restore === enter) return `${indent}${enter}`;
      return lines(
        `${indent}if (instance->deep_history[${snapshot}][${stateIndex(ir, childId)}]) {`,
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
      condition: `instance->deep_history[${snapshot}][${stateIndex(ir, childId)}]`,
      body: core.restoreState(childId, snapshot),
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
): string => {
  const { ir } = core;
  const statements: string[] = [];
  const exitState = (stateId: string): void => {
    const record = core.recordHistory(ir.states[stateId].layerId);
    if (record !== null) statements.push(`${indent}${record}(instance);`);
    statements.push(`${indent}${core.exitState(stateId)}(instance);`);
  };
  if (transition.kind !== 'internal-action') {
    const exitedActiveSlots = new Set<number>();
    for (const stateId of topmostExitStateIds(ir, route.exitStateIds)) {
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
        statements.push(lines(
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
  for (const transitionId of route.transitionIds) {
    const actionCode = renderActions(
      ir,
      ir.transitions[transitionId].actions,
      `transition:${transitionId}`,
      indent,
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
      ));
    } else if (route.destinationStateId !== null) {
      const destination = ir.states[route.destinationStateId];
      for (const layerId of destination.childLayerIds) {
        const enter = core.enterLayer(layerId);
        if (enter === null) continue;
        statements.push(lines(
          `${indent}if (instance->state_active[${stateIndex(ir, destination.id)}]) {`,
          `${indent}    ${enter}(instance);`,
          `${indent}}`,
        ).trimEnd());
      }
    }
  }
  return statements.join('\n');
};

/**
 * The chart's private functions. Each state and layer has its own function (no dispatcher, so the call graph is a tree
 * and Rule 17.2 holds); a function is rendered only when something calls it, callees before callers. A layer function
 * with nothing to do does not exist (null).
 */
interface CoreFunctions {
  readonly ir: SemanticModel;
  readonly definitions: string[];
  enterState(stateId: string): string;
  enterLayer(layerId: string): string | null;
  exitState(stateId: string): string;
  exitLayer(layerId: string): string | null;
  recordHistory(layerId: string): string | null;
  /** The call statement that restores a state from the deep-history snapshot of a layer. */
  restoreState(stateId: string, snapshot: string): string;
  executeState(stateId: string): string | null;
  executeLayer(layerId: string): string | null;
}

const createCoreFunctions = (ir: SemanticModel, index: RenderIndex): CoreFunctions => {
  const definitions: string[] = [];
  const names = new Map<string, string | null>();
  const building = new Set<string>();
  const history = hasHistoryJunction(ir);
  const fault = chartCanFault(ir);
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
    definitions,

    enterState: (stateId) => {
      const name = stateFunction(index, 'SM_Enter_Deep', stateId);
      define(name, () => procedure(instanceOnly(name), joinCode(
        renderMarkEntered(ir, stateId, '    '),
        ...ir.states[stateId].childLayerIds.map((layerId) => {
          const enter = core.enterLayer(layerId);
          return enter === null ? null : `    ${enter}(instance);`;
        }),
      )));
      return name;
    },

    enterLayer: (layerId) => {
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
      return define(name, () => procedure(instanceOnly(name), joinCode(
        '    uint32_t state_index;',
        '    for (state_index = 0U; state_index <= SM_NUM_STATES; ++state_index) {',
        `        instance->deep_history[${layerMacro(layer)}][state_index] = false;`,
        '    }',
        layer.activeSlot === null
          ? null
          : `    instance->history_states[${layer.activeSlot}U] = instance->active_states[${layer.activeSlot}U];`,
        ...descendantsOfLayer(ir, layer.id).map((state) =>
          `    instance->deep_history[${layerMacro(layer)}][${stateIndex(ir, state.id)}] = instance->state_active[${stateIndex(ir, state.id)}];`),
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
          state.activeSlot >= 0
            ? joinCode(
              `if (instance->active_states[${state.activeSlot}U] == ${stateNode(ir, stateId)}) {`,
              `    instance->active_states[${state.activeSlot}U] = SM_NODE_INVALID;`,
              '}',
            )
            : null,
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

    restoreState: (stateId, snapshot) => {
      const state = ir.states[stateId];
      const enter = (): string => `${core.enterState(stateId)}(instance);`;
      if (state.childLayerIds.length === 0) return enter();
      const name = stateFunction(index, 'SM_Restore_State', stateId);
      const restore = define(name, () => {
        const children = state.childLayerIds
          .map((layerId) => renderRestoreLayer(core, layerId, true, '    ', 'snapshot_layer'))
          .join('\n');
        // Nothing to take from the snapshot: the state is simply entered.
        return children.includes('snapshot_layer')
          ? procedure(`${name}(ADIA_Instance_t *instance, uint32_t snapshot_layer)`,
            joinCode(renderMarkEntered(ir, stateId, '    '), children))
          : null;
      });
      return restore === null ? enter() : `${restore}(instance, ${snapshot});`;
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
        return procedure(instanceOnly(name), joinCode(...children.map(({ childId, execute }) => joinCode(
          `    if (instance->state_active[${stateIndex(ir, childId)}]) {`,
          `        ${execute}(instance);`,
          '    }',
        ))));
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
  for (const { transition, route } of candidates) {
    const enabled = renderRouteEnabled(ir, route, stateId);
    afterFault = afterFault || conditionCanFault(enabled);
    const condition = enabled === 'false' ? enabled : andNoFault(enabled, afterFault);
    out.push({ transition, route, condition, canFault: afterFault });
    if (isAlways(condition)) break;
  }
  return out;
};

const transitionTrace = (ir: SemanticModel, transition: SemanticTransition): { before: string; after: string } => {
  const traceId = `TRACE-TRANS-${toCIdentifier(transition.id).toUpperCase()}`;
  return {
    before: `/* TRACE-BEGIN: traceId=${traceId} symbol=sm_trans_${toCIdentifier(transition.id).toLowerCase()}${traceRequirementsSuffix(ir, transition.id)} */`,
    after: `/* TRACE-END: traceId=${traceId} */`,
  };
};

/**
 * One wake-up of a state as a single-exit structure: outer transitions; when none fires, during actions, X-Bridges
 * step, inner transitions, substates.
 */
const renderStateStep = (core: CoreFunctions, state: SemanticState): string => {
  const { ir } = core;
  const fault = chartCanFault(ir);

  const children = joinCode(...state.childLayerIds.map((layerId) => {
    const execute = core.executeLayer(layerId);
    return execute === null ? null : `${execute}(instance);`;
  }));
  const inner = transitionBranches(core, state.id, 'inner');
  // A transition that enters a substate ends the step of this state; an internal action does not.
  const needsStay = children !== ''
    && inner.some((branch) => branch.transition.kind === 'internal-action')
    && inner.some((branch) => branch.transition.kind !== 'internal-action');
  const onlyLeaving = inner.every((branch) => branch.transition.kind !== 'internal-action');
  const innerChain = renderIfChain(inner.map((branch) => ({
    condition: branch.condition,
    body: joinCode(
      renderCommitRoute(core, branch.transition, branch.route, ''),
      needsStay && branch.transition.kind !== 'internal-action' ? 'sm_stay = false;' : null,
    ),
    ...transitionTrace(ir, branch.transition),
  })), onlyLeaving ? children : '', '');
  const afterDuring = onlyLeaving
    ? (inner.length === 0 ? children : innerChain)
    : joinCode(innerChain, needsStay ? joinCode('if (sm_stay) {', indentBlock(children, '    '), '}') : children);

  const during = state.duringActions.length > 0
    ? `${cStateActionSymbol(stateNode(ir, state.id), 'During')}(instance);`
    : '';
  let rest: string;
  if (state.xBridges === null) {
    rest = joinCode(during, unlessFaulted(fault && during !== '' && inner.length > 0, afterDuring));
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

  const outer = transitionBranches(core, state.id, 'outer');
  const outerChain = renderIfChain(outer.map((branch) => ({
    condition: branch.condition,
    body: renderCommitRoute(core, branch.transition, branch.route, ''),
    ...transitionTrace(ir, branch.transition),
  })), unlessFaulted(fault && outer.some((branch) => branch.canFault), rest), '');
  const body = unlessFaulted(fault, outerChain);
  return needsStay && body.includes('sm_stay = false;') ? joinCode('bool sm_stay = true;', body) : body;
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

export const renderConfigHeader = (ir: SemanticModel): string => {
  const index = buildIndex(ir);
  const states = orderedStates(ir);
  const layers = orderedLayers(ir);
  const variables = Object.values(ir.variables).sort((left, right) =>
    left.id.localeCompare(right.id));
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
    isDivisionGuarded() ? '    SM_ERR_INVALID_ARGUMENT,' : '    SM_ERR_INVALID_ARGUMENT',
    ...(isDivisionGuarded() ? ['    SM_ERR_ARITHMETIC'] : []),
    '} SM_Error_t;',
    '',
    ...renderEventEnum(ir),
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
      : variables.map((variable) =>
        `    ${renderCType(variable.type)} ${variable.cName};`).join('\n'),
    '} SM_Data_t;',
    '',
    'struct ADIA_Instance {',
    '    SM_Data_t data;',
    ...renderXBInstanceMembers(ir).map((member) => `    ${member}`),
    '    SM_Node_t active_states[(SM_NUM_ACTIVE_SLOTS > 0U) ? SM_NUM_ACTIVE_SLOTS : 1U];',
    ...(hasHistoryJunction(ir)
      ? ['    SM_Node_t history_states[(SM_NUM_ACTIVE_SLOTS > 0U) ? SM_NUM_ACTIVE_SLOTS : 1U];']
      : []),
    '    bool state_active[SM_NUM_STATES + 1U];',
    '    uint32_t state_timers[SM_NUM_STATES + 1U];',
    ...(hasHistoryJunction(ir) ? ['    bool deep_history[SM_NUM_LAYERS][SM_NUM_STATES + 1U];'] : []),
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
        ...helpers.map((name) => (name === 'SM_Coerce_Integer'
          ? 'double SM_Coerce_Integer(ADIA_Instance_t *instance, double value, double minimum, double maximum, bool fault_on_overflow);'
          : name === 'SM_Coerce_Real'
            ? 'double SM_Coerce_Real(ADIA_Instance_t *instance, double value, bool single_precision, bool fault_on_overflow);'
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
        'SM_Error_t SM_Test_SetDeepHistory(ADIA_Instance_t *instance, uint32_t layer, SM_Node_t state, bool active);',
      ]
      : []),
    '#endif',
    '',
    '#endif /* SM_CORE_H */',
  );
};

const userActions = (state: SemanticState): Array<{ suffix: 'Entry' | 'During' | 'Exit'; label: string; actions: SemanticState['entryActions'] }> => [
  { suffix: 'Entry' as const, label: 'entry', actions: state.entryActions },
  // A terminal state is never executed.
  { suffix: 'During' as const, label: 'during', actions: state.terminal ? [] : state.duringActions },
  { suffix: 'Exit' as const, label: 'exit', actions: state.exitActions },
].filter((item) => item.actions.length > 0);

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
      renderActions(ir, actions, `${label}:${stateActionLabel(state)}`),
      '}',
    )),
  ])),
);

export const renderMappingHeader = (): string => lines(
  '#ifndef SM_MAPPING_H',
  '#define SM_MAPPING_H',
  '',
  '#include "sm_config.h"',
  '',
  'extern const uint32_t SM_State_Parent_Layer_Map[SM_NUM_STATES + 1U];',
  'extern const int32_t SM_State_Active_Slot_Map[SM_NUM_STATES + 1U];',
  'extern const SM_Node_t SM_Layer_Parent_State_Map[SM_NUM_LAYERS];',
  'extern const int32_t SM_Layer_Active_Slot_Map[SM_NUM_LAYERS];',
  '',
  'SM_Error_t SM_Validate_Mapping_Configuration(void);',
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
    'const uint32_t SM_State_Parent_Layer_Map[SM_NUM_STATES + 1U] = {',
    ...(ir.verification.cStandard === 'c90'
      ? ['    0U,', ...states.map((state) => `    ${layerMacro(ir.layers[state.layerId])},`)]
      : ['    [0] = 0U,', ...states.map((state) => `    [${stateIndex(ir, state.id)}] = ${layerMacro(ir.layers[state.layerId])},`)]),
    '};',
    '',
    'const int32_t SM_State_Active_Slot_Map[SM_NUM_STATES + 1U] = {',
    ...(ir.verification.cStandard === 'c90'
      ? ['    -1,', ...states.map((state) => `    ${state.activeSlot},`)]
      : ['    [0] = -1,', ...states.map((state) => `    [${stateIndex(ir, state.id)}] = ${state.activeSlot},`)]),
    '};',
    '',
    'const SM_Node_t SM_Layer_Parent_State_Map[SM_NUM_LAYERS] = {',
    ...(ir.verification.cStandard === 'c90'
      ? layers.map((layer) => `    ${layer.parentStateId === null ? 'SM_NODE_INVALID' : stateNode(ir, layer.parentStateId)},`)
      : layers.map((layer) => `    [${layerMacro(layer)}] = ${layer.parentStateId === null ? 'SM_NODE_INVALID' : stateNode(ir, layer.parentStateId)},`)),
    '};',
    '',
    'const int32_t SM_Layer_Active_Slot_Map[SM_NUM_LAYERS] = {',
    ...(ir.verification.cStandard === 'c90'
      ? layers.map((layer) => `    ${layer.activeSlot ?? -1},`)
      : layers.map((layer) => `    [${layerMacro(layer)}] = ${layer.activeSlot ?? -1},`)),
    '};',
    '',
    'SM_Error_t SM_Validate_Mapping_Configuration(void)',
    '{',
    '    SM_Error_t result = SM_ERR_NONE;',
    '    uint32_t layer_index;',
    '    uint32_t state_index;',
    '    uint32_t parent_layer;',
    '    int32_t slot;',
    '    SM_Node_t parent_state;',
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
  const descendantCases = layers.flatMap((layer) => {
    const descendants = descendantsOfLayer(ir, layer.id);
    return descendants.length === 0 ? [] : [lines(
      `        case ${layerMacro(layer)}:`,
      `            result = ${descendants.map((state) => `(state == ${stateNode(ir, state.id)})`).join('\n                || ')};`,
      '            break;',
    ).trimEnd()];
  });
  const fail = 'result = SM_ERR_CONFIGURATION;';
  return lines(
    '#include <stddef.h>',
    '#include "sm_safety.h"',
    '#include "sm_mapping.h"',
    (!autosar && (ir.safetyMode || mappedOutputs.length > 0))
      ? '#include "mcal_dio.h"'
      : null,
    '',
    history ? joinCode(
      'static bool SM_Is_Layer_Descendant(uint32_t layer_index, SM_Node_t state)',
      '{',
      '    bool result = false;',
      '    switch (layer_index) {',
      ...descendantCases,
      '        default:',
      '            /* The layer has no states. */',
      '            break;',
      '    }',
      '    return result;',
      '}',
      '',
    ) + '\n' : null,
    'SM_Error_t SM_Validate_State_Consistency(const ADIA_Instance_t *instance)',
    '{',
    '    static const SM_Node_t SM_State_Parent_Map[SM_NUM_STATES + 1U] = {',
    ...(c90
      ? ['        SM_NODE_INVALID,', ...states.map((state) => `        ${state.parentStateId === null ? 'SM_NODE_INVALID' : stateNode(ir, state.parentStateId)},`)]
      : ['        [0] = SM_NODE_INVALID,', ...states.map((state) => `        [${stateIndex(ir, state.id)}] = ${state.parentStateId === null ? 'SM_NODE_INVALID' : stateNode(ir, state.parentStateId)},`)]),
    '    };',
    '    static const bool SM_Layer_Has_Children_Map[SM_NUM_LAYERS] = {',
    ...(c90
      ? layers.map((layer) => `        ${layer.children.length > 0 ? 'true' : 'false'},`)
      : layers.map((layer) => `        [${layerMacro(layer)}] = ${layer.children.length > 0 ? 'true' : 'false'},`)),
    '    };',
    '    SM_Error_t result = SM_ERR_NONE;',
    '    uint32_t layer_index;',
    '    uint32_t state_index;',
    ir.activeSlotCount > 0 ? '    uint32_t slot_index;' : null,
    '    SM_Node_t active_node;',
    history ? '    SM_Node_t history_node;' : null,
    '    int32_t active_slot;',
    '    SM_Node_t parent;',
    '    bool container_active;',
    '    if (instance == NULL) {',
    '        result = SM_ERR_NULL_INSTANCE;',
    '    } else {',
    '        for (state_index = 1U; state_index <= SM_NUM_STATES; ++state_index) {',
    '            if (instance->state_active[state_index]) {',
    '                parent = SM_State_Parent_Map[state_index];',
    '                if ((parent != SM_NODE_INVALID)',
    '                    && (!instance->state_active[(uint32_t)parent])) {',
    `                    ${fail}`,
    '                }',
    '                active_slot = SM_State_Active_Slot_Map[state_index];',
    '                if ((active_slot >= 0)',
    '                    && (instance->active_states[(uint32_t)active_slot]',
    '                        != (SM_Node_t)state_index)) {',
    `                    ${fail}`,
    '                }',
    '            }',
    '        }',
    '        for (layer_index = 0U; layer_index < SM_NUM_LAYERS; ++layer_index) {',
    '            parent = SM_Layer_Parent_State_Map[layer_index];',
    '            container_active = (parent == SM_NODE_INVALID)',
    '                || instance->state_active[(uint32_t)parent];',
    '            active_slot = SM_Layer_Active_Slot_Map[layer_index];',
    '            if (container_active) {',
    '                if (active_slot >= 0) {',
    '                    active_node = instance->active_states[(uint32_t)active_slot];',
    '                    if ((active_node == SM_NODE_INVALID)',
    '                        || ((uint32_t)active_node > SM_NUM_STATES)',
    '                        || (SM_State_Parent_Layer_Map[(uint32_t)active_node] != layer_index)',
    '                        || (!instance->state_active[(uint32_t)active_node])) {',
    `                        ${fail}`,
    '                    }',
    '                } else if (SM_Layer_Has_Children_Map[layer_index]) {',
    '                    for (state_index = 1U; state_index <= SM_NUM_STATES; ++state_index) {',
    '                        if ((SM_State_Parent_Layer_Map[state_index] == layer_index)',
    '                            && (!instance->state_active[state_index])) {',
    `                            ${fail}`,
    '                        }',
    '                    }',
    '                } else {',
    '                    /* A layer without states has nothing to check. */',
    '                }',
    '            } else if ((active_slot >= 0)',
    '                && (instance->active_states[(uint32_t)active_slot] != SM_NODE_INVALID)) {',
    `                ${fail}`,
    '            } else {',
    '                /* An inactive layer has no active state. */',
    '            }',
    history ? joinCode(
      '            if (active_slot >= 0) {',
      '                history_node = instance->history_states[(uint32_t)active_slot];',
      '                if ((history_node != SM_NODE_INVALID)',
      '                    && (((uint32_t)history_node > SM_NUM_STATES)',
      '                        || (SM_State_Parent_Layer_Map[(uint32_t)history_node] != layer_index))) {',
      `                    ${fail}`,
      '                }',
      '            }',
      '            for (state_index = 1U; state_index <= SM_NUM_STATES; ++state_index) {',
      '                if (instance->deep_history[layer_index][state_index]',
      '                    && (!SM_Is_Layer_Descendant(layer_index, (SM_Node_t)state_index))) {',
      `                    ${fail}`,
      '                }',
      '            }',
    ) : null,
    '        }',
    ir.activeSlotCount > 0
      ? lines(
        '        for (slot_index = 0U; slot_index < SM_NUM_ACTIVE_SLOTS; ++slot_index) {',
        '            active_node = instance->active_states[slot_index];',
        '            if (active_node != SM_NODE_INVALID) {',
        '                if (((uint32_t)active_node > SM_NUM_STATES)',
        '                    || (!instance->state_active[(uint32_t)active_node])',
        '                    || (SM_State_Active_Slot_Map[(uint32_t)active_node]',
        '                        != (int32_t)slot_index)) {',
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

const ARITHMETIC_HELPERS: Readonly<Record<string, readonly string[]>> = {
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
};

const renderGuardedArithmetic = (used: readonly string[]): string[] => (used.length === 0 ? [] : [
  'static void SM_Latch_Arithmetic(ADIA_Instance_t *instance)',
  '{',
  '    if (instance->error_status == SM_ERR_NONE) {',
  '        instance->error_status = SM_ERR_ARITHMETIC;',
  '    }',
  '}',
  '',
  ...used.flatMap((name) => ARITHMETIC_HELPERS[name]),
]);

/** The guarded helpers the rendered code calls; only those are declared and defined. */
const usedArithmeticHelpers = (ir: SemanticModel, options: CGeneratorOptions): string[] => {
  if (!isDivisionGuarded()) return [];
  const code = renderUserLogicSource(ir) + renderCoreSource(ir, options, []);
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
    ...Object.values(ir.states).flatMap((state) => [...state.entryActions, ...state.duringActions, ...state.exitActions]),
    ...Object.values(ir.transitions).flatMap((transition) => transition.actions),
  ];
  return modelHasDivision(ir)
    || actions.some((action) => !actionStoreIsTrivial(action, ir.variables)
      || expressionNeedsModelArithmetic(action.value, ir.variables))
    || Object.values(ir.transitions).some((transition) => expressionNeedsModelArithmetic(transition.guard, ir.variables))
    || (ir.changeTriggers ?? []).some((change) => expressionNeedsModelArithmetic(change.expression, ir.variables))
    || conversions(ir).some((item) => expressionNeedsModelArithmetic(item.expression, item.variables));
};

export const modelHasDivision = (ir: SemanticModel): boolean => {
  const actions = [
    ...Object.values(ir.states).flatMap((state) => [...state.entryActions, ...state.duringActions, ...state.exitActions]),
    ...Object.values(ir.transitions).flatMap((transition) => transition.actions),
  ];
  return actions.some((action) => expressionHasDivision(action.value))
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
  const initialData = variables.map((variable) =>
    `        instance->data.${variable.cName} = (${renderCType(variable.type)})(${renderCInitialValue(variable)});`);
  const loopDeclarations = [
    ...(history ? ['    uint32_t layer_index;'] : []),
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
    history
      ? joinCode(
        '        for (layer_index = 0U; layer_index < SM_NUM_LAYERS; ++layer_index) {',
        '            for (state_index = 0U; state_index <= SM_NUM_STATES; ++state_index) {',
        '                instance->deep_history[layer_index][state_index] = false;',
        '            }',
        '        }',
      )
      : null,
    '        for (state_index = 0U; state_index <= SM_NUM_STATES; ++state_index) {',
    '            instance->state_active[state_index] = false;',
    '            instance->state_timers[state_index] = 0U;',
    '        }',
    '        instance->error_status = SM_ERR_NONE;',
    '        instance->fault_latched = false;',
  );
  const enterRoot = rootEnter === null ? null : `${rootEnter}(instance);`;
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
  const execute = joinCode(
    changeTriggers.length > 0 ? '                SM_Sample_Change_Triggers(instance);' : null,
    rootExecute === null ? null : `                ${rootExecute}(instance);`,
  );
  const afterExecute = joinCode(
    '                if (instance->error_status != SM_ERR_NONE) {',
    '                    SM_Enter_Fault(instance);',
    '                }',
    '                result = instance->error_status;',
  );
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
        '        const SM_TraceEvent_t event = { action };',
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
    ...changeHelpers,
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
      enterRoot === null ? null : `            ${enterRoot}`,
      chartCanFault(ir)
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
      enterRoot === null ? null : `        ${enterRoot}`,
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
      whenConsistent(joinCode(
        '                /* delta_ms is observed physical jitter; SM_TICK_MS is behavioral logical time. */',
        '                for (state_index = 1U; state_index <= SM_NUM_STATES; ++state_index) {',
        '                    if (instance->state_active[state_index]) {',
        '                        if (SM_TICK_MS > (UINT32_MAX - instance->state_timers[state_index])) {',
        '                            instance->state_timers[state_index] = UINT32_MAX;',
        '                        } else {',
        '                            instance->state_timers[state_index] += SM_TICK_MS;',
        '                        }',
        '                    }',
        '                }',
        execute,
        afterExecute,
      )),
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
          whenConsistent(joinCode(
            '                instance->current_event = event;',
            execute,
            '                instance->current_event = SM_EVT_NONE;',
            afterExecute,
          )),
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
    '        const int32_t slot = SM_Layer_Active_Slot_Map[layer];',
    '        if (slot >= 0) {',
    '            result = SM_GetActiveSlot(instance, (uint32_t)slot);',
    '        }',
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
      '(state <= SM_NODE_INVALID) || ((uint32_t)state > SM_NUM_STATES)', 'instance->state_timers[(uint32_t)state] = timer_ms;'),
    ...(history
      ? [
        ...testSetter('SM_Error_t SM_Test_SetHistoryState(ADIA_Instance_t *instance, uint32_t slot, SM_Node_t state)',
          '(slot >= SM_NUM_ACTIVE_SLOTS) || ((uint32_t)state > SM_NUM_STATES)', 'instance->history_states[slot] = state;'),
        ...testSetter('SM_Error_t SM_Test_SetDeepHistory(ADIA_Instance_t *instance, uint32_t layer, SM_Node_t state, bool active)',
          '(layer >= SM_NUM_LAYERS) || ((uint32_t)state > SM_NUM_STATES)', 'instance->deep_history[layer][(uint32_t)state] = active;'),
      ]
      : []),
    '#endif',
  ));
};

export const renderTestingReport = (
  ir: SemanticModel,
  evidence?: VerificationEvidence,
): string =>
  renderSemanticTestingReport(analyzeSemanticModel(ir), evidence, ir);

export const generateCArtifacts = (
  ir: SemanticModel,
  options: CGeneratorOptions = {},
): CGeneratorResult => {
  const result = withGuardedDivision(modelNeedsGuardedArithmetic(ir), () =>
    generateCArtifactsUnguarded(ir, options));
  // ISO C90 only: no <stdint.h>/<stdbool.h>, one width-correct type header, C90 math replacements.
  const files = ir.verification.cStandard === 'c90' ? portFilesToC90(result.files) : result.files;
  return { ...result, files: withBanners(ir, files) };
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

const generateCArtifactsUnguarded = (
  ir: SemanticModel,
  options: CGeneratorOptions = {},
): CGeneratorResult => {
  const helpers = usedArithmeticHelpers(ir, options);
  const renderedFiles: GeneratedCFile[] = [
    { name: 'sm_config.h', content: renderConfigHeader(ir) },
    { name: 'sm_mapping.h', content: renderMappingHeader() },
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

  ];
  const implementationFiles = options.includeTestShims ? renderedFiles : pruneXBridgesC(renderedFiles);
  const analysis = analyzeSemanticModel(ir);
  const measuredSourceFiles = [
    ...implementationFiles,
    ...(options.reportSourceFiles ?? []),
  ].filter((file) => /\.(?:c|h|cpp|ino)$/i.test(file.name));

  if (options.includeVerificationPackage) {
    const testPackage = options.diagnosticsOnly === true
      ? []
      : renderSMCTestPackage(ir, buildSMTestManifest(ir), {
        standard: ir.verification.cStandard,
      });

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
      warnings: [],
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

