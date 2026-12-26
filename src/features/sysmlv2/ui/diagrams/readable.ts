/** Initial zoom of the node-and-edge views: never smaller than text can be read. */
import type { ReactFlowInstance } from '@xyflow/react';
import type { Rect } from './router';

export const READABLE = { minZoom: 0.6, maxZoom: 1, padding: 0.08 };
const MARGIN = 16;

/**
 * Where a view opens: the whole diagram centred when it fits at a readable zoom. A larger one opens at that zoom on
 * the top-left corner of its content: of the screenfuls it spans, the first (reading order) that is at least half as
 * full as the fullest, so that a corner or a band without symbols is not shown.
 */
export function openingViewport(boxes: Rect[], view: { width: number; height: number }): { x: number; y: number; zoom: number } | null {
    if (!boxes.length || !(view.width > 0) || !(view.height > 0)) return null;
    const left = boxes.reduce((min, box) => Math.min(min, box.x), Infinity);
    const top = boxes.reduce((min, box) => Math.min(min, box.y), Infinity);
    const width = boxes.reduce((max, box) => Math.max(max, box.x + box.width), -Infinity) - left;
    const height = boxes.reduce((max, box) => Math.max(max, box.y + box.height), -Infinity) - top;
    const room = 1 - 2 * READABLE.padding;
    const fit = Math.min(view.width * room / width, view.height * room / height);
    if (fit >= READABLE.minZoom) {
        const zoom = Math.min(fit, READABLE.maxZoom);
        return { x: (view.width - width * zoom) / 2 - left * zoom, y: (view.height - height * zoom) / 2 - top * zoom, zoom };
    }
    const zoom = READABLE.minZoom;
    const screens = new Map<string, { row: number; column: number; boxes: Rect[] }>();
    for (const box of boxes) {
        const column = Math.floor((box.x - left) * zoom / view.width);
        const row = Math.floor((box.y - top) * zoom / view.height);
        const key = `${row}:${column}`;
        if (!screens.has(key)) screens.set(key, { row, column, boxes: [] });
        screens.get(key)!.boxes.push(box);
    }
    const fullest = [...screens.values()].reduce((max, screen) => Math.max(max, screen.boxes.length), 0);
    const first = [...screens.values()].filter(screen => screen.boxes.length * 2 >= fullest)
        .sort((a, b) => a.row - b.row || a.column - b.column)[0];
    const x = first.boxes.reduce((min, box) => Math.min(min, box.x), Infinity);
    const y = first.boxes.reduce((min, box) => Math.min(min, box.y), Infinity);
    return { x: MARGIN - x * zoom, y: MARGIN - y * zoom, zoom };
}

/** Opens the diagram of `flow`, drawn in the element `canvas`. `boxes`: the symbols, when the caller has them. */
export async function showReadably(flow: ReactFlowInstance<any, any>, canvas: string, boxes?: Rect[]) {
    const view = document.querySelector(canvas)?.getBoundingClientRect();
    const drawn = boxes ?? flow.getNodes().map(node => ({
        ...(flow.getInternalNode(node.id)?.internals.positionAbsolute ?? node.position),
        width: node.measured?.width ?? node.initialWidth ?? 0, height: node.measured?.height ?? node.initialHeight ?? 0,
    }));
    const viewport = view && openingViewport(drawn, view);
    if (viewport) await flow.setViewport(viewport);
    else await flow.fitView(READABLE);
}
