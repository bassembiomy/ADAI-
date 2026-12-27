import { cSendFunction } from './smSends';
import type { SendNode } from './smExpressions';
import { usesNewOperators } from './smNewOperators';
import { copyData, writeData } from './smArrays';
import { counterSetterRows } from './smOperatorWalk';
/**
 * Unit-test cases that drive what the per-transition cases leave untouched: every condition of a compound guard
 * (independence pairs), history memory, and the infrastructure of the generated code (argument checks, configuration
 * checks, recovery, fault handling, arithmetic helpers, I/O).
 *
 * Expected values come from the reference interpreter or from the documented contract of the infrastructure function.
 * The sweeps are chart independent C (they walk the public mapping tables) and bounded, so they cost the planner
 * nothing on big charts.
 */
import { cDataMemberName, cMcalChannelMacro, limitCIdentifierLength } from './smCIdentifierPolicy';
import { toCIdentifier, type ExpressionNode } from './smExpressions';
import { createRuntime, evaluateExpression, initializeRuntime, stepRuntime } from './smInterpreter';
import { deepHistoryEntries, type SemanticModel, type SemanticTransition } from './smSemanticModel';
import type { createDrivePlanner } from './smTestDrivePlanner';
import type { SMTestOperation } from './smTestManifest';

/** Largest number of states / layers one sweep visits. */
export const SM_SWEEP_LIMIT = 64;
/** Largest number of history memory patterns tried per history route. */
const HISTORY_PATTERN_LIMIT = 24;
/** Largest number of conditions of one guard paired individually. */
const CONDITION_LIMIT = 6;

export const hasHistory = (ir: SemanticModel): boolean =>
  Object.values(ir.junctions).some((junction) => junction.kind === 'history' || junction.kind === 'deep-history');

// ---- file scope helpers of the sweeps -------------------------------------------------------------------------------

export interface CHelper {
  readonly requires: readonly string[];
  readonly code: string;
}

/** Parent layer of each state and containing state of each layer, written from the model for the sweeps. */
export const hierarchyHelper = (ir: SemanticModel): CHelper => {
  const states = Object.values(ir.states).sort((a, b) => a.activityIndex - b.activityIndex);
  const layers = Object.values(ir.layers).sort((a, b) =>
    (a.activeSlot ?? Number.MAX_SAFE_INTEGER) - (b.activeSlot ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id));
  const layerNumber = new Map(layers.map((layer, index) => [layer.id, index]));
  const stateNumber = new Map(states.map((state, index) => [state.id, index + 1]));
  const table = (name: string, size: string, values: number[]): string =>
    `static const uint32_t ${name}[${size}] = {\n    ${values.map((value) => `${value}U`).join(', ')}\n};\n`;
  return {
    requires: [],
    code: '/* The hierarchy of the chart, written from the model independently of the production tables. */\n'
      + table('adia_parent_layer', 'SM_NUM_STATES + 1U', [0, ...states.map((state) => layerNumber.get(state.layerId)!)])
      + table('adia_layer_parent', 'SM_NUM_LAYERS', layers.map((layer) =>
        (layer.parentStateId === null ? 0 : stateNumber.get(layer.parentStateId)!))),
  };
};

export const C_HELPERS: Readonly<Record<string, CHelper>> = {
  bound: {
    requires: [],
    code: `/* Sweeps are bounded so that the suite stays fast on large charts. */
static uint32_t ADIA_Bound(uint32_t count)
{
    return (count < ${SM_SWEEP_LIMIT}U) ? count : ${SM_SWEEP_LIMIT}U;
}
`,
  },
  activate: {
    requires: [],
    code: `static void ADIA_Activate(ADIA_Instance_t *instance, uint32_t state)
{
    const int32_t slot = SM_State_Active_Slot_Map[state];
    instance->state_active[state] = true;
    if (slot >= 0) {
        instance->active_states[(uint32_t)slot] = (SM_Node_t)state;
    }
}
`,
  },
  configure: {
    requires: ['activate', 'hierarchy'],
    code: `/* Builds, through the test setters, a consistent configuration that contains \`target\`. */
static void ADIA_Configure(ADIA_Instance_t *instance, uint32_t target)
{
    bool on_path[SM_NUM_STATES + 1U];
    uint32_t state;
    uint32_t layer;
    uint32_t pass;
    uint32_t parent;
    uint32_t chosen;
    int32_t slot;
    for (state = 0U; state <= SM_NUM_STATES; ++state) {
        on_path[state] = false;
        instance->state_active[state] = false;
    }
    for (layer = 0U; layer < SM_NUM_LAYERS; ++layer) {
        slot = SM_Layer_Active_Slot_Map[layer];
        if (slot >= 0) {
            instance->active_states[(uint32_t)slot] = SM_NODE_INVALID;
        }
    }
    state = target;
    while (state != 0U) {
        on_path[state] = true;
        state = adia_layer_parent[adia_parent_layer[state]];
    }
    for (pass = 0U; pass < SM_NUM_LAYERS; ++pass) {
        for (layer = 0U; layer < SM_NUM_LAYERS; ++layer) {
            parent = adia_layer_parent[layer];
            slot = SM_Layer_Active_Slot_Map[layer];
            if ((parent != 0U) && (!instance->state_active[parent])) {
                continue;
            }
            chosen = 0U;
            for (state = 1U; state <= SM_NUM_STATES; ++state) {
                if (adia_parent_layer[state] == layer) {
                    if (slot < 0) {
                        ADIA_Activate(instance, state);
                    } else if ((chosen == 0U) || on_path[state]) {
                        chosen = state;
                    } else {
                        /* Keep the chosen state. */
                    }
                }
            }
            if ((chosen != 0U) && (instance->active_states[(uint32_t)slot] == SM_NODE_INVALID)) {
                ADIA_Activate(instance, chosen);
            }
        }
    }
}
`,
  },
  reject: {
    requires: [],
    code: `static void ADIA_ExpectConfiguration(const ADIA_Instance_t *instance, SM_Error_t expected, unsigned long line)
{
    ADIA_AssertU32((uint32_t)expected, (uint32_t)SM_Validate_State_Consistency(instance),
                   "configuration check", __FILE__, line);
}
`,
  },
  hold: {
    requires: [],
    code: `#ifdef SM_TRACE_ENABLED
static ADIA_Instance_t *adia_hold_instance;
static ADIA_Instance_t adia_held;

/* Writes the first data back after every action: a counter that does not advance. */
static void adia_hold_sink(const SM_TraceEvent_t *event)
{
    (void)event;
    adia_hold_instance->data = adia_held.data;
}

static void ADIA_HoldData(ADIA_Instance_t *instance)
{
    adia_hold_instance = instance;
    adia_held = *instance;
    SM_SetTraceSink(instance, adia_hold_sink);
}
#endif
`,
  },
  inject: {
    requires: [],
    code: `#ifdef SM_TRACE_ENABLED
static ADIA_Instance_t *adia_inject_instance;
static uint32_t adia_inject_after;

/* Latches a fault behind the chosen action of the wake-up, as a corrupted operand would. */
static void adia_inject_sink(const SM_TraceEvent_t *event)
{
    (void)event;
    if (adia_inject_after == 0U) {
        adia_inject_instance->error_status = SM_ERR_INVALID_ARGUMENT;
        SM_SetTraceSink(adia_inject_instance, NULL);
    } else {
        --adia_inject_after;
    }
}

static void ADIA_InjectFault(ADIA_Instance_t *instance, uint32_t after)
{
    adia_inject_instance = instance;
    adia_inject_after = after;
    SM_SetTraceSink(instance, adia_inject_sink);
}
#endif
`,
  },
};

