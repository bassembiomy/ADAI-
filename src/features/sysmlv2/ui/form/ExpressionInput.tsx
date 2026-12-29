/** One expression. Stub: a plain text field until the builder work package adds prediction, live check and Build. */
import React from 'react';
import type { ChoiceTarget, FormField } from '../../client/types';
import type { ModelStore } from '../store';
import { TextBox } from './TextBox';

export interface ExpressionInputProps {
    store: ModelStore;
    target: ChoiceTarget;
    /** The form field it is, or is part of. */
    field: string;
    label: string;
    testId: string;
    value: string;
    onCommit: (text: string) => unknown;
    expects?: string;
    place?: FormField['place'];
    disabled?: boolean;
    /** The value of `field` with this text in it, when the text is only a part of it. */
    toValue?: (text: string) => unknown;
}

export function ExpressionInput({ label, testId, value, onCommit, disabled }: ExpressionInputProps) {
    return (
        <label data-help-topic="sysml-v2" className="v2-field">
            <span>{label}</span>
            <TextBox testId={testId} value={value} disabled={disabled} onCommit={onCommit} />
        </label>
    );
}
