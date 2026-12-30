/** Text, several lines, how many, yes or no, a choice; and what this build cannot edit. */
import React, { useEffect, useState } from 'react';
import { nameWanted, type FieldProps } from './fields';
import { TextBox } from './TextBox';

const REQUIREMENT = /^(Requirement|Concern)(Definition|Usage)$/;

/** 'verify R;' only refers to a requirement, which has the statement. */
const refersToOne = (form: FieldProps['form']) => form.sections.some(section => section.fields.some(field => field.name === 'references' && (field.value as unknown[]).length > 0));

export function TextField({ field, form, testId, disabled, send }: FieldProps) {
    const value = field.value as string;
    const [wanted] = useState(() => field.name === 'name' && !!form.id && nameWanted.id === form.id);
    useEffect(() => { if (wanted) nameWanted.id = null; }, []);
    return (
        <>
            <label data-help-topic="sysml-v2" className="v2-field">
                <span>{field.label}</span>
                <TextBox selected={wanted} testId={testId} value={value} disabled={disabled} multiline={field.kind === 'multiline'} onCommit={send}
                    placeholder={field.kind === 'multiplicity' ? '1, 4, 0..1, 1..*' : undefined} />
            </label>
            {field.name === 'doc' && REQUIREMENT.test(form.metaclass) && !refersToOne(form) && !/\bshall\b/i.test(value) && <small className="v2-warning">A requirement statement uses “shall”.</small>}
        </>
    );
}

/** What was picked is shown until the model has it, or it is refused. */
export function usePicked<T>(value: T, send: (value: T) => Promise<boolean>): [T, (next: T) => void] {
    const [picked, setPicked] = useState<{ value: T } | null>(null);
    useEffect(() => { setPicked(null); }, [value]);
    return [picked ? picked.value : value, next => {
        setPicked({ value: next });
        void send(next).then(accepted => { if (!accepted) setPicked(null); });
    }];
}

export function BoolField({ field, testId, disabled, send }: FieldProps) {
    const [checked, pick] = usePicked(field.value as boolean, send);
    return (
        <label data-help-topic="sysml-v2" className="v2-check">
            <input type="checkbox" data-testid={testId} checked={checked} disabled={disabled} onChange={event => pick(event.target.checked)} /> {field.label}
        </label>
    );
}

export function ChoiceField({ field, testId, disabled, send }: FieldProps) {
    const [value, pick] = usePicked(field.value as string, send);
    const choices = field.choices ?? [];
    return (
        <label data-help-topic="sysml-v2" className="v2-field">
            <span>{field.label}</span>
            <select data-testid={testId} value={value} disabled={disabled} onChange={event => pick(event.target.value)}>
                {!choices.some(choice => choice.value === value) && <option value={value}>{value || 'not stated'}</option>}
                {choices.map(choice => <option key={choice.value} value={choice.value} title={choice.help}>{choice.label}</option>)}
            </select>
        </label>
    );
}

export function UnknownField({ field, testId }: FieldProps) {
    return (
        <div data-help-topic="sysml-v2" className="v2-field">
            <span>{field.label}</span>
            <output data-testid={testId} className="v2-raw">{typeof field.value === 'string' ? field.value : JSON.stringify(field.value)}</output>
        </div>
    );
}
