/**
 * P3 (plan docs/superpowers/plans/2026-12-15-probe-codegen-bugs.md) — planner-owned acceptance test.
 *
 * The generated unit-test suite (tests/) of the user's probe and of MR_PLD_ECU marks most transition / action cases
 * not-applicable (probe 40/48 transition, 5/10 action; MR_PLD 42/44, 8/16): findTriggerVar (smTestPlanBuilder.ts)
 * falls back to the first bool variable (p1_active) instead of driving the transition's own guard variables
 * (x == 1, z == 1, y == 1), its trigger (after / at ticks, signal / call dispatch, when() edges), and entry / exit
 * action cases are never driven into / out of their state.
 *
 * Allowed not-applicable cases were computed with the interpreter (smInterpreter), exploring from SM_Init with every
 * operation a generated unit test may perform (step, after/at threshold steps, dispatch of every event, writing any
 * instance.data variable to satisfy a guard / change condition), breadth first to depth 6 (probe, 568
 * configurations) and 14 (MR_PLD, 116 configurations):
 *   - probe: every state is reachable — State_2 included (the report's "never active in 20 s" holds without inputs;
 *     a unit test writes x = 1). Every transition fires except State_P2 -> State_2 [z == 1] (trans-0f8c1d10): its
 *     orthogonal sibling State_P1 -> State_2 [z == 1] has the same guard and is evaluated first, exiting the parallel
 *     state, so the TRUE case of trans-0f8c1d10 is the only case that cannot be driven.
 *   - MR_PLD_ECU: every state reachable, every transition fires: no case may be not-applicable.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createRuntime, dispatchRuntime, initializeRuntime, stepRuntime } from './smInterpreter';
import type { SMTestCase, SMTestOperation } from './smTestManifest';
import { triggerlessCorpus } from './smEventTriggersAcceptanceCorpus';
import { buildSemanticModel } from './smSemanticBuilder';
import { buildSMTestManifest } from './smTestPlanBuilder';
import {
  generateProject, loadProject, MR_PLD_PATH, newSession, PROBE_PATH, removePackage, runGeneratedUnitSuite,
  writePackage, type LoadedProject,
} from './probeCodegenTestkit';

const dirs: string[] = [];
afterAll(() => dirs.forEach(removePackage));

interface ModelSpec {
  readonly label: string;
  readonly path: string;
  /** Allowed not-applicable cases in the transitions / actions suites: [transition id, TRUE|FALSE]. */
  readonly allowedNotApplicable: ReadonlyArray<readonly [string, 'TRUE' | 'FALSE']>;
  /** A wrong guard comparison injected into production/sm_core.c that the suite must catch. */
  readonly mutation: readonly [string, string];
}

const MODELS: readonly ModelSpec[] = [
  {
    label: 'SM_CodeGen_Probe',
    path: PROBE_PATH,
    allowedNotApplicable: [['trans-0f8c1d10', 'TRUE']],
    mutation: ['if (instance->data.x == 1) {', 'if (instance->data.x == 2) {'],
  },
  {
    label: 'MR_PLD_ECU',
    path: MR_PLD_PATH,
    allowedNotApplicable: [],
    mutation: ['if (instance->data.pedal > 0.0) {', 'if (instance->data.pedal >= 0.0) {'],
  },
];

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const variablesOf = (node: any, out = new Set<string>()): Set<string> => {
  if (node === null || typeof node !== 'object') return out;
  if (node.kind === 'variable' && typeof node.name === 'string') out.add(node.name);
  for (const value of Object.values(node)) if (value !== null && typeof value === 'object') variablesOf(value, out);
  return out;
};

/** State-machine variables written by an X-Bridges Outport: a unit test cannot hold them. */
const xBridgesOutputs = (project: LoadedProject): Set<string> => new Set(
  (project.raw.states as any[]).flatMap((s) => (s.xBridgesModel?.mappings ?? [])
    .filter((m: any) => m.direction === 'out').map((m: any) => m.smVarId as string)),
);

const kindOf = (c: SMTestCase): 'TRUE' | 'FALSE' | null => (c.id.endsWith('-TRUE') ? 'TRUE' : c.id.endsWith('-FALSE') ? 'FALSE' : null);

