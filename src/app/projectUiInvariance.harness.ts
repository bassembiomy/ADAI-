/**
 * Test support (planner-owned) for the "project files never change the app UI" acceptance tests.
 * Starts the app with Vite on a free port, opens projects through the app's own Open input and measures the chrome.
 * Not production code: imported only by `*.acceptance.test.ts` files in this folder.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { createEmptyRepository } from '../engine/sysml/model';
import { deserializeSysmlRepository, serializeSysmlProjectState } from '../engine/sysml/persistence';
import { createPackage, createSignal } from '../features/modelExplorer/adapters/modelExplorerFactories';
import { createSysmlGatewayState, executeSysmlCommand, type SysmlGatewayState } from '../services/sysmlCommandGateway';

export const ROOT = resolve(__dirname, '../..');

export interface Box { x: number; y: number; width: number; height: number }
export interface ChromeControl { key: string; feature: string; box: Box }
export interface ChromeSnapshot {
  viewport: { width: number; height: number };
  header: { scrollWidth: number; clientWidth: number; box: Box } | null;
  /** Interactive controls in the top header, keyed by data-help-feature + title/aria-label/text. */
  controls: ChromeControl[];
  /** Direct child groups of the header (brand, simulation, code/project I/O, tools, help/status). */
  groups: Box[];
  /** data-help-feature ids of every element in the header (the set of top-level chrome). */
  features: string[];
  /** Shell panels by their resize-handle label (Hierarchy, Variables, Scope, Properties panel) and the main area. */
  panels: Record<string, Box | null>;
  /** Top rows between the header and the main area (e.g. the workspace tab strip). */
  rows: string[];
  theme: { dataTheme: string | null; className: string };
  rootStyle: string;
  /** Floating managed windows (HMI / PID / DOE / RTM / Allocation) visible by title. */
  floatingWindows: string[];
  localStorage: Record<string, string>;
}

let server: ViteDevServer | undefined;
let browser: Browser | undefined;
export let baseUrl = '';

