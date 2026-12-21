import { test, expect, type Page } from '@playwright/test';

/**
 * Acceptance in the real app (Opus, 2026-12-16) for docs/superpowers/plans/2026-12-16-sysml-editor-cameo-alignment.md.
 * The model is built through the gateway (as the editor tools do); the checks drive the UI the user drives.
 */
const repo = (page: Page) => page.evaluate(() => (window as any).__sysmlRepository);
const mode = (page: Page) => page.evaluate(() => (window as any).__adiaTestHooks.getDiagramMode());
const activeDiagram = (page: Page) => page.evaluate(() => (window as any).__adiaTestHooks.getActiveDiagramId());
const canvas = (page: Page, id: string) => page.locator(`#adia-diagram-canvas g[data-semantic-id="${id}"]`).first();
const inspector = (page: Page) => page.locator('[aria-label="SysML Property Inspector"]');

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
  // The dev server compiles the app on the first visit of a run, which can take longer than one test's budget.
  await page.goto('/', { timeout: 180_000 });
  await page.waitForFunction(() => typeof (window as any).__sysmlExecuteCommand === 'function', undefined, { timeout: 180_000 });
  await dismissOverlay(page);
}

async function openBdd(page: Page): Promise<string> {
  await page.locator('[data-diagram-id="adia-default-bdd"], [data-diagram-id="bdd"]').first().click();
  await expect.poll(() => mode(page)).toBe('bdd');
  return activeDiagram(page);
}

/** Opens a diagram the way a user does: its workspace tab if open, else filter the model tree and double-click it. */
async function openDiagram(page: Page, diagramId: string) {
  await dismissOverlay(page);
  const tab = page.locator(`[data-diagram-id="${diagramId}"]`).first();
  if (await tab.count()) {
    await tab.click();
  } else {
    const name = (await repo(page)).diagrams[diagramId].name as string;
    const filter = page.getByPlaceholder('Filter model (e.g. Engine, :Block)...');
    await filter.fill(name);
    const row = page.locator('[role="treeitem"]', { hasText: name }).last();
    await expect(row).toBeVisible();
    await row.dblclick();
    await filter.fill('');
  }
  await expect.poll(() => activeDiagram(page)).toBe(diagramId);
}

async function select(page: Page, id: string) {
  await dismissOverlay(page);
  const symbol = canvas(page, id);
  await expect(symbol).toBeVisible();
  try { await symbol.click({ position: { x: 40, y: 30 }, timeout: 4000 }); } catch { await symbol.dispatchEvent('click', { bubbles: true }); }
}

async function doubleClick(page: Page, id: string) {
  await dismissOverlay(page);
  const symbol = canvas(page, id);
  await expect(symbol).toBeVisible();
  try { await symbol.dblclick({ position: { x: 40, y: 30 }, timeout: 4000 }); } catch { await symbol.dispatchEvent('dblclick', { bubbles: true }); }
}

const block = (id: string, name: string) => ({ id, name, kind: 'block', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [] });

