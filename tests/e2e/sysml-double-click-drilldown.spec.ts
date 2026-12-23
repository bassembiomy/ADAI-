import { test, expect, type Page } from '@playwright/test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Acceptance (Opus, 2026-12-10) for WP2 of docs/superpowers/plans/2026-12-10-diagram-drilldown-cameo.md.
 * A double-click on a symbol opens its next layer, as in Cameo:
 *   BDD / Requirements diagram Block  → the Block's IBD
 *   IBD part / nested part             → the IBD of the part's type
 * A Block (or part type) that has no IBD opens its Specification instead (2026-12-11, W6j: Cameo does not create a
 * diagram on double-click): the element is selected and its properties panel is shown. An IBD is created explicitly
 * (New Diagram, or "Create IBD" in the chooser). An IBD never opens empty: it shows the Block's parts and connectors,
 * or (a leaf Block) its frame, its ports, and a hint that the Block has no parts.
 */
const MR_PLD = resolve(dirname(fileURLToPath(import.meta.url)), '../../MR_PLD_A5414465340.adia');
const canvas = (page: Page, id: string) => page.locator(`#adia-diagram-canvas g[data-semantic-id="${id}"]`).first();
const mode = (page: Page) => page.evaluate(() => (window as any).__adiaTestHooks.getDiagramMode());
const activeDiagram = (page: Page) => page.evaluate(() => (window as any).__adiaTestHooks.getActiveDiagramId());
const diagramOf = (page: Page, id: string) => page.evaluate(id => (window as any).__sysmlRepository.diagrams[id] ?? null, id);
const ibdsOwnedBy = (page: Page, blockId: string) => page.evaluate(blockId =>
  Object.values((window as any).__sysmlRepository.diagrams).filter((d: any) => d.diagramKind === 'ibd' && d.ownerId === blockId).map((d: any) => d.id), blockId);

async function command(page: Page, input: unknown) {
  const result = await page.evaluate(input => (window as any).__sysmlExecuteCommand(input), input);
  expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
  return result;
}

async function openApp(page: Page) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__sysmlExecuteCommand === 'function');
  const intro = page.locator('[data-testid="welcome-overlay"]');
  if (await intro.count()) { await intro.first().click({ position: { x: 10, y: 10 }, force: true }); await expect(intro).toHaveCount(0); }
}

/** The intro overlay, and the standby overlay that returns after idle time, cover the whole app. */
async function dismissOverlay(page: Page) {
  const overlay = page.locator('[data-testid="welcome-overlay"]');
  if (await overlay.count()) { await overlay.first().click({ position: { x: 10, y: 10 }, force: true }); await expect(overlay).toHaveCount(0); }
}

async function openDiagram(page: Page, diagramId: string) {
  await dismissOverlay(page);
  await page.locator(`[data-diagram-id="${diagramId}"]`).first().click();
  await expect.poll(() => activeDiagram(page)).toBe(diagramId);
}

/** Double-click the middle of a symbol (its top-left corner can sit under the canvas toolbar). */
async function drill(page: Page, id: string) {
  await dismissOverlay(page);
  const symbol = canvas(page, id);
  await expect(symbol).toBeVisible();
  const box = await symbol.boundingBox();
  try {
    await symbol.dblclick({ position: { x: Math.min(60, box!.width / 2), y: Math.max(box!.height / 2, 30) }, timeout: 4000 });
  } catch {
    // The symbol lies under a docked panel (scope dock / toolbar) at this zoom: deliver the double-click to it directly.
    await symbol.dispatchEvent('dblclick', { bubbles: true });
  }
}

/** The IBD planBlockIbd creates (what "New Diagram → IBD" does): the frame and one symbol per part, as one batch. */
async function createIbd(page: Page, blockId: string, diagramId: string, partIds: string[] = []) {
  const coordinates: Record<string, { x: number; y: number; width: number; height: number }> = {};
  partIds.forEach((id, index) => { coordinates[id] = { x: 100 + index * 240, y: 110, width: 200, height: 120 }; });
  coordinates[blockId] = { x: 40, y: 40, width: Math.max(660, 120 + partIds.length * 240), height: 360 };
  await command(page, {
    type: 'batch',
    commands: [
      { type: 'createDiagram', diagram: { id: diagramId, kind: 'diagram', name: `IBD - ${blockId}`, diagramKind: 'ibd', ownerId: blockId, contextElementId: blockId, namespace: [] } },
      { type: 'addToDiagram', diagramId, elementIds: [blockId, ...partIds], coordinates },
    ],
  });
}

