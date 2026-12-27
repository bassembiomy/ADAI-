/**
 * Acceptance tests (planner-owned): the project loader ignores UI / chrome settings carried by a project file.
 *
 * User requirement: "make sure that the UI will never change again according to a project file."
 * UI state the app keeps: theme (`adia_theme` in localStorage, `data-theme` on <html>), shell panel sizes
 * (`adia.panel.shell.*` in localStorage), panel collapse flags, UI zoom (root style), the floating managed windows
 * (HMI / PID / DOE / RTM / Allocation: open, maximized, position, size, z-order) and the workspace mode that decides
 * which toolbar controls and panels are shown. A crafted .adia that carries such keys is opened through the app's own
 * Open input; the chrome must be identical to the same project opened without them.
 *
 * Reference = MR_PLD_ECU.adia as delivered (its own chrome is covered by projectUiInvariance.acceptance.test.ts).
 * Executors must not edit this file; if a check looks wrong, stop and report.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshApp, openProject, readProject, snapshotChrome, startApp, stopApp, type Box, type ChromeSnapshot } from './projectUiInvariance.harness';

const VIEWPORT = { width: 1900, height: 1100 };
const TOL = 1;
const base = readProject('MR_PLD_ECU.adia') as Record<string, any>;

const hostileWindow = (id: string, title: string) => ({
  id, title, isOpen: true, isMinimized: false, isMaximized: true, pos: { x: -400, y: -300 }, size: { width: 5000, height: 4000 }, zIndex: 99999,
});

/** Every UI-looking key a project file could carry; none may reach the chrome. */
const UI_KEYS: Record<string, unknown> = {
  managedWindows: {
    hmi: hostileWindow('hmi', 'HMI Dashboard'), pid: hostileWindow('pid', 'PID Tuner'),
    rtm: hostileWindow('rtm', 'Requirements Traceability Matrix'), allocation: hostileWindow('allocation', 'Allocation Matrix'),
    doe: hostileWindow('doe', 'DOE RSM Analysis'),
  },
  theme: 'light', adia_theme: 'light', currentTheme: 'light', uiTheme: 'light',
  uiZoom: 2.5, zoom: 3,
  layout: { hierarchy: 640, variables: 640, properties: 720, scope: 600 },
  panelSizes: { 'shell.hierarchy': 640, 'shell.variables': 640, 'shell.properties': 720, 'shell.scope': 600 },
  'adia.panel.shell.hierarchy': 640, 'adia.panel.shell.properties': 720,
  isHierarchyCollapsed: true, isVariablesCollapsed: true, isPropertiesCollapsed: true, isScopeCollapsed: true, isScopeDetached: true,
  toolbar: { hidden: ['app-validate', 'app-save', 'app-open'], order: ['app-help-open'] },
  windows: { main: { width: 800, height: 600, x: 0, y: 0, fullscreen: true } },
  localStorage: { adia_theme: 'light', 'adia.panel.shell.hierarchy': '640' },
};

const CASES: Array<{ name: string; data: Record<string, unknown> }> = [
  { name: 'UI keys (theme, zoom, panel sizes / collapse, toolbar, windows, managed windows)', data: { ...base, ...UI_KEYS, projectName: 'UiKeys_All' } },
  { name: 'managed windows only (HMI / PID / DOE / RTM / Allocation open + maximized)', data: { ...base, managedWindows: UI_KEYS.managedWindows, projectName: 'UiKeys_Windows' } },
  { name: 'active workspace file = HIL (mode-dependent toolbar and panels)', data: { ...base, activeFileId: 'default_hil', diagramWorkspace: { tabs: [], activeTab: null }, projectName: 'UiKeys_ActiveHil' } },
  { name: 'active workspace file = X-Bridges (mode-dependent toolbar)', data: { ...base, activeFileId: 'default_xbridges', diagramWorkspace: { tabs: [], activeTab: null }, projectName: 'UiKeys_ActiveXb' } },
];

let reference: ChromeSnapshot;
const results = new Map<string, ChromeSnapshot>();

const near = (a: Box | null | undefined, b: Box | null | undefined, what: string) => {
  expect(!!a, `${what} present: ${!!a} (reference ${!!b})`).toBe(!!b);
  if (!a || !b) return;
  for (const k of ['x', 'y', 'width', 'height'] as const) {
    expect(Math.abs(a[k] - b[k]), `${what}.${k}: ${a[k].toFixed(1)} vs reference ${b[k].toFixed(1)}`).toBeLessThanOrEqual(TOL);
  }
};
// Per-project Model Explorer state (keyed by project name) is the explorer's own, not chrome: excluded.
const uiStorage = (ls: Record<string, string>) => Object.fromEntries(Object.entries(ls)
  .filter(([k]) => !k.startsWith('adia_model_explorer_ui_state_') && /theme|panel|zoom|layout|window|toolbar/i.test(k)));

beforeAll(async () => {
  await startApp();
  {
    const { ctx, page } = await freshApp(VIEWPORT);
    await openProject(page, 'MR_PLD_ECU.adia', { ...base, projectName: 'UiKeys_Reference' });
    reference = await snapshotChrome(page);
    await ctx.close();
  }
  for (const c of CASES) {
    const { ctx, page } = await freshApp(VIEWPORT);
    await openProject(page, `${c.data.projectName}.adia`, c.data);
    results.set(c.name, await snapshotChrome(page));
    await ctx.close();
  }
}, 600_000);

afterAll(async () => { await stopApp(); }, 60_000);

describe('the project loader ignores UI / chrome settings in a project file', () => {
  for (const c of CASES) {
    describe(c.name, () => {
      it('theme, UI zoom and UI keys in localStorage are unchanged', () => {
        const r = results.get(c.name)!;
        expect(r.theme).toEqual(reference.theme);
        expect(r.rootStyle).toBe(reference.rootStyle);
        expect(uiStorage(r.localStorage)).toEqual(uiStorage(reference.localStorage));
      });

      it('no floating window is opened by the file', () => {
        expect(results.get(c.name)!.floatingWindows).toEqual(reference.floatingWindows);
      });

      it('the same toolbar controls exist at the same place', () => {
        const r = results.get(c.name)!;
        expect(r.controls.map(x => x.key).sort(), 'toolbar controls').toEqual(reference.controls.map(x => x.key).sort());
        const byKey = new Map(r.controls.map(x => [x.key, x.box]));
        for (const x of reference.controls) near(byKey.get(x.key), x.box, `control ${x.key}`);
        expect(r.features).toEqual(reference.features);
      });

      it('shell panels and rows are laid out as in the reference', () => {
        const r = results.get(c.name)!;
        for (const name of Object.keys(reference.panels)) near(r.panels[name], reference.panels[name], `panel ${name}`);
        expect(r.rows).toEqual(reference.rows);
      });
    });
  }
});
