/**
 * Generate C/H in the real app (Vite dev server + Chromium): the button shows the finished percent and cancels when
 * clicked, it keeps its place and size in every state, and Code > "Generate C/H (code only)" gives the C files without
 * the unit tests.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { freshApp, openProject, readProject, startApp, stopApp } from './projectUiInvariance.harness';

const BUTTON = 'button[title="Generate C/H Embedded Code"]';
const CODE_ONLY = 'Generate only the C/H files, without the unit tests and the verification documents';
let ctx: BrowserContext;
let page: Page;

const label = async (): Promise<string> => (await page.locator(BUTTON).innerText()).trim();
const boxOf = () => page.locator(BUTTON).boundingBox();

beforeAll(async () => {
  await startApp();
  ({ ctx, page } = await freshApp({ width: 1280, height: 800 }));
  await openProject(page, 'BLDC_Fan_Inverter.adia', readProject('BLDC_Fan_Inverter.adia'));
}, 300_000);
afterAll(async () => { await ctx?.close(); await stopApp(); }, 60_000);

describe('Generate C/H', () => {
  it('shows a rising percent without moving, and a click cancels it', async () => {
    const idle = await boxOf();
    expect(await label()).toBe('Generate C/H');
    await page.locator(BUTTON).click();
    await expect.poll(label, { timeout: 60_000, interval: 50 }).toMatch(/^Cancel \([1-9]\d?%\)$/);
    expect(await boxOf()).toEqual(idle);
    await page.locator(BUTTON).click();
    await expect.poll(label, { timeout: 5_000 }).toBe('Generate C/H');
    expect(await boxOf()).toEqual(idle);
    expect(await page.getByText('sm_core.c').count(), 'no generated files after a cancel').toBe(0);
    expect(await page.locator('[role="alertdialog"]').count(), 'a cancel is no error').toBe(0);
  }, 120_000);

  it('code only: the C files are there within seconds, the unit tests are not', async () => {
    await page.locator('header [aria-haspopup="menu"]', { hasText: 'Code' }).first().click();
    await page.locator(`button[title="${CODE_ONLY}"]`).click();
    await expect.poll(() => page.getByText('sm_core.c').count(), { timeout: 30_000 }).toBeGreaterThan(0);
    expect(await page.getByText('sm_xbridges.c').count()).toBeGreaterThan(0);
    expect(await page.getByText(/test_sm_transitions\.c/).count()).toBe(0);
    expect(await label()).toBe('Generate C/H');
  }, 60_000);
});
