/** Planner-owned acceptance (docs/superpowers/plans/2026-12-31-sysmlv2-requirement-loop.md, K and T). `|` marks the caret. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KernelElement, KindInfo, Quantity } from '../client/types';
import { completionsAt, type Completion } from '../ui/editor/completion';
import { field, kit } from './formTestKit';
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

const diagnostics = async (text: string) => (await k.analyze(text)).diagnostics as any[];
const errors = async (text: string) => (await diagnostics(text)).filter(item => item.severity === 'error').map(item => item.message);
const repaired = (text: string, repair: any) => repair.edits.reduceRight((now: string, edit: any) => now.slice(0, edit.start) + edit.text + now.slice(edit.end), text);
const flat = (text: string) => text.replace(/\s+/g, ' ');
const named = (elements: any[], name: string) => elements.find(item => item.qualifiedName === name);

/* The model of the user, shortened. */
const TYPED = `package Model {
	package Requirements {
		requirement def <r1> power_check {
			subject heater : Structure::Heater;
			require constraint heater.power { true }
		}
		requirement <r10> power : power_check;
	}
	}
	package Structure {
		part def Heater {
			attribute def Power;
			attribute power : Power = 1800 [SI::W];
			part def Coil;
		}
		part heater : Heater;
	}
}
`;
const model = ({ def = '', use = ';', ver = '', head = '' } = {}) => `package M { ${head}
	package S { part def Heater { attribute power : ISQ::PowerValue = 1800 [SI::W]; } part def Lamp; part heater : Heater; part lamp : Lamp; }
	package R {
		requirement def <r1> PowerCheck { subject heater : S::Heater; attribute required : ISQ::PowerValue; require constraint { heater.power <= required } ${def} }
		requirement <r10> power : PowerCheck ${use}
	}
	package V { ${ver} }
}`;
const DEF = 'verification def T { subject heater : S::Heater; objective { verify R::power; } }';

describe('mistakes of the loop are explained and repaired', () => {
    it('a condition written as the name of the constraint', async () => {
        const text = 'package P { part def H { attribute on : ScalarValues::Boolean; } requirement def R { subject h : H; require constraint h.on { true } } }';
        const found = (await diagnostics(text)).filter(item => item.severity === 'error');
        expect(found.map(item => item.code)).toEqual(['SYNTAX']);
        expect(found[0].message).toMatch(/between the braces/);
        const fixed = repaired(text, found[0].repairs[0]);
        expect(flat(fixed)).toContain('require constraint { h.on }');
        expect(await errors(fixed)).toEqual([]);
    });
    it("the '}' that closed the model too early is named and can be removed", async () => {
        const text = TYPED.replace('constraint heater.power { true }', 'constraint { heater.power <= 2000 [SI::W] }');
        const syntax = (await diagnostics(text)).filter(item => item.code === 'SYNTAX');
        expect(syntax).toHaveLength(1);
        expect(syntax[0].message).toMatch(/'Model' was already closed on line 9/);
        expect(await errors(repaired(text, syntax[0].repairs[0]))).toEqual([]);
        expect(syntax[0].repairs.map((item: any) => item.label)).toEqual([expect.stringMatching(/line 9/), expect.stringMatching(/^Remove this/)]);
    });
    it('the repair stays when a name outside the package shows its own error afterwards', async () => {
        const text = `${TYPED.replace('constraint heater.power { true }', 'constraint { heater.power <= 2000 [SI::W] }')}satisfy Model::Requirements::power by Structure::heater;\n`;
        const syntax = (await diagnostics(text)).find(item => item.code === 'SYNTAX');
        expect(syntax.repairs.length).toBeGreaterThan(0);
    });
    it('the model as the user typed it is repaired step by step', async () => {
        let text = `${TYPED}satisfy Model::Requirements::power by Structure::heater;\n`;
        const taken: string[] = [];
        for (let i = 0; i < 6; i++) {
            const next = (await diagnostics(text)).find(item => item.severity === 'error' && item.repairs?.length);
            if (!next) break;
            taken.push(next.repairs[0].label);
            text = repaired(text, next.repairs[0]);
        }
        expect(taken).toEqual(expect.arrayContaining([expect.stringMatching(/into the braces/), expect.stringMatching(/line 9/)]));
        // A name written from inside the package is found in it from outside.
        expect(text).toContain('by Model::Structure::heater;');
        expect(await errors(text)).toEqual([]);
        expect(text).toContain('require constraint { heater.power }');
        expect((await diagnostics(text)).filter(item => item.code === 'CONDITION_NOT_BOOLEAN')).toHaveLength(1);
    });
    it('the condition goes into the braces also when its names are not found', async () => {
        const text = 'package P { part def H; requirement def R { subject h : H; require constraint h.on { true } } }';
        const found = (await diagnostics(text)).find(item => item.code === 'SYNTAX');
        expect(found.repairs.map((item: any) => item.label)).toEqual([expect.stringMatching(/into the braces/)]);
    });
    it('a well indented model with a brace too many keeps the plain message', async () => {
        const found = (await diagnostics('package P {\n\tpart def A;\n}\n}\n')).filter(item => item.code === 'SYNTAX');
        expect(found).toHaveLength(1);
        expect(found[0].message).not.toMatch(/line/);
    });
    it('a condition that is no truth value', async () => {
        const codes = async (condition: string) => (await diagnostics(`package P { part def H { attribute p : ISQ::PowerValue; attribute on : ScalarValues::Boolean; attribute x; }
            requirement def R { subject h : H; require constraint { ${condition} } } }`)).filter(item => item.code === 'CONDITION_NOT_BOOLEAN').map(item => item.severity);
        expect(await codes('h.p')).toEqual(['warning']);
        for (const fine of ['h.on', 'h.x', 'h.p <= 5 [SI::W]', 'true', 'not h.on']) expect(await codes(fine), fine).toEqual([]);
    });
});

