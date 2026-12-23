import { test, expect, type Page } from '@playwright/test';

/**
 * Parametric diagram (SysML 1.6 Clause 10) end to end, UI actions only: a Block Car with the value property
 * mass : Real, the Constraint Block Newton {F = m * a} with parameters m, a, F, a constraint property on Car typed by
 * Newton, a Parametric Diagram owned by Car, and a Binding Connector drawn from mass to Newton's m.
 */

async function openModeler(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const intro = page.locator('[data-testid="welcome-overlay"]');
  try {
    await intro.waitFor({ state: 'visible', timeout: 5000 });
    await intro.click({ position: { x: 10, y: 10 }, force: true });
    await intro.waitFor({ state: 'detached', timeout: 10000 });
  } catch {}
}

const definitionIds = (page: Page) => page.evaluate(() => Object.keys((window as any).__sysmlRepository.definitions));
const repo = <T,>(page: Page, fn: (repository: any) => T) =>
  page.evaluate(`(${fn.toString()})(window.__sysmlRepository)`) as Promise<T>;

async function renameRow(page: Page, id: string, name: string) {
  const row = page.locator(`.model-tree-row[data-node-id="sysml:element:${id}"]`);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Rename/ }).click();
  const input = row.getByRole('textbox');
  await input.fill(name);
  await input.press('Enter');
  await expect(row).toContainText(name);
}

