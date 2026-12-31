// Planner-owned acceptance (docs/superpowers/plans/2026-12-30-sysmlv2-smart-values.md, C): values and units by typing and by choosing.
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 }, actionTimeout: 10_000 });
test.setTimeout(150_000);
const id = (page: Page, name: string) => page.getByTestId(name);
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }).click();
const offered = (page: Page) => id(page, 'v2-completions').getByRole('option');
const listed = (page: Page) => id(page, 'v2-choices').getByRole('option');
const text = async (page: Page) => { await tab(page, 'Text'); return id(page, 'v2-text-editor').inputValue(); };
async function start(page: Page, model: string) {
  await page.goto('/');
  await closeWelcome(page);
  await id(page, 'choose-sysml-v2').click();
  await expect(id(page, 'v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await tab(page, 'Text');
  await id(page, 'v2-text-editor').fill(model);
  if (model) await page.keyboard.press('Control+s');
}
async function select(page: Page, name: string, button: 'left' | 'right' = 'left') {
  await page.getByPlaceholder('Search model').fill(name);
  await id(page, 'v2-explorer').locator('.v2-row-name').filter({ hasText: new RegExp(`^${name}$`) }).first().click({ button });
}
const CAR = 'part def Car {\n\tattribute mass : ISQ::MassValue;\n\tattribute ready : ScalarValues::Boolean;\n}\n';

test('a requirement with a limit and a condition is typed with a few keys', async ({ page }) => {
  await start(page, '');
  const editor = id(page, 'v2-text-editor');
  const type = (keys: string) => editor.pressSequentially(keys, { delay: 20 });
  const take = async (label: string) => {
    await expect(offered(page).filter({ hasText: label }).first()).toBeVisible();
    for (let i = 0; i < 30 && !(await id(page, 'v2-completions').locator('[aria-selected="true"]').innerText()).startsWith(label); i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
  };
  await editor.fill(`${CAR}requirement def Light {\n\tsubject car : Car;\n\t\n}\n`);
  const place = `${CAR}requirement def Light {\n\tsubject car : Car;\n\t`.length;
  await editor.evaluate((node: HTMLTextAreaElement, at) => node.setSelectionRange(at, at), place);
  await type('attribute limit : mas');
  await take('ISQ::MassValue');
  await type(' = 1200');
  await take('1200 [kg]');
  await type(';');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await type('require constraint { ');
  await take('car.mass');
  await type(' ');
  await take('<=');
  // The next list opens by itself behind an accepted sign.
  await take('limit');
  await expect(editor).toHaveValue(/attribute limit : ISQ::MassValue = 1200 \[SI::kg\];\s+require constraint \{ car\.mass <= limit/);
  await page.keyboard.press('Control+s');
  await expect(page.getByText(/^0 errors/)).toBeVisible();
});

test('values, units and truth values are chosen in the dialog and the panel', async ({ page }) => {
  await start(page, `${CAR}requirement def Light {\n\tsubject car : Car;\n}\nverification def Weigh {\n\tsubject car : Car;\n}\nconstraint def Limit {\n\tin car : Car;\n}\n`);
  for (const owner of ['Light', 'Weigh', 'Limit']) {
    await tab(page, 'Diagrams');
    await select(page, owner, 'right');
    await id(page, 'v2-menu-create-attribute').click();
    await id(page, 'v2-create-name').fill(`max${owner}`);
    await id(page, 'v2-create-type').pressSequentially('mass');
    await id(page, 'v2-types').getByRole('option', { name: /^MassValue/ }).first().click();
    // The number first, then its unit.
    const value = id(page, 'v2-new-value');
    await value.pressSequentially('5');
    await expect(offered(page).first()).toHaveText(/^5 \[kg\]/);
    await page.keyboard.press('Enter');
    await expect(value).toHaveValue('5 [SI::kg]');
    // Another unit for the same number.
    await id(page, 'v2-new-value-open').click();
    await expect(listed(page).first()).toHaveText(/^kg/);
    await listed(page).filter({ hasText: /^g/ }).first().click();
    await expect(value).toHaveValue('5 [SI::g]');
    await id(page, 'v2-create-confirm').click();
    await expect(id(page, 'v2-create-confirm')).toHaveCount(0);
    await expect.poll(() => text(page)).toContain(`attribute max${owner} : ISQ::MassValue = 5 [SI::g];`);
  }
  const field = id(page, 'v2-field-value');
  await select(page, 'mass');
  await expect(field).toHaveValue('');
  await id(page, 'v2-field-value-open').click();
  await listed(page).filter({ hasText: /^kg/ }).first().click();
  // The number is still to be typed: it is marked and nothing is sent.
  await expect(field).toHaveValue('0 [SI::kg]');
  await page.keyboard.type('900');
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue('900 [SI::kg]');
  await expect.poll(() => text(page)).toContain('attribute mass : ISQ::MassValue = 900 [SI::kg];');
  await field.fill('');
  await field.press('Enter');
  await expect.poll(() => text(page)).toContain('attribute mass : ISQ::MassValue;');
  await id(page, 'v2-field-value-build').click();
  await expect(id(page, 'v2-builder-unit')).toHaveValue('SI::kg');
  await id(page, 'v2-builder-number').fill('7');
  await id(page, 'v2-builder-number-add').click();
  await id(page, 'v2-builder-done').click();
  await expect(field).toHaveValue('7 [SI::kg]');

  await select(page, 'ready');
  await id(page, 'v2-field-value-open').click();
  await expect(listed(page)).toHaveText(['true', 'false']);
  await listed(page).first().click();
  await expect.poll(() => text(page)).toContain('attribute ready : ScalarValues::Boolean = true;');
  await expect(page.getByText(/^0 errors/)).toBeVisible();
});

test('the constraint of a requirement is predicted where it is made and where it is changed', async ({ page }) => {
  await start(page, `${CAR}requirement def Light {\n\tsubject car : Car;\n}\n`);
  const reveal = async (name: string) => {
    await expect(page.getByTestId('v2-form-section').first()).toBeVisible();
    while (await id(page, name).count() === 0) await page.locator('[data-testid="v2-form-section"][aria-expanded="false"]').first().click();
  };
  const build = async (field: ReturnType<typeof id>, limit: string) => {
    await field.pressSequentially('mas');
    await offered(page).filter({ hasText: /^car\.mass/ }).first().click();
    await field.pressSequentially(' ');
    await offered(page).filter({ hasText: /^<=/ }).first().click();
    await field.pressSequentially(limit);
    // Enter takes the unit; it does not send the dialog.
    await expect(offered(page).first()).toHaveText(new RegExp(`^${limit} \\[kg\\]`));
    await field.press('Enter');
    await expect(field).toHaveValue(`car.mass <= ${limit} [SI::kg]`);
  };
  await select(page, 'Light');
  await reveal('v2-members-requires-add');
  // What the subject is of is said by its name.
  await expect(page.locator('body')).not.toContainText('targetId');
  await id(page, 'v2-members-requires-add').click();
  await build(id(page, 'v2-new-expression'), '1200');
  await id(page, 'v2-create-confirm').click();
  await expect(id(page, 'v2-create-confirm')).toHaveCount(0);
  await expect.poll(() => text(page)).toMatch(/require constraint \{\s*car\.mass <= 1200 \[SI::kg\]\s*\}/);
  // The same in the panel of the requirement: in its field and in the row of the constraint.
  await select(page, 'Light');
  await reveal('v2-members-requires-add');
  const row = page.locator('[data-testid^="v2-quick-"]').filter({ visible: true }).last();
  await expect(row).toHaveValue('car.mass <= 1200 [SI::kg]');
  await row.fill('');
  await build(row, '1300');
  await row.press('Enter');
  await expect.poll(() => text(page)).toMatch(/require constraint \{\s*car\.mass <= 1300 \[SI::kg\]\s*\}/);
  await expect(page.getByText(/^0 errors/)).toBeVisible();
});

test('conditions still to be made are predicted everywhere they are asked for', async ({ page }) => {
  await start(page, `${CAR}`);
  const make = async (owner: string, kind: string) => {
    await tab(page, 'Diagrams');
    await select(page, owner, 'right');
    await id(page, 'v2-menu-search').fill(kind);
    await id(page, `v2-menu-create-${kind}`).click();
  };
  await make('Car', 'constraint');
  const condition = id(page, 'v2-new-expression');
  await condition.pressSequentially('ma');
  await offered(page).filter({ hasText: /^mass/ }).first().click();
  await condition.pressSequentially(' ');
  await expect(offered(page).first()).toHaveText(/^<=/);
  await page.keyboard.press('Escape');
  await expect(id(page, 'v2-create-confirm')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
});
