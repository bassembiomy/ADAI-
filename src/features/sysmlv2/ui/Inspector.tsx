/** Every editable field of the selected element, written back through kernel edits only. */
import React, { useCallback, useEffect, useState } from 'react';
import type { EvaluateResult, ExpressionResult, KernelElement, SetField } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';
import { useSysmlV2Model, type ModelStore } from './store';
import { appendedBody, childrenOf, displayName, isDefinition, isPackage, nameList, isReadOnly } from './model';
import { COMPOSABLE, elementKeyword, notationFor } from './notation/notation';
import { TypePicker } from './TypePicker';
import { DesignSection } from '../design/DesignViews';
import { canLink } from '../design/model';
import { reportFor } from '../report/viewpoints';
import { Advice, Fixes } from './Problems';
import { openNativeStateMachine } from './stateMachine';
import { linkedChart } from './diagrams/ownedDiagrams';
import { transitionClauses, transitionOp } from './diagrams/behaviourEdits';

function Field({ label, value, onCommit, multiline, testId }: {
    label: string; value: string; onCommit: (value: string) => void; multiline?: boolean; testId?: string;
}) {
    const [draft, setDraft] = useState(value);
    useEffect(() => { setDraft(value); }, [value]);
    const commit = () => { if (draft !== value) onCommit(draft); };
    const props = {
        'data-testid': testId, value: draft, onBlur: commit,
        onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value),
    };
    return (
        <label data-help-topic="sysml-v2" className="v2-field">
            <span>{label}</span>
            {multiline ? <textarea {...props} /> : <input {...props} onKeyDown={event => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') setDraft(value); }} />}
        </label>
    );
}

const names = (refs: KernelElement['types']) => refs.map(ref => `${ref.conjugated ? '~' : ''}${ref.name}`).join(', ');

const RISK = ['low', 'medium', 'high'];
const METHODS = ['inspect', 'analyze', 'demo', 'test'];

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
                <Field label="Result expression" multiline value={result.value?.text ?? ''}
                    onCommit={text => { void store.edit({ type: 'set', id: result.id, field: 'value', value: text }); }} />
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
    const { elements, byId, diagnostics, selectionId, store, edit } = useSysmlV2Model(host, injected);
    const [assume, setAssume] = useState('');
    const [require, setRequire] = useState('');
    const element = selectionId ? byId.get(selectionId) : undefined;
    const isUsageType = useCallback((item: KernelElement) => !isDefinition(item) && !isPackage(item), []);

    if (!element) return <aside className="v2-inspector ui-card" data-testid="v2-inspector"><p className="v2-empty">Select an element to see its properties.</p></aside>;

    const entry = notationFor(element['@type']);
    const set = (field: SetField, value: unknown) => { void edit({ type: 'set', id: element.id, field, value }); };
    const list = (field: SetField) => (text: string) => set(field, nameList(text));
    const note = entry.shape === 'note';
    const definition = isDefinition(element);
    const owner = byId.get(element.ownerId ?? '') ?? null;
    const requirement = /^(Requirement|Concern)(Definition|Usage)$/.test(element['@type']);
    const verification = /^VerificationCase/.test(element['@type']);
    const children = childrenOf(element, byId);
    const roleChildren = (role: string) => children.filter(child => child.role === role);
    const subject = roleChildren('subject')[0];
    const append = (statement: string) => edit({ type: 'replaceBody', id: element.id, text: appendedBody(element, store.getState().files, statement) });
    const mine = diagnostics.filter(diagnostic => diagnostic.elementId === element.id);
    const meta = (name: string) => element.metadata.find(item => item.type.split('::').pop() === name);
    const text = (value: unknown) => String(value ?? '').split('::').pop()!;
    const readOnly = isReadOnly(element);
    const report = host.openReport && !readOnly ? reportFor(element, elements, byId) : null;

    return (
        <aside data-help-topic="sysml-v2" className="v2-inspector ui-card" data-testid="v2-inspector">
            <header>
                <span className="v2-keyword">«{elementKeyword(element)}»</span>
                <strong>{displayName(element, byId)}</strong>
                <small className="v2-muted">{element.qualifiedName}</small>
            </header>
            {readOnly && <p className="v2-muted" data-testid="v2-readonly">Part of a library: read only.</p>}
            <fieldset className="v2-fieldset" disabled={readOnly}>

            {!note && <Field label="Name" testId="v2-field-name" value={element.declaredName ?? ''}
                onCommit={name => { if (name.trim()) void edit({ type: 'rename', id: element.id, name: name.trim() }); }} />}
            {!note && !requirement && <Field label="Short name" value={element.declaredShortName ?? ''} onCommit={value => set('shortName', value)} />}
            {!note && !requirement && <Field label="Documentation" testId="v2-field-doc" multiline value={element.doc ?? ''} onCommit={value => set('doc', value)} />}

            {!note && !isPackage(element) && (
                <>
                    {!definition && <TypePicker label="Defined by" value={names(element.types)} store={store} onCommit={list('typedBy')} testId="v2-field-type" from={element} scope={owner} metaclass={element['@type']} />}
                    <TypePicker label={definition ? 'Specializes' : 'Subsets'} value={names(element.specializes)} store={store} onCommit={list('specializes')} accepts={definition ? undefined : isUsageType} from={definition ? element : undefined} scope={owner} metaclass={element['@type']} />
                    {!definition && <TypePicker label="Redefines" value={names(element.redefines)} store={store} onCommit={list('redefines')} accepts={isUsageType} scope={owner} />}
                    {!definition && <Field label="Multiplicity" value={element.multiplicity ?? ''} onCommit={value => set('multiplicity', value)} />}
                    {!definition && <Field label="Value" value={element.value?.text ?? ''} onCommit={value => set('value', value)} />}
                    {/Constraint|Calculation|Expression|Invariant/.test(element['@type']) && <Field label="Expression" multiline value={element.expression ?? ''} onCommit={value => set('expression', value)} />}
                    {!definition && (
                        <label className="v2-field"><span>Direction</span>
                            <select value={element.direction ?? ''} onChange={event => set('direction', event.target.value)}>
                                <option value="">none</option><option>in</option><option>out</option><option>inout</option>
                            </select>
                        </label>
                    )}
                    <label className="v2-check"><input type="checkbox" checked={element.isAbstract} onChange={event => set('abstract', event.target.checked)} /> Abstract</label>
                    {COMPOSABLE.test(element['@type']) && !element.role && (
                        <label className="v2-check" title="A ref usage refers to something that is not part of its owner (hollow diamond). Without it the owner is composed of the usage (filled diamond).">
                            <input type="checkbox" data-testid="v2-field-ref" checked={element.isReference} onChange={event => set('reference', event.target.checked)} /> Reference (ref)
                        </label>
                    )}
                </>
            )}
            {!note && (
                <label className="v2-field"><span>Visibility</span>
                    <select value={element.visibility} onChange={event => set('visibility', event.target.value)}>
                        <option>public</option><option>private</option><option>protected</option>
                    </select>
                </label>
            )}

            {/^(AnalysisCase|Calculation)/.test(element['@type']) && (
                <CaseResult key={element.id} element={element} result={roleChildren('return')[0]} store={store} />
            )}

            {canLink(element) && <DesignSection key={element.id} store={store} element={element} />}

            {element['@type'] === 'TransitionUsage' && !linkedChart(element, byId) && (
                <section aria-label="Transition">
                    <h4>Transition</h4>
                    {([['accept', 'Accept'], ['guard', 'Guard'], ['effect', 'Effect']] as const).map(([clause, label]) => (
                        <Field key={clause} label={label} testId={`v2-field-${clause}`} value={transitionClauses(element, store.getState().files)[clause]}
                            onCommit={value => { void edit(transitionOp(element, store.getState().files, clause, value)); }} />
                    ))}
                </section>
            )}

            {requirement && (
                <section aria-label="Requirement">
                    <h4>Requirement</h4>
                    <Field label="Id" testId="v2-field-reqid" value={element.declaredShortName ?? ''} onCommit={value => set('shortName', value)} />
                    <Field label="Statement" testId="v2-field-statement" multiline value={element.doc ?? ''} onCommit={value => set('doc', value)} />
                    {!/\bshall\b/i.test(element.doc ?? '') && <small className="v2-warning">A requirement statement uses “shall”.</small>}
                    {subject ? <p className="v2-line">subject {displayName(subject, byId)} : {names(subject.types)}</p> : (
                        <TypePicker label="Subject type" value="" store={store} from={element} scope={element} metaclass="ItemUsage" testId="v2-subject-type" onCommit={type => { if (type) void append(`subject subj : ${type};`); }} />
                    )}
                    {(['assume', 'require'] as const).map(role => {
                        const draft = role === 'assume' ? assume : require;
                        const setDraft = role === 'assume' ? setAssume : setRequire;
                        return (
                            <div key={role}>
                                {roleChildren(role).map((child, index) => (
                                    <Field key={child.id} label={`${role} constraint ${index + 1}`} value={child.expression ?? ''}
                                        onCommit={value => { void edit({ type: 'set', id: child.id, field: 'expression', value }); }} />
                                ))}
                                <div className="v2-inline">
                                    <input aria-label={`New ${role} constraint`} placeholder={`${role} constraint`} value={draft} onChange={event => setDraft(event.target.value)} />
                                    <button type="button" className="ui-control v2-button" disabled={!draft.trim()}
                                        onClick={() => { void append(`${role} constraint { ${draft.trim()} }`).then(result => { if (result) setDraft(''); }); }}>Add</button>
                                </div>
                            </div>
                        );
                    })}
                    <label className="v2-field"><span>Total risk</span>
                        <select value={text(meta('Risk')?.values.totalRisk)} onChange={event => {
                            const value = event.target.value;
                            void edit(value
                                ? { type: 'setMetadata', id: element.id, metadataType: 'RiskMetadata::Risk', values: { totalRisk: { expr: `RiskMetadata::RiskLevelEnum::${value}` } } }
                                : { type: 'removeMetadata', id: element.id, metadataType: 'RiskMetadata::Risk' });
                        }}>
                            <option value="">not stated</option>{RISK.map(level => <option key={level}>{level}</option>)}
                        </select>
                    </label>
                </section>
            )}
            {(requirement || verification) && (
                <label className="v2-field"><span>Verification method</span>
                    <select value={text(meta('VerificationMethod')?.values.kind)} onChange={event => {
                        const value = event.target.value;
                        void edit(value
                            ? { type: 'setMetadata', id: element.id, metadataType: 'VerificationCases::VerificationMethod', values: { kind: { expr: `VerificationCases::VerificationMethodKind::${value}` } } }
                            : { type: 'removeMetadata', id: element.id, metadataType: 'VerificationCases::VerificationMethod' });
                    }}>
                        <option value="">not stated</option>{METHODS.map(method => <option key={method}>{method}</option>)}
                    </select>
                </label>
            )}

            {element.metadata.length > 0 && (
                <section aria-label="Metadata">
                    <h4>Metadata</h4>
                    {element.metadata.map((item, index) => (
                        <div key={`${item.type}:${index}`} className="v2-inline">
                            <span>@{item.type} {Object.entries(item.values).map(([key, value]) => `${key} = ${String(value)}`).join('; ')}</span>
                            <button type="button" className="ui-control v2-button" onClick={() => { void edit({ type: 'removeMetadata', id: element.id, metadataType: item.type }); }}>Remove</button>
                        </div>
                    ))}
                </section>
            )}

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
