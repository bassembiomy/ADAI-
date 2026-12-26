import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import type { ResolvedSMVerificationConfig } from './smSemanticModel';
import type { ActivityEvidence, CommandEvidence } from './smVerificationEvidence';
import { runTool } from './smToolRunner';
import { compileHostPackage } from './smCHarness';
import { justificationOf } from './smCoverageJustifications';

export interface UncoveredCode {
  file: string;
  functionName: string;
  line: number;
  kind: 'statement' | 'branch' | 'condition';
  reason: string;
  requiredAction: string;
}

/** A gap in defensive code, with the reason it cannot be executed. It never counts as covered. */
export interface JustifiedCode extends UncoveredCode {
  justification: string;
}

export interface CoverageDetails {
  /** Raw measurement: justifications never raise it. */
  measuredPercent: number;
  covered: number;
  total: number;
  threshold: number;
  /** Gaps without a justification. */
  uncovered: readonly UncoveredCode[];
  justified?: readonly JustifiedCode[];
}

/** The reason a gap is accepted for this chart or project, beyond the ones that hold for every chart; else null. */
export type GapJustifier = (gap: UncoveredCode) => string | null;

export interface CoverageParseOptions {
  verification: ResolvedSMVerificationConfig;
  safetyMode: boolean;
  justify?: GapJustifier;
}

export interface CoverageRunRequest {
  packageDirectory: string;
  verification: ResolvedSMVerificationConfig;
  safetyMode: boolean;
  compiler?: string;
  timeoutMs?: number;
  /** Preprocessor symbols of the coverage builds besides ADIA_TESTING. */
  defines?: readonly string[];
  justify?: GapJustifier;
}

const isProductionFile = (file: string): boolean => {
  const normalized = file.replace(/\\/g, '/');
  if (normalized.includes('/tests/') || normalized.startsWith('tests/')) {
    return false;
  }
  if (normalized.includes('test_') || normalized.includes('mcal_test_stub')) {
    return false;
  }
  return normalized.endsWith('.c') || normalized.endsWith('.h');
};

type CoverageTriple = {
  statement: ActivityEvidence<CoverageDetails>;
  branch: ActivityEvidence<CoverageDetails>;
  mcdc: ActivityEvidence<CoverageDetails>;
};

const emptyDetails = (threshold: number): CoverageDetails =>
  ({ measuredPercent: 0, covered: 0, total: 0, threshold, uncovered: [] });

/** Evidence of one metric. Nothing measured is NOT_RUN at 0 %, never 100 %. */
const metricEvidence = (
  activity: 'statement-coverage' | 'branch-coverage' | 'mcdc-coverage',
  label: string,
  covered: number,
  total: number,
  threshold: number,
  uncovered: readonly UncoveredCode[],
  justify: GapJustifier = () => null,
): ActivityEvidence<CoverageDetails> => {
  if (total === 0) {
    return {
      activity,
      status: 'NOT_RUN',
      summary: `${label} coverage not measured: the tool reported no ${label.toLowerCase()} data for the production code`,
      command: null,
      details: emptyDetails(threshold),
    };
  }
  const percent = (covered / total) * 100;
  const open: UncoveredCode[] = [];
  const justified: JustifiedCode[] = [];
  for (const gap of uncovered) {
    const justification = justificationOf(gap) ?? justify(gap);
    if (justification === null) open.push(gap);
    else justified.push({ ...gap, justification });
  }
  const meetsRaw = percent >= threshold;
  // Every item that was not covered must be one of the justified ones; a report without the list proves nothing.
  const allJustified = !meetsRaw && open.length === 0 && justified.length === total - covered;
  const measured = `${label} coverage ${percent.toFixed(1)}% (${covered}/${total}, raw)`;
  const functions = [...new Set(justified.map((gap) => gap.functionName))].join(', ');
  return {
    activity,
    status: meetsRaw || allJustified ? 'PASS' : 'FAIL',
    summary: meetsRaw
      ? `${measured} meets target threshold ${threshold}%`
      : allJustified
        ? `${measured} is below threshold ${threshold}%; passed with justification: all ${justified.length} uncovered `
          + `items are justified (${functions}) and are not counted as covered`
        : `${measured} is below threshold ${threshold}%`
          + (justified.length > 0 ? `; ${justified.length} justified and ${open.length} unjustified uncovered items` : ''),
    command: null,
    details: { measuredPercent: percent, covered, total, threshold, uncovered: open, justified },
  };
};

