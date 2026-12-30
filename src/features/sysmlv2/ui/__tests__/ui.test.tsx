// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDefaultSysmlV2Project, type SysmlV2Project } from '../../project/types';
import type { SysmlV2HostProps } from '../../project/host';
import { SysmlV2Explorer, SysmlV2Workspace, createModelStore, type ModelStore } from '..';
import { KINDS, element, fakeKernel } from './fakeKernel';
import { relationOptions } from '../diagrams/relations';

beforeAll(() => {
    (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    (globalThis as any).DOMMatrixReadOnly = class { m22 = 1; constructor() {} };
});
afterEach(cleanup);

const opened = vi.fn();
let project: SysmlV2Project;
function App({ store }: { store: ModelStore }) {
    const [value, setValue] = useState(createDefaultSysmlV2Project);
    project = value;
    const host: SysmlV2HostProps = {
        project: value, onProjectChange: setValue, openStateMachine: opened,
        runtime: { tickMs: 10, xbridgesModels: () => [], vlabModels: () => [], openWorkspace: () => {} },
    };
    return <><SysmlV2Explorer {...host} store={store} /><SysmlV2Workspace {...host} store={store} /></>;
}

async function start(options: Parameters<typeof fakeKernel>[0] = {}) {
    const fake = fakeKernel(options);
    const store = createModelStore(fake.client, { debounceMs: 0 });
    render(<App store={store} />);
    if (!options.unavailable) await waitFor(() => expect(screen.getByTestId('v2-create-partDef')).toBeTruthy());
    return { ...fake, store };
}
const create = async (kind: string, name: string) => {
    fireEvent.click(screen.getByTestId(`v2-create-${kind}`));
    fireEvent.change(screen.getByTestId('v2-create-name'), { target: { value: name } });
    fireEvent.click(screen.getByTestId('v2-create-confirm'));
    await waitFor(() => expect(within(screen.getByTestId('v2-explorer')).getByText(name)).toBeTruthy());
};
const tree = () => within(screen.getByTestId('v2-explorer'));

describe('SysML v2 workspace', () => {
    it('always shows the areas', async () => {
        await start();
        for (const area of ['Structure', 'Behavior', 'Requirements', 'Analysis', 'Verification', 'Views & Viewpoints', 'Digital Thread']) {
            expect(tree().getByText(area)).toBeTruthy();
        }
        expect(screen.getByTestId('v2-kernel-status').textContent).toMatch(/ready/i);
    });

    it('creates through the kernel and stores only the returned text; undo restores it', async () => {
        const { ops } = await start();
        const before = project.files[0].text;
        await create('partDef', 'Pump');
        expect(ops[0]).toMatchObject({ type: 'create', kind: 'part-def', name: 'Pump' });
        expect(project.files[0].text).toContain('part-def Pump');
        expect(within(screen.getByTestId('v2-diagram')).getByText('«part def»')).toBeTruthy();
        fireEvent.click(screen.getByTestId('v2-tab-text'));
        expect((screen.getByTestId('v2-text-editor') as HTMLTextAreaElement).value).toContain('part-def Pump');
        fireEvent.click(screen.getByTestId('v2-undo'));
        expect(project.files[0].text).toBe(before);
    });

    it('shows a refusal and changes nothing', async () => {
        await start({ refuse: 'Name is not allowed here' });
        const before = project.files[0].text;
        fireEvent.click(screen.getByTestId('v2-create-partDef'));
        fireEvent.change(screen.getByTestId('v2-create-name'), { target: { value: 'X' } });
        fireEvent.click(screen.getByTestId('v2-create-confirm'));
        // While the dialog is open it says it, once; nothing behind it does.
        await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('Name is not allowed here'));
        expect(screen.getAllByText(/Name is not allowed here/)).toHaveLength(1);
        expect(screen.queryByTestId('v2-refusal')).toBeNull();
        expect(project.files[0].text).toBe(before);
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByText(/Name is not allowed here/)).toBeNull();
    });

    it('applies edited text with replaceText', async () => {
        const { ops } = await start();
        fireEvent.click(screen.getByTestId('v2-tab-text'));
        fireEvent.change(screen.getByTestId('v2-text-editor'), { target: { value: 'package Q {}' } });
        fireEvent.click(screen.getByTestId('v2-text-apply'));
        await waitFor(() => expect(project.files[0].text).toBe('package Q {}'));
        expect(ops.at(-1)).toEqual({ type: 'replaceText', file: 'model.sysml', text: 'package Q {}' });
    });

    it('links a state def to the state machine module only when that is chosen', async () => {
        const { ops } = await start();
        await create('stateDef', 'Controller');
        const before = ops.length;
        fireEvent.doubleClick(tree().getByText('Controller'));
        const choose = await screen.findByTestId('v2-choose-diagram');
        expect(ops.length).toBe(before);
        expect(opened).not.toHaveBeenCalled();
        fireEvent.click(within(choose).getByRole('menuitem', { name: /simulation and code/i }));
        await waitFor(() => expect(opened).toHaveBeenCalled());
        expect(ops.at(-1)).toMatchObject({ type: 'setMetadata', metadataType: 'ADIA::NativeStateMachine' });
        expect(opened.mock.calls[0][1]).toBe('Controller');
    });

    it('edits a selected element from the inspector', async () => {
        const { ops } = await start();
        await create('partDef', 'Pump');
        const inspector = within(screen.getByTestId('v2-inspector'));
        fireEvent.change(await inspector.findByTestId('v2-field-doc'), { target: { value: 'Moves water.' } });
        fireEvent.blur(inspector.getByTestId('v2-field-doc'));
        await waitFor(() => expect(ops.at(-1)).toMatchObject({ type: 'set', field: 'doc', value: 'Moves water.' }));
    });

    it('lists the references of a refused delete and forces only on request', async () => {
        const { ops } = await start();
        await create('partDef', 'Pump');
        fireEvent.keyDown(screen.getByRole('tree'), { key: 'Home' });
        fireEvent.contextMenu(tree().getByText('Pump'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
        await waitFor(() => expect(screen.getByRole('alertdialog').textContent).toContain('Model::user'));
        fireEvent.click(screen.getByTestId('v2-delete-force'));
        await waitFor(() => expect(ops.at(-1)).toMatchObject({ type: 'delete', force: true }));
    });

    it('offers only valid relationships for a drag', async () => {
        const byId = new Map([element('a', 'PartDefinition', 'A'), element('b', 'PartDefinition', 'B'), element('p', 'PartUsage', 'p')].map(item => [item.id, item]));
        const ids = (from: string, to: string) => relationOptions(byId.get(from)!, byId.get(to)!, KINDS, byId).map(option => option.id);
        expect(ids('a', 'b')).toEqual(['subclassification', 'own-part']);
        expect(ids('p', 'a')).toEqual(['typing', 'own-part']);
    });

    it('moves an element by dragging it onto a new owner in the tree', async () => {
        const { ops, setElements, store } = await start();
        setElements([element('p', 'Package', 'Model', { childIds: ['a', 'b'] }), element('a', 'PartDefinition', 'A', { ownerId: 'p' }), element('b', 'PartDefinition', 'B', { ownerId: 'p' })]);
        store.sync({ project: { ...project, files: [{ path: 'model.sysml', text: 'x' }] }, onProjectChange: () => {}, openStateMachine: opened, runtime: {} as any });
        await waitFor(() => expect(tree().getByText('A')).toBeTruthy());
        const data = new Map<string, string>();
        const dataTransfer = { setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? '' };
        fireEvent.dragStart(tree().getByText('A'), { dataTransfer });
        fireEvent.drop(tree().getByText('B'), { dataTransfer });
        await waitFor(() => expect(ops.at(-1)).toEqual({ type: 'move', id: 'a', ownerId: 'b' }));
    });

    it('renders only the visible rows of a large tree and follows the scroll', async () => {
        const fake = fakeKernel();
        fake.setElements(Array.from({ length: 3000 }, (_, i) => element(`e${i}`, 'PartDefinition', `Part${i}`)));
        render(<App store={createModelStore(fake.client, { debounceMs: 0 })} />);
        await waitFor(() => expect(tree().getByText('Part0')).toBeTruthy(), { timeout: 20_000 });
        expect(tree().getAllByRole('treeitem').length).toBeLessThan(80);
        expect(tree().queryByText('Part2000')).toBeNull();
        const list = screen.getByRole('tree');
        fireEvent.scroll(list, { target: { scrollTop: 2001 * 24 } });
        expect(tree().getByText('Part2000')).toBeTruthy();
    }, 30_000); // 3,000 elements in jsdom take seconds on a busy machine

    it('blocks with the reason when there is no kernel', async () => {
        const { store } = await start({ unavailable: true });
        await waitFor(() => expect(store.getState().status.state).toBe('unavailable'));
        expect(screen.getAllByTestId('v2-kernel-notice')[0].textContent).toContain('Java was not found.');
        expect(screen.queryByTestId('v2-diagram')).toBeNull();
        expect(screen.queryByTestId('v2-create-partDef')).toBeNull();
    });
});
