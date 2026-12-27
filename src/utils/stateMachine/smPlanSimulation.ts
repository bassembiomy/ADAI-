import { variableValue } from './smOperatorWalk';
import { writeData } from './smArrays';
import {
  configureRuntime,
  createRuntime,
  dispatchRuntime,
  forceStateTimer,
  initializeRuntime,
  runStateAction,
  stepRuntime,
  type SemanticRuntime,
} from './smInterpreter';
import type { SemanticModel } from './smSemanticModel';
import type { SMTestOperation } from './smTestManifest';
import { usesChartTime } from './xbCGenerator';
import { cloneXBRuntime } from './xbInterpreter';

/**
 * The simulation behind the plan of the generated unit tests. One tick of a chart with X-Bridges diagrams costs as much
 * as hundreds of ticks of a plain chart, so
 *  - a sequence that starts like an earlier one continues from its stored state instead of from SM_Init, and
 *  - the work of a plan is limited. It is counted in evaluated blocks (an operation of the chart counts as an eighth of
 *    a block), never in seconds: the same model gives the same files on every computer. A chart without X-Bridges diagrams counts nothing and is never limited.
 */

/** Evaluated blocks one plan may cost; about half a minute on a slow computer. */
export const PLAN_WORK_LIMIT = 5_000_000;

export interface PlanMeter {
  spent: number;
  readonly limit: number;
  /** Something was left out because of the limit. */
  limited: boolean;
}

const meters = new WeakMap<SemanticModel, PlanMeter>();
const diagramSizes = new WeakMap<SemanticModel, ReadonlyArray<readonly [number, number]>>();

export const planMeterOf = (ir: SemanticModel): PlanMeter => {
  let meter = meters.get(ir);
  if (meter === undefined) {
    meter = { spent: 0, limit: PLAN_WORK_LIMIT, limited: false };
    meters.set(ir, meter);
  }
  return meter;
};

/** A changed copy of the model belongs to the same plan. */
export const shareMeter = (ir: SemanticModel, copy: SemanticModel): void => {
  meters.set(copy, planMeterOf(ir));
};

/** A new plan of the model starts: nothing is spent, no sequence is stored. */
export const startPlan = (ir: SemanticModel, limit = PLAN_WORK_LIMIT): PlanMeter => {
  const meter: PlanMeter = { spent: 0, limit, limited: false };
  meters.set(ir, meter);
  stored.delete(ir);
  return meter;
};

/** [activity index, evaluated blocks per tick] of every state with a diagram. */
const diagramSizesOf = (ir: SemanticModel): ReadonlyArray<readonly [number, number]> => {
  let sizes = diagramSizes.get(ir);
  if (sizes === undefined) {
    sizes = Object.values(ir.states).flatMap((state) => (state.xBridges === null || state.xBridges === undefined ? []
      : [[state.activityIndex, state.xBridges.executionOrder.length * Math.max(1, state.xBridges.solver.substepsPerTick)] as const]));
    diagramSizes.set(ir, sizes);
  }
  return sizes;
};

export const hasDiagrams = (ir: SemanticModel): boolean => diagramSizesOf(ir).length > 0;

const countWork = (rt: SemanticRuntime): void => {
  const meter = planMeterOf(rt.ir);
  for (const [index, blocks] of diagramSizesOf(rt.ir)) if (rt.stateActive[index]) meter.spent += blocks;
};

/** One tick of the plan, with its work counted. */
export const planStep = (rt: SemanticRuntime, deltaMs: number): readonly string[] => {
  countWork(rt);
  return stepRuntime(rt, deltaMs).actions;
};

/** One event wake-up of the plan, with its work counted. */
export const planDispatch = (rt: SemanticRuntime, eventEnum: string): readonly string[] => {
  countWork(rt);
  return dispatchRuntime(rt, eventEnum).actions;
};

export const planRuntime = (ir: SemanticModel): SemanticRuntime => {
  const rt = createRuntime(ir);
  rt.actionsOnly = true;
  if (hasDiagrams(ir)) rt.work = planMeterOf(ir);
  return rt;
};

export const cloneRuntime = (rt: SemanticRuntime): SemanticRuntime => ({
  ...rt,
  data: { ...rt.data },
  activeSlots: [...rt.activeSlots],
  stateActive: [...rt.stateActive],
  stateTimersMs: [...rt.stateTimersMs],
  historySlots: [...rt.historySlots],
  deepHistory: structuredClone(rt.deepHistory),
  xBridgesByStateId: Object.fromEntries(Object.entries(rt.xBridgesByStateId).map(([id, blocks]) => [id, cloneXBRuntime(blocks)])),
  error: rt.error === null ? null : { ...rt.error },
  changePrev: [...rt.changePrev],
  changeEdge: [...rt.changeEdge],
  everyPhases: [...rt.everyPhases],
  watchedPrevious: { ...rt.watchedPrevious },
  watchedCurrent: { ...rt.watchedCurrent },
});

