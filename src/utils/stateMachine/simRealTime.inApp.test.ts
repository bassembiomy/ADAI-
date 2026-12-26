/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-13-sm250-scenario.md § "Real-time simulation".
 *
 * The real app (Vite dev server started here on a free port from 3200, Chromium from Playwright) opens
 * SM250_Scenario.adia (250 states, tickMs 10) with its own Open input, presses Start and lets it run 10 s of wall time:
 * the toolbar simulated time (T:) must track wall time (>= 9.0 s, <= 10.5 s; before the fix it showed ~0.5 s).
 * Then Pause stops the clock and each Step advances exactly one tick (toolbar `data-sim-ticks`).
 */
import { resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser, type Page } from 'playwright';

const ROOT = resolve(__dirname, '../../..');
const FILE = resolve(ROOT, 'SM250_Scenario.adia');

let server: ViteDevServer | undefined;
let browser: Browser | undefined;
let page: Page;
const pageErrors: string[] = [];

const header = () => page.locator('header');
const runButton = () => page.locator('[data-help-feature="app-simulation-run"]').first();
const stepButton = () => page.locator('[data-help-feature="app-simulation-step"]').first();
const simTimeText = async () => {
  const text = await header().locator('div.font-mono', { hasText: /^T:/ }).first().innerText();
  const m = /T:\s*([\d.]+)s/.exec(text);
  if (!m) throw new Error(`no simulated time in "${text}"`);
  return Number(m[1]);
};
const simTicks = async () => {
  const raw = await page.locator('[data-testid="sim-time"]').first().getAttribute('data-sim-ticks', { timeout: 5_000 });
  if (raw === null || !/^\d+$/.test(raw)) throw new Error(`data-sim-ticks is "${raw}"`);
  return Number(raw);
};

beforeAll(async () => {
  server = await createServer({
    configFile: resolve(ROOT, 'vite.config.ts'),
    root: ROOT,
    logLevel: 'error',
    clearScreen: false,
    server: { port: 3200, strictPort: false, host: '127.0.0.1', hmr: false, watch: null },
  });
  await server.listen();
  const url = `http://127.0.0.1:${(server.httpServer!.address() as AddressInfo).port}/`;
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1900, height: 1100 } });
  page = await ctx.newPage();
  page.on('pageerror', e => pageErrors.push(String(e)));
  page.on('dialog', d => { void d.dismiss(); });
  // Warm up: Vite pre-bundles dependencies on the first load and reloads once.
  await page.goto(url, { waitUntil: 'load', timeout: 240_000 });
  await page.waitForSelector('header', { timeout: 240_000 });
  await page.waitForTimeout(4000);
  await page.goto(url, { waitUntil: 'load', timeout: 240_000 });
  await page.waitForSelector('header input[data-help-feature="app-project-name"]', { timeout: 240_000 });
  await page.waitForTimeout(1500);
  const overlay = page.locator('[data-testid="welcome-overlay"]');
  if (await overlay.count() > 0) {
    await page.keyboard.press('Escape');
    await overlay.first().click({ position: { x: 10, y: 10 }, force: true }).catch(() => {});
    await overlay.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  }
  await page.setInputFiles('input[type="file"][data-help-feature="app-open"]', FILE);
  await page.waitForTimeout(8000);
  const smTab = page.locator('[role="tab"]').filter({ hasText: /State Machine/i }).first();
  if (await smTab.count() > 0) await smTab.click();
  await page.waitForTimeout(2000);
  await runButton().waitFor({ state: 'visible', timeout: 30_000 });
}, 420_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

describe('SM250_Scenario.adia in the real app: the simulator runs at real time', () => {
  it('Start, 10 s of wall time: the toolbar shows 9.0 s <= T <= 10.5 s', async () => {
    expect(await runButton().innerText()).toMatch(/Start/);
    await runButton().click();
    const started = Date.now();
    await page.waitForFunction(() => /Pause/.test(
      (document.querySelector('[data-help-feature="app-simulation-run"]') as HTMLElement | null)?.innerText ?? ''),
    undefined, { timeout: 10_000 });
    await page.waitForTimeout(Math.max(0, 10_000 - (Date.now() - started)));
    const t = await simTimeText();
    expect(t, 'simulated time after 10 s of wall time').toBeGreaterThanOrEqual(9.0);
    expect(t, 'simulated time after 10 s of wall time').toBeLessThanOrEqual(10.5);
    expect(pageErrors).toEqual([]);
  }, 60_000);

  it('Pause stops the clock; Step while paused advances exactly one tick', async () => {
    if (/Pause/.test(await runButton().innerText())) await runButton().click(); // Pause
    await page.waitForFunction(() => /Start/.test(
      (document.querySelector('[data-help-feature="app-simulation-run"]') as HTMLElement | null)?.innerText ?? ''),
    undefined, { timeout: 10_000 });
    await page.waitForTimeout(500);
    const n0 = await simTicks();
    await page.waitForTimeout(1000);
    expect(await simTicks(), 'no tick while paused').toBe(n0);

    await stepButton().click();
    await page.waitForTimeout(600);
    expect(await simTicks(), 'one Step = one tick').toBe(n0 + 1);
    await stepButton().click();
    await page.waitForTimeout(600);
    expect(await simTicks(), 'second Step = one more tick').toBe(n0 + 2);
    // The shown time is ticks x tickMs (10 ms).
    expect(await simTimeText()).toBeCloseTo(Number((((n0 + 2) * 10) / 1000).toFixed(1)), 5);
    expect(pageErrors).toEqual([]);
  }, 60_000);
});
