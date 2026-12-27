/**
 * Planner-owned acceptance tests - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-stateflow-remaining-features.md (WP-6).
 * States: optional `eventActions: [{ signalId, action }]` ("on Event: action"): run in a wake-up of that event, when the state
 * was active and took no outer transition, right after its during action.
 * Action statement `send(Event, State);`: the receiver, a child of a parallel (AND) layer in another branch than the sender,
 * handles the event at once (its during, event actions, substates and their transitions); then the sender goes on.
 *  - An inactive receiver: nothing happens. Ticks do not advance in a send; the outer event is restored afterwards.
 *  - Refused, so that the C code has no recursion: a cycle of sends between branches (with the path), a receiver that contains the
 *    sender or is not a child of a parallel layer, a receiver whose content has a transition out of it, an event the receiver
 *    does not use.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import {
  L, M, S, T, V, comparable, eventChart, execute, front, generate, misraFindings, runGeneratedTests, simulate, type Frame, type Op,
} from './smChartTestKit';
import { requiredFeaturesOf } from './smFeatures';

let workspace: GeneratedCodeTestWorkspace;
let serial = 0;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('stateflow-events'); });
afterAll(() => workspace.cleanup());

const runBoth = (model: unknown, ops: readonly Op[]): Frame[] => {
  const simulated = simulate(model, ops);
  expect(comparable(execute(join(workspace.directory, `c${serial++}`), model, ops))).toEqual(comparable(simulated));
  return simulated;
};
const refused = (model: unknown, text: RegExp) => {
  const { errors, files } = generate(model);
  expect(errors.map((e) => e.message).join('\n')).toMatch(text);
  expect(files).toEqual([]);
  expect(front(model).ir).toBeUndefined();
};
const on = (signalId: string, action: string) => ({ signalId, action });
const signal = (signalId: string) => ({ trigger: { kind: 'signal', signalId } });

describe('EV-1 event actions of a state', () => {
  const chart = () => M([S('A', { autostart: true, during: 'o = o * 10 + 1;', eventActions: [on('E', 'o = o * 10 + 2;'), on('F', 'o = o * 10 + 3;')] }), S('B', { priority: 2 })],
    [T('t', 'A', 'B', { condition: 'x == 1', ...signal('F') })], [V('o'), V('x')], [L('root', null, 'OR', ['A', 'B'])]);
  it('after during, only on its event, not when the state leaves', () => {
    const frames = runBoth(chart(), ['tick', { event: 'E' }, { event: 'F' }, { x: 1 }, { event: 'F' }]);
    expect(frames.map((f) => f.values.o)).toEqual([0, 1, 112, 11213, 112131, 112131]);
    expect(frames[5].active).toBe('B');
  }, 60_000);
  it('an event used only by an event action can be dispatched', () => {
    const model = M([S('A', { autostart: true, eventActions: [on('Only', 'n = n + 1;')] })], [], [V('n')], [L('root', null, 'OR', ['A'])]);
    expect(runBoth(model, [{ event: 'Only' }, 'tick', { event: 'Only' }])[3].values.n).toBe(2);
  }, 60_000);
});

/** P is parallel: S1 (substates Idle, Busy) and R1 (substates Wait, Got), then Q1. */
const parallel = (over: { idle?: object; busy?: object; wait?: object; got?: object; q?: object; go?: object; got_?: object; r?: object; more?: unknown[] } = {}) => M(
  [S('P', { autostart: true }), S('S1', { parentId: 'P' }), S('R1', { parentId: 'P', priority: 2, ...over.r }), S('Q1', { parentId: 'P', priority: 3, ...over.q }), S('Out', { priority: 2 }),
    S('Idle', { parentId: 'S1', autostart: true, ...over.idle }), S('Busy', { parentId: 'S1', priority: 2, ...over.busy }),
    S('Wait', { parentId: 'R1', autostart: true, ...over.wait }), S('Got', { parentId: 'R1', priority: 2, ...over.got })],
  [T('go', 'Idle', 'Busy', { condition: 'x == 1', action: 'o = o * 10 + 1; send(E, R1); o = o * 10 + 4;', ...over.go }), T('got', 'Wait', 'Got', { ...signal('E'), action: 'o = o * 10 + 2;', ...over.got_ }), ...(over.more ?? [])],
  [V('x'), V('o'), V('n')],
  [L('root', null, 'OR', ['P', 'Out']), L('lp', 'P', 'AND', ['S1', 'R1', 'Q1']), L('ls', 'S1', 'OR', ['Idle', 'Busy']), L('lr', 'R1', 'OR', ['Wait', 'Got'])]);

