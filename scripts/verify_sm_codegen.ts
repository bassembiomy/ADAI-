import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseGateFixture } from '../src/utils/stateMachine/smFixtures';
import { migrateStateMachineModel } from '../src/utils/stateMachine/smModelMigration';
import { buildSemanticModel } from '../src/utils/stateMachine/smSemanticBuilder';
import { generateCArtifacts } from '../src/utils/stateMachine/smCGenerator';
import {
  createDefaultAdapters,
  runVerificationPipeline,
} from '../src/utils/stateMachine/smPipelineOrchestrator';
import { createGeneratedCodeTestWorkspace } from '../src/utils/generatedCodeTestWorkspace';
import { analyzeSemanticModel } from '../src/utils/smAnalysisEngine';
import { renderTestingReport } from '../src/utils/stateMachine/smReports';
import {
  parseProjectJustifications,
  type ProjectJustification,
  type ProjectJustificationFile,
} from '../src/utils/stateMachine/smCoverageJustifications';
import { renderIntegrationGuide } from '../src/utils/stateMachine/smIntegrationGuide';
import type { UncoveredCode } from '../src/utils/stateMachine/smCoverageRunner';
import { getDefaultTargetRegistry } from '../src/engine/targetPacks/defaultTargetPacks';
import type { LegacyStateMachineModel } from '../src/utils/stateMachine/smModel';
import type {
  VerificationActivity,
  VerificationStatus,
} from '../src/utils/stateMachine/smVerificationEvidence';

/** Set to '1' only in a CI job whose runner lacks the tools for LINUX_JOB_ACTIVITIES. */
export const TOOL_GATES_IN_LINUX_JOB_ENV = 'ADIA_TOOL_GATES_IN_LINUX_JOB';

/** Activities that job hands to the mass-production-gate-linux job. */
export const LINUX_JOB_ACTIVITIES = [
  'sanitizers',
  'static-analysis',
  'misra-analysis',
  'target-compilation',
] as const;

// A Record so that the compiler rejects this list when VerificationActivity changes.
const EXPECTED_ACTIVITIES: Record<VerificationActivity, true> = {
  'structural': true,
  'semantic': true,
  'test-generation': true,
  'host-compilation': true,
  'host-runtime': true,
  'sanitizers': true,
  'statement-coverage': true,
  'branch-coverage': true,
  'mcdc-coverage': true,
  'differential': true,
  'static-analysis': true,
  'misra-analysis': true,
  'target-compilation': true,
  'hardware': true,
};

export interface ReleaseDecision {
  accepted: boolean;
  reasons: string[];
  handedOver: string[];
}

export const decideRelease = (
  bundle: {
    acceptance: boolean;
    activities: Readonly<Record<string, { status: VerificationStatus }>>;
  },
  toolGatesInLinuxJob: boolean,
): ReleaseDecision => {
  const satisfied = (status: VerificationStatus) => status === 'PASS' || status === 'NOT_APPLICABLE';

  if (!toolGatesInLinuxJob) {
    const reasons: string[] = Array.isArray((bundle as any).reasons) ? [...(bundle as any).reasons] : [];
    if (reasons.length === 0 && !bundle.acceptance) {
      for (const [name, act] of Object.entries(bundle.activities)) {
        if (!satisfied(act.status) && act.status !== 'PENDING') {
          reasons.push(`${name} was ${act.status}`);
        }
      }
    }
    return { accepted: bundle.acceptance, reasons, handedOver: [] };
  }

  const linux: readonly string[] = LINUX_JOB_ACTIVITIES;
  const reasons: string[] = [];
  const handedOver: string[] = [];
  const names = new Set([...Object.keys(EXPECTED_ACTIVITIES), ...Object.keys(bundle.activities)]);
  for (const name of names) {
    const status = bundle.activities[name]?.status;
    if (linux.includes(name)) {
      if (status !== undefined && !satisfied(status)) handedOver.push(name);
    } else if (status === undefined) {
      reasons.push(`${name} was missing`);
    } else if (!(status === 'PASS'
      || (name === 'mcdc-coverage' && status === 'NOT_APPLICABLE')
      || (name === 'hardware' && status === 'PENDING'))) {
      reasons.push(`${name} was ${status}`);
    }
  }
  return { accepted: reasons.length === 0, reasons, handedOver };
};

