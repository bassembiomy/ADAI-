/**
 * A diagram of the screen as a standalone SVG for print: the same projection, placement and lines as `Canvas`, all
 * styling in attributes (the Word export renders each SVG alone).
 */
import type { KernelElement } from '../client/types';
import type { Layout } from '../project/types';
import { escapeHtml } from '../../reporting/reportDiagramModel';
import { ancestorsOf, hasSidePorts, layoutDiagram, longestMiddle, nodeBoxes } from '../ui/diagrams/elkLayout';
import { sizeOf, type Size } from '../ui/diagrams/layout';
import { lineEnds, lineKey, linePath, linePoints } from '../ui/diagrams/lineShape';
import type { DiagramNode, Message, Projection } from '../ui/diagrams/projection';
import type { Point, Rect } from '../ui/diagrams/router';
import { displayName, typingSuffix } from '../ui/model';
import { EDGE_STYLES, keywordLabel, type MarkerName } from '../ui/notation/notation';

export interface Figure {
    svg: string;
    width: number;
    height: number;
    shortened: string[];
    /** Pieces at a readable size, for a diagram too large for one page. */
    details: { svg: string; wide: boolean }[];
}

const INK = '#1f2933';
const NAVY = '#0b3445';
const LINE = '#334e68';
const MUTED = '#52606d';
const PAPER = '#ffffff';
const BAND = '#eef2f6';
const FONT = "Segoe UI, Helvetica, Arial, sans-serif";
/** As `elkLayout` places port squares. */
const PORT_OUT = 6.5;
const MARGIN = 12;

/** A page and a part of it in CSS pixels, upright and on its side; symbol text stays legible down to about this scale. */
const PAGES = [{ wide: false, width: 680, height: 880 }, { wide: true, width: 980, height: 620 }];
const READABLE = 0.65;
const DETAIL = 0.75;
const MOST_DETAILS = 24;

/** Room per character, on the generous side. */
const perChar = (size: number, bold?: boolean) => (size >= 11 ? (bold ? 6.5 : 6.2) : 5.6);
const n = (value: number) => String(Math.round(value * 100) / 100 || 0);
const attrs = (list: Record<string, string | number | undefined>) => Object.entries(list)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ` ${key}="${typeof value === 'number' ? n(value) : escapeHtml(value!)}"`).join('');
const tag = (name: string, list: Record<string, string | number | undefined>, inner?: string) =>
    inner === undefined ? `<${name}${attrs(list)}/>` : `<${name}${attrs(list)}>${inner}</${name}>`;
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Collects the drawing, what it covers and the texts that had to be cut. */
class Drawing {
    private parts: string[] = [];
    /** Symbols that a cut should not go through. */
    readonly solid: Rect[] = [];
    private box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    readonly markers = new Set<MarkerName>();
    readonly cut = new Set<string>();

    constructor(readonly prefix: string) {}

    cover(x: number, y: number) {
        const box = this.box;
        box.left = Math.min(box.left, x);
        box.top = Math.min(box.top, y);
        box.right = Math.max(box.right, x);
        box.bottom = Math.max(box.bottom, y);
    }

    rect(r: Rect, style: Record<string, string | number | undefined> = {}) {
        this.cover(r.x, r.y);
        this.cover(r.x + r.width, r.y + r.height);
        this.add(tag('rect', { x: r.x, y: r.y, width: r.width, height: r.height, fill: PAPER, stroke: LINE, 'stroke-width': 1.3, ...style }));
    }

    polygon(points: [number, number][], style: Record<string, string | number | undefined> = {}) {
        points.forEach(([x, y]) => this.cover(x, y));
        this.add(tag('polygon', { points: points.map(([x, y]) => `${n(x)},${n(y)}`).join(' '), fill: PAPER, stroke: LINE, 'stroke-width': 1.3, ...style }));
    }

    circle(x: number, y: number, r: number, style: Record<string, string | number | undefined> = {}) {
        this.cover(x - r, y - r);
        this.cover(x + r, y + r);
        this.add(tag('circle', { cx: x, cy: y, r, fill: INK, ...style }));
    }

