/** What a connection, a flow or a transition joins: one row for each end. */
import React, { useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { FormEnd } from '../../client/types';
import { refValue, statedParts } from './composite';
import { FeaturePicker } from './FeaturePicker';
import type { FieldProps } from './fields';
import { TextBox } from './TextBox';

const ROLES: Record<string, string> = { source: 'From', target: 'To', by: 'By' };
const complete = (ends: FormEnd[]) => ends.filter(end => end.feature);
/** As `set` takes them; what was taken from the step before is not said again. */
const sendable = (ends: FormEnd[]) => complete(ends).map(({ implicit: _implicit, feature, ...rest }) => statedParts({ ...rest, feature: refValue(feature!) }));

export function EndsField({ field, form, store, testId, disabled, target, send }: FieldProps) {
    const value = field.value as FormEnd[];
    const min = field.min ?? 0;
    const max = field.max ?? null;
    /** A transition names its two states and nothing more. */
    const bare = form.metaclass === 'TransitionUsage';
    /** The rows while something is being entered; null shows the model. */
    const [rows, setRows] = useState<FormEnd[] | null>(null);
    const latest = useRef<FormEnd[] | null>(null);
    const keep = (next: FormEnd[] | null) => { latest.current = next; setRows(next); };
    const key = JSON.stringify(value);
    useEffect(() => {
        const waiting = latest.current?.filter(end => !end.feature) ?? [];
        keep(waiting.length ? [...value, ...waiting] : null);
    }, [key]);
    const padded = [...value, ...Array.from({ length: Math.max(0, min - value.length) }, (): FormEnd => ({ feature: null }))];
    const shown = rows ?? padded;

    const change = (next: FormEnd[]) => {
        keep(next);
        const ends = sendable(next);
        if (ends.length < min || JSON.stringify(ends) === JSON.stringify(sendable(value))) return;
        void send(ends).then(accepted => { if (accepted && latest.current === next && complete(next).length === next.length) keep(null); });
    };
    const patch = (index: number, part: Partial<FormEnd>) => change((latest.current ?? padded).map((end, at) => (at === index ? { ...end, ...part } : end)));

    return (
        <div data-help-topic="sysml-v2" className="v2-field" data-testid={testId}>
            <span>{field.label}</span>
            {shown.map((end, index) => {
                const role = field.roles?.[index] ?? ROLES[end.role ?? ''] ?? `End ${index + 1}`;
                return (
                    <div key={index} data-help-topic="sysml-v2" className="v2-end">
                        <FeaturePicker store={store} target={target} field={field.name} label={role} value={end.feature?.name ?? ''} testId={`v2-end-${index}-feature`}
                            disabled={disabled} onCommit={name => patch(index, { feature: name ? { name, targetId: null } : null })} />
                        {!bare && <div data-help-topic="sysml-v2" className="v2-end-parts">
                            <TextBox testId={`v2-end-${index}-name`} label={`Name of ${role}`} placeholder="name" value={end.name ?? ''} disabled={disabled}
                                onCommit={name => patch(index, { name })} />
                            <TextBox testId={`v2-end-${index}-multiplicity`} label={`How many at ${role}`} placeholder="how many" value={end.multiplicity ?? ''} disabled={disabled}
                                onCommit={multiplicity => patch(index, { multiplicity })} />
                            {max !== min && <button type="button" className="ui-control v2-button" data-testid={`v2-end-${index}-remove`} data-help-topic="sysml-v2" aria-label={`Remove ${role}`} title={`Remove ${role}`}
                                disabled={disabled || shown.length <= min} onClick={() => change((latest.current ?? padded).filter((_, at) => at !== index))}>
                                <X size={12} aria-hidden="true" />
                            </button>}
                        </div>}
                    </div>
                );
            })}
            {(max === null || shown.length < max) && (
                <button type="button" className="ui-control v2-button v2-add" data-testid="v2-ends-add" data-help-topic="sysml-v2" disabled={disabled}
                    onClick={() => keep([...(latest.current ?? padded), { role: 'end', feature: null }])}>
                    <Plus size={12} aria-hidden="true" /> Add an end
                </button>
            )}
            {rows && complete(rows).length < min && <small className="v2-muted">Choose what to join at {min === 2 ? 'both ends' : `${min} ends`}.</small>}
        </div>
    );
}