/** Replays a case on the interpreter; returns the action labels of the frame of the LAST operation. */
const lastFrameActions = (ir: any, ops: readonly SMTestOperation[]): string[] => {
  const rt = createRuntime(ir);
  let actions: string[] = [];
  for (const op of ops) {
    if (op.kind === 'init') actions = initializeRuntime(rt).actions;
    else if (op.kind === 'step') actions = stepRuntime(rt, op.deltaMs ?? ir.tickMs).actions;
    else if (op.kind === 'repeat-step') {
      actions = [];
      for (let i = 0; i < op.cycles; i += 1) actions = stepRuntime(rt, op.deltaMs ?? ir.tickMs).actions;
    } else if (op.kind === 'set-variable') rt.data[op.variableId] = op.value as number | boolean;
    else if (op.kind === 'dispatch-event') actions = dispatchRuntime(rt, op.eventEnum).actions;
    else if (op.kind === 'set-timer') rt.stateTimersMs[ir.states[op.stateId].activityIndex] = op.valueMs;
  }
  return actions;
};

const prepared = new Map<string, {
  project: LoadedProject; ir: any; cases: SMTestCase[]; files: { name: string; content: string }[]; dir: string;
}>();
const prepare = (spec: ModelSpec) => {
  const hit = prepared.get(spec.label);
  if (hit) return hit;
  const project = loadProject(spec.path);
  const r = generateProject(project);
  expect(r.errors).toEqual([]);
  const manifest = JSON.parse(r.files.find((f) => f.name === 'verification/test_manifest.json')!.content);
  const dir = writePackage(r.files, `p3-${spec.label}`);
  dirs.push(dir);
  const entry = { project, ir: newSession(project).ir, cases: manifest.cases as SMTestCase[], files: r.files, dir };
  prepared.set(spec.label, entry);
  return entry;
};

const testFunctionBody = (files: readonly { name: string; content: string }[], caseId: string): string => {
  for (const f of files.filter((x) => x.name.startsWith('tests/') && x.name.endsWith('.c'))) {
    const at = f.content.indexOf(`* Case ID: ${caseId}\n`);
    if (at < 0) continue;
    const open = f.content.indexOf('{', at);
    const close = f.content.indexOf('\n}\n', open);
    return f.content.slice(open, close);
  }
  return '';
};

