/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-13-sm-event-triggers.md
 *
 * UML 2.5.1 §14.2.3.8 Transition::trigger made executable in the generated C code, with MATLAB Stateflow
 * event semantics:
 *  - signal triggers -> input events SM_EVT_SIG_<NAME>, call triggers -> function-call events SM_EVT_CALL_<NAME>,
 *    raised with SM_Dispatch(instance, event); SM_Step(instance, delta_ms) stays the implicit tick wake-up;
 *  - on a wake-up for event E only transitions triggered by E, or without a signal/call trigger, are eligible;
 *    the guard must still hold; a plain tick never fires a signal/call-triggered transition;
 *  - Stateflow order: outer before during before inner, parent before child, transitions of one state by
 *    `order`, parallel regions in their execution order (the event is broadcast to every active region);
 *  - change trigger when(expr): fires on the wake-up at which expr has become true (rising edge);
 *  - time trigger after(n ms|s|sec|tick) / at(...): the existing state timer, advanced by SM_Step only;
 *  - charts without any trigger generate byte-identical output (golden captured before the change).
 *
 * Behaviour tests compile the generated code with the host gcc (-Wall -Wextra -Werror) under C99 and C11 and
 * run it. C90 is not exercised: the generated core already fails `-std=c90` before this change (UINT32_MAX in
 * SM_Step) — reported in the plan, not part of this work.
 */
import { execFileSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import type { JunctionData, StateData, TransitionData, TransitionTrigger, VariableDef } from '../../types/sm_types';
import { createGeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import { generateAutosarSwc } from './autosar/autosarSwcGenerator';
import { computeTriggerlessGolden } from './smEventTriggersAcceptanceCorpus';
import { historyFixture } from './smFixtures';
import { runSmFrontEnd } from './smFrontEnd';
import { generateCArtifacts } from './smCGenerator';
import {
  CURRENT_SM_SCHEMA_VERSION,
  defaultSMVerificationConfig,
  type StateMachineLayerV4,
  type StateMachineModelV5,
} from './smModel';
import { createDefaultAdapters, runVerificationPipeline } from './smPipelineOrchestrator';
import { buildSMTestManifest } from './smTestPlanBuilder';

// ---------------------------------------------------------------------------------------------------------------
// Chart construction (only what the ADIA state machine editor can create)
// ---------------------------------------------------------------------------------------------------------------

type GeneratedFile = { name: string; content: string };
type GenerateResult = { files: GeneratedFile[]; errors: Array<{ id: string; type: string; message: string }>; warnings: string[] };
/** `signalNames` (SysML Signal id -> name, from the repository) is the new option of the Generate C/H facade. */
type GenerateWithSignals = (
  chart: unknown,
  options?: { includeTestShims?: boolean; includeHostHarness?: boolean; signalNames?: ReadonlyMap<string, string> },
) => GenerateResult;
const generate = generateMISRACCode as unknown as GenerateWithSignals;
type FrontEndWithSignals = (chart: unknown, options?: { signalNames?: ReadonlyMap<string, string> }) => ReturnType<typeof runSmFrontEnd>;
const frontEnd = runSmFrontEnd as unknown as FrontEndWithSignals;

const st = (id: string, overrides: Partial<StateData> = {}): StateData => ({
  id,
  name: id,
  x: 0,
  y: 0,
  width: 100,
  height: 60,
  entry: '',
  during: '',
  exit: '',
  isActive: false,
  color: '#000000',
  parentId: null,
  children: [],
  priority: 1,
  isParallel: false,
  regionId: null,
  autostart: false,
  ...overrides,
});

const tr = (
  id: string,
  sourceId: string,
  targetId: string,
  overrides: Partial<TransitionData> = {},
): TransitionData => ({
  id,
  sourceId,
  targetId,
  condition: '',
  action: '',
  afterTicks: null,
  type: 'condition',
  hasControlPoint: false,
  order: 1,
  ...overrides,
});

const signal = (signalId: string): TransitionTrigger => ({ kind: 'signal', signalId });
const call = (operationId: string): TransitionTrigger => ({ kind: 'call', operationId });
const change = (expression: string): TransitionTrigger => ({ kind: 'change', expression });
const time = (expression: string): TransitionTrigger => ({ kind: 'time', expression });

const boolVar = (id: string, initialValue = 'false'): VariableDef => ({
  id, name: id, type: 'bool', initialValue, currentValue: initialValue === 'true', visibleInScope: true,
});
const realVar = (id: string, initialValue = '0'): VariableDef => ({
  id, name: id, type: 'double', initialValue, currentValue: Number(initialValue), visibleInScope: true,
});
const floatVar = (id: string, initialValue = '0'): VariableDef => ({
  id, name: id, type: 'float', initialValue, currentValue: Number(initialValue), visibleInScope: true,
});

const defaultVariables = (): VariableDef[] => [boolVar('go'), realVar('total'), realVar('count'), realVar('x')];

/**
 * One layer per parent (root for top-level states); `andParents` makes a parent's layer an AND (parallel)
 * decomposition. A transition belongs to the layer of its source; a junction to the layer of its parent.
 */
const chart = (spec: {
  states: StateData[];
  transitions: TransitionData[];
  junctions?: JunctionData[];
  variables?: VariableDef[];
  andParents?: string[];
  tickMs?: number;
}): StateMachineModelV5 => {
  const junctions = spec.junctions ?? [];
  const layerIdOf = (parentId: string | null): string => (parentId === null ? 'root' : `L_${parentId}`);
  const layers = new Map<string, StateMachineLayerV4>();
  const ensure = (parentId: string | null): StateMachineLayerV4 => {
    const id = layerIdOf(parentId);
    if (!layers.has(id)) {
      layers.set(id, {
        id,
        name: id,
        parentStateId: parentId,
        decomposition: parentId !== null && (spec.andParents ?? []).includes(parentId) ? 'AND' : 'OR',
        stateIds: [],
        transitionIds: [],
        junctionIds: [],
      });
    }
    return layers.get(id)!;
  };
  ensure(null);
  for (const state of spec.states) ensure(state.parentId).stateIds.push(state.id);
  for (const junction of junctions) ensure(junction.parentId).junctionIds.push(junction.id);
  for (const transition of spec.transitions) {
    const source = spec.states.find((state) => state.id === transition.sourceId);
    const junction = junctions.find((item) => item.id === transition.sourceId);
    ensure(source !== undefined ? source.parentId : junction!.parentId).transitionIds.push(transition.id);
  }
  for (const state of spec.states) {
    state.children = spec.states.filter((child) => child.parentId === state.id).map((child) => child.id);
  }
  return {
    schemaVersion: CURRENT_SM_SCHEMA_VERSION,
    tickMs: spec.tickMs ?? 10,
    states: spec.states,
    junctions,
    transitions: spec.transitions,
    variables: spec.variables ?? defaultVariables(),
    layers: [...layers.values()],
    safetyMode: false,
    verification: defaultSMVerificationConfig(),
  };
};

const junction = (id: string, parentId: string | null, type?: JunctionData['type']): JunctionData => ({
  id, x: 0, y: 0, name: id, color: '#000000', parentId, ...(type !== undefined ? { type } : {}),
});

// ---------------------------------------------------------------------------------------------------------------
// Host compilation harness
// ---------------------------------------------------------------------------------------------------------------

const gccAvailable = (() => {
  try {
    execFileSync('gcc', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();

const STANDARDS = ['c99', 'c11'] as const;

const workspaces: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  while (workspaces.length > 0) workspaces.pop()!.cleanup();
});

const fileContent = (result: GenerateResult, name: string): string => {
  const file = result.files.find((item) => item.name === name);
  if (file === undefined) throw new Error(`generated file ${name} missing (have: ${result.files.map((f) => f.name).join(', ')})`);
  return file.content;
};

const expectGenerated = (result: GenerateResult): GenerateResult => {
  expect(result.errors.map((error) => `${error.id}: ${error.message}`)).toEqual([]);
  expect(result.files.length).toBeGreaterThan(0);
  return result;
};

/**
 * Writes the flat production files, compiles them with `body` (statements of main(), `inst` declared, CHECK
 * available) under every standard, runs the program and expects "RESULT: PASS".
 */
const compileAndRun = (result: GenerateResult, label: string, body: string): void => {
  const flat = result.files.filter((file) => !file.name.includes('/') && /\.(c|h)$/.test(file.name));
  const sources = flat
    .filter((file) => file.name.endsWith('.c'))
    .filter((file) => file.name !== 'sm_host_test.c' && file.name !== 'mcal_dio_test_stubs.c')
    .map((file) => file.name);
  const harness = `#include <stdio.h>
#include "sm_core.h"

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { printf("FAIL line %d: %s\\n", __LINE__, #cond); failures++; } } while (0)
#define ACTIVE(node) SM_IsStateActive(&inst, (node))

int main(void)
{
    ADIA_Instance_t inst;
${body}
    if (failures > 0) { printf("RESULT: FAIL (%d)\\n", failures); return 1; }
    printf("RESULT: PASS\\n");
    return 0;
}
`;
  for (const standard of STANDARDS) {
    const workspace = createGeneratedCodeTestWorkspace(`evt-${label}-${standard}`);
    workspaces.push(workspace);
    for (const file of flat) writeFileSync(join(workspace.directory, file.name), file.content);
    writeFileSync(join(workspace.directory, 'harness.c'), harness);
    const exe = join(workspace.directory, 'harness.out');
    try {
      execFileSync('gcc', [`-std=${standard}`, '-Wall', '-Wextra', '-Werror', '-I.', ...sources, 'harness.c', '-o', exe, '-lm'], {
        cwd: workspace.directory,
        stdio: 'pipe',
      });
    } catch (error) {
      const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? String(error);
      throw new Error(`[${label} ${standard}] compilation failed:\n${stderr.slice(0, 4000)}`);
    }
    let output: string;
    try {
      output = execFileSync(exe, [], { cwd: workspace.directory, stdio: 'pipe' }).toString();
    } catch (error) {
      output = (error as { stdout?: Buffer }).stdout?.toString() ?? String(error);
    }
    expect(output, `[${label} ${standard}]\n${output}`).toContain('RESULT: PASS');
  }
};

const TICK = 'SM_Step(&inst, SM_TICK_MS)';

// ---------------------------------------------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------------------------------------------

/** A -[Go]-> B -[Back]-> A, A -[call start]-> C; A.during counts wake-ups; actions count firings. */
const signalChart = () => chart({
  states: [
    st('A', { autostart: true, during: 'count = count + 1;' }),
    st('B', { priority: 2 }),
    st('C', { priority: 3 }),
  ],
  transitions: [
    tr('t_go', 'A', 'B', { trigger: signal('sig-go'), action: 'total = total + 1;' }),
    tr('t_back', 'B', 'A', { trigger: signal('sig-back') }),
    tr('t_start', 'A', 'C', { trigger: call('start'), order: 2 }),
  ],
});
const SIGNALS = new Map([['sig-go', 'Go'], ['sig-back', 'Back']]);

// ---------------------------------------------------------------------------------------------------------------
// 1. Byte-identical output for trigger-less charts
// ---------------------------------------------------------------------------------------------------------------

describe('event triggers — trigger-less charts are unchanged', () => {
  it('generates byte-identical files (sha256) for every trigger-less corpus chart and generator variant', () => {
    const golden = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'smEventTriggers.triggerless-golden.json'), 'utf8')) as {
      entries: Record<string, Record<string, string>>;
    };
    const current = computeTriggerlessGolden();
    expect(Object.keys(current).sort()).toEqual(Object.keys(golden.entries).sort());
    const mismatches: string[] = [];
    for (const [key, files] of Object.entries(golden.entries)) {
      const now = current[key];
      for (const name of new Set([...Object.keys(files), ...Object.keys(now)])) {
        if (files[name] !== now[name]) mismatches.push(`${key} :: ${name}`);
      }
    }
    expect(mismatches).toEqual([]);
  }, 300_000);

  it('emits no event API (no SM_Event_t, no SM_Dispatch) for a chart without triggers', () => {
    const plain = signalChart();
    for (const transition of plain.transitions) delete transition.trigger;
    const result = expectGenerated(generate(plain));
    for (const file of result.files.filter((item) => /\.(c|h)$/.test(item.name))) {
      expect(file.content, file.name).not.toContain('SM_Event_t');
      expect(file.content, file.name).not.toContain('SM_Dispatch');
    }
  });

  it('emits no event API for a chart whose only triggers are change / time triggers', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [
        tr('t_change', 'A', 'B', { trigger: change('when(x > 10)') }),
        tr('t_time', 'B', 'A', { trigger: time('after(30 ms)') }),
      ],
    });
    const result = expectGenerated(generate(model));
    expect(fileContent(result, 'sm_config.h')).not.toContain('SM_Event_t');
    expect(fileContent(result, 'sm_core.h')).not.toContain('SM_Dispatch');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 2. Event API
// ---------------------------------------------------------------------------------------------------------------

describe('event triggers — generated event API', () => {
  it('declares the event enum and the dispatch function', () => {
    const result = expectGenerated(generate(signalChart(), { signalNames: SIGNALS }));
    const config = fileContent(result, 'sm_config.h');
    expect(config).toMatch(/typedef enum \{[^}]*SM_EVT_NONE = 0[^}]*\} SM_Event_t;/s);
    expect(config).toContain('SM_EVT_SIG_GO');
    expect(config).toContain('SM_EVT_SIG_BACK');
    expect(config).toContain('SM_EVT_CALL_START');
    expect(config).toMatch(/#define SM_NUM_EVENTS 4U/);
    expect(fileContent(result, 'sm_core.h')).toContain('SM_Error_t SM_Dispatch(ADIA_Instance_t *instance, SM_Event_t event);');
    expect(result.warnings.join('\n')).not.toContain('TRIGGER_NOT_EXECUTED');
  });

  it.skipIf(!gccAvailable)('SM_Dispatch validates its arguments and respects a latched fault', () => {
    const result = expectGenerated(generate(signalChart(), { signalNames: SIGNALS }));
    compileAndRun(result, 'dispatch-contract', `
    CHECK(SM_Dispatch(NULL, SM_EVT_SIG_GO) == SM_ERR_NULL_INSTANCE);
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    CHECK(SM_Dispatch(&inst, SM_EVT_NONE) == SM_ERR_INVALID_ARGUMENT);
    CHECK(SM_Dispatch(&inst, (SM_Event_t)SM_NUM_EVENTS) == SM_ERR_INVALID_ARGUMENT);
    CHECK(!inst.fault_latched);
    CHECK(ACTIVE(SM_ST_A));
    CHECK(SM_Step(&inst, 0U) == SM_ERR_TIMING);
    CHECK(inst.fault_latched);
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) != SM_ERR_NONE);
    CHECK(!ACTIVE(SM_ST_B));
    CHECK(SM_Reset(&inst) == SM_ERR_NONE);
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
`);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------------------
// 3. Signal / call events
// ---------------------------------------------------------------------------------------------------------------

describe('event triggers — signal and call events', () => {
  it.skipIf(!gccAvailable)('fires a signal-triggered transition only on its event; during runs on every wake-up; timers only on ticks', () => {
    const result = expectGenerated(generate(signalChart(), { signalNames: SIGNALS }));
    compileAndRun(result, 'signal', `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    CHECK(inst.data.count == 2.0);
    CHECK(inst.state_timers[SM_ST_A_IDX] == 2U * SM_TICK_MS);
    /* an event no transition of A reacts to: no transition, A.during runs, no time passes */
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_BACK) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    CHECK(inst.data.count == 3.0);
    CHECK(inst.state_timers[SM_ST_A_IDX] == 2U * SM_TICK_MS);
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
    CHECK(!ACTIVE(SM_ST_A));
    CHECK(inst.data.total == 1.0);
    CHECK(inst.data.count == 3.0);
    /* B ignores Go and ticks */
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) == SM_ERR_NONE);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
    CHECK(inst.data.total == 1.0);
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_BACK) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    CHECK(inst.state_timers[SM_ST_A_IDX] == 0U);
    /* function-call event */
    CHECK(SM_Dispatch(&inst, SM_EVT_CALL_START) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_C));
`);
  }, 60_000);

  it.skipIf(!gccAvailable)('a plain tick never fires a signal- or call-triggered transition, even with a true guard', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
      transitions: [
        tr('t_go', 'A', 'B', { trigger: signal('Go'), condition: 'go' }),
        tr('t_call', 'A', 'C', { trigger: call('start'), order: 2 }),
      ],
      variables: [...defaultVariables().filter((v) => v.id !== 'go'), boolVar('go', 'true')],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'tick-no-signal', `
    int i;
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    for (i = 0; i < 5; ++i) {
        CHECK(${TICK} == SM_ERR_NONE);
    }
    CHECK(ACTIVE(SM_ST_A));
    CHECK(!ACTIVE(SM_ST_B));
    CHECK(!ACTIVE(SM_ST_C));
`);
  }, 60_000);

  it.skipIf(!gccAvailable)('trigger and guard combine: the event fires the transition only while the guard holds', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t_go', 'A', 'B', { trigger: signal('Go'), condition: 'go' })],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'guard-and-trigger', `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    inst.data.go = true;
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
`);
  }, 60_000);

  it.skipIf(!gccAvailable)('a transition without trigger is eligible on event wake-ups as well as on ticks', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
      transitions: [
        tr('t_plain', 'A', 'B', { condition: 'go' }),
        tr('t_sig', 'B', 'C', { trigger: signal('Next') }),
      ],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'untriggered-on-event', `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    inst.data.go = true;
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_NEXT) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
    /* one transition per wake-up: B's Next transition is not taken in the same wake-up */
    CHECK(!ACTIVE(SM_ST_C));
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_NEXT) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_C));
`);
  }, 60_000);

  it.skipIf(!gccAvailable)('transitions of one state on the same event are tested by order', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
      transitions: [
        tr('t_late', 'A', 'B', { trigger: signal('Go'), order: 2 }),
        tr('t_early', 'A', 'C', { trigger: signal('Go'), order: 1 }),
      ],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'order', `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_C));
    CHECK(!ACTIVE(SM_ST_B));
