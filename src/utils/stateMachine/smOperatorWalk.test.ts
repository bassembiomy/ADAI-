/** The generated tests of a chart whose newer functions can fault: they pass and reach its code. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { front, generate, L, M, S, T, V } from './smChartTestKit';
import { unjustifiedCoverageGaps } from './smCoverageJustifications';
import { measureCoverage } from './smCoverageRunner';

let workspace: GeneratedCodeTestWorkspace;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('operator-walk'); });
afterAll(() => workspace.cleanup());

const faultable = () => M(
  [S('Low', { autostart: true, during: 'y = log(u); n = temporalCount(msec);' }), S('High', { priority: 2, entry: 'z = pow(u, 0.5) + max(y, 1.0);' })],
  [T('up', 'Low', 'High', { condition: 'every(3, tick) && hasChanged(u)' }),
    T('down', 'High', 'Low', { condition: 'after(20, msec) && round(y) < 0' })],
  [V('u', 'double', '1'), V('y', 'double'), V('z', 'double'), V('n', 'uint8')],
  [L('root', null, 'OR', ['Low', 'High'])]);

describe('generated tests of a chart with fault-capable operators', () => {
  it('cover the chart and its fault reactions', async () => {
    const directory = join(workspace.directory, 'faultable');
    for (const file of generate(faultable()).files) {
      mkdirSync(dirname(join(directory, file.name)), { recursive: true });
      writeFileSync(join(directory, file.name), file.content);
    }
    const ir = front(faultable()).ir!;
    const { statement, branch } = await measureCoverage({
      packageDirectory: directory, verification: { ...ir.verification, requireMcdc: false }, safetyMode: ir.safetyMode,
    });
    const gaps = [...statement.details!.uncovered, ...branch.details!.uncovered];
    expect(unjustifiedCoverageGaps(gaps).map((gap) => `${gap.kind} ${gap.file}:${gap.line} ${gap.functionName}`)).toEqual([]);
    expect(statement.details!.measuredPercent).toBeGreaterThanOrEqual(95);
  }, 120_000);
});