const mcdcWithout = (
  required: boolean,
  reason: string,
  command: CommandEvidence | null = null,
): ActivityEvidence<CoverageDetails> => ({
  activity: 'mcdc-coverage',
  status: required ? 'NOT_RUN' : 'NOT_APPLICABLE',
  summary: required ? reason : 'MC/DC coverage is not applicable: the verification settings do not require it',
  command,
  details: emptyDetails(100),
});

export const parseGcovJson = (
  gcovData: any,
  options: CoverageParseOptions,
): CoverageTriple => {
  const files: any[] = gcovData?.files ?? [];

  // A header (or a file) reported by several translation units is one line set: counts add up.
  const merged = new Map<string, { file: string; line: number; fn: string; count: number; branches: number[] }>();
  for (const fileObj of files.filter((f) => isProductionFile(f.file ?? ''))) {
    const file = (fileObj.file ?? '').replace(/\\/g, '/');
    for (const line of (fileObj.lines ?? []) as any[]) {
      const lineNum = Number(line.line_number ?? 0);
      const key = `${file}:${lineNum}`;
      const entry = merged.get(key)
        ?? { file, line: lineNum, fn: String(line.function_name ?? 'unknown'), count: 0, branches: [] as number[] };
      entry.count += Number(line.count ?? 0);
      ((line.branches ?? []) as any[]).forEach((branch, index) => {
        entry.branches[index] = (entry.branches[index] ?? 0) + Number(branch.count ?? 0);
      });
      merged.set(key, entry);
    }
  }

  let coveredLines = 0;
  let totalBranches = 0;
  let coveredBranches = 0;
  const uncoveredStatements: UncoveredCode[] = [];
  const uncoveredBranches: UncoveredCode[] = [];

  for (const entry of merged.values()) {
    if (entry.count > 0) {
      coveredLines += 1;
    } else {
      uncoveredStatements.push({
        file: entry.file,
        functionName: entry.fn,
        line: entry.line,
        kind: 'statement',
        reason: 'Line was never executed during test run',
        requiredAction: 'Add test vector covering this execution path',
      });
    }
    for (const count of entry.branches) {
      totalBranches += 1;
      if (count > 0) {
        coveredBranches += 1;
      } else {
        uncoveredBranches.push({
          file: entry.file,
          functionName: entry.fn,
          line: entry.line,
          kind: 'branch',
          reason: 'Decision branch was never evaluated or taken',
          requiredAction: 'Add test vector covering both true and false evaluations',
        });
      }
    }
  }

  return {
    statement: metricEvidence('statement-coverage', 'Statement', coveredLines, merged.size,
      options.verification.statementCoverageTarget, uncoveredStatements, options.justify),
    branch: metricEvidence('branch-coverage', 'Branch', coveredBranches, totalBranches,
      options.verification.branchCoverageTarget, uncoveredBranches, options.justify),
    mcdc: mcdcWithout(options.verification.requireMcdc,
      'MC/DC coverage is required, but gcov does not measure MC/DC (not supported); clang source-based coverage is needed'),
  };
};

const MCDC_ACTION = 'Add test vectors showing each condition changes the decision outcome on its own';

/**
 * One gap per condition without an independence pair, from the per-function MC/DC records of llvm-cov: a record
 * starts with the decision's line and ends with one covered flag per condition; `filenames[0]` is the function's file.
 */
