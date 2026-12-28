/** Connects a requirement attribute to a signal of a simulation model through OMG tool metadata. */
import React, { useMemo, useState } from 'react';
import type { KernelElement, MatrixResult } from '../../client/types';
import { MEASURES, TOOLS, toolUri, DEFAULT_STOP_TIME } from '../../verification/runVerification';
import { modelChoices, type ToolId } from '../../verification/signals';
import { appendedBody, childrenOf, defaultOwner, displayName, isReadOnly, referenceName, userFiles } from '../model';
import { nativeId } from '../stateMachine';
import { useSysmlV2Model } from '../store';
import type { PanelProps } from './types';

const NEW = '__new__';

/** Attributes of a requirement or of its definition: the features a measured value can be given to. */
function attributesOf(requirement: KernelElement | undefined, byId: Map<string, KernelElement>): KernelElement[] {
    if (!requirement) return [];
    const definition = requirement.types.map(ref => byId.get(ref.targetId ?? '')).find(Boolean);
    const all = [...childrenOf(requirement, byId), ...(definition ? childrenOf(definition, byId) : [])];
    const seen = new Set<string>();
    return all.filter(item => /^(Attribute|Reference)Usage$/.test(item['@type']) && !item.role && item.name && !seen.has(item.name) && !!seen.add(item.name));
}

const SI_UNITS: Record<string, string> = {
    Mass: 'kg', Length: 'm', Duration: 's', Time: 's', Speed: 'm/s', Acceleration: 'm/s²', Force: 'N', Torque: 'N·m', Energy: 'J', Power: 'W',
    Pressure: 'Pa', Frequency: 'Hz', ElectricCurrent: 'A', ElectricPotential: 'V', Voltage: 'V', ElectricPotentialDifference: 'V',
    ThermodynamicTemperature: 'K', Area: 'm²', Volume: 'm³', AngularMeasure: 'rad', AngularVelocity: 'rad/s', Resistance: 'Ω',
};

/** How the measured attribute is declared so that it can be compared with the requirement's: same type, or same quantity. */
function declarationOf(attribute: KernelElement | undefined, byId: Map<string, KernelElement>): { typedBy?: string; specializes?: string; unit: string } {
    let current = attribute;
    // A redefinition takes its type from what it redefines.
    for (let i = 0; i < 10 && current && !current.types.length && !current.specializes.length; i++) current = byId.get(current.redefines[0]?.targetId ?? '');
    const ref = current?.types[0] ?? current?.specializes[0];
    const simple = ref?.name.split('::').pop() ?? 'Real';
    const stem = simple.replace(/Value$/, '');
    const quantity = stem.charAt(0).toUpperCase() + stem.slice(1);
    const scalar = /^(Real|Integer|Boolean|Natural|Rational|Complex|String)$/.test(simple);
    const unit = scalar ? '' : SI_UNITS[quantity] ?? `the coherent SI unit of ${simple}`;
    const target = byId.get(ref?.targetId ?? '');
    const name = target && !target.isLibrary ? referenceName(target, byId)
        : ref?.name.includes('::') ? ref.name : scalar ? `ScalarValues::${simple}` : `ISQ::${simple}`;
    if (!current?.types.length && current?.specializes.length) return { specializes: name, unit };
    return { typedBy: ref ? name : 'ScalarValues::Real', unit };
}