const code = (helpers: readonly string[], ...rows: Array<string | false | null>): SMTestOperation => ({
  kind: 'c-code',
  helpers,
  lines: rows.filter((row): row is string => typeof row === 'string'),
});

// ---- sweeps ---------------------------------------------------------------------------------------------------------

export const configurationSweep = (ir: SemanticModel): SMTestOperation => code(
  ['bound', 'configure', 'reject', 'hierarchy'],
  'ADIA_Instance_t instance;',
  'ADIA_Instance_t probe;',
  'const uint32_t count = ADIA_Bound(SM_NUM_STATES);',
  'uint32_t target;',
  'uint32_t other;',
  'uint32_t layer;',
  'uint32_t parent;',
  'int32_t slot;',
  'ADIA_ExpectConfiguration(NULL, SM_ERR_NULL_INSTANCE, (unsigned long)__LINE__);',
  'for (target = 1U; target <= count; ++target) {',
  '    (void)SM_Init(&instance);',
  '    ADIA_Configure(&instance, target);',
  '    ADIA_ExpectConfiguration(&instance, SM_ERR_NONE, (unsigned long)__LINE__);',
  '    /* The target is no longer active although it was. */',
  '    probe = instance;',
  '    probe.state_active[target] = false;',
  '    ADIA_ExpectConfiguration(&probe, SM_ERR_CONFIGURATION, (unsigned long)__LINE__);',
  '    parent = adia_layer_parent[adia_parent_layer[target]];',
  '    if (parent != 0U) {',
  '        probe = instance;',
  '        probe.state_active[parent] = false;',
  '        ADIA_ExpectConfiguration(&probe, SM_ERR_CONFIGURATION, (unsigned long)__LINE__);',
  // A composite state that every configuration keeps active: its layer has to be seen inactive and empty too.
  ...(usesNewOperators(ir) ? [
    '        slot = SM_State_Active_Slot_Map[target];',
    '        if (slot >= 0) {',
    '            probe.active_states[(uint32_t)slot] = SM_NODE_INVALID;',
    '            ADIA_ExpectConfiguration(&probe, SM_ERR_CONFIGURATION, (unsigned long)__LINE__);',
    '        }',
  ] : []),
  '    }',
  '    slot = SM_State_Active_Slot_Map[target];',
  '    if (slot >= 0) {',
  '        probe = instance;',
  '        probe.active_states[(uint32_t)slot] = SM_NODE_INVALID;',
  '        ADIA_ExpectConfiguration(&probe, SM_ERR_CONFIGURATION, (unsigned long)__LINE__);',
  '        /* Out of range: only a corrupted RAM word can hold it, the setter refuses it. */',
  '        probe = instance;',
  '        probe.active_states[(uint32_t)slot] = (SM_Node_t)(SM_NUM_STATES + 1U);',
  '        ADIA_ExpectConfiguration(&probe, SM_ERR_CONFIGURATION, (unsigned long)__LINE__);',
  '    }',
  '    for (other = 1U; other <= count; ++other) {',
  '        if (!instance.state_active[other]) {',
  '            probe = instance;',
  '            probe.state_active[other] = true;',
  '            ADIA_ExpectConfiguration(&probe, SM_ERR_CONFIGURATION, (unsigned long)__LINE__);',
  '        }',
  '        if ((slot >= 0) && (other != target)) {',
  '            /* The slot of the target holds a sibling that is not active, or a state of another layer. */',
  '            probe = instance;',
  '            probe.active_states[(uint32_t)slot] = (SM_Node_t)other;',
  '            if (adia_parent_layer[other] != adia_parent_layer[target]) {',
  '                probe.state_active[other] = true;',
  '            }',
  '            ADIA_ExpectConfiguration(&probe, SM_ERR_CONFIGURATION, (unsigned long)__LINE__);',
  '        }',
  '    }',
  '    /* A layer of an inactive state holds a state. */',
  '    for (layer = 0U; layer < ADIA_Bound(SM_NUM_LAYERS); ++layer) {',
  '        parent = adia_layer_parent[layer];',
  '        slot = SM_Layer_Active_Slot_Map[layer];',
  '        if ((slot >= 0) && (parent != 0U) && (!instance.state_active[parent])) {',
  '            probe = instance;',
  '            probe.active_states[(uint32_t)slot] = (SM_Node_t)target;',
  '            ADIA_ExpectConfiguration(&probe, SM_ERR_CONFIGURATION, (unsigned long)__LINE__);',
  '        }',
  '    }',
  '}',
);

export const historyMemorySweep = (): SMTestOperation => code(
  ['bound', 'reject', 'hierarchy'],
  'ADIA_Instance_t instance;',
  'ADIA_Instance_t probe;',
  'uint32_t layer;',
  'uint32_t state;',
  'int32_t slot;',
  'bool accepted;',
  '(void)SM_Init(&instance);',
  'for (layer = 0U; layer < ADIA_Bound(SM_NUM_LAYERS); ++layer) {',
  '    slot = SM_Layer_Active_Slot_Map[layer];',
  '    if (slot >= 0) {',
  '        for (state = 0U; state <= ADIA_Bound(SM_NUM_STATES); ++state) {',
  '            probe = instance;',
  '            probe.history_states[(uint32_t)slot] = (SM_Node_t)state;',
  '            accepted = (state == 0U) || (adia_parent_layer[state] == layer);',
  '            ADIA_ExpectConfiguration(&probe, accepted ? SM_ERR_NONE : SM_ERR_CONFIGURATION, (unsigned long)__LINE__);',
  '        }',
  '        probe = instance;',
  '        probe.history_states[(uint32_t)slot] = (SM_Node_t)(SM_NUM_STATES + 1U);',
  '        ADIA_ExpectConfiguration(&probe, SM_ERR_CONFIGURATION, (unsigned long)__LINE__);',
  '    }',
  '}',
);

