// The toolbar switch between the SysML v1.6 and v2 interfaces: one project holds both models, and nothing is lost.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 800 } });
test.setTimeout(150_000);

const to = (page: Page, language: 'sysml-v1' | 'sysml-v2') => page.getByTestId(`switch-${language}`).click();
const v2Tree = (page: Page) => page.getByTestId('v2-explorer');

async function save(page: Page, path: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /^Save$/ }).first().click();
  await (await download).saveAs(path);
  return JSON.parse(readFileSync(path, 'utf8'));
}
async function open(page: Page, path: string, name: string) {
  await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(path);
  await expect(page.locator('input[data-help-feature="app-project-name"]')).toHaveValue(name, { timeout: 60_000 });
}
async function createV2(page: Page, kind: string, name: string) {
  await page.getByTestId(`v2-create-${kind}`).click();
  await page.getByTestId('v2-create-name').fill(name);
  await page.getByTestId('v2-create-confirm').click();
  await expect(v2Tree(page).getByText(name, { exact: true })).toBeVisible();
}
/** What the v1 interface shows and simulates. */
const v1Model = (file: any) => ({ sysml: file.sysmlRepository, places: file.sysmlCoordinates, shown: file.diagramPresentations, states: file.states, transitions: file.transitions, variables: file.variables, layers: file.layers });

test('a v1 project gets a v2 model beside it; both are saved, reopened and unchanged by switching', async ({ page }, info) => {
  await page.goto('/?projectName=adia');
  await closeWelcome(page);
  await expect(page.getByTestId('switch-sysml-v1')).toHaveAttribute('aria-pressed', 'true');
  const name = JSON.parse(readFileSync('MR_PLD_ECU.adia', 'utf8')).projectName;
  await open(page, 'MR_PLD_ECU.adia', name);
  const before = await save(page, info.outputPath('before.adia'));
  expect(before.sysmlV2).toBeUndefined();

  const switchPlace = await page.getByRole('group', { name: 'SysML interface' }).boundingBox();
  await to(page, 'sysml-v2');
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  expect(await page.getByRole('group', { name: 'SysML interface' }).boundingBox()).toEqual(switchPlace);
  await createV2(page, 'partDef', 'Pump');

  await to(page, 'sysml-v1');
  await expect(v2Tree(page)).toHaveCount(0);
  await expect(page.getByTestId('v2-model-tab')).toHaveCount(0);
  const inV1 = await save(page, info.outputPath('v1.adia'));
  expect(inV1.modelingLanguage).toBe('sysml-v1');
  expect(inV1.sysmlV2.files[0].text).toContain('part def Pump');
  expect(v1Model(inV1)).toEqual(v1Model(before));

  await page.goto('/?projectName=adia');
  await closeWelcome(page);
  await open(page, info.outputPath('v1.adia'), name);
  await expect(page.getByTestId('switch-sysml-v1')).toHaveAttribute('aria-pressed', 'true');
  await to(page, 'sysml-v2');
  await expect(v2Tree(page).getByText('Pump', { exact: true })).toBeVisible({ timeout: 60_000 });
  const inV2 = await save(page, info.outputPath('v2.adia'));
  expect(inV2.modelingLanguage).toBe('sysml-v2');
  expect(v1Model(inV2)).toEqual(v1Model(before));
});

test('the chart of a v2 state def stays in the v2 model: v1 shows its own state machine', async ({ page }, info) => {
  await page.goto('/?projectName=adia');
  await closeWelcome(page);
  await to(page, 'sysml-v2');
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await createV2(page, 'stateDef', 'Controller');
  await v2Tree(page).getByText('Controller', { exact: true }).dblclick();
  await page.getByTestId('v2-choose-diagram').getByRole('menuitem', { name: /simulation and code/i }).click();
  const canvas = page.getByTestId('statemachine-canvas');
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width * 0.3, box.y + box.height * 0.45);
  const chartOf = (file: any) => Object.values<any>(file.sysmlV2.stateMachines)[0];
  expect(chartOf(await save(page, info.outputPath('chart.adia'))).states).toHaveLength(1);

  // While that chart is simulated the interface stays.
  const run = page.locator('button[data-help-feature="app-simulation-run"]');
  await run.click();
  await to(page, 'sysml-v1');
  await expect(page.getByTestId('switch-sysml-v2')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('tab', { name: /Controller/ })).toBeVisible();
  await run.click();

  await to(page, 'sysml-v1');
  await expect(page.getByRole('tab', { name: /Controller/ })).toHaveCount(0);
  const inV1 = await save(page, info.outputPath('main.adia'));
  expect(inV1.states).toEqual([]);
  expect(chartOf(inV1).states).toHaveLength(1);

  // A chart drawn in v1 is not taken for the one of the state def.
  await expect(canvas).toBeVisible();
  for (const x of [0.25, 0.65]) await page.mouse.dblclick(box.x + box.width * x, box.y + box.height * 0.45);
  await to(page, 'sysml-v2');
  await v2Tree(page).getByText('Controller', { exact: true }).dblclick();
  await expect(page.getByRole('tab', { name: /Controller/ })).toBeVisible();
  const back = await save(page, info.outputPath('back.adia'));
  expect(chartOf(back).states).toHaveLength(1);
  expect(back.states).toHaveLength(1);
  expect(back.workspaceFiles.find((file: any) => file.id === 'default_sm').data.states).toHaveLength(2);
});

test('text not applied is still announced from v1', async ({ page }) => {
  await page.goto('/?projectName=adia');
  await closeWelcome(page);
  await to(page, 'sysml-v2');
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill('package Typed { }');
  await to(page, 'sysml-v1');
  let asked = '';
  page.once('dialog', dialog => { asked = dialog.message(); void dialog.dismiss(); });
  await page.getByRole('button', { name: /^Save$/ }).first().click();
  await expect.poll(() => asked).toMatch(/has not been applied/);
  await to(page, 'sysml-v2');
  await page.getByTestId('v2-tab-text').click();
  await expect(page.getByTestId('v2-text-editor')).toHaveValue('package Typed { }');
});
