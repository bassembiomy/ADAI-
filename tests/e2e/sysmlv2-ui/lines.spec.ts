// Forming the lines of a diagram by hand, as in Cameo.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] } });

const model = `package P {
	port def Power;
	part def Source { port o : Power; }
	part def Sink { port i : ~Power; }
	part def System { part source : Source; part sink : Sink; connection supply connect source.o to sink.i; }
	part def Special :> System;
	view wiring : StandardViewDefinitions::InterconnectionView { expose System; }
	view defs : StandardViewDefinitions::GeneralView { expose System; expose Special; }
}
`;

async function openView(page: Page, label: string) {
  await page.goto('/');
  await closeWelcome(page);
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await page.getByTestId('v2-tab-text').click();
  await page.getByTestId('v2-text-editor').fill(model);
  await page.getByTestId('v2-text-apply').click();
  await page.getByTestId('v2-tab-diagram').click();
  await page.getByTestId('v2-view-select').selectOption({ label });
}
const middle = (locator: Locator) => locator.evaluate(node => { const box = node.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; });
async function drag(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 4 });
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 4 });
  await page.mouse.up();
}
/** The middle of the longest segment: a short one may lie below a port. */
const longest = (edge: Locator) => edge.getByTestId('v2-line-segment').evaluateAll(lines => lines.map(line => line.getBoundingClientRect())
  .sort((a, b) => Math.max(b.width, b.height) - Math.max(a.width, a.height)).map(box => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 }))[0]);
const pathOf = (edge: Locator) => edge.locator('path.react-flow__edge-path').getAttribute('d');
/** The path once the layout has come to rest. */
async function restingPath(edge: Locator) {
  await expect(edge.getByTestId('v2-line-segment').first()).toBeAttached();
  let last = '';
  await expect.poll(async () => { const now = (await pathOf(edge))!; const same = now === last; last = now; return same; }, { intervals: [400] }).toBe(true);
  return last;
}

test('a connection is formed, follows its symbol, changes its style and goes back to automatic', async ({ page }) => {
  await openView(page, 'wiring : Interconnection View');
  const edge = page.locator('.react-flow__edge.v2-edge-connection');
  const automatic = await restingPath(edge);

  // A segment: the line gets bends, its ends stay at the ports.
  await drag(page, await middle(edge.getByTestId('v2-line-segment').first()), 0, 90);
  await expect.poll(() => pathOf(edge)).not.toBe(automatic);
  const formed = await restingPath(edge);
  expect(formed.split(' ').length).toBeGreaterThan(automatic.split(' ').length);
  // The automatic route may be half a pixel off the port.
  for (const end of [0, -1]) {
    const [x, y] = formed.split(' ').at(end)!.slice(1).split(',').map(Number);
    const [ax, ay] = automatic.split(' ').at(end)!.slice(1).split(',').map(Number);
    expect(Math.abs(x - ax) + Math.abs(y - ay)).toBeLessThan(2);
  }

  // It is kept when the view is left and opened again.
  await page.getByTestId('v2-view-select').selectOption({ label: 'defs : General View' });
  await page.getByTestId('v2-view-select').selectOption({ label: 'wiring : Interconnection View' });
  await expect.poll(() => pathOf(edge)).toBe(formed);

  // The label.
  const label = edge.getByTestId('v2-line-label');
  const was = await middle(label);
  await drag(page, was, 30, -40);
  await expect.poll(async () => Math.round((await middle(label)).y - was.y)).toBeLessThan(-30);
  expect(await pathOf(edge)).toBe(formed);

  // Escape gives a drag up.
  const grab = await middle(edge.getByTestId('v2-line-segment').nth(2));
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x, grab.y + 40, { steps: 4 });
  await expect.poll(() => pathOf(edge)).not.toBe(formed);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(() => pathOf(edge)).toBe(formed);

  // Its symbol is moved: the line follows, and keeps its bends.
  const symbol = page.locator('.react-flow__node', { hasText: 'sink' }).last();
  const box = (await symbol.boundingBox())!;
  await drag(page, { x: box.x + box.width / 2, y: box.y + 12 }, 0, 50);
  await expect.poll(() => pathOf(edge)).not.toBe(formed);
  const followed = await restingPath(edge);
  expect(followed.split(' ')[0]).toBe(formed.split(' ')[0]);
  expect(followed.split(' ').length).toBeGreaterThan(2);

  const menu = async (item: string) => {
    const at = await longest(edge);
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await page.getByTestId(item).click();
  };
  await menu('v2-line-curved');
  await expect.poll(() => pathOf(edge)).toContain('C');
  await menu('v2-line-oblique');
  await menu('v2-line-straighten');
  await expect.poll(async () => (await pathOf(edge))!.split(' ').length).toBe(2);
  await drag(page, await middle(edge.getByTestId('v2-line-segment').first()), 0, 60);
  await expect(edge.getByTestId('v2-line-bend')).toHaveCount(1);
  await edge.getByTestId('v2-line-bend').dblclick();
  await expect(edge.getByTestId('v2-line-bend')).toHaveCount(0);
  await menu('v2-line-reset');
  await expect.poll(async () => (await pathOf(edge))!.split(' ').length).toBeGreaterThan(2);

  // Presentation only.
  await page.getByTestId('v2-tab-text').click();
  await expect(page.getByTestId('v2-text-editor')).toHaveValue(model);
});

