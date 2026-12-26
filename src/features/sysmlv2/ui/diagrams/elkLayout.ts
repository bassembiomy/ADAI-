/**
 * Layered layout with orthogonal edge routes (Eclipse Layout Kernel). Nodes, ports and containers are placed by
 * ELK; a symbol the user moved keeps its place and the edges are led around the symbols by `router`.
 */
import type { Layout } from '../../project/types';
import { autoLayout, sizeOf, type Size } from './layout';
import type { DiagramEdge, DiagramNode, PortData, Projection } from './projection';
import { crosses, route, simplify, type Anchor, type Point, type Rect, type Side } from './router';

export interface Routed {
    /** Relative to the containing node. */
    positions: Record<string, Layout>;
    sizes: Map<string, Size>;
    /** Node id → port id → height of the port's middle inside the node. */
    ports: Record<string, Record<string, number>>;
    /** Edge id → points in diagram coordinates. */
    routes: Record<string, Point[]>;
    labels: Record<string, Point>;
}
export interface RoutedOptions { sizes?: Map<string, Size>; partition?: Map<string, number>; sideways?: boolean }

interface Engine { layout(graph: any): Promise<any> }
let engine: Promise<Engine> | null = null;
const inPage = async (): Promise<Engine> => new (await import('elkjs/lib/elk.bundled.js')).default() as Engine;
async function inWorker(): Promise<Engine> {
    const [api, script] = await Promise.all([import('elkjs/lib/elk-api'), import('elkjs/lib/elk-worker.min.js?url')]);
    if (!script.default) throw new Error('The layout worker has no address');
    const worker = new Worker(script.default);
    const failed = new Promise<never>((_, reject) => { worker.addEventListener('error', event => reject(new Error(event.message || 'The layout worker did not load'))); });
    const threaded = new api.default({ workerFactory: () => worker }) as Engine;
    // A worker that cannot load answers nothing: find out before a diagram waits for it.
    try {
        await Promise.race([threaded.layout({ id: 'probe', children: [] }), failed]);
    } catch (error) {
        worker.terminate();
        throw error;
    }
    return threaded;
}
/** In the browser the layout runs in a worker, so a large model does not freeze the page; without one it runs in the page. */
const elk = () => (engine ??= typeof Worker === 'undefined' ? inPage() : inWorker().catch(error => {
    console.warn('Diagram layout runs in the page:', error);
    return inPage();
}));

/** Where a port square sits: how far it sticks out of the node, and the middle of the n-th one. */
const PORT_OUT = 6.5;
const portMiddle = (index: number) => 38.5 + index * 24;
const portSide = (port: PortData): 'left' | 'right' => (port.direction === 'out' ? 'right' : 'left');
export const hasSidePorts = (node: DiagramNode) => node.shape !== 'port' && node.ports.length > 0;
/** The package symbol is drawn below its tab. */
const tab = (node: DiagramNode) => (node.shape === 'package' ? 14 : 0);
const UPWARD = ['subclassification', 'typing', 'subsetting', 'redefinition'];
const textWidth = (text: string) => Math.ceil(text.length * 6.2) + 4;

/** Box of a port's name: above the line that leaves the port, outside the node (inside a frame). */
function portLabel(node: DiagramNode, port: PortData, at: Rect, middle: number): Rect {
    const width = textWidth(`${port.conjugated ? '~' : ''}${port.name}`);
    const inside = node.shape === 'frame';
    const x = portSide(port) === 'left' ? (inside ? at.x + 9 : at.x - 8 - width) : (inside ? at.x + at.width - 9 - width : at.x + at.width + 8);
    return { x, y: at.y + middle - 20, width, height: 13 };
}

