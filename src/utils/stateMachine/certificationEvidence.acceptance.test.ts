/**
 * Planner-owned acceptance tests - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-sm-codegen-certification-readiness.md (WP-C, WP-D).
 *
 * A gate that measured nothing is never PASS, and no screen or report claims a standard without evidence.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import { createStateMachineVerificationReport } from '../../features/reporting/generators/createStateMachineVerificationReport';
import { BUILTIN_ANALYSIS_TOOLS, createToolIdAnalysisAdapter } from './smAnalysisRunner';
import { measureCoverage, parseGcovJson } from './smCoverageRunner';
import { flatOrFixture, historyFixture } from './smFixtures';
import { MISRA_C2012_CATEGORIES } from './smMisraCompliance';
import { buildSemanticModel } from './smSemanticBuilder';

let workspace: GeneratedCodeTestWorkspace;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('certification-evidence'); });
afterAll(() => workspace.cleanup());

const copy = <V>(value: V): V => JSON.parse(JSON.stringify(value)) as V;
const irOf = (model: unknown) => buildSemanticModel(copy(model) as never).ir!;
const write = (dir: string, files: ReadonlyArray<{ name: string; content: string }>) => {
  for (const file of files) {
    mkdirSync(dirname(join(dir, file.name)), { recursive: true });
    writeFileSync(join(dir, file.name), file.content);
  }
};

describe('EV-1 the MISRA gate reads the findings of the tool', () => {
  const analyse = async (name: string, source: string) => {
    const dir = join(workspace.directory, name);
    write(dir, [{ name: 'seeded.c', content: source }]);
    return createToolIdAnalysisAdapter().run({
      activity: 'misra-analysis', sourceDir: dir, standard: 'c11', tool: BUILTIN_ANALYSIS_TOOLS['cppcheck-misra'],
    });
  };

  it('a Required violation (17.2 recursion) fails the gate and is counted as required', async () => {
    const result = await analyse('required',
      'int seeded(int n);\nint seeded(int n)\n{\n    int r = 0;\n    if (n > 0) {\n        r = seeded(n - 1);\n    }\n    return r;\n}\n');
    expect(result.status).toBe('FAIL');
    expect(result.details!.requiredCount).toBeGreaterThan(0);
    expect(result.details!.locations.map((entry) => entry.ruleId).join()).toContain('17.2');
  }, 60_000);

  it('an Advisory violation (15.5) is counted as advisory and does not fail the gate', async () => {
    const result = await analyse('advisory',
      'int seeded(int n);\nint seeded(int n)\n{\n    if (n > 0) {\n        return 1;\n    }\n    return 0;\n}\n');
    expect(result.details!.advisoryCount).toBeGreaterThan(0);
    expect(result.details!.requiredCount + result.details!.mandatoryCount).toBe(0);
    expect(result.status).toBe('PASS');
  }, 60_000);

  it('the category table is the one of MISRA C:2012', () => {
    expect(MISRA_C2012_CATEGORIES).toMatchObject({
      '9.1': 'Mandatory', '17.3': 'Mandatory', '17.4': 'Mandatory', '17.6': 'Mandatory', '21.17': 'Mandatory', '22.2': 'Mandatory',
      '2.1': 'Required', '5.5': 'Required', '10.8': 'Required', '14.3': 'Required', '15.7': 'Required', '16.3': 'Required', '17.2': 'Required',
      '2.5': 'Advisory', '8.7': 'Advisory', '8.9': 'Advisory', '12.1': 'Advisory', '15.5': 'Advisory', '20.1': 'Advisory',
    });
  });
});

describe('EV-2 coverage is measured on the production code', () => {
  const measured = async (name: string, requireMcdc: boolean) => {
    const model = copy(flatOrFixture());
    model.verification.requireMcdc = requireMcdc;
    const generated = generateMISRACCode(model as never);
    expect(generated.errors).toEqual([]);
    const dir = join(workspace.directory, name);
    write(dir, generated.files);
    return measureCoverage({ packageDirectory: dir, verification: irOf(model).verification, safetyMode: false });
  };

  it('no measured line is never 100 %', () => {
    const verification = irOf(flatOrFixture()).verification;
    const { statement, branch } = parseGcovJson({ files: [] }, { verification, safetyMode: false });
    for (const result of [statement, branch]) {
      expect(result.status).not.toBe('PASS');
      expect(result.details!.measuredPercent).toBe(0);
    }
  });

  it('statement and branch coverage count the lines of the generated core', async () => {
    const { statement, branch } = await measured('coverage', false);
    expect(statement.details!.total).toBeGreaterThan(100);
    expect(branch.details!.total).toBeGreaterThan(40);
    expect(statement.details!.covered).toBeLessThanOrEqual(statement.details!.total);
  }, 90_000);

  it('MC/DC is measured with clang whenever the model requires it, also outside safety mode', async () => {
    const { mcdc } = await measured('mcdc', true);
    expect(['PASS', 'FAIL']).toContain(mcdc.status);
    expect(mcdc.details!.total).toBeGreaterThan(0);
    expect(JSON.stringify(mcdc.command)).toContain('-fcoverage-mcdc');
  }, 90_000);
});

describe('EV-3 no claim without evidence', () => {
  it('the HIL workspace shows no fixed compliance result', () => {
    const source = readFileSync('src/components/hil/HILWorkspace.tsx', 'utf8');
    expect(source).not.toMatch(/100% Passed|IEC 61508 SIL2|ISO 26262 ASIL-B|EN 50128 SW-SIL4/);
  });

  it('the agent never fills a verification report with invented numbers', () => {
    const source = readFileSync('src/agent/toolAdapters/adiaProjectAdapter.ts', 'utf8');
    expect(source).not.toMatch(/reachabilityPercent:\s*100|'Init',\s*'Active',\s*'Safe',\s*'Halt'/);
  });

  it('the verification report without a bundle says that verification was not run', () => {
    const report = createStateMachineVerificationReport({
      modelName: 'M', reachabilityPercent: 100, stateCount: 2, transitionCount: 1, reachableStates: ['A', 'B'],
      unreachableStates: [], hasDeadlocks: false,
    });
    expect(report.header.status).toMatch(/not run/i);
    expect(JSON.stringify(report)).not.toMatch(/Formal(ly)? verif/i);
    expect(report.header.safetyClassification ?? '').not.toMatch(/ISO 26262|IEC 61508/);
  });
});

describe('EV-4 evidence is tied to the model', () => {
  it('the model hash is a SHA-256 of the behaviour: stable, layout-independent, changed by a guard', () => {
    const base = irOf(flatOrFixture());
    expect(base.modelHash).toMatch(/^[0-9a-f]{64}$/);
    const moved = copy(flatOrFixture());
    moved.states[0].x = 500;
    expect(irOf(moved).modelHash).toBe(base.modelHash);
    const changed = copy(flatOrFixture());
    changed.transitions[0].condition = '!go';
    expect(irOf(changed).modelHash).not.toBe(base.modelHash);
  });

  it('App.tsx stamps no time into generated files and passes the requirement links', () => {
    const source = readFileSync('src/App.tsx', 'utf8');
    const start = source.indexOf('const generateCode = useCallback');
    const generateCode = source.slice(start, start + 9000);
    expect(generateCode).not.toMatch(/const timestamp = new Date\(\)/);
    expect(generateCode).toMatch(/generateMISRACCodeOffThread\(chart, \{[^}]*requirementLinks/);
  });
});

describe('EV-5 the exported package carries the assessment work products', () => {
  const requirementLinks = new Map([['t_ab', ['REQ-1']]]);
  const packageOf = (model: unknown) => generateMISRACCode(copy(model) as never, { requirementLinks }).files;
  const file = (files: ReturnType<typeof packageOf>, name: string) => {
    const found = files.find((entry) => entry.name === `verification/${name}`);
    expect(found, name).toBeDefined();
    return found!.content;
  };

  it('MISRA Compliance:2020 documents: enforcement plan, re-categorisation plan, summary with deviations', () => {
    const report = file(packageOf(flatOrFixture()), 'misra_compliance_report.md');
    for (const heading of ['Guideline Enforcement Plan', 'Guideline Re-categorization Plan', 'Guideline Compliance Summary', 'Deviation Records']) {
      expect(report).toContain(heading);
    }
    for (const rule of ['Rule 17.2', 'Rule 15.7', 'Rule 16.3', 'Rule 9.1', 'Dir 4.1']) expect(report).toContain(rule);
    // The generator has not run the checker: it must not claim the result.
    expect(report).toMatch(/NOT RUN/);
    expect(report).not.toMatch(/is MISRA compliant|fully compliant/i);
  });

  it('requirement -> model -> code line -> test matrix, with the untraced elements listed', () => {
    const files = packageOf(flatOrFixture());
    const [header, ...rows] = file(files, 'traceability_matrix.csv').trim().split('\n');
    expect(header).toBe('requirement,element_kind,element_id,element_name,file,line,symbol,test_cases');
    const row = rows.map((entry) => entry.split(',')).find((entry) => entry[2] === 't_ab' && entry[0] === 'REQ-1');
    expect(row).toBeDefined();
    const code = files.find((entry) => entry.name === row![4])!.content.split('\n');
    expect(code.slice(Number(row![5]) - 1, Number(row![5]) + 6).join('\n').toLowerCase()).toContain('t_ab');
    expect(row![7]).not.toBe('');
    // State a has no requirement: listed with an empty requirement, not with an invented one.
    expect(rows.some((entry) => entry.startsWith(',state,a,'))).toBe(true);
  });

  it('certification summary: every work product has a status, limits are stated, nothing is claimed as certified', () => {
    const summary = file(packageOf(historyFixture('deep')), 'certification_workproducts.md');
    for (const standard of ['ISO 26262-6', 'ISO 26262-8', 'IEC 61508-3', 'DO-178C', 'DO-330', 'EN 50128', 'IEC 62304',
      'IEEE 754', 'IEEE 1012', 'ISO/IEC/IEEE 29119']) expect(summary).toContain(standard);
    for (const topic of ['recursion', 'dynamic memory', 'stack', 'Known limitations', 'tool classification']) {
      expect(summary.toLowerCase()).toContain(topic.toLowerCase());
    }
    expect(summary).toMatch(/independent assess/i);
    expect(summary).not.toMatch(/\bis certified\b|\bcertified to\b/i);
  });
});
