/** Contract of the property form (docs/superpowers/plans/2026-12-30-sysmlv2-model-without-text.md). Planner-owned. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';
import { CORPUS, HOME, SETUP } from './formCorpus';
import { field, fields, find, input, isShort, kit, meaning, plain, samples, type Model } from './formTestKit';

let kernel: KernelHandle;
beforeAll(async () => { kernel = await startKernel(); }, 60_000);
afterAll(async () => { await kernel?.stop(); });
const k = kit(() => kernel);
const inT = (text: string) => `${SETUP}${HOME.replace(/\n\}\n$/, `\n\t${text}\n}\n`)}`;
const at = (model: Model, path: string) => find(model.elements, 'T', path);
const textOf = (model: { files: { text: string }[] }) => model.files[0].text;
const errors = (model: Model) => model.diagnostics.filter(item => item.severity === 'error').map(item => `${item.code} ${item.message}`);
/** Lines of the new text the old one does not have, and the reverse. */
const changed = (before: string, after: string) => {
    const [a, b] = [before.split('\n'), after.split('\n')];
    return { gone: a.filter(line => !b.includes(line)), added: b.filter(line => !a.includes(line)) };
};
const refusal = async (text: string, path: string, name: string, value: unknown) => {
    const model = await k.analyze(inT(text));
    const reply = await k.edit(model, { type: 'set', id: at(model, path).id, field: name, value });
    expect(reply.status, JSON.stringify(reply.body).slice(0, 300)).toBe(422);
    const { error } = reply.body;
    for (const part of [error.message, error.reason, error.fix]) expect(part, JSON.stringify(error)).toMatch(/\w+ \w+/);
    return `${error.code} ${error.message} ${error.reason} ${error.fix}`;
};

describe('the form of an element', () => {
    it('says what every field is, in sections, with the common ones first', async () => {
        const model = await k.analyze(inT('part def Car { part engine [1] : Engine = S::engine; }'));
        const form = await k.form(model, at(model, 'Car::engine').id);
        expect(form).toMatchObject({ metaclass: 'PartUsage', kind: 'part', readOnly: false, partOf: null });
        expect(form.label).toMatch(/part/i);
        expect(form.summary).toMatch(/\w+ \w+ \w+/);
        expect(form.sections[0]).toMatchObject({ open: true });
        expect(form.sections[0].fields[0].name).toBe('name');
        expect(form.sections.some(section => !section.open)).toBe(true);
        const all = fields(form);
        expect(new Set(all.map(item => item.name)).size).toBe(all.length);
        for (const item of all) {
            expect(item.label, item.name).toMatch(/\w/);
            expect(item.help, item.name).toMatch(/\w+ \w+ \w+/);
            expect(['text', 'multiline', 'bool', 'choice', 'multiplicity', 'references', 'expression', 'expressions', 'ends', 'trigger', 'action', 'payload', 'members']).toContain(item.kind);
            if (!item.enabled) expect(item.reason, item.name).toMatch(/\w+ \w+ \w+/);
            if (item.kind === 'choice') expect(item.choices!.map(choice => choice.value), item.name).toContain(item.value);
            if (item.kind === 'references') expect(item.refers!.metaclasses.length, item.name).toBeGreaterThan(0);
        }
        // What is needed every day is open; what is rarely needed is folded.
        const openIn = (name: string) => form.sections.find(section => section.fields.some(item => item.name === name))!.open;
        for (const name of ['name', 'doc', 'typedBy', 'multiplicity', 'value']) expect(openIn(name), name).toBe(true);
        for (const name of ['derived', 'constant', 'nonunique', 'crosses', 'keywords']) expect(openIn(name), name).toBe(false);
        expect(field(form, 'typedBy').value).toEqual([{ name: 'Engine', targetId: find(model.elements, 'S', 'Engine').id }]);
        expect(field(form, 'typedBy').refers!.metaclasses).toEqual(expect.arrayContaining(['PartDefinition']));
        expect(field(form, 'typedBy').refers!.metaclasses).not.toContain('PortDefinition');
    });

    it('says why a field cannot be used now', async () => {
        const model = await k.analyze(inT('variation part def V;\n\tpart p : Engine;'));
        expect(field(await k.form(model, at(model, 'V').id), 'abstract')).toMatchObject({ enabled: false, reason: expect.stringMatching(/variation/i) });
        expect(field(await k.form(model, at(model, 'p').id), 'crosses')).toMatchObject({ enabled: false, reason: expect.stringMatching(/end/i) });
        expect(field(await k.form(model, at(model, 'p').id), 'variant')).toMatchObject({ enabled: false, reason: expect.stringMatching(/variation/i) });
        expect(field(await k.form(model, at(model, 'p').id), 'valueKind')).toMatchObject({ enabled: false, reason: expect.stringMatching(/value/i) });
    });

    it('is read-only for a used library and refuses an unknown element', async () => {
        const files = [{ path: 'm.sysml', text: 'package T { part m : Drives::Motor; }' }, { path: '@libraries/Drives@1.0.0/Drives.sysml', text: 'package Drives { part def Motor; }' }];
        const { elements } = (await k.post('analyze', { files })).body;
        const motor = elements.find((item: any) => item.qualifiedName === 'Drives::Motor');
        const form = await k.form({ files }, motor.id);
        expect(form.readOnly).toBe(true);
        expect(form.add).toEqual([]);
        expect((await k.edit({ files }, { type: 'set', id: motor.id, field: 'abstract', value: true })).status).toBe(422);
        expect((await k.post('form', { files, id: '00000000-0000-3000-8000-000000000000' })).status).toBe(404);
        expect((await k.post('form', { files: 'x' })).status).toBe(400);
    });

    it('says what is still open instead of showing a placeholder as if it were meant', async () => {
        const model = await k.analyze(inT('action def A;'));
        const id = at(model, 'A').id;
        for (const [kind, name] of [['accept', 'trigger'], ['if', 'condition'], ['send', 'sends']]) {
            const made = await k.must(model, { type: 'create', ownerId: id, kind, fields: { name: 'step' } });
            expect(errors(made)).toEqual([]);
            expect(field(await k.form(made, made.createdId!), name).open, kind).toMatch(/\w+ \w+ \w+/);
            expect(textOf(made)).not.toMatch(/\bnull\b/);
        }
    });

    it('tells where an expression goes, so that the prediction sees the text around it', async () => {
        const model = await k.analyze(inT('part def Box { attribute m : Real; assert constraint c; }\n\taction def A { attribute x : Real; action a if x > 1 { } }'));
        for (const [path, name, typed] of [['Box::c', 'expression', 'm > 2'], ['Box::m', 'value', '3 + 4'], ['A::a', 'condition', 'x < 2']]) {
            const { id } = at(model, path);
            const { place } = field(await k.form(model, id), name);
            const text = textOf(model);
            const spliced = text.slice(0, place!.start) + place!.prefix + typed + place!.suffix + text.slice(place!.end);
            expect(spliced, path).toBe(textOf(await k.must(model, { type: 'set', id, field: name, value: typed })));
        }
    });
});

