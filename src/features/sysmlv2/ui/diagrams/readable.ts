/** Initial zoom of the node-and-edge views: never smaller than text can be read. */
import type { ReactFlowInstance } from '@xyflow/react';

export const READABLE = { minZoom: 0.6, maxZoom: 1, padding: 0.08 };

/** Fits the diagram; one too large to fit at a readable size starts at its top left instead of its middle. */
export async function showReadably(flow: ReactFlowInstance<any, any>, canvas: string) {
    await flow.fitView(READABLE);
    const bounds = flow.getNodesBounds(flow.getNodes());
    const view = document.querySelector(canvas)?.getBoundingClientRect();
    const { zoom } = flow.getViewport();
    if (view && (bounds.width * zoom > view.width || bounds.height * zoom > view.height)) {
        await flow.setViewport({ x: 16 - bounds.x * zoom, y: 16 - bounds.y * zoom, zoom });
    }
}
