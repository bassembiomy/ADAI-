/**
 * Web worker for Generate C/H: runs generateMISRACCode off the page's main thread. Planning the generated unit tests
 * drives the reference interpreter through every transition, which can take a minute on a chart of hundreds of states or
 * with X-Bridges diagrams and would otherwise freeze the editor for that long. The result is the same call's result,
 * structured-cloned back; before it, the finished share is posted whenever another percent is done.
 */
import { generateMISRACCode } from '../stateMachineCodeGenerator';

export type SmCodegenChart = Parameters<typeof generateMISRACCode>[0];
export type SmCodegenOptions = NonNullable<Parameters<typeof generateMISRACCode>[1]>;
export type SmCodegenResult = ReturnType<typeof generateMISRACCode>;

export interface SmCodegenWorkerRequest {
  requestId: number;
  chart: SmCodegenChart;
  options: Omit<SmCodegenOptions, 'onProgress'>;
}

export interface SmCodegenProgress {
  requestId: number;
  /** Whole percent, 1 to 99, rising. */
  percent: number;
}

export type SmCodegenWorkerResponse =
  | { requestId: number; ok: true; result: SmCodegenResult }
  | { requestId: number; ok: false; error: { message: string; stack?: string } };

export const handleSmCodegenRequest = (
  request: SmCodegenWorkerRequest,
  post: (progress: SmCodegenProgress) => void = () => undefined,
): SmCodegenWorkerResponse => {
  let percent = 0;
  const onProgress = (share: number): void => {
    const reached = Math.min(99, Math.floor(share * 100));
    if (reached <= percent) return;
    percent = reached;
    post({ requestId: request.requestId, percent });
  };
  try {
    return { requestId: request.requestId, ok: true, result: generateMISRACCode(request.chart, { ...request.options, onProgress }) };
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    return { requestId: request.requestId, ok: false, error: { message: err.message, stack: err.stack } };
  }
};

if (typeof self !== 'undefined' && typeof (self as { postMessage?: unknown }).postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = (event: MessageEvent<SmCodegenWorkerRequest>) => {
    if (!event.data || typeof event.data.requestId !== 'number') return;
    const post = (message: unknown): void => (self as unknown as Worker).postMessage(message);
    post(handleSmCodegenRequest(event.data, post));
  };
}
