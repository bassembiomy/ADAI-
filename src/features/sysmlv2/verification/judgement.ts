/**
 * What the verification matrix says about a requirement: the kernel's verdict, or why it cannot be shown.
 * The panel and the report both ask here, so the two never differ. Pure.
 */
import type { MatrixCell, MatrixResult, MatrixRow } from '../client/types';
import type { VerificationRecord } from './evidence';

export interface JudgementInput {
    /** The matrix of the present model; null while there is none. */
    matrix: MatrixResult | null;
    record: VerificationRecord | null;
    /** The record was made of an older text or other models. */
    stale: boolean;
    pending: boolean;
    failed: string;
    /** What was read of linked designs: the messages by element id. */
    link: { status: Record<string, { message?: string } | undefined> } | null;
}

export interface Judgement {
    /** Of the current run when there is one, else the given one. */
    matrix: MatrixResult | null;
    record: VerificationRecord | null;
    stale: boolean;
    pending: boolean;
    failed: string;
    /** The run results are those of the present model. */
    current: boolean;
    /** When the record was made, as this machine writes a date; empty without one. */
    ranAt: string;
    /** `true`, `false`, `undetermined`, `stale` or `checking`. */
    shown(row: MatrixRow, cell?: MatrixCell): string;
    /** Why a row, or one cell of it, is undetermined: the kernel's words, or what is still missing. */
    reason(row: MatrixRow, cell?: MatrixCell): string;
    /** The cell of an older run, while there is no current one. */
    previous(row: MatrixRow, caseId: string): MatrixCell | undefined;
    /** Cases run by a tool: they have a verdict only from a current run. */
    toolCases: Set<string>;
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function judgeMatrix({ matrix: given, record, stale, pending, failed, link }: JudgementInput): Judgement {
    const current = record && !stale && record.matrix ? record.matrix : null;
    const matrix = current ?? given;
    // A tool case has a verdict only from a current run. Without one, the kernel would be judging nominal values.
    const toolCases = new Set((matrix?.cases ?? []).filter(item => item.tool).map(item => item.id));
    const oldRow = (row: MatrixRow) => record?.matrix?.rows.find(item => item.reqId === row.reqId && item.name === row.name);
    const previous = (row: MatrixRow, caseId: string): MatrixCell | undefined =>
        current ? undefined : oldRow(row)?.cells.find(cell => cell.caseId === caseId);
    const shown = (row: MatrixRow, cell?: MatrixCell): string => {
        if (failed) return 'undetermined';
        if (pending) return 'checking';
        if (cell) return current || !toolCases.has(cell.caseId) ? String(cell.verdict) : previous(row, cell.caseId) ? 'stale' : 'undetermined';
        // What a linked design decides is current by itself, run or no run.
        if (row.design && String(row.design.verdict) === 'false') return 'false';
        if (current || !row.cells.some(item => toolCases.has(item.caseId))) return String(row.verdict);
        if (row.cells.some(item => !toolCases.has(item.caseId) && String(item.verdict) === 'false')) return 'false';
        return row.cells.some(item => toolCases.has(item.caseId) && previous(row, item.caseId)) ? 'stale' : 'undetermined';
    };
    const reason = (row: MatrixRow, only?: MatrixCell): string => {
        if (failed) return failed;
        const cells = only ? [only] : row.cells;
        const judged = !only && row.design && String(row.design.verdict) === 'undetermined' ? row.design : null;
        if (!cells.length && !row.design) return 'No verification case verifies this requirement.';
        const open = cells.filter(cell => shown(row, cell) === 'undetermined');
        // The kernel's message of the judgement already carries why a value is missing; say it once.
        const ofDesign = judged ? (judged.message ? [sentence(judged.message)] : [
            ...judged.constraints.filter(item => String(item.result) === 'undetermined').map(item => item.message),
            ...judged.elementIds.map(id => link?.status[id]?.message),
        ].filter(Boolean) as string[]) : [];
        return [...new Set([...ofDesign, ...open.flatMap(cell => {
            if (!current && toolCases.has(cell.caseId)) return ['The verification has not been run.'];
            return [cell.message, ...cell.constraints.filter(item => String(item.result) === 'undetermined').map(item => item.message)].filter(Boolean) as string[];
        })])].join(' ');
    };
    const ranAt = record ? new Date(record.at).toLocaleString() : '';
    return { matrix, record, stale, pending, failed, current: !!current, ranAt, shown, reason, previous, toolCases };
}
