/**
 * Acceptance tests (written by the planner) for the Stateflow-style transition view helpers.
 * The executor implements src/utils/stateMachine/transitionView.ts so these pass; it must not edit this file.
 *
 * Conventions: Rect = { x, y, width, height } with (x, y) the TOP-LEFT corner.
 * BorderAnchor = { side, t }, t in [0, 1] measured left→right on top/bottom sides and top→bottom on left/right sides.
 * The transition path is the quadratic Bezier B(t) = (1-t)^2 sp + 2(1-t)t cp + t^2 tp.
 */
import { describe, it, expect } from 'vitest';
import {
  anchorPoint,
  nearestBorderAnchor,
  quadPoint,
  quadTangent,
  arrowHead,
  labelPosition,
  labelOffsetFromDrop,
  orderBadgePosition,
  formatTransitionLabel,
  executionOrderRank,
  triggerLabelText,
  parseTransitionLabel,
} from './transitionView';
import type { TransitionData } from '../../types/sm_types';

const rect = { x: 100, y: 50, width: 200, height: 100 };

describe('border anchors (endpoints slide along the state border)', () => {
  it('places an anchor on each side of the state rectangle', () => {
    expect(anchorPoint(rect, { side: 'top', t: 0.5 })).toEqual({ x: 200, y: 50 });
    expect(anchorPoint(rect, { side: 'bottom', t: 0.25 })).toEqual({ x: 150, y: 150 });
    expect(anchorPoint(rect, { side: 'left', t: 0 })).toEqual({ x: 100, y: 50 });
    expect(anchorPoint(rect, { side: 'right', t: 1 })).toEqual({ x: 300, y: 150 });
  });

  it('clamps t into [0, 1]', () => {
    expect(anchorPoint(rect, { side: 'top', t: 2 })).toEqual({ x: 300, y: 50 });
    expect(anchorPoint(rect, { side: 'left', t: -1 })).toEqual({ x: 100, y: 50 });
  });

  it('snaps a dragged point to the nearest side and position on the border', () => {
    expect(nearestBorderAnchor(rect, { x: 150, y: 40 })).toEqual({ side: 'top', t: 0.25 });
    expect(nearestBorderAnchor(rect, { x: 310, y: 75 })).toEqual({ side: 'right', t: 0.25 });
    expect(nearestBorderAnchor(rect, { x: 250, y: 140 })).toEqual({ side: 'bottom', t: 0.75 });
    // Point inside the rect, closest to the left side.
    expect(nearestBorderAnchor(rect, { x: 105, y: 100 })).toEqual({ side: 'left', t: 0.5 });
  });

  it('anchors survive moving the state: same anchor, moved rect, moved point', () => {
    const a = nearestBorderAnchor(rect, { x: 200, y: 160 });
    const moved = { ...rect, x: rect.x + 40, y: rect.y - 10 };
    expect(anchorPoint(moved, a)).toEqual({ x: 240, y: 140 });
  });
});

describe('curve helpers', () => {
  const sp = { x: 0, y: 0 };
  const cp = { x: 50, y: -50 };
  const tp = { x: 100, y: 0 };

  it('evaluates the quadratic Bezier', () => {
    expect(quadPoint(sp, cp, tp, 0)).toEqual(sp);
    expect(quadPoint(sp, cp, tp, 1)).toEqual(tp);
    const m = quadPoint(sp, cp, tp, 0.5);
    expect(m.x).toBeCloseTo(50);
    expect(m.y).toBeCloseTo(-25);
  });

  it('gives the derivative as tangent', () => {
    const t1 = quadTangent(sp, cp, tp, 1); // 2 (tp - cp)
    expect(t1.x).toBeCloseTo(100);
    expect(t1.y).toBeCloseTo(100);
  });
});

describe('arrowhead follows the curve tangent at the target (not the chord)', () => {
  it('points along tp - cp on a curved transition', () => {
    const sp = { x: 0, y: 0 };
    const cp = { x: 50, y: -50 };
    const tp = { x: 100, y: 0 };
    const [tip, left, right] = arrowHead(sp, cp, tp, 10, 4);
    expect(tip).toEqual(tp);
    // Base centre is 10 px back along the unit tangent (1,1)/√2.
    const baseX = (left.x + right.x) / 2;
    const baseY = (left.y + right.y) / 2;
    expect(baseX).toBeCloseTo(100 - 10 / Math.SQRT2);
    expect(baseY).toBeCloseTo(0 - 10 / Math.SQRT2);
    expect(Math.hypot(left.x - right.x, left.y - right.y)).toBeCloseTo(8);
  });

  it('falls back to the chord when cp coincides with tp', () => {
    const [tip, left, right] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 0 }, 10, 4);
    expect(tip).toEqual({ x: 100, y: 0 });
    expect((left.x + right.x) / 2).toBeCloseTo(90);
    expect((left.y + right.y) / 2).toBeCloseTo(0);
  });
});

