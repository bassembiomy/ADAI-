/** Completeness of the property form against real text: it reports every clause, and the model can be made again without text. Planner-owned. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';
import { CORPUS, HOME, SETUP } from './formCorpus';
import { field, find, kit, meaning, plain, rebuild } from './formTestKit';

let kernel: KernelHandle;
beforeAll(async () => { kernel = await startKernel(); }, 60_000);
afterAll(async () => { await kernel?.stop(); });
const k = kit(() => kernel);
const full = (text: string) => `${SETUP}${HOME.replace(/\n\}\n$/, `\n\t${text}\n}\n`)}`;
const inside = (model: any) => model.elements.find((item: any) => item.qualifiedName === 'T');
const errors = (model: any) => model.diagnostics.filter((item: any) => item.severity === 'error').map((item: any) => item.message);
/** Members the empty owner already has. */
const GIVEN = 2;

describe('the examples themselves', () => {
    it('are correct models', async () => {
        for (const snippet of CORPUS) {
            const model = await k.analyze(full(snippet.text));
            expect(errors(model), snippet.title).toEqual([]);
            for (const path of Object.keys(snippet.expect)) find(model.elements, 'T', path);
        }
    });
});

describe('the form reports what the text says', () => {
    it.each(CORPUS.flatMap(snippet => Object.entries(snippet.expect).map(([path, values]) => ({ title: snippet.title, text: snippet.text, path, values }))))('$title: $path', async ({ text, path, values }) => {
        const model = await k.analyze(full(text));
        const form = await k.form(model, find(model.elements, 'T', path).id);
        const reported = Object.fromEntries(Object.keys(values).map(name => [name, plain(field(form, name).value)]));
        expect(reported).toEqual(plain2(values));
    });
});
/** Expected objects leave out what is not stated; top-level values are exact. */
const plain2 = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).map(([name, value]) => [name, plain(value)]));

describe('the same model is made from nothing with create and set', () => {
    it.each(CORPUS)('$title', async ({ text, expect: expected }) => {
        const wanted = await k.analyze(full(text));
        let model = await k.analyze(SETUP + HOME);
        for (const id of inside(wanted).childIds.slice(GIVEN)) {
            model = await rebuild(k, wanted, wanted.elements.find(item => item.id === id), model, inside(model).id);
        }
        expect(errors(model)).toEqual([]);
        expect(meaning(model.elements, inside(model))).toEqual(meaning(wanted.elements, inside(wanted)));
        for (const [path, values] of Object.entries(expected)) {
            // An unnamed member may stand at another place now; its content was compared above.
            if (path.includes('#')) continue;
            const form = await k.form(model, find(model.elements, 'T', path).id);
            for (const [name, value] of Object.entries(values)) expect(plain(field(form, name).value), `${path}.${name}`).toEqual(plain(value));
        }
    }, 60_000);
});
