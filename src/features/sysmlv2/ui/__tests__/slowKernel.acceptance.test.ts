// @vitest-environment jsdom
// With a slow kernel nothing the user does is lost or done twice.
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useText } from '../form/fields';
import { createModelStore } from '../store';

const file = (text: string) => [{ path: 'model.sysml', text }];
const answer = (text: string) => ({ files: file(text), elements: [], diagnostics: [], idMap: {} });

it('undo during an edit waits for it and then takes it back', async () => {
    const answers: ((text: string) => void)[] = [];
    const client = {
        edit: () => new Promise(resolve => answers.push(text => resolve(answer(text)))),
        analyze: async (files: { text: string }[]) => answer(files[0].text),
    };
    const store = createModelStore(client as never, { debounceMs: 0 });
    store.sync({ project: { files: file('one'), layouts: {} }, onProjectChange: () => {} } as never);
    const op = { type: 'set', id: 'x', field: 'name', value: 'y' } as never;
    const first = store.edit(op);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]('two');
    await first;
    const second = store.edit(op);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    store.undo();
    expect(store.getState().files[0].text).toBe('two');
    answers[1]('three');
    await second;
    await vi.waitFor(() => expect(store.getState().files[0].text).toBe('two'));
    store.undo();
    expect(store.getState().files[0].text).toBe('one');
});

it('a refused text is not sent again by leaving the field, also when the value arrives late; Enter sends it', async () => {
    const send = vi.fn(async () => false);
    const { result, rerender } = renderHook(({ value }) => useText(value, send), { initialProps: { value: '' } });
    act(() => result.current.type('4..2'));
    await act(async () => result.current.commit(undefined, true));
    expect(send).toHaveBeenCalledTimes(1);
    rerender({ value: '2..4' });
    expect(result.current.draft).toBe('4..2');
    await act(async () => result.current.commit());
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => result.current.commit(undefined, true));
    expect(send).toHaveBeenCalledTimes(2);
});
