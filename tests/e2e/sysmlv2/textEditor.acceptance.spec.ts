// Planner-owned acceptance: the SysML v2 text reacts while it is typed (docs/superpowers/plans/2026-12-29-sysmlv2-live-text-editor.md).
import { expect, test, type Page } from '@playwright/test';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 } });

const editor = (page: Page) => page.getByTestId('v2-text-editor');
const zigzag = (page: Page) => page.getByTestId('v2-squiggle');
async function start(page: Page, text: string) {
  await page.goto('/');
  await closeWelcome(page);
  await page.getByTestId('choose-sysml-v2').click();
  await expect(page.getByTestId('v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
  await page.getByTestId('v2-tab-text').click();
  await editor(page).fill(text);
  await page.getByTestId('v2-text-apply').click();
  await expect(page.getByTestId('v2-text-apply')).toBeDisabled();
}
const caretAfter = (page: Page, text: string) => editor(page).evaluate((node: HTMLTextAreaElement, needle) => {
  node.focus();
  const at = node.value.indexOf(needle) + needle.length;
  node.setSelectionRange(at, at);
}, text);
const MODEL = 'package M {\n\tprivate import ScalarValues::*;\n\tpart def Engine { attribute power : Real; }\n\tpart def Car {\n\t\tpart engine : Engine;\n\t}\n}\n';

test('a mistake gets a red zigzag under it while typing, is explained and repaired', async ({ page }) => {
  await start(page, MODEL);
  await expect(zigzag(page)).toHaveCount(0);
  await caretAfter(page, 'part engine : Engine;');
  await page.keyboard.press('Enter');
  await page.keyboard.type('prat wheel : Engine;');
  await expect(zigzag(page)).toHaveText(['prat']);
  const shown = await zigzag(page).evaluate(node => {
    const style = getComputedStyle(node);
    return { line: `${style.textDecorationLine} ${style.textDecorationStyle}`, color: style.textDecorationColor.match(/\d+/g)!.map(Number) };
  });
  expect(shown.line).toBe('underline wavy');
  expect(shown.color[0]).toBeGreaterThan(shown.color[1] + 60);
  // The layer lies exactly under the typed text: the word is where the text puts it, below the text before it.
  const box = (await zigzag(page).boundingBox())!;
  const expected = await editor(page).evaluate((node: HTMLTextAreaElement) => {
    const style = getComputedStyle(node), area = node.getBoundingClientRect();
    const before = node.value.slice(0, node.value.indexOf('prat')).split('\n');
    const probe = document.createElement('span');
    probe.style.cssText = `position:absolute;white-space:pre;font:${style.font};tab-size:${style.tabSize};letter-spacing:${style.letterSpacing}`;
    probe.textContent = before.at(-1)!;
    document.body.append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    return { x: area.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth) + width - node.scrollLeft, y: area.top + parseFloat(style.paddingTop) + (before.length - 1) * parseFloat(style.lineHeight) - node.scrollTop };
  });
  expect(Math.abs(box.x - expected.x)).toBeLessThan(2);
  expect(Math.abs(box.y - expected.y)).toBeLessThan(5);
  // Pointing at it explains it.
  await page.mouse.move(box.x + 6, box.y + box.height / 2);
  await expect(page.getByTestId('v2-mark-card')).toBeVisible();
  await page.getByTestId('v2-mark-card').getByTestId('v2-draft-fix').first().click();
  await expect(editor(page)).toHaveValue(/part wheel : Engine;/);
  await expect(zigzag(page)).toHaveCount(0);
  await expect(page.getByTestId('v2-live-status')).toHaveText(/No errors/);
  await expect(page.getByTestId('v2-text-apply')).toBeEnabled();
});

test('predicts keywords, types and members, and Ctrl+Z takes them back', async ({ page }) => {
  await start(page, MODEL);
  await caretAfter(page, 'part engine : Engine;');
  await page.keyboard.press('Enter');
  await page.keyboard.type('attr');
  const list = page.getByTestId('v2-completions');
  await expect(list.getByRole('option').first()).toContainText('attribute');
  await page.keyboard.press('Enter');
  await page.keyboard.type('x');
  await expect(editor(page)).toHaveValue(/\t\tattribute x;\n/);
  await expect(list).toHaveCount(0);
  await page.keyboard.type(' : ');
  await expect(list.getByRole('option').first()).toContainText('Real');
  await page.keyboard.type('Bo');
  await expect(list.getByRole('option').first()).toContainText('Boolean');
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveValue(/attribute x : Boolean;/);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(editor(page)).toHaveValue(/attribute x : Bo;/);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await page.keyboard.type('package P');
  await page.keyboard.press('Escape');
  await page.keyboard.type(' {');
  await page.keyboard.press('Enter');
  await page.keyboard.type('part def A;');
  await expect(editor(page)).toHaveValue('package P {\n\tpart def A;\n}');
  await expect(page.getByTestId('v2-live-status')).toHaveText(/No errors/);
});

test('layer, line numbers and list stay in place when the text is scrolled', async ({ page }) => {
  const lines = Array.from({ length: 400 }, (_, i) => `\tpart def Part${i};`).join('\n');
  await start(page, `package Long {\n${lines}\n}\n`);
  await caretAfter(page, 'part def Part380;');
  await page.keyboard.press('Enter');
  await page.keyboard.type('part a : Part38');
  await expect(page.getByTestId('v2-completions')).toBeVisible();
  const list = (await page.getByTestId('v2-completions').boundingBox())!;
  const area = (await editor(page).boundingBox())!;
  expect(list.y).toBeGreaterThan(area.y);
  expect(list.y + list.height).toBeLessThanOrEqual(900);
  await page.keyboard.press('Escape');
  await page.keyboard.type('x9;');
  await expect(zigzag(page)).toHaveText(['Part38x9']);
  const box = (await zigzag(page).boundingBox())!;
  expect(box.y).toBeGreaterThan(area.y);
  expect(box.y).toBeLessThan(area.y + area.height);
  await expect(page.locator('.v2-line-error')).toHaveText('383');
  const number = (await page.locator('.v2-line-error').boundingBox())!;
  expect(Math.abs(number.y + number.height / 2 - (box.y + box.height / 2))).toBeLessThan(6);
});
