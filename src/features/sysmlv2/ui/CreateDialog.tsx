/** The dialog that makes an element: its fields are those of the kernel's draft form, and one `create` writes them all. */
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ChoiceItem, CreateOp, EditOp, ElementForm, FormField, KernelElement, KindInfo } from '../client/types';
import type { ModelStore, Notice } from './store';
import { Refusal, useNoticeSlot } from './Problems';
import { ancestors, canOwn, defaultOwner, endChoices, isDefinition, isPackage, quoteName, referenceName, isReadOnly } from './model';
import { notationFor } from './notation/notation';
import { TypePicker, writtenTypes } from './TypePicker';
import { FormView } from './form/FormView';
import { ExpressionInput } from './form/ExpressionInput';
import { readRefs } from './form/ReferenceField';
import { targetFile } from './offers';
import { candidatesFor, definitionNamed, HAS_SUBJECT, inheritedOf, nameFrom, REQUIREMENT_USAGE } from './loop/loopModel';
import { NewValues } from './loop/NewValues';

/** Kind of definition a usage of this kind is defined by, when the dialog may create it along. */
const DEFINITION_OF: Record<string, string> = {
    PartUsage: 'part-def', ItemUsage: 'item-def', OccurrenceUsage: 'occurrence-def', PortUsage: 'port-def', AttributeUsage: 'attribute-def',
    ActionUsage: 'action-def', StateUsage: 'state-def', RequirementUsage: 'requirement-def', ConstraintUsage: 'constraint-def', CalculationUsage: 'calc-def',
    ConnectionUsage: 'connection-def', InterfaceUsage: 'interface-def', AllocationUsage: 'allocation-def', FlowUsage: 'flow-def',
};
const REQUIREMENT = /^(Requirement|Concern)(Definition|Usage)$/;
/** Requirement fields that have a place of their own in this dialog. */
const REQUIREMENT_FIELDS: Record<string, { id: string; label: string; placeholder: string }> = {
    shortName: { id: 'reqid', label: 'Id', placeholder: 'R-1' },
    doc: { id: 'statement', label: 'Statement', placeholder: 'The system shall …' },
    expression: { id: 'constraint', label: 'Require constraint', placeholder: 'mass <= 2000.0' },
};
const empty = (value: unknown) => value === '' || value === null || value === undefined || value === false || (Array.isArray(value) && !value.length);

export interface CreatePreset { name?: string; typedBy?: string; fields?: Record<string, unknown> }

/** The draft form of what is to be made; asked again for another owner or other files. */
function useDraftForm(store: ModelStore, owner: string, kind: string) {
    const files = useSyncExternalStore(store.subscribe, () => store.getState().files);
    const [answer, setAnswer] = useState<{ form: ElementForm | null; error: string }>({ form: null, error: '' });
    useEffect(() => {
        let stale = false;
        store.client.draftForm(files, owner || null, kind).then(
            form => { if (!stale && Array.isArray(form?.sections)) setAnswer({ form, error: '' }); },
            (error: Error) => { if (!stale) setAnswer(old => ({ ...old, error: error.message })); },
        );
        return () => { stale = true; };
    }, [store, files, owner, kind]);
    return answer;
}

