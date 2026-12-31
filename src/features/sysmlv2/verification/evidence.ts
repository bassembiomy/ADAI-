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

const stable = (value: unknown, atRest: (key: string, item: unknown) => unknown = (_key, item) => item) =>
    JSON.stringify(value, (key, item) => (PRESENTATION.has(key) ? undefined : atRest(key, item))) ?? '';

/** A layer is OR unless it says otherwise; opening a chart writes that down. */
const layerDefaults = (key: string, item: unknown) =>
    (key === 'layers' && Array.isArray(item) ? item.map(layer => ({ ...layer, decomposition: layer?.decomposition ?? 'OR' })) : item);

/** Verification builds every block anew from its type and parameters: what a run recorded in `data.state` is not read. */
const withoutRecordings = (node: any) => {
    const out = drawnFree(node);
    if (out.data) { const { state: _s, ...data } = out.data; out.data = data; }
    return out;
};

type Signed = [files: KernelFile[], runtime: SysmlV2Runtime, stateMachines: Record<string, unknown>, design?: DesignValues];

function sign([files, runtime, stateMachines, design = {}]: Signed, node: (item: any) => any, charted: (value: unknown) => string): string {
    const canvas = (models: ReturnType<SysmlV2Runtime['xbridgesModels']>) =>
        models.map(m => ({ id: m.id, nodes: m.nodes.map(node), edges: m.edges.map(drawnFree), simulation: m.simulation }));
    // Cases read design values too. Without a linked design, or a chart of the module, nothing is added.
    const read = Object.entries(design).sort(([a], [b]) => a.localeCompare(b))
        .map(([id, item]) => ('value' in item ? [id, item.value, item.unit ?? null] : [id, null]));
    const charts = (runtime.stateMachineModels?.() ?? []).filter(item => item.chart.states?.length);
    const modules = charts.length ? charted(charts) : '';
    return hash(JSON.stringify([files, runtime.tickMs, canvas(runtime.xbridgesModels()), canvas(runtime.vlabModels())]) + charted(stateMachines) + modules
        + (read.length ? JSON.stringify(read) : ''));
}

/** Changes when the model text, a simulation model or a native state machine changes; not when a block is moved or a model is run. */
export const verificationSignature = (...of: Signed): string => sign(of, withoutRecordings, value => stable(value, layerDefaults));

/** Whether a record belongs to this model. Records of older versions were signed with the recordings of the blocks. */
export const isSignedBy = (record: Pick<VerificationRecord, 'signature'>, signature: string, ...of: Signed): boolean =>
    record.signature === signature || record.signature === sign(of, drawnFree, value => stable(value));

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
