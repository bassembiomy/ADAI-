/**
 * Planner-owned test kit - executors must not edit.
 * Builds small charts and runs each one in the reference interpreter and as compiled C (gcc, UBSan), tick by tick.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import { runSmFrontEnd } from './smFrontEnd';
import { MISRA_C2012_CATEGORIES } from './smMisraCompliance';
import { createRuntime, dispatchRuntime, initializeRuntime, stepRuntime } from './smInterpreter';

type Extra = Record<string, unknown>;
export interface Frame { active: string; values: Record<string, number>; actions: string[]; fault: boolean }
/** 'tick' | variables to set before a tick | an event wake-up | a state timer forced to its C maximum (no wake-up). */
export type Op = 'tick' | Record<string, number | boolean> | { event: string } | { saturate: string };

export const S = (id: string, extra: Extra = {}) => ({
  id, name: id, x: 0, y: 0, width: 1, height: 1, entry: '', during: '', exit: '', isActive: false, color: '#000',
  parentId: null, children: [], priority: 1, isParallel: false, regionId: null, autostart: false, ...extra,
});
export const T = (id: string, sourceId: string, targetId: string, extra: Extra = {}) => ({
  id, sourceId, targetId, condition: '', action: '', afterTicks: null, type: 'condition', hasControlPoint: false, order: 1, ...extra,
});
export const V = (name: string, type = 'int32', initialValue = '0', extra: Extra = {}) => ({
  id: name, name, type, initialValue, currentValue: type === 'bool' ? initialValue === 'true' : Number(initialValue),
  visibleInScope: true, ...extra,
});
export const L = (id: string, parentStateId: string | null, decomposition: string, stateIds: string[], junctionIds: string[] = []) => ({
  id, name: id, parentStateId, decomposition, stateIds, transitionIds: [], junctionIds,
});
export const J = (id: string, type = 'junction', extra: Extra = {}) => ({ id, x: 0, y: 0, name: id, color: '', parentId: null, type, ...extra });
export const M = (states: unknown[], transitions: unknown[], variables: unknown[], layers: unknown[], junctions: unknown[] = [], extra: Extra = {}) => ({
  schemaVersion: 5, tickMs: 10, states, junctions, transitions, variables, layers, safetyMode: false, ...extra,
});

/** One chart with every operator and function of WP-1. */
export const temporalChart = () => M(
  [S('P', { autostart: true }), S('A', { parentId: 'P' }), S('B', { parentId: 'P', priority: 2 }),
    S('Idle', { parentId: 'A', autostart: true, entry: 'k = temporalCount(tick);', during: 'n = temporalCount(tick);' }),
    S('Run', { parentId: 'A', priority: 2, during: 'r = min(max(r, floor(s)), 50.0); t = elapsed(sec);',
      internalTransitions: '[every(4, tick)] / m = m + 1' }),
    S('Wait', { parentId: 'B', autostart: true }), S('Seen', { parentId: 'B', priority: 2, exit: 'm = 0;' })],
  [T('start', 'Idle', 'Run', { condition: 'before(5, tick) && hasChangedTo(x, 1)' }),
    T('late', 'Idle', 'Run', { type: 'after', afterTicks: 80, temporalUnit: 'msec', order: 2 }),
    T('stop', 'Run', 'Idle', { type: 'and', afterTicks: 3, temporalOperator: 'every', condition: 'x == 0' }),
    T('see', 'Wait', 'Seen', { condition: 'in(A.Run)' }), T('forget', 'Seen', 'Wait', { condition: '!in(Run) && !hasChanged(x)' })],
  [V('x'), V('n'), V('m'), V('k'), V('r', 'double'), V('s', 'double', '3.7'), V('t', 'double')],
  [L('root', null, 'OR', ['P']), L('lp', 'P', 'AND', ['A', 'B']), L('la', 'A', 'OR', ['Idle', 'Run']), L('lb', 'B', 'OR', ['Wait', 'Seen'])]);

