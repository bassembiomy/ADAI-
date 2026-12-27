/**
 * Planner-owned acceptance tests - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-sm-codegen-certification-readiness.md (WP-A).
 *
 * Expected values are written by hand from the Stateflow semantics; they never come from ADIA. Each accepted chart runs
 * in the reference interpreter and as compiled C (gcc, UBSan), and both must equal the expected trace.
 *
 * Numeric rule (one rule for simulation and C):
 *  - values are exact numbers (evaluated in double), so guards never depend on C signedness or promotion;
 *  - `/` of two integers (integer variables, or a literal written without '.' or exponent next to an integer) truncates
 *    toward zero, as in the C action language; every other division is real;
 *  - a store saturates or faults by the overflow policy of the variable; division by zero faults.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import { runSmFrontEnd } from './smFrontEnd';
import { createRuntime, initializeRuntime, stepRuntime } from './smInterpreter';

type Extra = Record<string, unknown>;
type Tick = Record<string, number | boolean> | 'tick';
interface Frame { active: string; values: Record<string, number>; actions: string[]; fault: boolean }

const S = (id: string, extra: Extra = {}) => ({
  id, name: id, x: 0, y: 0, width: 1, height: 1, entry: '', during: '', exit: '', isActive: false, color: '#000',
  parentId: null, children: [], priority: 1, isParallel: false, regionId: null, autostart: false, ...extra,
});
/** A state whose entry / exit increment n, so that each leaves a trace event. */
const X = (id: string, extra: Extra = {}) => S(id, { entry: 'n = n + 1;', exit: 'n = n + 1;', ...extra });
const T = (id: string, sourceId: string, targetId: string, extra: Extra = {}) => ({
  id, sourceId, targetId, condition: '', action: '', afterTicks: null, type: 'condition', hasControlPoint: false, order: 1, ...extra,
});
const V = (name: string, type: string, initialValue = '0', extra: Extra = {}) => ({
  id: name, name, type, initialValue, currentValue: type === 'bool' ? initialValue === 'true' : Number(initialValue),
  visibleInScope: true, ...extra,
});
const L = (id: string, parentStateId: string | null, decomposition: string, stateIds: string[], junctionIds: string[] = []) => ({
  id, name: id, parentStateId, decomposition, stateIds, transitionIds: [], junctionIds,
});
const J = (id: string, type = 'junction', extra: Extra = {}) => ({ id, x: 0, y: 0, name: id, color: '', parentId: null, type, ...extra });
const M = (states: unknown[], transitions: unknown[], variables: unknown[], layers: unknown[], junctions: unknown[] = []) => ({
  schemaVersion: 5, tickMs: 10, states, junctions, transitions, variables, layers, safetyMode: false,
});

let workspace: GeneratedCodeTestWorkspace;
let serial = 0;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('stateflow-conformance'); });
afterAll(() => workspace.cleanup());

const copy = <V0>(value: V0): V0 => JSON.parse(JSON.stringify(value)) as V0;
const generate = (model: unknown) => generateMISRACCode(copy(model) as never, { includeTestShims: true });

const simulate = (model: unknown, ticks: readonly Tick[]): Frame[] => {
  const { ir, errors } = runSmFrontEnd(copy(model) as never);
  expect(errors).toEqual([]);
  const runtime = createRuntime(ir!);
  const variables = Object.values(ir!.variables);
  const frame = (trace: ReturnType<typeof stepRuntime>): Frame => ({
    active: [...trace.activeStateIds].sort().join(','),
    values: Object.fromEntries(variables.map(({ id, name }) => [name, Number(trace.data[id])])),
    actions: [...trace.actions],
    fault: runtime.error !== null,
  });
  const frames = [frame(initializeRuntime(runtime))];
  for (const tick of ticks) {
    if (tick !== 'tick') {
      for (const [name, value] of Object.entries(tick)) runtime.data[variables.find((entry) => entry.name === name)!.id] = value;
    }
    frames.push(frame(stepRuntime(runtime, 10)));
  }
  return frames;
};

