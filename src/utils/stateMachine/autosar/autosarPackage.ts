import { fractionOf, usesFixedPoint } from '../smFixedPoint';
import type { ErrorItem } from '../../../types/sm_types';
import { isSend } from '../smExpressions';
import { allStateActions } from '../smStateActions';
import { generateCArtifacts, modelHasDivision } from '../smCGenerator';
import type { LegacyStateMachineModel } from '../smModel';
import type { SemanticModel } from '../smSemanticModel';
import { runSmFrontEnd } from '../smFrontEnd';
import { renderArxml } from './autosarArxml';
import { renderIntegrationGuide, renderMisraCompliance } from './autosarDocs';
import { renderB2bTest } from './autosarB2b';
import { checkMisraSubset, type MisraFinding } from './autosarMisraChecker';
import { deriveAutosarPorts, toAutosarPlatformType } from './autosarPorts';
import {
  renderCompiler,
  renderCompilerCfg,
  renderMakefile,
  renderMemMap,
  renderPlatformTypes,
  renderRteHeader,
  renderRteStubHeader,
  renderRteStubSource,
  renderStdTypes,
  renderUnitTest,
} from './autosarStubs';
import { renderSwcHeader, renderSwcSource, type SwcRenderContext } from './autosarSwc';
import { AUTOSAR_GENERATOR_VERSION, modelFingerprint } from './autosarTrace';
import { runAutosarOracle, type OracleRun } from './autosarVectors';

export { deriveAutosarPorts, toAutosarPlatformType, AUTOSAR_GENERATOR_VERSION };
export type { AutosarPort, AutosarPortModel } from './autosarPorts';

export interface AutosarGeneratorOptions {
  swcName?: string;
}

export interface AutosarGeneratorResult {
  files: { name: string; content: string }[];
  errors: ErrorItem[];
  warnings: string[];
}

/** Everything the report and the verifier need besides the files themselves. */
export interface AutosarPackageCore extends AutosarGeneratorResult {
  swc: string;
  ir?: SemanticModel;
  ctx?: SwcRenderContext;
  /** Subset-checker findings over the production sources (always empty when files were produced). */
  findings: MisraFinding[];
}

const DEFAULT_SWC_NAME = 'AdiaSwc';
/** Cycles and seed of the back-to-back vectors shipped in the package. */
const B2B_CYCLES = 200;
const B2B_SEED = 1;
const SWC_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
const SHORT_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;
const MAX_PERIOD_MS = 4294967295;
const RESERVED_PORT_ELEMENTS = new Set(['SmStatus', 'SmFaultEvent']);

const makeError = (id: string, message: string, source = 'autosar-generator'): ErrorItem => ({
  id,
  type: 'error',
  message,
  timestamp: new Date(),
  source,
});

const failure = (swc: string, errors: ErrorItem[], warnings: string[] = []): AutosarPackageCore =>
  ({ swc, files: [], errors, warnings, findings: [] });

