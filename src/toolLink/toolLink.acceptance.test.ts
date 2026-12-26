// Planner-owned acceptance of the tool host (docs/sysmlv2/DESIGN-LINK.md). The FreeCAD and Octave parts run where these tools exist
// (ADIA_FREECAD = path of freecadcmd, octave-cli on the PATH) and are reported as skipped elsewhere.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const load = createRequire(import.meta.url);
const root = path.resolve(__dirname, '../..');
let dir: string; let asked: any[]; let answer: boolean; let link: any; let design: string; let uri: string; let count: string;

/** A design tool of the user: the design is a JSON file, one of its values depends on a second file. */
const PROGRAM = `
const fs = require('fs'), path = require('path');
const [, , requestFile, responseFile] = process.argv;
const q = JSON.parse(fs.readFileSync(requestFile, 'utf8'));
const mode = JSON.parse(fs.readFileSync(q.file, 'utf8')).mode;
fs.appendFileSync(process.env.COUNT_FILE || path.join(path.dirname(q.file), 'count.txt'), q.action + '\\n');
const reply = r => fs.writeFileSync(responseFile, typeof r === 'string' ? r : JSON.stringify(r));
if (mode === 'hang') setInterval(() => {}, 1000);
else if (mode === 'crash') { console.error('licence server not found'); process.exit(3); }
else if (mode === 'silent') process.exit(0);
else if (mode === 'garbage') reply('{');
else if (mode === 'nan') reply({ ok: true, values: [{ name: 'Mass', value: 'NaN', unit: 'kg' }] });
else if (mode === 'part') reply({ ok: true, values: [] });
else if (mode === 'says-no') reply({ ok: false, message: 'Part wheel has no material' });
else {
  const d = JSON.parse(fs.readFileSync(q.file, 'utf8')); const side = path.join(path.dirname(q.file), 'wheel.json');
  let changed = false;
  if (q.action === 'feedback') { d.notes = Object.fromEntries(q.items.map(i => [i.name, i.text])); changed = true; }
  for (const i of q.inputs || []) if (d.values[i.name] !== i.value) {
    if (!q.change) { reply({ ok: false, code: 'CHANGE_NOT_APPROVED', message: i.name + ' is ' + d.values[i.name] + ' in the design and ' + i.value + ' in the model' }); process.exit(0); }
    d.values[i.name] = i.value; changed = true;
  }
  if (changed) fs.writeFileSync(q.file, JSON.stringify(d));
  const all = { ...d.values, Mass: d.values.body + JSON.parse(fs.readFileSync(side, 'utf8')).mass };
  if (q.action === 'names') reply({ ok: true, names: Object.keys(all).map(name => ({ name, label: name, value: all[name], unit: 'kg', canSet: name !== 'Mass' })) });
  else reply({ ok: true, values: (q.outputs || []).map(o => ({ name: o.name, value: all[o.name], unit: 'kg' })), files: [q.file, side], toolVersion: '1.2', changed });
}`;

const start = (extra: object = {}) => load('./toolLink.cjs').createToolLink({
  dataDir: path.join(dir, 'data'), scriptsDir: path.join(root, 'src/toolLink/adapters'), env: { ...process.env, COUNT_FILE: count }, platform: process.platform,
  confirm: async (q: any) => { asked.push(q); return answer; }, pick: async () => design, log: () => {}, ...extra,
});
const runs = () => (existsSync(count) ? readFileSync(count, 'utf8').trim().split('\n') : []);
const write = (mode = 'ok', body = 150) => writeFileSync(design, JSON.stringify({ mode, values: { body, width: 2 } }));
const run = (more: object = {}) => link.request({ action: 'run', tool: 'My CAD', uri, inputs: [], outputs: [{ name: 'Mass', unit: 'kg' }], ...more });

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'adia link ü-')); asked = []; answer = true;
  design = path.join(dir, 'my car $(touch x) & design.json'); uri = pathToFileURL(design).href; count = path.join(dir, 'count.txt');
  writeFileSync(path.join(dir, 'tool.cjs'), PROGRAM); writeFileSync(path.join(dir, 'wheel.json'), '{"mass":30}'); write();
  link = start();
});
afterEach(async () => { await link.stop(); rmSync(dir, { recursive: true, force: true }); });
const register = () => link.request({ action: 'setTool', name: 'My CAD', path: process.execPath, args: [path.join(dir, 'tool.cjs')] });
const approve = (change = false) => link.request({ action: 'approve', tool: 'My CAD', uri, change });