describe('the form of the loop', () => {
    const form = async (text: string, name: string) => {
        const analyzed = await k.analyze(text);
        return { analyzed, id: named(analyzed.elements, name).id as string, form: await k.form(analyzed, named(analyzed.elements, name).id) };
    };
    const entries = (from: any) => field(from, 'inherited').value as any[];
    it('a requirement shows its attributes, and what it gets from its definition', async () => {
        const def = await form(model(), 'M::R::PowerCheck');
        expect((field(def.form, 'attributes').value as any[]).map(item => item.label)).toEqual([expect.stringMatching(/^required/)]);
        expect(field(def.form, 'attributes').add).toEqual(['attribute']);
        const use = await form(model(), 'M::R::power');
        const list = entries(use.form);
        expect(list.map(item => [item.label, item.editable])).toEqual([[expect.stringMatching(/^heater : /), true], [expect.stringMatching(/^required : .*PowerValue$/), true], ['require: heater.power <= required', false]]);
        expect(list.every(item => item.from === 'PowerCheck')).toBe(true);
        expect(list[1].value).toBe('');
    });
    it('a value is given, changed and taken away', async () => {
        const start = await form(model(), 'M::R::power');
        const entry = entries(start.form)[1];
        expect((await k.choices(start.analyzed, start.id, entry.field)).find(group => group.id === 'units')!.items[0].insert).toContain('W');
        const set = async (from: any, value: string) => {
            const id = named(from.elements, 'M::R::power').id;
            const current = (entries(await k.form(from, id)))[1];
            return k.must(from, { type: 'set', id, field: current.field, value });
        };
        const given = await set(start.analyzed, '2000 [SI::W]');
        expect(flat(given.files[0].text)).toContain('requirement <r10> power : PowerCheck { attribute :>> required = 2000 [SI::W]; }');
        const changed = await set(given, '2500 [SI::W]');
        expect(changed.files[0].text.match(/:>> required/g)).toHaveLength(1);
        expect(entries(await k.form(changed, named(changed.elements, 'M::R::power').id))[1].value).toBe('2500 [SI::W]');
        const gone = await set(changed, '');
        expect(gone.files[0].text).not.toContain(':>> required');
        expect(await errors(gone.files[0].text)).toEqual([]);
    });
    it('the subject of a verification case is given', async () => {
        const start = await form(model({ ver: `${DEF} verification t : T;` }), 'M::V::t');
        const entry = entries(start.form).find(item => item.label.startsWith('heater'));
        const offered = (await k.choices(start.analyzed, start.id, entry.field)).flatMap(group => group.items.map(item => item.insert));
        expect(offered).toContain('S::heater');
        const given = await k.must(start.analyzed, { type: 'set', id: start.id, field: entry.field, value: 'S::heater' });
        expect(flat(given.files[0].text)).toMatch(/verification t : T \{ subject heater = S::heater; \}/);
        expect(await errors(given.files[0].text)).toEqual([]);
    });
    it('leads to what satisfies and verifies it', async () => {
        const text = model({ ver: `${DEF} verification t : T; satisfy R::power by S::heater;` });
        const { form: use, analyzed } = await form(text, 'M::R::power');
        const links = (name: string, from = use) => (field(from, name).value as any[]).map(item => item.targetId);
        expect(links('satisfiedBy')).toEqual([named(analyzed.elements, 'M::S::heater').id]);
        expect(links('verifiedBy')).toEqual([named(analyzed.elements, 'M::V::T').id]);
        expect(links('usages', (await form(text, 'M::R::PowerCheck')).form)).toEqual([named(analyzed.elements, 'M::R::power').id]);
        expect(links('usages', (await form(text, 'M::V::T')).form)).toEqual([named(analyzed.elements, 'M::V::t').id]);
    });
    it('a requirement is made with its subject and its condition in one step', async () => {
        const analyzed = await k.analyze(model());
        const make = (kind: string, more: object) => k.must(analyzed, { type: 'create', ownerId: named(analyzed.elements, 'M::R').id, kind, name: 'New', subject: 'S::Heater', ...more });
        const made = flat((await make('requirement-def', { expression: 'heater.power <= 5 [SI::W]' })).files[0].text);
        expect(made).toMatch(/requirement def New \{ subject heater : S::Heater; require constraint \{ heater\.power <= 5 \[SI::W\] \} \}/);
        for (const kind of ['requirement', 'verification-def', 'verification']) {
            const text = (await make(kind, {})).files[0].text;
            expect(flat(text), kind).toMatch(/New \{ subject heater : S::Heater; \}/);
            expect(await errors(text), kind).toEqual([]);
        }
    });
});

