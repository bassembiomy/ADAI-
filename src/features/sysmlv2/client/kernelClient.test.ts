import { describe, expect, it } from 'vitest';
import { createKernelClient, KernelError, proxyTransport, type KernelTransport } from './kernelClient';

const transport = (request: KernelTransport['request']): KernelTransport => ({ request, status: async () => ({ state: 'ready' }) });
const kind = async (promise: Promise<unknown>) => promise.then(() => 'resolved', (e: KernelError) => e.kind);

describe('kernel client', () => {
  it('types a refused edit, a missing Java and a plain web server', async () => {
    const refused = createKernelClient(transport(async () => ({ status: 422, body: { error: { code: 'SYNTAX', message: 'no' }, diagnostics: [{ code: 'SYNTAX' }] } })));
    const error = await refused.edit([], { type: 'addFile', path: 'a.sysml' }).catch((e: KernelError) => e) as KernelError;
    expect([error.kind, error.code, error.diagnostics.length]).toEqual(['refused', 'SYNTAX', 1]);

    const noJava = createKernelClient(transport(async () => ({ status: 0, body: null, unavailable: { reason: 'java-missing', message: 'x' } })));
    expect(await kind(noJava.health())).toBe('java-missing');
    expect(noJava.getStatus()).toMatchObject({ state: 'unavailable', reason: 'java-missing' });

    const web = createKernelClient(proxyTransport(async () => new Response('<html></html>')));
    expect(await kind(web.analyze([]))).toBe('unavailable');
    expect(await web.refreshStatus()).toMatchObject({ state: 'unavailable', reason: 'no-host' });
  });

  it('cancels a stale analyze', async () => {
    const pending: ((value: any) => void)[] = [];
    const client = createKernelClient(transport(() => new Promise(resolve => pending.push(resolve))));
    const first = kind(client.analyze([]));
    const second = client.analyze([]);
    pending.forEach(resolve => resolve({ status: 200, body: { elements: [], diagnostics: [] } }));
    expect(await first).toBe('cancelled');
    await expect(second).resolves.toEqual({ elements: [], diagnostics: [] });
  });

  it('follows the Link header of a page', async () => {
    const paths: string[] = [];
    const client = createKernelClient(transport(async (_method, path) => {
      paths.push(path);
      return { status: 200, body: [], link: '<http://x/projects?page%5Bafter%5D=abc&page%5Bsize%5D=1>; rel="next"' };
    }));
    expect((await client.listProjects({ size: 1 })).next).toBe('abc');
    expect(paths[0]).toBe('/projects?page%5Bsize%5D=1');
  });
});
