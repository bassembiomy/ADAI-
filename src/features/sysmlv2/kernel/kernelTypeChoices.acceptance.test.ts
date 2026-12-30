/**
 * Planner-owned acceptance (docs/superpowers/plans/2026-12-29-sysmlv2-definition-chooser.md): what "Defined by" offers, against the real kernel.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createKernelClient } from '../client/kernelClient';
import type { KernelFile } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';
import { createDefaultSysmlV2Project } from '../project/types';
import { createModelStore } from '../ui/store';
import { typeGroups, type TypeGroup } from '../ui/typeChoices';
import { startKernel, type KernelHandle } from './kernelTestClient';

let kernel: KernelHandle;
beforeAll(async () => { kernel = await startKernel(); }, 90_000);
afterAll(() => kernel?.stop());

const MODEL = `package Plant {
	private import ISQ::*;
	private import SI::*;
	private import ShapeItems::*;
	part def Frame;
	attribute def Mode;
	port def Flange;
	package Site {
		part def Pump { attribute weight; part drive; port inlet; }
	}
}
package Bare { part def Box { attribute weight; } }
`;
const DRIVES: KernelFile = { path: '@libraries/Drives@1.2.0/Drives.sysml', text: 'package Drives {\n\tpart def Motor;\n\tpackage Small { part def Servo; }\n\tprivate part def Hidden;\n\tattribute def Class;\n}\n' };

async function open(text = MODEL, more: KernelFile[] = [DRIVES]) {
    const client = createKernelClient({
        status: async () => ({ state: 'ready', version: '1' }),
        request: async (method, route, body) => { const { status, body: answer } = await kernel.call(method, route, body); return { status, body: answer }; },
    });
    const store = createModelStore(client, { debounceMs: 0 });
    const project = { ...createDefaultSysmlV2Project(), files: [{ path: 'model.sysml', text }, ...more] };
    await store.connect();
    store.sync({ project, onProjectChange: () => {} } as unknown as SysmlV2HostProps);
    for (let i = 0; i < 400 && !store.getState().analyzed; i++) await new Promise(resolve => setTimeout(resolve, 25));
    const at = (qualifiedName: string) => store.getState().elements.find(element => element.qualifiedName === qualifiedName)!;
    return { store, at, text, more };
}
const group = (groups: TypeGroup[], title: string) => groups.find(item => item.title === title);
const names = (found?: TypeGroup) => found?.choices.map(choice => choice.name) ?? [];
const pick = (groups: TypeGroup[], name: string) => groups.flatMap(item => item.choices).find(choice => choice.name === name || choice.name.endsWith(`::${name}`))!;

describe('groups', () => {
    it('lists the model, the used and the imported libraries, each with what is inside', async () => {
        const { store, at } = await open();
        const groups = await typeGroups(store, at('Plant::Site::Pump'), 'AttributeUsage');
        expect(groups.map(item => item.source)).toEqual([...groups.map(item => item.source)].sort((a, b) => ['model', 'library', 'standard', 'basic', 'shelf', 'search'].indexOf(a) - ['model', 'library', 'standard', 'basic', 'shelf', 'search'].indexOf(b)));
        expect(names(group(groups, 'Plant'))).toEqual(['Mode']);
        expect(group(groups, 'Drives')).toMatchObject({ source: 'library', badge: '1.2.0' });
        expect(names(group(groups, 'Drives'))).toEqual(['Class']);
        const isq = group(groups, 'ISQ')!;
        expect(isq.source).toBe('standard');
        expect(isq.choices.find(choice => choice.name === 'MassValue')).toMatchObject({ section: 'ISQBase', detail: 'mass' });
        expect(isq.choices.find(choice => choice.name === 'PowerValue')).toMatchObject({ section: 'ISQMechanics' });
        expect(names(group(groups, 'Basic types')).slice(0, 5)).toEqual(['Real', 'Integer', 'Boolean', 'String', 'Natural']);
    });
    it('keeps an imported library visible that has nothing for this element, and says so', async () => {
        const { store, at } = await open();
        const groups = await typeGroups(store, at('Plant::Site::Pump'), 'AttributeUsage');
        expect(group(groups, 'ShapeItems')).toMatchObject({ choices: [], note: expect.stringMatching(/attribute/) });
        expect(group(groups, 'SI')).toMatchObject({ choices: [], note: expect.stringMatching(/units/) });
        // Nothing is listed twice.
        const ids = groups.flatMap(item => item.choices).map(choice => choice.element.id);
        expect(new Set(ids).size).toBe(ids.length);
    });
    it('offers only what fits: parts for a part, ports for a port', async () => {
        const { store, at } = await open();
        const parts = await typeGroups(store, at('Plant::Site::Pump'), 'PartUsage');
        expect(names(group(parts, 'Plant'))).toEqual(['Frame']);
        expect(names(group(parts, 'Drives'))).toEqual(['Motor', 'Small::Servo']);
        expect(parts.flatMap(names)).not.toContain('MassValue');
        expect(group(parts, 'Basic types')).toBeUndefined();
        expect((await typeGroups(store, at('Plant::Site::Pump'), 'PortUsage')).flatMap(names)).toEqual(['Flange']);
        const items = await typeGroups(store, at('Plant::Site::Pump'), 'ItemUsage');
        expect(names(group(items, 'ShapeItems'))).toContain('Line');
    });
    it('finds what is inside while typing, also in libraries that are not imported', async () => {
        const { store, at } = await open('package P { part def C { attribute a; } }\n', []);
        const groups = await typeGroups(store, at('P::C'), 'AttributeUsage', 'massval');
        expect(pick(groups, 'MassValue').insert).toBe('ISQBase::MassValue');
        expect(groups.every(item => item.choices.length > 0)).toBe(true);
    });
    it('lists the libraries of the shelf that the model does not use, newest version', async () => {
        const { store, at } = await open();
        const info = (name: string, version: string) => ({ name, version, description: '', uses: [] });
        const groups = await typeGroups(store, at('Plant::Site::Pump'), 'PartUsage', '', [info('Drives', '1.2.0'), info('Pumps', '1.9.0'), info('Pumps', '1.10.0')]);
        expect(groups.filter(item => item.source === 'shelf')).toMatchObject([{ title: 'Pumps', badge: '1.10.0', choices: [] }]);
    });
});

describe('what is written', () => {
    it('is the simple name where the library is imported, else the qualified one', async () => {
        const { store, at } = await open();
        expect(pick(await typeGroups(store, at('Plant::Site::Pump'), 'AttributeUsage'), 'MassValue').insert).toBe('MassValue');
        expect(pick(await typeGroups(store, at('Bare::Box'), 'AttributeUsage'), 'MassValue').insert).toMatch(/^ISQ(Base)?::MassValue$/);
        expect(pick(await typeGroups(store, at('Bare::Box'), 'PartUsage'), 'Frame').insert).toBe('Plant::Frame');
        expect(pick(await typeGroups(store, at('Bare::Box'), 'PartUsage'), 'Motor').insert).toBe('Drives::Motor');
    });
    it('is qualified when another element hides the name', async () => {
        const { store, at } = await open('package P { private import ISQ::*; part def MassValue; part def C { attribute a; } }\n', []);
        expect(pick(await typeGroups(store, at('P::C'), 'AttributeUsage'), 'MassValue').insert).toMatch(/^ISQ(Base)?::MassValue$/);
    });
    it('is accepted by the kernel for every choice of every group', async () => {
        for (const [owner, metaclass, keyword] of [['Plant::Site::Pump', 'AttributeUsage', 'attribute'], ['Bare::Box', 'AttributeUsage', 'attribute'], ['Plant::Site::Pump', 'PartUsage', 'part'], ['Bare::Box', 'ItemUsage', 'item']] as const) {
            const { store, at, text, more } = await open();
            const choices = (await typeGroups(store, at(owner), metaclass)).flatMap(item => item.choices);
            expect(choices.length).toBeGreaterThan(2);
            const body = choices.map((choice, i) => `${keyword} zz${i} : ${choice.insert};`).join('\n');
            const opening = `part def ${owner.split('::').pop()} {`;
            const files = [{ path: 'model.sysml', text: text.replace(opening, `${opening}\n${body}\n`) }, ...more];
            const { elements, diagnostics } = (await kernel.call('POST', '/adia/v1/analyze', { files })).body;
            expect(diagnostics.filter((item: any) => item.severity === 'error').map((item: any) => item.message)).toEqual([]);
            const wrong = choices.filter((choice, i) => elements.find((item: any) => item.name === `zz${i}`).types[0].targetId !== choice.element.id);
            expect(wrong.map(choice => choice.insert)).toEqual([]);
        }
    }, 60_000);
});
