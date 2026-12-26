// Further tests of the tool host with the real programs where they exist (ADIA_FREECAD, octave-cli, ADIA_BASICCAD_BROWSER).
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const load = createRequire(import.meta.url);
let dir: string; let link: any;
const start = (extra: object = {}) => load('./toolLink.cjs').createToolLink({
  dataDir: path.join(dir, 'data'), scriptsDir: path.join(__dirname, 'adapters'), env: process.env, platform: process.platform,
  confirm: async () => true, pick: async () => null, log: () => {}, ...extra,
});
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "adia o'k ü-")); link = start(); });
afterEach(async () => { await link.stop(); rmSync(dir, { recursive: true, force: true }); });

describe('host', () => {
  it('does not look at or hash files that were not reported, and says nothing about unapproved ones', async () => {
    const tool = path.join(dir, 'tool.cjs'); const file = path.join(dir, 'a.json'); const secret = path.join(dir, 'secret');
    writeFileSync(tool, ''); writeFileSync(file, '1'); writeFileSync(secret, 's');
    await link.request({ action: 'setTool', name: 'T', path: process.execPath, args: [tool] });
    const uri = pathToFileURL(file).href;
    expect(await link.request({ action: 'state', tool: 'T', uri })).toMatchObject({ approved: false, hash: '' });
    await link.request({ action: 'approve', tool: 'T', uri, change: false });
    const alone = (await link.request({ action: 'state', tool: 'T', uri })).hash;
    expect((await link.request({ action: 'state', tool: 'T', uri, files: [file, secret] })).hash).toBe(alone);
    expect(await link.request({ action: 'pick', tool: 'T' })).toMatchObject({ ok: false, code: 'CANCELLED' });
    expect((await link.request({ action: 'approve', tool: 'T', uri: `${uri}%0AAllow`, change: false })).code).toBe('BAD_REQUEST');
    expect((await link.request({ action: 'setTool', name: 'matlab', path: process.execPath })).ok).toBe(false);
    expect((await link.request({ action: 'removeTool', name: 'T' })).ok).toBe(true);
    expect((await link.request({ action: 'state', tool: 'T', uri })).code).toBe('UNKNOWN_TOOL');
  });
});

const octave = (() => { try { execFileSync('octave-cli', ['--version']); return true; } catch { return false; } })();
describe.skipIf(!octave)('Octave', { timeout: 60_000 }, () => {
  const go = async (text: string, outputs: any[], inputs: any[] = []) => {
    const file = path.join(dir, 'model_1.m'); writeFileSync(file, text);
    const uri = pathToFileURL(file).href;
    await link.request({ action: 'approve', tool: 'GNU Octave', uri, change: false });
    return link.request({ action: 'run', tool: 'GNU Octave', uri, inputs, outputs });
  };
  it('refuses a script that drops or ignores the inputs', async () => {
    const wheel = [{ name: 'wheel', value: 2, unit: 'm' }];
    expect((await go('clear all; mass = 1; % adia.wheel', [{ name: 'mass' }], wheel)).message).toMatch(/clear/);
    expect((await go('mass = 1;', [{ name: 'mass' }], wheel)).message).toMatch(/does not use/);
    expect((await go('clear all; close all; clc; mass = 1;', [{ name: 'mass' }])).values[0].value).toBe(1);
  });
  it('measures signals, refuses NaN and complex numbers, and does not report files the script writes', async () => {
    writeFileSync(path.join(dir, 'data.csv'), '1,2,3');
    const script = "d = csvread('data.csv'); s.v = d; bad = [1 NaN]; z = 1i; fid = fopen('result.txt', 'w'); fprintf(fid, '%f', rand); fclose(fid);";
    const reply = await go(script, ['min:s.v', 'mean:s.v', 'rms:d', 'max:d'].map(name => ({ name })));
    expect(reply.ok, JSON.stringify(reply)).toBe(true);
    expect(reply.values.map((v: any) => v.value)).toEqual([1, 2, expect.closeTo(Math.sqrt(14 / 3), 9), 3]);
    expect(reply.files.map((f: string) => path.basename(f)).sort()).toEqual(['data.csv', 'model_1.m']);
    expect((await go(script, [{ name: 'max:bad' }])).message).toMatch(/NaN/);
    expect((await go(script, [{ name: 'z' }])).message).toMatch(/complex/);
    const names = await link.request({ action: 'names', tool: 'GNU Octave', uri: pathToFileURL(path.join(dir, 'model_1.m')).href });
    expect(names.names.map((n: any) => n.name)).toEqual(expect.arrayContaining(['final:d', 'max:s.v']));
  });
});

