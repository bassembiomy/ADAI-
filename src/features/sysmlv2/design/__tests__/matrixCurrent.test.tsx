// @vitest-environment jsdom
/** A verdict must belong to the text and the design values shown: while the kernel has not answered, it is CHECKING. */
import React from 'react';
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { KernelClient } from '../../client/kernelClient';
import type { MatrixResult, Verdict } from '../../client/types';
import { createDefaultSysmlV2Project } from '../../project/types';
import type { SysmlV2HostProps } from '../../project/host';
import { createModelStore, useSysmlV2Model } from '../../ui/store';
import { MatrixPanel } from '../../ui/panels/MatrixPanel';

afterEach(cleanup);

const answer = (verdict: Verdict): MatrixResult => ({
    cases: [], rows: [{ requirementId: 'r', reqId: 'R-1', name: 'massReq', statement: '', satisfiedBy: [], verifiedBy: [], derivedFrom: [], refinedBy: [], allocatedTo: [], verdict, cells: [] }],
});

function setup() {
    const asked: { resolve: (verdict: Verdict) => void; reject: (error: Error) => void }[] = [];
    const client = {
        refreshStatus: async () => ({ state: 'ready' }), kinds: async () => [], quantities: async () => [], analyze: async () => ({ elements: [], diagnostics: [] }),
        edit: async (_files: unknown, op: { text: string }) => ({ files: [{ path: 'model.sysml', text: op.text }], elements: [], diagnostics: [] }),
        matrix: () => new Promise<MatrixResult>((resolve, reject) => { asked.push({ resolve: verdict => resolve(answer(verdict)), reject }); }),
    } as unknown as KernelClient;
    const store = createModelStore(client, { debounceMs: 0, tools: { request: async () => ({ ok: true }) } });
    let project = createDefaultSysmlV2Project();
    const host = (): SysmlV2HostProps => ({
        project, onProjectChange: update => { project = update(project); }, openStateMachine() {},
        runtime: { tickMs: 100, openWorkspace() {}, xbridgesModels: () => [], vlabModels: () => [] },
    });
    function Panel() {
        useSysmlV2Model(host(), store);
        return <MatrixPanel host={host()} store={store} />;
    }
    const view = render(<Panel />);
    const settle = () => act(() => new Promise<void>(done => setTimeout(done, 5)));
    const edit = async (text: string) => {
        project = { ...project, files: [{ path: 'model.sysml', text }] };
        view.rerender(<Panel />);
        await settle();
    };
    /** An edit made in this editor, as against `edit`, which opens other text. */
    const change = async (text: string) => {
        await act(async () => { await store.edit({ type: 'replaceText', file: 'model.sysml', text }); });
        view.rerender(<Panel />);
        await settle();
    };
    return { asked, edit, change, settle };
}
const verdict = () => screen.getByTestId('v2-verdict-R-1').textContent;

describe('matrix verdicts and the model they belong to', () => {
    for (const [name, text] of [['without a design link', ''], ['with a design link', '// DesignSource ']]) {
        it(`${name}: no verdict of an older text stays, not while waiting and not after a failure`, async () => {
            const w = setup();
            await w.edit(`${text}one`);
            await act(async () => w.asked.at(-1)!.resolve('true'));
            // With a link the store asks for the designs first, then for the verdicts.
            if (text) await act(async () => w.asked.at(-1)!.resolve('true'));
            await w.settle();
            expect(verdict()).toBe('TRUE');
            await w.change(`${text}two`);
            expect(verdict()).toBe('CHECKING');
            expect((screen.getByTestId('v2-matrix-csv') as HTMLButtonElement).disabled).toBe(true);
            fireEvent.click(screen.getByLabelText('Satisfied by of R-1'));
            expect(screen.getByTestId('v2-row-checking').textContent).toContain('CHECKING');
            await act(async () => w.asked.at(-1)!.reject(new Error('it stopped')));
            await w.settle();
            expect(screen.queryByText('TRUE')).toBeNull();
            expect((screen.getByTestId('v2-matrix-csv') as HTMLButtonElement).disabled).toBe(true);
            expect(document.body.textContent).toContain('it stopped');
        });
    }
});
