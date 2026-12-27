/**
 * Acceptance tests (planner-owned): UI-C "the app header / toolbar fits on screen".
 *
 * User request (2026-12-14): the fresh app header is ~2750 px wide and overflows at 1900x1100 and 1280x800; redesign
 * it so it fits. Constraints (CLAUDE.md): the toolbar is fixed and identical whatever project is open; controls that
 * list project content take a fixed size. Every control keeps its data-help-feature / title / id / text so the help
 * system and the e2e specs keep finding it.
 *
 * Contract checked here (layout-agnostic, see the brief "UI-C toolbar fits" in
 * docs/superpowers/plans/2026-12-13-sm250-scenario.md §9):
 *  - header scrollWidth <= clientWidth (no horizontal scrolling) and the header is at most two rows high;
 *  - PRIMARY controls are directly visible in the header and fully inside the viewport;
 *  - every other former header control (SECONDARY) is reachable: directly in the header, or inside a dropdown menu
 *    opened by a header button with aria-haspopup="menu" (menu panel role="menu", closes on Escape and after an item
 *    is clicked). The item keeps its data-help-feature, title, id and visible text, and is enabled;
 *  - the menus list the same items whatever project is open;
 *  - menu items run the same handlers as the former buttons (Save As downloads the .adia, Report opens the report
 *    dialog, HMI Panel opens the HMI Dashboard window, Save / Help still work).
 *
 * Runs the real app (Vite dev server on a free port + Chromium), as projectUiInvariance does.
 * Executors must not edit this file; if a check looks wrong, stop and report.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import type { BrowserContext, Page } from 'playwright';
import { ROOT, freshApp, openProject, readProject, startApp, stopApp, type Box } from './projectUiInvariance.harness';

const VIEWPORTS = [{ width: 1900, height: 1100 }, { width: 1280, height: 800 }];
const TOL = 1;
const HEADER = 'header[data-help-feature="live:App:34ecff87bb82"]';
const MAX_HEADER_HEIGHT = 100; // one or two rows (today: one row of h-14 = 56 px)

const mrPld = readdirSync(ROOT).filter(f => /^MR_PLD_.*\.adia$/.test(f)).sort()[0];
const SCENARIOS: Array<{ name: string; data: Record<string, unknown> | null }> = [
  { name: 'fresh app', data: null },
  { name: 'SM250_Scenario.adia', data: readProject('SM250_Scenario.adia') },
  ...(mrPld ? [{ name: mrPld, data: readProject(mrPld) }] : []),
];

interface Ctl { id: string; selector: string; text?: string }

/** Directly visible in the header, fully in the viewport. Selectors are the ones help / e2e specs use today. */
const PRIMARY: Ctl[] = [
  { id: 'project name', selector: 'input[data-help-feature="app-project-name"]' },
  { id: 'tick', selector: 'input[data-help-feature="app-tick"]' },
  { id: 'Start/Pause', selector: 'button[data-help-feature="app-simulation-run"]' },
  { id: 'Step', selector: 'button[data-help-feature="app-simulation-step"][title="Step single cycle"]' },
  { id: 'Reset', selector: 'button[data-help-feature="app-simulation-reset"][title="Reset simulation"]' },
  { id: 'event select', selector: 'select[data-help-feature="app-simulation-events"]' },
  { id: 'event Raise', selector: 'button[data-help-feature="app-simulation-events"]' },
  { id: 'Validate', selector: 'button[data-help-feature="app-validate"][title="Check for errors"]' },
  { id: 'Generate C/H', selector: 'button[data-help-feature="app-generate-code"][title="Generate C/H Embedded Code"]' },
  { id: 'Save', selector: 'button[data-help-feature="app-save"][title="Save ADIA project (.adia)"]' },
  { id: 'Open', selector: 'button[data-help-feature="app-open"][title="Open ADIA project (.adia)"]' },
  { id: 'Help', selector: 'button[data-help-feature="app-help-open"][title="Help for this workspace (F1)"]' },
  { id: 'SysML v1.6', selector: 'button[data-help-feature="app-language-switch"][title="Show the SysML v1.6 interface"]' },
  { id: 'SysML v2', selector: 'button[data-help-feature="app-language-switch"][title="Show the SysML v2 interface"]' },
  { id: 'Theme', selector: 'button#adia-theme-toggle-btn[data-help-feature="app-theme"]' },
  { id: 'FPS', selector: '[data-testid="live-fps-monitor"]' },
  { id: 'T:', selector: '[data-testid="sim-time"]' },
];
/** Status readouts S: / V: have no test id; found by their text in the header. */
const READOUT_PREFIXES = ['S:', 'V:'];