export function AttachWizard({ host, store, matrix, onClose }: PanelProps & { matrix: MatrixResult; onClose: () => void }) {
    // Subscribed: the model may still be being analyzed when the wizard opens.
    const { byId, elements, kinds } = useSysmlV2Model(host, store);
    const [requirementId, setRequirement] = useState(matrix.rows[0]?.requirementId ?? '');
    const [feature, setFeature] = useState('');
    const [tool, setTool] = useState<ToolId>('xb');
    const [modelId, setModel] = useState('');
    const [signal, setSignal] = useState('');
    const [measure, setMeasure] = useState<string>('max');
    const [stopTime, setStopTime] = useState(String(DEFAULT_STOP_TIME));
    const [caseId, setCase] = useState(NEW);
    const [caseName, setCaseName] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    const chartNames = useMemo(() => new Map(elements.filter(e => e['@type'] === 'StateDefinition' && nativeId(e)).map(e => [nativeId(e)!, e.qualifiedName ?? e.name ?? ''])), [elements]);
    const models = useMemo(() => modelChoices(tool, host.runtime, host.project.stateMachines, chartNames), [tool, host.runtime, host.project.stateMachines, chartNames]);
    const model = models.find(item => item.id === modelId) ?? models[0];
    const requirement = byId.get(requirementId);
    const attributes = attributesOf(requirement, byId);
    const attribute = attributes.find(item => item.name === feature) ?? attributes[0];
    const declaration = declarationOf(attribute, byId);
    const chosenSignal = model?.signals.find(item => item.name === signal) ?? model?.signals[0];

    const attach = async () => {
        const stop = Number(stopTime);
        if (!requirement || !attribute) return setError('The requirement needs an attribute used by its constraint.');
        if (!model || !chosenSignal) return setError('Choose a model and a signal.');
        if (!(stop > 0)) return setError('The stop time must be greater than zero.');
        const uri = toolUri(tool, model.id);
        const existing = matrix.cases.find(item => item.id === caseId);
        if (existing?.tool && (existing.tool.uri !== uri || existing.tool.toolName !== TOOLS[tool])) {
            return setError(`“${existing.name}” already runs ${existing.tool.toolName} on ${existing.tool.uri}. Choose another case.`);
        }
        if (existing && matrix.rows.find(row => row.requirementId === requirementId)?.verifiedBy.includes(existing.id)) {
            return setError(`“${existing.name}” already verifies this requirement. Choose another case.`);
        }
        setError('');
        setBusy(true);
        const fail = () => { setBusy(false); setError(store.getState().notice?.text ?? 'The kernel refused this change.'); };
        const current = (id: string) => store.getState().byId.get(id)!;

        let target = caseId;
        if (caseId === NEW) {
            const kind = kinds.find(item => item.metaclass === 'VerificationCaseDefinition');
            if (!kind) return fail();
            const name = caseName.trim() || `Verify ${requirement.name ?? requirement.shortName ?? 'requirement'}`;
            const owner = defaultOwner(kind, null, elements, kinds);
            const made = await store.edit({ type: 'create', ownerId: owner?.id ?? null, ...(owner ? {} : { file: isReadOnly(requirement) ? userFiles(store.getState().files)[0].path : requirement.file }), kind: kind.kind, name });
            if (!made?.createdId) return fail();
            target = made.createdId;
        }
        if (!await store.edit({ type: 'setMetadata', id: target, metadataType: 'AnalysisTooling::ToolExecution', values: { toolName: TOOLS[tool], uri } })) return fail();
        const taken = new Set(childrenOf(current(target), store.getState().byId).map(item => item.name));
        let measured = `measured_${attribute.name}`.replace(/\W/g, '_');
        for (let i = 2; taken.has(measured); i++) measured = `measured_${attribute.name}_${i}`.replace(/\W/g, '_');
        const attributeKind = kinds.find(item => item.metaclass === 'AttributeUsage');
        const made = attributeKind && await store.edit({ type: 'create', ownerId: target, kind: attributeKind.kind, name: measured, typedBy: declaration.typedBy, specializes: declaration.specializes });
        if (!made?.createdId) return fail();
        if (!await store.edit({ type: 'setMetadata', id: made.createdId, metadataType: 'AnalysisTooling::ToolVariable', values: { name: chosenSignal.name } })) return fail();
        if (!await store.edit({ type: 'setMetadata', id: made.createdId, metadataType: 'ADIA::Measure', values: { kind: { expr: `ADIA::MeasureKind::${measure}` }, stopTime: stop } })) return fail();

        const testCase = current(target);
        const state = store.getState();
        const objective = childrenOf(testCase, state.byId).find(item => item.role === 'objective');
        const verify = `verify ${referenceName(requirement, state.byId)} { :>> ${attribute.name} = ${measured}; }`;
        const done = await store.edit(objective
            ? { type: 'replaceBody', id: objective.id, text: appendedBody(objective, state.files, verify) }
            : { type: 'replaceBody', id: testCase.id, text: appendedBody(testCase, state.files, `objective { ${verify} }`) });
        if (!done) return fail();
        onClose();
    };

    const select = (label: string, value: string, set: (value: string) => void, options: [string, string][], testId: string) => (
        <label data-help-topic="sysml-v2-verify" className="v2-field"><span>{label}</span>
            <select data-testid={testId} value={value} onChange={event => set(event.target.value)}>
                {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
            </select>
        </label>
    );

    return (
        <div data-help-topic="sysml-v2-verify" className="v2-modal" role="dialog" aria-label="Attach to simulation">
            <div className="v2-modal-card ui-card">
                <strong>Attach a requirement to a simulation signal</strong>
                {select('Requirement', requirementId, setRequirement, matrix.rows.map(row => [row.requirementId, `${row.reqId ?? ''} ${row.name ?? ''}`]), 'v2-wizard-requirement')}
                {select('Requirement attribute', attribute?.name ?? '', setFeature, attributes.map(item => [item.name!, displayName(item, byId)]), 'v2-wizard-attribute')}
                {select('Tool', tool, value => { setTool(value as ToolId); setModel(''); setSignal(''); }, Object.entries(TOOLS), 'v2-wizard-tool')}
                {select('Model', model?.id ?? '', value => { setModel(value); setSignal(''); }, models.map(item => [item.id, item.name]), 'v2-wizard-model')}
                {select('Signal', chosenSignal?.name ?? '', setSignal, (model?.signals ?? []).map(item => [item.name, item.label]), 'v2-wizard-signal')}
                {!models.length && <small className="v2-warning">No {TOOLS[tool]} model with blocks exists in this project yet.</small>}
                <small className="v2-muted" data-testid="v2-wizard-unit">{declaration.unit
                    ? `The signal has no unit of its own: its value is read in ${declaration.unit}.`
                    : 'The signal value is read as a plain number without a unit.'}</small>
                {select('Measure', measure, setMeasure, MEASURES.map(item => [item, item]), 'v2-wizard-measure')}
                <label className="v2-field"><span>Stop time (s)</span><input data-testid="v2-wizard-stop" type="number" min="0" step="any" value={stopTime} onChange={event => setStopTime(event.target.value)} /></label>
                {select('Case', caseId, setCase, [[NEW, 'New verification case'], ...matrix.cases.map(item => [item.id, item.name] as [string, string])], 'v2-wizard-case')}
                {caseId === NEW && <label className="v2-field"><span>Case name</span><input data-testid="v2-wizard-name" value={caseName} onChange={event => setCaseName(event.target.value)} /></label>}
                {error && <div className="v2-error" role="alert">{error}</div>}
                <div className="v2-actions">
                    <button type="button" className="ui-control v2-button" onClick={onClose}>Cancel</button>
                    <button type="button" className="ui-control v2-button v2-primary" data-testid="v2-wizard-confirm" disabled={busy || !requirement} onClick={() => { void attach(); }}>Attach</button>
                </div>
            </div>
        </div>
    );
}
