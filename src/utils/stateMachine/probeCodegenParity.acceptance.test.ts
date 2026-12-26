/**
 * P2 (plan docs/superpowers/plans/2026-12-15-probe-codegen-bugs.md) — planner-owned acceptance test.
 *
 * In the generated X-Bridges substep (xbCGenerator.ts renderSolverSubstepBody), renderDirectEvaluation — which includes
 * the Outport copies to state-machine variables — runs BEFORE the stateful direct-feedthrough blocks (PID_BASIC). An
 * Outport fed by a direct-feedthrough PID therefore reads last step's PID output: on the first step after entering
 * State_6_copy the C gives xb10_pid_output = 0 where the simulator (and Simulink) give 100.
 *
 * Also pins item 4 (user decision 2026-12-15, GREEN): entering a state that owns a history pseudostate through its
 * border resumes history (Stateflow-like), in the simulator and the generated C alike.
 */
import { afterAll, describe, expect, it } from 'vitest';
import {
  compareRows, generateChart, generateProject, loadProject, newSession, PROBE_PATH, removePackage, runGeneratedC,
  runSimulator, writePackage, type ScenarioOp,
} from './probeCodegenTestkit';

const dirs: string[] = [];
afterAll(() => dirs.forEach(removePackage));

const steps = (n: number): ScenarioOp[] => Array.from({ length: n }, () => ({ kind: 'step' as const }));

describe('P2 direct-feedthrough block output reaches its Outport in the same step', () => {
  it('probe: generated C equals the simulator for 1300 ticks of 10 ms (states and every variable)', () => {
    const project = loadProject(PROBE_PATH);
    const r = generateProject(project);
    expect(r.errors).toEqual([]);
    const dir = writePackage(r.files, 'probe-p2');
    dirs.push(dir);
    const ops = steps(1300);
    const sim = runSimulator(newSession(project), 10, ops);
    const c = runGeneratedC(dir, newSession(project), 10, ops);
    const cmp = compareRows(sim, c);
    expect(cmp.rows).toBe(1301);
    expect(Object.keys(c[0].values)).toContain('xb10_pid_output');
    expect(cmp.stateMismatches, cmp.examples.join('\n')).toBe(0);
    expect(cmp.variableMismatches, cmp.examples.join('\n')).toEqual({});
  }, 120_000);

  it('minimal X-Bridges state Inport -> PID_BASIC (direct feedthrough) -> Outport: same-step output, C == simulator', () => {
    const project = loadProject(PROBE_PATH);
    const probeXb = (project.raw.states as any[]).find((s) => s.id === 'xbState-fed04b83').xBridgesModel;
    const node = (id: string) => JSON.parse(JSON.stringify(probeXb.nodes.find((n: any) => n.id === id)));
    const inport = node('XB3-Inport');
    inport.id = 'In_e'; inport.data.id = 'In_e'; inport.data.params = { ...inport.data.params, name: 'In_e', smVarId: 'err' };
    const pid = node('XB10-PID');
    const enable = node('XB10-PID-Enable');
    const reset = node('XB10-PID-Reset');
    const outport = node('XB10-PID-Out');
    outport.id = 'Out_u'; outport.data.id = 'Out_u'; outport.data.params = { ...outport.data.params, port_index: 1, name: 'Out_u', smVarId: 'u' };
    const edge = (source: string, sourceHandle: string, target: string, targetHandle: string) =>
      ({ id: `${source}-${target}-${targetHandle}`, source, sourceHandle, target, targetHandle, type: 'smoothstep' });
    const st = (id: string, o: Record<string, unknown> = {}) => ({
      id, name: id, x: 0, y: 0, width: 160, height: 100, entry: '', during: '', exit: '', isActive: false, color: '#4caf50',
      parentId: null, children: [], priority: 1, isParallel: false, regionId: null, autostart: false, ...o,
    });
    const chart = {
      tickMs: 10,
      states: [
        st('Idle', { autostart: true }),
        st('Ctrl', {
          priority: 2,
          isXBridges: true,
          xBridgesModel: {
            nodes: [inport, pid, enable, reset, outport],
            edges: [
              edge('In_e', 'out', 'XB10-PID', 'e'),
              edge('XB10-PID-Enable', 'out', 'XB10-PID', 'enable'),
              edge('XB10-PID-Reset', 'out', 'XB10-PID', 'reset'),
              edge('XB10-PID', 'u', 'Out_u', 'in'),
            ],
            mappings: [
              { smVarId: 'err', blockId: 'In_e', portId: 'in', direction: 'in' },
              { smVarId: 'u', blockId: 'Out_u', portId: 'out', direction: 'out' },
            ],
            solver: { kind: 'euler', stepSeconds: 0.01 },
            policy: { memory: 'reset', numericFault: 'escalate' },
          },
        }),
      ],
      junctions: [],
      transitions: [{
        id: 'go', sourceId: 'Idle', targetId: 'Ctrl', condition: 'start == true', action: '', afterTicks: null,
        type: 'condition', hasControlPoint: false, order: 1,
      }],
      variables: [
        { id: 'start', name: 'start', type: 'bool', initialValue: 'true', currentValue: true, visibleInScope: true },
        { id: 'err', name: 'err', type: 'float', initialValue: '2', currentValue: 2, visibleInScope: true },
        { id: 'u', name: 'u', type: 'float', initialValue: '0', currentValue: 0, visibleInScope: true },
      ],
      layers: [{ id: 'root', name: 'root', parentStateId: null, decomposition: 'OR', stateIds: ['Idle', 'Ctrl'], transitionIds: ['go'], junctionIds: [] }],
      safetyMode: false,
    };
    const r = generateChart(chart);
    expect(r.errors).toEqual([]);
    const dir = writePackage(r.files, 'pid-min');
    dirs.push(dir);
    const ops = steps(40);
    const sim = runSimulator(newSession({ chart }), 10, ops);
    const c = runGeneratedC(dir, newSession({ chart }), 10, ops);
    // The simulator gives the PID's first sample in the step that enters the X-Bridges state, as in Stateflow (precondition).
    const firstSim = sim.findIndex((row) => row.values.u !== 0);
    expect(firstSim).toBeGreaterThan(0);
    expect([sim[firstSim - 1].active, sim[firstSim].active]).toEqual(['Idle', 'Ctrl']);
    // Same step in C, and the whole trace equal.
    expect(c[firstSim].values.u).toBeCloseTo(sim[firstSim].values.u, 9);
    const cmp = compareRows(sim, c);
    expect(cmp.stateMismatches, cmp.examples.join('\n')).toBe(0);
    expect(cmp.variableMismatches, cmp.examples.join('\n')).toEqual({});
  }, 60_000);
});

