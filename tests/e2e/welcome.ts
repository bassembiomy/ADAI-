import { expect, type Page } from '@playwright/test';

/**
 * Closes the welcome screen. One look right after page.goto is not enough: the screen can be drawn a moment later, or
 * Escape can arrive before it listens. Then it stays and covers what the test waits for.
 */
export async function closeWelcome(page: Page): Promise<void> {
  const welcome = page.getByTestId('welcome-overlay');
  await page.locator('#root > *').first().waitFor({ state: 'attached', timeout: 30_000 });
  await expect(async () => {
    if (await welcome.isVisible()) await page.keyboard.press('Escape');
    await expect(welcome).toHaveCount(0, { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}