export async function startApp(): Promise<void> {
  server = await createServer({
    configFile: resolve(ROOT, 'vite.config.ts'),
    root: ROOT,
    logLevel: 'error',
    clearScreen: false,
    server: { port: 0, strictPort: false, host: '127.0.0.1', hmr: false, watch: null },
  });
  await server.listen();
  const address = server.httpServer!.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}/`;
  browser = await chromium.launch();
  // Warm up: let Vite pre-bundle dependencies (it reloads the page once when it finds new ones).
  const ctx = await browser.newContext({ viewport: { width: 1900, height: 1100 } });
  const page = await ctx.newPage();
  await page.goto(baseUrl, { waitUntil: 'load', timeout: 180_000 });
  await page.waitForSelector('header', { timeout: 180_000 });
  await page.waitForTimeout(4000);
  await page.goto(baseUrl, { waitUntil: 'load', timeout: 180_000 });
  await page.waitForSelector('header', { timeout: 180_000 });
  await ctx.close();
}

export async function stopApp(): Promise<void> {
  await browser?.close();
  await server?.close();
}

/** A fresh app (new browser context: empty localStorage) at the given viewport. */
export async function freshApp(viewport: { width: number; height: number }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser!.newContext({ viewport });
  const page = await ctx.newPage();
  page.on('dialog', d => { void d.dismiss(); });
  await page.goto(baseUrl, { waitUntil: 'load', timeout: 120_000 });
  await page.waitForSelector('header input[data-help-feature="app-project-name"]', { timeout: 120_000 });
  await page.waitForTimeout(1500);
  // The welcome overlay can stay up for a long time on a slow host and would block clicks on header controls; a
  // user dismisses it the same way (key press / click). It is not part of the toolbar chrome.
  const overlay = page.locator('[data-testid="welcome-overlay"]');
  if (await overlay.count() > 0) {
    await page.keyboard.press('Escape');
    await overlay.first().click({ position: { x: 10, y: 10 }, force: true }).catch(() => {});
    await overlay.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
  }
  return { ctx, page };
}

/** Opens a project through the app's Open input (`input[type=file][accept=".adia,.json"]`), as File > Open does. */
export async function openProject(page: Page, fileName: string, payload: unknown): Promise<void> {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const projectName = (JSON.parse(text) as { projectName?: string }).projectName;
  await page.setInputFiles('input[type="file"][data-help-feature="app-open"]', {
    name: fileName, mimeType: 'application/json', buffer: Buffer.from(text, 'utf8'),
  });
  if (projectName) {
    await page.waitForFunction(
      name => (document.querySelector('header input[data-help-feature="app-project-name"]') as HTMLInputElement | null)?.value === name,
      projectName, { timeout: 120_000 },
    );
  }
  // Hydration runs in a transition; the event list and panels settle after it.
  await page.waitForTimeout(2500);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
}

export async function snapshotChrome(page: Page): Promise<ChromeSnapshot> {
  return page.evaluate(() => {
    const box = (el: Element | null): { x: number; y: number; width: number; height: number } | null => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    const header = document.querySelector('header[data-help-feature="live:App:34ecff87bb82"]') as HTMLElement | null;
    const interactive = header
      ? Array.from(header.querySelectorAll<HTMLElement>('button, select, input:not([type="file"]), [role="checkbox"]'))
          .filter(el => el.offsetParent !== null || el.getClientRects().length > 0)
      : [];
    const label = (el: HTMLElement) => (el.getAttribute('title') || el.getAttribute('aria-label') || el.id || el.textContent || '').trim();
    const stableLabel = (el: HTMLElement) => {
      const feature = el.getAttribute('data-help-feature') ?? '';
      // Labels that legitimately carry the selected value / project name are keyed by feature only.
      if (feature === 'app-simulation-events' || feature === 'app-project-name') return `${feature}|${el.tagName.toLowerCase()}`;
      return `${feature}|${label(el)}`;
    };
    const controls = interactive.map(el => ({ key: stableLabel(el), feature: el.getAttribute('data-help-feature') ?? '', box: box(el)! }));
    const groups = header ? Array.from(header.children).map(el => box(el)!) : [];
    const features = header
      ? [...new Set(Array.from(header.querySelectorAll('[data-help-feature]')).map(el => el.getAttribute('data-help-feature')!))].sort()
      : [];
    const panelOf = (name: string) => box(document.querySelector(`[role="separator"][aria-label="Resize ${name}"]`)?.parentElement ?? null);
    const main = document.querySelector('[data-help-feature="live:App:eca48c76262c"]');
    const panels: Record<string, ReturnType<typeof box>> = {
      Hierarchy: panelOf('Hierarchy'), Variables: panelOf('Variables'), Scope: panelOf('Scope'),
      Properties: panelOf('Properties panel'), main: box(main),
    };
    const rows: string[] = [];
    let sib = header?.nextElementSibling ?? null;
    while (sib && sib !== main) {
      if (sib.getClientRects().length > 0) rows.push(sib.getAttribute('data-testid') ?? sib.getAttribute('data-help-feature') ?? sib.tagName.toLowerCase());
      sib = sib.nextElementSibling;
    }
    const windowTitles = ['HMI Dashboard', 'PID Tuner', 'Requirements Traceability Matrix', 'Allocation Matrix', 'DOE RSM Analysis'];
    const floatingWindows = windowTitles.filter(t => Array.from(document.querySelectorAll('body *'))
      .some(el => el.children.length === 0 && el.textContent?.trim() === t && (el as HTMLElement).offsetParent !== null
        && !header?.contains(el)));
    const ls: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i)!; ls[k] = localStorage.getItem(k) ?? ''; }
    const root = document.getElementById('root')?.firstElementChild as HTMLElement | null;
    return {
      viewport: { width: innerWidth, height: innerHeight },
      header: header ? { scrollWidth: header.scrollWidth, clientWidth: header.clientWidth, box: box(header)! } : null,
      controls, groups, features, panels, rows,
      theme: { dataTheme: document.documentElement.getAttribute('data-theme'), className: document.documentElement.className },
      rootStyle: root?.getAttribute('style') ?? '',
      floatingWindows,
      localStorage: ls,
    };
  });
}

export const readProject = (file: string): Record<string, unknown> => JSON.parse(readFileSync(resolve(ROOT, file), 'utf8'));

/**
 * STRESS project built from SM250 with the operations the app offers: 60 signals with very long names (Model Explorer
 * createSignal), 20 call events, long state / variable / project names. Change-triggered transitions get the new
 * triggers (Transition panel "Event Trigger"), one distinct event each, so the event list grows to 80+ entries.
 */
export function buildStressProject(): Record<string, unknown> {
  const p = readProject('SM250_Scenario.adia') as Record<string, any>;
  let sysml: SysmlGatewayState = createSysmlGatewayState(
    deserializeSysmlRepository(p.sysmlRepository ?? createEmptyRepository()), p.sysmlCoordinates ?? {}, p.diagramPresentations ?? {},
    undefined, { externalEndpoints: new Map() } as never,
  );
  const run = (command: Parameters<typeof executeSysmlCommand>[1]) => {
    const result = executeSysmlCommand(sysml, command, undefined, { externalEndpoints: new Map() } as never);
    if (!result.committed) throw new Error(`${command.type} rejected: ${JSON.stringify(result.diagnostics.slice(0, 3))}`);
    sysml = { ...sysml, ...result } as SysmlGatewayState;
  };
  const long = (base: string, i: number) => `${base}_${String(i).padStart(2, '0')}_WithAnExtremelyLongDescriptiveIdentifierForStressTesting`;
  run({ type: 'createElement', element: createPackage({ id: 'pkg_Stress_Signals', name: 'Stress_Signals', ownerId: 'model' }) });
  const signalIds: string[] = [];
  for (let i = 0; i < 60; i++) {
    const id = `sig_stress_${i}`;
    run({ type: 'createElement', element: createSignal({ id, name: long('StressSignal', i), ownerId: 'pkg_Stress_Signals' }) });
    signalIds.push(id);
  }
  const changeTransitions = (p.transitions as any[]).filter(t => t.trigger?.kind === 'change');
  if (changeTransitions.length < 80) throw new Error(`SM250 has only ${changeTransitions.length} change transitions`);
  changeTransitions.slice(0, 60).forEach((t, i) => { t.trigger = { kind: 'signal', signalId: signalIds[i] }; });
  changeTransitions.slice(60, 80).forEach((t, i) => { t.trigger = { kind: 'call', operationId: long('stressCall', i) }; });
  p.states = (p.states as any[]).map(s => ({ ...s, name: `${s.name}_AndAVeryLongStateNameSuffixThatKeepsGoingForStress` }));
  p.variables = [
    ...(p.variables as any[]),
    ...Array.from({ length: 30 }, (_, i) => ({
      id: `var-stress-${i}`, name: long('stressVar', i), type: 'double', overflowPolicy: 'saturate', initialValue: '0', currentValue: 0, visibleInScope: true,
    })),
  ];
  const saved = serializeSysmlProjectState(sysml.repository, sysml.diagramPresentations ?? {}, sysml.coordinates);
  p.sysmlRepository = saved.sysmlRepository;
  p.sysmlCoordinates = saved.sysmlCoordinates;
  p.diagramPresentations = saved.diagramPresentations;
  p.projectName = 'STRESS_ProjectWithAnExtremelyLongProjectNameThatShouldNeverWidenTheToolbar_SM250';
  delete p.workspaceFiles; // the workspace-file copies would still hold SM250's chart
  return p;
}
