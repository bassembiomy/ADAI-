// Planner-owned acceptance: a kernel that cannot start says why; it never stays at "Starting" for ever.
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

const { createKernelHost } = createRequire(import.meta.url)('./kernelProcess.cjs');
const OLD = 'Error: LinkageError occurred\njava.lang.UnsupportedClassVersionError: Main (class file version 61.0), up to 52.0\n';
const tick = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));

/** `good`: the java files that work; every other one prints `error` and exits. */
function setup({ good = [] as string[], error = OLD, javas = ['/old/bin/java', '/new/bin/java'] } = {}) {
  const children: any[] = [];
  const spawn = vi.fn((java: string) => {
    const child: any = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
    });
    children.push(child);
    if (good.includes(java)) setTimeout(() => child.stdout.write('{"event":"ready","port":1,"version":"1"}\n'), 1);
    else if (error !== 'silent') setTimeout(() => { child.stderr.write(error); setTimeout(() => child.emit('exit', 1, null), 1); }, 1);
    return child;
  });
  const list = javas.map(p => path.normalize(p));
  const host = createKernelHost({
    appRoot: path.normalize('/app'), dataDir: path.join(os.tmpdir(), 'adia-kernel-start-test'), spawn, readyTimeoutMs: 40,
    platform: 'linux', env: { ADIA_JAVA_HOME: '/old', JAVA_HOME: '/new', PATH: '' },
    exists: (f: string) => f.endsWith('.jar') || list.includes(path.normalize(f)),
  });
  return { host, spawn, children };
}

describe('a kernel that does not start', () => {
  it('keeps showing the failure while the screen asks for the status, and Retry starts again', async () => {
    const { host, spawn } = setup();
    host.status();
    await tick();
    const launched = spawn.mock.calls.length;
    for (let i = 0; i < 5; i++) { expect(host.status()).toMatchObject({ state: 'unavailable', reason: 'start-failed' }); await tick(5); }
    expect(spawn).toHaveBeenCalledTimes(launched);
    expect(host.status({ retry: true }).state).toBe('starting');
    expect(spawn.mock.calls.length).toBeGreaterThan(launched);
  });

  it('keeps showing a start that took too long', async () => {
    const { host } = setup({ error: 'silent' });
    host.status();
    await tick(80);
    expect(host.status()).toMatchObject({ state: 'unavailable', reason: 'start-failed' });
    expect(host.status()).toMatchObject({ state: 'unavailable', reason: 'start-failed' });
  });

  it('goes on to the next Java when one is too old', async () => {
    const { host, spawn } = setup({ good: ['/new/bin/java'] });
    expect(await host.start()).toMatchObject({ state: 'ready' });
    expect(spawn.mock.calls.map(call => call[0])).toEqual(['/old/bin/java', '/new/bin/java']);
  });

  it('names the needed version and the Java that is too old', async () => {
    const { host } = setup({ javas: ['/old/bin/java'] });
    const status = await host.start();
    expect(status.message).toMatch(/Java 17 or newer/);
    expect(status.message).toContain('/old/bin/java');
  });

  it('passes on what the kernel said for any other failure', async () => {
    const { host } = setup({ error: 'Error: Could not reserve enough space for object heap\n' });
    expect((await host.start()).message).toContain('Could not reserve enough space');
  });

  it('uses the Java prepared with the project before the ones of the computer', async () => {
    const own = '/app/resources/sysmlv2-runtime/bin/java';
    const { host, spawn } = setup({ good: [own, '/new/bin/java'], javas: [own, '/old/bin/java', '/new/bin/java'] });
    expect(await host.start()).toMatchObject({ state: 'ready' });
    expect(spawn.mock.calls.map(call => path.normalize(call[0]))).toEqual([path.normalize(own)]);
  });

  it('a start replaced by Retry cannot spoil the new one', async () => {
    const { host, children } = setup({ error: 'silent' });
    const first = host.start();
    host.status({ retry: true });
    children[1].stdout.write('{"event":"ready","port":1,"version":"1"}\n');
    await first;
    await tick(80);
    expect(host.status()).toMatchObject({ state: 'ready' });
  });
});