/** Node rectangles in diagram coordinates, from positions relative to the containing node. */
export function nodeBoxes(nodes: DiagramNode[], positions: Record<string, Layout>, sizes: Map<string, Size>): Map<string, Rect> {
    const boxes = new Map<string, Rect>();
    const byId = new Map(nodes.map(node => [node.id, node]));
    const origin = (id: string | undefined): Point => {
        if (!id) return { x: 0, y: 0 };
        const up = origin(byId.get(id)?.parentId);
        return { x: up.x + (positions[id]?.x ?? 0), y: up.y + (positions[id]?.y ?? 0) };
    };
    for (const node of nodes) {
        const at = origin(node.id);
        boxes.set(node.id, { x: at.x, y: at.y + tab(node), ...sizes.get(node.id)! });
    }
    return boxes;
}

export function ancestorsOf(nodes: DiagramNode[]): (id: string) => Set<string> {
    const parent = new Map(nodes.map(node => [node.id, node.parentId]));
    return id => {
        const out = new Set<string>();
        for (let at = parent.get(id); at; at = parent.get(at)) out.add(at);
        return out;
    };
}

/** What an edge must not cross: symbols that are neither its ends nor around them, and port names. */
export function obstaclesOf({ nodes }: Projection, placed: Pick<Routed, 'positions' | 'sizes' | 'ports'>) {
    const boxes = nodeBoxes(nodes, placed.positions, placed.sizes);
    const above = ancestorsOf(nodes);
    const labels = nodes.flatMap(node => hasSidePorts(node)
        ? node.ports.map(port => portLabel(node, port, boxes.get(node.id)!, placed.ports[node.id]?.[port.id] ?? 0)) : []);
    return (edge: DiagramEdge): { others: Rect[]; ends: Rect[]; labels: Rect[] } => {
        const around = new Set([...above(edge.source), ...above(edge.target)]);
        // Swimlanes are partitions of the diagram, not symbols: flows cross them.
        const others = nodes.filter(node => node.shape !== 'lane' && node.id !== edge.source && node.id !== edge.target && !around.has(node.id));
        const ends = [...new Set([edge.source, edge.target])].filter(id => !around.has(id) && !above(edge.source).has(id) && !above(edge.target).has(id));
        return { others: others.map(node => boxes.get(node.id)!), ends: ends.map(id => boxes.get(id)!), labels };
    };
}

export function anchor(node: DiagramNode, box: Rect, handle: string | undefined, other: Rect, ports: Routed['ports']): Anchor {
    const port = hasSidePorts(node) ? node.ports.find(item => item.id === handle) : undefined;
    if (port) {
        const side = portSide(port);
        // A frame's port is reached from inside the frame.
        const facing: Side = node.shape === 'frame' && other.x >= box.x && other.x + other.width <= box.x + box.width
            ? (side === 'left' ? 'right' : 'left') : side;
        const stub = textWidth(`~${port.name}`) + 10;
        return { x: side === 'left' ? box.x - PORT_OUT : box.x + box.width + PORT_OUT, y: box.y + ports[node.id][port.id], side: facing, stub };
    }
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    if (other.y >= box.y + box.height) return { x: middle.x, y: box.y + box.height, side: 'bottom' };
    if (other.y + other.height <= box.y) return { x: middle.x, y: box.y, side: 'top' };
    return other.x + other.width / 2 >= middle.x ? { x: box.x + box.width, y: middle.y, side: 'right' } : { x: box.x, y: middle.y, side: 'left' };
}

export const longestMiddle = (points: Point[]): Point => {
    let best = 0;
    let at = points[0];
    for (let i = 1; i < points.length; i++) {
        const length = Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
        if (length > best) { best = length; at = { x: (points[i].x + points[i - 1].x) / 2, y: (points[i].y + points[i - 1].y) / 2 }; }
    }
    return at;
};

/** From this many on, symbols without any edge are arranged as a grid instead of by ELK (which lines them up). */
const GRID_FROM = 4;
const GRID_GAP = 50;
/** Width to height of the grid, about that of a screen. */
const GRID_ASPECT = 1.6;

