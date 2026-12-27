/**
 * Planner-owned acceptance tests - executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-25-sm-codegen-certification-readiness.md
 *
 * The C of Generate C/H, checked by independent tools (cppcheck + MISRA add-on, clang, gcc, UBSan), never by ADIA's
 * own checker. A missing tool is a failure, not a skip.
 *
 *  CR-1  MISRA C:2012: no violation outside the published deviation list, and no Mandatory guideline or recursion there.
 *  CR-2  Strict compilers (gcc conversions, clang -Weverything minus the listed non-defect warnings) are silent.
 *  CR-3  No recursion, no unused function kept alive by a cast, no history machinery without a history junction,
 *        no empty action function.
 *  CR-4  Arithmetic: no undefined behaviour and the same value or fault as the reference interpreter.
 *  CR-5  Every production file carries a deterministic identification banner.
 */
import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import { triggerlessCorpus } from './smEventTriggersAcceptanceCorpus';
import { flatOrFixture } from './smFixtures';
import { createRuntime, initializeRuntime, stepRuntime } from './smInterpreter';
import { MISRA_DEVIATIONS } from './smMisraCompliance';
import { migrateStateMachineModel } from './smModelMigration';
import { buildSemanticModel } from './smSemanticBuilder';

const run = promisify(execFile);

type GeneratedFile = { name: string; content: string };
interface Chart { name: string; dir: string; production: string; files: GeneratedFile[]; hasHistory: boolean }

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const projectChart = (file: string): unknown => {
  const project = JSON.parse(readFileSync(join(process.cwd(), file), 'utf8'));
  return { ...project.workspaceFiles[0].data, hilConfig: undefined };
};

/** The integrator's scheduler: without a caller every published function would look unused outside its file. */
const integratorMain = (header: string): string => {
  const names = [...header.replace(/#ifdef (?:SM_TRACE_ENABLED|ADIA_TESTING)[\s\S]*?#endif/g, '')
    .matchAll(/^\w+ (SM_\w+)\(/gm)].map((match) => match[1]);
  return [
    '#include "sm_core.h"',
    'void integrator_use(void);',
    'void integrator_use(void)',
    '{',
    ...names.map((name) => `    (void)${name};`),
    '}',
    '',
  ].join('\n');
};

let workspace: GeneratedCodeTestWorkspace;
const charts: Chart[] = [];

const inParallel = async <T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> => {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }));
  return results;
};

