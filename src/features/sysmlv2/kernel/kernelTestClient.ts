/** Test client: starts the real Java kernel (built by `npm run kernel:build`) and talks HTTP to it. Planner-owned. */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(__dirname, '../../../..');
export const kernelJar = path.join(root, 'sysmlv2-kernel/build/adia-sysmlv2-kernel.jar');

export interface Reply { status: number; body: any; headers: Headers }
export interface KernelHandle {
  port: number; dataDir: string; token: string;
  call(method: string, route: string, body?: unknown, headers?: Record<string, string>): Promise<Reply>;
  stop(removeData?: boolean): Promise<void>;
}

export async function startKernel(dataDir = mkdtempSync(path.join(tmpdir(), 'adia-kernel-'))): Promise<KernelHandle> {
  if (!existsSync(kernelJar)) throw new Error(`Kernel jar missing, run "npm run kernel:build": ${kernelJar}`);
  const token = 'test-token-0123456789';
  const child: ChildProcessWithoutNullStreams = spawn('java', ['-jar', kernelJar, '--port', '0',
    '--library', path.join(root, 'sysmlv2-kernel/library'),
    '--adia-library', path.join(root, 'sysmlv2-kernel/library-adia'), '--data', dataDir],
  { env: { ...process.env, ADIA_KERNEL_TOKEN: token } });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  const port = await new Promise<number>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`kernel start timeout: ${err}`)), 60_000);
    child.on('exit', (c) => reject(new Error(`kernel exited ${c}: ${err}`)));
    child.stdout.on('data', (d) => {
      out += d;
      const line = out.split('\n').find((l) => l.includes('"ready"'));
      if (line) { clearTimeout(timer); resolve(JSON.parse(line).port); }
    });
  });
  return {
    port, dataDir, token,
    async call(method, route, body, headers = {}) {
      const res = await fetch(`http://127.0.0.1:${port}${route}`, {
        method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      });
      const text = await res.text();
      let parsed: any = text;
      try { parsed = JSON.parse(text); } catch { /* keep text */ }
      return { status: res.status, body: parsed, headers: res.headers };
    },
    async stop(removeData = true) {
      const gone = new Promise<void>((r) => child.once('exit', () => r()));
      child.stdin.end(); // contract: the kernel exits when stdin closes
      const t = setTimeout(() => child.kill('SIGKILL'), 5000);
      await gone; clearTimeout(t);
      if (removeData) rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export const one = (elements: any[], qualifiedName: string): any => {
  const hits = elements.filter((e) => e.qualifiedName === qualifiedName);
  if (hits.length !== 1) throw new Error(`${qualifiedName}: ${hits.length} elements`);
  return hits[0];
};