/** Former header controls that may move into a menu. Title + visible text must stay identical. */
const SECONDARY: Ctl[] = [
  { id: 'Asset file', selector: 'button[data-help-feature="app-asset-manager"][title="Create/Open Workspace Asset File"]' },
  { id: 'AI Check', selector: 'button[data-help-feature="app-validate-ai"][title="Validate logic with AI"]', text: 'AI Check' },
  // The Safety checkbox (EngineeringCheckbox) does not forward data-help-feature today; it is found by its id.
  { id: 'Safety', selector: 'input#safety-mode[type="checkbox"]' },
  { id: 'Generate AUTOSAR', selector: 'button[data-help-feature="app-generate-autosar"][title="Generate AUTOSAR Classic SWC (MISRA C, ARXML, RTE)"]', text: 'Generate AUTOSAR' },
  { id: 'Save As', selector: 'button[data-help-feature="app-save"][title="Save ADIA project as new file (.adia)"]', text: 'Save As' },
  { id: 'Save Selected', selector: 'button[data-help-feature="app-module-export"][title="Choose which modules/files to save (.adia)"]', text: 'Save Selected…' },
  { id: 'Report', selector: 'button[data-help-feature="app-report-generate"][title="Generate Engineering Report"]', text: 'Report' },
  { id: 'HMI Panel', selector: 'button[data-help-feature="app-panel-toggle"][title="Open HMI Dashboard Panel"]', text: 'HMI Panel' },
  { id: 'PID Tuner', selector: 'button[data-help-feature="app-panel-toggle"][title="PID Controller Tuner"]', text: 'PID Tuner' },
  { id: 'DOE (RSM)', selector: 'button[data-help-feature="app-panel-toggle"][title="Design of Experiments (Response Surface Methodology)"]', text: 'DOE (RSM)' },
  { id: 'Factory I/O', selector: 'button[data-help-feature="app-gateway-factory"][title="Factory I/O Gateway Connection"]', text: 'Factory I/O' },
  { id: '3DEXPERIENCE', selector: 'button[id="3dx-toolbar-btn"][data-help-feature="app-gateway-3dx"][title="Connect to 3DEXPERIENCE Platform"]', text: '3DEXPERIENCE' },
  { id: 'Diagnostics', selector: 'button#sysml-diagnostics-toolbar-btn[data-help-feature="app-sysml-diagnostics"][title="SysML Performance Diagnostics & Limits"]', text: 'Diagnostics' },
];

interface Found { box: Box; disabled: boolean; text: string }
interface Reach { via: 'direct' | string | null; found: Found | null; menuClosedAfter: boolean }
interface Measure {
  vp: { width: number; height: number };
  header: { scrollWidth: number; clientWidth: number; box: Box } | null;
  primary: Record<string, Found | null>;
  readouts: Record<string, Box | null>;
  reach: Record<string, Reach>;
  /** Menu trigger label -> sorted item keys (data-help-feature|title). */
  menus: Record<string, string[]>;
}

const pages = new Map<string, { ctx: BrowserContext; page: Page }>();
const measures = new Map<string, Measure>();
const keyOf = (scenario: string, width: number) => `${scenario}@${width}`;

const inVp = (b: Box, vp: { width: number; height: number }) =>
  b.width > 0 && b.height > 0 && b.x >= -TOL && b.y >= -TOL && b.x + b.width <= vp.width + TOL && b.y + b.height <= vp.height + TOL;
const fmt = (b: Box | null | undefined) => (b ? `x=${b.x.toFixed(0)} y=${b.y.toFixed(0)} w=${b.width.toFixed(0)} h=${b.height.toFixed(0)}` : 'missing');

/** First visible element matching `selector` (within `scope` or the document) with its box, disabled flag and text. */
async function findVisible(page: Page, selector: string, scope: 'header' | 'menu'): Promise<Found | null> {
  return page.evaluate(({ selector, scope, HEADER }) => {
    const roots: ParentNode[] = scope === 'header'
      ? [document.querySelector(HEADER)].filter(Boolean) as ParentNode[]
      : Array.from(document.querySelectorAll('[role="menu"]'));
    for (const root of roots) {
      for (const el of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (r.width <= 0 || r.height <= 0 || style.visibility === 'hidden' || style.display === 'none') continue;
        // In the header: not inside a (closed or open) menu panel.
        if (scope === 'header' && el.closest('[role="menu"]')) continue;
        return {
          box: { x: r.x, y: r.y, width: r.width, height: r.height },
          disabled: (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled'),
          text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
        };
      }
    }
    return null;
  }, { selector, scope, HEADER });
}

const menuTriggers = (page: Page) => page.locator(`${HEADER} [aria-haspopup="menu"]`);
const openMenuCount = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll('[role="menu"]'))
  .filter(m => (m as HTMLElement).getBoundingClientRect().height > 0).length);

async function closeMenus(page: Page): Promise<boolean> {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  return (await openMenuCount(page)) === 0;
}

