/**
 * P1 (plan docs/superpowers/plans/2026-12-15-probe-codegen-bugs.md) — planner-owned acceptance test.
 *
 * Generate C/H in the app (src/App.tsx generateCode) audits the generated files for dangling transition targets. It
 * matched ANY '#error', so the legitimate float32 guard of X-Bridges (`#if FLT_EVAL_METHOD != 0 / #error ...`,
 * xbCGenerator FLOAT32_GUARD) failed generation for every model with a float32 X-Bridges block (the user's probe).
 * The real marker is `#error "Dangling transition target detected in generated code"` (stateMachineCodeGenerator.ts).
 *
 * The audit is extracted into the pure helper `auditGeneratedFiles` (src/utils/stateMachine/smGeneratedCodeAudit.ts),
 * which App.tsx calls; it returns the audit error texts (empty = passed).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateProject, loadProject, MR_PLD_PATH, PROBE_PATH } from './probeCodegenTestkit';

type Audit = (files: readonly { name: string; content: string }[]) => string[];
const loadAudit = async (): Promise<Audit> => {
  const mod = await import('./smGeneratedCodeAudit').catch((error: unknown) => {
    throw new Error(`P1: src/utils/stateMachine/smGeneratedCodeAudit.ts must export auditGeneratedFiles (${String(error)})`);
  });
  return (mod as { auditGeneratedFiles: Audit }).auditGeneratedFiles;
};

const REAL_MARKER = '#error "Dangling transition target detected in generated code"';

describe('P1 Generate C/H audit flags only the real dangling-target marker', () => {
  it('the probe generates without errors and contains the legitimate float32 #error guard (precondition)', () => {
    const r = generateProject(loadProject(PROBE_PATH));
    expect(r.errors).toEqual([]);
    expect(r.files.some((f) => /#if FLT_EVAL_METHOD != 0\s*\n#error/.test(f.content))).toBe(true);
  });

  it('the generated files of the probe and of MR_PLD_ECU pass the audit', async () => {
    const audit = await loadAudit();
    for (const path of [PROBE_PATH, MR_PLD_PATH]) {
      const r = generateProject(loadProject(path));
      expect(r.errors, path).toEqual([]);
      expect(audit(r.files), path).toEqual([]);
    }
  });

  it('a file with the real marker fails the audit, naming the file', async () => {
    const audit = await loadAudit();
    const files = [
      { name: 'production/sm_core.c', content: `void f(void)\n{\n                ${REAL_MARKER}\n}\n` },
      { name: 'production/sm_xbridges.c', content: '#include <float.h>\n#if FLT_EVAL_METHOD != 0\n#error "X-Bridges float32 arithmetic requires FLT_EVAL_METHOD == 0"\n#endif\n' },
    ];
    expect(audit(files)).toEqual(['Dangling transition target in production/sm_core.c']);
  });

  it('a #error other than the marker (float32 guard, user #error text) does not fail the audit', async () => {
    const audit = await loadAudit();
    expect(audit([
      { name: 'production/sm_core.c', content: '#if FLT_EVAL_METHOD != 0\n#error "X-Bridges float32 arithmetic requires FLT_EVAL_METHOD == 0"\n#endif\n' },
      { name: 'sm_core.c', content: '#ifndef SM_CONFIG_H\n#error "sm_config.h missing"\n#endif\n' },
    ])).toEqual([]);
  });

  it('App.tsx generateCode uses the helper and no longer tests for any #error', () => {
    const app = readFileSync(join(__dirname, '..', '..', 'App.tsx'), 'utf8');
    const start = app.indexOf('const generateCode = useCallback(');
    expect(start).toBeGreaterThan(0);
    const body = app.slice(start, start + 6000);
    expect(body.includes("f.content.includes('#error')"), 'generateCode still flags any #error').toBe(false);
    expect(body.includes('auditGeneratedFiles('), 'generateCode does not call auditGeneratedFiles').toBe(true);
  });
});
