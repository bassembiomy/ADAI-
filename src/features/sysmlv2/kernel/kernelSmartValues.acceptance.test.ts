/**
 * Planner-owned acceptance (docs/superpowers/plans/2026-12-30-sysmlv2-smart-values.md, B and C). `|` marks the caret.
 * Whatever is offered must be accepted by the kernel at that place.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KernelElement, KindInfo, Quantity } from '../client/types';
import { completionsAt, type Completion } from '../ui/editor/completion';
import { find, kit } from './formTestKit';
import { startKernel, type KernelHandle } from './kernelTestClient';

let kernel: KernelHandle;
let kinds: KindInfo[];
let quantities: Quantity[];
const k = kit(() => kernel);
beforeAll(async () => {
    kernel = await startKernel();
    kinds = (await kernel.call('GET', '/adia/v1/kinds')).body;
    quantities = (await kernel.call('GET', '/adia/v1/quantities')).body;
}, 90_000);
afterAll(() => kernel?.stop());

const IMPORTS = 'private import ISQ::*; private import SI::*; private import ScalarValues::*;';
const model = (inside: string, imports = '') => `package P { ${imports}
	enum def Mode { eco; sport; }
	part def Wheel { attribute radius : ISQ::LengthValue = 0.3 [SI::m]; }
	part def Car {
		attribute mass : ISQ::MassValue = 900 [SI::kg];
		attribute load :> ISQ::mass;
		attribute speed : ISQ::SpeedValue;
		attribute ready : ScalarValues::Boolean;
		attribute seats : ScalarValues::Integer = 4;
		attribute label : ScalarValues::String;
		attribute mode : Mode;
		part wheel : Wheel;
	}
	${inside}
}`;
async function at(marked: string) {
    const caret = marked.indexOf('|');
    const text = marked.replace('|', '');
    const elements = (await k.analyze(text)).elements as KernelElement[];
    const source = { path: 'm.sysml', kinds, elements, quantities };
    let list = completionsAt(text, caret, source);
    if (list.libraryQuery) list = completionsAt(text, caret, source, (await kernel.call('GET', `/adia/v1/library/search?q=${encodeURIComponent(list.libraryQuery)}&limit=50`)).body.elements);
    const accept = (item: Completion) => text.slice(0, item.start) + item.insert + text.slice(item.end);
    return { ...list, text, accept, labels: list.items.map(item => item.label), item: (label: string) => list.items.find(item => item.label === label)! };
}
/** Errors, and the warning that a value has the wrong dimension. */
const wrong = async (text: string) => (await k.analyze(text)).diagnostics.filter(item => item.severity === 'error' || item.code === 'UNIT').map(item => item.message);
const unitsOf = (name: string) => quantities.find(item => item.name === name)!.units.map(unit => unit.symbol);

describe('the kernel', () => {
    it('knows the units of the quantities, common ones first', () => {
        expect(unitsOf('MassValue').slice(0, 2)).toEqual(['kg', 'g']);
        expect(unitsOf('LengthValue')).toEqual(expect.arrayContaining(['m', 'mm', 'cm', 'km']));
        expect(unitsOf('SpeedValue')[0]).toBe("'m/s'");
        expect(unitsOf('ElectricPotentialValue')[0]).toBe('V');
        expect(unitsOf('PowerValue')[0]).toBe('W');
        expect(unitsOf('MassValue')).not.toContain('m');
        for (const item of quantities) expect(item.units.length, item.name).toBeGreaterThan(0);
    });
    it('gives every unit of a quantity its dimension', async () => {
        const lines = quantities.filter(item => /^(Mass|Length|Duration|Speed|Force|Torque|Pressure|Energy|Power|ElectricPotential|ElectricCurrent|Resistance|Frequency|Volume|Area)Value$/.test(item.name))
            .flatMap(item => item.units.map((unit, i) => `attribute ${item.name}${i} : ISQ::${item.name} = 1 [SI::${unit.symbol}];`));
        expect(lines.length).toBeGreaterThan(40);
        expect(await wrong(`package P { ${lines.join('\n')} }`)).toEqual([]);
    });
    it('knows the features of a quantity', async () => {
        const load = find((await k.analyze(model(''))).elements, 'P', 'Car::load');
        expect(quantities.find(item => item.name === 'MassValue')!.features).toContain(load.specializes[0].targetId);
    });
    it('finds the best names first in the library', async () => {
        for (const [query, name] of [['mass', 'mass'], ['massv', 'MassValue'], ['Speed', 'speed'], ['length', 'length']]) {
            const { elements } = (await kernel.call('GET', `/adia/v1/library/search?q=${query}&limit=20`)).body;
            expect(elements[0].name, query).toBe(name);
        }
    });
    it('begins the units of a value with the fitting ones', async () => {
        const source = await k.analyze(model(''));
        const units = async (name: string) => (await k.choices(source, find(source.elements, 'P', `Car::${name}`).id, 'value')).find(group => group.id === 'units')!;
        for (const name of ['mass', 'load']) {
            expect((await units(name)).title).toBe('Units of MassValue');
            expect((await units(name)).items[0].insert).toBe('SI::kg');
        }
        expect((await units('speed')).items[0].insert).toBe("SI::'m/s'");
        expect((await units('seats')).title).toBe('Units');
    });
});