/** Rows of the given symbols, wrapped so that the block is about screen-shaped. Positions are inside the block. */
function grid(nodes: DiagramNode[], sizes: Map<string, Size>) {
    const cell = (node: DiagramNode) => {
        const size = sizes.get(node.id)!;
        // Port names stand outside the symbol.
        const beside = hasSidePorts(node) ? Math.max(...node.ports.map(port => textWidth(port.name))) + 8 : 0;
        return { width: size.width + 2 * beside, height: size.height + tab(node), beside };
    };
    const area = nodes.reduce((sum, node) => sum + (cell(node).width + GRID_GAP) * (cell(node).height + GRID_GAP), 0);
    const widest = nodes.reduce((max, node) => Math.max(max, cell(node).width), 0);
    const wrap = Math.max(widest, Math.sqrt(area * GRID_ASPECT));
    const places: [string, Point][] = [];
    let x = 0;
    let y = 0;
    let row = 0;
    let width = 0;
    for (const node of nodes) {
        const box = cell(node);
        if (x > 0 && x + box.width > wrap) {
            x = 0;
            y += row + GRID_GAP;
            row = 0;
        }
        places.push([node.id, { x: x + box.beside, y }]);
        width = Math.max(width, x + box.width);
        x += box.width + GRID_GAP;
        row = Math.max(row, box.height);
    }
    return { places, width, height: y + row };
}