const execute = (model: unknown, ticks: readonly Tick[]): Frame[] => {
  const generated = generate(model);
  expect(generated.errors).toEqual([]);
  const { ir } = runSmFrontEnd(copy(model) as never);
  const variables = Object.values(ir!.variables);
  const states = Object.values(ir!.states).sort((left, right) => (left.id < right.id ? -1 : 1));
  const dir = join(workspace.directory, `c${serial++}`);
  mkdirSync(dir);
  for (const file of generated.files.filter(({ name }) => name.startsWith('production/'))) {
    writeFileSync(join(dir, file.name.slice('production/'.length)), file.content);
  }
  const print = [
    'static void frame(SM_Error_t error)', '{',
    '  printf("\\t%d\\t", ((error != SM_ERR_NONE) || i.fault_latched || (i.error_status != SM_ERR_NONE)) ? 1 : 0);',
    ...states.map(({ id, enumName }) => `  if (SM_IsStateActive(&i, ${enumName})) { printf("${id},"); }`),
    ...variables.map(({ name, cName }) => `  printf("\\t${name}=%.17g", (double)i.data.${cName});`),
    '  printf("\\n");', '}',
  ];
  const steps = ticks.flatMap((tick) => [
    ...(tick === 'tick' ? [] : Object.entries(tick).map(([name, value]) =>
      `  i.data.${variables.find((entry) => entry.name === name)!.cName} = ${value};`)),
    '  frame(SM_Step(&i, 10U));',
  ]);
  writeFileSync(join(dir, 'main.c'), [
    '#include <stdio.h>', '#include "sm_core.h"', 'static ADIA_Instance_t i;',
    'static void sink(const SM_TraceEvent_t *event) { printf("%s;", event->action); }',
    ...print, 'int main(void)', '{', '  frame(SM_Init(&i));', '  SM_SetTraceSink(&i, sink);', ...steps, '  return 0;', '}', '',
  ].join('\n'));
  const strict = '-std=c11 -pedantic-errors -Wall -Wextra -Werror -DSM_TRACE_ENABLED -fsanitize=undefined,float-cast-overflow -fno-sanitize-recover=all';
  const build = spawnSync('sh', ['-c', `gcc ${strict} *.c -lm -o app && ./app`], { cwd: dir, encoding: 'utf8' });
  expect(build.stderr).toBe('');
  expect(build.status).toBe(0);
  return build.stdout.trimEnd().split('\n').map((line) => {
    const [actions, fault, active, ...values] = line.split('\t');
    return {
      active: active.split(',').filter(Boolean).join(','),
      values: Object.fromEntries(values.map((entry) => [entry.split('=')[0], Number(entry.split('=')[1])])),
      actions: actions.split(';').filter(Boolean),
      fault: fault === '1',
    };
  });
};

/** Run both; they must agree in every tick. The init frame's actions are not observable in C (no sink before init). */
const runBoth = (model: unknown, ticks: readonly Tick[]): Frame[] => {
  const simulated = simulate(model, ticks);
  const compiled = execute(model, ticks);
  expect(compiled.slice(1)).toEqual(simulated.slice(1));
  expect({ ...compiled[0], actions: [] }).toEqual({ ...simulated[0], actions: [] });
  return simulated;
};

const flat = (variables: unknown[], condition: string, during = '') => M(
  [S('A', { autostart: true, during }), S('B')], [T('t', 'A', 'B', { condition })], variables, [L('root', null, 'OR', ['A', 'B'])]);

describe('SF-1 guards compare values, not C types', () => {
  const guards: Array<[string, unknown[], string, boolean]> = [
    ['unsigned against a negative literal', [V('a', 'uint8', '1')], 'a > -1', true],
    ['negative difference of unsigned', [V('a', 'uint8', '1'), V('b', 'uint8', '2')], 'a - b < 0', true],
    ['no wrap of an unsigned difference', [V('a', 'uint16', '10'), V('b', 'uint16', '20')], 'a - b > 100', false],
    ['signed against unsigned', [V('a', 'int32', '-1'), V('b', 'uint32', '1')], 'a < b', true],
    ['integer against a real literal', [V('a', 'uint8', '3')], 'a > 2.5', true],
    ['integer quotient truncates', [V('a', 'int32', '5')], 'a / 2 > 2', false],
    ['negative integer quotient truncates toward zero', [V('a', 'int32', '-5')], 'a / 2 == -2', true],
    ['division by a real literal is real', [V('a', 'int32', '5')], 'a / 2.0 > 2', true],
    ['sum above INT32_MAX', [V('a', 'int32', '2147483647')], 'a + 1 > 0', true],
    ['INT32_MIN literal', [V('a', 'int32', '-2147483648')], 'a == -2147483648', true],
  ];
  it.each(guards)('%s', (_name, variables, condition, fires) => {
    expect(runBoth(flat(variables, condition), ['tick'])[1].active).toBe(fires ? 'B' : 'A');
  }, 30_000);
});