describe('label placement (plain text beside the curve, draggable)', () => {
  const sp = { x: 0, y: 100 };
  const tp = { x: 200, y: 100 };

  it('places the default label above a straight left-to-right transition', () => {
    const cp = { x: 100, y: 100 };
    const p = labelPosition(sp, cp, tp, undefined, 10);
    expect(p.x).toBeCloseTo(100);
    expect(p.y).toBeCloseTo(90);
  });

  it('places the default label on the outer (convex) side of a bowed curve', () => {
    const below = labelPosition(sp, { x: 100, y: 200 }, tp, undefined, 10);
    expect(below.y).toBeGreaterThan(150); // B(0.5).y = 150, label further out below it
    const above = labelPosition(sp, { x: 100, y: 0 }, tp, undefined, 10);
    expect(above.y).toBeLessThan(50); // B(0.5).y = 50
  });

  it('stores a dragged label as an offset from the curve midpoint, so it follows the transition', () => {
    const cp = { x: 100, y: 100 };
    const offset = labelOffsetFromDrop(sp, cp, tp, { x: 130, y: 60 });
    expect(offset).toEqual({ x: 30, y: -40 });
    expect(labelPosition(sp, cp, tp, offset)).toEqual({ x: 130, y: 60 });
    // Move both states 50 px right: label moves with the midpoint.
    const moved = labelPosition({ x: 50, y: 100 }, { x: 150, y: 100 }, { x: 250, y: 100 }, offset);
    expect(moved).toEqual({ x: 180, y: 60 });
  });

  it('puts the execution-order number near the source end of the transition', () => {
    const cp = { x: 100, y: 100 };
    const p = orderBadgePosition(sp, cp, tp, 8);
    expect(p.x).toBeLessThan(50);
    expect(p.x).toBeGreaterThan(0);
    expect(p.y).toBeCloseTo(92);
  });
});

describe('Stateflow label text: event[guard] then /action', () => {
  const base = { type: 'condition' as const, afterTicks: null, condition: '', action: '' };

  it('formats event, guard and action', () => {
    expect(formatTransitionLabel({ ...base, triggerText: 'evStart', condition: 'speed > 3', action: 'x = 1' }))
      .toEqual(['evStart[speed > 3]', '/x = 1']);
  });

  it('omits an empty or always-true guard', () => {
    expect(formatTransitionLabel({ ...base, triggerText: 'evStop', condition: 'true' })).toEqual(['evStop']);
    expect(formatTransitionLabel({ ...base, condition: '  ' , action: 'y++' })).toEqual(['/y++']);
  });

  it('renders temporal transitions as after(n)', () => {
    expect(formatTransitionLabel({ ...base, type: 'after', afterTicks: 5 })).toEqual(['after(5)']);
    expect(formatTransitionLabel({ ...base, type: 'and', afterTicks: 5, condition: 'a' })).toEqual(['after(5)[a]']);
    expect(formatTransitionLabel({ ...base, type: 'or', afterTicks: 5, condition: 'a' })).toEqual(['[a] || after(5)']);
  });

  it('marks local (internal) transitions', () => {
    expect(formatTransitionLabel({ ...base, isInternal: true, condition: 'c' })).toEqual(['«local» [c]']);
  });

  it('never truncates the action and keeps multi-line actions as lines', () => {
    const long = 'motorSpeedCommand = clamp(requestedSpeed, 0, 3000)';
    expect(formatTransitionLabel({ ...base, action: long })).toEqual(['/' + long]);
    expect(formatTransitionLabel({ ...base, condition: 'go', action: 'a = 1;\nb = 2;' }))
      .toEqual(['[go]', '/a = 1;', 'b = 2;']);
  });

  it('shows nothing for a transition with no trigger, guard or action', () => {
    expect(formatTransitionLabel(base)).toEqual([]);
  });
});

describe('TransitionData carries the new optional view fields', () => {
  it('accepts labelOffset, sourceAnchor and targetAnchor (older files without them stay valid)', () => {
    const t: TransitionData = {
      id: 't1', sourceId: 's1', targetId: 's2', condition: '', action: '', afterTicks: null,
      type: 'condition', hasControlPoint: false, order: 1,
      labelOffset: { x: 4, y: -12 },
      sourceAnchor: { side: 'right', t: 0.5 },
      targetAnchor: { side: 'left', t: 0.5 },
    };
    const legacy: TransitionData = {
      id: 't2', sourceId: 's1', targetId: 's2', condition: '', action: '', afterTicks: null,
      type: 'condition', hasControlPoint: false, order: 2,
    };
    expect(t.sourceAnchor?.side).toBe('right');
    expect(legacy.labelOffset).toBeUndefined();
  });
});

describe('execution order is shown 1-based, Stateflow style', () => {
  const mk = (id: string, sourceId: string, order: number) => ({ id, sourceId, order });
  const ts = [mk('a', 's1', 0), mk('b', 's1', 1), mk('c', 's2', 5), mk('d', 's1', 7)];
  it('ranks a transition among its source\'s outgoing transitions by order, starting at 1', () => {
    expect(executionOrderRank(ts, 'a')).toBe(1);
    expect(executionOrderRank(ts, 'b')).toBe(2);
    expect(executionOrderRank(ts, 'd')).toBe(3);
  });
  it('returns null when the source has a single outgoing transition (no number drawn)', () => {
    expect(executionOrderRank(ts, 'c')).toBeNull();
  });
});

