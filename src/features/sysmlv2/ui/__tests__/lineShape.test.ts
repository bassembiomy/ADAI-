/** Forming a line by hand: what a drag makes of it, and that it stays joined to its symbols. */
import { describe, expect, it } from 'vitest';
import type { LineShape } from '../../project/types';
import { layoutDiagram } from '../diagrams/elkLayout';
import { attach, dragBend, dragEnd, dragSegment, lineKey, linePath, linePoints, restyle, settle, shapeOf, withLine, type LineEnds } from '../diagrams/lineShape';
import { crosses, type Point } from '../diagrams/router';

const end = (x: number, y: number, extra = {}) => ({ box: { x, y, width: 100, height: 60 }, around: false, small: false, ...extra });
const ends = (extra: Partial<LineEnds> = {}): LineEnds => ({ source: end(0, 0), target: end(300, 200), origin: { x: 0, y: 0 }, ...extra });
/** From the right of the source to the left of the target. */
const drawn: Point[] = [{ x: 100, y: 30 }, { x: 200, y: 30 }, { x: 200, y: 230 }, { x: 300, y: 230 }];
const square = (points: Point[]) => points.every((p, i) => !i || Math.abs(p.x - points[i - 1].x) < 0.5 || Math.abs(p.y - points[i - 1].y) < 0.5);
const drag = (at: LineEnds, points: Point[], index: number, grab: Point, to: Point, split = false) => {
    const shape = settle(at, dragSegment(at, shapeOf(at, points), points, index, grab, to, split));
    return { shape, points: linePoints(at, shape).points };
};