/** Opens every header menu and returns trigger label -> visible item keys. */
async function listMenus(page: Page): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  const n = await menuTriggers(page).count();
  for (let i = 0; i < n; i++) {
    const t = menuTriggers(page).nth(i);
    if (!(await t.isVisible())) continue;
    const label = ((await t.getAttribute('aria-label')) || (await t.textContent()) || `menu ${i}`).trim();
    await t.click();
    await page.waitForTimeout(150);
    out[label] = await page.evaluate(() => Array.from(document.querySelectorAll('[role="menu"] [data-help-feature]'))
      .filter(el => (el as HTMLElement).getBoundingClientRect().height > 0)
      .map(el => `${el.getAttribute('data-help-feature')}|${el.getAttribute('title') ?? (el.textContent ?? '').trim()}`).sort());
    await closeMenus(page);
  }
  return out;
}

/** Directly in the header, or via the first header menu that shows it. */
async function reach(page: Page, ctl: Ctl): Promise<Reach> {
  const direct = await findVisible(page, ctl.selector, 'header');
  if (direct) return { via: 'direct', found: direct, menuClosedAfter: true };
  const n = await menuTriggers(page).count();
  for (let i = 0; i < n; i++) {
    const t = menuTriggers(page).nth(i);
    if (!(await t.isVisible())) continue;
    const label = ((await t.getAttribute('aria-label')) || (await t.textContent()) || `menu ${i}`).trim();
    await t.click();
    await page.waitForTimeout(150);
    const found = await findVisible(page, ctl.selector, 'menu');
    const closed = await closeMenus(page);
    if (found) return { via: label, found, menuClosedAfter: closed };
  }
  return { via: null, found: null, menuClosedAfter: true };
}

/** Clicks the control where it lives now (directly, or after opening its menu). */
async function invoke(page: Page, ctl: Ctl): Promise<void> {
  const direct = page.locator(`${HEADER} ${ctl.selector}`).filter({ visible: true });
  if (await direct.count()) { await direct.first().click(); return; }
  const n = await menuTriggers(page).count();
  for (let i = 0; i < n; i++) {
    const t = menuTriggers(page).nth(i);
    if (!(await t.isVisible())) continue;
    await t.click();
    await page.waitForTimeout(150);
    const item = page.locator(`[role="menu"] ${ctl.selector}`).filter({ visible: true });
    if (await item.count()) { await item.first().click(); return; }
    await closeMenus(page);
  }
  throw new Error(`${ctl.id} not reachable`);
}

async function measure(page: Page): Promise<Measure> {
  const base = await page.evaluate((HEADER) => {
    const h = document.querySelector(HEADER) as HTMLElement | null;
    const r = h?.getBoundingClientRect();
    const readouts: Record<string, { x: number; y: number; width: number; height: number } | null> = {};
    for (const prefix of ['S:', 'V:']) {
      const el = h ? Array.from(h.querySelectorAll<HTMLElement>('div, span'))
        .find(e => (e.textContent ?? '').trim().startsWith(prefix) && (e.textContent ?? '').trim().length < 12) : undefined;
      const b = el?.getBoundingClientRect();
      readouts[prefix] = b && b.width > 0 ? { x: b.x, y: b.y, width: b.width, height: b.height } : null;
    }
    return {
      vp: { width: innerWidth, height: innerHeight },
      header: h && r ? { scrollWidth: h.scrollWidth, clientWidth: h.clientWidth, box: { x: r.x, y: r.y, width: r.width, height: r.height } } : null,
      readouts,
    };
  }, HEADER);
  const primary: Record<string, Found | null> = {};
  for (const c of PRIMARY) primary[c.id] = await findVisible(page, c.selector, 'header');
  const reachMap: Record<string, Reach> = {};
  for (const c of SECONDARY) reachMap[c.id] = await reach(page, c);
  const menus = await listMenus(page);
  return { ...base, primary, reach: reachMap, menus };
}

beforeAll(async () => {
  await startApp();
  for (const vp of VIEWPORTS) {
    for (const s of SCENARIOS) {
      const opened = await freshApp(vp);
      if (s.data) await openProject(opened.page, s.name, s.data);
      pages.set(keyOf(s.name, vp.width), opened);
      measures.set(keyOf(s.name, vp.width), await measure(opened.page));
    }
  }
}, 900_000);

afterAll(async () => {
  for (const { ctx } of pages.values()) await ctx.close().catch(() => undefined);
  await stopApp();
}, 60_000);

