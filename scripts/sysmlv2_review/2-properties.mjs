/** The property form of every element of the Containment tree, walked with the keyboard as a user does. */
export default async ({ page, tab, check, expect, explorer, OUT, join, writeFileSync }) => {
  await check('Properties', 'The property form of every element of the model', async () => {
    await tab('diagram');
    const tree = page.getByRole('tree', { name: 'Model' });
    await tree.getByRole('treeitem').first().click();
    await tree.press('Home');
    const cursor = explorer.locator('.v2-row-cursor');
    const label = async () => (await cursor.getAttribute('title')) ?? '';
    // Close the areas, open Containment.
    for (let i = 0; i < 40; i++) {
      if (await cursor.getAttribute('aria-expanded') === 'true') await tree.press('ArrowLeft');
      if (/^Containment/.test(await label())) break;
      await tree.press('ArrowDown');
    }
    expect(await label()).toMatch(/^Containment/);
    await tree.press('ArrowRight');
    const inspector = page.locator('.v2-dock').getByTestId('v2-inspector');
    const seen = []; const bad = []; let last = '';
    for (let i = 0; i < 900; i++) {
      await tree.press('ArrowDown');
      const now = await label();
      if (/^Libraries/.test(now)) break;
      if (await cursor.getAttribute('aria-expanded') === 'false') await tree.press('ArrowRight');
      await cursor.click();
      const kind = /«(.*)»/.exec(now)?.[1] ?? '?';
      const ok = await expect(inspector.locator('[data-testid="v2-form-section"], [data-testid^="v2-row-"], [data-testid^="v2-field-"]').first()).toBeVisible({ timeout: 4000 }).then(() => true, () => false);
      const text = await inspector.innerText();
      if (!ok || /undefined|\[object|NaN/.test(text)) bad.push(`${now}: ${text.replace(/\s+/g, ' ').slice(0, 100)}`);
      seen.push(`${kind}\t${now}`); last = now;
    }
    writeFileSync(join(OUT, 'properties.txt'), seen.join('\n'));
    expect(bad, 'elements without a proper form').toEqual([]);
    return `${seen.length} elements of ${new Set(seen.map(item => item.split('\t')[0])).size} kinds; last ${last}`;
  });
};
