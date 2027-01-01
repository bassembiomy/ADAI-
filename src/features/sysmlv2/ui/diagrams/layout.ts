/** Small layered layout for elements without a stored position, nested symbols included. */
import type { Layout } from '../../project/types';
import type { DiagramEdge, DiagramNode, Projection } from './projection';

export interface Size { width: number; height: number }

const HEADER = 52;

export function sizeOf(node: DiagramNode): Size {
    if (node.shape === 'bar') return { width: 120, height: 10 };
    if (node.shape === 'diamond' || node.shape === 'terminate') return { width: 34, height: 34 };
    if (node.shape === 'start' || node.shape === 'done') return { width: 22, height: 22 };
    if (node.shape === 'dot') return { width: 12, height: 12 };
    if (node.shape === 'actor') return { width: 60, height: 84 };
    const lines = node.compartments.reduce((sum, compartment) => sum + 1 + compartment.lines.length, 0);
    return { width: 230, height: Math.max(HEADER + lines * 17 + (node.hidden ? 16 : 0), 40 + node.ports.length * 24) };
}

const UPWARD = ['subclassification', 'typing', 'subsetting', 'redefinition'];

/** Row order per column that keeps linked items level with each other (barycenter sweeps). */
export function orderRows(columns: string[][], edges: { source: string; target: string }[]): Map<string, number> {
    const row = new Map(columns.flatMap(column => column.map((id, index) => [id, index] as const)));
    const near = new Map<string, string[]>();
    for (const { source, target } of edges) {
        near.set(source, [...(near.get(source) ?? []), target]);
        near.set(target, [...(near.get(target) ?? []), source]);
    }
    for (let sweep = 0; sweep < 6; sweep++) {
        for (const column of sweep % 2 ? [...columns].reverse() : columns) {
            const weight = (id: string) => {
                const others = (near.get(id) ?? []).filter(other => row.has(other) && !column.includes(other));
                return others.length ? others.reduce((sum, other) => sum + row.get(other)!, 0) / others.length : row.get(id)!;
            };
            column.map(id => ({ id, weight: weight(id) })).sort((a, b) => a.weight - b.weight).forEach((item, index) => row.set(item.id, index));
        }
    }
    return row;
}

/** Positions of one set of siblings and the box they need. */
function arrange(nodes: DiagramNode[], edges: DiagramEdge[], sizes: Map<string, Size>, sideways: boolean) {
    const rank = new Map(nodes.map(node => [node.id, 0]));
    for (let pass = 0; pass < Math.min(nodes.length, 12); pass++) {
        for (const edge of edges) {
            // Definitions sit above the things that specialize, type or belong to them.
            const [from, to] = UPWARD.includes(edge.kind) ? [edge.target, edge.source] : [edge.source, edge.target];
            const next = (rank.get(from) ?? 0) + 1;
            if (rank.has(from) && rank.has(to) && next > rank.get(to)! && next < 8) rank.set(to, next);
        }
    }
    const rows: DiagramNode[][] = [];
    for (const node of nodes) (rows[rank.get(node.id)!] ??= []).push(node);
    // Linked symbols are put under each other, so that lines cross less.
    const order = orderRows(rows.filter(Boolean).map(row => row.map(node => node.id)), edges);
    for (const row of rows) row?.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
    const positions: Record<string, Layout> = {};
    let width = 0;
    let height = 0;
    const place = (node: DiagramNode, x: number, y: number) => {
        positions[node.id] = { x, y };
        width = Math.max(width, x + sizes.get(node.id)!.width);
        height = Math.max(height, y + sizes.get(node.id)!.height);
    };
    let main = 0;
    for (const row of rows) {
        if (!row) continue;
        if (sideways) {
            // Ports sit on the left and right of parts, so port-to-port diagrams run left to right.
            let cross = 0;
            for (const node of row) {
                place(node, main, cross);
                cross += sizes.get(node.id)!.height + 60;
            }
            main += Math.max(...row.map(node => sizes.get(node.id)!.width)) + 130;
        } else {
            for (let start = 0; start < row.length; start += 4) {
                const slice = row.slice(start, start + 4);
                let x = 0;
                for (const node of slice) {
                    place(node, x, main);
                    x += sizes.get(node.id)!.width + 60;
                }
                main += Math.max(...slice.map(node => sizes.get(node.id)!.height)) + 70;
            }
        }
    }
    return { positions, width, height };
}

export interface Placed { positions: Record<string, Layout>; sizes: Map<string, Size> }

