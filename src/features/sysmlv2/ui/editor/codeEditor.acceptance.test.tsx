// @vitest-environment jsdom
/** Planner-owned acceptance (docs/superpowers/plans/2026-12-29-sysmlv2-live-text-editor.md, E2): the text tab while typing. */
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKernelClient, type KernelTransport } from '../../client/kernelClient';
import type { Diagnostic, KernelFile } from '../../client/types';
import { createDefaultSysmlV2Project } from '../../project/types';
import type { SysmlV2HostProps } from '../../project/host';
import { element, KINDS } from '../__tests__/fakeKernel';
import { createModelStore } from '../store';
import { TextEditor } from '../TextEditor';

/** Knows one mistake: `prat`. Every analysis is recorded and can be held back. */
function kernel() {
    const asked: { files: KernelFile[]; checks?: string[] }[] = [];
    let gate: Promise<void> = Promise.resolve();
    const diagnosticsOf = (files: KernelFile[]): Diagnostic[] => files.flatMap(file => [...file.text.matchAll(/prat/g)].map(match => {
        const before = file.text.slice(0, match.index).split('\n');
        return {
            severity: 'error' as const, code: 'SYNTAX', message: `expected ';' at ${match.index}`, title: 'Text cannot be read', reason: 'The word is not known.', fix: 'Write a keyword.',
            file: file.path, range: { start: match.index!, end: match.index! + 4 }, line: before.length, column: before.at(-1)!.length + 1, elementId: null,
            repairs: [{ label: "Replace 'prat' with 'part'", edits: [{ file: file.path, start: match.index!, end: match.index! + 4, text: 'part' }] }],
        };
    }));
    const transport: KernelTransport = {
        status: async () => ({ state: 'ready', version: '1' }),
        async request(_method, route, body: any) {
            if (route === '/adia/v1/kinds') return { status: 200, body: KINDS.map(kind => ({ template: `${kind.keyword} {name};`, ...kind })) };
            if (route === '/adia/v1/analyze') {
                asked.push(body);
                await gate;
                const main = body.files[0] as KernelFile;
                const elements = [element('m', 'Package', 'M', { qualifiedName: 'M', childIds: ['e'], file: main.path }), element('e', 'PartDefinition', 'Engine', { qualifiedName: 'M::Engine', ownerId: 'm', file: main.path })];
                return { status: 200, body: { elements, diagnostics: diagnosticsOf(body.files) } };
            }
            if (route.startsWith('/adia/v1/library')) return { status: 200, body: { elements: [] } };
            if (route === '/adia/v1/edit') return { status: 200, body: { files: body.files.map((file: KernelFile) => file.path === body.op.file ? { ...file, text: body.op.text } : file), elements: [], diagnostics: diagnosticsOf([{ path: body.op.file, text: body.op.text }]) } };
            return { status: 404, body: {} };
        },
    };
    return { client: createKernelClient(transport), asked, hold() { let open!: () => void; gate = new Promise(resolve => { open = resolve; }); return () => { gate = Promise.resolve(); open(); }; } };
}
const START = 'package M {\n\tpart def Engine;\n}\n';
async function open(text = START, more: KernelFile[] = [], project: object = {}) {
    const fake = kernel();
    const store = createModelStore(fake.client, { debounceMs: 0 });
    const host = {} as { files: KernelFile[] };
    function Host() {
        const [value, setValue] = useState(() => ({ ...createDefaultSysmlV2Project(), files: [{ path: 'model.sysml', text }, ...more], ...project }));
        host.files = value.files;
        return <TextEditor store={store} host={{ project: value, onProjectChange: (update: any) => setValue(update) } as unknown as SysmlV2HostProps} />;
    }
    const view = render(<Host />);
    await waitFor(() => expect(store.getState().analyzed).toBe(true));
    return { ...fake, store, host, view };
}
const area = () => screen.getByTestId('v2-text-editor') as HTMLTextAreaElement;
/** What a user's typing does: the value, the caret behind it and the event. */
const type = (value: string, caret = value.length) => {
    const node = area();
    node.focus();
    fireEvent.change(node, { target: { value } });
    node.setSelectionRange(caret, caret);
    fireEvent.select(node);
};
const typeAt = (marked: string) => type(marked.replace('|', ''), marked.indexOf('|'));
const key = (name: string, extra: object = {}) => fireEvent.keyDown(area(), { key: name, ...extra });
const caret = () => `${area().value.slice(0, area().selectionStart)}|${area().value.slice(area().selectionEnd)}`;
const zigzag = () => screen.queryAllByTestId('v2-squiggle').map(node => node.textContent);
const options = () => screen.queryAllByRole('option').map(node => node.textContent ?? '');
const chosen = () => screen.getAllByRole('option').find(node => node.getAttribute('aria-selected') === 'true')?.textContent;
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const TYPO = 'package M {\n\tpart def Engine;\n\tprat x : Engine;\n}\n';

