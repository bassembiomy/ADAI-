/**
 * Planner-owned acceptance test - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-stateflow-remaining-features.md. Each new Stateflow feature in the real app:
 * edit in the panel, simulate, Generate C/H, save, reopen.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from './welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });
test.setTimeout(150_000);

/** A project whose chart has two states and one transition; the transition is selected. */
async function openChart(page: Page) {
  await page.goto('/');
  await closeWelcome(page);
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await page.getByTestId('v2-create-stateDef').click();
  await page.getByTestId('v2-create-name').fill('Controller');
  await page.getByTestId('v2-create-confirm').click();
  await page.getByTestId('v2-explorer').getByText('Controller', { exact: true }).dblclick();
  await page.getByTestId('v2-choose-diagram').getByRole('menuitem', { name: /simulation and code/i }).click();
  const canvas = page.getByTestId('statemachine-canvas');
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  const [left, right, y] = [box.x + box.width * 0.25, box.x + box.width * 0.65, box.y + box.height * 0.45];
  await page.mouse.dblclick(left, y);
  await page.mouse.dblclick(right, y);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.mouse.click(left + 30, y + 20);
  await page.mouse.click(right + 30, y + 20);
  await expect(page.getByText('Trigger Logic')).toBeVisible();
}

test('WP-1 timer operator and unit: panel, label, C code, saved and reopened', async ({ page }, info) => {
  await openChart(page);
  const logic = page.locator('[data-help-feature="app-transition-type"] >> css=select').or(page.locator('select[data-help-feature="app-transition-type"]')).first();
  await expect(page.getByLabel('Timer operator')).toHaveCount(0);
  await logic.selectOption('after');

  const operator = page.getByLabel('Timer operator');
  const unit = page.getByLabel('Timer unit');
  await expect(operator).toHaveValue('after');
  await expect(unit).toHaveValue('tick');
  await expect(operator.locator('option')).toHaveText(['After', 'Before', 'Every']);
  await expect(unit.locator('option')).toHaveText(['ticks', 'msec', 'sec']);
  const amount = page.locator('input[data-help-feature="app-transition-afterTicks"]');
  await amount.fill('1000');
  await unit.selectOption('msec');
  await operator.selectOption('every');
  await expect(page.getByTestId('statemachine-canvas').getByText('every(1000, msec)')).toBeVisible();

  await page.getByRole('button', { name: /generate c/i }).first().click();
  await expect(page.getByRole('button', { name: 'production/sm_core.c' })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath('generated.png') });
  await page.keyboard.press('Escape');
  const close = page.getByRole('button', { name: /^(close|✕)$/i }).last();
  if (await close.isVisible().catch(() => false)) await close.click();

  const path = info.outputPath('chart.adia');
  const download = page.waitForEvent('download');
  await page.getByTitle(/^Save/).first().click();
  await (await download).saveAs(path);
  const saved = readFileSync(path, 'utf8');
  expect(saved).toContain('temporalOperator');
  expect(saved).toMatch(/requiredFeatures[^\]]*temporal-operators/);

  await page.reload();
  await closeWelcome(page);
  await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(path);
  await page.getByTestId('diagram-workspace-tabs').getByText('Controller', { exact: true }).click();
  await expect(page.getByTestId('statemachine-canvas').getByText('every(1000, msec)')).toBeVisible({ timeout: 30_000 });
});

test('WP-1 a chart that does not use the feature is saved without any trace of it', async ({ page }, info) => {
  await openChart(page);
  const path = info.outputPath('plain.adia');
  const download = page.waitForEvent('download');
  await page.getByTitle(/^Save/).first().click();
  await (await download).saveAs(path);
  expect(readFileSync(path, 'utf8')).not.toMatch(/temporalOperator|temporalUnit|conditionAction|requiredFeatures/);
});

test('WP-0 a project that needs a feature this version does not know is refused with its name', async ({ page }, info) => {
  await openChart(page);
  const path = info.outputPath('newer.adia');
  const download = page.waitForEvent('download');
  await page.getByTitle(/^Save/).first().click();
  await (await download).saveAs(path);
  const project = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...project, requiredFeatures: ['quantum-states'] }));
  await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(path);
  await expect(page.getByText(/quantum-states/).first()).toBeVisible();
  await expect(page.getByTestId('statemachine-canvas')).toBeVisible();
});

