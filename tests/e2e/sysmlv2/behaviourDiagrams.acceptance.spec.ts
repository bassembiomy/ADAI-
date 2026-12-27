// Acceptance for a user request: behaviours and their diagrams are added to an element from the tree or the diagram and
// opened by a double-click (docs/sysmlv2/BEHAVIOR-DIAGRAMS.md). Planner-owned.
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
  await expect(row(page, 'Vehicle')).toBeVisible();
  await page.getByTestId('v2-tab-diagram').click();
}
const row = (page: Page, name: string) => page.getByTestId('v2-explorer').getByText(name, { exact: true }).first();
const node = (page: Page, title: string) => page.getByTestId('v2-diagram').locator('.react-flow__node').filter({ has: page.locator('.v2-node-title', { hasText: new RegExp(`^${title}`) }) });
const viewType = (page: Page) => page.getByTestId('v2-view-type');
const textOf = async (page: Page) => { await page.getByTestId('v2-tab-text').click(); const text = await page.getByTestId('v2-text-editor').inputValue(); await page.getByTestId('v2-tab-diagram').click(); return text; };
const canvasCreate = async (page: Page, kind: string, name: string, x: number, y: number) => {
  const box = (await page.locator('.v2-canvas').boundingBox())!;
  await page.mouse.dblclick(box.x + x, box.y + y);
  await page.getByTestId(`v2-quick-item-${kind}`).first().click();
  await page.getByTestId('v2-create-name').fill(name);
  await page.getByTestId('v2-create-confirm').click();
  await expect(page.getByTestId('v2-create-confirm')).toHaveCount(0);
};
const drag = async (page: Page, from: string, to: string) => {
  await page.waitForTimeout(700); // the layout answers a moment after the model
  const handle = node(page, from).locator('.react-flow__handle').last();
  await handle.dragTo(node(page, to).locator('.react-flow__handle').first(), { force: true });
};
const MODEL = 'package M {\n\tpart def Vehicle;\n\tpart car : Vehicle;\n\tuse case def Travel { actor driver; }\n}\n';

test('a systems engineer draws the state machine of a part', async ({ page }) => {
  await start(page, MODEL);
  await row(page, 'Vehicle').click({ button: 'right' });
  await page.getByTestId('v2-menu-diagram-stateMachine').click();
  await expect(viewType(page)).toContainText('State Transition View');
  await canvasCreate(page, 'state', 'off', 300, 300);
  await expect(node(page, 'off')).toBeVisible();
  await canvasCreate(page, 'state', 'on', 60, 500);
  await expect(node(page, 'on')).toBeVisible();
  await node(page, 'off').click({ button: 'right' });
  await page.getByTestId('v2-menu-initial').click();
  await drag(page, 'off', 'on');
  await expect(page.locator('.react-flow__edge.v2-edge-transition')).toHaveCount(1);
  await page.locator('.react-flow__edge.v2-edge-transition').first().dispatchEvent('click');
  await page.getByTestId('v2-field-guard').fill('true');
  await page.getByTestId('v2-field-guard').press('Tab');
  await expect(page.getByTestId('v2-diagram')).toContainText('[true]');
  const text = await textOf(page);
  expect(text).toMatch(/entry;\s*then off;/);
  expect(text).toMatch(/first off\s+if true\s+then on;/);
  expect(text).not.toContain('NativeStateMachine');
  // Back to the overview; a double-click on the part opens its diagram again, from the symbol and from the tree.
  await page.getByTestId('v2-view-select').selectOption('');
  await node(page, 'Vehicle').dblclick();
  await expect(viewType(page)).toContainText('State Transition View');
  await page.getByTestId('v2-view-select').selectOption('');
  await row(page, 'Vehicle').dblclick();
  await expect(node(page, 'off')).toBeVisible();
});

test('a control designer adds a chart to the same part and works in the state machine module', async ({ page }) => {
  await start(page, MODEL);
  for (const id of ['stateMachine', 'chart']) {
    await row(page, 'Vehicle').click({ button: 'right' });
    await page.getByTestId(`v2-menu-diagram-${id}`).click();
    if (id === 'stateMachine') await expect(viewType(page)).toContainText('State Transition View');
  }
  await expect(page.getByTestId('statemachine-canvas')).toBeVisible();
  await expect(page.getByRole('button', { name: /generate c/i }).first()).toBeVisible();
  await page.getByTestId('v2-model-tab').click();
  // Two state machines: the user chooses.
  await row(page, 'Vehicle').dblclick();
  const choose = page.getByTestId('v2-choose-diagram');
  await expect(choose.getByRole('menuitem')).toHaveCount(2);
  await choose.getByRole('menuitem', { name: /simulation and code/i }).click();
  await expect(page.getByTestId('statemachine-canvas')).toBeVisible();
});

test('a state def without a diagram asks which one; nothing is linked by opening it', async ({ page }) => {
  await start(page, 'package M {\n\tpart def Vehicle;\n\tstate def Modes;\n}\n');
  await row(page, 'Modes').dblclick();
  await expect(page.getByTestId('v2-choose-diagram')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await textOf(page)).not.toContain('NativeStateMachine');
});

test('activity from the workspace', async ({ page }) => {
  await start(page, MODEL);
  await node(page, 'Vehicle').click();
  await page.getByTestId('v2-new-diagram').click();
  await page.getByTestId('v2-new-diagram-activity').click();
  await expect(viewType(page)).toContainText('Action Flow View');
  await canvasCreate(page, 'action', 'accelerate', 300, 300);
  await node(page, 'accelerate').click({ button: 'right' });
  await page.getByTestId('v2-menu-start').click();
  await node(page, 'accelerate').click({ button: 'right' });
  await page.getByTestId('v2-menu-end').click();
  await expect(page.locator('.react-flow__edge.v2-edge-succession')).toHaveCount(2);
  expect(await textOf(page)).toMatch(/perform action activity \{[\s\S]*action accelerate;/);
});

test('sequence of a use case with lifelines from the tree and a drawn message', async ({ page }) => {
  await start(page, MODEL);
  await row(page, 'Travel').click({ button: 'right' });
  await page.getByTestId('v2-menu-diagram-sequence').click();
  await expect(viewType(page)).toContainText('Sequence View');
  const canvas = page.locator('.v2-canvas');
  await row(page, 'car').dragTo(canvas);
  await expect(page.locator('.v2-lifeline')).toHaveCount(1);
  await row(page, 'Vehicle').dragTo(canvas);
  await expect(page.locator('.v2-lifeline')).toHaveCount(2);
  const [a, b] = await Promise.all([0, 1].map(i => page.locator('.v2-lifeline line').nth(i).boundingBox()));
  await page.mouse.move(a!.x + a!.width / 2, a!.y + 20);
  await page.mouse.down();
  await page.mouse.move(b!.x + b!.width / 2, b!.y + 20, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.v2-message-line')).toHaveCount(1);
  expect(await textOf(page)).toMatch(/message \w+ from car to vehicle;/);
});

test('use case diagram of a package takes new use cases into that package', async ({ page }) => {
  await start(page, 'package M {\n\tpart def Vehicle;\n\tpackage Ops;\n}\n');
  await row(page, 'Ops').click({ button: 'right' });
  await page.getByTestId('v2-menu-diagram-useCase').click();
  await expect(viewType(page)).toContainText('General View');
  await canvasCreate(page, 'useCaseDef', 'Travel', 300, 300);
  await expect(node(page, 'Travel')).toBeVisible();
  expect(await textOf(page)).toMatch(/package Ops \{[\s\S]*use case def Travel/);
});
