// Acceptance for a user request: a full general view (parts, ref parts, items, their definitions and the lines
// between them) is made from the tree and from a selected symbol, without writing text.
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 }, actionTimeout: 10_000 });

async function start(page: Page, text: string) {
  await page.goto('/');
  await closeWelcome(page);
  await expect(page.getByTestId('modeling-language-dialog')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(text);
  await page.getByTestId('v2-text-apply').click();
  await expect(page.getByTestId('v2-explorer').getByText('Drone', { exact: true })).toBeVisible();
  await page.getByTestId('v2-tab-diagram').click();
}
const row = (page: Page, name: string) => page.getByTestId('v2-explorer').getByText(name, { exact: true }).first();
const node = (page: Page, title: string) => page.getByTestId('v2-diagram').locator('.react-flow__node').filter({ has: page.locator('.v2-node-title', { hasText: new RegExp(`^${title}`) }) });
const edges = (page: Page, kind: string) => page.locator(`.react-flow__edge.v2-edge-${kind}`);
const textOf = async (page: Page) => { await page.getByTestId('v2-tab-text').click(); const text = await page.getByTestId('v2-text-editor').inputValue(); await page.getByTestId('v2-tab-diagram').click(); return text; };
const fill = async (page: Page, name: string, type?: string, multiplicity?: string) => {
  await page.getByTestId('v2-create-name').fill(name);
  if (type) await page.getByTestId('v2-create-type').fill(type);
  if (multiplicity) await page.getByTestId('v2-create-multiplicity').fill(multiplicity);
  await page.getByTestId('v2-create-confirm').click();
  await expect(page.getByTestId('v2-create-confirm')).toHaveCount(0);
};
/** A right-click in the middle of the line of the selected usage. */
const lineMenu = async (page: Page, kind: string) => {
  await page.waitForTimeout(700); // the layout answers a moment after the model
  const at = await page.locator(`.react-flow__edge.v2-edge-${kind}.v2-edge-selected path.react-flow__edge-path`).evaluate((path: SVGPathElement) => {
    const middle = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!);
    return { x: middle.x, y: middle.y };
  });
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await expect(page.getByTestId('v2-edge-menu')).toBeVisible();
};
const drawn = async (page: Page) => {
  for (const title of ['Drone', 'propeller : Propeller \\[4\\]', 'parachute : Parachute \\[0..1\\]', 'operator : Person', 'Propeller', 'Parachute', 'Person', 'Package']) await expect(node(page, `${title}$`)).toHaveCount(1);
  await expect(node(page, 'operator')).toContainText('«ref part»');
  await expect(edges(page, 'composite')).toHaveCount(2);
  await expect(edges(page, 'noncomposite')).toHaveCount(1);
  await expect(edges(page, 'typing')).toHaveCount(3);
  await expect(edges(page, 'noncomposite').locator('path.react-flow__edge-path')).toHaveAttribute('marker-start', /hollow-diamond/);
  await expect(edges(page, 'composite').first().locator('path.react-flow__edge-path')).toHaveAttribute('marker-start', /filled-diamond/);
  await expect(edges(page, 'typing').first().locator('path.react-flow__edge-path')).toHaveAttribute('marker-end', /typing-triangle/);
};

for (const place of ['overview', 'saved view'] as const) {
  test(`the drone is modelled from the tree and the diagram on the ${place}`, async ({ page }, info) => {
    await start(page, 'package M {\n\tpart def Drone;\n}\n');
    if (place === 'saved view') {
      await page.getByTestId('v2-new-view').selectOption('GeneralView');
      await expect(page.getByTestId('v2-view-frame')).toBeVisible();
    }
    // From the tree: a part whose definition does not exist yet.
    await row(page, 'Drone').click({ button: 'right' });
    await page.getByTestId('v2-menu-create-part').click();
    await fill(page, 'propeller', 'Propeller', '4');
    await expect(node(page, 'propeller')).toBeVisible();
    // From the symbol: right-click on the diagram.
    await node(page, 'Drone$').click({ button: 'right' });
    await expect(page.getByTestId('v2-node-menu')).toBeVisible();
    await page.getByTestId('v2-menu-create-refPart').click();
    await fill(page, 'operator', 'Person');
    // From the palette with the symbol selected.
    await node(page, 'Drone$').click();
    await page.getByTestId('v2-create-part').click();
    await fill(page, 'parachute', 'Parachute', '0..1');
    await page.getByTestId('v2-palette-search').fill('item def');
    await page.getByTestId('v2-create-itemDef').click();
    await fill(page, 'Package');
    await drawn(page);
    await expect(page.getByTestId('v2-problems')).toHaveText(/^0 errors/);
    await page.waitForTimeout(500);
    await page.screenshot({ path: info.outputPath(`drone-${place.replace(' ', '-')}.png`) });
    const text = await textOf(page);
    expect(text).toMatch(/part def Drone \{\s*part propeller\s?\[4\] : Propeller;\s*ref part operator : Person;\s*part parachute\s?\[0\.\.1\] : Parachute;\s*\}/);
    for (const name of ['Propeller', 'Person', 'Parachute']) expect(text).toContain(`part def ${name};`);
    expect(text).toMatch(/item def 'Package';|item def Package;/);
  });
}