/** The tools of a model that names none of its own. */
export const DEFAULT_STATIC_ANALYSIS_TOOL = 'clang-tidy';
export const DEFAULT_MISRA_TOOL = 'cppcheck-misra';

export const USAGE = `Usage: npm run verify:sm:codegen -- [options]
  --model <file.adia>            the project to verify (default: the reviewed release fixture)
  --output <folder>              where the package, INTEGRATION_GUIDE.md, the test report and the evidence are written
  --target <id>                  also compile for this microcontroller: ${getDefaultTargetRegistry().getAllTargetIds().join(', ')}
  --mcdc                         require 100 % MC/DC coverage too (needs clang 18 or later)
  --justifications <file.json>   reviewed reasons for the code that no test can reach
  --write-justifications <file>  write the open coverage gaps as such a file, with the reasons left empty
  --help                         this text
clang-tidy and cppcheck (MISRA C:2012 addon) always run.`;

/** The gaps the run left open, as a justification file to be reviewed and filled in. */
export const justificationTemplate = (
  modelHash: string,
  activities: Readonly<Record<string, { details?: unknown }>>,
  packageDirectory: string,
  kept: readonly ProjectJustification[] = [],
): ProjectJustificationFile => {
  const entries: ProjectJustification[] = [...kept];
  for (const name of ['statement-coverage', 'branch-coverage', 'mcdc-coverage']) {
    const gaps = (activities[name]?.details as { uncovered?: readonly UncoveredCode[] } | undefined)?.uncovered ?? [];
    for (const gap of gaps) {
      const file = resolve(packageDirectory, gap.file);
      const code = existsSync(file) ? (readFileSync(file, 'utf-8').split('\n')[gap.line - 1] ?? '').trim() : '';
      if (entries.some((entry) => entry.functionName === gap.functionName && entry.kind === gap.kind && entry.code === code)) continue;
      entries.push({ functionName: gap.functionName, kind: gap.kind, code, reason: '', reviewedBy: '' });
    }
  }
  return { schemaVersion: 1, modelHash, entries };
};

export interface VerifySmCodegenOptions {
  modelPath?: string;
  outputDir?: string;
  targetId?: string;
  requireMcdc?: boolean;
  justificationsPath?: string;
  writeJustificationsPath?: string;
  log?: (message: string) => void;
  error?: (message: string) => void;
}

