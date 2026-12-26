/**
 * The Windows release-gate job has no sanitizers, clang-tidy, cppcheck MISRA add-on or arm-none-eabi-gcc. It hands
 * exactly those four activities to the `mass-production-gate-linux` job; nothing else is relaxed, and without the
 * explicit switch the gate stays fail-closed.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LINUX_JOB_ACTIVITIES,
  TOOL_GATES_IN_LINUX_JOB_ENV,
  decideRelease,
} from '../../../scripts/verify_sm_codegen';

type Status = 'PASS' | 'FAIL' | 'NOT_RUN' | 'NOT_APPLICABLE' | 'PENDING';

/** The statuses the Windows runner really reports. */
const windowsRun = (): Record<string, { status: Status }> => ({
  structural: { status: 'PASS' },
  semantic: { status: 'PASS' },
  'test-generation': { status: 'PASS' },
  'host-compilation': { status: 'PASS' },
  'host-runtime': { status: 'PASS' },
  sanitizers: { status: 'NOT_RUN' },
  'statement-coverage': { status: 'PASS' },
  'branch-coverage': { status: 'PASS' },
  'mcdc-coverage': { status: 'NOT_APPLICABLE' },
  differential: { status: 'PASS' },
  'static-analysis': { status: 'NOT_RUN' },
  'misra-analysis': { status: 'FAIL' },
  'target-compilation': { status: 'NOT_RUN' },
  hardware: { status: 'PENDING' },
});
const rejected = (activities: Record<string, { status: Status }>) => ({ acceptance: false, activities });

describe('tool gates handed to the Linux job', () => {
  it('names exactly the four activities whose tools the Windows runner lacks', () => {
    expect([...LINUX_JOB_ACTIVITIES].sort()).toEqual(
      ['misra-analysis', 'sanitizers', 'static-analysis', 'target-compilation'],
    );
  });

  it('without the switch the pipeline decision is unchanged and every unmet gate is a reason', () => {
    const decision = decideRelease(rejected(windowsRun()), false);
    expect(decision.accepted).toBe(false);
    expect(decision.handedOver).toEqual([]);
    expect(decision.reasons).toEqual([
      'sanitizers was NOT_RUN',
      'static-analysis was NOT_RUN',
      'misra-analysis was FAIL',
      'target-compilation was NOT_RUN',
    ]);
    expect(decideRelease({ acceptance: true, activities: windowsRun() }, false).accepted).toBe(true);
  });

  it('with the switch the Windows run is accepted and says what it did not check', () => {
    const decision = decideRelease(rejected(windowsRun()), true);
    expect(decision.accepted).toBe(true);
    expect(decision.reasons).toEqual([]);
    expect([...decision.handedOver].sort()).toEqual([...LINUX_JOB_ACTIVITIES].sort());
  });

  const others = Object.keys(windowsRun()).filter((name) => !(LINUX_JOB_ACTIVITIES as readonly string[]).includes(name));
  for (const name of others) {
    for (const status of ['FAIL', 'NOT_RUN'] as const) {
      it(`with the switch ${name} = ${status} still rejects`, () => {
        const decision = decideRelease(rejected({ ...windowsRun(), [name]: { status } }), true);
        expect(decision.accepted).toBe(false);
        expect(decision.reasons).toEqual([`${name} was ${status}`]);
      });
    }
  }

  it('with the switch only hardware may be PENDING, and a missing activity rejects', () => {
    expect(decideRelease(rejected({ ...windowsRun(), 'host-runtime': { status: 'PENDING' } }), true).accepted).toBe(false);
    const { 'host-runtime': _dropped, ...without } = windowsRun();
    expect(decideRelease(rejected(without), true).accepted).toBe(false);
    expect(decideRelease(rejected({}), true).accepted).toBe(false);
  });

  it('with the switch a mandatory gate must be PASS, not NOT_APPLICABLE (same rule as deriveAcceptance)', () => {
    for (const name of ['structural', 'host-compilation', 'host-runtime', 'branch-coverage', 'differential']) {
      const decision = decideRelease(rejected({ ...windowsRun(), [name]: { status: 'NOT_APPLICABLE' } }), true);
      expect(decision.accepted, name).toBe(false);
      expect(decision.reasons, name).toEqual([`${name} was NOT_APPLICABLE`]);
    }
  });

  it('only the Windows job sets the switch, and the Linux job still runs the full gate', () => {
    const yml = readFileSync(resolve(__dirname, '../../../.github/workflows/sysml-mass-production-gate.yml'), 'utf8')
      .replace(/\r\n/g, '\n');
    const [windowsJob, linuxJob] = yml.split(/\n {2}mass-production-gate-linux:\n/);
    expect(TOOL_GATES_IN_LINUX_JOB_ENV).toBe('ADIA_TOOL_GATES_IN_LINUX_JOB');
    expect(windowsJob).toMatch(/ADIA_TOOL_GATES_IN_LINUX_JOB: '1'/);
    expect(windowsJob).toMatch(/run: npm run test:sysml:full-release/);
    expect(linuxJob).not.toContain('ADIA_TOOL_GATES_IN_LINUX_JOB');
    expect(linuxJob).toMatch(/run: npm run verify:sm:codegen/);
    for (const tool of ['cppcheck', 'clang-tidy', 'arm-none-eabi-gcc']) expect(linuxJob).toContain(tool);
  });
});
