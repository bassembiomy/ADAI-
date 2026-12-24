/** Requirements against verification cases. Verdicts come from the kernel only. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuid } from 'uuid';
import type { KernelFile, MatrixCell, MatrixResult, MatrixRow, Verdict } from '../../client/types';
import { parseToolUri, runVerificationCases } from '../../verification/runVerification';
import { latestRecord, verificationSignature, withRecord } from '../../verification/evidence';
import { appendedBody, childrenOf, displayName, isDefinition, isPackage, isReadOnly, referenceName, userFiles } from '../model';
import { useSysmlV2Model } from '../store';
import { nativeId } from '../stateMachine';
import { AttachWizard } from './AttachWizard';
import { DesignDialog } from '../../design/DesignDialog';
import { DesignDetail, DesignStrip } from '../../design/DesignViews';
import { useModelState } from '../../design/useModelState';
import type { PanelProps } from './types';

export const verdictText = (verdict: Verdict) => String(verdict).toUpperCase();
const verdictClass = (verdict: Verdict) => `v2-verdict v2-verdict-${String(verdict)}`;

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const csvCell = (value: string) => `"${(/^[=+\-@]/.test(value) ? `'${value}` : value).replace(/"/g, '""')}"`;

/** What the panel shows: a verdict of the kernel, or `stale` for one that no longer belongs to the model. */
type Shown = (row: MatrixRow, cell?: MatrixCell) => string;

export function matrixCsv(matrix: MatrixResult, names: (ids: string[]) => string, staleNote: boolean,
    shown: Shown = (row, cell) => String(cell ? cell.verdict : row.verdict)): string {
    const designed = matrix.rows.some(row => row.design);
    const header = ['Id', 'Name', 'Statement', 'Satisfied by', 'Verified by', 'Allocated to', ...matrix.cases.map(item => item.name), ...(designed ? ['Design'] : []), 'Verdict'];
    const lines = matrix.rows.map(row => [
        row.reqId ?? '', row.name ?? '', row.statement ?? '', names(row.satisfiedBy), names(row.verifiedBy), names(row.allocatedTo),
        ...matrix.cases.map(item => { const cell = row.cells.find(c => c.caseId === item.id); return cell ? shown(row, cell).toUpperCase() : ''; }),
        ...(designed ? [row.design ? String(row.design.verdict).toUpperCase() : ''] : []),
        shown(row).toUpperCase(),
    ]);
    const table = [header, ...lines].map(line => line.map(csvCell).join(',')).join('\r\n');
    return staleNote ? `${table}\r\n${csvCell('Simulation results are older than the model and are not included.')}` : table;
}

type Picked = { row: MatrixRow; caseId?: string; satisfy?: boolean };