const uncoveredConditions = (functions: any[], file: string): UncoveredCode[] =>
  functions.flatMap((fn) => {
    const own = String(fn.filenames?.[0] ?? '').replace(/\\/g, '/');
    if (own !== file && !own.endsWith(`/${file}`)) return [];
    const functionName = String(fn.name ?? 'unknown').replace(/^.*:/, '');
    return ((fn.mcdc_records ?? []) as any[]).flatMap((record) =>
      ((record.at(-1) ?? []) as boolean[]).filter((covered) => !covered).map(() => ({
        file,
        functionName,
        line: Number(record[0]),
        kind: 'condition' as const,
        reason: 'Condition without an independence pair',
        requiredAction: MCDC_ACTION,
      })));
  });

export const parseLlvmCovJson = (
  llvmData: any,
  options: CoverageParseOptions,
): CoverageTriple => {
  const totals = { lines: [0, 0], branches: [0, 0], mcdc: [0, 0] };
  const uncovered: UncoveredCode[] = [];

  for (const item of (llvmData?.data ?? []) as any[]) {
    for (const fileObj of (item.files ?? []) as any[]) {
      const fileName = String(fileObj.filename ?? '').replace(/\\/g, '/');
      if (!isProductionFile(fileName)) continue;
      for (const metric of ['lines', 'branches', 'mcdc'] as const) {
        totals[metric][0] += Number(fileObj.summary?.[metric]?.covered ?? 0);
        totals[metric][1] += Number(fileObj.summary?.[metric]?.count ?? 0);
      }
      const summary = fileObj.summary?.mcdc;
      if (summary && Number(summary.covered) < Number(summary.count)) {
        const missing = Number(summary.count) - Number(summary.covered);
        const located = uncoveredConditions(item.functions ?? [], fileName);
        // Name the function of each condition only when the records account for every one of them.
        if (located.length === missing) {
          uncovered.push(...located);
        } else {
          uncovered.push({
            file: fileName,
            functionName: 'unknown',
            line: 0,
            kind: 'condition',
            reason: `${missing} condition(s) without an independence pair`,
            requiredAction: MCDC_ACTION,
          });
        }
      }
    }
  }

  const mcdc = !options.verification.requireMcdc || totals.mcdc[1] === 0
    ? mcdcWithout(options.verification.requireMcdc,
      'MC/DC coverage not measured: llvm-cov reported no MC/DC decision for the production code')
    : metricEvidence('mcdc-coverage', 'MC/DC', totals.mcdc[0], totals.mcdc[1], 100, uncovered, options.justify);

  return {
    statement: metricEvidence('statement-coverage', 'Statement', totals.lines[0], totals.lines[1],
      options.verification.statementCoverageTarget, []),
    branch: metricEvidence('branch-coverage', 'Branch', totals.branches[0], totals.branches[1],
      options.verification.branchCoverageTarget, []),
    mcdc,
  };
};

const listFiles = (dir: string, suffix: string): string[] => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full, suffix);
    return entry.name.endsWith(suffix) ? [full] : [];
  });
};