test.describe('SysML Cameo alignment in the running editor', () => {
  test.beforeEach(async ({ page }) => { test.setTimeout(240_000); await openApp(page); });

  test('a Block becomes an InterfaceBlock from the property panel; the canvas and the model follow', async ({ page }) => {
    const bdd = await openBdd(page);
    await command(page, { type: 'createAndPresent', diagramId: bdd, element: block('ca-sig', 'Signals'), presentation: { x: 200, y: 240, width: 220, height: 150 } });
    await select(page, 'ca-sig');
    await expect(inspector(page)).toBeVisible();
    await inspector(page).getByLabel('Metaclass').selectOption('InterfaceBlock');
    await expect.poll(async () => (await repo(page)).definitions['ca-sig'].kind).toBe('interface');
    await expect(canvas(page, 'ca-sig')).toContainText('«interfaceBlock»');
  });

  test('+Proxy on a Block adds an untyped ProxyPort at once with no dialog (Cameo); a FullPort is refused on an InterfaceBlock', async ({ page }) => {
    const bdd = await openBdd(page);
    await command(page, { type: 'createAndPresent', diagramId: bdd, element: block('ca-veh', 'Vehicle'), presentation: { x: 200, y: 240, width: 220, height: 150 } });
    await command(page, { type: 'createAndPresent', diagramId: bdd, element: { id: 'ca-if', name: 'CanIf', kind: 'interface', namespace: [], ownerId: 'model', features: [], properties: [] }, presentation: { x: 600, y: 240, width: 220, height: 150 } });
    await select(page, 'ca-veh');
    await page.getByRole('button', { name: /^\+ ?Proxy$/ }).first().click();
    await expect.poll(async () => (await repo(page)).definitions['ca-veh'].ports.map((p: any) => p.portKind)).toEqual(['proxyPort']);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(inspector(page).getByRole('alert')).toHaveCount(0);

    await select(page, 'ca-if');
    const full = page.getByRole('button', { name: /^\+ ?Full$/ }).first();
    await expect(full).toBeDisabled();
    const refused = await page.evaluate(() => (window as any).__sysmlExecuteCommand({ type: 'createOwnedPort', ownerBlockId: 'ca-if', portKind: 'fullPort', typeId: 'ca-veh', name: 'f' }));
    expect(refused.committed).toBe(false);
    expect(refused.diagnostics.map((d: any) => d.code)).toContain('PORT_KIND_NOT_ALLOWED_ON_INTERFACE_BLOCK');
  });

  test('a stereotype applied from the panel shows on the BDD shape', async ({ page }) => {
    const bdd = await openBdd(page);
    await command(page, { type: 'createAndPresent', diagramId: bdd, element: block('ca-eng', 'Engine'), presentation: { x: 200, y: 240, width: 220, height: 150 } });
    await command(page, { type: 'createElement', element: { id: 'ca-prof', kind: 'package', name: 'HW profile', namespace: ['model'], ownerId: 'model', stereotype: 'profile' } });
    await command(page, { type: 'createElement', element: { id: 'ca-hw', kind: 'stereotype', name: 'Hardware', namespace: ['model', 'HW profile'], ownerId: 'ca-prof', extendedMetaclasses: ['Block'] } });
    await select(page, 'ca-eng');
    await inspector(page).getByRole('checkbox', { name: 'Hardware' }).check();
    await expect.poll(async () => (await repo(page)).definitions['ca-eng'].appliedStereotypeIds).toEqual(['ca-hw']);
    await expect(canvas(page, 'ca-eng')).toContainText('Hardware');
  });

  test('a use case on a Requirements diagram opens its sequence diagram on double-click', async ({ page }) => {
    await command(page, { type: 'createElement', element: { id: 'ca-uc', kind: 'useCase', name: 'Withdraw', namespace: ['model'], ownerId: 'model', extensionPointIds: [], behaviorArtifactIds: [] } });
    await command(page, {
      type: 'batch', commands: [
        { type: 'createElement', element: { id: 'ca-int', kind: 'interaction', name: 'Withdraw scenario', namespace: ['model', 'Withdraw'], ownerId: 'ca-uc', lifelines: [], messages: [], fragments: [] } },
        { type: 'createDiagram', diagram: { id: 'ca-sd', kind: 'diagram', name: 'Withdraw scenario', namespace: [], ownerId: 'ca-int', contextElementId: 'ca-int', diagramKind: 'sequence' } },
      ],
    });
    await command(page, {
      type: 'batch', commands: [
        { type: 'createDiagram', diagram: { id: 'ca-req', kind: 'diagram', name: 'CA requirements', namespace: [], ownerId: 'model', diagramKind: 'requirements' } },
        { type: 'addToDiagram', diagramId: 'ca-req', elementIds: ['ca-uc'], coordinates: { 'ca-uc': { x: 300, y: 260, width: 200, height: 100 } } },
      ],
    });
    await openDiagram(page, 'ca-req');
    await doubleClick(page, 'ca-uc');
    await expect.poll(() => activeDiagram(page)).toBe('ca-sd');
  });

  test('the sequence palette draws a loop frame around two messages', async ({ page }) => {
    await command(page, {
      type: 'batch', commands: [
        { type: 'createElement', element: {
          id: 'ca-int2', kind: 'interaction', name: 'Start', namespace: ['model'], ownerId: 'model',
          lifelines: [{ id: 'ca-a', name: 'driver' }, { id: 'ca-b', name: 'car' }],
          messages: [
            { id: 'ca-m1', name: 'start', sort: 'asynchCall', sourceLifelineId: 'ca-a', targetLifelineId: 'ca-b', order: 1 },
            { id: 'ca-m2', name: 'ack', sort: 'asynchCall', sourceLifelineId: 'ca-b', targetLifelineId: 'ca-a', order: 2 },
          ],
          fragments: [],
        } },
        { type: 'createDiagram', diagram: { id: 'ca-sd2', kind: 'diagram', name: 'Start', namespace: [], ownerId: 'ca-int2', contextElementId: 'ca-int2', diagramKind: 'sequence' } },
      ],
    });
    await openDiagram(page, 'ca-sd2');
    const palette = page.getByRole('toolbar', { name: 'Sequence palette' });
    await palette.getByRole('button', { name: 'Combined Fragment' }).click();
    await palette.getByLabel('New fragment operator').selectOption('loop');
    const messages = page.getByTestId('sequence-message');
    const first = await messages.nth(0).boundingBox();
    const second = await messages.nth(1).boundingBox();
    const x0 = Math.min(first!.x, second!.x) - 40;
    const x1 = Math.max(first!.x + first!.width, second!.x + second!.width) + 40;
    await page.mouse.move(x0, first!.y - 20);
    await page.mouse.down();
    await page.mouse.move((x0 + x1) / 2, second!.y + second!.height / 2, { steps: 5 });
    await page.mouse.move(x1, second!.y + second!.height + 20, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await repo(page)).definitions['ca-int2'].fragments.map((f: any) => f.operator)).toEqual(['loop']);
    await expect(page.getByTestId('sequence-fragment')).toHaveAttribute('data-operator', 'loop');
  });

  // ---- Round 2 (2026-12-17) -------------------------------------------------------------------------------------------

  async function sequenceWithAlt(page: Page) {
    await command(page, {
      type: 'batch', commands: [
        { type: 'createElement', element: {
          id: 'r2-int', kind: 'interaction', name: 'Login', namespace: ['model'], ownerId: 'model',
          lifelines: [{ id: 'r2-a', name: 'user' }, { id: 'r2-b', name: 'server' }, { id: 'r2-c', name: 'audit' }],
          messages: [
            { id: 'r2-m1', name: 'login', sort: 'asynchCall', sourceLifelineId: 'r2-a', targetLifelineId: 'r2-b', order: 1 },
            { id: 'r2-m2', name: 'welcome', sort: 'asynchCall', sourceLifelineId: 'r2-b', targetLifelineId: 'r2-a', order: 2 },
            { id: 'r2-m3', name: 'bye', sort: 'asynchCall', sourceLifelineId: 'r2-a', targetLifelineId: 'r2-b', order: 3 },
          ],
          fragments: [{ id: 'r2-alt', operator: 'alt', coveredLifelineIds: ['r2-a', 'r2-b'], operands: [{ guard: 'valid', messageIds: ['r2-m2'] }, { guard: 'else', messageIds: [] }] }],
        } },
        { type: 'createDiagram', diagram: { id: 'r2-sd', kind: 'diagram', name: 'Login', namespace: [], ownerId: 'r2-int', contextElementId: 'r2-int', diagramKind: 'sequence' } },
      ],
    });
    await openDiagram(page, 'r2-sd');
  }

  test('alt is an if/else: a message drawn in the [else] band joins the else operand', async ({ page }) => {
    await sequenceWithAlt(page);
    const palette = page.getByRole('toolbar', { name: 'Sequence palette' });
    const elseBand = page.locator('[data-testid="sequence-operand"][data-operand-index="1"]').first();
    await expect(elseBand).toBeVisible();
    const band = (await elseBand.boundingBox())!;
    const y = band.y + band.height / 2;
    const lifelineX = async (id: string) => { const box = (await page.locator(`[data-testid="sequence-lifeline-line"][data-lifeline-id="${id}"]`).first().boundingBox())!; return box.x + box.width / 2; };
    await palette.getByRole('button', { name: 'Asynchronous Call', exact: true }).click();
    await page.mouse.click(await lifelineX('r2-b'), y);
    await page.mouse.click(await lifelineX('r2-a'), y);
    await expect.poll(async () => (await repo(page)).definitions['r2-int'].fragments[0].operands[1].messageIds.length).toBe(1);
    expect((await repo(page)).definitions['r2-int'].fragments[0].operands[0].messageIds).toEqual(['r2-m2']);
  });

  test('an execution specification can be put on a lifeline that no message touches', async ({ page }) => {
    await sequenceWithAlt(page);
    const palette = page.getByRole('toolbar', { name: 'Sequence palette' });
    await palette.getByRole('button', { name: 'Execution Specification' }).click();
    const line = (await page.locator('[data-testid="sequence-lifeline-line"][data-lifeline-id="r2-c"]').first().boundingBox())!;
    const m1 = (await page.getByTestId('sequence-message').nth(0).boundingBox())!;
    await page.mouse.click(line.x + line.width / 2, m1.y + m1.height / 2 + 20);
    await expect.poll(async () => ((await repo(page)).definitions['r2-int'].executionSpecifications ?? []).map((s: any) => s.lifelineId)).toEqual(['r2-c']);
    const status = page.getByTestId('sequence-message-status');
    if (await status.count()) await expect(status).not.toContainText(/could not|rejected|below the message/i);
  });

  test('a View exposes elements picked from the whole model and generates its report', async ({ page }) => {
    await command(page, {
      type: 'batch', commands: [
        { type: 'createElement', element: { id: 'r2-pkg', kind: 'package', name: 'Hydraulics', namespace: ['model'], ownerId: 'model' } },
        { type: 'createElement', element: { ...block('r2-pump', 'PumpUnit'), ownerId: 'r2-pkg', namespace: ['model', 'Hydraulics'] } },
        { type: 'createElement', element: { id: 'r2-sh', kind: 'stakeholder', name: 'Hydraulic engineer', namespace: ['model'], ownerId: 'model', concerns: ['Flow rate'] } },
        { type: 'createElement', element: { id: 'r2-vp', kind: 'viewpoint', name: 'Hydraulic viewpoint', namespace: ['model'], ownerId: 'model', stakeholderIds: ['r2-sh'], concernIds: [], purpose: 'Hydraulic design review', languages: ['SysML'], presentation: [] } },
        { type: 'createElement', element: { id: 'r2-view', kind: 'view', name: 'Hydraulic view', namespace: ['model'], ownerId: 'model' } },
        { type: 'createElement', element: { id: 'r2-conf', kind: 'conform', sourceId: 'r2-view', targetId: 'r2-vp' } },
      ],
    });
    await openBdd(page);
    const filter = page.getByPlaceholder('Filter model (e.g. Engine, :Block)...');
    await filter.fill('Hydraulic view');
    await page.getByRole('treeitem').getByText('Hydraulic view', { exact: true }).first().click();
    await filter.fill('');
    await expect(inspector(page)).toBeVisible();
    await inspector(page).getByRole('button', { name: /Choose exposed elements/i }).click();
    const picker = page.getByRole('dialog', { name: /Expose elements/i });
    await expect(picker).toBeVisible();
    await picker.getByPlaceholder(/Filter elements/i).fill('PumpUnit');
    await picker.getByRole('checkbox', { name: 'PumpUnit' }).check();
    await picker.getByRole('button', { name: /^Apply$/ }).click();
    await expect.poll(async () => Object.values((await repo(page)).relationships).filter((r: any) => r.kind === 'expose' && r.sourceId === 'r2-view').map((r: any) => r.targetId)).toEqual(['r2-pump']);
    await inspector(page).getByRole('button', { name: /Generate view report/i }).click();
    const report = page.frameLocator('iframe[title="Report Preview"]');
    await expect(report.locator('body')).toContainText('PumpUnit');
    await expect(report.locator('body')).toContainText('Hydraulic engineer');
    await expect(report.locator('body')).toContainText('Hydraulic design review');
  });

  test('a View exposing a requirement reports its text and the requirements diagram it is drawn on; a state can be exposed', async ({ page }) => {
    // A state, made the way a user makes one: the State tool on the state machine canvas.
    await page.getByRole('tab', { name: /Main State Machine/ }).first().click();
    await page.getByRole('button', { name: 'State', exact: true }).first().click();
    const smCanvas = (await page.locator('main').first().boundingBox())!;
    await page.mouse.click(smCanvas.x + smCanvas.width / 2, smCanvas.y + smCanvas.height / 2);
    // A fresh project has no state yet: the first one is named State_1.
    await expect(page.getByText('States: 1')).toBeVisible();
    const stateName = 'State_1';

    await command(page, { type: 'createAndPresent', diagramId: 'adia-default-requirements', element: { id: 'r3-req', kind: 'requirement', name: 'Brake response', namespace: ['model'], ownerId: 'model', requirementId: 'REQ-77', text: '', status: 'draft', version: '1' }, presentation: { x: 200, y: 200, width: 220, height: 140 } });
    await command(page, { type: 'createElement', element: { id: 'r3-view', kind: 'view', name: 'Brake view', namespace: ['model'], ownerId: 'model' } });
    await openDiagram(page, 'adia-default-requirements');
    await select(page, 'r3-req');
    const text = inspector(page).getByLabel('Text', { exact: true });
    await text.fill('The brake shall respond within 50 ms');
    await text.press('Enter');
    await expect.poll(async () => (await repo(page)).requirements['r3-req'].text).toBe('The brake shall respond within 50 ms');

    await page.getByRole('treeitem').getByText('Brake view', { exact: true }).first().click();
    await inspector(page).getByRole('button', { name: /Choose exposed elements/i }).click();
    const picker = page.getByRole('dialog', { name: /Expose elements/i });
    await picker.getByPlaceholder(/Filter elements/i).fill('Brake response');
    await picker.getByRole('checkbox', { name: 'Brake response' }).first().check();
    await picker.getByPlaceholder(/Filter elements/i).fill(stateName);
    // The picker mirrors the model tree: the state machine's states are there too.
    await picker.getByRole('checkbox', { name: stateName, exact: true }).first().check();
    await picker.getByRole('button', { name: /^Apply$/ }).click();
    await expect.poll(async () => Object.values((await repo(page)).relationships).filter((r: any) => r.kind === 'expose' && r.sourceId === 'r3-view').length).toBe(2);

    await inspector(page).getByRole('button', { name: /Generate view report/i }).click();
    const body = page.frameLocator('iframe[title="Report Preview"]').locator('body');
    await expect(body).toContainText('The brake shall respond within 50 ms');
    await expect(body).toContainText(stateName);
    const figure = page.frameLocator('iframe[title="Report Preview"]').locator('figure', { hasText: 'Main Requirements Diagram' });
    await expect(figure).toContainText('REQ-77');
    await expect(figure).toContainText('respond');
  });
});
