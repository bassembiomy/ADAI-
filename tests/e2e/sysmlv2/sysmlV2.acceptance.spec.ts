// Planner-owned acceptance: a customer's path through SysML v2 with the real Java kernel behind the GUI.
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] } }); // no remembered language: the question must appear

async function chooseV2(page: Page) {
  await page.goto('/');
  await closeWelcome(page);
  await expect(page.getByTestId('modeling-language-dialog')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-explorer')).toBeVisible();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
}
async function setText(page: Page, text: string) {
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(text);
  await page.getByTestId('v2-text-apply').click();
}

test('the question appears, and v1 keeps the existing application', async ({ page }) => {
  await page.goto('/');
  await closeWelcome(page);
  await expect(page.getByTestId('modeling-language-dialog')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('choose-sysml-v1').click();
  await expect(page.getByTestId('modeling-language-dialog')).toHaveCount(0);
  await expect(page.getByTestId('v2-explorer')).toHaveCount(0);
});

test('the v2 tree has the OMG areas and a create action writes real SysML v2 text', async ({ page }) => {
  await chooseV2(page);
  const tree = page.getByTestId('v2-explorer');
  for (const area of ['Structure', 'Behavior', 'Requirements', 'Analysis', 'Verification', 'Views & Viewpoints', 'Digital Thread']) {
    await expect(tree.getByText(area, { exact: true })).toBeVisible();
  }
  await page.getByTestId('v2-create-partDef').click();
  await page.getByTestId('v2-create-name').fill('Pump');
  await page.getByTestId('v2-create-confirm').click();
  await expect(tree.getByText('Pump', { exact: true })).toBeVisible();
  await page.getByTestId('v2-tab-text').click();
  await expect(page.getByTestId('v2-text-editor')).toHaveValue(/part def Pump/);
  await page.getByTestId('v2-tab-diagram').click();
  await expect(page.getByTestId('v2-diagram').getByText('«part def»').first()).toBeVisible();
});

test('verdicts change when the model changes', async ({ page }) => {
  await chooseV2(page);
  const model = (mass: string) => `package P {
	private import ScalarValues::*;
	part def V { attribute mass : Real; }
	part car : V { :>> mass = ${mass}; }
	requirement <'R-1'> r1 { doc /* The car shall weigh at most 2000 kg. */ subject s : V = car; require constraint { s.mass <= 2000.0 } }
	satisfy r1 by car;
	verification def T { subject s : V; objective { verify r1; } }
}
`;
  await setText(page, model('1500.0'));
  await page.getByTestId('v2-tab-matrix').click();
  await page.getByTestId('v2-matrix-run').click();
  await expect(page.getByTestId('v2-verdict-R-1')).toHaveText(/true/i);
  await setText(page, model('2500.0'));
  await page.getByTestId('v2-tab-matrix').click();
  await page.getByTestId('v2-matrix-run').click();
  await expect(page.getByTestId('v2-verdict-R-1')).toHaveText(/false/i);
});

test('a state def opens the native ADIA state machine', async ({ page }) => {
  await chooseV2(page);
  await page.getByTestId('v2-create-stateDef').click();
  await page.getByTestId('v2-create-name').fill('Controller');
  await page.getByTestId('v2-create-confirm').click();
  await page.getByTestId('v2-explorer').getByText('Controller', { exact: true }).dblclick();
  // Which state machine is the user's choice (BEHAVIOR-DIAGRAMS.md); this one is the module's.
  await page.getByTestId('v2-choose-diagram').getByRole('menuitem', { name: /simulation and code/i }).click();
  await expect(page.getByTestId('statemachine-canvas')).toBeVisible();
  await expect(page.getByRole('button', { name: /generate c/i }).first()).toBeVisible();
});