describe('SF-2 assignments', () => {
  const assignments: Array<[string, unknown[], string, number]> = [
    ['uint8 saturates', [V('a', 'uint8', '200'), V('b', 'uint8', '100'), V('y', 'uint8')], 'y = a + b;', 255],
    ['real from an unsigned difference', [V('a', 'uint8', '3'), V('y', 'double')], 'y = a - 5;', -2],
    ['real from a large integer product', [V('a', 'int32', '100000'), V('b', 'int32', '100000'), V('y', 'double')], 'y = a * b;', 1e10],
    ['integer quotient', [V('a', 'int32', '5'), V('b', 'int32', '2'), V('y', 'double')], 'y = a / b;', 2],
    ['quotient of an integer abs', [V('a', 'int32', '-5'), V('y', 'double')], 'y = abs(a) / 2;', 2],
    ['scaled by a real literal', [V('a', 'uint8', '5'), V('y', 'double')], 'y = a * 0.1;', 0.5],
    ['real remainder', [V('a', 'double', '7.5'), V('y', 'double')], 'y = a % 3;', 1.5],
    ['literal with an exponent', [V('y', 'double')], 'y = 1e30;', 1e30],
    ['abs of a real', [V('a', 'double', '-2.5'), V('y', 'double')], 'y = abs(a);', 2.5],
    ['sqrt in a state action', [V('a', 'double', '9'), V('y', 'double')], 'y = sqrt(a);', 3],
  ];
  it.each(assignments)('%s', (_name, variables, action, expected) => {
    const frame = runBoth(flat(variables, 'false', action), ['tick'])[1];
    expect(frame).toMatchObject({ fault: false, values: { y: expected } });
  }, 30_000);

  it('the error policy latches a fault and keeps the value', () => {
    const frame = runBoth(flat([V('y', 'int8', '127', { overflowPolicy: 'error' })], 'false', 'y = y + 1;'), ['tick'])[1];
    expect(frame).toMatchObject({ fault: true, values: { y: 127 } });
  }, 30_000);
});

describe('SF-3 rejected with a diagnostic instead of wrong C', () => {
  const rejected: Array<[string, unknown]> = [
    ['initial value outside the type', flat([V('a', 'uint8', '300')], 'a > 1')],
    ['fractional initial value of an integer', flat([V('a', 'uint8', '1.5')], 'a > 1')],
    ['a variable named like a C macro', flat([V('NULL', 'int32')], 'NULL > 1')],
    ['a variable named like a <limits.h> macro', flat([V('INT_MAX', 'int32')], 'INT_MAX > 1')],
    ['a variable named bool', flat([V('bool', 'int32')], 'bool > 1')],
    ['an after threshold above the 32-bit timer', M([S('A', { autostart: true }), S('B')],
      [T('t', 'A', 'B', { type: 'after', afterTicks: 500_000_000 })], [V('x', 'int32')], [L('root', null, 'OR', ['A', 'B'])])],
    ['after() on a default path', M([S('A'), S('B', { priority: 2 })],
      [T('d1', 'j', 'A', { type: 'after', afterTicks: 2 }), T('d2', 'j', 'B', { order: 2 })], [V('x', 'int32')],
      [L('root', null, 'OR', ['A', 'B'], ['j'])], [J('j', 'junction', { autostart: true })])],
    ...(['fork', 'join', 'terminate'] as const).map((kind): [string, unknown] => [`${kind} pseudostate`, M(
      [S('A', { autostart: true }), S('B')], [T('t1', 'A', 'j', { condition: 'x > 0' }), T('t2', 'j', 'B')], [V('x', 'int32')],
      [L('root', null, 'OR', ['A', 'B'], ['j'])], [J('j', kind)])]),
  ];
  const parallel = (from: string, to: string) => M(
    [S('P', { autostart: true }), S('A', { parentId: 'P' }), S('B', { parentId: 'P', priority: 2 }),
      S('A1', { autostart: true, parentId: 'A' }), S('A2', { parentId: 'A', priority: 2 }),
      S('B1', { autostart: true, parentId: 'B' }), S('B2', { parentId: 'B', priority: 2 })],
    [T('t', from, to, { condition: 'x > 0' })], [V('x', 'int32')],
    [L('root', null, 'OR', ['P']), L('lp', 'P', 'AND', ['A', 'B']), L('la', 'A', 'OR', ['A1', 'A2']), L('lb', 'B', 'OR', ['B1', 'B2'])]);
  rejected.push(['transition between substates of parallel siblings', parallel('A1', 'B2')]);
  rejected.push(['transition between parallel siblings', parallel('A', 'B')]);

  it.each(rejected)('%s', (_name, model) => {
    const generated = generate(model);
    expect(generated.files).toEqual([]);
    expect(generated.errors.length).toBeGreaterThan(0);
    for (const error of generated.errors) expect(error.message).not.toMatch(/undefined|TypeError/);
  });

  it('a transition inside one parallel state is still accepted', () => {
    expect(runBoth(parallel('A1', 'A2'), [{ x: 1 }])[1].active).toBe('A,A2,B,B1,P');
  }, 30_000);
});

