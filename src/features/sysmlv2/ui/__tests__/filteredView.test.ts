import { expect, it, vi } from 'vitest';
import type { KernelElement } from '../../client/types';
import { exposeOnView } from '../diagrams/onView';
import { element } from './fakeKernel';

const end = (targetId: string) => [{ role: 'target', name: targetId, targetId }] as any;
function storeOf(exposes: KernelElement[], after = exposes) {
    const state = (list: KernelElement[]) => ({
        viewId: 'v',
        byId: new Map([element('v', 'ViewUsage', 'v', { childIds: list.map(item => item.id) }), element('a', 'PartUsage', 'a'), ...list].map(item => [item.id, item])),
    });
    let now = state(exposes);
    const store = { getState: () => now, editAll: vi.fn(async () => { now = state(after); }), notify: vi.fn() };
    return store as typeof store & Parameters<typeof exposeOnView>[0];
}

it('says that the filter hides a new element, and does not expose it twice', async () => {
    const hidden = element('x', 'MembershipExpose', null as any, { ownerId: 'v', ends: end('a'), hidden: ['a'] } as any);
    const first = storeOf([], [hidden]);
    await exposeOnView(first, ['a']);
    expect(first.editAll).toHaveBeenCalledTimes(1);
    expect(first.notify).toHaveBeenCalledWith('The filter of this view hides a.');
    const again = storeOf([hidden]);
    await exposeOnView(again, ['a']);
    expect(again.editAll).not.toHaveBeenCalled();
    expect(again.notify).toHaveBeenCalledTimes(1);
});

it('an element that only the brackets of another expose leave out can be added', async () => {
    const bracket = element('n', 'NamespaceExpose', null as any, { ownerId: 'v', ends: end('m'), hidden: ['a'], isNamespace: true } as any);
    const plain = element('x', 'MembershipExpose', null as any, { ownerId: 'v', ends: end('a') });
    const store = storeOf([bracket], [bracket, plain]);
    await exposeOnView(store, ['a']);
    expect(store.editAll).toHaveBeenCalledTimes(1);
    expect(store.notify).not.toHaveBeenCalled();
});
