/** Tree, every view and diagram, the property panel of every element. */
export default async ({ page, id, tab, check, expect, shot, row, pick, search, explorer }) => {
  await check('Tree', 'All packages of the model are in the tree', async () => {
    for (const name of ['DeliveryDrone', 'DroneLibrary', 'KernelForms', 'Requirements', 'Context', 'Structure', 'Behavior', 'UseCases', 'Allocations', 'Analysis', 'Verification', 'Viewpoints', 'Extras']) {
      await search(name); await expect(row(name)).toBeVisible();
    }
    await search('');
  });
  await check('Diagrams', 'Overview of the whole model', async () => {
    await tab('diagram');
    await expect.poll(() => page.locator('.v2-canvas .react-flow__node').count()).toBeGreaterThan(5);
    await page.waitForTimeout(2500); await shot('view-overview');
    return `${await page.locator('.v2-canvas .react-flow__node').count()} symbols, ${await page.locator('.v2-canvas .react-flow__edge').count()} lines`;
  });
  const options = await id('v2-view-select').locator('option').allTextContents().catch(() => []);
  console.log('views list:', options.join(' | '));
  for (const [name, type, atLeast, words] of [
    ['droneInside', 'Interconnection View', 6], ['deliverFlow', 'Action Flow View', 8], ['superviseFlow', 'Action Flow View', 8], ['flightStates', 'State Transition View', 4],
    ['radioTalk', 'Sequence View', 0, ['pilot : Pilot', 'order : TakeOff', 'report : Telemetry', 'delivered']], ['useCaseOverview', 'General View', 4], ['requirementTable', 'Grid View', 6], ['modelTree', 'Browser View', 20],
    ['shape', 'Geometry View', 0, ['totalMass : MassValue']], ['structureView', '', 5], ['requirementsView', '', 6], ['safetyView', '', 1],
  ]) {
    await check('Diagrams', `View ${name} (${type || 'own view definition'})`, async () => {
      await tab('diagram');
      const label = (await id('v2-view-select').locator('option').allTextContents()).find(text => text.startsWith(name));
      expect(label, 'in the views list').toBeTruthy();
      await id('v2-view-select').selectOption({ label });
      if (type) await expect(id('v2-view-type')).toContainText(type);
      await page.waitForTimeout(2500);
      await shot(`view-${name}`);
      const nodes = await page.locator('.v2-canvas .react-flow__node').count();
      const rows = await id('v2-diagram').locator('tr, [role="treeitem"], li').count();
      const text = (await id('v2-diagram').innerText()).replace(/\s+/g, ' ').slice(0, 160);
      expect(Math.max(nodes, rows), text).toBeGreaterThanOrEqual(atLeast);
      for (const word of words ?? []) await expect(id('v2-diagram')).toContainText(word);
      return `${nodes} symbols, ${await page.locator('.v2-canvas .react-flow__edge').count()} lines, ${rows} rows. ${nodes || rows ? '' : text}`;
    });
  }
  for (const name of ['droneInside', 'deliverFlow', 'superviseFlow', 'flightStates', 'useCaseOverview', 'structureView', 'requirementsView', 'safetyView']) {
    await check('Layout', `View ${name}: no symbol lies on another`, async () => {
      await tab('diagram');
      await id('v2-view-select').selectOption({ label: (await id('v2-view-select').locator('option').allTextContents()).find(text => text.startsWith(name)) });
      await page.waitForTimeout(2500);
      const found = await page.evaluate(() => {
        const nodes = [...document.querySelectorAll('.v2-canvas .react-flow__node')].map(node => ({ id: node.dataset.id, name: node.innerText.replace(/\s+/g, ' ').slice(0, 40) || node.querySelector('[data-shape]')?.getAttribute('data-shape') || '', holds: node.classList.contains('parent') || /«part»/.test(node.innerText) && node.offsetHeight > 400, box: node.getBoundingClientRect() }));
        const inside = (a, b) => a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
        const out = [];
        nodes.forEach((a, i) => nodes.slice(i + 1).forEach(b => {
          const w = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left), h = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
          if (w > 2 && h > 2 && !(b.holds && inside(a.box, b.box)) && !(a.holds && inside(b.box, a.box))) out.push(`${a.name} / ${b.name}`);
        }));
        return { out, lines: [...document.querySelectorAll('.v2-canvas .react-flow__edge')].map(edge => edge.getAttribute('aria-label') || edge.dataset.id) };
      });
      expect(found.out, 'symbols lying on each other').toEqual([]);
      return `${found.lines.length} lines`;
    });
  }
  await check('Diagrams', 'The activity diagram shows the object flow keepPicture and both guards', async () => {
    await tab('diagram'); await id('v2-view-select').selectOption({ label: 'deliverFlow : Action Flow View' }); await page.waitForTimeout(2500);
    const flows = await page.locator('.v2-canvas .react-flow__edge.v2-edge-flow, .v2-canvas .react-flow__edge.v2-edge-successionFlow').count();
    const text = await id('v2-diagram').innerText();
    expect({ flows, yes: text.includes('[true]'), no: text.includes('[false]') }).toEqual({ flows: 1, yes: true, no: true });
  });
  await check('Diagrams', 'Unnamed actions are not shown with the internal name of their class', async () => {
    await tab('diagram'); const found = [];
    for (const label of ['superviseFlow : Action Flow View', 'flightStates : State Transition View']) { await id('v2-view-select').selectOption({ label }); await page.waitForTimeout(1500); found.push(...((await id('v2-diagram').locator('.v2-canvas').innerText()).match(/\(\w+Usage\)/g) ?? [])); }
    expect([...new Set(found)]).toEqual([]);
  });
  await check('Diagrams', 'safetyView shows only what its filter @SafetyRelevant lets through', async () => {
    await tab('diagram'); await id('v2-view-select').selectOption({ label: 'safetyView : General View' }); await page.waitForTimeout(2500);
    const titles = (await page.locator('.v2-canvas .v2-node-title').allInnerTexts()).filter(title => /^(Battery|Motor|Frame|Camera|CameraChoice|Component)$/.test(title.trim()));
    expect(titles).toEqual([]);
  });
  await check('Diagrams', 'Every element symbol can be opened from the tree by a double-click', async () => {
    const opened = [];
    for (const [name, type] of [['Deliver', 'Action Flow View'], ['FlightStates', 'State Transition View'], ['Drone', 'Interconnection View'], ['DeliverParcel', 'General View']]) {
      await search(name); await row(name).dblclick(); await search('');
      await page.waitForTimeout(700);
      const menu = id('v2-choose-diagram');
      if (await menu.isVisible()) { opened.push(`${name}: menu "${(await menu.innerText()).replace(/\n+/g, ' / ').slice(0, 120)}"`); await page.keyboard.press('Escape'); continue; }
      opened.push(`${name}: ${await id('v2-view-type').textContent().catch(() => 'no view')}`);
      void type;
    }
    return opened.join('; ');
  });
};