describe('EV-2 send', () => {
  it('the receiver finishes before the next statement of the sender', () => {
    const frames = runBoth(parallel({ got: { entry: 'o = o * 10 + 3;' }, busy: { entry: 'o = o * 10 + 5;' } }), ['tick', { x: 1 }]);
    expect(frames[2]).toMatchObject({ active: 'Busy,Got,P,Q1,R1,S1', values: { o: 12345 } });
  }, 60_000);
  it('the receiver runs again later in the same tick, without the event', () => {
    expect(runBoth(parallel({ r: { during: 'n = n + 1;' } }), ['tick', { x: 1 }]).map((f) => f.values.n)).toEqual([0, 1, 3]);
  }, 60_000);
  it('from a during action of a deeper state, and to a receiver that already ran', () => {
    const model = parallel({ q: { during: 'n = n + 1; send(E, R1);' }, go: { action: '' } });
    expect(runBoth(model, ['tick'])[1]).toMatchObject({ active: 'Got,Idle,P,Q1,R1,S1', values: { n: 1, o: 2 } });
  }, 60_000);
  it('an inactive receiver gets nothing: send in an exit action after the receiver has been left', () => {
    const model = parallel({ idle: { exit: 'send(E, R1);' }, go: { action: '' }, more: [T('out', 'P', 'Out', { condition: 'x == 2' })] });
    expect(runBoth(model, [{ x: 2 }])[1]).toMatchObject({ active: 'Out', values: { o: 0 }, fault: false });
  }, 60_000);
  it('a send does not count as a tick, and the outer event stays for the rest of the wake-up', () => {
    const model = parallel({ r: { during: 'n = temporalCount(tick);' }, q: { eventActions: [on('Go', 'o = o * 100 + 77;')] }, go: { ...signal('Go'), condition: '', action: 'send(E, R1);' } });
    const frames = runBoth(model, ['tick', 'tick', { event: 'Go' }]);
    expect(frames[3].values).toMatchObject({ o: 277, n: 2 });
  }, 60_000);
  it('a chain of branches', () => {
    const model = parallel({ got: { entry: 'send(F, Q1);' }, q: { eventActions: [on('F', 'n = 9;')] } });
    expect(runBoth(model, [{ x: 1 }])[1].values).toMatchObject({ n: 9, o: 124 });
  }, 60_000);
  it('a fault in the receiver ends the sender too', () => {
    expect(runBoth(parallel({ got: { entry: 'n = 1 / n;' } }), [{ x: 1 }])[1]).toMatchObject({ fault: true, values: { o: 12 } });
  }, 60_000);
});

describe('EV-3 refused', () => {
  it('a cycle, with the path', () => {
    refused(parallel({ got: { entry: 'send(F, Q1);' }, q: { eventActions: [on('F', 'send(G, S1);')] }, busy: { eventActions: [on('G', 'n = 1;')] } }), /S1.*R1.*Q1.*S1|R1.*Q1.*S1.*R1|Q1.*S1.*R1.*Q1/s);
  });
  it.each([['send(E, S1);', /S1/], ['send(E, P);', /P/], ['send(E, Wait);', /Wait/], ['send(E, Nowhere);', /Nowhere/], ['send(Unknown, R1);', /Unknown/], ['send(E);', /send/], ['send(E, R1, 2);', /send/], ['x = send(E, R1);', /send/]])('%s', (text, message) => {
    refused(parallel({ idle: { during: text } }), message);
  });
  it('a receiver with a way out of it', () => {
    refused(parallel({ more: [T('leave', 'Got', 'Out', { condition: 'x == 5' })] }), /R1/);
  });
  it('a send in a guard, a function-like use, an event action without an event', () => {
    refused(parallel({ go: { condition: 'send(E, R1)' } }), /send/);
    refused(parallel({ q: { eventActions: [on('', 'n = 1;')] } }), /Q1/);
    refused(parallel({ q: { eventActions: [on('E', 'n = ;')] } }), /Q1/);
  });
});

