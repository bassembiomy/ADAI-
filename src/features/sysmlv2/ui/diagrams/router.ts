/**
 * Orthogonal routing of one edge around boxes. Used where the layered layout cannot route: after the user has
 * moved a symbol, its position is kept and only the edges are led around the symbols.
 */
export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; width: number; height: number }
export type Side = 'left' | 'right' | 'top' | 'bottom';
/** `stub`: how far the edge must leave straight, e.g. past the name of its port. */
export interface Anchor extends Point { side: Side; stub?: number }

const STUB = 16;
const CLEAR = 8;
const BEND = 30;

const OUT: Record<Side, Point> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };

/** True when the straight segment a-b runs through the inside of the box (running along its border does not). */
export function crosses(a: Point, b: Point, box: Rect): boolean {
    return Math.min(a.x, b.x) < box.x + box.width - 0.5 && Math.max(a.x, b.x) > box.x + 0.5
        && Math.min(a.y, b.y) < box.y + box.height - 0.5 && Math.max(a.y, b.y) > box.y + 0.5;
}

/** Drops repeated points and the middle of straight runs. */
export function simplify(points: Point[]): Point[] {
    const out: Point[] = [];
    for (const point of points) {
        const last = out[out.length - 1];
        if (last && Math.abs(last.x - point.x) < 0.5 && Math.abs(last.y - point.y) < 0.5) continue;
        const before = out[out.length - 2];
        if (before && last && ((Math.abs(before.x - last.x) < 0.5 && Math.abs(last.x - point.x) < 0.5)
            || (Math.abs(before.y - last.y) < 0.5 && Math.abs(last.y - point.y) < 0.5))) out.pop();
        out.push(point);
    }
    return out;
}

const sorted = (values: number[]) => [...new Set(values.map(Math.round))].sort((a, b) => a - b);

/** A* over the grid spanned by the box borders; bends cost extra so that routes stay simple. */
export function route(from: Anchor, to: Anchor, obstacles: Rect[]): Point[] {
    const stub = (anchor: Anchor) => ({
        x: Math.round(anchor.x + OUT[anchor.side].x * (anchor.stub ?? STUB)), y: Math.round(anchor.y + OUT[anchor.side].y * (anchor.stub ?? STUB)),
    });
    const start = stub(from);
    const end = stub(to);
    const grown = obstacles.map(box => ({ x: box.x - CLEAR, y: box.y - CLEAR, width: box.width + 2 * CLEAR, height: box.height + 2 * CLEAR }))
        // A box that covers an end (overlapping symbols) cannot be avoided.
        .filter(box => ![start, end].some(p => crosses(p, { x: p.x + 0.01, y: p.y + 0.01 }, box)));
    const xs = sorted([start.x, end.x, (start.x + end.x) / 2, ...grown.flatMap(b => [b.x, b.x + b.width])]);
    const ys = sorted([start.y, end.y, (start.y + end.y) / 2, ...grown.flatMap(b => [b.y, b.y + b.height])]);
    const goalX = xs.indexOf(end.x);
    const goalY = ys.indexOf(end.y);

    // State: grid point and the direction it was entered in (0 horizontal, 1 vertical).
    const key = (i: number, j: number, d: number) => (j * xs.length + i) * 2 + d;
    const cost = new Map<number, number>();
    const parent = new Map<number, number>();
    const heap: [number, number, number, number, number][] = [];
    const push = (estimate: number, i: number, j: number, d: number, spent: number) => {
        heap.push([estimate, i, j, d, spent]);
        for (let at = heap.length - 1; at > 0;) {
            const up = (at - 1) >> 1;
            if (heap[up][0] <= heap[at][0]) break;
            [heap[up], heap[at]] = [heap[at], heap[up]];
            at = up;
        }
    };
    const pop = () => {
        const top = heap[0];
        const last = heap.pop()!;
        if (heap.length) {
            heap[0] = last;
            for (let at = 0; ;) {
                let next = at;
                for (const child of [2 * at + 1, 2 * at + 2]) if (child < heap.length && heap[child][0] < heap[next][0]) next = child;
                if (next === at) break;
                [heap[next], heap[at]] = [heap[at], heap[next]];
                at = next;
            }
        }
        return top;
    };
    const first = key(xs.indexOf(start.x), ys.indexOf(start.y), OUT[from.side].x ? 0 : 1);
    cost.set(first, 0);
    push(0, xs.indexOf(start.x), ys.indexOf(start.y), OUT[from.side].x ? 0 : 1, 0);
    while (heap.length) {
        const [, i, j, d, spent] = pop();
        const here = key(i, j, d);
        if (spent > cost.get(here)!) continue;
        if (i === goalX && j === goalY) {
            const path: Point[] = [];
            for (let at: number | undefined = here; at !== undefined; at = parent.get(at)) {
                const cell = at >> 1;
                path.unshift({ x: xs[cell % xs.length], y: ys[Math.floor(cell / xs.length)] });
            }
            return simplify([from, ...path, to].map(p => ({ x: p.x, y: p.y })));
        }
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const ni = i + di;
            const nj = j + dj;
            if (ni < 0 || nj < 0 || ni >= xs.length || nj >= ys.length) continue;
            const a = { x: xs[i], y: ys[j] };
            const b = { x: xs[ni], y: ys[nj] };
            if (grown.some(box => crosses(a, b, box))) continue;
            const nd = di ? 0 : 1;
            const next = key(ni, nj, nd);
            const total = spent + Math.abs(b.x - a.x) + Math.abs(b.y - a.y) + (nd === d ? 0 : BEND);
            if (total >= (cost.get(next) ?? Infinity)) continue;
            cost.set(next, total);
            parent.set(next, here);
            push(total + Math.abs(b.x - end.x) + Math.abs(b.y - end.y), ni, nj, nd, total);
        }
    }
    // Boxed in: a plain elbow is the best that can be drawn.
    return simplify([from, start, { x: end.x, y: start.y }, end, to].map(p => ({ x: p.x, y: p.y })));
}
