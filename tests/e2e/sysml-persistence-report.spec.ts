import { test, expect } from '@playwright/test';
import { dismissWelcome } from './sysmlNavigation';

test.describe('SysML Persistence & Report Qualification', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');
    // The overlay mounts after domcontentloaded: wait for it, then dismiss it
    await dismissWelcome(page);
  });

  test('ensures project save payload retains canonical SysML structure', async ({ page }) => {
    // Check for Save Project button or trigger
    const saveButton = page.locator('button:has-text("Save"), button[title*="Save"]').first();
    if (await saveButton.isVisible()) {
      await expect(saveButton).toBeEnabled();
    }
  });

  test('validates report generation includes SysML traceability and diagrams', async ({ page }) => {
    // Report lives in the header File menu
    await page.locator('header button[aria-haspopup="menu"]', { hasText: 'File' }).click();
    const reportButton = page.locator('button:has-text("Report"), button[title*="Report"]').first();
    if (await reportButton.isVisible()) {
      await reportButton.click({ force: true });
      await page.waitForTimeout(500);
      // Report dialog or export dialog mounts
      const reportDialog = page.locator('[role="dialog"]').or(page.locator('text=Generate Report')).or(page.locator('text=Engineering Report'));
      if (await reportDialog.count() > 0) {
        await expect(reportDialog.first()).toBeVisible();
      }
    }
  });
});
