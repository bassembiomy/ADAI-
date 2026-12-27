import { expect, type Page } from '@playwright/test';

export type WorkspaceType = 'statemachine' | 'bdd' | 'requirements' | 'ibd' | 'xbridges' | 'vlab' | 'hil' | 'entropy';

const FILE_NAMES: Record<WorkspaceType, string> = {
  statemachine: 'Main State Machine',
  bdd: 'Main SysML BDD',
  requirements: 'Main Requirements',
  ibd: 'Main SysML IBD',
  xbridges: 'Main X-Bridges',
  vlab: 'Main V-Lab',
  hil: 'Main HIL',
  entropy: 'Main ENTROPY',
};

/**
 * Shows a workspace the way a user does since the header lost its workspace buttons (2026-12-14): its tab when it is
 * open, otherwise "+" (Workspace Asset Manager) -> Manage Files -> Open Tab.
 */
export async function openWorkspace(page: Page, type: WorkspaceType): Promise<void> {
  const name = FILE_NAMES[type];
  const tab = page.getByTestId('diagram-workspace-tabs').getByRole('tab', { name: new RegExp(`^\\W*${name}`) });
  if (await tab.count()) {
    await tab.click();
  } else {
    await page.getByRole('button', { name: 'Create/Open Workspace Asset File' }).click();
    const dialog = page.locator('.fixed.inset-0', { hasText: 'Workspace Asset Manager' });
    await dialog.getByRole('button', { name: /Manage Files/ }).click();
    await dialog.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: 'Open Tab' }).click();
    if (await dialog.count()) await dialog.getByRole('button', { name: '✕' }).click();
    await expect(dialog).toHaveCount(0);
  }
  // Requirements and IBD open without a tab of their own, so the shown canvas decides
  await expect.poll(() => page.evaluate(() => (window as any).__adiaTestHooks.getDiagramMode()))
    .toBe(type === 'statemachine' ? 'stateMachine' : type);
}