describe('the text predicts the loop', () => {
    async function at(marked: string) {
        const caret = marked.indexOf('|');
        const text = marked.replace('|', '');
        const elements = (await k.analyze(text)).elements as KernelElement[];
        const list = completionsAt(text, caret, { path: 'm.sysml', kinds, elements, quantities });
        const accept = (item: Completion) => {
            const next = text.slice(0, item.start) + item.insert + text.slice(item.end);
            const [from, to] = item.select ?? [item.insert.length, item.insert.length];
            return { text: next, marked: `${next.slice(0, item.start + from)}|${next.slice(item.start + to)}`, selected: item.insert.slice(from, to) };
        };
        return { ...list, accept, labels: list.items.map(item => item.label), inserts: list.items.map(item => item.insert) };
    }
    it('the condition is written between the braces', async () => {
        for (const [typed, label] of [['requi', 'require constraint'], ['assu', 'assume constraint'], ['require ', 'constraint { }'], ['assume ', 'constraint { }'], ['require constraint ', '{ }']]) {
            const here = await at(model({ def: `${typed}|` }));
            const item = here.items.find(entry => entry.label === label)!;
            expect(item, `${typed} -> ${here.labels}`).toBeTruthy();
            const taken = here.accept(item);
            expect(taken.marked, typed).toMatch(/(require|assume) constraint \{ \| \}/);
            const inside = await at(taken.marked);
            expect(inside.inserts).toContain('heater.power');
            expect(await errors(taken.marked.replace('|', 'heater.power <= required')), typed).toEqual([]);
        }
        expect((await at(model({ def: 'require |' }))).auto).toBe(true);
    });
    it('a new name is followed by its type', async () => {
        for (const [marked, insert] of [
            [model({ ver: 'verification def N { subject h | }' }), ': S::Heater'], [model({ ver: 'requirement r | ;' }), ': R::PowerCheck'], [model({ ver: `${DEF} verification v | ;` }), ': T'],
        ]) {
            const here = await at(marked);
            expect(here.inserts, marked).toContain(insert);
            expect(here.auto).toBe(true);
        }
        expect((await at(model({ ver: 'verification def N { subject h : S::Heater | }' }))).inserts.filter(item => item.startsWith(':'))).toEqual([]);
    });
    it('satisfy is completed with what fits the subject first', async () => {
        expect((await at(model({ ver: 'satisfy |' }))).inserts).toContain('R::power');
        const by = await at(model({ ver: 'satisfy R::power |' }));
        expect(by.items[0].insert.trim()).toBe('by');
        const who = await at(model({ ver: 'satisfy R::power by |' }));
        expect(who.items[0]).toMatchObject({ insert: 'S::heater', expected: true });
        expect(who.inserts).toContain('S::lamp');
        expect(who.items.find(item => item.insert === 'S::lamp')!.expected).toBeFalsy();
        expect(who.inserts.filter(item => /power|required/.test(item))).toEqual([]);
    });
    it('verify and the objective ask for a requirement', async () => {
        for (const [marked, label] of [[model({ ver: 'verification def N { obj| }' }), 'objective'], [model({ ver: 'verification def N { objective { ver| } }' }), 'verify']]) {
            const here = await at(marked);
            const taken = here.accept(here.items.find(item => item.label === label)!);
            expect(taken.selected).toBe('target');
            const inside = await at(taken.marked);
            expect(inside.inserts).toContain('R::power');
            expect(await errors(taken.marked.replace('|', 'R::power'))).toEqual([]);
        }
    });
    it('what the definition leaves open is offered in the usage', async () => {
        const here = await at(model({ use: '{ | }' }));
        const item = here.items.find(entry => entry.label === ':>> required =')!;
        expect(item.insert).toBe('attribute :>> required = ');
        const taken = here.accept(item);
        expect((await at(taken.marked)).labels).toContain('0 [W]');
        expect((await at(model({ use: '{ attribute :>> required = 5 [SI::W]; | }' }))).labels).not.toContain(':>> required =');
        const test = await at(model({ ver: `${DEF} verification t : T { | }` }));
        const subject = test.items.find(entry => entry.label === 'subject heater =')!;
        expect((await at(test.accept(subject).marked)).inserts[0]).toBe('S::heater');
    });
    it('a value with a unit says what an own type does not', async () => {
        const own = `package M { private import SI::*; part def H { attribute def Power; attribute power : Power = 1800 [W]; }
            requirement def R { subject h : H; require constraint { h.power <= | } } }`;
        const labels = (await at(own)).labels;
        expect(labels).toContain('0 [W]');
        expect(labels).not.toContain('0 [kg]');
    });
});
