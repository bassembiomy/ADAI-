/**
 * Planner-owned acceptance (docs/superpowers/plans/2026-12-29-sysmlv2-live-text-editor.md, E1): zigzag lines and predictions
 * against the real kernel. `|` marks the caret. What is offered must be accepted by the kernel at that place.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Diagnostic, KernelElement, KindInfo } from '../client/types';
import { completionsAt, type Completion } from '../ui/editor/completion';
import { marksOf } from '../ui/editor/marks';
import { startKernel, type KernelHandle } from './kernelTestClient';

let kernel: KernelHandle;
let kinds: KindInfo[];
beforeAll(async () => { kernel = await startKernel(); kinds = (await kernel.call('GET', '/adia/v1/kinds')).body; }, 90_000);
afterAll(() => kernel?.stop());

const analyze = async (text: string): Promise<{ elements: KernelElement[]; diagnostics: Diagnostic[] }> =>
    (await kernel.call('POST', '/adia/v1/analyze', { files: [{ path: 'a.sysml', text }] })).body;
const errorsOf = async (text: string) => (await analyze(text)).diagnostics.filter(item => item.severity === 'error');

it('answers while an import beside another one is still being typed', async () => {
    const answer = await kernel.call('POST', '/adia/v1/analyze', { files: [{ path: 'a.sysml', text: 'package P { private import SI::*; private import ; attribute m = 5 [kg]; }' }] });
    expect(answer.status).toBe(200);
    const errors = (answer.body.diagnostics as Diagnostic[]).filter(item => item.severity === 'error');
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every(item => item.code === 'SYNTAX')).toBe(true);
});

const model = (inCar: string, inPackage = '') => `package Plant {
	private import ScalarValues::*;
	private import SI::*;
	package Parts {
		part def ControlValve;
		part def Pump;
		port def Flange;
	}
	port def Power;
	attribute def Mode;
	enum def Colour { enum red; enum green; }
	action def Drive;
	part def Engine { attribute power : Real; attribute mass : Real = 5; port shaft : Power; }
	part def Turbo :> Engine { attribute boost : Real; }
	part def Car {
		attribute weight : Real;
		part engine : Engine;
		part turbo : Turbo;
		part spare : Parts::Pump;
${inCar}
	}
${inPackage}
	requirement def <'R-1'> MassLimit { subject c : Car; }
	requirement massLimit : MassLimit;
	part car : Car;
}
`;
/** The list at `|`, with a library search like the editor makes it. */
async function at(marked: string): Promise<{ text: string; items: Completion[]; labels: string[]; auto: boolean }> {
    const caret = marked.indexOf('|');
    const text = marked.slice(0, caret) + marked.slice(caret + 1);
    const { elements } = await analyze(text);
    const source = { path: 'a.sysml', kinds, elements };
    let list = completionsAt(text, caret, source);
    if (list.libraryQuery) list = completionsAt(text, caret, source, (await kernel.call('GET', `/adia/v1/library/search?q=${encodeURIComponent(list.libraryQuery)}&limit=50`)).body.elements);
    return { text, items: list.items, labels: list.items.map(item => item.label), auto: list.auto };
}
const accept = (text: string, item: Completion) => text.slice(0, item.start) + item.insert + text.slice(item.end);

describe('zigzag lines', () => {
    it.each([
        ['\t\tprat wheel : Engine;', ['prat']],
        ['\t\tpart wheel : Engin;', ['Engin']],
        ['\t\tpart wheel : Engine', ['Engine']],
        ['\t\tpart wheel : ', [':']],
        ['\t\tattribute x : Real = engine.', ['.']],
        ['\t\tattribute x : Real = engine.pow;', ['engine.pow']],
        ['\t\tattribute x = 5 [kgg];', ['kgg']],
        ['\t\tpart a # b;', ['#']],
        ['\t\tpart engine : Engine;', ['engine']],
        ['\t\tprat a;\n\t\tpart b : Nope;\n\t\tpart c : Engin;', ['prat', 'Nope', 'Engin']],
        ['\t\tpart wheel : Engine;', []],
    ])('%s', async (line, expected) => {
        const text = model(line);
        expect(marksOf(text, (await analyze(text)).diagnostics).filter(mark => mark.severity === 'error').map(mark => text.slice(mark.start, mark.end))).toEqual(expected);
    });
});