/** Condition actions, a counted loop over a junction, a failed branch and a junction that ends the evaluation. */
export const flowChart = () => M(
  [S('P', { autostart: true }), S('A', { parentId: 'P', autostart: true, exit: 'e = e + 1;' }), S('B', { parentId: 'P', priority: 2, entry: 'e = e + 10;' }), S('C')],
  [T('a', 'A', 'j', { condition: 'x > 0', conditionAction: 'i = 0; s = 0;', action: 'w = 1;' }),
    T('l', 'j', 'j', { condition: 'i < x', conditionAction: 'i = i + 1; s = s + i;' }), T('b', 'j', 'B', { order: 2, condition: 's > 5', action: 'w = 2;' }),
    T('c', 'j', 'k', { order: 3, conditionAction: 'miss = miss + 1;' }), T('r', 'B', 'A', { condition: 'x == 0' }),
    T('up', 'P', 'C', { condition: 'miss > 3', conditionAction: 'miss = 0;' }), T('down', 'C', 'P', { type: 'after', afterTicks: 2 })],
  ['x', 'i', 's', 'w', 'e', 'miss'].map((name) => V(name)),
  [L('root', null, 'OR', ['P', 'C']), L('lp', 'P', 'OR', ['A', 'B'], ['j', 'k'])],
  [J('j', 'junction', { parentId: 'P' }), J('k', 'junction', { parentId: 'P' })]);

/** Every scope, ranges and an enumeration. */
export const dataChart = () => M(
  [S('Off', { autostart: true, entry: 'cmd = Mode.Off; power = 0;' }), S('Heating', { priority: 2, during: 'cmd = Mode.Heat; power = min(u * gain, LIMIT);' }),
    S('Cooling', { priority: 3, during: 'cmd = m; power = power - 1;' }), S('Failed', { priority: 4 })],
  [T('h', 'Off', 'Heating', { condition: 'm == Mode.Heat && u > threshold' }), T('c', 'Heating', 'Cooling', { condition: 'm == Mode.Cool' }),
    T('o', 'Cooling', 'Off', { condition: 'm != Mode.Cool', action: 'n = n + 1;' }), T('f', 'Heating', 'Failed', { condition: 'cmd != m', order: 2 })],
  [V('m', 'int32', 'Mode.Off', { scope: 'input', enumType: 'Mode' }), V('u', 'double', '0', { scope: 'input', minimum: 0, maximum: 100, unit: 'degC' }),
    V('cmd', 'int32', 'Mode.Off', { scope: 'output', enumType: 'Mode' }), V('power', 'int16', '0', { scope: 'output', minimum: -20, maximum: 50 }),
    V('LIMIT', 'int32', '40', { scope: 'constant' }), V('gain', 'double', '2.5', { scope: 'parameter' }), V('threshold', 'double', '4', { scope: 'parameter' }), V('n')],
  [L('root', null, 'OR', ['Off', 'Heating', 'Cooling', 'Failed'])], [],
  { enumTypes: [{ name: 'Mode', literals: [{ name: 'Off', value: 0 }, { name: 'Heat', value: 5 }, { name: 'Cool', value: -2 }] }] });