    line(x1: number, y1: number, x2: number, y2: number, style: Record<string, string | number | undefined> = {}) {
        this.cover(x1, y1);
        this.cover(x2, y2);
        this.add(tag('line', { x1, y1, x2, y2, stroke: LINE, 'stroke-width': 1.2, ...style }));
    }

    add(part: string) { this.parts.push(part); }

    /** What `draw` adds leads to `anchor` when clicked; it looks the same. */
    linked(anchor: string | undefined, draw: () => void) {
        const from = this.parts.length;
        draw();
        if (anchor) this.parts.push(tag('a', { href: `#${anchor}`, 'text-decoration': 'none' }, this.parts.splice(from).join('')));
    }

    /** `max`: the room inside a symbol; a longer text is cut and kept for the list under the figure. */
    text(x: number, y: number, content: string, options: { size?: number; max?: number; anchor?: 'start' | 'middle' | 'end'; fill?: string; bold?: boolean; italic?: boolean } = {}) {
        const { size = 11, max, anchor = 'middle', fill = INK, bold, italic } = options;
        const full = flat(content);
        if (!full) return;
        let shown = full;
        if (max !== undefined) {
            const room = Math.max(1, Math.floor(max / perChar(size, bold)));
            if (full.length > room) {
                shown = `${full.slice(0, room - 1).trimEnd()}…`;
                this.cut.add(full);
            }
        }
        const width = shown.length * perChar(size, bold);
        const left = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
        this.cover(left, y - size);
        this.cover(left + width, y + 3);
        this.add(tag('text', {
            x, y, 'font-family': FONT, 'font-size': size, 'text-anchor': anchor, fill, 'font-weight': bold ? 600 : undefined,
            'font-style': italic ? 'italic' : undefined, 'data-max': max,
        }, escapeHtml(shown)));
    }

    finish(label: string): Figure {
        const { left, top, right, bottom } = Number.isFinite(this.box.left) ? this.box : { left: 0, top: 0, right: 1, bottom: 1 };
        const all = { x: left - MARGIN, y: top - MARGIN, width: Math.ceil(right - left + 2 * MARGIN), height: Math.ceil(bottom - top + 2 * MARGIN) };
        const defs = [...this.markers].sort().map(name => marker(this.prefix, name)).join('');
        const body = `${defs ? `<defs>${defs}</defs>` : ''}${this.parts.join('')}`;
        const svg = (view: Rect, content: string, name: string) => tag('svg', {
            xmlns: 'http://www.w3.org/2000/svg', width: view.width, height: view.height, viewBox: `${n(view.x)} ${n(view.y)} ${n(view.width)} ${n(view.height)}`,
            role: 'img', 'aria-label': name,
        }, content);
        const details = pieces(all, this.solid).map(({ view, wide }, index) => ({
            // Ids are unique in the report.
            wide, svg: svg(view, body.split(`id="${this.prefix}-`).join(`id="${this.prefix}d${index}-`).split(`url(#${this.prefix}-`).join(`url(#${this.prefix}d${index}-`), `${label}, part ${index + 1}`),
        }));
        return { svg: svg(all, body, label), width: all.width, height: all.height, shortened: [...this.cut], details };
    }
}

/** Where to cut one direction: as far as a page reaches, at the place in its second half that splits the fewest symbols. */
function cuts(from: number, length: number, page: number, taken: [number, number][]): [number, number][] {
    const out: [number, number][] = [];
    const split = (at: number) => taken.filter(([a, b]) => a < at && b > at).length;
    for (let at = from; at < from + length - 1;) {
        let end = Math.min(from + length, at + page);
        if (end < from + length) {
            const places = [end, ...taken.flatMap(([a, b]) => [a - 4, b + 4]).filter(place => place > at + page / 2 && place < end)];
            end = places.sort((a, b) => split(a) - split(b) || b - a)[0];
        }
        out.push([at, end - at]);
        at = end;
    }
    return out;
}

