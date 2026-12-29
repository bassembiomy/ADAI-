/** What a flow or a message carries. */
import React from 'react';
import type { FormPayload } from '../../client/types';
import { TypePicker } from '../TypePicker';
import { refValue, statedParts, useParts } from './composite';
import type { FieldProps } from './fields';
import { readRefs } from './ReferenceField';
import { TextBox } from './TextBox';

export function PayloadField({ field, store, testId, disabled, element, scope, send }: FieldProps) {
    const value = field.value as FormPayload | null;
    const { draft, latest, update } = useParts(value);
    const patch = (part: Partial<FormPayload>) => {
        const next = statedParts({ ...latest.current, ...part });
        const empty = !Object.keys(next).length;
        update(empty ? null : next);
        if (empty) { if (value) void send(null); }
        else if (next.type) void send({ ...next, type: refValue(next.type) });
    };
    return (
        <div data-help-topic="sysml-v2" className="v2-field">
            <span>{field.label}</span>
            <div data-help-topic="sysml-v2" className="v2-parts">
                <TypePicker label="What is carried" value={draft?.type?.name ?? ''} store={store} testId={`${testId}-type`} scope={scope} from={element ?? undefined} metaclass="ItemUsage"
                    onCommit={text => patch({ type: readRefs(text)[0] && { targetId: null, ...readRefs(text)[0] } })} />
                <label data-help-topic="sysml-v2" className="v2-field">
                    <span>Call it (optional)</span>
                    <TextBox testId={`${testId}-name`} value={draft?.name ?? ''} disabled={disabled} onCommit={name => patch({ name })} />
                </label>
                <label data-help-topic="sysml-v2" className="v2-field">
                    <span>How many (optional)</span>
                    <TextBox testId={`${testId}-multiplicity`} value={draft?.multiplicity ?? ''} disabled={disabled} onCommit={multiplicity => patch({ multiplicity })} />
                </label>
            </div>
            {draft && !draft.type && <small className="v2-muted">Choose what is carried.</small>}
        </div>
    );
}
