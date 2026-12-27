/** Run tests of the code dialog: the generated C and its unit tests are really compiled and run on this computer. */
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { closeWelcome } from './welcome';

test.use({ viewport: { width: 1440, height: 900 } });
test.setTimeout(150_000);

async function generate(page: Page, project: string, codeOnly = false) {
  await page.goto('/');
  await closeWelcome(page);
  await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(project);
  await expect(page.locator('input[data-help-feature="app-project-name"]')).toHaveValue(new RegExp(project.replace(/\.adia$/, '')), { timeout: 60_000 });
  if (codeOnly) {
    await page.getByRole('button', { name: 'Code', exact: true }).click();
    await page.getByRole('menuitem', { name: /code only/i }).or(page.getByTitle(/^Generate only the C\/H files/)).first().click();
  } else await page.getByTitle('Generate C/H Embedded Code').click();
  await expect(page.getByRole('button', { name: /sm_core\.c$/ }).first()).toBeVisible({ timeout: 90_000 });
}

test('compiles and runs the unit tests, shows the result and adds it to the package', async ({ page }, info) => {
  await generate(page, 'XB_Showcase.adia');
  await page.getByRole('button', { name: 'Run tests' }).click();
  const result = page.getByTestId('generated-tests-result');
  await expect(result).toHaveAttribute('data-state', 'passed', { timeout: 60_000 });
  await expect(result).toContainText(/All \d+ unit tests passed/);
  await expect(result).toContainText(/gcc|clang/i);
  await page.screenshot({ path: info.outputPath('passed.png') });

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Files' }).click();
  const zip = await JSZip.loadAsync(readFileSync(await (await download).path()));
  const text = await zip.file('verification/unit_test_results.md')!.async('string');
  expect(text).toContain('- Result: PASS');
  expect(text).toMatch(/- Tests passed: [1-9]\d*\n- Tests failed: 0/);
});

test('shows a failure, a missing compiler and cancels', async ({ page }) => {
  let release = () => {};
  const cancelled = new Promise<void>((resolve) => { release = resolve; });
  let answer: object = { ok: true, planned: 2, passed: 1, failed: 1, compiler: 'gcc 1', compileMs: 1, runMs: 1, failures: [{ id: 'SM-TC-X', message: 'Expected a == 1, got 2' }] };
  await page.route('**/generated-tests', async (route) => {
    if (route.request().postDataJSON().action === 'cancel') {
      release();
      return route.fulfill({ json: { ok: true } });
    }
    if ('wait' in answer) {
      await cancelled;
      return route.fulfill({ json: { ok: false, code: 'CANCELLED', message: '' } });
    }
    return route.fulfill({ json: answer });
  });
  await generate(page, 'XB_Showcase.adia');
  const button = page.locator('[data-help-feature="app-code-tests"]');
  const result = page.getByTestId('generated-tests-result');
  await button.click();
  await expect(result).toHaveAttribute('data-state', 'failed');
  await expect(result).toContainText('SM-TC-X');
  await expect(result).toContainText('Expected a == 1, got 2');
  answer = { ok: false, code: 'NO_COMPILER', message: 'No C compiler was found on this computer.' };
  await button.click();
  await expect(result).toHaveAttribute('data-state', 'stopped');
  await expect(result).toContainText('No C compiler was found');
  answer = { wait: true };
  await button.click();
  await expect(result).toHaveAttribute('data-state', 'running');
  await expect(button).toHaveText('Cancel tests');
  await button.click();
  await expect(result).toContainText('Test run cancelled');
  await expect(button).toHaveText('Run tests');
});

test('is disabled for a package without tests, and refuses requests of other pages', async ({ page, request }) => {
  await generate(page, 'XB_Showcase.adia', true);
  await expect(page.getByRole('button', { name: 'Run tests' })).toBeDisabled();
  const post = (headers: Record<string, string>, data = '{"action":"cancel"}') => request.post('/generated-tests', { headers, data });
  expect((await post({ 'content-type': 'application/json', origin: 'https://example.com' })).status()).toBe(403);
  expect((await post({ 'content-type': 'application/json', host: 'example.com' })).status()).toBe(403);
  expect((await post({ 'content-type': 'text/plain' })).status()).toBe(405);
  expect((await post({ 'content-type': 'application/json' })).status()).toBe(200);
});