describe('a rectilinear line', () => {
    it('keeps its drawing when it is taken over', () => {
        expect(linePoints(ends(), shapeOf(ends(), drawn)).points).toEqual(drawn);
    });
    it('moves a middle segment sideways', () => {
        expect(drag(ends(), drawn, 1, { x: 200, y: 100 }, { x: 250, y: 140 }).points)
            .toEqual([{ x: 100, y: 30 }, { x: 250, y: 30 }, { x: 250, y: 230 }, { x: 300, y: 230 }]);
    });
    it('slides an end along the border, and bends beyond it', () => {
        expect(drag(ends(), drawn, 0, { x: 150, y: 30 }, { x: 150, y: 45 }).points[0]).toEqual({ x: 100, y: 45 });
        const beyond = drag(ends(), drawn, 0, { x: 150, y: 30 }, { x: 150, y: 120 }).points;
        expect(beyond).toEqual([{ x: 100, y: 30 }, { x: 116, y: 30 }, { x: 116, y: 120 }, { x: 200, y: 120 }, { x: 200, y: 230 }, { x: 300, y: 230 }]);
    });
    it('leaves a port where it is', () => {
        const at = ends({ source: end(0, 0, { port: { x: 106.5, y: 30, side: 'right' } }) });
        const { points } = drag(at, [{ x: 106.5, y: 30 }, ...drawn.slice(1)], 0, { x: 150, y: 30 }, { x: 150, y: 45 });
        expect(points[0]).toEqual({ x: 106.5, y: 30 });
        expect(points[2].y).toBe(45);
        expect(square(points)).toBe(true);
    });
    it('splits a segment with Shift', () => {
        const { points } = drag(ends(), drawn, 1, { x: 200, y: 180 }, { x: 260, y: 180 }, true);
        expect(points).toEqual([{ x: 100, y: 30 }, { x: 200, y: 30 }, { x: 200, y: 180 }, { x: 260, y: 180 }, { x: 260, y: 230 }, { x: 300, y: 230 }]);
    });
    it('loses a bend that is dragged level with its neighbour', () => {
        const level = ends({ target: end(300, 0) });
        const bent = [{ x: 100, y: 30 }, { x: 150, y: 30 }, { x: 150, y: 120 }, { x: 250, y: 120 }, { x: 250, y: 30 }, { x: 300, y: 30 }];
        expect(drag(level, bent, 2, { x: 200, y: 120 }, { x: 200, y: 33 }).points).toEqual([{ x: 100, y: 30 }, { x: 300, y: 30 }]);
    });
    it('stays square, joined and off its own symbols wherever these are moved', () => {
        const shape = shapeOf(ends(), drawn);
        for (let x = -400; x <= 700; x += 55) {
            for (let y = -300; y <= 500; y += 45) {
                if (x > -101 && x < 101 && y > -61 && y < 61) continue; // the symbols overlap
                const at = ends({ target: end(x, y) });
                const { points } = linePoints(at, shape);
                expect(square(points)).toBe(true);
                const last = points[points.length - 1];
                expect([x, x + 100]).toContain(last.x);
                expect(last.y).toBe(y + 30);
                if (Math.abs(x) > 150 || Math.abs(y) > 110) points.forEach((p, i) => { if (i) for (const box of [at.source.box, at.target.box]) expect(crosses(points[i - 1], p, box)).toBe(false); });
            }
        }
    });
    it('stays square for random drags', () => {
        let seed = 7;
        const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
        let points = drawn;
        for (let i = 0; i < 2000; i++) {
            const index = random(points.length - 1);
            const grab = { x: (points[index].x + points[index + 1].x) / 2, y: (points[index].y + points[index + 1].y) / 2 };
            const result = drag(ends(), points, index, grab, { x: random(600) - 100, y: random(500) - 100 }, random(4) === 0);
            expect(square(result.points)).toBe(true);
            expect(result.points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
            points = result.points.length > 12 ? drawn : result.points;
        }
    });
    it('goes to another side of the symbol with its end', () => {
        const shape = dragEnd(ends(), shapeOf(ends(), drawn), 'to', { x: 352, y: 195 });
        expect(shape.to).toEqual({ side: 'top', at: 0.5 });
        const { points } = linePoints(ends(), shape);
        expect(points[points.length - 1]).toEqual({ x: 350, y: 200 });
        expect(points[points.length - 2].x).toBe(350);
    });
});

describe('an oblique or curved line', () => {
    it('starts straight, bends where it is dragged, and straightens again', () => {
        let shape: LineShape = restyle(ends(), drawn, undefined, 'oblique');
        let { points } = linePoints(ends(), shape);
        expect(points).toEqual([{ x: 100, y: 30 }, { x: 300, y: 230 }]);
        shape = dragSegment(ends(), shape, points, 0, { x: 200, y: 130 }, { x: 180, y: 220 });
        ({ points } = linePoints(ends(), shape));
        expect(points[1]).toEqual({ x: 180, y: 220 });
        expect(settle(ends(), dragBend(ends(), shape, 0, { x: 201, y: 130 })).points).toEqual([]);
    });
    it('draws a curve through the bends', () => {
        const shape: LineShape = { ...restyle(ends(), drawn, undefined, 'curved'), points: [{ x: 180, y: 220 }] };
        const { points, from, to } = linePoints(ends(), shape);
        expect(linePath(points, 'curved', from, to)).toMatch(/^M100,30 C.* 180,220 C.* 300,230$/);
    });
});

it('ends in the middle of a side of a small symbol', () => {
    expect(attach(end(0, 0, { small: true }), { x: 100, y: 5 })).toEqual({ side: 'right', at: 0.5 });
});

describe('the stored line', () => {
    const node = (id: string, parentId?: string) => ({ id, element: null, shape: 'usage', keyword: '', title: id, suffix: '', compartments: [], ports: [], parentId }) as any;
    const nodes = [node('box'), node('a', 'box'), node('b', 'box'), node('c')];
    const edge = { id: 'e', source: 'a', target: 'b', kind: 'connection' } as any;
    const positions = Object.fromEntries(nodes.map((item, i) => [item.id, { x: i * 10.4, y: 0 }]));

    it('fixes its symbols, and not what contains both', () => {
        const entry = { x: 0, y: 0, line: shapeOf(ends(), drawn) };
        const layout = withLine({}, edge, entry, nodes, positions);
        expect(Object.keys(layout).sort()).toEqual(['a', 'b', lineKey('e')]);
        expect(layout.a).toEqual(positions.a);
        expect(withLine(layout, edge, null, nodes, positions)).toEqual({ a: layout.a, b: layout.b });
    });
    it('moves with the symbol that contains it', () => {
        const at = ends({ origin: { x: 20, y: 10 } });
        const shape = shapeOf(at, drawn);
        const by = (box: { box: any }) => ({ ...box, box: { ...box.box, x: box.box.x + 70, y: box.box.y + 5 } });
        const moved = { source: by(at.source), target: by(at.target), origin: { x: 90, y: 15 } } as LineEnds;
        expect(linePoints(moved, shape).points).toEqual(drawn.map(p => ({ x: p.x + 70, y: p.y + 5 })));
    });
});

it('a moved symbol leaves the other lines as they were', async () => {
    const node = (id: string) => ({ id, element: null, shape: 'usage', keyword: '', title: id, suffix: '', compartments: [], ports: [] }) as any;
    const projection = { nodes: ['a', 'b', 'c', 'd', 'e'].map(node), edges: [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd'], ['d', 'e']].map(([source, target]) => ({ id: source + target, source, target, kind: 'connection' })) } as any;
    const before = await layoutDiagram(projection);
    const after = await layoutDiagram(projection, { e: { x: before.positions.e.x + 400, y: before.positions.e.y + 200 } });
    for (const id of ['ab', 'ac', 'bd', 'cd']) expect(after.routes[id]).toEqual(before.routes[id]);
    // Forming a line fixes its two symbols where they are, which leaves every other line alone too.
    const edge = projection.edges[0];
    const entry = { x: 0, y: 0, line: { style: 'oblique' as const, points: [], from: { side: 'bottom' as const, at: 0.5 }, to: { side: 'top' as const, at: 0.5 } } };
    const formed = await layoutDiagram(projection, withLine({}, edge, entry, projection.nodes, before.positions));
    expect(formed.routes).toEqual(before.routes);
    expect(after.routes.de).not.toEqual(before.routes.de);
});