/** stderr of a tool, which must exist; diagnostics may make the exit code non-zero. */
const toolStderr = async (tool: string, args: string[], cwd: string): Promise<string> => {
  try {
    return (await run(tool, args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stderr;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === 'ENOENT') throw new Error(`${tool} is not installed`);
    return failure.stderr ?? '';
  }
};

const cSources = (chart: Chart): string[] => chart.files
  .filter((file) => file.name.startsWith('production/') && file.name.endsWith('.c'))
  .map((file) => file.name.slice('production/'.length));

beforeAll(() => {
  workspace = createGeneratedCodeTestWorkspace('certification');
  const models = [
    ...triggerlessCorpus().filter(({ name }) => name !== 'reviewedTwoState'),
    { name: 'project-MR_PLD_ECU', model: projectChart('MR_PLD_ECU.adia') },
    { name: 'project-TRUCK_v2', model: projectChart('TRUCK_v2.adia') },
  ];
  for (const { name, model } of models) {
    // The state machine package itself: a HIL configuration exports a flat firmware folder instead.
    const chart = { ...(clone(model) as Record<string, unknown>), hilConfig: undefined };
    const generated = generateMISRACCode(chart as never);
    expect(generated.errors, name).toEqual([]);
    const dir = join(workspace.directory, name);
    for (const file of generated.files) {
      mkdirSync(dirname(join(dir, file.name)), { recursive: true });
      writeFileSync(join(dir, file.name), file.content);
    }
    const header = generated.files.find((file) => file.name === 'production/sm_core.h')!.content;
    writeFileSync(join(dir, 'production', 'integrator_main.c'), integratorMain(header));
    const junctions = ((chart as { junctions?: unknown[] }).junctions ?? []) as Array<{ type?: string; kind?: string }>;
    charts.push({
      name,
      dir,
      production: join(dir, 'production'),
      files: generated.files,
      hasHistory: /history/i.test(JSON.stringify(junctions.map(({ type, kind }) => [type, kind]))),
    });
  }
}, 120_000);

afterAll(() => workspace.cleanup());

describe('CR-1 MISRA C:2012 (cppcheck add-on)', () => {
  it('reports nothing outside the published deviation list', async () => {
    const deviated = new Set(MISRA_DEVIATIONS.map((deviation) => deviation.guideline.replace(/^Rule /, '')));
    const reports = await inParallel(charts, async (chart) => (await toolStderr('cppcheck', [
      '--addon=misra', '--std=c11', '--enable=style', '--suppress=missingIncludeSystem',
      '--template={id}|{file}:{line}', '.',
    ], chart.production)).split('\n')
      .map((line) => /^misra-c2012-([\d.]+)\|(.*)$/.exec(line))
      .filter((match): match is RegExpExecArray => match !== null && !match[2].startsWith('integrator_main.c'))
      .filter((match) => !deviated.has(match[1]))
      .map((match) => `${chart.name} Rule ${match[1]} ${match[2]}`));
    expect(reports.flat()).toEqual([]);
  }, 180_000);

  it('the deviation list is reviewed: justified, never Mandatory, never recursion or a hidden suppression', () => {
    for (const deviation of MISRA_DEVIATIONS) {
      expect(deviation.guideline).toMatch(/^(Rule|Dir) \d+\.\d+$/);
      expect(['Required', 'Advisory']).toContain(deviation.category);
      expect(deviation.rationale.length).toBeGreaterThan(40);
      expect(deviation.riskMitigation.length).toBeGreaterThan(20);
    }
    const guidelines = MISRA_DEVIATIONS.map((deviation) => deviation.guideline);
    for (const forbidden of ['Rule 17.2', 'Rule 15.7', 'Rule 16.3', 'Rule 5.5', 'Rule 10.8', 'Rule 17.3', 'Rule 15.5', 'Rule 2.1']) {
      expect(guidelines).not.toContain(forbidden);
    }
    for (const chart of charts) {
      for (const file of chart.files) expect(file.content).not.toMatch(/cppcheck-suppress|NOLINT|#pragma GCC diagnostic/);
    }
  });
});

describe('CR-2 strict compilers', () => {
  it('gcc with conversion, shadow, switch and prototype warnings is silent', async () => {
    const reports = await inParallel(charts, (chart) => toolStderr('gcc', [
      '-std=c11', '-pedantic', '-Wall', '-Wextra', '-Wconversion', '-Wsign-conversion', '-Wshadow', '-Wswitch-default',
      '-Wcast-qual', '-Wundef', '-Wstrict-prototypes', '-Wmissing-prototypes', '-Wlogical-op', '-Wduplicated-cond',
      '-Wduplicated-branches', '-Wnull-dereference', '-Wtype-limits', '-O2', '-c', ...cSources(chart),
    ], chart.production));
    expect(reports.filter((report) => report !== '')).toEqual([]);
  }, 180_000);

  it('clang -Weverything is silent apart from the listed non-defect warnings', async () => {
    const reports = await inParallel(charts, (chart) => toolStderr('clang', [
      '-std=c11', '-Weverything', '-Wno-padded', '-Wno-unsafe-buffer-usage', '-Wno-declaration-after-statement',
      '-Wno-switch-enum', // Every switch over the node enum has a default clause (Rule 16.4).
      '-Wno-covered-switch-default',
      '-Wno-float-equal', // A user's guard may compare a real with ==; the validator warns about it.
      '-fsyntax-only', ...cSources(chart),
    ], chart.production));
    expect(reports.filter((report) => report !== '')).toEqual([]);
  }, 180_000);
});

describe('CR-3 no recursion, no dead code', () => {
  it('the call graph of every chart is acyclic (static worst-case stack)', () => {
    for (const chart of charts) {
      const source = chart.files.find((file) => file.name === 'production/sm_core.c')!.content;
      const calls = new Map<string, string[]>();
      for (const match of source.matchAll(/^(?:static )?\w+ (SM_\w+)\([^;{]*\)\n\{\n([\s\S]*?)^\}/gm)) {
        calls.set(match[1], [...match[2].matchAll(/\b(SM_\w+)\(/g)].map((call) => call[1]));
      }
      expect(calls.size, chart.name).toBeGreaterThan(5);
      const done = new Set<string>();
      const visit = (name: string, path: string[]): void => {
        expect(path, `${chart.name}: ${[...path, name].join(' -> ')}`).not.toContain(name);
        if (done.has(name)) return;
        for (const callee of calls.get(name) ?? []) visit(callee, [...path, name]);
        done.add(name);
      };
      for (const name of calls.keys()) visit(name, []);
    }
  });

  it('no function is kept alive by a cast of its address', () => {
    for (const chart of charts) {
      for (const file of chart.files.filter(({ name }) => name.startsWith('production/'))) {
        expect(file.content, `${chart.name} ${file.name}`).not.toMatch(/\(void\)SM_\w+;/);
      }
    }
  });

  it('history storage exists only in a chart with a history junction', () => {
    expect(charts.some((chart) => chart.hasHistory)).toBe(true);
    for (const chart of charts.filter(({ hasHistory }) => !hasHistory)) {
      for (const file of chart.files.filter(({ name }) => name.startsWith('production/') && /\.[ch]$/.test(name))) {
        expect(file.content, `${chart.name} ${file.name}`).not.toMatch(/deep_history|history_states|SM_Restore_State/);
      }
    }
  });

  it('a state without an action produces no empty action function', () => {
    for (const chart of charts) {
      const source = chart.files.find((file) => file.name === 'production/sm_user_logic.c')?.content ?? '';
      expect(source, chart.name).not.toMatch(/\{\n\s*\(void\)instance;\n\}/);
    }
  });
});

describe('CR-4 arithmetic equals the reference interpreter without undefined behaviour', () => {
  const INT_MAX = '2147483647';
  const INT_MIN = '-2147483648';
  // [name, total, count, ratio, action]
  const cases: Array<[string, [string, string], [string, string], string, string]> = [
    ['integer division by zero', ['int32', '10'], ['int32', '0'], 'int32', 'ratio = total / count;'],
    ['real division by zero', ['double', '10'], ['double', '0'], 'double', 'ratio = total / count;'],
    ['remainder by zero', ['int32', '10'], ['int32', '0'], 'int32', 'ratio = total % count;'],
    ['INT_MIN / -1', ['int32', INT_MIN], ['int32', '-1'], 'int32', 'ratio = total / count;'],
    ['signed addition overflow', ['int32', INT_MAX], ['int32', '1'], 'int32', 'ratio = total + count;'],
    ['signed subtraction overflow', ['int32', INT_MIN], ['int32', '1'], 'int32', 'ratio = total - count;'],
    ['signed multiplication overflow', ['int32', INT_MAX], ['int32', '2'], 'int32', 'ratio = total * count;'],
    ['unsigned subtraction below zero', ['uint32', '1'], ['uint32', '2'], 'uint32', 'ratio = total - count;'],
    ['narrowing to int8', ['int32', '300'], ['int32', '1'], 'int8', 'ratio = total;'],
    ['negative to unsigned', ['int32', '-5'], ['int32', '1'], 'uint16', 'ratio = total;'],
    ['real out of the integer range', ['double', '100000000000000000000'], ['double', '1'], 'int32', 'ratio = total;'],
    ['real fraction to integer', ['double', '-2.7'], ['double', '1'], 'int32', 'ratio = total;'],
    ['integer quotient in a real', ['int32', '7'], ['int32', '2'], 'double', 'ratio = total / count;'],
    ['integer quotient in an integer', ['int32', '7'], ['int32', '2'], 'int32', 'ratio = total / count;'],
    ['abs of INT_MIN', ['int32', INT_MIN], ['int32', '1'], 'int32', 'ratio = abs(total);'],
    ['mixed signedness', ['int32', '-1'], ['uint32', '1'], 'double', 'ratio = total + count;'],
  ];

  for (const std of ['c99', 'c11', 'c90'] as const) {
    it(`${std}: every case returns the interpreter's value and fault under UBSan`, async () => {
      const results = await inParallel(cases, async ([name, total, count, ratio, action]) => {
        const model = clone(flatOrFixture()) as ReturnType<typeof flatOrFixture>;
        const set = (id: string, type: string, initialValue: string): void => {
          Object.assign(model.variables.find((variable) => variable.id === id)!, { type, initialValue });
        };
        set('go', 'bool', 'true');
        set('total', ...total);
        set('count', ...count);
        set('ratio', ratio, '3');
        model.transitions[0].action = action;
        model.verification.cStandard = std;

        const { ir } = buildSemanticModel(migrateStateMachineModel(clone(model)).model);
        const runtime = createRuntime(ir!);
        initializeRuntime(runtime);
        stepRuntime(runtime, 10);
        const ratioId = Object.values(ir!.variables).find((variable) => variable.name === 'ratio')!.id;
        const faulted = runtime.error !== null;

        const generated = generateMISRACCode(clone(model) as never, { includeTestShims: true });
        expect(generated.errors, name).toEqual([]);
        const dir = join(workspace.directory, `cr4-${std}-${name.replace(/\W+/g, '_')}`);
        mkdirSync(dir, { recursive: true });
        for (const file of generated.files.filter((entry) => entry.name.startsWith('production/'))) {
          writeFileSync(join(dir, file.name.slice('production/'.length)), file.content);
        }
        writeFileSync(join(dir, 'main.c'), [
          '#include <stdio.h>', '#include "sm_core.h"',
          'int main(void) { static ADIA_Instance_t i; SM_Error_t e; (void)SM_Init(&i); e = SM_Step(&i, 10U);',
          'printf("%d %.17g\\n", (e != SM_ERR_NONE) ? 1 : 0, (double)i.data.ratio); return 0; }', '',
        ].join('\n'));
        const build = spawnSync('sh', ['-c', `gcc -std=${std} -fsanitize=undefined,float-cast-overflow -fno-sanitize-recover=all *.c -lm -o app && ./app`],
          { cwd: dir, encoding: 'utf8' });
        const [fault, value] = build.stdout.trim().split(' ');
        return {
          name,
          ub: build.stderr.includes('runtime error') || build.status !== 0 ? build.stderr.slice(0, 300) || `exit ${build.status}` : '',
          fault: fault === '1',
          expectedFault: faulted,
          // After a fault the assignment is aborted in both; the value is compared as well.
          value: Number(value),
          expectedValue: Number(runtime.data[ratioId]),
        };
      });
      expect(results).toEqual(results.map((result) => ({
        ...result, ub: '', fault: result.expectedFault, value: result.expectedValue,
      })));
    }, 180_000);
  }
});

describe('CR-5 file identification', () => {
  it('every production file starts with a banner that names the generator, the model hash and the C standard', () => {
    for (const chart of charts) {
      for (const file of chart.files.filter(({ name }) => /^production\/.*\.[ch]$/.test(name))) {
        const banner = /^\/\*[\s\S]*?\*\//.exec(file.content)?.[0] ?? '';
        const where = `${chart.name} ${file.name}`;
        expect(banner, where).toContain(`File: ${file.name.slice('production/'.length)}`);
        expect(banner, where).toMatch(/Generator: ADIA State Machine Coder \d+\.\d+/);
        expect(banner, where).toMatch(/Model hash \(SHA-256\): [0-9a-f]{64}/);
        expect(banner, where).toMatch(/C standard: C(90|99|11)/);
        expect(banner, where).not.toMatch(/compliant|certified/i);
      }
    }
  });

  it('generation is reproducible byte for byte', () => {
    const { model } = triggerlessCorpus()[0];
    const once = generateMISRACCode(clone(model) as never).files;
    const twice = generateMISRACCode(clone(model) as never).files;
    expect(twice).toEqual(once);
  });
});
