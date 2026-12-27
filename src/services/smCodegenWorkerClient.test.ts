import { describe, expect, it } from 'vitest';
import { generateMISRACCode } from '../utils/stateMachineCodeGenerator';
import { flatOrFixture, hybridXBridgesFixture } from '../utils/stateMachine/smFixtures';
import { handleSmCodegenRequest, type SmCodegenChart } from '../utils/stateMachine/smCodegenWorker';
import { generateMISRACCodeOffThread, SmCodegenCancelledError } from './smCodegenWorkerClient';

/** Stand-in for a module worker: structured-clones the message (as postMessage does) and runs the worker handler. */
class FakeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  terminated = false;
  constructor(private readonly mode: 'run' | 'fail-to-load' = 'run') {}
  postMessage(message: unknown) {
    const copy = structuredClone(message) as Parameters<typeof handleSmCodegenRequest>[0];
    setTimeout(() => {
      if (this.terminated) return;
      if (this.mode === 'fail-to-load') {
        this.onerror?.(new Event('error'));
        return;
      }
      this.onmessage?.({ data: structuredClone(handleSmCodegenRequest(copy,
        (progress) => this.onmessage?.({ data: structuredClone(progress) } as MessageEvent))) } as MessageEvent);
    }, 0);
  }
  terminate() { this.terminated = true; }
}

const comparable = (result: ReturnType<typeof generateMISRACCode>) => ({
  files: result.files,
  errors: result.errors.map(({ type, message, source, elementId }) => ({ type, message, source, elementId })),
  warnings: result.warnings,
});

describe('generateMISRACCodeOffThread (Generate C/H in a web worker)', () => {
  it('returns what generateMISRACCode returns on the main thread, and ends the worker', async () => {
    const chart = hybridXBridgesFixture() as never as SmCodegenChart;
    const options = { signalNames: new Map([['sig_1', 'Go']]), operationSignatures: ['reset()'] };
    let worker: FakeWorker | undefined;
    const result = await generateMISRACCodeOffThread(chart, options, () => (worker = new FakeWorker()) as never);
    expect(comparable(result)).toEqual(comparable(generateMISRACCode(chart, options)));
    expect(result.errors.every((error) => error.timestamp instanceof Date)).toBe(true);
    expect(worker!.terminated).toBe(true);
  });

  it('a chart carrying functions (editor callbacks) is still sent; the functions are dropped', async () => {
    const chart = { ...(flatOrFixture() as never as SmCodegenChart), onChange: () => {} } as SmCodegenChart;
    const result = await generateMISRACCodeOffThread(chart, {}, () => new FakeWorker() as never);
    expect(comparable(result)).toEqual(comparable(generateMISRACCode(flatOrFixture() as never)));
  });

  it('an error thrown by the generator reaches the caller as an error, without a second run on the main thread', async () => {
    const chart = { ...(flatOrFixture() as never as SmCodegenChart), states: null } as never as SmCodegenChart;
    let mainThreadError: unknown;
    try { generateMISRACCode(chart); } catch (error) { mainThreadError = error; }
    expect(mainThreadError).toBeInstanceOf(Error);
    await expect(generateMISRACCodeOffThread(chart, {}, () => new FakeWorker() as never))
      .rejects.toThrow((mainThreadError as Error).message);
  });

  it.each([
    ['no Worker support', () => null],
    ['the worker cannot be constructed', () => { throw new Error('blocked'); }],
    ['the worker script fails to load', () => new FakeWorker('fail-to-load') as never],
  ])('generates on the main thread when %s', async (_case, factory) => {
    const chart = flatOrFixture() as never as SmCodegenChart;
    const result = await generateMISRACCodeOffThread(chart, {}, factory as never);
    expect(comparable(result)).toEqual(comparable(generateMISRACCode(chart)));
  });

  it('does not block the caller: the promise settles after the current task', async () => {
    const order: string[] = [];
    const pending = generateMISRACCodeOffThread(flatOrFixture() as never, {}, () => new FakeWorker() as never)
      .then(() => order.push('generated'));
    order.push('caller continues');
    await pending;
    expect(order).toEqual(['caller continues', 'generated']);
  });

  it('reports whole percents, each once and rising, before the result', async () => {
    const percents: number[] = [];
    await generateMISRACCodeOffThread(hybridXBridgesFixture() as never, {}, () => new FakeWorker() as never, { onProgress: (percent) => percents.push(percent) });
    expect(percents.length).toBeGreaterThan(1);
    percents.forEach((percent, index) => {
      expect(Number.isInteger(percent)).toBe(true);
      expect(percent).toBeGreaterThan(percents[index - 1] ?? 0);
    });
    expect(percents[percents.length - 1]).toBeLessThan(100);
  });

  it('cancelling ends the worker, rejects, and does not generate on the main thread', async () => {
    const abort = new AbortController();
    let worker: FakeWorker | undefined;
    const pending = generateMISRACCodeOffThread(flatOrFixture() as never, {}, () => (worker = new FakeWorker()) as never, { signal: abort.signal });
    abort.abort();
    await expect(pending).rejects.toBeInstanceOf(SmCodegenCancelledError);
    expect(worker!.terminated).toBe(true);
    await expect(generateMISRACCodeOffThread(flatOrFixture() as never, {}, () => { throw new Error('not asked for'); }, { signal: abort.signal }))
      .rejects.toBeInstanceOf(SmCodegenCancelledError);
  });
});