`);
  }, 60_000);

  it.skipIf(!gccAvailable)('the trigger of the first segment gates a whole junction route', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
      junctions: [junction('J', null)],
      transitions: [
        tr('t_in', 'A', 'J', { trigger: signal('Go') }),
        tr('t_b', 'J', 'B', { condition: 'go', order: 1 }),
        tr('t_c', 'J', 'C', { order: 2 }),
      ],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'junction', `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    inst.data.go = true;
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
    CHECK(SM_Reset(&inst) == SM_ERR_NONE);
    inst.data.go = false;
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_C));
`);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------------------
// 4. Change and time events
// ---------------------------------------------------------------------------------------------------------------

describe('event triggers — change and time events', () => {
  it.skipIf(!gccAvailable)('when(expr) fires on the rising edge only', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [
        tr('t_change', 'A', 'B', { trigger: change('when(x > 10)') }),
        tr('t_back', 'B', 'A', { condition: 'go' }),
      ],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'change-edge', `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    inst.data.x = 11.0;
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
    inst.data.go = true;
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    inst.data.go = false;
    /* x is still > 10: no new edge */
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    inst.data.x = 0.0;
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    inst.data.x = 12.0;
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
`);
  }, 60_000);

  it.skipIf(!gccAvailable)('when(expr) already true at initialisation is not an edge', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t_change', 'A', 'B', { trigger: change('when(x > 10)') })],
      variables: [boolVar('go'), realVar('total'), realVar('count'), realVar('x', '20')],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'change-initial', `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    inst.data.x = 5.0;
    CHECK(${TICK} == SM_ERR_NONE);
    inst.data.x = 15.0;
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
`);
  }, 60_000);

  it.skipIf(!gccAvailable)('a change event is detected on event wake-ups too', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
      transitions: [
        tr('t_change', 'A', 'B', { trigger: change('when(x > 10)') }),
        tr('t_sig', 'B', 'C', { trigger: signal('Go') }),
      ],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'change-on-dispatch', `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    inst.data.x = 11.0;
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
    CHECK(!ACTIVE(SM_ST_C));
