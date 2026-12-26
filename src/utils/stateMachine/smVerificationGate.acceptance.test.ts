/**
 * Acceptance of the verification command for the charts of the user: a parallel root is accepted, the additional cases
 * stay out of an export and agree with the C code, and a coverage gap is accepted only with a reviewed reason.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { justificationTemplate, runVerifySmCodegen } from '../../../scripts/verify_sm_codegen';
import { generateCArtifacts } from './smCGenerator';
import { settledFaultTestRows } from './smCSettledFaultTests';
import { parseProjectJustifications, reviewGaps } from './smCoverageJustifications';
import type { UncoveredCode } from './smCoverageRunner';
import { configurationWith, guardedStores } from './smDirectedTests';
import { migrateStateMachineModel } from './smModelMigration';
import { buildSemanticModel } from './smSemanticBuilder';

const load = (file: string) => buildSemanticModel(migrateStateMachineModel(JSON.parse(readFileSync(file, 'utf8'))).model).ir!;
const PARALLEL = 'samples/stateflow/events-and-send.adia';
const FLOW = 'samples/stateflow/condition-actions.adia';

const verify = async (args: string[]) => {
  const output = mkdtempSync(join(tmpdir(), 'adia-gate-'));
  const log: string[] = [];
  const errors: string[] = [];
  const code = await runVerifySmCodegen([...args, '--output', output], { log: (m) => log.push(m), error: (m) => errors.push(m) });
  const file = join(output, 'verification', 'sm_verification_bundle.json');
  return { code, output, log: log.join('\n'), errors: errors.join('\n'), bundle: existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null };
};

describe('verification command', () => {
  it.each([PARALLEL, FLOW])('%s passes every check that needs no board', async (model) => {
    const { bundle, log } = await verify(['--model', model]);
    const open = Object.entries(bundle.activities as Record<string, { status: string }>)
      .filter(([, activity]) => activity.status !== 'PASS').map(([name, activity]) => `${name} ${activity.status}`).sort();
    expect(open).toEqual(['hardware PENDING', 'mcdc-coverage NOT_APPLICABLE', 'target-compilation NOT_RUN']);
    expect(log).toContain('add --target <id>');
  }, 180_000);

  it('refuses an unknown option, an unknown target and an invalid justification file', async () => {
    expect((await verify(['--modle', FLOW])).errors).toContain('Unknown or incomplete option: --modle');
    const target = await verify(['--model', FLOW, '--target', 'stm32']);
    expect(target.code).toBe(1);
    expect(target.errors).toContain('stm32f103c8t6');
    const file = join(mkdtempSync(join(tmpdir(), 'adia-gate-')), 'reviewed.json');
    writeFileSync(file, JSON.stringify({ schemaVersion: 1, modelHash: 'another', entries: [] }));
    const stale = await verify(['--model', FLOW, '--justifications', file]);
    expect(stale.code).toBe(1);
    expect(stale.errors).toContain('another version of the model');
  });
});

describe('additional cases', () => {
  it('are not part of an export', () => {
    const ir = load(FLOW);
    const manifest = (directedTests: boolean) => generateCArtifacts(ir, { includeVerificationPackage: true, directedTests })
      .files.find((file) => file.name === 'verification/test_manifest.json')!.content;
    expect(manifest(false)).not.toContain('SM-TC-DIR-');
    expect(manifest(true)).toContain('SM-TC-DIR-FLOW-LIMIT-');
    const production = (directedTests: boolean) => generateCArtifacts(ir, { includeVerificationPackage: true, directedTests })
      .files.filter((file) => file.name.startsWith('production/'));
    expect(production(true)).toEqual(production(false));
  });

  it('start in a complete configuration of every state', () => {
    const ir = load(PARALLEL);
    for (const id of Object.keys(ir.states)) {
      const active = new Set(configurationWith(ir, id));
      expect(active.has(id)).toBe(true);
      for (const layer of Object.values(ir.layers)) {
        if (layer.children.length === 0 || (layer.parentStateId !== null && !active.has(layer.parentStateId))) continue;
        expect(layer.children.filter((child) => active.has(child)).length).toBe(layer.decomposition === 'AND' ? layer.children.length : 1);
      }
    }
  });

  it('take only stores behind a test for a fault as unchanged after one', () => {
    const source = [
      'void SM_ST_A_Entry(ADIA_Instance_t *instance)', '{', '    instance->data.open = 1;',
      '    if (instance->error_status == SM_ERR_NONE) {', '        instance->data.kept = 2;', '        instance->data.open = 3;', '    }', '}', '',
    ].join('\n');
    expect(guardedStores(source).get('SM_ST_A_Entry')).toEqual(['kept']);
  });
});

describe('coverage justifications', () => {
  const ir = load(FLOW);
  const code = 'if (instance->data.count > 0) {';
  const gap: UncoveredCode = { file: 'production/sm_core.c', functionName: 'SM_Execute_State_1', line: 2, kind: 'branch', reason: '', requiredAction: '' };
  const entry = { functionName: gap.functionName, kind: gap.kind, code, reason: 'count is never negative', reviewedBy: 'A. Reviewer' };
  const file = (entries: unknown[], modelHash = ir.modelHash) => JSON.stringify({ schemaVersion: 1, modelHash, entries });
  const review = (entries: Parameters<typeof reviewGaps>[1], line = `    ${code}`) => reviewGaps(ir, entries, () => `\n${line}\n`);

  it('need a reason, a reviewer and the version of the model they were written for', () => {
    expect(parseProjectJustifications(file([entry]), ir.modelHash)).toEqual({ entries: [entry], problems: [] });
    expect(parseProjectJustifications(file([entry], 'old'), ir.modelHash).entries).toEqual([]);
    expect(parseProjectJustifications(file([{ ...entry, reason: ' ' }]), ir.modelHash).problems[0]).toContain('no reason');
    expect(parseProjectJustifications(file([entry, { ...entry, reviewedBy: '' }]), ir.modelHash).entries).toEqual([]);
    expect(parseProjectJustifications('{', ir.modelHash).problems).toHaveLength(1);
  });

  it('hold for the quoted code only and are reported when they match nothing', () => {
    const reviewed = review([entry]);
    expect(reviewed.unused()).toEqual([entry]);
    expect(reviewed.justify(gap)).toBe('count is never negative (reviewed by A. Reviewer)');
    expect(reviewed.unused()).toEqual([]);
    expect(review([entry], 'if (instance->data.count > 1) {').justify(gap)).toBeNull();
    expect(review([entry]).justify({ ...gap, kind: 'statement' })).toBeNull();
    expect(review([]).justify(gap)).toBeNull();
  });

  it('are written as a template that is not valid before it is filled in', () => {
    const template = justificationTemplate(ir.modelHash!, { 'branch-coverage': { details: { uncovered: [gap, gap] } } }, '/nowhere');
    expect(template.entries).toEqual([{ functionName: gap.functionName, kind: 'branch', code: '', reason: '', reviewedBy: '' }]);
    expect(parseProjectJustifications(JSON.stringify(template), ir.modelHash).entries).toEqual([]);
  });

  it('cover a test for a latched fault only where no statement before it can latch one', () => {
    const source = (first: string): string => [
      'void SM_Go(ADIA_Instance_t *instance)', '{', '    if (instance->error_status == SM_ERR_NONE) {',
      '        {', `            ${first}`, '            if (instance->error_status == SM_ERR_NONE) {', '                instance->data.a = 1;', '            }',
      '        }', '    }', '}', '',
    ].join('\n');
    const rows = (first: string, integers: string[] = []) => [...settledFaultTestRows([source(first)], new Set(integers))[0]];
    expect(rows('instance->data.b = 2;')).toEqual([6]);
    expect(rows('instance->data.b = SM_Div(instance, 1.0, 0.0);')).toEqual([]);
    const store = 'double sm_value = SM_Coerce_Integer(instance, (double)(((double)(instance->data.b) - (double)(10.0))), -128.0, 127.0, false);';
    expect(rows(store, ['b'])).toEqual([6]);
    expect(rows(store)).toEqual([]);
    expect(rows(store.replace(' - ', ' / '), ['b'])).toEqual([]);
  });
});
