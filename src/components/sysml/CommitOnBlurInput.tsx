import React, { useCallback, useEffect, useRef, useState } from 'react';

type Field = HTMLInputElement | HTMLTextAreaElement;

export interface CommitOnBlurInputProps extends Omit<React.InputHTMLAttributes<Field>, 'value' | 'onChange' | 'defaultValue'> {
  /** The model value the field shows when it is not being edited. */
  value: string;
  /** Called once with the edited text on blur or Enter (Ctrl+Enter in a textarea). */
  onCommit: (next: string) => void;
  /** Element or component to render; defaults to a native input. It must forward value, onChange, onBlur, onKeyDown. */
  as?: React.ElementType;
  /** Changing this (for example the selected element id) drops any uncommitted draft. */
  resetKey?: string | number;
}

/**
 * Text field that edits a local draft and writes to the model only on blur or Enter.
 * Escape cancels the draft. After a commit the field shows the model value again, so a
 * commit the model refuses snaps back to the stored value, and an accepted one shows the new value.
 */
export function CommitOnBlurInput({ value, onCommit, as: Component = 'input', resetKey, onBlur, onKeyDown, ...rest }: CommitOnBlurInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const setBoth = useCallback((next: string | null) => { draftRef.current = next; setDraft(next); }, []);

  // A new selection or a changed model value discards the draft.
  useEffect(() => { setBoth(null); }, [value, resetKey, setBoth]);

  const commit = useCallback(() => {
    const pending = draftRef.current;
    setBoth(null);
    if (pending !== null && pending !== value) onCommit(pending);
  }, [onCommit, setBoth, value]);

  const multiline = Component === 'textarea';
  return (
    <Component
      {...rest}
      value={draft ?? value}
      onChange={(event: React.ChangeEvent<Field>) => setBoth(event.target.value)}
      onBlur={(event: React.FocusEvent<Field>) => { commit(); onBlur?.(event as React.FocusEvent<HTMLInputElement>); }}
      onKeyDown={(event: React.KeyboardEvent<Field>) => {
        if (event.key === 'Escape') { setBoth(null); }
        else if (event.key === 'Enter' && (!multiline || event.ctrlKey || event.metaKey)) { event.preventDefault(); commit(); }
        onKeyDown?.(event as React.KeyboardEvent<HTMLInputElement>);
      }}
    />
  );
}