const freecad = process.env.ADIA_FREECAD;
describe.skipIf(!freecad)('FreeCAD with materials', { timeout: 180_000 }, () => {
  const env = { ...process.env, QT_QPA_PLATFORM: 'offscreen', LANG: 'C.UTF-8' };
  const make = async (name: string, python: string) => {
    const file = path.join(dir, `${name}.FCStd`); const script = path.join(dir, 'make.py');
    writeFileSync(script, `# -*- coding: utf-8 -*-
import FreeCAD as App, Materials, zipfile
materials = Materials.MaterialManager().Materials
def material(word):
    return [m for m in materials.values() if m.Name == word][0]
steel, alu = material('Steel-C15'), material('AlMg3F24')
d = App.newDocument('x')
def box(n, l, m=None):
    b = d.addObject('Part::Box', n); b.Length = l; b.Width = 100; b.Height = 100
    if m: b.ShapeMaterial = m
    return b
${python}
d.recompute(); d.saveAs(${JSON.stringify(file)})
with open(${JSON.stringify(`${file}.density`)}, 'w') as f:
    f.write('%r %r' % tuple(App.Units.Quantity(m.getPhysicalValue('Density')).Value * 1e9 for m in (steel, alu)))
`);
    const output = execFileSync(freecad!, [script], { env, encoding: 'utf8', input: '' });
    if (!existsSync(`${file}.density`)) throw new Error(output);
    const [steel, alu] = readFileSync(`${file}.density`, 'utf8').split(' ').map(Number);
    await link.request({ action: 'setTool', name: 'FreeCAD', path: freecad });
    const uri = pathToFileURL(file).href;
    await link.request({ action: 'approve', tool: 'FreeCAD', uri, change: true });
    const go = (outputs: string[], inputs: any[] = []) => link.request({ action: 'run', tool: 'FreeCAD', uri, inputs, outputs: outputs.map(n => ({ name: n })) });
    return { file, uri, go, steel, alu };
  };

  it('one body: mass is volume times the density of its material', async () => {
    const { go, steel } = await make('one', "box('Body', 100, steel)");
    const reply = await go(['Mass', 'Volume', 'SurfaceArea', 'CenterOfMassX', 'Body.Length', 'Body.Mass']);
    expect(reply.ok, JSON.stringify(reply)).toBe(true);
    expect(steel).toBeGreaterThan(7000);
    expect(reply.values.map((v: any) => v.value)).toEqual([steel * 0.001, 0.001, 0.06, 0.05, 0.1, steel * 0.001].map(v => expect.closeTo(v, 9)));
    expect(reply.values.map((v: any) => v.unit)).toEqual(['kg', 'm³', 'm²', 'm', 'm', 'kg']);
  });

  it('two bodies in a part and a link to a hidden original, moved: masses add, centre of mass follows', async () => {
    const { go, steel, alu } = await make('asm', `
a = box('Frame', 100, steel); b = box('B', 200, alu); p = d.addObject('App::Part', 'P'); p.addObject(b); p.Placement.Base = App.Vector(1000, 0, 0)
t = box('T', 100, steel); t.Visibility = False
l = d.addObject('App::Link', 'L'); l.LinkedObject = t; l.Placement.Base = App.Vector(2000, 0, 0)
e = box('E', 50, steel); e.setExpression('Height', 'Frame.Height')`);
    const reply = await go(['Mass', 'Volume', 'CenterOfMassX', 'P.Mass']);
    expect(reply.ok, JSON.stringify(reply)).toBe(true);
    const parts = [[0.001 * steel, 0.05], [0.002 * alu, 1.1], [0.001 * steel, 2.05], [0.0005 * steel, 0.025]];
    const mass = parts.reduce((s, p) => s + p[0], 0);
    expect(reply.values[0].value).toBeCloseTo(mass, 9);
    expect(reply.values[1].value).toBeCloseTo(0.0045, 9);
    expect(reply.values[2].value).toBeCloseTo(parts.reduce((s, p) => s + p[0] * p[1], 0) / mass, 9);
    expect(reply.values[3].value).toBeCloseTo(0.002 * alu, 9);
  });

  it('counts the result of a cut only, refuses a visible linked original, a missing material and computed values', async () => {
    const cut = await make('cut', `
a = box('A', 100); t = box('T', 50); c = d.addObject('Part::Cut', 'C'); c.Base = a; c.Tool = t; c.ShapeMaterial = steel`);
    const reply = await cut.go(['Mass']);
    expect(reply.values?.[0].value, JSON.stringify(reply)).toBeCloseTo(0.0005 * cut.steel, 9);
    const linked = await make('linked', "t = box('T', 100, steel); l = d.addObject('App::Link', 'L'); l.LinkedObject = t");
    expect((await linked.go(['Mass'])).message).toMatch(/ambiguous/);
    const bare = await make('bare', "box('Frame', 100, steel); box('Bare', 100); x = box('Spacer', 10, steel); x.setExpression('Length', 'Frame.Length')");
    expect((await bare.go(['Mass'])).message).toContain('Bare');
    expect((await bare.go(['Volume'], [{ name: 'Spacer.Length', value: 1, unit: 'm' }])).message).toMatch(/expression/);
    expect((await bare.go(['Volume'], [{ name: 'Frame.Length', value: 1, unit: 'kg' }])).message).toMatch(/unit/);
  });

  it('lists the named dimensions of a sketch and writes the driving ones', async () => {
    const made = await make('sketch', `
import Part, Sketcher
s = d.addObject('Sketcher::SketchObject', 'Sketch')
s.addGeometry(Part.LineSegment(App.Vector(0, 0, 0), App.Vector(10, 0, 0)), False)
s.addGeometry(Part.Circle(App.Vector(0, 0, 0), App.Vector(0, 0, 1), 5), False)
s.renameConstraint(s.addConstraint(Sketcher.Constraint('Distance', 0, 10.0)), 'width')
i = s.addConstraint(Sketcher.Constraint('Radius', 1, 5.0)); s.renameConstraint(i, 'hole'); s.setDriving(i, False)`);
    const names = await link.request({ action: 'names', tool: 'FreeCAD', uri: made.uri });
    expect(names.names.filter((n: any) => n.name.includes('.Constraints.')).map((n: any) => [n.name, n.value, n.unit, n.canSet]))
      .toEqual([['Sketch.Constraints.width', 0.01, 'm', true], ['Sketch.Constraints.hole', 0.005, 'm', false]]);
    const set = await made.go(['Sketch.Constraints.width'], [{ name: 'Sketch.Constraints.width', value: 0.025, unit: 'm' }]);
    expect(set, JSON.stringify(set)).toMatchObject({ ok: true, changed: true, values: [{ value: expect.closeTo(0.025, 9), unit: 'm' }] });
    expect((await made.go([], [{ name: 'Sketch.Constraints.hole', value: 1, unit: 'm' }])).message).toMatch(/read-only/);
  });

  it('keeps the view settings when it saves, and writes results once', async () => {
    const made = await make('view', "box('A', 100, steel)");
    execFileSync('python3', ['-I', '-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1], "a").writestr("GuiDocument.xml", "<gui/>")', made.file]);
    expect(await made.go(['Volume'], [{ name: 'A.Length', value: 0.3, unit: 'm' }])).toMatchObject({ ok: true, changed: true });
    const items = [{ name: 'R-1 mass', text: 'TRUE' }];
    expect(await link.request({ action: 'feedback', tool: 'FreeCAD', uri: made.uri, items })).toMatchObject({ ok: true, changed: true });
    expect(await link.request({ action: 'feedback', tool: 'FreeCAD', uri: made.uri, items })).toMatchObject({ ok: true, changed: false });
    const entries = execFileSync('python3', ['-I', '-c', 'import sys,zipfile; print(zipfile.ZipFile(sys.argv[1]).namelist())', made.file], { encoding: 'utf8' });
    expect(entries).toContain('GuiDocument.xml');
    const names = await link.request({ action: 'names', tool: 'FreeCAD', uri: made.uri });
    expect(names.names.map((n: any) => n.name)).toEqual(expect.arrayContaining(['Mass', 'A.Length']));
  });
});

