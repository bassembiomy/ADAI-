import React from 'react';

export interface SimulationEventControlItem {
  enumName: string;
  kind: 'signal' | 'call';
  sourceName: string;
}

export interface SimulationEventControlsProps {
  events: readonly SimulationEventControlItem[];
  disabled?: boolean;
  onRaise: (enumName: string) => void;
  'data-help-feature'?: string;
  'data-help-source'?: string;
}

/** One button per signal / call event of the chart (the SM_EVT_* events of the generated code). */
export const SimulationEventControls: React.FC<SimulationEventControlsProps> = ({ events, disabled, onRaise }) => {
  if (events.length === 0) return null;
  return (
    <div role="group" aria-label="Simulation events" className="flex items-center gap-1">
      {events.map((event) => (
        <button
          key={event.enumName}
          type="button"
          data-help-feature="app-simulation-events"
          data-help-source="src/App.tsx"
          disabled={disabled}
          title={`Raise event ${event.enumName}`}
          onClick={() => onRaise(event.enumName)}
          className="h-7 px-2 text-xs rounded text-[var(--text-secondary)] hover:text-[#f97316] hover:bg-[var(--surface-panel)] whitespace-nowrap transition-colors disabled:opacity-50"
        >
          {event.kind === 'call' ? `${event.sourceName}()` : event.sourceName}
        </button>
      ))}
    </div>
  );
};