/** Wraps a core .c body (after its leading includes) in the CODE memory section. */
const wrapCoreSource = (swc: string, content: string): string => {
  const rows = content.split('\n');
  let split = 0;
  while (split < rows.length && /^(#include\s.*|\s*)$/.test(rows[split])) split += 1;
  const head = rows.slice(0, split);
  const body = rows.slice(split);
  while (head.length > 0 && head[head.length - 1].trim() === '') head.pop();
  while (body.length > 0 && body[body.length - 1].trim() === '') body.pop();
  return [
    ...head,
    '',
    `#define ${swc}_START_SEC_CODE`,
    `#include "${swc}_MemMap.h"`,
    '',
    ...body,
    '',
    `#define ${swc}_STOP_SEC_CODE`,
    `#include "${swc}_MemMap.h"`,
    '',
  ].join('\n');
};

/** Longest name the UI derives: keeps `<SWC>_<suffix>` external identifiers distinct within 31 characters (Rule 5.1). */
const MAX_DERIVED_SWC_NAME = 18;

/** Converts a project/file name into a valid, MISRA 5.1-safe AUTOSAR short name (fallback 'AdiaSwc'). */
export const toAutosarSwcName = (rawName: string | null | undefined): string => {
  const cleaned = (rawName ?? '')
    .replace(/\.[A-Za-z0-9]+$/, '')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[^A-Za-z]+/, '')
    .slice(0, MAX_DERIVED_SWC_NAME)
    .replace(/_+$/, '');
  return /^[A-Za-z][A-Za-z0-9_]{0,17}$/.test(cleaned) ? cleaned : DEFAULT_SWC_NAME;
};

/**
 * Generates the package WITHOUT the three documents that describe the package itself
 * (Verification_Report.md, Safety_Manual.md, SHA256SUMS): the report needs this result
 * to compute its manifest, so it cannot be part of it.
 */
export const generateAutosarCore = (
  chart: Omit<LegacyStateMachineModel, 'hilConfig'> & { hilConfig?: unknown },
  options: AutosarGeneratorOptions = {},
): AutosarPackageCore => {
  const swc = options.swcName ?? DEFAULT_SWC_NAME;
  if (!SWC_NAME_PATTERN.test(swc)) {
    return failure(swc, [makeError(
      'AUTOSAR_INVALID_SWC_NAME',
      `'${swc}' is not a valid AUTOSAR short name (letter first, then letters, digits or underscore, at most 128 characters).`,
    )]);
  }
  // The model's I/O mappings define the ports (read => required, write => provided); the mappings are kept in the
  // semantic model for that classification only. I/O of an AUTOSAR component goes through RTE ports, never MCAL:
  // the core is rendered without them (see `coreModel`).
  const frontEnd = runSmFrontEnd(chart);
  const errors = [...frontEnd.errors];
  const warnings = [...frontEnd.warnings];
  const tick = frontEnd.ir?.tickMs ?? chart.tickMs;
  if (typeof tick === 'number' && (!Number.isInteger(tick) || tick <= 0 || tick > MAX_PERIOD_MS)) {
    errors.push(makeError(
      'AUTOSAR_INVALID_PERIOD',
      `The tick period ${tick} ms is not a positive integer number of milliseconds (1..${MAX_PERIOD_MS}); the TimingEvent period and <SWC>_PERIOD_MS must be integral.`,
    ));
  }
  if (frontEnd.ir === undefined || errors.length > 0) return failure(swc, errors, warnings);
  const ir = frontEnd.ir;

  // Every port, initial value and safe value of the component is a scalar.
  if (usesFixedPoint(ir)) {
    const named = Object.values(ir.variables).find((variable) => fractionOf(variable) > 0)?.name;
    return failure(swc, [makeError(
      'AUTOSAR_FIXED_POINT_UNSUPPORTED',
      `${named === undefined ? 'A function' : `Variable '${named}'`} is fixed point: AUTOSAR output of a chart with fixed-point data is not generated.`,
    )]);
  }
  const arrays = Object.values(ir.variables).filter((variable) => variable.dimensions !== undefined);
  if (arrays.length > 0) {
    return failure(swc, arrays.map((variable) => makeError(
      'AUTOSAR_ARRAYS_UNSUPPORTED',
      `Variable '${variable.name}' is an array: AUTOSAR output of a chart with arrays is not generated.`,
    )), warnings);
  }

  const eventful = Object.values(ir.states).filter((state) => state.eventActions !== undefined
    || allStateActions(state).some(isSend));
  const sending = Object.values(ir.transitions).filter(
    (transition) => [...transition.actions, ...(transition.conditionActions ?? [])].some(isSend),
  );
  if (eventful.length > 0 || sending.length > 0) {
    return failure(swc, [...eventful.map((state) => state.name), ...sending.map((transition) => transition.id)].map((name) => makeError(
      'AUTOSAR_EVENT_ACTIONS_UNSUPPORTED',
      `'${name}' has an event action or sends an event: an AUTOSAR component has no RTE event port, and AUTOSAR output of event actions and send is not generated.`,
    )), warnings);
  }

  // AUTOSAR components receive no UML signal / call events: they have no RTE event port for them, so a chart that
  // relies on them cannot be generated faithfully. Time and change triggers are plain tick-driven conditions.
  const eventTriggered = Object.values(ir.transitions).filter(
    (transition) => transition.trigger?.kind === 'signal' || transition.trigger?.kind === 'call',
  );
  if (eventTriggered.length > 0) {
    return failure(swc, eventTriggered.map((transition) => makeError(
      'AUTOSAR_EVENT_TRIGGERS_UNSUPPORTED',
      `Transition '${transition.id}' has a ${transition.trigger?.kind} trigger: AUTOSAR components have no RTE event port for UML signal / call events. Use a guard on an input or a change trigger instead.`,
    )), warnings);
  }

  const ports = deriveAutosarPorts(ir);
  if (ports.inputsWrittenByModel.length > 0) {
    return failure(swc, ports.inputsWrittenByModel.map((name) => makeError(
      'AUTOSAR_INPUT_WRITTEN_BY_MODEL',
      `Variable '${name}' is mapped as an input (read) but the model assigns it. An AUTOSAR required port delivers the raw input `
      + 'every cycle (the RTE re-delivers the same value, e.g. a held button stays true), so a value the model clears is overwritten '
      + 'on the next cycle and a "consume by clearing" pattern re-triggers. Do not assign inputs: keep the raw input and detect '
      + 'edges with an internal variable (for example `pressed = key && !key_prev; key_prev = key;`).',
    )), warnings);
  }
  if (!ports.mapped) {
    warnings.push('[AUTOSAR_PORTS_INFERRED] The model has no I/O mappings: the port directions are inferred from usage (a variable assigned by any action is a provided port, every other used variable a required port). Declare the inputs and outputs in the I/O mapping to control the interface.');
    for (const name of ports.ambiguous) {
      warnings.push(`[AUTOSAR_AMBIGUOUS_DIRECTION] ${name}: the variable is both read and written, so it was made a provided port; an input that the model also assigns must be mapped as a read in the I/O mapping.`);
    }
  } else {
    if (ports.writeMapped.length > 0 && !ir.safetyMode) {
      warnings.push('[AUTOSAR_SAFETY_MODE_OFF] The model has write mappings (outputs) but safety mode is off: no safe state is defined, so on a fault the core only stops; the safe values of the outputs are still published while the fault is latched.');
    }
    for (const name of ports.missingSafeValue) {
      warnings.push(`[AUTOSAR_SAFE_VALUE_MISSING] ${name}: the write mapping has no safe value, so the output keeps publishing the model value while the fault is latched.`);
    }
    for (const name of ports.calibration) {
      warnings.push(`[AUTOSAR_CALIBRATION_CANDIDATE] ${name}: the variable is read, never written and not mapped; it is compiled into the core as a constant (initial value). Make it a calibration parameter in the integration (later step) or map it as an input.`);
    }
    if (ir.ioMappings.some((mapping) => mapping.conversionExpression !== null)) {
      warnings.push('[AUTOSAR_CONVERSION_IGNORED] I/O mapping conversion expressions apply to raw MCAL channel values; RTE ports carry the variable value itself, so they are not generated.');
    }
  }
  const seen = new Set<string>();
  const nameErrors: ErrorItem[] = [];
  for (const port of [...ports.provided, ...ports.required]) {
    if (!SHORT_NAME_PATTERN.test(port.cName) || RESERVED_PORT_ELEMENTS.has(port.cName) || seen.has(port.cName)) {
      nameErrors.push(makeError(
        'AUTOSAR_INVALID_SHORT_NAME',
        `Variable '${port.cName}' cannot be used as an AUTOSAR port name (invalid, reserved or duplicate short name).`,
      ));
    }
    seen.add(port.cName);
  }
  if (nameErrors.length > 0) return failure(swc, nameErrors, warnings);

  for (const name of ports.unused) {
    warnings.push(`[AUTOSAR_UNUSED_VARIABLE] Variable '${name}' is neither read nor written by the model; no port, ARXML entry or code is generated for it.`);
  }
  for (const variable of Object.values(ir.variables)) {
    if (variable.type !== 'int64' && variable.type !== 'uint64') continue;
    if (![...ports.provided, ...ports.required].some((port) => port.variableId === variable.id)) continue;
    warnings.push(`[AUTOSAR_64BIT_PRECISION] Variable '${variable.name}' is ${variable.type}: the core evaluates arithmetic on it in double precision (53 bit mantissa), so results beyond 2^53 lose precision; plain copies through the ports are exact.`);
  }

  // No MCAL: the core sees a model without I/O mappings (ports and policies are handled by the component).
  const coreModel: SemanticModel = { ...ir, ioMappings: [] };
  const rendered = generateCArtifacts(coreModel, {
    platform: 'autosar',
    includeVerificationPackage: false,
    includeTestShims: false,
    includeHostHarness: false,
  });
  if (rendered.errors.length > 0) return failure(swc, [...errors, ...rendered.errors], warnings);

  const ctx: SwcRenderContext = {
    swc,
    swcUpper: swc.toUpperCase(),
    tickMs: ir.tickMs,
    ports,
    fingerprint: modelFingerprint(ir),
    safetyMode: ir.safetyMode,
    hasDivision: modelHasDivision(ir),
  };

  const coreFiles = rendered.files
    .filter((file) => /\.(c|h)$/.test(file.name))
    .map((file) => ({
      name: `autosar/core/${file.name}`,
      content: file.name.endsWith('.c') ? wrapCoreSource(swc, file.content) : file.content,
    }));
  const swcFiles = [
    { name: `autosar/swc/${swc}.c`, content: renderSwcSource(ctx) },
    { name: `autosar/swc/${swc}.h`, content: renderSwcHeader(ctx) },
  ];

  const checked = [...swcFiles, ...coreFiles];
  const findings = checkMisraSubset(checked);
  if (findings.length > 0) {
    return failure(swc, findings.map((finding) => makeError(
      'AUTOSAR_MISRA_VIOLATION',
      `${finding.rule} ${finding.file}:${finding.line} ${finding.message}`,
      'autosar-misra-checker',
    )), warnings);
  }

  const docsContext = {
    ...ctx,
    findings,
    checkedFiles: checked.map((file) => file.name.replace(/^autosar\//, '')),
    warnings,
    hasXBridges: Object.values(ir.states).some((state) => state.xBridges !== null),
  };

  let oracle: OracleRun;
  try {
    oracle = runAutosarOracle(ir, ports, { cycles: B2B_CYCLES, seed: B2B_SEED });
  } catch (error) {
    return failure(swc, [makeError(
      'AUTOSAR_ORACLE_FAILED',
      `The ADIA semantic interpreter could not compute the back-to-back expectations: ${error instanceof Error ? error.message : String(error)}`,
    )], warnings);
  }

  const files = [
    ...swcFiles,
    ...coreFiles,
    { name: `autosar/arxml/${swc}.arxml`, content: renderArxml(ctx) },
    { name: 'autosar/stubs/Std_Types.h', content: renderStdTypes() },
    { name: 'autosar/stubs/Platform_Types.h', content: renderPlatformTypes() },
    { name: 'autosar/stubs/Compiler.h', content: renderCompiler() },
    { name: 'autosar/stubs/Compiler_Cfg.h', content: renderCompilerCfg(ctx) },
    { name: `autosar/stubs/${swc}_MemMap.h`, content: renderMemMap(ctx) },
    { name: `autosar/stubs/Rte_${swc}.h`, content: renderRteHeader(ctx) },
    { name: `autosar/stubs/Rte_${swc}_Stub.h`, content: renderRteStubHeader(ctx) },
    { name: `autosar/stubs/Rte_${swc}_Stub.c`, content: renderRteStubSource(ctx) },
    { name: `autosar/test/test_${swc}.c`, content: renderUnitTest(ctx) },
    { name: `autosar/test/test_${swc}_b2b.c`, content: renderB2bTest(ctx, oracle) },
    { name: 'autosar/Makefile', content: renderMakefile() },
    { name: 'autosar/doc/MISRA_Compliance.md', content: renderMisraCompliance(docsContext) },
    { name: 'autosar/doc/Integration_Guide.md', content: renderIntegrationGuide(docsContext) },
  ];
  return { swc, files, errors: [], warnings: [...warnings, ...rendered.warnings], ir, ctx, findings };
};
