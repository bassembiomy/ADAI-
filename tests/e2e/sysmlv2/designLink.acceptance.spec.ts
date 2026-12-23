// Planner-owned acceptance: the user's case. The design is linked once; "the mass shall not exceed 200 kg" is then decided by the
// design itself, without a verification case, a typed value or a button, after each change of the design or of the model.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 } });

const TOOL = `const fs = require('fs'); const [, , a, b] = process.argv; const q = JSON.parse(fs.readFileSync(a, 'utf8'));
const d = JSON.parse(fs.readFileSync(q.file, 'utf8')); let changed = false;
for (const i of q.inputs || []) if (d[i.name] !== i.value) { d[i.name] = i.value; changed = true; }
for (const i of q.items || []) { d.notes = { ...d.notes, [i.name]: i.text }; changed = true; }
if (changed) fs.writeFileSync(q.file, JSON.stringify(d));
const all = { Mass: d.density * d.length, length: d.length };
fs.writeFileSync(b, JSON.stringify(q.action === 'names' ? { ok: true, names: [{ name: 'Mass', label: 'Mass', value: all.Mass, unit: 'kg', canSet: false }, { name: 'length', label: 'Length', value: d.length, unit: 'm', canSet: true }] }
  : { ok: true, values: (q.outputs || []).map(o => ({ name: o.name, value: all[o.name], unit: 'kg' })), files: [q.file], toolVersion: '7', changed }));`;
const model = (requirements: string) => `package M {
	private import ISQ::*;
	private import SI::*;
	part def Car { attribute mass : MassValue; attribute length_ : LengthValue = 2 [m]; }
	part car : Car;
${requirements}}
`;
const REQ = (limit: number) => `	requirement <'R-1'> massReq { doc /* The mass shall not exceed ${limit} kg. */ subject c : Car; require constraint { c.mass <= ${limit} [kg] } }
	satisfy massReq by car;
`;
let dir: string; let design: string;
const change = (values: object) => writeFileSync(design, JSON.stringify({ ...JSON.parse(readFileSync(design, 'utf8')), ...values }));

test.beforeEach(() => {
  // The long path: on Windows the temp folder can be an 8.3 name (RUNNER~1), whose ~ Node and the app escape differently.
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'adia-e2e-'))); design = path.join(dir, 'car.json');
  writeFileSync(path.join(dir, 'cad.cjs'), TOOL); writeFileSync(design, '{"density":90,"length":2}');
});
test.afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function start(page: Page, text: string) {
  await page.goto('/');
  if (await page.getByTestId('welcome-overlay').isVisible().catch(() => false)) await page.keyboard.press('Escape');
  await expect(page.getByTestId('modeling-language-dialog')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await setText(page, text);
}
async function setText(page: Page, text: string) {
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(text);
  await page.getByTestId('v2-text-apply').click();
  await expect(page.getByTestId('v2-text-apply')).toBeDisabled();
}
const verdict = (page: Page) => page.getByTestId('v2-verdict-R-1');

test('the mass requirement follows the design by itself, both ways', async ({ page }) => {
  await start(page, model(''));
  // The user's own CAD program is made known on this machine.
  await page.getByTestId('v2-tab-cm').click();
  await page.getByTestId('v2-tool-add').click();
  await page.getByTestId('v2-tool-name').fill('My CAD');
  await page.getByTestId('v2-tool-path').fill(process.execPath);
  await page.getByTestId('v2-tool-args').fill(path.join(dir, 'cad.cjs'));
  await page.getByTestId('v2-tool-save').click();
  await expect(page.getByTestId('v2-tool-My CAD')).toBeVisible();
  // The part is linked to its design once.
  await page.getByTestId('v2-tab-matrix').click();
  await page.getByTestId('v2-design-link').click();
  await page.getByTestId('v2-design-element').selectOption({ label: 'car' });
  await page.getByTestId('v2-design-tool').selectOption({ label: 'My CAD' });
  await page.getByTestId('v2-design-uri').fill(design);
  await page.getByTestId('v2-design-read').click(); // lists what the design offers, with its present values
  await expect(page.getByTestId('v2-design-values')).toContainText('180', { timeout: 20_000 });
  await page.getByTestId('v2-design-map-mass').selectOption({ label: 'Mass' });
  await page.getByTestId('v2-design-map-length_').selectOption({ label: 'Length' });
  await page.getByTestId('v2-design-direction-length_').selectOption('toDesign');
  await page.getByTestId('v2-design-change').check();
  await page.getByTestId('v2-design-confirm').click();
  await expect(page.getByTestId('v2-design-confirm')).toHaveCount(0, { timeout: 20_000 });
  await page.getByTestId('v2-tab-text').click();
  const linked = await page.getByTestId('v2-text-editor').inputValue();
  // The path, not its spelling: `~` in a short Windows path may be written %7E.
  expect(linked).toContain('DesignSource'); expect(fileURLToPath(/uri = "([^"]+)"/.exec(linked)![1])).toBe(design); expect(linked).not.toMatch(/180/);

  // A requirement is written. Nothing else is done: the design decides.
  await setText(page, linked.replace(/}\s*$/, `${REQ(200)}}\n`));
  await page.getByTestId('v2-tab-matrix').click();
  await expect(verdict(page)).toHaveText('TRUE', { timeout: 20_000 });
  // The designer makes it heavier.
  change({ density: 110 });
  await expect(verdict(page)).toHaveText('FALSE', { timeout: 20_000 });
  await verdict(page).click();
  await expect(page.getByTestId('v2-matrix-detail')).toContainText('220');
  await expect(page.getByTestId('v2-matrix-detail')).toContainText('My CAD');
  // The designer is told in the design.
  await expect.poll(() => JSON.stringify(JSON.parse(readFileSync(design, 'utf8')).notes ?? {}), { timeout: 20_000 }).toMatch(/R-1.*FALSE/);
  // The limit is raised: decided again.
  await setText(page, (await textOf(page)).replace('<= 200 [kg]', '<= 230 [kg]'));
  await page.getByTestId('v2-tab-matrix').click();
  await expect(verdict(page)).toHaveText('TRUE', { timeout: 20_000 });
  // The model asks for another length: written into the design, and the new mass is judged.
  await setText(page, (await textOf(page)).replace(/(length_ = )2( \[m\])/, '$13$2').replace(/attribute length_ : LengthValue = 2/, 'attribute length_ : LengthValue = 3'));
  await page.getByTestId('v2-tab-matrix').click();
  await expect(verdict(page)).toHaveText('FALSE', { timeout: 20_000 });
  expect(JSON.parse(readFileSync(design, 'utf8')).length).toBe(3);
  // The design is gone: no verdict is kept.
  rmSync(design);
  await expect(verdict(page)).toHaveText('UNDETERMINED', { timeout: 20_000 });
});
const textOf = async (page: Page) => { await page.getByTestId('v2-tab-text').click(); return page.getByTestId('v2-text-editor').inputValue(); };

test('a project of somebody else starts nothing before it is allowed here', async ({ page }) => {
  const text = model(REQ(200)).replace('part car : Car;', `part car : Car { @ADIA::DesignSource { toolName = "My CAD"; uri = "${pathToFileURL(design).href}"; } :>> mass { @ADIA::DesignValue { name = "Mass"; } } }`);
  await start(page, text);
  await page.getByTestId('v2-tab-matrix').click();
  await expect(verdict(page)).toHaveText('UNDETERMINED');
  await expect(page.getByTestId('v2-design-status')).toContainText(/not allowed|not known|allow/i);
  await page.waitForTimeout(4000);
  await expect(verdict(page)).toHaveText('UNDETERMINED');
});