describe.skipIf(process.platform === 'win32')('process tree', () => {
  it('a time limit also ends what the tool started itself', async () => {
    await link.stop(); link = start({ timeoutMs: 1500 });
    const tool = path.join(dir, 'tool.cjs'); const file = path.join(dir, 'a.json'); const pidFile = path.join(dir, 'pid');
    writeFileSync(file, '1');
    writeFileSync(tool, `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(() => {}, 1000);`);
    await link.request({ action: 'setTool', name: 'T', path: process.execPath, args: [tool] });
    const uri = pathToFileURL(file).href;
    await link.request({ action: 'approve', tool: 'T', uri, change: false });
    expect((await link.request({ action: 'run', tool: 'T', uri, outputs: [] })).code).toBe('TIMEOUT');
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await new Promise(r => setTimeout(r, 300));
    const alive = (() => { try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; } })();
    expect(alive).toBe(false);
  }, 20_000);
});

/** A plate of `width` x `height`, as high as the variable `thickness`: volume and mass are known without BasicCAD. */
const plate = ({ units = 'mm', width = 100, height = 50, variables = [{ name: 'thickness', expression: '20' }] as any[], material = 'al' as string | null, density = 1, features = [] as any[], presets = [] as any[] } = {}) => {
  const zero = { x: 0, y: 0, z: 0 }; const x = { x: 1, y: 0, z: 0 }; const y = { x: 0, y: 1, z: 0 }; const z = { x: 0, y: 0, z: 1 };
  const map = (e: any[]) => ({ __t: 'Map', e });
  const corners = [[0, 0], [width, 0], [width, height], [0, height]];
  const entities = [
    ...corners.map(([px, py], i) => [`p${i}`, { id: `p${i}`, type: 'point', x: px, y: py, isConstruction: false, fixed: false }]),
    ...corners.map((_, i) => [`l${i}`, { id: `l${i}`, type: 'line', startPointId: `p${i}`, endPointId: `p${(i + 1) % 4}`, isConstruction: false }]),
  ];
  return {
    magic: 'BROWSER-CAD', version: '1.0.0', formatVersion: 1,
    document: {
      id: 'adia-plate', type: 'part', name: 'Plate', units, formatVersion: 1, variables, configurations: presets,
      originPlanes: { xy: { origin: zero, normal: z, xDir: x }, xz: { origin: zero, normal: y, xDir: x }, yz: { origin: zero, normal: x, xDir: y } },
      sketches: map([['s1', { id: 's1', name: 'Sketch1', plane: { origin: zero, normal: z, xDir: x }, entities: map(entities), constraints: map([]), dimensions: map([]), closed: true }]]),
      featureTree: [{ id: 'f1', type: 'extrudeBoss', name: 'Plate', params: { sketchId: 's1', depth: 20, endCondition: 'blind', selectedRegions: [0] }, paramExprs: { depth: 'thickness' }, suppressed: false }, ...features],
      ...(material ? { massProps: { materialKey: material, customDensity: density } } : {}),
    },
  };
};