export const resetRecoverySweep = (): SMTestOperation => code(
  ['bound', 'configure'],
  'ADIA_Instance_t reference;',
  'ADIA_Instance_t instance;',
  'uint32_t target;',
  'uint32_t state;',
  'uint32_t variant;',
  'uint32_t slot_index;',
  'int32_t slot;',
  '(void)SM_Init(&reference);',
  'for (target = 1U; target <= ADIA_Bound(SM_NUM_STATES); ++target) {',
  '    for (variant = 0U; variant < 4U; ++variant) {',
  '        (void)SM_Init(&instance);',
  '        ADIA_Configure(&instance, target);',
  '        slot = SM_State_Active_Slot_Map[target];',
  '        if (variant == 1U) {',
  '            /* The slot still names a state that is not active. */',
  '            instance.state_active[target] = false;',
  '        } else if ((variant == 2U) && (slot >= 0)) {',
  '            instance.active_states[(uint32_t)slot] = SM_NODE_INVALID;',
  '        } else if (variant == 3U) {',
  '            /* Only the target is marked active: neither its parents nor its substates are. */',
  '            for (state = 1U; state <= SM_NUM_STATES; ++state) {',
  '                instance.state_active[state] = state == target;',
  '            }',
  '            for (slot_index = 0U; slot_index < SM_NUM_ACTIVE_SLOTS; ++slot_index) {',
  '                if ((int32_t)slot_index != slot) {',
  '                    instance.active_states[slot_index] = SM_NODE_INVALID;',
  '                }',
  '            }',
  '        } else {',
  '            /* The consistent configuration. */',
  '        }',
  '        (void)SM_Reset(&instance);',
  '        ADIA_AssertU32((uint32_t)SM_GetError(&reference), (uint32_t)SM_GetError(&instance), "error after reset", __FILE__, (unsigned long)__LINE__);',
  '        for (state = 1U; state <= SM_NUM_STATES; ++state) {',
  '            ADIA_AssertBool(reference.state_active[state], instance.state_active[state], "state after reset", __FILE__, (unsigned long)__LINE__);',
  '        }',
  '        for (slot_index = 0U; slot_index < SM_NUM_ACTIVE_SLOTS; ++slot_index) {',
  '            ADIA_AssertU32((uint32_t)reference.active_states[slot_index], (uint32_t)instance.active_states[slot_index], "slot after reset", __FILE__, (unsigned long)__LINE__);',
  '        }',
  '    }',
  '}',
);

export const timerSaturationSweep = (): SMTestOperation => code(
  ['bound', 'configure'],
  'ADIA_Instance_t instance;',
  'uint32_t target;',
  'uint32_t state;',
  'uint32_t start;',
  'for (target = 1U; target <= ADIA_Bound(SM_NUM_STATES); ++target) {',
  '    (void)SM_Init(&instance);',
  '    ADIA_Configure(&instance, target);',
  '    start = ((target % 2U) == 0U) ? 0xFFFFFFFFU : (0xFFFFFFFFU - SM_TICK_MS);',
  '    for (state = 1U; state <= SM_NUM_STATES; ++state) {',
  '        if (instance.state_active[state]) {',
  '            instance.state_timers[state] = start;',
  '        }',
  '    }',
  '    (void)SM_Step(&instance, SM_TICK_MS);',
  '    /* A timer either saturated or was restarted by an entry of its state: it never wraps to a small value. */',
  '    for (state = 1U; state <= SM_NUM_STATES; ++state) {',
  '        if (instance.state_active[state]) {',
  '            ADIA_AssertBool(true, (instance.state_timers[state] == 0U) || (instance.state_timers[state] == 0xFFFFFFFFU), "saturated timer", __FILE__, (unsigned long)__LINE__);',
  '        }',
  '    }',
  '}',
);

/** Configuration after the fault reaction to a timing violation, by the reference interpreter. */
/**
 * A send leaves the event of the wake-up as it was, and to an inactive receiver does nothing. What an active receiver
 * does with the event is compared by the cases that drive the chart.
 */
export const sendContract = (ir: SemanticModel, send: SendNode): SMTestOperation => code(
  [],
  'ADIA_Instance_t instance;',
  'ADIA_Instance_t before;',
  'uint32_t state;',
  '(void)SM_Init(&instance);',
  `ADIA_AssertU32((uint32_t)SM_ERR_NONE, (uint32_t)SM_Test_SetStateActive(&instance, ${ir.states[send.stateId].enumName}, true), "setter", __FILE__, (unsigned long)__LINE__);`,
  'before = instance;',
  `${cSendFunction(send)}(&instance);`,
  'ADIA_AssertU32((uint32_t)before.current_event, (uint32_t)instance.current_event, "event after delivery", __FILE__, (unsigned long)__LINE__);',
  `ADIA_AssertU32((uint32_t)SM_ERR_NONE, (uint32_t)SM_Test_SetStateActive(&instance, ${ir.states[send.stateId].enumName}, false), "setter", __FILE__, (unsigned long)__LINE__);`,
  'before = instance;',
  `${cSendFunction(send)}(&instance);`,
  'ADIA_AssertU32((uint32_t)before.current_event, (uint32_t)instance.current_event, "event after send", __FILE__, (unsigned long)__LINE__);',
  'for (state = 1U; state <= SM_NUM_STATES; ++state) {',
  '    ADIA_AssertBool(before.state_active[state], instance.state_active[state], "state after send", __FILE__, (unsigned long)__LINE__);',
  '}',
);

export const faultConfiguration = (ir: SemanticModel): string[] | null => {
  const runtime = createRuntime(ir);
  try {
    initializeRuntime(runtime);
    stepRuntime(runtime, ir.tickMs * 100);
  } catch {
    return null;
  }
  return Object.values(ir.states)
    .filter((state) => runtime.stateActive[state.activityIndex])
    .map((state) => state.enumName)
    .sort();
};