test('WP-2 condition action: panel, label, C code, saved and reopened', async ({ page }, info) => {
  await openChart(page);
  const conditionAction = page.getByLabel('Condition action', { exact: true });
  await expect(conditionAction).toHaveValue('');
  // Between the condition and the transition action, each with a line that says when it runs.
  const [condition, middle, action] = await Promise.all([
    page.locator('textarea[data-help-feature="app-transition-condition"]').boundingBox(), conditionAction.boundingBox(),
    page.locator('textarea[data-help-feature="app-transition-action"]').boundingBox()]);
  expect(condition!.y).toBeLessThan(middle!.y);
  expect(middle!.y).toBeLessThan(action!.y);
  await expect(page.getByText(/runs as soon as the condition is true/i)).toBeVisible();
  await expect(page.getByText(/runs after the exit actions/i)).toBeVisible();

  await page.locator('[data-help-feature="app-variable-name"]').first().fill('c');
  await page.locator('[data-help-feature="app-variable-add"]').first().click();
  await conditionAction.fill('c = c + 1;');
  const label = page.getByTestId('statemachine-canvas').getByText('{c = c + 1;}');
  await expect(label).toBeVisible();
  await page.screenshot({ path: info.outputPath('panel.png') });

  await page.getByRole('button', { name: /generate c/i }).first().click();
  await page.getByRole('button', { name: 'production/sm_user_logic.c' }).click({ timeout: 30_000 });
  await expect(page.getByText(/data\.c = /).first()).toBeVisible();
  await page.keyboard.press('Escape');
  const close = page.getByRole('button', { name: /^(close|✕)$/i }).last();
  if (await close.isVisible().catch(() => false)) await close.click();

  const path = info.outputPath('flow.adia');
  const download = page.waitForEvent('download');
  await page.getByTitle(/^Save/).first().click();
  await (await download).saveAs(path);
  expect(readFileSync(path, 'utf8')).toMatch(/requiredFeatures[^\]]*condition-actions/);
  await page.reload();
  await closeWelcome(page);
  await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(path);
  await page.getByTestId('diagram-workspace-tabs').getByText('Controller', { exact: true }).click();
  await expect(label).toBeVisible({ timeout: 30_000 });
});

/** Saves the project, opens it again and returns the saved text. */
async function saveAndReopen(page: Page, path: string): Promise<string> {
  const download = page.waitForEvent('download');
  await page.getByTitle(/^Save/).first().click();
  await (await download).saveAs(path);
  await page.reload();
  await closeWelcome(page);
  await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(path);
  await page.getByTestId('diagram-workspace-tabs').getByText('Controller', { exact: true }).click();
  await expect(page.getByTestId('statemachine-canvas')).toBeVisible({ timeout: 30_000 });
  return readFileSync(path, 'utf8');
}
async function addVariable(page: Page, name: string) {
  await page.locator('[data-help-feature="app-variable-name"]').first().fill(name);
  await page.locator('[data-help-feature="app-variable-add"]').first().click();
  await expect(page.getByTitle(name, { exact: true })).toBeVisible();
}
async function generated(page: Page, file: string) {
  await page.getByRole('button', { name: /generate c/i }).first().click();
  await page.getByRole('button', { name: file }).click({ timeout: 30_000 });
}

test('WP-3 scope, range and an enumeration in the Variables panel', async ({ page }, info) => {
  await openChart(page);
  const variables = page.getByTestId('statemachine-variables');
  const tabs = variables.getByRole('tab');
  await expect(tabs.filter({ hasText: /^(Data|Types)$/ })).toHaveText(['Data', 'Types']);

  await tabs.filter({ hasText: 'Types' }).click();
  await variables.getByRole('button', { name: 'Add type' }).click();
  await variables.getByLabel('Type name').fill('Mode');
  await variables.getByLabel('Literal name').first().fill('Off');
  await variables.getByRole('button', { name: 'Add literal' }).click();
  await variables.getByLabel('Literal name').nth(1).fill('Heat');
  await variables.getByLabel('Literal value').nth(1).fill('5');

  await tabs.filter({ hasText: 'Data' }).click();
  await addVariable(page, 'speed');
  await addVariable(page, 'mode');
  await variables.getByLabel('Type of mode').selectOption({ label: 'Mode' });
  await expect(variables.getByLabel('Scope of speed')).toHaveValue('local');
  await variables.getByLabel('Scope of speed').selectOption('input');
  // The rest of the settings is folded so that a long list stays short.
  await expect(variables.getByLabel('Maximum')).toHaveCount(0);
  await variables.getByRole('button', { name: 'Details of speed' }).click();
  await variables.getByLabel('Minimum').fill('0');
  await variables.getByLabel('Maximum').fill('120');
  await variables.getByLabel('Unit').fill('km/h');
  await variables.getByLabel('Description').fill('Vehicle speed');
  await page.screenshot({ path: info.outputPath('variables.png') });

  const saved = await saveAndReopen(page, info.outputPath('data.adia'));
  expect(saved).toMatch(/requiredFeatures[^\]]*data-scope[^\]]*enumerations/);
  await expect(page.getByLabel('Scope of speed')).toHaveValue('input');
  await page.getByRole('button', { name: 'Details of speed' }).click();
  await expect(page.getByLabel('Maximum')).toHaveValue('120');
  await generated(page, 'production/sm_config.h');
  await expect(page.getByText(/Heat = 5/).first()).toBeVisible();
});

