/**
 * Acceptance (Opus): a `[[Id]]` reference inside a requirement opens the other requirement in the report, and a
 * "Back to …" button on that requirement returns the reader to the original one (in the app's Report Preview iframe).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { buildSystemReport } from './buildSystemReport';
import { richReportInput } from './systemReport.fixture';

const input = richReportInput();
for (const b of input.hierarchy.blocks) if (b.id === 'req_range') (b as any).description = 'Travel 400 km, see [[REQ-002]].';
(input.repository.requirements.req_range as any).text = 'Travel 400 km, see [[REQ-002]].';
const html = buildSystemReport(input);

const PREVIEW_SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-modals';
let browser: Browser | undefined;
let page: Page;
let frame: Frame;
const settle = () => page.waitForTimeout(150);
const scrollY = () => frame.evaluate(() => Math.round(window.scrollY));
const REF = '#req-req_range .req-spec-text a.req-ref[href="#req-req_top"]';

beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  await page.setContent(`<!DOCTYPE html><html><body style="margin:0"><iframe id="preview" sandbox="${PREVIEW_SANDBOX}" style="width:1000px;height:760px;border:0"></iframe></body></html>`);
  await page.$eval('#preview', (el, doc) => { (el as HTMLIFrameElement).srcdoc = doc; }, html);
  await page.waitForFunction(() => {
    const d = (document.getElementById('preview') as HTMLIFrameElement).contentDocument;
    return !!d && d.readyState === 'complete' && !!d.querySelector('.report-nav');
  });
  frame = (await (await page.$('#preview'))!.contentFrame())!;
}, 60_000);

afterAll(async () => { await browser?.close(); });

describe('requirement references in the Report Preview', () => {
  it('opens the referenced requirement and offers a way back to the original one', async () => {
    await frame.evaluate(s => document.querySelector(s)!.scrollIntoView({ block: 'center' }), REF);
    await settle();
    const from = await scrollY();
    await frame.click(REF);
    await settle();

    const top = await frame.evaluate(() => document.getElementById('req-req_top')!.getBoundingClientRect().top);
    const navBottom = await frame.evaluate(() => document.querySelector('.report-nav')!.getBoundingClientRect().bottom);
    expect(top).toBeGreaterThanOrEqual(navBottom - 2);
    expect(top).toBeLessThan(300);

    const back = '#req-req_top .req-return';
    expect(await frame.isVisible(back)).toBe(true);
    const label = (await frame.textContent(back)) ?? '';
    expect(label).toMatch(/Back to/);
    expect(label).toContain('REQ-001');

    await frame.click(back);
    await settle();
    expect(Math.abs((await scrollY()) - from)).toBeLessThanOrEqual(2);
    expect(await frame.$$eval('.req-return', els => els.length)).toBe(0);
  });

  it('removes the return button when the reader goes back with the navigation bar', async () => {
    await frame.evaluate(s => document.querySelector(s)!.scrollIntoView({ block: 'center' }), REF);
    await settle();
    await frame.click(REF);
    await settle();
    expect(await frame.$$eval('.req-return', els => els.length)).toBe(1);
    await frame.click('.report-nav [data-nav="back"]');
    await settle();
    expect(await frame.$$eval('.req-return', els => els.length)).toBe(0);
  });

  it('is not printed', async () => {
    await frame.evaluate(s => document.querySelector(s)!.scrollIntoView({ block: 'center' }), REF);
    await frame.click(REF);
    await settle();
    await page.emulateMedia({ media: 'print' });
    const display = await frame.evaluate(() => getComputedStyle(document.querySelector('.req-return')!).display);
    await page.emulateMedia({ media: 'screen' });
    expect(display).toBe('none');
  });
});