type Typed = readonly [string, string];
/** A graphical function and a truth table (entries of a decision as one text, for example 'T-F'). */
export const F = (name: string, inputs: readonly Typed[], output: Typed, junctions: unknown[], transitions: unknown[], locals: ReadonlyArray<readonly [string, string, string]> = []) => ({
  id: name, name, kind: 'graphical', inputs: inputs.map(([n, type]) => ({ name: n, type })), output: { name: output[0], type: output[1] },
  locals: locals.map(([n, type, initialValue]) => ({ name: n, type, initialValue })), junctions, transitions,
});
export const TT = (name: string, inputs: readonly Typed[], output: Typed, conditions: readonly string[], decisions: ReadonlyArray<readonly [string, string]>) => ({
  id: name, name, kind: 'truthTable', inputs: inputs.map(([n, type]) => ({ name: n, type })), output: { name: output[0], type: output[1] },
  conditions: conditions.map((expression) => ({ expression })), decisions: decisions.map(([entries, action]) => ({ entries: [...entries], action })),
});
/** A loop, a branch, a truth table and a function that calls another one, used in guards and actions. */
export const functionChart = () => M(
  [S('Low', { autostart: true, during: 'level = filter(x, level);' }), S('High', { priority: 2, during: 'level = filter(x, level); n = n + count(x);' }), S('Off', { priority: 3, entry: 'level = 0;' })],
  [T('up', 'Low', 'High', { condition: 'choose(level, x) == 2' }), T('down', 'High', 'Low', { condition: 'choose(level, x) == 1' }), T('off', 'High', 'Off', { condition: 'choose(level, x) == 3', order: 2 }), T('on', 'Off', 'Low', { condition: 'x == 0' })],
  [V('x'), V('level'), V('n')], [L('root', null, 'OR', ['Low', 'High', 'Off'])], [],
  { functions: [
    F('filter', [['u', 'int32'], ['old', 'int32']], ['r', 'int32'], [J('a', 'junction', { autostart: true }), J('b')],
      [T('1', 'a', 'b', { condition: 'u > old + 5', conditionAction: 'r = old + 5;' }), T('2', 'a', 'b', { order: 2, conditionAction: 'r = u;' })]),
    F('count', [['u', 'int32']], ['r', 'int32'], [J('a', 'junction', { autostart: true }), J('b')],
      [T('0', 'a', 'a', { condition: 'i * 10 < filter(u, 20)', conditionAction: 'i = i + 1; r = r + 1;' }), T('1', 'a', 'b', { order: 2 })], [['i', 'int32', '0']]),
    TT('choose', [['now', 'int32'], ['u', 'int32']], ['r', 'int32'], ['now >= 10', 'u > 30'], [['TF', 'r = 2;'], ['TT', 'r = 3;'], ['F-', 'r = 1;']]),
  ] });

/** A ring buffer, a sum over it, a table and a matrix; a negative input faults the index. */
export const arrayChart = () => M(
  [S('Fill', { autostart: true, during: 'buffer[at] = x; at = at + 1;' }),
    S('Run', { priority: 2, entry: 'copy = buffer; at = 0;', during: 'total = total - buffer[at] + x; buffer[at] = x; at = (at + 1) % 4; m[at % 2][1] = total; y = curve[total / 10];' })],
  [T('full', 'Fill', 'Run', { condition: 'at == 4' }), T('again', 'Run', 'Fill', { condition: 'm[1][1] > 20 && buffer[0] != 0', action: 'buffer = 0; at = 0; total = 0;' })],
  [V('x'), V('y', 'double'), V('at'), V('total'), V('buffer', 'int16', '0', { size: [4] }), V('copy', 'uint8', '1', { size: [4] }),
    V('m', 'int32', '[1 2; 3 4]', { size: [2, 2] }), V('curve', 'double', '[0.5 1.5 2.5 3.5 4.5]', { size: [5], scope: 'constant' })],
  [L('root', null, 'OR', ['Fill', 'Run'])]);

/** A turnstile: the gate is told by the control with send(), the counter by the gate. */
export const eventChart = () => M(
  [S('P', { autostart: true }), S('Control', { parentId: 'P' }), S('Gate', { parentId: 'P', priority: 2 }),
    S('Counter', { parentId: 'P', priority: 3, eventActions: [{ signalId: 'Passed', action: 'people = people + 1;' }, { signalId: 'Coin', action: 'coins = coins + 1;' }] }),
    S('Closed', { parentId: 'Control', autostart: true }), S('Paid', { parentId: 'Control', priority: 2, exit: 'send(Close, Gate);' }),
    S('Locked', { parentId: 'Gate', autostart: true, eventActions: [{ signalId: 'Push', action: 'alarms = alarms + 1;' }] }), S('Open', { parentId: 'Gate', priority: 2, exit: 'send(Passed, Counter);' })],
  [T('pay', 'Closed', 'Paid', { trigger: { kind: 'signal', signalId: 'Coin' }, action: 'send(Unlock, Gate);' }), T('push', 'Paid', 'Closed', { trigger: { kind: 'signal', signalId: 'Push' } }),
    T('late', 'Paid', 'Closed', { type: 'after', afterTicks: 3, order: 2 }),
    T('unlock', 'Locked', 'Open', { trigger: { kind: 'signal', signalId: 'Unlock' } }), T('close', 'Open', 'Locked', { trigger: { kind: 'signal', signalId: 'Close' } })],
  [V('people'), V('coins'), V('alarms')],
  [L('root', null, 'OR', ['P']), L('lp', 'P', 'AND', ['Control', 'Gate', 'Counter']), L('lc', 'Control', 'OR', ['Closed', 'Paid']), L('lg', 'Gate', 'OR', ['Locked', 'Open'])]);

