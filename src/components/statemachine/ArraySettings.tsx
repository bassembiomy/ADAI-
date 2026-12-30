/** Size and initial values of an array, in the details of a variable: a grid, or one text field when it is large. */
import React, { useRef, useState } from 'react';
import type { VariableDef } from '../../types/sm_types';
import {
  MAX_ARRAY_ELEMENTS, MAX_GRID_ELEMENTS, elementCount, elementSuffix, initialTexts, parseArrayInitial, parseSizeText, sizeText,
} from '../../utils/stateMachine/smArrays';
import { entryType } from '../../utils/stateMachine/smFixedPoint';
import { withElement, type InitialBase } from '../../utils/stateMachine/smDataEdits';
import { CAPTION, FIELD } from './fieldStyles';

/** A text field that keeps what is typed until it can be stored. */
const DraftField = ({ label, value, accepts, onCommit, disabled, placeholder, onStart }: {
  label: string; value: string; accepts: (text: string) => boolean; onCommit: (text: string) => void;
  disabled?: boolean; placeholder?: string; onStart?: () => void;
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const invalid = draft !== null && !accepts(draft);
  return (
    <input data-help-topic="sm-arrays"
      type="text"
      aria-label={label}
      aria-invalid={invalid}
      placeholder={placeholder}
      title={label}
      disabled={disabled}
      className={`${FIELD} ${invalid ? 'border-[#f97316]' : ''}`}
      value={draft ?? value}
      onFocus={onStart}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        if (accepts(text)) onCommit(text);
      }}
      onBlur={() => setDraft(null)}
    />
  );
};

interface Props {
  variable: VariableDef;
  onSize: (size: number[] | undefined, base: InitialBase) => void;
  onInitialValue: (value: string) => void;
  disabled?: boolean;
}

export const ArraySettings = ({ variable, onSize, onInitialValue, disabled }: Props) => {
  // Typing a size passes through other sizes ('1' on the way to '12'): elements are taken from before the edit.
  const base = useRef<InitialBase | null>(null);
  const { size } = variable;
  const count = size === undefined ? 0 : elementCount(size);
  const element = (text: string): boolean => parseArrayInitial(text, [1], entryType(variable)) !== null && !text.includes('[');
  const texts = size === undefined || count > MAX_GRID_ELEMENTS ? [] : initialTexts(variable.initialValue, size);
  return (
    <div className="col-span-full min-w-0 space-y-1">
      <div className="min-w-0">
        <span className={CAPTION} aria-hidden="true">Size</span>
        <DraftField
          label="Size"
          value={sizeText(variable)}
          placeholder="scalar, 4 or 2, 3"
          disabled={disabled}
          accepts={(text) => parseSizeText(text) !== null}
          onStart={() => { base.current = { initialValue: variable.initialValue, size: variable.size }; }}
          onCommit={(text) => onSize(parseSizeText(text) ?? undefined, base.current ?? variable)}
        />
        <p className="text-[9px] text-[#888]">Rows and columns, at most {MAX_ARRAY_ELEMENTS} elements.</p>
      </div>
      {size !== undefined && count > MAX_GRID_ELEMENTS && (
        <div className="min-w-0">
          <span className={CAPTION} aria-hidden="true">Initial values</span>
          <DraftField
            label={`Initial value of ${variable.name}`}
            value={variable.initialValue}
            placeholder="0, [1 2 3] or [1 2; 3 4]"
            disabled={disabled}
            accepts={(text) => parseArrayInitial(text, size, entryType(variable)) !== null}
            onCommit={onInitialValue}
          />
        </div>
      )}
      {size !== undefined && count <= MAX_GRID_ELEMENTS && (
        <div className="max-h-40 max-w-full overflow-auto">
          <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${size.length === 1 ? 4 : size[1]}, minmax(2.5rem, 1fr))` }}>
            {texts.map((text, at) => (
              <DraftField
                key={`${size.join('x')}:${at}`}
                label={`Initial value of ${variable.name}${elementSuffix(size, at)}`}
                value={text}
                disabled={disabled}
                accepts={element}
                onCommit={(next) => onInitialValue(withElement(variable, at, next.trim()))}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
