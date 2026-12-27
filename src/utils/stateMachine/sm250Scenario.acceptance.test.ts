/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-13-sm250-scenario.md
 *
 * SM250_Scenario.adia (repository root, next to MR_PLD_A5414465340.adia / TRUCK.adia) is the user's test scenario:
 * a hybrid city-bus supervisory controller with >= 250 states, >= 4 nesting levels, parallel (AND) regions, shallow
 * and deep history, internal transitions, X-Bridges states with an integrator wired inside, and signal / call /
 * change / time triggers. It is built only with the editor's own operations and saved by the unmodified app
 * (scripts/build_sm250_scenario_in_app.mjs). These tests load the saved file the way the app does and check:
 * structure, "only what the UI can create", the app's validators, Validate, Generate C/H + host gcc
 * (C99, -Wall -Wextra -Werror), and the simulator against the generated C on one scripted scenario.
 *
 * They FAIL while the file does not exist.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { JunctionData, Layer, StateData, TransitionData, VariableDef } from '../../types/sm_types';
import { loadCanonicalSysmlProject } from '../../services/sysmlCommandGateway';
import { validateSysmlRepository } from '../../engine/sysml/validation';
import { deriveBddView } from '../../engine/sysml/bdd';
import { deriveIbdView } from '../../engine/sysml/ibd';
import { projectStateEndpoints } from '../../engine/sysml/workers/projectIoPayload';
import { BLOCK_LIBRARY } from '../../engine/xbridges/BlockDefinitions';
import { validateImportedJson } from '../jsonImportValidator';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import { createGeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { runSmFrontEnd } from './smFrontEnd';
import { findUnreachableStates } from './smOrthogonalRegions';
import { findInternalTransitionSyntaxErrors } from './smExpressions';
import { getStateHistoryType } from './smHistoryRegion';
import type { SemanticModel } from './smSemanticModel';
import {
  createAppSimulationSession,
  dispatchAppSimulationEvent,
  listAppSimulationEvents,
  setSessionVariableValue,
  stepAppSimulationSession,
  type AppSimulationSession,
} from './smAppAdapter';

const ROOT = resolve(__dirname, '../../..');
const FILE = resolve(ROOT, 'SM250_Scenario.adia');

interface Project {
  tickMs: number;
  safetyMode: boolean;
  hilConfig?: { enabled: boolean; mappings: unknown[]; channels: unknown[] };
  states: StateData[];
  junctions: JunctionData[];
  transitions: TransitionData[];
  variables: VariableDef[];
  layers: Layer[];
  [key: string]: unknown;
}

let cache: { project: Project; repo: ReturnType<typeof loadCanonicalSysmlProject>['repository']; signalNames: Map<string, string>; ir: SemanticModel } | null = null;
/** The saved project, its SysML repository (as the app loads it), the Signal names and the state machine IR. */
const load = () => {
  if (cache) return cache;
  if (!existsSync(FILE)) throw new Error(`${FILE} does not exist yet: build it with scripts/build_sm250_scenario_in_app.mjs`);
  const project = JSON.parse(readFileSync(FILE, 'utf8')) as Project;
  const context = { externalEndpoints: projectStateEndpoints(project.states) };
  const repo = loadCanonicalSysmlProject(project, context).repository;
  const signalNames = new Map(Object.values(repo.definitions).filter(d => d.kind === 'signal').map(d => [d.id, d.name] as [string, string]));
  const front = runSmFrontEnd(chartOf(project), { signalNames });
  if (!front.ir) throw new Error(`state machine front end failed: ${front.errors.map(e => `${e.id}: ${e.message}`).join('\n')}`);
  cache = { project, repo, signalNames, ir: front.ir };
  return cache;
};
const chartOf = (p: Project) => ({
  tickMs: p.tickMs, states: p.states, junctions: p.junctions, transitions: p.transitions, variables: p.variables,
  layers: p.layers, safetyMode: p.safetyMode, hilConfig: { ...(p.hilConfig ?? { mappings: [], channels: [] }), enabled: false },
});
const stateByName = (name: string): StateData => {
  const found = load().project.states.find(s => s.name === name);
  if (!found) throw new Error(`no state named ${name}`);
  return found;
};
const variableByName = (name: string): VariableDef => {
  const found = load().project.variables.find(v => v.name === name);
  if (!found) throw new Error(`no variable named ${name}`);
  return found;
};
const eventEnum = (kind: 'signal' | 'call', sourceName: string): string => {
  const found = (load().ir.events ?? []).find(e => e.kind === kind && e.sourceName === sourceName);
  if (!found) throw new Error(`no ${kind} event ${sourceName} (have ${(load().ir.events ?? []).map(e => e.sourceName).join(', ')})`);
  return found.enumName;
};
const INTEGRATOR_TYPES = new Set(['Integrator', 'INTEGRATOR_DISCRETE', 'INTEGRATOR_CONTINUOUS']);
const blockTypeOf = (node: { type?: string; data?: { type?: string } }) => node.data?.type ?? node.type ?? '';

// ------------------------------------------------------------------------------------------------ structure

describe('SM250_Scenario.adia — file and loading', () => {
  it('exists at the repository root and was written by the app\'s own Save', () => {
    expect(existsSync(FILE), `${FILE} missing`).toBe(true);
    const { project } = load();
    // keys only the App's Save (buildUnifiedProjectPayload) writes; a script-written draft has none of them
    for (const key of ['workspaceFiles', 'doe', 'managedWindows', 'plantUml']) expect(project, key).toHaveProperty(key);
  });

  it('passes the app\'s import validation and opens with no SysML errors or quarantined elements', () => {
    const { project } = load();
    expect(validateImportedJson(project).isValid).toBe(true);
    const loaded = loadCanonicalSysmlProject(project, { externalEndpoints: projectStateEndpoints(project.states) });
    expect(loaded.valid).toBe(true);
    expect(loaded.diagnostics.filter(d => d.severity === 'error').map(d => `${d.code} ${d.elementId}`)).toEqual([]);
    expect(loaded.quarantinedConnectorIds).toEqual([]);
    expect(loaded.quarantinedRelationshipIds).toEqual([]);
  });
});

describe('SM250_Scenario.adia — scenario structure', () => {
  it('has at least 250 states with unique, C-safe names', () => {
    const { project } = load();
    expect(project.states.length).toBeGreaterThanOrEqual(250);
    const names = project.states.map(s => s.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name, name).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
  });

  it('nests states at least 4 levels deep', () => {
    const { ir } = load();
    const levels = Math.max(...Object.values(ir.states).map(s => s.ancestorStateIds.length + 1));
    expect(levels).toBeGreaterThanOrEqual(4);
  });

  it('has parallel (AND) decompositions: one with >= 3 orthogonal regions below the root, >= 3 AND layers in all', () => {
    const { ir } = load();
    const and = Object.values(ir.layers).filter(l => l.decomposition === 'AND');
    expect(and.length).toBeGreaterThanOrEqual(3);
    expect(and.some(l => l.parentStateId !== null && l.children.length >= 3)).toBe(true);
  });

  it('uses shallow and deep history, each re-entered by a transition', () => {
    const { project } = load();
    for (const kind of ['history', 'deep-history'] as const) {
      const junctions = project.junctions.filter(j => j.type === kind);
      expect(junctions.length, kind).toBeGreaterThanOrEqual(1);
      expect(project.transitions.some(t => junctions.some(j => j.id === t.targetId)), `${kind} targeted`).toBe(true);
    }
    // the History setting of the State panel is consistent with the junctions it created
    const types = project.states.map(s => getStateHistoryType(project.layers, project.junctions, s.id));
    expect(types).toContain('shallow');
    expect(types).toContain('deep');
  });

  it('has >= 10 internal transitions: >= 6 State-panel lines and >= 4 internal transitions of the Transition panel', () => {
    const { project, ir } = load();
    const panelLines = project.states.flatMap(s => (s.internalTransitions ?? '').split('\n').filter(l => l.trim()));
    const flagged = project.transitions.filter(t => t.isInternal === true && t.sourceId === t.targetId);
    expect(panelLines.length).toBeGreaterThanOrEqual(6);
    expect(flagged.length).toBeGreaterThanOrEqual(4);
    expect(flagged.some(t => t.trigger !== undefined)).toBe(true);
    const internal = Object.values(ir.transitions).filter(t => t.kind === 'internal-action' || t.transitionKind === 'internal');
    expect(internal.length).toBeGreaterThanOrEqual(10);
  });

  it('has >= 10 X-Bridges states, each with an integrator wired from a mapped input to a mapped output', () => {
    const { project, ir } = load();
    const xb = project.states.filter(s => s.isXBridges === true);
    expect(xb.length).toBeGreaterThanOrEqual(10);
    for (const state of xb) {
      const model = state.xBridgesModel as unknown as {
        nodes: Array<{ id: string; type?: string; data?: { type?: string } }>;
        edges: Array<{ source?: string; target?: string; sourceNodeId?: string; targetNodeId?: string }>;
        mappings?: Array<{ smVarId: string; blockId: string; direction: 'in' | 'out' }>;
      };
      expect(model, state.name).toBeDefined();
      const integrators = model.nodes.filter(n => INTEGRATOR_TYPES.has(blockTypeOf(n)));
      expect(integrators.length, `${state.name} integrator`).toBeGreaterThanOrEqual(1);
      const src = (e: (typeof model.edges)[number]) => e.source ?? e.sourceNodeId;
      const dst = (e: (typeof model.edges)[number]) => e.target ?? e.targetNodeId;
      const reach = (from: string, forward: boolean) => {
        const seen = new Set([from]);
        const queue = [from];
        while (queue.length) {
          const id = queue.shift()!;
          for (const e of model.edges) {
            const [a, b] = forward ? [src(e), dst(e)] : [dst(e), src(e)];
            if (a === id && b && !seen.has(b)) { seen.add(b); queue.push(b); }
          }
        }
        return seen;
      };
      const mappings = model.mappings ?? [];
      const variableIds = new Set(project.variables.map(v => v.id));
      for (const m of mappings) expect(variableIds.has(m.smVarId), `${state.name} mapping variable`).toBe(true);
      const wired = integrators.some(integ => {
        const upstream = reach(integ.id, false);
        const downstream = reach(integ.id, true);
        return mappings.some(m => m.direction === 'in' && m.blockId !== integ.id && upstream.has(m.blockId))
          && mappings.some(m => m.direction === 'out' && m.blockId !== integ.id && downstream.has(m.blockId));
      });
      expect(wired, `${state.name}: mapped input -> ... -> integrator -> ... -> mapped output`).toBe(true);
      // the semantic model compiled the dataflow, integrator included
      const semantic = ir.states[state.id]?.xBridges;
      expect(semantic, `${state.name} X-Bridges IR`).toBeTruthy();
      expect(Object.values(semantic!.operations).some(op => INTEGRATOR_TYPES.has(op.type)), `${state.name} integrator op`).toBe(true);
    }
  });

  it('uses every trigger kind: >= 6 repository Signals (signal events), a call event, when() and after()/at() time events', () => {
    const { project, repo, ir } = load();
    const signals = Object.values(repo.definitions).filter(d => d.kind === 'signal');
    expect(signals.length).toBeGreaterThanOrEqual(6);
    const triggered = project.transitions.filter(t => t.trigger);
    const kinds = new Set(triggered.map(t => t.trigger!.kind));
    for (const kind of ['signal', 'call', 'change', 'time']) expect(kinds.has(kind as never), kind).toBe(true);
    for (const t of triggered.filter(x => x.trigger!.kind === 'signal')) expect(repo.definitions[t.trigger!.signalId ?? '']?.kind, t.id).toBe('signal');
    const time = triggered.filter(t => t.trigger!.kind === 'time').map(t => t.trigger!.expression ?? '');
    expect(time.some(e => /^\s*after\s*\(/.test(e))).toBe(true);
    expect(time.some(e => /^\s*at\s*\(/.test(e))).toBe(true);
    expect(triggered.some(t => t.trigger!.kind === 'change' && /^\s*when\s*\(/.test(t.trigger!.expression ?? ''))).toBe(true);
    expect((ir.events ?? []).filter(e => e.kind === 'signal').length).toBeGreaterThanOrEqual(6);
    expect((ir.events ?? []).filter(e => e.kind === 'call').length).toBeGreaterThanOrEqual(1);
  });

  it('signal / call transitions carry no filler guard (always true, or masking the fault) added only to pass Validate', () => {
    const { project, signalNames } = load();
    const name = (id: string) => project.states.find(s => s.id === id)?.name ?? id;
    const norm = (c: string) => c.replace(/\s+/g, ' ').trim();
    const FILLERS = ['motorTempC < 200', 'vsFaultLevel < 255', 'prechargeCurrentA >= 0'];
    const findings: string[] = [];
    for (const t of project.transitions.filter(x => x.trigger && (x.trigger.kind === 'signal' || x.trigger.kind === 'call'))) {
      const guard = norm(t.condition ?? '');
      const event = t.trigger!.kind === 'signal' ? signalNames.get(t.trigger!.signalId ?? '') : t.trigger!.operationId;
      if (FILLERS.includes(guard)) findings.push(`${name(t.sourceId)} -[${event}]-> ${name(t.targetId)}: filler guard [${guard}]`);
      // a FaultDetected transition must not be blocked by a temperature / level guard
      if (event === 'FaultDetected' && /motorTempC|vsFaultLevel|prechargeCurrentA/.test(guard)) {
        findings.push(`${name(t.sourceId)} -[FaultDetected]-> ${name(t.targetId)}: guard [${guard}] masks the fault`);
      }
    }
    expect(findings).toEqual([]);
  });

  it('X-Bridges outputs named *J (joules: *EnergyJ, heatRemovedJ) are in joules: the path from the W input has a total gain of 1', () => {
    const { project } = load();
    const findings: string[] = [];
    for (const state of project.states.filter(s => s.isXBridges === true)) {
      const model = state.xBridgesModel as unknown as {
        nodes: Array<{ id: string; data?: { type?: string; params?: Record<string, unknown> } }>;
        mappings?: Array<{ smVarId: string; direction: 'in' | 'out' }>;
      };
      const outputs = (model.mappings ?? []).filter(m => m.direction === 'out')
        .map(m => project.variables.find(v => v.id === m.smVarId)?.name ?? '');
      if (!outputs.some(n => /[a-z]J$/.test(n))) continue;
      const gain = model.nodes.filter(n => n.data?.type === 'GAIN').reduce((g, n) => g * Number(n.data?.params?.gain ?? 1), 1);
      if (gain !== 1) findings.push(`${state.name}: ${outputs.join(', ')} integrates with gain ${gain} (not joules)`);
    }
    expect(findings).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------- only what the UI makes

describe('SM250_Scenario.adia — holds only what the editor can create', () => {
  it('state and transition objects carry only editor fields; X-Bridges blocks are palette blocks as the canvas places them', () => {
    const { project } = load();
    const STATE_KEYS = new Set(['id', 'name', 'x', 'y', 'width', 'height', 'entry', 'during', 'exit', 'isActive', 'color', 'parentId',
      'children', 'priority', 'isParallel', 'regionId', 'autostart', 'historyType', 'internalTransitions', 'isSafeState', 'isTerminalState',
      'isTerminal', 'isXBridges', 'xBridgesModel']);
    const TRANSITION_KEYS = new Set(['id', 'name', 'trigger', 'sourceId', 'targetId', 'condition', 'action', 'afterTicks', 'type',
      'controlPoint', 'hasControlPoint', 'order', 'isInternal']);
    for (const s of project.states) expect(Object.keys(s).filter(k => !STATE_KEYS.has(k)), s.name).toEqual([]);
    for (const t of project.transitions) expect(Object.keys(t).filter(k => !TRANSITION_KEYS.has(k)), t.id).toEqual([]);
    for (const s of project.states.filter(x => x.isXBridges)) {
      for (const node of (s.xBridgesModel?.nodes ?? []) as Array<{ type?: string; data?: { type?: string } }>) {
        expect(node.type, `${s.name} node kind`).toBe('xblock');
        expect(Object.prototype.hasOwnProperty.call(BLOCK_LIBRARY, blockTypeOf(node)), `${s.name} ${blockTypeOf(node)}`).toBe(true);
      }
    }
  });

  it('adds no blocks: the SysML repository holds the Signals (and their package) only', () => {
    const { repo } = load();
    expect(Object.values(repo.definitions).filter(d => d.kind === 'block')).toEqual([]);
    expect(Object.values(repo.connectors)).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------ validators

/** The error / quality rules of App.tsx performValidation (the Validate button) that apply to this chart. */
function validateFindings(p: Project, signalNames: Map<string, string>): string[] {
  const findings: string[] = [];
  const names = p.states.map(s => s.name);
  for (const n of new Set(names)) if (names.filter(m => m === n).length > 1) findings.push(`duplicate state name ${n}`);
  for (const s of p.states) {
    if (/\s/.test(s.name)) findings.push(`state name with spaces ${s.name}`);
    for (const err of findInternalTransitionSyntaxErrors(s.internalTransitions ?? '')) findings.push(`internal transition of ${s.name}: ${err.message}`);
  }
  const nodeIds = new Set([...p.states.map(s => s.id), ...p.junctions.map(j => j.id)]);
  for (const t of p.transitions) if (!nodeIds.has(t.targetId)) findings.push(`transition ${t.id} targets nothing`);
  for (const layer of p.layers) {
    const inLayer = p.states.filter(s => layer.stateIds.includes(s.id));
    if (!inLayer.length) continue;
    const auto = inLayer.filter(s => s.autostart).length + p.junctions.filter(j => layer.junctionIds.includes(j.id) && j.autostart).length;
    if (auto === 0) findings.push(`layer ${layer.name} has no AutoStart`);
    if (auto > 1 && !inLayer.every(s => s.isParallel)) findings.push(`layer ${layer.name} has several AutoStart elements`);
  }
  for (const s of findUnreachableStates(p.states, p.transitions)) findings.push(`unreachable ${s.name}`);
  for (const s of p.states) {
    const outgoing = p.transitions.some(t => t.sourceId === s.id);
    if (!outgoing && !(s.internalTransitions ?? '').trim() && !s.isSafeState && !s.isTerminalState) findings.push(`dead end ${s.name}`);
  }
  const bySource = new Map<string, TransitionData[]>();
  for (const t of p.transitions) bySource.set(t.sourceId, [...(bySource.get(t.sourceId) ?? []), t]);
  for (const [source, list] of bySource) {
    const keys = list.map(t => `${t.type}|${t.condition}|${t.afterTicks}|${JSON.stringify(t.trigger ?? null)}`);
    if (new Set(keys).size < keys.length) findings.push(`conflicting transitions from ${source}`);
  }
  const generated = generateMISRACCode(chartOf(p) as never, { signalNames } as never) as { errors?: Array<{ type: string; message: string }> };
  for (const e of generated.errors ?? []) if (e.type === 'error') findings.push(`code generator: ${e.message}`);
  return findings;
}

describe('SM250_Scenario.adia — validators', () => {
  it('the repository, BDD and IBD validators report nothing', () => {
    const { project, repo } = load();
    const context = { externalEndpoints: projectStateEndpoints(project.states) };
    const findings = [
      ...validateSysmlRepository(repo, context).diagnostics,
      ...deriveBddView(repo).diagnostics,
      ...Object.values(repo.definitions).filter(d => d.kind === 'block').flatMap(d => deriveIbdView(repo, d.id).diagnostics),
    ];
    expect(findings.filter(d => d.severity !== 'info').map(d => `${d.severity} ${d.code} ${d.elementId}`)).toEqual([]);
  });

  it('Validate (state machine) reports no error, no unreachable state, no dead end and no conflicting transitions', () => {
    const { project, signalNames } = load();
    expect(validateFindings(project, signalNames)).toEqual([]);
  }, 120_000);

  it('the front end (semantic + trigger validator) reports no error', () => {
    const { project, signalNames } = load();
    const front = runSmFrontEnd(chartOf(project), { signalNames });
    expect(front.errors.filter(e => e.type === 'error').map(e => `${e.id}: ${e.message}`)).toEqual([]);
  }, 120_000);
});

// ------------------------------------------------------------------- the scripted scenario (simulator and C)

/** One stimulus of the scripted scenario: ticks, an event, a variable, or a check of the active states. */
type Step =
  | { tick: number }
  | { signal: string }
  | { call: string }
  | { set: string; value: number }
  | { active: string[]; inactive?: string[] };

/**
 * Plan §3.2 "VS core". Shallow history of VS_Ready (charging round trip), deep history of VS_Driving (fault round
 * trip from VS_Eco_Steady, 5 levels deep), a change event, after() time events and a call event.
 */
const SCENARIO: Step[] = [
  { tick: 5 },
  { active: ['VehicleSupervisor', 'VS_Off', 'PowertrainCtrl', 'EnergyMgmt', 'ThermalMgmt', 'ChassisBody', 'DiagnosticsMonitor'] },
  { signal: 'IgnitionOn' },
  { active: ['VS_Ready', 'VS_Ready_SelfTest'], inactive: ['VS_Off'] },
  { tick: 25 },
  { active: ['VS_Ready_Idle'], inactive: ['VS_Ready_SelfTest'] },
  { signal: 'ChargerPlugged' },
  { active: ['VS_Charging'], inactive: ['VS_Ready'] },
  { tick: 3 },
  { signal: 'ChargerUnplugged' },
  // shallow history: back to the last active sub-state, not to the initial one
  { active: ['VS_Ready', 'VS_Ready_Idle'], inactive: ['VS_Charging', 'VS_Ready_SelfTest'] },
  { signal: 'DriveRequest' },
  { active: ['VS_Driving', 'VS_Drv_Launch'], inactive: ['VS_Ready'] },
  { set: 'speedKph', value: 40 },
  { tick: 2 },
  { active: ['VS_Drv_Cruise', 'VS_Cru_Eco', 'VS_Eco_Accel'], inactive: ['VS_Drv_Launch'] },
  { tick: 60 },
  { active: ['VS_Eco_Steady'], inactive: ['VS_Eco_Accel'] },
  { signal: 'FaultDetected' },
  { active: ['VS_Fault', 'VS_Flt_Assess'], inactive: ['VS_Driving', 'VS_Eco_Steady'] },
  { tick: 3 },
  { signal: 'FaultCleared' },
  // deep history: the whole configuration below VS_Driving comes back
  { active: ['VS_Driving', 'VS_Drv_Cruise', 'VS_Cru_Eco', 'VS_Eco_Steady'], inactive: ['VS_Fault', 'VS_Drv_Launch', 'VS_Eco_Accel'] },
  { tick: 10 },
  { call: 'requestShutdown' },
  { active: ['VS_Shutdown'], inactive: ['VS_Driving'] },
  { tick: 20 },
];

const SIM_TICKS = 3000;

describe('SM250_Scenario.adia — simulator', () => {
  const session = (): AppSimulationSession => {
    const { project, signalNames } = load();
    return createAppSimulationSession(project as never, [], { signalNames });
  };
  const active = (s: AppSimulationSession, frameIds: string[]) => new Set(frameIds.map(id => s.ir.states[id]?.name ?? id));

  it('runs the scripted scenario: shallow and deep history, change / time / signal / call events', () => {
    const { project } = load();
    const s = session();
    let frame = s.initialFrame;
    for (const [index, step] of SCENARIO.entries()) {
      if ('tick' in step) for (let k = 0; k < step.tick; k++) frame = stepAppSimulationSession(s, project.tickMs);
      else if ('signal' in step) frame = dispatchAppSimulationEvent(s, eventEnum('signal', step.signal));
      else if ('call' in step) frame = dispatchAppSimulationEvent(s, eventEnum('call', step.call));
      else if ('set' in step) setSessionVariableValue(s, step.set, step.value);
      else {
        const now = active(s, frame.activeStateIds);
        for (const name of step.active) expect(now.has(name), `step ${index}: ${name} active (have ${[...now].filter(n => n.startsWith('VS')).join(', ')})`).toBe(true);
        for (const name of step.inactive ?? []) expect(now.has(name), `step ${index}: ${name} inactive`).toBe(false);
      }
      expect(frame.error, `step ${index}`).toBeNull();
    }
  });

  it('integrates in the X-Bridges coulomb counter EM_Soc_Count: 5 A for 1 s gives 5 A·s', () => {
    const { project } = load();
    const s = session();
    const target = stateByName('EM_Soc_Count').id;
    const charge = variableByName('chargeAs').id;
    setSessionVariableValue(s, 'packCurrentA', 5);
    let frame = s.initialFrame;
    for (let k = 0; k < 200 && !frame.activeStateIds.includes(target); k++) frame = stepAppSimulationSession(s, project.tickMs);
    expect(frame.activeStateIds).toContain(target);
    const before = Number(frame.data[charge]);
    for (let k = 0; k < 1000 / project.tickMs; k++) frame = stepAppSimulationSession(s, project.tickMs);
    expect(frame.activeStateIds).toContain(target);
    expect(Number(frame.data[charge]) - before).toBeGreaterThan(4.9);
    expect(Number(frame.data[charge]) - before).toBeLessThan(5.1);
  });

  it(`runs ${SIM_TICKS} ticks with every event raised every 250 ticks, without a runtime error`, () => {
    const { project } = load();
    const s = session();
    const events = listAppSimulationEvents(s);
    expect(events.length).toBeGreaterThanOrEqual(7);
    for (let k = 1; k <= SIM_TICKS; k++) {
      const frame = stepAppSimulationSession(s, project.tickMs);
      expect(frame.error, `tick ${k}`).toBeNull();
      if (k % 250 === 0) {
        for (const e of events) expect(dispatchAppSimulationEvent(s, e.enumName).error, `${e.enumName} at tick ${k}`).toBeNull();
      }
    }
  }, 120_000);
});

// ------------------------------------------------------------------- B: something happens when the user presses Start

/**
 * Plan §7 brief B. Driver / operator commands no action of the chart writes: they are set by the user (Data panel,
 * HIL) and stay at their initial value when nobody touches them. Every other variable must be written by a State-panel
 * entry / during / exit action, an internal transition, a transition action, or an X-Bridges output mapping.
 */
const EXTERNAL_INPUTS = ['brakePct', 'gearReverse', 'highBeamReq', 'hazardReq', 'hvacEnable'];
const FREE_RUN_TICKS = 200;
/** Footprint the X-Bridges canvas gives a block with no stored size (XBlockNode min width 130-260 plus ports, header, value). */
const XB_BLOCK_W = 260;
const XB_BLOCK_H = 160;
/** Free space kept between two blocks so the wire between them is visible. */
const XB_WIRE_GAP = 40;

/** Names assigned (`x = ...`, `x += ...`, `x++`) in an action text of the chart. */
const assignedNames = (text: string): string[] =>
  [...text.matchAll(/\b([A-Za-z_]\w*)\s*(?:=(?!=)|\+=|-=|\*=|\/=|\+\+|--)/g)].map(m => m[1]);

describe('SM250_Scenario.adia — free run from Start with no user input (brief B)', () => {
  type XbModel = {
    nodes: Array<{ id: string; position?: { x: number; y: number }; width?: number; height?: number;
      measured?: { width?: number; height?: number }; style?: { width?: number | string; height?: number | string }; data?: { type?: string } }>;
    edges: Array<{ source?: string; target?: string; sourceNodeId?: string; targetNodeId?: string }>;
    mappings?: Array<{ smVarId: string; blockId: string; direction: 'in' | 'out' }>;
  };
  const xbStates = () => load().project.states.filter(s => s.isXBridges === true);
  const modelOf = (s: StateData) => s.xBridgesModel as unknown as XbModel;

  /** Variables mapped to an X-Bridges output that lies downstream of an integrator. */
  const integratorOutputs = (): Map<string, string> => {
    const { project } = load();
    const out = new Map<string, string>();
    for (const state of xbStates()) {
      const model = modelOf(state);
      const src = (e: XbModel['edges'][number]) => e.source ?? e.sourceNodeId;
      const dst = (e: XbModel['edges'][number]) => e.target ?? e.targetNodeId;
      const downstream = new Set<string>();
      const queue = model.nodes.filter(n => INTEGRATOR_TYPES.has(blockTypeOf(n))).map(n => n.id);
      while (queue.length) {
        const id = queue.shift()!;
        for (const e of model.edges) if (src(e) === id && dst(e) && !downstream.has(dst(e)!)) { downstream.add(dst(e)!); queue.push(dst(e)!); }
      }
      for (const m of model.mappings ?? []) {
        if (m.direction === 'out' && downstream.has(m.blockId)) out.set(m.smVarId, project.variables.find(v => v.id === m.smVarId)?.name ?? m.smVarId);
      }
    }
    return out;
  };

  /** Runs FREE_RUN_TICKS ticks from Init with no event and no variable set; records what changed. */
  const freeRun = () => {
    const { project, signalNames } = load();
    const s = createAppSimulationSession(project as never, [], { signalNames });
    const initial = new Set(s.initialFrame.activeStateIds);
    const nonZero = new Set<string>();
    const fired = new Set<string>();
    const nodeIds = new Set(project.states.map(x => x.id));
    let previous = new Set(s.initialFrame.activeStateIds);
    let frame = s.initialFrame;
    for (let k = 0; k < FREE_RUN_TICKS; k++) {
      frame = stepAppSimulationSession(s, project.tickMs);
      expect(frame.error, `tick ${k + 1}`).toBeNull();
      const now = new Set(frame.activeStateIds);
      for (const action of frame.actions) if (action.startsWith('transition:')) fired.add(action.slice('transition:'.length));
      // transitions without an action leave no trace label: infer them from the source left and the target entered
      for (const t of project.transitions) {
        if (t.isInternal || t.sourceId === t.targetId) continue;
        const left = previous.has(t.sourceId) && !now.has(t.sourceId);
        const entered = !nodeIds.has(t.targetId) || (!previous.has(t.targetId) && now.has(t.targetId));
        if (left && entered) fired.add(t.id);
      }
      for (const [id, value] of Object.entries(frame.data)) if (Number(value) !== 0) nonZero.add(id);
      previous = now;
    }
    return { initial, final: new Set(frame.activeStateIds), nonZero, fired, ir: s.ir };
  };

  it(`within ${FREE_RUN_TICKS} ticks the chart leaves its initial states (>= 3 initially active states exited)`, () => {
    const { initial, final, ir } = freeRun();
    const left = [...initial].filter(id => !final.has(id)).map(id => ir.states[id]?.name ?? id);
    expect(left.length, `left: ${left.join(', ')}`).toBeGreaterThanOrEqual(3);
  });

  it(`within ${FREE_RUN_TICKS} ticks >= 3 X-Bridges integrator outputs become non-zero`, () => {
    const outputs = integratorOutputs();
    expect(outputs.size).toBeGreaterThanOrEqual(3);
    const { nonZero } = freeRun();
    const moved = [...outputs].filter(([id]) => nonZero.has(id)).map(([, name]) => name);
    expect(moved.length, `non-zero: [${moved.join(', ')}] of [${[...outputs.values()].join(', ')}]`).toBeGreaterThanOrEqual(3);
  });

  it(`within ${FREE_RUN_TICKS} ticks >= 5 distinct transitions fire, >= 3 of them time / change triggered`, () => {
    const { project } = load();
    const { fired } = freeRun();
    const byId = new Map(project.transitions.map(t => [t.id, t]));
    const timed = [...fired].filter(id => {
      const t = byId.get(id);
      return t !== undefined && (t.trigger?.kind === 'time' || t.trigger?.kind === 'change' || (t.afterTicks ?? null) !== null);
    });
    const name = (id: string) => project.states.find(x => x.id === id)?.name ?? id;
    const describe = (ids: string[]) => ids.map(id => byId.get(id)).filter(Boolean).map(t => `${name(t!.sourceId)}->${name(t!.targetId)}`).join(', ');
    expect(fired.size, `fired: ${describe([...fired])}`).toBeGreaterThanOrEqual(5);
    expect(timed.length, `time/change fired: ${describe(timed)}`).toBeGreaterThanOrEqual(3);
  });

  it('every variable is written by an action or an X-Bridges output, or is a listed external input', () => {
    const { project } = load();
    const written = new Set<string>();
    for (const s of project.states) {
      for (const text of [s.entry, s.during, s.exit, s.internalTransitions ?? '']) for (const n of assignedNames(text ?? '')) written.add(n);
      if (s.isXBridges) {
        for (const m of modelOf(s).mappings ?? []) {
          if (m.direction === 'out') written.add(project.variables.find(v => v.id === m.smVarId)?.name ?? '');
        }
      }
    }
    for (const t of project.transitions) for (const n of assignedNames(t.action ?? '')) written.add(n);
    const names = new Set(project.variables.map(v => v.name));
    for (const input of EXTERNAL_INPUTS) expect(names.has(input), `external input ${input} declared`).toBe(true);
    const unwritten = project.variables.map(v => v.name).filter(n => !written.has(n) && !EXTERNAL_INPUTS.includes(n));
    expect(unwritten).toEqual([]);
  });

  it(`inside each X-Bridges state no two blocks overlap (footprint ${XB_BLOCK_W}x${XB_BLOCK_H} unless sized, ${XB_WIRE_GAP} px wire gap)`, () => {
    const size = (v: number | string | undefined) => (typeof v === 'number' ? v : typeof v === 'string' ? Number.parseFloat(v) : NaN);
    const findings: string[] = [];
    for (const state of xbStates()) {
      const boxes = modelOf(state).nodes.map(n => {
        const w = Math.max(XB_BLOCK_W, [n.width, n.measured?.width, size(n.style?.width)].find(x => Number.isFinite(x)) ?? 0);
        const h = Math.max(XB_BLOCK_H, [n.height, n.measured?.height, size(n.style?.height)].find(x => Number.isFinite(x)) ?? 0);
        return { id: n.id, x: n.position?.x ?? 0, y: n.position?.y ?? 0, w, h };
      });
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          const apart = a.x + a.w + XB_WIRE_GAP <= b.x || b.x + b.w + XB_WIRE_GAP <= a.x
            || a.y + a.h + XB_WIRE_GAP <= b.y || b.y + b.h + XB_WIRE_GAP <= a.y;
          if (!apart) findings.push(`${state.name}: ${a.id} @(${a.x},${a.y}) overlaps ${b.id} @(${b.x},${b.y})`);
        }
      }
    }
    expect(findings).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------- Generate C/H and gcc

const gccAvailable = (() => {
  try { execFileSync('gcc', ['--version'], { stdio: 'pipe' }); return true; } catch { return false; }
})();
const workspaces: Array<{ cleanup: () => void }> = [];
afterAll(() => { while (workspaces.length) workspaces.pop()!.cleanup(); });

describe('SM250_Scenario.adia — Generate C/H', () => {
  type Generated = { files: Array<{ name: string; content: string }>; errors: Array<{ id: string; type: string; message: string }> };
  const generate = (): Generated => {
    const { project, signalNames } = load();
    return generateMISRACCode(chartOf(project) as never, { signalNames } as never) as unknown as Generated;
  };

  it('generates C/H with no error', () => {
    const result = generate();
    expect(result.errors.filter(e => e.type === 'error').map(e => `${e.id}: ${e.message}`)).toEqual([]);
    expect(result.files.some(f => f.name === 'sm_core.c')).toBe(true);
    expect(result.files.some(f => /xbridges/i.test(f.name))).toBe(true);
    expect(fileText(result, 'sm_core.h')).toContain('SM_Dispatch');
  }, 120_000);

  it('the generated C compiles with gcc -std=c99 -Wall -Wextra -Werror and runs the scripted scenario like the simulator', () => {
    expect(gccAvailable, 'host gcc is required').toBe(true);
    const { project, ir } = load();
    const result = generate();
    expect(result.errors.filter(e => e.type === 'error')).toEqual([]);
    const enumOf = (name: string) => ir.states[stateByName(name).id].enumName;
    const cVar = (name: string) => Object.values(ir.variables).find(v => v.name === name)!.cName;
    const lines: string[] = ['    CHECK(SM_Init(&inst) == SM_ERR_NONE);'];
    for (const step of SCENARIO) {
      if ('tick' in step) lines.push(`    for (k = 0; k < ${step.tick}; k++) { CHECK(SM_Step(&inst, SM_TICK_MS) == SM_ERR_NONE); }`);
      else if ('signal' in step) lines.push(`    CHECK(SM_Dispatch(&inst, ${eventEnum('signal', step.signal)}) == SM_ERR_NONE);`);
      else if ('call' in step) lines.push(`    CHECK(SM_Dispatch(&inst, ${eventEnum('call', step.call)}) == SM_ERR_NONE);`);
      else if ('set' in step) lines.push(`    inst.data.${cVar(step.set)} = ${step.value};`);
      else {
        for (const name of step.active) lines.push(`    CHECK(SM_IsStateActive(&inst, ${enumOf(name)}));`);
        for (const name of step.inactive ?? []) lines.push(`    CHECK(!SM_IsStateActive(&inst, ${enumOf(name)}));`);
      }
    }
    // coulomb counter (X-Bridges integrator) in C: 5 A for 1 s
    lines.push('    CHECK(SM_Reset(&inst) == SM_ERR_NONE);');
    lines.push(`    inst.data.${cVar('packCurrentA')} = 5;`);
    lines.push(`    for (k = 0; k < 200 && !SM_IsStateActive(&inst, ${enumOf('EM_Soc_Count')}); k++) { CHECK(SM_Step(&inst, SM_TICK_MS) == SM_ERR_NONE); }`);
    lines.push(`    CHECK(SM_IsStateActive(&inst, ${enumOf('EM_Soc_Count')}));`);
    lines.push(`    before = (double)inst.data.${cVar('chargeAs')};`);
    lines.push(`    for (k = 0; k < ${1000 / project.tickMs}; k++) { CHECK(SM_Step(&inst, SM_TICK_MS) == SM_ERR_NONE); }`);
    lines.push(`    CHECK((double)inst.data.${cVar('chargeAs')} - before > 4.9 && (double)inst.data.${cVar('chargeAs')} - before < 5.1);`);
    // long run with every event
    lines.push(`    for (k = 1; k <= ${SIM_TICKS}; k++) {`);
    lines.push('        CHECK(SM_Step(&inst, SM_TICK_MS) == SM_ERR_NONE);');
    lines.push(`        if ((k % 250) == 0) {`);
    for (const e of ir.events ?? []) lines.push(`            CHECK(SM_Dispatch(&inst, ${e.enumName}) == SM_ERR_NONE);`);
    lines.push('        }');
    lines.push('    }');

    const harness = `#include <stdio.h>
#include "sm_core.h"

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { printf("FAIL line %d: %s\\n", __LINE__, #cond); failures++; } } while (0)

int main(void)
{
    static ADIA_Instance_t inst;
    int k;
    double before;
${lines.join('\n')}
    if (failures > 0) { printf("RESULT: FAIL (%d)\\n", failures); return 1; }
    printf("RESULT: PASS\\n");
    return 0;
}
`;
    const flat = result.files.filter(f => !f.name.includes('/') && /\.(c|h)$/.test(f.name));
    const sources = flat.map(f => f.name).filter(n => n.endsWith('.c') && n !== 'sm_host_test.c' && n !== 'mcal_dio_test_stubs.c');
    const workspace = createGeneratedCodeTestWorkspace('sm250');
    workspaces.push(workspace);
    for (const f of flat) writeFileSync(join(workspace.directory, f.name), f.content);
    writeFileSync(join(workspace.directory, 'harness.c'), harness);
    const exe = join(workspace.directory, 'harness.out');
    try {
      execFileSync('gcc', ['-std=c99', '-Wall', '-Wextra', '-Werror', '-I.', ...sources, 'harness.c', '-o', exe, '-lm'], { cwd: workspace.directory, stdio: 'pipe' });
    } catch (error) {
      throw new Error(`gcc failed:\n${((error as { stderr?: Buffer }).stderr?.toString() ?? String(error)).slice(0, 4000)}`);
    }
    let output: string;
    try { output = execFileSync(exe, [], { cwd: workspace.directory, stdio: 'pipe' }).toString(); } catch (error) {
      output = (error as { stdout?: Buffer }).stdout?.toString() ?? String(error);
    }
    expect(output, output.slice(0, 4000)).toContain('RESULT: PASS');
  }, 300_000);
});

function fileText(result: { files: Array<{ name: string; content: string }> }, name: string): string {
  const file = result.files.find(f => f.name === name);
  if (!file) throw new Error(`generated file ${name} missing (have ${result.files.map(f => f.name).join(', ')})`);
  return file.content;
}