test('the relationship dialog joins the selected element to any element it may reach', async ({ page }) => {
  await start(page, 'package M {\n\tpart def Drone;\n\tpart def Person;\n\tpart def Robot;\n\titem def Parcel;\n\tpart car : Drone;\n\trequirement <\'R-1\'> light;\n}\n');
  await expect(page.getByTestId('v2-relate')).toBeDisabled();
  await node(page, 'Drone$').click();
  await page.getByTestId('v2-relate').click();
  await page.getByTestId('v2-relate-kind').selectOption('own-ref-part');
  await page.getByRole('option', { name: /^Person/ }).click();
  await page.getByTestId('v2-relate-confirm').click();
  await expect(page.getByTestId('v2-create-name')).toHaveValue('person');
  await page.getByTestId('v2-create-name').fill('operator');
  await page.getByTestId('v2-create-confirm').click();
  await expect(edges(page, 'noncomposite')).toHaveCount(1);
  // From the tree, without a further question.
  await row(page, 'Robot').click({ button: 'right' });
  await page.getByTestId('v2-menu-relate').click();
  await page.getByTestId('v2-relate-kind').selectOption('subclassification');
  await page.getByTestId('v2-relate-search').fill('drone');
  await page.getByRole('option', { name: /^Drone/ }).click();
  await page.getByTestId('v2-relate-confirm').click();
  await expect(page.getByTestId('v2-relate-dialog')).toHaveCount(0);
  await expect(edges(page, 'subclassification')).toHaveCount(1);
  await node(page, 'car').click({ button: 'right' });
  await page.getByTestId('v2-menu-relate').click();
  await page.getByTestId('v2-relate-kind').selectOption('satisfy');
  await page.getByRole('option', { name: /^light/ }).click();
  await page.getByTestId('v2-relate-confirm').click();
  await expect(edges(page, 'satisfy')).toHaveCount(1);
  const text = await textOf(page);
  expect(text).toMatch(/ref part operator : (M::)?Person;/);
  expect(text).toMatch(/part def Robot :> (M::)?Drone;/);
});

test('drag between symbols, drop from the tree, and the menu of a line', async ({ page }) => {
  await start(page, 'package M {\n\tpart def Drone;\n\tpart def Person;\n\titem def Parcel;\n}\n');
  // An element of the tree dropped on a symbol.
  await row(page, 'Parcel').dragTo(node(page, 'Drone$'));
  const choose = page.getByRole('dialog', { name: 'Choose relationship' });
  await choose.getByRole('button', { name: 'Own «item» : Parcel' }).click();
  await page.getByTestId('v2-create-confirm').click();
  await expect(edges(page, 'composite')).toHaveCount(1);
  // A line drawn from symbol to symbol.
  await page.waitForTimeout(500);
  await node(page, 'Drone$').locator('.react-flow__handle.source').hover({ force: true });
  await page.mouse.down();
  await node(page, 'Person$').locator('.react-flow__handle.target').hover({ force: true });
  await page.mouse.up();
  await choose.getByRole('button', { name: 'Own «part» : Person' }).click();
  await page.getByTestId('v2-create-confirm').click();
  await expect(edges(page, 'composite')).toHaveCount(2);
  // The line knows its usage: composite becomes ref, and "defined by" can be taken away.
  await node(page, 'person').click();
  await page.getByRole('button', { name: 'Characteristics' }).click();
  await expect(page.getByTestId('v2-field-ref')).not.toBeChecked();
  await lineMenu(page, 'composite');
  await page.getByTestId('v2-edge-ref').click();
  await expect(edges(page, 'noncomposite')).toHaveCount(1);
  await expect(page.getByTestId('v2-field-ref')).toBeChecked();
  await lineMenu(page, 'typing');
  await page.getByTestId('v2-edge-delete').click();
  await expect(edges(page, 'typing')).toHaveCount(1);
  const text = await textOf(page);
  expect(text).toMatch(/item parcel : (M::)?Parcel;/);
  expect(text).toMatch(/ref part person;/);
});

test('parts can be listed inside their owner instead, and a view shows an element with what belongs to it', async ({ page }) => {
  await start(page, 'package M {\n\tpart def Drone { part propeller[4] : Propeller; }\n\tpart def Propeller;\n}\n');
  await expect(node(page, 'propeller')).toHaveCount(1);
  await page.getByTestId('v2-overview-parts').click();
  await expect(node(page, 'propeller')).toHaveCount(0);
  await expect(node(page, 'Drone$')).toContainText('propeller : Propeller [4]');
  await expect(edges(page, 'composite')).toHaveCount(1);
  await page.getByTestId('v2-new-view').selectOption('GeneralView');
  await expect(page.getByTestId('v2-view-frame')).toBeVisible();
  await row(page, 'Drone').click({ button: 'right' });
  await page.getByTestId('v2-menu-related').click();
  await expect(node(page, 'propeller')).toHaveCount(1);
  await expect(edges(page, 'typing')).toHaveCount(1);
  await expect(edges(page, 'composite')).toHaveCount(1);
});
