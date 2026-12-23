/** Every message of the model with its reason and repair, after Cameo's Validation Results. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Diagnostic } from '../../client/types';
import { Advice, Fixes, SeverityIcon } from '../Problems';
import { bySeverityThenPlace, elementName, problemKey, problemsCsv } from '../problemList';
import { exposedElements } from '../diagrams/projection';
import { ancestors } from '../model';
import { useSysmlV2Model } from '../store';
import type { PanelProps } from './types';

const ROW = 26;
const VIRTUAL_FROM = 200;
const CATEGORIES = ['language', 'correctness', 'completeness', 'method'] as const;

export function ProblemsPanel({ host, store }: PanelProps) {
    const { diagnostics, byId, analyzed, viewId, problem } = useSysmlV2Model(host, store);
    const [severity, setSeverity] = useState('all');
    const [category, setCategory] = useState('all');
    const [search, setSearch] = useState('');
    const [selected, setSelected] = useState<number | null>(null);
    const [scroll, setScroll] = useState(0);
    const list = useRef<HTMLDivElement>(null);

    const sorted = useMemo(() => [...diagnostics].sort(bySeverityThenPlace).map(item => ({
        item, key: problemKey(item), name: elementName(item, byId), place: `${item.file}:${item.line}`,
    })), [diagnostics, byId]);
    const rows = useMemo(() => {
        const text = search.trim().toLowerCase();
        return sorted.filter(row => (severity === 'all' || row.item.severity === severity)
            && (category === 'all' || row.item.category === category)
            // Only what the row shows is searched.
            && (!text || `${row.item.title ?? ''} ${row.item.message} ${row.name} ${row.place}`.toLowerCase().includes(text)));
    }, [sorted, severity, category, search]);
    const current = selected === null ? undefined : rows[selected];

    // A repaired message leaves the list: the next one takes its place, or the last one if it was the last.
    useEffect(() => {
        if (selected !== null && rows.length && selected >= rows.length) setSelected(rows.length - 1);
    }, [rows.length, selected]);

    // The alert asked for one message: no filter may hide it.
    useEffect(() => {
        if (!problem) return;
        setSeverity('all');
        setCategory('all');
        setSearch('');
        const at = sorted.findIndex(row => row.key === problem.key);
        if (at >= 0) select(at);
    }, [problem]); // eslint-disable-line react-hooks/exhaustive-deps

    const select = (index: number) => {
        setSelected(index);
        const node = list.current;
        if (node && (index * ROW < node.scrollTop || (index + 1) * ROW > node.scrollTop + node.clientHeight)) node.scrollTop = index * ROW - node.clientHeight / 2;
    };
    const filter = (apply: (value: string) => void) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        apply(event.target.value);
        setSelected(null);
        setScroll(0);
        if (list.current) list.current.scrollTop = 0;
    };
    const onKeyDown = (event: React.KeyboardEvent) => {
        const last = rows.length - 1;
        const next = event.key === 'ArrowDown' ? (selected ?? -1) + 1 : event.key === 'ArrowUp' ? (selected ?? 1) - 1
            : event.key === 'Home' ? 0 : event.key === 'End' ? last : null;
        if (next === null || last < 0) return;
        event.preventDefault();
        select(Math.max(0, Math.min(last, next)));
    };

    const showInDiagram = (item: Diagnostic) => {
        const element = byId.get(item.elementId ?? '');
        if (!element) return;
        // A view that does not show the element gives way to the overview.
        const view = viewId ? byId.get(viewId) : undefined;
        const shown = view && new Set(exposedElements(view, byId).map(entry => entry.id));
        if (shown && ![element, ...ancestors(element, byId)].some(entry => shown.has(entry.id))) store.openView(null);
        store.showInDiagram(element.id);
    };
    const exportCsv = () => {
        const url = URL.createObjectURL(new Blob([problemsCsv(rows.map(row => row.item), byId)], { type: 'text/csv' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'sysml-problems.csv';
        link.click();
        URL.revokeObjectURL(url);
    };

    const height = list.current?.clientHeight || 600;
    const virtual = rows.length > VIRTUAL_FROM;
    const first = virtual ? Math.max(0, Math.floor(scroll / ROW) - 10) : 0;
    const end = virtual ? Math.min(rows.length, first + Math.ceil(height / ROW) + 20) : rows.length;

    return (
        <div className="v2-problems-panel" data-testid="v2-problems-panel">
            <div className="v2-toolbar">
                <select aria-label="Severity" data-help-topic="sysml-v2" data-testid="v2-problem-severity" value={severity} onChange={filter(setSeverity)}>
                    <option value="all">All severities</option><option value="error">Errors</option><option value="warning">Warnings</option><option value="info">Information</option>
                </select>
                <select aria-label="Category" data-help-topic="sysml-v2" data-testid="v2-problem-category" value={category} onChange={filter(setCategory)}>
                    <option value="all">All categories</option>
                    {CATEGORIES.map(name => <option key={name} value={name}>{name.charAt(0).toUpperCase() + name.slice(1)}</option>)}
                </select>
                <input aria-label="Search problems" data-help-topic="sysml-v2" data-testid="v2-problem-search" placeholder="Search" value={search} onChange={filter(setSearch)} />
                <label className="v2-check">
                    <input type="checkbox" data-help-topic="sysml-v2" data-testid="v2-check-method" checked={!!host.project.methodChecks}
                        onChange={event => {
                            const on = event.target.checked;
                            host.onProjectChange(({ methodChecks: _old, ...project }) => (on ? { ...project, methodChecks: true } : project));
                        }} /> MagicGrid checks
                </label>
                <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2" data-testid="v2-problem-csv" disabled={!rows.length} onClick={exportCsv}>Export CSV</button>
                <span className="v2-muted">{analyzed ? `${rows.length} of ${diagnostics.length}` : 'analyzing…'}</span>
            </div>
            <div className="v2-problem-head v2-problem-grid" aria-hidden="true"><span>Severity</span><span>Problem</span><span>Element</span><span>Place</span></div>
            <div ref={list} className="v2-problem-list" data-help-topic="sysml-v2" role="listbox" aria-label="Problems" tabIndex={0} onKeyDown={onKeyDown}
                onScroll={event => setScroll(event.currentTarget.scrollTop)}>
                {analyzed && !rows.length && <p className="v2-empty">{diagnostics.length ? 'No message matches the filters.' : 'No problems found.'}</p>}
                <div style={virtual ? { height: rows.length * ROW, paddingTop: first * ROW, boxSizing: 'border-box' } : undefined}>
                    {rows.slice(first, end).map((row, offset) => {
                        const index = first + offset;
                        return (
                            <div key={`${row.key}:${index}`} role="option" data-help-topic="sysml-v2" data-testid="v2-problem-row" aria-selected={index === selected}
                                className="v2-problem-row v2-problem-grid" onClick={() => select(index)}>
                                <span><SeverityIcon severity={row.item.severity} /> {row.item.severity === 'info' ? 'information' : row.item.severity}</span>
                                <span title={row.item.message}>{row.item.title && <strong>{row.item.title} </strong>}{row.item.message}</span>
                                <span title={row.name}>{row.name}</span>
                                <span title={row.place}>{row.place}</span>
                            </div>
                        );
                    })}
                </div>
            </div>
            {current && (
                <section className="v2-problem-detail ui-card" data-testid="v2-problem-detail" aria-label="Problem detail">
                    <strong><SeverityIcon severity={current.item.severity} /> {current.item.title ?? current.item.code}</strong>
                    <p className="v2-advice">{current.item.message}</p>
                    <Advice reason={current.item.reason} fix={current.item.fix} />
                    {/* The keys go on working in the list when the button leaves with its message. */}
                    <Fixes repairs={current.item.repairs} store={store} onApply={() => list.current?.focus()} />
                    <div className="v2-inline">
                        <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2" disabled={!byId.has(current.item.elementId ?? '')}
                            onClick={() => showInDiagram(current.item)}>Show in diagram</button>
                        <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2"
                            onClick={() => store.goToText({ file: current.item.file, range: current.item.range })}>Go to text</button>
                    </div>
                </section>
            )}
        </div>
    );
}
