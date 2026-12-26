/** Acceptance of INTEGRATION_GUIDE.md: its example compiles and links with the code of the chart and drivers alone. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateCArtifacts } from './smCGenerator';
import { calledDrivers, renderIntegrationGuide } from './smIntegrationGuide';
import { migrateStateMachineModel } from './smModelMigration';
import { buildSemanticModel } from './smSemanticBuilder';

const CHARTS = [
  'samples/stateflow/arrays.adia', 'samples/stateflow/events-and-send.adia', 'samples/stateflow/fixed-point.adia',
  'samples/stateflow/functions.adia', 'inductance_heater.adia', 'MR_PLD_ECU.adia',
];

const guideOf = (file: string) => {
  const ir = buildSemanticModel(migrateStateMachineModel(JSON.parse(readFileSync(file, 'utf8'))).model).ir!;
  const production = generateCArtifacts(ir, { includeVerificationPackage: true }).files.filter((item) => item.name.startsWith('production/'));
  const guide = renderIntegrationGuide(ir, production);
  return { ir, production, guide, example: /```c\n([\s\S]*?)```/.exec(guide)![1] };
};

/** A body for every driver the example declares, and a main that runs three ticks. */
const board = (example: string): string => [
  '#include "sm_core.h"', '#include <string.h>', '#include <stdio.h>',
  ...[...example.matchAll(/^extern (\w+) (BSP_\w+)\((.*)\);$/gm)].map(([, type, name, parameters]) => {
    const body = type !== 'void' ? `return (${type})0;`
      : name === 'BSP_SafeOutputs' ? 'puts("safe");'
        : parameters === 'void' ? 'puts("kick");' : '(void)value;';
    return `${type} ${name}(${parameters}) { ${body} }`;
  }),
  'extern void App_Init(void);', 'extern void App_Tick(uint32_t elapsed_ms);',
  'int main(void) { App_Init(); App_Tick(SM_TICK_MS); App_Tick(SM_TICK_MS); App_Tick(SM_TICK_MAX_MS + 1U); App_Tick(SM_TICK_MS); return 0; }', '',
].join('\n');

describe('integration guide', () => {
  it.each(CHARTS)('%s: the example runs with drivers alone and goes to the safe outputs after an error', (chart) => {
    const { production, example } = guideOf(chart);
    expect(calledDrivers(production)).toEqual([]);
    const folder = mkdtempSync(join(tmpdir(), 'adia-guide-'));
    mkdirSync(join(folder, 'production'));
    for (const file of production) writeFileSync(join(folder, file.name), file.content);
    writeFileSync(join(folder, 'app.c'), example);
    writeFileSync(join(folder, 'board.c'), board(example));
    const program = join(folder, process.platform === 'win32' ? 'app.exe' : 'app');
    const sources = production.map((file) => file.name).filter((name) => name.endsWith('.c'));
    execFileSync('gcc', ['-std=c11', '-pedantic', '-Wall', '-Wextra', '-Werror', '-ffp-contract=off', '-Iproduction',
      'app.c', 'board.c', ...sources, '-lm', '-o', program], { cwd: folder, stdio: 'pipe' });
    expect(execFileSync(program, { encoding: 'utf8' }).trim().split(/\r?\n/)).toEqual(['kick', 'kick', 'safe', 'safe']);
  }, 60_000);

  it('names every data member, state, event and error of the chart', () => {
    const { ir, guide } = guideOf('samples/stateflow/events-and-send.adia');
    for (const state of Object.values(ir.states)) expect(guide).toContain(`\`${state.enumName}\``);
    for (const event of ir.events!) expect(guide).toContain(`\`${event.enumName}\``);
    expect(guide).toContain('App_OnEvent');
    expect(guide).not.toMatch(/undefined|NaN/);
    const fixed = guideOf('samples/stateflow/fixed-point.adia').guide;
    expect(fixed).toContain('| `sm.data.temp` | `int16_t` | input | value × 256 | 0 … 100 | degC |');
    expect(fixed).not.toContain('SM_Dispatch');
  });

  it('is in the export of Generate C/H, not in an export without the verification package', () => {
    const chart = migrateStateMachineModel(JSON.parse(readFileSync('samples/stateflow/fixed-point.adia', 'utf8'))).model;
    const ir = buildSemanticModel(chart).ir!;
    const { guide } = guideOf('samples/stateflow/fixed-point.adia');
    const exported = generateCArtifacts(ir, { includeVerificationPackage: true }).files.filter((file) => file.name.endsWith('INTEGRATION_GUIDE.md'));
    expect(exported).toEqual([{ name: 'INTEGRATION_GUIDE.md', content: guide }]);
    expect(generateCArtifacts(ir, {}).files.some((file) => file.name.endsWith('INTEGRATION_GUIDE.md'))).toBe(false);
  });

  it('says when the inputs and outputs are only a guess', () => {
    expect(guideOf('inductance_heater.adia').guide).toContain('declares no inputs and outputs');
    expect(guideOf('samples/stateflow/arrays.adia').guide).not.toContain('declares no inputs and outputs');
  });
});