describe('live check', () => {
    it('puts a red zigzag under a mistake while typing, without touching the model', async () => {
        const { host, store } = await open();
        expect(screen.getByTestId('v2-live-status').textContent).toMatch(/No errors/);
        type(TYPO);
        await waitFor(() => expect(zigzag()).toEqual(['prat']));
        expect(screen.getByTestId('v2-squiggle').className).toContain('v2-squiggle-error');
        expect(screen.getByTestId('v2-live-status').textContent).toMatch(/1 error/);
        expect([...document.querySelectorAll('.v2-line-error')].map(node => node.textContent)).toEqual(['3']);
        expect(screen.getByRole('list', { name: 'Diagnostics' }).textContent).toContain('model.sysml:3:2');
        expect(host.files[0].text).toBe(START);
        expect(store.getState().diagnostics).toEqual([]);
        type(START + '\n');
        await waitFor(() => expect(zigzag()).toEqual([]));
        await waitFor(() => expect(screen.getByTestId('v2-live-status').textContent).toMatch(/No errors/));
    });
    it('asks once per pause, for the newest text, and drops answers for older text', async () => {
        const { asked, hold } = await open();
        const before = asked.length;
        const release = hold();
        type(TYPO);
        await waitFor(() => expect(asked.length).toBe(before + 1), { timeout: 2000 });
        expect(screen.getByTestId('v2-live-status').textContent).toMatch(/Checking/);
        for (const end of ['/', '//', '// a', '// ab']) type(START + end);
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
        expect(asked.length).toBe(before + 1);
        release();
        await waitFor(() => expect(asked.length).toBe(before + 2));
        expect(asked.at(-1)!.files[0].text).toBe(START + '// ab');
        await waitFor(() => expect(screen.getByTestId('v2-live-status').textContent).toMatch(/No errors/));
        expect(zigzag()).toEqual([]);
    });
    it('moves the lines with their text and drops one whose text is edited, before the next answer', async () => {
        const { hold } = await open(TYPO);
        await waitFor(() => expect(zigzag()).toEqual(['prat']));
        hold();
        type(`// note\n${TYPO}`);
        expect(zigzag()).toEqual(['prat']);
        type(`// note\n${TYPO.replace('prat', 'par')}`);
        expect(zigzag()).toEqual([]);
    });
    it('checks all files with their unapplied text and with the method checks of the project', async () => {
        const { asked } = await open(START, [{ path: 'b.sysml', text: 'package B {}\n' }], { methodChecks: true });
        type(TYPO);
        fireEvent.click(screen.getByRole('button', { name: /b\.sysml/ }));
        type('package Q {}\n');
        await waitFor(() => expect(asked.at(-1)!.files.map(file => file.text)).toEqual([TYPO, 'package Q {}\n']), { timeout: 2000 });
        expect(asked.at(-1)!.checks).toEqual(['method']);
        expect(zigzag()).toEqual([]);
        await waitFor(() => expect(screen.getByRole('list', { name: 'Diagnostics' }).textContent).toContain('model.sysml:3:2'));
    });
    it('repairs the right word in a file with Windows line ends', async () => {
        const { host } = await open(TYPO.replace(/\n/g, '\r\n'));
        await waitFor(() => expect(screen.getByTestId('v2-live-status').textContent).toMatch(/1 error/));
        await waitFor(() => expect((screen.getByTestId('v2-draft-fix') as HTMLButtonElement).disabled).toBe(false));
        expect(zigzag()).toEqual(['prat']);
        fireEvent.click(screen.getByTestId('v2-draft-fix'));
        expect(area().value).toBe(TYPO.replace('prat', 'part'));
        expect(host.files[0].text).toContain('\r\n');
    });
    it('shows the mistakes of the applied model without asking again', async () => {
        const { asked } = await open(TYPO);
        await waitFor(() => expect(zigzag()).toEqual(['prat']));
        const count = asked.length;
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
        expect(asked.length).toBe(count);
    });
    it('colours the text, line by line the same text', async () => {
        await open('part def Engine; // note\nattribute a = "s" + 5;');
        const words = (kind: string) => [...document.querySelectorAll(`.v2-tok-${kind}`)].map(node => node.textContent);
        expect(words('keyword')).toEqual(['part', 'def', 'attribute']);
        expect([words('comment'), words('string'), words('number')]).toEqual([['// note'], ['"s"'], ['5']]);
    });
});