export const faultReactionSweep = (ir: SemanticModel, exact: boolean): SMTestOperation => {
  const initial = faultConfiguration(ir);
  const started = createRuntime(ir);
  initializeRuntime(started);
  const inactiveState = started.stateActive.filter(Boolean).length < Object.keys(ir.states).length;
  const active = exact ? initial : null;
  const expected = (names: readonly string[]): string =>
    (names.length === 0 ? 'false' : names.map((name) => `(state == (uint32_t)${name})`).join(' || '));
  const assert = (condition: string, value: string, label: string): string =>
    `ADIA_AssertBool(${condition}, ${value}, "${label}", __FILE__, (unsigned long)__LINE__);`;
  /** A step that must run the fault reaction from the initial configuration: latched, safe, timers restarted. */
  const reaction = (error: string, disturb: readonly string[]): Array<string | false> => [
    '(void)SM_Init(&instance);',
    ...disturb,
    `ADIA_AssertU32((uint32_t)${error}, (uint32_t)SM_Step(&instance, SM_TICK_MS), "faulted step", __FILE__, (unsigned long)__LINE__);`,
    assert('true', 'instance.fault_latched', 'latched'),
    initial !== null && 'for (state = 1U; state <= SM_NUM_STATES; ++state) {',
    initial !== null && `    if (state != skipped) {`,
    initial !== null && `        expected = ${expected(initial)};`,
    initial !== null && `        ${assert('expected', 'instance.state_active[state]', 'state after fault')}`,
    initial !== null && '        ADIA_AssertU32(0U, instance.state_timers[state], "timer after fault", __FILE__, (unsigned long)__LINE__);',
    initial !== null && '    }',
    initial !== null && '}',
  ];
  const events = ir.events ?? [];
  return code(
    ['bound', 'configure'],
    'ADIA_Instance_t instance;',
    'uint32_t target;',
    'uint32_t state;',
    initial !== null && 'uint32_t skipped = 0U;',
    initial !== null && 'bool expected;',
    'for (target = 1U; target <= ADIA_Bound(SM_NUM_STATES); ++target) {',
    '    (void)SM_Init(&instance);',
    '    ADIA_Configure(&instance, target);',
    '    ADIA_AssertU32((uint32_t)SM_ERR_TIMING, (uint32_t)SM_Step(&instance, SM_TICK_MAX_MS + 1U), "late tick", __FILE__, (unsigned long)__LINE__);',
    '    ADIA_AssertBool(true, instance.fault_latched, "latched", __FILE__, (unsigned long)__LINE__);',
    active !== null && '    for (state = 1U; state <= SM_NUM_STATES; ++state) {',
    active !== null && `        expected = ${expected(active)};`,
    active !== null && '        ADIA_AssertBool(expected, instance.state_active[state], "state after fault", __FILE__, (unsigned long)__LINE__);',
    active !== null && '    }',
    '    for (state = 1U; state <= SM_NUM_STATES; ++state) {',
    '        ADIA_AssertU32(0U, instance.state_timers[state], "timer after fault", __FILE__, (unsigned long)__LINE__);',
    '    }',
    '    /* A latched fault is final: every later wake-up and output cycle reports it again. */',
    '    ADIA_AssertU32((uint32_t)SM_ERR_TIMING, (uint32_t)SM_Step(&instance, SM_TICK_MS), "latched step", __FILE__, (unsigned long)__LINE__);',
    '    ADIA_AssertU32((uint32_t)SM_ERR_TIMING, (uint32_t)SM_WriteOutputs(&instance), "latched outputs", __FILE__, (unsigned long)__LINE__);',
    '    ADIA_AssertU32((uint32_t)SM_ERR_TIMING, (uint32_t)SM_Sync_IO(&instance), "latched io", __FILE__, (unsigned long)__LINE__);',
    events.length > 0 && `    ADIA_AssertU32((uint32_t)SM_ERR_TIMING, (uint32_t)SM_Dispatch(&instance, ${events[0].enumName}), "latched event", __FILE__, (unsigned long)__LINE__);`,
    '}',
    '/* An error reported between two steps (input, output) takes the reaction at the next step. */',
    ...reaction('SM_ERR_SAFETY_VIOLATION', ['instance.error_status = SM_ERR_SAFETY_VIOLATION;']),
    '/* So does a configuration the consistency check rejects: a state marked active beside the real one. */',
    ...(inactiveState ? [
      '(void)SM_Init(&instance);',
      'for (state = SM_NUM_STATES; (state > 1U) && instance.state_active[state]; --state) {',
      '}',
      initial !== null && 'skipped = state;',
      ...reaction('SM_ERR_CONFIGURATION', ['instance.state_active[state] = true;']),
    ] : []),
  );
};

/** The deep history memory has a place only for the states below a layer with a deep history junction. */
const deepHistorySetterRows = (
  ir: SemanticModel,
  check: (expected: string, call: string, label: string) => string,
): string[] => {
  const entries = deepHistoryEntries(ir);
  if (entries.length === 0) return [];
  const layer = limitCIdentifierLength(`SM_LYR_${toCIdentifier(entries[0].layerId).toUpperCase()}_IDX`);
  const state = ir.states[entries[0].stateId].enumName;
  const remembered = new Set(entries.filter((entry) => entry.layerId === entries[0].layerId).map((entry) => entry.stateId));
  const outside = Object.values(ir.states).sort((a, b) => a.activityIndex - b.activityIndex)
    .find((candidate) => !remembered.has(candidate.id));
  const call = (instance: string, layerIndex: string, node: string, active: boolean): string =>
    `SM_Test_SetDeepHistory(${instance}, ${layerIndex}, ${node}, ${active})`;
  return [
    ...[true, false].flatMap((active) => [
      check('SM_ERR_NONE', call('&instance', layer, state, active), 'setter'),
      `ADIA_AssertBool(${active}, instance.deep_history[0U], "remembered state", __FILE__, (unsigned long)__LINE__);`,
    ]),
    check('SM_ERR_NULL_INSTANCE', call('NULL', layer, state, false), 'setter'),
    check('SM_ERR_INVALID_ARGUMENT', call('&instance', 'SM_NUM_LAYERS', state, false), 'setter layer'),
    check('SM_ERR_INVALID_ARGUMENT', call('&instance', layer, '(SM_Node_t)(SM_NUM_STATES + 1U)', false), 'setter state'),
    ...(outside === undefined ? [] : [
      check('SM_ERR_INVALID_ARGUMENT', call('&instance', layer, outside.enumName, true), 'setter state outside the layer'),
    ]),
  ];
};