const useBasicCad = (browser: string) => {
  let file: string; let uri: string;
  const allow = async (design: object, change = false) => {
    file = path.join(dir, 'plate 1.cadjson'); uri = pathToFileURL(file).href;
    writeFileSync(file, JSON.stringify(design));
    expect((await link.request({ action: 'setTool', name: 'BasicCAD', path: browser })).ok).toBe(true);
    expect((await link.request({ action: 'approve', tool: 'BasicCAD', uri, change })).ok).toBe(true);
  };
  const run = (outputs: string[], extra: object = {}) => link.request({ action: 'run', tool: 'BasicCAD', uri, inputs: [], outputs: outputs.map(name => ({ name })), ...extra });
  const values = async (outputs: string[], extra: object = {}) => {
    const reply = await run(outputs, extra);
    expect(reply.ok, JSON.stringify(reply)).toBe(true);
    return Object.fromEntries(reply.values.map((v: any) => [v.name, v.value]));
  };
  return { allow, run, values, uri: () => uri, saved: () => JSON.parse(readFileSync(file, 'utf8')).document };
};

describe('BasicCAD, what stands in the file', () => {
  // Any program: these need no browser, and starting this one as a browser would fail.
  const cad = useBasicCad(process.execPath);
  it('reads variables, formulas and presets, and guesses nothing', async () => {
    await cad.allow(plate({
      variables: [
        { name: 'thickness', expression: '20' }, { name: 'wall', expression: '2.5', pub: { type: 'length', label: 'Wall' } }, { name: 'half', expression: '-(thickness + 2*wall)/2' },
        { name: 'slope', expression: 'thickness*sin(30)' }, { name: 'Mass', expression: '7' }, { name: 'loop', expression: 'loop + 1' }, { name: 'odd', expression: 'thickness ^ 2' },
      ], presets: [{ id: 'c1', name: 'Thick', values: { thickness: '40' } }],
    }));
    const read = await cad.run(['thickness', 'wall', 'half', 'slope', 'variable:Mass']);
    expect(read.values).toEqual([
      { name: 'thickness', value: 20, unit: '' }, { name: 'wall', value: 2.5, unit: 'mm' }, { name: 'half', value: -12.5, unit: '' },
      { name: 'slope', value: expect.closeTo(10, 9), unit: '' }, { name: 'variable:Mass', value: 7, unit: '' },
    ]);
    expect(await cad.values(['half'], { configuration: 'Thick' })).toEqual({ half: -22.5 });
    for (const [name, why] of [['loop', /itself/], ['odd', /cannot compute/], ['nothing', /no variable/]] as const) {
      expect(await cad.run([name])).toMatchObject({ ok: false, code: 'NO_VALUE', message: expect.stringMatching(why) });
    }
    expect((await cad.run(['half'], { configuration: 'None' })).message).toMatch(/no preset/);
    const { names } = await link.request({ action: 'names', tool: 'BasicCAD', uri: cad.uri() });
    expect(names).toEqual(expect.arrayContaining([
      { name: 'Mass', label: 'Mass', value: null, unit: 'kg', canSet: false }, { name: 'variable:Mass', label: 'Mass', value: 7, unit: '', canSet: true },
      { name: 'wall', label: 'Wall', value: 2.5, unit: 'mm', canSet: true }, expect.objectContaining({ name: 'half', canSet: false }), expect.objectContaining({ name: 'odd', value: null }),
    ]));
  });
  it('gives no mass without a chosen material, and none of an assembly', async () => {
    await cad.allow(plate({ material: null }));
    expect(await cad.run(['Mass'])).toMatchObject({ ok: false, code: 'NO_VALUE', message: expect.stringMatching(/no material/) });
    expect((await link.request({ action: 'names', tool: 'BasicCAD', uri: cad.uri() })).names.map((n: any) => n.name)).not.toContain('Mass');
    await cad.allow({ magic: 'BROWSER-CAD-ASSEMBLY', assembly: {} });
    expect(await cad.run(['Volume'])).toMatchObject({ ok: false, code: 'NO_VALUE', message: expect.stringMatching(/assembl/) });
  });
  it('changes nothing without permission, and refuses what the design does not allow', async () => {
    const design = plate({ variables: [{ name: 'thickness', expression: '20', pub: { type: 'length', min: 5, max: 50 } }, { name: 'twice', expression: 'thickness*2' }, { name: 'count', expression: '3', pub: { type: 'count' } }] });
    const set = (name: string, value: number, unit: string) => cad.run([], { inputs: [{ name, value, unit }] });
    await cad.allow(design);
    expect((await set('thickness', 0.02, 'm')).ok).toBe(true);
    expect(await set('thickness', 0.03, 'm')).toMatchObject({ code: 'CHANGE_NOT_APPROVED', message: expect.stringMatching(/20 in the design and 30 in the model/) });
    await cad.allow(design, true);
    expect((await set('thickness', 0.06, 'm')).message).toMatch(/range/);
    expect((await set('thickness', 30, '')).message).toMatch(/no unit/);
    expect((await set('thickness', 1, 'kg')).message).toMatch(/does not fit/);
    expect((await set('twice', 50, 'mm')).message).toMatch(/formula/);
    expect((await set('count', 4, 'mm')).message).toMatch(/plain number/);
    expect(await link.request({ action: 'feedback', tool: 'BasicCAD', uri: cad.uri(), items: [{ name: 'R-1', text: 'TRUE' }] })).toMatchObject({ ok: false, code: 'NO_RESULTS' });
    expect(cad.saved()).toEqual(design.document);
  });
  it('reads the panel as exactly as it is shown, and doubts a mass that does not fit', () => {
    const { readPanel } = load('./adapters/basiccad.cjs');
    const panel = (mass: string, volume = '8 in³', small = '131.1 cm³') => `Material\tAluminum 6061\nDensity\t2.7 g/cm³\nMass\t${mass}\nMass\t12.486 oz\nVolume\t${volume}\nVolume\t${small}\nSurface area\t28 in²\nCenter of mass\t(2, -1, 0.5) in\nBounding box\t4 × 2 × 1 in\nCopy`;
    const { values, messages } = readPanel(panel('353.96 g'), { density: 2700 });
    expect(values).toMatchObject({ Volume: expect.closeTo(8 * 0.0254 ** 3, 12), Mass: expect.closeTo(0.35396, 6), SurfaceArea: expect.closeTo(28 * 0.0254 ** 2, 12), CenterOfMassY: -0.0254, SizeX: expect.closeTo(0.1016, 12) });
    expect(messages).toEqual([]);
    expect(() => readPanel(panel('453.96 g').replace('12.486', '16.01'), { density: 2700 })).toThrow(/not its volume times/);
    expect(() => readPanel(panel('353.96 stone'), { density: 2700 })).toThrow(/unknown unit/);
    expect(() => readPanel(panel('0 g', '0 in³', '0.000001 cm³'), null)).toThrow(/so small/);
  });
});

