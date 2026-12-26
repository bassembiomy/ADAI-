/**
 * The native ADIA state machine owns a state def's content; this writes it into the state def body as SysML v2
 * text. Only the block between the two marker comments is generated (plus the `parallel` keyword of the state def
 * itself): everything else is kept. A trigger or guard is written as real `accept` / `if` when the kernel accepts
 * it without a new error; otherwise, and for actions, it is documentation.
 */
import { useEffect, useRef } from 'react';
import type { KernelElement, KernelFile } from '../client/types';
import type { StateData, TransitionData, JunctionData } from '../../../types/sm_types';
import { quoteName, isReadOnly } from './model';
import { nativeId } from './stateMachine';
import {
    dataLine, enumLine, functionBody, functionSignature, usesDataSettings, type ChartData,
} from '../../../utils/stateMachine/smChartDataText';
import type { ModelStore } from './store';

export const BEGIN = '// ADIA native chart: begin';
export const END = '// ADIA native chart: end';

interface Chart extends ChartData { states?: StateData[]; junctions?: JunctionData[]; transitions?: TransitionData[] }
type Vertex = { id: string; name: string; parentId: string | null; state?: StateData; junction?: JunctionData };

const note = (lines: string[]) => `doc /* ${lines.join('\n').replace(/\*\//g, '* /')} */`;
const oneLine = (text: string | undefined) => (text ?? '').trim().replace(/\s*\n\s*/g, ' ');

/** A C-like guard in SysML expression words. Whether it resolves is for the kernel to say. */
export const guardExpression = (text: string) => text.replace(/&&/g, ' and ').replace(/\|\|/g, ' or ').replace(/!(?!=)/g, 'not ').replace(/\s+/g, ' ').trim();

export interface Clause { id: string; kind: 'accept' | 'if'; text: string }

/** The timer of a transition that names an operator or a time unit; undefined for the plain `after` of ticks. */
const namedTimer = (transition: TransitionData) => (
    ['after', 'and', 'or'].includes(transition.type) && transition.afterTicks != null
    && ((transition.temporalOperator ?? 'after') !== 'after' || (transition.temporalUnit ?? 'tick') !== 'tick')
        ? { operator: transition.temporalOperator ?? 'after', unit: transition.temporalUnit ?? 'tick' }
        : undefined
);

const seconds = (transition: TransitionData, tickMs: number) => {
    const unitMs = { tick: tickMs, msec: 1, sec: 1000 }[transition.temporalUnit ?? 'tick'];
    return Number((transition.afterTicks! * unitMs / 1000).toFixed(6));
};

/** The `accept` / `if` clauses a chart could be written with. */
export function chartClauses(chart: Chart, tickMs = 10): Clause[] {
    return (chart.transitions ?? []).flatMap(transition => {
        const out: Clause[] = [];
        const trigger = transition.trigger;
        const expression = oneLine(trigger?.expression);
        // `before` and `every` have no SysML time trigger: they stay documentation text.
        if (transition.type === 'after' && transition.afterTicks != null && (transition.temporalOperator ?? 'after') === 'after') {
            out.push({ id: transition.id, kind: 'accept', text: `accept after ${seconds(transition, tickMs)} [SI::s]` });
        } else if (trigger?.kind === 'signal' && /^[A-Za-z_][\w:]*$/.test(expression)) {
            out.push({ id: transition.id, kind: 'accept', text: `accept ${expression}` });
        } else if (trigger?.kind === 'change' && expression) {
            out.push({ id: transition.id, kind: 'accept', text: `accept when ${guardExpression(expression)}` });
        }
        const condition = oneLine(transition.condition);
        if (condition && condition !== 'true' && !/[;{}]/.test(condition)) out.push({ id: transition.id, kind: 'if', text: `if ${guardExpression(condition)}` });
        return out;
    });
}

/** The editor marks a vertex of the top layer with a layer id (`root`), not with null. */
function topLevel(chart: Chart): Chart {
    const known = new Set([...(chart.states ?? []), ...(chart.junctions ?? [])].map(vertex => vertex.id));
    const lift = <T extends { parentId: string | null }>(list: T[] | undefined) =>
        list?.map(vertex => vertex.parentId && !known.has(vertex.parentId) ? { ...vertex, parentId: null } : vertex);
    return { ...chart, states: lift(chart.states), junctions: lift(chart.junctions) };
}