export const apiContract = (ir: SemanticModel): SMTestOperation => {
  const events = ir.events ?? [];
  const history = hasHistory(ir);
  const check = (expected: string, call: string, label: string): string =>
    `ADIA_AssertU32((uint32_t)${expected}, (uint32_t)${call}, "${label}", __FILE__, (unsigned long)__LINE__);`;
  const windowLow = ir.tickMs - (ir.verification.tickToleranceMs > 0
    ? ir.verification.tickToleranceMs : Math.max(1, Math.floor(ir.tickMs / 10)));
  return code(
    [],
    'ADIA_Instance_t instance;',
    'uint32_t layer;',
    'int32_t slot;',
    check('SM_ERR_NULL_INSTANCE', 'SM_ReadInputs(NULL)', 'read'),
    check('SM_ERR_NULL_INSTANCE', 'SM_WriteOutputs(NULL)', 'write'),
    check('SM_ERR_NULL_INSTANCE', 'SM_Sync_IO(NULL)', 'sync'),
    check('SM_ERR_NULL_INSTANCE', 'SM_GetError(NULL)', 'error'),
    check('SM_NODE_INVALID', 'SM_GetActiveSlot(NULL, 0U)', 'slot of no instance'),
    check('SM_NODE_INVALID', 'SM_GetLayerActive(NULL, 0U)', 'layer of no instance'),
    'ADIA_AssertBool(false, SM_IsStateActive(NULL, (SM_Node_t)1), "no instance", __FILE__, (unsigned long)__LINE__);',
    events.length > 0 && check('SM_ERR_NULL_INSTANCE', `SM_Dispatch(NULL, ${events[0].enumName})`, 'dispatch'),
    check('SM_ERR_NONE', 'SM_Init(&instance)', 'init'),
    check('SM_NODE_INVALID', 'SM_GetActiveSlot(&instance, SM_NUM_ACTIVE_SLOTS)', 'slot out of range'),
    check('SM_NODE_INVALID', 'SM_GetLayerActive(&instance, SM_NUM_LAYERS)', 'layer out of range'),
    'ADIA_AssertBool(false, SM_IsStateActive(&instance, SM_NODE_INVALID), "no state", __FILE__, (unsigned long)__LINE__);',
    'ADIA_AssertBool(false, SM_IsStateActive(&instance, (SM_Node_t)(SM_NUM_STATES + 1U)), "state out of range", __FILE__, (unsigned long)__LINE__);',
    'for (layer = 0U; layer < SM_NUM_LAYERS; ++layer) {',
    '    slot = SM_Layer_Active_Slot_Map[layer];',
    `    ${check('((slot >= 0) ? instance.active_states[(uint32_t)slot] : SM_NODE_INVALID)', 'SM_GetLayerActive(&instance, layer)', 'active state of a layer')}`,
    '}',
    check('SM_GetActiveSlot(&instance, 0U)', 'SM_GetActive(&instance, 0U)', 'deprecated getter'),
    events.length > 0 && check('SM_ERR_INVALID_ARGUMENT', 'SM_Dispatch(&instance, SM_EVT_NONE)', 'no event'),
    events.length > 0 && check('SM_ERR_INVALID_ARGUMENT', 'SM_Dispatch(&instance, (SM_Event_t)SM_NUM_EVENTS)', 'unknown event'),
    '#ifdef ADIA_TESTING',
    '/* Test setters store valid arguments and refuse no instance and arguments out of range. */',
    check('SM_ERR_NONE', 'SM_Test_SetActiveState(&instance, 0U, SM_NODE_INVALID)', 'setter'),
    check('SM_ERR_NONE', 'SM_Test_SetStateActive(&instance, (SM_Node_t)1, false)', 'setter'),
    check('SM_ERR_NONE', 'SM_Test_SetStateTimer(&instance, (SM_Node_t)1, 0U)', 'setter'),
    ...counterSetterRows(ir),
    history && check('SM_ERR_NONE', 'SM_Test_SetHistoryState(&instance, 0U, SM_NODE_INVALID)', 'setter'),
    ...deepHistorySetterRows(ir, check),
    check('SM_ERR_NULL_INSTANCE', 'SM_Test_SetActiveState(NULL, 0U, SM_NODE_INVALID)', 'setter'),
    check('SM_ERR_INVALID_ARGUMENT', 'SM_Test_SetActiveState(&instance, SM_NUM_ACTIVE_SLOTS, SM_NODE_INVALID)', 'setter slot'),
    check('SM_ERR_INVALID_ARGUMENT', 'SM_Test_SetActiveState(&instance, 0U, (SM_Node_t)(SM_NUM_STATES + 1U))', 'setter state'),
    check('SM_ERR_NULL_INSTANCE', 'SM_Test_SetStateActive(NULL, (SM_Node_t)1, true)', 'setter'),
    check('SM_ERR_INVALID_ARGUMENT', 'SM_Test_SetStateActive(&instance, SM_NODE_INVALID, true)', 'setter none'),
    check('SM_ERR_INVALID_ARGUMENT', 'SM_Test_SetStateActive(&instance, (SM_Node_t)(SM_NUM_STATES + 1U), true)', 'setter state'),
    check('SM_ERR_NULL_INSTANCE', 'SM_Test_SetStateTimer(NULL, (SM_Node_t)1, 0U)', 'setter'),
    check('SM_ERR_INVALID_ARGUMENT', 'SM_Test_SetStateTimer(&instance, SM_NODE_INVALID, 0U)', 'setter none'),
    check('SM_ERR_INVALID_ARGUMENT', 'SM_Test_SetStateTimer(&instance, (SM_Node_t)(SM_NUM_STATES + 1U), 0U)', 'setter state'),
    history && check('SM_ERR_NULL_INSTANCE', 'SM_Test_SetHistoryState(NULL, 0U, SM_NODE_INVALID)', 'setter'),
    history && check('SM_ERR_INVALID_ARGUMENT', 'SM_Test_SetHistoryState(&instance, SM_NUM_ACTIVE_SLOTS, SM_NODE_INVALID)', 'setter slot'),
    history && check('SM_ERR_INVALID_ARGUMENT', 'SM_Test_SetHistoryState(&instance, 0U, (SM_Node_t)(SM_NUM_STATES + 1U))', 'setter state'),
    '#endif',
    '/* A tick outside the window on either side; an error without the latch and a latch without an error. */',
    windowLow > 0 && check('SM_ERR_TIMING', 'SM_Step(&instance, SM_TICK_MIN_MS - 1U)', 'early tick'),
    check('SM_ERR_NONE', 'SM_Init(&instance)', 'init'),
    check('SM_ERR_TIMING', 'SM_Step(&instance, SM_TICK_MAX_MS + 1U)', 'late tick'),
    check('SM_ERR_NONE', 'SM_Init(&instance)', 'init'),
    'instance.error_status = SM_ERR_TIMING;',
    check('SM_ERR_TIMING', 'SM_Step(&instance, SM_TICK_MS)', 'error present at a tick'),
    'ADIA_AssertBool(true, instance.fault_latched, "latched", __FILE__, (unsigned long)__LINE__);',
    check('SM_ERR_NONE', 'SM_Init(&instance)', 'init'),
    'instance.error_status = SM_ERR_TIMING;',
    check('SM_ERR_TIMING', 'SM_WriteOutputs(&instance)', 'error present at output'),
    check('SM_ERR_NONE', 'SM_Init(&instance)', 'init'),
    'instance.fault_latched = true;',
    check('SM_ERR_SAFETY_VIOLATION', 'SM_Step(&instance, SM_TICK_MS)', 'latch without error at a tick'),
    check('SM_ERR_SAFETY_VIOLATION', 'SM_WriteOutputs(&instance)', 'latch without error at output'),
    events.length > 0 && check('SM_ERR_SAFETY_VIOLATION', `SM_Dispatch(&instance, ${events[0].enumName})`, 'latch without error at an event'),
    events.length > 0 && check('SM_ERR_NONE', 'SM_Init(&instance)', 'init'),
    events.length > 0 && 'instance.error_status = SM_ERR_TIMING;',
    events.length > 0 && check('SM_ERR_TIMING', `SM_Dispatch(&instance, ${events[0].enumName})`, 'error present at an event'),
    events.length > 0 && check('SM_ERR_NONE', 'SM_Init(&instance)', 'init'),
    events.length > 0 && 'instance.state_active[1] = !instance.state_active[1];',
    events.length > 0 && check('SM_ERR_CONFIGURATION', `SM_Dispatch(&instance, ${events[0].enumName})`, 'corrupted configuration at an event'),
    check('SM_ERR_NONE', 'SM_Reset(&instance)', 'recovery'),
    'instance.state_active[1] = !instance.state_active[1];',
    check('SM_ERR_CONFIGURATION', 'SM_WriteOutputs(&instance)', 'corrupted configuration at output'),
    '#ifdef ADIA_TESTING',
    '/* A mapping table that fails its check is refused at initialisation. */',
    'SM_Test_SetMappingStatus(SM_ERR_CONFIGURATION);',
    check('SM_ERR_CONFIGURATION', 'SM_Init(&instance)', 'mapping check'),
    'SM_Test_SetMappingStatus(SM_ERR_NONE);',
    '#endif',
    check('SM_ERR_NONE', 'SM_Validate_Mapping_Configuration()', 'mapping tables'),
  );
};

