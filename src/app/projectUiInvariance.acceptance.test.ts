/**
 * Acceptance tests (planner-owned): a project file never changes the app's chrome.
 *
 * User requirement: "make sure that the UI will never change again according to a project file."
 * The header / toolbar, the set and position of its fixed controls, the shell panels and their layout must be the same
 * after opening any project as in the fresh app. Values inside fields (tick rate, project name, event list) may
 * change; the size and position of the chrome may not. The simulation event control is project-agnostic chrome: it
 * exists with a fixed width whether the project has 0 or 80 events.
 *
 * Runs the real app (Vite dev server on a free port + Chromium) and opens each project through the app's Open input.
 * Executors must not edit this file; if a check looks wrong, stop and report.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readdirSync, writeFileSync } from 'node:fs';
import { listChartSimulationEvents } from '../components/statemachine/simulationEventQueue';
import { deserializeSysmlRepository } from '../engine/sysml/persistence';
import {
  ROOT, buildStressProject, freshApp, openProject, readProject, snapshotChrome, startApp, stopApp,
  type Box, type ChromeSnapshot,
} from './projectUiInvariance.harness';

const VIEWPORTS = [{ width: 1900, height: 1100 }, { width: 1280, height: 800 }];
const TOL = 1;

const mrPld = readdirSync(ROOT).filter(f => /^MR_PLD_.*\.adia$/.test(f)).sort();
const stress = buildStressProject();
const PROJECTS: Array<{ name: string; data: Record<string, unknown> }> = [
  { name: 'SM250_Scenario.adia', data: readProject('SM250_Scenario.adia') },
  ...mrPld.map(f => ({ name: f, data: readProject(f) })),
  { name: 'STRESS_SM250.adia', data: stress },
];

const fresh = new Map<number, ChromeSnapshot>();
const loaded = new Map<string, ChromeSnapshot>();
const keyOf = (project: string, width: number) => `${project}@${width}`;

const near = (a: Box | null | undefined, b: Box | null | undefined, what: string) => {
  expect(a, `${what} present`).toBeTruthy();
  expect(b, `${what} present (fresh)`).toBeTruthy();
  for (const k of ['x', 'y', 'width', 'height'] as const) {
    expect(Math.abs(a![k] - b![k]), `${what}.${k}: loaded ${a![k].toFixed(1)} vs fresh ${b![k].toFixed(1)}`).toBeLessThanOrEqual(TOL);
  }
};
const inViewport = (b: Box, vp: { width: number; height: number }, what: string) => {
  expect(b.x, `${what} left edge in viewport`).toBeGreaterThanOrEqual(-TOL);
  expect(b.y, `${what} top edge in viewport`).toBeGreaterThanOrEqual(-TOL);
  expect(b.x + b.width, `${what} right edge (${(b.x + b.width).toFixed(0)}) in viewport ${vp.width}`).toBeLessThanOrEqual(vp.width + TOL);
  expect(b.y + b.height, `${what} bottom edge in viewport`).toBeLessThanOrEqual(vp.height + TOL);
  expect(b.width, `${what} visible width`).toBeGreaterThan(0);
};

beforeAll(async () => {
  await startApp();
  for (const vp of VIEWPORTS) {
    const { ctx, page } = await freshApp(vp);
    fresh.set(vp.width, await snapshotChrome(page));
    await ctx.close();
    for (const p of PROJECTS) {
      const { ctx: c, page: pg } = await freshApp(vp);
      await openProject(pg, p.name, p.data);
      loaded.set(keyOf(p.name, vp.width), await snapshotChrome(pg));
      await c.close();
    }
  }
  // Diagnostics: UI_INVARIANCE_DUMP=<file.json> writes every snapshot for inspection.
  if (process.env.UI_INVARIANCE_DUMP) {
    writeFileSync(process.env.UI_INVARIANCE_DUMP, JSON.stringify({ fresh: Object.fromEntries(fresh), loaded: Object.fromEntries(loaded) }, null, 1));
  }
}, 900_000);

afterAll(async () => { await stopApp(); }, 60_000);

describe('STRESS project really stresses the chrome', () => {
  it('has 80+ simulation events and very long names', () => {
    const repo = deserializeSysmlRepository((stress as any).sysmlRepository) as any;
    const signalNames = new Map<string, string>();
    for (const [id, def] of Object.entries<any>(repo.definitions ?? {})) if (def?.kind === 'signal') signalNames.set(id, def.name);
    const events = listChartSimulationEvents(stress, { signalNames });
    expect(events.length).toBeGreaterThanOrEqual(80);
    expect(Math.max(...events.map(e => e.sourceName.length))).toBeGreaterThan(60);
  });
});

describe('fresh app chrome (baseline)', () => {
  for (const vp of VIEWPORTS) {
    // UI-C TIGHTENED (planner, 2026-12-14): the relaxation of 2026-12-13 (fresh header wider than the viewport, project
    // checks compared only against the fresh app) is removed. The fresh app header must fit and every fixed control
    // must be fully inside the viewport; see toolbarFits.acceptance.test.ts and the brief "UI-C toolbar fits".
    it(`@${vp.width}x${vp.height}: [UI-C] the fresh header does not overflow (scrollWidth <= clientWidth)`, () => {
      const f = fresh.get(vp.width)!;
      expect(f.header, 'header').toBeTruthy();
      expect(f.header!.scrollWidth, `fresh header scrollWidth ${f.header!.scrollWidth} vs clientWidth ${f.header!.clientWidth}`).toBeLessThanOrEqual(f.header!.clientWidth);
      expect(f.header!.box.x + f.header!.box.width, 'fresh header right edge').toBeLessThanOrEqual(vp.width + TOL);
    });

    it(`@${vp.width}x${vp.height}: [UI-C] every fixed control of the fresh app is fully inside the viewport`, () => {
      const f = fresh.get(vp.width)!;
      const outside = f.controls.filter(c => !(c.box.x >= -TOL && c.box.y >= -TOL && c.box.x + c.box.width <= vp.width + TOL
        && c.box.y + c.box.height <= vp.height + TOL && c.box.width > 0)).map(c => `${c.key}: x=${c.box.x.toFixed(0)} w=${c.box.width.toFixed(0)}`);
      expect(outside, 'fresh header controls outside the viewport').toEqual([]);
    });
    // END UI-C TIGHTENED

    it(`@${vp.width}x${vp.height}: every fixed control is present in the fresh app`, () => {
      const f = fresh.get(vp.width)!;
      expect(f.header, 'header').toBeTruthy();
      expect(f.controls.length, 'fixed controls found').toBeGreaterThan(15);
      for (const k of ['app-validate|Check for errors', 'app-generate-code|Generate C/H Embedded Code', 'app-save|Save ADIA project (.adia)',
        'app-open|Open ADIA project (.adia)', 'app-simulation-run|Start', 'app-simulation-step|Step single cycle',
        'app-simulation-reset|Reset simulation', 'app-help-open|Help for this workspace (F1)']) {
        expect(f.controls.map(c => c.key), `fresh control ${k}`).toContain(k);
      }
    });

    it(`@${vp.width}x${vp.height}: the simulation event control exists with a fixed width when no project is open`, () => {
      const f = fresh.get(vp.width)!;
      const ev = f.controls.filter(c => c.feature === 'app-simulation-events');
      expect(ev.map(c => c.key).sort(), 'event select + Raise button in the fresh app').toEqual(['app-simulation-events|button', 'app-simulation-events|select']);
    });
  }
});

describe('opening a project never changes the chrome', () => {
  for (const vp of VIEWPORTS) {
    for (const p of PROJECTS) {
      describe(`${p.name} @${vp.width}x${vp.height}`, () => {
        const get = () => ({ f: fresh.get(vp.width)!, l: loaded.get(keyOf(p.name, vp.width))! });

        it('(a) header / toolbar is exactly as wide as in the fresh app', () => {
          const { f, l } = get();
          expect(Math.abs(l.header!.scrollWidth - f.header!.scrollWidth), `header scrollWidth loaded ${l.header!.scrollWidth} vs fresh ${f.header!.scrollWidth}`).toBeLessThanOrEqual(TOL);
          near(l.header!.box, get().f.header!.box, 'header');
        });

        it('(b) every fixed control of the fresh app is present, fully in the viewport and at the same place', () => {
          const { f, l } = get();
          const byKey = new Map(l.controls.map(c => [c.key, c.box]));
          const moved: string[] = [];
          for (const c of f.controls) {
            const b = byKey.get(c.key);
            expect(b, `control ${c.key} present after load`).toBeTruthy();
            // UI-C TIGHTENED (2026-12-14): unconditional again (was: only when the fresh control itself was in the viewport).
            inViewport(b!, vp, c.key);
            if ((['x', 'y', 'width', 'height'] as const).some(k => Math.abs(b![k] - c.box[k]) > TOL)) {
              moved.push(`${c.key}: x ${c.box.x.toFixed(0)}->${b!.x.toFixed(0)} w ${c.box.width.toFixed(0)}->${b!.width.toFixed(0)}`);
            }
          }
          expect(moved, 'controls that moved or resized').toEqual([]);
        });

        it('(b) header groups (incl. the status group S:/V:/T:) keep their fresh size and position', () => {
          const { f, l } = get();
          expect(l.groups.length).toBe(f.groups.length);
          f.groups.forEach((g, i) => near(l.groups[i], g, `header group ${i}`));
        });

        it('(c) no new top-level chrome appears; the event control exists with a fixed width', () => {
          const { f, l } = get();
          expect(l.features, 'header data-help-feature ids').toEqual(f.features);
          const fKeys = f.controls.map(c => c.key).sort();
          const lKeys = l.controls.map(c => c.key).sort();
          expect(lKeys, 'header controls').toEqual(fKeys);
          const ev = l.controls.filter(c => c.feature === 'app-simulation-events');
          expect(ev.length, 'event select + Raise').toBe(2);
          const fev = f.controls.filter(c => c.feature === 'app-simulation-events');
          ev.forEach((c, i) => near(c.box, fev[i]?.box, `event control ${c.key}`));
          expect(l.rows, 'rows between header and main area').toEqual(f.rows);
          expect(l.floatingWindows, 'floating windows').toEqual(f.floatingWindows);
        });

        it('(d) shell panel layout equals the fresh app', () => {
          const { f, l } = get();
          for (const name of Object.keys(f.panels)) near(l.panels[name], f.panels[name], `panel ${name}`);
          expect(l.theme).toEqual(f.theme);
          expect(l.rootStyle).toBe(f.rootStyle);
        });
      });
    }
  }
});
