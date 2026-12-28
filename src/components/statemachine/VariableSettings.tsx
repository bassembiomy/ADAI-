/**
 * Data settings of one variable in the Variables sidebar: type (built-in or enumeration) and scope are always shown,
 * the rest (overflow policy, range, unit, description) is folded so that a long list stays short.
 */
import React, { useState } from 'react';
import type { EnumTypeDef, VariableDef, VariableOverflowPolicy, VariableScope, VariableType } from '../../types/sm_types';
import { isCalibration } from '../../utils/stateMachine/smData';
import { canHaveFraction, fixedDescription, fractionOf, isValidFraction } from '../../utils/stateMachine/smFixedPoint';
import { scopeOptions, type InitialBase } from '../../utils/stateMachine/smDataEdits';
import { ArraySettings } from './ArraySettings';
import { CAPTION, FIELD } from './fieldStyles';

export { CAPTION, FIELD };

/** A number field that keeps what is typed until it reads as a number (or is emptied). */
export const NumberField = ({ label, value, onCommit, integer = false, placeholder, disabled }: {
  label: string; value: number | undefined; onCommit: (value: number | undefined) => void; integer?: boolean; placeholder?: string;
  disabled?: boolean;
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input data-help-topic="sm-data"
      type="text"
      inputMode="decimal"
      aria-label={label}
      placeholder={placeholder}
      disabled={disabled}
      className={`${FIELD} disabled:opacity-40`}
      value={draft ?? (value === undefined ? '' : String(value))}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const parsed = Number(text);
        if (text.trim() === '') onCommit(undefined);
        else if (Number.isFinite(parsed) && (!integer || Number.isInteger(parsed))) onCommit(parsed);
      }}
      onBlur={() => setDraft(null)}
    />
  );
};

/** The fixdt type of fixed-point data, with what it can tell apart and hold. */
export const FixedPointNote = ({ data }: { data: { type: VariableType; fractionLength?: number; enumType?: string } }) => {
  if (fractionOf(data) === 0 || !canHaveFraction(data.type, data.enumType)) return null;
  const { name, resolution, range } = fixedDescription(data.type, fractionOf(data));
  return (
    <p className="col-span-full min-w-0 break-words text-[9px] font-mono text-[#888]">
      <span className="block text-[#e0e0e0]">{name}</span>
      <span className="block">{`resolution ${resolution}`}</span>
      <span className="block">{`range ${range}`}</span>
    </p>
  );
};

interface Props {
  variable: VariableDef;
  enumTypes: readonly EnumTypeDef[];
  builtInTypes: readonly string[];
  onTypeChange: (choice: string) => void;
  onSetting: (key: 'scope' | 'minimum' | 'maximum' | 'unit' | 'description' | 'fractionLength', value: string | number | undefined) => void;
  onOverflowChange: (policy: VariableOverflowPolicy) => void;
  onSize: (size: number[] | undefined, base: InitialBase) => void;
  onInitialValue: (value: string) => void;
  /** The simulation is running: size and initial values stay as they are. */
  disabled?: boolean;
}

export const VariableSettings = ({ variable, enumTypes, builtInTypes, onTypeChange, onSetting, onOverflowChange, onSize, onInitialValue, disabled }: Props) => {
  const [open, setOpen] = useState(false);
  const numeric = variable.type !== 'bool' && variable.enumType === undefined;
  return (
    <div data-help-topic="sm-data" className="space-y-1.5 min-w-0">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6.5rem),1fr))] gap-1.5">
        <select data-help-feature="app-variable-type" data-help-source="src/App.tsx"
          aria-label={`Type of ${variable.name}`}
          value={variable.enumType ?? variable.type}
          onChange={(event) => onTypeChange(event.target.value)}
          className={FIELD}
        >
          {builtInTypes.map((type) => <option key={type} value={type}>{type}</option>)}
          {enumTypes.map((type) => <option key={`enum:${type.name}`} value={type.name}>{type.name}</option>)}
        </select>
        <select
          aria-label={`Scope of ${variable.name}`}
          value={variable.scope ?? 'local'}
          onChange={(event) => onSetting('scope', event.target.value === 'local' ? undefined : event.target.value as VariableScope)}
          className={FIELD}
        >
          {scopeOptions.map((scope) => <option key={scope} value={scope}>{scope}</option>)}
        </select>
      </div>
      <button type="button"
        aria-label={`Details of ${variable.name}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="text-[9px] font-bold uppercase text-[#888] hover:text-[#f97316]"
      >
        {open ? 'Hide details' : 'Details'}
      </button>
      {open && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6.5rem),1fr))] gap-1.5">
          <label className="min-w-0">
            <span className={CAPTION}>Overflow</span>
            <select data-help-feature="app-variable-overflow" data-help-source="src/App.tsx"
              value={variable.overflowPolicy ?? 'saturate'}
              onChange={(event) => onOverflowChange(event.target.value as VariableOverflowPolicy)}
              className={FIELD}
            >
              <option value="saturate">saturate</option>
              <option value="error">error</option>
            </select>
          </label>
          {numeric && !isCalibration(variable) && <p className="text-[9px] text-[#888] self-end">A value outside the range latches a fault.</p>}
          <div className="min-w-0">
            <span className={CAPTION} aria-hidden="true">Fraction length</span>
            <NumberField label="Fraction length" integer placeholder="0" value={variable.fractionLength}
              disabled={disabled || !canHaveFraction(variable.type, variable.enumType)}
              onCommit={(value) => { if (isValidFraction(value)) onSetting('fractionLength', value); }} />
          </div>
          <FixedPointNote data={variable} />
          {numeric && (['minimum', 'maximum'] as const).map((key) => (
            <div key={key} className="min-w-0">
              <span className={CAPTION} aria-hidden="true">{key === 'minimum' ? 'Minimum' : 'Maximum'}</span>
              <NumberField label={key === 'minimum' ? 'Minimum' : 'Maximum'} value={variable[key]} onCommit={(value) => onSetting(key, value)} />
            </div>
          ))}
          <label className="min-w-0">
            <span className={CAPTION}>Unit</span>
            <input className={FIELD} value={variable.unit ?? ''} onChange={(event) => onSetting('unit', event.target.value)} />
          </label>
          {variable.enumType === undefined && (
            <ArraySettings variable={variable} onSize={onSize} onInitialValue={onInitialValue} disabled={disabled} />
          )}
          <label className="min-w-0 col-span-full">
            <span className={CAPTION}>Description</span>
            <input className={FIELD} value={variable.description ?? ''} onChange={(event) => onSetting('description', event.target.value)} />
          </label>
        </div>
      )}
    </div>
  );
};

/** The literals of an enumeration as a select; a value that is no literal is shown as its number. */
export const LiteralSelect = ({ type, value, onChange, disabled, helpFeature, className }: {
  type: EnumTypeDef; value: string; onChange: (value: string) => void; disabled?: boolean; helpFeature: string; className?: string;
}) => (
  <select data-help-feature={helpFeature} data-help-source="src/App.tsx" className={`${FIELD} ${className ?? ''}`}
    aria-label={helpFeature === 'app-variable-live' ? 'Current value' : 'Initial value'}
    value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
    {type.literals.some((literal) => `${type.name}.${literal.name}` === value) ? null : <option value={value}>{value}</option>}
    {type.literals.map((literal) => <option key={literal.name} value={`${type.name}.${literal.name}`}>{literal.name}</option>)}
  </select>
);