/** A PI controller in fixed point only. */
export const fixedChart = () => M(
  [S('Idle', { autostart: true, entry: 'out = 0; sum = 0;', during: 'error = set - temp;' }),
    S('Control', { priority: 2, during: 'error = set - temp; sum = sum + error / 4; out = error * kp + sum * ki; peak = max(peak, out);' })],
  [T('on', 'Idle', 'Control', { condition: 'error > band' }), T('off', 'Control', 'Idle', { condition: 'error < -band || temp / band > 70', action: 'n = n + 1;' })],
  [V('temp', 'int16', '22', { fractionLength: 8, scope: 'input' }), V('set', 'int16', '22', { fractionLength: 8 }), V('error', 'int16', '0', { fractionLength: 7 }), V('sum', 'int32', '0', { fractionLength: 12 }),
    V('out', 'uint8', '0', { fractionLength: 2, scope: 'output' }), V('peak', 'uint16', '0', { fractionLength: 2 }), V('kp', 'uint16', '3.3', { fractionLength: 10, scope: 'parameter' }), V('ki', 'uint16', '0.2', { fractionLength: 14, scope: 'parameter' }),
    V('band', 'uint8', '0.5', { fractionLength: 4, scope: 'constant' }), V('n')],
  [L('root', null, 'OR', ['Idle', 'Control'])]);

const copy = <V0>(value: V0): V0 => JSON.parse(JSON.stringify(value)) as V0;
export const generate = (model: unknown, options: Extra = {}) => generateMISRACCode(copy(model) as never, options as never);
export const front = (model: unknown) => runSmFrontEnd(copy(model) as never);

const isEvent = (op: Op): op is { event: string } => typeof op === 'object' && typeof (op as { event?: unknown }).event === 'string';
const isSaturate = (op: Op): op is { saturate: string } => typeof op === 'object' && typeof (op as { saturate?: unknown }).saturate === 'string';
const UINT32_MAX = 4294967295;

/** Element names (flat, as in frames), their C text and their position; one entry for a scalar. */
const elementsOf = (name: string, entry: object): Array<[string, string, number]> => {
  const size = (entry as { dimensions?: readonly number[] }).dimensions;
  if (size === undefined) return [[name, '', -1]];
  return Array.from({ length: size.reduce((a, b) => a * b, 1) }, (_, i) =>
    [`${name}[${i}]`, size.length === 1 ? `[${i}]` : `[${Math.floor(i / size[1])}][${i % size[1]}]`, i]);
};

export const simulate = (model: unknown, ops: readonly Op[]): Frame[] => {
  const { ir, errors } = front(model);
  if (ir === undefined) throw new Error(`refused: ${errors.map((e) => e.message).join('; ')}`);
  const runtime = createRuntime(ir);
  const variables = Object.values(ir.variables);
  const frame = (trace: ReturnType<typeof stepRuntime>): Frame => ({
    active: [...trace.activeStateIds].sort().join(','),
    values: Object.fromEntries(variables.flatMap(({ id, name, ...rest }) => elementsOf(name, rest).map(([text, , at]) =>
      [text, Number(at < 0 ? trace.data[id] : (trace.data[id] as unknown as number[])[at])]))),
    actions: [...trace.actions],
    fault: runtime.error !== null,
  });
  const frames = [frame(initializeRuntime(runtime))];
  for (const op of ops) {
    if (isSaturate(op)) {
      runtime.stateTimersMs[ir.states[op.saturate].activityIndex] = UINT32_MAX;
    } else if (isEvent(op)) {
      frames.push(frame(dispatchRuntime(runtime, `SM_EVT_SIG_${op.event.toUpperCase()}`)));
    } else {
      if (op !== 'tick') {
        for (const [name, value] of Object.entries(op)) runtime.data[variables.find((entry) => entry.name === name)!.id] = value;
      }
      frames.push(frame(stepRuntime(runtime, ir.tickMs)));
    }
  }
  return frames;
};