describe('UI-C: the header / toolbar fits on screen', () => {
  it('an MR_PLD project file exists for the check', () => { expect(mrPld, 'MR_PLD_*.adia in the repo root').toBeTruthy(); });

  for (const vp of VIEWPORTS) {
    for (const s of SCENARIOS) {
      describe(`${s.name} @${vp.width}x${vp.height}`, () => {
        const m = () => measures.get(keyOf(s.name, vp.width))!;

        it('header does not overflow (scrollWidth <= clientWidth) and is at most two rows high', () => {
          const h = m().header;
          expect(h, 'header').toBeTruthy();
          expect(h!.scrollWidth, `header scrollWidth ${h!.scrollWidth} vs clientWidth ${h!.clientWidth}`).toBeLessThanOrEqual(h!.clientWidth);
          expect(h!.box.width, 'header width <= viewport').toBeLessThanOrEqual(vp.width + TOL);
          expect(h!.box.height, `header height ${h!.box.height.toFixed(0)}`).toBeLessThanOrEqual(MAX_HEADER_HEIGHT);
        });

        it('every primary control is directly visible in the header and fully inside the viewport', () => {
          const bad: string[] = [];
          for (const c of PRIMARY) {
            const f = m().primary[c.id];
            if (!f || !inVp(f.box, vp)) bad.push(`${c.id}: ${fmt(f?.box)}`);
          }
          for (const p of READOUT_PREFIXES) {
            const b = m().readouts[p];
            if (!b || !inVp(b, vp)) bad.push(`${p} readout: ${fmt(b)}`);
          }
          expect(bad, 'primary controls missing or outside the viewport').toEqual([]);
        });

        it('every other former header control is reachable (directly or via a header menu), in the viewport, enabled and labelled as before', () => {
          const bad: string[] = [];
          for (const c of SECONDARY) {
            const r = m().reach[c.id];
            if (!r.found) { bad.push(`${c.id}: not reachable`); continue; }
            if (!inVp(r.found.box, vp)) bad.push(`${c.id} (via ${r.via}): outside viewport ${fmt(r.found.box)}`);
            if (c.text && r.found.text !== c.text) bad.push(`${c.id} (via ${r.via}): text "${r.found.text}" != "${c.text}"`);
            if (r.found.disabled && c.id !== 'AI Check') bad.push(`${c.id} (via ${r.via}): disabled`);
            if (!r.menuClosedAfter) bad.push(`${c.id} (via ${r.via}): menu did not close on Escape`);
          }
          expect(bad).toEqual([]);
        });

        if (s.data) {
          it('the header menus list the same items as in the fresh app', () => {
            expect(m().menus).toEqual(measures.get(keyOf('fresh app', vp.width))!.menus);
          });
        }
      });
    }
  }
});

describe('UI-C: controls run the same handlers wherever they live', () => {
  const at = (width: number) => pages.get(keyOf('fresh app', width))!.page;
  const ctl = (id: string) => [...PRIMARY, ...SECONDARY].find(c => c.id === id)!;

  for (const vp of VIEWPORTS) {
    describe(`fresh app @${vp.width}x${vp.height}`, () => {
      it('Save downloads the .adia project', async () => {
        const page = at(vp.width);
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), invoke(page, ctl('Save'))]);
        expect(dl.suggestedFilename()).toMatch(/\.adia$/);
      }, 60_000);

      it('Save As downloads the .adia project (same saveUnifiedProject path) and closes its menu', async () => {
        const page = at(vp.width);
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), invoke(page, ctl('Save As'))]);
        expect(dl.suggestedFilename()).toMatch(/\.adia$/);
        await page.waitForTimeout(200);
        expect(await openMenuCount(page), 'menu closed after the item was clicked').toBe(0);
      }, 60_000);

      it('Report opens the report dialog', async () => {
        const page = at(vp.width);
        await invoke(page, ctl('Report'));
        await page.getByText('Generate Report', { exact: true }).first().waitFor({ state: 'visible', timeout: 10_000 });
        expect(await openMenuCount(page), 'menu closed after the item was clicked').toBe(0);
        // Close it: the report dialog closes on a mouse-down on its backdrop.
        await page.mouse.click(5, vp.height - 5);
        await page.getByText('Generate Report', { exact: true }).first().waitFor({ state: 'hidden', timeout: 10_000 });
      }, 60_000);

      it('HMI Panel opens the HMI Dashboard window', async () => {
        const page = at(vp.width);
        await invoke(page, ctl('HMI Panel'));
        await page.getByText('HMI Dashboard', { exact: true }).first().waitFor({ state: 'visible', timeout: 10_000 });
        expect(await openMenuCount(page), 'menu closed after the item was clicked').toBe(0);
      }, 60_000);

      it('the header still does not overflow after using the menus', async () => {
        const page = at(vp.width);
        const h = await page.evaluate((HEADER) => {
          const el = document.querySelector(HEADER) as HTMLElement;
          return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
        }, HEADER);
        expect(h.scrollWidth).toBeLessThanOrEqual(h.clientWidth);
      });
    });
  }
});
