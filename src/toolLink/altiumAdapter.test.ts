// The logic of adapters/altium.ps1 against a stand-in for the program (testing/altiumMock.ps1), run by PowerShell.
// Altium is not involved: this shows what ADIA makes of an answer, not that Altium runs adia_altium.pas.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const { findTool, BUILT_IN } = createRequire(import.meta.url)('./findTools.cjs');
const pwsh = process.env.ADIA_PWSH || 'pwsh';
const available = (() => { try { execFileSync(pwsh, ['-NoProfile', '-Command', '1']); return true; } catch { return false; } })();
const dir = mkdtempSync(path.join(tmpdir(), 'adia altium ü-')); const work = mkdtempSync(path.join(tmpdir(), 'adiaw-'));
afterAll(() => { rmSync(dir, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); });
const board = path.join(dir, 'Power Board ü.PcbDoc'); const log = path.join(dir, 'log.txt');
beforeEach(() => { writeFileSync(board, 'board of the designer'); writeFileSync(log, ''); });

const MIL = 10000; const MM = MIL / 0.0254;
// 100 x 80 mm with a cut corner, 1.6 mm thick.
const reply = { version: '24.1.2', width: Math.round(100 * MM), height: Math.round(80 * MM), area: 7900 * MM * MM, thickness: Math.round(1.6 * MM), signalLayers: 4, copperLayers: 6,
  components: 120, nets: 64, vias: 300, holes: 340, minTrack: 6 * MIL, minHole: Math.round(0.3 * MM), maxComponentHeight: Math.round(12.5 * MM) };
function run(request: any = {}, spec: any = {}) {
  const specFile = path.join(dir, 'spec.json'); const q = path.join(dir, 'q.json'); const r = path.join(dir, 'r.json');
  writeFileSync(specFile, JSON.stringify({ log, reply, ...spec }));
  writeFileSync(q, JSON.stringify({ protocol: 1, action: 'run', file: board, configuration: null, inputs: [], outputs: [{ name: 'BoardWidth' }], items: [], change: false, ...request }));
  rmSync(r, { force: true });
  execFileSync(pwsh, ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'adapters/altium.ps1'), q, r, '-MockStart', path.join(__dirname, 'testing/altiumMock.ps1'), '-WorkRoot', work, '-WaitSeconds', '3'],
    { env: { ...process.env, ADIA_MOCK_SPEC: specFile, ADIA_ALTIUM: 'C:\\Program Files\\Altium\\AD24\\X2.EXE' }, encoding: 'utf8' });
  return JSON.parse(readFileSync(r, 'utf8'));
}
const said = () => readFileSync(log, 'utf8');

describe.skipIf(!available)('Altium adapter against a stand-in (not Altium)', { timeout: 60_000 }, () => {
  it('reads the board from a copy, in mm, and leaves nothing behind', () => {
    const names = ['BoardWidth', 'BoardHeight', 'BoardArea', 'BoardThickness', 'SignalLayers', 'CopperLayers', 'Components', 'Nets', 'Vias', 'Holes', 'MinTrackWidth', 'MinHoleSize', 'MaxComponentHeight'];
    const got = run({ outputs: names.map(name => ({ name })) });
    expect(got, JSON.stringify(got)).toMatchObject({ ok: true, changed: false, files: [board], toolVersion: 'Altium Designer 24.1.2' });
    expect(got.values.map((v: any) => [v.name, v.value, v.unit])).toEqual([['BoardWidth', expect.closeTo(100, 4), 'mm'], ['BoardHeight', expect.closeTo(80, 4), 'mm'], ['BoardArea', expect.closeTo(7900, 3), 'mm²'],
      ['BoardThickness', expect.closeTo(1.6, 4), 'mm'], ['SignalLayers', 4, ''], ['CopperLayers', 6, ''], ['Components', 120, ''], ['Nets', 64, ''], ['Vias', 300, ''], ['Holes', 340, ''],
      ['MinTrackWidth', expect.closeTo(0.1524, 9), 'mm'], ['MinHoleSize', expect.closeTo(0.3, 4), 'mm'], ['MaxComponentHeight', expect.closeTo(12.5, 4), 'mm']]);
    expect(said()).toContain('board 1 board of the designer');
    expect(readFileSync(board, 'utf8')).toBe('board of the designer');
    expect(readdirSync(work)).toEqual([]);
  });

  it('lists the values that can be chosen, none of which can be set', () => {
    const got = run({ action: 'names' });
    expect(got, JSON.stringify(got)).toMatchObject({ ok: true });
    expect(got.names).toHaveLength(13);
    expect(got.names.every((n: any) => n.canSet === false)).toBe(true);
    expect(got.names.find((n: any) => n.name === 'MinTrackWidth')).toMatchObject({ unit: 'mm', value: expect.closeTo(0.1524, 9) });
  });

  it('gives no value for what the board does not have, and for an area that cannot be right', () => {
    const { minTrack, minHole, ...bare } = reply;
    expect(run({ outputs: [{ name: 'MinTrackWidth' }] }, { reply: bare })).toMatchObject({ ok: false, code: 'NO_VALUE', message: expect.stringContaining('MinTrackWidth') });
    expect(run({ outputs: [{ name: 'Components' }] }, { reply: bare })).toMatchObject({ ok: true });
    for (const area of [reply.area * 4, reply.area / 10000, 0]) expect(run({ outputs: [{ name: 'BoardArea' }] }, { reply: { ...reply, area } }), String(area)).toMatchObject({ ok: false, code: 'NO_VALUE' });
    expect(run({ outputs: [{ name: 'BoardWidth' }] }, { reply: { ...reply, width: 0 } })).toMatchObject({ ok: false, code: 'NO_VALUE' });
    expect(run({ outputs: [{ name: 'Weight' }] })).toMatchObject({ ok: false, code: 'NO_VALUE', message: expect.stringContaining('Weight') });
  });

  it('never changes a board', () => {
    expect(run({ inputs: [{ name: 'BoardWidth', value: 5, unit: 'mm' }], change: true })).toMatchObject({ ok: false, message: expect.stringMatching(/cannot change/i) });
    expect(run({ action: 'feedback', change: true, items: [{ name: 'R1', text: 'TRUE' }] })).toMatchObject({ ok: false });
    expect(said()).not.toContain('start');
  });

  it('says what happened when Altium does not answer, and cleans up', () => {
    expect(run({}, { silent: true })).toMatchObject({ ok: false, code: 'TOOL_ERROR', message: expect.stringMatching(/dialog/i) });
    expect(run({}, { hangs: true })).toMatchObject({ ok: false, code: 'TOOL_ERROR' });
    expect(run({}, { cut: true })).toMatchObject({ ok: false, code: 'TOOL_ERROR' });
    expect(run({}, { cannotStart: true })).toMatchObject({ ok: false, code: 'TOOL_ERROR', message: expect.stringContaining('cannot find') });
    expect(run({}, { reply: { error: 'The board could not be opened' } })).toMatchObject({ ok: false, code: 'TOOL_ERROR', message: expect.stringContaining('could not be opened') });
    expect(readdirSync(work)).toEqual([]);
  });

  it('gives no value of a board that was saved while it was read', () => {
    expect(run({}, { savedMeanwhile: board })).toMatchObject({ ok: false, code: 'DESIGN_CHANGED' });
  });
});