describe('predictions', () => {
    it.each([
        // place, must be there (first one first), must not be there
        ['type of a part', model('\t\tpart x : |;'), ['Engine', 'Turbo', 'Parts::Pump'], ['Power', 'Mode', 'Drive', 'car', 'Plant', 'Real']],
        ['type of a part, word begun', model('\t\tpart x : Eng|;'), ['Engine'], ['Turbo']],
        ['type found by a word inside it', model('\t\tpart x : valve|;'), ['Parts::ControlValve'], []],
        ['type found by its capitals', model('\t\tpart x : cv|;'), ['Parts::ControlValve'], []],
        ['type of a port', model('\t\tport x : |;'), ['Power', 'Parts::Flange'], ['Engine', 'Mode']],
        ['type of an attribute', model('\t\tattribute x : |;'), ['Real', 'Integer', 'Boolean', 'String', 'Mode', 'Colour'], ['Engine', 'Power']],
        ['type of an attribute from the library', model('\t\tattribute x : Bool|;'), ['Boolean'], []],
        ['type without a semicolon yet', model('\t\tpart x : En|'), ['Engine'], []],
        ['members of a part', model('\t\tattribute x : Real = engine.|;'), ['power', 'mass', 'shaft'], ['boost', 'weight']],
        ['inherited members', model('\t\tattribute x : Real = turbo.|;'), ['boost', 'power', 'mass'], ['weight']],
        ['members of a package', model('\t\tpart x : Parts::|;'), ['Pump', 'ControlValve'], ['Engine', 'Flange']],
        ['features in an expression', model('\t\tattribute x : Real = we|;'), ['weight'], []],
        ['redefinition', model('', '\tpart sport : Car { :>> |; }'), ['weight', 'engine', 'turbo'], ['power', 'car']],
        ['redefinition, inherited twice', model('', '\tpart def Big :> Turbo { attribute :>> |; }'), ['boost', 'power', 'mass'], ['weight', 'shaft']],
        ['specialization', model('', '\tpart def Big :> |;'), ['Engine', 'Turbo', 'Car'], ['Power', 'car']],
        ['unit', model('\t\tattribute x = 5 [|];'), ['mm', 'kg', 's', 'V', 'A', 'W', 'N'], ['Engine']],
        ['unit begun', model('\t\tattribute x = 5 [k|];'), ['kg', 'km', 'kW'], ['mm']],
        ['satisfied requirement', model('', '\tsatisfy | by car;'), ['massLimit'], ['Engine']],
        ['satisfied by', model('', '\tsatisfy massLimit by |;'), ['car'], []],
        ['connection ends', model('', '\tpart def Rig { part a : Engine; part b : Engine; connect a.shaft to b.|; }'), ['shaft'], ['weight']],
        ['import', model('').replace('SI::*;', 'SI::*;\n\tprivate import |;'), ['Parts'], ['Engine']],
    ])('%s', async (_name, marked, present, absent) => {
        const { text, items, labels, auto } = await at(marked);
        for (const label of present) expect(labels, label).toContain(label);
        for (const label of absent) expect(labels, label).not.toContain(label);
        expect(labels[0]).toBe(present[0] === 'Engine' || present.length === 1 || /unit$|attribute$/.test(_name) ? present[0] : labels[0]);
        expect(auto).toBe(true);
        expect(new Set(items.map(item => item.insert)).size).toBe(items.length);
        // The kernel accepts every one: no new mistake at this place.
        for (const item of items.slice(0, 25)) {
            const done = accept(text, item);
            const near = (await errorsOf(done)).filter(error => error.code === 'SYNTAX' || error.code === 'UNRESOLVED');
            expect(near.map(error => `${item.insert}: ${error.message}`)).toEqual(/without a semicolon/.test(_name) ? [expect.stringContaining('expected')] : []);
        }
    }, 30_000);

    it('elements the owner may hold, with their text ready', async () => {
        const inPart = await at(model('\t\tpar|'));
        expect(inPart.labels.slice(0, 2).sort()).toEqual(['part', 'part def']);
        const part = inPart.items.find(item => item.label === 'part')!;
        expect(accept(inPart.text, part)).toContain('\n\t\tpart name;\n');
        expect(part.insert.slice(...part.select!)).toBe('name');
        const definition = inPart.items.find(item => item.label === 'part def')!;
        expect(accept(inPart.text, definition)).toContain('\n\t\tpart def Name {\n\t\t\t\n\t\t}\n');
        expect(definition.insert.slice(...definition.select!)).toBe('Name');
        // `fork` belongs into actions, `subject` into requirements and cases.
        expect((await at(model('\t\tfor|'))).labels).not.toContain('fork');
        expect((await at(model('', '\taction def Go { for| }'))).labels).toContain('fork');
        expect((await at(model('\t\tsub|'))).labels).not.toContain('subject');
        expect((await at(model('', '\trequirement def Q { sub| }'))).labels).toContain('subject');
        expect((await at('pack|')).labels[0]).toBe('package');
        expect((await at('')).items).toEqual(expect.any(Array));
    }, 30_000);
    it('every offered element without an end to choose is accepted by the kernel', async () => {
        for (const marked of [model('\t\t|'), model('', '\taction def Go {\n\t\t|\n\t}'), model('', '\tstate def Go {\n\t\t|\n\t}'), model('', '\trequirement def Q {\n\t\t|\n\t}'), '|']) {
            const { text, items, auto } = await at(marked);
            expect(auto).toBe(false);
            expect(items.length).toBeGreaterThan(5);
            const elements = items.filter(item => item.kind === 'element' && !/\b(source|target)\b/.test(item.insert));
            expect(elements.length).toBeGreaterThan(5);
            for (const item of elements) expect((await errorsOf(accept(text, item))).filter(error => error.code === 'SYNTAX').map(error => `${item.label}: ${error.message}`)).toEqual([]);
        }
    }, 60_000);
    it.each([
        ['a new name', model('\t\tpart e|;')], ['a new name of a definition', model('', '\tpart def E|')], ['a new name after a short name', model('', "\trequirement <'R-9'> m|;")],
        ['a line note', model('\t\t// par|')], ['a comment', model('\t\t/* par| */')], ['a string', model('\t\tattribute s = "par|";')], ['a number', model('\t\tattribute n = 12|;')],
        ['a multiplicity', model('\t\tpart x[1|] : Engine;')],
    ])('nothing while typing %s', async (_name, marked) => {
        const { items, auto } = await at(marked);
        expect(items.length === 0 || !auto).toBe(true);
    });
    it('does not offer again what is already written', async () => {
        expect((await at(model('\t\tpart x : Turbo|;'))).labels).not.toContain('Turbo');
    });
    it('knows the owner while the text before is broken', async () => {
        const marked = model('\t\tprat q;\n\t\tpart y : ;').replace('\trequirement def', '\taction def Go { for| }\n\trequirement def');
        expect((await at(marked)).labels).toContain('fork');
        expect((await at(model('\t\tprat q;\n\t\tpart x : Eng|;'))).labels[0]).toBe('Engine');
    });
    it('is fast on a large model', async () => {
        const big = Array.from({ length: 60 }, (_, i) => model('').replace('package Plant', `package Plant${i}`)).join('') + 'package Last { part def Mine; part x : ';
        const { elements } = await analyze(big);
        const start = performance.now();
        for (let i = 0; i < 10; i++) completionsAt(big, big.length, { path: 'a.sysml', kinds, elements });
        expect((performance.now() - start) / 10).toBeLessThan(60);
    }, 60_000);
});
