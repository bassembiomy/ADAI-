/**
 * Build XB_Showcase.adia (or BLDC_Fan_Inverter.adia) and let the unmodified ADIA web app open, Validate, Generate C/H and Save it, so the
 * delivered file is exactly what ADIA writes for this model.
 *
 *   npx vite --port 3000                              # the app (running)
 *   node scripts/build_xb_in_app.mjs [XB_Showcase | BLDC_Fan_Inverter] [url]
 *
 * 1. the build script of the model  -> the draft (checked: simulation = compiled C)
 * 2. the app opens the draft, the State Machine tab is shown, Validate and Generate C/H are clicked (an error dialog,
 *    an "error" log entry or "Code generation blocked" fails the run; the generated files are waited for), then the app's own Save writes the project.
 * Chromium comes from Playwright (PLAYWRIGHT_BROWSERS_PATH / CHROMIUM_PATH).
 */
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateInApp } from './lib/generateInApp.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = { XB_Showcase: 'scripts/build_xb_showcase.ts', BLDC_Fan_Inverter: 'scripts/build_bldc_fan.ts' };
const NAME = process.argv[2] in BUILD ? process.argv[2] : 'XB_Showcase';
const DRAFT = resolve(ROOT, `${NAME}.draft.adia`);
const FILE = resolve(ROOT, `${NAME}.adia`);
const url = process.argv.slice(2).find((text) => text.startsWith('http')) ?? 'http://127.0.0.1:3000/?projectName=adia';

execFileSync('npx', ['tsx', BUILD[NAME], DRAFT], { cwd: ROOT, stdio: 'inherit' });

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1900, height: 1100 } });
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
const fail = async (message) => {
  await page.screenshot({ path: resolve(ROOT, `${NAME}.failure.png`) }).catch(() => {});
  await browser.close();
  throw new Error(message);
};
await page.goto(url, { timeout: 180000 });
await page.waitForTimeout(4000);
const overlay = page.locator('[data-testid="welcome-overlay"], .fixed.inset-0.z-\\[9999\\]');
if (await overlay.count() > 0) {
  await page.keyboard.press('Escape');
  await overlay.first().click({ position: { x: 10, y: 10 }, force: true }).catch(() => {});
  await overlay.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
}
await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(DRAFT);
await page.waitForTimeout(10000);

// State Machine tab
const smTab = page.locator('[role="tab"]').filter({ hasText: /State Machine/i }).first();
if (await smTab.count() > 0) await smTab.click();
await page.waitForTimeout(3000);

// Validate: the toolbar button of the State Machine; an error opens the error dialog
await page.locator('[data-help-feature="app-validate"]').first().click();
await page.waitForTimeout(8000);
if (await page.locator('[role="alertdialog"]').count() > 0) {
  const text = await page.locator('[role="alertdialog"]').first().innerText();
  await fail(`Validate reported an error:\n${text}`);
}

// Generate C/H
await generateInApp(page).catch((error) => fail(error.message));
const body = await page.locator('body').innerText();
if (/Code generation blocked/i.test(body)) await fail('Generate C/H: "Code generation blocked"');
if (await page.locator('[role="alertdialog"]').count() > 0) {
  await fail(`an error dialog is open after Generate C/H:\n${await page.locator('[role="alertdialog"]').first().innerText()}`);
}
// close the generated-code dialog (a click on its backdrop)
await page.mouse.click(5, 5);
await page.waitForTimeout(1500);
await page.screenshot({ path: resolve(ROOT, `${NAME}.after-generate.png`) });

// the app's own Save
const download = page.waitForEvent('download', { timeout: 180000 });
await page.getByRole('button', { name: /^Save$/ }).first().click();
await (await download).saveAs(FILE);
await browser.close();
rmSync(DRAFT, { force: true });
rmSync(resolve(ROOT, `${NAME}.after-generate.png`), { force: true });
if (errors.length) throw new Error(`the app reported errors:\n${errors.join('\n')}`);
console.log(`saved by ADIA: ${FILE}`);