/** Where an attribute can stand: each has to behave the same. */
const OWNERS: [string, (attribute: string) => string][] = [
    ['a requirement definition', line => `requirement def R { subject c : Car; ${line} }`],
    ['a requirement', line => `requirement r { subject c : Car; ${line} }`],
    ['a verification case', line => `verification def V { subject c : Car; ${line} }`],
    ['a constraint definition', line => `constraint def C { in c : Car; ${line} }`],
    ['a part definition', line => `part def D { part c : Car; ${line} }`],
    ['a part', line => `part d { part c : Car; ${line} }`],
    ['an action definition', line => `action def A { in c : Car; ${line} }`],
    ['a state definition', line => `state def S { part c : Car; ${line} }`],
    ['a port definition', line => `port def Q { in item c : Car; ${line} }`],
    ['an analysis case', line => `analysis def N { subject c : Car; ${line} }`],
    ['a use case', line => `use case def U { subject c : Car; ${line} }`],
];

describe.each(OWNERS)('an attribute of %s', (_name, inside) => {
    it('gets its type from a few letters', async () => {
        const open = await at(model(inside('attribute lim : |')));
        expect(open.auto).toBe(true);
        expect(open.labels).toEqual(expect.arrayContaining(['ScalarValues::Real', 'Mode', 'ISQ::MassValue', 'ISQ::LengthValue', 'ISQ::SpeedValue']));
        const mas = await at(model(inside('attribute lim : Mas|;')));
        expect(mas.labels[0]).toBe('ISQ::MassValue');
        expect(await wrong(mas.accept(mas.items[0]))).toEqual([]);
        expect((await at(model(inside('attribute lim : Mas|;'), IMPORTS))).labels[0]).toBe('MassValue');
        expect((await at(model(inside('attribute lim : volt|;')))).labels.length).toBeGreaterThan(0);
    });
    it('gets its value with the unit that fits', async () => {
        const empty = await at(model(inside('attribute lim : ISQ::MassValue = |;')));
        expect(empty.auto).toBe(true);
        expect(empty.labels.indexOf('c.mass')).toBeGreaterThanOrEqual(0);
        expect(empty.labels.indexOf('c.mass')).toBeLessThan(empty.labels.indexOf('0 [kg]'));
        expect(empty.labels).not.toContain('c.speed');
        const kg = empty.item('0 [kg]');
        expect([kg.insert, kg.select, kg.expected]).toEqual(['0 [SI::kg]', [0, 1], true]);
        for (const label of ['0 [kg]', '0 [g]', 'c.mass']) expect(await wrong(empty.accept(empty.item(label))), label).toEqual([]);
        for (const typed of ['5|', '5 |']) {
            const number = await at(model(inside(`attribute lim : ISQ::MassValue = ${typed};`)));
            expect([number.auto, number.labels[0]], typed).toEqual([true, '5 [kg]']);
            expect(number.accept(number.items[0])).toContain('= 5 [SI::kg];');
            expect(await wrong(number.accept(number.items[0]))).toEqual([]);
        }
        const bracket = await at(model(inside('attribute lim : ISQ::MassValue = 5 [|];')));
        expect(bracket.labels[0]).toBe('kg');
        expect(bracket.labels).not.toContain('mm');
        expect(await wrong(bracket.accept(bracket.items[0]))).toEqual([]);
    });
});

