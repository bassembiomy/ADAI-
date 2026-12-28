// The SysML v2 text printed in the Help Center is read by the real kernel without an error, and gives the verdict the page promises.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { SYSML_V2_EXAMPLE, SYSML_V2_VIEW_EXAMPLE } from '../../../help/center/sysmlV2Pages';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });
const errors = (body: any) => body.diagnostics.filter((d: any) => d.severity === 'error').map((d: any) => `${d.code}: ${d.message}`);

it('the first model of the help is valid and its requirement holds', async () => {
  const files = [{ path: 'm.sysml', text: SYSML_V2_EXAMPLE }];
  expect(errors((await k.call('POST', '/adia/v1/analyze', { files })).body)).toEqual([]);
  const verdict = async (text: string) =>
    (await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text }] })).body.rows.map((row: any) => row.verdict);
  expect(await verdict(SYSML_V2_EXAMPLE)).toEqual(['true']);
  expect(await verdict(SYSML_V2_EXAMPLE.replace('1500 [W]', '2500 [W]'))).toEqual(['false']);
  expect(await verdict(SYSML_V2_EXAMPLE.replace('objective { verify powerLimit; }', ''))).toEqual(['undetermined']);
});

it('the example with a view and a viewpoint is valid', async () => {
  const files = [{ path: 'm.sysml', text: SYSML_V2_EXAMPLE }, { path: 'v.sysml', text: SYSML_V2_VIEW_EXAMPLE }];
  expect(errors((await k.call('POST', '/adia/v1/analyze', { files })).body)).toEqual([]);
});
