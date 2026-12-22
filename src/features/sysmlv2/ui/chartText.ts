/**
 * The native ADIA state machine owns a state def's content; this writes it into the state def body as SysML v2
 * text. Only the block between the two marker comments is generated: everything else in the body is kept.
 * ADIA guards and actions are C-like, so they are written as documentation, not as SysML expressions.
 */
import { useEffect, useRef } from 'react';
import type { KernelElement, KernelFile } from '../client/types';
import type { StateData, TransitionData, JunctionData } from '../../../types/sm_types';
import { quoteName } from './model';
import { nativeId } from './stateMachine';
import type { ModelStore } from './store';

export const BEGIN = '// ADIA native chart: begin';
export const END = '// ADIA native chart: end';

interface Chart { states?: StateData[]; junctions?: JunctionData[]; transitions?: TransitionData[] }
type Vertex = { id: string; name: string; parentId: string | null; state?: StateData; junction?: JunctionData };

const note = (lines: string[]) => `doc /* ${lines.join('\n').replace(/\*\//g, '* /')} */`;
const oneLine = (text: string | undefined) => (text ?? '').trim().replace(/\s*\n\s*/g, ' ');

/** Body lines (tab indented, without the surrounding indent) for a native chart. */
export function chartLines(chart: Chart): string[] {
    const states = chart.states ?? [];
    const vertices: Vertex[] = [
        ...states.map(state => ({ id: state.id, name: state.name, parentId: state.parentId, state })),
        ...(chart.junctions ?? []).map(junction => ({ id: junction.id, name: junction.name || junction.type || 'junction', parentId: junction.parentId, junction })),
    ];
    const byId = new Map(vertices.map(vertex => [vertex.id, vertex]));
    const names = new Map<string, string>();
    const used = new Set<string>();
    for (const vertex of vertices) {
        const base = vertex.name.trim() || 'state';
        let name = base;
        for (let i = 2; used.has(`${vertex.parentId}/${name}`); i++) name = `${base}_${i}`;
        used.add(`${vertex.parentId}/${name}`);
        names.set(vertex.id, name);
    }
    const chain = (id: string | null): string[] => {
        const out: string[] = [];
        for (let at = id ? byId.get(id) : undefined; at; at = at.parentId ? byId.get(at.parentId) : undefined) out.unshift(at.id);
        return out;
    };
    /** Path of a vertex seen from inside `container`, as a feature chain. */
    const path = (id: string, container: string | null) => {
        const full = chain(id);
        return full.slice(container ? full.indexOf(container) + 1 : 0).map(item => quoteName(names.get(item)!)).join('.');
    };
    const commonContainer = (a: string, b: string): string | null => {
        const left = chain(a).slice(0, -1);
        const right = chain(b).slice(0, -1);
        let shared: string | null = null;
        for (let i = 0; i < left.length && left[i] === right[i]; i++) shared = left[i];
        return shared;
    };

    const transitions = new Map<string | null, string[]>();
    const internal = new Map<string, string[]>();
    const initialTargets = new Map<string | null, string>();
    for (const transition of [...(chart.transitions ?? [])].sort((a, b) => a.order - b.order)) {
        const source = byId.get(transition.sourceId);
        const target = byId.get(transition.targetId);
        if (!source || !target) continue;
        if (source.junction?.type === 'initial') {
            initialTargets.set(source.parentId, target.id);
            continue;
        }
        const trigger = transition.trigger;
        const label = [
            trigger && `on ${trigger.kind}${trigger.expression ? ` ${oneLine(trigger.expression)}` : ''}`,
            transition.type === 'after' && transition.afterTicks != null ? `after ${transition.afterTicks} ticks` : '',
            oneLine(transition.condition) && `if ${oneLine(transition.condition)}`,
            oneLine(transition.action) && `do ${oneLine(transition.action)}`,
        ].filter(Boolean) as string[];
        if (transition.isInternal) {
            internal.set(source.id, [...(internal.get(source.id) ?? []), `internal: ${label.join(' ')}`]);
            continue;
        }
        const container = commonContainer(source.id, target.id);
        const name = transition.name ? ` ${quoteName(transition.name)}` : '';
        const head = `transition${name} first ${path(source.id, container)} then ${path(target.id, container)}`;
        transitions.set(container, [...(transitions.get(container) ?? []), label.length ? `${head} { ${note(label)} }` : `${head};`]);
    }

    const level = (container: string | null): string[] => {
        const inside = vertices.filter(vertex => vertex.parentId === container && vertex.junction?.type !== 'initial');
        const lines: string[] = [];
        const first = initialTargets.get(container) ?? inside.find(vertex => vertex.state?.autostart)?.id;
        if (first && byId.get(first)?.parentId === container) lines.push(`entry; then ${quoteName(names.get(first)!)};`);
        for (const vertex of inside) {
            const state = vertex.state;
            const notes = state ? [
                oneLine(state.entry) && `entry: ${oneLine(state.entry)}`,
                oneLine(state.during) && `during: ${oneLine(state.during)}`,
                oneLine(state.exit) && `exit: ${oneLine(state.exit)}`,
                ...(internal.get(vertex.id) ?? []),
            ].filter(Boolean) as string[] : [`ADIA pseudostate: ${vertex.junction?.type ?? 'junction'}`];
            const body = [...(notes.length ? [note(notes)] : []), ...level(vertex.id)];
            const head = `state ${quoteName(names.get(vertex.id)!)}`;
            lines.push(...(body.length ? [`${head} {`, ...body.map(line => `\t${line}`), '}'] : [`${head};`]));
        }
        return [...lines, ...(transitions.get(container) ?? [])];
    };
    return level(null);
}

