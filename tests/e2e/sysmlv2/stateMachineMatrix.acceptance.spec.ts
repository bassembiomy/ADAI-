// Acceptance for a user request: variables of a state machine decide requirements in the verification matrix, for the
// chart of a part and for one drawn in the state machine module itself. Planner-owned.
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 }, actionTimeout: 10_000 });
test.setTimeout(90_000);

const TEXT = `package M {
	private import ScalarValues::*;
	part def Heater;
	requirement <'R-1'> readyReq { doc /* The heater shall report that it is ready. */ attribute ready : Boolean; require constraint { ready } }
	requirement <'R-2'> levelReq { doc /* The level shall not exceed 8. */ attribute level : Real; require constraint { level <= 8.0 } }
}
`;
async function draw(page: Page, name: string, type: string, initial: string) {
  const canvas = page.getByTestId('statemachine-canvas');
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width * 0.4, box.y + box.height * 0.45);
  const panel = page.locator('[data-help-feature="app-variable-name"]');
  await panel.fill(name);
  await page.locator('[data-help-feature="app-variable-new-type"]').selectOption(type);
  await page.locator('[data-help-feature="app-variable-new-initial"]').fill(initial);
  await page.locator('[data-help-feature="app-variable-add"]').click();
  await expect(page.getByTitle(name, { exact: true })).toBeVisible();
}
async function attach(page: Page, requirement: RegExp, model: RegExp, signal: RegExp, name: string) {
  await page.getByTestId('v2-model-tab').click();
  await page.getByTestId('v2-tab-matrix').click();
  await page.getByTestId('v2-matrix-attach').click();
  const choose = async (id: string, text: RegExp) => {
    const box = page.getByTestId(`v2-wizard-${id}`);
    await box.selectOption(await box.locator('option').filter({ hasText: text }).first().getAttribute('value') as string);
  };
  await choose('requirement', requirement);
  await choose('tool', /^ADIA State Machine$/);
  await choose('model', model);
  await choose('signal', signal);
  await page.getByTestId('v2-wizard-measure').selectOption('final');
  await page.getByTestId('v2-wizard-stop').fill('1');
  await page.getByTestId('v2-wizard-name').fill(name);
  await page.getByTestId('v2-wizard-confirm').click();
  await expect(page.getByRole('dialog', { name: 'Attach to simulation' })).toHaveCount(0);
}
const verdict = (page: Page, id: string) => page.getByTestId(`v2-verdict-${id}`);

test('variables of state machines decide requirements in the matrix', async ({ page }, info) => {
  await page.goto('/');
  await closeWelcome(page);
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(TEXT);
  await page.getByTestId('v2-text-apply').click();
  // The chart of a part.
  await page.getByTestId('v2-explorer').getByText('Heater', { exact: true }).first().click({ button: 'right' });
  await page.getByTestId('v2-menu-diagram-chart').click();
  await draw(page, 'ready', 'bool', 'true');
  await attach(page, /R-1/, /M::Heater::HeaterControl/, /^variable ready/, 'ReadyTest');
  // A chart of the module itself.
  await page.getByRole('tab', { name: /Main State Machine/ }).click();
  await draw(page, 'level', 'float', '7.5');
  await attach(page, /R-2/, /Main State Machine/, /^variable level/, 'LevelTest');

  await page.getByTestId('v2-matrix-run').click();
  await expect(verdict(page, 'R-1')).toHaveText(/true/i, { timeout: 30_000 });
  await expect(verdict(page, 'R-2')).toHaveText(/true/i);
  await page.screenshot({ path: info.outputPath('matrix.png') });

  // The designer changes both: the old verdicts no longer count, the new run finds both broken.
  await page.getByRole('tab', { name: /Main State Machine/ }).click();
  await page.locator('[data-help-feature="app-variable-initial"]').first().fill('9.5');
  await page.getByRole('tab', { name: /HeaterControl/ }).click();
  await page.locator('[data-help-feature="app-variable-initial"]').first().fill('false');
  await page.getByTestId('v2-model-tab').click();
  await expect(page.getByTestId('v2-matrix-stale')).toBeVisible();
  await page.getByTestId('v2-matrix-run').click();
  await expect(verdict(page, 'R-1')).toHaveText(/false/i, { timeout: 30_000 });
  await expect(verdict(page, 'R-2')).toHaveText(/false/i);
});
