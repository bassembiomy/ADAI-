/** Real Java: the application process ending, in whatever way, leaves no kernel behind. */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');
const built = existsSync(path.join(root, 'sysmlv2-kernel/build/adia-sysmlv2-kernel.jar'));

/** A stand-in for the main process: starts the kernel, reports the Java pid, then ends as `ending` says. */
const APP = `
const childProcess = require('node:child_process');
const [root, dataDir, ending] = process.argv.slice(1);
const { createKernelHost } = require(root + '/src/sysmlv2Kernel/kernelProcess.cjs');
let pid;
const host = createKernelHost({ appRoot: root, dataDir, spawn: (...a) => { const c = childProcess.spawn(...a); pid = c.pid; return c; } });
host.start().then(status => {
  console.log(JSON.stringify({ pid, state: status.state }));
  if (ending === 'quit') host.stop();
  else if (ending === 'exit') process.exit(0);
  else setInterval(() => {}, 1000);
});
`;

const running = (pid: number): boolean => {
  try { process.kill(pid, 0); } catch { return false; }
  // An exited process nobody has collected yet is not running.
  try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return process.platform !== 'linux'; }
};

async function endApp(ending: 'quit' | 'exit' | 'killed'): Promise<void> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'adia-lifecycle-'));
  const app = spawn(process.execPath, ['-e', APP, root, dataDir, ending], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const { pid, state } = await new Promise<{ pid: number; state: string }>((resolve, reject) => {
      app.stdout.once('data', data => resolve(JSON.parse(String(data))));
      app.once('exit', code => reject(new Error(`app exited early: ${code}`)));
    });
    expect(state).toBe('ready');
    if (ending === 'killed') {
      expect(running(pid)).toBe(true);
      app.kill('SIGKILL');
    }
    await expect.poll(() => running(pid), { timeout: 15_000 }).toBe(false);
  } finally {
    app.kill('SIGKILL');
    rmSync(dataDir, { recursive: true, force: true });
  }
}

describe.skipIf(!built)('no Java process outlives the application (needs npm run kernel:build)', () => {
  it('after a normal quit', () => endApp('quit'), 90_000);
  it('after an exit without cleanup', () => endApp('exit'), 90_000);
  it('after the application is killed', () => endApp('killed'), 90_000);
});