test('an end is led to another side of its symbol', async ({ page }) => {
  await openView(page, 'defs : General View');
  const edge = page.locator('.react-flow__edge.v2-edge-subclassification');
  await restingPath(edge);
  const at = await middle(edge.getByTestId('v2-line-segment').first());
  await page.mouse.click(at.x, at.y);
  // Drawn in the colour of a selected symbol, not in that of the canvas library.
  await expect.poll(() => edge.locator('path.react-flow__edge-path').evaluate(path => {
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.color = 'var(--diagram-node-selected)';
    const same = getComputedStyle(probe).color === getComputedStyle(path).stroke;
    probe.remove();
    return same;
  })).toBe(true);
  const symbol = (await page.locator('.react-flow__node', { hasText: 'Special' }).boundingBox())!;
  const handle = await middle(edge.getByTestId('v2-line-source'));
  await drag(page, handle, symbol.x + symbol.width + 5 - handle.x, symbol.y + symbol.height / 2 - handle.y);
  await expect.poll(async () => Math.abs((await middle(edge.getByTestId('v2-line-source'))).x - symbol.x - symbol.width)).toBeLessThan(3);
  const end = await middle(edge.getByTestId('v2-line-source'));
  expect(Math.abs(end.x - symbol.x - symbol.width)).toBeLessThan(3);
  expect(Math.abs(end.y - symbol.y - symbol.height / 2)).toBeLessThan(8);
});

test('undo and redo take a moved symbol and a formed line back, and show their diagram', async ({ page }) => {
  await openView(page, 'wiring : Interconnection View');
  const edge = page.locator('.react-flow__edge.v2-edge-connection');
  const automatic = await restingPath(edge);
  const symbol = page.locator('.react-flow__node', { hasText: 'sink' }).last();
  const place = () => symbol.evaluate(node => (node as HTMLElement).style.transform);
  const from = await place();
  const box = (await symbol.boundingBox())!;
  await drag(page, { x: box.x + box.width / 2, y: box.y + 12 }, 0, 60);
  await expect.poll(place).not.toBe(from);
  const to = await place();
  const followed = await restingPath(edge);
  // Beside the label, which stands in the middle.
  const line = await longest(edge);
  await drag(page, { x: line.x - 90, y: line.y }, 0, 70);
  await expect.poll(() => pathOf(edge)).not.toBe(followed);
  const formed = await restingPath(edge);

  await page.keyboard.press('Control+z');
  await expect.poll(() => pathOf(edge)).toBe(followed);
  expect(await place()).toBe(to);
  await page.getByTestId('v2-undo').click();
  await expect.poll(place).toBe(from);
  await expect.poll(() => pathOf(edge)).toBe(automatic);
  // From another view and another tab: the diagram that changes is opened.
  await page.getByTestId('v2-view-select').selectOption({ label: 'defs : General View' });
  await page.getByTestId('v2-tab-problems').click();
  await page.getByTestId('v2-redo').click();
  await expect.poll(place).toBe(to);
  await page.keyboard.press('Control+y');
  await expect.poll(() => pathOf(edge)).toBe(formed);
  await expect(page.getByTestId('v2-redo')).toBeDisabled();
  // The step before them is the text edit.
  for (let i = 0; i < 3; i++) await page.getByTestId('v2-undo').click();
  await page.getByTestId('v2-tab-text').click();
  await expect(page.getByTestId('v2-text-editor')).not.toHaveValue(model);
});