test('WP-4 a graphical function and a truth table: create, edit, call, generate, reopen', async ({ page }, info) => {
  await openChart(page);
  await addVariable(page, 'x');
  const variables = page.getByTestId('statemachine-variables');
  await expect(variables.getByRole('tab')).toHaveText(['Data', 'Types', 'Functions']);
  await variables.getByRole('tab', { name: 'Functions' }).click();

  await variables.getByRole('button', { name: 'New truth table' }).click();
  await variables.getByLabel('Function name').last().fill('pick');
  await variables.getByRole('button', { name: 'Open pick' }).click();
  // The editor is a workspace tab of its own; the chart stays open in its tab.
  await expect(page.getByTestId('diagram-workspace-tabs').getByText('pick', { exact: true })).toBeVisible();
  const editor = page.getByTestId('truth-table-editor');
  await editor.getByLabel('Condition 1', { exact: true }).fill('u > 10');
  while (await editor.getByLabel(/^Decision \d+ of condition 1$/).count() < 2) await editor.getByRole('button', { name: 'Add decision' }).click();
  // Keyboard: T, F and - set the focused cell.
  await editor.getByLabel('Decision 1 of condition 1').focus();
  await page.keyboard.press('t');
  await editor.getByLabel('Action of decision 1').fill('r = 1;');
  await expect(editor.getByRole('status')).toContainText(/missing/i);
  await editor.getByLabel('Decision 2 of condition 1').focus();
  await page.keyboard.press('f');
  await editor.getByLabel('Action of decision 2').fill('r = 2;');
  await expect(editor.getByRole('status')).toContainText(/complete/i);
  await page.screenshot({ path: info.outputPath('truth-table.png') });

  await page.getByTestId('diagram-workspace-tabs').getByText('Controller', { exact: true }).click();
  await variables.getByRole('tab', { name: 'Functions' }).click();
  await variables.getByRole('button', { name: 'New graphical function' }).click();
  await variables.getByLabel('Function name').last().fill('twice');
  await variables.getByRole('button', { name: 'Open twice' }).click();
  await expect(page.getByTestId('function-canvas')).toBeVisible();
  await page.screenshot({ path: info.outputPath('function.png') });
  await page.getByTestId('diagram-workspace-tabs').getByText('Controller', { exact: true }).click();

  const saved = await saveAndReopen(page, info.outputPath('functions.adia'));
  expect(saved).toMatch(/requiredFeatures[^\]]*graphical-functions[^\]]*truth-tables/);
  const project = page.getByTestId('statemachine-variables');
  await project.getByRole('tab', { name: 'Functions' }).click();
  await project.getByRole('button', { name: 'Open pick' }).click();
  await expect(page.getByTestId('truth-table-editor').getByLabel('Action of decision 2')).toHaveValue('r = 2;');
});

test('WP-5 an array: size, initial value grid, generated declaration', async ({ page }, info) => {
  await openChart(page);
  await addVariable(page, 'table');
  const variables = page.getByTestId('statemachine-variables');
  await variables.getByRole('button', { name: 'Details of table' }).click();
  await variables.getByLabel('Size').fill('2, 3');
  await expect(variables.getByLabel(/^Initial value of table\[/)).toHaveCount(6);
  await variables.getByLabel('Initial value of table[1][2]').fill('7');
  await page.screenshot({ path: info.outputPath('array.png') });
  const saved = await saveAndReopen(page, info.outputPath('array.adia'));
  expect(saved).toMatch(/requiredFeatures[^\]]*arrays/);
  await generated(page, 'production/sm_config.h');
  await expect(page.getByText(/int32_t table\[2U?\]\[3U?\];/).first()).toBeVisible();
});

