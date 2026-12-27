import { generateMISRACCode } from '../utils/stateMachineCodeGenerator';
import type {
  SmCodegenChart,
  SmCodegenOptions,
  SmCodegenProgress,
  SmCodegenResult,
  SmCodegenWorkerResponse,
} from '../utils/stateMachine/smCodegenWorker';

/** Deep copy of plain data with functions dropped, so the chart can be structured-cloned to the worker. */
const cloneable = (value: unknown, seen = new WeakMap<object, unknown>()): unknown => {
  if (typeof value === 'function') return undefined;
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date || value instanceof Map || value instanceof Set) return value;
  if (seen.has(value)) return seen.get(value);
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) out.push(cloneable(item, seen));
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'function') out[key] = cloneable(item, seen);
  }
  return out;
};

const defaultWorkerFactory = (): Worker | null =>
  typeof Worker === 'undefined'
    ? null
    : new Worker(new URL('../utils/stateMachine/smCodegenWorker.ts', import.meta.url), { type: 'module' });

let nextRequestId = 1;

/** The user stopped the generation; nothing was produced. */
export class SmCodegenCancelledError extends Error {
  constructor() {
    super('Code generation was cancelled.');
    this.name = 'SmCodegenCancelledError';
  }
}

export interface SmCodegenControl {
  /** Whole percent of the work, rising; not called when the generator runs on the main thread. */
  onProgress?: (percent: number) => void;
  /** Aborting ends the worker; the promise then rejects with SmCodegenCancelledError. */
  signal?: AbortSignal;
}

/**
 * generateMISRACCode for Generate C/H, run in a web worker so the editor stays responsive. The result is that of the
 * same call on the main thread. Where no worker can be started (no Worker support, the worker script fails to load)
 * the generator runs on the main thread as before; an error thrown by the generator itself is rethrown as is.
 */
export const generateMISRACCodeOffThread = (
  chart: SmCodegenChart,
  options: SmCodegenOptions = {},
  workerFactory: () => Worker | null = defaultWorkerFactory,
  { onProgress, signal }: SmCodegenControl = {},
): Promise<SmCodegenResult> => {
  const onMainThread = () => generateMISRACCode(chart, options);
  if (signal?.aborted) return Promise.reject(new SmCodegenCancelledError());
  let worker: Worker | null = null;
  try {
    worker = workerFactory();
  } catch {
    worker = null;
  }
  if (worker === null) return Promise.resolve().then(onMainThread);

  const requestId = nextRequestId++;
  return new Promise<SmCodegenResult>((resolve, reject) => {
    const active = worker!;
    let settled = false;
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', cancel);
      active.terminate();
      action();
    };
    const cancel = () => settle(() => reject(new SmCodegenCancelledError()));
    signal?.addEventListener('abort', cancel);
    active.onmessage = (event: MessageEvent<SmCodegenWorkerResponse | SmCodegenProgress>) => {
      const response = event.data;
      if (settled || !response || response.requestId !== requestId) return;
      if ('percent' in response) {
        onProgress?.(response.percent);
        return;
      }
      if (response.ok) {
        settle(() => resolve(response.result));
      } else {
        const error = new Error(response.error.message);
        if (response.error.stack) error.stack = response.error.stack;
        settle(() => reject(error));
      }
    };
    // The worker could not run (script failed to load or crashed): generate on the main thread instead.
    active.onerror = (event: Event) => {
      event.preventDefault?.();
      settle(() => {
        try {
          resolve(onMainThread());
        } catch (error) {
          reject(error);
        }
      });
    };
    try {
      active.postMessage({ requestId, chart: cloneable(chart), options: cloneable(options) });
    } catch {
      settle(() => {
        try {
          resolve(onMainThread());
        } catch (error) {
          reject(error);
        }
      });
    }
  });
};
