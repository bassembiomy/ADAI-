/** A text input that sends on Enter or when it is left, and takes the typed text back on Escape. */
import React, { useEffect, useRef } from 'react';
import { useText } from './fields';

export function TextBox({ value, onCommit, testId, label, multiline, disabled, placeholder, selected }: {
    value: string;
    onCommit: (text: string) => unknown;
    testId?: string;
    /** For an input that has no label of its own around it. */
    label?: string;
    multiline?: boolean;
    disabled?: boolean;
    placeholder?: string;
    /** Takes the focus with its text marked, ready to be typed over. */
    selected?: boolean;
}) {
    const text = useText(value, onCommit);
    const input = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
    useEffect(() => { if (selected) { input.current?.focus(); input.current?.select(); } }, []);
    const props = {
        ref: input, 'data-testid': testId, 'aria-label': label, value: text.draft, disabled, placeholder, spellCheck: multiline, autoComplete: 'off',
        onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => text.type(event.target.value),
        onBlur: () => text.commit(),
        onKeyDown: (event: React.KeyboardEvent) => {
            if (event.key === 'Enter' && !multiline) text.commit(undefined, true);
            if (event.key === 'Escape' && text.reset()) { event.preventDefault(); event.stopPropagation(); }
        },
    };
    return (
        <span data-help-topic="sysml-v2" className="v2-box">
            {multiline ? <textarea {...props} /> : <input {...props} />}
        </span>
    );
}
