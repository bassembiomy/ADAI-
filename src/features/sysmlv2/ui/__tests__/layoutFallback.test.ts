/** A layout worker that cannot be used must not leave a diagram waiting: the layout then runs in the page. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Projection } from '../diagrams/projection';

const projection = {
    nodes: ['a', 'b'].map(id => ({ id, name: id, title: id, shape: 'definition', compartments: [], ports: [] })),
    edges: [{ id: 'e', source: 'a', target: 'b', kind: 'dependency', label: '' }],
} as unknown as Projection;

/** The module with `address` as the worker script's, and a Worker that reports an error when it is first used. */
async function layoutWith(address: string) {
    const made: { terminated: boolean }[] = [];
    vi.stubGlobal('Worker', class {
        terminated = false;
        onmessage: unknown = null;
        private listeners: ((event: { message: string }) => void)[] = [];
        constructor() { made.push(this); }
        addEventListener(type: string, listener: (event: { message: string }) => void) { if (type === 'error') this.listeners.push(listener); }
        postMessage() { setTimeout(() => this.listeners.forEach(listener => listener({ message: 'blocked' }))); }
        terminate() { this.terminated = true; }
    });
    vi.doMock('elkjs/lib/elk-worker.min.js?url', () => ({ default: address }));
    vi.resetModules();
    const { layoutDiagram } = await import('../diagrams/elkLayout');
    return { made, placed: await layoutDiagram(projection) };
}

describe('layout without a usable worker', () => {
    afterEach(() => { vi.unstubAllGlobals(); vi.doUnmock('elkjs/lib/elk-worker.min.js?url'); vi.restoreAllMocks(); });

    it.each([['the worker has no address', '', 0], ['the worker reports an error', '/elk-worker.js', 1]])('still routes when %s', async (_name, address, workers) => {
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { made, placed } = await layoutWith(address);
        expect(made.map(worker => worker.terminated)).toEqual(Array(workers).fill(true));
        expect(placed.routes.e.length).toBeGreaterThan(1);
        expect(placed.positions.b.y).not.toBe(placed.positions.a.y);
        expect(warned).toHaveBeenCalled();
    }, 30_000);
});
