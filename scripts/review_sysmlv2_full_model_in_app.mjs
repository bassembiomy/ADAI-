/**
 * Takes the full SysML v2 test model through every screen of the unmodified app, by the app's own controls only,
 * and saves the project with the app's own Save.
 *
 *   npx vite --port 3000                                            # the app
 *   node scripts/review_sysmlv2_full_model_in_app.mjs [out-folder]  # writes FullTest.adia, results.json, pictures
 *
 * ONLY=Matrix,Tools runs only these areas; SHARD=0/2 and 1/2 split the area Creation, so that runs can go side by side.
 */
import { chromium, expect } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HOME = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'models', 'sysmlv2_full_test');
const OUT = resolve(process.argv[2] ?? join(tmpdir(), 'adia-full-test-review'));
const only = process.env.ONLY?.split(',');
mkdirSync(OUT, { recursive: true });
const FILES = ['DroneLibrary.sysml', 'DeliveryDrone.sysml', 'KernelForms.kerml'];

const browser = await chromium.launch();
const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1720, height: 980 } });
const page = await context.newPage();
page.setDefaultTimeout(12_000);
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
page.on('console', message => { if (message.type() === 'error') errors.push(message.text().slice(0, 300)); });
page.on('dialog', dialog => { void dialog.accept(); });

const results = [];
/** One check. A failure is recorded with its reason and the review goes on. */
async function check(area, name, work, always = false) {
  if (only && !always && !only.includes(area)) return;
  const before = errors.length;
  let row;
  try {
    const note = await work();
    row = { area, name, result: 'PASS', note: note ?? '' };
  } catch (error) {
    row = { area, name, result: 'FAIL', note: String(error.message ?? error).replace(/\u001b\[\d+m/g, '').slice(0, 700) };
    await page.screenshot({ path: join(OUT, `FAIL-${results.length}.png`) }).catch(() => {});
    for (let i = 0; i < 3; i++) await page.keyboard.press('Escape').catch(() => {});
  }
  if (errors.length > before) row.browserErrors = errors.slice(before);
  results.push(row);
  console.log(`${row.result}  ${area}: ${name}${row.note ? `  -- ${row.note.split('\n')[0].slice(0, 220)}` : ''}${row.browserErrors ? `  !! ${row.browserErrors[0].slice(0, 200)}` : ''}`);
}
const id = name => page.getByTestId(name);
const tab = async name => { if (!await id(`v2-tab-${name}`).isVisible()) await id('v2-model-tab').click(); await id(`v2-tab-${name}`).click(); };
const shot = name => page.screenshot({ path: join(OUT, `${name}.png`) });
const explorer = id('v2-explorer');
const search = async text => { await page.getByPlaceholder('Search model').fill(text); };
const row = name => explorer.locator('.v2-row-name').filter({ hasText: new RegExp(`^${name}$`) }).first();
const pick = async name => { await search(name); await row(name).click(); await search(''); };
const closeWelcome = async () => {
  await page.locator('#root > *').first().waitFor({ state: 'attached', timeout: 60_000 });
  for (let i = 0; i < 10; i++) { await page.waitForTimeout(500); if (await id('welcome-overlay').isVisible()) await page.keyboard.press('Escape'); else if (i > 3) break; }
};
const textOf = async file => { await tab('text'); await page.getByRole('button', { name: file, exact: false }).first().click(); return id('v2-text-editor').inputValue(); };
const undoTo = async times => { for (let i = 0; i < times; i++) { await id('v2-undo').click(); await page.waitForTimeout(400); } };

/* ---- the model goes in ---- */
await check('Load', 'New SysML v2 project, kernel ready', async () => {
  await page.goto(process.env.APP ?? 'http://127.0.0.1:3000/', { timeout: 180_000 });
  await closeWelcome();
  await id('choose-sysml-v2').click();
  await expect(id('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
}, true);
await check('Load', 'Import of the three model files (Text > Import)', async () => {
  await tab('text');
  const start = await page.locator('.v2-text .v2-toolbar button').first().textContent();
  for (const file of FILES) {
    await id('v2-import').setInputFiles(join(HOME, file));
    await expect(id('v2-text-editor')).toHaveValue(readFileSync(join(HOME, file), 'utf8'), { timeout: 30_000 });
  }
  await page.getByRole('button', { name: start, exact: true }).click();
  await page.getByRole('button', { name: 'Remove file' }).click();
  await expect(page.getByRole('button', { name: start, exact: true })).toHaveCount(0);
  await expect(id('v2-problems')).toContainText('0 errors');
  return `${await id('v2-problems').textContent()}`;
}, true);

for (const part of (await import('node:fs')).readdirSync(join(dirname(fileURLToPath(import.meta.url)), 'sysmlv2_review')).filter(name => name.endsWith('.mjs')).sort()) {
  await (await import(`./sysmlv2_review/${part}`)).default({ page, context, browser, id, tab, check, expect, shot, row, pick, search, textOf, undoTo, explorer, OUT, HOME, FILES, join, readFileSync, writeFileSync, closeWelcome, errors });
}
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 1));
await browser.close();
console.log(`${results.filter(item => item.result === 'PASS').length} passed, ${results.filter(item => item.result === 'FAIL').length} failed`);
