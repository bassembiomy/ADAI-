/**
 * Lines the user formed: the points of such a line, and what dragging a segment, a bend or an end makes of it. Pure.
 * A rectilinear line only has horizontal and vertical segments; an oblique or curved one goes straight from bend to bend.
 */
import type { Attachment, Layout, LineShape } from '../../project/types';
import { anchor, ancestorsOf, hasSidePorts, type Routed } from './elkLayout';
import type { DiagramEdge, DiagramNode } from './projection';
import { crosses, route, simplify, type Anchor, type Point, type Rect, type Side } from './router';

export type LineStyle = LineShape['style'];

/** One end of a line, in diagram coordinates. */
export interface LineEnd {
    box: Rect;
    /** Set for a port: the line always ends there. */
    port?: Anchor;
    /** The symbol contains the other end, so the line runs inside it. */
    around: boolean;
    /** A small symbol without straight sides: a line meets it in the middle of a side. */
    small: boolean;
}
export interface LineEnds { source: LineEnd; target: LineEnd; origin: Point }

export const lineKey = (edgeId: string) => `line:${edgeId}`;
const SMALL = ['diamond', 'start', 'done', 'terminate', 'dot', 'port'];
const JOG = 16;
const SNAP = 6;
const flat = (side: Side) => side === 'left' || side === 'right';
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const round = (p: Point): Point => ({ x: Math.round(p.x), y: Math.round(p.y) });
const plus = (p: Point, by: Point): Point => ({ x: p.x + by.x, y: p.y + by.y });
const minus = (p: Point, by: Point): Point => ({ x: p.x - by.x, y: p.y - by.y });

/** The innermost symbol that holds both ends (it may be one of them); undefined for the diagram itself. */
export function commonContainer(edge: DiagramEdge, above: (id: string) => Set<string>): string | undefined {
    const target = new Set([edge.target, ...above(edge.target)]);
    // From the inside out. A line from a symbol to itself runs in what surrounds the symbol.
    return [...(edge.source === edge.target ? [] : [edge.source]), ...above(edge.source)].find(id => target.has(id));
}

export function lineEnds(edge: DiagramEdge, byId: Map<string, DiagramNode>, above: ReturnType<typeof ancestorsOf>, boxes: Map<string, Rect>, ports: Routed['ports']): LineEnds | null {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    const from = boxes.get(edge.source);
    const to = boxes.get(edge.target);
    if (!source || !target || !from || !to) return null;
    const end = (node: DiagramNode, box: Rect, handle: string | undefined, other: DiagramNode, otherBox: Rect): LineEnd => ({
        box, around: above(other.id).has(node.id), small: SMALL.includes(node.shape),
        port: hasSidePorts(node) && node.ports.some(port => port.id === handle) && ports[node.id] ? anchor(node, box, handle, otherBox, ports) : undefined,
    });
    const container = commonContainer(edge, above);
    const box = container ? boxes.get(container) : undefined;
    return {
        source: end(source, from, edge.sourceHandle, target, to), target: end(target, to, edge.targetHandle, source, from),
        origin: box ? { x: box.x, y: box.y } : { x: 0, y: 0 },
    };
}

/** The place on the border of the symbol that is nearest to a point. */
export function attach(end: LineEnd, point: Point): Attachment {
    const { x, y, width, height } = end.box;
    const across = clamp((point.x - x) / width, 0, 1);
    const down = clamp((point.y - y) / height, 0, 1);
    const at = { x: x + across * width, y: y + down * height };
    const distance = (px: number, py: number) => Math.abs(point.x - px) + Math.abs(point.y - py);
    const sides: [Side, number][] = [['left', distance(x, at.y)], ['right', distance(x + width, at.y)], ['top', distance(at.x, y)], ['bottom', distance(at.x, y + height)]];
    const side = sides.reduce((best, item) => item[1] < best[1] ? item : best)[0];
    return { side, at: end.small ? 0.5 : flat(side) ? down : across };
}

const pointOf = ({ box }: LineEnd, { side, at }: Attachment): Point => ({
    x: side === 'left' ? box.x : side === 'right' ? box.x + box.width : box.x + at * box.width,
    y: side === 'top' ? box.y : side === 'bottom' ? box.y + box.height : box.y + at * box.height,
});

