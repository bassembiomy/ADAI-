/** Report, validation, code, Save, reopen, the language switch. */
export default async ({ page, id, tab, check, expect, shot, OUT, HOME, FILES, join, readFileSync, closeWelcome }) => {
  const report = page.frameLocator('iframe[title*="eport"]');
  for (const scope of ['full', 'views', 'requirements']) {
    await check('Report', `Report, scope ${scope}`, async () => {
      await id('v2-model-tab').click(); await page.getByRole('button', { name: 'File', exact: true }).click();
      await page.locator('[data-help-feature="app-report-generate"]').first().click();
      await id(`v2-report-scope-${scope}`).check(); await id('v2-report-generate').click();
      await expect(report.locator('[data-chapter="summary"]')).toBeVisible({ timeout: 40_000 });
      const chapters = await report.locator('[data-chapter]').evaluateAll(list => list.map(item => item.getAttribute('data-chapter')));
      const text = await report.locator('body').innerText();
      expect(text).not.toMatch(/undefined|\[object Object\]|NaN/);
      await shot(`report-${scope}`);
      const counts = await report.locator('[data-count]').evaluateAll(list => list.map(item => `${item.getAttribute('data-count')} ${item.textContent}`));
      const broken = await report.locator('a[href^="#"]').evaluateAll(list => list.filter(item => item.getAttribute('href').length > 1 && !item.ownerDocument.getElementById(decodeURIComponent(item.getAttribute('href').slice(1)))).length);
      expect(broken, 'links that lead nowhere').toBe(0);
      const figures = await report.locator('[data-view] svg').count();
      await page.locator('[data-testid="report-preview-close"]').click();
      return `chapters ${chapters.join(', ')}; ${counts.join(', ')}; ${figures} figures`;
    });
    if (await page.locator('[data-testid="report-preview-close"]').isVisible()) await page.locator('[data-testid="report-preview-close"]').click();
  }
  await check('Code', 'Validate', async () => {
    const chart = page.getByRole('tab', { name: /Control/ }); if (await chart.count()) await chart.first().click();
    await page.locator('[data-help-feature="app-validate"]').first().click(); await page.waitForTimeout(3000); await shot('validate');
    const alert = page.locator('[role="alertdialog"]'); const text = await alert.count() ? (await alert.first().innerText()).replace(/\s+/g, ' ') : '';
    expect(text).toBe('');
  });
  await check('Code', 'Generate C/H', async () => {
    await page.locator('[title="Generate C/H Embedded Code"]').first().click();
    await expect(page.getByRole('button', { name: 'production/sm_core.c' })).toBeVisible({ timeout: 60_000 });
    await shot('code'); await page.keyboard.press('Escape'); await page.mouse.click(5, 5);
  });
  const save = async name => { const download = page.waitForEvent('download'); await page.getByTitle(/^Save/).first().click(); await (await download).saveAs(join(OUT, name)); return JSON.parse(readFileSync(join(OUT, name), 'utf8')); };
  let saved;
  await check('Save', 'Save, reopen, save again: the same model', async () => {
    await id('v2-model-tab').click(); saved = await save('FullTest.adia');
    await page.reload(); await closeWelcome();
    await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(join(OUT, 'FullTest.adia'));
    await expect(id('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 }); await expect(id('v2-problems')).toContainText('0 errors', { timeout: 30_000 });
    const again = await save('FullTest-again.adia');
    expect(again.sysmlV2.files).toEqual(saved.sysmlV2.files); expect(again.states).toEqual(saved.states); expect(saved.states.filter(state => state.isActive)).toEqual([]); expect(again.sysmlV2.layouts).toEqual(saved.sysmlV2.layouts); expect(again.sysmlV2.stateMachines).toEqual(saved.sysmlV2.stateMachines);
    for (const file of FILES.filter(item => item !== 'DeliveryDrone.sysml')) expect(saved.sysmlV2.files.find(item => item.path === file).text).toBe(readFileSync(join(HOME, file), 'utf8'));
    return `${saved.sysmlV2.files.length} files`;
  });
  await check('Save', 'After reopening, the verification run gives the same verdicts', async () => {
    await tab('matrix'); await id('v2-matrix-run').click();
    const got = {}; const wanted = { 'R-1': 'TRUE', 'R-3': 'FALSE', 'R-4': 'TRUE', 'R-5': 'TRUE', 'R-7': 'TRUE' };
    await expect.poll(async () => { for (const name of Object.keys(wanted)) got[name] = await id(`v2-verdict-${name}`).textContent(); return got; }, { timeout: 40_000 }).toEqual(wanted);
  });
};
