/** Planner-owned: every package Generate C/H produces passes the checks the app runs before it shows the files. */
import { expect, it } from 'vitest';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import { triggerlessCorpus } from './smEventTriggersAcceptanceCorpus';
import { auditGeneratedFiles, filesWithUnbalancedComments } from './smGeneratedCodeAudit';

it('the app accepts the generated package of every corpus chart', () => {
  let packages = 0;
  for (const { name, model } of triggerlessCorpus()) {
    const { files, errors } = generateMISRACCode({ ...model, hilConfig: undefined } as never);
    if (errors.length > 0) continue;
    packages += 1;
    expect(filesWithUnbalancedComments(files), name).toEqual([]);
    expect(auditGeneratedFiles(files), name).toEqual([]);
  }
  expect(packages).toBeGreaterThan(5);
}, 300_000);

it('an open comment in a C file is still reported, a glob in a report is not', () => {
  expect(filesWithUnbalancedComments([
    { name: 'production/a.c', content: '/* open' }, { name: 'verification/r.md', content: '`production/*.c`' },
  ])).toEqual(['production/a.c']);
});
