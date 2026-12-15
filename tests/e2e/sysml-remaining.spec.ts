import { test, expect, type Page } from '@playwright/test';

/**
 * Acceptance (Opus, 2026-12-11) for W3 / W4 / W6 of docs/superpowers/plans/2026-12-11-close-remaining-issues.md —
 * what can only be seen in the running app (Cameo Systems Modeler / CATIA Magic as the benchmark):
 *   W3e  the IBD palette has a "Binding Connector" tool; with it, two parts are joined by a binding (not an assembly)
 *   W6j  double-click on a Block without an IBD selects it and shows its properties; no diagram is created.
 *        The "Open Diagram" chooser of a Block offers "Create IBD" (explicit creation).
 *   W3d  an InterfaceBlock reads «interfaceBlock» on the BDD
 *   W4   dragging a value-property box moves the end of its connector during the drag
 *   W4g  a large IBD opens fitted: every part symbol inside the visible canvas
 * The model is built with the gateway commands the editor dispatches (window.__sysmlExecuteCommand); the IBDs with
 * the same createDiagram + addToDiagram batch planBlockIbd plans.
 */
const canvas = (page: Page, id: string) => page.locator(`#adia-diagram-canvas g[data-semantic-id="${id}"]`).first();
const mode = (page: Page) => page.evaluate(() => (window as any).__adiaTestHooks.getDiagramMode());
const activeDiagram = (page: Page) => page.evaluate(() => (window as any).__adiaTestHooks.getActiveDiagramId());
const ibdsOwnedBy = (page: Page, blockId: string) => page.evaluate(blockId =>
  Object.values((window as any).__sysmlRepository.diagrams).filter((d: any) => d.diagramKind === 'ibd' && d.ownerId === blockId).map((d: any) => d.id), blockId);

async function command(page: Page, input: unknown) {
  const result = await page.evaluate(input => (window as any).__sysmlExecuteCommand(input), input);
  expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
  return result;
}

async function dismissOverlay(page: Page) {
  const overlay = page.locator('[data-testid="welcome-overlay"]');
  if (await overlay.count()) { await overlay.first().click({ position: { x: 10, y: 10 }, force: true }); await expect(overlay).toHaveCount(0); }
}

async function openApp(page: Page) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__sysmlExecuteCommand === 'function');
  await dismissOverlay(page);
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
    await symbol.dispatchEvent('dblclick', { bubbles: true });
  }
}

const block = (id: string, name: string) => ({ id, name, kind: 'block', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [] });
const valueType = (id: string, name: string) => ({ id, name, kind: 'valueType', namespace: [], ownerId: 'model' });
const interfaceBlock = (id: string, name: string) => ({ id, name, kind: 'interface', namespace: [], ownerId: 'model', features: [] });

async function property(page: Page, owner: string, id: string, propertyKind: 'part' | 'value', typeId: string) {
  await command(page, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: owner, propertyKind, typeId, featureId: id, name: id } });
}

/** The IBD planBlockIbd would create: frame at (40, 40), parts in a grid of 200×120 with 40 gaps. */
async function createIbd(page: Page, blockId: string, diagramId: string, partIds: string[], extraIds: string[] = []) {
  const columns = Math.max(1, Math.ceil(Math.sqrt(partIds.length * 1.6)));
  const rows = Math.ceil(partIds.length / columns);
  const coordinates: Record<string, { x: number; y: number; width: number; height: number }> = {};
  partIds.forEach((id, index) => {
    coordinates[id] = { x: 100 + (index % columns) * 240, y: 110 + Math.floor(index / columns) * 160, width: 200, height: 120 };
  });
  coordinates[blockId] = { x: 40, y: 40, width: Math.max(660, 120 + columns * 200 + (columns - 1) * 40), height: Math.max(360, 70 + rows * 120 + (rows - 1) * 40 + 60) };
  await command(page, {
    type: 'batch',
    commands: [
      { type: 'createDiagram', diagram: { id: diagramId, kind: 'diagram', name: `IBD - ${blockId}`, diagramKind: 'ibd', ownerId: blockId, contextElementId: blockId, namespace: [] } },
      { type: 'addToDiagram', diagramId, elementIds: [blockId, ...partIds, ...extraIds], coordinates },
    ],
  });
}

