// @vitest-environment jsdom
/**
 * The property form and the expression builder (docs/superpowers/plans/2026-12-30-sysmlv2-model-without-text.md, "UI"). Planner-owned.
 * The panel shows whatever the kernel's form contains; it knows no field by itself.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SysmlV2HostProps } from '../../project/host';
import { createDefaultSysmlV2Project } from '../../project/types';
import type { Form } from '../../kernel/formTestKit';
import { SysmlV2Explorer, createModelStore } from '..';
import { Inspector } from '../Inspector';
import { FormView } from '../form/FormView';
import { place, SLOT } from '../form/expressionEdit';
import { element, fakeKernel } from './fakeKernel';
import { basicForm, formOf, item, OPERATORS } from './fakeForm';

beforeAll(() => { (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }; });
afterEach(cleanup);
const ref = (name: string, targetId: string | null = name) => ({ name, targetId });
const by = (id: string) => screen.getByTestId(id);
const type = (id: string, value: string, key?: string) => {
    fireEvent.change(by(id), { target: { value } });
    if (key) fireEvent.keyDown(by(id), { key }); else fireEvent.blur(by(id));
};
const settle = () => act(async () => { await new Promise(done => setTimeout(done, 0)); });

async function show(fields: Form['sections'][0]['fields'], options: { refuse?: object; sections?: Form['sections']; onEdit?: NonNullable<Parameters<typeof fakeKernel>[0]>['onEdit'] } = {}) {
    const fake = fakeKernel({ onEdit: options.onEdit });
    const store = createModelStore(fake.client, { debounceMs: 0 });
    const host = { project: createDefaultSysmlV2Project(), onProjectChange: () => {}, openStateMachine: () => {}, runtime: { tickMs: 10, xbridgesModels: () => [], vlabModels: () => [], openWorkspace: () => {} } } as unknown as SysmlV2HostProps;
    await act(async () => { store.sync(host); await store.client.refreshStatus(); });
    const onSet = vi.fn(async () => (options.refuse as any) ?? null);
    const form = formOf('p', options.sections ?? [{ id: 'general', title: 'General', open: true, fields }]);
    render(<FormView form={form} store={store} onSet={onSet} />);
    await settle();
    return { onSet, ops: fake.ops, store };
}

describe('a form', () => {
    it('shows every field of every kind, even one it does not know', async () => {
        const all = [item('name', 'text', 'a'), item('doc', 'multiline', 'b'), item('abstract', 'bool', true), item('direction', 'choice', 'in', { choices: [{ value: '', label: 'none' }, { value: 'in', label: 'Input' }] }),
            item('multiplicity', 'multiplicity', '1..*'), item('subsets', 'references', [ref('x')], { refers: { metaclasses: ['PartUsage'] } }), item('value', 'expression', '1', { expects: 'any' }), item('filters', 'expressions', ['@A', '@B']),
            item('ends', 'ends', [{ role: 'source', feature: ref('engine') }, { role: 'target', feature: ref('tank') }], { max: null }), item('trigger', 'trigger', { on: 'after', expression: '5' }), item('effect', 'action', null),
            item('payload', 'payload', { type: ref('Fuel') }), item('requires', 'members', [{ id: 'm1', label: 'fits' }], { add: ['require-constraint'] }), item('novel', 'from-the-future', { some: 'thing' })];
        await show(all);
        for (const { name } of all) expect(by(`v2-row-${name}`).textContent, name).toContain(name);
        expect((by('v2-field-name') as HTMLInputElement).value).toBe('a');
        expect((by('v2-field-abstract') as HTMLInputElement).checked).toBe(true);
        expect((by('v2-field-direction') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Input');
        expect((by('v2-field-subsets') as HTMLInputElement).value).toBe('x');
        expect((by('v2-end-0-feature') as HTMLInputElement).value).toBe('engine');
        expect(by('v2-row-novel').textContent).toContain('thing');
    });

    it('folds sections, and one with something stated says so', async () => {
        await show([], { sections: [{ id: 'general', title: 'General', open: true, fields: [item('name', 'text', 'a')] }, { id: 'more', title: 'Characteristics', open: false, fields: [item('derived', 'bool', true), item('constant', 'bool', false)] }] });
        const head = screen.getByRole('button', { name: /Characteristics/ });
        expect(head.getAttribute('aria-expanded')).toBe('false');
        expect(screen.queryByTestId('v2-field-derived')).toBeNull();
        expect(head.textContent).toMatch(/derived/);
        expect(head.textContent).not.toMatch(/constant/);
        fireEvent.click(head);
        expect((by('v2-field-derived') as HTMLInputElement).checked).toBe(true);
        expect(head.getAttribute('aria-expanded')).toBe('true');
    });

    it('gives each value in the shape the kernel takes', async () => {
        const { onSet } = await show([item('name', 'text', 'a'), item('doc', 'multiline', ''), item('abstract', 'bool', false), item('direction', 'choice', '', { choices: [{ value: '', label: 'none' }, { value: 'in', label: 'Input' }] }),
            item('multiplicity', 'multiplicity', ''), item('value', 'expression', '', { expects: 'any' }), item('filters', 'expressions', ['@A'])]);
        type('v2-field-name', 'b', 'Enter');
        type('v2-field-doc', 'Two\nlines');
        fireEvent.click(by('v2-field-abstract'));
        fireEvent.change(by('v2-field-direction'), { target: { value: 'in' } });
        type('v2-field-multiplicity', '0..1');
        type('v2-field-value', '1 + 2');
        type('v2-field-filters-0', '@C');
        await settle();
        expect(onSet.mock.calls).toEqual([['name', 'b'], ['doc', 'Two\nlines'], ['abstract', true], ['direction', 'in'], ['multiplicity', '0..1'], ['value', '1 + 2'], ['filters', ['@C']]]);
        onSet.mockClear();
        type('v2-field-doc', '');
        fireEvent.change(by('v2-field-name'), { target: { value: 'zzz' } });
        fireEvent.keyDown(by('v2-field-name'), { key: 'Escape' });
        fireEvent.blur(by('v2-field-name'));
        await settle();
        expect(onSet).not.toHaveBeenCalledWith('name', expect.anything());
    });

    it('says why a field is off, what is still open, and what a refusal means; what was typed stays', async () => {
        const { onSet } = await show([item('crosses', 'references', [], { enabled: false, reason: 'Only the end of a connection crosses a feature.', refers: { metaclasses: ['PartUsage'] } }), item('trigger', 'expression', '', { open: 'Nothing is waited for yet.' }), item('name', 'text', 'a')],
            { refuse: { code: 'NAME_CONFLICT', message: "'b' is already used", reason: 'Two members cannot share a name.', fix: 'Choose another name.' } });
        expect((by('v2-field-crosses') as HTMLInputElement).disabled).toBe(true);
        expect(by('v2-row-crosses').textContent).toContain('Only the end of a connection');
        expect(by('v2-row-trigger').textContent).toContain('Nothing is waited for yet.');
        type('v2-field-name', 'b', 'Enter');
        await waitFor(() => expect(within(by('v2-row-name')).getByRole('alert').textContent).toMatch(/already used.*cannot share.*Choose another/s));
        expect((by('v2-field-name') as HTMLInputElement).value).toBe('b');
        expect(onSet).toHaveBeenCalledTimes(1);
    });

    it('chooses an end inside a part, adds a third end and takes it away', async () => {
        const { onSet } = await show([item('ends', 'ends', [{ role: 'source', feature: ref('engine') }, { role: 'target', feature: ref('tank') }, { role: 'end', feature: ref('mass') }], { min: 2, max: null })]);
        fireEvent.click(by('v2-end-0-feature-open'));
        const list = await screen.findByTestId('v2-choices');
        fireEvent.click(await within(list).findByRole('button', { name: /inside engine/ }));
        fireEvent.click(await within(list).findByRole('option', { name: /^shaft/ }));
        await settle();
        const sent = onSet.mock.calls.at(-1) as any;
        expect(sent[0]).toBe('ends');
        expect(sent[1].map((end: any) => end.feature.name)).toEqual(['engine.shaft', 'tank', 'mass']);
        expect(screen.queryByTestId('v2-choices')).toBeNull();
        fireEvent.click(by('v2-end-2-remove'));
        await settle();
        expect((onSet.mock.calls.at(-1) as any)[1]).toHaveLength(2);
        type('v2-end-1-name', 'b');
        await settle();
        expect((onSet.mock.calls.at(-1) as any)[1][1]).toMatchObject({ name: 'b', feature: { name: 'tank' } });
        const calls = onSet.mock.calls.length;
        fireEvent.click(by('v2-ends-add'));
        await settle();
        // An end without a feature is not sent: it waits for its feature.
        expect(onSet.mock.calls).toHaveLength(calls);
        expect(by('v2-end-3-feature')).toBeTruthy();
    });

    it('a trigger, a step and a payload are sent when they are complete', async () => {
        const { onSet } = await show([item('trigger', 'trigger', null), item('effect', 'action', null), item('payload', 'payload', null)]);
        const last = () => onSet.mock.calls.at(-1) as any;
        fireEvent.change(by('v2-field-trigger-on'), { target: { value: 'after' } });
        await settle();
        expect(onSet).not.toHaveBeenCalled();
        type('v2-field-trigger-expression', '5 [SI::s]');
        await settle();
        expect(last()).toEqual(['trigger', { on: 'after', expression: '5 [SI::s]' }]);
        fireEvent.change(by('v2-field-trigger-on'), { target: { value: 'receive' } });
        type('v2-field-trigger-type', 'On');
        await settle();
        expect(last()).toEqual(['trigger', { on: 'receive', type: { name: 'On' } }]);
        fireEvent.change(by('v2-field-trigger-on'), { target: { value: '' } });
        await settle();
        expect(last()).toEqual(['trigger', null]);
        fireEvent.change(by('v2-field-effect-do'), { target: { value: 'send' } });
        type('v2-field-effect-sends', 'On()');
        await settle();
        expect(last()).toEqual(['effect', { do: 'send', sends: 'On()' }]);
        fireEvent.change(by('v2-field-effect-do'), { target: { value: 'assign' } });
        type('v2-field-effect-target', 'mass');
        type('v2-field-effect-value', '0');
        await settle();
        expect(last()).toEqual(['effect', { do: 'assign', target: 'mass', value: '0' }]);
        type('v2-field-payload-type', 'Fuel');
        await settle();
        expect(last()).toEqual(['payload', { type: { name: 'Fuel' } }]);
    });

    it('lists what an element owns, edits the short ones in place and adds another', async () => {
        const { ops, store } = await show([item('requires', 'members', [{ id: 'm1', label: 'fits', quick: { field: 'expression', kind: 'expression', value: 'mass <= 5', expects: 'boolean' } }, { id: 'm2', label: 'light' }], { add: ['require-constraint'] })]);
        type('v2-quick-m1', 'mass <= 6');
        await waitFor(() => expect(ops.at(-1)).toMatchObject({ type: 'set', id: 'm1', field: 'expression', value: 'mass <= 6' }));
        const select = vi.spyOn(store, 'select');
        fireEvent.click(by('v2-member-m2'));
        expect(select).toHaveBeenCalledWith('m2');
        fireEvent.click(by('v2-members-requires-add'));
        await waitFor(() => expect(ops.at(-1)).toMatchObject({ type: 'create', ownerId: 'p', kind: 'require-constraint' }));
    });
});

describe('putting an expression together (pure)', () => {
    const draft = (text: string, start = text.length, end = start) => ({ text, start, end });
    const value = (insert: string) => ({ kind: 'value' as const, insert });
    const sign = (insert: string) => ({ kind: 'operator' as const, insert });
    const call = (insert: string) => ({ kind: 'function' as const, insert });
    const run = (from: ReturnType<typeof draft>, ...steps: Parameters<typeof place>[1][]) => steps.reduce((now, step) => place(now, step, OPERATORS as any), from);
    const marked = (now: ReturnType<typeof draft>) => now.text.slice(now.start, now.end);
    it('left side, sign, right side, and the next gap is marked', () => {
        const half = run(draft(''), value('engine.mass'), sign('<='));
        expect(half.text).toBe(`engine.mass <= ${SLOT}`);
        expect(marked(half)).toBe(SLOT);
        expect(run(half, value('2000 [SI::kg]'), sign('and'), value('ready')).text).toBe('engine.mass <= 2000 [SI::kg] and ready');
    });
    it.each([
        ['a + b', undefined, sign('*'), `(a + b) * ${SLOT}`], ['a * b', undefined, sign('+'), `a * b + ${SLOT}`], ['a - b', undefined, sign('-'), `a - b - ${SLOT}`], ['a and b', undefined, sign('not'), 'not (a and b)'],
        ['a', undefined, sign('not'), 'not a'], ['', undefined, sign('not'), `not ${SLOT}`], ['', undefined, sign('<='), `${SLOT} <= ${SLOT}`], ['', undefined, call('sum'), `sum(${SLOT})`], ['a + b', undefined, call('sum'), 'sum(a + b)'],
        ['a + b', [4, 5], sign('*'), `a + b * ${SLOT}`], ['a * b', [0, 1], sign('+'), `(a + ${SLOT}) * b`], ['a * b', [4, 5], value('7'), 'a * 7'], ['x == "a and b"', undefined, sign('or'), `x == "a and b" or ${SLOT}`], ['f(a, b) < 2 [kg]', undefined, sign('and'), `f(a, b) < 2 [kg] and ${SLOT}`],
    ] as [string, [number, number] | undefined, any, string][])('%s %s', (text, selection, step, expected) => {
        expect(run(draft(text, ...(selection ?? [text.length])), step).text).toBe(expected);
    });
    it('leaves the text alone when there is nothing a value could replace', () => {
        expect(run(draft('a + b'), value('c'))).toEqual(draft('a + b'));
    });
});

describe('the expression builder', () => {
    const problem = { status: 200, body: { files: [], elements: [], diagnostics: [{ severity: 'error', code: 'UNRESOLVED', message: "'mas' is not known here", fix: 'Did you mean mass?', file: 'model.sysml', range: { start: 0, end: 0 }, line: 1, column: 1, elementId: 'p' }] } };
    it('writes a condition by choosing only', async () => {
        const { onSet } = await show([item('guard', 'expression', '', { expects: 'boolean' })]);
        fireEvent.click(by('v2-field-guard-build'));
        const box = await screen.findByTestId('v2-builder');
        const text = () => (within(box).getByTestId('v2-builder-text') as HTMLTextAreaElement).value;
        fireEvent.click(await within(box).findByRole('option', { name: /^mass/ }));
        fireEvent.click(within(box).getByRole('option', { name: /^is at most/ }));
        expect(text()).toBe(`mass <= ${SLOT}`);
        expect((within(box).getByTestId('v2-builder-done') as HTMLButtonElement).disabled).toBe(true);
        expect(within(box).getByTestId('v2-builder-check').textContent).toMatch(/missing|gap/i);
        fireEvent.change(within(box).getByTestId('v2-builder-number'), { target: { value: '2000' } });
        fireEvent.change(within(box).getByTestId('v2-builder-unit'), { target: { value: 'SI::kg' } });
        fireEvent.click(within(box).getByTestId('v2-builder-number-add'));
        expect(text()).toBe('mass <= 2000 [SI::kg]');
        await waitFor(() => expect((within(box).getByTestId('v2-builder-done') as HTMLButtonElement).disabled).toBe(false));
        expect(onSet).not.toHaveBeenCalled();
        fireEvent.click(within(box).getByTestId('v2-builder-done'));
        await waitFor(() => expect(onSet).toHaveBeenCalledWith('guard', 'mass <= 2000 [SI::kg]'));
        await waitFor(() => expect(screen.queryByTestId('v2-builder')).toBeNull());
    });
    it('opens what is inside a feature and searches', async () => {
        await show([item('guard', 'expression', '', { expects: 'boolean' })]);
        fireEvent.click(by('v2-field-guard-build'));
        const box = await screen.findByTestId('v2-builder');
        fireEvent.click(await within(box).findByRole('button', { name: /inside engine/ }));
        fireEvent.click(await within(box).findByRole('option', { name: /^shaft/ }));
        expect((within(box).getByTestId('v2-builder-text') as HTMLTextAreaElement).value).toBe('engine.shaft');
        fireEvent.change(within(box).getByTestId('v2-builder-search'), { target: { value: 'hig' } });
        expect(within(box).getByRole('option', { name: /^high/ })).toBeTruthy();
        expect(within(box).queryByRole('option', { name: /^mass/ })).toBeNull();
    });
    it('checks what is typed against the model without changing it, and Escape leaves everything as it was', async () => {
        const { onSet, ops, store } = await show([item('guard', 'expression', 'mass', { expects: 'boolean' })], { onEdit: op => (op.type === 'set' && op.value === 'mas' ? problem : undefined) });
        const files = store.getState().files;
        fireEvent.change(by('v2-field-guard'), { target: { value: 'mas' } });
        await waitFor(() => expect(by('v2-check-guard').textContent).toMatch(/not known here.*Did you mean mass/s), { timeout: 2000 });
        expect(ops.at(-1)).toMatchObject({ type: 'set', id: 'p', field: 'guard', value: 'mas' });
        expect(store.getState().files).toBe(files);
        expect(onSet).not.toHaveBeenCalled();
        fireEvent.keyDown(by('v2-field-guard'), { key: 'Escape' });
        expect((by('v2-field-guard') as HTMLInputElement).value).toBe('mass');
    });
});

describe('the panel and the tree', () => {
    async function open(form: Form, ui: 'panel' | 'tree') {
        const fake = fakeKernel({ form: id => (id === 'p' ? form : undefined) });
        const child = (id: string) => element(id, 'PartUsage', id, { ownerId: 'p' });
        fake.setElements([element('p', 'PartDefinition', 'Car', { childIds: ['a', 'b'] }), child('a'), child('b')]);
        const store = createModelStore(fake.client, { debounceMs: 0 });
        let project = createDefaultSysmlV2Project();
        const App = () => {
            const [value, set] = React.useState(project);
            project = value;
            const host = { project: value, onProjectChange: set, openStateMachine: () => {}, runtime: { tickMs: 10, xbridgesModels: () => [], vlabModels: () => [], openWorkspace: () => {} } } as unknown as SysmlV2HostProps;
            return ui === 'panel' ? <Inspector {...host} store={store} /> : <SysmlV2Explorer {...host} store={store} />;
        };
        render(<App />);
        await waitFor(() => expect(store.getState().analyzed).toBe(true));
        act(() => store.select('p'));
        await settle();
        return { ...fake, store };
    }
    it('the panel is the form: a field only the kernel knows is there and is set through it', async () => {
        const { ops } = await open(formOf('p', [{ id: 'general', title: 'General', open: true, fields: [item('name', 'text', 'Model'), item('brandNew', 'bool', false)] }], { summary: 'A box for other elements.' }), 'panel');
        expect(await within(by('v2-inspector')).findByText('A box for other elements.')).toBeTruthy();
        fireEvent.click(await screen.findByTestId('v2-field-brandNew'));
        await waitFor(() => expect(ops.at(-1)).toEqual({ type: 'set', id: 'p', field: 'brandNew', value: true }));
    });
    it('the tree offers what the kernel says, and says why something cannot be added yet', async () => {
        const base = basicForm(element('p', 'PartDefinition', 'Car'));
        const row = (name: string) => within(by('v2-explorer')).getByText(name, { selector: '.v2-row-name' });
        const { ops } = await open({ ...base, add: [{ kind: 'part', reason: null }, { kind: 'connection', reason: 'A connection needs two parts to connect. Add them first.' }] }, 'tree');
        fireEvent.contextMenu(row('Car'));
        await waitFor(() => expect(screen.queryByTestId('v2-menu-create-stateDef')).toBeNull());
        const off = screen.getByTestId('v2-menu-create-connection');
        expect(off.getAttribute('aria-disabled')).toBe('true');
        expect(off.textContent).toContain('needs two parts');
        fireEvent.click(off);
        expect(screen.queryByTestId('v2-create-confirm')).toBeNull();
        expect(screen.getByTestId('v2-menu-create-part').getAttribute('aria-disabled')).not.toBe('true');
        fireEvent.keyDown(window, { key: 'Escape' });
        fireEvent.click(row('Car').parentElement!.querySelector('.v2-twist')!);
        fireEvent.contextMenu(row('b'));
        for (const id of ['duplicate', 'copy', 'paste', 'up', 'down', 'move', 'definition']) expect(screen.getByTestId(`v2-menu-${id}`), id).toBeTruthy();
        fireEvent.click(by('v2-menu-up'));
        await waitFor(() => expect(ops.at(-1)).toEqual({ type: 'reorder', id: 'b', before: 'a' }));
        fireEvent.contextMenu(row('b'));
        fireEvent.click(by('v2-menu-duplicate'));
        await waitFor(() => expect(ops.at(-1)).toEqual({ type: 'copy', id: 'b', ownerId: 'p' }));
    });
});
