// The mistakes that scripts/matlab/adia_xb_errors.m compares with Simulink (scripts/lib/xbErrorsSpec.ts).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { errorsScript } from '../../../../scripts/lib/xbErrorsMatlab';
import { runDiagram } from '../../../../scripts/lib/xbErrorsRun';
import { mistakes } from '../../../../scripts/lib/xbErrorsSpec';

describe('mistakes compared with Simulink', () => {
  it('have different names, valid in a MATLAB model name', () => {
    expect(new Set(mistakes.map(({ name }) => name)).size).toBe(mistakes.length);
    for (const { name } of mistakes) expect(name).toMatch(/^[A-Z][A-Za-z0-9]{0,40}$/);
  });

  it.each(mistakes.map((item) => [item.name, item] as const))('%s: X-Bridges reports nothing without the mistake', (_, item) => {
    expect(runDiagram(item.good).diagnostics).toEqual([]);
  });

  it('are in the script with what the engine reports now', () => {
    expect(readFileSync(resolve('scripts/matlab/adia_xb_errors.m'), 'utf8').replace(/\r\n/g, '\n')).toBe(errorsScript());
  });
});
