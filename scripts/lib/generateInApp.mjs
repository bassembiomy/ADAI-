/**
 * Clicks Generate C/H in the open app and waits until the generated files are listed: the button reads "Generate C/H"
 * again and the dialog of the generated code shows sm_core.c. Throws when that takes longer than the limit.
 */
export const generateInApp = async (page, limitMs = 300_000) => {
  const button = page.locator('[title="Generate C/H Embedded Code"]').first();
  const started = Date.now();
  await button.click();
  await page.waitForTimeout(300);
  while (Date.now() - started < limitMs) {
    if ((await button.innerText()).trim() === 'Generate C/H') {
      await page.waitForTimeout(500);
      const text = await page.locator('body').innerText();
      if (/Code generation (blocked|failed)/i.test(text)) throw new Error('Generate C/H reported an error');
      if (!text.includes('sm_core.c')) throw new Error('Generate C/H ended without generated files');
      const seconds = (Date.now() - started) / 1000;
      console.log(`Generate C/H finished in ${seconds.toFixed(1)} s`);
      return seconds;
    }
    await page.waitForTimeout(100);
  }
  throw new Error(`Generate C/H did not finish in ${limitMs / 1000} s`);
};