/** One element of each sort the corpus has; a second one of the same sort would ask the same again. */
const SORTS = (() => {
    const list: { title: string; text: string; path: string }[] = [];
    for (const snippet of CORPUS) for (const path of Object.keys(snippet.expect)) list.push({ title: `${snippet.title}: ${path}`, text: snippet.text, path });
    return list;
})();
const seen = new Set<string>();
/** A work package checks its own fields with FORM_FIELDS=typedBy,ends,...; the gate runs without it. */
const only = process.env.FORM_FIELDS?.split(',');
const wanted = (name: string) => !only || only.includes(name) || only.includes(name.split(':')[0]);

describe('every field of every sort of element', () => {
    it.each(SORTS)('$title', async ({ text, path }) => {
        const model = await k.analyze(inT(text));
        const element = at(model, path);
        const before = textOf(model);
        const written = before.slice(element.range.start, element.range.end);
        const form = await k.form(model, element.id);
        const problems: string[] = [];
        for (const item of fields(form).filter(entry => entry.enabled && entry.kind !== 'members' && wanted(entry.name))) {
            const sort = `${element['@type']} ${element.role} ${isShort(written)} ${item.name} ${item.enabled} ${JSON.stringify(item.value) === JSON.stringify(null) || !item.value || !item.value.length}`;
            if (seen.has(sort)) continue;
            seen.add(sort);
            const say = (what: string) => problems.push(`${item.name}: ${what}`);
            const tries = await samples(k, model, element.id, item);
            let accepted = 0;
            for (const sample of tries) {
                const reply = await k.edit(model, { type: 'set', id: element.id, field: item.name, value: sample.value });
                const asked = JSON.stringify(sample.value);
                if (reply.status === 422) {
                    const { error } = reply.body;
                    if (![error.message, error.reason, error.fix].every((part: unknown) => /\w+ \w+/.test(String(part)))) say(`${asked} refused without a reason: ${JSON.stringify(error)}`);
                    continue;
                }
                if (reply.status !== 200) { say(`${asked} -> ${reply.status} ${JSON.stringify(reply.body).slice(0, 200)}`); continue; }
                accepted++;
                const now = reply.body as Model & { elementId: string };
                const fresh = errors(now).filter(entry => !errors(model).includes(entry));
                if (fresh.length) say(`${asked} brings ${fresh}`);
                const again = field(await k.form(now, now.elementId), item.name);
                if (JSON.stringify(plain(again.value)) !== JSON.stringify(plain(sample.reads ?? sample.value))) say(`${asked} reads back as ${JSON.stringify(plain(again.value))}`);
                const back = await k.edit(now, { type: 'set', id: now.elementId, field: item.name, value: input(item.value) });
                if (back.status !== 200) { say(`${asked} cannot be taken back: ${JSON.stringify(back.body.error)}`); continue; }
                if (textOf(back.body) !== before) {
                    const same = JSON.stringify(meaning(back.body.elements, back.body.elements.find((e: any) => e.id === back.body.elementId))) === JSON.stringify(meaning(model.elements, element));
                    if (!isShort(written) || !same) say(`${asked} and back leaves ${JSON.stringify(changed(before, textOf(back.body)))}`);
                }
            }
            if (tries.length && !accepted) say('no value is accepted, but the field is shown as usable');
        }
        expect(problems).toEqual([]);
    }, 120_000);

    it.each(SORTS)('what is stated can be cleared and stated again: $title', async ({ text, path }) => {
        const model = await k.analyze(inT(text));
        const element = at(model, path);
        const problems: string[] = [];
        for (const item of fields(await k.form(model, element.id))) {
            const empty = ({ references: [], expressions: [], trigger: null, action: null, payload: null } as Record<string, unknown>)[item.kind] ?? (/^(text|multiline|expression|multiplicity)$/.test(item.kind) ? '' : undefined);
            if (!wanted(item.name) || !item.enabled || item.required || empty === undefined || JSON.stringify(item.value) === JSON.stringify(empty)) continue;
            const cleared = await k.edit(model, { type: 'set', id: element.id, field: item.name, value: empty });
            if (cleared.status === 422 && cleared.body.error.reason && cleared.body.error.fix) continue;
            if (cleared.status !== 200) { problems.push(`${item.name} -> ${cleared.status}`); continue; }
            const left = field(await k.form(cleared.body, cleared.body.elementId), item.name);
            if (JSON.stringify(left.value) !== JSON.stringify(empty)) problems.push(`${item.name} is still ${JSON.stringify(left.value)}`);
            const again = await k.must(cleared.body, { type: 'set', id: cleared.body.elementId, field: item.name, value: input(item.value) });
            const reads = field(await k.form(again, again.elementId!), item.name);
            if (JSON.stringify(plain(reads.value)) !== JSON.stringify(plain(item.value))) problems.push(`${item.name} comes back as ${JSON.stringify(plain(reads.value))}`);
        }
        expect(problems).toEqual([]);
    }, 60_000);
});