/** What may stand at an end, with what is inside it; nothing while it is read, null where the kernel does not say. */
function useEndOptions(store: ModelStore, owner: string, kind: string, fields: string[]) {
    const files = useSyncExternalStore(store.subscribe, () => store.getState().files);
    const [options, setOptions] = useState<Record<string, string[] | null>>({});
    useEffect(() => {
        let stale = false;
        const read = async (field: string) => {
            /** What is at each path; read level by level, shown with each feature followed by what is inside it. */
            const found = new Map<string, ChoiceItem[]>();
            const key = (path: string[]) => JSON.stringify(path);
            for (let paths: string[][] = [[]], asked = 0; paths.length && asked < 40;) {
                const level = paths.slice(0, 40 - asked);
                asked += level.length;
                const replies = await Promise.all(level.map(path => store.client.choices(files, { ownerId: owner || null, kind }, field, path)));
                level.forEach((path, index) => found.set(key(path), (replies[index].groups ?? [])
                    .filter(group => !['operators', 'functions', 'units', 'values'].includes(group.id)).flatMap(group => group.items)));
                paths = level.filter(path => path.length < 2).flatMap(path => found.get(key(path))!.filter(item => item.more).map(item => [...path, item.label]));
            }
            const inside = (path: string[]): string[] => (found.get(key(path)) ?? []).flatMap(item => [item.insert, ...(item.more ? inside([...path, item.label]) : [])]);
            return [...new Set(inside([]))];
        };
        setOptions({});
        for (const field of fields) {
            read(field).catch(() => null).then(list => { if (!stale) setOptions(all => ({ ...all, [field]: list })); });
        }
        return () => { stale = true; };
    }, [store, files, owner, kind, fields.join()]);
    return options;
}