describe('change triggers already stored as when(...) are not wrapped twice', () => {
  it('shows the stored when(...) text as-is', () => {
    expect(triggerLabelText({ kind: 'change', expression: 'when(x > 10)' }, () => undefined)).toBe('when(x > 10)');
    expect(triggerLabelText({ kind: 'change', expression: 'x > 10' }, () => undefined)).toBe('when(x > 10)');
  });
});

describe('inline label editing: parseTransitionLabel maps typed text back to the panel fields', () => {
  const ctx = {
    signals: [{ id: 'sig1', name: 'evStart' }, { id: 'sig2', name: 'evStop' }],
    operations: ['reset()', 'setSpeed(v: Real)'],
    currentCondition: 'true',
  };
  const ok = (text: string, c: Parameters<typeof parseTransitionLabel>[1] = ctx) => {
    const r = parseTransitionLabel(text, c);
    if (!r.ok) throw new Error(r.error);
    return r.patch;
  };

  it('parses signal event, guard and action', () => {
    expect(ok('evStart[speed > 3]\n/x = 1')).toEqual({
      trigger: { kind: 'signal', signalId: 'sig1' }, condition: 'speed > 3', action: 'x = 1',
      type: 'condition', afterTicks: null,
    });
    // Single-line form is accepted too.
    expect(ok('evStart[speed > 3]/x = 1').action).toBe('x = 1');
  });

  it('resolves an operation by name to its signature (call trigger)', () => {
    expect(ok('setSpeed').trigger).toEqual({ kind: 'call', operationId: 'setSpeed(v: Real)' });
    expect(ok('reset()').trigger).toEqual({ kind: 'call', operationId: 'reset()' });
  });

  it('parses change and time events as stored by the Properties panel', () => {
    expect(ok('when(x > 10)').trigger).toEqual({ kind: 'change', expression: 'when(x > 10)' });
    expect(ok('after(5 s)').trigger).toEqual({ kind: 'time', expression: 'after(5 s)' });
    expect(ok('at(2 s)[a]')).toMatchObject({ trigger: { kind: 'time', expression: 'at(2 s)' }, condition: 'a' });
  });

  it('maps after(<integer>) to the legacy tick timer the label shows', () => {
    expect(ok('after(5)')).toEqual({ trigger: undefined, condition: 'true', action: '', type: 'after', afterTicks: 5 });
    expect(ok('after(5)[a]')).toMatchObject({ trigger: undefined, type: 'and', afterTicks: 5, condition: 'a' });
    expect(ok('[a] || after(5)')).toMatchObject({ trigger: undefined, type: 'or', afterTicks: 5, condition: 'a' });
  });

  it('keeps the current trigger untouched when its text is unchanged', () => {
    const current = { kind: 'time' as const, expression: 'after(5)' };
    expect(ok('after(5)/go()', { ...ctx, currentTrigger: current, currentTriggerText: 'after(5)' }))
      .toMatchObject({ trigger: current, type: 'condition', afterTicks: null, action: 'go()' });
  });

  it('keeps multi-line actions and brackets inside the action', () => {
    expect(ok('[go]\n/a = b[1];\nc = 2;').action).toBe('a = b[1];\nc = 2;');
    expect(ok('[x / 2 > 1]/y = 0')).toMatchObject({ condition: 'x / 2 > 1', action: 'y = 0' });
  });

  it('ignores the «local» marker (internal kind is not edited from the label)', () => {
    expect(ok('«local» [c]')).toMatchObject({ trigger: undefined, condition: 'c' });
  });

  it('an empty guard keeps a blank or true condition, never inventing one', () => {
    expect(ok('evStop').condition).toBe('true');
    expect(ok('evStop', { ...ctx, currentCondition: '' }).condition).toBe('');
    expect(ok('evStop', { ...ctx, currentCondition: 'old' }).condition).toBe('true');
    expect(ok('')).toEqual({ trigger: undefined, condition: 'true', action: '', type: 'condition', afterTicks: null });
  });

  it('round-trips what formatTransitionLabel shows', () => {
    const lines = formatTransitionLabel({ triggerText: 'evStart', condition: 'a && b', action: 'n = n + 1;\nm = 0;', type: 'condition', afterTicks: null });
    expect(ok(lines.join('\n'))).toMatchObject({ condition: 'a && b', action: 'n = n + 1;\nm = 0;', trigger: { kind: 'signal', signalId: 'sig1' } });
  });

  it('rejects unknown events and unbalanced brackets without inventing model elements', () => {
    const r1 = parseTransitionLabel('evNope[a]', ctx);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error).toMatch(/evNope/);
    expect(parseTransitionLabel('evStart[a', ctx).ok).toBe(false);
  });
});
