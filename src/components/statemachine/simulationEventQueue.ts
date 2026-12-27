import { createAppSimulationSession, listAppSimulationEvents } from '../../utils/stateMachine/smAppAdapter';

export interface ChartSimulationEvent {
  enumName: string;
  kind: 'signal' | 'call';
  sourceName: string;
}

export interface SimulationEventQueue {
  /** Events to dispatch now, in order. Running: queued (returns []). Paused: older pending events, then enumName. */
  raise(enumName: string, running: boolean): string[];
  takeBeforeTick(): string[];
  pause(): string[];
  start(): void;
  reset(): void;
  pending(): readonly string[];
}

export const createSimulationEventQueue = (): SimulationEventQueue => {
  let queue: string[] = [];
  const drain = (): string[] => {
    const taken = queue;
    queue = [];
    return taken;
  };
  return {
    raise(enumName, running) {
      if (running) {
        queue.push(enumName);
        return [];
      }
      return [...drain(), enumName];
    },
    takeBeforeTick: drain,
    pause: drain,
    start() { queue = []; },
    reset() { queue = []; },
    pending: () => [...queue],
  };
};

/** Event list of a chart without keeping a simulation session; [] when the chart has no signal/call triggers. */
export const listChartSimulationEvents = (
  model: unknown,
  options: { signalNames?: ReadonlyMap<string, string> } = {},
): ChartSimulationEvent[] => {
  try {
    const clone = JSON.parse(JSON.stringify(model));
    const session = createAppSimulationSession(
      clone,
      undefined,
      options.signalNames === undefined ? undefined : { signalNames: options.signalNames },
    );
    return [...listAppSimulationEvents(session)];
  } catch {
    return [];
  }
};
