/** Every kind of the tree menu. SHARD=0/4 .. 3/4 does a quarter, so that four runs can go at the same time. */
export default async ({ page, id, tab, check, expect, row, search, textOf, undoTo, shot }) => {
  const FILE = 'DeliveryDrone.sysml';
  const [part, parts] = (process.env.SHARD ?? '0/1').split('/').map(Number);
  const undos = async before => { let n = 0; while (await textOf(FILE) !== before && n < 6) { await undoTo(1); n++; } expect(await textOf(FILE)).toBe(before); };
  await check('Creation', `Every kind the tree menu offers for a part definition is created and undone (${part + 1} of ${parts})`, async () => {
    const before = await textOf(FILE); await tab('diagram');
    await search('Camera'); await row('Camera').click({ button: 'right' });
    await page.waitForTimeout(1500); // the kernel answers what a part definition may own
    let kinds = (await id('v2-tree-menu').locator('[data-testid^="v2-menu-create-"]').evaluateAll(list => list.map(item => item.getAttribute('data-testid').slice('v2-menu-create-'.length))));
    await page.keyboard.press('Escape');
    const all = kinds.length; kinds = kinds.filter((_, index) => index % parts === part);
    const failed = []; const needs = []; let made = 0;
    for (const kind of kinds) {
      try {
        await search('Camera'); await row('Camera').click({ button: 'right' });
        await id('v2-menu-search').fill(''); const entry = id(`v2-menu-create-${kind}`);
        if (await entry.getAttribute('aria-disabled') === 'true') { needs.push(`${kind} (closed: ${await entry.getAttribute('title')})`); await page.keyboard.press('Escape'); continue; }
        await entry.click({ timeout: 4000 });
        const confirm = id('v2-create-confirm'); const dialog = page.getByRole('dialog');
        await dialog.first().waitFor({ timeout: 1500 }).catch(() => {});
        if (await dialog.count()) {
          const name = id('v2-create-name');
          if (await name.isVisible() && !await name.inputValue()) await name.fill('newOne');
          if (!await confirm.isVisible() || !await confirm.isEnabled()) { needs.push(kind); await dialog.getByRole('button', { name: 'Cancel' }).first().click(); await expect(dialog).toHaveCount(0); continue; }
          await confirm.click();
          if (!await expect(dialog).toHaveCount(0, { timeout: 4000 }).then(() => true, () => false)) {
            needs.push(`${kind} ("${(await dialog.locator('[role="alert"], .v2-warning, .v2-error').first().innerText({ timeout: 800 }).catch(() => 'no message')).slice(0, 80)}")`);
            await dialog.getByRole('button', { name: 'Cancel' }).first().click(); await expect(dialog).toHaveCount(0); continue;
          }
        }
        await page.waitForTimeout(300); made++;
        if (!/^0 errors/.test(await id('v2-problems').textContent())) failed.push(`${kind}: ${await id('v2-problems').textContent()}`);
        await undoTo(1);
      } catch (error) { await shot(`creation-${kind}`); console.log(kind, 'after', kinds[kinds.indexOf(kind) - 1], 'menu', await id('v2-tree-menu').count(), 'rows', await row('Camera').count(), await id('v2-problems').textContent()); failed.push(`${kind}: ${String(error.message).replace(/\s+/g, ' ').slice(0, 700)}`); for (let i = 0; i < 3; i++) await page.keyboard.press('Escape'); await undos(before); await tab('diagram'); }
    }
    await undos(before);
    expect(failed).toEqual([]);
    return `${all} kinds offered, ${kinds.length} here, ${made} created with a name only, ${needs.length} ask for more first: ${needs.join(', ')}`;
  });
};
