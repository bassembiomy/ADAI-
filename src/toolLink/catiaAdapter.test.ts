// The logic of adapters/catia.ps1 against a stand-in object model (testing/catiaMock.ps1), run by PowerShell.
// CATIA is not involved: this shows what the script decides, not what CATIA returns.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const pwsh = process.env.ADIA_PWSH || 'pwsh';
const available = (() => { try { execFileSync(pwsh, ['-NoProfile', '-Command', '1']); return true; } catch { return false; } })();
const dir = mkdtempSync(path.join(tmpdir(), 'adia catia ü-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const part = path.join(dir, 'frame.CATPart'); const product = path.join(dir, 'car.CATProduct'); const wheel = path.join(dir, 'wheel.CATPart'); const log = path.join(dir, 'log.txt');
beforeEach(() => { for (const f of [part, product, wheel]) writeFileSync(f, 'x'); writeFileSync(log, ''); });

const body = (name: string, material: string, volume: number) => ({ name, material, volume });
const plate = { type: 'part', bodies: [body('PartBody', 'Steel', 0.01)] };
const component = (name: string, more: object = {}) => ({ name, file: wheel, bodies: [body('PartBody', 'Alu', 0.02)], ...more });
const car = (...components: object[]) => ({ type: 'product', components });
const length = (name: string, value: number, more: object = {}) => ({ name, kind: 'Length', value, ...more });
function run(design: any, request: any = {}, spec: any = {}) {
  const specFile = path.join(dir, 'spec.json'); const q = path.join(dir, 'q.json'); const r = path.join(dir, 'r.json');
  writeFileSync(specFile, JSON.stringify({ log, densities: { Steel: 7800, Alu: 2700 }, started: true, openByUser: [], ...spec, design: { parameters: [], properties: {}, ...design } }));
  writeFileSync(q, JSON.stringify({ protocol: 1, action: 'run', file: design.type === 'part' ? part : product, configuration: null, inputs: [], outputs: [{ name: 'Mass', unit: 'kg' }], items: [], change: false, ...request }));
  rmSync(r, { force: true });
  execFileSync(pwsh, ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'adapters/catia.ps1'), q, r, '-MockApplication', path.join(__dirname, 'testing/catiaMock.ps1')],
    { env: { ...process.env, ADIA_MOCK_SPEC: specFile }, encoding: 'utf8' });
  return JSON.parse(readFileSync(r, 'utf8'));
}
const said = () => readFileSync(log, 'utf8');

