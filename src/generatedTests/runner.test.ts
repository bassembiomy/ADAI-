import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generate, temporalChart } from '../utils/stateMachine/smChartTestKit';

const load = createRequire(import.meta.url);
const { createGeneratedTestRunner, readResults } = load('./runner.cjs');
const { registerGeneratedTestsIpc } = load('./ipc.cjs');
const ROOT = path.resolve(__dirname, '../..');

let folder: string;
beforeEach(() => { folder = mkdtempSync(path.join(tmpdir(), 'adia run ü-')); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));

type File = { name: string; content: string };
const chart: File[] = generate(temporalChart()).files.filter((file: File) => /^(production|tests)\/[^/]+\.[ch]$/.test(file.name));
const small = (main: string): File[] => [{ name: 'tests/test_main.c', content: `#include <stdio.h>\n#include <stdlib.h>\nint main(void)\n{\n${main}\n}\n` }];
const line = (text: string) => `  puts("[ADIA_TEST] ${text}");`;
const runner = (more: object = {}) => createGeneratedTestRunner({ repoRoot: ROOT, tmpDir: folder, ...more });
const run = (files: File[], host = runner(), standard = 'c11') => host.request({ action: 'run', standard, files });

describe('runner of the generated unit tests', () => {
  it('compiles and runs the tests of a chart and removes its files', async () => {
    const reply = await run(chart);
    expect(reply).toMatchObject({ ok: true, failed: 0, failures: [], complete: true });
    expect(reply.passed).toBeGreaterThan(5);
    expect(reply.passed).toBe(reply.planned);
    expect(reply.compiler).toMatch(/gcc|clang/i);
    expect(readdirSync(folder)).toEqual([]);
  }, 60_000);

  it('finds a wrong production code: the failed tests with their reason', async () => {
    const broken = chart.map((file) => (file.name !== 'production/sm_core.c' ? file
      : { ...file, content: file.content.replace(/state_timers\[[^\]]+\] = 0U;/g, (text) => text.replace('0U', '7U')) }));
    expect(broken.find((file) => file.name === 'production/sm_core.c')!.content).not.toBe(chart.find((file) => file.name === 'production/sm_core.c')!.content);
    const reply = await run(broken);
    expect(reply.ok).toBe(true);
    expect(reply.failed).toBeGreaterThan(0);
    expect(reply.passed + reply.failed).toBe(reply.planned);
    expect(reply.failures[0].id).toMatch(/^SM-TC-/);
    expect(reply.failures[0].message).toMatch(/Expected/);
  }, 60_000);

  it('never calls a run that stopped a pass', async () => {
    const begin = `${line('Starting test suite with 2 test cases')}\n${line('RUN: A')}\n${line('RESULT: A PASS')}`;
    const crash = await run(small(`${begin}\n${line('RUN: B')}\n  fflush(stdout);\n  abort();`));
    expect(crash).toMatchObject({ ok: false, code: 'STOPPED', passed: 1, planned: 2 });
    expect(crash.message).toContain('in test B');
    expect(await run(small(`${begin}\n  return 0;`))).toMatchObject({ ok: false, code: 'STOPPED' });
    expect(await run(small('  return 0;'))).toMatchObject({ ok: false, code: 'STOPPED', planned: 0 });
    expect(await run(small(`${begin}\n${line('RUN: B')}\n${line('RESULT: B PASS')}\n  return 3;`))).toMatchObject({ ok: false, code: 'STOPPED' });
  }, 60_000);

  it('tells a compiler error, a missing compiler and a run without end', async () => {
    expect(await run(small('  return missing;'))).toMatchObject({ ok: false, code: 'COMPILE_FAILED', output: expect.stringContaining('missing') });
    expect(await run(chart, runner({ candidates: [{ command: path.join(folder, 'no-such-compiler') }] }))).toMatchObject({ ok: false, code: 'NO_COMPILER' });
    expect(await run(small('  volatile int go = 1;\n  while (go) { }\n  return 0;'), runner({ timeoutMs: 4000 }))).toMatchObject({ ok: false, code: 'TIMEOUT' });
    expect(readdirSync(folder)).toEqual([]);
  }, 60_000);

  it('runs one package at a time and stops on cancel', async () => {
    const host = runner();
    const first = run(small('  volatile int go = 1;\n  while (go) { }\n  return 0;'), host);
    expect(await run(chart, host)).toMatchObject({ ok: false, code: 'BUSY' });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await host.request({ action: 'cancel' })).toEqual({ ok: true });
    expect(await first).toMatchObject({ ok: false, code: 'CANCELLED' });
    expect(readdirSync(folder)).toEqual([]);
  }, 60_000);

  it('takes only C files of production and tests', async () => {
    const extra = (name: string, content: unknown = '') => [...small('  return 0;'), { name, content }] as File[];
    for (const name of ['../x.c', 'tests/../../x.c', '/tests/x.c', 'tests\\x.c', 'tests/x.sh', 'x.c', 'tests/a b.c', 'tests/-o.c.c', 'tests/TEST_MAIN.c']) {
      expect(await run(extra(name)), name).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    }
    expect(await run(extra('tests/x.c', 5))).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await run([{ name: 'production/a.c', content: '' }])).toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('no unit tests') });
    expect(await run(chart, runner(), 'c11 -fplugin=x')).toMatchObject({ code: 'BAD_REQUEST' });
    for (const body of [null, 'x', {}, { action: 'run' }]) expect(await runner().request(body)).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    expect(readdirSync(folder)).toEqual([]);
  });

  it('reads the output of a Windows program', () => {
    const out = ['Starting test suite with 2 test cases', 'RUN: A', 'RESULT: A PASS', 'RUN: B', 'RESULT: B FAIL'].map((text) => `[ADIA_TEST] ${text}\r\n`).join('');
    expect(readResults(out, '[ADIA_TEST] FAIL: B (C:\\t.c:3: Expected x == 1, got 2)\r\n'))
      .toMatchObject({ passed: 1, failed: 1, planned: 2, complete: true, failures: [{ id: 'B', message: 'C:\\t.c:3: Expected x == 1, got 2' }] });
  });
});

describe('IPC of the generated unit tests', () => {
  const handlerOf = (authorize: () => Promise<string | null>) => {
    let handler: any;
    const asked: unknown[] = [];
    registerGeneratedTestsIpc({
      ipcMain: { handle: (channel: string, value: unknown) => { expect(channel).toBe('generated-tests'); handler = value; } },
      app: { isPackaged: false, on: () => {} }, appDir: path.join(ROOT, 'src'), env: {}, authorize,
      createRunner: () => ({ request: async (body: unknown) => { asked.push(body); return { ok: true }; }, stop: () => {} }),
    });
    return { call: (url: string, body: unknown) => handler({ senderFrame: { url } }, body), asked };
  };

  it('serves pages of ADIA for an allowed role only', async () => {
    const allowed = handlerOf(async () => null);
    expect(await allowed.call('http://localhost:3000/', { action: 'run' })).toEqual({ ok: true });
    await expect(allowed.call('https://example.com/', { action: 'run' })).rejects.toThrow('not allowed');
    expect(allowed.asked).toHaveLength(1);
    const refused = handlerOf(async () => 'no');
    expect(await refused.call('http://localhost:3000/', { action: 'run' })).toMatchObject({ ok: false, code: 'NOT_ALLOWED' });
    expect(refused.asked).toHaveLength(0);
  });
});
