import { describe, expect, it } from 'vitest';
import { generateMISRACCode } from './stateMachineCodeGenerator';
import {
  historyFixture,
  interpreterFixture,
  nestedAndFixture,
  parallelHistoryFixture,
} from './stateMachine/smFixtures';

const generated = (
  model: Parameters<typeof generateMISRACCode>[0],
  name: string,
): string => {
  const result = generateMISRACCode(model);
  expect(result.errors).toEqual([]);
  return result.files.find((file) => file.name === name)!.content;
};

describe('StateMachineCodeGenerator structured backend remediation', () => {
  it('uses the semantic active-slot allocation for layer constants', () => {
    const config = generated(nestedAndFixture(), 'sm_config.h');
    expect(config).toContain('#define SM_LYR_ROOT_IDX 0U');
    expect(config).toContain('#define SM_LYR_PARALLEL_IDX 1U');
    expect(config).toContain('#define SM_NUM_ACTIVE_SLOTS 1U');
  });

  it('emits deterministic transition priority order', () => {
    const core = generated(
      interpreterFixture('transition-priority'),
      'sm_core.c',
    );
    const fnStart = core.indexOf('static void SM_Execute_State_1(ADIA_Instance_t *instance)\n{');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = core.indexOf('\n}\n', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const body = core.slice(fnStart, fnEnd);
    expect(body).toContain('instance->active_states[0U] = SM_ST_C;');
    expect(body).not.toContain('instance->active_states[0U] = SM_ST_B;');
  });

  it('distinguishes external self-transition and internal action-only code', () => {
    const external = generated(interpreterFixture('external-self'), 'sm_core.c');
    expect(external).toContain('SM_Exit_State_1(instance);');
    expect(external).toContain('SM_ST_A_Entry(instance);');

    const internal = generated(interpreterFixture('internal-action'), 'sm_core.c');
    expect(internal).toContain(
      'double sm_value = SM_Coerce_Real(instance, (double)(((double)(instance->data.counter) + (double)(1.0))), false, false);',
    );
    const action = internal.indexOf('instance->data.counter =');
    expect(internal.slice(Math.max(0, action - 300), action)).not.toContain(
      'SM_Exit_State_1(instance);',
    );
  });

  it('renders explicit shallow and deep history storage and restoration', () => {
    const shallow = generated(historyFixture('shallow'), 'sm_core.c');
    const deep = generated(historyFixture('deep'), 'sm_core.c');
    expect(shallow).toContain('instance->history_states[');
    expect(shallow).toContain('SM_Enter_Layer_Default');
    expect(deep).toContain('instance->deep_history[');
    expect(deep).toContain('SM_Restore_State_');
  });

  it('enters AND children forward and exits them in reverse priority', () => {
    const core = generated(
      parallelHistoryFixture('parallel-parent-exit'),
      'sm_core.c',
    );
    // One exit function per state; the region layer calls them in reverse priority.
    const index = (name: string): number => Number(
      new RegExp(`#define SM_ST_${name}_IDX (\\d+)U`).exec(generated(
        parallelHistoryFixture('parallel-parent-exit'), 'sm_config.h'))![1]);
    const exitLayer = core.search(
      new RegExp(`static void SM_Exit_Layer_\\d+\\(ADIA_Instance_t \\*instance\\)\\n\\{\\n(?:    .*\\n)*?    SM_Exit_State_${index('R3')}\\(instance\\);`));
    expect(exitLayer).toBeGreaterThan(-1);
    const exitR3 = core.indexOf(`SM_Exit_State_${index('R3')}(instance);`, exitLayer);
    const exitR2 = core.indexOf(`SM_Exit_State_${index('R2')}(instance);`, exitLayer);
    const exitR1 = core.indexOf(`SM_Exit_State_${index('R1')}(instance);`, exitLayer);
    expect(exitR3).toBeGreaterThan(-1);

    // Entry: one function per region state, called in priority order by the region layer.
    expect(core).toMatch(new RegExp(['R1', 'R2', 'R3']
      .map((name) => `    SM_Enter_Deep_${index(name)}\\(instance\\);\\n`).join('')));
    expect(exitR3).toBeLessThan(exitR2);
    expect(exitR2).toBeLessThan(exitR1);
  });

  it('clears active slots, timers, activity, deep history, and error on reset', () => {
    const core = generated(historyFixture('deep'), 'sm_core.c');
    const reset = core.slice(core.indexOf('SM_Error_t SM_Reset'));
    expect(reset).toContain('instance->active_states[slot_index] = SM_NODE_INVALID;');
    expect(reset).toContain('instance->history_states[slot_index] = SM_NODE_INVALID;');
    expect(reset).toContain('instance->deep_history[layer_index][state_index] = false;');
    expect(reset).toContain('instance->state_active[state_index] = false;');
    expect(reset).toContain('instance->state_timers[state_index] = 0U;');
    expect(reset).toContain('instance->error_status = SM_ERR_NONE;');
  });

  it('keeps MCAL declarations visible and Sync_IO as a compatibility wrapper', () => {
    const mcal = generated(nestedAndFixture(), 'mcal_dio.h');
    const core = generated(nestedAndFixture(), 'sm_core.c');
    expect(mcal).toContain('bool MCAL_Dio_ReadChannel(uint32_t channel);');
    expect(mcal).toContain('void MCAL_Dio_WriteChannel(uint32_t channel, bool level);');
    expect(mcal).toContain('void MCAL_ApplySafeOutputs(void);');
    expect(mcal).toContain('void MCAL_Watchdog_Kick(void);');
    expect(core).toContain('SM_Error_t error = SM_ReadInputs(instance);');
    expect(core).toContain('error = SM_WriteOutputs(instance);');
  });

  it('contains no terminal-driven reset or generated-text repair markers', () => {
    const core = generated(
      parallelHistoryFixture('parallel-terminal'),
      'sm_core.c',
    );
    expect(core).not.toContain('Terminal / End State: auto-reset');
    expect(core).not.toContain('Syntactic Auto-Repair');
    expect(core).not.toMatch(/SM_Is_Terminal_State[\s\S]*SM_Reset/);
  });
});