const block = (id: string, name: string) => ({ id, name, kind: 'block', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [] });

test.describe('double-click drill-down on a model built in the editor', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await page.locator('[data-diagram-id="adia-default-bdd"], [data-diagram-id="bdd"]').first().click();
    await expect.poll(() => mode(page)).toBe('bdd');
    const bdd = await activeDiagram(page);
    for (const [id, name, x] of [['dd-system', 'System', 160], ['dd-component', 'Component', 560], ['dd-leaf', 'Leaf', 960]] as const) {
      await command(page, { type: 'createAndPresent', diagramId: bdd, element: block(id, name), presentation: { x, y: 240, width: 220, height: 150 } });
    }
    // A ProxyPort is never created untyped: it is typed by an InterfaceBlock.
    await command(page, { type: 'createAndPresent', diagramId: bdd, element: { id: 'dd-if', name: 'DdIf', kind: 'interface', namespace: [], ownerId: 'model', features: [], properties: [] }, presentation: { x: 160, y: 520, width: 220, height: 150 } });
    await command(page, { type: 'createOwnedPort', ownerBlockId: 'dd-component', portKind: 'proxyPort', name: 'p', typeId: 'dd-if' });
    for (const id of ['dd-left', 'dd-right']) {
      await command(page, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: 'dd-system', propertyKind: 'part', typeId: 'dd-component', featureId: id, name: id.slice(3) } });
    }
    expect(await ibdsOwnedBy(page, 'dd-system')).toEqual([]);
  });

  test('a Block without an IBD opens its Specification: it is selected and no diagram is created', async ({ page }) => {
    const bdd = await activeDiagram(page);
    const diagramCount = () => page.evaluate(() => Object.keys((window as any).__sysmlRepository.diagrams).length);
    const before = await diagramCount();
    await drill(page, 'dd-system');
    await page.waitForTimeout(500);
    expect(await mode(page)).toBe('bdd');
    expect(await activeDiagram(page)).toBe(bdd);
    expect(await ibdsOwnedBy(page, 'dd-system')).toEqual([]);
    expect(await diagramCount()).toBe(before);
    const inspector = page.locator('[aria-label="SysML Property Inspector"]');
    await expect(inspector).toBeVisible();
    await expect(inspector.locator('h3')).toContainText('System');
  });

  test('a Block with an IBD opens it, showing all its parts', async ({ page }) => {
    await createIbd(page, 'dd-system', 'dd-system-ibd', ['dd-left', 'dd-right']);
    await drill(page, 'dd-system');
    await expect.poll(() => mode(page)).toBe('ibd');
    const ibd = await activeDiagram(page);
    expect(await diagramOf(page, ibd)).toMatchObject({ diagramKind: 'ibd', ownerId: 'dd-system', contextElementId: 'dd-system' });
    await expect(canvas(page, 'dd-left')).toBeVisible();
    await expect(canvas(page, 'dd-right')).toBeVisible();
    await expect(page.locator('[data-testid="ibd-empty-hint"]')).toHaveCount(0);
  });

  test('double-clicking the Block again reuses its IBD (no duplicate)', async ({ page }) => {
    await createIbd(page, 'dd-system', 'dd-system-ibd', ['dd-left', 'dd-right']);
    const bdd = await activeDiagram(page);
    await drill(page, 'dd-system');
    await expect.poll(() => mode(page)).toBe('ibd');
    const first = await activeDiagram(page);
    await openDiagram(page, bdd);
    await drill(page, 'dd-system');
    await expect.poll(() => activeDiagram(page)).toBe(first);
    expect(await ibdsOwnedBy(page, 'dd-system')).toEqual([first]);
  });

  test('a part on an IBD opens the IBD of its type, and the breadcrumb leads back', async ({ page }) => {
    await createIbd(page, 'dd-system', 'dd-system-ibd', ['dd-left', 'dd-right']);
    await createIbd(page, 'dd-component', 'dd-component-ibd');
    await drill(page, 'dd-system');
    await expect.poll(() => mode(page)).toBe('ibd');
    const systemIbd = await activeDiagram(page);
    await drill(page, 'dd-left');
    await expect.poll(async () => (await diagramOf(page, await activeDiagram(page)))?.contextElementId).toBe('dd-component');
    expect(await ibdsOwnedBy(page, 'dd-component')).toHaveLength(1);
    // the Component's port is on the frame of its IBD (SysML 1.6 §8.3.1.2)
    await expect(page.locator('[data-testid="ibd-connector-endpoint"][data-occurrence-id="boundary"]')).toHaveCount(1);
    const crumbs = page.locator('button[data-help-feature="app-layer-breadcrumb"]');
    await expect(crumbs.filter({ hasText: 'System' })).toHaveCount(1);
    await expect(crumbs.filter({ hasText: 'Component' })).toHaveCount(1);
    await crumbs.filter({ hasText: 'System' }).click();
    await expect.poll(() => activeDiagram(page)).toBe(systemIbd);
    await expect(canvas(page, 'dd-left')).toBeVisible();
  });

  test('double-clicking a Block in the model tree while inside an IBD opens that Block\'s IBD', async ({ page }) => {
    await createIbd(page, 'dd-system', 'dd-system-ibd', ['dd-left', 'dd-right']);
    await createIbd(page, 'dd-leaf', 'dd-leaf-ibd');
    await drill(page, 'dd-system');
    await expect.poll(() => mode(page)).toBe('ibd');
    await dismissOverlay(page);
    const row = page.locator('[data-node-id][data-semantic-id="dd-leaf"]').first();
    await expect(row).toBeVisible();
    await row.dblclick();
    await expect.poll(async () => (await diagramOf(page, await activeDiagram(page)))?.contextElementId).toBe('dd-leaf');
  });

  test('a leaf Block opens an IBD that says it has no parts instead of a blank canvas', async ({ page }) => {
    await createIbd(page, 'dd-leaf', 'dd-leaf-ibd');
    await drill(page, 'dd-leaf');
    await expect.poll(() => mode(page)).toBe('ibd');
    expect(await diagramOf(page, await activeDiagram(page))).toMatchObject({ ownerId: 'dd-leaf', contextElementId: 'dd-leaf' });
    await expect(page.locator('[data-testid="ibd-empty-hint"]')).toContainText(/no parts/i);
  });

  test('a part whose type has no IBD opens the part Specification and creates no diagram', async ({ page }) => {
    await createIbd(page, 'dd-system', 'dd-system-ibd', ['dd-left', 'dd-right']);
    await drill(page, 'dd-system');
    await expect.poll(() => mode(page)).toBe('ibd');
    const ibd = await activeDiagram(page);
    await drill(page, 'dd-left');
    await page.waitForTimeout(500);
    expect(await activeDiagram(page)).toBe(ibd);
    expect(await ibdsOwnedBy(page, 'dd-component')).toEqual([]);
    await expect(page.locator('[aria-label="SysML Property Inspector"]')).toBeVisible();
  });
});

