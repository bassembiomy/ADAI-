// Planner-owned acceptance (docs/superpowers/plans/2026-12-30-sysmlv2-smart-values.md, A): views and viewpoints in the views list.
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 }, actionTimeout: 10_000 });
test.setTimeout(120_000);
const id = (page: Page, name: string) => page.getByTestId(name);
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }).click();
async function start(page: Page, text: string) {
  await page.goto('/');
  await closeWelcome(page);
  await id(page, 'choose-sysml-v2').click();
  await expect(id(page, 'v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await tab(page, 'Text');
  await id(page, 'v2-text-editor').fill(text);
  await page.keyboard.press('Control+s');
  await tab(page, 'Diagrams');
}
async function add(page: Page, kind: string, name: string) {
  await page.getByPlaceholder('Search model').fill('Garage');
  await id(page, 'v2-explorer').locator('.v2-row-name').filter({ hasText: /^Garage$/ }).first().click({ button: 'right' });
  await id(page, `v2-menu-create-${kind}`).click();
  await id(page, 'v2-create-name').fill(name);
  await id(page, 'v2-create-confirm').click();
  await expect(id(page, 'v2-create-confirm')).toHaveCount(0);
}
const chosen = (page: Page) => id(page, 'v2-view-select').evaluate((node: HTMLSelectElement) => node.selectedOptions[0].textContent);
const group = (page: Page, label: string) => id(page, 'v2-view-select').locator(`optgroup[label="${label}"] option`);
const OTHERS = 'Viewpoints and view definitions';
const text = async (page: Page) => { await tab(page, 'Text'); const value = await id(page, 'v2-text-editor').inputValue(); await tab(page, 'Diagrams'); return value; };

test('a new view is opened, and new viewpoints and view definitions are in the list', async ({ page }) => {
  await start(page, 'package Garage { part def Car; }');
  await expect(group(page, OTHERS)).toHaveCount(0);
  await add(page, 'view', 'Layout');
  await expect.poll(() => chosen(page)).toMatch(/^Layout : /);
  await add(page, 'viewpoint', 'Safety');
  await add(page, 'viewpointDef', 'Cost');
  await add(page, 'viewDef', 'Plan');
  await expect(group(page, OTHERS)).toHaveText(['Safety (viewpoint): make a view', 'Cost (viewpoint definition): make a view', 'Plan (view definition): make a view']);
  await expect(group(page, 'Views')).toHaveCount(1);
  for (const [name, view, body] of [['Safety', 'safetyView', /view safetyView : StandardViewDefinitions::GeneralView\s*\{\s*satisfy Safety;/], ['Cost', 'costView', /view costView : StandardViewDefinitions::GeneralView\s*\{\s*satisfy requirement : Cost;/], ['Plan', 'planView', /view planView : Plan;/]] as const) {
    await id(page, 'v2-view-select').selectOption({ label: (await group(page, OTHERS).filter({ hasText: name }).textContent())! });
    await expect.poll(() => chosen(page)).toMatch(new RegExp(`^${view} : `));
    expect(await text(page)).toMatch(body);
    await expect(group(page, OTHERS).filter({ hasText: name })).not.toContainText('make a view');
  }
  await expect(group(page, 'Views')).toHaveCount(4);
  // Chosen again it opens the view that is there; one step takes the last one back.
  await id(page, 'v2-view-select').selectOption({ label: 'Safety (viewpoint)' });
  await expect.poll(() => chosen(page)).toMatch(/^safetyView : /);
  await expect(group(page, 'Views')).toHaveCount(4);
  await page.getByRole('button', { name: /^Undo/ }).first().click();
  await expect(group(page, 'Views')).toHaveCount(3);
  await expect(page.getByText(/^0 errors/)).toBeVisible();
});
