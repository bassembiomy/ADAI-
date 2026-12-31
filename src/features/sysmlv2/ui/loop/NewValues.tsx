/** The values a usage still to be made gives to what its definition declares. */
import React from 'react';
import type { KernelElement } from '../../client/types';
import type { ModelStore } from '../store';
import { ExpressionInput } from '../form/ExpressionInput';

export function NewValues({ store, features, definition, ownerId, kind, type, values, onValue }: {
    store: ModelStore;
    features: KernelElement[];
    definition: KernelElement;
    ownerId: string | null;
    kind: string;
    /** The definition as typed in the dialog. */
    type: string;
    values: Record<string, string>;
    onValue: (id: string, value: string) => void;
}) {
    return (
        <>
            {features.map(feature => {
                const label = `${feature.name}${feature.types[0] ? ` : ${feature.types[0].name.split('::').pop()}` : ''} (from ${definition.name})`;
                return <ExpressionInput data-help-topic="sysml-v2-diagrams" key={feature.id} store={store} target={{ ownerId, kind }} field={`inherited:${feature.id}`} label={label}
                    testId={`v2-inherited-${feature.name}`} type={type} expects={feature.role === 'subject' ? 'feature' : undefined}
                    value={values[feature.id] ?? feature.value?.text ?? ''} onDraft={next => onValue(feature.id, next)} onCommit={next => onValue(feature.id, next)} />;
            })}
        </>
    );
}