describe('what a field must not do', () => {
    it.each([
        ['a part defined by a port definition', 'part p;', 'p', 'typedBy', [{ name: 'Outlet' }], /port|part/i],
        ['a definition that specializes itself', 'part def A;\n\tpart def B :> A;', 'A', 'specializes', [{ name: 'B' }], /itself|cycl|circ/i],
        ['bounds the wrong way round', 'part p;', 'p', 'multiplicity', '3..1', /bound|lower|multiplicity/i],
        ['no multiplicity', 'part p;', 'p', 'multiplicity', 'a few', /multiplicity/i],
        ['an unfinished value', 'attribute a : Real;', 'a', 'value', '1 +', /expression|unfinished|expected/i],
        ['text that closes the statement', 'attribute a : Real;', 'a', 'value', '1; } part def X {', /expression|expected/i],
        ['a comment end in documentation', 'part def A;', 'A', 'doc', 'over */ part def X;', /\*\//],
        ['a name that is taken', 'part a;\n\tpart b;', 'b', 'name', 'a', /already/i],
        ['no name for a definition', 'part def A;', 'A', 'name', '', /name/i],
        ['one end of a connection', 'part def C { part a; part b; connection c connect a to b; }', 'C::c', 'ends', [{ feature: { name: 'a' } }], /two|end/i],
        ['a third end of a binding', 'part def C { attribute a; attribute b; binding c bind a = b; }', 'C::c', 'ends', [{ feature: { name: 'a' } }, { feature: { name: 'b' } }, { feature: { name: 'a' } }], /two/i],
        ['a field the element does not have', 'part def A;', 'A', 'multiplicity', '2', /multiplicity|definition/i],
        ['a value of another shape', 'part def A;', 'A', 'abstract', 'maybe', /yes|no|true|false/i],
        ['a choice that is not offered', 'part p;', 'p', 'direction', 'sideways', /in|out/i],
        ['a field that is off', 'variation part def V;', 'V', 'abstract', true, /variation/i],
        ['an if without a condition', 'action def A { action a if true { } }', 'A::a', 'condition', '', /condition/i],
        ['an otherwise branch taken away with its steps', 'action def A { action a if true { } else { action b; } }', 'A::a', 'else', '', /step|empty|inside/i],
        ['an effect replaced with its content', 'state def M { state a; state b; transition t first a do action x { action y; } then b; }', 'M::t', 'effect', { do: 'send', sends: 'S::On()' }, /inside|content|step/i],
        ['a time trigger without a time', 'state def M { state a; state b; transition t first a then b; }', 'M::t', 'trigger', { on: 'after' }, /time|duration|how long/i],
        ['an accepted thing without a type', 'action def A { action a accept S::On; }', 'A::a', 'trigger', null, /accept|receiv/i],
    ] as [string, string, string, string, unknown, RegExp][])('%s is refused with a reason and a way out', async (_title, text, path, name, value, why) => {
        expect(await refusal(text, path, name, value)).toMatch(why);
    });

    it('a name that is not known yet is taken and reported, as in the text', async () => {
        const model = await k.analyze(inT('part p;'));
        const now = await k.must(model, { type: 'set', id: at(model, 'p').id, field: 'typedBy', value: [{ name: 'Later' }] });
        expect(textOf(now)).toContain('part p : Later;');
        expect(errors(now).join()).toMatch(/UNRESOLVED/);
    });
});

describe('the text around an edit stays', () => {
    const TEXT = 'part def   Car  // the car\n\t{\n\t\t/* engine of the car */ part engine :Engine ; // bought\n\n\t\tattribute  mass:Real= 5.0 ;   // [kg]\n\t\tstate m {\n\t\t\tstate a; state b;\n\t\t\ttransition t first a /* source */\n\t\t\t\taccept S::On // go\n\t\t\t\tthen b;\n\t\t}\n\t}';
    const EDITS: [string, string, unknown, RegExp][] = [
        ['Car', 'abstract', true, /abstract part def {3}Car {2}\/\/ the car/], ['Car::engine', 'multiplicity', '2', /\/\* engine of the car \*\/ part engine ?\[2\]/],
        ['Car::engine', 'typedBy', [{ name: 'Base' }], /part engine :Base ; \/\/ bought/], ['Car::mass', 'value', '6.0', /attribute {2}mass:Real= 6\.0 ; {3}\/\/ \[kg\]/],
        ['Car::mass', 'valueKind', ':=', /mass:Real:= 5\.0 ; {3}\/\/ \[kg\]/], ['Car::m::t', 'guard', '1 < 2', /if 1 < 2/], ['Car::m::t', 'trigger', { on: 'after', expression: '5' }, /accept after 5 *\/\/ go/],
        ['Car::m::t', 'effect', { do: 'perform', action: { name: 'S::move' } }, /do S::move/], ['Car::m::t', 'ends', [{ feature: { name: 'b' } }, { feature: { name: 'b' } }], /first b \/\* source \*\//],
        ['Car', 'doc', 'Drives.', /doc \/\* Drives\. \*\//], ['Car::mass', 'constant', true, /constant attribute {2}mass/],
    ];
    it.each(EDITS)('%s.%s', async (path, name, value, expected) => {
        for (const nl of ['\n', '\r\n']) {
            const model = await k.analyze(inT(TEXT).replaceAll('\n', nl));
            const now = await k.must(model, { type: 'set', id: at(model, path).id, field: name, value });
            const text = textOf(now);
            expect(text).toMatch(expected);
            for (const comment of ['// the car', '/* engine of the car */', '// bought', '// [kg]', '/* source */', '// go']) expect(text).toContain(comment);
            if (nl === '\r\n') expect(text.replaceAll('\r\n', '')).not.toContain('\n');
            const { gone } = changed(textOf(model).split(nl).join('\n'), text.split(nl).join('\n'));
            expect(gone.length).toBeLessThanOrEqual(1);
        }
    });
});

describe('what may be chosen', () => {
    it('ends are found along the parts, with what is inside them', async () => {
        const model = await k.analyze(inT('part def Car { part engine : Engine; part tank : Tank; connection c connect engine to tank; }'));
        const { id } = at(model, 'Car::c');
        const labels = async (path: string[]) => (await k.choices(model, id, 'ends', path)).flatMap(group => group.items);
        const top = await labels([]);
        expect(top.map(item => item.insert)).toEqual(expect.arrayContaining(['engine', 'tank']));
        expect(top.find(item => item.insert === 'engine')).toMatchObject({ more: true, label: 'engine', targetId: at(model, 'Car::engine').id });
        const inside = await labels(['engine']);
        expect(inside.map(item => item.insert)).toEqual(expect.arrayContaining(['engine.shaft', 'engine.inlet']));
        expect((await labels(['engine', 'shaft'])).map(item => item.insert)).toContain('engine.shaft.hub');
        const now = await k.must(model, { type: 'set', id, field: 'ends', value: [{ feature: { name: 'engine.shaft.hub' } }, { feature: { name: 'tank' } }] });
        expect(errors(now)).toEqual([]);
        expect(textOf(now)).toContain('connect engine.shaft.hub to tank;');
    });

    it('every choice offered for a reference is accepted there', async () => {
        const model = await k.analyze(inT('part def Car :> Base { part engine : Engine; port p : Outlet; satisfy S::limit by engine; part :>> wheel; }\n\taction def A { action a; action b; succession s first a then b; perform S::move; }\n\tstate def M { state x; state y; transition t first x then y; }'));
        const problems: string[] = [];
        for (const [path, name] of [['Car', 'specializes'], ['Car::engine', 'typedBy'], ['Car::p', 'typedBy'], ['Car::wheel', 'redefines'], ['Car::engine', 'specializes'], ['Car#SatisfyRequirementUsage', 'references'], ['Car#SatisfyRequirementUsage', 'by'], ['A#PerformActionUsage', 'references'], ['M', 'initialState']]) {
            const { id } = at(model, path);
            const items = (await k.choices(model, id, name)).flatMap(group => group.items);
            if (!items.length) problems.push(`${path}.${name}: nothing is offered`);
            // 'specializes' is a list the panel adds to: 'Car' redefines a feature it has from 'Base', so 'Base' stays.
            const kept = name === 'specializes' ? field(await k.form(model, id), name).value as { name: string }[] : [];
            for (const item of items) {
                const reply = await k.edit(model, { type: 'set', id, field: name, value: [...kept, { name: item.insert }] });
                if (reply.status !== 200 || errors(reply.body).length) problems.push(`${path}.${name} = ${item.insert}: ${JSON.stringify(reply.body.error ?? errors(reply.body))}`);
            }
        }
        expect(problems).toEqual([]);
        const swapped = await k.edit(model, { type: 'set', id: at(model, 'Car').id, field: 'specializes', value: [{ name: 'Shaft' }] });
        expect(swapped.body.error).toMatchObject({ code: 'INVALID_MODEL', field: 'specializes' });
        const steps = (await k.choices(model, at(model, 'A::s').id, 'ends')).flatMap(group => group.items.map(item => item.insert));
        expect(steps).toEqual(expect.arrayContaining(['start', 'done', 'a', 'b']));
        const states = (await k.choices(model, at(model, 'M::t').id, 'ends')).flatMap(group => group.items.map(item => item.insert));
        expect(states).toEqual(expect.arrayContaining(['x', 'y']));
    });

    it('an expression can be put together from features, values, functions, units and signs', async () => {
        const model = await k.analyze(inT('part def Box { attribute m : Real; attribute level : Level; part inner : Engine; assert constraint c { m > 1 } }'));
        const { id } = at(model, 'Box::c');
        const groups = await k.choices(model, id, 'expression');
        const group = (name: string) => groups.find(item => item.id === name)!.items;
        expect(group('features').map(item => item.insert)).toEqual(expect.arrayContaining(['m', 'level', 'inner']));
        expect(group('values').map(item => item.label)).toEqual(expect.arrayContaining(['true', 'false']));
        expect(group('values').find(item => item.label === 'high')!.insert).toMatch(/Level::high$/);
        expect(group('operators').map(item => item.insert)).toEqual(expect.arrayContaining(['+', '-', '*', '/', '==', '!=', '<', '>', '<=', '>=', 'and', 'or', 'not', 'implies']));
        for (const item of group('operators')) expect(item.label, item.insert).toMatch(/^[a-z ]+$/i);
        expect(group('units').map(item => item.label)).toEqual(expect.arrayContaining(['kg', 'm', 's', 'V']));
        const tries = [...group('functions').map(item => `${item.insert}(m) == m`), ...group('units').slice(0, 12).map(item => `1 [${item.insert}] == 1 [${item.insert}]`), `level == ${group('values').find(item => item.label === 'high')!.insert}`, 'inner.mass <= m'];
        for (const typed of tries) expect(errors(await k.must(model, { type: 'set', id, field: 'expression', value: typed })), typed).toEqual([]);
        expect(group('functions').map(item => item.label)).toEqual(expect.arrayContaining(['sum', 'max', 'min', 'abs', 'sqrt']));
        expect((await k.choices(model, id, 'expression', ['inner'])).find(item => item.id === 'features')!.items.map(item => item.insert)).toContain('inner.mass');
    });
});

describe('what can be added', () => {
    it('whatever is offered can be made, without a leftover placeholder', async () => {
        const owners = ['', 'part def O { part a; part b; port p1 : Outlet; port p2 : ~Outlet; attribute n1 : Real; attribute n2 : Real; out item i1 : Fuel; in item i2 : Fuel; }', 'action def O { attribute n1 : Real; action a; action b; decide d; }', 'action O if true { }', 'state def O { state a; state b; }',
            'requirement def O;', 'use case def O;', 'verification def O;', 'analysis def O;', 'calc def O;', 'constraint def O;', 'view def O;', 'port def O;', 'enum def O;', 'connection def O;', 'attribute def O;', 'package O { }', 'metadata def O;', 'interface def O;', 'viewpoint def O;'];
        const problems: string[] = [];
        for (const text of owners) {
            const model = await k.analyze(inT(text));
            const owner = text ? at(model, 'O') : model.elements.find(item => item.qualifiedName === 'T');
            const { add } = await k.form(model, owner.id);
            const say = (kind: string, what: string) => problems.push(`${text.split(' O')[0]} + ${kind}: ${what}`);
            if (text !== 'enum def O;' && add.length < 5) say('', `only ${add.length} kinds`);
            for (const { kind, reason } of add) {
                if (reason !== null) { if (!/\w+ \w+ \w+/.test(reason)) say(kind, `not now: ${reason}`); continue; }
                const draft = await k.post('form', { files: model.files, ownerId: owner.id, kind });
                if (draft.status !== 200) { say(kind, `draft ${draft.status}`); continue; }
                const values: Record<string, unknown> = {};
                for (const item of fields(draft.body).filter(entry => entry.required)) {
                    if (item.name === 'name') { values.name = 'made'; continue; }
                    const offered = (await k.post('choices', { files: model.files, ownerId: owner.id, kind, field: item.name, path: [] })).body.groups?.flatMap((group: any) => ['operators', 'functions', 'units'].includes(group.id) ? [] : group.items) ?? [];
                    if (['references', 'ends', 'expression'].includes(item.kind) && !offered.length) { say(kind, `nothing to choose for ${item.name}`); continue; }
                    values[item.name] = kind === 'else-branch' ? [{ feature: { name: 'd' } }, { feature: { name: 'a' } }] : item.kind === 'ends' ? [{ feature: { name: offered[0].insert } }, { feature: { name: (offered[1] ?? offered[0]).insert } }]
                        : item.kind === 'references' ? [{ name: offered[0].insert }] : item.kind === 'expression' ? (item.expects === 'feature' ? offered[0].insert : item.expects === 'boolean' ? 'true' : '1') : 'made2';
                }
                const reply = await k.edit(model, { type: 'create', ownerId: owner.id, kind, fields: values });
                if (reply.status !== 200) { say(kind, `${reply.status} ${JSON.stringify(reply.body.error)}`); continue; }
                const made = reply.body.elements.find((item: any) => item.id === reply.body.createdId);
                const written = textOf(reply.body).slice(made.range.start, made.range.end);
                const fresh = errors(reply.body).filter(entry => !errors(model).includes(entry));
                if (fresh.length) say(kind, `${written} brings ${fresh}`);
                if (/\bnull\b|StatusInfo|Base::Anything/.test(written) && !fields(await k.form(reply.body, made.id)).some(item => item.open)) say(kind, `leftover in ${written}`);
            }
        }
        expect(problems).toEqual([]);
    }, 120_000);

    it('says what is missing first', async () => {
        const model = await k.analyze(inT('state def One { state a; }\n\taction def Empty;\n\tpart def P;'));
        const reason = async (path: string, kind: string) => (await k.form(model, at(model, path).id)).add.find(item => item.kind === kind)?.reason;
        expect(await reason('One', 'transition')).toMatch(/two states/i);
        expect(await reason('Empty', 'succession')).toMatch(/step|action/i);
        expect(await reason('Empty', 'else-branch')).toMatch(/decision/i);
        expect(await reason('P', 'variant-ref')).toMatch(/variation/i);
        const offered = async (path: string) => (await k.form(model, at(model, path).id)).add.map(item => item.kind);
        expect(await offered('P')).not.toContain('kerml-class');
        expect(await offered('P')).not.toContain('transition');
        expect(await offered('One')).toEqual(expect.arrayContaining(['state', 'transition', 'entry-action', 'do-action', 'exit-action', 'attribute', 'doc', 'metadata']));
        expect((await k.form(model, null)).add.map(item => item.kind)).toEqual(expect.arrayContaining(['package', 'library-package', 'part-def', 'import']));
    });

    it('describes every kind in plain words', async () => {
        const kinds = (await kernel.call('GET', '/adia/v1/kinds')).body as any[];
        expect(kinds.filter(kind => !/^[A-Z][\w ,()/-]+$/.test(kind.title ?? '') || !/\w+ \w+ \w+/.test(kind.description ?? '')).map(kind => kind.kind)).toEqual([]);
        for (const kind of ['filter', 'membership-expose', 'variant-ref', 'else-branch', 'input', 'output']) expect(kinds.map(item => item.kind)).toContain(kind);
    });

    it('verify goes into the objective, return into a calculation, and an existing action is performed as such', async () => {
        const model = await k.analyze(inT('verification def V;\n\tcalc def C;\n\tpart def P;'));
        let now = await k.must(model, { type: 'create', ownerId: at(model, 'V').id, kind: 'verify', fields: { references: [{ name: 'S::limit' }] } });
        now = await k.must(now, { type: 'create', ownerId: at(now, 'C').id, kind: 'return', fields: { name: 'r', typedBy: [{ name: 'Real' }], value: '1.0' } });
        now = await k.must(now, { type: 'create', ownerId: at(now, 'P').id, kind: 'perform', fields: { references: [{ name: 'S::move' }] } });
        expect(textOf(now).replace(/\s+/g, ' ')).toContain('verification def V { objective { verify S::limit; } } calc def C { return r : Real = 1.0; } part def P { perform S::move; }');
        expect(errors(now)).toEqual([]);
    });

    it('a step added to an if or a loop goes into its block, an otherwise block has its own', async () => {
        const model = await k.analyze(inT('action def A {\n\t\taction c if 1 < 2 { } else { }\n\t\taction l loop { }\n\t}'));
        const steps = async (id: string) => (await k.form(model, id)).add.map(item => item.kind);
        expect(await steps(at(model, 'A::c').id)).toEqual(expect.arrayContaining(['action', 'accept', 'send', 'assign', 'if', 'while', 'for']));
        let now = await k.must(model, { type: 'create', ownerId: at(model, 'A::c').id, kind: 'action', fields: { name: 'yes' } });
        const otherwise = now.elements.filter(item => item.ownerId === at(now, 'A::c').id && item['@type'] === 'ActionUsage')[1];
        expect((await k.form(now, otherwise.id)).label).toMatch(/otherwise/i);
        now = await k.must(now, { type: 'create', ownerId: otherwise.id, kind: 'action', fields: { name: 'no' } });
        now = await k.must(now, { type: 'create', ownerId: at(now, 'A::l').id, kind: 'action', fields: { name: 'again' } });
        expect(textOf(now).replace(/\s+/g, ' ')).toContain('action c if 1 < 2 { action yes; } else { action no; } action l loop { action again; }');
        expect(errors(now)).toEqual([]);
    });

    it('all values of a new element go in at once or not at all', async () => {
        const model = await k.analyze(inT('part def P;'));
        const { id } = at(model, 'P');
        const made = await k.must(model, { type: 'create', ownerId: id, kind: 'part', fields: { name: 'e', doc: 'Turns.', typedBy: [{ name: 'Engine' }], multiplicity: '1..2', abstract: true } });
        expect(field(await k.form(made, made.createdId!), 'doc').value).toBe('Turns.');
        expect(textOf(made)).toMatch(/abstract part e ?\[1\.\.2\] : Engine \{/);
        const refused = await k.edit(model, { type: 'create', ownerId: id, kind: 'part', fields: { name: 'e', multiplicity: 'some' } });
        expect(refused.status).toBe(422);
        expect(refused.body.error.field).toBe('multiplicity');
    });
});

describe('whole elements', () => {
    const TEXT = "part def A {\n\t\tpart engine : Engine {\n\t\t\tattribute x : Real = 1.0; // kept\n\t\t}\n\t\tpart tank : Tank;\n\t\tconnection c connect engine to tank;\n\t}\n\tpart def B;\n\trequirement <'R-1'> r1 { doc /* It shall. */ }";
    const start = () => k.analyze(inT(TEXT));
    it('duplicate: beside the original, with a free name and no second id', async () => {
        const model = await start();
        const now = await k.must(model, { type: 'copy', id: at(model, 'A::engine').id, ownerId: at(model, 'A').id });
        const made = now.elements.find(item => item.id === now.createdId);
        expect(made).toMatchObject({ name: 'engine2', ownerId: at(now, 'A').id });
        expect(textOf(now).match(/\/\/ kept/g)).toHaveLength(2);
        const ids = now.elements.find(item => item.id === at(now, 'A').id).childIds;
        expect(ids.indexOf(made.id)).toBe(ids.indexOf(at(now, 'A::engine').id) + 1);
        const twice = await k.must(now, { type: 'copy', id: at(now, 'r1').id, ownerId: at(now, 'r1').ownerId });
        expect(twice.elements.find(item => item.id === twice.createdId)).toMatchObject({ name: 'r12', shortName: null });
        expect(errors(twice)).toEqual([]);
    });
    it('paste into another owner keeps what references mean; one that cannot be kept is refused', async () => {
        const model = await start();
        const now = await k.must(model, { type: 'copy', id: at(model, 'A::engine').id, ownerId: at(model, 'B').id });
        expect(find(now.elements, 'T', 'B::engine').types[0].targetId).toBe(find(now.elements, 'S', 'Engine').id);
        const refused = await k.edit(model, { type: 'copy', id: at(model, 'A::c').id, ownerId: at(model, 'B').id });
        expect(refused.status).toBe(422);
        expect(refused.body.error.fix).toMatch(/\w+ \w+/);
    });
    it('up and down among its siblings, with its comment', async () => {
        const model = await start();
        const now = await k.must(model, { type: 'reorder', id: at(model, 'A::tank').id, before: at(model, 'A::engine').id });
        expect(at(now, 'A').childIds.slice(0, 2)).toEqual([at(now, 'A::tank').id, at(now, 'A::engine').id]);
        const back = await k.must(now, { type: 'reorder', id: at(now, 'A::tank').id, before: at(now, 'A::c').id });
        expect(textOf(back)).toBe(textOf(model));
        const last = await k.must(model, { type: 'reorder', id: at(model, 'A::engine').id, before: null });
        expect(textOf(last)).toMatch(/connection c connect engine to tank;\n\t\tpart engine : Engine \{\n\t\t\tattribute x : Real = 1\.0; \/\/ kept\n\t\t\}\n\t\}/);
    });
    it('refuses an order that changes what a short form means', async () => {
        const model = await k.analyze(inT('action def A {\n\t\taction a;\n\t\taction b;\n\t\taction c;\n\t\tthen b;\n\t}'));
        const refused = await k.edit(model, { type: 'reorder', id: at(model, 'A::c').id, before: at(model, 'A::a').id });
        expect(refused.status).toBe(422);
        expect(refused.body.error.reason).toMatch(/before|order|follows/i);
    });
    it('makes a definition from a usage and keeps every reference', async () => {
        const model = await k.analyze(inT('part car {\n\t\tdoc /* Drives. */\n\t\tpart engine : Engine;\n\t\tpart tank : Tank;\n\t\tconnection c connect engine to tank;\n\t}\n\trequirement r { subject s; }\n\tdependency from car.engine to r;'));
        const now = await k.must(model, { type: 'definitionFrom', id: at(model, 'car').id, name: 'Car' });
        expect(errors(now)).toEqual([]);
        expect(textOf(now)).toMatch(/part def Car \{\n\t\tdoc \/\* Drives\. \*\/\n\t\tpart engine : Engine;/);
        expect(textOf(now)).toMatch(/part car : Car;/);
        expect(now.createdId).toBe(at(now, 'Car').id);
        expect(now.elements.find(item => item['@type'] === 'Dependency').ends[0].targetId).toBe(at(now, 'Car::engine').id);
        expect((await k.edit(model, { type: 'definitionFrom', id: at(model, 'car').id, name: 'r' })).status).toBe(422);
    });
    it('an element with a definition already is not turned into one again', async () => {
        const model = await start();
        const refused = await k.edit(model, { type: 'definitionFrom', id: at(model, 'A::tank').id, name: 'Tank2' });
        expect(refused.status).toBe(422);
        expect(refused.body.error.reason).toMatch(/already/i);
    });
});
