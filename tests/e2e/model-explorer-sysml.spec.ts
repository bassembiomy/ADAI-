import { test, expect } from '@playwright/test';
import { openDefaultDiagram } from './sysmlNavigation';

/**
 * Deterministic end-to-end authoring scenarios for Cameo-style Model Explorer in SysML mode.
 * Verifies root Model containment, Block & Part authoring, F2 rename, and view mode switching.
 */
test.describe('Model Explorer - SysML Real Authoring (Task 17)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');

    // Dismiss welcome overlay if present
    const intro = page.locator('[data-testid="welcome-overlay"], .fixed.inset-0.z-\\[9999\\]');
    if (await intro.count() > 0) {
      await page.keyboard.press('Escape');
      await intro.first().click({ position: { x: 10, y: 10 }, force: true, timeout: 2000 }).catch(() => {});
      await intro.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(300);
    }

    // Open the SysML BDD (workspace tab; the former "SysML BDD" module button was removed from the shell)
    await openDefaultDiagram(page, 'bdd');
  });

  test('creates Block and Part, verifies containment hierarchy, and performs inline rename with F2', async ({ page }) => {
    const explorer = page.locator('.model-explorer-container');
    await expect(explorer).toBeVisible();

    // 1. Root Model package is visible in containment tree
    const rootModel = page.locator('[role="treeitem"]:has-text("Model")').first();
    await expect(rootModel).toBeVisible();

    // 2. Right click Model -> Create Block
    await rootModel.click({ button: 'right' });
    const menu = page.locator('[role="menu"]');
    await expect(menu).toBeVisible();

    const createBlockOption = menu.locator('[role="menuitem"]:has-text("Block")').first();
    await expect(createBlockOption).toBeVisible();
    await createBlockOption.click();

    await expect(menu).not.toBeVisible();
    const blockItem = page.locator('[role="treeitem"]:has-text("Block")').last();
    await expect(blockItem).toBeVisible();

    // 3. Inline rename Block to "Vehicle" via F2
    await blockItem.click();
    await expect(blockItem).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('F2');

    const renameInput = page.locator('.model-explorer-container [role="treeitem"] input[type="text"]');
    await expect(renameInput).toBeVisible();
    await renameInput.fill('Vehicle');
    await page.keyboard.press('Enter');

    const vehicleItem = page.locator('[role="treeitem"]:has-text("Vehicle")');
    await expect(vehicleItem).toBeVisible();

    // 4. Right click Vehicle -> Create Part
    await vehicleItem.click({ button: 'right' });
    await expect(menu).toBeVisible();

    const createPartOption = menu.getByRole('menuitem', { name: 'Part Property', exact: true });
    await expect(createPartOption).toBeVisible();
    await createPartOption.click();

    await expect(menu).not.toBeVisible();

    // 5. Verify containment: the new Part Property row sits one level below Vehicle and the repository records it as
    // an owned property of Vehicle (its label is "name : Type", so it is found by kind, not by the text "Part").
    const vehicleRow = page.locator('.model-tree-row[data-kind="block"]', { hasText: 'Vehicle' });
    const vehicleId = await vehicleRow.getAttribute('data-semantic-id');
    const partRow = page.locator('.model-tree-row[data-kind="PartProperty"]');
    await expect(partRow).toHaveCount(1);
    const partItem = page.locator('[role="treeitem"]', { has: partRow });
    await expect(partItem).toBeVisible();
    const vehicleLevel = Number(await vehicleItem.getAttribute('aria-level'));
    await expect(partItem).toHaveAttribute('aria-level', String(vehicleLevel + 1));
    const partId = await partRow.getAttribute('data-semantic-id');
    const ownedIds = await page.evaluate(id => ((window as any).__sysmlRepository.definitions[id]?.properties ?? []).map((p: any) => p.id), vehicleId);
    expect(ownedIds).toContain(partId);
  });

  test('switches between Containment and Diagram views and toggles favorites filter deterministically', async ({ page }) => {
    const explorer = page.locator('.model-explorer-container');
    await expect(explorer).toBeVisible();

    // Diagram tab switch
    const diagramTab = page.locator('button:has-text("Diagram")');
    await expect(diagramTab).toBeVisible();
    await diagramTab.click();
    await expect(diagramTab).toHaveAttribute('aria-selected', 'true');

    // Containment tab switch
    const containmentTab = page.locator('button:has-text("Containment")');
    await expect(containmentTab).toBeVisible();
    await containmentTab.click();
    await expect(containmentTab).toHaveAttribute('aria-selected', 'true');

    // Toggle favorites filter button
    const favBtn = page.locator('button[aria-label="Toggle Favorites"]');
    await expect(favBtn).toBeVisible();
    await favBtn.click();
    await expect(favBtn).toHaveAttribute('aria-pressed', 'true');

    // Toggle back
    await favBtn.click();
    await expect(favBtn).toHaveAttribute('aria-pressed', 'false');
  });
});