/** ELK's placement of the nodes, its port heights and its edge routes. */
async function arrange(projection: Projection, sizes: Map<string, Size>, options: RoutedOptions) {
    const { nodes, edges } = projection;
    const sideways = options.sideways ?? edges.some(edge => edge.sourceHandle || edge.targetHandle);
    const byId = new Map(nodes.map(node => [node.id, node]));
    const above = ancestorsOf(nodes);
    const childrenOf = new Map<string, DiagramNode[]>();
    for (const node of nodes) {
        const parent = node.parentId && byId.has(node.parentId) ? node.parentId : '';
        const list = childrenOf.get(parent);
        if (list) list.push(node); else childrenOf.set(parent, [node]);
    }
    const connected = new Set(edges.flatMap(edge => [edge.source, edge.target]));
    const blocks = new Map<string, ReturnType<typeof grid>>();
    /** The children ELK places: those without edges are one block of the grid's size. */
    const level = (parent: string): any[] => {
        const children = childrenOf.get(parent) ?? [];
        const loose = options.partition ? [] : children.filter(node => !connected.has(node.id) && !childrenOf.has(node.id));
        if (loose.length < GRID_FROM) return children.map(elkNode);
        const block = grid(loose, sizes);
        const id = `grid:${parent}`;
        blocks.set(id, block);
        const apart = new Set(loose.map(node => node.id));
        return [...children.filter(node => !apart.has(node.id)).map(elkNode), { id, width: block.width, height: block.height }];
    };
    const elkNode = (node: DiagramNode): any => {
        const size = sizes.get(node.id)!;
        const children = childrenOf.get(node.id) ?? [];
        const inside = node.shape === 'frame';
        const ports = hasSidePorts(node) ? node.ports.map((port, index) => ({
            id: `${node.id}#${port.id}`, width: 0, height: 0,
            x: portSide(port) === 'left' ? -PORT_OUT : size.width + PORT_OUT, y: portMiddle(index),
            layoutOptions: { 'elk.port.side': portSide(port) === 'left' ? 'WEST' : 'EAST', 'elk.port.borderOffset': String(PORT_OUT) },
            labels: [{ text: port.name, width: textWidth(port.name), height: 13 }],
        })) : [];
        const layoutOptions: Record<string, string> = {};
        if (ports.length) {
            layoutOptions['elk.portConstraints'] = children.length ? 'FIXED_SIDE' : 'FIXED_POS';
            layoutOptions['elk.portLabels.placement'] = inside ? '[INSIDE]' : '[OUTSIDE]';
            layoutOptions['elk.spacing.portPort'] = '24';
        }
        if (options.partition) layoutOptions['elk.partitioning.partition'] = String(options.partition.get(node.id) ?? 0);
        if (children.length) {
            const side = ports.length || sideways ? 90 : 24;
            layoutOptions['elk.padding'] = `[top=${Math.max(52, node.compartments.length ? size.height : 52) + 12},left=${side},bottom=28,right=${side}]`;
            layoutOptions['elk.nodeSize.constraints'] = '[MINIMUM_SIZE, PORTS]';
            layoutOptions['elk.nodeSize.minimum'] = `(${size.width},${size.height})`;
        }
        return {
            id: node.id, ports, layoutOptions, ...(children.length ? { children: level(node.id) } : { width: size.width, height: size.height + tab(node) }),
        };
    };
    /** Edges ELK can route: not a loop, and not between a node and something inside it without a port. */
    const end = (id: string, handle: string | undefined, other: string) => {
        const node = byId.get(id);
        if (!node) return null;
        if (handle && hasSidePorts(node) && node.ports.some(port => port.id === handle)) return `${id}#${handle}`;
        return above(other).has(id) ? null : id;
    };
    const elkEdges = edges.flatMap(edge => {
        const source = end(edge.source, edge.sourceHandle, edge.target);
        const target = end(edge.target, edge.targetHandle, edge.source);
        if (!source || !target || edge.source === edge.target) return [];
        // Definitions sit above the things that specialize or type them.
        const reversed = UPWARD.includes(edge.kind);
        const label = edge.label ?? '';
        return [{
            id: edge.id, sources: [reversed ? target : source], targets: [reversed ? source : target], reversed,
            labels: label ? [{ text: label, width: textWidth(label), height: 13 }] : [],
        }];
    });
    const reversed = new Set(elkEdges.filter(edge => edge.reversed).map(edge => edge.id));
    const graph = await (await elk()).layout({
        id: 'elk:root',
        layoutOptions: {
            'elk.algorithm': 'layered', 'elk.direction': sideways ? 'RIGHT' : 'DOWN', 'elk.edgeRouting': 'ORTHOGONAL',
            'elk.hierarchyHandling': 'INCLUDE_CHILDREN', 'elk.json.edgeCoords': 'ROOT', 'elk.padding': '[top=20,left=20,bottom=20,right=20]',
            'elk.spacing.nodeNode': '50', 'elk.layered.spacing.nodeNodeBetweenLayers': sideways ? '110' : '70',
            'elk.spacing.edgeNode': '24', 'elk.layered.spacing.edgeNodeBetweenLayers': '24', 'elk.spacing.edgeEdge': '14',
            'elk.spacing.componentComponent': '50', 'elk.aspectRatio': '1.6',
            ...(options.partition ? { 'elk.partitioning.activate': 'true' } : {}),
        },
        children: level(''),
        edges: elkEdges.map(({ reversed: _reversed, ...edge }) => edge),
    });
    const positions: Record<string, Layout> = {};
    const ports: Routed['ports'] = {};
    const visit = (item: any) => {
        const node = byId.get(item.id);
        for (const [id, at] of blocks.get(item.id)?.places ?? []) positions[id] = { x: item.x + at.x, y: item.y + at.y };
        if (node) {
            positions[node.id] = { x: item.x, y: item.y };
            sizes.set(node.id, { width: item.width, height: item.height - tab(node) });
            if (hasSidePorts(node)) ports[node.id] = Object.fromEntries((item.ports ?? []).map((port: any) => [port.id.slice(node.id.length + 1), port.y - tab(node)]));
        }
        (item.children ?? []).forEach(visit);
    };
    visit(graph);
    const routes: Routed['routes'] = {};
    const labels: Routed['labels'] = {};
    const collect = (item: any) => {
        for (const edge of item.edges ?? []) {
            const section = edge.sections?.[0];
            if (!section || edge.sections.length > 1) continue;
            const points = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint].map((p: Point) => ({ x: p.x, y: p.y }));
            routes[edge.id] = simplify(reversed.has(edge.id) ? points.reverse() : points);
            const label = edge.labels?.[0];
            if (label && label.x !== undefined) labels[edge.id] = { x: label.x + label.width / 2, y: label.y + label.height / 2 };
        }
        (item.children ?? []).forEach(collect);
    };
    collect(graph);
    return { positions, ports, routes, labels };
}

