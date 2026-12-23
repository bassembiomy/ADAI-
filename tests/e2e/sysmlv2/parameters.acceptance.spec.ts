// Planner-owned acceptance: the user's request. The parameters have a permanent place in ADIA: mine on one side, those of the
// designer on the other. The designer creates one, it appears by itself, and "this equals that" is chosen from two lists.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 } });
test.setTimeout(180_000);

/** A design is a file of parameters `{ p: { name: { value, unit, canSet } } }`; every start of the program is logged. */
const TOOL = `const fs = require('fs'); const [, , log, a, b] = process.argv; const q = JSON.parse(fs.readFileSync(a, 'utf8'));
fs.appendFileSync(log, q.action + '\\n');
const d = JSON.parse(fs.readFileSync(q.file, 'utf8')); let changed = false;
for (const i of q.inputs || []) if (d.p[i.name].value !== i.value) { d.p[i.name].value = i.value; changed = true; }
for (const i of q.items || []) { d.notes = { ...d.notes, [i.name]: i.text }; changed = true; }
if (changed) fs.writeFileSync(q.file, JSON.stringify(d));
const missing = (q.outputs || []).find(o => !d.p[o.name]);
fs.writeFileSync(b, JSON.stringify(q.action === 'names' ? { ok: true, names: Object.entries(d.p).map(([name, v]) => ({ name, label: name, value: v.value, unit: v.unit, canSet: !!v.canSet })) }
  : missing ? { ok: false, code: 'TOOL_ERROR', message: 'There is no ' + missing.name + ' in the design.' }
  : { ok: true, values: (q.outputs || []).map(o => ({ name: o.name, value: d.p[o.name].value, unit: d.p[o.name].unit })), files: [q.file], toolVersion: '7', changed }));`;
const MODEL = `package M {
	private import ISQ::*;
	private import SI::*;
	part def Car { attribute mass : MassValue; }
	part car : Car;
	requirement <'R-1'> massReq { doc /* The mass shall not exceed 200 kg. */ subject c : Car; require constraint { c.mass <= 200 [kg] } }
	satisfy massReq by car;
}
`;
let dir: string; let design: string; let log: string;
const read = () => JSON.parse(readFileSync(design, 'utf8'));
const save = (p: object) => writeFileSync(design, JSON.stringify({ ...read(), p }));
const starts = (action: string) => readFileSync(log, 'utf8').split('\n').filter(line => line === action).length;

test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'adia-par-')); design = path.join(dir, 'car.json'); log = path.join(dir, 'log');
  writeFileSync(path.join(dir, 'cad.cjs'), TOOL); writeFileSync(log, '');
  writeFileSync(design, JSON.stringify({ p: { width: { value: 1500, unit: 'mm', canSet: true } } }));
});
test.afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function setText(page: Page, text: string) {
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(text);
  await page.getByTestId('v2-text-apply').click();
  await expect(page.getByTestId('v2-text-apply')).toBeDisabled();
}
const textOf = async (page: Page) => { await page.getByTestId('v2-tab-text').click(); return page.getByTestId('v2-text-editor').inputValue(); };
const panel = (page: Page) => page.getByTestId('v2-tab-parameters').click();
const row = (page: Page, mine: string) => page.getByTestId(`v2-param-link-${mine}`);
async function equals(page: Page, mine: string, theirs: string, way?: 'toDesign') {
  await page.getByTestId('v2-param-mine').selectOption({ value: mine });
  await page.getByTestId('v2-param-theirs').selectOption({ value: theirs });
  if (way) await page.getByTestId('v2-param-direction').selectOption(way);
  await page.getByTestId('v2-param-add').click();
}