const textOf = (value: unknown): string => (Object.is(value, -0) ? '-0' : String(value));

/** Everything the next ticks depend on; two runtimes with the same text behave the same from here on. */
export const stateText = (rt: SemanticRuntime): string => {
  const parts: string[] = [];
  const record = (values: Readonly<Record<string, unknown>>): void => {
    for (const key of Object.keys(values)) {
      const value = values[key];
      parts.push(Array.isArray(value) ? value.map(textOf).join(',') : textOf(value));
    }
    parts.push('/');
  };
  record(rt.data);
  parts.push(rt.activeSlots.join(), rt.stateActive.join(), rt.stateTimersMs.join(), rt.historySlots.join(), JSON.stringify(rt.deepHistory),
    rt.changePrev.join(), rt.changeEdge.join(), rt.everyPhases.join(), rt.error?.code ?? '');
  if (usesChartTime(rt.ir)) parts.push(textOf(rt.chartTimeMs));
  record(rt.watchedPrevious);
  record(rt.watchedCurrent);
  for (const id of Object.keys(rt.xBridgesByStateId)) {
    const blocks = rt.xBridgesByStateId[id];
    record(blocks.signals);
    record(blocks.storedIntegers);
    record(blocks.stateSlots);
    record(blocks.scheduleCounters);
    parts.push(textOf(blocks.simTime));
  }
  return parts.join(';');
};

// ---- stored sequences ---------------------------------------------------------------------------------------------
const STORED_SEQUENCES = 500;
/** A run of at least so many ticks is worth storing. */
const LONG_RUN = 20;
const stored = new WeakMap<SemanticModel, Map<string, SemanticRuntime>>();

const operationKey = (op: SMTestOperation): string => `${JSON.stringify(op)};`;
export const sequenceKey = (operations: readonly SMTestOperation[]): string => operations.map(operationKey).join('');

/** Keeps the state after a sequence, so that a longer one can start there. */
export const storeSequence = (ir: SemanticModel, key: string, rt: SemanticRuntime): void => {
  if (rt.error !== null || !hasDiagrams(ir)) return;
  let sequences = stored.get(ir);
  if (sequences === undefined) {
    sequences = new Map();
    stored.set(ir, sequences);
  }
  if (sequences.has(key)) return;
  if (sequences.size >= STORED_SEQUENCES) sequences.delete(sequences.keys().next().value!);
  sequences.set(key, cloneRuntime(rt));
};

export interface Replayed {
  readonly runtime: SemanticRuntime;
  /** Runtime values before the last operation. */
  readonly previousActive: readonly boolean[];
  readonly previousData: Record<string, number | boolean>;
  readonly actions: readonly string[] | null;
}