/** Nothing when the whole diagram can be read on one page. */
function pieces(all: Rect, solid: Rect[]): { view: Rect; wide: boolean }[] {
    if (PAGES.some(page => Math.min(page.width / all.width, page.height / all.height) >= READABLE)) return [];
    const [best] = PAGES.map(page => {
        const rows = cuts(all.y, all.height, page.height / DETAIL, solid.map(r => [r.y, r.y + r.height]));
        // Each strip is cut where its own symbols leave room.
        const found = rows.flatMap(([y, height]) => {
            const inside = solid.filter(r => r.y < y + height && r.y + r.height > y);
            return cuts(all.x, all.width, page.width / DETAIL, inside.map(r => [r.x, r.x + r.width])).map(([x, width]) => ({ view: { x, y, width, height }, wide: page.wide }));
        });
        // A piece with no symbol in it says nothing.
        return found.filter(({ view }) => solid.some(r => overlaps(r, view)));
    }).sort((a, b) => a.length - b.length);
    return best.slice(0, MOST_DETAILS);
}

const hollow = { fill: PAPER, stroke: LINE, 'stroke-width': 1.2 };
const stroked = { fill: 'none', stroke: LINE, 'stroke-width': 1.4 };
const filled = { fill: LINE };
const path = (d: string, style: Record<string, string | number>) => tag('path', { d, ...style });
const dot = (cx: number, cy: number) => tag('circle', { cx, cy, r: 2, ...filled });
/** The edge end symbols of `notation/Markers`. */
const HEADS: Record<MarkerName, [number, number, string]> = {
    'hollow-triangle': [16, 14, path('M1,1 L15,7 L1,13 Z', hollow)],
    'typing-triangle': [24, 22, dot(3, 3.5) + dot(3, 10.5) + path('M8,1 L23,7 L8,13 Z', hollow)],
    'redefinition-triangle': [22, 20, path('M3,1 L3,13', stroked) + path('M7,1 L21,7 L7,13 Z', hollow)],
    'filled-diamond': [22, 1, path('M1,7 L11,2 L21,7 L11,12 Z', filled)],
    'hollow-diamond': [22, 1, path('M1,7 L11,2 L21,7 L11,12 Z', hollow)],
    'open-arrow': [14, 12, path('M2,2 L12,7 L2,12', stroked)],
    'filled-arrow': [14, 12, path('M1,1 L13,7 L1,13 Z', filled)],
    'reference-arrow': [20, 18, dot(3, 3.5) + path('M8,2 L18,7 L8,12', stroked)],
};
const marker = (prefix: string, name: MarkerName) => tag('marker', {
    id: `${prefix}-${name}`, markerWidth: HEADS[name][0], markerHeight: 14, refX: HEADS[name][1], refY: 7, markerUnits: 'userSpaceOnUse', orient: 'auto',
}, HEADS[name][2]);

const RECTANGLES = ['definition', 'usage', 'package', 'note', 'send', 'accept', 'port'];
const titleOf = (node: DiagramNode) => `${node.title}${node.suffix ? ` ${node.suffix}` : ''}`;

/** The size a symbol gets when the user arranged nothing: as wide as its texts need, within limits. */
function fitted(node: DiagramNode): Size {
    const widths = [
        flat(node.keyword).length * perChar(11) + 20,
        flat(titleOf(node)).length * perChar(11, true) + 20,
        ...node.compartments.flatMap(compartment => [compartment.title, ...compartment.lines.map(line => line.text)].map(text => flat(text).length * perChar(11) + 18)),
    ];
    return { width: Math.ceil(Math.min(360, Math.max(160, ...widths))), height: sizeOf(node).height };
}

function wrap(text: string, room: number): string[] {
    const lines: string[] = [];
    for (const word of flat(text).split(' ')) {
        const last = lines[lines.length - 1];
        if (last !== undefined && last.length + word.length + 1 <= room) lines[lines.length - 1] = `${last} ${word}`;
        else lines.push(word);
    }
    return lines;
}