/** Sibling states marked parallel in ADIA are the regions of a parallel state. */
const isParallelLevel = (states: StateData[], container: string | null) => {
    const inside = states.filter(state => state.parentId === container);
    return inside.length > 0 && inside.every(state => state.isParallel);
};

/** Data, enumeration types and functions of the chart: SysML has no form for them, so they are documentation. */
function dataNotes(chart: Chart): string[] {
    const variables = usesDataSettings(chart) ? chart.variables ?? [] : [];
    const enumTypes = chart.enumTypes ?? [];
    return [
        ...(variables.length ? [note(['Chart data', ...variables.map(item => oneLine(dataLine(item)))])] : []),
        ...(enumTypes.length ? [note(['Enumeration types', ...enumTypes.map(enumLine)])] : []),
        ...(chart.functions ?? []).map(item => note([functionSignature(item), ...functionBody(item).map(line => `  ${oneLine(line)}`)])),
    ].flatMap(text => text.split('\n'));
}

/** Body lines (tab indented, without the surrounding indent) for a native chart. */
export function chartLines(input: Chart, clauses: Clause[] = []): string[] {
    const chart = topLevel(input);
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
        const real = (kind: Clause['kind']) => clauses.find(clause => clause.id === transition.id && clause.kind === kind)?.text;
        const accept = real('accept');
        const guard = real('if');
        const timer = namedTimer(transition);
        const label = [
            !accept && trigger && `on ${trigger.kind}${trigger.expression ? ` ${oneLine(trigger.expression)}` : ''}`,
            !accept && !timer && transition.type === 'after' && transition.afterTicks != null ? `after ${transition.afterTicks} ticks` : '',
            !accept && timer && `${timer.operator} ${transition.afterTicks} ${timer.unit === 'tick' ? 'ticks' : timer.unit}`,
            !guard && oneLine(transition.condition) && oneLine(transition.condition) !== 'true' && `if ${oneLine(transition.condition)}`,
            oneLine(transition.conditionAction) && `{${oneLine(transition.conditionAction)}}`,
            oneLine(transition.action) && `do ${oneLine(transition.action)}`,
        ].filter(Boolean) as string[];
        if (transition.isInternal) {
            internal.set(source.id, [...(internal.get(source.id) ?? []), `internal: ${label.join(' ')}`]);
            continue;
        }
        const container = commonContainer(source.id, target.id);
        const name = transition.name ? ` ${quoteName(transition.name)}` : '';
        // SysML has no transitions between the regions of a parallel state.
        if (isParallelLevel(states, container)) {
            internal.set(source.id, [...(internal.get(source.id) ?? []), `transition to ${names.get(target.id)}: ${label.join(' ')}`]);
            continue;
        }
        const to = target.junction?.type === 'final' ? 'done' : path(target.id, container);
        const head = [`transition${name} first ${path(source.id, container)}`, accept, guard, `then ${to}`].filter(Boolean).join(' ');
        transitions.set(container, [...(transitions.get(container) ?? []), label.length ? `${head} { ${note(label)} }` : `${head};`]);
    }

    const level = (container: string | null): string[] => {
        const inside = vertices.filter(vertex => vertex.parentId === container && vertex.junction?.type !== 'initial' && vertex.junction?.type !== 'final');
        const lines: string[] = [];
        const first = initialTargets.get(container) ?? inside.find(vertex => vertex.state?.autostart)?.id;
        if (!isParallelLevel(states, container) && first && byId.get(first)?.parentId === container) lines.push(`entry; then ${quoteName(names.get(first)!)};`);
        for (const vertex of inside) {
            const state = vertex.state;
            const notes = state ? [
                oneLine(state.entry) && `entry: ${oneLine(state.entry)}`,
                oneLine(state.during) && `during: ${oneLine(state.during)}`,
                oneLine(state.exit) && `exit: ${oneLine(state.exit)}`,
                ...(state.eventActions ?? []).map(item => `on ${oneLine(item.signalId)}: ${oneLine(item.action)}`),
                ...(internal.get(vertex.id) ?? []),
            ].filter(Boolean) as string[] : [`ADIA pseudostate: ${vertex.junction?.type ?? 'junction'}`];
            const body = [...(notes.length ? [note(notes)] : []), ...level(vertex.id)];
            const head = `state ${quoteName(names.get(vertex.id)!)}${isParallelLevel(states, vertex.id) ? ' parallel' : ''}`;
            lines.push(...(body.length ? [`${head} {`, ...body.map(line => `\t${line}`), '}'] : [`${head};`]));
        }
        return [...lines, ...(transitions.get(container) ?? [])];
    };
    return [...dataNotes(chart), ...level(null)];
}

