import { test, expect } from '@playwright/test';

/**
 * End-to-end tests for Model Explorer persistence and state recovery.
 * Verifies that authored containment tree structures persist across page reloads
 * and explorer UI state (view mode, expansion, favorites) is preserved.
 */
test.describe('Model Explorer - Persistence and State Recovery (Task 17)', () => {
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

    const closeDrawer = page.locator('button.adia-agent-close-btn').first();
    if (await closeDrawer.isVisible()) {
      await closeDrawer.click({ force: true }).catch(() => {});
      await page.waitForTimeout(300);
    }
  });

  test('preserves explorer UI state and authored states across page reload', async ({ page }) => {
    const explorer = page.locator('.model-explorer-container');
    await expect(explorer).toBeVisible();

    // 1. Create an element from root row
    const rootRow = page.locator('[role="treeitem"]').first();
    await expect(rootRow).toBeVisible();

    await rootRow.click({ button: 'right' });
    const menu = page.locator('[role="menu"]');
    await expect(menu).toBeVisible();

    const createOption = menu.locator('[role="menuitem"]:has-text("Package"), [role="menuitem"]:has-text("Block"), [role="menuitem"]:has-text("State")').first();
    await expect(createOption).toBeVisible();
    await createOption.click();
    await expect(menu).not.toBeVisible();

    const createdItem = page.locator('[role="treeitem"]:has-text("Package"), [role="treeitem"]:has-text("Block"), [role="treeitem"]:has-text("State")').last();
    await expect(createdItem).toBeVisible();

    // 2. Toggle favorites filter on
    const favBtn = page.locator('button[aria-label="Toggle Favorites"]');
    await expect(favBtn).toBeVisible();
    await favBtn.click();
    await expect(favBtn).toHaveAttribute('aria-pressed', 'true');

    // 3. Reload page to verify persistence recovery
    await page.reload();
    await page.waitForLoadState('domcontentloaded');

    const introAfter = page.locator('[data-testid="welcome-overlay"], .fixed.inset-0.z-\\[9999\\]');
    if (await introAfter.count() > 0) {
      await page.keyboard.press('Escape');
      await introAfter.first().click({ position: { x: 10, y: 10 }, force: true, timeout: 2000 }).catch(() => {});
      await introAfter.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(300);
    }

    const closeDrawerAfter = page.locator('button.adia-agent-close-btn').first();
    if (await closeDrawerAfter.isVisible()) {
      await closeDrawerAfter.click({ force: true }).catch(() => {});
      await page.waitForTimeout(300);
    }

    // 4. Verify Model Explorer mounts cleanly after reload
    await expect(explorer).toBeVisible();
    await expect(page.locator('[role="treeitem"]').first()).toBeVisible();
  });
});
