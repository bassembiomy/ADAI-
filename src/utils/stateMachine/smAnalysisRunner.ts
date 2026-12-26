import * as fs from 'node:fs';
import type { SMCStandard } from './smModel';
import {
  type ActivityEvidence,
  type CommandEvidence,
} from './smVerificationEvidence';
import { runTool } from './smToolRunner';
import { MISRA_C2012_CATEGORIES, MISRA_DEVIATIONS } from './smMisraCompliance';

export interface AnalysisToolConfig {
  toolId: string;
  executable: string;
  args?: readonly string[];
  rules?: readonly string[];
  env?: Record<string, string>;
  /** Maps the model's C standard to the spelling the tool wants (cppcheck: c90 -> c89). */
  standardMap?: Readonly<Record<string, string>>;
  /** MISRA checker: only misra-c2012 findings (and tool errors) belong to the gate. */
  misraOnly?: boolean;
}

export interface AnalysisRunnerRequest {
  activity: 'static-analysis' | 'misra-analysis';
  sourceDir: string;
  standard: SMCStandard;
  tool: AnalysisToolConfig;
  outputFile?: string;
  timeoutMs?: number;
}

export interface FindingLocation {
  file: string;
  line: number;
  column: number;
  ruleId: string;
  severity: 'mandatory' | 'required' | 'advisory' | 'info' | 'warning' | 'error';
  message: string;
}

export interface AnalysisDeviation {
  ruleId: string;
  file?: string;
  line?: number;
  justification: string;
}

export interface AnalysisSuppression {
  ruleId: string;
  file?: string;
  line?: number;
  reason: string;
}

export interface AnalysisFinding {
  ruleId: string;
  severity: 'mandatory' | 'required' | 'advisory' | 'info' | 'warning' | 'error';
  message: string;
  file: string;
  line: number;
  column: number;
  suppressed?: boolean;
  suppressionReason?: string;
  deviationJustification?: string;
}

export interface AnalysisEvidenceDetails {
  tool: string;
  version: string | null;
  rules: readonly string[];
  mandatoryCount: number;
  requiredCount: number;
  advisoryCount: number;
  deviations: readonly AnalysisDeviation[];
  suppressions: readonly AnalysisSuppression[];
  locations: readonly FindingLocation[];
}

export interface SMAnalysisAdapter {
  probe(): Promise<{ available: boolean; tool: string; version: string | null }>;
  run(request: AnalysisRunnerRequest): Promise<ActivityEvidence<AnalysisEvidenceDetails>>;
}

const ALLOWED_TOKENS = new Set(['sourceDir', 'outputFile', 'standard', 'sources']);

export function validateAnalyzerArgs(args: readonly string[] = []): void {
  for (const arg of args) {
    const matches = arg.matchAll(/\{([^{}]+)\}/g);
    for (const match of matches) {
      const token = match[1];
      if (!ALLOWED_TOKENS.has(token)) {
        throw new Error(
          `Unknown token in analyzer arguments: {${token}}. Allowed tokens are {sourceDir}, {outputFile}, {standard}, {sources}.`,
        );
      }
    }
  }
}

export function substituteTokens(
  args: readonly string[] = [],
  tokens: { sourceDir: string; outputFile: string; standard: string; sources?: readonly string[] },
): string[] {
  const out: string[] = [];
  for (const arg of args) {
    if (arg === '{sources}') {
      // One argument per source file; no shell, so no glob expansion by the tool runner.
      out.push(...(tokens.sources ?? []));
      continue;
    }
    out.push(
      arg
        .replaceAll('{sourceDir}', tokens.sourceDir)
        .replaceAll('{outputFile}', tokens.outputFile)
        .replaceAll('{standard}', tokens.standard),
    );
  }
  return out;
}

const listSourceFiles = (sourceDir: string): string[] => {
  try {
    return fs.readdirSync(sourceDir).filter((name) => name.endsWith('.c')).sort();
  } catch {
    return [];
  }
};