`);
  }, 60_000);

  for (const [expression, tickMs, ticks] of [
    ['after(30 ms)', 10, 3],
    ['after(3 tick)', 10, 3],
    ['after(1 sec)', 250, 4],
    ['after(2 s)', 500, 4],
  ] as const) {
    it.skipIf(!gccAvailable)(`time trigger ${expression} (tick ${tickMs} ms) fires on tick ${ticks}`, () => {
      const model = chart({
        tickMs,
        states: [st('A', { autostart: true }), st('B', { priority: 2 })],
        transitions: [tr('t_time', 'A', 'B', { trigger: time(expression) })],
      });
      const result = expectGenerated(generate(model));
      compileAndRun(result, `time-${tickMs}-${ticks}`, `
    int i;
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    for (i = 1; i < ${ticks}; ++i) {
        CHECK(${TICK} == SM_ERR_NONE);
        CHECK(ACTIVE(SM_ST_A));
    }
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
`);
    }, 60_000);
  }

  it.skipIf(!gccAvailable)('event wake-ups do not advance time: after() counts ticks only', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [
        tr('t_time', 'A', 'B', { trigger: time('after(30 ms)') }),
        tr('t_unused', 'B', 'A', { trigger: signal('Poke') }),
      ],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'time-vs-dispatch', `
    int i;
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    for (i = 0; i < 10; ++i) {
        CHECK(SM_Dispatch(&inst, SM_EVT_SIG_POKE) == SM_ERR_NONE);
    }
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
`);
  }, 60_000);

  it.skipIf(!gccAvailable)('at(n) fires only on the wake-up at which the state time equals n, and combines with the guard', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      transitions: [tr('t_at', 'A', 'B', { trigger: time('at(20 ms)'), condition: 'go' })],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'time-at', `
    int i;
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(${TICK} == SM_ERR_NONE);
    inst.data.go = true;
    for (i = 0; i < 5; ++i) {
        CHECK(${TICK} == SM_ERR_NONE);
    }
    CHECK(ACTIVE(SM_ST_A));
    CHECK(SM_Reset(&inst) == SM_ERR_NONE);
    inst.data.go = true;
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A));
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B));
`);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------------------
// 5. Hierarchy, parallel states, internal transitions, history
// ---------------------------------------------------------------------------------------------------------------

describe('event triggers — hierarchy, parallel, internal, history', () => {
  it.skipIf(!gccAvailable)('outer (parent) transitions are tested before inner (child) ones', () => {
    const model = chart({
      states: [
        st('P', { autostart: true, entry: 'count = count + 1;' }),
        st('Q', { priority: 2 }),
        st('C', { parentId: 'P', autostart: true }),
        st('D', { parentId: 'P', priority: 2 }),
      ],
      transitions: [
        tr('t_parent', 'P', 'Q', { trigger: signal('Go'), action: 'total = 1;' }),
        tr('t_child', 'C', 'D', { trigger: signal('Go'), action: 'total = 2;' }),
        tr('t_child_only', 'C', 'D', { trigger: signal('Inner'), action: 'total = 3;', order: 2 }),
      ],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'outer-before-inner', `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    CHECK(inst.data.count == 1.0);
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_INNER) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_P));
    CHECK(ACTIVE(SM_ST_D));
    CHECK(inst.data.total == 3.0);
    CHECK(inst.data.count == 1.0);
    CHECK(SM_Reset(&inst) == SM_ERR_NONE);
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_Q));
    CHECK(!ACTIVE(SM_ST_P));
    CHECK(!ACTIVE(SM_ST_C));
    CHECK(!ACTIVE(SM_ST_D));
    CHECK(inst.data.total == 1.0);
