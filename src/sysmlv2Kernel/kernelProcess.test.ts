import { EventEmitter } from 'node:events';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { isTrustedKernelRequest, sysmlv2Kernel } from '../../vite-plugins/sysmlv2Kernel';

const { createKernelHost, findJava, requestError } = createRequire(import.meta.url)('./kernelProcess.cjs');
const { registerSysmlv2Ipc, isTrustedPage } = createRequire(import.meta.url)('./ipc.cjs');

const fakeChild = () => Object.assign(new EventEmitter(), {
  stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
});
const hostWith = (options: Record<string, unknown>) => createKernelHost({
  appRoot: '/app', dataDir: path.join(process.env.TMPDIR || '/tmp', 'adia-kernel-host-test'), env: { PATH: '/usr/bin' }, exists: () => true, ...options,
});

describe('kernel request rules', () => {
  it('allows only the two API roots and known methods', () => {
    for (const ok of ['/adia/v1/health', '/projects', '/projects/p1/commits?page%5Bsize%5D=5', '/adia/v1/library?parentId=a%2Fb']) {
      expect(requestError('GET', ok), ok).toBeNull();
    }
    for (const bad of ['/', '/adia/v2/health', '/projectsx', 'http://evil/adia/v1/x', '//evil/adia/v1/x', '/adia/v1/../x',
      '/projects/%2e%2e/x', '/projects/a%2fb', '/adia/v1/a b', '/adia/v1/a\r\nX: y', '/adia/v1\\x', '/adia/v1/x#y']) {
      expect(requestError('GET', bad), bad).not.toBeNull();
    }
    expect(requestError('TRACE', '/adia/v1/health')).not.toBeNull();
  });

  it('refuses an oversized body without starting anything', async () => {
    const spawn = vi.fn();
    const reply = await hostWith({ spawn }).request({ method: 'POST', path: '/adia/v1/analyze', body: 'x'.repeat(33 * 1024 * 1024) });
    expect(reply.status).toBe(413);
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('finding Java and the kernel', () => {
  it('prefers the packaged runtime, then ADIA_JAVA_HOME, JAVA_HOME, PATH', () => {
    const env = { ADIA_JAVA_HOME: '/a', JAVA_HOME: '/j', PATH: 'relative:/p' };
    const only = (...present: string[]) => findJava({ resourcesPath: '/res', env, platform: 'linux', exists: (f: string) => present.includes(f) });
    const all = ['/res/sysmlv2-runtime/bin/java', '/a/bin/java', '/j/bin/java', '/p/java', 'relative/java'];
    expect(only(...all)).toBe(all[0]);
    expect(only(...all.slice(1))).toBe('/a/bin/java');
    expect(only(...all.slice(2))).toBe('/j/bin/java');
    expect(only(...all.slice(3))).toBe('/p/java');
    expect(only('relative/java')).toBeNull();
  });

  it('reports missing Java and a missing jar, and never answers for the kernel', async () => {
    const spawn = vi.fn();
    const noJava = hostWith({ spawn, exists: (f: string) => f.endsWith('.jar') });
    expect((await noJava.request({ method: 'GET', path: '/adia/v1/health' })).unavailable.reason).toBe('java-missing');
    const noJar = hostWith({ spawn, exists: () => false });
    expect((await noJar.request({ method: 'GET', path: '/adia/v1/health' })).unavailable.reason).toBe('kernel-missing');
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('kernel process', () => {
  it('passes the token by environment only, becomes ready, and stops by closing stdin', async () => {
    const child = fakeChild();
    const spawn = vi.fn(() => child);
    const host = hostWith({ spawn });
    const started = host.start();
    child.stdout.write('noise\n{"event":"ready","port":4321,"version":"1"}\n');
    expect(await started).toEqual({ state: 'ready', version: '1' });
    const [, args, options] = spawn.mock.calls[0] as unknown as [string, string[], any];
    expect(options.shell).toBe(false);
    expect(options.env.ADIA_KERNEL_TOKEN).toHaveLength(64);
    expect(args.join(' ')).not.toContain(options.env.ADIA_KERNEL_TOKEN);
    host.stop();
    expect(child.stdin.writableEnded).toBe(true);
    child.emit('exit', 0);
  });

  it('restarts at most three times', async () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    const spawn = vi.fn(() => {
      const child = fakeChild();
      children.push(child);
      queueMicrotask(() => child.stdout.write('{"event":"ready","port":1,"version":"1"}\n'));
      return child;
    });
    const host = hostWith({ spawn, backoffMs: 1 });
    await host.start();
    for (let i = 0; i < 4; i++) {
      children[i].emit('exit', 1);
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    expect(spawn).toHaveBeenCalledTimes(4);
    expect(host.status()).toMatchObject({ state: 'unavailable', reason: 'crashed', restarts: 3 });
  });

  it('starts again on Retry, with the backoff and the limit reset', async () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    const spawn = vi.fn(() => {
      const child = fakeChild();
      children.push(child);
      queueMicrotask(() => child.stdout.write('{"event":"ready","port":1,"version":"1"}\n'));
      return child;
    });
    const host = hostWith({ spawn, backoffMs: 1, maxRestarts: 1 });
    await host.start();
    for (let i = 0; i < 2; i++) {
      children[i].emit('exit', 1);
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    expect(host.status()).toMatchObject({ state: 'unavailable', reason: 'crashed' });
    host.status({ retry: true });
    expect(await host.start()).toMatchObject({ state: 'ready' });
    expect(host.status()).toMatchObject({ state: 'ready', restarts: 2 });
    // A kernel that is up but not answering is replaced too.
    host.status({ retry: true });
    await host.start();
    expect(children[2].kill).toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(4);
    children[3].emit('exit', 1);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(spawn).toHaveBeenCalledTimes(5);
  });

  it('shows a crash in the status after the restart succeeded', async () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    const host = hostWith({
      backoffMs: 1,
      spawn: () => {
        const child = fakeChild();
        children.push(child);
        queueMicrotask(() => child.stdout.write('{"event":"ready","port":1,"version":"1"}\n'));
        return child;
      },
    });
    await host.start();
    expect(host.status()).toEqual({ state: 'ready', version: '1' });
    children[0].emit('exit', 137);
    expect(host.status()).toMatchObject({ state: 'starting', restarts: 1, lastCrash: 'exit code 137' });
    await host.start();
    expect(host.status()).toMatchObject({ state: 'ready', restarts: 1 });
  });

  it('gives up on a request the kernel does not answer in time', async () => {
    const silent = http.createServer(() => {});
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as { port: number };
    const child = fakeChild();
    const host = hostWith({ requestTimeoutMs: 50, spawn: () => {
      queueMicrotask(() => child.stdout.write(`{"event":"ready","port":${port},"version":"1"}\n`));
      return child;
    } });
    const reply = await host.request({ method: 'GET', path: '/adia/v1/health' });
    expect(reply).toMatchObject({ status: 504, body: { error: { code: 'TIMEOUT' } } });
    silent.closeAllConnections();
    silent.close();
  });

  it('times out a kernel that never says ready', async () => {
    const host = hostWith({ spawn: () => fakeChild(), readyTimeoutMs: 10 });
    expect(await host.start()).toMatchObject({ state: 'unavailable', reason: 'start-failed' });
  });
});

describe('development proxy', () => {
  const request = (remoteAddress: string, headers: Record<string, string>) => ({ socket: { remoteAddress }, headers }) as any;
  it('serves loopback, same-origin requests only', () => {
    const own = { host: '127.0.0.1:3000' };
    expect(isTrustedKernelRequest(request('127.0.0.1', own))).toBe(true);
    expect(isTrustedKernelRequest(request('::1', { ...own, origin: 'http://127.0.0.1:3000' }))).toBe(true);
    expect(isTrustedKernelRequest(request('192.168.1.5', own))).toBe(false);
    expect(isTrustedKernelRequest(request('127.0.0.1', { ...own, origin: 'http://evil.example' }))).toBe(false);
    expect(isTrustedKernelRequest(request('127.0.0.1', { host: 'evil.example:3000' }))).toBe(false);
    expect(isTrustedKernelRequest(request('127.0.0.1', { ...own, 'sec-fetch-site': 'cross-site' }))).toBe(false);
  });
});

describe('desktop IPC', () => {
  const appDir = path.resolve('/opt/adia/src');
  const pageUrl = `file://${path.resolve('/opt/adia/dist/index.html')}`;
  const setup = () => {
    const handlers: Record<string, (event: unknown, payload?: unknown) => any> = {};
    const app = Object.assign(new EventEmitter(), { isPackaged: false, getPath: () => '/tmp/u' });
    const shared = { request: vi.fn(async () => ({ status: 200 })), status: vi.fn(() => ({ state: 'ready' })), stop: vi.fn() };
    const createHost = vi.fn(() => shared);
    registerSysmlv2Ipc({ ipcMain: { handle: (channel: string, f: any) => { handlers[channel] = f; } }, app, appDir, env: {}, createHost });
    return { handlers, app, shared, createHost };
  };
  const window = (url: string) => ({ senderFrame: { url } });

  it('gives concurrent windows one kernel and stops it when the application quits', async () => {
    const { handlers, app, shared, createHost } = setup();
    await Promise.all([
      handlers['sysmlv2:request'](window(pageUrl), { method: 'GET', path: '/projects' }),
      handlers['sysmlv2:request'](window(`${pageUrl}?projectName=Second&lang=sysml-v2`), { method: 'GET', path: '/projects' }),
      handlers['sysmlv2:status'](window('http://localhost:3000/')),
    ]);
    expect(createHost).toHaveBeenCalledTimes(1);
    app.emit('will-quit');
    expect(shared.stop).toHaveBeenCalledTimes(1);
  });

  it('refuses other pages', () => {
    const { handlers, createHost } = setup();
    for (const url of ['https://evil.example/', 'http://localhost:3001/', `file://${path.resolve('/home/x/attachment.html')}`, '']) {
      expect(() => handlers['sysmlv2:status'](window(url)), url).toThrow(/not allowed/);
    }
    expect(createHost).not.toHaveBeenCalled();
    expect(isTrustedPage('http://localhost:3000/', { appDir, isPackaged: true })).toBe(false);
    expect(isTrustedPage(pageUrl, { appDir, isPackaged: true })).toBe(true);
  });

  it('starts one process for simultaneous first requests', async () => {
    const spawn = vi.fn(() => fakeChild());
    const host = hostWith({ spawn, readyTimeoutMs: 20 });
    await Promise.all([host.request({ method: 'GET', path: '/projects' }), host.request({ method: 'GET', path: '/projects' })]);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});

describe('development proxy middleware', () => {
  // The handler exactly as the dev server mounts it; a refused request must not reach (or start) the kernel.
  let handler: (req: any, res: any) => void = () => {};
  const root = path.resolve('/nonexistent-root'); // loading the kernel host from here would throw
  (sysmlv2Kernel().configureServer as any)({
    config: { root, logger: { warn: () => {} } },
    middlewares: { use: (_route: string, f: typeof handler) => { handler = f; } },
  });
  const ask = (remoteAddress: string, headers: Record<string, string>, url = '/status') => {
    let body = '';
    const res = { statusCode: 0, setHeader: () => {}, end: (text: string) => { body = text; } };
    handler({ method: 'GET', url, headers, socket: { remoteAddress } }, res);
    return { status: res.statusCode, code: JSON.parse(body).body?.error?.code };
  };
  const forbidden = { status: 403, code: 'FORBIDDEN' };

  it('refuses a non-loopback client', () => {
    expect(ask('10.0.0.7', { host: '127.0.0.1:3000' })).toEqual(forbidden);
    expect(ask('::ffff:192.168.0.2', { host: 'localhost:3000' }, '/adia/v1/health')).toEqual(forbidden);
  });
  it('refuses a cross-origin page', () => {
    for (const origin of ['http://evil.example', 'http://localhost:8080', 'null']) {
      expect(ask('127.0.0.1', { host: 'localhost:3000', origin }, '/adia/v1/edit'), origin).toEqual(forbidden);
    }
    expect(ask('127.0.0.1', { host: 'localhost:3000', 'sec-fetch-site': 'same-site' })).toEqual(forbidden);
  });
  it('refuses a rebound host name', () => {
    for (const host of ['evil.example:3000', '127.0.0.1.nip.io:3000', 'localhost.evil.example', '']) {
      expect(ask('127.0.0.1', { host, origin: `http://${host}` }), host).toEqual(forbidden);
    }
  });
});

describe('packaging', () => {
  const require = createRequire(import.meta.url);
  const forge = require('../../forge.config.cjs');

  it('ships the runtime and kernel beside the asar, not in it', () => {
    const extra = forge.packagerConfig.extraResource.map((p: string) => path.basename(p));
    expect(extra).toEqual(expect.arrayContaining(['sysmlv2-runtime', 'sysmlv2-kernel']));
    const ignore = forge.packagerConfig.ignore;
    for (const out of ['/sysmlv2-kernel/build/adia-sysmlv2-kernel.jar', '/resources/sysmlv2-runtime/bin/java', '/resources/sysmlv2-kernel']) {
      expect(ignore(out), out).toBe(true);
    }
    expect(ignore('/resources/engineering-patterns/index.json')).toBe(false);
    expect(ignore('/dist/index.html')).toBe(false);
  });

  it('refuses to package without a runtime for the target platform', () => {
    const { assertProvisioned } = require('../../scripts/provision_sysmlv2_runtime.cjs');
    expect(() => assertProvisioned('aix', 'ppc64')).toThrow(/provision/i);
  });
});