function symbol(drawing: Drawing, node: DiagramNode, box: Rect) {
    const { x, y, width: w, height: h } = box;
    const [cx, cy] = [x + w / 2, y + h / 2];
    const dashed = node.region ? { 'stroke-dasharray': '6 4' } : {};
    const head = (top: number, inset = 8) => {
        drawing.text(cx, top + 15, node.keyword, { max: w - 2 * inset, fill: MUTED });
        drawing.text(cx, top + 30, titleOf(node), { max: w - 2 * inset, bold: true });
    };
    const compartments = () => {
        let at = y + 38;
        for (const compartment of node.compartments) {
            if (at + 17 > y + h) return compartment.lines.forEach(line => drawing.cut.add(flat(line.text)));
            drawing.line(x, at, x + w, at);
            drawing.text(cx, at + 13, compartment.title, { max: w - 12, fill: MUTED, italic: true });
            at += 17;
            for (const line of compartment.lines) {
                if (at + 13 > y + h) drawing.cut.add(flat(line.text));
                else drawing.text(x + 7, at + 13, line.text, { max: w - 14, anchor: 'start' });
                at += 17;
            }
            at += 2;
        }
    };
    switch (node.shape) {
        case 'bar': return drawing.rect(box, { fill: INK, stroke: 'none' });
        case 'diamond': return drawing.polygon([[cx, y], [x + w, cy], [cx, y + h], [x, cy]]);
        case 'start': return drawing.circle(cx, cy, h / 2);
        case 'done':
            drawing.circle(cx, cy, h / 2 - 1, { fill: PAPER, stroke: INK, 'stroke-width': 2 });
            return drawing.circle(cx, cy, h / 2 - 5);
        case 'terminate':
            drawing.line(x + 7, y + 7, x + w - 7, y + h - 7, { stroke: INK, 'stroke-width': 3 });
            return drawing.line(x + w - 7, y + 7, x + 7, y + h - 7, { stroke: INK, 'stroke-width': 3 });
        case 'dot': return drawing.circle(cx, cy, w / 2);
        case 'actor':
            drawing.circle(cx, y + 9, 7, { fill: PAPER, stroke: INK, 'stroke-width': 1.6 });
            drawing.line(cx, y + 16, cx, y + 36, { stroke: INK, 'stroke-width': 1.6 });
            drawing.line(cx - 13, y + 24, cx + 13, y + 24, { stroke: INK, 'stroke-width': 1.6 });
            drawing.line(cx, y + 36, cx - 11, y + 54, { stroke: INK, 'stroke-width': 1.6 });
            drawing.line(cx, y + 36, cx + 11, y + 54, { stroke: INK, 'stroke-width': 1.6 });
            return drawing.text(cx, y + 72, node.title, { max: Math.max(w, 120), bold: true });
        case 'frame': case 'lane':
            drawing.rect(box, { fill: 'none', ...dashed });
            drawing.rect({ x, y, width: w, height: 38 }, { fill: BAND });
            return head(y);
        case 'note': {
            drawing.polygon([[x, y], [x + w - 14, y], [x + w, y + 14], [x + w, y + h], [x, y + h]]);
            drawing.line(x + w - 14, y, x + w - 14, y + 14);
            drawing.line(x + w - 14, y + 14, x + w, y + 14);
            drawing.text(cx, y + 15, node.keyword, { max: w - 32, fill: MUTED });
            const lines = wrap(node.title, Math.max(1, Math.floor((w - 16) / perChar(11))));
            const fits = Math.max(1, Math.floor((h - 24) / 14));
            const over = lines.length > fits;
            lines.slice(0, fits).forEach((line, i) => drawing.text(x + 8, y + 31 + i * 14, over && i === fits - 1 ? `${line}…` : line, { max: w - 16, anchor: 'start' }));
            if (over) drawing.cut.add(flat(node.title));
            return;
        }
        case 'send':
            drawing.polygon([[x, y], [x + w - 16, y], [x + w, cy], [x + w - 16, y + h], [x, y + h]]);
            break;
        case 'accept':
            drawing.polygon([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x + 16, cy]]);
            break;
        case 'package':
            drawing.rect({ x, y: y - 14, width: w * 0.45, height: 14 });
            drawing.rect(box);
            break;
        default:
            drawing.rect(box, { rx: node.shape === 'usage' && !node.region ? 10 : undefined, ...dashed });
    }
    head(y, node.shape === 'send' || node.shape === 'accept' ? 20 : 8);
    compartments();
}