`);
  }, 60_000);

  it.skipIf(!gccAvailable)('an event-triggered transition across levels exits innermost-first and enters outermost-first', () => {
    const model = chart({
      states: [
        st('TOP1', { autostart: true, exit: 'total = total * 10 + 3;' }),
        st('TOP2', { priority: 2, entry: 'total = total * 10 + 4;' }),
        st('MID1', { parentId: 'TOP1', autostart: true, exit: 'total = total * 10 + 2;' }),
        st('LEAF1', { parentId: 'MID1', autostart: true, exit: 'total = total * 10 + 1;' }),
        st('MID2', { parentId: 'TOP2', autostart: true, entry: 'total = total * 10 + 5;' }),
        st('LEAF2A', { parentId: 'MID2', autostart: true, entry: 'total = total * 10 + 7;' }),
        st('LEAF2B', { parentId: 'MID2', priority: 2, entry: 'total = total * 10 + 6;' }),
      ],
      transitions: [tr('t_cross', 'LEAF1', 'LEAF2B', { trigger: signal('Go'), action: 'total = total * 10 + 9;' })],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'multi-level', `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_LEAF1));
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_LEAF1));
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) == SM_ERR_NONE);
    CHECK(inst.data.total == 1239456.0);
    CHECK(ACTIVE(SM_ST_TOP2));
    CHECK(ACTIVE(SM_ST_MID2));
    CHECK(ACTIVE(SM_ST_LEAF2B));
    CHECK(!ACTIVE(SM_ST_LEAF2A));
    CHECK(!ACTIVE(SM_ST_TOP1));
    CHECK(!ACTIVE(SM_ST_MID1));
    CHECK(!ACTIVE(SM_ST_LEAF1));
`);
  }, 60_000);

  it.skipIf(!gccAvailable)('an event is broadcast to every parallel region in execution order', () => {
    const model = chart({
      states: [
        st('P', { autostart: true }),
        st('R1', { parentId: 'P', priority: 1 }),
        st('R2', { parentId: 'P', priority: 2 }),
        st('A1', { parentId: 'R1', autostart: true }),
        st('B1', { parentId: 'R1', priority: 2 }),
        st('A2', { parentId: 'R2', autostart: true }),
        st('B2', { parentId: 'R2', priority: 2 }),
      ],
      andParents: ['P'],
      transitions: [
        tr('t_r2', 'A2', 'B2', { trigger: signal('Go'), action: 'total = total * 10 + 2;' }),
        tr('t_r1', 'A1', 'B1', { trigger: signal('Go'), action: 'total = total * 10 + 1;' }),
        tr('t_r1_only', 'B1', 'A1', { trigger: signal('Left') }),
      ],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'parallel', `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A1) && ACTIVE(SM_ST_A2));
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A1) && ACTIVE(SM_ST_A2));
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_GO) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_B1) && ACTIVE(SM_ST_B2));
    CHECK(inst.data.total == 12.0);
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_LEFT) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_A1) && ACTIVE(SM_ST_B2));
`);
  }, 60_000);

  it.skipIf(!gccAvailable)('an event-triggered internal transition runs its action without exit / entry and keeps the state time', () => {
    const model = chart({
      states: [st('S', { autostart: true, entry: 'count = count + 1;', exit: 'x = x + 1;' })],
      transitions: [
        tr('t_internal', 'S', 'S', { trigger: signal('Ping'), isInternal: true, type: 'internal', action: 'total = total + 1;' }),
        tr('t_external', 'S', 'S', { trigger: signal('Pong'), order: 2, action: 'total = total + 100;' }),
      ],
    });
    const result = expectGenerated(generate(model));
    compileAndRun(result, 'internal', `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    CHECK(inst.data.count == 1.0);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_PING) == SM_ERR_NONE);
    CHECK(inst.data.total == 1.0);
    CHECK(inst.data.count == 1.0);
    CHECK(inst.data.x == 0.0);
    CHECK(inst.state_timers[SM_ST_S_IDX] == 2U * SM_TICK_MS);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(inst.data.total == 1.0);
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_PONG) == SM_ERR_NONE);
    CHECK(inst.data.total == 101.0);
    CHECK(inst.data.count == 2.0);
    CHECK(inst.data.x == 1.0);
    CHECK(inst.state_timers[SM_ST_S_IDX] == 0U);
