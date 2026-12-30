/**
 * Planner-owned acceptance of a user request: "when I need to assign an element from an enum I can't, neither from the text nor the UI".
 * `|` marks the caret. Whatever is offered must be accepted by the kernel at that place.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KernelElement, KindInfo } from '../client/types';
import { completionsAt } from '../ui/editor/completion';
import { valuesFor } from '../ui/editor/enumValues';
import { field, find, kit } from './formTestKit';
import { startKernel, type KernelHandle } from './kernelTestClient';

let kernel: KernelHandle;
let kinds: KindInfo[];
const k = kit(() => kernel);
beforeAll(async () => { kernel = await startKernel(); kinds = (await kernel.call('GET', '/adia/v1/kinds')).body; }, 90_000);
afterAll(() => kernel?.stop());

const MODES = ['FlightMode::manual', 'FlightMode::hover', 'FlightMode::mission', 'FlightMode::returnHome'];
/** The text of the user; the second list is there to be told apart. */
const drone = (inside: string, after = '') => `enum def Colour { red; hover; }
enum def FlightMode { manual; hover; mission; returnHome; }  part def Drone {
	attribute mode : FlightMode := FlightMode::hover;
	attribute paint : Colour;
	attribute speed = 3;
${inside}
}
part def Fleet { part lead : Drone; }
${after}`;

async function predicted(marked: string) {
    const caret = marked.indexOf('|');
    const text = marked.replace('|', '');
    const { elements } = await k.analyze(text);
    const list = completionsAt(text, caret, { path: 'm.sysml', kinds, elements: elements as KernelElement[] });
    return { ...list, text, labels: list.items.map(item => item.label), accept: (at: number) => { const { start, end, insert } = list.items[at]; return text.slice(0, start) + insert + text.slice(end); } };
}
const errors = async (text: string) => (await k.analyze(text)).diagnostics.filter(item => item.severity === 'error').map(item => item.message);

describe('the text editor', () => {
    it.each([
        ['a value that starts so', drone('\tattribute next : FlightMode := |;')],
        ['a fixed value', drone('\tattribute next : FlightMode = |;')],
        ['before the space is typed', drone('\tattribute next : FlightMode =|;')],
        ['a default', drone('\tattribute next : FlightMode default |;')],
        ['a default written with the sign', drone('\tattribute next : FlightMode default = |;')],
        ['an enumeration usage', drone('\tenum next : FlightMode = |;')],
        ['a redefined attribute', drone('', 'part lead : Drone { attribute :>> mode = |; }')],
        ['a redefined attribute in words', drone('', 'part def Big :> Drone { attribute redefines mode = |; }')],
        ['a comparison', drone('\tattribute busy = mode == |;')],
        ['a comparison of a part of a part', drone('', 'part def Tower { part fleet : Fleet; attribute busy = fleet.lead.mode != |; }')],
        ['an assignment', drone('\taction go { action set assign mode := |; }')],
        ['an assignment inside a part', drone('', 'part def Tower { part lead : Drone; action go { action set assign lead.mode := |; } }')],
        ['a branch of a condition', drone('\tattribute next : FlightMode = if speed > 1 ? |;').replace('|', '| else FlightMode::manual')],
        ['the other branch', drone('\tattribute next : FlightMode = if speed > 1 ? FlightMode::manual else |;')],
        ['a guard', drone('\tstate flying { state a; state b; transition t first a if mode == | then b; }')],
    ])('opens with the values of the list, for %s', async (_name, marked) => {
        const list = await predicted(marked);
        expect(list.auto).toBe(true);
        expect(list.labels.slice(0, 4)).toEqual(MODES);
        expect(list.items[1].detail).toBe('Value of FlightMode');
        for (const at of [0, 1, 2, 3]) expect(await errors(list.accept(at)), list.labels[at]).toEqual([]);
    });

    it('finds a value by its own name and by the name of its list', async () => {
        expect((await predicted(drone('\tattribute next : FlightMode := hov|;'))).labels.slice(0, 2)).toEqual(['FlightMode::hover', 'Colour::hover']);
        expect((await predicted(drone('\tattribute next : FlightMode := Fli|;'))).labels.slice(0, 4)).toEqual(MODES);
        expect((await predicted(drone('\tattribute next : FlightMode := FlightMode::|;'))).labels).toEqual(['manual', 'hover', 'mission', 'returnHome']);
    });

    it('offers attributes, not states, in the condition and the effect of a transition', async () => {
        for (const rest of ['if speed > | then b', 'if mode == | then b', 'do assign speed := | then b']) {
            const { labels } = await predicted(drone(`\tstate flying { state a; state b; transition t first a ${rest}; }`));
            expect(labels, rest).toContain('speed');
            expect(labels, rest).not.toContain('b');
        }
    });

    it('is quiet where no list is expected', async () => {
        for (const inside of ['\tattribute speed2 : ScalarValues::Real = |;', '\tattribute busy = speed == |;', '\tattribute x = |;']) {
            const list = await predicted(drone(inside));
            expect(list.auto, inside).toBe(false);
            expect(list.labels.filter(label => label.includes('::')), inside).toEqual([]);
        }
    });

    it('writes the way to a list in another package, and names that need quotes', async () => {
        const list = await predicted("package Types { enum def 'Flight mode' { 'on ground'; 'state'; } }\npart def Drone { attribute mode : Types::'Flight mode' := |; }");
        expect(list.labels.slice(0, 2)).toEqual(["Types::'Flight mode'::'on ground'", "Types::'Flight mode'::'state'"]);
        expect(await errors(list.accept(0))).toEqual([]);
        expect(await errors(list.accept(1))).toEqual([]);
    });

    it('leaves no value of a long list out', async () => {
        const names = Array.from({ length: 70 }, (_, i) => `v${i}`);
        expect((await predicted(`enum def Long { ${names.join('; ')}; }\npart def P { attribute a : Long = |; }`)).labels.slice(0, 70)).toEqual(names.map(name => `Long::${name}`));
    });
});