const basicCadBrowser = process.env.ADIA_BASICCAD_BROWSER;
describe.skipIf(!basicCadBrowser)('BasicCAD, the real page', { timeout: 120_000 }, () => {
  const cad = useBasicCad(basicCadBrowser!);
  it('measures a plate, writes a variable once BasicCAD could build it, and measures again', async () => {
    await cad.allow(plate(), true);
    const outputs = ['Mass', 'Volume', 'SurfaceArea', 'Density', 'CenterOfMassX', 'CenterOfMassY', 'CenterOfMassZ', 'SizeX', 'SizeY', 'SizeZ'];
    const close = (n: number) => expect.closeTo(n, 9);
    expect(await cad.values(outputs)).toEqual({
      Mass: close(0.27), Volume: close(1e-4), SurfaceArea: close(0.016), Density: 2700, CenterOfMassX: close(0.05), CenterOfMassY: close(0.025), CenterOfMassZ: close(0.01), SizeX: close(0.1), SizeY: close(0.05), SizeZ: close(0.02),
    });
    const reply = await cad.run(['Mass', 'SizeZ'], { inputs: [{ name: 'thickness', value: 0.03, unit: 'm' }] });
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, changed: true, values: [{ value: close(0.405), unit: 'kg' }, { value: close(0.03), unit: 'm' }] });
    expect(cad.saved().variables).toEqual([{ name: 'thickness', expression: '30' }]);
  });
  it('inches, a custom density and a preset', async () => {
    await cad.allow(plate({ units: 'in', width: 4, height: 2, variables: [{ name: 'thickness', expression: '1' }], material: 'custom', density: 3.3, presets: [{ id: 'c1', name: 'Thick', values: { thickness: '2' } }] }));
    const values = await cad.values(['Mass', 'Volume', 'SizeZ'], { configuration: 'Thick' });
    expect(values).toEqual({ Volume: expect.closeTo(16 * 0.0254 ** 3, 9), Mass: expect.closeTo(16 * 0.0254 ** 3 * 3300, 4), SizeZ: expect.closeTo(0.0508, 9) });
  });
  it('gives no value of a part that cannot be built, and does not save the change that breaks it', async () => {
    await cad.allow(plate({ features: [{ id: 'f2', type: 'fillet', name: 'Broken fillet', params: { radius: 500, edges: [] }, suppressed: false }] }), true);
    expect(await cad.run(['Volume'], { inputs: [{ name: 'thickness', value: 0.03, unit: 'm' }] })).toMatchObject({ ok: false, code: 'NO_VALUE', message: expect.stringMatching(/Broken fillet/) });
    expect(cad.saved().variables[0].expression).toBe('20');
  });
});
