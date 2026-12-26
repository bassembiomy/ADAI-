// @vitest-environment jsdom
/** The panels against the real Java kernel: what they write must be accepted and give the kernel's verdicts. */
import { existsSync } from 'node:fs';
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { kernelJar, startKernel, type KernelHandle } from '../../kernel/kernelTestClient';
import { createKernelClient, type KernelTransport } from '../../client/kernelClient';
import { createDefaultSysmlV2Project, type SysmlV2Project } from '../../project/types';
import type { SysmlV2HostProps } from '../../project/host';
import { SysmlV2Explorer, SysmlV2Workspace, createModelStore, type ModelStore } from '..';
import { BEGIN } from '../chartText';

const xbNode = (id: string, type: string, params: object) => ({ id, type: 'xbridgesBlock', position: { x: 0, y: 0 }, data: { id, type, params } });
const runtime: SysmlV2HostProps['runtime'] = {
    tickMs: 100, openWorkspace() {}, vlabModels: () => [],
    xbridgesModels: () => [{
        id: 'main', name: 'Main', nodes: [xbNode('c1', 'Constant', { value: 5 }), xbNode('i1', 'INTEGRATOR_CONTINUOUS', { initial_condition: 2 })],
        edges: [{ id: 'e1', source: 'c1', sourceHandle: 'out', target: 'i1', targetHandle: 'u' }],
    }],
};
const text = `package M {
	private import ScalarValues::*;
	package Design {
		part def Tank { attribute size : Real = 5.0; }
		part tank : Tank;
	}
	requirement <'R-1'> level { doc /* The level shall not exceed the limit. */ attribute y : Real; require constraint { y <= 60.0 } }
	package Verification {
	}
}
`;

let project: SysmlV2Project;
let setProject: (update: (p: SysmlV2Project) => SysmlV2Project) => void;
function App({ store, initial }: { store: ModelStore; initial: SysmlV2Project }) {
    const [value, setValue] = useState(initial);
    project = value;
    setProject = setValue;
    const host: SysmlV2HostProps = { project: value, onProjectChange: setValue, openStateMachine: () => {}, runtime };
    return <><SysmlV2Explorer {...host} store={store} /><SysmlV2Workspace {...host} store={store} /></>;
}

