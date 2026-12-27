/**
 * Generate C/H of charts with X-Bridges diagrams ends: planning the unit tests has a work limit counted in evaluated
 * blocks, so the files are the same on every computer. The C code never depends on it, what was left out is reported,
 * and a chart without diagrams has no limit.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import { MR_PLD_PATH, loadProject, newSession, removePackage, runGeneratedUnitSuite, writePackage } from './probeCodegenTestkit';
import { runSmFrontEnd } from './smFrontEnd';
import { planMeterOf } from './smPlanSimulation';
import type { SMTestCase, SMTestManifest } from './smTestManifest';
import { buildSMTestManifest, transitionsLeftOut } from './smTestPlanBuilder';

const dirs: string[] = [];
afterAll(() => dirs.forEach(removePackage));

const chartOf = (file: string) => JSON.parse(readFileSync(resolve(__dirname, '../../..', file), 'utf8'));
const manifestOf = (files: ReadonlyArray<{ name: string; content: string }>): SMTestManifest =>
  JSON.parse(files.find((file) => file.name === 'verification/test_manifest.json')!.content);
const driven = (cases: readonly SMTestCase[], kind: 'TRUE' | 'FALSE'): number =>
  cases.filter((item) => item.suite === 'transitions' && item.id.endsWith(`-${kind}`) && item.applicability.status === 'applicable').length;

describe.each([
  ['XB_Showcase.adia', 24, 24, 24],
  ['BLDC_Fan_Inverter.adia', 28, 25, 19],
])('Generate C/H of %s', (file, transitions, firing, blocked) => {
  const chart = chartOf(file);
  const percents: number[] = [];
  const full = generateMISRACCode(chart, { onProgress: (share) => percents.push(share) });
  const manifest = manifestOf(full.files);

  it('has a test for the transitions it can drive within the limit, and says how many it could not', () => {
    expect(full.errors).toEqual([]);
    expect(Object.keys(chart.transitions)).toHaveLength(transitions);
    expect(driven(manifest.cases, 'TRUE')).toBeGreaterThanOrEqual(firing);
    expect(driven(manifest.cases, 'FALSE')).toBeGreaterThanOrEqual(blocked);
    const left = transitionsLeftOut(manifest).length;
    const warnings = full.warnings.filter((text) => text.startsWith('[TESTS]'));
    if (left === 0) expect(warnings).toEqual([]);
    else expect(warnings.join()).toContain(`${left} of ${transitions} transitions`);
  });

  it('reports a rising progress from 0 to 1', () => {
    expect(percents.length).toBeGreaterThan(transitions);
    percents.forEach((share, index) => expect(share).toBeGreaterThanOrEqual(percents[index - 1] ?? 0));
    expect(percents[percents.length - 1]).toBeLessThanOrEqual(1);
    expect(percents[percents.length - 1]).toBeGreaterThan(0.9);
  });

  it('has the same C code without the unit tests', () => {
    const only = generateMISRACCode(chart, { includeVerificationPackage: false });
    expect(only.files.some((item) => /test_|^tests\//.test(item.name) && item.name.endsWith('.c'))).toBe(false);
    const code = only.files.filter((item) => /\.[ch]$/.test(item.name));
    const packaged = new Map(full.files.map((item) => [item.name, item.content]));
    expect(code.map((item) => item.name)).toContain('sm_xbridges.c');
    for (const item of code) expect(item.content, item.name).toBe(packaged.get(item.name));
  });

  it('has unit tests that compile and pass', () => {
    const dir = writePackage(full.files, `limit-${file.replace(/\W/g, '-')}`);
    dirs.push(dir);
    const run = runGeneratedUnitSuite(dir);
    expect(run.compileOutput).not.toMatch(/error/);
    expect(run.output.split('\n').filter((line) => line.includes('FAIL:'))).toEqual([]);
    expect(run.exitCode).toBe(0);
    expect(run.passed).toBeGreaterThan(50);
  }, 300_000);
}, 300_000);

describe('the work limit', () => {
  const ir = () => runSmFrontEnd(chartOf('XB_Showcase.adia')).ir!;

  it('is counted, not timed: two plans are equal, and stop at the same place', () => {
    const [first, second] = [ir(), ir()];
    const plans = [first, second].map((model) => JSON.stringify(buildSMTestManifest(model, { workLimit: 50_000 })));
    expect(plans[0]).toBe(plans[1]);
    expect(planMeterOf(first)).toEqual(planMeterOf(second));
    expect(planMeterOf(first).limited).toBe(true);
  }, 120_000);

  it('names the transitions left out when it is reached', () => {
    const manifest = buildSMTestManifest(ir(), { workLimit: 1 });
    const left = transitionsLeftOut(manifest);
    expect(left.length).toBeGreaterThan(0);
    expect(left.length + driven(manifest.cases, 'TRUE')).toBe(24);
  }, 120_000);

  it('does not exist for a chart without X-Bridges diagrams', () => {
    const model = newSession(loadProject(MR_PLD_PATH)).ir as never;
    const plan = JSON.stringify(buildSMTestManifest(model, { workLimit: 1 }));
    expect(planMeterOf(model)).toEqual({ spent: 0, limit: 1, limited: false });
    expect(plan).toBe(JSON.stringify(buildSMTestManifest(model)));
  }, 120_000);
});
