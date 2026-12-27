/**
 * Planner-owned acceptance tests - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-sm-codegen-certification-readiness.md (WP-E).
 *
 * The generated unit tests cover the generated production code. What they cannot reach is defensive code, justified by
 * function and reason; behaviour of the user's chart is never justified away.
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import { COVERAGE_JUSTIFICATIONS, unjustifiedCoverageGaps } from './smCoverageJustifications';
import { measureCoverage } from './smCoverageRunner';
import { triggerlessCorpus } from './smEventTriggersAcceptanceCorpus';
import { arrayChart, dataChart, eventChart, fixedChart, flowChart, functionChart, historyChart, temporalChart } from './smChartTestKit';
import { releaseGateFixture } from './smFixtures';
import { migrateStateMachineModel } from './smModelMigration';
import { buildSemanticModel } from './smSemanticBuilder';

let workspace: GeneratedCodeTestWorkspace;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('certification-coverage'); });
afterAll(() => workspace.cleanup());

const corpus = new Map(triggerlessCorpus().map(({ name, model }) => [name, model as unknown]));
const project = JSON.parse(readFileSync('MR_PLD_ECU.adia', 'utf8')).workspaceFiles[0].data;
const charts: Array<[string, unknown, number, number]> = [
  // name, model, minimum raw statement %, minimum raw branch %
  ['release-fixture', releaseGateFixture(), 95, 90],
  ['nestedAnd', corpus.get('nestedAnd'), 95, 88],
  ['history-deep', corpus.get('history-deep'), 95, 88],
  ['semantic-temporal-exact-boundary', corpus.get('semantic-temporal-exact-boundary'), 95, 88],
  ['interpreter-transition-priority', corpus.get('interpreter-transition-priority'), 95, 88],
  ['project-MR_PLD_ECU', { ...project, hilConfig: undefined }, 95, 88],
  ['temporal-operators', temporalChart(), 95, 88],
  ['condition-actions', flowChart(), 95, 88],
  ['data-scope', dataChart(), 95, 88],
  ['functions', functionChart(), 95, 88],
  ['arrays', arrayChart(), 95, 88],
  ['events', eventChart(), 95, 88],
  ['fixed-point', fixedChart(), 95, 88],
  ['history-through-the-parent', historyChart('history', { deeper: true }), 95, 88],
  ['deep-history-through-the-parent', historyChart('deep-history', { deeper: true }), 95, 88],
];

const measure = async (name: string, source: unknown, requireMcdc: boolean) => {
  const model = JSON.parse(JSON.stringify(source));
  const generated = generateMISRACCode(model as never);
  expect(generated.errors).toEqual([]);
  const dir = join(workspace.directory, `${name}${requireMcdc ? '-mcdc' : ''}`);
  for (const file of generated.files) {
    mkdirSync(dirname(join(dir, file.name)), { recursive: true });
    writeFileSync(join(dir, file.name), file.content);
  }
  const ir = buildSemanticModel(migrateStateMachineModel(model).model).ir!;
  return measureCoverage({ packageDirectory: dir, verification: { ...ir.verification, requireMcdc }, safetyMode: ir.safetyMode });
};

describe('CV-1 statement and branch coverage of the generated code by the generated tests', () => {
  it.each(charts)('%s', async (name, model, statementMinimum, branchMinimum) => {
    const { statement, branch } = await measure(name, model, false);
    const gaps = [...statement.details!.uncovered, ...branch.details!.uncovered];
    expect(unjustifiedCoverageGaps(gaps).map((gap) => `${gap.kind} ${gap.file}:${gap.line} ${gap.functionName}`)).toEqual([]);
    expect(statement.details!.measuredPercent).toBeGreaterThanOrEqual(statementMinimum);
    expect(branch.details!.measuredPercent).toBeGreaterThanOrEqual(branchMinimum);
  }, 120_000);
});

describe('CV-2 justifications', () => {
  it('name generated infrastructure only, with a reason that can be reviewed', () => {
    for (const { functionName, reason } of COVERAGE_JUSTIFICATIONS) {
      expect(functionName).toMatch(/^SM_\w+$/);
      expect(functionName).not.toMatch(/SM_(Execute|Enter_State|Enter_Deep|Enter_Layer|Exit_State|Exit_Layer|ST_|Step$|Init$|Reset$)/);
      expect(reason.length).toBeGreaterThan(40);
    }
    expect(COVERAGE_JUSTIFICATIONS.length).toBeLessThanOrEqual(8);
  });

  it('a gap in the behaviour of the chart is never justified', () => {
    const gap = {
      file: 'production/sm_core.c', functionName: 'SM_Execute_State_1', line: 1, kind: 'branch' as const, reason: '', requiredAction: '',
    };
    expect(unjustifiedCoverageGaps([gap])).toEqual([gap]);
  });
});

describe('CV-3 MC/DC', () => {
  it('the release fixture reaches at least 80 % with the generated tests', async () => {
    const { mcdc } = await measure('release-fixture', releaseGateFixture(), true);
    expect(mcdc.details!.total).toBeGreaterThan(0);
    expect(mcdc.details!.measuredPercent).toBeGreaterThanOrEqual(80);
  }, 120_000);
});

/**
 * Coverage shows that a line ran, not that a wrong line is noticed. Each mutant is one defect in sm_core.c; the
 * generated tests must fail for every one.
 */