`);
  }, 60_000);

  /**
   * historyFixture: workspace{parent_a{nested_choice OR, parallel_regions AND{left, right}}, parent_b} and outside.
   * Leaving and restoring the workspace are made event-triggered (Leave / Back) instead of guard-triggered.
   */
  const historyHarness = (deep: boolean, viaEvents: boolean) => `
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    inst.data.select_a = true;
    CHECK(${TICK} == SM_ERR_NONE);
    inst.data.select_a = false;
    inst.data.advance_nested = true;
    CHECK(${TICK} == SM_ERR_NONE);
    inst.data.advance_nested = false;
    inst.data.advance_left = true;
    CHECK(${TICK} == SM_ERR_NONE);
    inst.data.advance_left = false;
    inst.data.advance_right = true;
    CHECK(${TICK} == SM_ERR_NONE);
    inst.data.advance_right = false;
    CHECK(ACTIVE(SM_ST_NESTED_PREVIOUS));
    CHECK(ACTIVE(SM_ST_PARALLEL_LEFT_PREVIOUS));
    CHECK(ACTIVE(SM_ST_PARALLEL_RIGHT_PREVIOUS));
${viaEvents ? `    inst.data.leave = true;
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_WORKSPACE));
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_LEAVE) == SM_ERR_NONE);
    inst.data.leave = false;` : `    inst.data.leave = true;
    CHECK(${TICK} == SM_ERR_NONE);
    inst.data.leave = false;`}
    CHECK(ACTIVE(SM_ST_OUTSIDE));
    CHECK(!ACTIVE(SM_ST_WORKSPACE));
${viaEvents ? `    inst.data.go = true;
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_OUTSIDE));
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_BACK) == SM_ERR_NONE);
    inst.data.go = false;` : `    inst.data.go = true;
    CHECK(${TICK} == SM_ERR_NONE);
    inst.data.go = false;`}
    CHECK(ACTIVE(SM_ST_WORKSPACE));
    CHECK(ACTIVE(SM_ST_PARENT_A));
    CHECK(!ACTIVE(SM_ST_PARENT_B));
    CHECK(ACTIVE(SM_ST_PARALLEL_LEFT));
    CHECK(ACTIVE(SM_ST_PARALLEL_RIGHT));
${deep ? `    CHECK(ACTIVE(SM_ST_NESTED_PREVIOUS));
    CHECK(ACTIVE(SM_ST_PARALLEL_LEFT_PREVIOUS));
    CHECK(ACTIVE(SM_ST_PARALLEL_RIGHT_PREVIOUS));` : `    CHECK(ACTIVE(SM_ST_NESTED_DEFAULT));
    CHECK(ACTIVE(SM_ST_PARALLEL_LEFT_DEFAULT));
    CHECK(ACTIVE(SM_ST_PARALLEL_RIGHT_DEFAULT));`}
`;

  for (const kind of ['shallow', 'deep'] as const) {
    it.skipIf(!gccAvailable)(`control (green before the change): guard-triggered ${kind} history restores as expected`, () => {
      const result = expectGenerated(generate(historyFixture(kind)));
      compileAndRun(result, `history-control-${kind}`, historyHarness(kind === 'deep', false));
    }, 60_000);

    it.skipIf(!gccAvailable)(`${kind} history is restored after an event-triggered exit and an event-triggered re-entry`, () => {
      const model = historyFixture(kind);
      const leave = model.transitions.find((t) => t.id === 'leave_workspace')!;
      leave.condition = '';
      leave.trigger = signal('Leave');
      const restore = model.transitions.find((t) => t.id === 'restore_workspace')!;
      restore.condition = '';
      restore.trigger = signal('Back');
      const result = expectGenerated(generate(model));
      compileAndRun(result, `history-${kind}`, historyHarness(kind === 'deep', true));
    }, 60_000);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// 6. X-Bridges states
// ---------------------------------------------------------------------------------------------------------------

/** IDLE -[Start]-> CTRL (X-Bridges discrete integrator y += u*dt, memory reset) -[Stop]-> IDLE. */
const xbChart = () => {
  const model = chart({
    states: [
      st('IDLE', { autostart: true }),
      st('CTRL', {
        priority: 2,
        isXBridges: true,
        xBridgesModel: {
          schemaVersion: 1,
          nodes: [{
            id: 'integrator',
            type: 'INTEGRATOR_DISCRETE',
            parameters: {
              initialValue: 3,
              inputs: [{ id: 'u', direction: 'input', shape: 'scalar', dataType: 'float32' }],
              outputs: [{ id: 'y', direction: 'output', shape: 'scalar', dataType: 'float32' }],
            },
          }],
          edges: [],
          mappings: [
            { smVarId: 'u', blockId: 'integrator', portId: 'u', direction: 'in' },
            { smVarId: 'y', blockId: 'integrator', portId: 'y', direction: 'out' },
          ],
          solver: { kind: 'euler', stepSeconds: 0.002 },
          policy: { memory: 'reset', numericFault: 'escalate' },
        },
      } as Partial<StateData>),
    ],
    transitions: [
      tr('t_start', 'IDLE', 'CTRL', { trigger: signal('Start') }),
      tr('t_stop', 'CTRL', 'IDLE', { trigger: signal('Stop') }),
    ],
    variables: [boolVar('go'), floatVar('u', '7'), floatVar('y', '0')],
  });
  return model;
};

describe('event triggers — X-Bridges states', () => {
  it('generates the X-Bridges files for a chart with event triggers', () => {
    const result = expectGenerated(generate(xbChart()));
    expect(result.files.some((file) => file.name === 'sm_xbridges.c')).toBe(true);
    expect(fileContent(result, 'sm_config.h')).toContain('SM_EVT_SIG_START');
  });

  it.skipIf(!gccAvailable)('an X-Bridges state entered by an event resets its memory; its dataflow steps on ticks only', () => {
    const result = expectGenerated(generate(xbChart()));
    compileAndRun(result, 'xbridges', `
    float y_first;
    float y_held;
    CHECK(SM_Init(&inst) == SM_ERR_NONE);
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_IDLE));
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_START) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_CTRL));
    CHECK(${TICK} == SM_ERR_NONE);
    y_first = inst.data.y;
    CHECK(${TICK} == SM_ERR_NONE);
    y_held = inst.data.y;
    CHECK(y_held != y_first);
    /* an event the state does not react to: no dataflow step */
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_START) == SM_ERR_NONE);
    CHECK(inst.data.y == y_held);
    CHECK(SM_GetError(&inst) == SM_ERR_NONE);
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_STOP) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_IDLE));
    CHECK(SM_Dispatch(&inst, SM_EVT_SIG_START) == SM_ERR_NONE);
    CHECK(ACTIVE(SM_ST_CTRL));
    CHECK(${TICK} == SM_ERR_NONE);
    CHECK(inst.data.y == y_first);
