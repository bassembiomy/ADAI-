import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { historyFixture } from './smFixtures';
import { generateCArtifacts } from './smCGenerator';
import { J, L, M, S, T, V, front, historyChart, runPackageTests } from './smChartTestKit';

/**
 * In a chart without any action nothing writes to the trace: its generated unit tests must compile and pass too, also with
 * the directed tests that `npm run verify:sm:codegen` adds.
 */

const root = mkdtempSync(join(tmpdir(), 'adia-no-action-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const twoStates = (extra = {}) => M(
  [S('A', { autostart: true }), S('B', { priority: 2 })],
  [T('go', 'A', 'B', { condition: 'x > 0' }), T('back', 'B', 'A', { condition: 'x < 0' })],
  [V('x')], [L('root', null, 'OR', ['A', 'B'])], [], extra);

const safe = () => {
  const model = twoStates({ safetyMode: true }) as { states: Array<Record<string, unknown>> };
  model.states[1].isSafeState = true;
  return model;
};

const charts: Record<string, unknown> = {
  'two states': twoStates(),
  'one state': M([S('A', { autostart: true })], [], [], [L('root', null, 'OR', ['A'])]),
  'safety mode': safe(),
  'a guard that can fault': M(
    [S('A', { autostart: true }), S('B', { priority: 2 })],
    [T('go', 'A', 'B', { condition: '10 / x > 2' })],
    [V('x', 'int32', '1')], [L('root', null, 'OR', ['A', 'B'])]),
  'a junction': M(
    [S('A', { autostart: true }), S('B', { priority: 2 }), S('C', { priority: 3 })],
    [T('t', 'A', 'j', { condition: 'x > 0' }), T('b', 'j', 'B', { condition: 'x > 5' }), T('c', 'j', 'C', { order: 2 })],
    [V('x')], [L('root', null, 'OR', ['A', 'B', 'C'], ['j'])], [J('j')]),
  'shallow history': historyChart('history'),
  'deep history': historyChart('deep-history', { deeper: true }),
  'deep history over parallel regions': historyFixture('deep'),
};

describe('generated unit tests of a chart without any action', () => {
  it.each(Object.entries(charts))('%s: compile with every warning as an error, and pass', (name, model) => {
    const { ir } = front(model);
    const { files } = generateCArtifacts(ir!, { includeVerificationPackage: true, directedTests: true });
    const core = files.find((file) => file.name === 'production/sm_core.c')!.content;
    expect(core).toContain('void SM_SetTraceSink(');
    expect(core).not.toContain('SM_Trace_Emit');
    const output = runPackageTests(join(root, name.replace(/\W/g, '_')), files);
    expect(output).toMatch(/RESULT: SM-TC-DIR-TRACE-CONTRACT PASS/);
    expect(output.split('\n').filter((line) => /RESULT: .* FAIL/.test(line))).toEqual([]);
    const planned = [...output.matchAll(/Starting test suite with (\d+) test cases/g)].reduce((sum, row) => sum + Number(row[1]), 0);
    expect(output.match(/RESULT: \S+ PASS/g)).toHaveLength(planned);
  }, 60_000);
});
