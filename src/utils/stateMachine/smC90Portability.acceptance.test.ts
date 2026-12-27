/** Planner-owned acceptance test: with cStandard 'c90' the whole package of a chart with X-Bridges is strict ISO C90. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { generateMISRACCode } from '../stateMachineCodeGenerator';

let workspace: GeneratedCodeTestWorkspace;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('sm-c90'); });
afterAll(() => workspace.cleanup());

it('SM250_Scenario compiles as strict C90 and its generated unit tests pass', () => {
  const { data } = JSON.parse(readFileSync('SM250_Scenario.adia', 'utf8')).workspaceFiles[0];
  const generated = generateMISRACCode({ ...data, hilConfig: undefined, verification: { ...data.verification, cStandard: 'c90' } } as never);
  expect(generated.errors).toEqual([]);
  const directory = join(workspace.directory, 'sm250');
  for (const file of generated.files) {
    mkdirSync(dirname(join(directory, file.name)), { recursive: true });
    writeFileSync(join(directory, file.name), file.content);
  }
  const sources = generated.files.map((file) => file.name).filter((name) => /^(production|tests)\/.*\.c$/.test(name));
  expect(sources.length).toBeGreaterThan(5);
  const compiled = spawnSync('gcc', ['-std=c90', '-pedantic-errors', '-Wall', '-Wextra', '-Werror', '-Iproduction', '-Itests',
    ...sources, '-o', 'unit', '-lm'], { cwd: directory, encoding: 'utf8' });
  expect(compiled.stderr).toBe('');
  const run = spawnSync('./unit', { cwd: directory, encoding: 'utf8' });
  expect(run.stdout).toMatch(/Summary: \d+ passed, 0 failed/);
}, 240_000);
