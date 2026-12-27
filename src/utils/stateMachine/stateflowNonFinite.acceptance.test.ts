/**
 * Planner-owned acceptance tests - executors must not edit.
 * Every chart, with or without the newer features: a non-finite value (broken sensor) that an action stores latches the
 * arithmetic fault, in the simulation and in C; the target keeps its value. Approved by the user on 2026-12-25.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { L, M, S, T, V, comparable, execute, misraFindings, runGeneratedTests, simulate, type Op } from './smChartTestKit';

let workspace: GeneratedCodeTestWorkspace;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('stateflow-non-finite'); });
afterAll(() => workspace.cleanup());

const chart = (from: string, to: string, value: string) => M(
  [S('A', { autostart: true, during: `y = ${value}; n = n + 1;` }), S('B', { priority: 2, entry: `y = ${value};` })],
  [T('t', 'A', 'B', { condition: 'n > 3', action: `y = ${value};` })], [V('x', from), V('y', to), V('n')],
  [L('root', null, 'OR', ['A', 'B'])]);
const pairs = ['double', 'single'].flatMap((from) => ['double', 'single', 'int16', 'uint8'].map((to) => [from, to] as const));

describe('NF-1 a stored non-finite value latches the fault', () => {
  it.each(pairs)('%s to %s', (from, to) => {
    for (const value of ['x', '-x', 'x + 1', 'abs(x)']) {
      for (const bad of [NaN, Infinity, -Infinity]) {
        const ops: Op[] = [{ x: 3 }, { x: bad }, { x: 4 }];
        const simulated = comparable(simulate(chart(from, to, value), ops));
        const directory = join(workspace.directory, `${from}-${to}-${value.replace(/\W/g, '_')}-${bad}`);
        expect(simulated.map((frame) => frame.fault)).toEqual([false, false, true, true]);
        expect(comparable(execute(directory, chart(from, to, value), ops)), `${value} ${bad}`).toEqual(simulated);
      }
    }
  }, 120_000);
});

describe('NF-2 the generated export', () => {
  it('unit tests pass and no MISRA finding', () => {
    const directory = join(workspace.directory, 'export');
    expect(runGeneratedTests(directory, chart('double', 'double', 'x'))).toMatch(/Summary: [1-9]\d* passed, 0 failed/);
    expect(misraFindings(directory)).toEqual([]);
  }, 120_000);
});
