// Planner-owned acceptance of a user request: a value of an enumeration is given to an attribute, by typing and without typing.
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 }, actionTimeout: 10_000 });
test.setTimeout(120_000);

const id = (page: Page, name: string) => page.getByTestId(name);
async function start(page: Page) {
  await page.goto('/');
  await closeWelcome(page);
  await id(page, 'choose-sysml-v2').click();
  await expect(id(page, 'v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
}
async function select(page: Page, name: string, button: 'left' | 'right' = 'left') {
  await page.getByPlaceholder('Search model').fill(name);
  await id(page, 'v2-explorer').locator('.v2-row-name').filter({ hasText: new RegExp(`^${name}$`) }).first().click({ button });
}
async function menu(page: Page, owner: string, kind: string, name: string) {
  await select(page, owner, 'right');
  await id(page, `v2-menu-create-${kind}`).click();
  await id(page, 'v2-create-name').fill(name);
}
const create = async (page: Page) => { await id(page, 'v2-create-confirm').click(); await expect(id(page, 'v2-create-confirm')).toHaveCount(0); };
const text = async (page: Page) => { await page.getByRole('tab', { name: 'Text', exact: true }).click(); return id(page, 'v2-text-editor').inputValue(); };
const values = (page: Page) => id(page, 'v2-choices').getByRole('option');

const MODEL = 'enum def FlightMode { manual; hover; mission; returnHome; }  part def Drone {\n';

test('by typing: the values are offered as soon as the value is asked for', async ({ page }) => {
  await start(page);
  await page.getByRole('tab', { name: 'Text', exact: true }).click();
  const editor = id(page, 'v2-text-editor');
  await editor.fill('');
  await editor.pressSequentially(`${MODEL}attribute mode : FlightMode := `, { delay: 15 });
  const list = id(page, 'v2-completions').getByRole('option');
  await expect(list).toHaveText([/^FlightMode::manual/, /^FlightMode::hover/, /^FlightMode::mission/, /^FlightMode::returnHome/]);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await editor.pressSequentially(';');
  await expect(editor).toHaveValue(/attribute mode : FlightMode := FlightMode::hover;/);
  await page.keyboard.press('Control+s');
  await expect(page.getByText('0 errors, 0 warnings')).toBeVisible();
  await select(page, 'mode');
  await expect(id(page, 'v2-field-value')).toHaveValue('FlightMode::hover');
});

test('without typing: chosen in the dialog, in the panel and in Build', async ({ page }, info) => {
  await start(page);
  await page.getByRole('tab', { name: 'Text', exact: true }).click();
  await id(page, 'v2-text-editor').fill(`${MODEL}}\n`);
  await page.keyboard.press('Control+s');
  await page.getByRole('tab', { name: 'Diagrams', exact: true }).click();

  await menu(page, 'Drone', 'attribute', 'mode');
  await expect(id(page, 'v2-new-value-open')).toHaveCount(0);
  await id(page, 'v2-create-type').pressSequentially('Flight');
  await id(page, 'v2-types').getByRole('option', { name: /^FlightMode/ }).first().click();
  await id(page, 'v2-new-value-open').click();
  await expect(values(page)).toHaveText(['manual', 'hover', 'mission', 'returnHome']);
  await page.screenshot({ path: info.outputPath('dialog.png') });
  await values(page).nth(2).click();
  await expect(id(page, 'v2-new-value')).toHaveValue('FlightMode::mission');
  await create(page);

  const field = id(page, 'v2-field-value');
  await expect(field).toHaveValue('FlightMode::mission');
  await id(page, 'v2-field-value-open').click();
  await expect(values(page).nth(2)).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: info.outputPath('panel.png') });
  await values(page).nth(1).click();
  await expect(field).toHaveValue('FlightMode::hover');
  await expect(id(page, 'v2-choices')).toHaveCount(0);
  await expect.poll(() => text(page)).toContain('attribute mode : FlightMode = FlightMode::hover;');

  // The keys alone do it as well, and a few letters are enough.
  await field.press('ArrowDown');
  await field.press('ArrowDown');
  await field.press('ArrowDown');
  await field.press('Enter');
  await expect(field).toHaveValue('FlightMode::returnHome');
  await field.fill('');
  await field.pressSequentially('man');
  await expect(id(page, 'v2-completions').getByRole('option').first()).toHaveText(/^FlightMode::manual/);
  await field.press('Enter');
  await field.press('Enter');
  await expect(field).toHaveValue('FlightMode::manual');
  await expect.poll(() => text(page)).toContain('attribute mode : FlightMode = FlightMode::manual;');

  await field.fill('');
  await field.press('Enter');
  await expect.poll(() => text(page)).toContain('attribute mode : FlightMode;');
  await id(page, 'v2-field-value-build').click();
  await expect(id(page, 'v2-builder').getByRole('listbox').getByRole('option').first()).toHaveText(/^manual/);
  await id(page, 'v2-builder').getByRole('option', { name: /^hover/ }).first().click();
  await id(page, 'v2-builder-done').click();
  await expect(field).toHaveValue('FlightMode::hover');
  await expect(page.getByText('0 errors, 0 warnings')).toBeVisible();
});

test('without typing: what a transition sets, and the condition it waits for', async ({ page }) => {
  await start(page);
  await page.getByRole('tab', { name: 'Text', exact: true }).click();
  await id(page, 'v2-text-editor').fill(`enum def FlightMode { manual; hover; }
state def Flying {
	attribute mode : FlightMode := FlightMode::manual;
	entry; then low;
	state low;
	state high;
	transition climb first low then high;
}
`);
  await page.keyboard.press('Control+s');
  await select(page, 'climb');
  await id(page, 'v2-field-effect-do').selectOption('assign');
  await expect(id(page, 'v2-field-effect-value-open')).toHaveCount(0);
  await id(page, 'v2-field-effect-target-open').click();
  await values(page).filter({ hasText: /^mode/ }).first().click();
  await id(page, 'v2-field-effect-value-open').click();
  await expect(values(page)).toHaveText(['manual', 'hover']);
  await values(page).nth(1).click();
  await expect.poll(() => text(page)).toContain('assign mode := FlightMode::hover');
  const guard = id(page, 'v2-field-guard');
  await guard.pressSequentially('mode == ');
  await id(page, 'v2-completions').getByRole('option').filter({ hasText: /^FlightMode::manual/ }).click();
  await guard.press('Enter');
  await expect.poll(() => text(page)).toContain('if mode == FlightMode::manual');
  await expect(page.getByText('0 errors, 0 warnings')).toBeVisible();
});
