/** Run evidence kept in `project.runs`, and the signature that tells whether it is still current. */
import type { MatrixResult, KernelFile } from '../client/types';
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
const PRESENTATION = new Set(['position', 'positionAbsolute', 'selected', 'dragging', 'measured', 'width', 'height', 'view', 'isActive', 'currentValue', 'x', 'y', 'style']);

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
export function verificationSignature(files: KernelFile[], runtime: SysmlV2Runtime, stateMachines: Record<string, unknown>): string {
    const canvas = (models: ReturnType<SysmlV2Runtime['xbridgesModels']>) => models.map(m => ({ id: m.id, nodes: m.nodes, edges: m.edges }));
    return hash(stable([files, runtime.tickMs, canvas(runtime.xbridgesModels()), canvas(runtime.vlabModels()), stateMachines]));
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
