// @vitest-environment jsdom
/** The choice list of a definition field: how it opens, how it is walked and what it writes. */
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKernelClient } from '../../client/kernelClient';
import { createDefaultSysmlV2Project } from '../../project/types';
import type { SysmlV2HostProps } from '../../project/host';
import { createModelStore } from '../store';
import { TypePicker } from '../TypePicker';
import { element } from './fakeKernel';

const def = (id: string, type: string, name: string) => element(id, type, name, { ownerId: 'p', qualifiedName: `P::${name}` });
const names = Array.from({ length: 13 }, (_, i) => `Big${i}`);
const MODEL = [
    element('p', 'Package', 'P', { qualifiedName: 'P', childIds: ['mode', 'frame', 'flange', ...names] }),
    def('mode', 'AttributeDefinition', 'Mode'), def('frame', 'PartDefinition', 'Frame'), def('flange', 'PortDefinition', 'Flange'),
    ...names.map(name => def(name, 'ItemDefinition', name)),
];
const hit = (name: string) => element(name, 'PartDefinition', name, { isLibrary: true, qualifiedName: `Lib::${name}` });

let shelfReply: unknown;
let fail = false;
let searches: { q: string; answer: (names: string[]) => void }[] = [];
beforeEach(() => {
    shelfReply = { ok: false, code: 'NO_HOST' };
    fail = false;
    searches = [];
    vi.stubGlobal('fetch', async () => ({ json: async () => shelfReply }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function open({ value = '', metaclass = 'PartUsage', onKeyDown = () => {} }: { value?: string; metaclass?: string; onKeyDown?: (event: React.KeyboardEvent) => void } = {}) {
    const client = createKernelClient({
        status: async () => ({ state: 'ready', version: '1' }),
        request: async (_method, route) => {
            if (route === '/adia/v1/kinds') return { status: 200, body: [] };
            if (route === '/adia/v1/analyze') return { status: 200, body: { elements: MODEL, diagnostics: [] } };
            if (fail) return { status: 500, body: { error: { message: 'broken' } } };
            if (route.startsWith('/adia/v1/library/search')) {
                const q = new URL(route, 'http://k').searchParams.get('q')!;
                return new Promise(resolve => searches.push({ q, answer: found => resolve({ status: 200, body: { elements: found.map(hit) } }) }));
            }
            return { status: 200, body: { elements: [] } };
        },
    });
    const store = createModelStore(client, { debounceMs: 0 });
    store.sync({ project: { ...createDefaultSysmlV2Project(), files: [{ path: 'model.sysml', text: '' }] }, onProjectChange: () => {} } as unknown as SysmlV2HostProps);
    await store.connect();
    const commits: string[] = [];
    function Field() {
        const [current, setCurrent] = useState(value);
        return (
            <div onKeyDown={onKeyDown}>
                <TypePicker label="Defined by" testId="field" store={store} value={current} scope={MODEL[0]} metaclass={metaclass}
                    onCommit={name => { commits.push(name); setCurrent(name); }} />
            </div>
        );
    }
    render(<Field />);
    const input = screen.getByTestId('field') as HTMLInputElement;
    act(() => input.focus());
    return { input, commits };
}
const popup = () => screen.queryByTestId('v2-types');
const option = (name: string) => screen.queryByRole('option', { name });
const header = (title: string) => screen.getAllByTestId('v2-type-group').find(node => node.textContent!.includes(title))!;
const type = (input: HTMLInputElement, text: string) => fireEvent.change(input, { target: { value: text } });
const key = (input: HTMLInputElement, name: string) => fireEvent.keyDown(input, { key: name });

describe('TypePicker', () => {
    it('opens by the button and by ArrowDown, not on focus', async () => {
        const { input } = await open();
        expect(popup()).toBeNull();
        fireEvent.click(screen.getByTestId('field-open'));
        await waitFor(() => expect(option('Frame')).toBeTruthy());
        fireEvent.click(screen.getByTestId('field-open'));
        expect(popup()).toBeNull();
        key(input, 'ArrowDown');
        expect(popup()).toBeTruthy();
    });
    it('folds groups and keeps long ones closed until something is typed', async () => {
        const { input } = await open({ metaclass: 'ItemUsage' });
        key(input, 'ArrowDown');
        await waitFor(() => expect(header('P')).toBeTruthy());
        expect(header('P').getAttribute('aria-expanded')).toBe('false');
        expect(screen.queryAllByRole('option')).toHaveLength(0);
        fireEvent.click(header('P'));
        expect(option('Big0')).toBeTruthy();
        fireEvent.click(header('P'));
        expect(option('Big0')).toBeNull();
        type(input, 'big');
        expect(header('P').getAttribute('aria-expanded')).toBe('true');
    });
    it('is walked with the arrows; Enter takes the marked choice', async () => {
        const { input, commits } = await open();
        type(input, 'fr');
        await waitFor(() => expect(option('Frame')).toBeTruthy());
        key(input, 'ArrowDown');
        expect(option('Frame')!.getAttribute('aria-selected')).toBe('true');
        key(input, 'Enter');
        expect(popup()).toBeNull();
        expect(commits).toEqual(['Frame']);
        fireEvent.blur(input);
        expect(commits).toEqual(['Frame']);
    });
    it('commits the typed text when nothing is marked', async () => {
        const { input, commits } = await open();
        type(input, 'Elsewhere::Thing');
        key(input, 'Enter');
        expect(popup()).toBeNull();
        expect(commits).toEqual(['Elsewhere::Thing']);
    });
    it('closes only the popup on Escape', async () => {
        const outer = vi.fn();
        const { input } = await open({ onKeyDown: outer });
        key(input, 'ArrowDown');
        outer.mockClear();
        key(input, 'Escape');
        expect(popup()).toBeNull();
        expect(outer).not.toHaveBeenCalled();
        key(input, 'Escape');
        expect(outer).toHaveBeenCalled();
    });
    it('replaces only the part being typed in a list, keeping the conjugation', async () => {
        const { input, commits } = await open({ metaclass: 'PortUsage' });
        type(input, 'Other, ~Fla');
        await waitFor(() => expect(option('Flange')).toBeTruthy());
        fireEvent.click(option('Flange')!);
        expect(commits).toEqual(['Other, ~Flange']);
    });
    it('drops the late answer of an older query', async () => {
        const { input } = await open();
        type(input, 'old');
        await waitFor(() => expect(searches).toHaveLength(1));
        type(input, 'new');
        await waitFor(() => expect(searches).toHaveLength(2));
        await act(async () => { searches[1].answer(['newPart']); });
        await waitFor(() => expect(option('newPart')).toBeTruthy());
        await act(async () => { searches[0].answer(['oldPart']); });
        expect(option('oldPart')).toBeNull();
        expect(option('newPart')).toBeTruthy();
    });
    it('keeps the model usable when the libraries cannot be read', async () => {
        fail = true;
        const { input } = await open();
        key(input, 'ArrowDown');
        await waitFor(() => expect(option('Frame')).toBeTruthy());
        expect(popup()!.textContent).toContain('could not be read');
        type(input, 'fra');
        expect(option('Frame')).toBeTruthy();
    });
    it('offers a shelf library only where there is a shelf', async () => {
        const first = await open();
        key(first.input, 'ArrowDown');
        await waitFor(() => expect(option('Frame')).toBeTruthy());
        expect(screen.queryByTestId('v2-type-use')).toBeNull();
        cleanup();
        shelfReply = { ok: true, libraries: [{ name: 'Drives', version: '1.0.0', description: '', uses: [] }] };
        const second = await open();
        key(second.input, 'ArrowDown');
        await waitFor(() => expect(screen.getByTestId('v2-type-use')).toBeTruthy());
    });
});