describe('Item 4 (user decision 2026-12-15): border entry into a state owning H resumes history — pinned', () => {
  it('after Hold, at(300 ms) and Resume, pauseRun (border of NF_Hold) resumes NF_Hold_2 in simulator and C', () => {
    const project = loadProject(PROBE_PATH);
    const r = generateProject(project);
    expect(r.errors).toEqual([]);
    const dir = writePackage(r.files, 'probe-hist');
    dirs.push(dir);
    const ev = (event: string): ScenarioOp => ({ kind: 'dispatch', event });
    const ops: ScenarioOp[] = [
      ...steps(2), ev('SM_EVT_SIG_GOPROBE'), ...steps(2), ev('SM_EVT_SIG_STEPA'), ...steps(2),
      ev('SM_EVT_SIG_HOLD'), ...steps(40), // at(300 ms): NF_Hold_1 -> NF_Hold_2
      ev('SM_EVT_SIG_RESUME'), ...steps(2),
      ev('SM_EVT_CALL_PAUSERUN'), ...steps(2),
    ];
    const session = newSession(project);
    const name = (ids: string) => ids.split(',').filter(Boolean).map((id) => session.ir.states[id]?.name ?? id).filter((n) => n.startsWith('NF_')).sort().join(',');
    const sim = runSimulator(session, 10, ops);
    const c = runGeneratedC(dir, newSession(project), 10, ops);
    const afterHoldWait = 2 + 1 + 2 + 1 + 2 + 1 + 40;
    const afterResume = afterHoldWait + 1;
    const afterPause = afterResume + 2 + 1;
    for (const rows of [sim, c]) {
      expect(name(rows[afterHoldWait].active)).toBe('NF_Hold,NF_Hold_2');
      expect(name(rows[afterResume].active)).toBe('NF_Run,NF_Seq,NF_Seq_1');
      expect(name(rows[afterPause].active)).toBe('NF_Hold,NF_Hold_2');
      expect(name(rows[rows.length - 1].active)).toBe('NF_Hold,NF_Hold_2');
    }
    expect(compareRows(sim, c).stateMismatches).toBe(0);
  }, 60_000);
});
