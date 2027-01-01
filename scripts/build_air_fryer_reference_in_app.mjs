/**
 * Builds the air fryer reference project (models/air_fryer) in the unmodified app, by the app's own controls only, and
 * saves it with the app's own Save: imports the two model files, draws the chart of the control board, attaches
 * requirement S-1 to it, runs the verification matrix, makes the report, validates and generates C/H.
 *
 *   npx vite --port 3000
 *   node scripts/build_air_fryer_reference_in_app.mjs [out-folder]      # Air_Fryer_Reference.adia, results.json, pictures
 *
 * Another address of the app: APP=http://127.0.0.1:3001/
 */
import { chromium, expect } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HOME = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'models', 'air_fryer');
const OUT = resolve(process.argv[2] ?? join(tmpdir(), 'adia-air-fryer'));
mkdirSync(OUT, { recursive: true });
const FILES = ['AirFryerLibrary.sysml', 'AirFryer.sysml'];
const PROJECT = 'Air_Fryer_Reference.adia';

const browser = await chromium.launch();
const page = await (await browser.newContext({ acceptDownloads: true, viewport: { width: 1720, height: 980 } })).newPage();
page.setDefaultTimeout(12_000);
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
page.on('dialog', dialog => { void dialog.accept(); });
const results = [];
async function check(name, work) {
  let line;
  try { line = { name, result: 'PASS', note: (await work()) ?? '' }; }
  catch (error) {
    line = { name, result: 'FAIL', note: String(error.message ?? error).replace(/\u001b\[\d+m/g, '').slice(0, 900) };
    await page.screenshot({ path: join(OUT, `FAIL-${results.length}.png`) }).catch(() => {});
    for (let i = 0; i < 3; i++) await page.keyboard.press('Escape').catch(() => {});
  }
  results.push(line); console.log(`${line.result}  ${line.name}${line.note ? `  -- ${line.note.slice(0, 500)}` : ''}`);
}
const id = name => page.getByTestId(name);
const help = name => page.locator(`[data-help-feature="${name}"]:visible`);
const tab = async name => { if (!await id(`v2-tab-${name}`).isVisible()) await id('v2-model-tab').click(); await id(`v2-tab-${name}`).click(); };
const shot = name => page.screenshot({ path: join(OUT, `${name}.png`) });
const closeWelcome = async () => {
  await page.locator('#root > *').first().waitFor({ state: 'attached', timeout: 60_000 });
  for (let i = 0; i < 10; i++) { await page.waitForTimeout(500); if (await id('welcome-overlay').isVisible()) await page.keyboard.press('Escape'); else if (i > 3) break; }
};
const save = async name => { const download = page.waitForEvent('download'); await page.getByTitle(/^Save/).first().click(); await (await download).saveAs(join(OUT, name)); return JSON.parse(readFileSync(join(OUT, name), 'utf8')); };

await check('New SysML v2 project; both model files imported without an error', async () => {
  await page.goto(process.env.APP ?? 'http://127.0.0.1:3000/', { timeout: 180_000 });
  await closeWelcome();
  await id('choose-sysml-v2').click();
  await expect(id('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await tab('text');
  const start = await page.locator('.v2-text .v2-toolbar button').first().textContent();
  for (const file of FILES) {
    await id('v2-import').setInputFiles(join(HOME, file));
    await expect(id('v2-text-editor')).toHaveValue(readFileSync(join(HOME, file), 'utf8'), { timeout: 30_000 });
  }
  await page.getByRole('button', { name: start, exact: true }).click();
  await page.getByRole('button', { name: 'Remove file' }).click();
  await expect(id('v2-problems')).toContainText('0 errors', { timeout: 30_000 });
  return id('v2-problems').textContent();
});

/* ---- the chart of the control board ---- */
const chartTab = () => page.getByRole('tab', { name: /ControlBoardControl/ });
const canvas = id('statemachine-canvas');
const SPOT = { DrawerOpen: [0.18, 0.28], Ready: [0.62, 0.28], Cooking: [0.62, 0.68], Finished: [0.18, 0.68] };
const at = async name => { const box = await canvas.boundingBox(); return [box.x + box.width * SPOT[name][0], box.y + box.height * SPOT[name][1]]; };
await check('Chart of the control board: states, transitions, variables', async () => {
  await tab('diagram'); await page.getByPlaceholder('Search model').fill('ControlBoard');
  await id('v2-explorer').locator('.v2-row-name').filter({ hasText: /^ControlBoard$/ }).first().click({ button: 'right' });
  await id('v2-menu-diagram-chart').click(); await expect(canvas).toBeVisible();
  for (const [name, type, initial] of [['drawerClosed', 'bool', 'false'], ['startPressed', 'bool', 'true'], ['timeOver', 'bool', 'false'], ['heatersOn', 'bool', 'false'], ['fansOn', 'bool', 'false']]) {
    await help('app-variable-name').fill(name); await help('app-variable-new-type').selectOption(type); await help('app-variable-new-initial').fill(initial); await help('app-variable-add').click();
    await expect(page.getByTitle(name, { exact: true })).toBeVisible();
    await page.locator('select:visible').filter({ has: page.locator('option[value="input"]') }).last().selectOption(name.endsWith('On') ? 'output' : 'input');
  }
  const actions = { DrawerOpen: 'heatersOn = false; fansOn = false;', Ready: 'heatersOn = false; fansOn = false;', Cooking: 'heatersOn = true; fansOn = true;', Finished: 'heatersOn = false; fansOn = false;' };
  for (const name of Object.keys(SPOT)) {
    const [x, y] = await at(name);
    await page.mouse.dblclick(x, y); await page.waitForTimeout(400);
    await page.mouse.click(x + 30, y + 20); await expect(help('app-state-name')).toBeVisible();
    await help('app-state-name').fill(name); await help('app-state-entry').fill(actions[name]);
  }
  await shot('chart-states');
  for (const [from, to, condition] of [
    ['DrawerOpen', 'Ready', 'drawerClosed'], ['Ready', 'DrawerOpen', '!drawerClosed'], ['Ready', 'Cooking', 'drawerClosed && startPressed'],
    ['Cooking', 'DrawerOpen', '!drawerClosed'], ['Cooking', 'Finished', 'drawerClosed && timeOver'], ['Finished', 'DrawerOpen', '!drawerClosed'],
  ]) {
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const [x, y] = await at(from), [u, v] = await at(to);
    await page.mouse.click(x + 30, y + 20); await page.mouse.click(u + 30, v + 20); await page.waitForTimeout(400);
    if (!await help('app-transition-condition').count()) { await shot('chart-after-connect'); throw new Error(`transition ${from} -> ${to} is not selected after drawing`); }
    await help('app-transition-condition').fill(condition);
  }
  await page.waitForTimeout(1000); await shot('chart');
});
if (process.env.STOP === 'chart') { await browser.close(); process.exit(); }

const live = name => help('app-variable-live').nth(['drawerClosed', 'startPressed', 'timeOver', 'heatersOn', 'fansOn'].indexOf(name));
await check('Simulation of the chart: opening the drawer while it cooks switches heaters and fans off', async () => {
  await page.getByRole('button', { name: 'Start', exact: true }).first().click();
  const outputs = (heaters, fans = heaters) => expect.poll(async () => `${await live('heatersOn').inputValue()} ${await live('fansOn').inputValue()}`, { timeout: 8000 }).toBe(`${heaters} ${fans}`);
  await page.waitForTimeout(1500); await outputs(false);
  await live('drawerClosed').fill('true'); await outputs(true); await shot('chart-cooking');
  await live('drawerClosed').fill('false'); await outputs(false);
  await live('drawerClosed').fill('true'); await outputs(true);
  await live('timeOver').fill('true'); await outputs(false); await shot('chart-finished');
  await page.getByRole('button', { name: 'Reset', exact: true }).first().click(); await page.waitForTimeout(500);
  return 'drawer open: off; closed and started: on; opened: off; closed again: on; time over: off';
});
await check('Requirement S-1 attached to the chart variable heatersOn', async () => {
  await tab('matrix'); await page.getByPlaceholder('Search model').fill(''); await id('v2-matrix-attach').click();
  const choose = async (field, text) => { const box = id(`v2-wizard-${field}`); const option = box.locator('option').filter({ hasText: text }).first(); await expect(option).toBeAttached(); await box.selectOption(await option.getAttribute('value')); };
  await choose('requirement', /S-1\b/); await choose('tool', /^ADIA State Machine$/); await choose('model', /ControlBoard/); await choose('signal', /^variable heatersOn/);
  await id('v2-wizard-measure').selectOption('final'); await id('v2-wizard-stop').fill('5'); await id('v2-wizard-name').fill('DrawerInterlockTest'); await shot('attach');
  await id('v2-wizard-confirm').click();
  await expect(page.getByRole('dialog', { name: 'Attach to simulation' })).toHaveCount(0); await expect(id('v2-problems')).toContainText('0 errors');
  // The wizard writes no subject; it is typed in the text editor.
  await tab('text'); await page.getByRole('button', { name: 'AirFryer.sysml', exact: true }).first().click();
  const head = 'verification def DrawerInterlockTest {\n'; const text = await id('v2-text-editor').inputValue(); expect(text).toContain(head);
  await id('v2-text-editor').fill(text.replace(head, `${head}\t\t\tsubject fryer : Structure::AirFryer;\n`));
  await id('v2-text-apply').click();
  // The two warnings left: ADIA writes the guards of a chart as documentation, so the kernel does not see that they exclude each other.
  await expect(id('v2-problems')).toContainText('0 errors, 2 warnings', { timeout: 15_000 });
});
const open = ['F-5', 'F-7', 'S-8', 'S-9'];
const all = [1, 2, 3, 4, 5, 6, 7].map(i => `F-${i}`).concat([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(i => `S-${i}`), ['E-1', 'E-2', 'E-3']);
const matrix = async () => {
  await tab('matrix'); await id('v2-matrix-run').click();
  const wanted = Object.fromEntries(all.map(name => [name, open.includes(name) ? 'UNDETERMINED' : 'TRUE']));
  await expect.poll(async () => Object.fromEntries(await Promise.all(all.map(async name => [name, await id(`v2-verdict-${name}`).textContent()]))), { timeout: 40_000 }).toEqual(wanted);
  return `${all.length - open.length} TRUE, ${open.length} UNDETERMINED (${open.join(', ')}: a test has to tell)`;
};
await check('Verification matrix: every verdict is as calculated by hand', async () => { try { return await matrix(); } finally { await shot('matrix'); } });

const VIEWS = ['useCases', 'cookingScene', 'twoZoneCooking', 'wholeChickenCooking', 'requirementTable', 'operatingStates', 'airPath', 'wholeUnit', 'housingInside', 'heatBoxInside', 'drawerInside', 'productTree', 'build', 'buildHeatBox', 'buildHousing', 'buildDrawer', 'testUnit'];
await tab('diagram');
for (const name of VIEWS) await check(`View ${name}`, async () => {
  const label = (await id('v2-view-select').locator('option').allTextContents()).find(text => text.startsWith(`${name} `) || text === name);
  expect(label, 'in the list of views').toBeTruthy();
  await id('v2-view-select').selectOption({ label }); await page.waitForTimeout(1800); await shot(`view-${name}`);
  const found = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('.v2-canvas .react-flow__node')].map(node => ({ name: node.innerText.replace(/\s+/g, ' ').slice(0, 40), holds: node.classList.contains('parent') || /«part»/.test(node.innerText) && node.offsetHeight > 400, box: node.getBoundingClientRect() }));
    const inside = (a, b) => a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
    const out = [];
    nodes.forEach((a, i) => nodes.slice(i + 1).forEach(b => {
      const w = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left), h = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      if (w > 2 && h > 2 && !(b.holds && inside(a.box, b.box)) && !(a.holds && inside(b.box, a.box))) out.push(`${a.name} / ${b.name}`);
    }));
    return { symbols: nodes.length, out };
  });
  expect(found.out, 'symbols lying on each other').toEqual([]);
  const text = await id('v2-diagram').innerText(); expect(text.length).toBeGreaterThan(60);
  return `${label}: ${found.symbols} symbols, ${await page.locator('.v2-canvas .react-flow__edge').count()} lines`;
});

