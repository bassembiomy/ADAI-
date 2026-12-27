/** Run evidence kept in `project.runs`, and the signature that tells whether it is still current. */
import type { DesignValues, MatrixResult, KernelFile } from '../client/types';
import type { SysmlV2Runtime } from '../project/host';
import type { SysmlV2Project } from '../project/types';
import type { CaseRun } from './runVerification';

export interface VerificationRecord {
    id: string;
    at: string;
    signature: string;
    runs: CaseRun[];
    /** Only the newest record keeps its matrix. */
    matrix?: MatrixResult;
}

const KEPT = 20;
/** How a state machine chart is drawn or running: not part of what it computes. */
const PRESENTATION = new Set(['position', 'positionAbsolute', 'selected', 'dragging', 'measured', 'width', 'height', 'view', 'isActive', 'currentValue', 'x', 'y', 'style']);
/** The same for a canvas block or wire. Only these fields of the item itself: a parameter may be called `width`. */
const DRAWING = ['position', 'positionAbsolute', 'selected', 'dragging', 'measured', 'width', 'height', 'style', 'zIndex'];

const drawnFree = (item: any) => {
    const out = { ...item };
    for (const key of DRAWING) delete out[key];
    if (out.data) { const { isActive: _a, currentValue: _c, ...data } = out.data; out.data = data; }
    return out;
};

function hash(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
}

const stable = (value: unknown) => JSON.stringify(value, (key, item) => (PRESENTATION.has(key) ? undefined : item)) ?? '';

/** Changes when the model text, a simulation model or a native state machine changes; not when a block is moved. */
export function verificationSignature(files: KernelFile[], runtime: SysmlV2Runtime, stateMachines: Record<string, unknown>, design: DesignValues = {}): string {
    const canvas = (models: ReturnType<SysmlV2Runtime['xbridgesModels']>) =>
        models.map(m => ({ id: m.id, nodes: m.nodes.map(drawnFree), edges: m.edges.map(drawnFree), simulation: m.simulation }));
    // Cases read design values too. Without a linked design, or a chart of the module, the signature is what it was before.
    const read = Object.entries(design).sort(([a], [b]) => a.localeCompare(b))
        .map(([id, item]) => ('value' in item ? [id, item.value, item.unit ?? null] : [id, null]));
    const charts = (runtime.stateMachineModels?.() ?? []).filter(item => item.chart.states?.length);
    const modules = charts.length ? stable(charts) : '';
    return hash(JSON.stringify([files, runtime.tickMs, canvas(runtime.xbridgesModels()), canvas(runtime.vlabModels())]) + stable(stateMachines) + modules
        + (read.length ? JSON.stringify(read) : ''));
}

export function recordsOf(project: SysmlV2Project): VerificationRecord[] {
    return (project.runs as VerificationRecord[]).filter(record => record && Array.isArray(record.runs));
}

export const latestRecord = (project: SysmlV2Project): VerificationRecord | null => {
    const records = recordsOf(project);
    return records[records.length - 1] ?? null;
};

export function withRecord(project: SysmlV2Project, record: VerificationRecord): SysmlV2Project {
    const older = recordsOf(project).map(({ matrix: _matrix, ...rest }) => rest);
    return { ...project, runs: [...older, record].slice(-KEPT) };
}