const FINDING_LINE = /^(.+?):(\d+):(\d+):\s*(warning|error|style|performance|portability|information|note)\s*:\s*(.*?)(?:\s+\[([^\]\s]+)\])?\s*$/;

const toSeverity = (raw: string): AnalysisFinding['severity'] | null => {
  switch (raw) {
    case 'error':
      return 'error';
    case 'warning':
    case 'style':
    case 'performance':
    case 'portability':
      return 'warning';
    case 'information':
      return 'info';
    default:
      return null; // 'note' lines belong to the previous finding
  }
};

const xmlUnescape = (value: string): string =>
  value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * Parses tool diagnostics into findings. Supports the clang-tidy / gcc line format
 * (`file:line:col: warning|error: message [check]`) and cppcheck `--xml` (version 2) output.
 */
export function parseToolFindings(output: string): AnalysisFinding[] {
  const findings: AnalysisFinding[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = FINDING_LINE.exec(line);
    if (!m) continue;
    const severity = toSeverity(m[4]);
    if (!severity) continue;
    findings.push({
      file: m[1],
      line: Number(m[2]),
      column: Number(m[3]),
      severity,
      message: m[5],
      ruleId: m[6] ?? 'unknown',
    });
  }
  const errorRe = /<error\b([^>]*?)(\/>|>([\s\S]*?)<\/error>)/g;
  let em: RegExpExecArray | null;
  while ((em = errorRe.exec(output)) !== null) {
    const attr = (name: string, text: string): string | null => {
      const am = new RegExp(`\\b${name}="([^"]*)"`).exec(text);
      return am ? xmlUnescape(am[1]) : null;
    };
    const severity = toSeverity(attr('severity', em[1]) ?? 'error');
    if (!severity) continue;
    const locMatch = /<location\b([^>]*?)\/?>/.exec(em[3] ?? '');
    findings.push({
      ruleId: attr('id', em[1]) ?? 'unknown',
      severity,
      message: attr('msg', em[1]) ?? '',
      file: locMatch ? attr('file', locMatch[1]) ?? '' : '',
      line: locMatch ? Number(attr('line', locMatch[1]) ?? 0) : 0,
      column: locMatch ? Number(attr('column', locMatch[1]) ?? 0) : 0,
    });
  }
  return findings;
}

const MISRA_RULE_ID = /^misra-c2012-(\d+\.\d+)$/;

/** Gives a misra-c2012 finding its official category and the reviewed deviation, if one applies. */
export function classifyMisraFinding(finding: AnalysisFinding): AnalysisFinding {
  const rule = MISRA_RULE_ID.exec(finding.ruleId)?.[1];
  if (rule === undefined) return finding;
  // An unknown number counts as Required (fail closed).
  const category = MISRA_C2012_CATEGORIES[rule] ?? 'Required';
  const deviation = category === 'Mandatory'
    ? undefined
    : MISRA_DEVIATIONS.find((entry) => entry.guideline === `Rule ${rule}`);
  return {
    ...finding,
    severity: category.toLowerCase() as AnalysisFinding['severity'],
    ...(deviation ? { deviationJustification: `${deviation.id}: ${deviation.rationale}` } : {}),
  };
}