export async function layoutDiagram(projection: Projection, moved: Record<string, Layout> = {}, options: RoutedOptions = {}): Promise<Routed> {
    const { nodes, edges } = projection;
    const lanes = nodes.some(node => node.shape === 'lane');
    const fallback = autoLayout(projection);
    const sizes = new Map(nodes.map(node => [node.id, options.sizes?.get(node.id) ?? (lanes ? fallback.sizes.get(node.id)! : sizeOf(node))]));
    // Swimlanes are columns, which the layered layout does not know: they keep their own placement.
    const placed = lanes
        ? { positions: fallback.positions, ports: {} as Routed['ports'], routes: {} as Routed['routes'], labels: {} as Routed['labels'] }
        : await arrange(projection, sizes, options);
    for (const node of nodes) {
        if (!hasSidePorts(node)) continue;
        placed.ports[node.id] = Object.fromEntries(node.ports.map((port, index) => [port.id, placed.ports[node.id]?.[port.id] ?? portMiddle(index)]));
    }
    const positions = { ...placed.positions };
    const before = nodeBoxes(nodes, positions, new Map(sizes));
    const userMoved = nodes.filter(node => moved[node.id]);
    for (const node of userMoved) positions[node.id] = { x: moved[node.id].x, y: moved[node.id].y };
    if (userMoved.length) {
        // A container grows around what was moved inside it; the innermost first.
        const above = ancestorsOf(nodes);
        for (const node of [...nodes].sort((a, b) => above(b.id).size - above(a.id).size)) {
            const parent = node.parentId ? sizes.get(node.parentId) : undefined;
            if (parent) sizes.set(node.parentId!, {
                width: Math.max(parent.width, positions[node.id].x + sizes.get(node.id)!.width + 20),
                height: Math.max(parent.height, positions[node.id].y + sizes.get(node.id)!.height + 20),
            });
        }
    }

    const result: Routed = { positions, sizes, ports: placed.ports, routes: {}, labels: {} };
    const boxes = nodeBoxes(nodes, positions, sizes);
    const byId = new Map(nodes.map(node => [node.id, node]));
    const obstacles = obstaclesOf(projection, result);
    for (const edge of edges) {
        const source = byId.get(edge.source);
        const target = byId.get(edge.target);
        if (!source || !target) continue;
        const { others, ends, labels } = obstacles(edge);
        // A line whose ends are where ELK put them stays as it is when another symbol was moved.
        const still = [edge.source, edge.target].every(id => {
            const [was, is] = [before.get(id)!, boxes.get(id)!];
            return (['x', 'y', 'width', 'height'] as const).every(key => Math.abs(was[key] - is[key]) < 0.5);
        });
        const ready = still ? placed.routes[edge.id] : undefined;
        // ELK's route is kept unless it runs through a symbol or a port name.
        const clean = ready && !ready.some((point, i) => i > 0 && [...others, ...labels].some(box => crosses(ready[i - 1], point, box)));
        const points = clean ? ready : route(
            anchor(source, boxes.get(source.id)!, edge.sourceHandle, boxes.get(target.id)!, placed.ports),
            anchor(target, boxes.get(target.id)!, edge.targetHandle, boxes.get(source.id)!, placed.ports),
            [...others, ...ends, ...labels]);
        result.routes[edge.id] = points;
        result.labels[edge.id] = (clean && placed.labels[edge.id]) || longestMiddle(points);
    }
    return result;
}