export function CreateDialog({ kind, ownerId, preset, store, onClose, onCreated }: {
    'data-help-topic'?: string;
    kind: KindInfo;
    /** Owner chosen by the caller; undefined lets the dialog pick one from the selection. */
    ownerId?: string | null;
    preset?: CreatePreset;
    store: ModelStore;
    onClose: () => void;
    onCreated?: (id: string) => void;
}) {
    const state = useSyncExternalStore(store.subscribe, store.getState);
    const { elements, byId, kinds, files } = state;
    // KerML is written in .kerml files only, so its owners and the top level come from one.
    const path = targetFile(kind, files);
    const fits = (element: KernelElement) => kind.language !== 'kerml' || element.file.endsWith('.kerml');
    const [start] = useState(() => {
        const picked = state.selectionAuto || !state.selectionId ? undefined : byId.get(state.selectionId);
        /** A relationship made with a usage selected starts at that usage, so it belongs beside it and not inside. */
        const joined = kind.needsEnds && !/Import$|Expose$/.test(kind.metaclass) && picked && !isDefinition(picked) && !isPackage(picked) ? picked : undefined;
        const owner = (ownerId !== undefined ? ownerId : defaultOwner(kind, joined ? joined.ownerId : picked?.id ?? null, elements.filter(fits), kinds)?.id ?? null) ?? '';
        let sides: [string, string] = ['', ''];
        if (joined) {
            const choices = endChoices(byId.get(owner), elements, byId);
            const end = [quoteName(joined.name ?? ''), referenceName(joined, byId)].find(item => choices.includes(item)) ?? '';
            const satisfier = kind.metaclass === 'SatisfyRequirementUsage' && !/^Requirement/.test(joined['@type']);
            sides = satisfier || !kind.template?.includes('{source}') ? ['', end] : [end, ''];
        }
        return { owner, sides };
    });
    const [owner, setOwner] = useState(start.owner);
    const [name, setName] = useState(preset?.name ?? '');
    const [type, setType] = useState(preset?.typedBy ?? '');
    const [[source, target], setSides] = useState(start.sides);
    const [subject, setSubject] = useState('');
    /** Values given to what the definition of the new usage declares, by the id of the feature. */
    const [given, setGiven] = useState<Record<string, string>>({});
    const valuesRef = useRef(given);
    const give = (id: string, value: string) => { valuesRef.current = { ...valuesRef.current, [id]: value }; setGiven(valuesRef.current); setRefused(null); };
    /** The other fields; read through the ref, because Enter in a field submits before the next render. */
    const values = useRef<Record<string, unknown>>({ ...preset?.fields });
    const [, redraw] = useState(0);
    const put = (field: string, value: unknown) => { values.current = { ...values.current, [field]: value }; redraw(count => count + 1); setRefused(null); };
    const [withDefinition, setWithDefinition] = useState(true);
    const [error, setError] = useState('');
    const [refused, setRefused] = useState<Notice | null>(null);
    /** What was shown as still open; the next press creates all the same. */
    const [warned, setWarned] = useState('');
    const [busy, setBusy] = useState(false);
    const sending = useRef(false);

    useNoticeSlot(store, 3);
    const { form: draft, error: draftError } = useDraftForm(store, owner, kind.kind);
    const fields = draft?.sections.flatMap(section => section.fields) ?? [];
    const has = (field: string) => fields.find(item => item.name === field);

    const template = kind.template;
    const isImport = /Import$|Expose$/.test(kind.metaclass);
    const isAnnotation = notationFor(kind.metaclass).shape === 'note';
    const named = draft && has('name') ? true : template ? template.includes('{name}') : !isAnnotation && !isImport;
    const nameRequired = kind.isDefinition || /Package$/.test(kind.metaclass) || !!has('name')?.required;
    /** The two ends stay selects: of a connector, or what is satisfied and by what. */
    const satisfy = !has('ends') && !!has('by') && !!has('references');
    const needsSides = template ? template.includes('{source}') || template.includes('{target}') : kind.needsEnds;
    const showSides = !!has('ends') || satisfy || (needsSides && !isImport);
    /** 'verify r;': the requirement is the one end there is. */
    const verify = kind.kind === 'verify';
    const sideFields = satisfy ? ['references', 'by'] : verify ? ['references', 'references'] : ['ends', 'ends'];
    const options = useEndOptions(store, owner, kind.kind, showSides && draft ? [...new Set(sideFields)] : []);
    const local = endChoices(byId.get(owner), elements, byId);
    const home = byId.get(owner) ?? null;
    const definition = /Usage$/.test(kind.metaclass) && HAS_SUBJECT.test(kind.metaclass) ? definitionNamed(type, home, elements) : undefined;
    const inherited = definition ? inheritedOf(definition, kind.metaclass, elements) : [];
    /** A typed usage has the subject of its definition. */
    const asksSubject = HAS_SUBJECT.test(kind.metaclass) && !verify && !type.trim();
    // Of a satisfaction, what fits the subject of the chosen requirement comes first.
    const requirement = satisfy && source ? elements.find(element => !element.isLibrary && REQUIREMENT_USAGE.test(element['@type'])
        && [nameFrom(element, home, elements), referenceName(element, byId), quoteName(element.name ?? '')].includes(source)) : undefined;
    const meets = requirement ? candidatesFor(requirement, home, elements) : null;
    // Only a requirement usage can be verified, not one that is itself a statement about another.
    const requirements = verify ? elements.filter(element => !element.isLibrary && element.name && !element.role && element['@type'] === 'RequirementUsage')
        .map(element => nameFrom(element, home, elements)) : [];
    const oneSided = !!template && !template.includes('{source}');

    const shown = fields.filter(field => field.enabled && field.name !== 'name' && !(showSides && sideFields.includes(field.name))
        && (field.required || field.ask || field.name === refused?.field || !!preset?.fields && field.name in preset.fields));
    const own = (field: FormField) => field.name === 'typedBy' || field.name === 'multiplicity' || REQUIREMENT.test(kind.metaclass) && field.name in REQUIREMENT_FIELDS;
    const generic = shown.filter(field => !own(field));
    const valueOf = (field: FormField) => (field.name === 'typedBy' ? type.trim() : field.name in values.current ? values.current[field.name] : field.value);
    const text = (field: string) => String(values.current[field] ?? has(field)?.value ?? '');

    const definitionKind = kinds.find(item => item.kind === DEFINITION_OF[kind.metaclass]);
    /** A plain name that no element of the model has. It may still be in the libraries: that is looked up before creating. */
    const unknownType = !!definitionKind && /^[A-Za-z_]\w*$/.test(type.trim()) && !elements.some(element => element.name === type.trim() || element.shortName === type.trim());
    const takesType = !!has('typedBy') && shown.some(field => field.name === 'typedBy') || !!preset?.typedBy;
    const owners = elements.filter(element => !isReadOnly(element) && (element.id === start.owner || fits(element) && canOwn(kind, element, kinds)));

    const refusal = () => setRefused(store.getState().notice ?? { text: 'The kernel refused this change.', diagnostics: [] });

    const create = async () => {
        if (nameRequired && !name.trim()) return setError('A name is required.');
        const needed = shown.filter(field => field.required && !(showSides && sideFields.includes(field.name)) && empty(valueOf(field)));
        if (needed.length) return setError(needed.map(field => `Still needed: ${field.label}. ${field.help ?? ''}`).join(' '));
        const open = shown.filter(field => field.open && empty(valueOf(field))).map(field => `${field.label}: ${field.open}`);
        if (showSides && !(verify && type.trim()) && (oneSided ? !target : !source || !target)) open.push('Choose the elements this relationship joins.');
        const said = open.join(' ');
        if (said && said !== warned) {
            setWarned(said);
            return setError('');
        }
        setError('');
        const steps: ((made: string | null) => EditOp)[] = [];
        if (takesType && unknownType && withDefinition && !(await store.client.searchLibrary(type.trim(), undefined, 20)).elements.some(element => element.name === type.trim())) {
            // Beside the outermost definition or usage the new one goes into, so that its name is visible there.
            const from = byId.get(owner);
            const around = from && [from, ...ancestors(from, byId)].find(isPackage);
            const made: CreateOp = { type: 'create', ownerId: around?.id ?? null, ...(around ? {} : { file: from?.file ?? path }), kind: definitionKind!.kind, name: type.trim() };
            steps.push(() => made);
        }
        const op: CreateOp = { type: 'create', ownerId: owner || null, kind: kind.kind };
        if (!owner) op.file = path;
        if (named && name.trim()) op.name = name.trim();
        const written: Record<string, unknown> = {};
        for (const [field, value] of Object.entries(values.current)) {
            const known = has(field);
            if (draft && !known && !(preset?.fields && field in preset.fields)) continue;
            if (empty(value) || (known && JSON.stringify(known.value) === JSON.stringify(value))) continue;
            written[field] = typeof value === 'string' && field === 'multiplicity' ? value.trim().replace(/^\[(.*)\]$/, '$1').trim() : value;
        }
        if (type.trim()) {
            const names = await writtenTypes(type, store.getState().byId.get(owner) ?? null, store, setError);
            if (names === null) return;
            written.typedBy = readRefs(names);
        }
        if (showSides && satisfy) {
            if (source) written.references = [{ name: source }];
            if (target) written.by = [{ name: target }];
        } else if (draft && verify) {
            if (target) written.references = [{ name: target }];
        } else if (showSides && (source || target)) {
            // Without a draft the kernel is told the ends by the names it has always taken.
            if (draft) written.ends = [source, target].filter(Boolean).map(end => ({ feature: { name: end } }));
            else Object.assign(op, source ? { source } : {}, target ? { target } : {});
        }
        if (Object.keys(written).length) op.fields = written;
        if (asksSubject && subject.trim()) {
            const names = await writtenTypes(subject, store.getState().byId.get(owner) ?? null, store, setError);
            if (names === null) return;
            op.subject = names;
        }
        steps.push(() => op);
        let createdId: string | undefined;
        for (const feature of inherited) {
            const value = valuesRef.current[feature.id]?.trim();
            if (!value || value === feature.value?.text) continue;
            steps.push(made => { createdId ??= made!; return { type: 'set', id: createdId, field: `inherited:${feature.id}`, value }; });
        }
        // One Undo takes back all that this dialog wrote.
        const result = steps.length > 1 ? await store.editAll(steps) : await store.edit(op);
        if (!result) return refusal();
        createdId ??= result.createdId;
        if (createdId) {
            store.select(createdId, { auto: true });
            // A view made here is what is to be seen next.
            if (store.getState().byId.get(createdId)?.['@type'] === 'ViewUsage') store.openView(createdId);
            onCreated?.(createdId);
        }
        onClose();
    };
    const submit = (event: React.FormEvent) => {
        event.preventDefault();
        if (sending.current) return;
        sending.current = true;
        setBusy(true);
        setRefused(null);
        void create().catch(failure => setError((failure as Error).message)).finally(() => { sending.current = false; setBusy(false); });
    };

    /** The refusal stands under the field the kernel names, or at the end. */
    const placed = [named ? 'name' : '', ...shown.map(field => field.name), ...(showSides ? sideFields : [])];
    const under = (field: string) => refused?.field === field && <div className="v2-error" role="alert"><Refusal notice={refused} /></div>;

    const control = (field: FormField) => {
        if (field.name === 'typedBy') {
            return <TypePicker data-help-topic="sysml-v2-diagrams" label={field.label === 'typedBy' ? 'Defined by' : field.label} value={type} store={store} onCommit={setType} onDraft={setType} testId="v2-create-type" scope={byId.get(owner) ?? null} metaclass={kind.metaclass} />;
        }
        if (field.name === 'multiplicity') {
            return (
                <label data-help-topic="sysml-v2-diagrams" className="v2-field"><span>Multiplicity</span>
                    <input data-testid="v2-create-multiplicity" value={text(field.name)} placeholder="1, 4, 0..1, 1..*" onChange={event => put(field.name, event.target.value)} />
                </label>
            );
        }
        const special = REQUIREMENT_FIELDS[field.name];
        if (field.name === 'expression') {
            return <ExpressionInput data-help-topic="sysml-v2-diagrams" store={store} target={{ ownerId: owner || null, kind: kind.kind }} field={field.name} label={special.label}
                testId={`v2-create-${special.id}`} value={text(field.name)} expects="boolean" type={type.trim() || undefined} subject={asksSubject ? subject.trim() || undefined : undefined} onDraft={next => put(field.name, next)} onCommit={next => put(field.name, next)} />;
        }
        const Box = field.name === 'doc' ? 'textarea' : 'input';
        return (
            <div data-help-topic="sysml-v2-diagrams">
                <label data-help-topic="sysml-v2-diagrams" className="v2-field"><span>{special.label}</span>
                    <Box data-testid={`v2-create-${special.id}`} value={text(field.name)} placeholder={special.placeholder} onChange={event => put(field.name, event.target.value)} />
                </label>
                {field.name === 'doc' && text('doc').trim() && !/\bshall\b/i.test(text('doc')) && <small className="v2-warning">A requirement statement uses “shall”.</small>}
            </div>
        );
    };
    const sideLabel = (side: number) => (verify ? 'Requirement' : satisfy ? ['Requirement', 'Satisfied by'][side]
        : kind.metaclass === 'SatisfyRequirementUsage' ? ['Requirement', 'Satisfied by'][side] : has('ends')?.roles?.[side] ?? ['Source', 'Target'][side]);
    const title = kind.title ?? kind.label;

    return (
        <div data-help-topic="sysml-v2-diagrams" className="v2-modal" role="dialog" aria-modal="true" aria-label={`New ${title}`}
            onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') onClose(); }} onClick={event => event.stopPropagation()}>
            <form className="v2-modal-card ui-card" onSubmit={submit}>
                <strong>New {title} «{kind.keyword}»</strong>
                {draft?.summary && <small className="v2-muted">{draft.summary}</small>}
                {named && (
                    <label className="v2-field"><span>Name</span>
                        <input autoFocus data-testid="v2-create-name" value={name} onChange={event => { setName(event.target.value); setRefused(null); }} />
                    </label>
                )}
                {under('name')}
                <label className="v2-field"><span>Owner</span>
                    <select value={owner} onChange={event => { setOwner(event.target.value); setRefused(null); }}>
                        {(!kind.ownerKinds?.length || !owner) && <option value="">{path ?? 'root'} (top level)</option>}
                        {owners.map(element => <option key={element.id} value={element.id}>{isPackage(element) ? 'package ' : ''}{referenceName(element, byId)}</option>)}
                    </select>
                </label>
                {!has('typedBy') && preset?.typedBy && control({ name: 'typedBy', label: 'Defined by', kind: 'references', value: [], enabled: true })}
                {asksSubject && (
                    <TypePicker data-help-topic="sysml-v2-diagrams" label="Subject" value={subject} store={store} onCommit={setSubject} onDraft={setSubject} testId="v2-create-subject" scope={home} metaclass="PartUsage" />
                )}
                {shown.filter(own).map(field => <React.Fragment key={field.name}>{control(field)}{under(field.name)}</React.Fragment>)}
                {definition && <NewValues store={store} features={inherited} definition={definition} ownerId={owner || null} kind={kind.kind} type={type.trim()} values={given} onValue={give} />}
                {takesType && unknownType && (
                    <label className="v2-check"><input type="checkbox" data-testid="v2-create-definition" checked={withDefinition} onChange={event => setWithDefinition(event.target.checked)} />
                        {' '}The model has no {type.trim()}: create «{definitionKind!.keyword}» {type.trim()} too</label>
                )}
                {showSides && ['source', 'target'].map((side, index) => {
                    if (index === 0 && oneSided) return null;
                    const value = index ? target : source;
                    // The list is not replaced under the hand of the user: until the kernel has answered there is none.
                    const reading = draft ? options[sideFields[index]] === undefined : !draftError;
                    const offered = reading ? [] : verify ? requirements : options[sideFields[index]] ?? local;
                    return (
                        <label className="v2-field" key={side}><span>{sideLabel(index)}</span>
                            <select data-testid={`v2-create-${side}`} value={value} disabled={reading} onChange={event => { setSides(index ? [source, event.target.value] : [event.target.value, target]); setRefused(null); }}>
                                <option value="">{reading ? 'Reading…' : 'Choose…'}</option>
                                {value && !offered.includes(value) && !(index && meets?.some(item => item.name === value)) && <option value={value}>{value}</option>}
                                {index && meets ? [['Fits the subject', true], ['Other elements', false]].map(([title, fits]) => (
                                    <optgroup key={String(title)} label={String(title)}>
                                        {meets.filter(item => item.fits === fits).map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
                                    </optgroup>
                                )) : offered.map(end => <option key={end} value={end}>{end}</option>)}
                            </select>
                        </label>
                    );
                })}
                {showSides && [...new Set(sideFields)].map(field => <React.Fragment key={field}>{under(field)}</React.Fragment>)}
                {draft && generic.length > 0 && (
                    <FormView store={store} prefix="v2-new" definedBy={type} scope={byId.get(owner) ?? null} refusal={refused ? { code: refused.code ?? '', message: refused.text, reason: refused.reason, fix: refused.fix, field: refused.field } : undefined}
                        form={{ ...draft, sections: [{ id: 'create', title: 'More', open: true, fields: generic.map(field => ({ ...field, value: valueOf(field) })) }] }}
                        onSet={async (field, value) => { put(field, value); return null; }} />
                )}
                {draftError && <small className="v2-muted">Only the basic fields can be shown: {draftError}</small>}
                {warned && !error && !refused && <div className="v2-warning" role="status">{warned} Press Create again to make it as it is.</div>}
                {error && <div className="v2-error" role="alert">{error}</div>}
                {refused && (!refused.field || !placed.includes(refused.field)) && <div className="v2-error" role="alert"><Refusal notice={refused} /></div>}
                <div className="v2-actions">
                    <button type="button" className="ui-control v2-button" onClick={onClose}>Cancel</button>
                    <button type="submit" className="ui-control v2-button v2-primary" data-testid="v2-create-confirm" aria-disabled={busy}>Create</button>
                </div>
            </form>
        </div>
    );
}
