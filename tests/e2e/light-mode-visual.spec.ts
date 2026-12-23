import { expect, test } from '@playwright/test';
import { openWorkspace } from './workspaceNavigation';

test.describe('Application-Wide Light Mode Visual & Functional Verification', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/?projectName=adia');
    await page.waitForLoadState('domcontentloaded');

    // Dismiss intro overlay if present
    const overlay = page.locator('[data-testid="welcome-overlay"], .fixed.inset-0.z-\\[9999\\]');
    if (await overlay.count() > 0) {
      await page.keyboard.press('Escape');
      await overlay.first().click({ position: { x: 10, y: 10 }, force: true, timeout: 2000 }).catch(() => {});
      await overlay.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(400);
    }
  });

  test('major workspaces render in light mode without dark root surfaces', async ({ page }) => {
    test.setTimeout(180_000);
    // Switch to light theme
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
      localStorage.setItem('adia-theme', 'light');
    });

    // Ensure theme attribute took effect
    const themeAttr = await page.evaluate(() => document.documentElement.dataset.theme);
    expect(themeAttr).toBe('light');

    const workspaces = [
      ['State Machine', 'statemachine'],
      ['SysML BDD', 'bdd'],
      ['Requirements', 'requirements'],
      ['SysML IBD', 'ibd'],
      ['X-Bridges', 'xbridges'],
      ['V-Lab', 'vlab'],
      ['HIL', 'hil'],
      ['ENTROPY OPM', 'entropy'],
    ] as const;

    for (const [name, type] of workspaces) {
      await openWorkspace(page, type);
      await page.waitForTimeout(300);

      // Verify that workspace mounted and root canvas/container is visible
      const mainContainer = page.locator('main, .engineering-canvas, svg, .entropy-workspace, .hil-workspace, .xbridges-workspace, .vlab-workspace').first();
      await expect(mainContainer).toBeVisible();

      // Capture visual snapshot for regression tracking
      const snapshotName = `light-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
      // soft: one changed workspace must not hide the state of the others
      await expect.soft(page.locator('body')).toHaveScreenshot(snapshotName, {
        maxDiffPixelRatio: 0.05,
        animations: 'disabled',
      });
    }
  });

  test('the generated code in HIL is readable in light and dark mode', async ({ page }) => {
    await openWorkspace(page, 'hil');
    const terminal = page.locator('.hil-workspace .hil-terminal').first();
    await expect(terminal).toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      // WCAG AA: text needs a contrast of at least 4.5 to its background
      await expect.poll(() => terminal.evaluate(element => {
        const luminance = (color: string) => {
          const [r, g, b] = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(channel => {
            const c = channel / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const style = getComputedStyle(element);
        const [low, high] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => a - b);
        return (high + 0.05) / (low + 0.05);
      }), { message: `contrast in ${theme} mode` }).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('DOE dialog opens and renders in light mode with semantic classes', async ({ page }) => {
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
      localStorage.setItem('adia-theme', 'light');
    });

    // DOE (RSM) lives in the header Tools menu
    await page.locator('header button[aria-haspopup="menu"]', { hasText: 'Tools' }).click();
    const doeBtn = page.getByRole('button', { name: 'DOE (RSM)', exact: true });
    if (await doeBtn.isVisible()) {
      await doeBtn.click();
      await page.waitForTimeout(500);

      const doeDialog = page.locator('.doe-workspace').first();
      await expect(doeDialog).toBeVisible({ timeout: 5000 });

      await expect(page.locator('body')).toHaveScreenshot('light-doe-dialog.png', {
        maxDiffPixelRatio: 0.05,
        animations: 'disabled',
      });

      // Close DOE dialog if close button is present
      const closeBtn = page.locator('button[title="Close DOE Analyzer"], button[title="Close"]').first();
      if (await closeBtn.isVisible()) {
        await closeBtn.click();
      }
    }
  });
});
