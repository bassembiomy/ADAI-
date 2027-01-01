/** The property form as the kernel describes it: this view knows no field by itself. */
import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ElementForm, FieldKind, FormField, KernelElement, KernelErrorBody } from '../../client/types';
import type { ModelStore } from '../store';
import { ActionField } from './ActionField';
import { BoolField, ChoiceField, TextField, UnknownField } from './BasicFields';
import { EndsField } from './EndsField';
import { ExpressionField } from './ExpressionField';
import { InheritedField } from './InheritedField';
import { LinksField } from './LinksField';
import { useCommit, type FieldProps } from './fields';
import { MembersField } from './MembersField';
import { PayloadField } from './PayloadField';
import { ReferenceField } from './ReferenceField';
import { TriggerField } from './TriggerField';

type OnSet = (field: string, value: unknown) => Promise<KernelErrorBody | null>;

const isRecord = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown) => typeof value === 'string';
const records = (key: string) => (value: unknown) => Array.isArray(value) && value.every(item => isRecord(item) && typeof item[key] === 'string');
const optional = (value: unknown) => value === null || isRecord(value);

/** Each kind with the control for it and the values it can show. */
const CONTROLS: Record<FieldKind, [React.ComponentType<FieldProps>, (value: unknown) => boolean]> = {
    text: [TextField, isText], multiline: [TextField, isText], multiplicity: [TextField, isText],
    bool: [BoolField, value => typeof value === 'boolean'], choice: [ChoiceField, isText],
    references: [ReferenceField, records('name')], members: [MembersField, records('id')],
    expression: [ExpressionField, isText], expressions: [ExpressionField, value => Array.isArray(value) && value.every(isText)],
    ends: [EndsField, value => Array.isArray(value) && value.every(isRecord)],
    trigger: [TriggerField, optional], action: [ActionField, optional], payload: [PayloadField, optional],
    inherited: [InheritedField, records('field')], links: [LinksField, records('targetId')],
};

const REQUIREMENT = /^(Requirement|Concern)(Definition|Usage)$/;
/** The name of a field in test ids, as the panel has always had it. */
function testName(field: string, metaclass: string) {
    if (field === 'typedBy') return 'type';
    if (field === 'reference') return 'ref';
    if (REQUIREMENT.test(metaclass) && field === 'shortName') return 'reqid';
    return REQUIREMENT.test(metaclass) && field === 'doc' ? 'statement' : field;
}

interface Context { form: ElementForm; store: ModelStore; onSet: OnSet; prefix: string; scope: KernelElement | null; refusal?: KernelErrorBody; definedBy?: string }

function Row({ field, form, store, onSet, prefix, scope, refusal, definedBy }: Context & { field: FormField }) {
    const { error: own, send, clear } = useCommit(value => onSet(field.name, value));
    const error = own ?? (refusal?.field === field.name ? refusal : null);
    const known = Object.prototype.hasOwnProperty.call(CONTROLS, field.kind) ? CONTROLS[field.kind as FieldKind] : null;
    const Control = known && known[1](field.value) ? known[0] : UnknownField;
    const element = store.getState().byId.get(form.id ?? '') ?? null;
    /** Derived from the model: the field itself is never set, its entries act. */
    const derived = field.kind === 'inherited' || field.kind === 'links';
    const disabled = (!field.enabled && !derived) || form.readOnly;
    return (
        <div data-help-topic="sysml-v2" data-testid={`v2-row-${field.name}`} className="v2-row-field" title={field.help}
            onKeyDownCapture={event => { if (event.key === 'Escape') clear(); }}>
            <fieldset className="v2-fieldset" disabled={disabled}>
                <Control field={field} form={form} store={store} testId={`${prefix}-${testName(field.name, form.metaclass)}`} disabled={disabled} send={send} definedBy={definedBy}
                    element={element} scope={element ? store.getState().byId.get(element.ownerId ?? '') ?? null : scope}
                    target={form.id ? { id: form.id } : { ownerId: scope?.id ?? null, kind: form.kind ?? '' }} />
            </fieldset>
            {!field.enabled && !derived && field.reason && <small className="v2-muted">{field.reason}</small>}
            {field.open && <small className="v2-muted">{field.open}</small>}
            {error && <p role="alert" className="v2-refusal">{[error.message, error.reason, error.fix].filter(Boolean).join(' ')}</p>}
        </div>
    );
}

/** Which sections were opened or folded in this session, by their id. */
const folds = new Map<string, boolean>();
const stated = (value: unknown) => !(value === '' || value === null || value === undefined || value === false || (Array.isArray(value) && !value.length));

export function FormView({ form, store, onSet, prefix = 'v2-field', scope = null, refusal, definedBy }: {
    form: ElementForm;
    store: ModelStore;
    /** Resolves to null when the value is set, otherwise to why not. */
    onSet: OnSet;
    prefix?: string;
    /** Where an element still to be made goes. */
    scope?: KernelElement | null;
    /** The definition chosen for an element still to be made. */
    definedBy?: string;
    /** Why the element was not made, shown under the field it names. */
    refusal?: KernelErrorBody;
}) {
    const [, redraw] = useState(0);
    return (
        <div data-help-topic="sysml-v2" className="v2-form">
            {(form.sections ?? []).map(section => {
                const open = folds.get(section.id) ?? section.open;
                const said = open ? '' : section.fields.filter(field => stated(field.value)).map(field => field.label).join(', ');
                return (
                    <section key={section.id} aria-label={section.title}>
                        <button type="button" className="v2-form-head" data-testid="v2-form-section" data-help-topic="sysml-v2" aria-expanded={open}
                            onClick={() => { folds.set(section.id, !open); redraw(count => count + 1); }}>
                            {open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                            <strong>{section.title}</strong>
                            {said && <span className="v2-muted">: {said}</span>}
                        </button>
                        {open && section.fields.map(field => <Row key={field.name} field={field} form={form} store={store} onSet={onSet} prefix={prefix} scope={scope} refusal={refusal} definedBy={definedBy} />)}
                    </section>
                );
            })}
        </div>
    );
}
