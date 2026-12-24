// A part linked to a design in the real BasicCAD (https://basiccad.xyz), from Verification Matrix. Needs the internet and
// ADIA_BASICCAD_BROWSER, the full path of Chrome, Edge or Chromium (and ADIA_BROWSER_ARGS where the machine needs it).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

const browser = process.env.ADIA_BASICCAD_BROWSER;
test.skip(!browser, 'ADIA_BASICCAD_BROWSER is not set');
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 }, actionTimeout: 15_000 });
test.setTimeout(240_000);

/** A plate of 100 x 50 mm, 2.7 g/cm³: 13.5 g for each mm of thickness. */
const plate = (thickness: number) => {
  const at = { x: 0, y: 0, z: 0 }; const x = { x: 1, y: 0, z: 0 }; const z = { x: 0, y: 0, z: 1 };
  const corners = [[0, 0], [100, 0], [100, 50], [0, 50]];
  const map = (e: unknown[]) => ({ __t: 'Map', e });
  const entities = [...corners.map(([px, py], i) => [`p${i}`, { id: `p${i}`, type: 'point', x: px, y: py, isConstruction: false, fixed: false }]),
    ...corners.map((_, i) => [`l${i}`, { id: `l${i}`, type: 'line', startPointId: `p${i}`, endPointId: `p${(i + 1) % 4}`, isConstruction: false }])];
  return JSON.stringify({ magic: 'BROWSER-CAD', version: '1.0.0', formatVersion: 1, document: {
    id: 'adia-plate', type: 'part', name: 'Plate', units: 'mm', formatVersion: 1, massProps: { materialKey: 'al', customDensity: 1 }, variables: [{ name: 'thickness', expression: String(thickness) }],
    originPlanes: { xy: { origin: at, normal: z, xDir: x } },
    sketches: map([['s1', { id: 's1', name: 'Sketch1', plane: { origin: at, normal: z, xDir: x }, entities: map(entities), constraints: map([]), dimensions: map([]), closed: true }]]),
    featureTree: [{ id: 'f1', type: 'extrudeBoss', name: 'Plate', params: { sketchId: 's1', depth: 20, endCondition: 'blind', selectedRegions: [0] }, paramExprs: { depth: 'thickness' }, suppressed: false }],
  } });
};
const tool = (page: Page, payload: object) => page.evaluate(async body => (await fetch('/sysmlv2-tools', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})).json(), payload);

let dir: string;
test.beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'adia-basiccad-')); });
test.afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

test('a requirement is judged on the mass BasicCAD computes, again after the file changed', async ({ page }) => {
  const file = path.join(dir, 'plate.cadjson');
  writeFileSync(file, plate(20));
  await page.goto('/');
  await closeWelcome(page);
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  expect((await tool(page, { action: 'setTool', name: 'BasicCAD', path: browser })).ok).toBe(true);
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(`package M {
	private import ISQ::*;
	private import SI::*;
	part def Plate { attribute mass : MassValue; }
	part plate : Plate;
	requirement <'R-1'> massReq { doc /* At most 300 g. */ subject p : Plate; require constraint { p.mass <= 0.3 [kg] } }
	satisfy massReq by plate;
}
`);
  await page.getByTestId('v2-text-apply').click();
  await expect(page.getByTestId('v2-text-apply')).toBeDisabled();

  await page.getByTestId('v2-tab-matrix').click();
  await page.getByTestId('v2-design-link').click();
  const part = page.getByTestId('v2-design-element');
  await part.selectOption((await part.locator('option').filter({ hasText: /\bplate\b/ }).first().getAttribute('value'))!);
  await page.getByTestId('v2-design-tool').selectOption({ label: 'BasicCAD' });
  await page.getByTestId('v2-design-uri').fill(file);
  await page.getByTestId('v2-design-read').click();
  await expect(page.getByTestId('v2-design-values')).toContainText('thickness = 20', { timeout: 60_000 });
  await expect(page.getByTestId('v2-design-values')).toContainText('Mass = computed when checked, in kg');
  await page.getByTestId('v2-design-map-mass').selectOption('Mass');
  if (process.env.ADIA_SHOTS) await page.screenshot({ path: path.join(process.env.ADIA_SHOTS, 'basiccad-dialog.png') });
  // Allowed to change the file: that its results cannot be stored there is no error.
  await page.getByTestId('v2-design-change').check();
  await page.getByTestId('v2-design-confirm').click();
  await expect(page.getByTestId('v2-design-confirm')).toHaveCount(0, { timeout: 60_000 });
  const verdict = page.getByTestId('v2-verdict-R-1');
  await expect(verdict).toHaveText('TRUE', { timeout: 90_000 });
  await page.getByTestId('v2-explorer').getByRole('treeitem').filter({ has: page.locator('.v2-row-name', { hasText: /^plate$/ }) }).first().click();
  await expect(page.getByTestId('v2-inspector')).toContainText('0.27 kg');
  await page.waitForTimeout(3000);
  await expect(page.getByText(/could not be written/)).toHaveCount(0);
  expect(readFileSync(file, 'utf8')).toBe(plate(20));
  if (process.env.ADIA_SHOTS) await page.screenshot({ path: path.join(process.env.ADIA_SHOTS, 'basiccad.png') });

  // The designer downloads a thicker plate over the file: 0.405 kg.
  writeFileSync(file, plate(30));
  await expect(verdict).toHaveText('FALSE', { timeout: 90_000 });
});
