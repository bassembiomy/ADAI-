import React, { useState } from 'react';
import type { CreateOp, KernelElement, KindInfo } from '../client/types';
import type { ModelStore, Notice } from './store';
import { Refusal } from './Problems';
import { ancestors, appendedBody, canOwn, defaultOwner, endChoices, isDefinition, isPackage, nameList, quoteName, referenceName, isReadOnly } from './model';
import { notationFor } from './notation/notation';
import { TypePicker, writtenTypes } from './TypePicker';
import { targetFile } from './offers';

/** Kind of definition a usage of this kind is defined by, when the dialog may create it along. */
const DEFINITION_OF: Record<string, string> = {
    PartUsage: 'part-def', ItemUsage: 'item-def', OccurrenceUsage: 'occurrence-def', PortUsage: 'port-def', AttributeUsage: 'attribute-def',
    ActionUsage: 'action-def', StateUsage: 'state-def', RequirementUsage: 'requirement-def', ConstraintUsage: 'constraint-def', CalculationUsage: 'calc-def',
    ConnectionUsage: 'connection-def', InterfaceUsage: 'interface-def', AllocationUsage: 'allocation-def', FlowUsage: 'flow-def',
};

export function CreateDialog({ kind, ownerId, preset, store, onClose, onCreated }: {
    kind: KindInfo;
    /** Owner chosen by the caller; undefined lets the dialog pick one from the selection. */
    ownerId?: string | null;
    preset?: { name?: string; typedBy?: string };
    store: ModelStore;
    onClose: () => void;
    onCreated?: (id: string) => void;
}) {
    const state = store.getState();
    const { elements, byId, kinds, files } = state;
    // KerML is written in .kerml files only, so its owners and the top level come from one.
    const path = targetFile(kind, files);
    const fits = (element: KernelElement) => kind.language !== 'kerml' || element.file.endsWith('.kerml');
    const picked = state.selectionAuto || !state.selectionId ? undefined : byId.get(state.selectionId);
    /** A relationship made with a usage selected starts at that usage, so it belongs beside it and not inside. */
    const joined = kind.needsEnds && !/Import$|Expose$/.test(kind.metaclass) && picked && !isDefinition(picked) && !isPackage(picked) ? picked : undefined;
    const [owner, setOwner] = useState(() => (ownerId !== undefined ? ownerId : defaultOwner(kind, joined ? joined.ownerId : picked?.id ?? null, elements.filter(fits), kinds)?.id ?? null) ?? '');
    const [name, setName] = useState(preset?.name ?? '');
    const [type, setType] = useState(preset?.typedBy ?? '');
    const [multiplicity, setMultiplicity] = useState('');
    const [withDefinition, setWithDefinition] = useState(true);
    const [reqId, setReqId] = useState('');
    const [statement, setStatement] = useState('');
    const [constraint, setConstraint] = useState('');
    const [[source, target], setEnds] = useState<[string, string]>(() => {
        if (!joined) return ['', ''];
        const choices = endChoices(byId.get(owner), elements, byId);
        const end = [quoteName(joined.name ?? ''), referenceName(joined, byId)].find(item => choices.includes(item)) ?? '';
        const satisfier = kind.metaclass === 'SatisfyRequirementUsage' && !/^Requirement/.test(joined['@type']);
        return satisfier || !kind.template?.includes('{source}') ? ['', end] : [end, ''];
    });
    const [error, setError] = useState<string | Notice>('');
    const [busy, setBusy] = useState(false);

    /** Text template of the kind, sent by the kernel: it names the parts the statement needs. */
    const template = kind.template;
    const isRequirement = !kind.needsEnds && /^(Requirement|Concern)(Definition|Usage)$/.test(kind.metaclass);
    const isAnnotation = notationFor(kind.metaclass).shape === 'note';
    const isImport = /Import$|Expose$/.test(kind.metaclass);
    const named = template ? template.includes('{name}') : !isAnnotation && !isImport;
    const needsSource = template ? template.includes('{source}') : kind.needsEnds && !isImport;
    const needsTarget = template ? template.includes('{target}') : kind.needsEnds || isImport;
    const nameRequired = kind.isDefinition || /Package$/.test(kind.metaclass);
    const takesType = named && !isAnnotation && /Usage$/.test(kind.metaclass) && (!kind.needsEnds || !!DEFINITION_OF[kind.metaclass]);
    const takesMultiplicity = /^(Part|Item|Occurrence|Port|Attribute|Reference|Action|State)Usage$/.test(kind.metaclass) && !kind.needsEnds;
    const definitionKind = kinds.find(item => item.kind === DEFINITION_OF[kind.metaclass]);
    /** A plain name that no element of the model has. It may still be in the libraries: that is looked up before creating. */
    const unknownType = !!definitionKind && /^[A-Za-z_]\w*$/.test(type.trim()) && !elements.some(element => element.name === type.trim() || element.shortName === type.trim());
    const owners = elements.filter(element => !isReadOnly(element) && fits(element) && canOwn(kind, element, kinds));
    const ends = endChoices(byId.get(owner), elements, byId);

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        if (nameRequired && !name.trim()) return setError('A name is required.');
        if ((needsSource && !source) || (needsTarget && !target)) return setError('Choose the elements this relationship joins.');
        if (unknownType && withDefinition && !(await store.client.searchLibrary(type.trim(), undefined, 20)).elements.some(element => element.name === type.trim())) {
            // Beside the outermost definition or usage the new one goes into, so that its name is visible there.
            const from = byId.get(owner);
            const home = from && [from, ...ancestors(from, byId)].find(isPackage);
            setBusy(true);
            const made = await store.edit({ type: 'create', ownerId: home?.id ?? null, ...(home ? {} : { file: from?.file ?? path }), kind: definitionKind!.kind, name: type.trim() });
            setBusy(false);
            if (!made) return setError(store.getState().notice ?? 'The kernel refused this change.');
        }
        const op: CreateOp = { type: 'create', ownerId: owner || null, kind: kind.kind };
        if (!owner) op.file = path;
        if (named && name.trim()) op.name = name.trim();
        if (type.trim()) {
            const written = await writtenTypes(type, byId.get(owner) ?? null, store, setError);
            if (written === null) return;
            op.typedBy = nameList(written);
        }
        if (takesMultiplicity && multiplicity.trim()) op.multiplicity = multiplicity.trim().replace(/^\[(.*)\]$/, '$1').trim();
        if (isRequirement && reqId.trim()) op.shortName = reqId.trim();
        if (statement.trim()) op.doc = statement.trim();
        if (source) op.source = source;
        if (target) op.target = target;
        setBusy(true);
        const result = await store.edit(op);
        if (!result) {
            setBusy(false);
            return setError(store.getState().notice ?? 'The kernel refused this change.');
        }
        if (constraint.trim()) {
            const created = result.elements.find(element => element.id === result.createdId);
            if (created) await store.edit({ type: 'replaceBody', id: created.id, text: appendedBody(created, result.files, `require constraint { ${constraint.trim()} }`) });
        }
        if (result.createdId) {
            store.select(result.createdId, { auto: true });
            onCreated?.(result.createdId);
        }
        onClose();
    };

    return (
        <div data-help-topic="sysml-v2-diagrams" className="v2-modal" role="dialog" aria-modal="true" aria-label={`New ${kind.label}`}
            onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
            <form className="v2-modal-card ui-card" onSubmit={submit} onClick={event => event.stopPropagation()}>
                <strong>New {kind.label} «{kind.keyword}»</strong>
                {named && (
                    <label className="v2-field"><span>Name</span>
                        <input autoFocus data-testid="v2-create-name" value={name} onChange={event => setName(event.target.value)} />
                    </label>
                )}
                <label className="v2-field"><span>Owner</span>
                    <select value={owner} onChange={event => setOwner(event.target.value)}>
                        {(!kind.ownerKinds?.length || !owner) && <option value="">{path ?? 'root'} (top level)</option>}
                        {owners.map(element => <option key={element.id} value={element.id}>{isPackage(element) ? 'package ' : ''}{referenceName(element, byId)}</option>)}
                    </select>
                </label>
                {takesType && <TypePicker label="Defined by" value={type} store={store} onCommit={setType} onDraft={setType} testId="v2-create-type" scope={byId.get(owner) ?? null} metaclass={kind.metaclass} />}
                {takesType && unknownType && (
                    <label className="v2-check"><input type="checkbox" data-testid="v2-create-definition" checked={withDefinition} onChange={event => setWithDefinition(event.target.checked)} />
                        {' '}The model has no {type.trim()}: create «{definitionKind!.keyword}» {type.trim()} too</label>
                )}
                {takesMultiplicity && (
                    <label className="v2-field"><span>Multiplicity</span>
                        <input data-testid="v2-create-multiplicity" value={multiplicity} placeholder="1, 4, 0..1, 1..*" onChange={event => setMultiplicity(event.target.value)} />
                    </label>
                )}
                {isRequirement && (
                    <>
                        <label className="v2-field"><span>Id</span>
                            <input data-testid="v2-create-reqid" value={reqId} placeholder="R-1" onChange={event => setReqId(event.target.value)} />
                        </label>
                        <label className="v2-field"><span>Statement</span>
                            <textarea data-testid="v2-create-statement" value={statement} placeholder="The system shall …" onChange={event => setStatement(event.target.value)} />
                        </label>
                        {statement.trim() && !/\bshall\b/i.test(statement) && <small className="v2-warning">A requirement statement uses “shall”.</small>}
                        <label className="v2-field"><span>Require constraint</span>
                            <input data-testid="v2-create-constraint" value={constraint} placeholder="mass <= 2000.0" onChange={event => setConstraint(event.target.value)} />
                        </label>
                    </>
                )}
                {isAnnotation && (
                    <label className="v2-field"><span>Text</span><textarea autoFocus value={statement} onChange={event => setStatement(event.target.value)} /></label>
                )}
                {(['source', 'target'] as const).filter(side => (side === 'source' ? needsSource : needsTarget)).map(side => (
                    <label className="v2-field" key={side}><span>{kind.metaclass === 'SatisfyRequirementUsage' ? (side === 'source' ? 'Requirement' : 'Satisfied by') : side === 'source' ? 'Source' : 'Target'}</span>
                        <select data-testid={`v2-create-${side}`} value={side === 'source' ? source : target}
                            onChange={event => setEnds(side === 'source' ? [event.target.value, target] : [source, event.target.value])}>
                            <option value="">Choose…</option>
                            {ends.map(end => <option key={end} value={end}>{end}</option>)}
                        </select>
                    </label>
                ))}
                {error && <div className="v2-error" role="alert">{typeof error === 'string' ? error : <Refusal notice={error} />}</div>}
                <div className="v2-actions">
                    <button type="button" className="ui-control v2-button" onClick={onClose}>Cancel</button>
                    <button type="submit" className="ui-control v2-button v2-primary" data-testid="v2-create-confirm" disabled={busy}>Create</button>
                </div>
            </form>
        </div>
    );
}
