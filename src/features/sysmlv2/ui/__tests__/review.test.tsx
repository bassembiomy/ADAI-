// @vitest-environment jsdom
/** One test per defect of the independent review (package U5). */
import { existsSync } from 'node:fs';
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { kernelJar, startKernel, type KernelHandle } from '../../kernel/kernelTestClient';
import { createKernelClient, type KernelTransport } from '../../client/kernelClient';
import { createDefaultSysmlV2Project, type SysmlV2Project } from '../../project/types';
import type { SysmlV2HostProps } from '../../project/host';
import { canvasModels } from '../../project/canvasModels';
import { unappliedPaths } from '../../project/drafts';
import { verificationSignature } from '../../verification/evidence';
import { SysmlV2Explorer, SysmlV2Workspace, createModelStore, type ModelStore } from '..';
import { fakeKernel } from './fakeKernel';

beforeAll(() => {
    (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    (globalThis as any).DOMMatrixReadOnly = class { m22 = 1; constructor() {} };
});
afterEach(cleanup);

const xbNode = (id: string, type: string, params: object) => ({ id, type: 'xbridgesBlock', position: { x: 0, y: 0 }, data: { id, type, params } });
const canvas = (value: number) => ({
    nodes: [xbNode('c1', 'Constant', { value }), xbNode('i1', 'INTEGRATOR_CONTINUOUS', { initial_condition: 2 })],
    edges: [{ id: 'e1', source: 'c1', sourceHandle: 'out', target: 'i1', targetHandle: 'u' }],
});

describe('simulation model ids', () => {
    const files = [
        { id: 'default_xbridges', name: 'Main X-Bridges', type: 'xbridges', data: { globalXBridgesNodes: [{ id: 'main-saved' }], globalXBridgesEdges: [] } },
        { id: 'x2', name: 'Second', type: 'xbridges', data: { globalXBridgesNodes: [{ id: 'second-saved' }], globalXBridgesEdges: [] } },
        { id: 'default_sm', name: 'SM', type: 'statemachine', data: {} },
    ];
    const live = { globalXBridgesNodes: [{ id: 'live' }], globalXBridgesEdges: [] };
    const first = (models: { id: string; nodes: any[] }[]) => Object.fromEntries(models.map(m => [m.id, m.nodes[0].id]));

    it('gives every file a stable id and main always means the main file', () => {
        expect(first(canvasModels('xbridges', files, 'default_sm', live))).toEqual({ main: 'main-saved', x2: 'second-saved' });
        expect(first(canvasModels('xbridges', files, 'x2', live))).toEqual({ main: 'main-saved', x2: 'live' });
        expect(first(canvasModels('xbridges', files, 'default_xbridges', live))).toEqual({ main: 'live', x2: 'second-saved' });
    });
    it('never guesses a main model when the main file is gone', () => {
        expect(canvasModels('xbridges', files.slice(1), 'default_sm', live).map(m => m.id)).toEqual(['x2']);
    });
});

describe('evidence signature', () => {
    const of = (nodes: any[], simulation?: unknown) => verificationSignature([], {
        tickMs: 10, openWorkspace() {}, vlabModels: () => [], xbridgesModels: () => [{ id: 'main', name: 'm', nodes, edges: [], simulation }],
    }, {});
    const node = xbNode('p', 'PWM', { width: 1 });
    it('changes with block parameters and solver settings, not with the layout', () => {
        expect(of([{ ...node, position: { x: 9, y: 9 }, selected: true, width: 100 }])).toBe(of([node]));
        expect(of([xbNode('p', 'PWM', { width: 2 })])).not.toBe(of([node]));
        expect(of([node], { solver: 'rk4' })).not.toBe(of([node], { solver: 'euler' }));
    });
});

describe('queued edits', () => {
    function slow() {
        const fake = fakeKernel();
        let release = () => {};
        const gate = new Promise<void>(resolve => { release = resolve; });
        const edit = fake.client.edit.bind(fake.client);
        let first = true;
        fake.client.edit = async (files, op) => { if (first) { first = false; await gate; } return edit(files, op); };
        const store = createModelStore(fake.client, { debounceMs: 0 });
        let project = createDefaultSysmlV2Project();
        const host = (): SysmlV2HostProps => ({
            project, onProjectChange: update => { project = update(project); store.sync(host()); },
            openStateMachine() {}, runtime: { tickMs: 10, xbridgesModels: () => [], vlabModels: () => [], openWorkspace() {} },
        });
        store.sync(host());
        return { ...fake, store, release, host, project: () => project, open: (next: SysmlV2Project) => { project = next; store.sync(host()); } };
    }

    it('a queued whole-text replacement does not erase an edit accepted meanwhile', async () => {
        const t = slow();
        const create = t.store.edit({ type: 'create', ownerId: 'p', kind: 'part-def', name: 'Pump' });
        const replace = t.store.edit({ type: 'replaceText', file: 'model.sysml', text: 'package Mine {}' });
        t.release();
        await create;
        expect(await replace).toBeNull();
        expect(t.project().files[0].text).toContain('part-def Pump');
        expect(t.store.getState().notice?.text).toMatch(/changed/i);
    });

    it('a queued edit of one project is never written into the next one', async () => {
        const t = slow();
        const create = t.store.edit({ type: 'create', ownerId: 'p', kind: 'part-def', name: 'Pump' });
        const replace = t.store.edit({ type: 'replaceText', file: 'model.sysml', text: 'package FromA {}' });
        const other = { ...createDefaultSysmlV2Project(), files: [{ path: 'model.sysml', text: 'package B {}' }] };
        t.open(other);
        t.release();
        await create;
        expect(await replace).toBeNull();
        expect(t.project().files[0].text).toBe('package B {}');
    });
});

const toolModel = `package M {
	private import ScalarValues::*;
	package Design { part def Tank; part tank : Tank; }
	requirement <'R-1'> level { doc /* The level shall not exceed the limit. */ attribute y : Real; require constraint { y <= 60.0 } }
	verification def T {
		metadata AnalysisTooling::ToolExecution { toolName = "X-Bridges"; uri = "adia://xbridges/main"; }
		attribute m : Real = 1.0 { metadata AnalysisTooling::ToolVariable { name = "i1.y"; } metadata ADIA::Measure { kind = ADIA::MeasureKind::max; stopTime = 1.0; } }
		objective { verify level { :>> y = m; } }
	}
}
`;

let project: SysmlV2Project;
let setProject: (update: (p: SysmlV2Project) => SysmlV2Project) => void;
let setGain: (value: number) => void;
function App({ store, initial }: { store: ModelStore; initial: SysmlV2Project }) {
    const [value, setValue] = useState(initial);
    const [gain, set] = useState(5);
    project = value;
    setProject = setValue;
    setGain = set;
    const host: SysmlV2HostProps = {
        project: value, onProjectChange: setValue, openStateMachine: () => {},
        runtime: { tickMs: 100, openWorkspace() {}, vlabModels: () => [], xbridgesModels: () => [{ id: 'main', name: 'Main', ...canvas(gain) }] },
    };
    return <><SysmlV2Explorer {...host} store={store} /><SysmlV2Workspace {...host} store={store} /></>;
}

describe.skipIf(!existsSync(kernelJar))('review findings against the real kernel', () => {
    let kernel: KernelHandle;
    let store: ModelStore;
    /** What was sent with each commit, returned with its files as the kernel contract says. */
    const attachments = new Map<string, unknown>();
    beforeAll(async () => { kernel = await startKernel(); }, 90_000);
    afterAll(async () => { await kernel?.stop(); });

    const transport: KernelTransport = {
        status: async () => ({ state: 'ready' }),
        request: async (method, route, body) => {
            const reply = await kernel.call(method, route, body);
            const sent = (body as { attachments?: unknown } | undefined)?.attachments;
            if (method === 'POST' && /\/adia\/v1\/projects\/[^/]+\/commits$/.test(route) && sent) attachments.set((reply.body as any)['@id'], structuredClone(sent));
            const files = /\/commits\/([^/]+)\/files$/.exec(route);
            const added = files && attachments.get(decodeURIComponent(files[1]));
            return { status: reply.status, body: added ? { ...(reply.body as object), attachments: added } : reply.body, link: reply.headers.get('link') };
        },
    };
    async function open(source: string, extra: Partial<SysmlV2Project> = {}) {
        store = createModelStore(createKernelClient(transport), { debounceMs: 0 });
        render(<App store={store} initial={{ ...createDefaultSysmlV2Project(), files: [{ path: 'model.sysml', text: source }], ...extra }} />);
        await waitFor(() => expect(store.getState().analyzed).toBe(true), { timeout: 20_000 });
    }
    const choose = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
    const verdict = () => screen.getByTestId('v2-verdict-R-1').textContent;
    const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));
    const enabled = (testId: string) => waitFor(() => expect((screen.getByTestId(testId) as HTMLButtonElement).disabled).toBe(false), { timeout: 10_000 });

    it('never shows a TRUE from nominal values, and shows old verdicts as stale', async () => {
        await open(toolModel);
        click('v2-tab-matrix');
        await waitFor(() => expect(screen.getByRole('columnheader', { name: /^T/ })).toBeTruthy(), { timeout: 10_000 });
        expect(verdict()).toBe('UNDETERMINED');
        click('v2-matrix-run');
        await waitFor(() => expect(verdict()).toBe('TRUE'), { timeout: 20_000 });
        setGain(500);
        await waitFor(() => expect(screen.getByTestId('v2-matrix-stale')).toBeTruthy());
        expect(verdict()).toBe('STALE');
        const cell = screen.getByRole('button', { name: 'R-1 by T' });
        expect(cell.textContent).toMatch(/STALE.*was TRUE/);
        fireEvent.click(cell);
        expect(screen.getByTestId('v2-matrix-detail').querySelector('.v2-verdict-true')).toBeNull();
        setProject(p => ({ ...p, files: [{ path: 'model.sysml', text: p.files[0].text.replace('<= 60.0', '<= 70.0') }] }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'R-1 by T' }).textContent).toMatch(/STALE/), { timeout: 10_000 });
        // Until the kernel has answered for the new text the badge reads CHECKING.
        await waitFor(() => expect(verdict()).toBe('STALE'), { timeout: 10_000 });
    }, 60_000);

    it('says that no design element claims a requirement, and why a row is undetermined', async () => {
        await open(`package M {
	private import ScalarValues::*;
	requirement <'R-1'> r { doc /* It shall. */ attribute y : Real; require constraint { y <= 1.0 } }
	requirement <'R-2'> s { doc /* It shall. */ }
	verification def T { objective { verify r; } }
}
`);
        click('v2-tab-matrix');
        await waitFor(() => expect(screen.getByRole('columnheader', { name: /^T/ })).toBeTruthy(), { timeout: 10_000 });
        const unclaimed = screen.getByRole('button', { name: 'Satisfied by of R-1' });
        expect(unclaimed.textContent).toBe('not claimed');
        expect(unclaimed.querySelector('span')!.title).toMatch(/satisfy relationship/);
        const kernel: any = await store.client.matrix(store.getState().files);
        const cell = kernel.rows[0].cells[0];
        const said = [cell.message, ...cell.constraints.map((item: any) => item.message)].filter(Boolean)[0];
        expect(said).toBeTruthy();
        expect(screen.getByTestId('v2-verdict-R-1').title).toContain(said);
        expect(screen.getByTestId('v2-verdict-R-2').title).toBe('No verification case verifies this requirement.');
        fireEvent.click(unclaimed);
        expect(screen.getByTestId('v2-row-reason').textContent).toContain(said);
    }, 60_000);

    it('shows only the evidence of the opened row when a constraint is judged once per use', async () => {
        const logged = vi.spyOn(console, 'error');
        await open(`package M {
	private import ScalarValues::*;
	requirement def Limit { attribute m : Real = 2.0; require constraint { m <= 1.0 } }
	requirement <'R-1'> twice { requirement x : Limit; requirement y : Limit; }
	requirement <'R-2'> other { attribute n : Real = 1.0; require constraint { n <= 5.0 } }
	verification def T { objective { verify twice; verify other; } objective again { verify twice; } }
}
`);
        click('v2-tab-matrix');
        await waitFor(() => expect(screen.getByRole('columnheader', { name: /^T/ })).toBeTruthy(), { timeout: 10_000 });
        const detail = () => screen.getByTestId('v2-matrix-detail');
        fireEvent.click(screen.getByRole('button', { name: 'R-1 by T' }));
        expect(detail().querySelectorAll('.v2-constraint').length).toBeGreaterThan(1);
        expect(detail().textContent).toContain('m <= 1.0');
        fireEvent.click(screen.getByRole('button', { name: 'R-2 by T' }));
        expect(detail().querySelectorAll('.v2-constraint').length).toBe(1);
        expect(detail().textContent).not.toContain('m <= 1.0');
        expect(logged.mock.calls.filter(call => /same key/.test(String(call[0])))).toEqual([]);
        logged.mockRestore();
    }, 60_000);

    it('keeps unapplied text per file and marks it', async () => {
        await open('package M {}\n', { files: [{ path: 'model.sysml', text: 'package M {}\n' }, { path: 'b.sysml', text: 'package B {}\n' }] });
        const editor = () => screen.getByTestId('v2-text-editor') as HTMLTextAreaElement;
        click('v2-tab-text');
        fireEvent.change(editor(), { target: { value: 'package Draft {}' } });
        expect(unappliedPaths()).toEqual(['model.sysml']);
        fireEvent.click(screen.getByRole('button', { name: /b\.sysml/ }));
        expect(editor().value).toBe('package B {}\n');
        expect(screen.getByRole('button', { name: /model\.sysml.*unapplied/ })).toBeTruthy();
        click('v2-tab-diagram');
        click('v2-tab-text');
        fireEvent.click(screen.getByRole('button', { name: /model\.sysml/ }));
        expect(editor().value).toBe('package Draft {}');
        setProject(() => createDefaultSysmlV2Project());
        await waitFor(() => expect(unappliedPaths()).toEqual([]));
        expect(editor().value).not.toContain('Draft');
    }, 40_000);

    const repo = 'package M {\n\tattribute size = 1;\n\tstate def C {\n\t\tmetadata ADIA::NativeStateMachine { id = "c-1"; }\n\t}\n}\n';
    const chart = (name: string) => ({
        states: [{ id: 'a', name, parentId: null, entry: '', during: '', exit: '', autostart: true }], junctions: [], transitions: [],
    });
    async function createRepository() {
        click('v2-tab-cm');
        choose('v2-cm-name', 'Plant');
        click('v2-cm-create');
        await waitFor(() => expect(screen.getByTestId('v2-cm-history').textContent).toContain('Initial version'), { timeout: 20_000 });
    }
    async function commit(description: string) {
        choose('v2-cm-description', description);
        await enabled('v2-cm-commit');
        click('v2-cm-commit');
        await waitFor(() => expect(screen.getByTestId('v2-cm-history').textContent).toContain(description), { timeout: 20_000 });
        await enabled('v2-cm-branch');
    }

    it('commits charts and layouts and restores them with the text', async () => {
        await open(repo, { stateMachines: { 'c-1': chart('Off') }, layouts: { __overview__: { x: { x: 1, y: 2 } } } });
        await waitFor(() => expect(project.files[0].text).toContain('Off'), { timeout: 20_000 });
        await createRepository();
        const first = project.files[0].text;
        setProject(p => ({ ...p, stateMachines: { 'c-1': chart('Running') }, layouts: { __overview__: { x: { x: 50, y: 60 } } } }));
        await waitFor(() => expect(project.files[0].text).toContain('Running'), { timeout: 20_000 });
        await commit('second');
        const row = within(screen.getByTestId('v2-cm-history')).getByText('Initial version').closest('tr')!;
        fireEvent.click(within(row).getByRole('button', { name: 'Restore' }));
        await waitFor(() => expect(project.files[0].text).toBe(first), { timeout: 10_000 });
        expect((project.stateMachines['c-1'] as any).states[0].name).toBe('Off');
        expect(project.layouts.__overview__.x).toEqual({ x: 1, y: 2 });
        await new Promise(resolve => setTimeout(resolve, 2000));
        expect(project.files[0].text).toBe(first);
        click('v2-undo');
        await waitFor(() => expect((project.stateMachines['c-1'] as any).states[0].name).toBe('Running'));
    }, 60_000);

    it('takes the newer history of the file, keeps the newer one of this computer, and keeps both when they differ', async () => {
        await open('package M {}\n');
        const client = createKernelClient(transport);
        const history = () => screen.getByTestId('v2-cm-history').textContent!;
        await createRepository();
        const older = project.repository as any;
        await commit('second');
        const newer = project.repository as any;
        const reload = async (state: any) => {
            setProject(p => ({ ...p, repository: structuredClone(state) }));
            click('v2-tab-diagram');
            click('v2-tab-cm');
        };
        await reload(older);
        await waitFor(() => expect(history()).toContain('second'), { timeout: 10_000 });
        const has = async (state: any) => ((await client.getBundle(state.projectId)) as any).commits.length;
        expect(await has(newer)).toBe(2);
        await waitFor(() => expect((project.repository as any).bundle.commits.length).toBe(2));
        // The kernel has only the old history; the file brings the new one.
        await client.deleteProject(older.projectId);
        await client.putBundle(older.projectId, older.bundle);
        await reload(newer);
        await waitFor(() => expect(history()).toContain('second'), { timeout: 10_000 });
        // Both have a commit the other lacks.
        await client.deleteProject(older.projectId);
        await client.putBundle(older.projectId, older.bundle);
        await client.commitFiles(older.projectId, { branchId: older.branchId, description: 'elsewhere', author: 'x', files: project.files });
        await reload(newer);
        await waitFor(() => expect(screen.getByTestId('v2-cm-imported').textContent).toContain('kept as branch main-imported'), { timeout: 10_000 });
        expect(history()).toContain('second');
        expect(history()).toContain('elsewhere');
        await waitFor(() => expect((project.repository as any).bundle.commits.length).toBe(3));
        expect((project.repository as any).branchId).not.toBe(older.branchId);
        await enabled('v2-cm-imported-merge');
        click('v2-cm-imported-merge');
        await waitFor(() => expect(screen.queryByTestId('v2-cm-imported')).toBeNull(), { timeout: 10_000 });
        await waitFor(() => expect((project.repository as any).branchId).toBe(older.branchId));
    }, 90_000);

    const size = () => Number(/size = (\d+)/.exec(project.files[0].text)![1]);
    const edit = async (value: number) => {
        setProject(p => ({ ...p, files: [{ path: 'model.sysml', text: p.files[0].text.replace(/size = \d+/, `size = ${value}`) }] }));
        await waitFor(() => expect(store.getState().files[0].text).toContain(`size = ${value}`));
    };
    const plain = 'package M {\n\tattribute size = 1;\n}\n';
    const state = () => project.repository as any;

    it('loads a merge into the open model, so the next commit keeps it', async () => {
        await open(plain);
        await createRepository();
        const main = state().branchId;
        choose('v2-cm-branch-name', 'dev');
        await enabled('v2-cm-branch-create');
        click('v2-cm-branch-create');
        await waitFor(() => expect(state().branchId).not.toBe(main), { timeout: 10_000 });
        const dev = state().branchId;
        await edit(7);
        await commit('dev size');
        choose('v2-cm-branch', main);
        await waitFor(() => expect(size()).toBe(1), { timeout: 10_000 });
        await enabled('v2-cm-branch');
        choose('v2-cm-merge-source', dev);
        await enabled('v2-cm-merge');
        click('v2-cm-merge');
        await waitFor(() => expect(size()).toBe(7), { timeout: 10_000 });
        await enabled('v2-cm-branch');
        await commit('after merge');
        expect(size()).toBe(7);
        expect(screen.queryByTestId('v2-cm-stale')).toBeNull();
    }, 90_000);

    it('undo past a branch switch or a merge puts the base back, so merged work cannot be dropped', async () => {
        await open(plain);
        const client = createKernelClient(transport);
        await createRepository();
        const main = state().branchId;
        const initial = state().baseCommitId;
        choose('v2-cm-branch-name', 'dev');
        await enabled('v2-cm-branch-create');
        click('v2-cm-branch-create');
        await waitFor(() => expect(state().branchId).not.toBe(main), { timeout: 10_000 });
        const dev = state().branchId;
        await edit(7);
        await commit('dev size');
        const devHead = state().baseCommitId;
        // An ordinary undo across a commit keeps the base: committing the old text is a normal next version.
        choose('v2-cm-branch', main);
        await waitFor(() => expect(size()).toBe(1), { timeout: 10_000 });
        await enabled('v2-cm-branch');
        act(() => store.undo());
        await waitFor(() => expect(size()).toBe(7));
        expect([state().branchId, state().baseCommitId]).toEqual([dev, devHead]);
        act(() => store.redo());
        await waitFor(() => expect(size()).toBe(1));
        expect([state().branchId, state().baseCommitId]).toEqual([main, initial]);

        choose('v2-cm-merge-source', dev);
        await enabled('v2-cm-merge');
        click('v2-cm-merge');
        await waitFor(() => expect(size()).toBe(7), { timeout: 10_000 });
        await enabled('v2-cm-branch');
        const merged = state().baseCommitId;
        act(() => store.undo());
        await waitFor(() => expect(size()).toBe(1));
        expect(state().baseCommitId).toBe(initial);
        choose('v2-cm-description', 'without the merge');
        await enabled('v2-cm-commit');
        click('v2-cm-commit');
        await waitFor(() => expect(screen.getByTestId('v2-cm-stale')).toBeTruthy(), { timeout: 10_000 });
        const head: any = await client.commitFilesOf(state().projectId, merged);
        expect(head.files[0].text).toContain('size = 7');
        act(() => store.redo());
        await waitFor(() => expect(size()).toBe(7));
        expect(state().baseCommitId).toBe(merged);
        await edit(8);
        await commit('after redo');
        expect(screen.queryByTestId('v2-cm-stale')).toBeNull();
    }, 90_000);

    it('refuses to commit over newer work, and offers a branch and a merge', async () => {
        await open(plain);
        const client = createKernelClient(transport);
        await createRepository();
        const { projectId, branchId } = state();
        await client.commitFiles(projectId, {
            branchId, baseCommitId: state().baseCommitId, description: 'elsewhere', author: 'x',
            files: [{ path: 'model.sysml', text: plain }, { path: 'other.sysml', text: 'package O {}\n' }],
        });
        await edit(9);
        choose('v2-cm-description', 'mine');
        await enabled('v2-cm-commit');
        click('v2-cm-commit');
        await waitFor(() => expect(screen.getByTestId('v2-cm-stale')).toBeTruthy(), { timeout: 10_000 });
        await enabled('v2-cm-aside');
        click('v2-cm-aside');
        await waitFor(() => expect(project.files.map(f => f.path).sort()).toEqual(['model.sysml', 'other.sysml']), { timeout: 20_000 });
        expect(size()).toBe(9);
        await waitFor(() => expect(screen.queryByTestId('v2-cm-stale')).toBeNull());
    }, 90_000);

    it('says an older project file is behind and loads the newest', async () => {
        await open(plain);
        await createRepository();
        const older = structuredClone(state());
        await edit(5);
        await commit('newer');
        click('v2-tab-diagram');
        setProject(p => ({ ...p, repository: older, files: [{ path: 'model.sysml', text: plain }] }));
        await waitFor(() => expect(store.getState().files[0].text).toBe(plain));
        click('v2-tab-cm');
        await waitFor(() => expect(screen.getByTestId('v2-cm-behind')).toBeTruthy(), { timeout: 10_000 });
        await enabled('v2-cm-load-newest');
        click('v2-cm-load-newest');
        await waitFor(() => expect(size()).toBe(5), { timeout: 10_000 });
        await waitFor(() => expect(screen.queryByTestId('v2-cm-behind')).toBeNull());
    }, 90_000);

    it('asks before committing while typed text is not applied', async () => {
        await open(plain);
        await createRepository();
        click('v2-tab-text');
        fireEvent.change(screen.getByTestId('v2-text-editor'), { target: { value: 'package Typed {}' } });
        click('v2-tab-cm');
        await waitFor(() => expect(screen.getByTestId('v2-cm-history')).toBeTruthy());
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
        choose('v2-cm-description', 'with a draft');
        await enabled('v2-cm-commit');
        click('v2-cm-commit');
        expect(confirm.mock.calls[0][0]).toMatch(/not been applied/);
        await new Promise(resolve => setTimeout(resolve, 500));
        expect(screen.getByTestId('v2-cm-history').textContent).not.toContain('with a draft');
        confirm.mockRestore();
    }, 60_000);

    it('keeps the chosen owner fit after a creation and offers part.port ends', async () => {
        await open(`package M {
	port def P;
	part def Battery { port out1 : P; }
	part def Motor { port inp : P; }
	part car { part bat : Battery; part motor : Motor; }
}
`);
        click('v2-create-partDef');
        fireEvent.change(screen.getByTestId('v2-create-name'), { target: { value: 'First' } });
        click('v2-create-confirm');
        await waitFor(() => expect(store.getState().elements.some(e => e.name === 'First')).toBe(true), { timeout: 10_000 });
        click('v2-create-part');
        const owner = () => screen.getByText('Owner').parentElement!.querySelector('select')!;
        expect(owner().selectedOptions[0].textContent).not.toContain('First');
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        click('v2-create-connection');
        const car = [...owner().options].find(o => o.textContent!.endsWith('car'))!;
        fireEvent.change(owner(), { target: { value: car.value } });
        await enabled('v2-create-source');
        const ends = [...(screen.getByTestId('v2-create-source') as HTMLSelectElement).options].map(o => o.value).filter(Boolean);
        expect(ends.slice(0, 4)).toEqual(['bat', 'bat.out1', 'motor', 'motor.inp']);
        // Neither a package nor a definition can be joined.
        expect(ends).not.toContain('M');
        expect(ends).not.toContain('M::Battery');
    }, 60_000);

    it('types the measured attribute like the requirement attribute and names the unit', async () => {
        await open(`package M {
	private import ISQ::*;
	private import SI::*;
	requirement <'R-1'> level { doc /* The mass shall not exceed the limit. */ attribute y : MassValue; require constraint { y <= 60 [kg] } }
	package Verification {}
}
`);
        click('v2-tab-matrix');
        await waitFor(() => expect(verdict()).toBe('UNDETERMINED'), { timeout: 10_000 });
        click('v2-matrix-attach');
        await waitFor(() => expect(screen.getByTestId('v2-wizard-unit').textContent).toMatch(/\bkg\b/));
        choose('v2-wizard-signal', 'i1.y');
        choose('v2-wizard-stop', '1');
        choose('v2-wizard-name', 'MassTest');
        click('v2-wizard-confirm');
        await waitFor(() => expect(screen.queryByTestId('v2-wizard-confirm')).toBeNull(), { timeout: 10_000 });
        expect(project.files[0].text).toMatch(/measured_y : ISQ::MassValue/);
        await enabled('v2-matrix-run');
        await waitFor(() => expect(screen.getByRole('columnheader', { name: /MassTest/ })).toBeTruthy(), { timeout: 10_000 });
        click('v2-matrix-run');
        await waitFor(() => expect(verdict()).toBe('TRUE'), { timeout: 20_000 });
    }, 60_000);

    it('offers the elements that suit the open view and shows its type', async () => {
        await open(`package M {
	state def S;
	view states : StandardViewDefinitions::StateTransitionView { expose S; }
}
`);
        expect(screen.getByTestId('v2-create-partDef')).toBeTruthy();
        expect(screen.queryByTestId('v2-view-type')).toBeNull();
        const id = store.getState().elements.find(item => item.name === 'states')!.id;
        choose('v2-view-select', id);
        expect(screen.getByTestId('v2-view-type').textContent).toContain('State Transition View');
        expect(screen.queryByTestId('v2-create-partDef')).toBeNull();
        expect(screen.getByTestId('v2-create-stateDef')).toBeTruthy();
        choose('v2-palette-group', 'all');
        expect(screen.getByTestId('v2-create-partDef')).toBeTruthy();
        choose('v2-view-select', '');
        expect(screen.getByTestId('v2-create-partDef')).toBeTruthy();
    }, 40_000);
});
