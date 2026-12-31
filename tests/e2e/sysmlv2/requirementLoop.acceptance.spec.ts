// Planner-owned acceptance (docs/superpowers/plans/2026-12-31-sysmlv2-requirement-loop.md): from the requirement definition to the verdict.
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 }, actionTimeout: 10_000 });
test.setTimeout(150_000);
const id = (page: Page, name: string) => page.getByTestId(name);
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }).click();
const offered = (page: Page) => id(page, 'v2-completions').getByRole('option');
const text = async (page: Page) => { await tab(page, 'Text'); return (await id(page, 'v2-text-editor').inputValue()).replace(/\s+/g, ' '); };
async function start(page: Page, model: string) {
  await page.goto('/');
  await closeWelcome(page);
  await id(page, 'choose-sysml-v2').click();
  await expect(id(page, 'v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await tab(page, 'Text');
  await id(page, 'v2-text-editor').fill(model);
  await page.keyboard.press('Control+s');
  await expect(page.getByText(/^0 errors/)).toBeVisible();
}
async function select(page: Page, name: string, button: 'left' | 'right' = 'left') {
  await tab(page, 'Diagrams');
  await page.getByPlaceholder('Search model').fill(name);
  await id(page, 'v2-explorer').locator('.v2-row-name').filter({ hasText: new RegExp(`^${name}$`) }).first().click({ button });
}
const passed = async (page: Page) => {
  await tab(page, 'Verification Matrix');
  await expect(page.locator('.v2-matrix').getByText('TRUE', { exact: true }).first()).toBeVisible();
};
const S = '\tpackage S {\n\t\tpart def Heater {\n\t\t\tattribute wattage : ISQ::PowerValue = 1800 [SI::W];\n\t\t}\n\t\tpart heater : Heater;\n\t\tpart def Lamp;\n\t\tpart lamp : Lamp;\n\t}\n';

test('the loop is built with the mouse, to a passed requirement', async ({ page }) => {
  await start(page, `package M {\n${S}\tpackage R;\n\tpackage Verification;\n}\n`);
  // The definition with subject and condition in one dialog.
  await select(page, 'R', 'right');
  await id(page, 'v2-menu-search').fill('Requirement Definition');
  await id(page, 'v2-menu-create-requirementDef').click();
  await id(page, 'v2-create-name').fill('PowerCheck');
  await id(page, 'v2-create-subject').pressSequentially('Heat');
  await id(page, 'v2-types').getByRole('option', { name: /^Heater/ }).first().click();
  await id(page, 'v2-create-confirm').click();
  await expect(id(page, 'v2-create-confirm')).toHaveCount(0);
  await select(page, 'PowerCheck', 'right');
  await id(page, 'v2-menu-create-attribute').click();
  await id(page, 'v2-create-name').fill('required');
  await id(page, 'v2-create-type').pressSequentially('power');
  await id(page, 'v2-types').getByRole('option', { name: /^PowerValue/ }).first().click();
  await id(page, 'v2-create-confirm').click();
  await expect(id(page, 'v2-create-confirm')).toHaveCount(0);
  await select(page, 'PowerCheck', 'right');
  await id(page, 'v2-menu-create-requireConstraint').click();
  const condition = id(page, 'v2-new-expression');
  await condition.pressSequentially('wat');
  await offered(page).filter({ hasText: /^heater\.wattage/ }).first().click();
  await condition.pressSequentially(' ');
  await offered(page).filter({ hasText: /^<=/ }).first().click();
  await condition.pressSequentially('req');
  await offered(page).filter({ hasText: /^required/ }).first().click();
  await id(page, 'v2-create-confirm').click();
  await expect(id(page, 'v2-create-confirm')).toHaveCount(0);
  // The requirement with its limit.
  await select(page, 'PowerCheck', 'right');
  await id(page, 'v2-menu-new-requirement').click();
  await id(page, 'v2-create-name').fill('power');
  const limit = id(page, 'v2-inherited-required');
  await limit.pressSequentially('2000');
  await offered(page).filter({ hasText: /^2000 \[W\]/ }).first().click();
  await id(page, 'v2-create-confirm').click();
  await expect(id(page, 'v2-create-confirm')).toHaveCount(0);
  await select(page, 'power', 'right');
  await id(page, 'v2-menu-satisfied-by').click();
  const satisfier = id(page, 'v2-satisfy-dialog').getByRole('option');
  await expect(satisfier.first()).toContainText('heater');
  await satisfier.first().click();
  await id(page, 'v2-satisfy-confirm').click();
  await expect(id(page, 'v2-satisfy-dialog')).toHaveCount(0);
  await select(page, 'power', 'right');
  await id(page, 'v2-menu-verify-with').click();
  await id(page, 'v2-verify-name').fill('PowerTest');
  await id(page, 'v2-verify-confirm').click();
  await expect(id(page, 'v2-verify-dialog')).toHaveCount(0);

  const model = await text(page);
  expect(model).toMatch(/requirement def PowerCheck \{ subject heater : S::Heater; attribute required : ISQ::PowerValue; require constraint \{ heater\.wattage <= required \} \}/);
  expect(model).toMatch(/requirement power : PowerCheck \{ attribute :>> required = 2000 \[SI::W\]; \}/);
  expect(model).toMatch(/satisfy R::power by S::heater;/);
  expect(model).toMatch(/package Verification \{ verification def PowerTest \{ subject heater : S::Heater; objective \{ verify R::power; \} \} verification powerTest : PowerTest \{ subject heater = S::heater; \} \}/);
  await expect(page.getByText(/^0 errors/)).toBeVisible();
  await passed(page);

  // The requirement leads to both, and its limit is changed in place.
  await select(page, 'power');
  await expect(id(page, 'v2-links-satisfiedBy')).toContainText('heater');
  await expect(id(page, 'v2-links-verifiedBy')).toContainText('PowerTest');
  await id(page, 'v2-inherited-required').fill('1500 [SI::W]');
  await id(page, 'v2-inherited-required').press('Enter');
  await expect.poll(() => text(page)).toContain('attribute :>> required = 1500 [SI::W];');
  await tab(page, 'Verification Matrix');
  await expect(page.locator('.v2-matrix').getByText('FALSE', { exact: true }).first()).toBeVisible();

  // Who is tested is chosen as well: only what fits the subject.
  await select(page, 'powerTest');
  await expect(id(page, 'v2-inherited-heater')).toHaveValue('S::heater');
  await id(page, 'v2-inherited-heater-open').click();
  await expect(id(page, 'v2-choices').getByRole('option')).toHaveText(['S::heater']);
});

test('a new verification case is one step back', async ({ page }) => {
  await start(page, `package M {\n${S}\tpackage R {\n\t\trequirement def C { subject heater : S::Heater; }\n\t\trequirement warm : C;\n\t}\n}\n`);
  const before = await text(page);
  await select(page, 'warm', 'right');
  await id(page, 'v2-menu-verify-with').click();
  await expect(id(page, 'v2-verify-name')).toHaveValue(/^[Ww]armTest$/);
  await id(page, 'v2-verify-confirm').click();
  await expect.poll(() => text(page)).toContain('verify warm;');
  await tab(page, 'Diagrams');
  await page.getByRole('button', { name: /^Undo/ }).first().click();
  await expect.poll(() => text(page)).toBe(before);
});

test('a verification is asked for requirements only', async ({ page }) => {
  await start(page, `package M {\n${S}\trequirement warm { subject heater : S::Heater; }\n\tverification def T;\n}\n`);
  await select(page, 'T', 'right');
  await id(page, 'v2-menu-create-verify').click();
  // One field asks for it, and offers `warm` and nothing else: no part, attribute, definition or case is a requirement.
  await expect(id(page, 'v2-create-target')).toHaveCount(0);
  await expect(page.getByRole('dialog').getByLabel('Requirement', { exact: true })).toBeVisible();
  await id(page, 'v2-new-references-open').click();
  const offered = id(page, 'v2-choices').getByRole('option');
  await expect(offered).toHaveCount(1);
  await expect(offered).toContainText('warm');
  await offered.click();
  await id(page, 'v2-create-confirm').click();
  await expect.poll(() => text(page)).toMatch(/verification def T \{ objective \{ verify warm; \} \}/);
});

test('the loop is typed with the predictions', async ({ page }) => {
  const head = `package M {\n${S}\trequirement def C {\n\t\tsubject heater : S::Heater;\n\t\t`;
  await start(page, `${head}\n\t}\n\trequirement warm : C;\n\t\n}\n`);
  const editor = id(page, 'v2-text-editor');
  const type = (keys: string) => editor.pressSequentially(keys, { delay: 20 });
  const caret = (at: number) => editor.evaluate((node: HTMLTextAreaElement, to) => { node.focus(); node.setSelectionRange(to, to); }, at);
  const take = async (label: RegExp) => {
    await expect(offered(page).filter({ hasText: label }).first()).toBeVisible();
    for (let i = 0; i < 30 && !label.test(await id(page, 'v2-completions').locator('[aria-selected="true"]').innerText()); i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
  };
  await caret(head.length);
  await type('requ');
  await take(/^require constraint/);
  // The condition is asked for at once, between the braces.
  await take(/^heater\.wattage/);
  await type(' ');
  await take(/^<=/);
  await type('2000');
  await take(/^2000 \[W\]/);
  await expect(editor).toHaveValue(/require constraint \{ heater\.wattage <= 2000 \[SI::W\] \}/);
  await caret((await editor.inputValue()).indexOf('requirement warm : C;\n\t') + 'requirement warm : C;\n\t'.length);
  await type('sati');
  await take(/^satisfy/);
  await take(/warm/);
  await take(/^S::heater|^heater/);
  await expect(editor).toHaveValue(/satisfy warm by S::heater;/);
  await page.keyboard.press('Control+s');
  await expect(page.getByText(/^0 errors/)).toBeVisible();
});
