// Planner-owned acceptance: a mistake in the model is announced, explained and led to (after Cameo's Validation Results).
import { expect, test, type Page } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 } });

const model = (body: string) => `package M {\n\tprivate import ScalarValues::*;\n\tpart def Engine;\n${body}\n}\n`;
const GOOD = model('\tpart def Car { part e : Engine; }\n\tpart car : Car;');
const TYPO = model('\tpart def Car { part e : Engin; }\n\tpart car : Car;');
const UNTYPED = model('\tpart def Car { part e : Engine; part wheel; }\n\tpart car : Car;');

async function setText(page: Page, text: string) {
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(text);
  await page.getByTestId('v2-text-apply').click();
  await expect(page.getByTestId('v2-text-apply')).toBeDisabled();
}
async function start(page: Page, text: string) {
  await page.goto('/');
  if (await page.getByTestId('welcome-overlay').isVisible().catch(() => false)) await page.keyboard.press('Escape');
  await expect(page.getByTestId('modeling-language-dialog')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await setText(page, text);
}

test('a new error is announced with its reason and repair, once, and goes away when it is repaired', async ({ page }) => {
  await start(page, GOOD);
  await expect(page.getByTestId('v2-problem-alert')).toHaveCount(0);
  await setText(page, TYPO);
  const alert = page.getByTestId('v2-problem-alert');
  await expect(alert).toBeVisible();
  await expect(alert).toHaveAttribute('role', 'alert');
  await expect(alert).toContainText('Engin');
  await expect(alert).toContainText(/why/i);
  await expect(alert).toContainText(/how to fix/i);
  await alert.getByRole('button', { name: 'Close' }).click();
  await expect(alert).toHaveCount(0);
  // The same error is not announced again by another change.
  await setText(page, TYPO.replace('part car', 'part car2'));
  await page.waitForTimeout(800);
  await expect(alert).toHaveCount(0);
  await expect(page.getByTestId('v2-problems')).toContainText('1 error');
  await setText(page, GOOD);
  await expect(page.getByTestId('v2-problems')).toContainText('0 errors');
  await setText(page, TYPO); // it is new again
  await expect(alert).toBeVisible();
  await setText(page, TYPO.replace('part car', 'part def Engine;\n\tpart car')); // the newest mistake comes first
  await expect(alert).toContainText(/twice/i);
  await expect(alert).toContainText(/1 more/);
  await setText(page, GOOD);
  await expect(alert).toHaveCount(0); // no message about a mistake that is repaired
});

test('warnings and information do not interrupt', async ({ page }) => {
  await start(page, GOOD);
  await setText(page, UNTYPED);
  await page.waitForTimeout(800);
  await expect(page.getByTestId('v2-problem-alert')).toHaveCount(0);
});

test('the problems tab explains every message, filters, and leads to the place', async ({ page }) => {
  await start(page, model('\tpart def Car { part e : Engin; part wheel; }\n\tpart car : Car;\n\trequirement heavy { doc /* The car is light. */ }'));
  await page.getByTestId('v2-problems').click(); // the count in the header opens the list
  await expect(page.getByTestId('v2-tab-problems')).toHaveAttribute('aria-selected', 'true');
  const rows = page.getByTestId('v2-problem-row');
  await expect(rows.first()).toContainText(/Engin/); // errors first
  expect(await rows.count()).toBeGreaterThanOrEqual(4);
  await rows.first().click();
  const detail = page.getByTestId('v2-problem-detail');
  await expect(detail).toContainText(/why/i);
  await expect(detail).toContainText(/how to fix/i);
  await expect(detail).toContainText('Engine'); // the name that was meant
  await page.getByTestId('v2-problem-severity').selectOption('error');
  await expect(rows).toHaveCount(1);
  await page.getByTestId('v2-problem-severity').selectOption('all');
  await page.getByTestId('v2-problem-search').fill('wheel');
  for (const text of await rows.allTextContents()) expect(text).toContain('wheel');
  await rows.first().click();
  await detail.getByRole('button', { name: 'Show in diagram' }).click();
  await expect(page.getByTestId('v2-tab-diagram')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.v2-dock').getByTestId('v2-inspector')).toContainText('wheel');
  await page.getByTestId('v2-tab-problems').click();
  await page.getByTestId('v2-problem-search').fill('Engin');
  await rows.first().click();
  await detail.getByRole('button', { name: 'Go to text' }).click();
  await expect(page.getByTestId('v2-text-editor')).toBeFocused();
  expect(await page.getByTestId('v2-text-editor').evaluate((node: HTMLTextAreaElement) => node.value.slice(node.selectionStart, node.selectionEnd))).toBe('Engin');
});

test('the faulty element is marked in the tree, its closed owners and the diagram', async ({ page }) => {
  await start(page, TYPO);
  await page.getByTestId('v2-tab-diagram').click();
  const car = page.getByTestId('v2-explorer').getByRole('treeitem').filter({ hasText: /^Car/ }).first();
  await expect(car.getByTestId('v2-mark-error')).toBeVisible(); // something inside Car is wrong
  const node = page.locator('.react-flow__node').filter({ hasText: 'Car' }).filter({ hasText: 'part def' }).first();
  await expect(node.getByTestId('v2-mark-error')).toBeVisible();
  await setText(page, GOOD);
  await page.getByTestId('v2-tab-diagram').click();
  await expect(page.getByTestId('v2-mark-error')).toHaveCount(0);
});

test('a refused change says why and what to do instead', async ({ page }) => {
  await start(page, GOOD);
  await page.getByTestId('v2-explorer').getByText('Engine', { exact: true }).click();
  await page.keyboard.press('F2');
  await page.getByLabel('New name').fill('Car');
  await page.keyboard.press('Enter');
  const notice = page.getByTestId('v2-refusal');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText(/how to fix/i);
});

test('MagicGrid checks are switched on by the user and stay on', async ({ page }) => {
  await start(page, GOOD);
  await page.getByTestId('v2-tab-problems').click();
  const box = page.getByTestId('v2-check-method');
  await expect(box).not.toBeChecked();
  await expect(page.getByTestId('v2-problem-row').filter({ hasText: /use case/i })).toHaveCount(0);
  await box.check();
  await expect(page.getByTestId('v2-problem-row').filter({ hasText: /use case/i }).first()).toBeVisible();
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-tab-problems').click();
  await expect(box).toBeChecked();
  const download = page.waitForEvent('download');
  await page.getByTestId('v2-problem-csv').click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);
});

test('a simple mistake is repaired with one click, from the alert and from the list, and can be undone', async ({ page }) => {
  await start(page, GOOD);
  await setText(page, TYPO);
  const text = () => page.getByTestId('v2-text-editor').inputValue();
  await page.getByTestId('v2-problem-alert').getByTestId('v2-fix').first().click();
  await expect(page.getByTestId('v2-problem-alert')).toHaveCount(0);
  await expect(page.getByTestId('v2-problems')).toContainText('0 errors');
  expect(await text()).toBe(GOOD);
  await page.getByTestId('v2-undo').click();
  await expect(page.getByTestId('v2-problems')).toContainText('1 error');
  await page.getByTestId('v2-tab-problems').click();
  await page.getByTestId('v2-problem-row').first().click();
  await expect(page.getByTestId('v2-problem-detail').getByTestId('v2-fix').first()).toContainText('Engine');
  await page.getByTestId('v2-problem-detail').getByTestId('v2-fix').first().click();
  await expect(page.getByTestId('v2-problems')).toContainText('0 errors');
  await page.getByTestId('v2-tab-text').click();
  expect(await text()).toBe(GOOD);
});

test('no repair button where a decision is needed, and none over text that is not applied yet', async ({ page }) => {
  await start(page, GOOD);
  await setText(page, model('\tpart q : Zzyzx;'));
  await expect(page.getByTestId('v2-problem-alert')).toBeVisible();
  await expect(page.getByTestId('v2-fix')).toHaveCount(0);
  await setText(page, TYPO);
  await expect(page.getByTestId('v2-problem-alert').getByTestId('v2-fix').first()).toBeEnabled();
  await page.getByTestId('v2-text-editor').fill(TYPO + '// draft\n');
  await expect(page.getByTestId('v2-problem-alert').getByTestId('v2-fix').first()).toBeDisabled();
});