/** The int64_t helpers of fixed point: each side of every decision, and the first fault kept. */
const fixedContract = (
  helpers: readonly string[], expect: (value: string, call: string, fault: boolean) => void, rows: string[],
): void => {
  const has = (name: string): boolean => helpers.includes(name);
  /** The helpers give int64_t; the assertion takes a double (strict -Wconversion). */
  const whole = (value: string, call: string, fault: boolean): void => expect(value, `(double)${call}`, fault);
  const kept = (call: string): void => {
    rows.push(
      'instance.error_status = SM_ERR_TIMING;',
      `(void)${call};`,
      'ADIA_AssertU32((uint32_t)SM_ERR_TIMING, (uint32_t)instance.error_status, "first fault kept", __FILE__, (unsigned long)__LINE__);',
    );
  };
  if (has('SM_Fx_Real')) expect('2.5', 'SM_Fx_Real(5, 0.5)', false);
  if (has('SM_Fx_Floor')) {
    whole('3.0', 'SM_Fx_Floor(7, 2)', false);
    whole('-4.0', 'SM_Fx_Floor(-7, 2)', false);
    whole('-3.0', 'SM_Fx_Floor(-6, 2)', false);
  }
  if (has('SM_Fx_Saturate')) {
    whole('6.0', 'SM_Fx_Saturate(3, 2, -10, 10)', false);
    whole('10.0', 'SM_Fx_Saturate(6, 2, -10, 10)', false);
    whole('-10.0', 'SM_Fx_Saturate(-6, 2, -10, 10)', false);
  }
  if (has('SM_Fx_Store')) {
    whole('6.0', 'SM_Fx_Store(&instance, 3, 2, -10, 10)', false);
    whole('0.0', 'SM_Fx_Store(&instance, 6, 2, -10, 10)', true);
    whole('0.0', 'SM_Fx_Store(&instance, -6, 2, -10, 10)', true);
    kept('SM_Fx_Store(&instance, 6, 2, -10, 10)');
  }
  for (const [name, quotient] of [['SM_Fx_Div', '-3.0'], ['SM_Fx_Rem', '-1.0']] as const) {
    if (!has(name)) continue;
    whole(quotient, `${name}(&instance, -7, 2)`, false);
    whole('0.0', `${name}(&instance, 1, 0)`, true);
    kept(`${name}(&instance, 1, 0)`);
  }
  if (has('SM_Fx_Mul')) {
    whole('6.0', 'SM_Fx_Mul(3, 2)', false);
    whole('0.0', 'SM_Fx_Mul(3, 0)', false);
    whole('4294967295.0', 'SM_Fx_Mul(65536, 65536)', false);
  }
  if (has('SM_Fx_Abs')) {
    whole('3.0', 'SM_Fx_Abs(-3)', false);
    whole('3.0', 'SM_Fx_Abs(3)', false);
  }
  for (const [name, result] of [['SM_Fx_Min', '1.0'], ['SM_Fx_Max', '2.0']] as const) {
    if (!has(name)) continue;
    whole(result, `${name}(1, 2)`, false);
    whole(result, `${name}(2, 1)`, false);
  }
  if (has('SM_Fx_Range')) {
    for (const [value, fault] of [['2', false], ['-1', false], ['4', false], ['-2', true], ['5', true]] as const) {
      rows.push(
        'instance.error_status = SM_ERR_NONE;',
        `ADIA_AssertDouble(${fault ? '7.0' : `${value}.0`}, (double)SM_Fx_Range(&instance, ${value}, -1, 4, 7), 0.0, "range result", __FILE__, (unsigned long)__LINE__);`,
        `ADIA_AssertU32((uint32_t)${fault ? 'SM_ERR_RANGE' : 'SM_ERR_NONE'}, (uint32_t)instance.error_status, "range error", __FILE__, (unsigned long)__LINE__);`,
      );
    }
    rows.push('instance.error_status = SM_ERR_TIMING;',
      'ADIA_AssertDouble(7.0, (double)SM_Fx_Range(&instance, 2, -1, 4, 7), 0.0, "kept value", __FILE__, (unsigned long)__LINE__);');
  }
  if (has('SM_Fx_Index')) {
    for (const [stored, index, fault] of [['0', 0, false], ['13', 3, false], ['-3', 0, false], ['16', 0, true], ['-4', 0, true]] as const) {
      rows.push(
        'instance.error_status = SM_ERR_NONE;',
        `ADIA_AssertU32(${index}U, SM_Fx_Index(&instance, ${stored}, 4, 4U), "element index", __FILE__, (unsigned long)__LINE__);`,
        `ADIA_AssertU32((uint32_t)${fault ? 'SM_ERR_INDEX' : 'SM_ERR_NONE'}, (uint32_t)instance.error_status, "index error", __FILE__, (unsigned long)__LINE__);`,
      );
    }
    kept('SM_Fx_Index(&instance, 16, 4, 4U)');
  }
};