/** Where the line leaves the symbol. When the symbol was moved past the next point, the line leaves on the other side. */
function leave(end: LineEnd, attachment: Attachment, next: Point): Anchor {
    if (end.port) return end.port;
    const { box } = end;
    let { side } = attachment;
    if (end.around) return { ...pointOf(end, attachment), side: ({ left: 'right', right: 'left', top: 'bottom', bottom: 'top' } as const)[side] };
    if (flat(side)) side = next.x < box.x ? 'left' : next.x > box.x + box.width ? 'right' : side;
    else side = next.y < box.y ? 'top' : next.y > box.y + box.height ? 'bottom' : side;
    return { ...pointOf(end, { side, at: attachment.at }), side };
}

/** Joins the points by horizontal and vertical segments only; bends next to an end follow it. */
function rectilinear(a: Anchor, bends: Point[], b: Anchor): Point[] {
    const inner = bends.map(p => ({ ...p }));
    if (inner.length) {
        const [first, last] = [inner[0], inner[inner.length - 1]];
        if (flat(a.side)) first.y = a.y; else first.x = a.x;
        if (flat(b.side)) last.y = b.y; else last.x = b.x;
    }
    const all: Point[] = [a, ...inner, b];
    const out: Point[] = [{ x: a.x, y: a.y }];
    let across = !flat(a.side);
    for (let i = 1; i < all.length; i++) {
        const from = all[i - 1];
        const to = all[i];
        const slanted = Math.abs(from.x - to.x) > 0.5 && Math.abs(from.y - to.y) > 0.5;
        if (slanted) {
            // It leaves the end `a` as its side says, turns at a bend, and arrives at `b` as its side says.
            const levelOut = i === 1 ? flat(a.side) : across;
            if (i === all.length - 1 && levelOut === flat(b.side)) {
                if (levelOut) { const x = (from.x + to.x) / 2; out.push({ x, y: from.y }, { x, y: to.y }); }
                else { const y = (from.y + to.y) / 2; out.push({ x: from.x, y }, { x: to.x, y }); }
            } else out.push(levelOut ? { x: to.x, y: from.y } : { x: from.x, y: to.y });
        }
        out.push({ x: to.x, y: to.y });
        const [before, end] = out.slice(-2);
        across = Math.abs(before.x - end.x) < 0.5;
    }
    return simplify(out);
}

/** The points of a formed line, for where its ends are now. */
export function linePoints(ends: LineEnds, shape: LineShape): { points: Point[]; from: Anchor; to: Anchor } {
    const bends = shape.points.map(p => plus(p, ends.origin));
    const middle = ({ box }: LineEnd) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    const from = leave(ends.source, shape.from, bends[0] ?? ends.target.port ?? middle(ends.target));
    const to = leave(ends.target, shape.to, bends[bends.length - 1] ?? ends.source.port ?? middle(ends.source));
    if (shape.style !== 'rectilinear') return { points: [{ x: from.x, y: from.y }, ...bends, { x: to.x, y: to.y }], from, to };
    const points = rectilinear(from, bends, to);
    // A symbol moved onto its own line: until it is moved away again the line is led around it.
    const boxes = [ends.source, ends.target].filter(end => !end.around).map(end => end.box);
    const blocked = points.some((p, i) => i > 0 && boxes.some(box => crosses(points[i - 1], p, box)));
    return { points: blocked ? route(from, to, boxes) : points, from, to };
}

/** The shape of a line as it is drawn now, to start forming it. */
export function shapeOf(ends: LineEnds, points: Point[], style: LineStyle = 'rectilinear'): LineShape {
    return {
        style, points: points.slice(1, -1).map(p => round(minus(p, ends.origin))),
        from: attach(ends.source, points[0]), to: attach(ends.target, points[points.length - 1]),
    };
}

const near = (value: number, targets: number[]) => targets.find(target => Math.abs(target - value) <= SNAP) ?? value;

