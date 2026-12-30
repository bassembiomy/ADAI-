/** How linked designs show: the status strip of the matrix, the detail of a verdict, and the Inspector section. */
import React, { useState } from 'react';
import type { Design, KernelElement, MatrixRow } from '../client/types';
import type { ModelStore } from '../ui/store';
import { AllowDialog, DesignDialog } from './DesignDialog';
import { removeLink } from './edits';
import type { DesignState, DesignStatus, LinkState } from './link';
import { useModelState } from './useModelState';
import { fileName, filePath, quantityText, sourceOf } from './model';

const time = (at?: string) => (at ? new Date(at).toLocaleString() : '');

export function statusText(status: DesignStatus | undefined, tool: string): string {
    const state: DesignState = status?.state ?? 'checking';
    const words: Record<DesignState, string> = {
        checking: `${tool} is reading…`, current: `up to date since ${time(status?.at)}`, stale: `stale, read ${time(status?.at)}`,
        'not-allowed': 'not allowed here', 'unknown-tool': 'tool not known here', 'tool-missing': 'tool not found here',
        'file-missing': 'file missing', unsaved: `unsaved in ${tool}`, waiting: `waiting for ${tool}`, idle: 'No parameter linked yet', error: 'error',
    };
    return words[state];
}

const button = (label: string, testId: string, onClick: () => void) => (
    <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2-design" data-testid={testId} onClick={onClick}>{label}</button>
);

/** `only`: one design; `refresh`: with a button that lists it again. */
export function DesignStrip({ store, only, refresh }: { store: ModelStore; only?: string; refresh?: boolean }) {
    const { link } = useModelState(store);
    const [allowing, setAllowing] = useState<Design | null>(null);
    const [editing, setEditing] = useState<string | null>(null);
    if (!link.designs.length) return null;
    return (
        <div className="v2-design-status" data-testid="v2-design-status" aria-label="Linked designs" role="region">
            {link.designs.filter(design => !only || design.elementId === only).map(design => {
                const status = link.status[design.elementId];
                const fine = !status || ['current', 'checking', 'idle'].includes(status.state);
                const old = !fine && status.at ? ` The values read ${time(status.at)} are not used.` : '';
                return (
                    <div key={design.elementId} className="v2-design-line">
                        <strong>{design.name}</strong>
                        <span className="v2-muted" title={filePath(design.uri)}>{design.toolName} · {fileName(design.uri)}</span>
                        <span className={`v2-design-state${fine ? '' : ' v2-warning'}`} role="status">{statusText(status, design.toolName)}</span>
                        {status?.state === 'not-allowed' && button('Allow…', 'v2-design-allow', () => setAllowing(design))}
                        {status?.state === 'file-missing' && button('Choose file…', 'v2-design-choose', () => setEditing(design.elementId))}
                        {button('Check again', 'v2-design-check', () => { void store.checkDesigns(design.elementId); })}
                        {button('Edit…', 'v2-design-edit', () => setEditing(design.elementId))}
                        {refresh && button('Refresh', 'v2-param-refresh', () => { void store.refreshDesign(design.elementId); })}
                        {!fine && <span className="v2-design-why">{status.message}{old}</span>}
                    </div>
                );
            })}
            {link.feedbackError && <div className="v2-design-line v2-warning">{link.feedbackError}</div>}
            {allowing && <AllowDialog store={store} tool={allowing.toolName} uri={allowing.uri} onClose={() => setAllowing(null)} />}
            {editing && <DesignDialog store={store} elementId={editing} onClose={() => setEditing(null)} />}
        </div>
    );
}

/** What a verdict was judged on: the constraint and its operands, and for each design where they came from. */
export function DesignDetail({ row, link }: { row: MatrixRow; link: LinkState }) {
    const judged = row.design;
    if (!judged) return null;
    return (
        <div data-testid="v2-design-detail">
            <p>On the linked design: <span className={`v2-verdict v2-verdict-${String(judged.verdict)}`}>{String(judged.verdict).toUpperCase()}</span></p>
            {judged.message && <p className="v2-warning" data-testid="v2-design-reason">{judged.message.charAt(0).toUpperCase() + judged.message.slice(1)}</p>}
            {judged.constraints.map((constraint, line) => (
                <div key={`${constraint.id}:${line}`} className="v2-constraint">
                    <code>{constraint.role} {'{'} {constraint.text} {'}'}</code> <span className={`v2-verdict v2-verdict-${String(constraint.result)}`}>{String(constraint.result).toUpperCase()}</span>
                    <ul>{constraint.operands.map((operand, index) => <li key={index}>{operand.name} = {operand.value == null ? 'undetermined' : quantityText(operand.value, operand.unit)}</li>)}</ul>
                    {constraint.message && !judged.message && <p className="v2-warning">{constraint.message}</p>}
                </div>
            ))}
            {link.designs.filter(design => judged.elementIds.includes(design.elementId)).map(design => {
                const status = link.status[design.elementId];
                const read = link.evidence[design.elementId];
                const current = status?.state === 'current';
                return (
                    <dl key={design.elementId} className="v2-design-source">
                        <dt>Part</dt><dd>{design.name}</dd>
                        <dt>Tool</dt><dd>{design.toolName}{read?.toolVersion ? `, version ${read.toolVersion}` : ''}</dd>
                        <dt>File</dt><dd className="v2-design-path">{filePath(design.uri)}</dd>
                        {design.configuration && <><dt>Configuration</dt><dd>{design.configuration}</dd></>}
                        <dt>Read</dt><dd>{read ? time(read.at) : 'never'}{current || !read ? '' : ' (not used)'}</dd>
                        {!current && <><dt>State</dt><dd className="v2-warning">{(!judged.message && status?.message) || statusText(status, design.toolName)}</dd></>}
                    </dl>
                );
            })}
        </div>
    );
}

/** The link of the selected part: where it points, what was last read, Edit and Remove. */
export function DesignSection({ store, element }: { store: ModelStore; element: KernelElement }) {
    const { link } = useModelState(store);
    const [editing, setEditing] = useState(false);
    const source = sourceOf(element);
    const status = link.status[element.id];
    const read = link.evidence[element.id];
    const design = link.designs.find(item => item.elementId === element.id);
    return (
        <section aria-label="Design">
            <h4>Design</h4>
            {!source ? <div className="v2-inline">{button('Link to a design…', 'v2-design-link-part', () => setEditing(true))}</div> : (
                <>
                    <p className="v2-line">{source.toolName} · <span title={filePath(source.uri)}>{fileName(source.uri)}</span></p>
                    <p className={status && status.state !== 'current' && status.state !== 'checking' ? 'v2-warning' : 'v2-muted'}>{statusText(status, source.toolName)}</p>
                    {!!read?.values.length && (
                        <ul className="v2-design-last">{read.values.map(value => (
                            <li key={value.name}>{design?.values.find(item => item.name === value.name)?.feature ?? value.name} = {quantityText(value.value, value.unit)}
                                {status?.state === 'current' ? '' : ` (read ${time(read.at)}, not used)`}</li>
                        ))}</ul>
                    )}
                    <div className="v2-inline">
                        {button('Edit…', 'v2-design-link-part', () => setEditing(true))}
                        {button('Remove link', 'v2-design-unlink', () => {
                            void removeLink(store, element.id);
                        })}
                    </div>
                </>
            )}
            {editing && <DesignDialog store={store} elementId={element.id} onClose={() => setEditing(false)} />}
        </section>
    );
}
