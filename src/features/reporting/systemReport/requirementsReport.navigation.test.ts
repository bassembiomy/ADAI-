/**
 * Acceptance tests (planner-owned): Back / Forward in the Requirements report, inside the app's Report Preview
 * iframe, between the requirements-by-block groups, the requirement specifications and the parent / child blocks.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { buildSystemReport } from './buildSystemReport';
import { richReportInput } from './systemReport.fixture';

const html = buildSystemReport({ ...richReportInput(), scope: 'requirements' });

const PREVIEW_SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-modals';
let browser: Browser | undefined;
let page: Page;
let frame: Frame;

const scrollY = () => frame.evaluate(() => Math.round(window.scrollY));
const topOf = (selector: string) => frame.evaluate(s => document.querySelector(s)!.getBoundingClientRect().top, selector);
const navBottom = () => frame.evaluate(() => document.querySelector('.report-nav')!.getBoundingClientRect().bottom);
const isDisabled = (action: string) => frame.evaluate(a => (document.querySelector(`.report-nav [data-nav="${a}"]`) as HTMLButtonElement).disabled, action);
const nav = (action: string) => frame.click(`.report-nav [data-nav="${action}"]`);
const settle = () => page.waitForTimeout(150);

async function showLink(selector: string): Promise<number> {
  await frame.evaluate(s => document.querySelector(s)!.scrollIntoView({ block: 'center' }), selector);
  await settle();
  return scrollY();
}
async function expectInView(selector: string) {
  const top = await topOf(selector);
  expect(top, `${selector} top`).toBeGreaterThanOrEqual((await navBottom()) - 2);
  expect(top, `${selector} top`).toBeLessThan(300);
}
/** Follows a link, checks its target is shown, then Back returns exactly and Forward goes again. */
async function roundTrip(linkSelector: string, targetSelector: string) {
  const from = await showLink(linkSelector);
  await frame.click(linkSelector);
  await settle();
  await expectInView(targetSelector);
  expect(await isDisabled('back')).toBe(false);
  await nav('back');
  await settle();
  expect(Math.abs((await scrollY()) - from)).toBeLessThanOrEqual(2);
  expect(await isDisabled('forward')).toBe(false);
  await nav('forward');
  await settle();
  await expectInView(targetSelector);
  await nav('back');
  await settle();
}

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

describe('requirements report navigation', () => {
  it('goes from a block group to a requirement specification and back / forward', async () => {
    expect(await isDisabled('back')).toBe(true);
    await roundTrip('#reqblk-blk_eng a[href="#req-req_top"]', '#req-req_top');
  });

  it('goes from a specification to the block group that satisfies it and back / forward', async () => {
    await roundTrip('#req-req_range a[href="#reqblk-blk_veh"]', '#reqblk-blk_veh');
  });

  it('goes from a block group to its parent block and back / forward', async () => {
    await roundTrip('#reqblk-blk_eng a[href="#reqblk-blk_pt"]', '#reqblk-blk_pt');
  });

  it('goes from a parent block to a child block and back / forward', async () => {
    await roundTrip('#reqblk-blk_pt a[href="#reqblk-blk_gb"]', '#reqblk-blk_gb');
  });

  it('goes from the contents to Requirements by block and back', async () => {
    await roundTrip('.toc a[href="#sec-2-6"]', '#sec-2-6');
  });
});
