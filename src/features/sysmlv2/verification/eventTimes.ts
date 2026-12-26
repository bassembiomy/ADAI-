/**
 * The one-off switching times a model schedules in [0, stop]. A run must sample finely enough to see what happens
 * between two of them, however short. Periodic carriers (PWM, square wave) are not listed: repeating the run with a
 * finer step covers them. Events that a model makes itself (a comparison of signals) have no scheduled time.
 */
import { BLOCK_LIBRARY, nextEventTimeOf } from '../../../engine/xbridges/BlockDefinitions';
import { numericParam, vectorParam } from '../../../engine/vlab/vlabParams';

export interface ScheduledEvents {
    times: number[];
    /** Shortest time a periodic scheduled source holds one level. */
    dwells: number[];
}

/** More repetitions than this are represented by their dwell alone. */
const MAX_LISTED = 10_000;
/** How many blocks in a row a switching time is followed through. */
const MAX_PASSES = 100;

const typeOf = (node: any): string => String(node?.data?.type ?? node?.type ?? node?.data?.blockId ?? '');
const idOf = (node: any): string => String(node?.data?.id ?? node?.id);

interface Block {
    /** Times the block itself switches at. */
    own: number[];
    dwell?: number;
    /** A delay: whatever its inputs switch at appears this much later. */
    delay?: number;
    /** A table of these inputs, played against the source feeding it. */
    breakpoints?: number[];
    /** The source runs as `start + x / slope` of its output x (a clock or a ramp). */
    timeline?: { start: number; slope: number };
}

const attempt = <T,>(read: () => T): T | undefined => {
    try { return read(); } catch { return undefined; }   // the session reports parameters it cannot read
};

function repeated(period: number, stop: number): Pick<Block, 'own' | 'dwell'> {
    if (!(period > 0) || period >= stop) return { own: [] };
    const count = Math.floor(stop / period);
    return { own: count <= MAX_LISTED ? Array.from({ length: count }, (_, i) => (i + 1) * period) : [], dwell: period };
}

function xbBlock(node: any): Block {
    const type = typeOf(node);
    const params = attempt(() => {
        const raw = structuredClone(node.data?.params ?? {});
        return { ...raw, ...BLOCK_LIBRARY[type](idOf(node), raw).params } as any;
    });
    if (!params) return { own: [] };
    switch (type) {
        case 'Step': {
            const at = nextEventTimeOf(type)?.(params, {}, -1);
            return { own: at === undefined ? [] : [at] };
        }
        case 'DISCRETE_IMPULSE': {
            const ts = Number(params.sampleTime) || 0.1;
            const d = Math.max(0, Math.round(Number(params.delay) || 0));
            return { own: [(d - 0.5) * ts, (d + 0.5) * ts].filter(t => t > 0) };
        }
        case 'UNIT_DELAY': return { own: [], delay: Number(params.sampleTime) };
        case 'DELAY': return { own: [], delay: Number(params.delay_length) * Number(params.sampleTime) };
        case 'Clock': return { own: [], timeline: { start: 0, slope: 1 } };
        case 'LOOKUP_1D': case 'LOOKUP_2D': case 'LOOKUP_ND':
            return { own: [], breakpoints: attempt(() => vectorParam(params, 'BreakpointsForDimension1', [])) };
        default: return { own: [] };
    }
}

function vlabBlock(node: any, stop: number): Block {
    const type = typeOf(node);
    const params = node.data?.params;
    const number = (key: string, fallback: number) => attempt(() => numericParam(params, key, fallback));
    switch (type) {
        case 'ps_step': {
            const at = number('time', 1);
            return { own: at === undefined ? [] : [at] };
        }
        case 'ps_stair_gen': return repeated(number('ts', 0.1) ?? 0, stop);
        case 'ps_ramp': {
            const start = number('start', 0) ?? 0;
            return { own: [start], timeline: { start, slope: number('slope', 1) ?? 1 } };
        }
        case 'ps_delay': return { own: [], delay: number('delay', 1) };
        case 'ps_lookup_1d': return { own: [], breakpoints: attempt(() => vectorParam(params, 'table_x', [0, 1, 2])) };
        default: return { own: [] };
    }
}

