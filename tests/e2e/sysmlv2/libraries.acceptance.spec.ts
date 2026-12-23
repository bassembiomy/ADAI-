// Planner-owned acceptance: the user's request. A library is made in one model, saved, used in another model, changed and updated;
// the standard libraries are listed and imported by choosing (docs/sysmlv2/LIBRARIES.md).
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 } });
test.setTimeout(180_000);

const host = (page: Page, body: object) => page.evaluate(async payload => (await fetch('/sysmlv2-libraries', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
})).json(), body);
let folder: string; let before: string;

async function start(page: Page) {
  await page.goto('/');
  if (await page.getByTestId('welcome-overlay').isVisible().catch(() => false)) await page.keyboard.press('Escape');
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
}
async function setText(page: Page, text: string) {
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(text);
  await page.getByTestId('v2-text-apply').click();
  await expect(page.getByTestId('v2-text-apply')).toBeDisabled();
}
const textOf = async (page: Page) => { await page.getByTestId('v2-tab-text').click(); return page.getByTestId('v2-text-editor').inputValue(); };
const libraries = (page: Page) => page.getByTestId('v2-tab-libraries').click();
const verdict = (page: Page) => page.getByTestId('v2-verdict-R-1');

const PLANT = `package Plant {
	private import ISQ::*;
	private import SI::*;
	package Drives { doc /* Motors we use. */ part def Motor { attribute mass : MassValue = 12 [kg]; } }
}
`;
const ROBOT = `package Robot {
	private import ISQ::*;
	private import SI::*;
	part arm { part motor : Drives::Motor; }
	requirement <'R-1'> light { doc /* The motor shall not exceed 15 kg. */ subject m : Drives::Motor; require constraint { m.mass <= 15 [kg] } }
	satisfy light by arm.motor;
	verification def Check { subject m : Drives::Motor; objective { verify light; } }
}
`;

test.beforeEach(async ({ page }) => {
  folder = mkdtempSync(path.join(tmpdir(), 'adia-lib-'));
  await page.goto('/');
  before = (await host(page, { action: 'list' })).folder;
  expect((await host(page, { action: 'folder', path: folder })).ok).toBe(true);
});
test.afterEach(async ({ page }) => {
  await host(page, { action: 'folder', path: before }).catch(() => {});
  rmSync(folder, { recursive: true, force: true });
});

async function saveLibrary(page: Page, version: string, element = 'Drives') {
  await libraries(page);
  await page.getByTestId('v2-lib-save-new').click();
  await page.getByTestId('v2-lib-package').selectOption({ label: element });
  await page.getByTestId('v2-lib-version').fill(version);
  await page.getByTestId('v2-lib-save').click();
  await expect(page.getByTestId('v2-lib-save')).toHaveCount(0, { timeout: 20_000 });
}

test('a library is saved from one model, used in another and updated there', async ({ page, context }) => {
  await start(page);
  await setText(page, PLANT);
  await saveLibrary(page, '1.0.0');
  const shelf = page.getByTestId('v2-lib-shelf-Drives');
  await expect(shelf).toContainText('1.0.0'); await expect(shelf).toContainText('Motors we use.');
  expect(readdirSync(folder).filter(name => name.endsWith('.kpar'))).toHaveLength(1);

  // Another model, in a window of its own that never saw the first one.
  const other = await context.newPage();
  await start(other);
  await libraries(other);
  await other.getByTestId('v2-lib-use-Drives').click();
  await expect(other.getByTestId('v2-lib-used-Drives')).toContainText('1.0.0', { timeout: 20_000 });
  await setText(other, ROBOT);
  await expect(other.getByTestId('v2-problems')).toContainText('0 errors', { timeout: 20_000 });
  await other.getByTestId('v2-tab-matrix').click();
  await expect(verdict(other)).toHaveText('TRUE', { timeout: 20_000 });
  // In the tree it stands under the libraries, and it cannot be changed there.
  await other.getByTestId('v2-tab-diagram').click();
  await expect(other.getByRole('treeitem', { name: /^Drives/ })).toHaveCount(0);
  await other.getByRole('treeitem', { name: /^Libraries/ }).click();
  await expect(other.getByRole('treeitem', { name: /^Drives/ })).toBeVisible();

  // The first model makes a new version: the same number is not replaced without a word.
  await page.bringToFront();
  await setText(page, (await textOf(page)).replace('12 [kg]', '18 [kg]'));
  await libraries(page);
  await page.getByTestId('v2-lib-save-new').click();
  await page.getByTestId('v2-lib-package').selectOption({ label: 'Drives' });
  await expect(page.getByTestId('v2-lib-version')).toHaveValue('1.0.1'); // proposed
  await page.getByTestId('v2-lib-version').fill('1.0.0');
  await page.getByTestId('v2-lib-save').click();
  await expect(page.getByTestId('v2-lib-error')).toContainText(/1\.0\.0/);
  await page.getByTestId('v2-lib-version').fill('1.1.0');
  await page.getByTestId('v2-lib-save').click();
  await expect(shelf).toContainText('1.1.0', { timeout: 20_000 });

  // The other model keeps what it has until its owner updates it.
  await other.bringToFront();
  await other.getByTestId('v2-tab-matrix').click();
  await expect(verdict(other)).toHaveText('TRUE');
  await libraries(other);
  await other.getByTestId('v2-lib-update-Drives').click({ timeout: 20_000 });
  await expect(other.getByTestId('v2-lib-used-Drives')).toContainText('1.1.0', { timeout: 20_000 });
  await other.getByTestId('v2-tab-matrix').click();
  await expect(verdict(other)).toHaveText('FALSE', { timeout: 20_000 });
  await other.getByTestId('v2-undo').click();
  await expect(verdict(other)).toHaveText('TRUE', { timeout: 20_000 });
  await other.getByTestId('v2-redo').click();
  await expect(verdict(other)).toHaveText('FALSE', { timeout: 20_000 });

  // Removing what is needed says what would be lost, and does nothing until confirmed.
  await libraries(other);
  await other.getByTestId('v2-lib-remove-Drives').click();
  await expect(other.getByTestId('v2-lib-confirm')).toContainText(/motor/);
  await other.getByTestId('v2-lib-cancel').click();
  await expect(other.getByTestId('v2-lib-used-Drives')).toBeVisible();
});