test('the designer creates a parameter, it appears, and I choose which of mine it equals', async ({ page }) => {
  await page.goto('/');
  if (await page.getByTestId('welcome-overlay').isVisible().catch(() => false)) await page.keyboard.press('Escape');
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  expect(await page.evaluate(async body => (await (await fetch('/sysmlv2-tools', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()).ok,
    { action: 'setTool', name: 'Par CAD', path: process.execPath, args: [path.join(dir, 'cad.cjs'), log] })).toBe(true);
  await setText(page, MODEL);

  // The file is named once; nothing has to be chosen in it yet.
  await panel(page);
  await page.getByTestId('v2-param-link-design').click();
  await page.getByTestId('v2-design-element').selectOption({ label: 'car' });
  await page.getByTestId('v2-design-tool').selectOption({ label: 'Par CAD' });
  await page.getByTestId('v2-design-uri').fill(design);
  await page.getByTestId('v2-design-confirm').click();
  await expect(page.getByTestId('v2-design-confirm')).toHaveCount(0, { timeout: 20_000 });
  // Their parameters are listed with the present values, without a button.
  await expect(page.getByTestId('v2-param-offered-width')).toContainText('1500 mm', { timeout: 20_000 });
  await expect(page.getByTestId('v2-param-offered-width')).not.toContainText(/new/i);

  // The designer creates a parameter: it appears by itself, marked.
  save({ ...read().p, total: { value: 180, unit: 'kg' } });
  await expect(page.getByTestId('v2-param-offered-total')).toContainText('180 kg', { timeout: 20_000 });
  await expect(page.getByTestId('v2-param-offered-total')).toContainText(/new/i);
  // "My mass equals their total."
  await equals(page, 'mass', 'total');
  await expect(row(page, 'mass')).toContainText('total', { timeout: 20_000 });
  await expect(row(page, 'mass')).toContainText('180 kg', { timeout: 20_000 });
  await page.getByTestId('v2-tab-matrix').click();
  await expect(page.getByTestId('v2-verdict-R-1')).toHaveText('TRUE', { timeout: 20_000 });
  save({ ...read().p, total: { value: 220, unit: 'kg' } });
  await expect(page.getByTestId('v2-verdict-R-1')).toHaveText('FALSE', { timeout: 20_000 });

  // I create a parameter without writing model text and give its value to the design.
  await panel(page);
  await expect(row(page, 'mass')).toContainText('220 kg', { timeout: 20_000 });
  await page.getByTestId('v2-param-new').click();
  await page.getByTestId('v2-param-new-name').fill('bodyWidth');
  await page.getByTestId('v2-param-new-type').selectOption({ label: 'Length' });
  await page.getByTestId('v2-param-new-value').fill('1.6');
  await page.getByTestId('v2-param-new-unit').selectOption('m');
  await page.getByTestId('v2-param-new-save').click();
  await expect(page.getByTestId('v2-param-new-save')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('v2-param-mine')).toHaveValue('bodyWidth'); // the new one is ready to be linked
  await equals(page, 'bodyWidth', 'width', 'toDesign');
  // Changing the design needs the person's yes, asked here.
  await page.getByTestId('v2-design-allow-change').check();
  await page.getByTestId('v2-design-allow-confirm').click();
  await expect(row(page, 'bodyWidth')).toContainText('width', { timeout: 20_000 });
  await expect.poll(() => Math.abs(read().p.width.value - 1.6) < 1e-9 || Math.abs(read().p.width.value - 1600) < 1e-6, { timeout: 20_000 }).toBe(true);
  const text = await textOf(page);
  expect(text).toMatch(/bodyWidth\s*:\s*(ISQ::)?LengthValue\s*=\s*1\.6\s*\[(SI::)?m\]/);
  expect(text).toMatch(/toDesign/); expect(text).not.toMatch(/220/);

  // The place is permanent: nothing is asked again, and an unchanged design is not opened again.
  await panel(page);
  await expect(row(page, 'mass')).toContainText('220 kg');
  await expect.poll(async () => { const n = starts('names'); await page.waitForTimeout(5000); return starts('names') - n; }, { timeout: 40_000 }).toBe(0);
  // The designer renames it: said on the row, and the requirement gets no false TRUE or FALSE.
  const { total, ...rest } = read().p;
  save({ ...rest, totalMass: total });
  await expect(row(page, 'mass')).toContainText(/not in the design/i, { timeout: 20_000 });
  await expect(page.getByTestId('v2-param-offered-totalMass')).toContainText(/new/i, { timeout: 20_000 });
  await page.getByTestId('v2-tab-matrix').click();
  await expect(page.getByTestId('v2-verdict-R-1')).toHaveText('UNDETERMINED', { timeout: 20_000 });
  // One pair is taken away and chosen again, the other stays.
  await panel(page);
  await page.getByTestId('v2-param-unlink-mass').click();
  await expect(row(page, 'mass')).toHaveCount(0, { timeout: 20_000 });
  await expect(row(page, 'bodyWidth')).toBeVisible();
  await equals(page, 'mass', 'totalMass');
  await page.getByTestId('v2-tab-matrix').click();
  await expect(page.getByTestId('v2-verdict-R-1')).toHaveText('FALSE', { timeout: 20_000 });
});
