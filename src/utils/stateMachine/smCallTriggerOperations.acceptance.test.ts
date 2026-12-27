/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-13-sm-event-triggers.md, brief "CALL-OP".
 *
 * Cameo / SysML 1.6 (UML 2.5.1 §13.3.6): a CallEvent references an Operation of the context classifier of the
 * state machine (the Block that owns it as classifier behaviour). In ADIA an Operation carries no id of its own:
 * `BlockDefinition.operations` holds its signature text, and that text IS its id (the model explorer projects it as
 * the Operation node id; InteractionMessage.signatureId references call operations the same way). So a call
 * trigger stores the operation signature exactly as written on the Block in `TransitionTrigger.operationId`.
 *
 *  - name resolution: the event name of a call trigger is the operation name (`operationName(signature)`, the text
 *    before the parameter list); codegen (SM_EVT_CALL_<NAME>) and the simulator event list use the same name;
 *  - backward compatibility: older files store a free-text operation name (SM250_Scenario.adia: `requestShutdown`,
 *    `requestRecalibration`); it keeps resolving to the same event as before;
 *  - validator: with the context block's operations known, a call trigger naming no operation of that block gives
 *    TRIGGER_CALL_UNKNOWN_OPERATION (warning: generation still runs); without a context block nothing is reported.
 *
 * New pure module under test: src/utils/stateMachine/smCallTriggerOperations.ts (loaded dynamically so a missing
 * module fails these tests one by one, not the file).
 */