/** Contract of the guarded arithmetic: both bounds, non-finite values, zero divisor, first fault kept. */
export const arithmeticContract = (helpers: readonly string[], newOperators = false): SMTestOperation => {
  // SM_Saturate takes finite values only.
  const nonFinite = helpers.some((helper) => helper !== 'SM_Saturate' && !helper.startsWith('SM_Fx_'));
  const rows: string[] = [
    'ADIA_Instance_t instance;',
    ...(nonFinite ? [
      'volatile double huge_value = HUGE_VAL;',
      'double not_a_number;',
      'not_a_number = huge_value - huge_value;',
    ] : []),
    '(void)memset(&instance, 0, sizeof(instance));',
  ];
  const expect = (value: string, call: string, fault: boolean): void => {
    rows.push(
      'instance.error_status = SM_ERR_NONE;',
      `ADIA_AssertDouble(${value}, ${call}, 0.0, "guarded result", __FILE__, (unsigned long)__LINE__);`,
      `ADIA_AssertU32((uint32_t)${fault ? 'SM_ERR_ARITHMETIC' : 'SM_ERR_NONE'}, (uint32_t)instance.error_status, "guarded error", __FILE__, (unsigned long)__LINE__);`,
    );
  };
  const division = (name: string, result: string): void => {
    if (!helpers.includes(name)) return;
    expect(result, `${name}(&instance, 7.0, 2.0)`, false);
    expect('0.0', `${name}(&instance, 1.0, 0.0)`, true);
    rows.push(
      'instance.error_status = SM_ERR_TIMING;',
      `(void)${name}(&instance, 1.0, 0.0);`,
      'ADIA_AssertU32((uint32_t)SM_ERR_TIMING, (uint32_t)instance.error_status, "first fault kept", __FILE__, (unsigned long)__LINE__);',
    );
  };
  division('SM_Div', '3.5');
  division('SM_IDiv', '3.0');
  division('SM_Rem', '1.0');
  if (helpers.includes('SM_Index')) {
    // Both ends of the array, what truncates into it, and everything outside.
    const indexed = (value: number, call: string, fault: boolean): void => {
      rows.push(
        'instance.error_status = SM_ERR_NONE;',
        `ADIA_AssertU32(${value}U, ${call}, "element index", __FILE__, (unsigned long)__LINE__);`,
        `ADIA_AssertU32((uint32_t)${fault ? 'SM_ERR_INDEX' : 'SM_ERR_NONE'}, (uint32_t)instance.error_status, "index error", __FILE__, (unsigned long)__LINE__);`,
      );
    };
    for (const [value, result, fault] of [['0.0', 0, false], ['3.0', 3, false], ['3.5', 3, false], ['-0.5', 0, false],
      ['4.0', 0, true], ['-1.0', 0, true], ['not_a_number', 0, true], ['huge_value', 0, true]] as const) {
      indexed(result, `SM_Index(&instance, ${value}, 4U)`, fault);
    }
    rows.push(
      'instance.error_status = SM_ERR_TIMING;',
      '(void)SM_Index(&instance, 4.0, 4U);',
      'ADIA_AssertU32((uint32_t)SM_ERR_TIMING, (uint32_t)instance.error_status, "first fault kept", __FILE__, (unsigned long)__LINE__);',
    );
  }
  if (helpers.includes('SM_Range')) {
    const ranged = (value: string, call: string, fault: boolean): void => {
      rows.push(
        'instance.error_status = SM_ERR_NONE;',
        `ADIA_AssertDouble(${value}, ${call}, 0.0, "range result", __FILE__, (unsigned long)__LINE__);`,
        `ADIA_AssertU32((uint32_t)${fault ? 'SM_ERR_RANGE' : 'SM_ERR_NONE'}, (uint32_t)instance.error_status, "range error", __FILE__, (unsigned long)__LINE__);`,
      );
    };
    for (const [value, fault] of [['2.0', false], ['-1.0', false], ['4.0', false], ['-2.0', true], ['5.0', true]] as const) {
      ranged(fault ? '7.0' : value, `SM_Range(&instance, ${value}, -1.0, 4.0, 7.0)`, fault);
    }
    rows.push(
      'instance.error_status = SM_ERR_TIMING;',
      'ADIA_AssertDouble(7.0, SM_Range(&instance, 2.0, -1.0, 4.0, 7.0), 0.0, "kept value", __FILE__, (unsigned long)__LINE__);',
      'ADIA_AssertU32((uint32_t)SM_ERR_TIMING, (uint32_t)instance.error_status, "first fault kept", __FILE__, (unsigned long)__LINE__);',
    );
  }
  if (helpers.includes('SM_Coerce_Integer')) {
    for (const fault of [false, true]) {
      const flag = fault ? 'true' : 'false';
      const call = (value: string) => `SM_Coerce_Integer(&instance, ${value}, -10.0, 10.0, ${flag})`;
      expect('2.0', call('2.0'), false);
      expect(fault ? '0.0' : '-10.0', call('-11.0'), fault);
      expect(fault ? '0.0' : '10.0', call('11.0'), fault);
    }
    expect('0.0', 'SM_Coerce_Integer(&instance, huge_value, -10.0, 10.0, false)', true);
    expect('0.0', 'SM_Coerce_Integer(&instance, not_a_number, -10.0, 10.0, false)', true);
  }
  if (helpers.includes('SM_Coerce_Real')) {
    for (const fault of [false, true]) {
      const flag = fault ? 'true' : 'false';
      const call = (value: string, single = 'true') => `SM_Coerce_Real(&instance, ${value}, ${single}, ${flag})`;
      expect('2.0', call('2.0'), false);
      expect(fault ? '0.0' : '(double)FLT_MAX', call('1.0e39'), fault);
      expect(fault ? '0.0' : '-(double)FLT_MAX', call('-1.0e39'), fault);
      expect('1.0e39', call('1.0e39', 'false'), false);
    }
    expect('0.0', 'SM_Coerce_Real(&instance, huge_value, false, false)', true);
    expect('0.0', 'SM_Coerce_Real(&instance, not_a_number, true, false)', true);
  }
  fixedContract(helpers, expect, rows);
  // min, max, round and saturation cannot fault: each side of their decisions.
  const isNaN = (call: string): void => {
    rows.push(`ADIA_AssertU32(1U, (uint32_t)(${call} != ${call}), "a NaN operand gives NaN", __FILE__, (unsigned long)__LINE__);`);
  };
  if (helpers.includes('SM_Min')) {
    expect('1.0', 'SM_Min(1.0, 2.0)', false);
    expect('1.0', 'SM_Min(2.0, 1.0)', false);
    isNaN('SM_Min(not_a_number, 1.0)');
  }
  if (helpers.includes('SM_Max')) {
    expect('2.0', 'SM_Max(2.0, 1.0)', false);
    expect('2.0', 'SM_Max(1.0, 2.0)', false);
    isNaN('SM_Max(not_a_number, 1.0)');
  }
  if (helpers.includes('SM_Round')) {
    expect('3.0', 'SM_Round(2.5)', false);
    expect('-3.0', 'SM_Round(-2.5)', false);
    expect('2.0', 'SM_Round(2.25)', false);
    isNaN('SM_Round(not_a_number)');
  }
  if (helpers.includes('SM_Saturate')) {
    expect('2.0', 'SM_Saturate(2.0, -10.0, 10.0)', false);
    expect('-10.0', 'SM_Saturate(-11.0, -10.0, 10.0)', false);
    expect('10.0', 'SM_Saturate(11.0, -10.0, 10.0)', false);
  }
  // A second fault does not overwrite the first (the division helpers check this themselves).
  const coerce = helpers.find((helper) => helper === 'SM_Coerce_Integer' || helper === 'SM_Coerce_Real');
  if (newOperators && coerce !== undefined && !helpers.some((helper) => ['SM_Div', 'SM_IDiv', 'SM_Rem'].includes(helper))) {
    rows.push(
      'instance.error_status = SM_ERR_TIMING;',
      `(void)${coerce}(&instance, not_a_number, ${coerce === 'SM_Coerce_Integer' ? '-10.0, 10.0, false' : 'false, false'});`,
      'ADIA_AssertU32((uint32_t)SM_ERR_TIMING, (uint32_t)instance.error_status, "first fault kept", __FILE__, (unsigned long)__LINE__);',
    );
  }
  return code([], ...rows);
};