/** Keeps the files of the package's own production code, with package-relative names. */
const productionOnly = (packageDirectory: string, files: any[]): any[] => {
  const hasProduction = existsSync(join(packageDirectory, 'production'));
  return files
    .map((entry) => {
      const name = String(entry.file ?? entry.filename ?? '');
      const rel = (isAbsolute(name) ? relative(packageDirectory, name) : name).replace(/\\/g, '/').replace(/^\.\//, '');
      return { ...entry, file: rel, filename: rel };
    })
    .filter((entry) => !entry.file.startsWith('..') && (!hasProduction || entry.file.startsWith('production/')));
};

/** First candidate that answers `--version`, with its major version. */
const findTool = async (candidates: readonly string[], cwd: string): Promise<{ name: string; major: number } | null> => {
  for (const name of candidates) {
    const result = await runTool({ executable: name, args: ['--version'], cwd, timeoutMs: 10_000 });
    if (result.available && result.command.exitCode === 0) {
      const major = /version (\d+)\./.exec(result.command.stdout)?.[1];
      return { name, major: Number(major ?? 0) };
    }
  }
  return null;
};

/** MC/DC with clang source-based coverage (-fcoverage-mcdc, LLVM 18 or newer). */
const measureClangMcdc = async (request: CoverageRunRequest): Promise<ActivityEvidence<CoverageDetails>> => {
  const cwd = request.packageDirectory;
  if (!request.verification.requireMcdc) return mcdcWithout(false, '');

  const clang = await findTool(['clang', 'clang-20', 'clang-19', 'clang-18'], cwd);
  if (!clang || clang.major < 18) {
    return mcdcWithout(true, 'MC/DC coverage required, but clang 18 or newer is not available');
  }
  const profdata = await findTool([`llvm-profdata-${clang.major}`, 'llvm-profdata'], cwd);
  const cov = await findTool([`llvm-cov-${clang.major}`, 'llvm-cov'], cwd);
  if (!profdata || !cov) {
    return mcdcWithout(true, 'MC/DC coverage required, but llvm-profdata / llvm-cov are not available');
  }

  const compile = await compileHostPackage({
    packageDirectory: cwd,
    cStandard: request.verification.cStandard,
    compiler: clang.name,
    defines: request.defines,
    // Coverage build only: warnings are judged by the host-compilation gate.
    extraFlags: ['-Wno-error', '-fprofile-instr-generate', '-fcoverage-mapping', '-fcoverage-mcdc', '-O0'],
    executableName: 'mcdc_test_runner.exe',
  });
  if (compile.status !== 'PASS') {
    return mcdcWithout(true, `MC/DC coverage build with clang failed: ${compile.summary}`, compile.command);
  }
  const exe = (compile.details as { executablePath: string }).executablePath;
  const raw = join(cwd, 'mcdc.profraw');
  const merged = join(cwd, 'mcdc.profdata');
  rmSync(raw, { force: true });
  rmSync(merged, { force: true });
  await runTool({ executable: exe, args: [], cwd, timeoutMs: request.timeoutMs ?? 30_000, env: { LLVM_PROFILE_FILE: raw } });
  const merge = await runTool({ executable: profdata.name, args: ['merge', '-sparse', raw, '-o', merged], cwd });
  if (merge.command.exitCode !== 0) {
    return mcdcWithout(true, `MC/DC profile could not be merged: ${merge.command.stderr}`, compile.command);
  }
  const exported = await runTool({
    executable: cov.name,
    args: ['export', exe, `-instr-profile=${merged}`],
    cwd,
    maxBufferBytes: 64 * 1024 * 1024,
    timeoutMs: 120_000,
  });
  let json: any;
  try {
    json = JSON.parse(exported.command.stdout);
  } catch {
    return mcdcWithout(true, `MC/DC report could not be read: ${exported.command.stderr.slice(0, 500)}`, compile.command);
  }
  const report = {
    data: (json.data ?? []).map((item: any) => ({
      files: productionOnly(cwd, item.files ?? []),
      functions: item.functions ?? [],
    })),
  };
  const evidence = { ...parseLlvmCovJson(report, request).mcdc, command: compile.command };

  // Decisions clang did not instrument (too many conditions, nesting) are not measured, so no PASS.
  const skipped = [...`${compile.command?.stderr ?? ''}`.matchAll(/^(.+?):(\d+):\d+: warning: (unsupported MC\/DC[^\[\r\n]*)/gm)]
    .map((match) => ({
      file: match[1].replace(/\\/g, '/'), line: Number(match[2]), functionName: 'unknown', kind: 'condition' as const,
      reason: match[3].trim(), requiredAction: 'Split the decision so it can be measured, or analyse it manually',
    }))
    .filter((entry) => isProductionFile(entry.file));
  if (skipped.length === 0) return evidence;
  const details = evidence.details ?? emptyDetails(100);
  return {
    ...evidence,
    status: evidence.status === 'NOT_RUN' ? 'NOT_RUN' : 'FAIL',
    summary: `${evidence.summary}; ${skipped.length} decision(s) skipped by clang and not measured`,
    details: { ...details, uncovered: [...details.uncovered, ...skipped] },
  };
};

export const measureCoverage = async (
  request: CoverageRunRequest,
): Promise<CoverageTriple> => {
  const directory = request.packageDirectory;
  const notMeasured = async (reason: string, command: CommandEvidence | null): Promise<CoverageTriple> => {
    const evidence = (activity: 'statement-coverage' | 'branch-coverage', threshold: number) =>
      ({ activity, status: 'NOT_RUN' as const, summary: reason, command, details: emptyDetails(threshold) });
    return {
      statement: evidence('statement-coverage', request.verification.statementCoverageTarget),
      branch: evidence('branch-coverage', request.verification.branchCoverageTarget),
      mcdc: await measureClangMcdc(request),
    };
  };

  // Stale counters of an earlier run would be added to this one.
  for (const suffix of ['.gcda', '.gcno', '.gcov.json.gz']) {
    for (const file of listFiles(directory, suffix)) rmSync(file, { force: true });
  }

  const compileResult = await compileHostPackage({
    packageDirectory: directory,
    cStandard: request.verification.cStandard,
    compiler: request.compiler,
    defines: request.defines,
    extraFlags: ['--coverage', '-O0'],
    executableName: 'coverage_test_runner.exe',
  });

  if (compileResult.status === 'NOT_RUN' || compileResult.status === 'FAIL') {
    return notMeasured(`Compilation with coverage flags failed or compiler unavailable: ${compileResult.summary}`, compileResult.command);
  }

  const runExe = (compileResult.details as { executablePath: string }).executablePath;
  await runTool({
    executable: runExe,
    args: [],
    cwd: directory,
    timeoutMs: request.timeoutMs ?? 30_000,
  });

  // The compiler names the note files after the output and the source, so read the names it really wrote.
  const notes = listFiles(directory, '.gcno').map((file) => relative(directory, file));
  if (notes.length === 0) {
    return notMeasured('The compiler wrote no .gcno coverage notes', compileResult.command);
  }

  const gcovResult = await runTool({
    executable: request.compiler?.replace(/gcc(?=(\.exe)?$)/, 'gcov') ?? 'gcov',
    args: ['--json-format', '--branch-probabilities', ...notes],
    cwd: directory,
  });

  if (!gcovResult.available || gcovResult.command.exitCode !== 0) {
    return notMeasured(
      `gcov tool execution failed or was unavailable: ${gcovResult.command.stderr || (gcovResult.error?.message ?? 'gcov execution failed')}`,
      gcovResult.command,
    );
  }

  const allFiles: any[] = [];
  try {
    const zlib = await import('node:zlib');
    for (const gz of listFiles(directory, '.gcov.json.gz')) {
      const parsed = JSON.parse(zlib.gunzipSync(readFileSync(gz)).toString('utf-8'));
      allFiles.push(...(parsed.files ?? []));
    }
  } catch (error) {
    return notMeasured(`gcov report could not be read: ${error instanceof Error ? error.message : String(error)}`, gcovResult.command);
  }

  const gcc = parseGcovJson({ files: productionOnly(directory, allFiles) }, request);
  return {
    statement: { ...gcc.statement, command: gcovResult.command },
    branch: { ...gcc.branch, command: gcovResult.command },
    mcdc: await measureClangMcdc(request),
  };
};

export const measureMcdc = async (
  request: CoverageRunRequest,
): Promise<ActivityEvidence<CoverageDetails>> => {
  const result = await measureCoverage(request);
  return result.mcdc;
};

export interface SMCoverageAdapter {
  measureCoverage(request: CoverageRunRequest): Promise<{
    statement: ActivityEvidence<CoverageDetails>;
    branch: ActivityEvidence<CoverageDetails>;
    mcdc: ActivityEvidence<CoverageDetails>;
  }>;
  measureMcdc(request: CoverageRunRequest): Promise<ActivityEvidence<CoverageDetails>>;
}

export const createDefaultCoverageAdapter = (): SMCoverageAdapter => ({
  measureCoverage,
  measureMcdc,
});
