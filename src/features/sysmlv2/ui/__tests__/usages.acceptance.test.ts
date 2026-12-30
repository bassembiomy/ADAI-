/** Usages drawn and joined as SysML v2 has them, against the real kernel: composite, ref, defined by, and every relationship offered. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from '../../kernel/kernelTestClient';
import type { EditOp, KernelElement, KindInfo } from '../../client/types';
import { generalProjection, relatedTo, withOwnedUsages, type DiagramEdge } from '../diagrams/projection';
import { relationOptions, removalOf, usageName } from '../diagrams/relations';
import { isPackage } from '../model';

const DRONE = `package M {
	part def Drone {
		part propeller[4] : Propeller;
		part parachute[0..1] : Parachute;
		ref part operator : Person;
	}
	part def Propeller;
	part def Parachute;
	part def Person;
	item def 'Package';
	port def Power;
	action def Fly;
	action fly : Fly;
	state modes;
	requirement <'R-1'> light;
	verification def Weigh;
	use case def Deliver;
	use case charge;
	part spare : Propeller;
}
`;
let kernel: KernelHandle;
let kinds: KindInfo[];
beforeAll(async () => {
    kernel = await startKernel();
    kinds = (await kernel.call('GET', '/adia/v1/kinds')).body;
}, 90_000);
afterAll(async () => { await kernel?.stop(); });

async function model(text: string) {
    const files = [{ path: 'm.sysml', text }];
    const { elements, diagnostics } = (await kernel.call('POST', '/adia/v1/analyze', { files })).body as { elements: KernelElement[]; diagnostics: any[] };
    const byId = new Map(elements.map(element => [element.id, element]));
    const at = (name: string) => elements.find(element => element.qualifiedName === `M::${name}`)!;
    const top = elements.filter(element => !isPackage(element) && isPackage(byId.get(element.ownerId ?? '') ?? element));
    const draw = () => generalProjection(withOwnedUsages(top, byId), elements, byId);
    const options = (from: string, to: string) => relationOptions(at(from), at(to), kinds, byId, null, files);
    const edit = async (op: EditOp) => {
        const reply = await kernel.call('POST', '/adia/v1/edit', { files, op });
        expect(reply.body.error, JSON.stringify(reply.body.error)).toBeUndefined();
        return reply.body.files[0].text as string;
    };
    return { elements, byId, at, draw, options, edit, errors: diagnostics.filter(item => item.severity === 'error') };
}
const find = (edges: DiagramEdge[], kind: string, source: KernelElement, target: KernelElement) => edges.filter(edge => edge.kind === kind && edge.source === source.id && edge.target === target.id).length;

describe('the drawing of owned usages', () => {
    it('joins each usage to its owner by a diamond and to its definition by "defined by"', async () => {
        const { at, draw, errors } = await model(DRONE);
        expect(errors).toEqual([]);
        const view = draw();
        const node = (name: string) => view.nodes.find(item => item.id === at(name).id)!;
        expect(node('Drone::propeller')).toMatchObject({ shape: 'usage', keyword: '«part»', title: 'propeller', suffix: ': Propeller [4]' });
        expect(node('Drone::operator').keyword).toBe('«ref part»');
        expect(node('Drone').compartments).toEqual([]);
        expect(find(view.edges, 'composite', at('Drone'), at('Drone::propeller'))).toBe(1);
        expect(find(view.edges, 'composite', at('Drone'), at('Drone::parachute'))).toBe(1);
        expect(find(view.edges, 'noncomposite', at('Drone'), at('Drone::operator'))).toBe(1);
        expect(find(view.edges, 'typing', at('Drone::operator'), at('Person'))).toBe(1);
        // Drawn as symbols, the usages need no second line from the owner to the definition.
        expect(find(view.edges, 'composite', at('Drone'), at('Propeller'))).toBe(0);
        expect(new Set(view.edges.map(edge => edge.id)).size).toBe(view.edges.length);
    });
    it('knows what a view needs for one element', async () => {
        const { at, byId } = await model(DRONE);
        expect(relatedTo(at('Drone'), byId).map(item => item.name).sort()).toEqual(['Drone', 'Parachute', 'Person', 'Propeller', 'operator', 'parachute', 'propeller']);
        expect(relatedTo(at('Drone::operator'), byId).map(item => item.name)).toEqual(['Drone', 'operator', 'Person']);
    });
});

describe('the relationships offered', () => {
    it('lets a definition own a part, a ref part or an item of another definition', async () => {
        const { at, byId, options, edit } = await model(DRONE);
        const own = (from: string, to: string) => options(from, to).filter(option => option.ask).map(option => option.id);
        expect(own('Drone', 'Person')).toEqual(['own-part', 'own-ref-part']);
        expect(own('Drone', "Package")).toEqual(['own-item', 'own-ref-item']);
        expect(own('Drone', 'Power')).toEqual(['own-port']);
        expect(own('light', 'Drone')).toEqual(['own-subject', 'own-actor', 'own-stakeholder']);
        expect(usageName(at('Propeller'), at('Drone'), byId)).toBe('propeller2');
        const ref = options('Drone', 'Person').find(option => option.id === 'own-ref-part')!;
        expect(await edit(ref.op)).toMatch(/ref part person : (M::)?Person;/);
        expect(await edit(options('Drone', "Package").find(option => option.id === 'own-item')!.op)).toMatch(/item 'package' : Package;/);
    });
    it('writes every other relationship as valid SysML v2', async () => {
        const { options, edit } = await model(DRONE);
        const cases: [string, string, string, RegExp][] = [
            ['Drone', 'spare', 'own', /part def Drone \{[^}]*part spare/],
            ['Drone::propeller', 'Drone::parachute', 'connection', /connect propeller to parachute/],
            ['Drone', 'fly', 'perform', /perform M::fly;/],
            ['Drone', 'modes', 'exhibit', /exhibit M::modes;/],
            ['Weigh', 'light', 'verify', /objective \{\s*verify M::light;\s*\}/],
            ['Deliver', 'charge', 'include', /include M::charge;/],
            ['spare', 'light', 'satisfy', /satisfy (M::)?light by (M::)?spare;/],
            ['Parachute', 'Propeller', 'subclassification', /part def Parachute :> (M::)?Propeller;/],
            ['fly', 'Drone::propeller', 'allocation', /allocate (M::)?fly to (M::)?Drone(::|\.)propeller;/],
        ];
        for (const [from, to, id, text] of cases) {
            const option = options(from, to).find(item => item.id === id);
            expect(option, `${from} → ${to}: ${id}`).toBeTruthy();
            const written = await edit(option!.op);
            expect(written).toMatch(text);
            expect((await model(written)).errors, written).toEqual([]);
        }
    });
    it('keeps the definitions and generals an element already has', async () => {
        const { options, edit } = await model('package M {\n\tpart def A;\n\tpart def B;\n\tpart def C :> A;\n\tpart x : A;\n}\n');
        expect(await edit(options('x', 'B').find(option => option.id === 'typing')!.op)).toMatch(/part x : (M::)?A, (M::)?B;/);
        expect(await edit(options('C', 'B').find(option => option.id === 'subclassification')!.op)).toMatch(/part def C :> (M::)?A, (M::)?B;/);
        expect(options('x', 'A').some(option => option.id === 'typing')).toBe(false);
    });
    it('draws perform, exhibit, include, verify and satisfy as lines between what they join', async () => {
        const { at, draw, errors } = await model(DRONE.replace('ref part operator : Person;', 'ref part operator : Person; perform fly; exhibit modes;')
            .replace('verification def Weigh;', 'verification def Weigh { objective { verify light; } }').replace('use case def Deliver;', 'use case def Deliver { include charge; }')
            .replace('part spare : Propeller;', 'part spare : Propeller; satisfy light by spare;'));
        expect(errors).toEqual([]);
        const { edges, nodes } = draw();
        expect(find(edges, 'perform', at('Drone'), at('fly'))).toBe(1);
        expect(find(edges, 'exhibit', at('Drone'), at('modes'))).toBe(1);
        expect(find(edges, 'include', at('Deliver'), at('charge'))).toBe(1);
        expect(find(edges, 'verify', at('Weigh'), at('light'))).toBe(1);
        expect(find(edges, 'satisfy', at('spare'), at('light'))).toBe(1);
        expect(nodes.filter(node => node.title === 'fly')).toHaveLength(1);
    });
    it('takes a drawn relationship away from the model', async () => {
        const { byId, draw, edit, at } = await model(DRONE);
        const typing = draw().edges.find(edge => edge.kind === 'typing' && edge.elementId === at('Drone::operator').id)!;
        expect(await edit(removalOf(typing, byId)!.op)).toMatch(/ref part operator;/);
        const membership = draw().edges.find(edge => edge.kind === 'composite' && edge.target === at('Drone::parachute').id)!;
        expect(removalOf(membership, byId)!.op).toEqual({ type: 'delete', id: at('Drone::parachute').id });
    });
});

describe('ref in the kernel', () => {
    it('offers ref part and ref item as kinds of their own', () => {
        expect(kinds.filter(kind => /^ref-/.test(kind.kind)).map(kind => [kind.keyword, kind.metaclass, kind.label])).toEqual([
            ['ref part', 'PartUsage', 'Ref Part Usage'], ['ref item', 'ItemUsage', 'Ref Item Usage']]);
    });
    it('writes and removes ref where the grammar wants it, and nothing else', async () => {
        const text = 'package M {\n\tpart def Drone {\n\t\tprivate abstract part a : Drone;\n\t\tin ref item refill;\n\t\tpart refit;\n\t\tattribute mass;\n\t}\n}\n';
        const { at, edit, errors } = await model(text);
        expect(errors).toEqual([]);
        const set = (name: string, value: boolean) => edit({ type: 'set', id: at(`Drone::${name}`).id, field: 'reference', value });
        const made = await set('a', true);
        expect(made).toBe(text.replace('abstract part', 'abstract ref part'));
        expect((await model(made)).errors).toEqual([]);
        expect(await set('refill', false)).toBe(text.replace('ref item', 'item'));
        expect(await set('refit', true)).toBe(text.replace('part refit', 'ref part refit'));
        expect(await set('refit', false)).toBe(text);
        const refused = await kernel.call('POST', '/adia/v1/edit', { files: [{ path: 'm.sysml', text }], op: { type: 'set', id: at('Drone').id, field: 'reference', value: true } });
        expect(refused.body.error.code).toBeTruthy();
    });
});