/** I/O mapping: raw inputs reach their variables, variables reach their channels, a fault writes the safe values. */
export const ioContract = (ir: SemanticModel): SMTestOperation => {
  const reads = ir.ioMappings.filter((mapping) => mapping.direction === 'read');
  const writes = ir.ioMappings.filter((mapping) => mapping.direction === 'write');
  const rows: Array<string | false> = [
    'ADIA_Instance_t instance;',
    writes.length > 0 && 'size_t call_index;',
    writes.length > 0 && 'const MCAL_TestCall *call;',
    '(void)SM_Init(&instance);',
  ];
  const lastWrite = (channel: string, value: string, label: string): void => {
    rows.push(
      'call = NULL;',
      'for (call_index = 0U; call_index < MCAL_TestCount(); ++call_index) {',
      `    if ((MCAL_TestCallAt(call_index)->kind == MCAL_CALL_DIO_WRITE) && (MCAL_TestCallAt(call_index)->channel == (uint32_t)${channel})) {`,
      '        call = MCAL_TestCallAt(call_index);',
      '    }',
      '}',
      `ADIA_AssertBool(true, call != NULL, "${label} written", __FILE__, (unsigned long)__LINE__);`,
      'if (call != NULL) {',
      `    ADIA_AssertDouble(${value}, call->value, 0.001, "${label}", __FILE__, (unsigned long)__LINE__);`,
      '}',
    );
  };
  // Every input at both ends of a wide range, including non-finite values: an error, if any, is latched.
  for (const raw of ['0.0', '1.0', '-1.0', '1.0e30', 'HUGE_VAL']) {
    for (const mapping of reads) {
      const variable = ir.variables[mapping.variableId];
      const wide = variable.type === 'float' || variable.type === 'double';
      if (mapping.conversionExpression === null && mapping.channelDataType !== 'bool' && !wide) continue;
      rows.push(`MCAL_SetChannelInputDouble(${cMcalChannelMacro(mapping.channelId)}, ${raw});`);
    }
    rows.push(
      '(void)SM_Init(&instance);',
      'if (SM_ReadInputs(&instance) != SM_ERR_NONE) {',
      '    ADIA_AssertBool(true, instance.fault_latched, "input fault latched", __FILE__, (unsigned long)__LINE__);',
      '}',
      '(void)SM_Sync_IO(&instance);',
    );
  }
  rows.push('MCAL_TestReset();', '(void)SM_Init(&instance);');
  for (const mapping of reads) {
    if (mapping.conversionExpression !== null) continue;
    const variable = ir.variables[mapping.variableId];
    const member = `instance.data.${variable.cName ?? cDataMemberName(variable.id)}`;
    const channel = cMcalChannelMacro(mapping.channelId);
    rows.push(
      mapping.channelDataType === 'bool' ? `MCAL_SetChannelInputBool(${channel}, true);` : `MCAL_SetChannelInputDouble(${channel}, 1.0);`,
      '(void)SM_ReadInputs(&instance);',
      `ADIA_AssertDouble(1.0, (double)${member}, 0.0, "input mapping", __FILE__, (unsigned long)__LINE__);`,
    );
  }
  for (const mapping of writes) {
    if (mapping.conversionExpression !== null) continue;
    const variable = ir.variables[mapping.variableId];
    const member = `instance.data.${variable.cName ?? cDataMemberName(variable.id)}`;
    rows.push(
      'MCAL_TestReset();',
      '(void)SM_Init(&instance);',
      variable.type === 'bool' ? `${member} = true;` : `${member} = 1;`,
      '(void)SM_WriteOutputs(&instance);',
    );
    lastWrite(cMcalChannelMacro(mapping.channelId), '1.0', 'output mapping');
  }
  if (writes.length > 0) {
    rows.push(
      'MCAL_TestReset();',
      '(void)SM_Init(&instance);',
      '(void)SM_Step(&instance, SM_TICK_MAX_MS + 1U);',
    );
    for (const mapping of writes) {
      const safe = mapping.safeValue === null ? 0 : Number(mapping.safeValue);
      lastWrite(cMcalChannelMacro(mapping.channelId), Number.isInteger(safe) ? `${safe}.0` : `${safe}`, 'safe output');
    }
  }
  return code([], ...rows);
};

// ---- conditions of guards -------------------------------------------------------------------------------------------

const atomsOf = (node: ExpressionNode, out: ExpressionNode[] = []): ExpressionNode[] => {
  if (node.kind === 'binary' && (node.operator === '&&' || node.operator === '||')) {
    atomsOf(node.left, out);
    atomsOf(node.right, out);
  } else if (node.kind === 'unary' && node.operator === '!') {
    atomsOf(node.operand, out);
  } else if (node.kind !== 'literal') {
    out.push(node);
  }
  return out;
};

export type Assignment = ReadonlyArray<[string, number | boolean]>;

/**
 * For every condition of a compound guard, two assignments that differ in that condition only and change the value of
 * the guard (unique-cause independence pair). Conditions without such a pair among the candidates are left out.
 */
export const independencePairs = (
  ir: SemanticModel,
  transition: SemanticTransition,
  assignments: readonly Assignment[],
): Assignment[] => {
  const atoms = atomsOf(transition.guard);
  if (atoms.length < 2) return [];
  const runtime = createRuntime(ir);
  const initial = copyData(createRuntime(ir).data);
  // Temporal operators read the timer of the source state.
  const stateId = ir.states[transition.sourceStateId] === undefined ? undefined : transition.sourceStateId;
  const rows = assignments.flatMap((assignment) => {
    runtime.data = { ...initial };
    assignment.forEach(([reference, value]) => writeData(runtime.data, reference, value));
    try {
      return [{
        assignment,
        values: atoms.map((atom) => Boolean(evaluateExpression(runtime, atom, stateId))),
        decision: Boolean(evaluateExpression(runtime, transition.guard, stateId)),
      }];
    } catch {
      return [];
    }
  });
  const chosen = new Set<Assignment>();
  atoms.slice(0, CONDITION_LIMIT).forEach((_, index) => {
    const seen = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      const others = row.values.map((value, k) => (k === index ? '*' : value ? '1' : '0')).join('');
      const partner = seen.get(`${others}:${String(!row.values[index])}`);
      if (partner !== undefined && partner.decision !== row.decision) {
        chosen.add(partner.assignment);
        chosen.add(row.assignment);
        return;
      }
      seen.set(`${others}:${String(row.values[index])}`, row);
    }
  });
  return [...chosen];
};

// ---- history memory -------------------------------------------------------------------------------------------------

/** History memory contents to restore from: nothing remembered, or one remembered substate (with its path). */
export const historyPatterns = (ir: SemanticModel, junctionId: string): SMTestOperation[][] => {
  const junction = ir.junctions[junctionId];
  const layer = ir.layers[junction.layerId];
  if (junction.kind === 'history') {
    if (layer.decomposition !== 'OR' || layer.activeSlot === null) return [];
    return [null, ...layer.children].slice(0, HISTORY_PATTERN_LIMIT)
      .map((stateId) => [{ kind: 'set-history', slot: layer.activeSlot!, stateId }]);
  }
  const inLayer = (stateId: string): boolean => {
    let current = ir.layers[ir.states[stateId].layerId];
    while (current.id !== layer.id && current.parentStateId !== null) {
      current = ir.layers[ir.states[current.parentStateId].layerId];
    }
    return current.id === layer.id;
  };
  const states = Object.values(ir.states).filter((state) => inLayer(state.id))
    .sort((a, b) => a.activityIndex - b.activityIndex);
  const clear = states.map((state): SMTestOperation =>
    ({ kind: 'set-deep-history', layerId: layer.id, stateId: state.id, active: false }));
  const remember = (stateId: string): SMTestOperation[] => {
    const path = new Set([stateId, ...ir.states[stateId].ancestorStateIds]);
    return states.filter((state) => path.has(state.id)).map((state) =>
      ({ kind: 'set-deep-history', layerId: layer.id, stateId: state.id, active: true }));
  };
  return [clear, ...states.slice(0, HISTORY_PATTERN_LIMIT - 1).map((state) => [...clear, ...remember(state.id)])];
};

export type DrivePlannerType = ReturnType<typeof createDrivePlanner>;
