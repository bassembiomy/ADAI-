import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
/** Libraries, parameters, versions, external access, language switch. After Save: the delivered file is not touched. */
export default async ({ page, id, tab, check, expect, shot, textOf, undoTo }) => {
  const LIB = 'DroneLibrary';
  await check('Libraries', 'The library package is saved on the shelf, exported, and removed from it', async () => {
    await tab('libraries');
    if (await page.getByText('cannot be reached').count()) { const folder = mkdtempSync(join(tmpdir(), 'adia-review-')); await page.getByRole('button', { name: 'Change folder...' }).or(page.getByRole('button', { name: /Change folder/ })).first().click(); const box = page.getByLabel(/folder/i).or(page.getByPlaceholder(/folder/i)).first(); await box.fill(folder); await box.press('Enter'); await expect(id('v2-lib-folder')).toHaveText(folder); }
    await id('v2-lib-save-new').click(); await id('v2-lib-package').selectOption({ label: LIB }); await id('v2-lib-version').fill('1.0.0'); await id('v2-lib-save').click();
    await expect(id(`v2-lib-shelf-${LIB}`)).toBeVisible({ timeout: 20_000 }); await shot('libraries');
    const download = page.waitForEvent('download'); await id(`v2-lib-export-${LIB}`).click(); const name = (await download).suggestedFilename();
    await id(`v2-lib-delete-${LIB}`).click(); await id('v2-lib-confirm-yes').click(); await expect(id(`v2-lib-shelf-${LIB}`)).toHaveCount(0);
    return name;
  });
  await check('Libraries', 'A standard library is found and imported', async () => {
    await tab('libraries'); await id('v2-lib-search').fill('ShapeItems'); await id('v2-lib-import-ShapeItems').click();
    await expect(id('v2-lib-standard').getByTestId('v2-lib-std-ShapeItems')).toContainText(/imported/i, { timeout: 20_000 });
    await expect(id('v2-problems')).toContainText('0 errors'); await undoTo(1);
  });
  await check('Parameters', 'The tab opens and explains itself without a design', async () => {
    await tab('parameters'); await page.waitForTimeout(500); await shot('parameters');
    const text = (await page.locator('.v2-params, [data-help-topic]').filter({ has: id('v2-param-link-design') }).last().innerText()).replace(/\s+/g, ' ');
    expect(text.length).toBeGreaterThan(20); return text.slice(0, 200);
  });
  await check('Configuration', 'Repository, branch, commit, compare, tag, merge', async () => {
    await tab('cm'); await id('v2-cm-name').fill('Drone'); await id('v2-cm-create').click();
    await id('v2-cm-branch-name').fill('lighter'); await id('v2-cm-branch-create').click(); await expect(id('v2-cm-branch').locator('option')).toHaveCount(2);
    const before = await textOf('DeliveryDrone.sysml');
    await id('v2-text-editor').fill(before.replace('= 1.4 [kg]', '= 1.1 [kg]')); await id('v2-text-apply').click(); await expect(id('v2-text-apply')).toBeDisabled();
    await tab('cm'); await id('v2-cm-description').fill('lighter frame'); await id('v2-cm-commit').click(); await expect(id('v2-cm-history')).toContainText('lighter frame');
    await id('v2-cm-tag-name').fill('v1'); await id('v2-cm-tag-create').click(); await expect(id('v2-cm-history')).toContainText('tag v1');
    await id('v2-cm-base').selectOption({ index: 2 }); await id('v2-cm-compare').selectOption({ index: 1 }); await id('v2-cm-diff').click(); await expect(id('v2-cm-differences')).toBeVisible();
    const differences = (await id('v2-cm-differences').innerText()).replace(/\s+/g, ' ');
    await id('v2-cm-branch').selectOption({ label: 'main' }); await expect.poll(() => textOf('DeliveryDrone.sysml')).toBe(before);
    await tab('cm'); await id('v2-cm-merge-source').selectOption({ index: 1 }); await id('v2-cm-merge').click();
    await expect.poll(() => textOf('DeliveryDrone.sysml')).toContain('= 1.1 [kg]'); await tab('cm'); await shot('configuration');
    return differences.slice(0, 200);
  });
  await check('Configuration', 'External access: the API answers with the token only, until switched off', async () => {
    await tab('cm'); await id('v2-external-enable').click(); const token = await id('v2-external-token').textContent(); const base = new URL(await id('v2-external-address').textContent()).origin;
    const ask = headers => fetch(`${base}/projects`, { headers }).then(answer => answer.status);
    expect(await ask({ authorization: `Bearer ${token}` })).toBe(200); expect(await ask({})).toBe(401);
    await id('v2-external-disable').click(); await expect(id('v2-external-status')).toHaveText('Off');
  });
  await check('Shell', 'Light and dark theme, help, switch to SysML v1.6 and back', async () => {
    await tab('diagram'); await page.getByRole('button', { name: /^Light$/ }).click(); await page.waitForTimeout(500); await shot('light'); await page.getByRole('button', { name: /^Dark$/ }).click();
    await page.getByRole('button', { name: /v1\.6/ }).click(); await page.waitForTimeout(2500); await shot('v1');
    await page.getByRole('button', { name: /^v2$/ }).click(); await expect(id('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
    await expect(id('v2-problems')).toContainText('0 errors', { timeout: 30_000 }); expect(await textOf('DeliveryDrone.sysml')).toContain('package <DD> DeliveryDrone');
  });
};