export function normalizeAnalysisEvidence(params: {
  activity: 'static-analysis' | 'misra-analysis';
  tool: string;
  version?: string | null;
  rules?: readonly string[];
  findings: readonly AnalysisFinding[];
  command?: CommandEvidence | null;
}): ActivityEvidence<AnalysisEvidenceDetails> {
  const { activity, tool, version = null, rules = [], findings, command = null } = params;

  let mandatoryCount = 0;
  let requiredCount = 0;
  let advisoryCount = 0;
  let activeMandatoryCount = 0;
  let activeRequiredCount = 0;
  const deviations: AnalysisDeviation[] = [];
  const suppressions: AnalysisSuppression[] = [];
  const locations: FindingLocation[] = [];

  for (const finding of findings.map(classifyMisraFinding)) {
    locations.push({
      file: finding.file,
      line: finding.line,
      column: finding.column,
      ruleId: finding.ruleId,
      severity: finding.severity,
      message: finding.message,
    });

    const isMandatory = finding.severity === 'mandatory' || finding.severity === 'error';
    const isRequired = finding.severity === 'required' || finding.severity === 'warning';

    if (isMandatory) {
      mandatoryCount++;
    } else if (isRequired) {
      requiredCount++;
    } else {
      advisoryCount++;
    }

    if (finding.deviationJustification) {
      deviations.push({
        ruleId: finding.ruleId,
        file: finding.file,
        line: finding.line,
        justification: finding.deviationJustification,
      });
    }

    if (finding.suppressed) {
      suppressions.push({
        ruleId: finding.ruleId,
        file: finding.file,
        line: finding.line,
        reason: finding.suppressionReason ?? 'Suppressed without explicit justification',
      });
    }

    const isCovered = Boolean(finding.deviationJustification || finding.suppressed);
    if (!isCovered) {
      if (isMandatory) {
        activeMandatoryCount++;
      } else if (isRequired) {
        activeRequiredCount++;
      }
    }
  }

  const status = (activeMandatoryCount === 0 && activeRequiredCount === 0) ? 'PASS' : 'FAIL';
  const summary = status === 'PASS'
    ? `${activity} passed: 0 unsuppressed mandatory/required violations (${advisoryCount} advisory, ${deviations.length} deviations, ${suppressions.length} suppressions).`
    : `${activity} failed: ${activeMandatoryCount} unsuppressed mandatory, ${activeRequiredCount} unsuppressed required violations found.`;

  return {
    activity,
    status,
    summary,
    command,
    details: {
      tool,
      version,
      rules,
      mandatoryCount,
      requiredCount,
      advisoryCount,
      deviations,
      suppressions,
      locations,
    },
  };
}

export function createGenericAnalysisAdapter(
  config: AnalysisToolConfig,
): SMAnalysisAdapter {
  validateAnalyzerArgs(config.args ?? []);

  return {
    async probe() {
      const result = await runTool({
        executable: config.executable,
        args: ['--version'],
        cwd: process.cwd(),
        timeoutMs: 5000,
        versionArgs: ['--version'],
      });

      if (!result.available || result.command.exitCode !== 0) {
        return {
          available: false,
          tool: config.toolId,
          version: null,
        };
      }

      const versionMatch = result.command.stdout.match(/\b\d+\.\d+(?:\.\d+)?\b/);
      return {
        available: true,
        tool: config.toolId,
        version: versionMatch ? versionMatch[0] : null,
      };
    },

    async run(request: AnalysisRunnerRequest) {
      const outputFile = request.outputFile
        ?? (request.sourceDir ? `${request.sourceDir.replace(/[/\\]+$/, '')}/analysis_output.json` : 'analysis_output.json');

      const args = substituteTokens(config.args ?? [], {
        sourceDir: request.sourceDir,
        outputFile,
        standard: config.standardMap?.[request.standard] ?? request.standard,
        sources: listSourceFiles(request.sourceDir),
      });

      const result = await runTool({
        executable: config.executable,
        args,
        cwd: request.sourceDir,
        env: config.env,
        timeoutMs: request.timeoutMs ?? 60_000,
        versionArgs: ['--version'],
      });

      if (!result.available) {
        return {
          activity: request.activity,
          status: 'NOT_RUN',
          summary: `Configured analysis tool '${config.executable}' is not available on host: ${result.command.stderr || 'Command not found'}`,
          command: result.command,
          details: {
            tool: config.toolId,
            version: null,
            rules: config.rules ?? [],
            mandatoryCount: 0,
            requiredCount: 0,
            advisoryCount: 0,
            deviations: [],
            suppressions: [],
            locations: [],
          },
        };
      }

      const addonUnavailable = /failed to (execute|load) addon|did not find python|python.*(not found|no such file)/i
        .test(`${result.command.stdout}\n${result.command.stderr}`);
      if (addonUnavailable) {
        return {
          activity: request.activity,
          status: 'NOT_RUN',
          summary: `Analysis tool '${config.executable}' could not run its add-on (missing runtime): ${result.command.stderr.trim().split(/\r?\n/)[0] ?? ''}`,
          command: result.command,
          details: {
            tool: config.toolId,
            version: result.command.toolVersion,
            rules: config.rules ?? [],
            mandatoryCount: 0,
            requiredCount: 0,
            advisoryCount: 0,
            deviations: [],
            suppressions: [],
            locations: [],
          },
        };
      }

      const parsed = parseToolFindings(`${result.command.stdout}\n${result.command.stderr}`);
      const evidence = normalizeAnalysisEvidence({
        activity: request.activity,
        tool: config.toolId,
        version: result.command.toolVersion,
        rules: config.rules ?? [],
        findings: config.misraOnly
          ? parsed.filter((finding) => MISRA_RULE_ID.test(finding.ruleId) || finding.severity === 'error')
          : parsed,
        command: result.command,
      });
      if (evidence.status === 'PASS' && (result.timedOut || result.command.exitCode !== 0)) {
        return {
          ...evidence,
          status: 'FAIL',
          summary: result.timedOut
            ? `${request.activity} failed: tool '${config.executable}' timed out.`
            : `${request.activity} failed: tool '${config.executable}' exited with code ${result.command.exitCode} (no parsable finding).`,
        };
      }
      return evidence;
    },
  };
}