describe('what a value can be', () => {
    it('is written short where SI is imported', async () => {
        const list = await at(model('part def D { attribute lim : MassValue = |; }', IMPORTS));
        expect(list.item('0 [kg]').insert).toBe('0 [kg]');
        expect(await wrong(list.accept(list.item('0 [kg]')))).toEqual([]);
    });
    it.each([
        ['typed by the quantity', 'part d : Car { attribute :>> mass = |; }'],
        ['a subset of the feature of the library', 'part def D { attribute lim :> ISQ::mass = |; }'],
        ['redefined from such a subset', 'part d : Car { attribute :>> load = |; }'],
        ['through an own definition', 'attribute def Weight :> ISQ::MassValue; part def D { attribute lim : Weight = |; }'],
        ['added to', 'part def D { part c : Car; attribute lim : ISQ::MassValue = c.mass + |; }'],
        ['compared', 'requirement def R { subject c : Car; require constraint { c.mass <= | } }'],
        ['compared with a sum', 'requirement def R { subject c : Car; require constraint { c.mass <= c.load + | } }'],
        ['assigned', 'action def A { attribute m : ISQ::MassValue; action s assign m := |; }'],
        ['a default', 'part def D { attribute lim : ISQ::MassValue default |; }'],
    ])('a mass, %s', async (_name, inside) => {
        const list = await at(model(inside));
        expect(list.auto).toBe(true);
        expect(list.labels).toContain('0 [kg]');
        expect(list.labels).not.toContain('0 [m]');
        expect(await wrong(list.accept(list.item('0 [kg]')))).toEqual([]);
    });
    it('a speed has units with signs in their name', async () => {
        const list = await at(model('part d : Car { attribute :>> speed = |; }'));
        const item = list.item('0 [m/s]');
        expect(item.insert).toBe("0 [SI::'m/s']");
        expect(await wrong(list.accept(item))).toEqual([]);
    });
    it('a truth value', async () => {
        for (const inside of ['part d : Car { attribute :>> ready = |; }', 'requirement def R { subject c : Car; require constraint { c.ready == | } }', 'part def D { attribute on : ScalarValues::Boolean = |; }']) {
            const list = await at(model(inside));
            expect([list.auto, ...list.labels.slice(0, 2)], inside).toEqual([true, 'true', 'false']);
            expect(await wrong(list.accept(list.items[0]))).toEqual([]);
        }
        expect((await at(model('part def D { part c : Car; attribute on : ScalarValues::Boolean = |; }'))).labels).toContain('c.ready');
    });
    it('a text and a number', async () => {
        const text = await at(model('part d : Car { attribute :>> label = |; }'));
        expect([text.auto, text.items[0].insert, text.items[0].select]).toEqual([true, '""', [1, 1]]);
        const number = await at(model('part def D { part c : Car; attribute n : ScalarValues::Integer = |; }'));
        expect(number.labels).toContain('c.seats');
        expect(number.labels).not.toContain('c.mass');
        expect(number.labels.some(label => label.includes('['))).toBe(false);
        // A bare number stays one.
        expect((await at(model('part def D { attribute n : ScalarValues::Integer = 5|; }'))).items).toEqual([]);
        expect((await at(model('part def D { attribute n : ScalarValues::Integer = 5 |; }'))).auto).toBe(false);
    });
    it('a function, found by a few letters', async () => {
        const list = await at(model('part def D { attribute x : ScalarValues::Real = sq|; }'));
        const item = list.item('RealFunctions::sqrt');
        expect([item.insert, item.select]).toEqual(['RealFunctions::sqrt()', [20, 20]]);
        expect(await wrong(list.accept(item).replace('sqrt()', 'sqrt(4.0)'))).toEqual([]);
    });
});

describe('a constraint', () => {
    const inside = (body: string) => model(`requirement def R { subject c : Car; attribute lim : ISQ::MassValue = 5 [SI::kg]; require constraint { ${body} } }`);
    it('begins with what can be compared, and not on the brace or a new line', async () => {
        const list = await at(inside('|'));
        expect(list.auto).toBe(true);
        expect(list.labels).toEqual(expect.arrayContaining(['c.mass', 'lim']));
        expect(list.labels.indexOf('c.mass')).toBeLessThan(6);
        expect((await at(model('requirement def R { subject c : Car; require constraint {| } }'))).auto).toBe(false);
        expect((await at(model('requirement def R { subject c : Car; require constraint {\n\t\t\t| } }'))).auto).toBe(false);
    });
    it('goes on with the signs, said in words', async () => {
        const list = await at(inside('c.mass |'));
        expect(list.auto).toBe(true);
        expect(list.items.slice(0, 6).map(item => [item.insert, item.detail])).toEqual([
            ['<= ', 'is at most'], ['>= ', 'is at least'], ['== ', 'is'], ['!= ', 'is not'], ['< ', 'is less than'], ['> ', 'is greater than']]);
        expect((await at(inside('c.mass <= lim |'))).labels.slice(0, 2)).toEqual(['and', 'or']);
        expect((await at(inside('c.mass <= 5 [SI::kg] |'))).labels.slice(0, 2)).toEqual(['and', 'or']);
        expect((await at(model('state def S { attribute n : ScalarValues::Integer; state a; state b; transition t first a if n | then b; }'))).labels[0]).toBe('<=');
    });
    it('can be put together with nothing but the first fitting choices', async () => {
        let text = inside('|');
        const take = async (label: string) => {
            const list = await at(text);
            const item = list.item(label);
            expect(item, `${label} in ${list.labels}`).toBeTruthy();
            text = `${list.text.slice(0, item.start)}${item.insert}|${list.text.slice(item.end)}`;
        };
        await take('c.mass');
        text = text.replace('|', ' |');
        await take('<=');
        await take('lim');
        text = text.replace('|', ' |');
        await take('and');
        await take('c.ready');
        text = text.replace('|', ' |');
        await take('==');
        await take('true');
        expect(text).toContain('{ c.mass <= lim and c.ready == true| }');
        expect(await wrong(text.replace('|', ''))).toEqual([]);
    });
    it('is quiet behind a word that is still being named', async () => {
        for (const line of ['attribute |', 'attribute lim |', 'part c |', 'require constraint |']) {
            const list = await at(model(`requirement def R { ${line} }`));
            expect(list.auto, line).toBe(false);
        }
    });
});