export function autoLayout({ nodes, edges }: Projection): Placed {
    const sizes = new Map(nodes.map(node => [node.id, sizeOf(node)]));
    const positions: Record<string, Layout> = {};
    const sideways = edges.some(edge => edge.sourceHandle || edge.targetHandle);
    const parentOf = new Map(nodes.map(node => [node.id, node.parentId]));
    /** The sibling (child of `parent`) that contains `id`. */
    const lift = (id: string, parent: string | undefined): string | null => {
        for (let at: string | undefined = id; at; at = parentOf.get(at)) if (parentOf.get(at) === parent) return at;
        return null;
    };
    const lanes = nodes.filter(node => node.shape === 'lane');
    const boxAround = (node: DiagramNode) => {
        const box = layoutChildren(node.id);
        const left = node.shape === 'frame' || sideways ? 90 : 24;
        const own = sizes.get(node.id)!;
        const top = Math.max(HEADER, node.compartments.length ? own.height : HEADER);
        for (const [id, at] of Object.entries(box.positions)) positions[id] = { x: at.x + left, y: at.y + top };
        sizes.set(node.id, { width: Math.max(own.width, box.width + 2 * left), height: Math.max(own.height, top + box.height + 28) });
    };
    const layoutChildren = (parent: string | undefined): ReturnType<typeof arrange> => {
        const own = nodes.filter(node => node.parentId === parent && node.shape !== 'lane');
        own.forEach(node => { if (nodes.some(child => child.parentId === node.id)) boxAround(node); });
        const local = edges.flatMap(edge => {
            const source = lift(edge.source, parent);
            const target = lift(edge.target, parent);
            return source && target && source !== target ? [{ ...edge, source, target }] : [];
        });
        return arrange(own, local, sizes, sideways);
    };

    if (lanes.length) {
        // Swimlanes side by side; the flow runs downwards across them. Nested actions stay inside their owner.
        const top = nodes.filter(node => node.shape !== 'lane' && (!node.parentId || lanes.some(lane => lane.id === node.parentId)));
        for (const node of top) if (nodes.some(child => child.parentId === node.id)) boxAround(node);
        const rank = new Map(top.map(node => [node.id, 0]));
        const topOf = (id: string) => lift(id, undefined) && !lanes.some(lane => lane.id === lift(id, undefined)) ? lift(id, undefined)! : lanes.map(lane => lift(id, lane.id)).find(Boolean) ?? id;
        for (let pass = 0; pass < Math.min(top.length, 12); pass++) {
            for (const edge of edges) {
                const [from, to] = [topOf(edge.source), topOf(edge.target)];
                const next = (rank.get(from) ?? 0) + 1;
                if (from !== to && rank.has(to) && next > rank.get(to)! && next <= top.length) rank.set(to, next);
            }
        }
        const deepest = Math.max(0, ...rank.values());
        const rowTop: number[] = [60];
        for (let row = 0; row <= deepest; row++) {
            rowTop[row + 1] = rowTop[row] + 60 + Math.max(0, ...top.filter(node => rank.get(node.id) === row).map(node => sizes.get(node.id)!.height));
        }
        /** Parallel steps: the symbols of one rank in one lane, side by side. */
        const stepsOf = (lane: string | undefined, row: number) => top.filter(node => node.parentId === lane && rank.get(node.id) === row);
        const across = (steps: DiagramNode[]) => steps.reduce((sum, node) => sum + sizes.get(node.id)!.width + 30, -30);
        const widthOf = (lane: string | undefined) => Math.max(290, ...rowTop.map((_, row) => across(stepsOf(lane, row)) + 40));
        let x = top.some(node => !node.parentId) ? widthOf(undefined) : 0;
        for (const lane of lanes) {
            positions[lane.id] = { x, y: 0 };
            sizes.set(lane.id, { width: widthOf(lane.id), height: rowTop[deepest + 1] });
            x += widthOf(lane.id);
        }
        for (const lane of [undefined, ...lanes.map(node => node.id)]) {
            for (let row = 0; row <= deepest; row++) {
                const steps = stepsOf(lane, row);
                let left = (widthOf(lane) - across(steps)) / 2;
                for (const node of steps) {
                    positions[node.id] = { x: left, y: rowTop[row] };
                    left += sizes.get(node.id)!.width + 30;
                }
            }
        }
        return { positions, sizes };
    }

    const root = layoutChildren(undefined);
    for (const [id, at] of Object.entries(root.positions)) positions[id] = { x: at.x + 20, y: at.y + 20 };
    return { positions, sizes };
}
