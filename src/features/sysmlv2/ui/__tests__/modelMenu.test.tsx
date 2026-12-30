// @vitest-environment jsdom
/** The creation dialog on the kernel's draft form, the structure commands of the tree and their refusals. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SysmlV2HostProps } from '../../project/host';
import { createDefaultSysmlV2Project } from '../../project/types';
import type { Form } from '../../kernel/formTestKit';
import { SysmlV2Explorer, createModelStore } from '..';
import { CreateDialog } from '../CreateDialog';
import { FormView } from '../form/FormView';
import { KINDS, element, fakeKernel } from './fakeKernel';
import { formOf, item } from './fakeForm';

beforeAll(() => { (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }; });
afterEach(cleanup);
const by = (id: string) => screen.getByTestId(id);
const settle = () => act(async () => { await new Promise(done => setTimeout(done, 5)); });
const host = { project: createDefaultSysmlV2Project(), onProjectChange: () => {}, openStateMachine: () => {}, runtime: { tickMs: 10, xbridgesModels: () => [], vlabModels: () => [], openWorkspace: () => {} } } as unknown as SysmlV2HostProps;
const car = () => [
    element('p', 'PartDefinition', 'Car', { childIds: ['a', 'b'] }),
    element('a', 'PartUsage', 'a', { ownerId: 'p' }), element('b', 'PartUsage', 'b', { ownerId: 'p' }),
];

async function setup(options: Parameters<typeof fakeKernel>[0] = {}) {
    const fake = fakeKernel(options);
    fake.setElements(car());
    const store = createModelStore(fake.client, { debounceMs: 0 });
    await act(async () => { store.sync(host); await store.connect(); });
    return { ...fake, store };
}
async function tree(options: Parameters<typeof fakeKernel>[0] = {}) {
    const all = await setup(options);
    render(<SysmlV2Explorer {...host} store={all.store} />);
    await settle();
    fireEvent.click(row('Car').parentElement!.querySelector('.v2-twist')!);
    return all;
}
const row = (name: string) => within(by('v2-explorer')).getByText(name, { selector: '.v2-row-name' });
const menu = async (name: string) => { fireEvent.contextMenu(row(name)); await settle(); };
const list = () => screen.getByRole('tree');

const draft: Form = formOf('', [{ id: 'general', title: 'General', open: true, fields: [
    item('name', 'text', ''), item('doc', 'multiline', ''), item('direction', 'choice', '', { label: 'Direction', ask: true, open: 'Say which way it flows.', choices: [{ value: '', label: 'none' }, { value: 'in', label: 'Input' }] } as object),
    item('multiplicity', 'multiplicity', '', { ask: true } as object),
] }]);

describe('the creation dialog', () => {
    const open = async (options: Parameters<typeof fakeKernel>[0] = {}) => {
        const all = await setup({ form: id => (id === null ? draft : undefined), ...options });
        render(<CreateDialog kind={KINDS[1]} ownerId="p" store={all.store} onClose={() => {}} />);
        await settle();
        return all;
    };

    it('shows what the draft asks, warns once and writes everything in one create', async () => {
        const { ops } = await open();
        fireEvent.change(by('v2-create-name'), { target: { value: 'wheel' } });
        fireEvent.change(by('v2-create-multiplicity'), { target: { value: '[4]' } });
        fireEvent.click(by('v2-create-confirm'));
        await settle();
        expect(screen.getByRole('status').textContent).toContain('Say which way it flows.');
        expect(ops).toEqual([]);
        fireEvent.click(by('v2-create-confirm'));
        fireEvent.click(by('v2-create-confirm'));
        await settle();
        expect(ops).toEqual([{ type: 'create', ownerId: 'p', kind: 'part', name: 'wheel', fields: { multiplicity: '4' } }]);
    });

    it('keeps what was typed when the kernel refuses, and says it under the field', async () => {
        const { ops } = await open({ onEdit: () => ({ status: 422, body: { error: { code: 'X', message: 'No such direction', reason: 'It has none.', field: 'direction' }, diagnostics: [] } }) });
        fireEvent.change(by('v2-create-name'), { target: { value: 'wheel' } });
        fireEvent.change(by('v2-new-direction'), { target: { value: 'in' } });
        fireEvent.click(by('v2-create-confirm'));
        await settle();
        expect(ops).toHaveLength(1);
        expect(by('v2-row-direction').textContent).toContain('No such direction');
        expect(screen.getByRole('dialog').textContent!.split('No such direction')).toHaveLength(2);
        expect((by('v2-create-name') as HTMLInputElement).value).toBe('wheel');
        expect((by('v2-new-direction') as HTMLSelectElement).value).toBe('in');
    });
});

describe('the tree', () => {
    it('copies, pastes, duplicates and moves with the keys, once each', async () => {
        const { ops } = await tree();
        fireEvent.click(row('a'));
        fireEvent.keyDown(list(), { key: 'v', ctrlKey: true });
        await settle();
        expect(ops).toEqual([]);
        fireEvent.keyDown(list(), { key: 'c', ctrlKey: true });
        fireEvent.click(row('Car'));
        fireEvent.keyDown(list(), { key: 'v', ctrlKey: true });
        fireEvent.keyDown(list(), { key: 'v', ctrlKey: true });
        await settle();
        expect(ops).toEqual([{ type: 'copy', id: 'a', ownerId: 'p' }]);
        fireEvent.click(row('a'));
        fireEvent.keyDown(list(), { key: 'ArrowDown', altKey: true });
        await settle();
        expect(ops.at(-1)).toEqual({ type: 'reorder', id: 'a', before: null });
        fireEvent.keyDown(list(), { key: 'd', ctrlKey: true });
        await settle();
        expect(ops.at(-1)).toEqual({ type: 'copy', id: 'a', ownerId: 'p' });
    });

    it('leaves the keys to a text field', async () => {
        const { ops } = await tree();
        fireEvent.click(row('a'));
        fireEvent.keyDown(list(), { key: 'F2' });
        const input = list().querySelector('input')!;
        fireEvent.keyDown(input, { key: 'd', ctrlKey: true });
        fireEvent.keyDown(input, { key: 'ArrowUp', altKey: true });
        await settle();
        expect(ops).toEqual([]);
    });

    it('says why an entry cannot be used, and opens the menu from the keyboard', async () => {
        const { ops } = await tree();
        await menu('a');
        expect(by('v2-menu-up').getAttribute('aria-disabled')).toBe('true');
        expect(by('v2-menu-up').textContent).toContain('first already');
        expect(by('v2-menu-paste').textContent).toContain('Copy an element first.');
        fireEvent.click(by('v2-menu-up'));
        await settle();
        expect(ops).toEqual([]);
        fireEvent.keyDown(window, { key: 'Escape' });
        fireEvent.click(row('a'));
        fireEvent.keyDown(list(), { key: 'F10', shiftKey: true });
        expect(by('v2-tree-menu')).toBeTruthy();
    });

    it('moves, makes a definition and specializes through their dialogs', async () => {
        const { ops } = await tree({ onEdit: op => (op.type === 'definitionFrom' ? { status: 422, body: { error: { code: 'X', message: 'That name is taken' }, diagnostics: [] } } : undefined) });
        await menu('b');
        fireEvent.click(by('v2-menu-move'));
        expect(by('v2-move-owner')).toBeTruthy();
        fireEvent.click(by('v2-move-confirm'));
        await settle();
        expect(ops.at(-1)).toMatchObject({ type: 'move', id: 'b' });
        await menu('a');
        fireEvent.click(by('v2-menu-definition'));
        expect((by('v2-definition-name') as HTMLInputElement).value).toBe('A');
        fireEvent.click(by('v2-definition-confirm'));
        await settle();
        expect(ops.at(-1)).toEqual({ type: 'definitionFrom', id: 'a', name: 'A' });
        expect(screen.getByRole('dialog').textContent).toContain('That name is taken');
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        await menu('a');
        fireEvent.click(by('v2-menu-specialize'));
        await settle();
        fireEvent.change(by('v2-create-name'), { target: { value: 'fast' } });
        fireEvent.click(by('v2-create-confirm'));
        await settle();
        expect(ops.at(-1)).toMatchObject({ type: 'create', ownerId: 'p', kind: 'part', name: 'fast', fields: { specializes: [{ name: 'Car::a' }] } });
    });
});

describe('Add in the panel', () => {
    it('opens the dialog for a kind that has something to ask, and else makes it at once and selects its name', async () => {
        for (const asks of [true, false]) {
            const own = formOf('p', [{ id: 'm', title: 'Parts', open: true, fields: [item('parts', 'members', [], { add: ['part'] })] }]);
            const { ops, store } = await setup({ form: id => (id === null ? (asks ? draft : formOf('', [])) : id === 'p' ? own : undefined) });
            render(<FormView form={own} store={store} onSet={async () => null} />);
            fireEvent.click(by('v2-members-parts-add'));
            await settle();
            if (asks) {
                expect(ops).toEqual([]);
                expect(by('v2-create-confirm')).toBeTruthy();
            } else {
                expect(ops).toEqual([{ type: 'create', ownerId: 'p', kind: 'part' }]);
                expect(store.getState().selectionId).toBe('n1');
            }
            cleanup();
        }
    });
});

describe('no notation is written by the UI', () => {
    it('groups several edits into one step and takes all back when one is refused', async () => {
        for (const refuse of [false, true]) {
            const { ops, store } = await setup({ onEdit: op => (refuse && op.kind === 'part-def' ? { status: 422, body: { error: { code: 'X', message: 'No' }, diagnostics: [] } } : undefined) });
            const before = store.getState().files;
            await act(async () => {
                await store.editAll([
                    () => ({ type: 'create', ownerId: null, kind: 'part', name: 'one' }),
                    made => ({ type: 'create', ownerId: made, kind: 'part-def', name: 'Two' }),
                ]);
            });
            expect(ops).toHaveLength(2);
            expect(ops[1]).toMatchObject({ ownerId: 'n1' });
            if (refuse) {
                expect(store.getState().files).toEqual(before);
                expect(store.getState().notice?.text).toBe('No');
                expect(store.getState().canUndo).toBe(false);
            } else {
                act(() => store.undo());
                expect(store.getState().files).toEqual(before);
                expect(store.getState().canUndo).toBe(false);
            }
        }
    });

    it('puts advice about the panel in place of advice about the text', async () => {
        const { store } = await setup({ onEdit: () => ({ status: 422, body: { error: { code: 'X', message: 'No', fix: 'Check the values, or edit the text of the file directly.' }, diagnostics: [] } }) });
        await act(async () => { await store.edit({ type: 'rename', id: 'a', name: 'z' }); });
        expect(store.getState().notice?.fix).toContain('Properties panel');
    });
});
