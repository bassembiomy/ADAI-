// C source code as a design, through the tool host: found everywhere, asked for once, and followed when the engineer saves.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, it } from 'vitest';

const { createToolLink } = createRequire(import.meta.url)('./toolLink.cjs');
const dir = mkdtempSync(path.join(tmpdir(), 'adia code ü-'));
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

it('reads a constant of the code, notices a change in an included file, and never writes', async () => {
  const questions: string[] = [];
  const link = createToolLink({ dataDir: path.join(dir, 'data'), scriptsDir: path.join(__dirname, 'adapters'), confirm: async (q: any) => { questions.push(q.message + q.detail); return true; }, pick: async () => null });
  const source = path.join(dir, 'heater.c'); const header = path.join(dir, 'config.h');
  writeFileSync(source, '#include "config.h"\n'); writeFileSync(header, '#define HEATER_POWER_W (1800U)\n');
  const at = { tool: 'C source code', uri: pathToFileURL(source).href };
  const { tools } = await link.request({ action: 'tools' });
  expect(tools.find((t: any) => t.name === 'C source code')).toMatchObject({ kind: 'builtin', available: true, canChange: false, fileTypes: ['.c', '.h'] });
  const run = () => link.request({ action: 'run', ...at, outputs: [{ name: 'HEATER_POWER_W', unit: 'W' }] });
  expect(await run()).toMatchObject({ ok: false, code: 'NOT_APPROVED' });
  expect(await link.request({ action: 'approve', ...at, change: false })).toMatchObject({ ok: true });
  expect(questions).toHaveLength(1);
  const first = await run();
  expect(first, JSON.stringify(first)).toMatchObject({ ok: true, values: [{ name: 'HEATER_POWER_W', value: 1800, unit: '' }], changed: false });
  const before = (await link.request({ action: 'state', ...at, files: first.files })).hash;
  writeFileSync(header, '#define HEATER_POWER_W (1700U)\n');
  expect((await link.request({ action: 'state', ...at, files: first.files })).hash).not.toBe(before);
  expect((await run()).values[0].value).toBe(1700);
  expect(await link.request({ action: 'setTool', name: 'C source code', path: process.execPath })).toMatchObject({ ok: false });
  await link.stop();
}, 30_000);