describe('explanation and repair', () => {
    it('opens with Ctrl+. and repairs the draft only', async () => {
        const { host } = await open();
        typeAt(TYPO.replace('prat', 'pr|at'));
        await waitFor(() => expect(zigzag()).toEqual(['prat']));
        key('.', { ctrlKey: true });
        const card = screen.getByTestId('v2-mark-card');
        for (const text of ['Text cannot be read', "expected ';'", 'The word is not known.', 'Write a keyword.']) expect(card.textContent).toContain(text);
        fireEvent.click(card.querySelector('[data-testid="v2-draft-fix"]')!);
        expect(area().value).toBe(TYPO.replace('prat', 'part'));
        expect(host.files[0].text).toBe(START);
        expect(screen.queryByTestId('v2-mark-card')).toBeNull();
        await waitFor(() => expect(screen.getByTestId('v2-live-status').textContent).toMatch(/No errors/));
    });
    it('offers no repair for text that has changed since', async () => {
        const { hold } = await open();
        typeAt(TYPO.replace('prat', 'pr|at'));
        await waitFor(() => expect(zigzag()).toEqual(['prat']));
        hold();
        typeAt(`// n\n${TYPO}`.replace('prat', 'pr|at'));
        key('.', { ctrlKey: true });
        for (const button of screen.queryAllByTestId('v2-draft-fix')) expect((button as HTMLButtonElement).disabled).toBe(true);
    });
    it('goes from mistake to mistake with F8', async () => {
        await open();
        typeAt('|prat a;\npart b;\nprat c;\n');
        await waitFor(() => expect(zigzag()).toHaveLength(2));
        key('F8');
        expect(area().selectionStart).toBe(16);
        key('F8');
        expect(area().selectionStart).toBe(0);
        key('F8', { shiftKey: true });
        expect(area().selectionStart).toBe(16);
    });
    it('closes with Escape and when the file changes', async () => {
        await open(TYPO, [{ path: 'b.sysml', text: '' }]);
        await waitFor(() => expect(zigzag()).toEqual(['prat']));
        area().setSelectionRange(31, 31);
        key('.', { ctrlKey: true });
        expect(screen.getByTestId('v2-mark-card')).toBeTruthy();
        key('Escape');
        expect(screen.queryByTestId('v2-mark-card')).toBeNull();
    });
});

