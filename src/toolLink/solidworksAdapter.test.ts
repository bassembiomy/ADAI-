// The logic of adapters/solidworks.ps1 against a stand-in object model (testing/solidworksMock.ps1), run by PowerShell.
// SOLIDWORKS is not involved: this shows what the script decides, not what SOLIDWORKS returns.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const pwsh = process.env.ADIA_PWSH || 'pwsh';
const available = (() => { try { execFileSync(pwsh, ['-NoProfile', '-Command', '1']); return true; } catch { return false; } })();
const dir = mkdtempSync(path.join(tmpdir(), 'adia sw ü-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const part = path.join(dir, 'frame.sldprt'); const assembly = path.join(dir, 'car.sldasm'); const log = path.join(dir, 'log.txt');
const database = path.join(dir, 'mock materials.sldmat');
writeFileSync(part, 'x'); writeFileSync(assembly, 'x');
writeFileSync(database, '<?xml version="1.0"?><mstns:materials xmlns:mstns="urn:x"><classification name="c">'
  + '<material name="Steel"><physicalproperties><DENS value="7800"/></physicalproperties></material>'
  + '<material name="Alu"><physicalproperties><DENS value="2700"/></physicalproperties></material></classification></mstns:materials>');
beforeEach(() => writeFileSync(log, ''));

const component = (name: string, material: string, volume: number, more: object = {}) =>
  ({ name, state: 2, bodies: [{ material, volume }], ...more });
function run(design: any, request: any = {}, spec: any = {}) {
  const file = design.type === 1 ? part : assembly;
  const specFile = path.join(dir, 'spec.json'); const q = path.join(dir, 'q.json'); const r = path.join(dir, 'r.json');
  writeFileSync(specFile, JSON.stringify({
    log, database, densities: { Steel: 7800, Alu: 2700 }, massScale: 1, started: true, openByUser: [], unsaved: [], dependencies: [], ...spec,
    design: { globals: [], dimensions: {}, features: [], properties: {}, components: [], bodies: [], errors: [], ...design },
  }));
  writeFileSync(q, JSON.stringify({ protocol: 1, action: 'run', file, configuration: null, inputs: [], outputs: [{ name: 'Mass', unit: 'kg' }], items: [], change: false, ...request }));
  rmSync(r, { force: true });
  execFileSync(pwsh, ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'adapters/solidworks.ps1'), q, r, '-MockApplication', path.join(__dirname, 'testing/solidworksMock.ps1')],
    { env: { ...process.env, ADIA_MOCK_SPEC: specFile }, encoding: 'utf8' });
  return JSON.parse(readFileSync(r, 'utf8'));
}
const said = () => readFileSync(log, 'utf8');
const car = (more: object = {}) => ({ type: 2, components: [component('frame-1', 'Steel', 0.01), component('body-1', 'Alu', 0.02)], ...more });
const plate = { type: 1, bodies: [{ material: 'Steel', volume: 0.01 }] };

