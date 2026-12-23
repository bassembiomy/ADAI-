// Planner-owned acceptance: finding and adding elements as in Cameo (Create Element with a search box, a palette
// column with categories) and as in ADIA's v1.6 tree menu.
import { expect, test, type Page } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 } });

const MODEL = 'package M {\n\tpart def Car;\n\trequirement <\'R-1\'> light;\n\tstate def Modes;\n}\n';
async function start(page: Page, text = MODEL) {
  await page.goto('/');
  if (await page.getByTestId('welcome-overlay').isVisible().catch(() => false)) await page.keyboard.press('Escape');
  await expect(page.getByTestId('modeling-language-dialog')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(text);
  await page.getByTestId('v2-text-apply').click();
  await expect(page.getByTestId('v2-explorer').getByText('Car', { exact: true })).toBeVisible();
  await page.getByTestId('v2-tab-diagram').click();
}
const row = (page: Page, name: string) => page.getByTestId('v2-explorer').getByText(name, { exact: true });
const textOf = async (page: Page) => { await page.getByTestId('v2-tab-text').click(); return page.getByTestId('v2-text-editor').inputValue(); };

test('double-click on the empty canvas searches an element by name and puts it where it was asked', async ({ page }) => {
  await start(page);
  const pane = page.locator('.v2-canvas .react-flow__pane');
  const box = (await pane.boundingBox())!;
  const at = { x: Math.round(box.width - 260), y: Math.round(box.height - 160) };
  const zoom = await page.locator('.react-flow__viewport').getAttribute('style');
  await pane.dblclick({ position: at });
  const popup = page.getByTestId('v2-quick-create');
  await expect(popup).toBeVisible();
  await expect(page.getByTestId('v2-quick-search')).toBeFocused();
  expect(await page.locator('.react-flow__viewport').getAttribute('style')).toBe(zoom); // it must not zoom as well
  await page.keyboard.type('part def');
  await expect(popup.getByRole('option').first()).toContainText('Part Definition');
  await page.keyboard.press('Enter');
  await page.getByTestId('v2-create-name').fill('Wheel');
  await page.getByTestId('v2-create-confirm').click();
  const node = page.getByTestId('v2-diagram').locator('.react-flow__node').filter({ hasText: 'Wheel' });
  await expect(node).toBeVisible();
  await expect.poll(async () => {
    const now = (await node.boundingBox())!;
    return Math.hypot(now.x - (box.x + at.x), now.y - (box.y + at.y));
  }).toBeLessThan(40);
  expect(await textOf(page)).toMatch(/package M \{[\s\S]*part def Wheel/);
});

test('the search is closed by Escape or a click elsewhere, and a double-click on an element does not open it', async ({ page }) => {
  await start(page);
  const pane = page.locator('.v2-canvas .react-flow__pane');
  await pane.dblclick({ position: { x: 20, y: 20 } });
  await page.getByTestId('v2-quick-search').fill('zzzz');
  await expect(page.getByTestId('v2-quick-create').getByRole('option')).toHaveCount(0);
  await expect(page.getByTestId('v2-quick-create')).toContainText(/no element/i);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('v2-quick-create')).toHaveCount(0);
  await pane.dblclick({ position: { x: 20, y: 20 } });
  await page.getByTestId('v2-explorer').getByLabel('Search model').click();
  await expect(page.getByTestId('v2-quick-create')).toHaveCount(0);
  await page.locator('.react-flow__node').filter({ hasText: 'Car' }).dblclick();
  await expect(page.getByTestId('v2-quick-create')).toHaveCount(0);
});

test('an element added on a view is shown on that view, also when the view was empty', async ({ page }) => {
  await start(page);
  await page.getByTestId('v2-new-view').selectOption('GeneralView');
  await expect(page.getByTestId('v2-view-frame')).toBeVisible();
  await page.locator('.v2-canvas').dblclick({ position: { x: 300, y: 200 } });
  await page.getByTestId('v2-quick-search').fill('part definition');
  await page.keyboard.press('Enter');
  await page.getByTestId('v2-create-name').fill('Seat');
  await page.getByTestId('v2-create-confirm').click();
  await expect(page.getByTestId('v2-diagram').locator('.react-flow__node').filter({ hasText: 'Seat' })).toBeVisible();
  expect(await textOf(page)).toMatch(/expose [\w:]*Seat/);
});

test('right-click in the tree lists at once what the element can own, with a search', async ({ page }) => {
  await start(page);
  await row(page, 'Car').click({ button: 'right' });
  const menu = page.getByTestId('v2-tree-menu');
  await expect(menu).toBeVisible();
  await expect(page.getByTestId('v2-menu-search')).toBeFocused();
  // No further click: the elements that fit a part definition come first.
  for (const kind of ['attribute', 'part', 'port']) await expect(page.getByTestId(`v2-menu-create-${kind}`)).toBeInViewport();
  await expect(page.getByTestId('v2-menu-create-entryAction')).toHaveCount(0); // only a state owns it
  await expect(page.getByTestId('v2-menu-create-kermlClass')).toHaveCount(0); // only in .kerml files
  for (const name of ['Rename', 'Delete', 'Go to text', 'Impact']) await expect(menu.getByRole('menuitem', { name, exact: true })).toBeInViewport();
  const area = (await menu.boundingBox())!;
  expect(area.y + area.height).toBeLessThanOrEqual(900);
  await page.keyboard.type('port us');
  await page.keyboard.press('Enter');
  await page.getByTestId('v2-create-name').fill('fuel');
  await page.getByTestId('v2-create-confirm').click();
  await expect(page.getByTestId('v2-create-name')).toHaveCount(0);
  expect(await textOf(page)).toMatch(/part def Car \{\s*port fuel;\s*\}/);
});

test('what the menu offers follows the element', async ({ page }) => {
  await start(page);
  await row(page, 'light').click({ button: 'right' });
  for (const kind of ['subject', 'requireConstraint', 'assumeConstraint']) await expect(page.getByTestId(`v2-menu-create-${kind}`)).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('v2-tree-menu')).toHaveCount(0);
  await row(page, 'Modes').click({ button: 'right' });
  for (const kind of ['state', 'transition', 'entryAction']) await expect(page.getByTestId(`v2-menu-create-${kind}`)).toBeInViewport();
});

