/**
 * scripts/matlab/adia_embedded_coder_compare.m: it holds the C that ADIA generates today for SM500_Showcase.adia, the chart of the
 * script that ran in MATLAB, and an ADIA side that gives the stored values when it is compiled and run.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adiaSide } from '../../../scripts/lib/embeddedCoderMatlab';
import { createGeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';

const ROOT = resolve(__dirname, '../../..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const script = read('scripts/matlab/adia_embedded_coder_compare.m');
const chart = read('scripts/matlab/adia_sm500_compare.m');
const functionText = (text: string, name: string) => new RegExp(`^function [^\\n]*\\b${name}\\([^]*?^end$`, 'm').exec(text)![0];
const numbers = (text: string): number[] => text.trim().split(/\s+/).map(Number);
const rows = [...functionText(script, 'expected_rows').matchAll(/^ {4}\d+, '(\w+)', (\S+), \[(.*)\]$/gm)]
  .map(([, name, tolerance, values]) => ({ name, tolerance: Number(tolerance), values: numbers(values) }));
const workspace = createGeneratedCodeTestWorkspace('embedded-coder-compare');
afterAll(() => workspace.cleanup());

const files: Record<string, string> = {};
beforeAll(async () => {
  const base64 = [...functionText(script, 'adia_zip').matchAll(/^ {4}'(.*)'$/gm)].map((row) => row[1]).join('');
  const zip = await JSZip.loadAsync(base64, { base64: true });
  for (const name of Object.keys(zip.files)) files[name] = await zip.files[name].async('string');
});

describe('adia_embedded_coder_compare.m', () => {
  it('draws the chart of the script that ran in MATLAB', () => {
    for (const name of ['build_chart', 'state_rows', 'junction_rows', 'transition_rows', 'data_rows', 'event_rows', 'expected_rows', 'input_values']) {
      expect(functionText(script, name) === functionText(chart, name), name).toBe(true);
    }
    expect(rows).toHaveLength(167);
  });

  it('holds the C that ADIA generates for SM500_Showcase.adia', () => {
    const today = adiaSide(JSON.parse(read('SM500_Showcase.adia')), rows.map((row) => row.name));
    expect(Object.keys(files).sort()).toEqual(today.map((file) => file.name).sort());
    for (const { name, content } of today) expect(files[name] === content, `${name}: run scripts/build_embedded_coder_compare.ts`).toBe(true);
  }, 60_000);

  it('gives the stored values with the C of ADIA', () => {
    for (const [name, content] of Object.entries(files)) if (name !== 'side_mex.c') writeFileSync(join(workspace.directory, name), content);
    const input = functionText(script, 'input_values');
    const [x, u, go] = ['x', 'u', 'go'].map((name) => numbers(new RegExp(`^${name} = \\[(.*)\\];$`, 'm').exec(input)![1]));
    writeFileSync(join(workspace.directory, 'main.c'), [
      '#include <stdio.h>', '#include "side.h"', `static const double in[] = { ${x.map((value, at) => `${value}, ${u[at]}, ${go[at]}`).join(', ')} };`,
      `static double out[${x.length * rows.length}];`, 'int main(void)', '{', '  int k;', `  int error = side_run(in, ${x.length}, out);`,
      `  for (k = 0; k < ${x.length * rows.length}; k++) { printf("%.17g\\n", out[k]); }`, '  return error;', '}', ''].join('\n'));
    const run = spawnSync('sh', ['-c', 'gcc -std=c11 -Wall -Wextra -Werror *.c -lm -o app && ./app'], { cwd: workspace.directory, encoding: 'utf8', maxBuffer: 2 ** 26 });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    const values = run.stdout.trim().split('\n').map(Number);
    expect(values).toHaveLength(x.length * rows.length);
    rows.forEach((row, at) => row.values.forEach((wanted, tick) => {
      const actual = values[tick * rows.length + at];
      if (!(Math.abs(actual - wanted) <= row.tolerance * Math.max(1, Math.abs(wanted)))) expect(actual, `${row.name}, tick ${tick}`).toBe(wanted);
    }));
  }, 120_000);
});