test.describe('remaining Cameo differences (W3 / W4 / W6) in the running app', () => {
  let bdd = '';

  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await page.locator('[data-diagram-id="adia-default-bdd"], [data-diagram-id="bdd"]').first().click();
    await expect.poll(() => mode(page)).toBe('bdd');
    bdd = await activeDiagram(page);
  });

  test('W3d an InterfaceBlock reads «interfaceBlock» on the BDD', async ({ page }) => {
    await command(page, { type: 'createAndPresent', diagramId: bdd, element: interfaceBlock('rm-if', 'CanBus'), presentation: { x: 300, y: 260, width: 220, height: 120 } });
    const symbol = canvas(page, 'rm-if');
    await expect(symbol).toBeVisible();
    await expect(symbol).toContainText('«interfaceBlock»');
    await expect(symbol).not.toContainText('«interface»');
  });

  test('W6j double-click on a Block without an IBD selects it, shows its properties and creates no diagram', async ({ page }) => {
    await command(page, { type: 'createAndPresent', diagramId: bdd, element: block('rm-leaf', 'RmLeaf'), presentation: { x: 300, y: 260, width: 220, height: 150 } });
    const diagramsBefore: number = await page.evaluate(() => Object.keys((window as any).__sysmlRepository.diagrams).length);
    await drill(page, 'rm-leaf');
    await page.waitForTimeout(500);
    expect(await mode(page)).toBe('bdd');
    expect(await activeDiagram(page)).toBe(bdd);
    expect(await ibdsOwnedBy(page, 'rm-leaf')).toEqual([]);
    expect(await page.evaluate(() => Object.keys((window as any).__sysmlRepository.diagrams).length)).toBe(diagramsBefore);
    const inspector = page.locator('[aria-label="SysML Property Inspector"]');
    await expect(inspector).toBeVisible();
    await expect(inspector.locator('h3')).toContainText('RmLeaf');
  });

  test('W6j the "Open Diagram" chooser of a Block offers "Create IBD", which creates and opens a new IBD of the Block', async ({ page }) => {
    await command(page, { type: 'createAndPresent', diagramId: bdd, element: block('rm-multi', 'RmMulti'), presentation: { x: 300, y: 260, width: 220, height: 150 } });
    await createIbd(page, 'rm-multi', 'rm-multi-ibd-a', []);
    await createIbd(page, 'rm-multi', 'rm-multi-ibd-b', []);
    await drill(page, 'rm-multi');
    const chooser = page.locator('[role="dialog"][aria-label="Open Diagram"]');
    await expect(chooser).toBeVisible();
    const create = chooser.getByRole('button', { name: /Create IBD/ });
    await expect(create).toBeVisible();
    await create.click();
    await expect.poll(() => mode(page)).toBe('ibd');
    await expect.poll(() => ibdsOwnedBy(page, 'rm-multi')).toHaveLength(3);
    const active = await activeDiagram(page);
    expect(['rm-multi-ibd-a', 'rm-multi-ibd-b']).not.toContain(active);
    expect(await ibdsOwnedBy(page, 'rm-multi')).toContain(active);
  });

  test.describe('IBD with value properties and a binding', () => {
    // RmSys { rmMotor: RmMotor, rmMotor2: RmMotor, rmSysSpeed: RmReal } ; RmMotor { rmSpeed: RmReal }
    // binding rm-b1: rmSysSpeed = rmMotor.rmSpeed
    test.beforeEach(async ({ page }) => {
      await command(page, { type: 'createElement', element: valueType('rm-real', 'RmReal') });
      await command(page, { type: 'createAndPresent', diagramId: bdd, element: block('rm-sys', 'RmSys'), presentation: { x: 300, y: 260, width: 220, height: 150 } });
      await command(page, { type: 'createAndPresent', diagramId: bdd, element: block('rm-motor', 'RmMotor'), presentation: { x: 700, y: 260, width: 220, height: 150 } });
      await property(page, 'rm-motor', 'rmSpeed', 'value', 'rm-real');
      await property(page, 'rm-sys', 'rmMotor', 'part', 'rm-motor');
      await property(page, 'rm-sys', 'rmMotor2', 'part', 'rm-motor');
      await property(page, 'rm-sys', 'rmSysSpeed', 'value', 'rm-real');
      await createIbd(page, 'rm-sys', 'rm-sys-ibd', ['rmMotor', 'rmMotor2'], ['rmSysSpeed', 'rmMotor/rmSpeed']);
      await command(page, {
        type: 'createAndPresent', diagramId: 'rm-sys-ibd', presentation: {},
        element: {
          id: 'rm-b1', kind: 'binding', ownerId: 'rm-sys', sourcePortId: 'rmSysSpeed', targetPortId: 'rmMotor/rmSpeed',
          sourceEnd: { path: [], propertyId: 'rmSysSpeed' }, targetEnd: { path: ['rmMotor'], propertyId: 'rmSpeed' },
        },
      });
      await drill(page, 'rm-sys');
      await expect.poll(() => activeDiagram(page)).toBe('rm-sys-ibd');
      await dismissOverlay(page);
    });

    test('W3e the IBD palette has a Binding Connector tool; two parts picked with it are joined by a binding', async ({ page }) => {
      const tool = page.getByRole('button', { name: /^Binding Connector$/ });
      await expect(tool).toBeVisible();
      await tool.click();
      for (const id of ['rmMotor', 'rmMotor2']) {
        const symbol = canvas(page, id);
        const box = (await symbol.boundingBox())!;
        await page.mouse.click(box.x + box.width / 2, box.y + 16);
      }
      await expect.poll(() => page.evaluate(() => Object.values((window as any).__sysmlRepository.connectors)
        .filter((c: any) => c.ownerId === 'rm-sys' && c.id !== 'rm-b1')
        .map((c: any) => ({ kind: c.kind, source: c.sourceEnd?.path, target: c.targetEnd?.path })))).toEqual([
        { kind: 'binding', source: ['rmMotor'], target: ['rmMotor2'] },
      ]);
    });

    test('W4 dragging a value-property box moves its connector end during the drag', async ({ page }) => {
      const valueBox = page.locator('#adia-diagram-canvas g[data-value-property-path="rmSysSpeed"]').first();
      await expect(valueBox).toBeVisible();
      const route = page.locator('#adia-diagram-canvas g[data-connector-id="rm-b1"] path').nth(1);
      await expect(route).toHaveCount(1);
      const before = await route.getAttribute('d');
      const box = (await valueBox.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 - 10, { steps: 4 });
      await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 - 20, { steps: 4 });
      const during = await route.getAttribute('d');
      await page.mouse.up();
      expect(during).not.toBe(before);
    });
  });

  test('W4g a large IBD opens fitted: every part symbol lies inside the visible canvas', async ({ page }) => {
    test.setTimeout(180000);
    await command(page, { type: 'createAndPresent', diagramId: bdd, element: block('rm-big', 'RmBig'), presentation: { x: 300, y: 260, width: 220, height: 150 } });
    await command(page, { type: 'createElement', element: block('rm-cell', 'RmCell') });
    const partIds = Array.from({ length: 60 }, (_, i) => `rmCell${i}`);
    for (const id of partIds) await property(page, 'rm-big', id, 'part', 'rm-cell');
    await createIbd(page, 'rm-big', 'rm-big-ibd', partIds);
    await drill(page, 'rm-big');
    await expect.poll(() => activeDiagram(page)).toBe('rm-big-ibd');
    await page.waitForTimeout(500);
    const area = (await page.locator('#adia-diagram-canvas').first().boundingBox())!;
    const outside: string[] = [];
    for (const id of partIds) {
      const symbol = canvas(page, id);
      if ((await symbol.count()) === 0) { outside.push(`${id} (not drawn)`); continue; }
      const b = await symbol.boundingBox();
      if (!b || b.x < area.x - 1 || b.y < area.y - 1 || b.x + b.width > area.x + area.width + 1 || b.y + b.height > area.y + area.height + 1) outside.push(id);
    }
    expect(outside).toEqual([]);
  });
});
