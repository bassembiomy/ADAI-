import { fractionOf, usesFixedPoint } from './smFixedPoint';
import { isCalibration, outOfRange } from './smData';
import { nodeReferences, referenceVariable, singleReference, splitReference, writeData } from './smArrays';
import { expressionChildren, expressionNodes, type ExpressionNode } from './smExpressions';
import {
  coerceSemanticValue,
  createRuntime,
  dispatchRuntime,
  forceStateTimer,
  initializeRuntime,
  stepRuntime,
  type SemanticRuntime,
} from './smInterpreter';
import type { SemanticModel, SemanticTransition } from './smSemanticModel';
import type { SMTestOperation } from './smTestManifest';
import { independencePairs } from './smCoverageCases';

/**
 * Finds, with the reference interpreter (smInterpreter), the operation sequences a generated unit test performs to
 * DRIVE what it tests: reach a source state, satisfy the transition's own guard, deliver its trigger (event dispatch,
 * elapsed ticks, rising edge of a change condition), enter / leave a state. Nothing here decides an expected value:
 * the plan builder replays every sequence on the interpreter and takes the expectations from it.
 */

type Value = number | boolean;

interface DriveNode {
  readonly ops: readonly SMTestOperation[];
  readonly runtime: SemanticRuntime;
  readonly active: ReadonlySet<string>;
}

export interface FireAttempt {
  readonly ops: SMTestOperation[];
  readonly runtime: SemanticRuntime;
  /** Action labels of the frame of the last operation. */
  readonly actions: string[];
  /** Number of trailing operations that deliver the trigger (the rest is setup, guard values and prefix). */
  readonly triggerLength: number;
}

export interface TransitionDrive {
  readonly trueOps: SMTestOperation[] | null;
  readonly trueTriggerLength: number;
  /** Candidate FALSE sequences in order of preference; the caller keeps the first the interpreter accepts. */
  readonly falseCandidates: SMTestOperation[][];
  /** Sequences giving each condition of a compound guard its independence pair; the trigger is the last operation. */
  readonly conditionDrives: SMTestOperation[][];
  /** Sequences at, just below and just above each threshold the guard (or `after`) decides on. */
  readonly boundaryDrives: SMTestOperation[][];
}

const MAX_DEPTH = 14;
const MAX_NODES = 400;
const MAX_MOVE_EVALUATIONS = 30000;
const NODES_PER_CONFIGURATION = 3;
const PREFIXES_TRIED = 14;
const MAX_ASSIGNMENTS = 96;
/** Comparisons of one guard that get boundary vectors. */
const BOUNDARY_LIMIT = 8;
/** Transitions of one chart that get boundary vectors, so that the package of a big chart stays bounded. */
const BOUNDARY_TRANSITION_LIMIT = 96;
const BIG_CHART_BOUNDARY_LIMIT = 24;
const EXPLORE_ASSIGNMENTS = 32;
const PLAIN_TICKS = 3;
const BLOCK_TICKS = 2500;
const MAX_FALSE_CANDIDATES = 10;

export const cloneRuntime = (rt: SemanticRuntime): SemanticRuntime => ({
  ...rt,
  data: { ...rt.data },
  activeSlots: [...rt.activeSlots],
  stateActive: [...rt.stateActive],
  stateTimersMs: [...rt.stateTimersMs],
  historySlots: [...rt.historySlots],
  deepHistory: structuredClone(rt.deepHistory),
  xBridgesByStateId: structuredClone(rt.xBridgesByStateId),
  error: rt.error === null ? null : { ...rt.error },
  changePrev: [...rt.changePrev],
  changeEdge: [...rt.changeEdge],
  everyPhases: [...rt.everyPhases],
  watchedPrevious: { ...rt.watchedPrevious },
  watchedCurrent: { ...rt.watchedCurrent },
});

export const variablesOf = (node: ExpressionNode | undefined, out = new Set<string>()): Set<string> => {
  if (node === undefined) return out;
  nodeReferences(node).forEach((reference) => out.add(reference));
  expressionChildren(node).forEach((child) => variablesOf(child, out));
  return out;
};

const literalOf = (node: ExpressionNode, calibrated?: ReadonlyMap<string, number>): number | null => {
  if (node.kind === 'variable' && calibrated?.has(node.name)) return calibrated.get(node.name)!;
  if (node.kind === 'literal' && typeof node.value === 'number') return node.value;
  if (node.kind === 'unary' && node.operator === '-' && node.operand.kind === 'literal' && typeof node.operand.value === 'number') {
    return -node.operand.value;
  }
  return null;
};

const COMPARISONS = new Set(['==', '!=', '<', '<=', '>', '>=']);

