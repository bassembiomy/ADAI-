/** Acceptance for docs/sysmlv2/BEHAVIOR-DIAGRAMS.md against the real kernel. Planner-owned. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOp, KernelElement, KernelFile, KindInfo } from '../../client/types';
import { startKernel, type KernelHandle } from '../../kernel/kernelTestClient';
import { diagramOffers, diagramsOf, linkedChart, newDiagram, type DiagramId } from '../diagrams/ownedDiagrams';
import { endOp, initialStateOp, lifelineOp, startOp, transitionClauses, transitionOp } from '../diagrams/behaviourEdits';
import { sequenceModel, viewKindOf } from '../diagrams/projection';

const TEXT = `package M {
	part def Vehicle { part battery : Battery; }
	part def Battery;
	part car : Vehicle;
	item def Go;
	requirement def R;
	action def Drive { action a; action b; }
	state def Modes {
		state off;
		state on;
		transition first off accept g : Go if true do action beep then on; // keep
	}
	state def Empty;
	state def Linked { metadata ADIA::NativeStateMachine { id = "c-1"; } state inner; }
	use case def Travel { actor driver; }
	part robot { action work : Drive; exhibit state modes : Modes; exhibit state ctl : Linked; }
	occurrence def Start;
}
`;
interface Model { files: KernelFile[]; elements: KernelElement[]; byId: Map<string, KernelElement>; kinds: KindInfo[]; errors: string[] }
let kernel: KernelHandle;
let kinds: KindInfo[];
const model = (reply: any, files: KernelFile[]): Model => ({
    files, elements: reply.elements, byId: new Map(reply.elements.map((e: KernelElement) => [e.id, e])), kinds,
    errors: reply.diagnostics.filter((d: any) => d.severity === 'error').map((d: any) => `${d.line} ${d.message}`),
});
const load = async (text = TEXT) => {
    const files = [{ path: 'm.sysml', text }];
    const m = model((await kernel.call('POST', '/adia/v1/analyze', { files })).body, files);
    expect(m.errors).toEqual([]);
    return m;
};
const apply = async (m: Model, op: EditOp | null) => {
    expect(op).not.toBeNull();
    const reply = await kernel.call('POST', '/adia/v1/edit', { files: m.files, op });
    expect(reply.status, JSON.stringify(reply.body.error)).toBe(200);
    const next = model(reply.body, reply.body.files);
    expect(next.errors).toEqual([]);
    return next;
};
const at = (m: Model, name: string) => {
    const hit = m.elements.find(e => e.qualifiedName === name);
    if (!hit) throw new Error(`${name} missing in\n${m.files[0].text}`);
    return hit;
};
const offers = (m: Model, name: string | null) => diagramOffers(name ? at(m, name) : null, m.byId).map(o => o.id);
const names = (list: KernelElement[]) => list.map(e => e.qualifiedName);

beforeAll(async () => { kernel = await startKernel(); kinds = (await kernel.call('GET', '/adia/v1/kinds')).body; }, 90_000);
afterAll(() => kernel.stop());

describe('what can own which diagram', () => {
    it('follows the table', async () => {
        const m = await load();
        const pack = ['useCase', 'activity', 'sequence', 'stateMachine', 'chart'];
        expect(offers(m, null)).toEqual(pack);
        expect(offers(m, 'M')).toEqual(pack);
        for (const part of ['M::Vehicle', 'M::car', 'M::Vehicle::battery']) expect(offers(m, part)).toEqual(['interconnection', ...pack]);
        expect(offers(m, 'M::Start')).toEqual(['sequence']);
        expect(offers(m, 'M::Drive')).toEqual(['activity']);
        expect(offers(m, 'M::Modes')).toEqual(['stateMachine']);
        expect(offers(m, 'M::Empty')).toEqual(['stateMachine', 'chart']);
        expect(offers(m, 'M::Linked')).toEqual([]);
        expect(offers(m, 'M::robot::ctl')).toEqual([]);
        expect(offers(m, 'M::robot::modes')).toEqual(['stateMachine']);
        expect(offers(m, 'M::Travel')).toEqual(['activity', 'sequence', 'useCase']);
        for (const none of ['M::R', 'M::Travel::driver']) expect(offers(m, none)).toEqual([]);
        expect(offers(m, 'M::Go')).toContain('stateMachine');
    });
});

describe('making a diagram', () => {
    const VIEW: Record<string, string> = { interconnection: 'InterconnectionView', useCase: 'GeneralView', activity: 'ActionFlowView', sequence: 'SequenceView', stateMachine: 'StateTransitionView' };
    const MADE: Record<string, [string, string][]> = {
        'M::Vehicle': [['activity', 'PerformActionUsage'], ['sequence', 'OccurrenceUsage'], ['stateMachine', 'ExhibitStateUsage']],
        'M::car': [['activity', 'PerformActionUsage'], ['sequence', 'OccurrenceUsage'], ['stateMachine', 'ExhibitStateUsage']],
        M: [['activity', 'ActionDefinition'], ['sequence', 'OccurrenceDefinition'], ['stateMachine', 'StateDefinition']],
        'M::Travel': [['activity', 'ActionUsage'], ['sequence', 'OccurrenceUsage']],
    };
    for (const [owner, list] of Object.entries(MADE)) for (const [id, metaclass] of list) {
        it(`${id} on ${owner}`, async () => {
            let m = await load();
            for (const round of [1, 2]) { // a second one gets a name of its own
                const before = new Set(m.elements.map(e => e.id));
                m = await apply(m, newDiagram(id as DiagramId, at(m, owner), m, 'x'));
                const view = m.elements.find(e => !before.has(e.id) && e['@type'] === 'ViewUsage')!;
                const behaviour = m.byId.get(view.ownerId!)!;
                expect(viewKindOf(view)).toBe(VIEW[id]);
                expect(behaviour['@type']).toBe(metaclass);
                expect(m.byId.get(behaviour.ownerId!)!.qualifiedName).toBe(owner);
                expect(names(diagramsOf(behaviour, m.byId))).toEqual([view.qualifiedName]);
                expect(diagramsOf(at(m, owner), m.byId)).toHaveLength(round);
            }
        });
    }
    it('internal structure and use case diagrams belong to the element itself', async () => {
        let m = await load();
        m = await apply(m, newDiagram('interconnection', at(m, 'M::Vehicle'), m, 'x'));
        expect(names(diagramsOf(at(m, 'M::Vehicle'), m.byId))).toEqual(['M::Vehicle::structure']);
        // A usage opens what its definition has.
        expect(names(diagramsOf(at(m, 'M::car'), m.byId))).toEqual(['M::Vehicle::structure']);
        m = await apply(m, newDiagram('stateMachine', at(m, 'M::Vehicle'), m, 'x'));
        expect(names(diagramsOf(at(m, 'M::Vehicle'), m.byId))).toEqual(['M::Vehicle::structure']);
        expect(names(diagramsOf(at(m, 'M::Vehicle'), m.byId, true))).toEqual(['M::Vehicle::structure', 'M::Vehicle::stateMachine::diagram']);
        m = await apply(m, newDiagram('useCase', at(m, 'M::Travel'), m, 'x'));
        expect(names(diagramsOf(at(m, 'M::Travel'), m.byId))).toEqual(['M::Travel::useCases']);
    });
    it('a behaviour gets only the view; its usage opens it', async () => {
        let m = await load();
        m = await apply(m, newDiagram('stateMachine', at(m, 'M::robot::modes'), m, 'x'));
        expect(names(diagramsOf(at(m, 'M::robot::modes'), m.byId))).toEqual(['M::Modes::diagram']);
        m = await apply(m, newDiagram('activity', at(m, 'M::Drive'), m, 'x'));
        expect(names(diagramsOf(at(m, 'M::robot::work'), m.byId))).toEqual(['M::Drive::diagram']);
        // rename and delete take the diagram along
        m = await apply(m, { type: 'rename', id: at(m, 'M::Drive').id, name: 'Go2' } as EditOp);
        expect(names(diagramsOf(at(m, 'M::Go2'), m.byId))).toEqual(['M::Go2::diagram']);
    });
    it('a model without a package takes one at the top level', async () => {
        const m = await load('part def A;\n');
        const next = await apply(m, newDiagram('stateMachine', null, m, 'x'));
        expect(next.files[0].text.startsWith('part def A;\n')).toBe(true);
        expect(at(next, 'StateMachine')['@type']).toBe('StateDefinition');
    });
});

describe('two kinds of state machine on one part', () => {
    it('a part owns SysML states and any number of charts', async () => {
        let m = await load();
        m = await apply(m, newDiagram('stateMachine', at(m, 'M::car'), m, 'x'));
        m = await apply(m, newDiagram('chart', at(m, 'M::car'), m, 'chart-1'));
        m = await apply(m, newDiagram('chart', at(m, 'M::car'), m, 'chart-2'));
        const text = m.files[0].text;
        expect(text).toContain('id = "chart-1"');
        expect(text).toContain('id = "chart-2"');
        expect(linkedChart(at(m, 'M::car::stateMachine'), m.byId)).toBeNull();
        expect(linkedChart(at(m, 'M::car::control'), m.byId)!.qualifiedName).toBe('M::car::CarControl');
        expect(linkedChart(at(m, 'M::car::control2'), m.byId)!.qualifiedName).not.toBe('M::car::CarControl');
        // the SysML diagram and both charts, each once
        expect(names(diagramsOf(at(m, 'M::car'), m.byId)).sort()).toEqual(['M::car::CarControl', 'M::car::CarControl2', 'M::car::stateMachine::diagram']);
    });
    it('a chart is assigned to an empty state def by its own', async () => {
        let m = await load();
        m = await apply(m, newDiagram('chart', at(m, 'M::Empty'), m, 'chart-3'));
        expect(linkedChart(at(m, 'M::Empty'), m.byId)!.name).toBe('Empty');
        expect(linkedChart(at(m, 'M::Linked::inner'), m.byId)!.name).toBe('Linked');
        expect(linkedChart(at(m, 'M::Modes::off'), m.byId)).toBeNull();
    });
});

describe('edits of the behaviours', () => {
    const transition = (m: Model) => m.elements.find(e => e['@type'] === 'TransitionUsage')!;
    it('initial state: set, moved, and nothing when it already is', async () => {
        let m = await load();
        m = await apply(m, initialStateOp(at(m, 'M::Modes::on'), m.files, m.byId));
        expect(m.files[0].text).toMatch(/entry;\s*then on;/);
        expect(initialStateOp(at(m, 'M::Modes::on'), m.files, m.byId)).toBeNull();
        m = await apply(m, initialStateOp(at(m, 'M::Modes::off'), m.files, m.byId));
        expect(m.files[0].text).toMatch(/entry;\s*then off;/);
        expect(m.files[0].text).not.toContain('then on;\n\t\tstate');
        expect(m.files[0].text.match(/entry;/g)).toHaveLength(1);
    });
    it('changes one clause of a transition and leaves the rest as written', async () => {
        let m = await load();
        expect(transitionClauses(transition(m), m.files)).toEqual({ accept: 'g : Go', guard: 'true', effect: 'action beep' });
        m = await apply(m, transitionOp(transition(m), m.files, 'guard', 'false'));
        expect(m.files[0].text).toContain('transition first off accept g : Go if false do action beep then on; // keep');
        m = await apply(m, transitionOp(transition(m), m.files, 'accept', ''));
        expect(m.files[0].text).toContain('transition first off if false do action beep then on; // keep');
        m = await apply(m, transitionOp(transition(m), m.files, 'effect', ''));
        m = await apply(m, transitionOp(transition(m), m.files, 'accept', 'after 5 [SI::s]'));
        expect(m.files[0].text).toContain('transition first off accept after 5 [SI::s] if false then on; // keep');
    });
    it('words inside names, texts and comments are not clauses', async () => {
        const m = await load("package M { state def S { attribute x; state 'if then'; state b; transition t first 'if then' /* do accept */ if x == \"do then\" then b { doc /* if */ } } }");
        expect(transitionClauses(transition(m), m.files)).toEqual({ accept: '', guard: 'x == "do then"', effect: '' });
        const op = transitionOp(transition(m), m.files, 'accept', 'when x == 1') as any;
        expect(op.text).toContain("first 'if then' /* do accept */ accept when x == 1 if x == \"do then\" then b { doc /* if */ }");
    });
    it('start and end of an action', async () => {
        let m = await load();
        m = await apply(m, startOp(at(m, 'M::Drive::a'), m.files, m.byId));
        m = await apply(m, endOp(at(m, 'M::Drive::b'), m.files, m.byId));
        expect(m.files[0].text).toContain('first start then a;');
        expect(m.files[0].text).toContain('first b then done;');
        expect(startOp(at(m, 'M::Drive::a'), m.files, m.byId)).toBeNull();
        expect(endOp(at(m, 'M::Drive::b'), m.files, m.byId)).toBeNull();
    });
    it('a dropped part or actor becomes a lifeline, and messages join lifelines', async () => {
        let m = await load();
        const seq = () => at(m, 'M::Start');
        m = await apply(m, lifelineOp(at(m, 'M::car'), seq(), m.files, m.byId));
        m = await apply(m, lifelineOp(at(m, 'M::Travel::driver'), seq(), m.files, m.byId));
        m = await apply(m, lifelineOp(at(m, 'M::Battery'), seq(), m.files, m.byId));
        expect(sequenceModel(seq(), m.byId).lifelines.map(l => l.name)).toEqual(['car', 'driver', 'battery']);
        expect(lifelineOp(at(m, 'M::R'), seq(), m.files, m.byId)).toBeNull();
        expect(kinds.some(k => k.kind === 'message')).toBe(true);
        m = await apply(m, { type: 'create', ownerId: seq().id, kind: 'message', name: 'go', source: 'driver', target: 'car' } as EditOp);
        expect(m.files[0].text).toContain('message go from driver to car;');
        expect(sequenceModel(seq(), m.byId).messages).toHaveLength(1);
    });
});
