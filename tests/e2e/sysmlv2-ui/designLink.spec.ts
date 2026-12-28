// The design link beyond the planner's case: tree and Inspector, permission, save and reload, undo, several parts,
// deleted requirements and failing tools. The design tool is a script that writes down each time it is started.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 } });
test.setTimeout(150_000);

const TOOL = `const fs = require('fs'); const [, , log, a, b] = process.argv; const q = JSON.parse(fs.readFileSync(a, 'utf8'));
fs.appendFileSync(log, q.action + '\\n');
const d = JSON.parse(fs.readFileSync(q.file, 'utf8')); let changed = false;
const reply = value => fs.writeFileSync(b, JSON.stringify(value));
if (d.fail) { reply({ ok: false, message: d.fail }); process.exit(0); }
for (const i of q.items || []) if ((d.notes || {})[i.name] !== i.text) { d.notes = { ...d.notes, [i.name]: i.text }; changed = true; }
if (changed) fs.writeFileSync(q.file, JSON.stringify(d));
reply(q.action === 'names' ? { ok: true, names: [{ name: 'Mass', label: 'Mass', value: d.density * 2, unit: 'kg', canSet: false }] }
  : { ok: true, values: (q.outputs || []).map(o => ({ name: o.name, value: d.density * 2, unit: 'kg' })), files: [q.file], toolVersion: '1', changed });`;

const TOOL_NAME = 'UI CAD';
let dir: string; let log: string;
const file = (name: string) => path.join(dir, name);
const uri = (name: string) => pathToFileURL(file(name)).href;
const read = (name: string) => JSON.parse(readFileSync(file(name), 'utf8'));
const notes = (name: string) => read(name).notes ?? {};
const write = (name: string, value: object) => writeFileSync(file(name), JSON.stringify(value));
const starts = (action?: string) => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(line => line && (!action || line === action)).length : 0);

const tool = (page: Page, payload: object) => page.evaluate(async body => (await fetch('/sysmlv2-tools', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})).json(), payload);
const permission = async (page: Page, name: string) => {
  const state = await tool(page, { action: 'state', tool: TOOL_NAME, uri: uri(name) });
  return state.approved ? (state.change ? 'change' : 'read') : 'none';
};

const link = (name: string) => `{ @ADIA::DesignSource { toolName = "${TOOL_NAME}"; uri = "${uri(name)}"; } :>> mass { @ADIA::DesignValue { name = "Mass"; } } }`;
const requirement = (id: string, name: string, limit: number, part: string) =>
  `	requirement <'${id}'> ${name} { doc /* The mass shall not exceed the limit. */ subject c : Car; require constraint { c.mass <= ${limit} [kg] } }
	satisfy ${name} by ${part};
`;
const model = (parts: string, requirements: string) => `package M {
	private import ISQ::*;
	private import SI::*;
	part def Car { attribute mass : MassValue; }
${parts}
${requirements}}
`;

test.beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'adia-ui-'));
  log = file('starts.log');
  writeFileSync(file('cad.cjs'), TOOL);
  write('car.json', { density: 90 });
});
test.afterEach(async ({ page }) => {
  await tool(page, { action: 'removeTool', name: TOOL_NAME }).catch(() => {});
  rmSync(dir, { recursive: true, force: true });
});

async function start(page: Page) {
  await page.goto('/');
  await closeWelcome(page);
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  expect((await tool(page, { action: 'setTool', name: TOOL_NAME, path: process.execPath, args: [file('cad.cjs'), log] })).ok).toBe(true);
}
const allow = async (page: Page, name: string, change = false) =>
  expect((await tool(page, { action: 'approve', tool: TOOL_NAME, uri: uri(name), change })).ok).toBe(true);
async function setText(page: Page, text: string) {
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(text);
  await page.getByTestId('v2-text-apply').click();
  await expect(page.getByTestId('v2-text-apply')).toBeDisabled();
}
const textOf = async (page: Page) => { await page.getByTestId('v2-tab-text').click(); return page.getByTestId('v2-text-editor').inputValue(); };
const matrix = (page: Page) => page.getByTestId('v2-tab-matrix').click();
const verdict = (page: Page, id = 'R-1') => page.getByTestId(`v2-verdict-${id}`);
const expectVerdict = (page: Page, value: string, id = 'R-1') => expect(verdict(page, id)).toHaveText(value, { timeout: 20_000 });
const treeRow = (page: Page, name: string) => page.getByTestId('v2-explorer').getByRole('treeitem')
  .filter({ has: page.locator('.v2-row-name', { hasText: new RegExp(`^${name}$`) }) }).first();

