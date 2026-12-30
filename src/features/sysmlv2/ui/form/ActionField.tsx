/** A step: what a transition does, or a state on entry, while in it and on exit. */
import React from 'react';
import type { FormAction, Ref } from '../../client/types';
import { TypePicker } from '../TypePicker';
import { refValue, statedParts, useParts } from './composite';
import { valuesFor } from '../editor/enumValues';
import { ExpressionInput } from './ExpressionInput';
import { FeaturePicker } from './FeaturePicker';
import type { FieldProps } from './fields';
import { readRefs } from './ReferenceField';
import { TextBox } from './TextBox';
import { TriggerChoice, triggerComplete, TriggerInputs, triggerValue } from './TriggerField';

/** What a step does, when it is complete, and what is missing otherwise. */
const STEPS: Record<string, { label: string; complete: (step: FormAction) => unknown; missing: string; value: (step: FormAction) => object }> = {
    nothing: { label: 'An empty step', complete: () => true, missing: '', value: () => ({}) },
    perform: { label: 'Run an action', complete: step => step.action?.name, missing: 'Choose the action.', value: step => ({ action: step.action && refValue(step.action) }) },
    send: { label: 'Send a message', complete: step => step.sends || step.via || step.to, missing: 'Say what is sent.', value: ({ sends, via, to }) => ({ sends, via, to }) },
    assign: { label: 'Set a value', complete: step => step.target && step.value, missing: 'Choose what is set, and its new value.', value: ({ target, value }) => ({ target, value }) },
    accept: {
        label: 'Wait for something', complete: step => step.on && triggerComplete(step as FormAction & { on: string }), missing: 'Say what is waited for.',
        value: step => (step.on ? triggerValue(step as FormAction & { on: string }) : {}),
    },
    action: { label: 'A new action', complete: step => step.name || step.type?.name, missing: 'Name it, or choose its definition.', value: ({ name, type }) => ({ name, type: type && refValue(type) }) },
};
/** As `set` takes it. */
const stepValue = (step: FormAction) => statedParts({ do: step.do, ...STEPS[step.do]?.value(step) });
const completeValue = (step: FormAction) => (STEPS[step.do]?.complete(step) ? stepValue(step) : undefined);

export function ActionField({ send, ...props }: FieldProps) {
    const { field, store, testId, disabled, element, scope, target } = props;
    const { draft, latest, update } = useParts(field.value as FormAction | null);
    const change = (next: FormAction | null) => {
        update(next);
        if (!next) void send(null);
        else if (STEPS[next.do]?.complete(next)) void send(stepValue(next));
    };
    const merged = (part: Partial<FormAction>) => ({ ...latest.current!, ...part });
    const patch = (part: Partial<FormAction>) => change(merged(part));
    const ref = (text: string): Ref | undefined => readRefs(text)[0] && { targetId: null, ...readRefs(text)[0] };
    const known = draft ? STEPS[draft.do] : undefined;
    const expression = (part: 'sends' | 'value', label: string) => (
        <ExpressionInput data-help-topic="sysml-v2" store={store} target={target} field={`${field.name}.${part}`} label={label} testId={`${testId}-${part}`} value={draft?.[part] ?? ''} expects="any"
            options={part === 'value' ? valuesFor(draft?.target ?? '', element ?? scope, store.getState().elements) : undefined}
            disabled={disabled} toValue={text => completeValue(merged({ [part]: text }))} onCommit={text => patch({ [part]: text })} />
    );
    const feature = (part: 'target' | 'via' | 'to', label: string) => (
        <FeaturePicker data-help-topic="sysml-v2" store={store} target={target} field={`${field.name}.${part}`} label={label} value={draft?.[part] ?? ''} testId={`${testId}-${part}`}
            disabled={disabled} onCommit={text => patch({ [part]: text })} />
    );
    return (
        <div data-help-topic="sysml-v2" className="v2-field">
            <label data-help-topic="sysml-v2" className="v2-field">
                <span>{field.label}</span>
                <select data-testid={`${testId}-do`} value={draft?.do ?? ''} disabled={disabled}
                    onChange={event => change(event.target.value ? { do: event.target.value } : null)}>
                    <option value="">Nothing</option>
                    {/* An empty step is only what a model may already say. */}
                    {Object.entries(STEPS).filter(([kind]) => kind !== 'nothing' || draft?.do === 'nothing').map(([kind, step]) => <option key={kind} value={kind}>{step.label}</option>)}
                </select>
            </label>
            {draft && !known && <output className="v2-raw">{JSON.stringify(draft)}</output>}
            <div data-help-topic="sysml-v2" className="v2-parts">
                {draft?.do === 'perform' && (
                    <FeaturePicker data-help-topic="sysml-v2" store={store} target={target} field={`${field.name}.action`} label="Action" value={draft.action?.name ?? ''} testId={`${testId}-action`}
                        disabled={disabled} onCommit={text => patch({ action: ref(text) })} />
                )}
                {draft?.do === 'send' && <>{expression('sends', 'What is sent')}{feature('via', 'Through port (optional)')}{feature('to', 'To (optional)')}</>}
                {draft?.do === 'assign' && <>{feature('target', 'What is set')}{expression('value', 'New value')}</>}
                {draft?.do === 'accept' && (
                    <>
                        <TriggerChoice value={draft.on ?? ''} testId={`${testId}-on`} label="Waits for" disabled={disabled} onSelect={on => patch({ on: on || undefined })} />
                        {draft.on && (
                            <TriggerInputs {...props} value={draft as FormAction & { on: string }} patch={patch}
                                toValue={part => completeValue(merged(part))} />
                        )}
                    </>
                )}
                {draft?.do === 'action' && (
                    <>
                        <label data-help-topic="sysml-v2" className="v2-field">
                            <span>Name</span>
                            <TextBox testId={`${testId}-name`} value={draft.name ?? ''} disabled={disabled} onCommit={name => patch({ name })} />
                        </label>
                        <TypePicker label="Defined by (optional)" value={draft.type?.name ?? ''} store={store} testId={`${testId}-type`} scope={scope} from={element ?? undefined}
                            metaclass="ActionUsage" onCommit={text => patch({ type: ref(text) })} />
                    </>
                )}
            </div>
            {draft && known && !known.complete(draft) && <small className="v2-muted">{known.missing}</small>}
        </div>
    );
}