import { execFileSync } from 'child_process';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import type { StateData, TransitionData, TransitionTrigger, VariableDef } from '../../types/sm_types';
import { createEmptyRepository, type BlockDefinition, type SysmlRepository } from '../../engine/sysml/model';
import { loadCanonicalSysmlProject } from '../../services/sysmlCommandGateway';
import { projectStateEndpoints } from '../../engine/sysml/workers/projectIoPayload';
import { listChartSimulationEvents } from '../../components/statemachine/simulationEventQueue';
import { createGeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import * as adapter from './smAppAdapter';
import { resolveEventName } from './smEventTriggers';
import { runSmFrontEnd } from './smFrontEnd';
import { CURRENT_SM_SCHEMA_VERSION, defaultSMVerificationConfig, type StateMachineModelV5 } from './smModel';
import { validatePseudostates } from './smSemanticValidator';

// ---------------------------------------------------------------------------------------------------------------
// Module under test (new)
// ---------------------------------------------------------------------------------------------------------------

type CallTriggerContext = { blockId: string; blockName: string; operations: string[] };
type OperationResolution =
  | { status: 'exact'; signature: string }
  | { status: 'by-name'; signature: string }
  | { status: 'unknown' };
interface CallOpModule {
  resolveCallTriggerContext: (repo: SysmlRepository, stateMachineDiagramId?: string) => CallTriggerContext | undefined;
  resolveCallTriggerOperation: (operationId: string, operations: readonly string[]) => OperationResolution;
}
const MODULE = './smCallTriggerOperations';
const load = async (): Promise<CallOpModule> => {
  const module = await import(/* @vite-ignore */ MODULE) as Partial<CallOpModule>;
  if (typeof module.resolveCallTriggerContext !== 'function') throw new Error('CALL-OP missing: resolveCallTriggerContext export');
  if (typeof module.resolveCallTriggerOperation !== 'function') throw new Error('CALL-OP missing: resolveCallTriggerOperation export');
  return module as CallOpModule;
};

// New options (typed loosely so the file compiles before the change).
type GenerateResult = { files: Array<{ name: string; content: string }>; errors: Array<{ id: string; type: string; message: string }>; warnings: string[] };
type CallOpOptions = { signalNames?: ReadonlyMap<string, string>; operationSignatures?: readonly string[] };
const generate = generateMISRACCode as unknown as (chart: unknown, options?: CallOpOptions) => GenerateResult;
const frontEnd = runSmFrontEnd as unknown as (chart: unknown, options?: CallOpOptions) => ReturnType<typeof runSmFrontEnd>;
const validate = validatePseudostates as unknown as (model: unknown, options?: CallOpOptions) => ReturnType<typeof validatePseudostates>;

// ---------------------------------------------------------------------------------------------------------------
// Repository: Block «owns» StateMachine «owns» State Machine Diagram (what "New State Machine Diagram" on a Block
// creates through the model explorer, sysmlExplorerAdapter createDiagram).
// ---------------------------------------------------------------------------------------------------------------

const block = (id: string, name: string, operations: string[], extra: Partial<BlockDefinition> = {}): BlockDefinition => ({
  id, name, kind: 'block', namespace: ['Model'], ownerId: 'model',
  isAbstract: false, isLeaf: false, properties: [], ports: [], operations, constraints: [], ...extra,
});

const repoWith = (spec: {
  blocks: BlockDefinition[];
  machines?: Array<{ id: string; ownerId: string; diagramId?: string }>;
}): SysmlRepository => {
  const repo = createEmptyRepository();
  for (const item of spec.blocks) repo.definitions[item.id] = item;
  for (const machine of spec.machines ?? []) {
    const owner = repo.definitions[machine.ownerId];
    repo.definitions[machine.id] = {
      id: machine.id, kind: 'stateMachine', name: `${owner?.name ?? 'SM'}Behavior`, namespace: ['Model', owner?.name ?? ''], ownerId: machine.ownerId,
    };
    if (machine.diagramId) {
      repo.diagrams[machine.diagramId] = {
        id: machine.diagramId, kind: 'diagram', diagramKind: 'stateMachine', name: 'State Machine Diagram',
        namespace: ['Model'], ownerId: machine.id, contextElementId: machine.id,
      };
    }
  }
  return repo;
};

const CONTROLLER_OPS = ['start()', 'stop()', 'setMode(m: Integer): Boolean'];
const controllerRepo = () => repoWith({
  blocks: [block('blk-ctrl', 'Controller', CONTROLLER_OPS), block('blk-pump', 'Pump', ['prime()'])],
  machines: [
    { id: 'sm-ctrl', ownerId: 'blk-ctrl', diagramId: 'smd-ctrl' },
    { id: 'sm-pump', ownerId: 'blk-pump', diagramId: 'smd-pump' },
  ],
});

// ---------------------------------------------------------------------------------------------------------------
// Charts (only what the ADIA state machine editor can create)
// ---------------------------------------------------------------------------------------------------------------

const st = (id: string, overrides: Partial<StateData> = {}): StateData => ({
  id, name: id, x: 0, y: 0, width: 100, height: 60, entry: '', during: '', exit: '', isActive: false,
  color: '#000000', parentId: null, children: [], priority: 1, isParallel: false, regionId: null, autostart: false,
  ...overrides,
});
const tr = (id: string, sourceId: string, targetId: string, overrides: Partial<TransitionData> = {}): TransitionData => ({
  id, sourceId, targetId, condition: '', action: '', afterTicks: null, type: 'condition', hasControlPoint: false, order: 1,
  ...overrides,
});
const call = (operationId: string): TransitionTrigger => ({ kind: 'call', operationId });
const variables = (): VariableDef[] => [{ id: 'go', name: 'go', type: 'bool', initialValue: 'false', currentValue: false, visibleInScope: true }];

const flatChart = (transitions: TransitionData[]): StateMachineModelV5 => ({
  schemaVersion: CURRENT_SM_SCHEMA_VERSION,
  tickMs: 10,
  states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
  junctions: [],
  transitions,
  variables: variables(),
  layers: [{ id: 'root', name: 'root', parentStateId: null, decomposition: 'OR', stateIds: ['A', 'B', 'C'], transitionIds: transitions.map((t) => t.id), junctionIds: [] }],
  safetyMode: false,
  verification: defaultSMVerificationConfig(),
});

/** A -[call start()]-> B, B -[call legacy 'stop']-> A, A -[call setMode(m: Integer): Boolean]-> C. */
const operationChart = () => flatChart([
  tr('t_start', 'A', 'B', { trigger: call('start()') }),
  tr('t_stop', 'B', 'A', { trigger: call('stop') }),
  tr('t_mode', 'A', 'C', { trigger: call('setMode(m: Integer): Boolean'), order: 2 }),
]);

const callEnums = (config: string): string[] => [...new Set([...config.matchAll(/\bSM_EVT_CALL_\w+/g)].map((m) => m[0]))].sort();
const codes = (items: ReadonlyArray<{ code: string }>) => items.map((item) => item.code);

// ---------------------------------------------------------------------------------------------------------------
// 1. Context block of the state machine
// ---------------------------------------------------------------------------------------------------------------

describe('CALL-OP — context block of the state machine', () => {
  it('resolves the Block owning the StateMachine whose diagram is open, with its operation signatures', async () => {
    const { resolveCallTriggerContext } = await load();
    const repo = controllerRepo();
    expect(resolveCallTriggerContext(repo, 'smd-ctrl')).toEqual({ blockId: 'blk-ctrl', blockName: 'Controller', operations: CONTROLLER_OPS });
    expect(resolveCallTriggerContext(repo, 'smd-pump')).toEqual({ blockId: 'blk-pump', blockName: 'Pump', operations: ['prime()'] });
  });

  it('includes inherited operations (supertypes), as Cameo lists them for a CallEvent', async () => {
    const { resolveCallTriggerContext } = await load();
    const repo = repoWith({
      blocks: [block('blk-base', 'BaseCtrl', ['reset()']), block('blk-ctrl', 'Controller', ['start()'], { supertypeIds: ['blk-base'] })],
      machines: [{ id: 'sm-ctrl', ownerId: 'blk-ctrl', diagramId: 'smd-ctrl' }],
    });
    const context = resolveCallTriggerContext(repo, 'smd-ctrl');
    expect(context?.operations).toEqual(['start()', 'reset()']);
  });

  it('without a diagram id, falls back to the only StateMachine owned by a Block', async () => {
    const { resolveCallTriggerContext } = await load();
    const single = repoWith({ blocks: [block('blk-ctrl', 'Controller', ['start()'])], machines: [{ id: 'sm-ctrl', ownerId: 'blk-ctrl' }] });
    expect(resolveCallTriggerContext(single)?.blockId).toBe('blk-ctrl');
    expect(resolveCallTriggerContext(single, 'root-sm-diagram-not-in-repository')?.blockId).toBe('blk-ctrl');
  });

  it('is undefined when no Block owns a StateMachine, or when several do and no diagram says which', async () => {
    const { resolveCallTriggerContext } = await load();
    expect(resolveCallTriggerContext(repoWith({ blocks: [block('blk-ctrl', 'Controller', ['start()'])] }))).toBeUndefined();
    expect(resolveCallTriggerContext(controllerRepo())).toBeUndefined();
  });

  it('a Block without operations is a context with an empty operation list (the editor shows the empty state)', async () => {
    const { resolveCallTriggerContext } = await load();
    const repo = repoWith({ blocks: [block('blk-ctrl', 'Controller', [])], machines: [{ id: 'sm-ctrl', ownerId: 'blk-ctrl', diagramId: 'smd' }] });
    expect(resolveCallTriggerContext(repo, 'smd')).toEqual({ blockId: 'blk-ctrl', blockName: 'Controller', operations: [] });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 2. Resolving a stored operationId (signature, or a legacy free-text name)
// ---------------------------------------------------------------------------------------------------------------

describe('CALL-OP — operation resolution of a stored trigger', () => {
  it('exact signature -> exact; legacy bare name of an operation -> by-name (same operation); other text -> unknown', async () => {
    const { resolveCallTriggerOperation } = await load();
    expect(resolveCallTriggerOperation('setMode(m: Integer): Boolean', CONTROLLER_OPS)).toEqual({ status: 'exact', signature: 'setMode(m: Integer): Boolean' });
    expect(resolveCallTriggerOperation('stop', CONTROLLER_OPS)).toEqual({ status: 'by-name', signature: 'stop()' });
    expect(resolveCallTriggerOperation('  start ', CONTROLLER_OPS)).toEqual({ status: 'by-name', signature: 'start()' });
    expect(resolveCallTriggerOperation('requestShutdown', CONTROLLER_OPS)).toEqual({ status: 'unknown' });
    expect(resolveCallTriggerOperation('start()', [])).toEqual({ status: 'unknown' });
  });

  it('the event name of a call trigger is the operation name (text before the parameter list)', () => {
    expect(resolveEventName(call('start()'))).toEqual({ ok: true, name: 'start' });
    expect(resolveEventName(call('setMode(m: Integer): Boolean'))).toEqual({ ok: true, name: 'setMode' });
    // legacy free-text names are unchanged
    expect(resolveEventName(call('requestShutdown'))).toEqual({ ok: true, name: 'requestShutdown' });
    // a name that is no C identifier is still rejected
    expect(resolveEventName(call('3 start!()'))).toMatchObject({ ok: false, code: 'TRIGGER_OPERATION_INVALID' });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 3. Generate C/H and simulator: same event names
// ---------------------------------------------------------------------------------------------------------------

const gccAvailable = (() => {
  try {
    execFileSync('gcc', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();
const workspaces: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  while (workspaces.length > 0) workspaces.pop()!.cleanup();
});

describe('CALL-OP — codegen and simulator parity of call events', () => {
  it('Generate C/H names a signature-stored call trigger SM_EVT_CALL_<OPERATION NAME>', () => {
    const result = generate(operationChart(), { operationSignatures: CONTROLLER_OPS });
    expect(result.errors.map((error) => `${error.id}: ${error.message}`)).toEqual([]);
    const config = result.files.find((file) => file.name === 'sm_config.h')!.content;
    expect(callEnums(config)).toEqual(['SM_EVT_CALL_SETMODE', 'SM_EVT_CALL_START', 'SM_EVT_CALL_STOP']);
  });

  it('a legacy name and the signature of the same operation are one event, not a name clash', () => {
    const model = flatChart([
      tr('t_new', 'A', 'B', { trigger: call('start()') }),
      tr('t_old', 'B', 'C', { trigger: call('start') }),
    ]);
    const result = generate(model, { operationSignatures: ['start()'] });
    expect(result.errors.map((error) => error.id)).not.toContain('TRIGGER_EVENT_NAME_CLASH');
    expect(result.errors).toEqual([]);
    const config = result.files.find((file) => file.name === 'sm_config.h')!.content;
    expect(callEnums(config)).toEqual(['SM_EVT_CALL_START']);
  });

  it('the simulator lists the same call events as sm_config.h, with the operation name as source name', () => {
    const result = generate(operationChart());
    const config = result.files.find((file) => file.name === 'sm_config.h')!.content;
    const session = adapter.createAppSimulationSession(JSON.parse(JSON.stringify(operationChart())));
    const listed = adapter.listAppSimulationEvents(session).filter((event) => event.kind === 'call');
    expect(listed.map((event) => event.enumName).sort()).toEqual(callEnums(config));
    expect(listed.map((event) => event.sourceName).sort()).toEqual(['setMode', 'start', 'stop']);
    // the toolbar list (no session) agrees
    const chartList = listChartSimulationEvents(operationChart()).filter((event) => event.kind === 'call');
    expect(chartList).toEqual(listed);
  });

  it.skipIf(!gccAvailable)('dispatching SM_EVT_CALL_START moves both the simulator and the generated C from A to B', () => {
    const session = adapter.createAppSimulationSession(JSON.parse(JSON.stringify(operationChart())));
    const frame = adapter.dispatchAppSimulationEvent(session, 'SM_EVT_CALL_START');
    expect(frame.activeStateIds).toContain('B');
    expect(adapter.dispatchAppSimulationEvent(session, 'SM_EVT_CALL_STOP').activeStateIds).toContain('A');

    const result = generate(operationChart(), { operationSignatures: CONTROLLER_OPS });
    expect(result.errors).toEqual([]);
    const flat = result.files.filter((file) => !file.name.includes('/') && /\.(c|h)$/.test(file.name));
    const sources = flat.filter((f) => f.name.endsWith('.c') && f.name !== 'sm_host_test.c' && f.name !== 'mcal_dio_test_stubs.c').map((f) => f.name);
    const workspace = createGeneratedCodeTestWorkspace('callop-parity');
    workspaces.push(workspace);
    for (const file of flat) writeFileSync(join(workspace.directory, file.name), file.content);
    writeFileSync(join(workspace.directory, 'harness.c'), `#include <stdio.h>
#include "sm_core.h"
int main(void)
{
    ADIA_Instance_t inst;
    int failures = 0;
    if (SM_Init(&inst) != SM_ERR_NONE) failures++;
    if (SM_Dispatch(&inst, SM_EVT_CALL_START) != SM_ERR_NONE) failures++;
    if (!SM_IsStateActive(&inst, SM_ST_B)) failures++;
    if (SM_Dispatch(&inst, SM_EVT_CALL_STOP) != SM_ERR_NONE) failures++;
    if (!SM_IsStateActive(&inst, SM_ST_A)) failures++;
    printf(failures == 0 ? "RESULT: PASS\\n" : "RESULT: FAIL\\n");
    return failures == 0 ? 0 : 1;
}
`);
    const exe = join(workspace.directory, 'harness.out');
    execFileSync('gcc', ['-std=c99', '-Wall', '-Wextra', '-Werror', '-I.', ...sources, 'harness.c', '-o', exe, '-lm'], { cwd: workspace.directory, stdio: 'pipe' });
    expect(execFileSync(exe, [], { cwd: workspace.directory, stdio: 'pipe' }).toString()).toContain('RESULT: PASS');
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------------------
// 4. Validator: TRIGGER_CALL_UNKNOWN_OPERATION
// ---------------------------------------------------------------------------------------------------------------

describe('CALL-OP — validator TRIGGER_CALL_UNKNOWN_OPERATION', () => {
  const unknownChart = () => flatChart([
    tr('t_ok', 'A', 'B', { trigger: call('start()') }),
    tr('t_legacy_ok', 'B', 'A', { trigger: call('stop') }),
    tr('t_unknown', 'A', 'C', { trigger: call('requestShutdown'), order: 2 }),
  ]);

  it('warns (elementId = transition) for a call trigger naming no operation of the context block', () => {
    const diagnostics = validate(unknownChart(), { operationSignatures: CONTROLLER_OPS });
    const unknown = diagnostics.filter((item) => item.code === 'TRIGGER_CALL_UNKNOWN_OPERATION');
    expect(unknown).toHaveLength(1);
    expect(unknown[0]).toMatchObject({ severity: 'warning', elementId: 't_unknown' });
    expect(unknown[0].message).toContain('requestShutdown');
  });

  it('warns for every call trigger when the context block has no operations', () => {
    const diagnostics = validate(unknownChart(), { operationSignatures: [] });
    expect(diagnostics.filter((item) => item.code === 'TRIGGER_CALL_UNKNOWN_OPERATION').map((item) => item.elementId).sort())
      .toEqual(['t_legacy_ok', 't_ok', 't_unknown']);
  });

  it('reports nothing when no context block is known (operationSignatures absent): old projects are unchanged', () => {
    expect(codes(validate(unknownChart()))).not.toContain('TRIGGER_CALL_UNKNOWN_OPERATION');
  });

  it('is a warning in Generate C/H: files are still generated and the warning is listed', () => {
    const result = generate(unknownChart(), { operationSignatures: CONTROLLER_OPS });
    expect(result.errors).toEqual([]);
    expect(result.files.length).toBeGreaterThan(0);
    expect(result.warnings.some((warning) => warning.startsWith('[TRIGGER_CALL_UNKNOWN_OPERATION]') && warning.includes('requestShutdown'))).toBe(true);
    const front = frontEnd(unknownChart(), { operationSignatures: CONTROLLER_OPS });
    expect(front.ir).toBeDefined();
  });

  it('an invalid operation name stays TRIGGER_OPERATION_INVALID only (no second diagnostic)', () => {
    const diagnostics = validate(flatChart([tr('t_bad', 'A', 'B', { trigger: call('3 start!') })]), { operationSignatures: CONTROLLER_OPS });
    expect(codes(diagnostics).filter((code) => code.startsWith('TRIGGER_'))).toEqual(['TRIGGER_OPERATION_INVALID']);
  });

  it('the simulator still runs a chart with the warning (only trigger errors stop a session)', () => {
    const session = adapter.createAppSimulationSession(JSON.parse(JSON.stringify(unknownChart())));
    expect(adapter.listAppSimulationEvents(session).map((event) => event.enumName)).toContain('SM_EVT_CALL_REQUESTSHUTDOWN');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 5. Backward compatibility: SM250_Scenario.adia (free-text call triggers, no Block in its repository)
// ---------------------------------------------------------------------------------------------------------------

describe('CALL-OP — legacy project SM250_Scenario.adia', () => {
  const FILE = resolve(__dirname, '../../..', 'SM250_Scenario.adia');
  const loadProject = () => {
    const project = JSON.parse(readFileSync(FILE, 'utf8')) as {
      tickMs: number; states: StateData[]; junctions: unknown[]; transitions: TransitionData[]; variables: VariableDef[];
      layers: unknown[]; safetyMode: boolean; hilConfig?: Record<string, unknown>;
    };
    const repo = loadCanonicalSysmlProject(project as never, { externalEndpoints: projectStateEndpoints(project.states) }).repository;
    const signalNames = new Map(Object.values(repo.definitions).filter((d) => d.kind === 'signal').map((d) => [d.id, d.name] as [string, string]));
    const chart = {
      tickMs: project.tickMs, states: project.states, junctions: project.junctions, transitions: project.transitions,
      variables: project.variables, layers: project.layers, safetyMode: project.safetyMode,
      hilConfig: { ...(project.hilConfig ?? { mappings: [], channels: [] }), enabled: false },
    };
    return { project, repo, signalNames, chart };
  };

  it.skipIf(!existsSync(FILE))('stores its 3 call triggers as free-text names and has no context block', async () => {
    const { resolveCallTriggerContext } = await load();
    const { project, repo } = loadProject();
    const calls = project.transitions.filter((t) => t.trigger?.kind === 'call').map((t) => t.trigger!.operationId).sort();
    expect(calls).toEqual(['requestRecalibration', 'requestShutdown', 'requestShutdown']);
    expect(Object.values(repo.definitions).filter((d) => d.kind === 'block')).toEqual([]);
    expect(resolveCallTriggerContext(repo)).toBeUndefined();
  });

  it.skipIf(!existsSync(FILE))('keeps the same call events in Generate C/H and in the simulator list, with no new diagnostic', () => {
    const { signalNames, chart } = loadProject();
    const result = generate(chart, { signalNames });
    expect(result.errors).toEqual([]);
    expect(result.warnings.filter((warning) => warning.includes('TRIGGER_CALL_UNKNOWN_OPERATION'))).toEqual([]);
    const config = result.files.find((file) => file.name === 'sm_config.h')!.content;
    expect(callEnums(config)).toEqual(['SM_EVT_CALL_REQUESTRECALIBRATION', 'SM_EVT_CALL_REQUESTSHUTDOWN']);
    const listed = listChartSimulationEvents(chart, { signalNames }).filter((event) => event.kind === 'call');
    expect(listed.map((event) => event.enumName).sort()).toEqual(callEnums(config));
  }, 120_000);
});