const STRICT = '-pedantic-errors -Wall -Wextra -Werror -DSM_TRACE_ENABLED -fsanitize=undefined,float-cast-overflow -fno-sanitize-recover=all';

/** Fixed point: the stored integer is the real-world value times this. */
const scaleOf = (entry: object): number => 2 ** ((entry as { fractionLength?: number }).fractionLength ?? 0);

/** Constants and parameters stand outside the instance. */
const memory = (entry: { cName: string; scope?: string }): string =>
  `${entry.scope === 'constant' ? 'SM_Constants' : entry.scope === 'parameter' ? 'SM_Parameters' : 'i.data'}.${entry.cName}`;

/** Non-finite inputs (a broken sensor) as C90 constant expressions. */
const cNumber = (value: number | boolean): string =>
  (Number.isNaN(value) ? '(0.0 / 0.0)' : value === Infinity ? '(1.0 / 0.0)' : value === -Infinity ? '(-1.0 / 0.0)' : String(value));

export const execute = (directory: string, model: unknown, ops: readonly Op[], standard = 'c11'): Frame[] => {
  const generated = generate(model, { includeVerificationPackage: false });
  if (generated.errors.length > 0) throw new Error(`refused: ${generated.errors.map((e) => e.message).join('; ')}`);
  const { ir } = front(model);
  const variables = Object.values(ir!.variables);
  const states = Object.values(ir!.states).sort((left, right) => (left.id < right.id ? -1 : 1));
  mkdirSync(directory, { recursive: true });
  for (const file of generated.files.filter(({ name }) => /^(production\/)?[^/]+\.[ch]$/.test(name))) {
    writeFileSync(join(directory, file.name.replace(/^production\//, '')), file.content);
  }
  const steps = ops.flatMap((op) => {
    if (isSaturate(op)) return [`  i.state_timers[${ir!.states[op.saturate].enumName}_IDX] = 4294967295U;`];
    if (isEvent(op)) return [`  frame(SM_Dispatch(&i, SM_EVT_SIG_${op.event.toUpperCase()}));`];
    return [
      ...(op === 'tick' ? [] : Object.entries(op).map(([name, value]) =>
      {
        const entry = variables.find((candidate) => candidate.name === name)!;
        return `  i.data.${entry.cName} = ${cNumber(scaleOf(entry) === 1 ? value : Number(value) * scaleOf(entry))};`;
      })),
      '  frame(SM_Step(&i, SM_TICK_MS));',
    ];
  });
  writeFileSync(join(directory, 'main.c'), [
    '#include <stdio.h>', '#include "sm_core.h"', 'static ADIA_Instance_t i;',
    'static void sink(const SM_TraceEvent_t *event) { printf("%s;", event->action); }',
    'static void frame(SM_Error_t error)', '{',
    '  printf("\\t%d\\t", ((error != SM_ERR_NONE) || i.fault_latched || (i.error_status != SM_ERR_NONE)) ? 1 : 0);',
    ...states.map(({ id, enumName }) => `  if (SM_IsStateActive(&i, ${enumName})) { printf("${id},"); }`),
    ...variables.flatMap((entry) => elementsOf(entry.name, entry).map(([text, at]) => `  printf("\\t${text}=%.17g", (double)${memory(entry)}${at}${scaleOf(entry) === 1 ? '' : ` / ${scaleOf(entry)}.0`});`)),
    '  printf("\\n");', '}',
    'int main(void)', '{', '  frame(SM_Init(&i));', '  SM_SetTraceSink(&i, sink);', ...steps, '  return 0;', '}', '',
  ].join('\n'));
  const build = spawnSync('sh', ['-c', `gcc -std=${standard} ${STRICT} *.c -lm -o app && ./app`], { cwd: directory, encoding: 'utf8', maxBuffer: 2 ** 27 });
  if (build.status !== 0 || build.stderr !== '') throw new Error(`C build or run failed:\n${build.stderr.slice(0, 2000)}`);
  return build.stdout.trimEnd().split('\n').map((line) => {
    const [actions, fault, active, ...values] = line.split('\t');
    return {
      active: active.split(',').filter(Boolean).join(','),
      values: Object.fromEntries(values.map((entry) => [entry.split('=')[0], Number(entry.split('=')[1].replace('inf', 'Infinity'))])),
      actions: actions.split(';').filter(Boolean),
      fault: fault === '1',
    };
  });
};

/** The init frame's actions are not observable in C (no sink before init). */
export const comparable = (frames: readonly Frame[]): Frame[] =>
  frames.map((frame, index) => (index === 0 ? { ...frame, actions: [] } : frame));

/** The whole export with its generated unit tests, compiled strictly and run; returns the console output. */
export const runGeneratedTests = (directory: string, model: unknown): string => {
  const generated = generate(model);
  if (generated.errors.length > 0) throw new Error(`refused: ${generated.errors.map((e) => e.message).join('; ')}`);
  return runPackageTests(directory, generated.files);
};

export const runPackageTests = (directory: string, files: ReadonlyArray<{ name: string; content: string }>): string => {
  for (const file of files) {
    mkdirSync(dirname(join(directory, file.name)), { recursive: true });
    writeFileSync(join(directory, file.name), file.content);
  }
  const sources = files.map((file) => file.name).filter((name) => /^(production|tests)\/.*\.c$/.test(name));
  const build = spawnSync('gcc', ['-std=c99', '-pedantic-errors', '-Wall', '-Wextra', '-Werror', '-DADIA_TESTING', '-DSM_TRACE_ENABLED',
    '-Iproduction', '-Itests', ...sources, '-o', 'unit', '-lm'], { cwd: directory, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(build.stderr.slice(0, 2000));
  return spawnSync('./unit', { cwd: directory, encoding: 'utf8' }).stdout;
};

/** Mandatory and required MISRA findings of the production sources. */
export const misraFindings = (directory: string): string[] => {
  const run = spawnSync('sh', ['-c', 'cppcheck --addon=misra --enable=style --std=c99 --template="{severity} {id} {file}:{line}" -I. *.c'],
    { cwd: join(directory, 'production'), encoding: 'utf8' });
  if (run.error || run.status !== 0) throw new Error(`cppcheck failed: ${run.stderr}`);
  return run.stderr.split('\n').filter((line) => {
    const rule = /misra-c2012-(\d+\.\d+)/.exec(line);
    return rule !== null && MISRA_C2012_CATEGORIES[rule[1]] !== 'Advisory';
  });
};

type HistoryKind = 'history' | 'deep-history';
/** Work holds A (A1, A2) and B; A has a history junction. x = 1 goes on inside, x = 2 leaves to Off, x = 3 comes back. */
export const historyChart = (kind: HistoryKind, over: { work?: HistoryKind; back?: string; and?: boolean; deeper?: boolean } = {}) => M(
  [S('Work', { autostart: true }), S('Off', { priority: 2 }), S('A', { parentId: 'Work', autostart: !over.and }), S('B', { parentId: 'Work', priority: 2 }),
    S('A1', { parentId: 'A', autostart: true }), S('A2', { parentId: 'A', priority: 2 }),
    ...(over.deeper ? [S('A2a', { parentId: 'A2', autostart: true }), S('A2b', { parentId: 'A2', priority: 2 })] : [])],
  [T('in', 'A1', over.deeper ? 'A2b' : 'A2', { condition: 'x == 1' }), T('off', 'Work', 'Off', { condition: 'x == 2' }), T('back', 'Off', over.back ?? 'Work', { condition: 'x == 3' }),
    ...(over.and ? [] : [T('b', 'A', 'B', { condition: 'x == 4' })])],
  [V('x')],
  [L('root', null, 'OR', ['Work', 'Off']), L('lw', 'Work', over.and ? 'AND' : 'OR', ['A', 'B'], over.work ? ['hw'] : []), L('la', 'A', 'OR', ['A1', 'A2'], ['ha']),
    ...(over.deeper ? [L('ld', 'A2', 'OR', ['A2a', 'A2b'])] : [])],
  [J('ha', kind, { parentId: 'A' }), ...(over.work ? [J('hw', over.work, { parentId: 'Work' })] : [])]);