describe.skipIf(!available)('CATIA V5 adapter against a stand-in (not CATIA)', { timeout: 60_000 }, () => {
  it('reports the mass properties in SI units, without dialogs, and closes what it started', () => {
    const reply = run(plate, { outputs: ['Mass', 'Volume', 'SurfaceArea', 'CenterOfMassY', 'Density'].map(name => ({ name })) });
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, changed: false, toolVersion: 'CATIA V5-6 R28 SP4', files: [part] });
    expect(reply.values.map((v: any) => [v.value, v.unit])).toEqual([[expect.closeTo(78, 9), 'kg'], [expect.closeTo(0.01, 12), 'm³'], [6, 'm²'], [0.2, 'm'], [expect.closeTo(7800, 6), 'kg/m³']]);
    expect(said()).toMatch(/open alerts=False[\s\S]*close[\s\S]*quit/);
    expect(said()).not.toMatch(/save/);
  });

  it('gives no mass when a body has no material: CATIA would count with a default density', () => {
    const bad = run({ type: 'part', bodies: [body('PartBody', 'Steel', 0.01), body('Rib', '', 0.001)] });
    expect(bad).toMatchObject({ ok: false, code: 'NO_VALUE' });
    expect(bad.message).toMatch(/Rib.*material|material.*Rib/);
    const assembly = run(car(component('wheel.1'), component('hub.1', { bodies: [body('PartBody', '', 0.001)] })));
    expect(assembly).toMatchObject({ ok: false, code: 'NO_VALUE' });
    expect(assembly.message).toContain('hub.1');
    // A shape of another format has no material that could be checked.
    expect(run(car(component('wheel.1'), component('motor.1', { file: path.join(dir, 'motor.cgr') })))).toMatchObject({ ok: false, code: 'NO_VALUE', message: expect.stringContaining('motor.cgr') });
    // The volume needs no material.
    expect(run({ type: 'part', bodies: [body('PartBody', '', 0.01)] }, { outputs: [{ name: 'Volume' }] })).toMatchObject({ ok: true, values: [{ value: 0.01, unit: 'm³' }] });
  });

  it('reads an assembly with its files, tells of deactivated components and names those it cannot load', () => {
    const reply = run(car(component('wheel.1'), component('wheel.2'), component('spare.1', { off: true })));
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, files: [product, wheel] });
    expect(reply.values[0].value).toBeCloseTo(108, 9);
    expect(reply.messages.join()).toMatch(/1 deactivated/);
    const missing = run(car(component('wheel.1'), component('axle.1', { missing: true })), { outputs: [{ name: 'Volume' }] });
    expect(missing).toMatchObject({ ok: false, code: 'TOOL_ERROR' });
    expect(missing.message).toContain('axle.1');
  });

  it('reads parameters with their unit, by full or short name', () => {
    const design = { ...plate, parameters: [length('Part1\\wheel', 300), { name: 'Part1\\tilt', kind: 'Angle', value: 12.5 }, { name: 'Part1\\count', kind: 'IntParam', value: 4 }, { name: 'Part1\\ratio', kind: 'RealParam', value: 0.5 },
      { name: 'Part1\\note', kind: 'StrParam', value: 'abc' }, { name: 'Part1\\load', kind: 'Dimension', value: 2000, text: '2000N' }] };
    const reply = run(design, { outputs: ['wheel', 'Part1\\wheel', 'parameter:tilt', 'count', 'ratio', 'load'].map(name => ({ name })) });
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true });
    expect(reply.values.map((v: any) => [v.value, v.unit])).toEqual([[300, 'mm'], [300, 'mm'], [12.5, 'deg'], [4, ''], [0.5, ''], [2000, 'N']]);
    expect(run(design, { outputs: [{ name: 'note' }] })).toMatchObject({ ok: false, code: 'NO_VALUE' });
    expect(run(design, { outputs: [{ name: 'nothing' }] }).message).toContain('nothing');
  });

  it('writes parameters only with permission, updates, and saves once', () => {
    const design = { ...plate, parameters: [length('Part1\\wheel', 300), length('Part1\\area', 5, { formula: 'Formula.1' }), { name: 'Part1\\count', kind: 'IntParam', value: 4 }, length('Part1\\fixed', 5, { mode: 0 })] };
    const inputs = [{ name: 'wheel', value: 0.35, unit: 'm' }];
    const refused = run(design, { inputs });
    expect(refused).toMatchObject({ ok: false, code: 'CHANGE_NOT_APPROVED' });
    expect(refused.message).toMatch(/300.*0\.35 m/);
    expect(said()).not.toMatch(/parameter|save/);
    const done = run(design, { inputs, change: true, outputs: [{ name: 'wheel' }] });
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true, changed: true, values: [{ value: 350, unit: 'mm' }] });
    expect(said()).toMatch(/parameter Part1\\wheel=350mm[\s\S]*update[\s\S]*save[\s\S]*close/);
    expect(said().match(/^save/gm)).toHaveLength(1);
    writeFileSync(log, '');
    expect(run(design, { inputs: [{ name: 'wheel', value: 300, unit: 'mm' }], change: true, outputs: [{ name: 'wheel' }] })).toMatchObject({ ok: true, changed: false });
    expect(said()).not.toMatch(/parameter|save/);
    expect(run(design, { inputs: [{ name: 'count', value: 5, unit: 'm' }], change: true }).message).toMatch(/no unit/);
    expect(run(design, { inputs: [{ name: 'area', value: 6, unit: 'mm' }], change: true }).message).toMatch(/formula/i);
    expect(run(design, { inputs: [{ name: 'fixed', value: 6, unit: 'mm' }], change: true }).message).toMatch(/cannot be changed|read-only/i);
    expect(said()).not.toMatch(/save/);
  });

  it('does not say "changed" when the file cannot be written or was not saved', () => {
    const design = { ...plate, parameters: [length('Part1\\wheel', 300)] };
    const inputs = [{ name: 'wheel', value: 350, unit: 'mm' }];
    expect(run({ ...design, readOnly: true }, { inputs, change: true })).toMatchObject({ ok: false, code: 'TOOL_ERROR', message: expect.stringMatching(/read-only/i) });
    expect(said()).not.toMatch(/save|parameter/);
    expect(run(design, { inputs, change: true }, { saveIgnored: true })).toMatchObject({ ok: false, code: 'TOOL_ERROR' });
    expect(run(design, { inputs, change: true }, { updateError: true }).message).toContain('Fillet.1');
    writeFileSync(log, '');
    expect(run(design, { inputs, change: true }, { savedMeanwhile: part })).toMatchObject({ ok: false, code: 'DESIGN_CHANGED' });
    expect(said()).not.toMatch(/^save/m);
    expect(readFileSync(part, 'utf8')).toBe('work of the designer');
  });

  it('refuses unsaved and out-of-date documents and leaves the work of the user alone', () => {
    const open = { openByUser: [part], started: false };
    expect(run(plate, {}, { ...open, unsaved: true })).toMatchObject({ ok: false, code: 'UNSAVED' });
    expect(run(plate, {}, open).ok).toBe(true);
    expect(said()).not.toMatch(/open|close|quit|update|save/);
    // Open in the CATIA of the user and not updated: nothing is recomputed behind their back.
    expect(run({ ...plate, stale: true }, {}, open)).toMatchObject({ ok: false, code: 'TOOL_ERROR', message: expect.stringMatching(/update/i) });
    expect(said()).not.toMatch(/update|save/);
  });

  it('says "busy", not "error", while CATIA cannot answer', () => {
    for (const code of [0x800706ba, 0x80010001, 0x80010108, 0x8001010a, 0x80080005]) expect(run(plate, {}, { comError: code | 0 }), code.toString(16)).toMatchObject({ ok: false, code: 'TOOL_BUSY' });
    expect(run(plate, {}, { comError: 0x80004005 | 0 })).toMatchObject({ code: 'TOOL_ERROR' });
  });

  it('writes requirement results as properties, once, and lists what can be chosen', () => {
    const design = { ...plate, properties: { 'ADIA R1': 'FALSE' }, parameters: [length('Part1\\wheel', 300), length('Part1\\hidden', 1, { hidden: true, mode: 1 }), length('Part1\\PartBody\\Pad.1\\FirstLimit\\Length', 20, { mode: 1 }), length('Part1\\area', 5, { formula: 'Formula.1' })] };
    const told = run(design, { action: 'feedback', change: true, items: [{ name: 'R1', text: 'FALSE' }, { name: 'R2', text: 'TRUE' }] });
    expect(told, JSON.stringify(told)).toMatchObject({ ok: true, changed: true });
    expect(said()).toContain('property ADIA R2=TRUE');
    expect(said()).not.toMatch(/ADIA R1/);
    expect(said().match(/^save/gm)).toHaveLength(1);
    expect(run(design, { action: 'feedback', change: false, items: [{ name: 'R2', text: 'TRUE' }] })).toMatchObject({ ok: false, code: 'CHANGE_NOT_APPROVED' });
    const names = run(design, { action: 'names' }).names;
    const of = (name: string) => names.find((n: any) => n.name === name);
    expect(of('Mass')).toMatchObject({ unit: 'kg', canSet: false });
    expect(of('wheel')).toMatchObject({ value: 300, unit: 'mm', canSet: true });
    expect(of('area')).toMatchObject({ canSet: false });
    expect(of('PartBody\\Pad.1\\FirstLimit\\Length')).toMatchObject({ value: 20, unit: 'mm' });
    expect(names.some((n: any) => /hidden/.test(n.name))).toBe(false);
  });

  it('refuses a configuration: CATIA documents have none', () => {
    expect(run(plate, { configuration: 'Long' })).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
  });
});