describe.skipIf(!existsSync(kernelJar))('panels with the real kernel', () => {
    let kernel: KernelHandle;
    let store: ModelStore;
    beforeAll(async () => {
        (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
        (globalThis as any).DOMMatrixReadOnly = class { m22 = 1; constructor() {} };
        kernel = await startKernel();
    }, 90_000);
    afterAll(async () => { await kernel?.stop(); });
    afterEach(cleanup);

    async function open(source = text) {
        const transport: KernelTransport = {
            status: async () => ({ state: 'ready' }),
            request: async (method, route, body) => {
                const reply = await kernel.call(method, route, body);
                return { status: reply.status, body: reply.body, link: reply.headers.get('link') };
            },
        };
        store = createModelStore(createKernelClient(transport), { debounceMs: 0 });
        render(<App store={store} initial={{ ...createDefaultSysmlV2Project(), files: [{ path: 'model.sysml', text: source }] }} />);
        await waitFor(() => expect(store.getState().analyzed).toBe(true), { timeout: 20_000 });
    }
    const choose = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
    const verdict = () => screen.getByTestId('v2-verdict-R-1').textContent;

    it('attaches a requirement to a signal, runs it and marks the result stale after a change', async () => {
        await open();
        fireEvent.click(screen.getByTestId('v2-tab-matrix'));
        await waitFor(() => expect(verdict()).toBe('UNDETERMINED'), { timeout: 10_000 });
        fireEvent.click(screen.getByTestId('v2-matrix-attach'));
        choose('v2-wizard-signal', 'i1.y');
        choose('v2-wizard-stop', '1');
        choose('v2-wizard-name', 'LevelTest');
        fireEvent.click(screen.getByTestId('v2-wizard-confirm'));
        await waitFor(() => expect(screen.queryByTestId('v2-wizard-confirm')).toBeNull(), { timeout: 10_000 });
        expect(store.getState().diagnostics.filter(item => item.severity === 'error')).toEqual([]);
        expect(project.files[0].text).toContain('toolName = "X-Bridges"');
        await waitFor(() => expect(screen.getByRole('columnheader', { name: /LevelTest/ })).toBeTruthy(), { timeout: 10_000 });
        fireEvent.click(screen.getByTestId('v2-matrix-run'));
        await waitFor(() => expect(verdict()).toBe('TRUE'), { timeout: 20_000 });
        fireEvent.click(screen.getByRole('button', { name: 'R-1 by LevelTest' }));
        expect(screen.getByTestId('v2-matrix-detail').textContent).toContain('max(i1.y)');
        setProject(current => ({ ...current, files: [{ path: 'model.sysml', text: current.files[0].text.replace('y <= 60.0', 'y <= 1.0') }] }));
        await waitFor(() => expect(screen.getByTestId('v2-matrix-stale')).toBeTruthy());
        await waitFor(() => expect(verdict()).toBe('STALE'), { timeout: 10_000 });
        fireEvent.click(screen.getByTestId('v2-matrix-run'));
        await waitFor(() => expect(verdict()).toBe('FALSE'), { timeout: 20_000 });
    }, 60_000);

    it('creates satisfy from a matrix cell and shows it in the thread', async () => {
        await open();
        fireEvent.click(screen.getByTestId('v2-tab-matrix'));
        fireEvent.click(await screen.findByRole('button', { name: 'Satisfied by of R-1' }, { timeout: 10_000 }));
        const option = within(screen.getByTestId('v2-satisfy-element')).getByRole('option', { name: /tank$/ }) as HTMLOptionElement;
        choose('v2-satisfy-element', option.value);
        fireEvent.click(screen.getByTestId('v2-create-satisfy-link'));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Satisfied by of R-1' }).textContent).toBe('tank'), { timeout: 10_000 });
        fireEvent.click(screen.getByTestId('v2-tab-thread'));
        const level = store.getState().elements.find(item => item.name === 'level')!;
        choose('v2-impact-element', level.id);
        await waitFor(() => expect(screen.getByTestId('v2-impact-list').textContent).toContain('tank'), { timeout: 10_000 });
    }, 60_000);

    it('commits, compares, branches, reports merge conflicts and restores', async () => {
        await open();
        fireEvent.click(screen.getByTestId('v2-tab-cm'));
        choose('v2-cm-name', 'Plant');
        fireEvent.click(screen.getByTestId('v2-cm-create'));
        await waitFor(() => expect(screen.getByTestId('v2-cm-history').textContent).toContain('Initial version'), { timeout: 20_000 });
        expect((project.repository as any).bundle).toBeTruthy();
        const main = (project.repository as any).branchId;
        const original = project.files[0].text;
        const change = async (size: string) => {
            setProject(current => ({ ...current, files: [{ path: 'model.sysml', text: original.replace('= 5.0', `= ${size}`) }] }));
            await waitFor(() => expect(store.getState().files[0].text).toContain(`= ${size}`));
        };
        const commit = async (description: string) => {
            choose('v2-cm-description', description);
            await waitFor(() => expect((screen.getByTestId('v2-cm-commit') as HTMLButtonElement).disabled).toBe(false), { timeout: 10_000 });
            fireEvent.click(screen.getByTestId('v2-cm-commit'));
            await waitFor(() => expect(screen.getByTestId('v2-cm-history').textContent).toContain(description), { timeout: 20_000 });
        };
        await waitFor(() => expect((screen.getByTestId('v2-cm-merge-source') as HTMLSelectElement).disabled).toBe(false));
        choose('v2-cm-branch-name', 'dev');
        await waitFor(() => expect((screen.getByTestId('v2-cm-branch-create') as HTMLButtonElement).disabled).toBe(false), { timeout: 10_000 });
        fireEvent.click(screen.getByTestId('v2-cm-branch-create'));
        await waitFor(() => expect((project.repository as any).branchId).not.toBe(main), { timeout: 5000 });
        const dev = (project.repository as any).branchId;
        await change('7.0');
        await commit('dev size');
        choose('v2-cm-branch', main);
        await waitFor(() => expect(project.files[0].text).toBe(original), { timeout: 10_000 });
        await change('8.0');
        await commit('main size');
        choose('v2-cm-merge-source', dev);
        await waitFor(() => expect((screen.getByTestId('v2-cm-merge') as HTMLButtonElement).disabled).toBe(false), { timeout: 10_000 });
        fireEvent.click(screen.getByTestId('v2-cm-merge'));
        await waitFor(() => expect(screen.getByTestId('v2-cm-conflicts').textContent).toContain('model.sysml'), { timeout: 8_000 });
        const history = within(screen.getByTestId('v2-cm-history'));
        const row = history.getByText('Initial version').closest('tr')!;
        fireEvent.click(within(row).getByRole('button', { name: 'Restore' }));
        await waitFor(() => expect(project.files[0].text).toBe(original), { timeout: 10_000 });
        const ids = [...(screen.getByTestId('v2-cm-base') as HTMLSelectElement).options].map(option => option.value).filter(Boolean);
        choose('v2-cm-base', ids[ids.length - 1]);
        choose('v2-cm-compare', ids[0]);
        fireEvent.click(screen.getByTestId('v2-cm-diff'));
        await waitFor(() => expect(screen.getByTestId('v2-cm-differences').textContent).toContain('changed'), { timeout: 10_000 });
    }, 90_000);

    it('writes the native chart into the state def once, keeping its link', async () => {
        await open('package M {\n\tstate def C {\n\t\tmetadata ADIA::NativeStateMachine { id = "c-1"; }\n\t\t// kept\n\t}\n}\n');
        const state = (id: string, name: string, extra: object = {}) => ({ id, name, parentId: null, entry: '', during: '', exit: '', autostart: false, ...extra });
        const chart = {
            states: [state('a', 'Off', { autostart: true, entry: 'x = 0;' }), state('b', 'On'), state('c', 'Warm up', { parentId: 'b', autostart: true })],
            junctions: [],
            transitions: [{ id: 't', sourceId: 'a', targetId: 'c', condition: 'x > 1', action: 'y = 2; /* c */', afterTicks: null, type: 'condition', order: 0, hasControlPoint: false }],
        };
        setProject(current => ({ ...current, stateMachines: { 'c-1': chart } }));
        await waitFor(() => expect(project.files[0].text).toContain(BEGIN), { timeout: 20_000 });
        const written = project.files[0].text;
        expect(written).toContain('entry; then Off;');
        expect(written).toContain("transition first Off then On.'Warm up'");
        expect(written).toContain('// kept');
        expect(written).toContain('metadata ADIA::NativeStateMachine { id = "c-1"; }');
        expect(store.getState().diagnostics.filter(item => item.severity === 'error')).toEqual([]);
        expect(store.getState().canUndo).toBe(false);
        await new Promise(resolve => setTimeout(resolve, 2000));
        expect(project.files[0].text).toBe(written);
    }, 40_000);
});