/** Nearest place on the segment a-b. */
export function onSegment(a: Point, b: Point, p: Point): Point {
    const length = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    const t = length ? clamp(((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / length, 0, 1) : 0;
    return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

/**
 * Segment `index` of the drawn points dragged from `grab` to `to`. A rectilinear segment moves sideways; at a symbol
 * the end slides along the border as far as it goes, then (and at a port always) the line gets a new bend. With `split`
 * only the half between the grabbed place and the nearer corner moves. Another line gets a bend at the grabbed place.
 */
export function dragSegment(ends: LineEnds, shape: LineShape, drawn: Point[], index: number, grab: Point, to: Point, split = false): LineShape {
    const base = shapeOf(ends, drawn, shape.style);
    if (shape.style !== 'rectilinear') {
        const bends = drawn.slice(1, -1);
        bends.splice(index, 0, to);
        return { ...shape, points: bends.map(p => round(minus(p, ends.origin))) };
    }
    const points = drawn.map(p => ({ ...p }));
    let at = index;
    if (split) {
        const middle = onSegment(points[at], points[at + 1], grab);
        const length = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
        const later = length(middle, points[at + 1]) < length(points[at], middle);
        points.splice(at + 1, 0, { ...middle }, { ...middle });
        if (later) at += 2;
    }
    const [a, b] = [points[at], points[at + 1]];
    // The direction the segment moves in. A split segment may be of any length, so ask the drawn one.
    const level = Math.abs(drawn[index].y - drawn[index + 1].y) < 0.5;
    const key = level ? 'y' : 'x';
    const along = level ? 'x' : 'y';
    const neighbours = [points[at - 1], points[at + 2]].filter(Boolean).map(p => p[key]);
    const value = near(a[key] + to[key] - grab[key], [a[key], ...neighbours, points[0][key], points[points.length - 1][key]]);
    const direction = Math.sign(b[along] - a[along]) || 1;
    const jog = Math.min(JOG, Math.abs(b[along] - a[along]) / 2);
    let { from, to: until } = base;
    /** The moved corner at an end of the line, and the bends that lead to it. */
    const corner = (end: LineEnd, attachment: Attachment, point: Point, sign: number): { attachment: Attachment; bends: Point[] } => {
        const [low, size] = level ? [end.box.y, end.box.height] : [end.box.x, end.box.width];
        const share = (value - low) / size;
        if (!end.port && !end.small && flat(attachment.side) === level && share >= 0 && share <= 1) return { attachment: { ...attachment, at: share }, bends: [] };
        const out = point[along] + sign * jog;
        return { attachment, bends: [{ [along]: out, [key]: point[key] } as unknown as Point, { [along]: out, [key]: value } as unknown as Point] };
    };
    const bends: Point[] = points.slice(1, at);
    if (at === 0) {
        const moved = corner(ends.source, from, a, direction);
        from = moved.attachment;
        bends.push(...moved.bends);
    } else bends.push({ ...a, [key]: value });
    if (at + 1 === points.length - 1) {
        const moved = corner(ends.target, until, b, -direction);
        until = moved.attachment;
        bends.push(...moved.bends.reverse());
    } else bends.push({ ...b, [key]: value }, ...points.slice(at + 2, -1));
    return { style: 'rectilinear', points: bends.map(p => round(minus(p, ends.origin))), from, to: until };
}

/** Bend `index` of an oblique or curved line dragged to a place; it snaps level with the points beside it. */
export function dragBend(ends: LineEnds, shape: LineShape, index: number, to: Point): LineShape {
    const drawn = linePoints(ends, shape).points;
    const beside = [drawn[index], drawn[index + 2]];
    const at = { x: near(to.x, beside.map(p => p.x)), y: near(to.y, beside.map(p => p.y)) };
    return { ...shape, points: shape.points.map((p, i) => i === index ? round(minus(at, ends.origin)) : p) };
}

export const removeBend = (shape: LineShape, index: number): LineShape => ({ ...shape, points: shape.points.filter((_, i) => i !== index) });

/** An end dragged along the border of its symbol. On another side a rectilinear line is led there anew. */
export function dragEnd(ends: LineEnds, shape: LineShape, which: 'from' | 'to', to: Point): LineShape {
    const end = which === 'from' ? ends.source : ends.target;
    if (end.port) return shape;
    const place = attach(end, to);
    if (Math.abs(place.at - 0.5) * (flat(place.side) ? end.box.height : end.box.width) <= SNAP) place.at = 0.5;
    const next = { ...shape, [which]: place };
    if (shape.style !== 'rectilinear' || place.side === shape[which].side) return next;
    const anchorOf = (one: LineEnd, attachment: Attachment): Anchor => one.port ?? { ...pointOf(one, attachment), side: attachment.side };
    const boxes = [ends.source, ends.target].filter(one => !one.around).map(one => one.box);
    const points = route(anchorOf(ends.source, next.from), anchorOf(ends.target, next.to), boxes);
    return { ...next, points: points.slice(1, -1).map(p => round(minus(p, ends.origin))) };
}

/** After a drag: without the bends that no longer bend. */
export function settle(ends: LineEnds, shape: LineShape): LineShape {
    const { points } = linePoints(ends, shape);
    if (shape.style === 'rectilinear') return { ...shape, points: points.slice(1, -1).map(p => round(minus(p, ends.origin))) };
    const kept = shape.points.filter((_, i) => {
        const on = onSegment(points[i], points[i + 2], points[i + 1]);
        return Math.hypot(on.x - points[i + 1].x, on.y - points[i + 1].y) > 3;
    });
    return { ...shape, points: kept };
}

/** The line in another style. An automatic line becomes straight; a formed one keeps its bends. */
export function restyle(ends: LineEnds, drawn: Point[], shape: LineShape | undefined, style: LineStyle): LineShape {
    const now = shape ?? shapeOf(ends, drawn);
    return settle(ends, { ...now, style, points: shape || style === 'rectilinear' ? now.points : [] });
}

/** Path of the line. A curve goes through its bends and leaves each symbol at a right angle. */
export function linePath(points: Point[], style: LineStyle, from?: Anchor, to?: Anchor): string {
    const text = (p: Point) => `${Math.round(p.x * 100) / 100},${Math.round(p.y * 100) / 100}`;
    if (style !== 'curved' || !from || !to) return points.map((p, i) => `${i ? 'L' : 'M'}${text(p)}`).join(' ');
    const last = points.length - 1;
    const outward = ({ side }: Anchor): Point => ({ x: side === 'left' ? -1 : side === 'right' ? 1 : 0, y: side === 'top' ? -1 : side === 'bottom' ? 1 : 0 });
    const length = (i: number) => Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    /** Direction through a bend: that of the points beside it. */
    const through = (i: number): Point => {
        const by = minus(points[i + 1], points[i - 1]);
        const size = Math.hypot(by.x, by.y) || 1;
        return { x: by.x / size, y: by.y / size };
    };
    const [start, end] = [outward(from), outward(to)];
    return points.slice(0, last).reduce((path, p, i) => {
        const reach = length(i) / 3;
        const leaving = i === 0 ? start : through(i);
        const arriving = i + 1 === last ? { x: -end.x, y: -end.y } : through(i + 1);
        const next = points[i + 1];
        return `${path} C${text({ x: p.x + leaving.x * reach, y: p.y + leaving.y * reach })} ${text({ x: next.x - arriving.x * reach, y: next.y - arriving.y * reach })} ${text(next)}`;
    }, `M${text(points[0])}`);
}

/**
 * The layout after a line was formed. Its two symbols (and what holds them, inside the common container) keep the
 * place they have now: otherwise the next automatic arrangement would move them away from the bends.
 */
export function withLine(layout: Record<string, Layout>, edge: DiagramEdge, entry: Layout | null, nodes: DiagramNode[], positions: Record<string, Layout>): Record<string, Layout> {
    const { [lineKey(edge.id)]: _before, ...rest } = layout;
    if (!entry || (!entry.line && !entry.x && !entry.y)) return rest;
    const out = { ...rest, [lineKey(edge.id)]: entry };
    if (!entry.line) return out;
    const above = ancestorsOf(nodes);
    const container = commonContainer(edge, above);
    const outside = new Set(container ? [container, ...above(container)] : []);
    for (const id of [edge.source, edge.target].flatMap(end => [end, ...above(end)])) {
        if (!outside.has(id) && !out[id] && positions[id]) out[id] = { x: positions[id].x, y: positions[id].y }; // not rounded: a moved symbol gets its other lines rerouted
    }
    return out;
}
