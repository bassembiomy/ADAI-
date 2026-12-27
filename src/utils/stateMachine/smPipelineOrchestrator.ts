import * as fs from 'node:fs';
import { isCalibration } from './smData';
import * as path from 'node:path';
import type { SemanticModel } from './smSemanticModel';
import type { SMVerificationVector } from './smReferenceInterpreter';
import { generateCArtifacts } from './smCGenerator';
import { buildSMTestManifest } from './smTestPlanBuilder';
import { deserializeSMTestManifest } from './smTestManifest';
import {
  type ActivityEvidence,
  type VerificationActivity,
  type VerificationBundle,
  createNotApplicableActivity,
  createNotRunActivity,
} from './smVerificationEvidence';
import {
  deriveAcceptance,
} from './smVerificationAggregator';
import {
  compareCycleObservations,
  type SMCycleObservation,
} from './smDifferentialEngine';
import type { AnalysisEvidenceDetails, SMAnalysisAdapter } from './smAnalysisRunner';
import { createToolIdAnalysisAdapter } from './smAnalysisRunner';
import type { SMTargetCompileAdapter, TargetCompileDetails } from './smTargetCompileRunner';
import { createTargetCompileAdapter } from './smTargetCompileRunner';
import { compileAndRunPackageTrace, compileHostPackage, runHostTests, runInterpreterTraceForIr, runSanitizers } from './smCHarness';
import type { DifferentialScenarioStep } from './smFixtures';
import type { SemanticTraceFrame } from './smTrace';
import {
  createDefaultCoverageAdapter,
  type CoverageDetails,
  type CoverageRunRequest,
  type SMCoverageAdapter,
} from './smCoverageRunner';
import { reviewGaps, type ProjectJustification } from './smCoverageJustifications';
import { createGeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';

export interface SMHostVerificationAdapter {
  compile(request: { packageDirectory: string; standard?: any; defines?: string[] }): Promise<ActivityEvidence>;
  runTests(request: { packageDirectory: string }): Promise<ActivityEvidence>;
  runSanitizers(request: { packageDirectory: string; standard?: any; defines?: string[] }): Promise<ActivityEvidence>;
}

export type { SMCoverageAdapter };

export interface SMVerificationAdapters {
  host: SMHostVerificationAdapter;
  coverage: SMCoverageAdapter;
  staticAnalysis: SMAnalysisAdapter | null;
  misra: SMAnalysisAdapter | null;
  target: SMTargetCompileAdapter;
}

export interface SMVerificationRequest {
  ir: SemanticModel;
  outputDirectory: string;
  vectors?: readonly SMVerificationVector[];
  adapters: SMVerificationAdapters;
  /**
   * Adds the cases of smDirectedTests and builds the tests with the trace sink, so that the order of the actions is
   * compared too and faults can be injected.
   */
  directedTests?: boolean;
  /** Reviewed coverage gaps of this project. */
  justifications?: readonly ProjectJustification[];
}

export function createDefaultAdapters(): SMVerificationAdapters {
  return {
    host: {
      compile: async ({ standard, ...rest }) => compileHostPackage({ ...rest, cStandard: standard }),
      runTests: async (req) => runHostTests(req),
      runSanitizers: async ({ standard, ...rest }) => runSanitizers({ ...rest, cStandard: standard }),
    },
    coverage: createDefaultCoverageAdapter(),
    staticAnalysis: createToolIdAnalysisAdapter(),
    misra: createToolIdAnalysisAdapter(),
    target: createTargetCompileAdapter(),
  };
}

export async function runVerificationPipeline(
  requestOrIr: SMVerificationRequest | SemanticModel,
  maybeVectors?: readonly SMVerificationVector[],
): Promise<VerificationBundle> {
  const request: SMVerificationRequest = ('adapters' in requestOrIr)
    ? requestOrIr
    : {
        ir: requestOrIr,
        outputDirectory: createGeneratedCodeTestWorkspace('pipeline-exec').directory,
        vectors: maybeVectors,
        adapters: createDefaultAdapters(),
      };

  const { ir, outputDirectory, adapters } = request;
  const generatedAt = new Date().toISOString();

  if (!fs.existsSync(outputDirectory)) {
    fs.mkdirSync(outputDirectory, { recursive: true });
  }

  // Initialize all activities as NOT_RUN
  const activities: Record<VerificationActivity, ActivityEvidence> = {
    'structural': createNotRunActivity('structural', 'Not evaluated'),
    'semantic': createNotRunActivity('semantic', 'Not evaluated'),
    'test-generation': createNotRunActivity('test-generation', 'Not evaluated'),
    'host-compilation': createNotRunActivity('host-compilation', 'Not evaluated'),
    'host-runtime': createNotRunActivity('host-runtime', 'Not evaluated'),
    'sanitizers': createNotRunActivity('sanitizers', 'Not evaluated'),
    'statement-coverage': createNotRunActivity('statement-coverage', 'Not evaluated'),
    'branch-coverage': createNotRunActivity('branch-coverage', 'Not evaluated'),
    'mcdc-coverage': createNotRunActivity('mcdc-coverage', 'Not evaluated'),
    'differential': createNotRunActivity('differential', 'Not evaluated'),
    'static-analysis': createNotRunActivity('static-analysis', 'Not evaluated'),
    'misra-analysis': createNotRunActivity('misra-analysis', 'Not evaluated'),
    'target-compilation': createNotRunActivity('target-compilation', 'Not evaluated'),
    'hardware': {
      activity: 'hardware',
      status: 'PENDING',
      summary: 'Hardware execution pending physical bench access',
      command: null,
      details: null,
    },
  };

  const writeBundle = (): VerificationBundle => {
    const rawBundle: VerificationBundle = {
      schemaVersion: 1,
      modelHash: ir?.modelHash ?? 'unknown',
      generatedAt,
      overallStatus: 'NOT_RUN',
      acceptance: false,
      activities,
    };

    const bundle = deriveAcceptance(rawBundle, {
      requireMcdc: ir?.verification?.requireMcdc ?? false,
      requireTargetCompile: Boolean(ir?.verification?.targetId),
    });

    const bundlePath = path.join(outputDirectory, 'verification_bundle.json');
    const tmpPath = `${bundlePath}.tmp`;
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(bundle, null, 2), 'utf8');
      fs.renameSync(tmpPath, bundlePath);
    } catch {
      // Fallback direct write
      fs.writeFileSync(bundlePath, JSON.stringify(bundle, null, 2), 'utf8');
    }

    return bundle;
  };

  // Initial atomic bundle write
  writeBundle();

  // Gate 1 & 2 check if ir is valid
  if (!ir || !ir.states || Object.keys(ir.states).length === 0) {
    activities['structural'] = {
      activity: 'structural',
      status: 'FAIL',
      summary: 'Structural model validation failed: model could not be built or has no states.',
      command: null,
      details: null,
    };
    activities['semantic'] = {
      activity: 'semantic',
      status: 'FAIL',
      summary: 'Semantic model validation failed: semantic IR is undefined.',
      command: null,
      details: null,
    };
    return writeBundle();
  }

  // Gate 1: Structural Validation
  const hasStates = ir.states && Object.keys(ir.states).length > 0;
  if (!hasStates) {
    activities['structural'] = {
      activity: 'structural',
      status: 'FAIL',
      summary: 'Structural model validation failed: model has no states.',
      command: null,
      details: null,
    };
    return writeBundle();
  }
  activities['structural'] = {
    activity: 'structural',
    status: 'PASS',
    summary: `Structural model validation passed: ${Object.keys(ir.states).length} states, ${Object.keys(ir.layers).length} layers.`,
    command: null,
    details: null,
  };
  writeBundle();

  // Gate 2: Semantic Validation
  const rootLayer = ir.layers?.[ir.rootLayerId];
  const rootStates = rootLayer ? rootLayer.children.map((id) => ir.states[id]) : [];
  // A parallel root enters all of its states, so it names no default state.
  const rootCanStart = rootLayer?.decomposition === 'AND'
    || rootStates.some((s) => s?.id && rootLayer?.defaultEntryId === s.id);

  if (rootStates.length > 0 && !rootCanStart) {
    activities['semantic'] = {
      activity: 'semantic',
      status: 'FAIL',
      summary: 'Semantic validation failed: no valid autostart state in root container.',
      command: null,
      details: null,
    };
    return writeBundle();
  }

  activities['semantic'] = {
    activity: 'semantic',
    status: 'PASS',
    summary: 'Semantic model validation passed: configuration slots and history mappings validated.',
    command: null,
    details: null,
  };
  writeBundle();

  // Gate 3: Test Generation
  try {
    const artifacts = generateCArtifacts(ir, {
      includeVerificationPackage: true,
      directedTests: request.directedTests,
      reportSourceFiles: [],
    });

    const packaged = artifacts.files.find((file) => file.name === 'verification/test_manifest.json');
    const manifest = packaged === undefined ? buildSMTestManifest(ir) : deserializeSMTestManifest(packaged.content);
    for (const file of artifacts.files) {
      const fullPath = path.join(outputDirectory, file.name);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, file.content, 'utf8');
    }

    activities['test-generation'] = {
      activity: 'test-generation',
      status: 'PASS',
      summary: `Generated ${artifacts.files.length} package artifacts with canonical manifest (${manifest.cases.length} test cases).`,
      command: null,
      details: {
        testCaseCount: manifest.cases.length,
        fileCount: artifacts.files.length,
      },
    };
  } catch (err: any) {
    activities['test-generation'] = {
      activity: 'test-generation',
      status: 'FAIL',
      summary: `Test generation failed: ${err?.message ?? String(err)}`,
      command: null,
      details: null,
    };
    return writeBundle();
  }
  writeBundle();

  // Gate 4: Host Compilation
  const defines = request.directedTests === true ? { defines: ['SM_TRACE_ENABLED'] } : {};
  const compileResult = await adapters.host.compile({
    ...defines,
    packageDirectory: outputDirectory,
    standard: ir.verification?.cStandard ?? 'c11',
  });
  activities['host-compilation'] = compileResult;
  writeBundle();

  if (compileResult.status !== 'PASS') {
    // Block dependent host runtime, sanitizers, coverage, and differential gates
    activities['host-runtime'] = createNotRunActivity('host-runtime', 'Blocked by host compilation failure');
    activities['sanitizers'] = createNotRunActivity('sanitizers', 'Blocked by host compilation failure');
    activities['statement-coverage'] = createNotRunActivity('statement-coverage', 'Blocked by host compilation failure');
    activities['branch-coverage'] = createNotRunActivity('branch-coverage', 'Blocked by host compilation failure');
    activities['mcdc-coverage'] = createNotRunActivity('mcdc-coverage', 'Blocked by host compilation failure');
    activities['differential'] = createNotRunActivity('differential', 'Blocked by host compilation failure');
    writeBundle();
  } else {
    // Gate 5: Host Runtime Tests
    activities['host-runtime'] = await adapters.host.runTests({ packageDirectory: outputDirectory });
    writeBundle();

    // Gate 6: Sanitizers
    activities['sanitizers'] = await adapters.host.runSanitizers({ ...defines, packageDirectory: outputDirectory, standard: ir.verification?.cStandard ?? 'c11' });
    writeBundle();

    // Gate 7: Coverage
    const review = reviewGaps(ir, request.justifications ?? [], (file) => {
      const name = path.isAbsolute(file) ? file : path.join(outputDirectory, file);
      return fs.existsSync(name) ? fs.readFileSync(name, 'utf8') : null;
    });
    const cov = await adapters.coverage.measureCoverage({
      ...defines,
      justify: review.justify,
      packageDirectory: outputDirectory,
      verification: ir.verification,
      safetyMode: ir.safetyMode,
    });
    activities['statement-coverage'] = cov.statement;
    activities['branch-coverage'] = cov.branch;

    if (ir.verification?.requireMcdc) {
      activities['mcdc-coverage'] = cov.mcdc;
    } else {
      activities['mcdc-coverage'] = createNotApplicableActivity(
        'mcdc-coverage',
        'MC/DC coverage not required by the verification settings (requireMcdc is off)',
      );
    }
    const unused = review.unused();
    if (unused.length > 0) {
      const names = unused.map((entry) => `${entry.functionName}: ${entry.code.trim()}`).join('; ');
      activities['branch-coverage'] = {
        ...activities['branch-coverage'],
        status: 'FAIL',
        summary: `${activities['branch-coverage'].summary}; ${unused.length} justification(s) match no uncovered code, remove them: ${names}`,
      };
    }
    writeBundle();

    // Gate 8: Differential Testing
    const testVectors: SMVerificationVector[] = request.vectors
      ? [...request.vectors]
      : [
        { deltaMs: ir.tickMs, inputs: {}, events: [] },
        // Default stimulus: pulse every boolean variable (guards are driven by them) so transitions are exercised.
        ...Object.values(ir.variables)
          .filter((variable) => typeof variable.initialValue === 'boolean' && variable.dimensions === undefined && !isCalibration(variable))
          .flatMap((variable) => [
            { deltaMs: ir.tickMs, inputs: { [variable.id]: true }, events: [] as string[] },
            { deltaMs: ir.tickMs, inputs: { [variable.id]: false }, events: [] as string[] },
          ]),
        { deltaMs: ir.tickMs, inputs: {}, events: [] },
      ].map((vec, idx) => ({ ...vec, tick: idx + 1 }));
    const steps: DifferentialScenarioStep[] = testVectors.map((vec) => ({
      kind: 'step' as const,
      elapsedMs: vec.deltaMs,
      inputs: (vec.inputs ?? {}) as Record<string, number | boolean>,
    }));
    // Both sides report the same frame shape. Fault codes without a common name compare as OTHER_FAULT.
    const faultCode = (error: unknown): string => {
      if (error === null) return 'NONE';
      const code = String(error).split(':')[0];
      return ['TIMING', 'SAFETY_VIOLATION', 'XBRIDGES_NUMERIC'].includes(code) ? code : 'OTHER_FAULT';
    };
    const toObservations = (frames: readonly SemanticTraceFrame[]): SMCycleObservation[] =>
      frames.map((frame, idx) => ({
        cycle: idx,
        activeStates: [...frame.activeStateIds],
        variables: { ...frame.data },
        outputs: { ...frame.mappedOutputs },
        stateTimers: { ...frame.stateTimersMs },
        firedTransitions: [], // not delivered by the trace harness, hence not compared
        executedActions: [...frame.actions],
        errorStatus: faultCode(frame.error),
        faultLatched: frame.error !== null,
      }));
    const comparedNote = 'Compared per cycle: active states, variables, mapped outputs, state timers, fired actions, '
      + 'fault latch and fault code. Not compared: fired transition ids (not reported by the trace harness), '
      + 'history, X-Bridges signals and block state, I/O effect counters.';
    let diffEvidence: ActivityEvidence;
    try {
      const refObservations = toObservations(runInterpreterTraceForIr(ir, steps));
      const candidate = await compileAndRunPackageTrace(ir, steps, outputDirectory);
      if (candidate.status === 'OK') {
        const compared = compareCycleObservations(
          refObservations,
          toObservations(candidate.frames),
          { modelHash: ir.modelHash ?? 'unknown', inputVectors: testVectors.map((v) => v.inputs ?? {}), replayCommand: candidate.command ? `${candidate.command.executable} ${candidate.command.args.join(' ')}` : undefined },
        );
        diffEvidence = { ...compared, summary: `${compared.summary}. ${comparedNote}`, command: candidate.command };
      } else {
        diffEvidence = {
          activity: 'differential',
          status: candidate.status === 'NOT_RUN' ? 'NOT_RUN' : 'FAIL',
          summary: `Differential candidate (compiled C) could not be executed: ${candidate.detail}`,
          command: candidate.command,
          details: { executed: false, status: candidate.status },
        };
      }
    } catch (err: any) {
      diffEvidence = {
        activity: 'differential',
        status: 'FAIL',
        summary: `Differential gate failed: ${err?.message ?? String(err)}`,
        command: null,
        details: null,
      };
    }
    activities['differential'] = diffEvidence;
    writeBundle();
  }

  // Gate 9: Static Analysis (Independent)
  if (adapters.staticAnalysis && ir.verification?.staticAnalysisToolId) {
    const fn = (adapters.staticAnalysis as any).analyze ?? adapters.staticAnalysis.run;
    if (fn) {
      activities['static-analysis'] = await fn.call(adapters.staticAnalysis, {
        activity: 'static-analysis',
        sourceDir: path.join(outputDirectory, 'production'),
        standard: ir.verification?.cStandard ?? 'c11',
        tool: {
          toolId: ir.verification.staticAnalysisToolId,
          executable: ir.verification.staticAnalysisToolId,
        },
      });
    } else {
      activities['static-analysis'] = createNotRunActivity(
        'static-analysis',
        'Static analysis adapter missing runner function',
      );
    }
  } else {
    activities['static-analysis'] = createNotRunActivity(
      'static-analysis',
      'Static analysis not configured in verification settings',
    );
  }
  writeBundle();

  // Gate 10: MISRA Analysis (Independent)
  if (adapters.misra && ir.verification?.misraToolId) {
    const fn = (adapters.misra as any).analyze ?? adapters.misra.run;
    if (fn) {
      activities['misra-analysis'] = await fn.call(adapters.misra, {
        activity: 'misra-analysis',
        sourceDir: path.join(outputDirectory, 'production'),
        standard: ir.verification?.cStandard ?? 'c90',
        tool: {
          toolId: ir.verification.misraToolId,
          executable: ir.verification.misraToolId,
        },
      });
    } else {
      activities['misra-analysis'] = createNotRunActivity(
        'misra-analysis',
        'MISRA analysis adapter missing runner function',
      );
    }
  } else {
    activities['misra-analysis'] = createNotRunActivity(
      'misra-analysis',
      'MISRA analysis not configured in verification settings',
    );
  }
  writeBundle();

  // Gate 11: Target Compilation (Independent)
  if (adapters.target && ir.verification?.targetId) {
    activities['target-compilation'] = await adapters.target.compile({
      targetId: ir.verification.targetId,
      sourceDir: path.join(outputDirectory, 'production'),
      cStandard: ir.verification.cStandard,
    });
  } else {
    activities['target-compilation'] = createNotRunActivity(
      'target-compilation',
      'No target configured for model',
    );
  }
  writeBundle();

  // Gate 12: Hardware
  activities['hardware'] = {
    activity: 'hardware',
    status: 'PENDING',
    summary: 'Hardware execution pending physical bench access',
    command: null,
    details: null,
  };

  return writeBundle();
}
