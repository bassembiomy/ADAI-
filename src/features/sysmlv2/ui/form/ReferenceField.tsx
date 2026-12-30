/** Names of other elements. Definitions and specializations keep the chooser with its libraries. */
import React from 'react';
import type { KernelElement, Ref } from '../../client/types';
import { isDefinition, isPackage, nameList } from '../model';
import { TypePicker } from '../TypePicker';
import { usePicked } from './BasicFields';
import { FeaturePicker } from './FeaturePicker';
import type { FieldProps } from './fields';

const written = (refs: Ref[]) => refs.map(ref => `${ref.conjugated ? '~' : ''}${ref.name}`).join(', ');
/** The names of a comma-separated text, as `set` takes them. */
export const readRefs = (text: string): { name: string; conjugated?: boolean }[] =>
    [nameList(text)].flat().filter(Boolean).map(name => (name.startsWith('~') ? { name: name.slice(1).trim(), conjugated: true } : { name }));

const isUsageType = (element: KernelElement) => !isDefinition(element) && !isPackage(element);

export function ReferenceField({ field, form, store, testId, disabled, element, scope, target, send }: FieldProps) {
    const refs = field.value as Ref[];
    const value = written(refs);
    const commit = (text: string) => send(readRefs(text));
    const [conjugated, conjugate] = usePicked(!!refs[0]?.conjugated, turned => send([{ name: refs[0].name, conjugated: turned }]));
    const definition = /Definition$/.test(form.metaclass);
    const chooser = field.name === 'typedBy' || field.name === 'specializes';
    return (
        <>
            {chooser ? (
                <TypePicker data-help-topic="sysml-v2" label={field.label} value={value} store={store} onCommit={text => { void commit(text); }} testId={testId} scope={scope} metaclass={form.metaclass}
                    from={field.name === 'typedBy' || definition ? element ?? undefined : undefined}
                    accepts={field.name === 'specializes' && !definition ? isUsageType : undefined} />
            ) : (
                <FeaturePicker data-help-topic="sysml-v2" store={store} target={target} field={field.name} label={field.label} value={value} testId={testId}
                    multiple={field.max !== 1} disabled={disabled} onCommit={commit} />
            )}
            {field.refers?.conjugable && refs.length === 1 && (
                <label data-help-topic="sysml-v2" className="v2-check" title="The directions of the port are turned around: what it gives out here it takes in.">
                    <input type="checkbox" data-testid={`${testId}-conjugated`} checked={conjugated} disabled={disabled}
                        onChange={event => conjugate(event.target.checked)} /> Conjugated
                </label>
            )}
        </>
    );
}
