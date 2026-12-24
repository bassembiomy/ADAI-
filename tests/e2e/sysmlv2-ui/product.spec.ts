// Customer paths through SysML v2 in the real app: native chart, simulation attachment, save and reload, CM, API.
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';
import { readFileSync, writeFileSync } from 'node:fs';

test.use({ storageState: { cookies: [], origins: [] } });
test.setTimeout(150_000);

async function start(page: Page) {
  await page.goto('/');
  await closeWelcome(page);
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
}
async function setText(page: Page, text: string) {
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(text);
  await page.getByTestId('v2-text-apply').click();
  await expect(page.getByTestId('v2-problems')).toContainText('0 errors');
}
const text = async (page: Page) => {
  await page.getByTestId('v2-model-tab').click();
  await page.getByTestId('v2-tab-text').click();
  return page.getByTestId('v2-text-editor').inputValue();
};
/** Saves with the app's own Save and returns the file it wrote. */
async function save(page: Page, path: string) {
  const download = page.waitForEvent('download');
  await page.getByTitle(/^Save/).first().click();
  await (await download).saveAs(path);
  return JSON.parse(readFileSync(path, 'utf8'));
}
async function open(page: Page, path: string) {
  await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(path);
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i);
}
async function runMatrix(page: Page) {
  await page.getByTestId('v2-model-tab').click();
  await page.getByTestId('v2-tab-matrix').click();
  await page.getByTestId('v2-matrix-run').click();
}
async function attach(page: Page, tool: string, signal: RegExp, measure: string, caseName: string) {
  await page.getByTestId('v2-tab-matrix').click();
  await page.getByTestId('v2-matrix-attach').click();
  await page.getByTestId('v2-wizard-tool').selectOption({ label: tool });
  const option = page.getByTestId('v2-wizard-signal').locator('option').filter({ hasText: signal }).first();
  await page.getByTestId('v2-wizard-signal').selectOption(await option.getAttribute('value') as string);
  await page.getByTestId('v2-wizard-measure').selectOption(measure);
  await page.getByTestId('v2-wizard-stop').fill('1');
  await page.getByTestId('v2-wizard-name').fill(caseName);
  await page.getByTestId('v2-wizard-confirm').click();
  await expect(page.getByRole('dialog', { name: 'Attach to simulation' })).toHaveCount(0);
}

const requirement = (limit: string) => `package P {
	private import ScalarValues::*;
	requirement <'R-9'> outReq { doc /* The output shall not exceed the limit. */ attribute level : Real; require constraint { ${limit} } }
}
`;

test('a v2 project offers no SysML v1 diagrams and the canvas keeps most of the window', async ({ page }) => {
  for (const [width, height, share] of [[1440, 900, 0.6], [1280, 800, 0.5]] as const) {
    await page.setViewportSize({ width, height });
    if (width === 1440) await start(page);
    await expect(page.getByTestId('v2-diagram')).toBeVisible();
    // The palette is a column beside the canvas: together they keep the share, folded away the canvas has it alone.
    const canvas = async () => (await page.locator('.v2-canvas').boundingBox())!.width;
    const palette = (await page.getByRole('navigation', { name: 'Palette' }).boundingBox())!.width;
    expect(((await canvas()) + palette) / width).toBeGreaterThanOrEqual(share);
    await page.getByTestId('v2-palette-toggle').click();
    await expect.poll(async () => (await canvas()) / width).toBeGreaterThanOrEqual(share);
    await page.getByTestId('v2-palette-toggle').click();
  }
  await expect(page.locator('#shell\\.variables, [aria-label="Variables"]')).toHaveCount(0);
  await expect(page.locator('.v2-dock').getByTestId('v2-inspector')).toBeVisible();
  await page.getByTitle('Open Workspace Asset Manager').click();
  await expect(page.getByText('State Machine', { exact: true }).last()).toBeVisible();
  for (const name of ['SysML BDD', 'SysML IBD', 'Requirements']) {
    await expect(page.getByRole('button', { name: new RegExp(`^.{0,3}${name}`) })).toHaveCount(0);
    await expect(page.getByText(`SysML Requirements specifications`)).toHaveCount(0);
  }
});