/** Built-in tool configurations keyed by the tool id stored in the model's verification settings. */
export const BUILTIN_ANALYSIS_TOOLS: Readonly<Record<string, AnalysisToolConfig>> = {
  'clang-tidy': {
    toolId: 'clang-tidy',
    executable: 'clang-tidy',
    // bugprone-easily-swappable-parameters is excluded: it is a style heuristic, not a MISRA C:2012 rule, and the
    // flagged parameters are generated internal layer/state ids whose call sites are produced and checked by the
    // generator. Recorded as a deviation in the SM code-verification plan (section 7).
    // bugprone-branch-clone: two decisions of a truth table, or two transitions, may have the same actions in the model;
    // each keeps its own branch so that it stays traceable.
    // DeprecatedOrUnsafeBufferHandling (reported for C11 only) asks for memset_s of the optional Annex K, which the C
    // libraries of the supported toolchains do not have.
    args: ['{sources}', '--checks=-*,clang-analyzer-*,bugprone-*,-bugprone-easily-swappable-parameters,-bugprone-branch-clone,-clang-analyzer-security.insecureAPI.DeprecatedOrUnsafeBufferHandling', '--warnings-as-errors=', '--', '-std={standard}', '-I{sourceDir}'],
    rules: ['clang-analyzer-*', 'bugprone-*'],
  },
  cppcheck: {
    toolId: 'cppcheck',
    executable: 'cppcheck',
    args: ['--xml', '--enable=warning,style,portability', '--inline-suppr', '--error-exitcode=1', '--std={standard}', '-I{sourceDir}', '{sources}'],
    standardMap: { c90: 'c89' },
    rules: ['cppcheck warning,style,portability'],
  },
  'cppcheck-misra': {
    toolId: 'cppcheck-misra',
    executable: 'cppcheck',
    // MISRA hits are 'style' messages. No --error-exitcode (advisory hits pass) and no inline suppressions.
    args: ['--xml', '--addon=misra', '--enable=style', '--std={standard}', '-I{sourceDir}', '{sources}'],
    misraOnly: true,
    standardMap: { c90: 'c89' },
    rules: ['MISRA C:2012 (cppcheck misra addon)'],
  },
};

/**
 * Adapter that resolves the tool from the request's tool id (the IR `staticAnalysisToolId` / `misraToolId`).
 * An id without a built-in configuration is NOT_RUN, never PASS.
 */