test('WP-6 an event action of a state', async ({ page }, info) => {
  await openChart(page);
  await addVariable(page, 'n');
  const canvas = page.getByTestId('statemachine-canvas');
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.45);
  await page.getByRole('button', { name: 'Add event action' }).click();
  await page.getByLabel('Event of event action 1').fill('Coin');
  await page.getByLabel('Action on event 1').fill('n = n + 1;');
  await expect(canvas.getByText(/on Coin/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('event-action.png') });
  const saved = await saveAndReopen(page, info.outputPath('events.adia'));
  expect(saved).toMatch(/requiredFeatures[^\]]*state-event-actions/);
  await expect(canvas.getByText(/on Coin/)).toBeVisible();
  await generated(page, 'production/sm_config.h');
  await expect(page.getByText(/SM_EVT_SIG_COIN/).first()).toBeVisible();
});

test('WP-7 a fixed-point variable', async ({ page }, info) => {
  await openChart(page);
  await addVariable(page, 'q');
  const variables = page.getByTestId('statemachine-variables');
  await variables.getByLabel('Type of q').selectOption('int16');
  await variables.getByRole('button', { name: 'Details of q' }).click();
  await variables.getByLabel('Fraction length').fill('8');
  await expect(variables.getByText('fixdt(1,16,8)')).toBeVisible();
  // Resolution and range, so that the user need not calculate them.
  await expect(variables.getByText(/0\.00390625/)).toBeVisible();
  await expect(variables.getByText(/127\.99609375/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('fixed-point.png') });
  const saved = await saveAndReopen(page, info.outputPath('fixed.adia'));
  expect(saved).toMatch(/requiredFeatures[^\]]*fixed-point/);
  await variables.getByRole('button', { name: 'Details of q' }).click();
  await expect(variables.getByLabel('Fraction length')).toHaveValue('8');
  // No fraction for a type that cannot have one.
  await variables.getByLabel('Type of q').selectOption('double');
  await expect(variables.getByLabel('Fraction length')).toBeDisabled();
});

for (const name of ['temporal', 'condition-actions', 'data-and-enumerations', 'functions', 'arrays', 'events-and-send', 'fixed-point']) {
  test(`WP-8 sample ${name}: opens, generates code, saves the same chart`, async ({ page }, info) => {
    const file = `samples/stateflow/${name}.adia`;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.goto('/');
    await closeWelcome(page);
    await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(file);
    // A SysML v2 project opens on its model; the chart is the last tab.
    await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
    await page.getByTestId('diagram-workspace-tabs').getByText(/^[A-Z][A-Za-z]+$/).last().click();
    const canvas = page.getByTestId('statemachine-canvas');
    await expect(canvas.getByText(JSON.parse(readFileSync(file, 'utf8')).states[0].name, { exact: true }).first()).toBeVisible({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Validate', exact: true }).click();
    // An error opens a dialog; there is none.
    await page.waitForTimeout(1500);
    await expect(page.getByText(/Syntax error|Unknown identifier|How to fix/)).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
    const download = page.waitForEvent('download');
    await page.getByTitle(/^Save/).first().click();
    const path = info.outputPath(`${name}.adia`);
    await (await download).saveAs(path);
    const charts = (text: string) => JSON.parse(text).sysmlV2.stateMachines;
    expect(charts(readFileSync(path, 'utf8'))).toEqual(charts(readFileSync(file, 'utf8')));
    await generated(page, 'production/sm_core.c');
    await expect(page.getByText('SM_Step').first()).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test('X-Bridges state: block states on entry are Reset or Held, saved and reopened', async ({ page }, info) => {
  await openChart(page);
  const canvas = page.getByTestId('statemachine-canvas');
  const box = (await canvas.boundingBox())!;
  const select = async () => page.mouse.click(box.x + box.width * 0.25 + 30, box.y + box.height * 0.45 + 20);
  await page.keyboard.press('Escape');
  await select();
  const policy = page.getByLabel('Block states on entry');
  await expect(policy).toHaveCount(0);
  await page.locator('#isXBridges').click();
  await expect(policy).toHaveValue('reset');
  await expect(policy.locator('option')).toHaveText([/^Reset/, /^Held.*Stateflow/]);
  await policy.selectOption('retain');
  await expect(policy).toHaveValue('retain');

  const path = info.outputPath('held.adia');
  const download = page.waitForEvent('download');
  await page.getByTitle(/^Save/).first().click();
  await (await download).saveAs(path);
  expect(readFileSync(path, 'utf8')).toMatch(/"memory":\s*"retain"/);

  await page.reload();
  await closeWelcome(page);
  await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(path);
  await page.getByTestId('diagram-workspace-tabs').getByText('Controller', { exact: true }).click();
  await expect(canvas).toBeVisible();
  await canvas.getByText(/State/).first().click();
  await expect(policy).toHaveValue('retain');
  await policy.selectOption('reset');
  await expect(policy).toHaveValue('reset');
});