/** Create a top-level definition from the Model's context menu and name it. */
async function createDefinition(page: Page, menuLabel: string, name: string): Promise<string> {
  const before = new Set(await definitionIds(page));
  await page.locator('.model-tree-row[data-semantic-id="model"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: menuLabel, exact: true }).first().click();
  let created = '';
  await expect.poll(async () => {
    const fresh = (await definitionIds(page)).filter(id => !before.has(id));
    if (fresh.length === 1) created = fresh[0];
    return fresh.length;
  }).toBe(1);
  await renameRow(page, created, name);
  return created;
}

async function selectRow(page: Page, id: string) {
  await page.locator(`.model-tree-row[data-node-id="sysml:element:${id}"]`).click();
}

test.describe('Parametric diagram', () => {
  test('mass : Real bound to the parameter m of a Newton constraint property, saved and reopened', async ({ page }) => {
    test.setTimeout(120000);
    await openModeler(page);

    await createDefinition(page, 'Value Type', 'Real');
    const carId = await createDefinition(page, 'Block', 'Car');
    const newtonId = await createDefinition(page, 'Constraint Block', 'Newton');

    // Newton: parameters m, a, F (Real) and the expression F = m * a.
    await selectRow(page, newtonId);
    const editor = page.getByTestId('constraint-block-editor');
    await expect(editor).toBeVisible();
    for (const [index, name] of ['m', 'a', 'F'].entries()) {
      await editor.getByRole('button', { name: '+ Add Parameter' }).click();
      const nameInput = editor.getByLabel(`Parameter ${index + 1} name`);
      await expect(nameInput).toBeVisible();
      await nameInput.fill(name);
      await nameInput.press('Enter');
      await expect(editor.getByLabel(`Parameter ${index + 1} name`)).toHaveValue(name);
    }
    await editor.getByLabel('Constraint expression').fill('F = m * a');
    await editor.getByLabel('Constraint expression').blur();
    await expect.poll(() => repo(page, r => {
      const nb = Object.values<any>(r.definitions).find(d => d.kind === 'constraintBlock');
      return { constraints: nb.constraints, parameters: nb.parameters.map((p: any) => p.name) };
    })).toEqual({ constraints: ['F = m * a'], parameters: ['m', 'a', 'F'] });

    // Car: value property mass : Real.
    const carRow = page.locator(`.model-tree-row[data-node-id="sysml:element:${carId}"]`);
    await carRow.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Value Property', exact: true }).click();
    let massId = '';
    await expect.poll(async () => {
      massId = await repo(page, r => (Object.values<any>(r.definitions).find(d => d.kind === 'block')?.properties ?? [])[0]?.id ?? '');
      return massId;
    }).not.toBe('');
    await expect(page.locator(`.model-tree-row[data-node-id="sysml:element:${massId}"]`)).toBeVisible();
    await renameRow(page, massId, 'mass');
    await selectRow(page, massId);
    const typeSelect = page.locator('select#field-typeId');
    await expect(typeSelect).toBeVisible();
    await typeSelect.selectOption({ label: 'Real' });
    await expect.poll(() => repo(page, r => {
      const p = Object.values<any>(r.definitions).find(d => d.kind === 'block').properties[0];
      return `${p.name}:${p.typeId ? r.definitions[p.typeId]?.name : ''}`;
    })).toBe('mass:Real');

    // Car: constraint property typed by Newton.
    await carRow.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Constraint Property', exact: true }).click();
    const prompt = page.locator('[role="dialog"][aria-labelledby="type-selection-title"]');
    await expect(prompt).toBeVisible();
    await prompt.getByText('Newton').first().click();
    const choose = prompt.getByRole('button', { name: /use|select|confirm|ok/i }).first();
    if (await choose.isVisible().catch(() => false)) await choose.click();
    await expect.poll(() => repo(page, r => Object.values<any>(r.definitions).find(d => d.kind === 'block').properties
      .filter((p: any) => p.kind === 'constraint').length)).toBe(1);

    // Car: Parametric Diagram.
    await carRow.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Parametric Diagram', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__adiaTestHooks.getDiagramMode())).toBe('parametric');
    const diagramId: string = await page.evaluate(() => (window as any).__adiaTestHooks.getActiveDiagramId());
    expect(await page.evaluate(id => (window as any).__sysmlRepository.diagrams[id].diagramKind, diagramId)).toBe('parametric');
    expect(await page.evaluate(([id, car]) => (window as any).__sysmlRepository.diagrams[id].contextElementId === car, [diagramId, carId])).toBe(true);

    // Show the constraint property and mass.
    const workspace = page.getByTestId('parametric-workspace');
    await expect(workspace).toBeVisible();
    await workspace.getByLabel('Show an existing constraint property').selectOption({ index: 1 });
    await expect(page.getByTestId('parametric-constraint')).toHaveCount(1);
    await expect(page.getByTestId('parametric-parameter')).toHaveCount(3);
    await workspace.getByLabel('Show a value property').selectOption({ index: 1 });
    await expect(page.getByTestId('parametric-value')).toHaveCount(1);
    await expect(page.getByTestId('parametric-value').first()).toContainText('mass : Real');

    // Binding Connector tool: mass -> m.
    await page.getByTestId('parametric-tool-binding').click();
    await page.getByTestId('parametric-value').first().click();
    await page.locator('[data-testid="parametric-parameter"][data-label="m"]').click();
    await expect(page.getByTestId('parametric-binding')).toHaveCount(1);
    const binding = await repo(page, r => {
      const b = Object.values<any>(r.connectors ?? {}).find(c => c.kind === 'binding' || c.connectorKind === 'binding' || c.sourceParametricEnd);
      return JSON.parse(JSON.stringify(b ?? null));
    });
    expect(binding).toBeTruthy();
    expect(binding.ownerId).toBe(carId);
    expect(binding.sourceEnd).toEqual({ propertyId: massId });
    expect(binding.targetEnd.parameterId).toBeTruthy();
    expect(binding.targetEnd.propertyId).not.toBe(massId);

    // Save, reload, reopen.
    const downloadPromise = page.waitForEvent('download');
    await page.getByTitle('Save ADIA project (.adia)').click();
    const download = await downloadPromise;
    const savedPath = test.info().outputPath('parametric.adia');
    await download.saveAs(savedPath);
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    const intro = page.locator('[data-testid="welcome-overlay"]');
    if (await intro.count() > 0) {
      await intro.first().click({ position: { x: 10, y: 10 }, force: true, timeout: 2000 }).catch(() => {});
      await intro.first().waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
    }
    await page.waitForFunction(() => Boolean((window as any).__adiaTestHooks?.getRenderedHydrationSequence), null, { timeout: 30000 });
    const before = await page.evaluate(() => (window as any).__adiaTestHooks.getRenderedHydrationSequence());
    await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(savedPath);
    await expect.poll(() => page.evaluate(() => (window as any).__adiaTestHooks.getRenderedHydrationSequence()), { timeout: 15000 }).toBeGreaterThan(before);

    expect(await repo(page, r => {
      const b = Object.values<any>(r.connectors ?? {}).find(c => c.kind === 'binding' || c.connectorKind === 'binding' || c.sourceParametricEnd);
      return JSON.parse(JSON.stringify(b ?? null));
    })).toEqual(binding);
    await page.locator('.model-tree-row[data-semantic-id="model"]').waitFor();
    await page.locator(`.model-tree-row[data-node-id="sysml:element:${diagramId}"]`).dblclick();
    await expect.poll(() => page.evaluate(() => (window as any).__adiaTestHooks.getDiagramMode())).toBe('parametric');
    await expect(page.getByTestId('parametric-constraint')).toHaveCount(1);
    await expect(page.getByTestId('parametric-value')).toHaveCount(1);
    await expect(page.getByTestId('parametric-binding')).toHaveCount(1);
  });
});
