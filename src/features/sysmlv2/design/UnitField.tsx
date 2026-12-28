/** The unit of a quantity whose value the design tool reports as a plain number, stated by the person. */
import React from 'react';
import type { DesignName } from '../client/toolClient';
import type { KernelElement } from '../client/types';
import { isQuantity } from './model';

export const UNIT_REASON = 'State the unit they are in: a mm read as m would give a false verdict.';

export const needsUnit = (offered: DesignName | undefined, attribute: KernelElement, byId: Map<string, KernelElement>) =>
    offered?.unit === '' && isQuantity(attribute, byId);

export function UnitField({ name, testId, value, onChange }: { name: string; testId: string; value: string; onChange: (unit: string) => void }) {
    return (
        <label className="v2-design-unit"><span>Unit</span>
            <input aria-label={`Unit of ${name}`} data-help-topic="sysml-v2-design" data-testid={testId} placeholder="mm, kg, …" spellCheck={false}
                value={value} onChange={event => onChange(event.target.value)} />
        </label>
    );
}
