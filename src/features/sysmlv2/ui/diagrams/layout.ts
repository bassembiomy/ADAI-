/** Small layered layout for elements without a stored position. */
import type { Layout } from '../../project/types';
import type { DiagramNode, Projection } from './projection';

export function sizeOf(node: DiagramNode): { width: number; height: number } {
    if (node.shape === 'bar') return { width: 120, height: 10 };
    if (node.shape === 'diamond' || node.shape === 'terminate') return { width: 34, height: 34 };
    if (node.shape === 'start' || node.shape === 'done') return { width: 22, height: 22 };
    const lines = node.compartments.reduce((sum, compartment) => sum + 1 + compartment.lines.length, 0);
    return { width: 230, height: Math.max(56 + lines * 17, 40 + node.ports.length * 20) };
}

export function autoLayout({ nodes, edges }: Projection): Record<string, Layout> {
    const rank = new Map(nodes.map(node => [node.id, 0]));
    for (let pass = 0; pass < Math.min(nodes.length, 12); pass++) {
        for (const edge of edges) {
            // Definitions sit above the things that specialize, type or belong to them.
            const upward = ['subclassification', 'typing', 'subsetting', 'redefinition'].includes(edge.kind);
            const [from, to] = upward ? [edge.target, edge.source] : [edge.source, edge.target];
            const next = (rank.get(from) ?? 0) + 1;
            if (rank.has(to) && next > rank.get(to)! && next < 8) rank.set(to, next);
        }
    }
    const columns = new Map<number, number>();
    const rowY = new Map<number, number>();
    const rows: DiagramNode[][] = [];
    for (const node of nodes) (rows[rank.get(node.id)!] ??= []).push(node);
    let y = 20;
    const out: Record<string, Layout> = {};
    // Ports sit on the left and right of parts, so port-to-port diagrams run left to right.
    if (edges.some(edge => edge.sourceHandle || edge.targetHandle)) {
        let x = 20;
        for (const row of rows) {
            if (!row) continue;
            let top = 20;
            for (const node of row) {
                out[node.id] = { x, y: top };
                top += sizeOf(node).height + 60;
            }
            x += 360;
        }
        return out;
    }
    rows.forEach((row, index) => {
        if (!row) return;
        rowY.set(index, y);
        for (let start = 0; start < row.length; start += 5) {
            const slice = row.slice(start, start + 5);
            slice.forEach((node, column) => { columns.set(column, column); out[node.id] = { x: 20 + column * 290, y }; });
            y += Math.max(...slice.map(node => sizeOf(node).height)) + 70;
        }
    });
    return out;
}