const squash = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean).join('\n');

/** The new body of a state def, or null when its generated block already says what the chart says. */
export function chartBody(definition: KernelElement, files: KernelFile[], chart: Chart): string | null {
    const lines = chartLines(chart);
    const text = files.find(file => file.path === definition.file)?.text ?? '';
    const body = definition.bodyRange ? text.slice(definition.bodyRange.start, definition.bodyRange.end) : '';
    const from = body.indexOf(BEGIN);
    const to = body.indexOf(END);
    const present = from >= 0 && to > from;
    if (present ? squash(body.slice(from + BEGIN.length, to)) === squash(lines.join('\n')) : lines.length === 0) return null;
    const lineStart = text.lastIndexOf('\n', definition.range.start) + 1;
    const indent = /^[\t ]*/.exec(text.slice(lineStart, definition.range.start))![0];
    const block = [BEGIN, ...lines, END].map(line => `${indent}\t${line}`).join('\n').slice(indent.length + 1);
    if (present) return body.slice(0, from) + block + body.slice(to + END.length);
    return `${body.replace(/[\t\r\n ]+$/, '')}\n${indent}\t${block}\n${indent}`;
}

/**
 * Keeps the state def text in step with its chart. Writes are debounced, do not enter the undo history, and a
 * text the kernel refused is not tried again until the chart or the model changes.
 */
export function useChartTextSync(stateMachines: Record<string, unknown>, store: ModelStore, delayMs = 800) {
    const { analyzed, elements, files } = store.getState();
    const tried = useRef(new Set<string>());
    useEffect(() => {
        if (!analyzed) return;
        const timer = setTimeout(async () => {
            for (const definition of store.getState().elements) {
                if (definition.isLibrary || definition['@type'] !== 'StateDefinition') continue;
                const id = nativeId(definition);
                const chart = id ? stateMachines[id] as Chart | undefined : undefined;
                if (!chart?.states?.length) continue;
                const body = chartBody(definition, store.getState().files, chart);
                const key = `${definition.id}\n${body}`;
                if (body === null || tried.current.has(key)) continue;
                tried.current.add(key);
                const result = await store.edit({ type: 'replaceBody', id: definition.id, text: body }, { history: false });
                // Element ranges changed: the next analysis run handles the remaining state defs.
                if (result) {
                    tried.current.delete(key);
                    break;
                }
            }
        }, delayMs);
        return () => clearTimeout(timer);
    }, [stateMachines, analyzed, elements, files, store, delayMs]);
}
