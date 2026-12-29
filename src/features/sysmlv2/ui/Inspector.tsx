/** The property form of the selected element, written back through kernel edits only, and what the kernel computes about it. */
import React, { useEffect, useState } from 'react';
import type { EvaluateResult, ExpressionResult, KernelElement } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';
import { useSysmlV2Model, type ModelStore } from './store';
import { appendedBody, childrenOf, displayName, isReadOnly } from './model';
import { elementKeyword } from './notation/notation';
import { FormView } from './form/FormView';
import { useForm } from './form/useForm';
import { applyEdit } from './form/fields';
import { TextBox } from './form/TextBox';
import { DesignSection } from '../design/DesignViews';
import { canLink } from '../design/model';
import { reportFor } from '../report/viewpoints';
import { Advice, Fixes } from './Problems';
import { openNativeStateMachine } from './stateMachine';
import { linkedChart } from './diagrams/ownedDiagrams';

/** The result of an analysis case or calculation: its expression, and the value the kernel computes for it. */
function CaseResult({ element, result, store }: { element: KernelElement; result: KernelElement | undefined; store: ModelStore }) {
    const [expression, setExpression] = useState('');
    const [value, setValue] = useState('Not evaluated yet.');
    const { files, link } = store.getState();
    // Values of linked designs are part of what a result is computed from.
    const design = link.files === files ? link.values : undefined;
    useEffect(() => {
        let stale = false;
        store.client.evaluate(files, element.id, undefined, design)
            .then((reply: EvaluateResult & Partial<ExpressionResult> & { resultMessage?: string }) => {
                if (stale) return;
                setValue(reply.value === undefined ? reply.message ?? 'It has no result yet.'
                    : reply.undetermined ? `undetermined: ${reply.resultMessage ?? ''}` : `${JSON.stringify(reply.value)}${reply.unit ? ` ${reply.unit}` : ''}`);
            })
            .catch(error => { if (!stale) setValue((error as Error).message); });
        return () => { stale = true; };
    }, [files, element.id, store, design]);
    return (
        <section data-help-topic="sysml-v2" aria-label="Result">
            <h4>Result</h4>
            <p className="v2-line">Value: <output data-testid="v2-case-result">{value}</output></p>
            {result ? (
                <label className="v2-field">
                    <span>Result expression</span>
                    <TextBox multiline value={result.value?.text ?? ''} onCommit={text => { void store.edit({ type: 'set', id: result.id, field: 'value', value: text }); }} />
                </label>
            ) : (
                <div className="v2-inline">
                    <input aria-label="Result expression" placeholder="result expression" data-testid="v2-case-expression" value={expression} onChange={event => setExpression(event.target.value)} />
                    <button type="button" className="ui-control v2-button" data-testid="v2-case-set" disabled={!expression.trim()}
                        onClick={() => { void store.edit({ type: 'replaceBody', id: element.id, text: appendedBody(element, store.getState().files, `return result = ${expression.trim()};`) }); }}>Set result</button>
                </div>
            )}
        </section>
    );
}

export function Inspector({ store: injected, ...host }: SysmlV2HostProps & { store?: ModelStore }) {
    const { elements, byId, diagnostics, selectionId, store } = useSysmlV2Model(host, injected);
    const element = selectionId ? byId.get(selectionId) : undefined;
    const { form, error } = useForm(store, element?.id ?? null);

    if (!element) return <aside className="v2-inspector ui-card" data-testid="v2-inspector"><p className="v2-empty">Select an element to see its properties.</p></aside>;

    const children = childrenOf(element, byId);
    const mine = diagnostics.filter(diagnostic => diagnostic.elementId === element.id);
    const readOnly = isReadOnly(element);
    const report = host.openReport && !readOnly ? reportFor(element, elements, byId) : null;

    return (
        <aside data-help-topic="sysml-v2" className="v2-inspector ui-card" data-testid="v2-inspector">
            <header>
                <span className="v2-keyword">«{elementKeyword(element)}»</span>
                <strong>{displayName(element, byId)}</strong>
                <small className="v2-muted">{element.qualifiedName}</small>
                {form?.summary && <small className="v2-summary">{form.summary}</small>}
            </header>
            {readOnly && <p className="v2-muted" data-testid="v2-readonly">Part of a library: read only.</p>}
            {error && <p role="alert" className="v2-refusal">The properties could not be read: {error}</p>}
            {form ? <FormView key={form.id} form={readOnly ? { ...form, readOnly } : form} store={store}
                onSet={(field, value) => applyEdit(store, { type: 'set', id: form.id!, field, value })} />
                : !error && <p className="v2-muted" role="status">Reading the properties…</p>}
            <fieldset className="v2-fieldset" disabled={readOnly}>
            {/^(AnalysisCase|Calculation)/.test(element['@type']) && (
                <CaseResult key={element.id} element={element} result={children.find(child => child.role === 'return')} store={store} />
            )}

            {canLink(element) && <DesignSection key={element.id} store={store} element={element} />}
            </fieldset>

            {linkedChart(element, byId) && (
                <button type="button" className="ui-control v2-button v2-primary" onClick={() => openNativeStateMachine(linkedChart(element, byId)!, store, host)}>Open in state machine</button>
            )}
            {report && (
                <div>
                    <button type="button" data-help-topic="sysml-v2" className="ui-control v2-button" disabled={!report.viewIds.length}
                        title={report.viewIds.length ? undefined : report.none} onClick={() => host.openReport!(report.viewIds)}>{report.title}</button>
                    {!report.viewIds.length && <p className="v2-muted">{report.none}</p>}
                </div>
            )}
            <div className="v2-inline">
                <button type="button" className="ui-control v2-button" onClick={() => store.goToText(element)}>Go to text</button>
                <button type="button" className="ui-control v2-button" onClick={() => store.showImpact(element.id)}>Impact</button>
            </div>

            <section aria-label="Diagnostics">
                <h4>Diagnostics</h4>
                {mine.length === 0 ? <p className="v2-muted">None for this element.</p> : (
                    <ul className="v2-diagnostics">{mine.map((diagnostic, index) => (
                        <li key={index} className={`v2-${diagnostic.severity}`}><strong>{diagnostic.title ?? diagnostic.code}</strong> {diagnostic.message}<Advice reason={diagnostic.reason} fix={diagnostic.fix} /><Fixes repairs={diagnostic.repairs} store={store} /></li>
                    ))}</ul>
                )}
            </section>
        </aside>
    );
}
