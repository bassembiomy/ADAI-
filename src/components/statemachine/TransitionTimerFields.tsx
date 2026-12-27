import React from 'react';
import type { TransitionData } from '../../types/sm_types';
import { Input, Label } from '../ui/EngineeringPrimitives';

export interface TransitionTimerFieldsProps {
  transition: Pick<TransitionData, 'afterTicks' | 'temporalOperator' | 'temporalUnit'>;
  onChange: (patch: Pick<Partial<TransitionData>, 'afterTicks' | 'temporalOperator' | 'temporalUnit'>) => void;
  /** Help binding read by the live UI scanner at the call site (the fields carry their own). */
  'data-help-feature'?: string;
  'data-help-source'?: string;
}

const SELECT_CLASS = 'h-8 bg-[#0a0a0a] border border-[#333] rounded px-2 text-sm text-[#e0e0e0]';
const OPERATORS = { after: 'After', before: 'Before', every: 'Every' } as const;
const UNITS = { tick: 'ticks', msec: 'msec', sec: 'sec' } as const;

/** The timer of a transition: operator, number and unit. The defaults (after, ticks) are not stored. */
export const TransitionTimerFields: React.FC<TransitionTimerFieldsProps> = ({ transition, onChange }) => {
  const operator = transition.temporalOperator ?? 'after';
  const unit = transition.temporalUnit ?? 'tick';
  return (
    <div>
      <Label>{`${OPERATORS[operator]} (${UNITS[unit]})`}</Label>
      <div className="flex gap-2 mt-1">
        <select aria-label="Timer operator" data-help-feature="app-transition-afterTicks" data-help-source="src/components/statemachine/TransitionTimerFields.tsx"
          value={operator}
          onChange={(event) => onChange({
            temporalOperator: event.target.value === 'after' ? undefined : event.target.value as 'before' | 'every',
          })}
          className={SELECT_CLASS}
        >
          {Object.entries(OPERATORS).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </select>
        <Input data-help-feature="app-transition-afterTicks" data-help-source="src/components/statemachine/TransitionTimerFields.tsx"
          type="number"
          step={unit === 'sec' ? 'any' : 1}
          value={transition.afterTicks ?? ''}
          onChange={(event) => onChange({
            afterTicks: event.target.value
              ? (unit === 'sec' ? parseFloat(event.target.value) : parseInt(event.target.value, 10))
              : null,
          })}
          placeholder={UNITS[unit].charAt(0).toUpperCase() + UNITS[unit].slice(1)}
          className="min-w-0 flex-1 font-mono"
        />
        <select aria-label="Timer unit" data-help-feature="app-transition-afterTicks" data-help-source="src/components/statemachine/TransitionTimerFields.tsx"
          value={unit}
          onChange={(event) => onChange({
            temporalUnit: event.target.value === 'tick' ? undefined : event.target.value as 'msec' | 'sec',
          })}
          className={SELECT_CLASS}
        >
          {Object.entries(UNITS).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </select>
      </div>
    </div>
  );
};
