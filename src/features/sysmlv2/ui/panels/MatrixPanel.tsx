/** Requirements against verification cases. Verdicts come from the kernel only. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuid } from 'uuid';
import type { MatrixCell, MatrixResult, MatrixRow, Verdict } from '../../client/types';
import { runVerificationCases } from '../../verification/runVerification';
import { latestRecord, verificationSignature, withRecord } from '../../verification/evidence';
import { appendedBody, childrenOf, displayName, isDefinition, isPackage, referenceName } from '../model';
import { useSysmlV2Model } from '../store';
import { AttachWizard } from './AttachWizard';
import type { PanelProps } from './types';

export const verdictText = (verdict: Verdict) => String(verdict).toUpperCase();
const verdictClass = (verdict: Verdict) => `v2-verdict v2-verdict-${String(verdict)}`;

const csvCell = (value: string) => `"${(/^[=+\-@]/.test(value) ? `'${value}` : value).replace(/"/g, '""')}"`;

export function matrixCsv(matrix: MatrixResult, names: (ids: string[]) => string, staleNote: boolean): string {
    const header = ['Id', 'Name', 'Statement', 'Satisfied by', 'Verified by', 'Allocated to', ...matrix.cases.map(item => item.name), 'Verdict'];
    const lines = matrix.rows.map(row => [
        row.reqId ?? '', row.name ?? '', row.statement ?? '', names(row.satisfiedBy), names(row.verifiedBy), names(row.allocatedTo),
        ...matrix.cases.map(item => { const cell = row.cells.find(c => c.caseId === item.id); return cell ? verdictText(cell.verdict) : ''; }),
        verdictText(row.verdict),
    ]);
    const table = [header, ...lines].map(line => line.map(csvCell).join(',')).join('\r\n');
    return staleNote ? `${table}\r\n${csvCell('Simulation results are older than the model and are not included.')}` : table;
}

type Picked = { row: MatrixRow; caseId?: string; satisfy?: boolean };

export function MatrixPanel({ host, store }: PanelProps) {
    const { files, byId, elements, kinds, edit } = useSysmlV2Model(host, store);
    const [baseline, setBaseline] = useState<MatrixResult | null>(null);
    const [running, setRunning] = useState<{ done: number; total: number; name: string } | null>(null);
    const [filter, setFilter] = useState('');
    const [only, setOnly] = useState('all');
    const [picked, setPicked] = useState<Picked | null>(null);
    const [wizard, setWizard] = useState(false);
    const [element, setElement] = useState('');
    const abort = useRef<AbortController | null>(null);

    useEffect(() => {
        let stale = false;
        store.client.matrix(files).then(result => { if (!stale) setBaseline(result); }).catch(error => { if (!stale) store.report(error); });
        return () => { stale = true; };
    }, [files, store]);
    useEffect(() => () => abort.current?.abort(), []);

    const record = latestRecord(host.project);
    const signature = verificationSignature(files, host.runtime, host.project.stateMachines);
    const stale = !!record && record.signature !== signature;
    const current = record && !stale && record.matrix ? record.matrix : null;
    const matrix = current ?? baseline;

    const run = async () => {
        const controller = new AbortController();
        abort.current = controller;
        setRunning({ done: 0, total: 0, name: '' });
        setPicked(null);
        try {
            const outcome = await runVerificationCases({
                files, client: store.client, runtime: host.runtime, stateMachines: host.project.stateMachines, signal: controller.signal,
                onProgress: (done, total, name) => setRunning({ done, total, name }),
            });
            const next = { id: uuid(), at: new Date().toISOString(), signature, runs: outcome.runs, matrix: outcome.matrix };
            host.onProjectChange(project => withRecord(project, next));
        } catch (error) {
            if ((error as Error).name !== 'AbortError') store.report(error);
        } finally {
            abort.current = null;
            setRunning(null);
        }
    };

    const names = (ids: string[]) => ids.map(id => { const item = byId.get(id); return item ? displayName(item, byId) : id; }).join(', ');
    const rows = useMemo(() => (matrix?.rows ?? []).filter(row =>
        `${row.reqId ?? ''} ${row.name ?? ''} ${row.statement ?? ''}`.toLowerCase().includes(filter.toLowerCase())
        && (only === 'all' || String(row.verdict) === only)), [matrix, filter, only]);
    const previous = (row: MatrixRow, caseId: string): MatrixCell | undefined =>
        stale ? record?.matrix?.rows.find(item => item.reqId === row.reqId && item.name === row.name)?.cells.find(cell => cell.caseId === caseId) : undefined;

    const exportCsv = () => {
        const url = URL.createObjectURL(new Blob([matrixCsv(matrix!, names, stale)], { type: 'text/csv' }));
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
        while (owner && !isPackage(owner)) owner = byId.get(owner.ownerId ?? '');
        const result = await edit({
            type: 'create', ownerId: owner?.id ?? null, ...(owner ? {} : { file: requirement.file }), kind: kind.kind,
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
        if (!picked) return null;
        const { row, caseId } = picked;
        const cell = row.cells.find(item => item.caseId === caseId);
        const testCase = matrix!.cases.find(item => item.id === caseId);
        const evidence = stale ? undefined : record?.runs.find(item => item.caseId === caseId);
        const candidates = elements.filter(item => !item.isLibrary && item.name && !isDefinition(item) && !isPackage(item) && !/Requirement|Concern|Attribute|Constraint/.test(item['@type']));
        return (
            <aside className="v2-matrix-detail ui-card" data-testid="v2-matrix-detail">
                <div className="v2-inline"><strong>{row.reqId} {row.name}</strong><button type="button" className="ui-control v2-button" onClick={() => setPicked(null)}>Close</button></div>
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
                ) : !cell ? (
                    <>
                        <p>“{testCase?.name}” does not verify this requirement.</p>
                        <button type="button" className="ui-control v2-button v2-primary" data-testid="v2-create-verify-link" onClick={() => { void createVerify(row, caseId!); }}>Create verify</button>
                    </>
                ) : (
                    <>
                        <p>{testCase?.name}: <span className={verdictClass(cell.verdict)}>{verdictText(cell.verdict)}</span></p>
                        {cell.message && <p className="v2-warning">{cell.message}</p>}
                        {cell.constraints.map(constraint => (
                            <div key={constraint.id} className="v2-constraint">
                                <code>{constraint.role} {'{'} {constraint.text} {'}'}</code> <span className={verdictClass(constraint.result)}>{verdictText(constraint.result)}</span>
                                <ul>{constraint.operands.map((operand, index) => <li key={index}>{operand.name} = {String(operand.value ?? 'undetermined')} {operand.unit ?? ''}</li>)}</ul>
                                {constraint.message && <p className="v2-warning">{constraint.message}</p>}
                            </div>
                        ))}
                        {testCase?.tool && (evidence ? (
                            <div>
                                <p>{evidence.tool} {evidence.uri}, stop {evidence.stopTime} s, step {evidence.step} s</p>
                                {evidence.message && <p className="v2-warning">{evidence.message}</p>}
                                <ul>{evidence.signals.map(item => <li key={item.feature}>{item.measure}({item.signal}) → {item.feature} = {evidence.measured[item.feature] ?? 'no value'}</li>)}</ul>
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
                <button type="button" className="ui-control v2-button v2-primary" data-testid="v2-matrix-run" disabled={!!running || !matrix} onClick={() => { void run(); }}>Run verification</button>
                {running && (
                    <>
                        <span role="status">Running {running.name} ({running.done}/{running.total})</span>
                        <button type="button" className="ui-control v2-button" data-testid="v2-matrix-cancel" onClick={() => abort.current?.abort()}>Cancel</button>
                    </>
                )}
                <input aria-label="Filter requirements" placeholder="Filter requirements" value={filter} onChange={event => setFilter(event.target.value)} />
                <select aria-label="Verdict filter" value={only} onChange={event => setOnly(event.target.value)}>
                    <option value="all">All verdicts</option><option value="true">True</option><option value="false">False</option><option value="undetermined">Undetermined</option>
                </select>
                <button type="button" className="ui-control v2-button" data-testid="v2-matrix-attach" disabled={!matrix?.rows.length} onClick={() => setWizard(true)}>Attach to simulation…</button>
                <button type="button" className="ui-control v2-button" data-testid="v2-matrix-csv" disabled={!matrix} onClick={exportCsv}>Export CSV</button>
                {record && <span className="v2-muted">Last run {new Date(record.at).toLocaleString()}</span>}
                {stale && <span className="v2-warning" data-testid="v2-matrix-stale">The model or a simulation model changed after that run: its results are stale.</span>}
            </div>
            <div className="v2-matrix-body">
                <div className="v2-scroll">
                    {!matrix ? <p className="v2-empty">Building the matrix…</p> : !matrix.rows.length ? <p className="v2-empty">The model has no requirements yet.</p> : (
                        <table className="v2-table">
                            <thead><tr><th>Id</th><th>Requirement</th><th>Statement</th><th>Design element</th><th>Verified by</th>
                                {matrix.cases.map(item => <th key={item.id}>{item.name}{item.tool && <small className="v2-muted"> {item.tool.toolName}</small>}</th>)}
                                <th>Verdict</th></tr></thead>
                            <tbody>{rows.map(row => (
                                <tr key={row.requirementId}>
                                    <td>{row.reqId}</td><td>{row.name}</td><td className="v2-statement">{row.statement}</td>
                                    <td><button type="button" className="v2-cell" aria-label={`Satisfied by of ${row.reqId ?? row.name}`} onClick={() => { setElement(''); setPicked({ row, satisfy: true }); }}>
                                        {names([...new Set([...row.satisfiedBy, ...row.allocatedTo])]) || '—'}</button></td>
                                    <td>{names(row.verifiedBy)}</td>
                                    {matrix.cases.map(item => {
                                        const cell = row.cells.find(c => c.caseId === item.id);
                                        const old = item.tool ? previous(row, item.id) : undefined;
                                        return (
                                            <td key={item.id}>
                                                <button type="button" className="v2-cell" aria-label={`${row.reqId ?? row.name} by ${item.name}`} onClick={() => setPicked({ row, caseId: item.id })}>
                                                    {cell ? <span className={verdictClass(cell.verdict)}>{verdictText(cell.verdict)}</span> : <span className="v2-muted">+</span>}
                                                    {old && <small className="v2-warning"> stale: was {verdictText(old.verdict)}</small>}
                                                </button>
                                            </td>
                                        );
                                    })}
                                    <td><span className={verdictClass(row.verdict)} data-testid={`v2-verdict-${row.reqId ?? row.name}`}>{verdictText(row.verdict)}</span></td>
                                </tr>
                            ))}</tbody>
                        </table>
                    )}
                </div>
                {detail()}
            </div>
            {wizard && matrix && <AttachWizard host={host} store={store} matrix={matrix} onClose={() => setWizard(false)} />}
        </div>
    );
}
