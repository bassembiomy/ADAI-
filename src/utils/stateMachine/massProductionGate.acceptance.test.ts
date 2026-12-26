/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-14-mass-production-gate.md
 *
 * The state machine code generation part of the mass-production / release gate
 * (`npm run verify:repository-codegen-isolation` -> `npm run verify:sm:codegen`, run by
 * scripts/verify_sysml_release.ts in the `mass-production-gate` CI job).
 *
 * Corpus: the 37 trigger-less charts of smEventTriggersAcceptanceCorpus (7 named + 8 interpreter + 4 parallel /
 * history + 18 semantic fixtures). No gate is weakened here: every check is fail-closed, a missing tool is a
 * failure (never a skip), and NOT_RUN is never read as PASS.
 *
 * Groups:
 *  MPG-1  C90: every generated .c file of the Generate C/H output compiles with
 *         `gcc -std=c90 -pedantic -Wall -Wextra -Werror` (control: the same files under -std=c11).
 *  MPG-2  C90: the C90 fixed-width typedefs in sm_config.h have the widths their names promise.
 *  MPG-3  The verification pipeline compiles and runs the host / sanitizer gates under the chart's configured
 *         C standard (today the `standard` field is dropped and c11 is always used).
 *  MPG-4  Host compilation, host runtime (the generated unit tests) and ASan/UBSan pass for every corpus chart.
 *  MPG-5  The differential gate compares the executed compiled C against the reference interpreter, not the
 *         reference against itself.
 *  MPG-6  Static analysis adapter: findings reported by the tool fail the gate.
 *  MPG-7  Target compilation: the recipe carries the target pack's MCU flags and strict flags, is a valid
 *         compile/link command for a multi-file package, and checks the pinned toolchain version.
 *  MPG-8  The release CLI (`verify:sm:codegen`) verifies a release model with static analysis, MISRA and a
 *         target configured, and the default adapters run them.
 *  MPG-9  Toolchain preflight: the tools the release gate needs are installed.
 */
import { execFileSync, spawnSync } from 'child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { delimiter, dirname, join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import { triggerlessCorpus } from './smEventTriggersAcceptanceCorpus';
import { migrateStateMachineModel } from './smModelMigration';
import type { AnyStateMachineModel, SMCStandard } from './smModel';
import { buildSemanticModel } from './smSemanticBuilder';
import { createDefaultAdapters, runVerificationPipeline } from './smPipelineOrchestrator';
import { createGenericAnalysisAdapter } from './smAnalysisRunner';
import { compileTargetPackage } from './smTargetCompileRunner';
import { runVerifySmCodegen } from '../../../scripts/verify_sm_codegen';

const workspaces: GeneratedCodeTestWorkspace[] = [];
const workspace = (label: string): string => {
  const ws = createGeneratedCodeTestWorkspace(label);
  workspaces.push(ws);
  return ws.directory;
};
afterEach(() => {
  while (workspaces.length > 0) workspaces.pop()!.cleanup();
});

const onPath = (tool: string): boolean => spawnSync(tool, ['--version'], { stdio: 'ignore' }).status === 0;

const corpus = triggerlessCorpus();
/** The one corpus chart the Generate C/H facade refuses by design (safety mode on, no safe state). */
const FACADE_REFUSED = 'reviewedTwoState';

const withStandard = (model: AnyStateMachineModel, cStandard: SMCStandard): AnyStateMachineModel => {
  const chart = JSON.parse(JSON.stringify(model)) as AnyStateMachineModel & { verification?: Record<string, unknown> };
  chart.verification = { ...(chart.verification ?? {}), cStandard };
  return chart;
};

const writeGenerated = (dir: string, files: ReadonlyArray<{ name: string; content: string }>): void => {
  for (const file of files) {
    const full = join(dir, file.name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, file.content, 'utf8');
  }
};

const listC = (dir: string, prefix = ''): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listC(dir, rel));
    else if (entry.name.endsWith('.c')) out.push(rel);
  }
  return out.sort();
};

