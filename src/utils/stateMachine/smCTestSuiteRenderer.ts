import { storedOf } from './smFixedPoint';
import { cVariableRef } from './smData';
import { referenceVariable } from './smArrays';
import { SM_FLOW_LIMIT } from './smFlow';
import { functionsCanLoop } from './smFunctions';
import { toCIdentifier } from './smExpressions';
import { cDataMemberName, cMcalChannelMacro, cStateActionSymbol, limitCIdentifierLength } from './smCIdentifierPolicy';
import type { SMCStandard } from './smModel';
import type {
  SemanticIOMapping,
  SemanticModel,
  SemanticState,
} from './smSemanticModel';
import {
  serializeSMTestManifest,
  type SMTestCase,
  type SMTestExpectation,
  type SMTestManifest,
  type SMTestOperation,
  type SMTestSuite,
} from './smTestManifest';
import { renderCTestRuntimeFiles } from './smCTestRuntimeRenderer';
import type { GeneratedCFile } from './smCGenerator';
import { C_HELPERS, hierarchyHelper } from './smCoverageCases';
import { deepHistoryEntries } from './smSemanticModel';

/** Decimal milliseconds; `U` above INT32_MAX, where C90 warns about an unsuffixed decimal if `long` has 32 bits. */
const u32Literal = (value: number): string => (value > 0x7fffffff ? `${value}U` : `${value}`);

export interface CTestSuiteRenderOptions {
  standard?: SMCStandard;
}

/** Layer index macro of sm_config.h. */
const layerMacroName = (layerId: string): string =>
  limitCIdentifierLength(`SM_LYR_${toCIdentifier(layerId).toUpperCase()}_IDX`);

const assertNever = (value: never): never => {
  throw new Error(`Unhandled discriminated union case: ${JSON.stringify(value)}`);
};

const resolveStateEnum = (ir: SemanticModel, stateId: string): string => {
  const st = ir.states[stateId];
  if (st && st.enumName) return st.enumName;
  return `SM_ST_${toCIdentifier(stateId).toUpperCase()}`;
};

/** The C lvalue of a variable in a test: constants and parameters stand outside the instance. */
const memberOf = (ir: SemanticModel, variableId: string): string => {
  const variable = referenceVariable(ir.variables, variableId);
  return variable === undefined ? `instance.data.${cDataMemberName(variableId)}` : cVariableRef(variable, 'instance.');
};

/**
 * Test cases carry real-world values; C data hold the stored integer. This is the one place where the generated tests
 * convert: everything they write to or compare with a fixed-point variable goes through it.
 */
const storedValueOf = (ir: SemanticModel, variableId: string, value: number): number =>
  storedOf(referenceVariable(ir.variables, variableId), value);

