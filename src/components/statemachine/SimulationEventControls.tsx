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

const eventLabel = (event: SimulationEventControlItem) => (event.kind === 'call' ? `${event.sourceName}()` : event.sourceName);

/** One compact control for the SM_EVT_* events of the chart: an event select plus one Raise button (fixed width, any event count). */
export const SimulationEventControls: React.FC<SimulationEventControlsProps> = ({ events, disabled, onRaise }) => {
  const [selected, setSelected] = React.useState<string>('');
  if (events.length === 0) return null;
  const current = events.some((event) => event.enumName === selected) ? selected : events[0].enumName;
  return (
    <div role="group" aria-label="Simulation events" className="flex items-center gap-1 shrink-0">
      <select
        aria-label="Event to raise"
        title={`Event to raise: ${current}`}
        data-help-feature="app-simulation-events"
        data-help-source="src/App.tsx"
        disabled={disabled}
        value={current}
        onChange={(e) => setSelected(e.target.value)}
        className="h-7 w-28 text-xs rounded bg-[var(--surface-panel)] text-[var(--text-secondary)] border border-[var(--border-color,transparent)] disabled:opacity-50"
      >
        {events.map((event) => (
          <option key={event.enumName} value={event.enumName} title={event.enumName}>{eventLabel(event)}</option>
        ))}
      </select>
      <button
        type="button"
        data-help-feature="app-simulation-events"
        data-help-source="src/App.tsx"
        disabled={disabled}
        title={`Raise event ${current}`}
        onClick={() => onRaise(current)}
        className="h-7 px-2 text-xs rounded text-[var(--text-secondary)] hover:text-[#f97316] hover:bg-[var(--surface-panel)] whitespace-nowrap transition-colors disabled:opacity-50"
      >
        Raise
      </button>
    </div>
  );
};

/** Same fixed box as SimulationEventControls, disabled: the app shows it while the chart has no events so the toolbar never shifts. */
export const SimulationEventControlsPlaceholder: React.FC = () => (
  <div role="group" aria-label="Simulation events (none)" className="flex items-center gap-1 shrink-0">
    <select
      aria-label="Event to raise"
      title="No events in this chart"
      data-help-feature="app-simulation-events"
      data-help-source="src/App.tsx"
      disabled
      value=""
      onChange={() => undefined}
      className="h-7 w-28 text-xs rounded bg-[var(--surface-panel)] text-[var(--text-secondary)] border border-[var(--border-color,transparent)] disabled:opacity-50"
    >
      <option value="">No events</option>
    </select>
    <button
      type="button"
      data-help-feature="app-simulation-events"
      data-help-source="src/App.tsx"
      disabled
      title="No events to raise"
      className="h-7 px-2 text-xs rounded text-[var(--text-secondary)] whitespace-nowrap disabled:opacity-50"
    >
      Raise
    </button>
  </div>
);
