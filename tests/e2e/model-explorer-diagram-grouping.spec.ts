import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * Browser-level coverage for Model Explorer diagram grouping:
 *  - the containment tree owns a real, scrollable vertical viewport;
 *  - an element created from a diagram row is owned by the diagram's semantic owner (a diagram owns nothing,
 *    SysML 1.6 / UML 2.5 Annex A; Cameo containment tree): its real row sits under that owner, beside the diagram
 *    row, and the expanded diagram row lists it as a reference row.
 */

const treeItem = (nodeId: string) => `[role="treeitem"][data-node-id="${nodeId}"]`;

async function openModelExplorer(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForLoadState('domcontentloaded');

  const intro = page.locator('[data-testid="welcome-overlay"], .fixed.inset-0.z-\\[9999\\]');
  if (await intro.count() > 0) {
    await page.keyboard.press('Escape');
    await intro.first().click({ position: { x: 10, y: 10 }, force: true, timeout: 2000 }).catch(() => {});
    await intro.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);
  }

  await expect(page.locator('.model-explorer-container')).toBeVisible();
  await expect(page.locator('.model-explorer-container [role="tree"]')).toBeVisible();
}

async function createChildElement(page: Page, ownerNodeId: string, label: RegExp): Promise<void> {
  const owner = page.locator(treeItem(ownerNodeId));
  await expect(owner).toBeVisible();
  await owner.click({ button: 'right' });

  const menu = page.locator('[role="menu"]');
  await expect(menu).toBeVisible();
  const item = menu.getByRole('menuitem', { name: label }).first();
  await expect(item).toBeEnabled();
  await item.click();
  await expect(menu).not.toBeVisible();
}

async function createAndFindChildElement(page: Page, ownerNodeId: string, label: RegExp): Promise<Locator> {
  const existingIds = new Set(await page.locator('.model-explorer-container [role="treeitem"][data-node-id]').evaluateAll(
    elements => elements.map(el => el.getAttribute('data-node-id')!).filter(Boolean),
  ));

  await createChildElement(page, ownerNodeId, label);

  let newId: string | null = null;
  await expect.poll(async () => {
    const currentIds = await page.locator('.model-explorer-container [role="treeitem"][data-node-id]').evaluateAll(
      elements => elements.map(el => el.getAttribute('data-node-id')!).filter(Boolean),
    );
    // The element's own row, not a diagram's reference row (sysml:ref:...) to it.
    const added = currentIds.find(id => !existingIds.has(id) && !id.startsWith('sysml:ref:'));
    if (added) {
      newId = added;
      return added;
    }
    return null;
  }).not.toBeNull();

  return page.locator(`.model-explorer-container [role="treeitem"][data-node-id="${newId}"]`);
}

async function ariaLevel(locator: Locator): Promise<number> {
  await expect(locator).toBeVisible();
  return Number(await locator.getAttribute('aria-level'));
}

test.describe('Model Explorer diagram grouping', () => {
  // The authoring flows here create real elements through the model gateway, and
  // the first spec run also pays Vite's cold-start cost.
  test.describe.configure({ timeout: 90_000 });

  test('the containment tree owns a real vertical scroll viewport', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 480 });
    await openModelExplorer(page);

    const tree = page.locator('.model-explorer-container [role="tree"]');
    await expect(tree).toHaveCSS('overflow-y', 'auto');

    // Grow the tree until its content is taller than the viewport it owns.
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const overflows = await tree.evaluate(element => element.scrollHeight > element.clientHeight);
      if (overflows) break;
      await createChildElement(page, 'project:model', /^Block$/);
    }
    expect(await tree.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);

    await tree.hover();
    await page.mouse.wheel(0, 900);
    await expect.poll(() => tree.evaluate(element => element.scrollTop)).toBeGreaterThan(0);

    // Virtualisation stays on after scrolling: the window still renders rows.
    await expect(page.locator('.model-explorer-container [role="treeitem"]').first()).toBeVisible();
  });

  test('elements created from BDD, requirements, parametric and state-machine diagram rows go to the diagram owner', async ({ page }) => {
    await openModelExplorer(page);

    const expandAndFindReference = async (diagramNodeId: string, semanticNodeId: string) => {
      const diagramId = diagramNodeId.replace(/^sysml:element:/, '');
      const semanticId = semanticNodeId.replace(/^sysml:element:/, '');
      const diagramRow = page.locator(treeItem(diagramNodeId));
      if (await diagramRow.getAttribute('aria-expanded') !== 'true') {
        await diagramRow.focus();
        await page.keyboard.press('ArrowRight');
      }
      const reference = page.locator(treeItem(`sysml:ref:${diagramId}:${semanticId}`));
      expect(await ariaLevel(reference)).toBe(await ariaLevel(diagramRow) + 1);
    };

    // 1. Block Definition Diagram: the Block belongs to the diagram's owner, listed beside the diagram row.
    const bdd = page.locator(treeItem('sysml:element:adia-default-bdd'));
    const createdBlock = await createAndFindChildElement(page, 'sysml:element:adia-default-bdd', /^Block$/);
    const blockNodeId = (await createdBlock.getAttribute('data-node-id'))!;
    expect(blockNodeId).toMatch(/^sysml:element:/);
    expect(await ariaLevel(createdBlock)).toBe(await ariaLevel(bdd));
    await expandAndFindReference('sysml:element:adia-default-bdd', blockNodeId);

    // 2. Requirements Diagram: same rule.
    const requirementsDiagram = page.locator(treeItem('sysml:element:adia-default-requirements'));
    const createdRequirement = await createAndFindChildElement(page, 'sysml:element:adia-default-requirements', /^Requirement$/);
    const requirementNodeId = (await createdRequirement.getAttribute('data-node-id'))!;
    expect(await ariaLevel(createdRequirement)).toBe(await ariaLevel(requirementsDiagram));
    await expandAndFindReference('sysml:element:adia-default-requirements', requirementNodeId);

    // 3. Parametric Diagram (SysML 1.6 §10.2: its frame is a Block): created on the Block, and a Value Property
    // created from its row is owned by that Block, beside the diagram row.
    const createdParametricDiagram = await createAndFindChildElement(page, blockNodeId, /^Parametric Diagram$/);
    expect(await ariaLevel(createdParametricDiagram)).toBe(await ariaLevel(createdBlock) + 1);
    const parametricDiagramNodeId = (await createdParametricDiagram.getAttribute('data-node-id'))!;
    const createdValueProperty = await createAndFindChildElement(page, parametricDiagramNodeId, /^Value Property$/);
    expect(await ariaLevel(createdValueProperty)).toBe(await ariaLevel(createdParametricDiagram));

    // 4. State machine: the tree lists the machine's region (Root), which renders its diagram; a State created there
    // is owned by the region (UML 2.5.1 §14.2.3.2) and listed under it.
    const region = page.locator(treeItem('sm:region:root'));
    const createdState = await createAndFindChildElement(page, 'sm:region:root', /^State$/);
    expect(await ariaLevel(createdState)).toBe(await ariaLevel(region) + 1);
  });
});