/** The operations of a test case on the reference interpreter; null for one it does not model, or when it throws. */
export const replaySequence = (ir: SemanticModel, operations: readonly SMTestOperation[]): Replayed | null => {
  const last = operations.length - 1;
  const known = stored.get(ir);
  const keys: string[] = [];
  if (hasDiagrams(ir)) operations.forEach((op, index) => keys.push((keys[index - 1] ?? '') + operationKey(op)));
  let from = 0;
  let runtime: SemanticRuntime | undefined;
  for (let index = last - 1; index >= 0 && known !== undefined; index -= 1) {
    const hit = known.get(keys[index]);
    if (hit === undefined) continue;
    runtime = cloneRuntime(hit);
    from = index + 1;
    break;
  }
  let rt = runtime ?? planRuntime(ir);
  let previousActive: readonly boolean[] = [];
  let previousData: Record<string, number | boolean> = {};
  let actions: readonly string[] | null = null;
  try {
    for (let index = from; index < operations.length; index += 1) {
      const op = operations[index];
      if (index === last) {
        previousActive = [...rt.stateActive];
        previousData = { ...rt.data };
      }
      actions = null;
      if (op.kind === 'init') initializeRuntime(rt);
      else if (op.kind === 'step') actions = planStep(rt, op.deltaMs ?? ir.tickMs);
      else if (op.kind === 'repeat-step') {
        const before = keys[index - 1] ?? '';
        const long = keys.length > 0 && op.cycles >= LONG_RUN;
        const shorter = { ...op, cycles: op.cycles - 1 };
        const hit = long ? known?.get(before + operationKey(shorter)) : undefined;
        if (hit !== undefined) {
          rt = cloneRuntime(hit);
          actions = planStep(rt, op.deltaMs ?? ir.tickMs);
        } else {
          if (long) storeSequence(ir, before, rt);
          for (let cycle = 0; cycle < op.cycles; cycle += 1) {
            if (long && cycle === op.cycles - 1) storeSequence(ir, before + operationKey(shorter), rt);
            actions = planStep(rt, op.deltaMs ?? ir.tickMs);
          }
        }
        if (long) storeSequence(ir, keys[index], rt);
      } else if (op.kind === 'set-variable') writeData(rt.data, op.variableId, variableValue(op.value));
      else if (op.kind === 'set-flow-limit') rt.flowLimit = op.limit;
      else if (op.kind === 'set-timer') {
        const state = ir.states[op.stateId];
        if (state === undefined) return null;
        forceStateTimer(rt, state.id, op.valueMs);
      } else if (op.kind === 'configure') configureRuntime(rt, op.stateIds);
      else if (op.kind === 'call-action') actions = runStateAction(rt, op.stateId, op.suffix);
      else if (op.kind === 'dispatch-event') actions = planDispatch(rt, op.eventEnum);
      else if (op.kind === 'set-history') rt.historySlots[op.slot] = op.stateId;
      else if (op.kind === 'set-deep-history') {
        const remembered = new Set(rt.deepHistory[op.layerId] ?? []);
        if (op.active) remembered.add(op.stateId);
        else remembered.delete(op.stateId);
        rt.deepHistory[op.layerId] = [...remembered];
      } else return null;
    }
  } catch {
    return null;
  }
  return { runtime: rt, previousActive, previousData, actions };
};

// ---- waiting --------------------------------------------------------------------------------------------------------
/** What one tick shows of the configuration; equal ticks share one object. */
export interface WaitFrame {
  readonly active: ReadonlySet<string>;
  /** Activity indices of the states whose timer reads zero after the tick. */
  readonly restarted: ReadonlySet<number>;
  readonly actions: readonly string[];
}

const CHECKPOINT_TICKS = 100;
const STORED_WAITS = 60;

/**
 * The ticks that follow a state, simulated once and as far as they are asked for: whichever transition a test waits
 * for, the machine does the same meanwhile.
 */
export class PlanWait {
  /** False when the last simulated tick raised a fault; its frame is not kept. */
  alive: boolean;
  private readonly frames: WaitFrame[] = [];
  private readonly checkpoints: SemanticRuntime[] = [];

  constructor(private readonly head: SemanticRuntime, private readonly tickMs: number, private readonly frameOf: (rt: SemanticRuntime, actions: readonly string[]) => WaitFrame) {
    this.alive = head.error === null;
    this.checkpoints.push(cloneRuntime(head));
  }

  /** The frame of tick `k` (1, 2, ...) after the start; undefined when a fault stops the chart up to there. */
  frame(k: number): WaitFrame | undefined {
    while (this.alive && this.frames.length < k) {
      let actions: readonly string[] = [];
      try {
        actions = planStep(this.head, this.tickMs);
      } catch {
        this.alive = false;
      }
      if (this.head.error !== null) this.alive = false;
      if (!this.alive) break;
      this.frames.push(this.frameOf(this.head, actions));
      if (this.frames.length % CHECKPOINT_TICKS === 0) this.checkpoints.push(cloneRuntime(this.head));
    }
    return this.frames[k - 1];
  }

  /** The state after tick `k` (0: the start), of a wait simulated that far. */
  runtime(k: number): SemanticRuntime {
    if (k === this.frames.length && this.alive) return cloneRuntime(this.head);
    const at = Math.min(Math.floor(k / CHECKPOINT_TICKS), this.checkpoints.length - 1);
    const rt = cloneRuntime(this.checkpoints[at]);
    for (let tick = at * CHECKPOINT_TICKS; tick < k; tick += 1) planStep(rt, this.tickMs);
    return rt;
  }
}

/** The waits of a plan, found by the state they start in. */
export const createWaitStore = (tickMs: number, frameOf: (rt: SemanticRuntime, actions: readonly string[]) => WaitFrame) => {
  const waits = new Map<string, PlanWait>();
  return (rt: SemanticRuntime): PlanWait => {
    const key = stateText(rt);
    let wait = waits.get(key);
    if (wait === undefined) wait = new PlanWait(rt, tickMs, frameOf);
    else waits.delete(key);
    if (waits.size >= STORED_WAITS) waits.delete(waits.keys().next().value!);
    waits.set(key, wait);
    return wait;
  };
};
