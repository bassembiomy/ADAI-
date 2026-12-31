/** The full test model (models/sysmlv2_full_test) stays free of errors, uses every kind and gives the verdicts calculated by hand. */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startKernel } from './kernelTestClient';

const files = ['DroneLibrary.sysml', 'DeliveryDrone.sysml', 'KernelForms.kerml']
    .map(path => ({ path, text: readFileSync(`models/sysmlv2_full_test/${path}`, 'utf8') }));
let kernel: Awaited<ReturnType<typeof startKernel>>;
beforeAll(async () => { kernel = await startKernel(); }, 90_000);
afterAll(() => kernel?.stop());

test('no errors or warnings, and every element kind ADIA offers is used', async () => {
    const { elements, diagnostics } = (await kernel.call('POST', '/adia/v1/analyze', { files })).body as any;
    expect(diagnostics.filter((item: any) => item.severity !== 'info')).toEqual([]);
    const used = new Set(elements.map((item: any) => item['@type']));
    const kinds = (await kernel.call('GET', '/adia/v1/kinds')).body as unknown as { kind: string; metaclass: string }[];
    expect(kinds.length).toBeGreaterThan(100);
    expect(kinds.filter(kind => !used.has(kind.metaclass)).map(kind => kind.kind)).toEqual([]);
});

test('the verdicts of the requirements the kernel can decide', async () => {
    const { rows } = (await kernel.call('POST', '/adia/v1/matrix', { files })).body as any;
    const verdicts = Object.fromEntries(rows.filter((row: any) => row.reqId).map((row: any) => [row.reqId, row.verdict]));
    // 6.6 kg <= 8 kg; 1.8 MJ / 1000 W = 30 min >= 20 min; 64 > 60 fails on purpose; R-4, R-5 and R-7 are decided by tools.
    expect(verdicts).toMatchObject({ 'R-1': 'true', 'R-2': 'true', 'R-3': 'false', 'R-6': 'true', 'R-4': 'undetermined', 'R-5': 'undetermined', 'R-7': 'undetermined' });
});
