// Planner-owned acceptance: a definition is chosen from the libraries of the model (docs/superpowers/plans/2026-12-29-sysmlv2-definition-chooser.md).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 } });
test.setTimeout(120_000);

const host = (page: Page, body: object) => page.evaluate(async payload => (await fetch('/sysmlv2-libraries', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
})).json(), body);
let folder: string; let before: string;
test.beforeEach(async ({ page }) => {
  folder = mkdtempSync(path.join(tmpdir(), 'adia-lib-'));
  await page.goto('/');
  before = (await host(page, { action: 'list' })).folder;
  expect((await host(page, { action: 'folder', path: folder })).ok).toBe(true);
  expect((await host(page, { action: 'save', library: { name: 'Drives', version: '1.0.0', description: 'Motors we use.', uses: [], files: [{ path: 'Drives.sysml', text: 'package Drives {\n\tpart def Motor { doc /* A brushless motor. */ }\n\tpart def Gearbox;\n}\n' }] } })).ok).toBe(true);
});
test.afterEach(async ({ page }) => {
  await host(page, { action: 'folder', path: before }).catch(() => {});
  rmSync(folder, { recursive: true, force: true });
});

const MODEL = 'package Robot {\n\tprivate import ISQ::*;\n\tpart def Frame;\n\tpart def Arm {\n\t\tattribute weight;\n\t\tpart drive;\n\t}\n}\n';
async function start(page: Page) {
  await page.goto('/');
  await closeWelcome(page);
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(MODEL);
  await page.getByTestId('v2-text-apply').click();
  await expect(page.getByTestId('v2-text-apply')).toBeDisabled();
}
const select = async (page: Page, name: string) => {
  await page.getByPlaceholder('Search model').fill(name);
  await page.getByTestId('v2-explorer').getByText(name, { exact: true }).first().click();
};
const popup = (page: Page) => page.getByTestId('v2-types');
const header = (page: Page, title: string) => popup(page).getByTestId('v2-type-group').filter({ hasText: title });
const text = (page: Page) => page.getByTestId('v2-text-editor');

test('an imported library shows what is inside, and a click assigns it', async ({ page }) => {
  await start(page);
  await select(page, 'weight');
  await page.getByTestId('v2-field-type-open').click();
  await expect(header(page, 'ISQ')).toBeVisible();
  await expect(header(page, 'Basic types')).toHaveAttribute('aria-expanded', 'true');
  if (await header(page, 'ISQ').getAttribute('aria-expanded') === 'false') await header(page, 'ISQ').click();
  await expect(popup(page).getByRole('option', { name: /^MassValue/ })).toHaveCount(1);
  // Every section of a long library is there to be opened.
  const mechanics = popup(page).getByTestId('v2-type-section').filter({ hasText: 'ISQMechanics' });
  await expect(mechanics).toHaveAttribute('aria-expanded', 'false');
  await mechanics.click();
  await expect(popup(page).getByRole('option', { name: /^PowerValue/ })).toHaveCount(1);
  await page.getByTestId('v2-field-type').pressSequentially('massval');
  await expect(popup(page).getByRole('option', { name: /^MassValue/ })).toBeVisible();
  // Inside the window, over everything else.
  const box = (await popup(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1600);
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  await popup(page).getByRole('option', { name: /^MassValue/ }).click();
  await expect(popup(page)).toHaveCount(0);
  await expect(text(page)).toHaveValue(/attribute weight : MassValue;/);
  // Opening it again shows everything, not only what matches the value.
  await page.getByTestId('v2-field-type-open').click();
  await expect(header(page, 'Basic types')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup(page)).toHaveCount(0);
});

test('a library made earlier is taken into the model from the same list', async ({ page }) => {
  await start(page);
  await select(page, 'drive');
  await page.getByTestId('v2-field-type-open').click();
  await expect(header(page, 'Robot')).toBeVisible();
  await expect(header(page, 'Drives')).toContainText('1.0.0');
  await popup(page).getByTestId('v2-type-use').click();
  const motor = popup(page).getByRole('option', { name: /^Motor/ });
  await expect(motor).toContainText('A brushless motor.');
  await expect(popup(page).getByRole('option', { name: /^Gearbox/ })).toBeVisible();
  await motor.click();
  await expect(text(page)).toHaveValue(/part drive : Drives::Motor;/);
  await expect(page.getByTestId('v2-live-status')).toHaveText(/No errors|warning/);
});

test('by keyboard in the dialog of a new element; Escape closes the list only', async ({ page }) => {
  await start(page);
  await select(page, 'Arm');
  await page.getByTestId('v2-explorer').getByText('Arm', { exact: true }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Part Usage$|^Part$/ }).first().click();
  await page.getByTestId('v2-create-name').fill('base');
  const field = page.getByTestId('v2-create-type');
  await field.focus();
  await expect(popup(page)).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await expect(popup(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup(page)).toHaveCount(0);
  await expect(page.getByTestId('v2-create-name')).toHaveValue('base');
  await field.pressSequentially('fra');
  await expect(popup(page).getByRole('option', { name: /^Frame/ })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(popup(page)).toHaveCount(0);
  await expect(field).toHaveValue(/^(Robot::)?Frame$/);
  await page.getByTestId('v2-create-confirm').click();
  await expect(page.getByTestId('v2-create-confirm')).toHaveCount(0);
  await expect(text(page)).toHaveValue(/part base : (Robot::)?Frame;/);
});
