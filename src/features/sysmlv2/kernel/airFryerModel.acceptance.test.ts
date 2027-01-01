/** The air fryer reference project (models/air_fryer) stays free of errors and gives the verdicts calculated by hand. */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startKernel } from './kernelTestClient';

const files = ['AirFryerLibrary.sysml', 'AirFryer.sysml'].map(path => ({ path, text: readFileSync(`models/air_fryer/${path}`, 'utf8') }));
let kernel: Awaited<ReturnType<typeof startKernel>>;
beforeAll(async () => { kernel = await startKernel(); }, 90_000);
afterAll(() => kernel?.stop());

test('no errors or warnings', async () => {
    const { diagnostics } = (await kernel.call('POST', '/adia/v1/analyze', { files })).body as any;
    expect(diagnostics.filter((item: any) => item.severity !== 'info')).toEqual([]);
});

test('verdicts: what the design holds is decided, what only a test or the chart can tell is not', async () => {
    const { rows } = (await kernel.call('POST', '/adia/v1/matrix', { files })).body as any;
    const verdicts = Object.fromEntries(rows.filter((row: any) => /^[FSE]-\d+$/.test(row.reqId ?? '')).map((row: any) => [row.reqId, row.verdict]));
    const open = ['F-5', 'F-7', 'S-1', 'S-8', 'S-9'];
    const all = [...Array.from({ length: 7 }, (_, i) => `F-${i + 1}`), ...Array.from({ length: 10 }, (_, i) => `S-${i + 1}`), 'E-1', 'E-2', 'E-3'];
    expect(verdicts).toEqual(Object.fromEntries(all.map(id => [id, open.includes(id) ? 'undetermined' : 'true'])));
});

test('the saved project is this model, with the chart of the control board and its requirement', () => {
    const saved = JSON.parse(readFileSync('models/air_fryer/Air_Fryer_Reference.adia', 'utf8'));
    expect(saved.modelingLanguage).toBe('sysml-v2');
    const text = (path: string) => saved.sysmlV2.files.find((file: any) => file.path === path).text as string;
    expect(text('AirFryerLibrary.sysml')).toBe(files[0].text);
    const own = text('AirFryer.sysml')
        .replace(/\n\t\t\tstate def ControlBoardControl \{[^]*?exhibit state control : ControlBoardControl;/, '')
        .replace(/\n\t\tverification def DrawerInterlockTest \{[^]*?\n\t\t\}/, '');
    expect(own).toBe(files[1].text);
});

test('calculated values: 1750 W at 230 V, and the mass of the bought parts', async () => {
    const limits = `package Check { private import AirFryer::*; private import SI::*;
        requirement <'C-1'> power { subject fryer : Structure::AirFryer = Structure::airFryer; require constraint { fryer.loadPower == 1750.0 [W] } }
        requirement <'C-2'> current { subject fryer : Structure::AirFryer = Structure::airFryer; require constraint { fryer.loadCurrent > 7.608 [A] and fryer.loadCurrent < 7.609 [A] } }
        requirement <'C-3'> mass { subject fryer : Structure::AirFryer = Structure::airFryer; require constraint { fryer.boughtMass > 1.5709 [kg] and fryer.boughtMass < 1.5711 [kg] } }
        verification values { subject fryer = Structure::airFryer; objective { verify power; verify current; verify mass; } }
    }`;
    const { rows } = (await kernel.call('POST', '/adia/v1/matrix', { files: [...files, { path: 'Check.sysml', text: limits }] })).body as any;
    expect(Object.fromEntries(rows.filter((row: any) => /^C-/.test(row.reqId ?? '')).map((row: any) => [row.reqId, row.verdict]))).toEqual({ 'C-1': 'true', 'C-2': 'true', 'C-3': 'true' });
});
