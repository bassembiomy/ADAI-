// Canvas gestures need a real browser: React Flow measures handles that jsdom does not lay out.
import { expect, test } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] } });

const model = `package P {
	port def Power;
	part def Source { port o : Power; }
	part def Sink { port i : ~Power; }
	part def System { part source : Source; part sink : Sink; }
	view wiring : StandardViewDefinitions::InterconnectionView { expose System; }
}
`;

test('dragging from port to port creates a connection through the kernel', async ({ page }) => {
  await page.goto('/');
  await closeWelcome(page);
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(model);
  await page.getByTestId('v2-text-apply').click();
  await page.getByTestId('v2-tab-diagram').click();
  await page.getByTestId('v2-view-select').selectOption({ label: 'wiring : Interconnection View' });
  const handle = (port: string) => page.getByTestId('v2-diagram').locator(`.react-flow__handle[data-handleid="${port}"]`);
  await handle('o').hover({ force: true });
  await page.mouse.down();
  await handle('i').hover({ force: true });
  await page.mouse.up();
  await page.getByRole('dialog', { name: 'Choose relationship' }).getByRole('button', { name: 'Connection', exact: true }).click();
  await expect(page.getByTestId('v2-diagram').locator('.react-flow__edge.v2-edge-connection')).toHaveCount(1);
  await page.getByTestId('v2-tab-text').click();
  await expect(page.getByTestId('v2-text-editor')).toHaveValue(/connect source\.o to sink\.i/);
});