export function createToolIdAnalysisAdapter(
  configs: Readonly<Record<string, AnalysisToolConfig>> = BUILTIN_ANALYSIS_TOOLS,
): SMAnalysisAdapter {
  return {
    async probe() {
      const first = Object.values(configs)[0];
      return createGenericAnalysisAdapter(first).probe();
    },
    async run(request: AnalysisRunnerRequest) {
      const config = configs[request.tool.toolId];
      if (!config) {
        return {
          activity: request.activity,
          status: 'NOT_RUN',
          summary: `No built-in analysis configuration for tool id '${request.tool.toolId}'.`,
          command: null,
          details: {
            tool: request.tool.toolId,
            version: null,
            rules: [],
            mandatoryCount: 0,
            requiredCount: 0,
            advisoryCount: 0,
            deviations: [],
            suppressions: [],
            locations: [],
          },
        };
      }
      return createGenericAnalysisAdapter({ ...config, ...request.tool, args: config.args, executable: config.executable, standardMap: config.standardMap, rules: config.rules, misraOnly: config.misraOnly }).run(request);
    },
  };
}

export interface CFunctionMetrics {
  name: string;
  file?: string;
  cyclomaticComplexity: number;
  nestingDepth: number;
  linesOfCode: number;
  parameterCount: number;
  stackEstimateBytes: number | 'NOT_RUN';
}

/**
 * Calculates code metrics for functions in a C source string:
 * - Cyclomatic complexity (decision points)
 * - Maximum nesting depth
 * - Lines of code (body length)
 * - Parameter count
 * - Stack estimate (NOT_RUN when unsupported)
 */
export function calculateCFunctionMetrics(
  source: string,
  filename?: string,
): CFunctionMetrics[] {
  const results: CFunctionMetrics[] = [];

  // Match function signatures: return type, name, (params), followed by {
  // Exclude keywords like if, for, while, switch
  const funcRegex = /(?:^|\n)\s*(?:(?:static|inline|extern)\s+)*([a-zA-Z_][a-zA-Z0-9_*\s]+?)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([\s\S]*?)\)\s*\{/g;

  const reservedKeywords = new Set([
    'if', 'for', 'while', 'switch', 'else', 'return', 'sizeof',
  ]);

  let match: RegExpExecArray | null;
  while ((match = funcRegex.exec(source)) !== null) {
    const funcName = match[2];
    if (reservedKeywords.has(funcName)) {
      continue;
    }

    const paramStr = match[3].trim();
    let parameterCount = 0;
    if (paramStr && paramStr !== 'void') {
      parameterCount = paramStr.split(',').length;
    }

    const bodyStartIndex = match.index + match[0].length - 1; // index of '{'
    let braceCount = 0;
    let maxDepth = 0;
    let bodyEndIndex = -1;

    for (let i = bodyStartIndex; i < source.length; i++) {
      const char = source[i];
      if (char === '{') {
        braceCount++;
        if (braceCount > maxDepth) {
          maxDepth = braceCount;
        }
      } else if (char === '}') {
        braceCount--;
        if (braceCount === 0) {
          bodyEndIndex = i;
          break;
        }
      }
    }

    if (bodyEndIndex === -1) {
      continue;
    }

    const body = source.slice(bodyStartIndex, bodyEndIndex + 1);
    const bodyLines = body.split('\n');
    const linesOfCode = bodyLines.length;

    // Cyclomatic complexity starts at 1
    let complexity = 1;
    // Count branching tokens: if, for, while, case, &&, ||, ?
    const decisionMatches = body.match(/\b(if|for|while|case)\b|&&|\|\||\?/g);
    if (decisionMatches) {
      complexity += decisionMatches.length;
    }

    // Function nesting depth relative to function scope: maxDepth - 1
    const nestingDepth = Math.max(0, maxDepth - 1);

    results.push({
      name: funcName,
      file: filename,
      cyclomaticComplexity: complexity,
      nestingDepth,
      linesOfCode,
      parameterCount,
      stackEstimateBytes: 'NOT_RUN', // Unsupported stack estimation is NOT_RUN, never zero!
    });
  }

  return results;
}