test('a library that needs something of the model is refused with the reason; a file goes out and comes back', async ({ page }) => {
  await start(page);
  await setText(page, `package Plant { attribute def Grade; package Pumps { part def Pump { attribute grade : Grade; } } package Fans { part def Fan; } }\n`);
  await libraries(page);
  await page.getByTestId('v2-lib-save-new').click();
  await page.getByTestId('v2-lib-package').selectOption({ label: 'Pumps' });
  await page.getByTestId('v2-lib-save').click();
  await expect(page.getByTestId('v2-lib-error')).toContainText('Grade');
  expect(existsSync(folder) && readdirSync(folder).some(name => name.endsWith('.kpar'))).toBe(false);
  await page.getByTestId('v2-lib-package').selectOption({ label: 'Fans' });
  await page.getByTestId('v2-lib-save').click();
  await expect(page.getByTestId('v2-lib-shelf-Fans')).toBeVisible({ timeout: 20_000 });
  // Exported for a colleague, deleted here, imported again.
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId('v2-lib-export-Fans').click()]);
  const saved = path.join(folder, 'mail', file.suggestedFilename());
  await file.saveAs(saved);
  expect(saved).toMatch(/\.kpar$/); expect(readFileSync(saved).subarray(0, 2).toString()).toBe('PK');
  await page.getByTestId('v2-lib-delete-Fans').click();
  await page.getByTestId('v2-lib-confirm-yes').click();
  await expect(page.getByTestId('v2-lib-shelf-Fans')).toHaveCount(0, { timeout: 20_000 });
  await page.getByTestId('v2-lib-import').setInputFiles(saved);
  await expect(page.getByTestId('v2-lib-shelf-Fans')).toBeVisible({ timeout: 20_000 });
});

test('the standard libraries are listed, searched and imported by choosing', async ({ page }) => {
  await start(page);
  await setText(page, 'package Plant { part def Wheel; }\n');
  await libraries(page);
  const standard = page.getByTestId('v2-lib-standard');
  for (const name of ['ISQ', 'SI', 'USCustomaryUnits', 'TradeStudies', 'ShapeItems', 'RiskMetadata', 'RequirementDerivation', 'ScalarValues', 'Parts']) {
    await page.getByTestId('v2-lib-search').fill(name);
    await expect(standard.getByTestId(`v2-lib-std-${name}`)).toBeVisible();
  }
  // Also by something inside a library.
  await page.getByTestId('v2-lib-search').fill('watt hour');
  await expect(standard.getByTestId('v2-lib-std-SI')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('v2-lib-search').fill('ShapeItems');
  await page.getByTestId('v2-lib-import-ShapeItems').click();
  await expect(standard.getByTestId('v2-lib-std-ShapeItems')).toContainText(/imported/i, { timeout: 20_000 });
  expect(await textOf(page)).toMatch(/private import ShapeItems::\*;/);
  await expect(page.getByTestId('v2-problems')).toContainText('0 errors');
});
