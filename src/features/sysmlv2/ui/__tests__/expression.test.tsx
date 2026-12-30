// @vitest-environment jsdom
/** Expressions in the property form: brackets, the builder by keyboard and step by step, and a kernel that is slow or failing. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SysmlV2HostProps } from '../../project/host';
import { createDefaultSysmlV2Project } from '../../project/types';
import { KernelError } from '../../client/kernelClient';
import { createModelStore } from '..';
import { FormView } from '../form/FormView';
import { place, SLOT } from '../form/expressionEdit';
import { fakeKernel } from './fakeKernel';
import { formOf, item } from './fakeForm';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const sign = (insert: string, priority: number, operands = 2) => ({ insert, priority, operands });
const SIGNS = [
    sign('implies', 1), sign('or', 2), sign('xor', 3), sign('and', 4), sign('==', 5), sign('!=', 5), sign('<', 6), sign('<=', 6), sign('>', 6), sign('>=', 6),
    sign('+', 7), sign('-', 7), sign('*', 8), sign('/', 8), sign('**', 9), sign('not', 10, 1),
];

describe('brackets follow the priorities', () => {
    /** `[` and `]` around the marked part are written as `«…»`. */
    const apply = (written: string, operator: string) => {
        const start = written.indexOf('«');
        const text = written.replace(/[«»]/g, '');
        const end = start < 0 ? text.length : written.indexOf('»') - 1;
        return place({ text, start: start < 0 ? text.length : start, end }, { kind: 'operator', insert: operator }, SIGNS).text;
    };
    it.each([
        ['a or b', 'and', '(a or b) and _'], ['a and b', 'or', 'a and b or _'], ['a < b', 'and', 'a < b and _'], ['a + b', '==', 'a + b == _'],
        ['a == b', '+', '(a == b) + _'], ['a implies b', 'not', 'not (a implies b)'], ['a * b', '**', '(a * b) ** _'], ['a ** b', '**', '(a ** b) ** _'],
        ['-a', '**', '(-a) ** _'], ['x > 1 or y', 'and', '(x > 1 or y) and _'], ['a xor b', 'or', 'a xor b or _'],
        ['a - «b»', '+', 'a - (b + _)'], ['a - «b»', '-', 'a - (b - _)'], ['a / «b»', '*', 'a / (b * _)'], ['a / «b»', '/', 'a / (b / _)'],
        ['a + «b»', '+', 'a + b + _'], ['a * «b»', '**', 'a * b ** _'], ['«a» ** b', '**', '(a ** _) ** b'], ['a ** «b»', '**', 'a ** b ** _'],
        ['a and «b»', 'or', 'a and (b or _)'], ['not «a»', 'and', 'not (a and _)'], ['«a» - b', '-', 'a - _ - b'], ['2 [kg]', '+', '2 [kg] + _'],
        ['«2» [kg]', '+', '(2 + _) [kg]'], ['if c ? 1 else 2', '+', '(if c ? 1 else 2) + _'], ['1..3', '+', '(1..3) + _'], ['«a + b» * c', '*', '(a + b) * _ * c'],
    ])('%s %s', (written, operator, expected) => {
        expect(apply(written, operator)).toBe(expected.replace('_', SLOT));
    });
    it('changes nothing when what is marked is not something that can stand alone, and survives any text', () => {
        const draft = { text: 'a + b', start: 1, end: 5 };
        expect(place(draft, { kind: 'operator', insert: '*' }, SIGNS)).toBe(draft);
        for (const text of ['(a', 'a)', '"open', '{ in x; x }', '?', '+', ')(']) {
            expect(() => place({ text, start: 0, end: 0 }, { kind: 'operator', insert: 'and' }, SIGNS)).not.toThrow();
        }
    });
});

async function show(value = '') {
    const fake = fakeKernel();
    const store = createModelStore(fake.client, { debounceMs: 0 });
    const host = { project: createDefaultSysmlV2Project(), onProjectChange: () => {}, openStateMachine: () => {}, runtime: {} } as unknown as SysmlV2HostProps;
    await act(async () => { store.sync(host); await store.client.refreshStatus(); });
    const onSet = vi.fn(async () => null);
    const sections = [{ id: 'general', title: 'General', open: true, fields: [item('guard', 'expression', value, { expects: 'boolean' }), item('effect', 'action', { do: 'assign', target: '', value: '' })] }];
    render(<FormView form={formOf('p', sections)} store={store} onSet={onSet} />);
    return { fake, store, onSet };
}
const by = (id: string) => screen.getByTestId(id);
const text = () => (by('v2-builder-text') as HTMLTextAreaElement).value;
const key = (name: string, extra: object = {}) => fireEvent.keyDown(document.activeElement!, { key: name, ...extra });
const pause = () => act(async () => { await new Promise(done => setTimeout(done, 350)); });