`);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------------------
// 7. Validator diagnostics
// ---------------------------------------------------------------------------------------------------------------

const errorIds = (result: { errors: Array<{ id: string }> }): string[] => result.errors.map((error) => error.id);

const singleTransitionChart = (trigger: TransitionTrigger, overrides: Partial<TransitionData> = {}, tickMs = 10) => chart({
  tickMs,
  states: [st('A', { autostart: true }), st('B', { priority: 2 })],
  transitions: [tr('t', 'A', 'B', { trigger, ...overrides })],
});

describe('event triggers — validator', () => {
  it('no longer reports TRIGGER_NOT_EXECUTED for valid triggers of every kind', () => {
    for (const trigger of [signal('Go'), call('start'), change('when(x > 10)'), change('x > 10'), time('after(30 ms)'), time('at(20 ms)')]) {
      const result = generate(singleTransitionChart(trigger));
      expect(errorIds(result), JSON.stringify(trigger)).toEqual([]);
      expect(result.warnings.join('\n'), JSON.stringify(trigger)).not.toContain('TRIGGER_NOT_EXECUTED');
    }
  });

  it('resolves signal names from the repository map when one is given, else accepts an identifier-like signal id', () => {
    expect(errorIds(generate(singleTransitionChart(signal('6f1c-uuid')), { signalNames: new Map([['6f1c-uuid', 'Go']]) }))).toEqual([]);
    expect(errorIds(generate(singleTransitionChart(signal('6f1c-uuid'))))).toContain('TRIGGER_SIGNAL_UNRESOLVED');
    expect(errorIds(generate(singleTransitionChart(signal('Go')), { signalNames: new Map([['other', 'Other']]) })))
      .toContain('TRIGGER_SIGNAL_UNRESOLVED');
  });

  it('rejects an operation name that is not a C identifier', () => {
    expect(errorIds(generate(singleTransitionChart(call('3 start!'))))).toContain('TRIGGER_OPERATION_INVALID');
  });

  it('rejects malformed change expressions', () => {
    for (const expression of ['when(x >)', 'when(unknown_var > 1)', 'when()', 'when(x > 1']) {
      expect(errorIds(generate(singleTransitionChart(change(expression)))), expression).toContain('TRIGGER_CHANGE_MALFORMED');
    }
  });

  it('rejects malformed time expressions', () => {
    for (const expression of ['after(5)', 'after(-1 ms)', 'after(0 ms)', 'later(5 s)', 'after(five s)', 'after(5 min)', '5 s']) {
      expect(errorIds(generate(singleTransitionChart(time(expression)))), expression).toContain('TRIGGER_TIME_MALFORMED');
    }
  });

  it('rejects a time that is not a whole number of ticks', () => {
    expect(errorIds(generate(singleTransitionChart(time('after(15 ms)'))))).toContain('TRIGGER_TIME_NOT_TICK_MULTIPLE');
    expect(errorIds(generate(singleTransitionChart(time('after(0.5 s)'), {}, 300)))).toContain('TRIGGER_TIME_NOT_TICK_MULTIPLE');
    expect(errorIds(generate(singleTransitionChart(time('after(0.5 s)'), {}, 250)))).toEqual([]);
  });

  it('rejects a time trigger on a transition that already has a legacy after() timer', () => {
    expect(errorIds(generate(singleTransitionChart(time('after(30 ms)'), { type: 'after', afterTicks: 3 }))))
      .toContain('TRIGGER_TIME_CONFLICT');
  });

  it('rejects a trigger on a transition leaving a junction (UML: transitions out of pseudostates have no trigger)', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 })],
      junctions: [junction('J', null)],
      transitions: [tr('t_in', 'A', 'J'), tr('t_out', 'J', 'B', { trigger: signal('Go') })],
    });
    const result = generate(model);
    expect(errorIds(result)).toContain('TRIGGER_ON_PSEUDOSTATE');
    expect(result.errors.find((error) => error.id === 'TRIGGER_ON_PSEUDOSTATE')!.message).toContain('t_out');
  });

  it('rejects two signals that map to the same C event name', () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
      transitions: [tr('t1', 'A', 'B', { trigger: signal('s1') }), tr('t2', 'A', 'C', { trigger: signal('s2'), order: 2 })],
    });
    expect(errorIds(generate(model, { signalNames: new Map([['s1', 'Go'], ['s2', 'go']]) }))).toContain('TRIGGER_EVENT_NAME_CLASH');
  });

  it('keeps TRIGGER_INCOMPLETE and blocks generation on any trigger error', () => {
    const result = generate(singleTransitionChart({ kind: 'signal' }));
    expect(errorIds(result)).toContain('TRIGGER_INCOMPLETE');
    expect(result.files).toEqual([]);
    const malformed = generate(singleTransitionChart(time('after(5)')));
    expect(malformed.files).toEqual([]);
  });

  it('reports trigger errors from the shared front end (Generate C/H and AUTOSAR) with severity error', () => {
    const result = frontEnd(singleTransitionChart(change('when(x >)')));
    expect(result.ir).toBeUndefined();
    const item = result.errors.find((error) => error.id === 'TRIGGER_CHANGE_MALFORMED');
    expect(item?.type).toBe('error');
    expect(item?.elementId).toBe('t');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 8. Other generators of the pipeline
// ---------------------------------------------------------------------------------------------------------------

describe('event triggers — AUTOSAR and the generated verification package', () => {
  it('AUTOSAR generation fails closed on signal / call triggers (no RTE event ports) and accepts change / time triggers', () => {
    const withSignal = generateAutosarSwc(singleTransitionChart(signal('Go')) as never);
    expect(withSignal.errors.map((error) => error.id)).toContain('AUTOSAR_EVENT_TRIGGERS_UNSUPPORTED');
    expect(withSignal.files).toEqual([]);
    const withTime = generateAutosarSwc(singleTransitionChart(time('after(30 ms)')) as never);
    expect(withTime.errors).toEqual([]);
    const withChange = generateAutosarSwc(singleTransitionChart(change('when(x > 10)')) as never);
    expect(withChange.errors).toEqual([]);
  }, 120_000);

  it.skipIf(!gccAvailable)('the generated host test suite drives event-triggered transitions with SM_Dispatch and passes', async () => {
    const model = chart({
      states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
      transitions: [
        tr('t_go', 'A', 'B', { trigger: signal('Go'), condition: 'go' }),
        tr('t_back', 'B', 'A', { trigger: call('back') }),
        tr('t_time', 'A', 'C', { trigger: time('after(50 ms)'), order: 2 }),
        tr('t_change', 'C', 'A', { trigger: change('when(x > 10)') }),
      ],
    });
    const built = frontEnd(model);
    expect(built.errors.map((error) => error.id)).toEqual([]);
    const ir = built.ir!;
    const artifacts = generateCArtifacts(ir, { includeVerificationPackage: true });
    const transitionsSuite = artifacts.files.find((file) => file.name === 'tests/test_sm_transitions.c');
    expect(transitionsSuite?.content).toContain('SM_Dispatch(');
    const workspace = createGeneratedCodeTestWorkspace('evt-verification-package');
    workspaces.push(workspace);
    const { mkdirSync } = await import('fs');
    const { dirname } = await import('path');
    for (const file of artifacts.files) {
      const full = join(workspace.directory, file.name);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, file.content);
    }
    const bundle = await runVerificationPipeline({ ir, outputDirectory: workspace.directory, adapters: createDefaultAdapters() });
    const compile = bundle.activities['host-compilation'];
    expect(compile.status, `${compile.summary}\n${compile.command?.stderr ?? ''}`).toBe('PASS');
    const runtime = bundle.activities['host-runtime'];
    expect(runtime.status, `${runtime.summary}\n${runtime.command?.stdout ?? ''}`).toBe('PASS');
  }, 300_000);

  /**
   * Verifier finding (2026-12-13): for a time / change trigger that also has a guard, the generated TRUE case
   * must make the guard hold (otherwise the transition cannot fire and the generated test fails on a valid chart),
   * and the FALSE case must hold the guard too, so that it is the threshold / the missing edge that blocks.
   */
  const guardedTriggerCharts = [
    { label: 'after(50 ms) + guard', trigger: time('after(50 ms)') },
    { label: 'when(x > 10) + guard', trigger: change('when(x > 10)') },
  ];
  const guardedTriggerChart = (trigger: TransitionTrigger) => chart({
    states: [st('A', { autostart: true }), st('B', { priority: 2 })],
    transitions: [tr('t', 'A', 'B', { trigger, condition: 'go' })],
  });

  for (const { label, trigger } of guardedTriggerCharts) {
    it(`the generated test plan of a guarded ${label} transition holds the guard in its TRUE and FALSE cases`, () => {
      const built = frontEnd(guardedTriggerChart(trigger));
      expect(built.errors.map((error) => error.id)).toEqual([]);
      const cases = buildSMTestManifest(built.ir!).cases;
      const setsGuardTrueBeforeWakeUp = (id: string): boolean => {
        const testCase = cases.find((item) => item.id === id);
        expect(testCase, id).toBeDefined();
        expect(testCase!.applicability.status, id).toBe('applicable');
        const ops = testCase!.operations;
        const guardIndex = ops.findIndex((op) => op.kind === 'set-variable' && op.variableId === 'go' && op.value === true);
        const firstWakeUp = ops.findIndex((op) => op.kind === 'step' || op.kind === 'repeat-step');
        return guardIndex >= 0 && firstWakeUp >= 0 && guardIndex < firstWakeUp;
      };
      expect(setsGuardTrueBeforeWakeUp('SM-TC-TRANS-A-B-TRUE'), 'TRUE case sets go = true before stepping').toBe(true);
      expect(setsGuardTrueBeforeWakeUp('SM-TC-TRANS-A-B-FALSE'), 'FALSE case holds go = true so the trigger blocks').toBe(true);
    });

    it.skipIf(!gccAvailable)(`the generated host test suite of a guarded ${label} transition compiles and passes`, async () => {
      const built = frontEnd(guardedTriggerChart(trigger));
      expect(built.errors.map((error) => error.id)).toEqual([]);
      const ir = built.ir!;
      const artifacts = generateCArtifacts(ir, { includeVerificationPackage: true });
      const workspace = createGeneratedCodeTestWorkspace(`evt-verification-guarded-${trigger.kind}`);
      workspaces.push(workspace);
      const { mkdirSync } = await import('fs');
      const { dirname } = await import('path');
      for (const file of artifacts.files) {
        const full = join(workspace.directory, file.name);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, file.content);
      }
      const bundle = await runVerificationPipeline({ ir, outputDirectory: workspace.directory, adapters: createDefaultAdapters() });
      const compile = bundle.activities['host-compilation'];
      expect(compile.status, `${compile.summary}\n${compile.command?.stderr ?? ''}`).toBe('PASS');
      const runtime = bundle.activities['host-runtime'];
      expect(runtime.status, `${runtime.summary}\n${runtime.command?.stdout ?? ''}`).toBe('PASS');
    }, 300_000);
  }
});