describe('EV-4 file and export', () => {
  it('needs the features it uses', () => {
    expect(requiredFeaturesOf(eventChart() as never)).toEqual(expect.arrayContaining(['send', 'state-event-actions']));
    expect(requiredFeaturesOf(M([S('A', { autostart: true, eventActions: [] })], [], [V('send')], [L('root', null, 'OR', ['A'])]) as never)).toEqual([]);
  });
  it('simulation and C agree, also as C90', () => {
    const ops: Op[] = ['tick', { event: 'Coin' }, 'tick', { event: 'Coin' }, { event: 'Push' }, 'tick', 'tick', { event: 'Coin' }, 'tick', { event: 'Push' }, { event: 'Push' }, 'tick', 'tick'];
    const frames = runBoth(eventChart(), ops);
    expect(new Set(frames.map((f) => f.active)).size).toBe(2); // the control and the gate always move together
    expect(comparable(execute(join(workspace.directory, 'c90'), { ...eventChart(), verification: { cStandard: 'c90' } }, ops, 'c90'))).toEqual(comparable(frames));
  }, 60_000);
  it('generated unit tests pass, no MISRA finding (no recursion)', () => {
    const directory = join(workspace.directory, 'export');
    expect(runGeneratedTests(directory, eventChart())).toMatch(/Summary: [1-9]\d* passed, 0 failed/);
    expect(misraFindings(directory)).toEqual([]);
  }, 120_000);
});

describe('EV-7 a timer trigger while a sent event is handled (measured in Stateflow R2026b with the 500-state chart)', () => {
  /** Idle sends E in every tick: `o` is 1 when the transition is taken in the send, 2 in the receiver's own turn. */
  const chart = (transition: object) => parallel({
    idle: { during: 'n = 1; send(E, R1); n = 2;' }, wait: { eventActions: [on('E', 'x = x + 1;')] },
    go: { condition: 'x < 0', action: '' }, got_: { trigger: undefined, action: 'o = n;', ...transition },
  });
  const taken = (transition: object): number => runBoth(chart(transition), ['tick', 'tick', 'tick', 'tick', 'tick']).at(-1)!.values.o as number;
  it.each([
    ['after(3, tick)', { type: 'after', afterTicks: 3 }, 2],
    ['after(3, tick)[x > 0]', { type: 'and', afterTicks: 3, condition: 'x > 0' }, 2],
    ['before(3, tick)[x > 0]', { type: 'and', afterTicks: 3, temporalOperator: 'before', condition: 'x > 0' }, 2],
    ['every(2, tick)', { type: 'after', afterTicks: 2, temporalOperator: 'every' }, 2],
    ['[every(3, tick)]', { condition: 'every(3, tick)' }, 1],
    ['[every(3, tick) || x > 100]', { type: 'or', afterTicks: 3, temporalOperator: 'every', condition: 'x > 100' }, 1],
    ['after(30, msec)', { type: 'after', afterTicks: 30, temporalUnit: 'msec' }, 1],
    ['before(30, msec)[x >= 0]', { type: 'and', afterTicks: 30, temporalUnit: 'msec', temporalOperator: 'before', condition: 'x >= 0' }, 1],
    // As a condition, or with an event of its own, the timer is a value like any other.
    ['[after(3, tick)]', { condition: 'after(3, tick)' }, 1],
    ['[after(3, tick) || x > 100]', { type: 'or', afterTicks: 3, condition: 'x > 100' }, 1],
    ['E[after(3, tick)]', { ...signal('E'), condition: 'after(3, tick)' }, 1],
  ] as Array<[string, object, number]>)('%s', (_label, transition, expected) => {
    expect(taken(transition)).toBe(expected);
  }, 60_000);
  it('an event from outside is not in the tick in which the period of every() ended', () => {
    const model = parallel({
      idle: { during: 'send(E, R1);' }, wait: { eventActions: [on('E', 'x = x + 1;')] }, go: { condition: 'x < 0', action: '' },
      got_: { trigger: undefined, condition: 'every(2, tick) && x > 3', action: 'o = x;' },
    });
    const frames = runBoth(model, ['tick', 'tick', { event: 'E' }, { event: 'E' }, 'tick', 'tick']);
    expect(frames.map((frame) => frame.active.includes('Got'))).toEqual([false, false, false, false, false, false, true]);
  }, 60_000);
});