describe('the choices of the kernel', () => {
    it('begin with the values of the list, written so that they are understood anywhere', async () => {
        const model = await k.analyze(drone('', 'part lead : Drone { attribute :>> mode; }'));
        for (const owner of ['Drone', 'lead']) {
            const mode = model.elements.find(item => item.name === 'mode' && model.elements.find(other => other.id === item.ownerId)?.name === owner);
            const [first, ...rest] = await k.choices(model, mode.id, 'value');
            expect([first.id, first.title]).toEqual(['values', 'Values of FlightMode']);
            expect(first.items.map(item => item.insert)).toEqual(MODES);
            // The other lists are still there, for a condition inside the value.
            expect(rest.find(group => group.id === 'values')!.items.map(item => item.insert)).toEqual(['true', 'false', 'Colour::red', 'Colour::hover']);
            for (const { insert } of first.items) {
                const next = await k.must(model, { type: 'set', id: mode.id, field: 'value', value: insert });
                expect(next.diagnostics.filter(item => item.severity === 'error')).toEqual([]);
                expect(field(await k.form(next, next.elementId ?? mode.id), 'value').value).toBe(insert);
            }
        }
    });

    it('are as before for what is no list', async () => {
        const model = await k.analyze(drone(''));
        const groups = await k.choices(model, find(model.elements, 'Drone', 'speed').id, 'value');
        expect(groups.filter(group => group.id === 'values')).toHaveLength(1);
        expect(groups[0].id).toBe('features');
    });
});

it('names the values for something that is still to be made', async () => {
    const { elements } = await k.analyze(`package P { ${drone('')} }`);
    const owner = elements.find(item => item.qualifiedName === 'P::Drone');
    expect(valuesFor('FlightMode', owner, elements).map(item => item.insert)).toEqual(MODES);
    expect(valuesFor('P::FlightMode', null, elements).map(item => item.insert)).toEqual(MODES.map(name => `P::${name}`));
    expect(valuesFor('mode', owner, elements).map(item => item.insert)).toEqual(MODES);
    for (const name of ['', 'speed', 'Drone', 'nothing', 'nothing::here']) expect(valuesFor(name, owner, elements), name).toEqual([]);
});