/** Constants each variable is compared with, anywhere in the given expression. */
const collectConstants = (node: ExpressionNode, out: Map<string, number[]>, calibrated: ReadonlyMap<string, number>): void => {
  switch (node.kind) {
    case 'binary': {
      if (COMPARISONS.has(node.operator)) {
        const rightLiteral = literalOf(node.right, calibrated);
        const leftLiteral = literalOf(node.left, calibrated);
        const left = singleReference(node.left);
        const right = singleReference(node.right);
        if (left !== null && rightLiteral !== null) {
          out.set(left, [...(out.get(left) ?? []), rightLiteral]);
        }
        if (right !== null && leftLiteral !== null) {
          out.set(right, [...(out.get(right) ?? []), leftLiteral]);
        }
      }
      collectConstants(node.left, out, calibrated);
      collectConstants(node.right, out, calibrated);
      break;
    }
    case 'unary': collectConstants(node.operand, out, calibrated); break;
    case 'call':
    case 'element': expressionChildren(node).forEach((child) => collectConstants(child, out, calibrated)); break;
    case 'changed': {
      const values = expressionChildren(node).map((child) => literalOf(child)).filter((value): value is number => value !== null);
      if (values.length > 0) out.set(node.name, [...(out.get(node.name) ?? []), ...values]);
      break;
    }
    default: break;
  }
};

/** The longest time limit a temporal operator of the expression waits for. */
const temporalLimitOf = (node: ExpressionNode): number => Math.max(0, ...expressionNodes(node)
  .map((item) => (item.kind === 'temporal' ? item.limitMs ?? 0 : 0)));