describe('tool host', () => {
  it('starts nothing that the person at this machine has not approved', async () => {
    expect(await run()).toMatchObject({ ok: false, code: 'UNKNOWN_TOOL' });
    answer = false;
    expect((await register()).ok).toBe(false);
    expect(await run()).toMatchObject({ ok: false, code: 'UNKNOWN_TOOL' });
    answer = true;
    expect((await register()).ok).toBe(true);
    expect(JSON.stringify(asked.at(-1))).toContain('tool.cjs');
    expect(await run()).toMatchObject({ ok: false, code: 'NOT_APPROVED' });
    answer = false; await approve();
    expect(await run()).toMatchObject({ ok: false, code: 'NOT_APPROVED' });
    expect(runs()).toEqual([]);
    answer = true; await approve();
    expect(JSON.stringify(asked.at(-1))).toContain('my car');
    expect((await run()).ok).toBe(true);
    // Another file, and another tool of the same name later, need their own approval.
    const other = path.join(dir, 'other.json'); writeFileSync(other, readFileSync(design));
    expect(await run({ uri: pathToFileURL(other).href })).toMatchObject({ code: 'NOT_APPROVED' });
    await link.request({ action: 'setTool', name: 'My CAD', path: process.execPath, args: [path.join(dir, 'tool.cjs'), 'x'] });
    expect(await run()).toMatchObject({ code: 'NOT_APPROVED' });
  });

  it('reads the value with its unit, remembers approval after a restart, and runs no shell', async () => {
    await register(); await approve();
    await link.stop(); link = start();
    expect(await run()).toMatchObject({ ok: true, values: [{ name: 'Mass', value: 180, unit: 'kg' }], toolVersion: '1.2', changed: false });
    expect(existsSync(path.join(dir, 'x')) || existsSync('x')).toBe(false);
  });

  it('sees a change of the design and of every file it depends on, not a touch', async () => {
    await register(); await approve();
    const first = await run(); const files = first.files;
    const state = () => link.request({ action: 'state', tool: 'My CAD', uri, files });
    expect(await state()).toMatchObject({ ok: true, exists: true, approved: true, change: false, hash: first.hash });
    utimesSync(design, new Date(), new Date(Date.now() + 5000));
    expect((await state()).hash).toBe(first.hash);
    writeFileSync(path.join(dir, 'wheel.json'), '{"mass":65}');
    expect((await state()).hash).not.toBe(first.hash);
    const second = await run();
    expect(second.values[0].value).toBe(215);
    expect((await state()).hash).toBe(second.hash);
    rmSync(design);
    expect(await state()).toMatchObject({ exists: false });
    expect(await run()).toMatchObject({ ok: false, code: 'FILE_MISSING' });
  });

  it('changes the design only with permission, and then once', async () => {
    await register(); await approve();
    const inputs = [{ name: 'body', value: 120, unit: 'kg' }]; const before = readFileSync(design, 'utf8');
    const refused = await run({ inputs });
    expect(refused).toMatchObject({ ok: false, code: 'CHANGE_NOT_APPROVED' });
    expect(refused.message).toMatch(/150.*120/);
    expect(readFileSync(design, 'utf8')).toBe(before);
    expect(await link.request({ action: 'feedback', tool: 'My CAD', uri, items: [{ name: 'R-1', text: 'FALSE' }] })).toMatchObject({ code: 'CHANGE_NOT_APPROVED' });
    await approve(true);
    expect(asked.at(-1).message + asked.at(-1).detail).toMatch(/change/i);
    const done = await run({ inputs });
    expect(done).toMatchObject({ ok: true, changed: true, values: [{ value: 150 }] });
    expect(JSON.parse(readFileSync(design, 'utf8')).values.body).toBe(120);
    expect(await run({ inputs })).toMatchObject({ ok: true, changed: false, hash: done.hash });
    const told = await link.request({ action: 'feedback', tool: 'My CAD', uri, items: [{ name: 'R-1', text: 'TRUE' }] });
    expect(told.ok).toBe(true);
    expect((await link.request({ action: 'state', tool: 'My CAD', uri, files: done.files })).hash).toBe(told.hash);
  });

  it('a permission can be taken back without a question', async () => {
    await register(); await approve(true); const questions = asked.length;
    expect((await approve(false))).toMatchObject({ ok: true, change: false });
    expect(await run({ inputs: [{ name: 'body', value: 120, unit: 'kg' }] })).toMatchObject({ code: 'CHANGE_NOT_APPROVED' });
    expect((await run()).ok).toBe(true);
    await link.stop(); link = start();
    expect(await link.request({ action: 'state', tool: 'My CAD', uri })).toMatchObject({ approved: true, change: false });
    expect((await link.request({ action: 'revoke', tool: 'My CAD', uri })).ok).toBe(true);
    expect(await run()).toMatchObject({ code: 'NOT_APPROVED' });
    expect(asked.length).toBe(questions);
  });

  it.each([['crash', 'TOOL_ERROR', /licence server/], ['silent', 'TOOL_ERROR', /./], ['garbage', 'TOOL_ERROR', /./], ['nan', 'NO_VALUE', /Mass/],
    ['part', 'NO_VALUE', /Mass/], ['says-no', 'TOOL_ERROR', /no material/]])('a tool that fails (%s) gives a reason and no value', async (mode, code, words) => {
    await register(); await approve(); write(mode);
    const reply = await run();
    expect(reply).toMatchObject({ ok: false, code });
    expect(reply.message).toMatch(words as RegExp);
    expect(reply.values).toBeUndefined();
  });

  it('stops a tool that hangs or is cancelled, one run at a time', async () => {
    await link.stop(); link = start({ timeoutMs: 1500 });
    await register(); await approve(); write('hang');
    expect(await run()).toMatchObject({ ok: false, code: 'TIMEOUT' });
    const waiting = run();
    await new Promise(r => setTimeout(r, 500));
    await link.request({ action: 'cancel', tool: 'My CAD', uri });
    expect(await waiting).toMatchObject({ ok: false, code: 'CANCELLED' });
    write();
    const both = await Promise.all([run(), run()]);
    expect(both.map(r => r.ok)).toEqual([true, true]);
  });

  it('refuses bad requests and places that are not files of this computer', async () => {
    await register();
    for (const bad of [null, {}, { action: 'nope' }, { action: 'run' }, { action: 'approve', tool: 'My CAD', uri: 'https://x.example/a' },
      { action: 'approve', tool: 'My CAD', uri: 'file:///' }, { action: 'run', tool: 'My CAD', uri, outputs: 'x' }, { action: 'run', tool: 'My CAD', uri, outputs: [], inputs: [{ name: 'a', value: 'b' }] }]) {
      expect((await link.request(bad)).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('lists the built-in tools with a reason when one is missing, and SolidWorks only for Windows', async () => {
    const { tools } = await link.request({ action: 'tools' });
    const by = Object.fromEntries(tools.map((t: any) => [t.name, t]));
    expect(Object.keys(by)).toEqual(expect.arrayContaining(['SolidWorks', 'MATLAB', 'GNU Octave', 'FreeCAD', 'BasicCAD']));
    for (const t of tools) expect(t.available || !!t.reason, t.name).toBe(true);
    if (process.platform !== 'win32') expect(by.SolidWorks).toMatchObject({ available: false, reason: expect.stringMatching(/Windows/) });
  });
});

const octave = (() => { try { execFileSync('octave-cli', ['--version']); return true; } catch { return false; } })();
describe.skipIf(!octave)('MATLAB scripts, run by Octave', () => {
  const script = (text: string) => { design = path.join(dir, 'car_mass.m'); uri = pathToFileURL(design).href; writeFileSync(design, text); };
  const go = (outputs: any[], inputs: any[] = []) => link.request({ action: 'run', tool: 'GNU Octave', uri, inputs, outputs });
  it('gives inputs to the script and reads its variables', async () => {
    script("wheel = 0.3; body = 100;\nif exist('adia', 'var') && isfield(adia, 'wheel'), wheel = adia.wheel; end\nmass = body + 1000 * wheel;\nspeed = [1 5 3];\nresult.total = mass * 2;\n");
    await link.request({ action: 'approve', tool: 'GNU Octave', uri, change: false });
    const reply = await go([{ name: 'mass', unit: 'kg' }, { name: 'result.total' }, { name: 'max:speed' }, { name: 'final:speed' }], [{ name: 'wheel', value: 0.1, unit: 'm' }]);
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, changed: false });
    expect(reply.values.map((v: any) => v.value)).toEqual([200, 400, 5, 3]);
    expect((await go([{ name: 'speed' }])).code).toBe('NO_VALUE');
    expect((await go([{ name: 'nothing' }])).code).toBe('NO_VALUE');
    expect((await go([{ name: 'system("touch hacked")' }])).ok).toBe(false);
    script("error('no licence for toolbox');");
    expect((await go([{ name: 'mass' }])).message).toContain('no licence for toolbox');
  }, 60_000);
});

const freecad = process.env.ADIA_FREECAD;
describe.skipIf(!freecad)('a real CAD program: FreeCAD', () => {
  it('reads the mass of the solid, writes a dimension, and says when the material is missing', async () => {
    design = path.join(dir, 'car body.FCStd'); uri = pathToFileURL(design).href;
    const make = path.join(dir, 'make.py');
    writeFileSync(make, `import FreeCAD as App
d = App.newDocument('car')
s = d.addObject('Spreadsheet::Sheet', 'Parameters'); s.set('A1', '=100 mm'); s.setAlias('A1', 'length_'); d.recompute()
b = d.addObject('Part::Box', 'Body'); b.Width = 100; b.Height = 100; b.setExpression('Length', 'Parameters.length_')
d.recompute(); d.saveAs(${JSON.stringify(design)})
`);
    execFileSync(freecad!, [make], { env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' } });
    mkdirSync(path.join(dir, 'data'), { recursive: true });
    expect((await link.request({ action: 'setTool', name: 'FreeCAD', path: freecad })).ok).toBe(true);
    await link.request({ action: 'approve', tool: 'FreeCAD', uri, change: true });
    const go = (outputs: any[], inputs: any[] = []) => link.request({ action: 'run', tool: 'FreeCAD', uri, inputs, outputs });
    const volume = await go([{ name: 'Volume', unit: 'm³' }]);
    expect(volume, JSON.stringify(volume)).toMatchObject({ ok: true, changed: false });
    expect(volume.values[0].value * (volume.values[0].unit === 'm³' ? 1 : NaN)).toBeCloseTo(0.001, 9);
    const mass = await go([{ name: 'Mass', unit: 'kg' }]); // no material: no mass is invented
    expect(mass).toMatchObject({ ok: false }); expect(mass.message).toMatch(/material|density/i);
    const longer = await go([{ name: 'Volume', unit: 'm³' }], [{ name: 'Parameters.length_', value: 0.2, unit: 'm' }]);
    expect(longer, JSON.stringify(longer)).toMatchObject({ ok: true, changed: true });
    expect(longer.values[0].value).toBeCloseTo(0.002, 9);
    expect((await go([{ name: 'Volume', unit: 'm³' }])).values[0].value).toBeCloseTo(0.002, 9);
  }, 180_000);

  it('never overwrites what the designer saves between the opening and the saving of ADIA', async () => {
    design = path.join(dir, 'race.FCStd'); const newer = path.join(dir, 'newer.FCStd');
    const env = { ...process.env, QT_QPA_PLATFORM: 'offscreen', LC_ALL: 'C.UTF-8' };
    const py = (name: string, text: string, more: object = {}) => { const f = path.join(dir, name); writeFileSync(f, text); execFileSync(freecad!, [f], { env: { ...env, ...more } }); };
    py('make.py', `import FreeCAD as App
d = App.newDocument('car'); b = d.addObject('App::FeaturePython', 'Note'); b.Label = 'old'; d.recompute(); d.saveAs(${JSON.stringify(design)})
b.Label = 'work of the designer'; d.saveAs(${JSON.stringify(newer)})
`);
    // The designer's version lands right after ADIA has opened the file.
    const request = path.join(dir, 'q.json'); const response = path.join(dir, 'r.json');
    writeFileSync(request, JSON.stringify({ protocol: 1, action: 'feedback', file: design, configuration: null, inputs: [], outputs: [], items: [{ name: 'R-1', text: 'TRUE' }], change: true }));
    const adapter = path.join(root, 'src/toolLink/adapters/adia_freecad.py');
    const go = (interrupt: boolean) => {
      py('hook.py', `import FreeCAD as App, shutil
real = App.openDocument
def opened(f):
    d = real(f)
    ${interrupt ? `shutil.copyfile(${JSON.stringify(newer)}, f)` : 'pass'}
    return d
App.openDocument = opened
exec(compile(open(${JSON.stringify(adapter)}, encoding='utf-8').read(), 'adapter', 'exec'))
`, { ADIA_REQUEST: request, ADIA_RESPONSE: response });
      return JSON.parse(readFileSync(response, 'utf8'));
    };
    const hit = go(true);
    expect(hit, JSON.stringify(hit)).toMatchObject({ ok: false, code: 'DESIGN_CHANGED' });
    expect(readFileSync(design).equals(readFileSync(newer))).toBe(true);
    expect(go(false)).toMatchObject({ ok: true, changed: true });
    expect(readFileSync(design).equals(readFileSync(newer))).toBe(false);
    expect(readdirSync(dir).filter(f => f.startsWith('.adia-') || /FCBak|FCStd\d/.test(f))).toEqual([]);
  }, 60_000);
});