test('tree menu, Inspector, permission, remove, undo and Allow', async ({ page }) => {
  await start(page);
  await setText(page, model('	part car : Car;', requirement('R-1', 'massReq', 200, 'car')));
  // Tree menu of the part.
  await treeRow(page, 'car').click({ button: 'right' });
  await page.getByTestId('v2-menu-design').click();
  await expect(page.getByTestId('v2-design-element')).toContainText('car');
  await page.getByTestId('v2-design-tool').selectOption({ label: TOOL_NAME });
  await page.getByTestId('v2-design-uri').fill(file('car.json'));
  await page.getByTestId('v2-design-read').click();
  await expect(page.getByTestId('v2-design-values')).toContainText('180', { timeout: 20_000 });
  await expect(page.getByTestId('v2-design-map-mass')).toHaveValue('Mass');
  await page.getByTestId('v2-design-change').check();
  await page.getByTestId('v2-design-confirm').click();
  await expect(page.getByTestId('v2-design-confirm')).toHaveCount(0, { timeout: 20_000 });
  await matrix(page);
  await expectVerdict(page, 'TRUE');
  await expect.poll(() => notes('car.json')['R-1'] ?? '').toMatch(/^TRUE/);

  // Inspector: what is linked and what was read.
  await treeRow(page, 'car').click();
  const inspector = page.getByTestId('v2-inspector');
  await expect(inspector).toContainText('car.json');
  await expect(inspector).toContainText('180 kg');
  // Edit shows the permission of this machine, and reading does not lower it.
  await inspector.getByRole('button', { name: 'Edit…' }).click();
  await expect(page.getByTestId('v2-design-change')).toBeChecked();
  await page.getByTestId('v2-design-read').click();
  await expect(page.getByTestId('v2-design-values')).toContainText('180', { timeout: 20_000 });
  await expect(page.getByTestId('v2-design-change')).toBeChecked();
  expect(await permission(page, 'car.json')).toBe('change');
  // Unticked and confirmed: taken back, and nothing is written any more.
  await page.getByTestId('v2-design-change').uncheck();
  await page.getByTestId('v2-design-confirm').click();
  await expect(page.getByTestId('v2-design-confirm')).toHaveCount(0, { timeout: 20_000 });
  expect(await permission(page, 'car.json')).toBe('read');
  const written = starts('feedback');
  write('car.json', { ...read('car.json'), density: 110 });
  await expectVerdict(page, 'FALSE');
  await page.waitForTimeout(4000);
  expect(starts('feedback')).toBe(written);
  expect(notes('car.json')['R-1']).toMatch(/^TRUE/);

  // Removed: the link leaves the model and the machine; one undo brings the model part back, which is asked again.
  await treeRow(page, 'car').click();
  await inspector.getByRole('button', { name: 'Remove link' }).click();
  await expect.poll(() => permission(page, 'car.json')).toBe('none');
  expect(await textOf(page)).not.toContain('Design');
  await page.getByTestId('v2-undo').click();
  expect(await textOf(page)).toContain('DesignSource');
  expect(await textOf(page)).toContain('DesignValue');
  await matrix(page);
  await expectVerdict(page, 'UNDETERMINED');
  await page.getByTestId('v2-design-allow').click();
  await page.getByTestId('v2-design-allow-confirm').click();
  await expectVerdict(page, 'FALSE');
  // The annotations are not listed as threads of their own.
  await expect(page.getByTestId('v2-explorer').getByRole('treeitem').filter({ hasText: 'ADIA::Design' })).toHaveCount(0);
});

test('undoing a new link leaves no link; the tool is started only when something it reads changed', async ({ page }) => {
  await start(page);
  await setText(page, model('	part car : Car;', requirement('R-1', 'massReq', 200, 'car')));
  await matrix(page);
  await page.getByTestId('v2-design-link').click();
  await page.getByTestId('v2-design-element').selectOption({ label: 'car' });
  await page.getByTestId('v2-design-tool').selectOption({ label: TOOL_NAME });
  await page.getByTestId('v2-design-uri').fill(file('car.json'));
  await page.getByTestId('v2-design-read').click();
  await page.getByTestId('v2-design-change').check();
  await page.getByTestId('v2-design-confirm').click();
  await expectVerdict(page, 'TRUE');
  await expect.poll(() => starts('feedback')).toBe(1);
  expect(starts('run')).toBe(1);

  // Only the limit changes: the verdict follows, the tool is not started to read; the new result is written once.
  await setText(page, (await textOf(page)).replace('<= 200 [kg]', '<= 100 [kg]'));
  await matrix(page);
  await expectVerdict(page, 'FALSE');
  await expect.poll(() => starts('feedback')).toBe(2);
  expect(starts('run')).toBe(1);
  // Idle: several polls, no start at all.
  const before = starts();
  await page.waitForTimeout(12_000);
  expect(starts()).toBe(before);

  await page.getByTestId('v2-undo').click(); // the limit
  await expectVerdict(page, 'TRUE');
  await page.getByTestId('v2-undo').click(); // the link, in one step
  const text = await textOf(page);
  expect(text).not.toContain('Design');
  expect(text).not.toContain(':>> mass');
  await matrix(page);
  await expect(page.getByTestId('v2-design-status')).toHaveCount(0);
  await expectVerdict(page, 'UNDETERMINED');
});

