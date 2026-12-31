/** Pure helpers over the kernel's messages: which are new, what they mark and how they are exported. */
import type { Diagnostic, KernelElement } from '../client/types';
import { displayName } from './model';

export type Severity = Diagnostic['severity'];
export const SEVERITY_RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/** Identity of a message. Positions are left out: they move with every edit above them. */
export const problemKey = (item: Diagnostic) => [item.code, item.message, item.elementId ?? item.file].join('\u0000');

/** Errors of `after` that `before` did not have. `idMap`: ids the edit renamed. */
export function newErrors(before: Diagnostic[], after: Diagnostic[], idMap?: Record<string, string>): string[] {
    const had = new Map<string, number>();
    for (const item of before) {
        if (item.severity !== 'error') continue;
        const id = item.elementId;
        const key = problemKey(id && idMap?.[id] ? { ...item, elementId: idMap[id] } : item);
        had.set(key, (had.get(key) ?? 0) + 1);
    }
    return after.filter(item => {
        if (item.severity !== 'error') return false;
        const left = had.get(problemKey(item)) ?? 0;
        had.set(problemKey(item), left - 1);
        return left <= 0;
    }).map(problemKey);
}

/** An element's own type, specialization, reference or end that nothing resolves and that this message names. */
function ownNameUnresolved(item: Diagnostic, byId: Map<string, KernelElement>): boolean {
    const element = item.elementId ? byId.get(item.elementId) : undefined;
    if (!element || item.code !== 'UNRESOLVED') return false;
    return [...element.types, ...element.specializes, ...element.redefines, ...element.references, ...element.ends]
        .some(ref => !ref.targetId && !!ref.name && item.message.includes(`'${ref.name}'`));
}

/** `keys` with the likely cause first: syntax, then an unresolved declaration, then what has a repair. */
export function causeFirst(keys: string[], diagnostics: Diagnostic[], byId: Map<string, KernelElement>): string[] {
    const found = new Map(diagnostics.map(item => [problemKey(item), item]));
    const rank = (key: string) => {
        const item = found.get(key);
        if (!item) return 3;
        return item.code === 'SYNTAX' ? 0 : ownNameUnresolved(item, byId) ? 1 : item.repairs?.length ? 2 : 3;
    };
    return [...keys].sort((a, b) => rank(a) - rank(b));
}

export const bySeverityThenPlace = (a: Diagnostic, b: Diagnostic) =>
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column;

export interface Mark { severity: 'error' | 'warning'; title: string; lines: string[] }
export interface Marks {
    /** Messages of the element itself. */
    own: Map<string, Mark>;
    /** Its own and those of everything it contains. */
    inside: Map<string, Mark>;
}

const cache = new WeakMap<Diagnostic[], { byId: Map<string, KernelElement>; marks: Marks }>();

/** Computed once per model, however many rows and nodes ask. Information is not marked. */
export function marksOf(diagnostics: Diagnostic[], byId: Map<string, KernelElement>): Marks {
    const cached = cache.get(diagnostics);
    if (cached?.byId === byId) return cached.marks;
    const marks: Marks = { own: new Map(), inside: new Map() };
    const add = (map: Map<string, Mark>, id: string, item: Diagnostic) => {
        const mark = map.get(id) ?? { severity: 'warning' as const, title: '', lines: [] };
        if (item.severity === 'error') mark.severity = 'error';
        // A tooltip stays readable.
        if (mark.lines.length < 8 && !mark.lines.includes(item.message)) mark.lines.push(item.message);
        mark.title = mark.lines.join('\n');
        map.set(id, mark);
    };
    for (const item of diagnostics) {
        if (item.severity === 'info' || !item.elementId) continue;
        add(marks.own, item.elementId, item);
        const seen = new Set<string>();
        for (let id: string | null = item.elementId; id && !seen.has(id); id = byId.get(id)?.ownerId ?? null) {
            seen.add(id);
            add(marks.inside, id, item);
        }
    }
    cache.set(diagnostics, { byId, marks });
    return marks;
}

export const elementName = (item: Diagnostic, byId: Map<string, KernelElement>) => {
    const element = item.elementId ? byId.get(item.elementId) : undefined;
    return element ? displayName(element, byId) : '';
};

/** A leading =, +, - or @ would be run as a formula by a spreadsheet. */
const cell = (value: unknown) => `"${String(value ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;

export function problemsCsv(items: Diagnostic[], byId: Map<string, KernelElement>): string {
    const rows = items.map(item => [item.severity, item.category, item.code, item.title, item.message, elementName(item, byId),
        item.file, item.line, item.column, item.reason, item.fix]);
    return [['severity', 'category', 'code', 'title', 'message', 'element', 'file', 'line', 'column', 'why', 'how to fix'], ...rows]
        .map(row => row.map(cell).join(',')).join('\r\n');
}