describe('the builder', () => {
    it('takes back one step after the other', async () => {
        await show('mass');
        fireEvent.click(by('v2-field-guard-build'));
        const box = await screen.findByTestId('v2-builder');
        fireEvent.click(await within(box).findByRole('option', { name: /^is at most/ }));
        fireEvent.change(by('v2-builder-number'), { target: { value: '5' } });
        fireEvent.click(by('v2-builder-number-add'));
        expect(text()).toBe('mass <= 5');
        fireEvent.click(by('v2-builder-undo'));
        expect(text()).toBe(`mass <= ${SLOT}`);
        fireEvent.click(by('v2-builder-undo'));
        expect(text()).toBe('mass');
        expect((by('v2-builder-undo') as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(within(box).getByRole('option', { name: /^true/ }));
        expect(by('v2-builder-check').textContent).toMatch(/Choose a sign first/);
        expect(text()).toBe('mass');
    });

    it('is used with the keyboard alone', async () => {
        const { onSet } = await show();
        const build = by('v2-field-guard-build');
        build.focus();
        fireEvent.click(build);
        await screen.findByRole('option', { name: /^mass/ });
        expect(document.activeElement).toBe(by('v2-builder-search'));
        fireEvent.change(by('v2-builder-search'), { target: { value: 'mass' } });
        key('Enter');
        expect(text()).toBe('mass');
        key('ArrowDown');
        expect(document.activeElement!.getAttribute('role')).toBe('option');
        key('ArrowUp');
        expect(document.activeElement).toBe(by('v2-builder-search'));
        fireEvent.change(by('v2-builder-search'), { target: { value: 'is at most' } });
        key('Enter');
        expect(text()).toBe(`mass <= ${SLOT}`);
        key('z', { ctrlKey: true });
        expect(text()).toBe('mass');
        key('Enter', { ctrlKey: true });
        await waitFor(() => expect(onSet).toHaveBeenCalledWith('guard', 'mass'));
        expect(screen.queryByTestId('v2-builder')).toBeNull();
        expect(document.activeElement).toBe(build);
        fireEvent.click(build);
        await screen.findByTestId('v2-builder');
        key('Escape');
        expect(screen.queryByTestId('v2-builder')).toBeNull();
        expect(onSet).toHaveBeenCalledTimes(1);
    });

    it('says so when the kernel fails, and a number can still be put in', async () => {
        const { store } = await show('mass');
        vi.spyOn(store.client, 'choices').mockRejectedValue(new KernelError('http', 'Kernel answered 500'));
        vi.spyOn(store.client, 'edit').mockRejectedValue(new KernelError('unavailable', 'The kernel stopped'));
        fireEvent.click(by('v2-field-guard-build'));
        const box = await screen.findByTestId('v2-builder');
        expect(await within(box).findByText(/choices could not be read: Kernel answered 500/)).toBeTruthy();
        fireEvent.change(by('v2-builder-text'), { target: { value: '' } });
        fireEvent.change(by('v2-builder-number'), { target: { value: '3' } });
        fireEvent.click(by('v2-builder-number-add'));
        expect(text()).toBe('3');
        await waitFor(() => expect(by('v2-builder-check').textContent).toMatch(/could not be checked: The kernel stopped/));
        expect((by('v2-builder-done') as HTMLButtonElement).disabled).toBe(false);
    });

    it('asks for the choices of a part of a composite with its dotted name', async () => {
        const { store } = await show();
        const choices = vi.spyOn(store.client, 'choices');
        fireEvent.click(by('v2-field-effect-target-open'));
        await screen.findByTestId('v2-choices');
        fireEvent.click(by('v2-field-effect-value-build'));
        await screen.findByTestId('v2-builder');
        expect(choices.mock.calls.map(call => call[2])).toEqual(expect.arrayContaining(['effect.target', 'effect.value']));
    });
});

describe('the live check', () => {
    it('drops the answer for text that was typed over, and touches neither model nor history', async () => {
        const { store, onSet } = await show('mass');
        const files = store.getState().files;
        const answers: ((message: string) => void)[] = [];
        vi.spyOn(store.client, 'edit').mockImplementation(() => new Promise(resolve => {
            answers.push(message => resolve({ files: [], elements: [], diagnostics: message ? [{ severity: 'error', code: 'X', message, elementId: 'p' } as never] : [] }));
        }));
        fireEvent.change(by('v2-field-guard'), { target: { value: 'mas' } });
        await pause();
        fireEvent.change(by('v2-field-guard'), { target: { value: 'masses' } });
        await act(async () => { answers[0]('mas is not known'); });
        expect(screen.queryByTestId('v2-check-guard')).toBeNull();
        expect((by('v2-field-guard') as HTMLInputElement).value).toBe('masses');
        await pause();
        await act(async () => { answers[1]('masses is not known'); });
        expect(by('v2-check-guard').textContent).toContain('masses is not known');
        expect(answers).toHaveLength(2);
        expect(store.getState().files).toBe(files);
        expect(store.getState().canUndo).toBe(false);
        expect(onSet).not.toHaveBeenCalled();
    });
});