const report = page.frameLocator('iframe[title*="eport"]');
for (const scope of ['full', 'views', 'requirements']) await check(`Report, scope ${scope}`, async () => {
  try {
    await id('v2-model-tab').click(); await page.getByRole('button', { name: 'File', exact: true }).click();
    await page.locator('[data-help-feature="app-report-generate"]').first().click();
    await id(`v2-report-scope-${scope}`).check(); await id('v2-report-generate').click();
    await expect(report.locator('[data-chapter="summary"]')).toBeVisible({ timeout: 60_000 });
    expect(await report.locator('body').innerText()).not.toMatch(/undefined|\[object Object\]|NaN/); await shot(`report-${scope}`);
    return `${await report.locator('[data-view] svg').count()} figures`;
  } finally { if (await id('report-preview-close').isVisible()) await id('report-preview-close').click(); }
});
await check('Validate', async () => {
  await chartTab().click(); await help('app-validate').first().click(); await page.waitForTimeout(3000); await shot('validate');
  const alert = page.locator('[role="alertdialog"]'); expect(await alert.count() ? (await alert.first().innerText()).replace(/\s+/g, ' ') : '').toBe('');
});
await check('Generate C/H', async () => {
  await page.locator('[title="Generate C/H Embedded Code"]').first().click();
  await expect(page.getByRole('button', { name: 'production/sm_core.c' })).toBeVisible({ timeout: 60_000 });
  await shot('code'); await page.keyboard.press('Escape'); await page.mouse.click(5, 5);
});
await check('Save, reopen, save again: the same model and the same verdicts', async () => {
  await id('v2-model-tab').click(); await tab('diagram');
  await id('v2-view-select').selectOption({ label: (await id('v2-view-select').locator('option').allTextContents()).find(text => text.startsWith('wholeUnit')) });
  const saved = await save(PROJECT);
  await page.reload(); await closeWelcome();
  await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(join(OUT, PROJECT));
  await expect(id('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 }); await expect(id('v2-problems')).toContainText('0 errors', { timeout: 30_000 });
  const again = await save('again.adia');
  for (const key of ['files', 'layouts', 'stateMachines']) expect(again.sysmlV2[key]).toEqual(saved.sysmlV2[key]);
  expect(again.states).toEqual(saved.states); expect(again.transitions).toEqual(saved.transitions);
  return matrix();
});
await check('No error of the page in the browser', async () => { expect(errors).toEqual([]); });
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 1));
await browser.close();
const failed = results.filter(item => item.result === 'FAIL').length;
console.log(`${results.length - failed} passed, ${failed} failed`); process.exitCode = failed ? 1 : 0;