/** Failure messages name states and variables the way the model does, never by repository id. */
const messageText = (text: string): string => text.replace(/[\\"]/g, '_').replace(/[\r\n]+/g, ' ');
const stateLabel = (ir: SemanticModel, stateId: string): string =>
  messageText(ir.states[stateId]?.name ?? ir.states[stateId]?.enumName ?? toCIdentifier(stateId));
const variableLabel = (ir: SemanticModel, variableId: string): string =>
  messageText(referenceVariable(ir.variables, variableId)?.name ?? toCIdentifier(variableId));

const resolveStateIndex = (ir: SemanticModel, stateId: string): string => {
  const states = Object.values(ir.states).sort((a, b) => a.activityIndex - b.activityIndex);
  const idx = states.findIndex((s) => s.id === stateId);
  return idx >= 0 ? String(idx + 1) : '1';
};

const renderOperation = (
  ir: SemanticModel,
  op: SMTestOperation,
): string => {
  switch (op.kind) {
    case 'init':
      return `${functionsCanLoop(ir) ? `    SM_Test_FlowLimit = ${SM_FLOW_LIMIT}U;\n` : ''}    (void)SM_Init(&instance);`;
    case 'set-flow-limit':
      return `    SM_Test_FlowLimit = ${op.limit}U;`;
    case 'reset':
      return '    (void)SM_Reset(&instance);';
    case 'step': {
      const delta = op.deltaMs !== undefined ? String(op.deltaMs) : 'SM_TICK_MS';
      return `    (void)SM_Step(&instance, ${delta});\n    (void)SM_Sync_IO(&instance);`;
    }
    case 'set-variable': {
      const member = memberOf(ir, op.variableId);
      const nonFinite: Readonly<Record<string, string>> = {
        NaN: '(HUGE_VAL - HUGE_VAL)', Infinity: 'HUGE_VAL', '-Infinity': '(-HUGE_VAL)',
      };
      const single = ['float', 'single'].includes(referenceVariable(ir.variables, op.variableId)?.type ?? '');
      const special = typeof op.value === 'string' ? nonFinite[op.value] : undefined;
      const valStr = special !== undefined
        ? (single ? `(float)${special}` : special)
        : typeof op.value === 'boolean'
          ? op.value ? 'true' : 'false'
          : typeof op.value === 'number'
            ? String(storedValueOf(ir, op.variableId, op.value))
            : String(op.value);
      const mapping = ir.ioMappings.find((m) => m.variableId === op.variableId && m.direction === 'read');
      if (mapping) {
        const ch = cMcalChannelMacro(mapping.channelId);
        if (typeof op.value === 'boolean') {
          return `    ${member} = ${valStr};\n    MCAL_SetChannelInputBool(${ch}, ${valStr});`;
        }
        return `    ${member} = ${valStr};\n    MCAL_SetChannelInputDouble(${ch}, (double)(${valStr}));`;
      }
      return `    ${member} = ${valStr};`;
    }
    case 'set-input': {
      const mapping = ir.ioMappings.find((m) => m.id === op.mappingId || m.variableId === op.mappingId || m.channelId === op.mappingId);
      const ch = mapping ? cMcalChannelMacro(mapping.channelId) : '0U';
      if (typeof op.rawValue === 'boolean') {
        return `    MCAL_SetChannelInputBool(${ch}, ${op.rawValue ? 'true' : 'false'});`;
      }
      return `    MCAL_SetChannelInputDouble(${ch}, ${Number(op.rawValue)});`;
    }
    case 'corrupt-field': {
      if (op.field === 'activeState') {
        return `    instance.active_states[0] = (SM_Node_t)${Number(op.invalidValue)};`;
      }
      if (op.field === 'executionSlot') {
        return `    instance.active_states[0] = (SM_Node_t)${Number(op.invalidValue)};`;
      }
      if (op.field === 'stateTimers') {
        return `    instance.state_timers[0] = (uint32_t)${Number(op.invalidValue)};`;
      }
      return `    /* Corrupted field ${op.field} */`;
    }
    case 'set-timer': {
      const idx = resolveStateIndex(ir, op.stateId);
      // The every() counters stand where that many ticks in the state would have put them.
      const counters = (ir.everyCounters ?? []).flatMap((counter, slot) => {
        if (counter.stateId !== op.stateId) return [];
        const ticks = Math.floor(op.valueMs / ir.tickMs);
        return [`\n    instance.every_phase[${slot}U] = ${ticks === 0 ? 0 : ((ticks - 1) % counter.ticks) + 1}U;`];
      });
      return `    instance.state_timers[${idx}] = (uint32_t)${u32Literal(op.valueMs)};${counters.join('')}`;
    }
    case 'configure':
      return [
        '    {',
        '        uint32_t index;',
        '        for (index = 0U; index <= SM_NUM_STATES; ++index) {',
        '            instance.state_active[index] = false;',
        '            instance.state_timers[index] = 0U;',
        '        }',
        '        for (index = 0U; index < SM_NUM_ACTIVE_SLOTS; ++index) {',
        '            instance.active_states[index] = SM_NODE_INVALID;',
        '        }',
        ...((ir.everyCounters ?? []).map((_, slot) => `        instance.every_phase[${slot}U] = 0U;`)),
        ...op.stateIds.flatMap((id) => {
          const slot = ir.layers[ir.states[id].layerId].activeSlot;
          return [
            `        instance.state_active[(uint32_t)${resolveStateEnum(ir, id)}] = true;`,
            ...(slot === null ? [] : [`        instance.active_states[${slot}U] = ${resolveStateEnum(ir, id)};`]),
          ];
        }),
        '    }',
      ].join('\n');
    case 'call-action':
      return `    ${cStateActionSymbol(ir.states[op.stateId].enumName, op.suffix)}(&instance);`;
    case 'repeat-step': {
      const delta = op.deltaMs !== undefined ? String(op.deltaMs) : 'SM_TICK_MS';
      return `    {\n        size_t cycle;\n        for (cycle = 0; cycle < ${op.cycles}; cycle++) {\n            (void)SM_Step(&instance, ${delta});\n        }\n        (void)SM_Sync_IO(&instance);\n    }`;
    }
    case 'dispatch-event':
      return `    (void)SM_Dispatch(&instance, ${op.eventEnum});\n    (void)SM_Sync_IO(&instance);`;
    case 'expect':
      return renderExpectation(ir, op.expectation);
    case 'c-code':
      return op.lines.map((line) => `    ${line}`).join('\n');
    case 'set-history':
      return `    instance.history_states[${op.slot}U] = ${op.stateId === null ? 'SM_NODE_INVALID' : resolveStateEnum(ir, op.stateId)};`;
    case 'set-deep-history':
      return `    instance.deep_history[${deepHistoryEntries(ir).findIndex((entry) => entry.layerId === op.layerId && entry.stateId === op.stateId)}U] = ${op.active ? 'true' : 'false'};`;
    default:
      return assertNever(op);
  }
};

/** FNV-1a over the labels, each with its terminator, as the sink of the generated tests computes it. */
const traceHash = (labels: readonly string[]): number => {
  let hash = 0x811c9dc5;
  const bytes = new TextEncoder();
  for (const label of labels) {
    for (const byte of [...bytes.encode(label), 0]) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return hash;
};

const TRACE_HELPERS = `#ifdef SM_TRACE_ENABLED
static uint32_t adia_trace_count;
static uint32_t adia_trace_hash;

static void adia_trace_record(const SM_TraceEvent_t *event)
{
    const char *next = event->action;
    bool done = false;
    while (!done) {
        adia_trace_hash = (uint32_t)((adia_trace_hash ^ (uint32_t)(unsigned char)*next) * (uint32_t)0x01000193U);
        done = *next == '\\0';
        next++;
    }
    adia_trace_count++;
}

static void adia_trace_start(ADIA_Instance_t *instance)
{
    adia_trace_count = 0U;
    adia_trace_hash = (uint32_t)0x811c9dc5U;
    SM_SetTraceSink(instance, adia_trace_record);
}
#endif
`;

const renderExpectation = (
  ir: SemanticModel,
  exp: SMTestExpectation,
): string => {
  switch (exp.kind) {
    case 'active-state': {
      const enumVal = resolveStateEnum(ir, exp.stateId);
      return `    ADIA_AssertBool(true, SM_IsStateActive(&instance, ${enumVal}), "${stateLabel(ir, exp.stateId)} should be active", __FILE__, (unsigned long)__LINE__);`;
    }
    case 'inactive-state': {
      const enumVal = resolveStateEnum(ir, exp.stateId);
      return `    ADIA_AssertBool(false, SM_IsStateActive(&instance, ${enumVal}), "${stateLabel(ir, exp.stateId)} should be inactive", __FILE__, (unsigned long)__LINE__);`;
    }
    case 'active-slot': {
      const enumVal = resolveStateEnum(ir, exp.stateId);
      return `    ADIA_AssertU32((uint32_t)${enumVal}, (uint32_t)instance.active_states[${exp.slot}], "slot ${exp.slot} active state", __FILE__, (unsigned long)__LINE__);`;
    }
    case 'variable': {
      const member = memberOf(ir, exp.variableId);
      if (typeof exp.value === 'boolean') {
        return `    ADIA_AssertBool(${exp.value ? 'true' : 'false'}, ${member}, "${variableLabel(ir, exp.variableId)} value", __FILE__, (unsigned long)__LINE__);`;
      }
      if (typeof exp.value === 'number') {
        const expected = storedValueOf(ir, exp.variableId, exp.value);
        if (Number.isInteger(expected)) {
          return `    ADIA_AssertU32((uint32_t)${expected}, (uint32_t)${member}, "${variableLabel(ir, exp.variableId)} value", __FILE__, (unsigned long)__LINE__);`;
        }
        return `    ADIA_AssertDouble(${expected}, (double)${member}, 0.001, "${variableLabel(ir, exp.variableId)} value", __FILE__, (unsigned long)__LINE__);`;
      }
      return `    /* variable expectation ${exp.variableId} */`;
    }
    case 'timer': {
      const idx = resolveStateIndex(ir, exp.stateId);
      const tol = exp.toleranceMs !== undefined ? exp.toleranceMs : 0;
      if (tol > 0) {
        return `    ADIA_AssertDouble((double)${u32Literal(exp.expectedMs)}, (double)instance.state_timers[${idx}], ${tol}, "${stateLabel(ir, exp.stateId)} timer", __FILE__, (unsigned long)__LINE__);`;
      }
      return `    ADIA_AssertU32((uint32_t)${u32Literal(exp.expectedMs)}, instance.state_timers[${idx}], "${stateLabel(ir, exp.stateId)} timer", __FILE__, (unsigned long)__LINE__);`;
    }
    case 'error': {
      const code = exp.code ? exp.code : 'SM_ERR_NONE';
      return `    ADIA_AssertU32((uint32_t)${code}, (uint32_t)SM_GetError(&instance), "error code ${code}", __FILE__, (unsigned long)__LINE__);`;
    }
    case 'fault-latched': {
      return `    ADIA_AssertBool(${exp.latched ? 'true' : 'false'}, instance.fault_latched, "fault latched flag", __FILE__, (unsigned long)__LINE__);`;
    }
    case 'number': {
      const member = memberOf(ir, exp.variableId);
      const expected = storedValueOf(ir, exp.variableId, exp.value);
      const literal = Number.isInteger(expected) && Math.abs(expected) < 1e15 ? `${expected}.0` : String(expected);
      return `    ADIA_AssertDouble(${literal}, (double)${member}, ${exp.tolerance ?? Math.max(1e-9, Math.abs(expected) * 1e-6)}, "${variableLabel(ir, exp.variableId)} value", __FILE__, (unsigned long)__LINE__);`;
    }
    case 'trace':
      return [
        '#ifdef SM_TRACE_ENABLED',
        `    ADIA_AssertU32(${exp.labels.length}U, adia_trace_count, "number of actions of the last wake-up", __FILE__, (unsigned long)__LINE__);`,
        `    ADIA_AssertU32(${traceHash(exp.labels)}U, adia_trace_hash, "actions of the last wake-up and their order", __FILE__, (unsigned long)__LINE__);`,
        '#endif',
      ].join('\n');
    case 'transition-fired':
      return `    /* Expect transition ${exp.transitionId} fired */`;
    case 'action-executed':
      return `    /* Expect action ${exp.action} executed */`;
    case 'mcal-call':
      return `    /* Expect MCAL call to ${exp.functionName} */`;
    case 'mcal-call-count': {
      return `    ADIA_AssertU32((uint32_t)${exp.count}, (uint32_t)MCAL_TestCountByFunction("${exp.functionName}"), "MCAL call count ${exp.functionName}", __FILE__, (unsigned long)__LINE__);`;
    }
    case 'watchdog-kicks': {
      return `    ADIA_AssertU32((uint32_t)${exp.count}, (uint32_t)MCAL_TestCountByKind(MCAL_CALL_WATCHDOG_SERVICE), "watchdog service kicks", __FILE__, (unsigned long)__LINE__);`;
    }
    default:
      return assertNever(exp);
  }
};

const renderTestCaseFunction = (
  ir: SemanticModel,
  testCase: SMTestCase,
): string => {
  const fnName = `test_${toCIdentifier(testCase.id).toLowerCase()}`;
  const trace = testCase.traceability;

  if (testCase.id === 'SM-TC-INIT-NULL-INSTANCE') {
    return `/*
 * Case ID: ${testCase.id}
 * Name: ${testCase.name}
 */
static void ${fnName}(void)
{
    ADIA_Instance_t instance;
    SM_Error_t err;
    (void)instance;
    MCAL_TestReset();
    err = SM_Init(NULL);
    ADIA_AssertU32((uint32_t)SM_ERR_NULL_INSTANCE, (uint32_t)err, "error code SM_ERR_NULL_INSTANCE", __FILE__, (unsigned long)__LINE__);
}
`;
  }

  if (testCase.id === 'SM-TC-RESET-NULL-INSTANCE') {
    return `/*
 * Case ID: ${testCase.id}
 * Name: ${testCase.name}
 */
static void ${fnName}(void)
{
    ADIA_Instance_t instance;
    SM_Error_t err;
    (void)instance;
    MCAL_TestReset();
    err = SM_Reset(NULL);
    ADIA_AssertU32((uint32_t)SM_ERR_NULL_INSTANCE, (uint32_t)err, "error code SM_ERR_NULL_INSTANCE", __FILE__, (unsigned long)__LINE__);
}
`;
  }

  if (testCase.id === 'SM-TC-ROB-NULL-STEP') {
    return `/*
 * Case ID: ${testCase.id}
 * Name: ${testCase.name}
 */
static void ${fnName}(void)
{
    ADIA_Instance_t instance;
    SM_Error_t err;
    (void)instance;
    MCAL_TestReset();
    err = SM_Step(NULL, SM_TICK_MS);
    ADIA_AssertU32((uint32_t)SM_ERR_NULL_INSTANCE, (uint32_t)err, "error code SM_ERR_NULL_INSTANCE", __FILE__, (unsigned long)__LINE__);
}
`;
  }

  // A sweep declares its own variables: it is its own block.
  if (testCase.operations.some((op) => op.kind === 'c-code')) {
    return `/*
 * Case ID: ${testCase.id}
 * Name: ${testCase.name}
 * Requirements: ${trace.requirementIds.join(', ')}
 * Generated Functions: ${trace.generatedFunctions.join(', ')}
 */
static void ${fnName}(void)
{
    MCAL_TestReset();
    {
${testCase.operations.map((op) => renderOperation(ir, op).replace(/^/gm, '    ')).join('\n')}
    }
}
`;
  }

  const traced = testCase.expectations.some((exp) => exp.kind === 'trace');
  const faults = testCase.expectations.some((exp) => exp.kind === 'fault-latched' && exp.latched);
  const opsCode = testCase.operations
    .map((op, index) => {
      const last = index === testCase.operations.length - 1;
      // The reaction to a fault belongs to the wake-up itself: a following I/O cycle would run it too and hide its loss.
      const rendered = last && faults ? renderOperation(ir, op).replace(/\n\s*\(void\)SM_Sync_IO\(&instance\);/, '') : renderOperation(ir, op);
      return traced && last
        ? `#ifdef SM_TRACE_ENABLED\n    adia_trace_start(&instance);\n#endif\n${rendered}`
        : rendered;
    })
    .join('\n');

  const expCode = testCase.expectations
    .map((exp) => renderExpectation(ir, exp))
    .join('\n');

  return `/*
 * Case ID: ${testCase.id}
 * Name: ${testCase.name}
 * Model: ${trace.modelId}
 * States: ${trace.stateIds.join(', ')}
 * Transitions: ${trace.transitionIds.join(', ')}
 * Requirements: ${trace.requirementIds.join(', ')}
 * Generated Functions: ${trace.generatedFunctions.join(', ')}
 */
static void ${fnName}(void)
{
    ADIA_Instance_t instance;
    MCAL_TestReset();
${opsCode ? '\n' + opsCode : ''}
${expCode ? '\n' + expCode : ''}
}
`;
};

export const renderCTestSuite = (
  suite: SMTestSuite,
  ir: SemanticModel,
  manifest: SMTestManifest,
): string => {
  const suiteCases = manifest.cases.filter((c) => c.suite === suite);
  const applicableCases = suiteCases.filter((c) => c.applicability.status === 'applicable');

  const testFunctions = applicableCases
    .map((tc) => renderTestCaseFunction(ir, tc))
    .join('\n');

  const caseEntries = applicableCases
    .map((tc) => {
      const fnName = `test_${toCIdentifier(tc.id).toLowerCase()}`;
      return `    { "${tc.id}", "${tc.name}", ${fnName} },`;
    })
    .join('\n');

  // File scope helpers the cases call, each once and after what it needs.
  const helperNames: string[] = [];
  const helper = (name: string) => (name === 'hierarchy' ? hierarchyHelper(ir) : C_HELPERS[name]);
  const requireHelper = (name: string): void => {
    if (helperNames.includes(name)) return;
    helper(name).requires.forEach(requireHelper);
    helperNames.push(name);
  };
  for (const testCase of applicableCases) {
    for (const op of testCase.operations) {
      if (op.kind === 'c-code') (op.helpers ?? []).forEach(requireHelper);
    }
  }
  const usesCode = applicableCases.some((testCase) => testCase.operations.some((op) => op.kind === 'c-code'));
  const systemIncludes = testFunctions.includes('HUGE_VAL') || testFunctions.includes('memset(')
    ? '#include <float.h>\n#include <math.h>\n#include <string.h>\n'
    : '';

  return `/*
 * ADIA Generated Test Suite: ${suite}
 * Automatically derived from state machine semantic model.
 */
${usesCode || testFunctions.includes('HUGE_VAL') ? systemIncludes : ''}#include "test_support.h"
#include "mcal_test_stub.h"
#include "sm_core.h"
#include "sm_config.h"
#include "sm_mapping.h"
#include "sm_safety.h"
${testFunctions.includes('SM_ST_') && /\n {4,8}SM_(?:ST|CA)_\w+\(&instance\);/.test(testFunctions) ? '#include "sm_user_logic.h"\n' : ''}#include "mcal_dio.h"

${testFunctions.includes('adia_trace_start(') ? `${TRACE_HELPERS}\n` : ''}${helperNames.map((name) => helper(name).code).join('\n')}${testFunctions}
${applicableCases.length > 0 ? `static const ADIA_TestCase s_${suite}_cases[] = {
${caseEntries}
};

int run_suite_${suite}(void)
{
    return ADIA_TestRun(s_${suite}_cases, sizeof(s_${suite}_cases) / sizeof(s_${suite}_cases[0]));
}` : `int run_suite_${suite}(void)
{
    return 0;
}`}
`;
};

export const renderSMCTestPackage = (
  ir: SemanticModel,
  manifest: SMTestManifest,
  options: CTestSuiteRenderOptions = {},
): readonly GeneratedCFile[] => {
  const standard = options.standard ?? ir.verification.cStandard;
  const files: GeneratedCFile[] = [];

  // 1. Render test runtime support and MCAL stubs
  const runtimeFiles = renderCTestRuntimeFiles({
    standard,
    mappings: ir.ioMappings,
  });
  files.push(...runtimeFiles);

  // 2. Render all 9 suite files (including hierarchy)
  const suites: readonly SMTestSuite[] = [
    'initialization',
    'transitions',
    'actions',
    'timing',
    'safety',
    'io',
    'reset',
    'robustness',
    'hierarchy',
  ];

  for (const suite of suites) {
    files.push({
      name: `tests/test_sm_${suite}.c`,
      content: renderCTestSuite(suite, ir, manifest),
    });
  }

  // 3. Manifest json
  files.push({
    name: 'verification/test_manifest.json',
    content: serializeSMTestManifest(manifest),
  });

  return Object.freeze(files);
};
