import { test, expect } from '@playwright/test';
import { openWorkspace } from './workspaceNavigation';

test('X-Bridges learning lab stays running after worker compilation', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    // The app looks for an optional local Ollama server at start; without one the browser logs the refused request.
    const isOllamaProbe = message.location().url.startsWith('http://127.0.0.1:11434/');
    if (message.type() === 'error' && !isOllamaProbe) errors.push(message.text());
  });

  await page.goto('/?projectName=adia', { waitUntil: 'domcontentloaded' });
  const overlay = page.locator('[data-testid="welcome-overlay"], .fixed.inset-0.z-\\[9999\\]');
  if (await overlay.count()) {
    await page.keyboard.press('Escape');
    await overlay.first().click({ position: { x: 10, y: 10 }, force: true, timeout: 2000 }).catch(() => {});
  }

  await openWorkspace(page, 'xbridges');
  await page.getByRole('button', { name: 'Labs', exact: true }).click();
  await page.getByText('LMS System Identification Lab', { exact: true }).click();
  await page.getByRole('button', { name: 'Run Engine', exact: true }).click();
  await page.waitForTimeout(1_000);

  await expect(page.getByRole('button', { name: 'Stop Engine', exact: true })).toBeVisible();
  await page.waitForTimeout(1_000);
  await expect(page.getByRole('button', { name: 'Stop Engine', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