describe('finding CATIA and Altium', () => {
  const env = { SystemRoot: path.join(dir, 'win'), ProgramFiles: path.join(dir, 'pf'), PATH: '' };
  const shell = path.join(dir, 'win', 'System32', 'WindowsPowerShell', 'v1.0');
  const x2 = (folder: string) => { const file = path.join(dir, 'pf', 'Altium', folder, 'X2.EXE'); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, ''); return file; };
  const id = '{87FD6F40-E252-11D5-8040-0010B5FA1031}';

  it('CATIA by its registration, on Windows only', () => {
    expect(BUILT_IN['CATIA V5']).toMatchObject({ fileTypes: ['.catpart', '.catproduct'], canChange: true });
    expect(findTool('CATIA V5', { env, platform: 'linux' }).reason).toMatch(/Windows only/);
    expect(findTool('CATIA V5', { env, platform: 'win32', registry: () => null }).reason).toMatch(/not installed/);
  });

  it('Altium by its builds in the registry, the newest first, else by its folder; a path of the user wins', () => {
    expect(BUILT_IN.Altium).toMatchObject({ fileTypes: ['.pcbdoc'], canChange: false });
    expect(findTool('Altium', { env, platform: 'linux' }).reason).toMatch(/Windows only/);
    expect(findTool('Altium', { env, platform: 'win32', registryValues: () => [] }).reason).toMatch(/not found/);
    // Without PowerShell the adapter cannot run, whatever is installed.
    const ad9 = x2('AD9'); const ad24 = x2('AD24'); const odd = x2('Work');
    expect(findTool('Altium', { env, platform: 'win32', registryValues: () => [] }).reason).toMatch(/PowerShell/);
    mkdirSync(shell, { recursive: true }); writeFileSync(path.join(shell, 'powershell.exe'), '');
    const powershellFound = process.platform === 'win32' || findTool('Altium', { env, platform: 'win32', registryValues: () => [] }).path;
    if (!powershellFound) return; // Windows paths are not files on this system.
    expect(findTool('Altium', { env, platform: 'win32', registryValues: () => [] }).path).toBe(ad24);
    const builds = [{ ProgramsInstallPath: path.dirname(ad9), Version: '9.3.1' }, { ProgramsInstallPath: path.dirname(odd), Version: '25.0.2' }, { ProgramsInstallPath: path.join(dir, 'gone'), Version: '26.0.0' }];
    expect(findTool('Altium', { env, platform: 'win32', registryValues: () => builds }).path).toBe(odd);
    expect(findTool('Altium', { env, platform: 'win32', userPath: ad9, registryValues: () => builds }).path).toBe(ad9);
    expect(findTool('CATIA V5', { env, platform: 'win32', registry: (key: string) => (/LocalServer32/.test(key) ? '"C:\\Program Files\\Dassault Systemes\\B28\\win_b64\\code\\bin\\CNEXT.exe" /automation' : id) }).path).toMatch(/CNEXT\.exe$/);
  });
});
