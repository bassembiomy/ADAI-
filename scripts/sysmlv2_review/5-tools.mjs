/** A chart, an X-Bridges model and a V-Lab model are drawn by hand, attached to requirements, and the matrix is run. */
export default async ({ page, id, tab, check, expect, shot, row, search, textOf, OUT, join }) => {
  const verdict = name => id(`v2-verdict-${name}`);
  const node = name => page.locator(`.react-flow__node[data-id="${name}"]:visible`);
  const handle = (name, port) => page.locator(`.react-flow__node[data-id="${name}"] .react-flow__handle[data-handleid="${port}"]:visible`);
  const wire = async (a, ap, b, bp) => {
    const s = await handle(a, ap).boundingBox(); const t = await handle(b, bp).boundingBox();
    await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2); await page.mouse.down();
    await page.mouse.move((s.x + t.x) / 2, (s.y + t.y) / 2, { steps: 6 }); await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 6 }); await page.mouse.up();
    await page.waitForTimeout(400);
  };
  const variable = async (name, type, initial) => {
    await page.locator('[data-help-feature="app-variable-name"]').fill(name);
    await page.locator('[data-help-feature="app-variable-new-type"]').selectOption(type);
    await page.locator('[data-help-feature="app-variable-new-initial"]').fill(initial);
    await page.locator('[data-help-feature="app-variable-add"]').click();
    await expect(page.getByTitle(name, { exact: true })).toBeVisible();
  };
  const attach = async (...args) => { try { await attachNow(...args); } catch (error) { await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click({ timeout: 2000 }).catch(() => {}); throw error; } };
  const attachNow = async (requirement, tool, model, signal, name, measure = 'final') => {
    await tab('matrix'); await id('v2-matrix-attach').click();
    const choose = async (field, text) => {
      const box = id(`v2-wizard-${field}`); const option = box.locator('option').filter({ hasText: text }).first();
      await expect(option, `${field}: ${await box.innerText()}`).toBeAttached();
      await box.selectOption(await option.getAttribute('value'));
    };
    await choose('requirement', requirement); await choose('tool', tool); if (model) await choose('model', model); await choose('signal', signal);
    await id('v2-wizard-measure').selectOption(measure); await id('v2-wizard-stop').fill('1'); await id('v2-wizard-name').fill(name);
    await shot(`attach-${name}`);
    await id('v2-wizard-confirm').click();
    await expect(page.getByRole('dialog', { name: 'Attach to simulation' })).toHaveCount(0);
    await expect(id('v2-problems')).toContainText('0 errors');
  };

  await check('Tools', 'Chart of the flight controller, drawn in the state machine module', async () => {
    await tab('diagram'); await search('FlightController'); await row('FlightController').click({ button: 'right' }); await id('v2-menu-diagram-chart').click(); 
    const canvas = id('statemachine-canvas'); await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    await page.mouse.dblclick(box.x + box.width * 0.3, box.y + box.height * 0.45);
    await page.mouse.dblclick(box.x + box.width * 0.62, box.y + box.height * 0.45);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.mouse.click(box.x + box.width * 0.3 + 30, box.y + box.height * 0.45 + 20);
    await page.mouse.click(box.x + box.width * 0.62 + 30, box.y + box.height * 0.45 + 20);
    await variable('ready', 'bool', 'true');
    await page.waitForTimeout(1500); await shot('chart');
    await id('v2-model-tab').click(); await search('');
    const text = await textOf('DeliveryDrone.sysml');
    expect(text).toContain('// ADIA native chart: begin');
    await expect(id('v2-problems')).toContainText('0 errors');
    return /state def [^\n{]*Control[^\n{]*/.exec(text)?.[0];
  });
  await check('Tools', 'X-Bridges model: Constant 1 through GAIN 1.75, drawn by hand', async () => {
    await page.getByRole('tab', { name: /Main X-Bridges/ }).click();
    await page.waitForTimeout(2000); // the library opens its first category itself
    const pane = page.locator('.react-flow:visible').first();
    const drop = async (label, category, x, y = 160) => {
      const before = await page.locator('.react-flow__node:visible').count();
      const entry = page.getByText(label, { exact: true }).locator('visible=true').first();
      if (!await entry.isVisible().catch(() => false)) { await page.getByRole('button', { name: category }).first().click(); await page.waitForTimeout(500); }
      await page.getByText(label, { exact: true }).locator('visible=true').first().dragTo(pane, { targetPosition: { x, y } });
      await expect(page.locator('.react-flow__node:visible')).toHaveCount(before + 1); await page.waitForTimeout(900);
      return page.locator('.react-flow__node:visible').last().getAttribute('data-id');
    };
    const a = await drop('Constant', 'SOURCES', 160); const b = await drop('Gain', /ELEMENT-WISE MATH/i, 640);
    const outs = await page.locator(`.react-flow__node[data-id="${a}"] .react-flow__handle`).evaluateAll(list => list.map(item => item.getAttribute('data-handleid')));
    const ins = await page.locator(`.react-flow__node[data-id="${b}"] .react-flow__handle`).evaluateAll(list => list.map(item => item.getAttribute('data-handleid')));
    await wire(a, outs[0], b, ins[0]);
    await expect(page.locator('.react-flow__edge:visible')).toHaveCount(1);
    const c = await drop('Scope', 'SINKS', 640, 560); const tins = await page.locator(`.react-flow__node[data-id="${c}"] .react-flow__handle`).evaluateAll(list => list.map(item => item.getAttribute('data-handleid')));
    await wire(b, ins[1], c, tins[0]); await expect(page.locator('.react-flow__edge:visible')).toHaveCount(2);
    await node(b).dblclick();
    const gain = page.getByRole('textbox', { name: 'gain', exact: true }); await gain.fill('1.75'); await gain.press('Enter');
    await page.waitForTimeout(800); await shot('xbridges');
    return `${a}(${outs}) -> ${b}(${ins})`;
  });
  await check('Tools', 'X-Bridges library: the search box above it finds a block', async () => {
    await page.getByRole('tab', { name: /Main X-Bridges/ }).click();
    const box = page.getByPlaceholder('Search Logic...'); await box.fill('Integrator'); await page.waitForTimeout(700);
    const found = await page.getByText('Integrator', { exact: true }).locator('visible=true').count(); const others = await page.locator('[draggable="true"]').getByText('Constant', { exact: true }).locator('visible=true').count();
    await shot('xb-search'); await box.fill('');
    expect({ found: found > 0, othersHidden: others === 0 }).toEqual({ found: true, othersHidden: true });
  });
  await check('Tools', 'V-Lab model: PS Constant 24, drawn by hand', async () => {
    await page.getByRole('tab', { name: /Main V-Lab/ }).click();
    const lab = page.locator('#vlab-workspace-container'); await expect(lab).toBeVisible();
    const start = await lab.locator('.react-flow__node').count();
    await lab.getByPlaceholder('Search blocks...').fill('PS Constant');
    await lab.getByText('PS Constant', { exact: true }).first().dragTo(lab.locator('.react-flow').first(), { targetPosition: { x: 320, y: 260 } });
    await expect(lab.locator('.react-flow__node')).toHaveCount(start + 1); await page.waitForTimeout(800);
    await lab.locator('.react-flow__node').last().click(); await page.waitForTimeout(600); await shot('vlab');
    const value = lab.locator('[data-testid^="vlab-param-"] input').first();
    await value.fill('24'); await value.press('Tab'); await page.waitForTimeout(500); await shot('vlab');
    return `${start} blocks before`;
  });
  await check('Matrix', 'Requirement R-4 attached to the variable of the chart', () => attach(/R-4/, /^ADIA State Machine$/, /FlightController/, /^variable ready/, 'ReadyTest'));
  await check('Matrix', 'Requirement R-5 attached to the X-Bridges signal', () => attach(/R-5/, /^X-Bridges$/, null, /gain.*y|gain.*out/i, 'ThrustTest'));
  await check('Matrix', 'Requirement R-7 attached to the V-Lab signal', () => attach(/R-7/, /^V-Lab$/, null, /constant.*y/i, 'SupplyTest'));
  await check('Matrix', 'Run verification: every verdict is as calculated by hand', async () => {
    await tab('matrix'); await id('v2-matrix-run').click();
    const wanted = { 'R-1': 'TRUE', 'R-2': 'TRUE', 'R-3': 'FALSE', 'R-4': 'TRUE', 'R-5': 'TRUE', 'R-6': 'TRUE', 'R-7': 'TRUE' };
    const got = {};
    await expect.poll(async () => { for (const name of Object.keys(wanted)) got[name] = await verdict(name).textContent(); return got; }, { timeout: 40_000 }).toEqual(wanted).finally(() => shot('matrix'));
    return Object.entries(got).map(item => item.join(' ')).join(', ');
  });
  await check('Matrix', 'Only requirements are rows, not concerns and viewpoints', async () => {
    await tab('matrix'); const names = await page.locator('.v2-matrix tbody tr td:nth-child(2)').allInnerTexts();
    expect(names.map(name => name.trim()).filter(name => ['lowCost', 'safe', 'costViewpoint', 'authorityView'].includes(name))).toEqual([]);
  });
  await check('Tools', 'The Requirements card of an X-Bridges block knows the requirements of the model', async () => {
    await page.getByRole('tab', { name: /Main X-Bridges/ }).click(); await page.locator('.react-flow__node:visible').first().click(); await page.waitForTimeout(800);
    const empty = await page.getByText('No requirements exist in the repository yet').locator('visible=true').count(); await shot('xb-requirements');
    expect(empty, '"No requirements exist in the repository yet" is shown, though the model has eight').toBe(0);
    await page.locator('.react-flow__node:visible').filter({ hasText: 'GAIN' }).first().click();
    const card = page.getByRole('region', { name: /^Requirements of/ }).locator('visible=true'); await expect(card).toContainText('R-5');
    await card.scrollIntoViewIfNeeded(); await shot('xb-requirement-r5'); return (await card.innerText()).replace(/\s+/g, ' ');
  });
  const staleNow = async () => { await id('v2-model-tab').click(); await tab('matrix'); await page.waitForTimeout(1200); return await id('v2-matrix-stale').isVisible(); };
  const keep = async name => { const download = page.waitForEvent('download'); await page.getByTitle(/^Save/).first().click(); await (await download).saveAs(join(OUT, name)); };
  const rerun = async () => { await tab('matrix'); await id('v2-matrix-run').click(); await expect(verdict('R-7')).toHaveText('TRUE', { timeout: 30_000 }); expect(await staleNow()).toBe(false); };
  await check('Tools', 'X-Bridges runs to its stop time without a problem', async () => {
    await page.getByRole('tab', { name: /Main X-Bridges/ }).click();
    await keep('before-xb-run.adia'); await page.getByRole('button', { name: 'Run Engine', exact: true }).click(); await expect(page.getByRole('button', { name: 'Run Engine', exact: true })).toBeVisible({ timeout: 40_000 });
    await shot('xbridges-running'); await expect(page.getByText(/Problems: No problems/)).toBeVisible();
  });
  await check('Matrix', 'Only running X-Bridges keeps the verdicts valid', async () => { const stale = await staleNow(); await keep('after-xb-run.adia'); expect(stale, 'marked as stale').toBe(false); });
  await check('Tools', 'The chart runs: Start leads from State_1 to State_2, Reset leads back', async () => {
    await rerun(); await keep('before-chart-run.adia'); await page.getByRole('tab', { name: /FlightControllerControl/ }).click();
    await page.getByRole('button', { name: 'Start', exact: true }).first().click(); await page.waitForTimeout(2500); await shot('chart-running');
    await page.getByRole('button', { name: 'Reset', exact: true }).first().click(); await page.waitForTimeout(500); await shot('chart-reset');
    await expect(page.getByRole('button', { name: 'Start', exact: true }).first()).toBeVisible();
  });
  await check('Matrix', 'Only simulating the chart keeps the verdicts valid', async () => { const stale = await staleNow(); await keep('after-chart-run.adia'); if (stale) await rerun(); expect(stale, 'marked as stale').toBe(false); });
  await check('Matrix', 'Details, filter and CSV', async () => {
    await tab('matrix'); await page.getByRole('button', { name: 'R-3 by noiseTest' }).click();
    await expect(id('v2-matrix-detail')).toBeVisible(); const text = (await id('v2-matrix-detail').innerText()).replace(/\s+/g, ' ').slice(0, 260); await shot('matrix-detail');
    await page.getByLabel('Filter requirements').fill('noise'); await expect(verdict('R-1')).toHaveCount(0); await expect(verdict('R-3')).toHaveText('FALSE'); await page.getByLabel('Filter requirements').fill('');
    const download = page.waitForEvent('download'); await id('v2-matrix-csv').click(); const csv = await download;
    return `${text} | ${csv.suggestedFilename()}`;
  });
  await check('Thread', 'Digital thread and the impact of the battery', async () => {
    await tab('thread'); await expect(page.locator('.v2-thread .react-flow__node').first()).toBeVisible();
    const box = id('v2-impact-element'); const label = (await box.locator('option').allTextContents()).find(item => /droneNeeds::endurance$/.test(item));
    await box.selectOption({ label }); await page.getByLabel('Impact direction').selectOption('both');
    await expect(id('v2-impact-list')).toBeVisible(); await page.waitForTimeout(800); await shot('thread');
    return `${await page.locator('.v2-thread .v2-toolbar .v2-muted').first().textContent()}; ${(await id('v2-impact-list').innerText()).replace(/\s+/g, ' ').slice(0, 300)}`;
  });
};