/** Where a symbol leads: the anchor of an element in the report. */
export type Href = (elementId: string) => string | undefined;

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** A place for a label near its line that covers no symbol, port name or other label. */
function clear(at: Point, width: number, points: Point[], taken: Rect[]): Point {
    const boxAt = (p: Point) => ({ x: p.x - width / 2, y: p.y - 7, width, height: 14 });
    const middles = points.slice(1).map((p, i) => ({ x: (p.x + points[i].x) / 2, y: (p.y + points[i].y) / 2 }));
    const places = [at, ...middles].flatMap(p => [p, { x: p.x, y: p.y - 12 }, { x: p.x, y: p.y + 12 }, { x: p.x + width / 2 + 6, y: p.y }, { x: p.x - width / 2 - 6, y: p.y }]);
    return places.find(p => !taken.some(box => overlaps(boxAt(p), box))) ?? at;
}

export async function diagramSvg(projection: Projection, layout: Record<string, Layout>, prefix: string, label: string, href?: Href): Promise<Figure> {
    const { nodes, edges } = projection;
    const arranged = nodes.some(node => layout[node.id]);
    // Swimlanes keep the sizes of their own placement.
    const sizes = arranged || nodes.some(node => node.shape === 'lane') ? undefined
        : new Map(nodes.filter(node => RECTANGLES.includes(node.shape)).map(node => [node.id, fitted(node)]));
    const placed = await layoutDiagram(projection, layout, { sizes });
    const positions = { ...placed.positions, ...layout };
    const boxes = nodeBoxes(nodes, positions, placed.sizes);
    const byId = new Map(nodes.map(node => [node.id, node]));
    const above = ancestorsOf(nodes);
    const drawing = new Drawing(prefix);
    for (const node of nodes) drawing.linked(node.element ? href?.(node.element.id) : undefined, () => symbol(drawing, node, boxes.get(node.id)!));

    // What labels should not cover: symbols without contents, headers of containers and port names.
    const containers = new Set(nodes.map(node => node.parentId));
    drawing.solid.push(...nodes.filter(node => !containers.has(node.id) && node.shape !== 'frame' && node.shape !== 'lane').map(node => boxes.get(node.id)!));
    const taken: Rect[] = nodes.map(node => {
        const box = boxes.get(node.id)!;
        return containers.has(node.id) || node.shape === 'frame' || node.shape === 'lane' ? { ...box, height: 38 } : box;
    });
    const ports: (() => void)[] = [];
    for (const node of nodes.filter(hasSidePorts)) {
        const box = boxes.get(node.id)!;
        for (const port of node.ports) {
            const middle = box.y + (placed.ports[node.id]?.[port.id] ?? 0);
            const left = port.direction !== 'out';
            const inside = node.shape === 'frame';
            const square = { x: left ? box.x - PORT_OUT : box.x + box.width + PORT_OUT - 14, y: middle - 7, width: 14, height: 14 };
            const name = `${port.conjugated ? '~' : ''}${port.name}`;
            const at = left ? (inside ? box.x + 10 : box.x - 9) : (inside ? box.x + box.width - 10 : box.x + box.width + 9);
            const anchor = left === inside ? 'start' : 'end';
            const width = flat(name).length * perChar(10);
            taken.push({ x: anchor === 'start' ? at : at - width, y: middle - 20, width, height: 13 });
            ports.push(() => {
                drawing.rect(square);
                if (port.direction) drawing.text(square.x + 7, middle + 3.5, port.direction === 'inout' ? '↔' : '→', { size: 10, max: 14 });
                drawing.text(at, middle - 9, name, { size: 10, anchor, fill: MUTED });
            });
        }
    }

    const labels: (() => void)[] = [];
    for (const edge of edges) {
        const style = EDGE_STYLES[edge.kind];
        const entry = layout[lineKey(edge.id)];
        const ends = entry?.line && lineEnds(edge, byId, above, boxes, placed.ports);
        const formed = ends ? linePoints(ends, entry!.line!) : null;
        const points = formed?.points ?? placed.routes[edge.id];
        if (!points?.length) continue;
        const d = linePath(points, entry?.line?.style ?? 'rectilinear', formed?.from, formed?.to);
        const numbers = (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
        for (let i = 0; i + 1 < numbers.length; i += 2) drawing.cover(numbers[i], numbers[i + 1]);
        const url = (name?: MarkerName) => {
            if (!name) return undefined;
            drawing.markers.add(name);
            return `url(#${prefix}-${name})`;
        };
        drawing.add(tag('path', {
            d, fill: 'none', stroke: LINE, 'stroke-width': 1.3, 'stroke-dasharray': style.dashed ? '6 4' : undefined,
            'marker-start': url(style.markerStart), 'marker-end': url(style.markerEnd),
        }));
        const text = flat([style.label, edge.label].filter(Boolean).join(' '));
        if (!text) continue;
        const base = formed ? longestMiddle(points) : placed.labels[edge.id] ?? longestMiddle(points);
        const width = text.length * perChar(10) + 6;
        const moved = entry && (entry.x || entry.y);
        const at = moved ? { x: base.x + (entry.x ?? 0), y: base.y + (entry.y ?? 0) } : clear(base, width, points, taken);
        taken.push({ x: at.x - width / 2, y: at.y - 7, width, height: 14 });
        labels.push(() => {
            drawing.rect({ x: at.x - width / 2, y: at.y - 7, width, height: 14 }, { stroke: 'none', 'fill-opacity': 0.92 });
            drawing.text(at.x, at.y + 3.5, text, { size: 10 });
        });
    }
    ports.forEach(draw => draw());
    labels.forEach(draw => draw());
    return drawing.finish(label);
}

/** The sequence view, placed as `SequenceView` places it. */
export function sequenceSvg(lifelines: KernelElement[], messages: Message[], byId: Map<string, KernelElement>, prefix: string, label: string, href?: Href): Figure {
    const drawing = new Drawing(prefix);
    const x = (id: string) => 100 + lifelines.findIndex(line => line.id === id) * 200;
    const height = Math.max(160, 90 + messages.length * 48);
    for (const line of lifelines) {
        drawing.linked(href?.(line.id), () => {
            drawing.rect({ x: x(line.id) - 80, y: 8, width: 160, height: 40 }, { rx: 8 });
            drawing.text(x(line.id), 25, keywordLabel(line['@type']), { max: 150, fill: MUTED });
            drawing.text(x(line.id), 41, `${displayName(line, byId)} ${typingSuffix(line)}`, { max: 150, bold: true });
        });
        drawing.solid.push({ x: x(line.id) - 80, y: 8, width: 160, height: height - 8 });
        drawing.line(x(line.id), 48, x(line.id), height, { 'stroke-dasharray': '5 4' });
    }
    messages.forEach((message, index) => {
        drawing.markers.add('filled-arrow');
        const y = 80 + index * 48;
        drawing.line(x(message.from), y, x(message.to), y, { 'marker-end': `url(#${prefix}-filled-arrow)` });
        drawing.text((x(message.from) + x(message.to)) / 2, y - 6, message.label, { max: Math.max(150, Math.abs(x(message.to) - x(message.from)) - 16) });
    });
    return drawing.finish(label);
}