test('the palette is a column beside the canvas with categories, a search and a way to fold it away', async ({ page }) => {
  await start(page);
  const palette = page.getByRole('navigation', { name: 'Palette' });
  const canvas = page.locator('.v2-canvas');
  const p = (await palette.boundingBox())!;
  const c = (await canvas.boundingBox())!;
  expect(p.x + p.width).toBeLessThanOrEqual(c.x + 1);
  expect(p.height).toBeGreaterThan(c.height * 0.8);
  expect(p.width).toBeLessThanOrEqual(220);
  // One element per line, all starting at the same edge.
  const a = (await page.getByTestId('v2-create-partDef').boundingBox())!;
  const b = (await page.getByTestId('v2-create-part').boundingBox())!;
  expect(Math.abs(a.x - b.x)).toBeLessThan(1);
  expect(b.y).toBeGreaterThan(a.y);
  await expect(palette.getByText('KerML', { exact: true })).toBeAttached();
  await page.getByTestId('v2-palette-search').fill('requirement def');
  await expect(page.getByTestId('v2-create-requirementDef')).toBeVisible();
  await expect(page.getByTestId('v2-create-partDef')).toHaveCount(0);
  await page.getByTestId('v2-palette-search').fill('');
  await page.getByTestId('v2-palette-toggle').click();
  await expect(page.getByTestId('v2-create-partDef')).toHaveCount(0);
  expect((await canvas.boundingBox())!.width).toBeGreaterThan(c.width + 100);
  await page.getByTestId('v2-palette-toggle').click();
  await expect(page.getByTestId('v2-create-partDef')).toBeVisible();
});

test('the impact of an element that is gone is no error', async ({ page }) => {
  await start(page);
  await row(page, 'Car').click({ button: 'right' });
  await page.getByTestId('v2-tree-menu').getByRole('menuitem', { name: 'Impact', exact: true }).click();
  await expect(page.getByTestId('v2-tab-thread')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill('package M {\n\tpart def Truck;\n}\n');
  await page.getByTestId('v2-text-apply').click();
  await expect(row(page, 'Truck')).toBeVisible();
  await page.getByTestId('v2-tab-thread').click();
  await page.waitForTimeout(1500);
  await expect(page.getByText('No thread node with that id')).toHaveCount(0);
});
