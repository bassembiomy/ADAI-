/**
 * The editor's live validation runs the C generator for its errors and warnings only (App.tsx performValidation).
 * `diagnosticsOnly` skips planning and rendering the generated unit-test package (the planner drives the reference
 * interpreter through every transition: minutes on a 250-state chart) and must change nothing else.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import { triggerlessCorpus } from './smEventTriggersAcceptanceCorpus';
import { flatOrFixture, historyFixture, hybridXBridgesFixture, nestedAndFixture, parallelHistoryFixture } from './smFixtures';

type Chart = Parameters<typeof generateMISRACCode>[0];
const diagnostics = (result: ReturnType<typeof generateMISRACCode>) => ({
  errors: result.errors.map(({ type, message, source, elementId }) => ({ type, message, source, elementId })),
  warnings: result.warnings,
});
/** The unit-test package and the work products that are derived from its manifest. */
const isTestPackageFile = (name: string) => name.startsWith('tests/') || [
  'verification/test_manifest.json', 'verification/misra_compliance_report.md', 'verification/traceability_matrix.csv',
  'verification/traceability_report.md', 'verification/certification_workproducts.md', 'INTEGRATION_GUIDE.md',
].includes(name);

const charts: Array<[string, Chart]> = [
  ['flatOr', flatOrFixture() as never],
  ['shallowHistory', historyFixture('shallow') as never],
  ['deepHistory', historyFixture('deep') as never],
  ['hybridXBridges', hybridXBridgesFixture() as never],
  ['nestedAnd', nestedAndFixture() as never],
  ['parallelOrder', parallelHistoryFixture('parallel-order') as never],
  ['parallelParentExit', parallelHistoryFixture('parallel-parent-exit') as never],
  ['parallelTerminal', parallelHistoryFixture('parallel-terminal') as never],
  ...triggerlessCorpus().map(({ name, model }) => [name, model as never] as [string, Chart]),
];

describe('generateMISRACCode diagnosticsOnly (live validation)', () => {
  it('the corpus holds a chart Generate C/H refuses, so error equality is exercised', () => {
    expect(charts.some(([, chart]) => generateMISRACCode(chart).errors.length > 0)).toBe(true);
  });

  for (const [name, chart] of charts) {
    it(`${name}: same errors and warnings as Generate C/H, every file but the unit-test package and its work products unchanged`, () => {
      const full = generateMISRACCode(chart);
      const quick = generateMISRACCode(chart, { diagnosticsOnly: true });
      expect(diagnostics(quick)).toEqual(diagnostics(full));
      expect(quick.files.filter((file) => isTestPackageFile(file.name))).toEqual([]);
      expect(quick.files).toEqual(full.files.filter((file) => !isTestPackageFile(file.name)));
    });
  }

  it('the same holds with the options the editor passes (signal names, operation signatures)', () => {
    const chart = hybridXBridgesFixture() as never as Chart;
    const options = { signalNames: new Map([['sig_1', 'Go']]), operationSignatures: ['reset()'] };
    expect(diagnostics(generateMISRACCode(chart, { ...options, diagnosticsOnly: true })))
      .toEqual(diagnostics(generateMISRACCode(chart, options)));
  });

  it('the editor validation asks for diagnostics only; Generate C/H still renders the whole package', () => {
    const app = readFileSync(join(__dirname, '../../App.tsx'), 'utf8');
    const validation = app.slice(app.indexOf('const performValidation = useCallback'), app.indexOf('const validateModel = useCallback'));
    expect(validation).toMatch(/generateMISRACCode\([\s\S]{0,400}?\{ signalNames, operationSignatures, diagnosticsOnly: true \}\)/);
    const generate = app.slice(app.indexOf('const generateCode = useCallback'));
    // The button asks for everything; only the menu entry "code only" leaves the unit tests and documents out.
    expect(generate).toContain('generateMISRACCodeOffThread(chart, { signalNames, operationSignatures, requirementLinks, ...(withTests ? {} : { includeVerificationPackage: false }) },');
    expect(app.match(/generateCode\((?:true|false)\)/g)).toEqual(['generateCode(true)', 'generateCode(false)']);
  });
});