export const runVerifySmCodegen = async (
  rawArgs: string[] = [],
  customOptions?: VerifySmCodegenOptions,
): Promise<number> => {
  const log = customOptions?.log ?? console.log;
  const errLog = customOptions?.error ?? console.error;

  let modelPath = customOptions?.modelPath;
  let outputDir = customOptions?.outputDir;
  let targetId = customOptions?.targetId;

  let requireMcdc = customOptions?.requireMcdc ?? false;
  let justificationsPath = customOptions?.justificationsPath;
  let writeJustificationsPath = customOptions?.writeJustificationsPath;

  for (let i = 0; i < rawArgs.length; i++) {
    if (rawArgs[i] === '--model' && i + 1 < rawArgs.length) {
      modelPath = rawArgs[++i];
    } else if (rawArgs[i] === '--output' && i + 1 < rawArgs.length) {
      outputDir = rawArgs[++i];
    } else if (rawArgs[i] === '--target' && i + 1 < rawArgs.length) {
      targetId = rawArgs[++i];
    } else if (rawArgs[i] === '--justifications' && i + 1 < rawArgs.length) {
      justificationsPath = rawArgs[++i];
    } else if (rawArgs[i] === '--write-justifications' && i + 1 < rawArgs.length) {
      writeJustificationsPath = rawArgs[++i];
    } else if (rawArgs[i] === '--mcdc') {
      requireMcdc = true;
    } else if (rawArgs[i] === '--help') {
      log(USAGE);
      return 0;
    } else {
      errLog(`[FAIL] Unknown or incomplete option: ${rawArgs[i]}\n${USAGE}`);
      return 1;
    }
  }
  const targets = getDefaultTargetRegistry().getAllTargetIds();
  if (targetId && !targets.includes(targetId)) {
    errLog(`[FAIL] Unknown target: ${targetId}. Known targets: ${targets.join(', ')}`);
    return 1;
  }

  log('=== ADIA State Machine Code Verification Pipeline ===');

  let rawModel: LegacyStateMachineModel;
  if (modelPath) {
    const resolvedPath = resolve(process.cwd(), modelPath);
    if (!existsSync(resolvedPath)) {
      errLog(`[FAIL] Model file not found: ${resolvedPath}`);
      return 1;
    }
    try {
      const content = readFileSync(resolvedPath, 'utf-8');
      rawModel = JSON.parse(content);
      log(`Loaded model from: ${modelPath}`);
    } catch (e) {
      errLog(`[FAIL] Could not parse model JSON: ${String(e)}`);
      return 1;
    }
  } else {
    log('No --model specified, using the default reviewed release fixture');
    rawModel = releaseGateFixture();
  }

  const migrated = migrateStateMachineModel(rawModel);
  const built = buildSemanticModel(migrated.model);
  const errorDiagnostics = built.diagnostics.filter((d) => d.severity === 'error');
  if (!built.ir || errorDiagnostics.length > 0) {
    errLog(`[FAIL] Model validation failed with ${errorDiagnostics.length} error(s):`);
    for (const d of errorDiagnostics) {
      errLog(`  - [${d.code}] ${d.message}`);
    }
    return 1;
  }

  const settings = built.ir.verification;
  const ir = {
    ...built.ir,
    verification: {
      ...settings,
      targetId: targetId ?? settings.targetId,
      requireMcdc: requireMcdc || settings.requireMcdc,
      staticAnalysisToolId: settings.staticAnalysisToolId || DEFAULT_STATIC_ANALYSIS_TOOL,
      misraToolId: settings.misraToolId || DEFAULT_MISRA_TOOL,
    },
  };

  let justifications: readonly ProjectJustification[] = [];
  if (justificationsPath) {
    const file = resolve(process.cwd(), justificationsPath);
    if (!existsSync(file)) {
      errLog(`[FAIL] Justification file not found: ${file}`);
      return 1;
    }
    const parsed = parseProjectJustifications(readFileSync(file, 'utf-8'), ir.modelHash);
    if (parsed.problems.length > 0) {
      errLog(`[FAIL] Justification file ${justificationsPath} is not valid:`);
      for (const problem of parsed.problems) errLog(`  - ${problem}`);
      return 1;
    }
    justifications = parsed.entries;
    log(`Reviewed justifications: ${justifications.length}`);
  }

  if (targetId) {
    log(`Applied target override: ${targetId}`);
  }

  log(`Model states: ${Object.keys(ir.states).length}, C standard: ${ir.verification.cStandard}`);

  // Render complete verification package
  const artifacts = generateCArtifacts(ir, {
    includeVerificationPackage: true,
    directedTests: true,
  });

  const resolvedOutputDir = outputDir ? resolve(process.cwd(), outputDir) : undefined;
  if (resolvedOutputDir) {
    mkdirSync(resolvedOutputDir, { recursive: true });
    for (const file of artifacts.files) {
      const fullPath = join(resolvedOutputDir, file.name);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, file.content, 'utf-8');
    }
    writeFileSync(join(resolvedOutputDir, 'INTEGRATION_GUIDE.md'),
      renderIntegrationGuide(ir, artifacts.files.filter((file) => file.name.startsWith('production/'))), 'utf-8');
    log(`Wrote ${artifacts.files.length} artifacts and INTEGRATION_GUIDE.md to: ${resolvedOutputDir}`);
  }

  // Run pipeline orchestration
  const pipelineOutputDir = resolvedOutputDir
    ?? createGeneratedCodeTestWorkspace('pipeline-cli').directory;

  const bundle = await runVerificationPipeline({
    ir,
    outputDirectory: pipelineOutputDir,
    adapters: createDefaultAdapters(),
    directedTests: true,
    justifications,
  });

  log('');
  log('--- Independent Verification Activities ---');
  for (const [activityName, act] of Object.entries(bundle.activities)) {
    const statusStr = act.status.toUpperCase();
    const durStr = act.command?.durationMs !== undefined ? `${act.command.durationMs.toFixed(1)}ms` : 'N/A';
    const cmdStr = act.command ? ` [${act.command.executable} ${act.command.args.join(' ')}]` : '';
    log(`  ${activityName.padEnd(22)}: [${statusStr}] (${durStr})${cmdStr}`);
    if (act.summary) {
      log(`    -> ${act.summary}`);
    }
    if (act.status === 'FAIL' && act.command?.stderr) {
      log(`    -> STDERR:\n${act.command.stderr}`);
    }
  }

  log('');
  if (!ir.verification.targetId) {
    log(`Not compiled for a microcontroller: add --target <id> (${targets.join(', ')})`);
    log('');
  }
  if (writeJustificationsPath) {
    const template = justificationTemplate(ir.modelHash ?? 'unknown', bundle.activities, pipelineOutputDir, justifications);
    const file = resolve(process.cwd(), writeJustificationsPath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(template, null, 2)}\n`, 'utf-8');
    log(`Wrote ${template.entries.length} coverage gap(s) to review to: ${file}`);
    log('');
  }
  log('--- Final Acceptance Decision ---');
  log(`Overall Status: ${bundle.overallStatus}`);
  const toolGatesInLinuxJob = process.env[TOOL_GATES_IN_LINUX_JOB_ENV] === '1';
  const { accepted, reasons, handedOver } = decideRelease(bundle, toolGatesInLinuxJob);
  const acceptedText = toolGatesInLinuxJob ? 'ACCEPTED (PASS) for the gates of this job only' : 'ACCEPTED (PASS)';
  log(`Acceptance:     ${accepted ? acceptedText : 'REJECTED (FAIL / UNMET GATES)'}`);
  if (handedOver.length > 0) {
    log(`Not checked here (checked by the mass-production-gate-linux job): ${handedOver.join(', ')}`);
  }
  if (reasons.length > 0) {
    log('Reasons:');
    for (const reason of reasons) {
      log(`  - ${reason}`);
    }
  }

  if (resolvedOutputDir) {
    const analysis = analyzeSemanticModel(ir);
    const reportContent = renderTestingReport(analysis, bundle, ir);
    const reportFile = join(resolvedOutputDir, 'verification', 'sm_testing_report.md');
    mkdirSync(dirname(reportFile), { recursive: true });
    writeFileSync(reportFile, reportContent, 'utf-8');
    const bundleFile = join(resolvedOutputDir, 'verification', 'sm_verification_bundle.json');
    writeFileSync(bundleFile, JSON.stringify(bundle, null, 2), 'utf-8');
    log(`\nUpdated honest verification bundle & report in ${resolvedOutputDir}/verification/`);
  }

  return accepted ? 0 : 1;
};

const isMainModule = process.argv[1] && (
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
  || process.argv[1].endsWith('verify_sm_codegen.ts')
);

if (isMainModule) {
  runVerifySmCodegen(process.argv.slice(2)).then((code) => {
    process.exit(code);
  }).catch((err) => {
    console.error('Fatal CLI error:', err);
    process.exit(1);
  });
}