const squash = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean).join('\n');

/** The new body of a state def, or null when its generated block already says what the chart says. */
export function chartBody(definition: KernelElement, files: KernelFile[], chart: Chart, clauses: Clause[] = []): string | null {
    const lines = chartLines(chart, clauses);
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

/** The text of the state def's file with the chart written into it, or null when it already says so. */
export function chartFileText(definition: KernelElement, files: KernelFile[], chart: Chart, clauses: Clause[] = []): string | null {
    const text = files.find(file => file.path === definition.file)?.text;
    if (text === undefined || !definition.bodyRange) return null;
    const body = chartBody(definition, files, chart, clauses);
    const { start, end } = definition.bodyRange;
    let head = text.slice(definition.range.start, start);
    const brace = head.lastIndexOf('{');
    const parallel = isParallelLevel(topLevel(chart).states ?? [], null);
    const stated = /\sparallel\s*\{$/.test(head.slice(0, brace + 1));
    if (brace >= 0 && parallel !== stated) {
        head = parallel ? `${head.slice(0, brace).trimEnd()} parallel ${head.slice(brace)}` : head.replace(/\sparallel(\s*\{)/, '$1');
    } else if (body === null) return null;
    return text.slice(0, definition.range.start) + head + (body ?? text.slice(start, end)) + text.slice(end);
}

/**
 * Keeps the state def text in step with its chart. Writes are debounced, do not enter the undo history, and a
 * text the kernel refused is not tried again until the chart or the model changes.
 */
export function useChartTextSync(stateMachines: Record<string, unknown>, store: ModelStore, { delayMs = 800, tickMs = 10 } = {}) {
    const { analyzed, elements, files } = store.getState();
    const tried = useRef(new Set<string>());
    /** Which clauses the kernel accepted for a chart and file, so that it is asked only once. */
    const accepted = useRef(new Map<string, Clause[]>());
    useEffect(() => {
        if (!analyzed) return;
        let stale = false;
        const timer = setTimeout(async () => {
            const errorsIn = (diagnostics: { severity: string }[]) => diagnostics.filter(item => item.severity === 'error').length;
            for (const definition of store.getState().elements) {
                if (isReadOnly(definition) || definition['@type'] !== 'StateDefinition') continue;
                const id = nativeId(definition);
                const chart = id ? stateMachines[id] as Chart | undefined : undefined;
                if (!chart?.states?.length) continue;
                const current = store.getState().files;
                if (!definition.bodyRange) {
                    const body = chartBody(definition, current, chart);
                    if (body !== null && !tried.current.has(`${definition.id}\n${body}`)) {
                        tried.current.add(`${definition.id}\n${body}`);
                        if (await store.edit({ type: 'replaceBody', id: definition.id, text: body }, { history: false })) break;
                    }
                    continue;
                }
                const candidates = chartClauses(chart, tickMs);
                const key = `${definition.id}\n${JSON.stringify(chartLines(chart, candidates))}\n${current.find(file => file.path === definition.file)?.text}`;
                let clauses = accepted.current.get(key);
                if (!clauses) {
                    const before = errorsIn(store.getState().diagnostics);
                    const parses = async (list: Clause[]) => {
                        const text = chartFileText(definition, current, chart, list);
                        if (text === null) return true;
                        try {
                            return errorsIn((await store.client.edit(current, { type: 'replaceText', file: definition.file, text })).diagnostics) <= before;
                        } catch {
                            return false;
                        }
                    };
                    if (await parses(candidates)) clauses = candidates;
                    else {
                        clauses = [];
                        for (const candidate of candidates) if (await parses([...clauses, candidate])) clauses.push(candidate);
                    }
                    if (stale) return;
                    accepted.current.set(key, clauses);
                }
                const text = chartFileText(definition, current, chart, clauses);
                if (text === null || tried.current.has(text)) continue;
                // The text was built from `current`; a newer model is picked up by the next run.
                if (store.getState().files !== current) return;
                tried.current.add(text);
                const result = await store.edit({ type: 'replaceText', file: definition.file, text }, { history: false });
                // Element ranges changed: the next analysis run handles the remaining state defs.
                if (result) {
                    tried.current.delete(text);
                    break;
                }
            }
        }, delayMs);
        return () => { stale = true; clearTimeout(timer); };
    }, [stateMachines, analyzed, elements, files, store, delayMs, tickMs]);
}
