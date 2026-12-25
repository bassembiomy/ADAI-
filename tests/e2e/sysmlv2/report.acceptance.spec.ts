// Acceptance for a user request: the report of a SysML v2 project, made from the toolbar. Planner-owned.
import { expect, test } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 }, actionTimeout: 10_000 });
test.setTimeout(90_000);

const TEXT = `package M {
	private import ScalarValues::*;
	private import StandardViewDefinitions::*;
	part def Engineer;
	viewpoint def SafetyViewpoint { doc /* Shows that it is safe. */ stakeholder e : Engineer; }
	part def Heater { attribute power : Real = 3.0; }
	part heater : Heater;
	requirement <'R-1'> powerReq { doc /* The power shall not exceed 5. */ subject h : Heater; require constraint { h.power <= 5.0 } }
	satisfy powerReq by heater;
	verification def PowerTest { subject h : Heater; objective { verify powerReq; } }
	view heating : GeneralView { satisfy requirement s : SafetyViewpoint; expose Heater; expose powerReq; }
	view other : GeneralView { expose PowerTest; }
}
`;

test('the report of a v2 project follows its viewpoints and gives the verdicts of the matrix', async ({ page }, info) => {
	await page.goto('/');
	await closeWelcome(page);
	await page.getByTestId('choose-sysml-v2').click();
	await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
	await page.getByTestId('v2-tab-text').click();
	await page.getByTestId('v2-text-editor').fill(TEXT);
	await page.getByTestId('v2-text-apply').click();
	await expect(page.getByTestId('v2-explorer').getByText('Heater', { exact: true }).first()).toBeVisible();

	const make = async (scope: string) => {
		await page.getByRole('button', { name: 'File', exact: true }).click();
		await page.locator('[data-help-feature="app-report-generate"]').first().click();
		await expect(page.getByTestId('v2-report-dialog')).toBeVisible();
		await page.getByTestId(`v2-report-scope-${scope}`).check();
	};
	const report = page.frameLocator('iframe[title*="eport"]');
	const generate = async () => {
		await page.getByTestId('v2-report-generate').click();
		await expect(report.locator('[data-chapter="summary"]')).toBeVisible({ timeout: 30_000 });
	};

	await make('full');
	await generate();
	await expect(report.locator('[data-count="pass"]')).toHaveText('1');
	await expect(report.locator('[data-element="M::powerReq"] .verdict').first()).toHaveText('PASS');
	await expect(report.locator('[data-view="M::heating"] svg')).toBeVisible();
	await page.screenshot({ path: info.outputPath('full.png') });
	await page.locator('[data-testid="report-preview-close"]').click();

	// By viewpoint: the views are listed under their viewpoint, and only the chosen ones are reported.
	await make('views');
	const dialog = page.getByTestId('v2-report-dialog');
	await expect(dialog.getByRole('group', { name: /SafetyViewpoint/ })).toContainText('heating');
	await dialog.getByRole('checkbox', { name: 'other' }).uncheck();
	await generate();
	await expect(report.locator('[data-view]')).toHaveCount(1);
	await expect(report.locator('[data-element="M::PowerTest"]')).toHaveCount(0);
	await page.locator('[data-testid="report-preview-close"]').click();

	// Requirements only, through one view.
	await make('requirements');
	await expect(dialog.getByRole('radio', { name: 'All requirements' })).toBeChecked();
	await dialog.getByRole('radio', { name: 'Requirements of chosen views' }).check();
	await dialog.getByRole('checkbox', { name: 'other' }).uncheck();
	await generate();
	await expect(report.locator('[data-section="specifications"] [data-element="M::powerReq"]')).toHaveCount(1);
	await expect(report.locator('[data-chapter="structure"]')).toHaveCount(0);
	// The bar works inside the preview of the app.
	await report.locator('.toc a').last().click();
	await expect(report.locator('[data-nav="back"]')).toBeEnabled();
	await report.locator('[data-nav="back"]').click();
	await expect(report.locator('[data-nav="forward"]')).toBeEnabled();
	await page.screenshot({ path: info.outputPath('requirements.png') });
	await page.locator('[data-testid="report-preview-close"]').click();

	// From the properties of a viewpoint: the dialog opens with its views chosen.
	await page.getByTestId('v2-explorer').getByText('SafetyViewpoint', { exact: true }).first().click();
	await page.getByRole('button', { name: 'Generate viewpoint report' }).click();
	await expect(page.getByTestId('v2-report-scope-views')).toBeChecked();
	await expect(dialog.getByRole('checkbox', { name: 'heating' })).toBeChecked();
	await expect(dialog.getByRole('checkbox', { name: 'other' })).not.toBeChecked();
});
