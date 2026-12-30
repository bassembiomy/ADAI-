import React, { useId } from 'react';
import type { StateData } from '../../types/sm_types';
import { Button, Label } from '../ui/EngineeringPrimitives';
import { CAPTION, FIELD } from './fieldStyles';

type EventAction = NonNullable<StateData['eventActions']>[number];

export interface EventActionSettingsProps {
  eventActions: StateData['eventActions'];
  /** The names of the chart's events, offered as suggestions. */
  events: readonly string[];
  /** `undefined` when the last row is deleted: the empty list is not stored. */
  onChange: (eventActions: StateData['eventActions']) => void;
  /** Help binding read by the live UI scanner at the call site (the fields carry their own). */
  'data-help-feature'?: string;
  'data-help-source'?: string;
}

const HELP = { 'data-help-feature': 'app-state-eventActions', 'data-help-source': 'src/components/statemachine/EventActionSettings.tsx' };

/** The `on Event:` actions of a state: one row per event with the action text. */
export const EventActionSettings: React.FC<EventActionSettingsProps> = ({ eventActions, events, onChange }) => {
  const id = useId();
  const rows = eventActions ?? [];
  const patch = (at: number, change: Partial<EventAction>) =>
    onChange(rows.map((row, index) => (index === at ? { ...row, ...change } : row)));
  return (
    <div data-help-topic="sm-event-actions" className="space-y-2 p-2 bg-[#1a1a1a] rounded border border-[#333]">
      <div className="flex justify-between items-center">
        <Label>On event</Label>
        <Button {...HELP} size="sm" className="h-5 text-[10px] px-2" onClick={() => onChange([...rows, { signalId: '', action: '' }])}>
          Add event action
        </Button>
      </div>
      <datalist id={`${id}-events`}>
        {events.map((event) => <option key={event} value={event} />)}
      </datalist>
      {rows.map((row, at) => (
        <div key={at} className="space-y-1 border-t border-[#333] pt-1">
          <label className={CAPTION} htmlFor={`${id}-event-${at}`}>{`Event of event action ${at + 1}`}</label>
          <div className="flex gap-1">
            <input {...HELP} id={`${id}-event-${at}`} list={`${id}-events`} value={row.signalId}
              onChange={(event) => patch(at, { signalId: event.target.value })} className={FIELD} />
            <Button {...HELP} size="sm" variant="outline" className="h-6 text-[10px] px-2" aria-label={`Delete event action ${at + 1}`}
              onClick={() => { const next = rows.filter((_, index) => index !== at); onChange(next.length === 0 ? undefined : next); }}>
              Delete
            </Button>
          </div>
          <label className={CAPTION} htmlFor={`${id}-action-${at}`}>{`Action on event ${at + 1}`}</label>
          <input {...HELP} id={`${id}-action-${at}`} value={row.action}
            onChange={(event) => patch(at, { action: event.target.value })} className={FIELD} />
        </div>
      ))}
    </div>
  );
};