describe.skipIf(!available)('SolidWorks adapter against a stand-in (not SOLIDWORKS)', { timeout: 60_000 }, () => {
  it('reports the checked mass in kg, opens read-only and closes what it started', () => {
    const reply = run(car(), { outputs: [{ name: 'Mass' }, { name: 'Volume' }, { name: 'CenterOfMassY' }, { name: 'Density' }] });
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, changed: false, toolVersion: 'SOLIDWORKS 33.0.0' });
    expect(reply.values.map((v: any) => v.value)).toEqual([expect.closeTo(132, 9), expect.closeTo(0.03, 9), 0.2, expect.closeTo(4400, 6)]);
    expect(reply.values.map((v: any) => v.unit)).toEqual(['kg', 'm³', 'm', 'kg/m³']);
    expect(said()).toMatch(/open options=3[\s\S]*close[\s\S]*exit/);
  });

  it('converts grams only when the materials prove it, and refuses a number that fits neither', () => {
    const grams = run(plate, {}, { massScale: 1000 });
    expect(grams.values[0].value).toBeCloseTo(78, 9);
    expect(grams.messages.join()).toMatch(/grams/);
    expect(run(plate, {}, { massScale: 2 })).toMatchObject({ ok: false, code: 'NO_VALUE' });
  });

  it('gives no mass when a part has no material, but does with an overridden mass', () => {
    const bad = run(car({ components: [component('frame-1', 'Steel', 0.01), component('bracket-2', '', 0.001)] }));
    expect(bad).toMatchObject({ ok: false, code: 'NO_VALUE' });
    expect(bad.message).toContain('bracket-2');
    const overridden = run(car({ components: [component('frame-1', 'Steel', 0.01), component('motor-1', '', 0.001, { override: true, overrideMass: 12 })] }));
    expect(overridden.ok, JSON.stringify(overridden)).toBe(true);
    expect(overridden.values[0].value).toBeCloseTo(90, 9);
    expect(run(plate.type === 1 ? { type: 1, bodies: [{ material: '', volume: 0.01 }] } : plate).message).toMatch(/material/);
    expect(run({ type: 1, bodies: [{ material: 'Unobtainium', volume: 0.01 }] })).toMatchObject({ ok: false, code: 'NO_VALUE' });
  });

  it('resolves lightweight components, names those it cannot load, and counts suppressed ones', () => {
    const light = run(car({ components: [component('a-1', 'Steel', 0.01, { state: 1 }), component('b-1', 'Alu', 0.02, { state: 0 })] }));
    expect(light.values[0].value).toBeCloseTo(78, 9);
    expect(light.messages.join()).toMatch(/1 suppressed/);
    expect(said()).toContain('resolve');
    for (const broken of [{ state: 1, stuck: true }, { missing: true }]) {
      const reply = run(car({ components: [component('wheel-3', 'Steel', 0.01, broken)] }), { outputs: [{ name: 'Volume' }] });
      expect(reply).toMatchObject({ ok: false, code: 'TOOL_ERROR' });
      expect(reply.message).toContain('wheel-3');
    }
  });

  it('refuses unsaved documents and rebuild errors, and leaves the user\'s documents and SOLIDWORKS alone', () => {
    const unsaved = run(plate, {}, { openByUser: ['frame.sldprt'], unsaved: ['frame.sldprt'], started: false });
    expect(unsaved).toMatchObject({ ok: false, code: 'UNSAVED' });
    expect(said()).not.toMatch(/close|exit/);
    expect(run(plate, {}, { openByUser: ['frame.sldprt'], started: false }).ok).toBe(true);
    expect(said()).not.toMatch(/open|close|exit|rebuild/);
    const broken = run({ ...plate, errors: ['Fillet1'] });
    expect(broken.message).toContain('Fillet1');
    expect(said()).toMatch(/close[\s\S]*exit/);
  });

  it('writes global variables and dimensions only with permission, and saves once', () => {
    const design = { ...plate, globals: ['"wheel"= 300mm', '"count"= 4', '"area"= "wheel" * 2'], dimensions: { 'D1@Sketch1@frame.Part': 0.1 } };
    const inputs = [{ name: 'wheel', value: 0.35, unit: 'm' }, { name: 'D1@Sketch1@frame.Part', value: 0.2, unit: 'm' }];
    const refused = run(design, { inputs });
    expect(refused).toMatchObject({ ok: false, code: 'CHANGE_NOT_APPROVED' });
    expect(refused.message).toMatch(/300mm.*0\.35 m/);
    expect(said()).not.toMatch(/equation|dimension|save/);
    const done = run(design, { inputs, change: true, outputs: [{ name: 'global:wheel' }, { name: 'D1@Sketch1@frame.Part' }, { name: 'global:count' }] });
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true, changed: true });
    expect(done.values.map((v: any) => [v.value, v.unit])).toEqual([[350, 'mm'], [0.2, 'm'], [4, '']]);
    expect(said()).toContain('equation "wheel" = 350mm');
    expect(said().match(/save/g)).toHaveLength(1);
    expect(said()).toMatch(/open options=1/);
    // The same value is not written again.
    writeFileSync(log, '');
    expect(run(design, { inputs: [{ name: 'wheel', value: 300, unit: 'mm' }], change: true, outputs: [{ name: 'wheel' }] })).toMatchObject({ ok: true, changed: false });
    expect(said()).not.toContain('save');
    // No unit in the equation: a value with a unit is not written; a computed variable is not overwritten.
    expect(run(design, { inputs: [{ name: 'count', value: 5, unit: 'm' }], change: true }).message).toMatch(/no unit/);
    expect(run(design, { inputs: [{ name: 'area', value: 5, unit: '' }], change: true }).message).toMatch(/computed/);
  });

  it('says "busy", not "error", while SOLIDWORKS opens or closes, so that it is asked again', () => {
    for (const code of [0x800706ba, 0x80010108, 0x8001010a, 0x80080005]) {
      expect(run(plate, {}, { comError: code | 0 }), code.toString(16)).toMatchObject({ ok: false, code: 'TOOL_BUSY' });
    }
    expect(run(plate, {}, { comError: 0x80004005 | 0 })).toMatchObject({ code: 'TOOL_ERROR' }); // an unspecified failure stays an error
    // It ended while it was asked: its last answer (here: rebuild errors) says nothing about the design.
    const broken = { ...plate, errors: ['Fillet1'] };
    expect(run(broken, {}, { process: 2 ** 30 })).toMatchObject({ code: 'TOOL_BUSY' });
    expect(run(broken, {}, { process: process.pid })).toMatchObject({ code: 'TOOL_ERROR' });
  });

  it('does not save over a design that someone else saved meanwhile', () => {
    const inputs = [{ name: 'wheel', value: 0.35, unit: 'm' }];
    const reply = run({ ...plate, globals: ['"wheel"= 300mm'] }, { inputs, change: true }, { savedMeanwhile: part });
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: false, code: 'DESIGN_CHANGED' });
    expect(said()).not.toMatch(/^save/m);
    expect(readFileSync(part, 'utf8')).toBe('work of the designer');
  });

  it('switches the configuration and back, reads custom properties, and writes results as properties', () => {
    const design = { ...plate, configurations: ['Default', 'Long'], properties: { Weight: '12.5', Note: 'abc', 'ADIA R1': 'FALSE' } };
    const reply = run(design, { configuration: 'Long', outputs: [{ name: 'property:Weight' }] });
    expect(reply.values[0]).toMatchObject({ value: 12.5, unit: '' });
    expect(said()).toMatch(/configuration Long[\s\S]*configuration Default/);
    expect(run(design, { configuration: 'No such' }).message).toContain('No such');
    expect(run(design, { outputs: [{ name: 'property:Note' }] })).toMatchObject({ code: 'NO_VALUE' });
    writeFileSync(log, '');
    const told = run(design, { action: 'feedback', change: true, items: [{ name: 'R1', text: 'FALSE' }, { name: 'R2', text: 'TRUE' }] });
    expect(told).toMatchObject({ ok: true, changed: true });
    expect(said()).toContain('property ADIA R2=TRUE');
    expect(said()).not.toContain('property ADIA R1');
    expect(said().match(/save/g)).toHaveLength(1);
    const names = run({ ...design, globals: ['"wheel"= 300mm'] }, { action: 'names' });
    expect(names.names.map((n: any) => n.name)).toEqual(expect.arrayContaining(['Mass', 'global:wheel', 'property:Weight']));
    expect(existsSync(part)).toBe(true);
  });

  it('lists the dimensions of the document once each, sub-features included, and keeps the list when one feature fails', () => {
    const dim = (full: string, value: number, more: object = {}) => ({ full, value, type: 0, ...more });
    const features = [
      { dimensions: [dim('D1@Sketch1@frame.Part', 0.1), dim('D2@Sketch1@frame.Part', Math.PI, { type: 1, driven: 1 })],
        sub: [{ dimensions: [dim('D1@Distance1@frame.Part', 0.25)] }, { dimensions: [dim('D1@Sketch1@frame.Part', 0.1)] }] },
      { broken: true, dimensions: [dim('D1@Lost@frame.Part', 1)] },
      { dimensions: [dim('D1@Sketch9@wheel<1>@car.Assembly', 1), dim('D1@Boss@frame.Part', 0.02)] },
    ];
    const reply = run({ ...plate, features, globals: ['"wheel"= 300mm'] }, { action: 'names' });
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true });
    const found = reply.names.filter((n: any) => n.label.startsWith('Dimension '));
    expect(found.map((n: any) => [n.name, n.value, n.unit, n.canSet])).toEqual([
      ['D1@Sketch1', 0.1, 'm', true], ['D2@Sketch1', expect.closeTo(Math.PI, 9), 'rad', false],
      ['D1@Distance1', 0.25, 'm', true], ['D1@Boss', 0.02, 'm', true]]);
    expect(found[0].label).toBe('Dimension D1@Sketch1');
    expect(reply.names.map((n: any) => n.name)).toEqual(expect.arrayContaining(['Mass', 'global:wheel']));
    // A listed name is one that can be read and set.
    const set = run({ ...plate, features }, { inputs: [{ name: 'D1@Sketch1', value: 0.2, unit: 'm' }], change: true, outputs: [{ name: 'D1@Sketch1' }] });
    expect(set, JSON.stringify(set)).toMatchObject({ ok: true, changed: true, values: [{ value: 0.2, unit: 'm' }] });
  });
});