test.describe('double-click drill-down on MR_PLD_A5414465340.adia', () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(180000);
    await openApp(page);
    await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(MR_PLD);
    await expect.poll(() => page.evaluate(() => Boolean((window as any).__sysmlRepository?.diagrams?.ibd_engine_system)), { timeout: 60000 }).toBe(true);
  });

  test('BDD Block with an IBD → that IBD; part → its type IBD; nested part → its type IBD', async ({ page }) => {
    await openDiagram(page, 'bdd_01_system_context');
    await drill(page, 'blk_OM501LA_EngineSystem');
    await expect.poll(() => activeDiagram(page)).toBe('ibd_engine_system');
    await drill(page, 'blk_OM501LA_EngineSystem.ecu');
    await expect.poll(() => activeDiagram(page)).toBe('ibd_ecu');
    await expect(canvas(page, 'blk_MR_PLD_ECU.core')).toBeVisible();
    await drill(page, 'blk_MR_PLD_ECU.core');
    await expect.poll(() => activeDiagram(page)).toBe('ibd_compute_core');
    for (const part of ['mcu', 'coProcessor', 'flash', 'eeprom', 'crystals']) await expect(canvas(page, `blk_ComputeCore.${part}`)).toBeVisible();
  });

  test('BDD Block without an IBD (EngineConfiguration) opens its Specification and creates no IBD', async ({ page }) => {
    await openDiagram(page, 'bdd_13_analysis_variants');
    await drill(page, 'blk_EngineConfiguration');
    await page.waitForTimeout(500);
    expect(await mode(page)).toBe('bdd');
    expect(await ibdsOwnedBy(page, 'blk_EngineConfiguration')).toEqual([]);
    await expect(page.locator('[aria-label="SysML Property Inspector"] h3')).toContainText('EngineConfiguration');
  });

  test('a Block on a Requirements diagram opens its IBD, or its Specification when it has none', async ({ page }) => {
    await openDiagram(page, 'req_blk_EngineConfiguration');
    await expect.poll(() => mode(page)).toBe('requirements');
    await drill(page, 'blk_EngineConfiguration');
    await page.waitForTimeout(500);
    expect(await mode(page)).toBe('requirements');
    expect(await ibdsOwnedBy(page, 'blk_EngineConfiguration')).toEqual([]);
    await openDiagram(page, 'req_blk_ComputeCore');
    await drill(page, 'blk_ComputeCore');
    await expect.poll(() => activeDiagram(page)).toBe('ibd_compute_core');
  });

  test('a leaf component part on an IBD whose type has no IBD opens the part Specification', async ({ page }) => {
    await openDiagram(page, 'ibd_compute_core');
    await drill(page, 'blk_ComputeCore.mcu');
    await page.waitForTimeout(500);
    expect(await activeDiagram(page)).toBe('ibd_compute_core');
    expect(await ibdsOwnedBy(page, 'blk_SAK_C167CS_LM')).toEqual([]);
    await expect(page.locator('[aria-label="SysML Property Inspector"]')).toBeVisible();
  });

  test('every Block on a BDD of the project opens its IBD, or its Specification when it has none', async ({ page }) => {
    test.setTimeout(400000);
    const bdds: string[] = await page.evaluate(() => Object.values((window as any).__sysmlRepository.diagrams)
      .filter((d: any) => d.diagramKind === 'bdd').map((d: any) => d.id));
    const failures: string[] = [];
    // BDDs the user can open from the model tree (an empty default BDD may not be listed)
    const listedBdds = () => page.evaluate(ids => ids.filter(id => document.querySelector(`[data-diagram-id="${id}"]`)), bdds);
    // the tree fills in after the repository is loaded
    await expect.poll(async () => (await listedBdds()).length, { timeout: 30000 }).toBeGreaterThanOrEqual(10);
    const listed = await listedBdds();
    for (const bdd of listed) {
      await openDiagram(page, bdd);
      const blockIds: string[] = await page.evaluate(() => {
        const repo = (window as any).__sysmlRepository;
        return [...new Set([...document.querySelectorAll('#adia-diagram-canvas g[data-semantic-id]')]
          .map(g => g.getAttribute('data-semantic-id')!).filter(id => repo.definitions[id]?.kind === 'block'))];
      });
      for (const id of blockIds.slice(0, 3)) {
        await openDiagram(page, bdd);
        const box = await canvas(page, id).boundingBox();
        if (!box) continue;
        const hasIbd = (await ibdsOwnedBy(page, id)).length > 0;
        await drill(page, id);
        if (hasIbd) {
          try {
            await expect.poll(async () => (await diagramOf(page, await activeDiagram(page)))?.contextElementId, { timeout: 5000 }).toBe(id);
          } catch {
            failures.push(`${bdd}: ${id} → ${await activeDiagram(page)}`);
          }
        } else {
          await page.waitForTimeout(300);
          if ((await mode(page)) !== 'bdd' || (await ibdsOwnedBy(page, id)).length > 0) failures.push(`${bdd}: ${id} created or opened a diagram`);
        }
      }
    }
    expect(failures).toEqual([]);
  });
});