describe('CV-4 the generated tests detect defects (mutation)', () => {
  const FLAGS = ['-std=c11', '-w', '-O0', '-DADIA_TESTING', '-DSM_TRACE_ENABLED', '-I.', '-Iproduction', '-Itests'];
  type Mutant = { line: number; before: string; after: string };

  const mutantsOf = (source: string): Mutant[] => {
    const mutants: Mutant[] = [];
    let fn = '';
    source.split('\n').forEach((text, line) => {
      fn = /^(?:static )?\w+ (SM_\w+)\(/.exec(text)?.[1] ?? fn;
      const add = (after: string) => mutants.push({ line, before: text, after });
      // A state timer that does not restart, on entry or on exit.
      if (/state_timers\[SM_ST_\w+\] = 0U;/.test(text)) add(text.replace('= 0U;', '= 1U;'));
      // A lost entry / during / exit action or a lost fault reaction.
      if (/^\s+SM_ST_\w+_(Entry|During|Exit)\(instance\);$/.test(text)) add('');
      if (fn === 'SM_Step' && /^\s+SM_Enter_Fault\(instance\);$/.test(text)) add('');
      // A guard of the chart that is wrong at its boundary, negated, or with and / or exchanged.
      if (fn.startsWith('SM_Execute_State') && /^\s*(\} else )?if \(/.test(text) && /instance->(data|every_phase|state_active|changed?)/.test(text)) {
        if (/ > /.test(text)) add(text.replace(' > ', ' >= '));
        if (/ < /.test(text)) add(text.replace(' < ', ' <= '));
        if (/ >= /.test(text)) add(text.replace(' >= ', ' > '));
        if (/ == /.test(text)) add(text.replace(' == ', ' != '));
        if (/ && /.test(text)) add(text.replace(' && ', ' || '));
      }
      if (/state_timers\[SM_ST_\w+\] >= \d+U/.test(text)) add(text.replace(' >= ', ' > '));
    });
    return mutants;
  };

  it.each([
    ['release-fixture', releaseGateFixture() as unknown],
    ['history-deep', corpus.get('history-deep')],
    ['project-MR_PLD_ECU', { ...project, hilConfig: undefined }],
    ['temporal-operators', temporalChart()],
    ['condition-actions', flowChart()],
    ['data-scope', dataChart()],
    ['functions', functionChart()],
    ['arrays', arrayChart()],
    ['events', eventChart()],
    ['fixed-point', fixedChart()],
  ])('%s: no defect in the core survives', async (name, source) => {
    const generated = generateMISRACCode(JSON.parse(JSON.stringify(source)) as never);
    const dir = join(workspace.directory, `${name}-mutation`);
    for (const file of generated.files) {
      mkdirSync(dirname(join(dir, file.name)), { recursive: true });
      writeFileSync(join(dir, file.name), file.content);
    }
    const others = ['production', 'tests'].flatMap((folder) => readdirSync(join(dir, folder))
      .filter((file) => file.endsWith('.c') && file !== 'sm_core.c').map((file) => `${folder}/${file}`));
    execFileSync('gcc', [...FLAGS, '-c', ...others], { cwd: dir });
    const objects = others.map((file) => file.replace(/^.*\//, '').replace(/\.c$/, '.o'));
    const core = generated.files.find((file) => file.name === 'production/sm_core.c')!.content;

    const passes = async (label: string, text: string): Promise<boolean> => {
      writeFileSync(join(dir, `${label}.c`), text);
      const exec = (file: string, args: string[]) => new Promise<boolean>((resolve) => {
        execFile(file, args, { cwd: dir, timeout: 20_000, maxBuffer: 64 * 1024 * 1024 }, (error) => resolve(error === null));
      });
      expect(await exec('gcc', [...FLAGS, `${label}.c`, ...objects, '-lm', '-o', `${label}.out`]), `${label} compiles`).toBe(true);
      return exec(join(dir, `${label}.out`), []);
    };
    expect(await passes('original', core)).toBe(true);

    const mutants = mutantsOf(core);
    expect(mutants.length).toBeGreaterThan(5);
    const survivors: string[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (next < mutants.length) {
        const index = next++;
        const { line, before, after } = mutants[index];
        const text = core.split('\n');
        text[line] = after;
        if (await passes(`m${index}`, text.join('\n'))) survivors.push(`${line + 1}: ${before.trim()} -> ${after.trim() || '(removed)'}`);
      }
    }));
    expect(survivors.sort()).toEqual([]);
  }, 240_000);
});