/** Compile every generated .c file on its own (syntax + semantics, no link); return the failing diagnostics. */
const strictCompileAll = (dir: string, std: SMCStandard): string[] => {
  const failures: string[] = [];
  for (const file of listC(dir)) {
    const result = spawnSync('gcc', [
      `-std=${std}`, '-pedantic', '-Wall', '-Wextra', '-Werror',
      ...(file.startsWith('tests/') ? ['-DADIA_TESTING'] : []),
      '-I.', '-Iproduction', '-Itests', '-fsyntax-only', file,
    ], { cwd: dir, encoding: 'utf8' });
    if (result.status !== 0) {
      const firstError = (result.stderr ?? '').split('\n').find((line) => line.includes('error:')) ?? result.stderr;
      failures.push(`${file}: ${firstError}`);
    }
  }
  return failures;
};

// ---------------------------------------------------------------------------------------------------------------
// MPG-1 / MPG-2: C90 conformance of the Generate C/H output
// ---------------------------------------------------------------------------------------------------------------

describe('MPG-1 generated C compiles as strict ISO C90 (gcc -std=c90 -pedantic -Wall -Wextra -Werror)', () => {
  it('the facade refuses exactly one corpus chart, by design (SAFE_STATE_REQUIRED)', () => {
    const refused = corpus
      .filter(({ model }) => generateMISRACCode(withStandard(model, 'c90') as never).errors.length > 0)
      .map(({ name }) => name);
    expect(corpus).toHaveLength(37);
    expect(refused).toEqual([FACADE_REFUSED]);
  });

  for (const { name, model } of corpus.filter((entry) => entry.name !== FACADE_REFUSED)) {
    for (const std of ['c11', 'c90'] as const) {
      it(`${name} [${std}${std === 'c11' ? ' control' : ''}]: every generated .c file compiles cleanly`, () => {
        const generated = generateMISRACCode(withStandard(model, std) as never, {
          includeTestShims: true,
          includeHostHarness: true,
        });
        expect(generated.errors).toEqual([]);
        const dir = workspace(`mpg1-${std}`);
        writeGenerated(dir, generated.files);
        expect(listC(dir).length).toBeGreaterThan(0);
        expect(strictCompileAll(dir, std)).toEqual([]);
      });
    }
  }
});

