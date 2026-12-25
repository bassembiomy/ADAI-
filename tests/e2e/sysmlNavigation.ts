import { expect, type Page } from '@playwright/test';

/**
 * Diagram navigation as a user does it in the current ADIA shell.
 *
 * The former module switch buttons ("SysML BDD", "Requirements", "Package Diagram", "State Machine") were removed
 * from the toolbar. As in Cameo Systems Modeler, a diagram is opened from its workspace tab, or by double-clicking its
 * row in the containment tree; a new Package Diagram is created from a Package's (or the Model's) context menu.
 */

export type SysmlDiagramKind = 'bdd' | 'requirements' | 'statemachine';

const DEFAULTS: Record<SysmlDiagramKind, { tab: RegExp; treeId: string | null; mode: string }> = {
  bdd: { tab: /Main SysML BDD/, treeId: 'adia-default-bdd', mode: 'bdd' },
  requirements: { tab: /Main Requirements Diagram/, treeId: 'adia-default-requirements', mode: 'requirements' },
  statemachine: { tab: /Main State Machine/, treeId: null, mode: 'stateMachine' },
};

export async function diagramMode(page: Page): Promise<string | undefined> {
  return page.evaluate(() => (window as any).__adiaTestHooks?.getDiagramMode?.());
}

export async function activeDiagramId(page: Page): Promise<string | undefined> {
  return page.evaluate(() => (window as any).__adiaTestHooks?.getActiveDiagramId?.());
}

/** Opens the project's default diagram of the given kind: its workspace tab, else its containment tree row. */
export async function openDefaultDiagram(page: Page, kind: SysmlDiagramKind): Promise<void> {
  const target = DEFAULTS[kind];
  const tab = page.getByRole('tab', { name: target.tab }).first();
  if (await tab.count() > 0 && await tab.isVisible()) {
    await tab.click();
  } else {
    if (!target.treeId) throw new Error(`No workspace tab for ${kind} and no tree row to open it from`);
    const filter = page.locator('input[placeholder^="Filter model"]');
    if (await filter.count() > 0 && (await filter.inputValue()) !== '') await filter.fill('');
    const containment = page.getByRole('tab', { name: 'Containment' });
    if (await containment.count() > 0) await containment.click();
    const row = page.locator(`.model-tree-row[data-semantic-id="${target.treeId}"]`).first();
    await expect(row).toBeVisible();
    await row.dblclick();
  }
  await expect.poll(() => diagramMode(page)).toBe(target.mode);
}

/**
 * Creates a Package Diagram owned by the given Package (default: the root Model) from the tree context menu and
 * waits until it is the active diagram. Returns its id.
 */
export async function createPackageDiagram(page: Page, ownerSemanticId = 'model'): Promise<string> {
  const filter = page.locator('input[placeholder^="Filter model"]');
  if (await filter.count() > 0 && (await filter.inputValue()) !== '') await filter.fill('');
  const before = await activeDiagramId(page);
  const owner = page.locator(`.model-tree-row[data-semantic-id="${ownerSemanticId}"]`).first();
  await expect(owner).toBeVisible();
  await owner.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Package Diagram', exact: true }).click();
  await expect.poll(() => diagramMode(page)).toBe('package');
  await expect.poll(() => activeDiagramId(page)).not.toBe(before);
  return (await activeDiagramId(page))!;
}

/** Dismisses the welcome overlay, if shown. */
export async function dismissWelcome(page: Page): Promise<void> {
  const intro = page.locator('[data-testid="welcome-overlay"]');
  await intro.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (await intro.count() > 0) {
    await intro.first().click({ position: { x: 10, y: 10 }, force: true, timeout: 2000 }).catch(() => {});
    await intro.first().waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
  }
}

/**
 * Creates and opens the IBD of a Block from its containment-tree context menu (Cameo: Create Diagram > Internal Block
 * Diagram). Double-clicking a Block that owns no IBD does not create one (it selects the Block, as Cameo opens its
 * Specification), so tests create the IBD explicitly.
 */
export async function openNewBlockIbd(page: Page, blockId: string): Promise<string> {
  const filter = page.locator('input[placeholder^="Filter model"]');
  if (await filter.count() > 0 && (await filter.inputValue()) !== '') await filter.fill('');
  const row = page.locator(`.model-tree-row[data-node-id="sysml:element:${blockId}"]`).first();
  await expect(row).toBeVisible();
  // Another IBD can be open already, so the mode alone does not say that the new one is.
  const before = await activeDiagramId(page);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Internal Block Diagram (IBD)', exact: true }).click();
  await expect.poll(() => activeDiagramId(page)).not.toBe(before);
  await expect.poll(() => diagramMode(page)).toBe('ibd');
  return (await activeDiagramId(page))!;
}
