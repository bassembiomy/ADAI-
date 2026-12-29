/** What a transition or an accept action waits for. */
import React from 'react';
import type { FormTrigger, Ref } from '../../client/types';
import { TypePicker } from '../TypePicker';
import { refValue, statedParts, useParts } from './composite';
import { ExpressionInput } from './ExpressionInput';
import { FeaturePicker } from './FeaturePicker';
import type { FieldProps } from './fields';
import { readRefs } from './ReferenceField';
import { TextBox } from './TextBox';

const EVENTS: [string, string][] = [['receive', 'A message arrives'], ['after', 'After some time'], ['at', 'At a time'], ['when', 'When a condition becomes true']];

export const triggerComplete = (trigger: FormTrigger) => (trigger.on === 'receive' ? !!trigger.type?.name : !!trigger.expression);
/** As `set` takes it: only what belongs to what is waited for. */
export const triggerValue = ({ on, name, type, multiplicity, expression, via }: FormTrigger) => statedParts(on === 'receive'
    ? { on, name, type: type && refValue(type), multiplicity, via } : { on, expression, via });
const missing = (trigger: FormTrigger) => (trigger.on === 'receive' ? 'Choose what is received.' : trigger.on === 'when' ? 'Enter the condition.' : 'Enter the time.');

/** Select for what is waited for, and the inputs that go with it. Shared with the action that waits. */
export function TriggerChoice({ value, testId, label, disabled, onSelect }: { value: string; testId: string; label: string; disabled: boolean; onSelect: (on: string) => void }) {
    return (
        <label data-help-topic="sysml-v2" className="v2-field">
            <span>{label}</span>
            <select data-testid={testId} value={value} disabled={disabled} onChange={event => onSelect(event.target.value)}>
                <option value="">Nothing</option>
                {EVENTS.map(([on, text]) => <option key={on} value={on}>{text}</option>)}
            </select>
        </label>
    );
}

export function TriggerInputs({ value, patch, toValue, ...props }: Omit<FieldProps, 'send'> & {
    value: FormTrigger;
    patch: (part: Partial<FormTrigger>) => void;
    /** The value of the whole field with these parts of the trigger changed. */
    toValue: (part: Partial<FormTrigger>) => unknown;
}) {
    const { field, store, testId, disabled, element, scope, target } = props;
    // The expression of an action that waits is asked for as its value.
    const expressionPart = `${field.name}.${field.kind === 'action' ? 'value' : 'expression'}`;
    const type = (ref: Ref | undefined) => (ref ? `${ref.conjugated ? '~' : ''}${ref.name}` : '');
    return (
        <div data-help-topic="sysml-v2" className="v2-parts">
            {value.on === 'receive' ? (
                <>
                    <TypePicker label="What is received" value={type(value.type)} store={store} testId={`${testId}-type`} scope={scope} from={element ?? undefined} metaclass="ItemUsage"
                        onCommit={text => patch({ type: readRefs(text)[0] && { targetId: null, ...readRefs(text)[0] } })} />
                    <label data-help-topic="sysml-v2" className="v2-field">
                        <span>Call it (optional)</span>
                        <TextBox testId={`${testId}-name`} value={value.name ?? ''} disabled={disabled} onCommit={name => patch({ name })} />
                    </label>
                    <label data-help-topic="sysml-v2" className="v2-field">
                        <span>How many (optional)</span>
                        <TextBox testId={`${testId}-multiplicity`} value={value.multiplicity ?? ''} disabled={disabled} onCommit={multiplicity => patch({ multiplicity })} />
                    </label>
                </>
            ) : (
                <ExpressionInput store={store} target={target} field={expressionPart} label={value.on === 'when' ? 'Condition' : 'Time'} testId={`${testId}-expression`}
                    value={value.expression ?? ''} expects={value.on === 'when' ? 'boolean' : 'any'} disabled={disabled}
                    toValue={expression => toValue({ expression })} onCommit={expression => patch({ expression })} />
            )}
            <FeaturePicker store={store} target={target} field={`${field.name}.via`} label="Through port (optional)" value={value.via ?? ''} testId={`${testId}-via`}
                disabled={disabled} onCommit={via => patch({ via })} />
        </div>
    );
}

export function TriggerField({ send, ...props }: FieldProps) {
    const { field, testId, disabled } = props;
    const { draft, latest, update } = useParts(field.value as FormTrigger | null);
    const change = (next: FormTrigger | null) => {
        update(next);
        if (!next) void send(null);
        else if (triggerComplete(next)) void send(triggerValue(next));
    };
    const merged = (part: Partial<FormTrigger>) => ({ ...latest.current!, ...part });
    return (
        <div data-help-topic="sysml-v2" className="v2-field">
            <TriggerChoice value={draft?.on ?? ''} testId={`${testId}-on`} label={field.label} disabled={disabled}
                onSelect={on => change(on ? { ...latest.current, on } : null)} />
            {draft && <TriggerInputs {...props} value={draft} patch={part => change(merged(part))} toValue={part => (triggerComplete(merged(part)) ? triggerValue(merged(part)) : undefined)} />}
            {draft && !triggerComplete(draft) && <small className="v2-muted">{missing(draft)}</small>}
        </div>
    );
}
