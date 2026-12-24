/** State machine variables reach the verification matrix: model text, a real simulation, the kernel's verdict. Planner-owned. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from '../kernel/kernelTestClient';
import { stateMachineModels } from '../project/canvasModels';
import { chartSignals } from './chartSignals';
import { verificationSignature } from './evidence';
import { modelChoices } from './signals';
import { runVerificationCases } from './runVerification';

const variable = (id: string, name: string, type: string, initialValue: string) => ({ id, name, type, initialValue, currentValue: 0, visibleInScope: true });
const state = (id: string, name: string, more: object = {}) => ({ id, name, parentId: null, x: 0, y: 0, width: 100, height: 60, entry: '', during: '', exit: '', color: '#fff', isParallel: false, ...more });
// By hand: Idle counts one per tick of 0.1 s and leaves at 3 (after 0.3 s); Hot then sets the flag and 7.5. Stop at 1 s.
const chart = (states: object[] = [], variables: object[] = []): any => {
    const all: any[] = [state('a', 'Idle', { autostart: true, during: 'count = count + 1;' }), state('b', 'Hot', { entry: 'ready = true; level = 7.5;' }), ...states];
    return {
        tickMs: 100, states: all, junctions: [], layers: [{ id: 'root', name: 'Root', parentStateId: null, stateIds: all.map(s => s.id), transitionIds: ['t'], junctionIds: [] }],
        transitions: [{ id: 't', sourceId: 'a', targetId: 'b', condition: 'count >= 3', action: '', order: 1, type: 'condition', afterTicks: null }],
        variables: [variable('v1', 'count', 'int32', '0'), variable('v2', 'ready', 'bool', 'false'), variable('v3', 'level', 'float', '1.5'), ...variables],
    };
};
const model = (type: string, constraint: string, signal: string, measure = 'final', id = 'c') => [{ path: 'm.sysml', text: `package M {
	private import ScalarValues::*; private import AnalysisTooling::*; private import ADIA::*;
	requirement <'R-1'> r { doc /* The controller shall behave. */ attribute y : ${type}; require constraint { ${constraint} } }
	verification def T {
		metadata ToolExecution { toolName = "ADIA State Machine"; uri = "adia://statemachine/${id}"; }
		attribute measured : ${type} { @ToolVariable { name = "${signal}"; } @Measure { kind = MeasureKind::${measure}; stopTime = 1.0; } }
		objective { verify r { :>> y = measured; } }
	}
}` }];
const runtime = (charts: any[] = []): any => ({ tickMs: 100, openWorkspace() {}, xbridgesModels: () => [], vlabModels: () => [], stateMachineModels: () => charts });

let kernel: KernelHandle;
beforeAll(async () => { kernel = await startKernel(); }, 90_000);
afterAll(() => kernel.stop());
const run = async (files: any, machine = chart(), host = runtime()) => {
    const client: any = { matrix: async (f: any, results?: any) => (await kernel.call('POST', '/adia/v1/matrix', { files: f, results })).body };
    const { runs, matrix } = await runVerificationCases({ files, client, runtime: host, stateMachines: { c: machine } });
    const cell = matrix.rows[0].cells[0];
    return { run: runs[0], verdict: String(cell.verdict), why: [cell.message, ...cell.constraints.map(c => c.message)].join(' ') };
};

describe('a state machine variable decides a requirement', () => {
    it.each([
        ['Real', 'y <= 8.0', 'level', 'max', 'true'], ['Real', 'y <= 7.0', 'level', 'max', 'false'], ['Real', 'y >= 1.5', 'level', 'min', 'true'],
        ['Integer', 'y == 3', 'count', 'final', 'true'], ['Integer', 'y == 4', 'count', 'final', 'false'],
        ['Boolean', 'y', 'ready', 'final', 'true'], ['Boolean', 'not y', 'ready', 'final', 'false'], ['Boolean', 'y', 'ready', 'min', 'false'],
        ['Real', 'y >= 1.0', 'Hot', 'final', 'true'], ['Boolean', 'y', 'Hot', 'final', 'true'],
    ])('%s { %s } on %s (%s): %s', async (type, constraint, signal, measure, verdict) => {
        expect((await run(model(type, constraint, signal, measure))).verdict).toBe(verdict);
    });
    it('a share of the time is no Boolean', async () => {
        const result = await run(model('Boolean', 'y', 'ready', 'mean'));
        expect(result.verdict).toBe('undetermined');
        expect(result.why).toContain('neither true (1) nor false (0)');
    });
});

describe('charts of the state machine module', () => {
    const files = [
        { id: 'default_sm', name: 'Main State Machine', type: 'statemachine', data: { states: [] } }, { id: 's2', name: 'Pump', type: 'statemachine', data: chart() },
        { id: 'v2sm:c', name: 'Ctl', type: 'statemachine', data: chart() }, { id: 'default_vlab', name: 'V', type: 'vlab' },
    ];
    it('are offered with all their variables, the one on screen as it is now; those of state defs once', () => {
        const host = runtime(stateMachineModels(files, 'default_sm', chart()));
        const choices = modelChoices('sm', host, { c: chart() }, new Map([['c', 'M::Ctl']]));
        expect(choices.map(c => [c.id, c.name])).toEqual([['c', 'M::Ctl'], ['main', 'Main State Machine'], ['s2', 'Pump']]);
        for (const choice of choices) expect(choice.signals.map(s => s.name)).toEqual(['count', 'ready', 'level', 'Idle', 'Hot']);
        expect(modelChoices('sm', runtime(stateMachineModels(files, 's2', chart())), {}, new Map()).map(c => c.id)).toEqual(['s2']);
    });
    it('are simulated, and a change of one makes the results stale', async () => {
        const host = runtime(stateMachineModels(files, '', null));
        expect((await run(model('Boolean', 'y', 'ready', 'final', 's2'), chart(), host)).verdict).toBe('true');
        expect((await run(model('Boolean', 'y', 'ready', 'final', 'main'), chart(), host)).run.message).toContain('has no states yet');
        const signature = (machine: any) => verificationSignature([], runtime([{ id: 'main', name: 'Main', chart: machine }]), {});
        const changed = chart(); changed.variables[2].initialValue = '9';
        const moved = chart(); moved.states[0].x = 50; moved.variables[0].currentValue = 7;
        expect(signature(changed)).not.toBe(signature(chart()));
        expect(signature(moved)).toBe(signature(chart()));
    });
});

describe('a name that means several signals', () => {
    const twice = () => chart([state('p', 'Pump'), state('c', 'Hot', { parentId: 'p' })], [variable('v4', 'Idle', 'float', '9')]);
    it('is never measured by guess', async () => {
        for (const name of ['Idle', 'Hot']) {
            const machine = twice();
            const result = await run(model('Real', 'y >= 0.0', name), machine);
            expect(result.verdict).toBe('undetermined');
            expect(result.run.message).toContain(`"${name}" means 2 signals`);
        }
    });
    it('is offered by path or id, so that each signal can be chosen', () => {
        const signals = chartSignals(twice());
        expect(new Set(signals.map(s => s.name)).size).toBe(signals.length);
        expect(signals.map(s => s.name)).toEqual(['count', 'ready', 'level', 'v4', 'a', 'b', 'Pump', 'Pump.Hot']);
    });
});