export function MatrixPanel({ host, store }: PanelProps) {
    const { files, byId, elements, kinds, edit, run: running } = useSysmlV2Model(host, store);
    /** The matrix without run results, and the files it answers. */
    const [baseline, setBaseline] = useState<{ files: KernelFile[]; result: MatrixResult | null; failed: string } | null>(null);
    const [filter, setFilter] = useState('');
    const [only, setOnly] = useState('all');
    const [picked, setPicked] = useState<Picked | null>(null);
    const [wizard, setWizard] = useState(false);
    const [element, setElement] = useState('');

    // With linked designs the store keeps the matrix: only it knows what was read of them.
    const linked = files.some(file => file.text.includes('DesignSource'));
    const { link } = useModelState(store);
    const design = link.files === files ? link.values : undefined;
    const [linking, setLinking] = useState(false);

    useEffect(() => {
        if (linked) return;
        let stale = false;
        store.client.matrix(files).then(result => { if (!stale) setBaseline({ files, result, failed: '' }); }).catch(error => {
            if (stale) return;
            setBaseline({ files, result: null, failed: `The kernel did not answer: ${(error as Error).message}` });
            store.report(error);
        });
        return () => { stale = true; };
    }, [files, linked, store]);

    const record = latestRecord(host.project);
    const signature = verificationSignature(files, host.runtime, host.project.stateMachines, design);
    const stale = !!record && record.signature !== signature;
    const current = record && !stale && record.matrix ? record.matrix : null;
    const matrix = current ?? (linked ? link.matrix : baseline?.result ?? null);
    // Verdicts of an older text or of older design values must not look current.
    const pending = !current && (linked ? !link.fresh || link.files !== files : baseline?.files !== files);
    const failed = current ? '' : linked ? link.failed : baseline?.files === files ? baseline.failed : '';

    // A tool case has a verdict only from a current run. Without one, the kernel would be judging nominal values.
    const toolCases = new Set((matrix?.cases ?? []).filter(item => item.tool).map(item => item.id));
    const oldRow = (row: MatrixRow) => record?.matrix?.rows.find(item => item.reqId === row.reqId && item.name === row.name);
    const previous = (row: MatrixRow, caseId: string): MatrixCell | undefined =>
        current ? undefined : oldRow(row)?.cells.find(cell => cell.caseId === caseId);
    const shown: Shown = (row, cell) => {
        if (failed) return 'undetermined';
        if (pending) return 'checking';
        if (cell) return current || !toolCases.has(cell.caseId) ? String(cell.verdict) : previous(row, cell.caseId) ? 'stale' : 'undetermined';
        // What a linked design decides is current by itself, run or no run.
        if (row.design && String(row.design.verdict) === 'false') return 'false';
        if (current || !row.cells.some(item => toolCases.has(item.caseId))) return String(row.verdict);
        if (row.cells.some(item => !toolCases.has(item.caseId) && String(item.verdict) === 'false')) return 'false';
        return row.cells.some(item => toolCases.has(item.caseId) && previous(row, item.caseId)) ? 'stale' : 'undetermined';
    };
    const badge = (value: string, testId?: string, why?: string) => <span className={`v2-verdict v2-verdict-${value}`} data-testid={testId} title={why || undefined}>{value.toUpperCase()}</span>;
    /** Why a row, or one cell of it, is undetermined: the kernel's words, or what is still missing. */
    const reason = (row: MatrixRow, only?: MatrixCell): string => {
        if (failed) return failed;
        const cells = only ? [only] : row.cells;
        const judged = !only && row.design && String(row.design.verdict) === 'undetermined' ? row.design : null;
        if (!cells.length && !row.design) return 'No verification case verifies this requirement.';
        const open = cells.filter(cell => shown(row, cell) === 'undetermined');
        // The kernel's message of the judgement already carries why a value is missing; say it once.
        const ofDesign = judged ? (judged.message ? [sentence(judged.message)] : [
            ...judged.constraints.filter(item => String(item.result) === 'undetermined').map(item => item.message),
            ...judged.elementIds.map(id => link.status[id]?.message),
        ].filter(Boolean) as string[]) : [];
        return [...new Set([...ofDesign, ...open.flatMap(cell => {
            if (!current && toolCases.has(cell.caseId)) return ['The verification has not been run.'];
            return [cell.message, ...cell.constraints.filter(item => String(item.result) === 'undetermined').map(item => item.message)].filter(Boolean) as string[];
        })])].join(' ');
    };
    const why = (row: MatrixRow, cell?: MatrixCell) => (shown(row, cell) === 'undetermined' ? reason(row, cell) : '');
    const ranAt = record ? new Date(record.at).toLocaleString() : '';

    const run = () => {
        setPicked(null);
        // Another project may be open when the run ends: its evidence belongs only to the one it started from.
        const { runs, stateMachines } = host.project;
        const { onProjectChange, runtime } = host;
        void store.startRun(async (signal, progress) => {
            const outcome = await runVerificationCases({
                files, client: store.client, runtime, stateMachines, design, signal, onProgress: (done, total, name) => progress({ done, total, name }),
            });
            const next = { id: uuid(), at: new Date().toISOString(), signature, runs: outcome.runs, matrix: outcome.matrix };
            onProjectChange(project => (project.runs === runs ? withRecord(project, next) : project));
        });
    };

    const names = (ids: string[]) => ids.map(id => { const item = byId.get(id); return item ? displayName(item, byId) : id; }).join(', ');
    const rows = useMemo(() => (matrix?.rows ?? []).filter(row =>
        `${row.reqId ?? ''} ${row.name ?? ''} ${row.statement ?? ''}`.toLowerCase().includes(filter.toLowerCase())
        && (only === 'all' || shown(row) === only)), [matrix, current, record, filter, only, pending, failed]); // eslint-disable-line react-hooks/exhaustive-deps

    /** The id of a state def's chart says nothing to a reader; its name does. */
    const chartName = (uri: string) => {
        const parsed = parseToolUri(uri);
        return parsed?.kind === 'sm' ? elements.find(item => item['@type'] === 'StateDefinition' && nativeId(item) === parsed.id)?.qualifiedName : undefined;
    };
    const exportCsv = () => {
        const url = URL.createObjectURL(new Blob([matrixCsv(matrix!, names, stale, shown)], { type: 'text/csv' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'verification-matrix.csv';
        link.click();
        URL.revokeObjectURL(url);
    };

    const createSatisfy = async (row: MatrixRow) => {
        const kind = kinds.find(item => item.metaclass === 'SatisfyRequirementUsage');
        const requirement = byId.get(row.requirementId);
        const target = byId.get(element);
        if (!kind || !requirement || !target) return;
        let owner = byId.get(requirement.ownerId ?? '');
        while (owner && (!isPackage(owner) || isReadOnly(owner))) owner = byId.get(owner.ownerId ?? '');
        const result = await edit({
            type: 'create', ownerId: owner?.id ?? null, ...(owner ? {} : { file: isReadOnly(requirement) ? userFiles(files)[0].path : requirement.file }), kind: kind.kind,
            source: referenceName(requirement, byId), target: referenceName(target, byId),
        });
        if (result) setPicked(null);
    };

    const createVerify = async (row: MatrixRow, caseId: string) => {
        const testCase = byId.get(caseId);
        const requirement = byId.get(row.requirementId);
        if (!testCase || !requirement) return;
        const objective = childrenOf(testCase, byId).find(item => item.role === 'objective');
        const statement = `verify ${referenceName(requirement, byId)};`;
        const result = await edit(objective
            ? { type: 'replaceBody', id: objective.id, text: appendedBody(objective, files, statement) }
            : { type: 'replaceBody', id: testCase.id, text: appendedBody(testCase, files, `objective { ${statement} }`) });
        if (result) setPicked(null);
    };

    const detail = () => {
        if (!picked || !matrix) return null;
        const { caseId } = picked;
        // The row as the matrix now has it: the one picked may be from before an edit or a run.
        const row = matrix!.rows.find(item => item.requirementId === picked.row.requirementId) ?? picked.row;
        const cell = row.cells.find(item => item.caseId === caseId);
        const testCase = matrix!.cases.find(item => item.id === caseId);
        const evidence = stale ? undefined : record?.runs.find(item => item.caseId === caseId);
        const candidates = elements.filter(item => !item.isLibrary && item.name && !isDefinition(item) && !isPackage(item) && !/Requirement|Concern|Attribute|Constraint/.test(item['@type']));
        return (
            <aside key={`${row.requirementId}:${caseId ?? 'satisfy'}`} className="v2-matrix-detail ui-card" data-testid="v2-matrix-detail">
                <div className="v2-inline"><strong>{row.reqId} {row.name}</strong><button type="button" className="ui-control v2-button" onClick={() => setPicked(null)}>Close</button></div>
                {why(row) && !(row.design && !row.cells.length) && <p className="v2-warning" data-testid="v2-row-reason">Undetermined: {why(row)}</p>}
                {pending && !failed && <p className="v2-muted" data-testid="v2-row-checking">{badge('checking')} The kernel has not answered for the present model yet.</p>}
                {!pending && !failed && <DesignDetail row={row} link={link} />}
                {picked.satisfy ? (
                    <>
                        <p>Satisfied by: {names(row.satisfiedBy) || 'nothing yet'}</p>
                        <label className="v2-field"><span>Design element</span>
                            <select data-testid="v2-satisfy-element" value={element} onChange={event => setElement(event.target.value)}>
                                <option value="">Choose…</option>
                                {candidates.map(item => <option key={item.id} value={item.id}>{referenceName(item, byId)}</option>)}
                            </select>
                        </label>
                        <button type="button" className="ui-control v2-button v2-primary" data-testid="v2-create-satisfy-link" disabled={!element} onClick={() => { void createSatisfy(row); }}>Create satisfy</button>
                    </>
                ) : !caseId || pending || failed ? null : !cell ? (
                    <>
                        <p>“{testCase?.name}” does not verify this requirement.</p>
                        <button type="button" className="ui-control v2-button v2-primary" data-testid="v2-create-verify-link" onClick={() => { void createVerify(row, caseId!); }}>Create verify</button>
                    </>
                ) : (
                    <>
                        <p>{testCase?.name}: {badge(shown(row, cell))}</p>
                        {toolCases.has(cell.caseId) && !current && <p className="v2-muted">{previous(row, cell.caseId)
                            ? `Was ${verdictText(previous(row, cell.caseId)!.verdict)} in the run of ${ranAt}. Run the verification again.`
                            : 'Not run yet.'}</p>}
                        {(current || !toolCases.has(cell.caseId)) && cell.message && <p className="v2-warning">{cell.message}</p>}
                        {(current || !toolCases.has(cell.caseId) ? cell.constraints : []).map((constraint, line) => (
                            <div key={`${constraint.id}:${line}`} className="v2-constraint">
                                <code>{constraint.role} {'{'} {constraint.text} {'}'}</code> <span className={verdictClass(constraint.result)}>{verdictText(constraint.result)}</span>
                                <ul>{constraint.operands.map((operand, index) => <li key={index}>{operand.name} = {String(operand.value ?? 'undetermined')} {operand.unit ?? ''}</li>)}</ul>
                                {constraint.message && <p className="v2-warning">{constraint.message}</p>}
                            </div>
                        ))}
                        {testCase?.tool && (evidence ? (
                            <div>
                                <p>{evidence.tool} {chartName(evidence.uri) ?? evidence.uri}, stop {evidence.stopTime} s, step {evidence.step} s</p>
                                {evidence.shortestEvent !== undefined && <p>Events shorter than {Number(evidence.shortestEvent.toPrecision(3))} s that the model does not schedule can be missed.</p>}
                                {evidence.message && <p className="v2-warning">{evidence.message}</p>}
                                <ul>{evidence.signals.map((item, line) => <li key={`${item.feature}:${line}`}>{item.measure}({item.signal}) → {item.feature} = {evidence.measured[item.feature] ?? 'no value'}</li>)}</ul>
                            </div>
                        ) : <p className="v2-muted">No current simulation result. Run the verification.</p>)}
                    </>
                )}
            </aside>
        );
    };

    return (
        <div className="v2-matrix">
            <div className="v2-toolbar">
                <button type="button" className="ui-control v2-button v2-primary" data-testid="v2-matrix-run" disabled={!!running || !matrix} onClick={run}>Run verification</button>
                {running && (
                    <>
                        <span role="status">Running {running.name} ({running.done}/{running.total})</span>
                        <button type="button" className="ui-control v2-button" data-testid="v2-matrix-cancel" onClick={store.cancelRun}>Cancel</button>
                    </>
                )}
                <input aria-label="Filter requirements" placeholder="Filter requirements" value={filter} onChange={event => setFilter(event.target.value)} />
                <select aria-label="Verdict filter" value={only} onChange={event => setOnly(event.target.value)}>
                    <option value="all">All verdicts</option><option value="true">True</option><option value="false">False</option><option value="undetermined">Undetermined</option><option value="stale">Stale</option>
                </select>
                <button type="button" className="ui-control v2-button" data-testid="v2-matrix-attach" disabled={!matrix?.rows.length} onClick={() => setWizard(true)}>Attach to simulation…</button>
                <button type="button" className="ui-control v2-button" data-testid="v2-matrix-csv" disabled={!matrix || pending || !!failed} onClick={exportCsv}>Export CSV</button>
                <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2" data-testid="v2-design-link" onClick={() => setLinking(true)}>Link to a design…</button>
                {record && <span className="v2-muted">Last run {ranAt}</span>}
                {stale && <span className="v2-warning" data-testid="v2-matrix-stale">The model or a simulation model changed after that run: its results are stale.</span>}
            </div>
            <DesignStrip store={store} />
            <div className="v2-matrix-body">
                <div className="v2-scroll">
                    {!matrix ? <p className={failed ? 'v2-empty v2-warning' : 'v2-empty'}>{failed || 'Building the matrix…'}</p> : !matrix.rows.length ? <p className="v2-empty">The model has no requirements yet.</p> : (
                        <table className="v2-table">
                            <thead><tr><th>Id</th><th>Requirement</th><th>Statement</th><th>Design element</th><th>Verified by</th>
                                {matrix.cases.map(item => <th key={item.id}>{item.name}{item.tool && <small className="v2-muted"> {item.tool.toolName}</small>}</th>)}
                                <th>Verdict</th></tr></thead>
                            <tbody>{rows.map(row => (
                                <tr key={row.requirementId}>
                                    <td>{row.reqId}</td><td>{row.name}</td><td className="v2-statement">{row.statement}</td>
                                    <td><button type="button" className="v2-cell" aria-label={`Satisfied by of ${row.reqId ?? row.name}`} onClick={() => { setElement(''); setPicked({ row, satisfy: true }); }}>
                                        {names([...new Set([...row.satisfiedBy, ...row.allocatedTo])])
                                            || <span className="v2-muted" title="No design element claims to meet it. Add a satisfy relationship: choose this cell.">not claimed</span>}</button></td>
                                    <td>{names(row.verifiedBy)}</td>
                                    {matrix.cases.map(item => {
                                        const cell = row.cells.find(c => c.caseId === item.id);
                                        const old = previous(row, item.id);
                                        return (
                                            <td key={item.id}>
                                                <button type="button" className="v2-cell" aria-label={`${row.reqId ?? row.name} by ${item.name}`} onClick={() => setPicked({ row, caseId: item.id })}>
                                                    {cell ? badge(shown(row, cell), undefined, why(row, cell)) : <span className="v2-muted">+</span>}
                                                    {item.tool && old && <small className="v2-muted"> was {verdictText(old.verdict)}, {ranAt}</small>}
                                                </button>
                                            </td>
                                        );
                                    })}
                                    <td>{row.design ? (
                                        <button type="button" className="v2-cell" aria-label={`Details of ${row.reqId ?? row.name}`} onClick={() => setPicked({ row })}>
                                            {badge(shown(row), `v2-verdict-${row.reqId ?? row.name}`, why(row))}
                                        </button>
                                    ) : badge(shown(row), `v2-verdict-${row.reqId ?? row.name}`, why(row))}</td>
                                </tr>
                            ))}</tbody>
                        </table>
                    )}
                </div>
                {detail()}
            </div>
            {linking && <DesignDialog store={store} onClose={() => setLinking(false)} />}
            {wizard && matrix && <AttachWizard host={host} store={store} matrix={matrix} onClose={() => setWizard(false)} />}
        </div>
    );
}
