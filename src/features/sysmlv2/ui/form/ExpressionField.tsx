/** A field of one expression, or of several. */
import React from 'react';
import { valuesFor } from '../editor/enumValues';
import { FeaturePicker } from './FeaturePicker';
import { ExpressionInput } from './ExpressionInput';
import type { FieldProps } from './fields';
import { readRefs } from './ReferenceField';

export function ExpressionField({ field, store, testId, disabled, target, scope, definedBy, send }: FieldProps) {
    const shared = { store, target, field: field.name, expects: field.expects, disabled };
    if (field.kind === 'expression' && field.expects === 'feature') {
        return <FeaturePicker data-help-topic="sysml-v2" store={store} target={target} field={field.name} label={field.label} value={field.value as string} testId={testId} disabled={disabled} onCommit={send} />;
    }
    if (field.kind === 'expression') {
        return <ExpressionInput data-help-topic="sysml-v2" {...shared} options={field.name === 'value' && definedBy ? valuesFor(readRefs(definedBy)[0]?.name ?? '', scope, store.getState().elements) : undefined} standIn={!!field.open} place={field.place} label={field.label} testId={testId} value={field.value as string} onCommit={send} />;
    }
    const list = field.value as string[];
    /** An emptied one is taken away. */
    const replaced = (index: number, text: string) => Object.assign([...list], { [index]: text }).filter(Boolean);
    return (
        <div data-help-topic="sysml-v2" className="v2-field">
            {[...list, ''].map((value, index) => (
                <ExpressionInput data-help-topic="sysml-v2" key={index} {...shared} label={index < list.length ? `${field.label} ${index + 1}` : `New: ${field.label}`} testId={`${testId}-${index}`}
                    value={value} toValue={text => replaced(index, text)} onCommit={text => send(replaced(index, text))} />
            ))}
        </div>
    );
}
