/** The variables and states of a state machine as signals, and what a written signal name means. */
import { formatSimTarget } from '../../../engine/trmSim/simTarget';

export interface ChartSignal { name: string; label: string; target: string }

/** Every way to write a signal: its id, its name, and for a state also the path from the top state (`Heating.On`). */
function entries(chart: any) {
    const states: any[] = chart.states ?? [];
    const byId = new Map(states.map(state => [state.id, state]));
    const path = (state: any): string => {
        const names: string[] = [];
        const seen = new Set<string>();
        for (let at = state; at && !seen.has(at.id); at = byId.get(at.parentId)) {
            seen.add(at.id);
            names.unshift(at.name);
        }
        return names.join('.');
    };
    return [
        ...(chart.variables ?? []).map((item: any) => ({
            id: item.id, name: item.name, path: item.name, label: `variable ${item.name}${item.type ? ` (${item.type})` : ''}`,
            target: formatSimTarget({ domain: 'sm', kind: 'variable', id: item.id }),
        })),
        ...states.map(item => ({ id: item.id, name: item.name, path: path(item), label: `state ${path(item)} (1 when active)`, target: item.id as string })),
    ] as { id: string; name: string; path: string; label: string; target: string }[];
}

type Entry = ReturnType<typeof entries>[number];
const matching = (all: Entry[], written: string) => {
    const exact = all.filter(item => item.id === written);
    return exact.length ? exact : all.filter(item => item.name === written || item.path === written);
};

/** Each signal is offered under the shortest name that means it alone. */
export function chartSignals(chart: any): ChartSignal[] {
    const all = entries(chart);
    return all.map(item => ({
        name: [item.name, item.path].find(name => matching(all, name).length === 1) ?? item.id, label: item.label, target: item.target,
    }));
}

/** A name that means several signals is refused: measuring the wrong one could pass a requirement. */
export function chartTarget(chart: any, written: string): string {
    if (written.startsWith('sim:')) return written;
    const hits = matching(entries(chart), written);
    if (hits.length > 1) throw new Error(`"${written}" means ${hits.length} signals of the state machine (${hits.map(item => item.label).join(', ')}). Attach the requirement again and choose one`);
    if (!hits.length) throw new Error(`"${written}" is neither a variable nor a state of the state machine`);
    return hits[0].target;
}