describe('MPG-2 C90 fixed-width typedefs have the promised widths', () => {
  it('uint32_t / int32_t from the C90 branch of sm_config.h are exactly 32 bits on the host', () => {
    const generated = generateMISRACCode(withStandard(corpus[0].model, 'c90') as never);
    const dir = workspace('mpg2');
    writeGenerated(dir, generated.files);
    const config = generated.files.find((file) => file.name.endsWith('sm_config.h'))!;
    writeFileSync(join(dir, 'width_check.c'), [
      `#include "${config.name}"`,
      'typedef char adia_u8_is_8[(sizeof(uint8_t) == 1U) ? 1 : -1];',
      'typedef char adia_u16_is_16[(sizeof(uint16_t) == 2U) ? 1 : -1];',
      'typedef char adia_u32_is_32[(sizeof(uint32_t) == 4U) ? 1 : -1];',
      'typedef char adia_i32_is_32[(sizeof(int32_t) == 4U) ? 1 : -1];',
      'int adia_width_check(void) { return 0; }',
      '',
    ].join('\n'));
    const result = spawnSync('gcc', ['-std=c90', '-pedantic', '-Wall', '-Wextra', '-Werror',
      '-Wno-unused-local-typedefs', '-I.', '-Iproduction', '-fsyntax-only', 'width_check.c'], { cwd: dir, encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// MPG-3 .. MPG-5: the verification pipeline (the gate verify:sm:codegen runs)
// ---------------------------------------------------------------------------------------------------------------

const irFor = (model: AnyStateMachineModel, cStandard?: SMCStandard) => {
  const built = buildSemanticModel(migrateStateMachineModel(JSON.parse(JSON.stringify(model))).model);
  expect(built.ir, 'semantic model builds').toBeTruthy();
  const ir = built.ir!;
  return cStandard ? { ...ir, verification: { ...ir.verification, cStandard } } : ir;
};

const runPipeline = (model: AnyStateMachineModel, cStandard?: SMCStandard) =>
  runVerificationPipeline({
    ir: irFor(model, cStandard),
    outputDirectory: workspace('mpg-pipeline'),
    adapters: createDefaultAdapters(),
  });

describe('MPG-3 the host gates honour the configured C standard', () => {
  for (const std of ['c90', 'c99'] as const) {
    it(`flatOr with cStandard=${std}: host compilation and sanitizer build use -std=${std} and pass`, async () => {
      const bundle = await runPipeline(corpus[0].model, std);
      const host = bundle.activities['host-compilation'];
      expect(host.command?.args).toContain(`-std=${std}`);
      expect(host.command?.args).not.toContain('-std=c11');
      expect(host.status).toBe('PASS');
      const san = bundle.activities['sanitizers'];
      expect(san.status).toBe('PASS');
      expect(JSON.stringify(san)).not.toContain('-std=c11');
    }, 60_000);
  }
});

describe('MPG-4 host compilation, generated unit tests and ASan/UBSan pass for the whole corpus (default C standard)', () => {
  it('gcc on this host supports -fsanitize=address,undefined (precondition, not a skip)', () => {
    const dir = workspace('mpg4-probe');
    writeFileSync(join(dir, 'p.c'), 'int main(void) { return 0; }\n');
    execFileSync('gcc', ['-fsanitize=address,undefined', 'p.c', '-o', 'p.exe'], { cwd: dir });
    expect(spawnSync(join(dir, 'p.exe')).status).toBe(0);
  });

  for (const { name, model } of corpus) {
    it(`${name}: host-compilation, host-runtime and sanitizers are PASS`, async () => {
      const bundle = await runPipeline(model);
      const summary = (['host-compilation', 'host-runtime', 'sanitizers'] as const)
        .map((gate) => `${gate}=${bundle.activities[gate].status} (${bundle.activities[gate].summary})`);
      expect(summary).toEqual([
        expect.stringMatching(/^host-compilation=PASS /),
        expect.stringMatching(/^host-runtime=PASS /),
        expect.stringMatching(/^sanitizers=PASS /),
      ]);
    }, 60_000);
  }
});

describe('MPG-5 the differential gate executes the compiled C', () => {
  it('differential evidence records the execution of the compiled package, compared against the reference', async () => {
    const bundle = await runPipeline(corpus[0].model);
    const diff = bundle.activities['differential'];
    expect(diff.status).toBe('PASS');
    // The candidate trace must come from running generated C (a command), not from the reference interpreter.
    expect(diff.command).not.toBeNull();
    expect(diff.command?.exitCode).toBe(0);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------------------
// MPG-6: static analysis adapter fails closed on findings
// ---------------------------------------------------------------------------------------------------------------

describe('MPG-6 static analysis findings fail the gate', () => {
  it('clang-tidy is installed (this container has it; the gate tool must be present, never skipped)', () => {
    expect(onPath('clang-tidy')).toBe(true);
  });

  it('a division by zero reported by clang-tidy makes static-analysis FAIL with a located finding', async () => {
    const dir = workspace('mpg6');
    writeFileSync(join(dir, 'defect.c'), 'int adia_defect(int x)\n{\n    int z = 0;\n    return x / z;\n}\n');
    const adapter = createGenericAnalysisAdapter({
      toolId: 'clang-tidy',
      executable: 'clang-tidy',
      args: ['{sourceDir}/defect.c', '--checks=-*,clang-analyzer-*', '--', '-std={standard}'],
    });
    const run = (adapter as unknown as { run: (r: unknown) => Promise<{ status: string; details: { locations: Array<{ file: string; line: number }> } | null }> }).run;
    const evidence = await run.call(adapter, { activity: 'static-analysis', sourceDir: dir, standard: 'c11', tool: { toolId: 'clang-tidy', executable: 'clang-tidy' } });
    expect(evidence.status).toBe('FAIL');
    expect(evidence.details?.locations.some((loc) => loc.file.endsWith('defect.c') && loc.line === 4)).toBe(true);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------------------
// MPG-7: target compilation recipe
// ---------------------------------------------------------------------------------------------------------------

describe('MPG-7 target compilation uses the target pack recipe and the pinned toolchain', () => {
  /** A fake avr-gcc that records its argv, reports a version and writes the requested output file. */
  const fakeCompiler = (version: string): { bin: string; argsFile: string } => {
    const bin = workspace('mpg7-bin');
    const argsFile = join(bin, 'args.json');
    const script = join(bin, 'avr-gcc');
    writeFileSync(script, [
      `#!${process.execPath}`,
      "const fs = require('fs');",
      'const args = process.argv.slice(2);',
      `if (args.includes('--version')) { console.log('avr-gcc (GCC) ${version}'); process.exit(0); }`,
      `fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(args));`,
      "const o = args.indexOf('-o'); if (o >= 0) fs.writeFileSync(require('path').resolve(args[o + 1]), 'ELF');",
      '',
    ].join('\n'));
    chmodSync(script, 0o755);
    return { bin, argsFile };
  };

  const productionDir = (): string => {
    const dir = workspace('mpg7-src');
    const generated = generateMISRACCode(withStandard(corpus[0].model, 'c99') as never);
    writeGenerated(dir, generated.files);
    return join(dir, 'production');
  };

  const withPath = async <T>(bin: string, fn: () => Promise<T>): Promise<T> => {
    const saved = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${saved ?? ''}`;
    try { return await fn(); } finally { process.env.PATH = saved; }
  };

  it('atmega328p: MCU flags, strict flags, and a valid command for a multi-file package', async () => {
    const { bin, argsFile } = fakeCompiler('14.1.0');
    const evidence = await withPath(bin, () => compileTargetPackage({ targetId: 'atmega328p', sourceDir: productionDir() }));
    const args = JSON.parse(readFileSync(argsFile, 'utf8')) as string[];
    expect(args).toContain('-mmcu=atmega328p');
    expect(args).toContain('-DF_CPU=16000000UL');
    expect(args).toContain('-Werror');
    expect(args.some((arg) => arg.startsWith('-std='))).toBe(true);
    const sources = args.filter((arg) => arg.endsWith('.c'));
    // gcc rejects `-c a.c b.c -o out`: with several sources the recipe must link (or compile one file per call).
    expect(sources.length > 1 && args.includes('-c') && args.includes('-o')).toBe(false);
    expect(evidence.status).toBe('PASS');
  });

  it('atmega328p: a toolchain whose version differs from the pinned 14.1.0 is not accepted', async () => {
    const { bin } = fakeCompiler('7.3.0');
    const evidence = await withPath(bin, () => compileTargetPackage({ targetId: 'atmega328p', sourceDir: productionDir() }));
    expect(evidence.status).not.toBe('PASS');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// MPG-8: the release CLI is configured to run every mandatory gate
// ---------------------------------------------------------------------------------------------------------------

describe('MPG-8 verify:sm:codegen verifies a fully configured release model', () => {
  it('the default adapters provide static-analysis and MISRA runners', () => {
    const adapters = createDefaultAdapters();
    expect(adapters.staticAnalysis).not.toBeNull();
    expect(adapters.misra).not.toBeNull();
  });

  it('the default release model configures static analysis, MISRA and a target (no "not configured" NOT_RUN)', async () => {
    const lines: string[] = [];
    await runVerifySmCodegen([], { log: (m) => lines.push(m), error: (m) => lines.push(m) });
    const output = lines.join('\n');
    expect(output).not.toMatch(/Static analysis not configured/);
    expect(output).not.toMatch(/MISRA analysis not configured/);
    expect(output).not.toMatch(/No target configured/);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------------------------
// MPG-9: toolchain preflight (environment, not code: red here until the tools are provisioned)
// ---------------------------------------------------------------------------------------------------------------

describe('MPG-9 release-gate toolchain preflight', () => {
  for (const tool of ['gcc', 'clang-tidy', 'cppcheck', 'avr-gcc']) {
    it(`${tool} is on PATH`, () => {
      expect(onPath(tool), `${tool} must be installed for the release gate`).toBe(true);
    });
  }
});