export function scheduledEvents(engine: 'xb' | 'vlab', model: { nodes: any[]; edges?: any[] }, stop: number): ScheduledEvents {
    const blocks = new Map<string, Block>();
    for (const node of model.nodes) blocks.set(String(node.id), engine === 'xb' ? xbBlock(node) : vlabBlock(node, stop));
    // V-Lab signal edges may be drawn from the input (`_t`) to the output (`_s`).
    const edges = (model.edges ?? []).map((edge: any) => {
        const reversed = String(edge.sourceHandle).endsWith('_t') && String(edge.targetHandle).endsWith('_s');
        return { from: String(reversed ? edge.target : edge.source), to: String(reversed ? edge.source : edge.target) };
    });
    const inRange = (t: number) => Number.isFinite(t) && t > 0 && t <= stop + 1e-9;
    const times = new Set<number>();
    const dwells: number[] = [];
    for (const [id, block] of blocks) {
        block.own.filter(inRange).forEach(t => times.add(t));
        if (block.dwell) dwells.push(block.dwell);
        if (!block.breakpoints) continue;
        for (const edge of edges) {
            const line = edge.to === id ? blocks.get(edge.from)?.timeline : undefined;
            if (line && line.slope) block.breakpoints.slice(0, MAX_LISTED).map(x => line.start + x / line.slope).filter(inRange).forEach(t => times.add(t));
        }
    }
    // Carry the times each signal switches at through the diagram, so that delays shift only what reaches them.
    let reaching = new Map([...blocks].map(([id, block]) => [id, new Set(block.own.filter(inRange))]));
    const delayed = [...blocks.values()].some(block => (block.delay ?? 0) > 0);
    const inputsOf = new Map<string, string[]>();
    for (const edge of edges) inputsOf.set(edge.to, [...inputsOf.get(edge.to) ?? [], edge.from]);
    // In a loop the times would be shifted for ever: the number of rounds is bounded.
    for (let pass = 0; delayed && pass <= Math.min(blocks.size, MAX_PASSES); pass++) {
        let changed = false;
        const next = new Map(reaching);
        for (const [id, block] of blocks) {
            const inputs = (inputsOf.get(id) ?? []).flatMap(from => [...reaching.get(from) ?? []]);
            if (!inputs.length) continue;
            const shift = (block.delay ?? 0) > 0 ? block.delay! : 0;
            // A delay's own start (its initial output giving way to the input) is an edge of the same width.
            const out = shift ? [0, ...inputs].map(t => t + shift).filter(inRange) : inputs;
            const set = new Set(reaching.get(id));
            for (const t of out) {
                if (set.size >= MAX_LISTED) break;
                if (set.has(t)) continue;
                set.add(t);
                changed = true;
                if (shift) times.add(t);
            }
            next.set(id, set);
        }
        reaching = next;
        if (!changed) break;
    }
    return { times: [...times].sort((a, b) => a - b), dwells };
}

/** The two neighbouring boundaries closest together: `gap` seconds from `at`. Null when nothing is scheduled. */
export function closestEvents(events: ScheduledEvents, windows: number[], stop: number): { at: number; gap: number } | null {
    const inside = windows.filter(t => t > 1e-9 && t < stop - 1e-9);
    const boundaries = [0, ...events.times, ...inside].sort((a, b) => a - b);
    let closest: { at: number; gap: number } | null = null;
    const offer = (at: number, gap: number) => { if (!closest || gap < closest.gap) closest = { at, gap }; };
    let last = boundaries[0];
    for (const t of boundaries.slice(1)) {
        if (t - last < 1e-9) continue;
        offer(last || t, t - last);
        last = t;
    }
    events.dwells.forEach(dwell => offer(dwell, dwell));
    return closest;
}
