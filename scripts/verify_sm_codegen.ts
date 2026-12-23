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

export interface VerifySmCodegenOptions {
  modelPath?: string;
  outputDir?: string;
  targetId?: string;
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

  for (let i = 0; i < rawArgs.length; i++) {
    if (rawArgs[i] === '--model' && i + 1 < rawArgs.length) {
      modelPath = rawArgs[++i];
    } else if (rawArgs[i] === '--output' && i + 1 < rawArgs.length) {
      outputDir = rawArgs[++i];
    } else if (rawArgs[i] === '--target' && i + 1 < rawArgs.length) {
      targetId = rawArgs[++i];
    }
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

  const ir = targetId
    ? {
        ...built.ir,
        verification: {
          ...built.ir.verification,
          targetId,
        },
      }
    : built.ir;

  if (targetId) {
    log(`Applied target override: ${targetId}`);
  }

  log(`Model states: ${Object.keys(ir.states).length}, C standard: ${ir.verification.cStandard}`);

  // Render complete verification package
  const artifacts = generateCArtifacts(ir, {
    includeVerificationPackage: true,
  });

  const resolvedOutputDir = outputDir ? resolve(process.cwd(), outputDir) : undefined;
  if (resolvedOutputDir) {
    mkdirSync(resolvedOutputDir, { recursive: true });
    for (const file of artifacts.files) {
      const fullPath = join(resolvedOutputDir, file.name);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, file.content, 'utf-8');
    }
    log(`Wrote ${artifacts.files.length} artifacts to: ${resolvedOutputDir}`);
  }

  // Run pipeline orchestration
  const pipelineOutputDir = resolvedOutputDir
    ?? createGeneratedCodeTestWorkspace('pipeline-cli').directory;

  const bundle = await runVerificationPipeline({
    ir,
    outputDirectory: pipelineOutputDir,
    adapters: createDefaultAdapters(),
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
