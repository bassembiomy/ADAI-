/**
 * Planner-owned acceptance tests - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-stateflow-remaining-features.md (WP-0, rules 1, 2 and 4).
 */
import { describe, expect, it } from 'vitest';
import { L, M, S, T, V, front } from './smChartTestKit';
import { triggerlessCorpus } from './smEventTriggersAcceptanceCorpus';
import { SM_FEATURES, requiredFeaturesOf, withRequiredFeatures } from './smFeatures';

const chart = (condition: string, extra: Record<string, unknown> = {}) => M(
  [S('A', { autostart: true }), S('B')], [T('t', 'A', 'B', { condition, ...extra })], [V('x')], [L('root', null, 'OR', ['A', 'B'])]);

describe('FT-1 a chart names the new features it needs', () => {
  it('no corpus chart needs one, and it is stored without the field', () => {
    for (const { name, model } of triggerlessCorpus()) {
      expect(requiredFeaturesOf(model as never), name).toEqual([]);
      expect(withRequiredFeatures(model as never), name).toBe(model);
    }
  });

  const uses: Array<[string, unknown, string[]]> = [
    ['before', chart('before(3, tick)'), ['temporal-operators']],
    ['after with a unit in the panel', chart('', { type: 'after', afterTicks: 20, temporalUnit: 'msec' }), ['temporal-operators']],
    ['in', chart('in(A)'), ['state-queries']],
    ['hasChanged', chart('hasChanged(x)'), ['change-detection']],
    ['min', chart('min(x, 2) > 1'), ['math-functions']],
    ['two of them, sorted', chart('min(x, 2) > 1 && before(3, tick)'), ['math-functions', 'temporal-operators']],
    ['the old functions and after(n) need none', chart('abs(x) > 1', { type: 'and', afterTicks: 2 }), []],
    ['a variable of that name needs none', { ...chart('min > 1'), variables: [V('min')] }, []],
  ];
  it.each(uses)('%s', (_name, model, features) => {
    expect(requiredFeaturesOf(model as never)).toEqual(features);
    const stored = withRequiredFeatures(model as never) as { requiredFeatures?: string[] };
    expect(stored.requiredFeatures).toEqual(features.length > 0 ? features : undefined);
    expect('requiredFeatures' in stored).toBe(features.length > 0);
  });

  it('the field goes away when the chart no longer uses the feature', () => {
    expect('requiredFeatures' in withRequiredFeatures({ ...chart('x > 1'), requiredFeatures: ['state-queries'] } as never)).toBe(false);
  });
});

describe('FT-2 a chart of a newer ADIA is refused, not run without the feature', () => {
  it('names the unknown feature', () => {
    const { ir, errors } = front({ ...chart('x > 1'), requiredFeatures: ['quantum-states'] });
    expect(ir).toBeUndefined();
    expect(errors).toHaveLength(1);
    expect(errors[0].id).toBe('FEATURE_NOT_SUPPORTED');
    expect(errors[0].message).toMatch(/quantum-states/);
  });
  it('known ones are accepted', () => {
    expect(front({ ...chart('before(3, tick)'), requiredFeatures: ['temporal-operators'] }).errors).toEqual([]);
  });
});

describe('FT-3 every consumer of a chart has a decision for every feature', () => {
  it('supported, or refused with a message', () => {
    const consumers = ['simulation', 'c', 'autosar', 'hil', 'hmiRuntime', 'vlab', 'trmSim', 'sysmlv2Text', 'report', 'scope'];
    expect(Object.keys(SM_FEATURES).sort()).toEqual(['arrays', 'change-detection', 'condition-actions', 'data-scope', 'enumerations', 'fixed-point', 'graphical-functions', 'math-functions', 'send', 'state-event-actions', 'state-queries', 'temporal-operators', 'truth-tables']);
    for (const [id, feature] of Object.entries(SM_FEATURES)) {
      expect(feature.name.length, id).toBeGreaterThan(3);
      expect(Object.keys(feature.consumers).sort(), id).toEqual([...consumers].sort());
      for (const decision of Object.values(feature.consumers)) expect(decision === 'supported' || decision.length > 15, id).toBe(true);
      expect([feature.consumers.simulation, feature.consumers.c], id).toEqual(['supported', 'supported']);
    }
  });
});