describe.each(MODELS)('P3 generated unit tests drive the model — $label', (spec) => {
  it('the generated suite compiles and every test passes', () => {
    const { dir } = prepare(spec);
    const result = runGeneratedUnitSuite(dir);
    expect(result.compiled, result.compileOutput).toBe(true);
    expect(result.failed, result.output.split('\n').filter((l) => /FAIL|Expected/.test(l)).slice(0, 20).join('\n')).toBe(0);
    expect(result.passed).toBeGreaterThan(0);
    expect(result.exitCode).toBe(0);
  }, 180_000);

  it('only the cases the interpreter proves undrivable are not-applicable (transitions and actions suites)', () => {
    const { cases } = prepare(spec);
    const allowed = new Set(spec.allowedNotApplicable.map(([id, kind]) => `${id}|${kind}`));
    const offending = cases
      .filter((c) => (c.suite === 'transitions' || c.suite === 'actions') && c.applicability.status === 'not-applicable')
      .filter((c) => !(c.suite === 'transitions' && c.traceability.transitionIds.length === 1
        && allowed.has(`${c.traceability.transitionIds[0]}|${kindOf(c)}`)))
      .map((c) => c.id);
    expect(offending).toEqual([]);
  }, 60_000);

  it('every transition has a TRUE and a FALSE case', () => {
    const { cases, ir } = prepare(spec);
    for (const t of Object.values<any>(ir.transitions)) {
      const own = cases.filter((c) => c.suite === 'transitions' && c.traceability.transitionIds.includes(t.id));
      expect(own.map(kindOf).sort(), t.id).toEqual(['FALSE', 'TRUE']);
    }
  });

  it('each transition TRUE case drives its own guard / trigger, and writes only guard variables', () => {
    const { cases, ir, files, project } = prepare(spec);
    const xbOut = xBridgesOutputs(project);
    const guardVariables = new Set(Object.values<any>(ir.transitions).flatMap((t) => [...variablesOf(t.guard)]));
    const problems: string[] = [];
    for (const t of Object.values<any>(ir.transitions)) {
      const c = cases.find((x) => x.suite === 'transitions' && x.traceability.transitionIds.includes(t.id) && kindOf(x) === 'TRUE');
      if (c === undefined || c.applicability.status !== 'applicable') continue;
      const sets = c.operations.filter((o): o is Extract<SMTestOperation, { kind: 'set-variable' }> => o.kind === 'set-variable');
      for (const o of sets) {
        if (!guardVariables.has(o.variableId)) problems.push(`${c.id}: writes ${ir.variables[o.variableId]?.name ?? o.variableId}, which no guard reads`);
      }
      const body = testFunctionBody(files, c.id);
      for (const v of variablesOf(t.guard)) {
        if (xbOut.has(v)) continue;
        if (!sets.some((o) => o.variableId === v)) problems.push(`${c.id}: does not set guard variable ${ir.variables[v]?.name}`);
        if (!body.includes(`instance.data.${ir.variables[v]?.name} =`)) problems.push(`${c.id}: C test does not write ${ir.variables[v]?.name}`);
      }
      if (t.eventEnum !== undefined) {
        if (!c.operations.some((o) => o.kind === 'dispatch-event' && o.eventEnum === t.eventEnum)) problems.push(`${c.id}: does not dispatch ${t.eventEnum}`);
        if (!body.includes(`SM_Dispatch(&instance, ${t.eventEnum})`)) problems.push(`${c.id}: C test does not dispatch ${t.eventEnum}`);
      }
      if (t.temporalThresholdMs) {
        const ticks = c.operations.reduce((n, o) => n + (o.kind === 'step' ? 1 : o.kind === 'repeat-step' ? o.cycles : 0), 0);
        if (ticks * ir.tickMs < t.temporalThresholdMs) problems.push(`${c.id}: steps ${ticks} ticks, threshold ${t.temporalThresholdMs} ms`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('entry / exit action cases drive the state in / out in their last operation (interpreter replay)', () => {
    const { cases, ir } = prepare(spec);
    const problems: string[] = [];
    for (const c of cases.filter((x) => x.suite === 'actions' && x.applicability.status === 'applicable')) {
      const kind = /-ENTRY$/.test(c.id) ? 'entry' : /-EXIT$/.test(c.id) ? 'exit' : null;
      if (kind === null) continue;
      const state = ir.states[c.traceability.stateIds[0]];
      const label = `${kind}:${String(state.enumName).replace(/^SM_ST_/, '')}`;
      if (!lastFrameActions(ir, c.operations).includes(label)) problems.push(`${c.id}: last operation does not run ${label}`);
    }
    expect(problems).toEqual([]);
  });

  it('assertion messages name variables, not UUIDs', () => {
    const { files, ir } = prepare(spec);
    const messages = files.filter((f) => f.name.startsWith('tests/test_sm_') && f.name.endsWith('.c'))
      .flatMap((f) => [...f.content.matchAll(/ADIA_Assert\w+\([^;]*?"([^"]*)",\s*__FILE__/g)].map((m) => m[1]));
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.filter((m) => UUID.test(m))).toEqual([]);
    // A variable assertion reads `<variable name> value`.
    const names = new Set(Object.values<any>(ir.variables).map((v) => v.name as string));
    const variableMessages = messages.filter((m) => / value$/.test(m));
    expect(variableMessages.length).toBeGreaterThan(0);
    expect(variableMessages.filter((m) => !names.has(m.replace(/ value$/, '')))).toEqual([]);
  });

  it('mutation: a wrong guard comparison in the generated C core is caught by the suite', () => {
    const { files } = prepare(spec);
    const core = files.find((f) => f.name === 'production/sm_core.c')!;
    expect(core.content.includes(spec.mutation[0]), `mutation anchor ${spec.mutation[0]}`).toBe(true);
    const dir = writePackage(files, `p3-mut-${spec.label}`);
    dirs.push(dir);
    writeFileSync(join(dir, 'production', 'sm_core.c'), core.content.replace(spec.mutation[0], spec.mutation[1]));
    const result = runGeneratedUnitSuite(dir);
    expect(result.compiled, result.compileOutput).toBe(true);
    expect(result.failed).toBeGreaterThan(0);
  }, 180_000);
});

describe('P3 regression: corpus not-applicable baseline does not grow', () => {
  it('triggerless corpus (37 charts, buildSemanticModel + buildSMTestManifest): not-applicable <= 78, total >= 974', () => {
    let charts = 0;
    let total = 0;
    let notApplicable = 0;
    for (const { model } of triggerlessCorpus()) {
      const built = buildSemanticModel(JSON.parse(JSON.stringify(model)) as never);
      if (built.ir === undefined) continue;
      charts += 1;
      const cases = buildSMTestManifest(built.ir).cases;
      total += cases.length;
      notApplicable += cases.filter((c) => c.applicability.status === 'not-applicable').length;
    }
    expect(charts).toBe(37);
    expect(notApplicable).toBeLessThanOrEqual(78);
    expect(total).toBeGreaterThanOrEqual(974);
  }, 300_000);
});
