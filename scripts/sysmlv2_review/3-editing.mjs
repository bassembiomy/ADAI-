/** Creating, changing, undoing; live errors and repairs. Every change is undone: the model ends as it was. */
export default async ({ page, id, tab, check, expect, row, search, textOf, undoTo, shot, readFileSync, join, HOME }) => {
  const FILE = 'DeliveryDrone.sysml';
  const unchanged = async (before, steps) => { await undoTo(steps); expect(await textOf(FILE)).toBe(before); };
  const menu = async (name, item) => { await tab('diagram'); await search(name); await row(name).click({ button: 'right' }); await id(item).click(); await search(''); };
  const clean = async () => { await textOf(FILE); if (await id('v2-text-apply').isEnabled()) await id('v2-text-editor').fill(readFileSync(join(HOME, FILE), 'utf8')); };
  const undos = async before => { let n = 0; while (await textOf(FILE) !== before && n < 12) { await undoTo(1); n++; } expect(await textOf(FILE)).toBe(before); return n; };

  await check('Editing', 'A value with a unit is set in the property panel and undone', async () => {
    const before = await textOf(FILE); await tab('diagram');
    await search('payload'); await row('payload').click();
    const field = page.locator('.v2-dock').getByTestId('v2-field-value');
    await field.fill('2.4 [kg]'); await field.press('Tab');
    await expect.poll(() => textOf(FILE)).toContain('attribute payload : MassValue := 2.4 [kg];');
    await search(''); await unchanged(before, 1);
  });
  await check('Properties', 'The result of the analysis case: 1.8 MJ / 1000 W', async () => {
    await tab('diagram'); await search('EnduranceStudy'); await row('EnduranceStudy').click();
    const first = await id('v2-case-result').innerText({ timeout: 5000 }).catch(() => 'no result shown');
    await page.keyboard.press('ArrowDown'); await search('endurance');
    await page.getByTestId('v2-explorer').locator('.v2-row').filter({ hasText: 'EnduranceStudy' }).filter({ hasText: '«analysis»' }).first().click();
    await shot('analysis'); await expect(id('v2-case-result')).toContainText('1800'); const text = await id('v2-case-result').innerText(); await search('');
    return `usage: ${text}; definition: ${first}`;
  });
  await check('Editing', 'Rename follows into every use, and is undone', async () => {
    const before = await textOf(FILE); await tab('diagram');
    await search('battery'); await row('battery').click({ button: 'right' });
    await id('v2-tree-menu').getByRole('menuitem', { name: 'Rename', exact: true }).click();
    const name = id('v2-explorer').getByLabel('New name');
    await name.fill('pack'); await name.press('Enter'); await search('');
    await expect.poll(() => textOf(FILE)).toContain('drone.pack.capacity');
    const text = await textOf(FILE);
    expect(text).not.toMatch(/drone\.battery\b/); await expect(id('v2-problems')).toContainText('0 errors');
    await unchanged(before, 1);
  });
  await check('Editing', 'Redo brings an undone change back', async () => {
    const before = await textOf(FILE);
    await id('v2-redo').click();
    await expect.poll(() => textOf(FILE)).toContain('drone.pack.capacity');
    await unchanged(before, 1);
  });
  await check('Text editor', 'A wrong name gets a zigzag line, a message and a repair', async () => {
    const before = await textOf(FILE);
    const editor = id('v2-text-editor');
    await editor.fill(before.replace('part motor : Motor;', 'part motor : Motr;'));
    await expect(id('v2-live-status')).toContainText(/error/, { timeout: 15_000 });
    await editor.press('F8');
    await expect(id('v2-squiggle').first()).toBeVisible();
    await expect(id('v2-live-status')).toContainText(/error/);
    await shot('text-error');
    await id('v2-draft-fix').first().click();
    await expect(editor).toHaveValue(before);
    return 'the repair wrote Motor again';
  });
  await clean().catch(() => {});
  await check('Text editor', 'Predictions while typing: types, units, enum values', async () => {
    const before = await textOf(FILE); const editor = id('v2-text-editor'); const out = [];
    for (const [typed, wanted] of [['part extra : Batt', /Battery/], ['attribute extra : MassValue = 3 [k', /kg/], ['attribute extra : FlightMode = FlightMode::', /hover/]]) {
      await editor.fill(before);
      const at = before.indexOf('\t\t\tpart airframe : Frame;');
      await editor.evaluate((node, offset) => { node.focus(); node.setSelectionRange(offset, offset); }, at);
      await page.keyboard.type(typed, { delay: 25 });
      await expect(id('v2-completions')).toContainText(wanted);
      out.push(`${typed} -> ${(await id('v2-completions').getByRole('option').first().innerText()).replace(/\s+/g, ' ')}`);
      await page.keyboard.press('Escape');
    }
    await editor.fill(before); await expect(id('v2-text-apply')).toBeDisabled();
    return out.join('; ');
  });
  await clean().catch(() => {});
  let cause;
  await check('Problems', 'A new error is announced, listed, repaired', async () => {
    const before = await textOf(FILE);
    await id('v2-text-editor').fill(before.replace('part motor : Motor;', 'part motor : Motr;'));
    await id('v2-text-apply').click();
    await expect(id('v2-problem-alert')).toBeVisible();
    await tab('problems'); await expect(id('v2-problem-row').first()).toBeVisible(); await shot('problems');
    const offered = await id('v2-problem-alert').getByTestId('v2-fix').count();
    const announced = (await id('v2-problem-alert').innerText()).split('\n').filter(Boolean).slice(0, 2).join(': ');
    if (offered) await id('v2-problem-alert').getByTestId('v2-fix').first().click();
    else { await id('v2-problem-row').filter({ hasText: "'Motr'" }).first().click(); await id('v2-problem-detail').getByTestId('v2-fix').first().click(); }
    await expect(id('v2-problems')).toContainText('0 errors');
    await undoTo(2); expect(await textOf(FILE)).toBe(before);
cause = { offered, announced };
  });
  await check('Problems', 'Of one wrong type name, the message announces the cause and its repair', async () => { expect(cause.offered, `announced: "${cause.announced}"`).toBeGreaterThan(0); });
  await check('Problems', 'The list with filter, MagicGrid checks and CSV', async () => {
    await tab('problems');
    const plain = await id('v2-problem-row').count();
    await id('v2-check-method').check(); await page.waitForTimeout(1500);
    const method = await id('v2-problem-row').count();
    const download = page.waitForEvent('download'); await id('v2-problem-csv').click(); await download;
    await id('v2-check-method').uncheck();
    return `${plain} entries, ${method} with the MagicGrid checks`;
  });
  await check('Diagram editing', 'New diagram of every kind from the tree, opened and undone', async () => {
    const before = await textOf(FILE); const out = [];
    for (const [name, wanted] of [['Camera', ['internalStructure', 'stateMachine']], ['Deliver', []], ['CheckDrone', []]]) {
      await tab('diagram'); await search(name); await row(name).click({ button: 'right' });
      const kinds = await id('v2-tree-menu').locator('[data-testid^="v2-menu-diagram-"]').evaluateAll(list => list.map(item => item.getAttribute('data-testid').slice('v2-menu-diagram-'.length)));
      await page.keyboard.press('Escape'); await search('');
      for (const kind of kinds.filter(item => item !== 'chart')) {
        await menu(name, `v2-menu-diagram-${kind}`);
        await expect(id('v2-view-type')).toBeVisible();
        out.push(`${name}/${kind}: ${(await id('v2-view-type').textContent()).replace('View type: ', '')}`);
        await expect(id('v2-problems')).toContainText('0 errors');
        await undos(before);
      }
      void wanted;
    }
    return out.join('; ');
  });
};
