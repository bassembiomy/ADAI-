/**
 * Web worker for Generate C/H: runs generateMISRACCode off the page's main thread. Planning the generated unit tests
 * drives the reference interpreter through every transition, which takes minutes on a 250-state chart and would
 * otherwise freeze the editor for that long. The result is the same call's result, structured-cloned back.
 */
import { generateMISRACCode } from '../stateMachineCodeGenerator';

export type SmCodegenChart = Parameters<typeof generateMISRACCode>[0];
export type SmCodegenOptions = NonNullable<Parameters<typeof generateMISRACCode>[1]>;
export type SmCodegenResult = ReturnType<typeof generateMISRACCode>;

export interface SmCodegenWorkerRequest {
  requestId: number;
  chart: SmCodegenChart;
  options: SmCodegenOptions;
}

export type SmCodegenWorkerResponse =
  | { requestId: number; ok: true; result: SmCodegenResult }
  | { requestId: number; ok: false; error: { message: string; stack?: string } };

export const handleSmCodegenRequest = (request: SmCodegenWorkerRequest): SmCodegenWorkerResponse => {
  try {
    return { requestId: request.requestId, ok: true, result: generateMISRACCode(request.chart, request.options) };
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    return { requestId: request.requestId, ok: false, error: { message: err.message, stack: err.stack } };
  }
};

if (typeof self !== 'undefined' && typeof (self as { postMessage?: unknown }).postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = (event: MessageEvent<SmCodegenWorkerRequest>) => {
    if (!event.data || typeof event.data.requestId !== 'number') return;
    (self as unknown as Worker).postMessage(handleSmCodegenRequest(event.data));
  };
}