test('a chart drawn in the native editor becomes state def text, generates C/H and can be verified', async ({ page }, info) => {
  await start(page);
  await setText(page, requirement('level >= 1.0'));
  await page.getByTestId('v2-tab-diagram').click();
  await page.getByTestId('v2-create-stateDef').click();
  await page.getByTestId('v2-create-name').fill('Controller');
  await page.getByTestId('v2-create-confirm').click();
  await page.getByTestId('v2-explorer').getByText('Controller', { exact: true }).dblclick();
  await page.getByTestId('v2-choose-diagram').getByRole('menuitem', { name: /simulation and code/i }).click();
  const canvas = page.getByTestId('statemachine-canvas');
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width * 0.25, box.y + box.height * 0.45);
  await page.mouse.dblclick(box.x + box.width * 0.65, box.y + box.height * 0.45);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.mouse.click(box.x + box.width * 0.25 + 30, box.y + box.height * 0.45 + 20);
  await page.mouse.click(box.x + box.width * 0.65 + 30, box.y + box.height * 0.45 + 20);
  await page.waitForTimeout(1500);

  await page.getByRole('button', { name: /generate c/i }).first().click();
  await expect(page.getByRole('button', { name: 'production/sm_core.c' })).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  const close = page.getByRole('button', { name: /^(close|✕)$/i }).last();
  if (await close.isVisible().catch(() => false)) await close.click();

  await page.getByTestId('v2-model-tab').click();
  await expect.poll(() => text(page), { timeout: 20_000 }).toContain('// ADIA native chart: begin');
  const written = await text(page);
  expect(written.match(/\bstate (?!def)[\w']+/g)!.length).toBeGreaterThanOrEqual(2);
  expect(written).toMatch(/transition( \w+)? first [\w']+[\s\S]*then [\w']+/);
  await expect(page.getByTestId('v2-problems')).toContainText('0 errors');

  await attach(page, 'ADIA State Machine', /^state /, 'max', 'ChartTest');
  await runMatrix(page);
  await expect(page.getByTestId('v2-verdict-R-9')).toHaveText(/true/i);

  const path = info.outputPath('chart.adia');
  const saved = await save(page, path);
  await page.reload();
  await closeWelcome(page);
  await open(page, path);
  await expect.poll(() => text(page)).toContain('ChartTest');
  const again = await save(page, info.outputPath('chart-again.adia'));
  expect(again.sysmlV2.files).toEqual(saved.sysmlV2.files);
  expect(again.sysmlV2.stateMachines).toEqual(saved.sysmlV2.stateMachines);
});

test('a requirement attached to an X-Bridges signal follows the gain', async ({ page }, info) => {
  await start(page);
  await setText(page, requirement('level <= 20.0'));
  const path = info.outputPath('plant.adia');
  const project = await save(page, path);
  const block = (id: string, type: string, params: object, x: number, inputs: string[], outputs: string[]) => ({
    id, type: 'xblock', position: { x, y: 200 },
    data: {
      id, type, label: id, params,
      inputs: inputs.map(port => ({ id: port, name: port, type: 'input' })), outputs: outputs.map(port => ({ id: port, name: port, type: 'output' })),
    },
  });
  project.globalXBridgesNodes = [block('source', 'Constant', { value: 5 }, 100, [], ['out']), block('amp', 'GAIN', { gain: 2 }, 400, ['u'], ['y'])];
  project.globalXBridgesEdges = [{ id: 'e1', source: 'source', sourceHandle: 'out', target: 'amp', targetHandle: 'u' }];
  delete project.workspaceFiles;
  writeFileSync(path, JSON.stringify(project));
  await open(page, path);
  await expect(page.getByTestId('v2-problems')).toContainText('0 errors');

  await attach(page, 'X-Bridges', /amp \. y/, 'final', 'GainTest');
  await runMatrix(page);
  await expect(page.getByTestId('v2-verdict-R-9')).toHaveText(/^true$/i);

  await page.getByRole('tab', { name: /Main X-Bridges/ }).click();
  await page.locator('.react-flow__node[data-id="amp"]').dblclick();
  const gain = page.getByRole('textbox', { name: 'gain', exact: true });
  await gain.fill('10');
  await gain.press('Enter');
  await page.waitForTimeout(1500);
  await page.getByTestId('v2-model-tab').click();
  await page.getByTestId('v2-tab-matrix').click();
  await expect(page.getByTestId('v2-matrix-stale')).toBeVisible();
  await runMatrix(page);
  await expect(page.getByTestId('v2-verdict-R-9')).toHaveText(/^false$/i);
});

test('commit, branch, merge conflict, layouts and history survive save and reload', async ({ page }, info) => {
  await start(page);
  const model = (mass: number) => `package P {
	private import ScalarValues::*;
	part def Car { attribute mass : Real = ${mass}.0; }
	view fleet : StandardViewDefinitions::GeneralView { expose Car; }
}
`;
  await setText(page, model(100));
  await page.getByTestId('v2-tab-diagram').click();
  await page.getByTestId('v2-view-select').selectOption({ label: 'fleet : General View' });
  const node = page.getByTestId('v2-diagram').locator('.react-flow__node').filter({ hasText: 'Car' });
  const at = (await node.boundingBox())!;
  await page.mouse.move(at.x + 40, at.y + 15);
  await page.mouse.down();
  await page.mouse.move(at.x + 160, at.y + 115, { steps: 8 });
  await page.mouse.up();

  await page.getByTestId('v2-tab-cm').click();
  await page.getByTestId('v2-cm-name').fill('Fleet');
  await page.getByTestId('v2-cm-create').click();
  await page.getByTestId('v2-cm-branch-name').fill('heavy');
  await page.getByTestId('v2-cm-branch-create').click();
  await expect(page.getByTestId('v2-cm-branch').locator('option')).toHaveCount(2);
  const commit = async (message: string, mass: number) => {
    await setText(page, model(mass));
    await page.getByTestId('v2-tab-cm').click();
    await page.getByTestId('v2-cm-description').fill(message);
    await page.getByTestId('v2-cm-commit').click();
    await expect(page.getByTestId('v2-cm-history')).toContainText(message);
  };
  await commit('heavier', 200);
  await page.getByTestId('v2-cm-branch').selectOption({ label: 'main' });
  await commit('lighter', 50);
  await page.getByTestId('v2-cm-merge-source').selectOption({ index: 1 });
  await page.getByTestId('v2-cm-merge').click();
  await expect(page.getByTestId('v2-cm-conflicts')).toContainText('mass');

  const path = info.outputPath('fleet.adia');
  const saved = await save(page, path);
  expect(Object.keys(saved.sysmlV2.layouts)).toHaveLength(1);
  await page.reload();
  await closeWelcome(page);
  await open(page, path);
  await page.getByTestId('v2-model-tab').click();
  await page.getByTestId('v2-tab-cm').click();
  for (const message of ['Initial version', 'heavier', 'lighter']) await expect(page.getByTestId('v2-cm-history')).toContainText(message);
  const again = await save(page, info.outputPath('fleet-again.adia'));
  expect(again.sysmlV2.files).toEqual(saved.sysmlV2.files);
  expect(again.sysmlV2.layouts).toEqual(saved.sysmlV2.layouts);
});

test('external access serves the API with its own token until it is switched off', async ({ page }) => {
  await start(page);
  await page.getByTestId('v2-tab-cm').click();
  await page.getByTestId('v2-external-enable').click();
  const token = (await page.getByTestId('v2-external-token').textContent())!;
  const base = new URL((await page.getByTestId('v2-external-address').textContent())!).origin;
  const get = () => fetch(`${base}/projects`, { headers: { authorization: `Bearer ${token}` } });
  expect((await get()).status).toBe(200);
  expect((await fetch(`${base}/projects`)).status).toBe(401);
  await page.getByTestId('v2-external-disable').click();
  await expect(page.getByTestId('v2-external-status')).toHaveText('Off');
  await expect.poll(() => get().then(() => 'open', () => 'closed')).toBe('closed');
});

test('a requirement attached to a V-Lab signal is decided by the V-Lab run', async ({ page }, info) => {
  await start(page);
  await setText(page, requirement('level >= 1.0'));
  const path = info.outputPath('vlab.adia');
  const project = await save(page, path);
  const block = (id: string, type: string, params: object, x: number) => ({ id, type: 'default', position: { x, y: 200 }, data: { id, type, label: id, params } });
  project.vlabNodes = [block('two', 'ps_constant', { value: 2 }, 100), block('total', 'ps_integrator', {}, 400)];
  project.vlabEdges = [{ id: 'e1', source: 'two', sourceHandle: 'y_s', target: 'total', targetHandle: 'u_t' }];
  delete project.workspaceFiles;
  writeFileSync(path, JSON.stringify(project));
  await open(page, path);
  await expect(page.getByTestId('v2-problems')).toContainText('0 errors');

  await attach(page, 'V-Lab', /total \. y/, 'max', 'BenchTest');
  await runMatrix(page);
  await expect(page.getByTestId('v2-verdict-R-9')).toHaveText(/^true$/i);
  // A stricter limit makes the run stale: no verdict is shown for it until it is run again.
  await page.getByTestId('v2-tab-text').click();
  const model = await page.getByTestId('v2-text-editor').inputValue();
  await setText(page, model.replace('level >= 1.0', 'level >= 5.0'));
  await page.getByTestId('v2-tab-matrix').click();
  await expect(page.getByTestId('v2-verdict-R-9')).toHaveText(/^stale$/i);
  await runMatrix(page);
  await expect(page.getByTestId('v2-verdict-R-9')).toHaveText(/^false$/i);
});

test('unapplied editor text is kept, marked and asked about before saving', async ({ page }) => {
  await start(page);
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill('package Typed {}');
  await page.getByTestId('v2-tab-matrix').click();
  await page.getByTestId('v2-tab-text').click();
  await expect(page.getByTestId('v2-text-editor')).toHaveValue('package Typed {}');
  await expect(page.getByRole('button', { name: /model\.sysml \(unapplied\)/ })).toBeVisible();
  const asked: string[] = [];
  page.once('dialog', dialog => { asked.push(dialog.message()); void dialog.dismiss(); });
  await page.getByTitle(/^Save/).first().click();
  await expect.poll(() => asked.join()).toContain('has not been applied');
});

test('edges drawn on screen stay off other symbols', async ({ page }) => {
  await start(page);
  await setText(page, `package P {
	port def Power;
	part def Pack { port out1 : Power; port spare : Power; }
	part def Engine { port inp : Power; port shaft : Power; }
	part def Wheel { port hub : Power; }
	part vehicle {
		part pack : Pack;
		part engine : Engine;
		part wheel : Wheel;
		connect pack.out1 to engine.inp;
		connect engine.shaft to wheel.hub;
		connect pack.spare to wheel.hub;
	}
	view inside : StandardViewDefinitions::InterconnectionView { expose vehicle; }
}
`);
  await page.getByTestId('v2-tab-diagram').click();
  await page.getByTestId('v2-view-select').selectOption({ label: 'inside : Interconnection View' });
  const crossings = () => page.evaluate(() => {
    const parts = [...document.querySelectorAll('.v2-canvas .v2-node[data-shape="usage"], .v2-canvas .v2-port em')].map(node => node.getBoundingClientRect());
    const paths = [...document.querySelectorAll<SVGPathElement>('.v2-canvas .react-flow__edge path.react-flow__edge-path')];
    let inside = 0;
    for (const path of paths) {
      const matrix = path.getScreenCTM()!;
      const length = path.getTotalLength();
      for (let at = 0; at <= length; at += 3) {
        const p = path.getPointAtLength(at).matrixTransform(matrix);
        if (parts.some(box => p.x > box.left + 2 && p.x < box.right - 2 && p.y > box.top + 2 && p.y < box.bottom - 2)) inside++;
      }
    }
    // Laid-out edges are straight runs; the fallback before the layout answers has rounded corners.
    return { edges: paths.filter(path => !/[QC]/.test(path.getAttribute('d')!)).length, inside };
  });
  await expect.poll(crossings, { timeout: 20_000 }).toEqual({ edges: 3, inside: 0 });
});

test('an analysis case made in the GUI shows its result value', async ({ page }) => {
  await start(page);
  await page.getByTestId('v2-create-analysisDef').click();
  await page.getByTestId('v2-create-name').fill('TotalMass');
  await page.getByTestId('v2-create-confirm').click();
  await page.getByTestId('v2-explorer').getByText('TotalMass', { exact: true }).click();
  await page.getByTestId('v2-case-expression').fill('1200.0 + 300.0');
  await page.getByTestId('v2-case-set').click();
  await expect(page.getByTestId('v2-case-result')).toHaveText('1500');
  await expect(page.getByTestId('v2-problems')).toContainText('0 errors');
});

test('the inspector and explorer are there after visiting the X-Bridges and V-Lab canvases', async ({ page }) => {
  await start(page);
  await setText(page, 'package M {\n\tpart def Pack;\n}\n');
  for (const canvas of [/Main X-Bridges/, /Main V-Lab/]) {
    await page.getByRole('tab', { name: canvas }).click();
    await page.getByTestId('v2-model-tab').click();
    await expect(page.getByTestId('v2-explorer')).toBeVisible();
    await page.getByTestId('v2-explorer').getByText('Pack', { exact: true }).click();
    await expect(page.locator('.v2-dock').getByTestId('v2-inspector')).toBeVisible();
    // The canvas behind the model takes no keys.
    await page.getByTestId('v2-tab-diagram').click();
    await page.keyboard.press('Delete');
  }
});

test('a verification run goes on while another tab or workspace is shown', async ({ page }, info) => {
  await start(page);
  await setText(page, requirement('level <= 100.0'));
  const path = info.outputPath('long.adia');
  const project = await save(page, path);
  const block = (id: string, type: string, params: object, x: number) => ({ id, type: 'default', position: { x, y: 200 }, data: { id, type, label: id, params } });
  // Two switchings a fifth of a millisecond apart make the run take thousands of steps.
  project.vlabNodes = [block('a', 'ps_step', { time: 0.5 }, 100), block('b', 'ps_step', { time: 0.5002 }, 100), block('total', 'ps_add', {}, 400)];
  project.vlabEdges = [
    { id: 'e1', source: 'a', sourceHandle: 'y_s', target: 'total', targetHandle: 'u1_t' },
    { id: 'e2', source: 'b', sourceHandle: 'y_s', target: 'total', targetHandle: 'u2_t' },
  ];
  delete project.workspaceFiles;
  writeFileSync(path, JSON.stringify(project));
  await open(page, path);
  await attach(page, 'V-Lab', /total \. y/, 'max', 'LongTest');
  await page.getByTestId('v2-matrix-run').click();
  await expect(page.getByTestId('v2-matrix-cancel')).toBeVisible();
  await page.getByTestId('v2-tab-text').click();
  await page.getByRole('tab', { name: /Main V-Lab/ }).click();
  await page.getByTestId('v2-model-tab').click();
  await page.getByTestId('v2-tab-matrix').click();
  await expect(page.getByTestId('v2-matrix-cancel')).toBeVisible();
  await expect(page.getByTestId('v2-verdict-R-9')).toHaveText(/^true$/i, { timeout: 90_000 });
});

test('undo and redo keys work after a tree delete and after a click on the canvas', async ({ page }) => {
  await start(page);
  await setText(page, 'package M {\n\tpart def Pack;\n}\n');
  await page.getByTestId('v2-tab-diagram').click();
  const pack = page.getByTestId('v2-explorer').getByText('Pack', { exact: true });
  await pack.click();
  await page.getByRole('tree', { name: 'Model' }).press('Delete');
  await expect(pack).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(pack).toBeVisible();
  await page.keyboard.press('Control+y');
  await expect(pack).toHaveCount(0);
  // The pane keeps no focus: the keys arrive at the page itself.
  await page.locator('.v2-canvas, [data-testid="v2-diagram"]').first().click({ position: { x: 5, y: 5 } });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect(pack).toBeVisible();
  await page.keyboard.press('Control+Shift+Z');
  await expect(pack).toHaveCount(0);
});