test('a saved project reads the design again only if it changed meanwhile', async ({ page }, info) => {
  await start(page);
  await allow(page, 'car.json', true);
  await setText(page, model(`	part car : Car ${link('car.json')}`, requirement('R-1', 'massReq', 200, 'car')));
  await matrix(page);
  await expectVerdict(page, 'TRUE');
  await expect.poll(() => starts('feedback')).toBe(1);
  await page.waitForTimeout(1000);
  const saved = info.outputPath('car.adia');
  const download = page.waitForEvent('download');
  await page.getByTitle(/^Save/).first().click();
  await (await download).saveAs(saved);
  expect(Object.keys(JSON.parse(readFileSync(saved, 'utf8')).sysmlV2.designs)).toHaveLength(1);

  const reopen = async () => {
    await page.goto('/');
    await page.keyboard.press('Escape');
    await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(saved);
    await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
    await page.getByTestId('v2-model-tab').click();
    await matrix(page);
  };
  const before = starts();
  await reopen();
  await expectVerdict(page, 'TRUE');
  await page.waitForTimeout(5000);
  expect(starts()).toBe(before);

  // The file changes while the project is closed: a page that is still open would read it too.
  await page.goto('about:blank');
  write('car.json', { ...read('car.json'), density: 110 });
  await reopen();
  await expectVerdict(page, 'FALSE');
  expect(starts('run')).toBe(2);
  await expect.poll(() => notes('car.json')['R-1']).toMatch(/^FALSE/);
});

test('two parts with one tool; a deleted requirement is marked in its design and not left there', async ({ page }) => {
  await start(page);
  write('trailer.json', { density: 40 });
  await allow(page, 'car.json', true);
  await allow(page, 'trailer.json', true);
  const parts = `	part car : Car ${link('car.json')}\n	part trailer : Car ${link('trailer.json')}`;
  await setText(page, model(parts, requirement('R-1', 'massReq', 200, 'car') + requirement('R-2', 'towReq', 150, 'car') + requirement('R-3', 'trailerReq', 50, 'trailer')));
  await matrix(page);
  await expectVerdict(page, 'TRUE', 'R-1');
  await expectVerdict(page, 'FALSE', 'R-2');
  await expectVerdict(page, 'FALSE', 'R-3');
  await expect.poll(() => Object.keys(notes('car.json')).sort()).toEqual(['R-1', 'R-2']);
  await expect.poll(() => Object.keys(notes('trailer.json'))).toEqual(['R-3']);
  expect(starts('run')).toBe(2);

  await setText(page, model(parts, requirement('R-1', 'massReq', 200, 'car') + requirement('R-3', 'trailerReq', 50, 'trailer')));
  await expect.poll(() => notes('car.json')['R-2'], { timeout: 20_000 }).toMatch(/^NOT CHECKED/);
  expect(notes('car.json')['R-1']).toMatch(/^TRUE/);
  const settled = starts();
  await page.waitForTimeout(8000);
  expect(starts()).toBe(settled);
});

test('a design that fails gives no verdict, is not retried by itself, and recovers when it changes', async ({ page }) => {
  await start(page);
  await allow(page, 'car.json');
  await setText(page, model(`	part car : Car ${link('car.json')}`, requirement('R-1', 'massReq', 200, 'car')));
  await matrix(page);
  await expectVerdict(page, 'TRUE');
  write('car.json', { density: 90, fail: 'The licence is in use.' });
  await expectVerdict(page, 'UNDETERMINED');
  await expect(page.getByTestId('v2-design-status')).toContainText('The licence is in use.');
  const failed = starts();
  await page.waitForTimeout(8000);
  expect(starts()).toBe(failed);
  write('car.json', { density: 95 });
  await expectVerdict(page, 'TRUE');
  await expect(page.getByTestId('v2-design-status')).toContainText('up to date');
});