describe('prediction', () => {
    const typing = START.replace('}\n', '\tpart x : |;\n}\n');
    it('opens while a type is written, is moved with the arrows and accepted with Enter', async () => {
        await open();
        typeAt(typing.replace('|', 'En|'));
        await waitFor(() => expect(options().some(text => text.includes('Engine'))).toBe(true));
        expect(area().getAttribute('aria-expanded')).toBe('true');
        expect(document.getElementById(area().getAttribute('aria-activedescendant')!)!.textContent).toBe(chosen());
        key('Enter');
        expect(caret()).toBe(typing.replace('|', 'Engine|'));
        expect(screen.queryByTestId('v2-completions')).toBeNull();
        expect(area().getAttribute('aria-expanded')).toBe('false');
    });
    it('Tab and a click accept too, arrows go round, Escape closes until the next word', async () => {
        await open();
        typeAt(START.replace('}\n', '\tpar|\n}\n'));
        await waitFor(() => expect(options().length).toBeGreaterThan(1));
        const first = chosen();
        key('ArrowDown');
        expect(chosen()).not.toBe(first);
        key('ArrowUp');
        expect(chosen()).toBe(first);
        key('ArrowUp');
        expect(chosen()).toBe(screen.getAllByRole('option').at(-1)!.textContent);
        key('Escape');
        expect(screen.queryByTestId('v2-completions')).toBeNull();
        typeAt(START.replace('}\n', '\tpart|\n}\n'));
        await waitFor(() => expect(options().length).toBeGreaterThan(0));
        key('Tab');
        expect(screen.queryByTestId('v2-completions')).toBeNull();
        expect(area().value).not.toContain('part\t');
        typeAt(typing.replace('|', 'Eng|'));
        await waitFor(() => expect(options().length).toBeGreaterThan(0));
        fireEvent.mouseDown(screen.getAllByRole('option')[0]);
        fireEvent.click(screen.getAllByRole('option')[0]);
        expect(caret()).toBe(typing.replace('|', 'Engine|'));
    });
    it('does not open by itself where nothing is typed, but with Ctrl+Space', async () => {
        await open();
        typeAt(START.replace('}\n', '\t|\n}\n'));
        expect(screen.queryByTestId('v2-completions')).toBeNull();
        key(' ', { ctrlKey: true });
        await waitFor(() => expect(options().length).toBeGreaterThan(0));
        fireEvent.blur(area());
        expect(screen.queryByTestId('v2-completions')).toBeNull();
    });
    it('does not open when text is replaced as a whole or a file is shown', async () => {
        await open('package M {\n\tpar');
        expect(screen.queryByTestId('v2-completions')).toBeNull();
    });
});

describe('typing help', () => {
    it.each([
        ['Enter keeps the indentation', 'Enter', '\tpart a;|', '\tpart a;\n\t|'],
        ['Enter after a bracket indents', 'Enter', '\tpart a {|', '\tpart a {\n\t\t|'],
        ['Enter between brackets makes three lines', 'Enter', '\tpart a {|}', '\tpart a {\n\t\t|\n\t}'],
        ['a bracket closes itself', '{', 'part a |', 'part a {|}'],
        ['not in front of a word', '(', 'x = |a', 'x = |a'],
        ['a closing bracket steps over', '}', 'part a {|}', 'part a {}|'],
        ['Tab inserts one', 'Tab', 'a|b', 'a\t|b'],
    ])('%s', async (_name, name, from, to) => {
        await open();
        typeAt(from);
        key('Escape');
        key(name);
        expect(caret()).toBe(to);
    });
    it('Tab and Shift+Tab move several lines', async () => {
        await open();
        type('a\n\tb\nc');
        area().setSelectionRange(0, 4);
        key('Tab');
        expect(area().value).toBe('\ta\n\t\tb\nc');
        key('Tab', { shiftKey: true });
        expect(area().value).toBe('a\n\tb\nc');
    });
    it('a library file has colours only', async () => {
        const { asked } = await open(START, [{ path: '@libraries/Lib@1.0.0/lib.sysml', text: 'package Lib { part def A; }' }]);
        fireEvent.click(screen.getByRole('button', { name: /@libraries/ }));
        const count = asked.length;
        expect(area().readOnly).toBe(true);
        expect(document.querySelectorAll('.v2-tok-keyword').length).toBe(3);
        key('{');
        key(' ', { ctrlKey: true });
        expect(area().value).toBe('package Lib { part def A; }');
        expect(screen.queryByTestId('v2-completions')).toBeNull();
        expect(asked.length).toBe(count);
    });
});
