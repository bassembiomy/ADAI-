// Planner-owned acceptance: the user's request. An embedded engineer writes the code; the value it holds is reviewed against
// the model like the mass of a CAD part, and again whenever the engineer saves.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 } });
test.setTimeout(180_000);

const MODEL = `package M {
	private import ISQ::*;
	private import SI::*;
	part def Heater { attribute power : PowerValue; }
	part heater : Heater;
	requirement <'R-1'> powerReq { doc /* The heater power shall be 1800 W. */ subject h : Heater; require constraint { h.power == 1800 [W] } }
	satisfy powerReq by heater;
}
`;

test('a constant in the code of the engineer decides the requirement, and follows what is saved', async ({ page }, info) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'adia-code-'));
  const source = path.join(dir, 'heater.c');
  const save = (power: string) => writeFileSync(path.join(dir, 'config.h'), `#ifndef CONFIG_H\n#define CONFIG_H\n${power}\n#define PERIOD_MS 10\n#endif\n`);
  writeFileSync(source, '#include <stdint.h>\n#include "config.h"\nstatic const uint16_t kPower = HEATER_POWER_W;\nvoid heater_step(void) { int duty = kPower; (void)duty; }\n');
  save('#define HEATER_POWER_W (1800U)');
  try {
    await page.goto('/');
    await closeWelcome(page);
    await page.getByTestId('choose-sysml-v2').click();
    await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
    await page.getByTestId('v2-tab-text').click();
    await page.getByTestId('v2-text-editor').fill(MODEL);
    await page.getByTestId('v2-text-apply').click();
    await expect(page.getByTestId('v2-text-apply')).toBeDisabled();

    await page.getByTestId('v2-tab-parameters').click();
    await page.getByTestId('v2-param-link-design').click();
    await page.getByTestId('v2-design-element').selectOption({ label: 'heater' });
    await page.getByTestId('v2-design-tool').selectOption('C source code');
    await page.getByTestId('v2-design-uri').fill(source);
    await page.getByTestId('v2-design-confirm').click();
    await expect(page.getByTestId('v2-design-confirm')).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByTestId('v2-param-offered-HEATER_POWER_W')).toContainText('1800', { timeout: 20_000 });
    await expect(page.getByTestId('v2-param-offered-PERIOD_MS')).toBeVisible();
    await expect(page.getByTestId('v2-param-offered-duty')).toHaveCount(0);

    // A number in C has no unit: it is asked for.
    await page.getByTestId('v2-param-mine').selectOption('power');
    await page.getByTestId('v2-param-theirs').selectOption('kPower');
    await page.getByTestId('v2-param-unit').fill('W');
    await page.getByTestId('v2-param-add').click();
    await expect(page.getByTestId('v2-param-link-power')).toContainText('1800', { timeout: 20_000 });
    await info.attach('parameters', { body: await page.screenshot(), contentType: 'image/png' });

    await page.getByTestId('v2-tab-matrix').click();
    const verdict = page.getByTestId('v2-verdict-R-1');
    await expect(verdict).toHaveText('TRUE', { timeout: 20_000 });
    save('#define HEATER_POWER_W (1700U)');
    await expect(verdict).toHaveText('FALSE', { timeout: 20_000 });
    await info.attach('matrix', { body: await page.screenshot(), contentType: 'image/png' });
    // The build decides which value it is: ADIA does not.
    save('#ifdef EU_BUILD\n#define HEATER_POWER_W 1800\n#else\n#define HEATER_POWER_W 1500\n#endif');
    await expect(verdict).toHaveText('UNDETERMINED', { timeout: 20_000 });
    save('#define HEATER_POWER_W (9 * 200)');
    await expect(verdict).toHaveText('TRUE', { timeout: 20_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