describe('SF-4 inner and internal transitions', () => {
  const nested = (transitions: unknown[], parent: Extra = {}, junctions: unknown[] = []) => M(
    [S('P', { autostart: true, ...parent }), X('C1', { autostart: true, parentId: 'P' }), X('C2', { parentId: 'P', priority: 2 })],
    transitions, [V('n', 'int32'), V('x', 'int32')],
    [L('root', null, 'OR', ['P']), L('lp', 'P', 'OR', ['C1', 'C2'], junctions.map((junction) => (junction as { id: string }).id))], junctions);

  it('an inner transition to the active child exits it and enters it again', () => {
    const frame = runBoth(nested([T('in', 'P', 'C1', { condition: 'x > 0', isInternal: true })]), [{ x: 1 }])[1];
    expect(frame.actions).toEqual(['exit:C1', 'entry:C1']);
    expect(frame.active).toBe('C1,P');
  }, 30_000);

  for (const kind of ['history', 'deep-history']) {
    it(`an inner transition to ${kind} re-enters the child that is active now`, () => {
      const model = nested([
        T('go', 'C1', 'C2', { condition: 'x == 1' }),
        T('in', 'P', 'h', { condition: 'x == 2', isInternal: true }),
      ], {}, [J('h', kind)]);
      const frames = runBoth(model, [{ x: 1 }, { x: 2 }]);
      expect(frames[1].active).toBe('C2,P');
      expect(frames[2].active).toBe('C2,P');
      expect(frames[2].actions).toEqual(['exit:C2', 'entry:C2']);
    }, 30_000);
  }

  it('an internal transition does not stop the children', () => {
    const model = nested([T('go', 'C1', 'C2', { condition: 'x > 0' })], { internalTransitions: '[x > 0] / n = n + 100;' });
    const frame = runBoth(model, [{ x: 1 }])[1];
    expect(frame.active).toBe('C2,P');
    // Init entry (1) + internal action (100) + exit C1 (1) + entry C2 (1).
    expect(frame.values.n).toBe(103);
  }, 30_000);
});

describe('SF-6 from a parallel substate to its containing state', () => {
  it('the parallel siblings leave in reverse order, then the default configuration is entered', () => {
    const model = M(
      [S('P', { autostart: true }), X('A', { parentId: 'P' }), X('B', { parentId: 'P', priority: 2 }),
        X('B1', { autostart: true, parentId: 'B' }), X('B2', { parentId: 'B', priority: 2 })],
      [T('go', 'B1', 'B2', { condition: 'x == 1' }), T('up', 'A', 'P', { condition: 'x == 2' })], [V('n', 'int32'), V('x', 'int32')],
      [L('root', null, 'OR', ['P']), L('lp', 'P', 'AND', ['A', 'B']), L('lb', 'B', 'OR', ['B1', 'B2'])]);
    const frames = runBoth(model, [{ x: 1 }, { x: 2 }, { x: 0 }]);
    expect(frames[1].active).toBe('A,B,B2,P');
    expect(frames[2].active).toBe('A,B,B1,P');
    expect([...frames[2].actions].slice(-3)).toEqual(['entry:A', 'entry:B', 'entry:B1']);
    expect(frames[3].fault).toBe(false);
  }, 30_000);
});

describe('SF-7 an inner transition that can never fire', () => {
  it('leaves no code behind: the other inner action and the substates still run', () => {
    const model = M(
      [S('P', { autostart: true }), S('A', { parentId: 'P', autostart: true, during: 'n = n + 1;' }), S('B', { parentId: 'P', priority: 2 })],
      [T('act', 'P', 'P', { isInternal: true, condition: 'x == 1', action: 'm = m + 1;' }),
        T('never', 'P', 'B', { isInternal: true, condition: 'false', order: 2 })],
      [V('n', 'int32'), V('m', 'int32'), V('x', 'int32')],
      [L('root', null, 'OR', ['P']), L('lp', 'P', 'OR', ['A', 'B'])]);
    const frames = runBoth(model, [{ x: 0 }, { x: 1 }]);
    expect(frames[2]).toMatchObject({ active: 'A,P', values: { n: 2, m: 1 }, fault: false });
  }, 30_000);
});

describe('SF-5 default path', () => {
  it('no enabled default path is an error at initialisation, in the simulator and in C', () => {
    const model = M([S('A'), S('B', { priority: 2 })],
      [T('d1', 'j', 'A', { condition: 'x > 0' }), T('d2', 'j', 'B', { condition: 'x < 0', order: 2 })], [V('x', 'int32')],
      [L('root', null, 'OR', ['A', 'B'], ['j'])], [J('j', 'junction', { autostart: true })]);
    expect(runBoth(model, [])[0]).toMatchObject({ fault: true, active: '' });
  }, 30_000);
});
