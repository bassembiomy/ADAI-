import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildSemanticModel } from './smSemanticBuilder';
import { compileAndRunCTrace, runInterpreterTrace, toObservableTrace } from './smCHarness';
import { front, generate } from './smChartTestKit';
import { historyFixture } from './smFixtures';
import { deepHistoryEntries } from './smSemanticModel';
import type { StateMachineModelV5 } from './smModel';

/** The deep history memory holds what a deep history junction can restore, and nothing else. */

const KEYS = ['tickMs', 'safetyMode', 'states', 'junctions', 'transitions', 'variables', 'layers', 'functions', 'enumTypes'];
const chartOf = (file: string): StateMachineModelV5 => {
  const project = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  return { schemaVersion: 5, ...Object.fromEntries(KEYS.map((key) => [key, project[key]])) } as StateMachineModelV5;
};
const filesOf = (model: StateMachineModelV5) =>
  generate(model as never, { includeVerificationPackage: false }).files.filter((file) => /\.[ch]$/.test(file.name));
const textOf = (model: StateMachineModelV5): string => filesOf(model).map((file) => file.content).join('\n');
const irOf = (model: StateMachineModelV5) => {
  const built = buildSemanticModel(model);
  if (built.ir === undefined) throw new Error(JSON.stringify(built.diagnostics));
  return built.ir;
};

/** Two deep history junctions, one inside the other: the parallel regions are remembered by both layers. */
const nestedDeep = (): StateMachineModelV5 => {
  const model = structuredClone(historyFixture('deep'));
  const regions = model.layers.find((layer) => layer.id === 'parallel_regions')!;
  const workspace = model.layers.find((layer) => layer.id === 'workspace_children')!;
  model.junctions.push({ ...model.junctions[0], id: 'inner_history', name: 'inner_history', parentId: 'parent_a' });
  regions.junctionIds.push('inner_history');
  // Within the workspace: back to parent_b, so that select_a enters parent_a again by its own history.
  model.transitions.push({
    ...model.transitions.find((transition) => transition.id === 'select_a')!,
    id: 'select_b', sourceId: 'parent_a', targetId: 'parent_b', condition: 'go',
  });
  workspace.transitionIds.push('select_b');
  return model;
};

describe('deep history memory', () => {
  it('one entry for each state below the layer with the junction, each state before its substates', () => {
    const ir = irOf(historyFixture('deep'));
    const entries = deepHistoryEntries(ir);
    expect(new Set(entries.map((entry) => entry.layerId))).toEqual(new Set(['workspace_children']));
    expect(entries.map((entry) => entry.stateId).sort()).toEqual(
      Object.keys(ir.states).filter((id) => id !== 'workspace' && id !== 'outside').sort());
    entries.forEach((entry, place) => {
      const { parentStateId } = ir.states[entry.stateId];
      const parent = entries.findIndex((candidate) => candidate.stateId === parentStateId);
      if (parentStateId !== 'workspace') expect(parent).toBeGreaterThan(-1);
      expect(parent).toBeLessThan(place);
    });
  });

  it('a chart with shallow history only has no deep history memory', () => {
    const text = textOf(historyFixture('shallow'));
    expect(text).toContain('history_states');
    expect(text).not.toMatch(/deep_history|DEEP_HISTORY|SetDeepHistory/);
  });

  it('the safety check has no loop over the deep history: a state outside the layer has no place in it', () => {
    const files = generate(historyFixture('deep') as never, { includeVerificationPackage: false }).files;
    const text = (name: string): string => files.find((file) => file.name.endsWith(name))!.content;
    expect(text('sm_config.h')).toContain('#define SM_NUM_DEEP_HISTORY 10U');
    expect(text('sm_config.h')).toContain('bool deep_history[SM_NUM_DEEP_HISTORY];');
    expect(text('sm_safety.c')).not.toContain('deep_history');
  });

  it('SM500: the memory is a small part of what it was', () => {
    const entries = deepHistoryEntries(front(chartOf('SM500_Showcase.adia') as never).ir!);
    // 160 layers x 501 states before.
    expect(entries.length).toBeLessThan(1000);
    expect(entries.length).toBeGreaterThan(0);
  }, 60_000);

  it('a junction inside a remembered layer: the compiled C restores what the simulation restores', () => {
    const model = nestedDeep();
    const ir = irOf(model);
    const entries = deepHistoryEntries(ir);
    expect(new Set(entries.map((entry) => entry.layerId)).size).toBe(2);
    const inputs = [
      { select_a: true }, { advance_nested: true, advance_left: true, advance_right: true }, { go: true },
      { select_a: true }, {}, { leave: true }, { go: true }, {}, { advance_left: true }, { leave: true }, { go: true }, {},
    ];
    const steps = inputs.map((input) => ({
      kind: 'step' as const,
      inputs: { select_a: false, advance_nested: false, advance_left: false, advance_right: false, leave: false, go: false, ...input },
    }));
    const fixture = { name: 'nested-deep-history' as never, model, steps };
    const simulated = toObservableTrace(ir, runInterpreterTrace(fixture));
    expect(compileAndRunCTrace(fixture).map(({ xBridgesFaults: _, ...frame }) => frame)).toEqual(simulated);
    // The scenario really restores: the remembered memory is not empty when the workspace is entered again.
    for (const layerId of ['workspace_children', 'parallel_regions']) {
      expect(simulated.some((frame) => (frame.history[`${layerId}:deep`] ?? '[]').includes('parallel_left_previous'))).toBe(true);
    }
    // One restore function for both memories: each caller gives the place of the state in its own memory.
    const core = filesOf(model).find((file) => file.name.endsWith('sm_core.c'))!.content;
    expect(core).toContain('uint32_t first_entry)');
  }, 60_000);
});