export const createDrivePlanner = (ir: SemanticModel) => {
  const tick = ir.tickMs;
  const events = (ir.events ?? []).map((e) => e.enumName);
  const changeTriggers = ir.changeTriggers ?? [];
  let evaluations = 0;

  // ---- candidate values -----------------------------------------------------------------------------------------
  // Constants and parameters are thresholds with a known value: no test writes them.
  const calibrated = new Map(Object.values(ir.variables).filter(isCalibration).map((v) => [v.id, Number(v.initialValue)]));
  const variableOf = (reference: string) => referenceVariable(ir.variables, reference);
  const writable = (id: string): boolean => variableOf(id) !== undefined && !calibrated.has(splitReference(id).id);
  const constants = new Map<string, number[]>();
  const driveVariables = new Set<string>();
  for (const t of Object.values(ir.transitions)) {
    collectConstants(t.guard, constants, calibrated);
    variablesOf(t.guard).forEach((v) => driveVariables.add(v));
  }
  for (const c of changeTriggers) {
    collectConstants(c.expression, constants, calibrated);
    variablesOf(c.expression).forEach((v) => driveVariables.add(v));
  }
  const candidateCache = new Map<string, Value[]>();
  const candidatesOf = (variableId: string): Value[] => {
    const hit = candidateCache.get(variableId);
    if (hit !== undefined) return hit;
    const variable = variableOf(variableId);
    let list: Value[];
    if (variable === undefined) list = [];
    else if (variable.enumType !== undefined) {
      list = (ir.enumTypes?.find((type) => type.name === variable.enumType)?.literals ?? []).map((literal) => literal.value);
    }
    else if (variable.type === 'bool') list = [true, false];
    else {
      const integer = variable.type !== 'float' && variable.type !== 'double';
      const fraction = fractionOf(variable);
      const scale = 2 ** fraction;
      const raw: number[] = [];
      for (const c of constants.get(variableId) ?? []) raw.push(c, c + 1, c - 1);
      if (variable.minimum !== undefined) raw.push(variable.minimum);
      if (variable.maximum !== undefined) raw.push(variable.maximum);
      raw.push(1, 0, -1, typeof variable.initialValue === 'number' ? variable.initialValue : 0);
      const seen = new Set<number>();
      list = [];
      for (const r of raw) {
        const v = integer ? Math.round(r * scale) / scale : r;
        // Only values the variable can hold (C would convert any other one).
        if (!seen.has(v) && !outOfRange(v, variable) && (!integer || coerceSemanticValue(v, variable.type, 'saturate', fraction) === v)) {
          seen.add(v);
          list.push(v);
        }
      }
    }
    candidateCache.set(variableId, list);
    return list;
  };

  /** Value assignments over `variableIds`, last variable varying fastest, first value of each variable first. */
  const assignmentsOver = (variableIds: readonly string[], cap = MAX_ASSIGNMENTS): Array<Array<[string, Value]>> => {
    if (variableIds.length === 0) return [[]];
    let perVariable = 12;
    while (perVariable > 2 && variableIds.reduce((n, v) => n * Math.min(perVariable, candidatesOf(v).length), 1) > cap) {
      perVariable -= 1;
    }
    const lists = variableIds.map((v) => candidatesOf(v).slice(0, perVariable));
    const out: Array<Array<[string, Value]>> = [];
    const walk = (index: number, current: Array<[string, Value]>) => {
      if (out.length >= cap) return;
      if (index === variableIds.length) {
        out.push(current);
        return;
      }
      for (const value of lists[index]) walk(index + 1, [...current, [variableIds[index], value]]);
    };
    walk(0, []);
    return out;
  };

  /** Variables an X-Bridges block writes every tick: a test cannot hold them, only wait for the block. */
  const blockOutputs = new Set<string>();
  for (const state of Object.values(ir.states)) {
    for (const mapping of state.xBridges?.mappings ?? []) {
      if (mapping.direction === 'out') blockOutputs.add(mapping.variableId);
    }
  }
  const readsBlockOutput = (t: SemanticTransition): boolean => [...variablesOf(t.guard)].some((v) => blockOutputs.has(v));

  // ---- interpreter plumbing -------------------------------------------------------------------------------------
  /** Applies one operation to the runtime; returns the action labels of the frame it produced (null: no frame). */
  const apply = (rt: SemanticRuntime, op: SMTestOperation): string[] | null => {
    if (op.kind === 'init') return initializeRuntime(rt).actions;
    if (op.kind === 'step') return stepRuntime(rt, op.deltaMs ?? tick).actions;
    if (op.kind === 'repeat-step') {
      let actions: string[] = [];
      for (let i = 0; i < op.cycles; i += 1) actions = stepRuntime(rt, op.deltaMs ?? tick).actions;
      return actions;
    }
    if (op.kind === 'set-variable') {
      writeData(rt.data, op.variableId, op.value as Value);
      return null;
    }
    if (op.kind === 'dispatch-event') return dispatchRuntime(rt, op.eventEnum).actions;
    if (op.kind === 'set-timer') {
      const state = ir.states[op.stateId];
      if (state !== undefined) forceStateTimer(rt, state.id, op.valueMs);
      return null;
    }
    return null;
  };

  const activeIds = (rt: SemanticRuntime): Set<string> => new Set(
    Object.values(ir.states).filter((s) => rt.stateActive[s.activityIndex]).map((s) => s.id),
  );

  // ---- reachability search (breadth first over interpreter configurations) --------------------------------------
  const limitsMs = Object.values(ir.transitions)
    .flatMap((t) => [t.temporalThresholdMs ?? 0, temporalLimitOf(t.guard)]);
  const thresholds = [...new Set(
    limitsMs
      .filter((ms) => ms > 0)
      .map((ms) => Math.ceil(ms / tick)),
  )].sort((a, b) => a - b);
  const maxThresholdMs = Math.max(0, ...limitsMs);
  const orderedVariables = [...driveVariables].filter(writable).sort();

  const nodes: DriveNode[] = [];
  const labelEdges = new Map<string, SMTestOperation[][]>();
  let explored = false;

  const configurationKey = (rt: SemanticRuntime): string => {
    const active = Object.values(ir.states).filter((s) => rt.stateActive[s.activityIndex]);
    const timers = active.map((s) => Math.min(rt.stateTimersMs[s.activityIndex], maxThresholdMs + tick));
    const data = orderedVariables.map((v) => String(rt.data[v])).join(',');
    const counters = [...rt.everyPhases, ...Object.values(rt.watchedCurrent)];
    const extra = counters.length > 0 ? `#${counters.join(',')}` : '';
    return `${active.map((s) => s.id).join('|')}#${timers.join(',')}#${data}#${rt.changePrev.map((b) => (b ? 1 : 0)).join('')}${extra}`;
  };

  const recordLabels = (ops: readonly SMTestOperation[], actions: readonly string[]): void => {
    for (const label of actions) {
      if (!label.startsWith('entry:') && !label.startsWith('exit:') && !label.startsWith('during:')) continue;
      const list = labelEdges.get(label) ?? [];
      if (list.length < 8) {
        list.push([...ops]);
        labelEdges.set(label, list);
      }
    }
  };

  /** Nodes in which `stateId` is active (any node for a junction source), shortest sequence first. */
  const prefixesFor = (stateId: string | undefined): DriveNode[] => {
    explore();
    const wanted = stateId !== undefined && ir.states[stateId] !== undefined ? stateId : undefined;
    const out: DriveNode[] = [];
    const activeKeys = new Set<string>();
    for (const node of nodes) {
      if (wanted !== undefined && !node.active.has(wanted)) continue;
      const key = [...node.active].sort().join('|');
      if (activeKeys.has(key) && out.length >= 4) continue;
      activeKeys.add(key);
      out.push(node);
      if (out.length >= PREFIXES_TRIED) break;
    }
    return out;
  };

  // ---- transition driving ---------------------------------------------------------------------------------------
  const firedLabel = (t: SemanticTransition) => `transition:${t.id}`;
  const setOps = (assignment: ReadonlyArray<[string, Value]>): SMTestOperation[] =>
    assignment.map(([variableId, value]) => ({ kind: 'set-variable', variableId, value }));

  type Shape = 'event' | 'time' | 'change' | 'plain';
  const shapeOf = (t: SemanticTransition): Shape => {
    if (t.eventEnum !== undefined) return 'event';
    if (t.changeIndex !== undefined && changeTriggers[t.changeIndex] !== undefined) return 'change';
    if ((t.temporalThresholdMs ?? 0) > 0) return 'time';
    return 'plain';
  };

  interface Snapshot { readonly active: ReadonlySet<string>; readonly timers: readonly number[] }
  const snapshot = (rt: SemanticRuntime): Snapshot => ({ active: activeIds(rt), timers: [...rt.stateTimersMs] });
  type Verdict = 'yes' | 'no' | 'unknown';
  /**
   * Did `t` fire in the frame that took `before` to `rt`? The interpreter labels a transition in the frame only when it
   * has actions; one without actions is recognised by what it does to the configuration (source left, timer reset).
   * A transition that changes nothing observable (internal, no actions) is `unknown`.
   */
  const judge = (t: SemanticTransition, before: Snapshot, rt: SemanticRuntime, actions: readonly string[]): Verdict => {
    if (actions.includes(firedLabel(t))) return 'yes';
    if (t.sourceKind === 'junction') {
      // A branch the route backtracked from leaves no label; its entry transition having run is all that shows.
      const entry = rootOf(t);
      if (entry !== t && actions.includes(firedLabel(entry))) return 'unknown';
    }
    if (t.actions.length > 0) return 'no';
    const origin = rootOf(t);
    const src = ir.states[origin.sourceStateId];
    if (src === undefined) return 'unknown';
    if (!before.active.has(src.id)) return 'no';
    const after = activeIds(rt);
    if (t.sourceKind === 'junction' || t.destinationKind === 'junction') return after.has(src.id) ? 'no' : 'yes';
    if (t.kind === 'internal-action' || t.kind === 'inner') return 'unknown';
    if (t.destinationStateId !== src.id) {
      const dst = ir.states[t.destinationStateId];
      if (dst === undefined) return after.has(src.id) ? 'no' : 'yes';
      return before.active.has(dst.id) ? (after.has(src.id) ? 'no' : 'yes') : (after.has(dst.id) ? 'yes' : 'no');
    }
    return rt.stateTimersMs[src.activityIndex] === 0 ? 'yes' : 'no';
  };

  const run = (node: DriveNode, ops: readonly SMTestOperation[]): { rt: SemanticRuntime; ok: boolean } => {
    evaluations += 1;
    const rt = cloneRuntime(node.runtime);
    try {
      for (const op of ops) apply(rt, op);
    } catch {
      return { rt, ok: false };
    }
    return { rt, ok: rt.error === null };
  };

  /**
   * One attempt to fire `t` from `node` with `assignment` held on its guard variables; returns the operations
   * (including the trigger) when the interpreter reports the transition fired in the last step, else null.
   */
  const fire = (
    t: SemanticTransition,
    root: SemanticTransition,
    node: DriveNode,
    assignment: ReadonlyArray<[string, Value]>,
    offAssignment: ReadonlyArray<[string, Value]> | null,
  ): FireAttempt | null => {
    const shape = shapeOf(root);
    const sets = setOps(assignment);
    const step: SMTestOperation = { kind: 'step', deltaMs: tick };
    evaluations += 1;
    const rt = cloneRuntime(node.runtime);
    try {
      if (shape === 'event') {
        for (const op of sets) apply(rt, op);
        const before = snapshot(rt);
        const actions = apply(rt, { kind: 'dispatch-event', eventEnum: root.eventEnum! }) ?? [];
        return judge(t, before, rt, actions) !== 'no' && rt.error === null
          ? { ops: [...node.ops, ...sets, { kind: 'dispatch-event', eventEnum: root.eventEnum! }], triggerLength: 1, runtime: rt, actions }
          : null;
      }
      if (shape === 'time') {
        for (const op of sets) apply(rt, op);
        const limit = Math.ceil((root.temporalThresholdMs ?? 0) / tick) + 3;
        for (let k = 1; k <= limit; k += 1) {
          const before = snapshot(rt);
          const actions = apply(rt, step) ?? [];
          if (rt.error !== null) return null;
          const verdict = judge(t, before, rt, actions);
          if (verdict === 'yes' || (verdict === 'unknown' && k >= Math.ceil((root.temporalThresholdMs ?? 0) / tick))) {
            const trigger: SMTestOperation = k === 1 ? step : { kind: 'repeat-step', cycles: k, deltaMs: tick };
            return { ops: [...node.ops, ...sets, trigger], triggerLength: 1, runtime: rt, actions };
          }
        }
        return null;
      }
      if (shape === 'change') {
        if (offAssignment === null) return null;
        const offOps = setOps(offAssignment);
        for (const op of offOps) apply(rt, op);
        apply(rt, step);
        if (rt.error !== null || rt.changePrev[root.changeIndex!]) return null;
        for (const op of sets) apply(rt, op);
        const before = snapshot(rt);
        const actions = apply(rt, step) ?? [];
        return judge(t, before, rt, actions) !== 'no' && rt.error === null
          ? { ops: [...node.ops, ...offOps, step, ...sets, step], triggerLength: 1, runtime: rt, actions }
          : null;
      }
      for (const op of sets) apply(rt, op);
      // A guard on a block output only holds once the block has computed it: allow a few ticks.
      const limitMs = temporalLimitOf(t.guard);
      const ticks = readsBlockOutput(t) ? BLOCK_TICKS : PLAIN_TICKS + Math.min(BLOCK_TICKS, Math.ceil(limitMs / tick));
      for (let k = 1; k <= ticks; k += 1) {
        const before = snapshot(rt);
        const actions = apply(rt, step) ?? [];
        if (rt.error !== null) return null;
        if (judge(t, before, rt, actions) !== 'no') {
          const trigger: SMTestOperation = k === 1 ? step : { kind: 'repeat-step', cycles: k, deltaMs: tick };
          return { ops: [...node.ops, ...sets, trigger], triggerLength: 1, runtime: rt, actions };
        }
      }
      return null;
    } catch {
      return null;
    }
  };

  const guardVariablesOf = (t: SemanticTransition): string[] => {
    const vars = variablesOf(t.guard);
    if (t.changeIndex !== undefined && changeTriggers[t.changeIndex] !== undefined) {
      variablesOf(changeTriggers[t.changeIndex].expression, vars);
    }
    return [...vars].filter(writable).sort();
  };

  /** Assignments (over the guard and change variables) after which the change condition reads false. */
  const offAssignments = (t: SemanticTransition, node: DriveNode, all: ReadonlyArray<Array<[string, Value]>>) => {
    const out: Array<Array<[string, Value]>> = [];
    for (const assignment of all) {
      const { rt, ok } = run(node, [...setOps(assignment), { kind: 'step', deltaMs: tick }]);
      if (ok && !rt.changePrev[t.changeIndex!]) out.push(assignment);
      if (out.length >= 3) break;
    }
    return out;
  };

  /** The transition that starts the chain `t` belongs to (a junction-source segment is reached through its predecessor). */
  const rootOf = (t: SemanticTransition): SemanticTransition => {
    let current = t;
    for (let hops = 0; hops < 8 && current.sourceKind === 'junction'; hops += 1) {
      const previous = Object.values(ir.transitions).find(
        (p) => p.destinationKind === 'junction' && p.destinationStateId === current.sourceStateId,
      );
      if (previous === undefined) break;
      current = previous;
    }
    return current;
  };
  const chainVariables = (t: SemanticTransition): string[] => {
    const vars = new Set<string>();
    let current: SemanticTransition | undefined = t;
    for (let hops = 0; hops < 8 && current !== undefined; hops += 1) {
      guardVariablesOf(current).forEach((v) => vars.add(v));
      const sourceId: string = current.sourceStateId;
      current = current.sourceKind === 'junction'
        ? Object.values(ir.transitions).find((p) => p.destinationKind === 'junction' && p.destinationStateId === sourceId)
        : undefined;
    }
    return [...vars].sort();
  };

  /** Moves of the reachability search: one transition fired the way a test fires it (guard, trigger), per source. */
  const explore = (): void => {
    if (explored) return;
    explored = true;
    const root = createRuntime(ir);
    const initActions = initializeRuntime(root).actions;
    const initOps: SMTestOperation[] = [{ kind: 'init' }];
    recordLabels(initOps, initActions);
    const seen = new Set<string>();
    const perActive = new Map<string, number>();
    const register = (ops: readonly SMTestOperation[], rt: SemanticRuntime): void => {
      const key = configurationKey(rt);
      if (seen.has(key)) return;
      const activeKey = key.split('#')[0];
      if ((perActive.get(activeKey) ?? 0) >= NODES_PER_CONFIGURATION) return;
      seen.add(key);
      perActive.set(activeKey, (perActive.get(activeKey) ?? 0) + 1);
      nodes.push({ ops, runtime: rt, active: activeIds(rt) });
    };
    register(initOps, root);
    const stateTransitions = Object.values(ir.transitions).filter((t) => t.sourceKind === 'state' && ir.states[t.sourceStateId] !== undefined);
    const plans = new Map<string, Array<Array<[string, Value]>>>();
    for (let head = 0; head < nodes.length && nodes.length < MAX_NODES; head += 1) {
      const node = nodes[head];
      if (node.ops.length >= MAX_DEPTH * 4) continue;
      const accept = (ops: SMTestOperation[], rt: SemanticRuntime, actions: string[]) => {
        recordLabels(ops, actions);
        register(ops, rt);
      };
      // plain ticks and event wake-ups
      const simple: SMTestOperation[][] = [[{ kind: 'step', deltaMs: tick }]];
      for (const cycles of thresholds) if (cycles > 1) simple.push([{ kind: 'repeat-step', cycles, deltaMs: tick }]);
      for (const e of events) simple.push([{ kind: 'dispatch-event', eventEnum: e }]);
      for (const move of simple) {
        if (evaluations >= MAX_MOVE_EVALUATIONS) return;
        evaluations += 1;
        const rt = cloneRuntime(node.runtime);
        let actions: string[] = [];
        try {
          for (const op of move) actions = apply(rt, op) ?? actions;
        } catch {
          continue;
        }
        if (rt.error === null) accept([...node.ops, ...move], rt, actions);
      }
      // each transition out of an active state, fired with the first guard assignment the interpreter accepts
      for (const t of stateTransitions) {
        if (t.kind === 'internal-action') continue;
        if (!node.active.has(t.sourceStateId)) continue;
        if (evaluations >= MAX_MOVE_EVALUATIONS) return;
        let all = plans.get(t.id);
        if (all === undefined) {
          all = assignmentsOver(guardVariablesOf(t), EXPLORE_ASSIGNMENTS);
          plans.set(t.id, all);
        }
        const offs: Array<Array<[string, Value]> | null> = shapeOf(t) === 'change' ? offAssignments(t, node, all) : [null];
        let done = false;
        for (const off of offs) {
          for (const assignment of all) {
            if (evaluations >= MAX_MOVE_EVALUATIONS) return;
            const attempt = fire(t, t, node, assignment, off);
            if (attempt !== null) {
              accept(attempt.ops, attempt.runtime, attempt.actions);
              done = true;
              break;
            }
          }
          if (done) break;
        }
      }
    }
  };

  /**
   * A fire attempt recognised only by its effect on the configuration (the interpreter labels a transition only when
   * it has actions) may have been produced by another transition, e.g. an orthogonal sibling with the same guard that
   * is evaluated first. Replays the operations on a copy of the model in which `t` alone carries a marker action, so
   * the interpreter labels `t` exactly when `t` itself runs in the last frame.
   */
  const MARKER = '__adia_drive_marker__';
  const firedBySibling = (t: SemanticTransition, attempt: FireAttempt): boolean => {
    if (attempt.actions.includes(firedLabel(t)) || t.sourceKind !== 'state' || t.kind === 'internal-action' || t.kind === 'inner') return false;
    const marked: SemanticModel = {
      ...ir,
      variables: { ...ir.variables, [MARKER]: { id: MARKER, name: MARKER, cName: MARKER, type: 'bool', initialValue: false } },
      transitions: {
        ...ir.transitions,
        [t.id]: { ...t, actions: [...t.actions, { kind: 'assign', target: MARKER, value: { kind: 'literal', value: true } }] },
      },
    };
    evaluations += 1;
    const rt = createRuntime(marked);
    let last: string[] = [];
    try {
      for (const op of attempt.ops) last = apply(rt, op) ?? last;
    } catch {
      return false;
    }
    return rt.error === null && !last.includes(firedLabel(t));
  };

  /** Operations that fire `t` (its own guard, its own trigger) and candidate operations that must not. */
  const ORDERINGS = new Set(['<', '<=', '>', '>=', '==', '!=']);
  const comparisonsOf = (node: ExpressionNode): Array<Extract<ExpressionNode, { kind: 'binary' }>> => {
    if (node.kind === 'binary') {
      return ORDERINGS.has(node.operator) ? [node] : [...comparisonsOf(node.left), ...comparisonsOf(node.right)];
    }
    return node.kind === 'unary' ? comparisonsOf(node.operand) : [];
  };

  const representable = (variableId: string, value: number): boolean => coerceSemanticValue(
    value, variableOf(variableId)!.type, 'saturate', fractionOf(variableOf(variableId))) === value;

  /** The values at a threshold: the neighbours the variable's type can tell apart from it, and itself. */
  let boundedTransitions = 0;
  const around = (variableId: string, value: number): number[] => {
    const type = variableOf(variableId)!.type;
    if (type !== 'float' && type !== 'double') {
      // Only values the type holds: there is nothing below zero of an unsigned variable.
      const fraction = fractionOf(variableOf(variableId));
      const step = 2 ** -fraction;
      return [value - step, value, value + step].filter((v) => coerceSemanticValue(v, type, 'saturate', fraction) === v);
    }
    const distance = Math.max(1, Math.abs(value)) * 2 ** (type === 'float' ? -20 : -40);
    return [value - distance, value, value + distance].map((v) => (type === 'float' ? Math.fround(v) : v));
  };

  /**
   * Fixed point: `x < -c` and `x / c > k` put the threshold of `x` at -c and at k * c. A truncated quotient changes only
   * every `step` of x, so the values that far on each side of the threshold are needed as well.
   */
  const scaledThreshold = (left: ExpressionNode, right: ExpressionNode): { name: string; value: number; step: number } | null => {
    const known = (node: ExpressionNode): number | null => {
      if (node.kind !== 'unary' || node.operator !== '-') return literalOf(node, calibrated);
      const inner = literalOf(node.operand, calibrated);
      return inner === null ? null : -inner;
    };
    for (const [side, other] of [[left, right], [right, left]]) {
      const bound = known(other);
      if (bound === null) continue;
      const name = singleReference(side);
      if (name !== null) return writable(name) && literalOf(other, calibrated) === null ? { name, value: bound, step: 0 } : null;
      if (side.kind !== 'binary' || side.operator !== '/') continue;
      const dividend = singleReference(side.left);
      const divisor = known(side.right);
      if (dividend === null || divisor === null || !writable(dividend)) continue;
      const by = side.right.kind === 'variable' ? fractionOf(variableOf(side.right.name)) : 0;
      return { name: dividend, value: bound * divisor, step: Math.abs(divisor) * 2 ** (by - fractionOf(variableOf(dividend))) };
    }
    return null;
  };

  /** Active configuration after `ops` from a fresh instance; null when the sequence faults. */
  const outcome = (ops: readonly SMTestOperation[]): string | null => {
    const rt = createRuntime(ir);
    try {
      for (const op of ops) apply(rt, op);
    } catch {
      return null;
    }
    return rt.error === null ? [...activeIds(rt)].join('|') : null;
  };

  /**
   * For each comparison of the guard, the first driven sequence in which it decides the result, repeated with the
   * compared variable below, at and above the threshold.
   */
  const boundariesOf = (t: SemanticTransition, bases: readonly SMTestOperation[][], triggerLength: number): SMTestOperation[][] => {
    const out: SMTestOperation[][] = [];
    if (boundedTransitions >= (Object.keys(ir.states).length > 64 ? BIG_CHART_BOUNDARY_LIMIT : BOUNDARY_TRANSITION_LIMIT) || comparisonsOf(t.guard).length === 0) return out;
    boundedTransitions += 1;
    for (const comparison of comparisonsOf(t.guard).slice(0, BOUNDARY_LIMIT)) {
      const { left, right } = comparison;
      const leftName = singleReference(left);
      const rightName = singleReference(right);
      const name = leftName !== null && writable(leftName) ? leftName : rightName !== null && writable(rightName) ? rightName : null;
      if (name !== null && variableOf(name)!.type === 'bool') continue;
      const constant = usesFixedPoint(ir) ? scaledThreshold(left, right) : null;
      if (name === null && constant === null) continue;
      const other = name === leftName ? right : left;
      const otherName = singleReference(other);
      for (const base of bases) {
        const head = base.slice(0, base.length - triggerLength);
        const tail = base.slice(base.length - triggerLength);
        let threshold = constant === null ? literalOf(other, calibrated) : constant.value;
        const target = constant === null ? name! : constant.name;
        let held: SMTestOperation[] = [];
        if (threshold === null && otherName !== null && variableOf(otherName)?.type !== 'bool') {
          threshold = 1;
          held = [{ kind: 'set-variable', variableId: otherName, value: threshold }];
        }
        if (threshold === null) break;
        const steps = constant === null || constant.step === 0 ? []
          : [threshold - constant.step, threshold + constant.step].filter((v) => representable(target, v));
        const vectors = [...around(target, threshold), ...steps].map((value): SMTestOperation[] =>
          [...head, ...held, { kind: 'set-variable', variableId: target, value }, ...tail]);
        if (new Set(vectors.map(outcome)).size > 1) {
          out.push(...vectors);
          break;
        }
      }
    }
    return out;
  };

  const driveTransition =(t: SemanticTransition): TransitionDrive => {
    const root = rootOf(t);
    const variableIds = chainVariables(t);
    const waitsForBlock = shapeOf(root) === 'plain' && readsBlockOutput(t);
    const all = waitsForBlock ? assignmentsOver(variableIds).slice(0, 1) : assignmentsOver(variableIds);
    const shape = shapeOf(root);
    const step: SMTestOperation = { kind: 'step', deltaMs: tick };
    let chosen: { attempt: FireAttempt; node: DriveNode; assignment: Array<[string, Value]>; off: Array<[string, Value]> | null } | null = null;
    for (const node of prefixesFor(root.sourceKind === 'state' ? root.sourceStateId : undefined)) {
      const offs: Array<Array<[string, Value]> | null> = shape === 'change' ? offAssignments(root, node, all) : [null];
      for (const off of offs) {
        for (const assignment of all) {
          if (evaluations >= MAX_MOVE_EVALUATIONS * 3) break;
          const attempt = fire(t, root, node, assignment, off);
          if (attempt !== null && !firedBySibling(t, attempt)) {
            chosen = { attempt, node, assignment, off };
            break;
          }
        }
        if (chosen !== null) break;
      }
      if (chosen !== null) break;
    }

    const groups: Record<'guard' | 'trigger' | 'late', SMTestOperation[][]> = { guard: [], trigger: [], late: [] };
    /** Keeps `ops` (a node's sequence plus a tail) as a FALSE candidate when `t` fires in none of its frames. */
    const consider = (node: DriveNode, tail: SMTestOperation[], group: 'guard' | 'trigger' | 'late') => {
      if (groups[group].length >= MAX_FALSE_CANDIDATES) return;
      evaluations += 1;
      const probe = cloneRuntime(node.runtime);
      try {
        for (const op of tail) {
          const cycles = op.kind === 'repeat-step' ? op.cycles : 1;
          for (let i = 0; i < cycles; i += 1) {
            const before = snapshot(probe);
            const frame = apply(probe, op.kind === 'repeat-step' ? { kind: 'step', deltaMs: op.deltaMs } : op);
            if (frame !== null && judge(t, before, probe, frame) === 'yes') return;
          }
        }
      } catch {
        return;
      }
      if (probe.error === null) groups[group].push([...node.ops, ...tail]);
    };
    const stepsOf = (cycles: number): SMTestOperation[] =>
      (cycles <= 0 ? [] : [cycles === 1 ? step : { kind: 'repeat-step', cycles, deltaMs: tick }]);
    const nodesForFalse = chosen !== null ? [chosen.node] : prefixesFor(root.sourceKind === 'state' ? root.sourceStateId : undefined).slice(0, 4);
    for (const node of nodesForFalse) {
      const goodAssignment = chosen?.assignment ?? all[0] ?? [];
      const off = chosen?.off ?? (shape === 'change' ? offAssignments(root, node, all)[0] ?? null : null);
      const stepsOfTrue = chosen === null ? 1 : (() => {
        const last = chosen.attempt.ops[chosen.attempt.ops.length - 1];
        return last.kind === 'repeat-step' ? last.cycles : 1;
      })();
      // (a) trigger delivered, own guard false: the guard decides.
      if (variableIds.length > 0) {
        for (const assignment of all) {
          if (chosen !== null && assignment === chosen.assignment) continue;
          if (shape === 'event') consider(node, [...setOps(assignment), { kind: 'dispatch-event', eventEnum: root.eventEnum! }], 'guard');
          else if (shape === 'time') consider(node, [...setOps(assignment), ...stepsOf(stepsOfTrue)], 'guard');
          else if (shape === 'change' && off !== null) consider(node, [...setOps(off), step, ...setOps(assignment), step], 'guard');
          else if (shape === 'plain') consider(node, [...setOps(assignment), step], 'guard');
          if (groups.guard.length >= MAX_FALSE_CANDIDATES / 2) break;
        }
      }
      // (b) guard true, trigger absent (event not dispatched / one tick short / no edge).
      if (shape === 'event') consider(node, [...setOps(goodAssignment), step], 'trigger');
      else if (shape === 'time') consider(node, [...setOps(goodAssignment), ...stepsOf(Math.max(0, stepsOfTrue - 1))], 'trigger');
      else if (shape === 'change' && off !== null) consider(node, [...setOps(off), step], 'trigger');
      // (c) the guard values are applied but the machine is not evaluated yet: the source must still be active.
      if (variableIds.length > 0) {
        for (const assignment of all.slice(0, 4)) consider(node, setOps(assignment), 'late');
      }
    }
    const conditionDrives: SMTestOperation[][] = [];
    if (chosen !== null) {
      const last = chosen.attempt.ops[chosen.attempt.ops.length - 1];
      for (const assignment of independencePairs(ir, t, all)) {
        const sets = setOps(assignment);
        if (shape === 'change') {
          if (chosen.off === null) break;
          conditionDrives.push([...chosen.node.ops, ...setOps(chosen.off), step, ...sets, step]);
        } else {
          conditionDrives.push([...chosen.node.ops, ...sets, last]);
        }
      }
    }
    const boundaryDrives: SMTestOperation[][] = [];
    if (chosen !== null) {
      const { ops, triggerLength } = chosen.attempt;
      boundaryDrives.push(...boundariesOf(t, [ops, ...conditionDrives], triggerLength));
      const last = ops[ops.length - 1];
      // One tick short of `after`: the threshold must not be reached early.
      if (shape === 'time' && last.kind === 'repeat-step') {
        boundaryDrives.push([...ops.slice(0, -1), { ...last, cycles: last.cycles - 1 }]);
      }
    }
    return {
      boundaryDrives,
      conditionDrives,
      trueOps: chosen === null ? null : chosen.attempt.ops,
      trueTriggerLength: chosen === null ? 0 : chosen.attempt.triggerLength,
      // A guarded time / change trigger is blocked by the missing trigger with the guard held; the others by the guard.
      falseCandidates: shape === 'time' || shape === 'change'
        ? [...groups.trigger, ...groups.guard, ...groups.late]
        : [...groups.guard, ...groups.trigger, ...groups.late],
    };
  };

  /** Operation sequences whose LAST frame runs the action label (`entry:NAME`, `exit:NAME`, `during:NAME`). */
  const sequencesRunning = (label: string): SMTestOperation[][] => {
    explore();
    return labelEdges.get(label) ?? [];
  };

  return { driveTransition, sequencesRunning };
};

export type DrivePlanner = ReturnType<typeof createDrivePlanner>;
