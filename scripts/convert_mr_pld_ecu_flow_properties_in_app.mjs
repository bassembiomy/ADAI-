/**
 * Convert the free-text flow lines (`<in|out|inout> <name> : <Type>`) of MR_PLD_ECU.adia into real flow properties in
 * the running ADIA web app, then save with the app's own Save.
 *
 * Only what the Flow Properties editor dispatches is used: the gateway command `createOwnedFeature`
 * (featureKind 'property', propertyKind 'flow', name, typeId, direction) through window.__sysmlExecuteCommand.
 * The interface's free-text features are read-only in the UI (no editor edits or removes them), so converted lines
 * stay in place as text, as saved.
 *
 *   node scripts/convert_mr_pld_ecu_flow_properties_in_app.mjs [--dry]   # starts its own vite on 3081
 *
 * Chromium: CHROMIUM_PATH or /opt/pw-browsers/chromium-1243/chrome-linux64/chrome.
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = resolve(ROOT, 'MR_PLD_ECU.adia');
const PORT = 3081;
const url = `http://127.0.0.1:${PORT}/?projectName=adia`;
// Lines whose conversion makes the app's own IBD validator report a new error. CAN_Port: item flow c_can conveys the whole
// CAN_Port InterfaceBlock, which conforms to neither flow property type (TorqueRequest / EngineStatus), and its ends
// (FR_DriveController.can, MR_PLD_ECU.X1.can conjugated) run opposite to the item property `rx : TorqueRequest`.
const KEEP_AS_TEXT = { CAN_Port: 'converting makes item flow c_can (conveys CAN_Port) fail ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY as an error; a modelling decision for the user' };
const DRY = process.argv.includes('--dry');
const chromePath = process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';

const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
const stop = () => { try { vite.kill(); } catch {} };
process.on('exit', stop);
for (let i = 0; i < 120; i++) {
  if (await fetch(`http://127.0.0.1:${PORT}/`).then(r => r.ok).catch(() => false)) break;
  await new Promise(r => setTimeout(r, 1000));
}

const states = JSON.parse(readFileSync(FILE, 'utf8')).states;
const browser = await chromium.launch(existsSync(chromePath) ? { executablePath: chromePath } : {});

async function openApp(file) {
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1900, height: 1100 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url, { timeout: 180000 });
  await page.waitForTimeout(4000);
  const overlay = page.locator('[data-testid="welcome-overlay"], .fixed.inset-0.z-\\[9999\\]');
  if (await overlay.count() > 0) {
    await page.keyboard.press('Escape');
    await overlay.first().click({ position: { x: 10, y: 10 }, force: true }).catch(() => {});
    await overlay.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  }
  await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(file);
  await page.waitForFunction(() => Object.keys(window.__sysmlRepository?.definitions ?? {}).length > 20, null, { timeout: 60000 });
  await page.waitForTimeout(3000);
  return { page, errors };
}

/** Repository, every IBD context and BDD diagnostics, computed with the app's own modules. */
const validate = (page) => page.evaluate(async (states) => {
  const { validateSysmlRepository } = await import('/src/engine/sysml/validation.ts');
  const { deriveIbdView } = await import('/src/engine/sysml/ibd.ts');
  const { deriveBddView } = await import('/src/engine/sysml/bdd.ts');
  const { projectStateEndpoints } = await import('/src/engine/sysml/workers/projectIoPayload.ts');
  const repo = window.__sysmlRepository;
  const context = { externalEndpoints: projectStateEndpoints(states) };
  const all = [
    ...validateSysmlRepository(repo, context).diagnostics.map(d => ({ ...d, where: 'repository' })),
    ...Object.values(repo.definitions).filter(d => d.kind === 'block').flatMap(d => deriveIbdView(repo, d.id).diagnostics.map(x => ({ ...x, where: 'ibd' }))),
    ...deriveBddView(repo).diagnostics.map(d => ({ ...d, where: 'bdd' })),
  ];
  const count = (sev) => all.filter(d => d.severity === sev).length;
  const byCode = {};
  for (const d of all) byCode[`${d.severity}:${d.code}`] = (byCode[`${d.severity}:${d.code}`] ?? 0) + 1;
  return { errors: count('error'), warnings: count('warning'), byCode, errorList: all.filter(d => d.severity === 'error').map(d => `${d.code} ${d.message}`) };
}, states);

const { page, errors } = await openApp(FILE);
const before = await validate(page);
console.log('BEFORE', JSON.stringify(before));

// classify the free-text lines with the engine's own parser, resolve types by name, dispatch createOwnedFeature
const plan = await page.evaluate(async () => {
  const { parseInterfaceFeatureLine } = await import('/src/engine/sysml/interfaceFeatureLines.ts');
  const defs = Object.values(window.__sysmlRepository.definitions);
  const rows = [];
  for (const owner of defs.filter(d => d.kind === 'interface')) {
    for (const line of owner.features ?? []) {
      const parsed = parseInterfaceFeatureLine(line);
      const matches = parsed ? defs.filter(d => d.name === parsed.typeName && ['valueType', 'enumeration', 'signal', 'block', 'interface'].includes(d.kind)) : [];
      rows.push({ alreadyConverted: !!parsed && (owner.properties ?? []).some(p => p.kind === 'flow' && p.name === parsed.name), owner: owner.name, ownerId: owner.id, line, parsed, typeId: matches.length === 1 ? matches[0].id : undefined, typeKind: matches[0]?.kind, typeMatches: matches.length });
    }
  }
  return rows;
});
const results = [];
for (const row of plan) {
  if (!row.parsed) { results.push({ ...row, status: 'kept as text', reason: 'not exactly `<in|out|inout> <name> : <Type>` (nested port / conjugation / pin list / multiplicity / no direction)' }); continue; }
  if (!row.typeId) { results.push({ ...row, status: 'kept as text', reason: `type ${row.parsed.typeName} not found uniquely (${row.typeMatches} matches)` }); continue; }
  if (row.alreadyConverted) { results.push({ ...row, status: 'already a flow property' }); continue; }
  if (KEEP_AS_TEXT[row.owner]) { results.push({ ...row, status: 'kept as text', reason: KEEP_AS_TEXT[row.owner] }); continue; }
  if (DRY) { results.push({ ...row, status: 'would convert' }); continue; }
  const outcome = await page.evaluate(({ ownerId, parsed, typeId }) => {
    const owner = window.__sysmlRepository.definitions[ownerId];
    const result = window.__sysmlExecuteCommand({
      type: 'createOwnedFeature',
      intent: { featureKind: 'property', ownerBlockId: ownerId, propertyKind: 'flow', typeId, name: parsed.name, featureId: `flow-${crypto.randomUUID()}`, direction: parsed.direction },
    });
    return { committed: result.committed, diagnostics: result.diagnostics?.map(d => `${d.severity} ${d.code ?? ''} ${d.message}`), had: (owner.properties ?? []).length };
  }, row);
  if (!outcome.committed) throw new Error(`command not committed for ${row.line}: ${JSON.stringify(outcome)}`);
  results.push({ ...row, status: 'converted' });
}
for (const r of results) console.log(r.status, '|', r.owner, '|', r.line, '|', r.reason ?? `${r.parsed.direction} ${r.parsed.name} : ${r.parsed.typeName} (${r.typeKind})`);

await page.waitForTimeout(1500);
const after = await validate(page);
console.log('AFTER', JSON.stringify(after));
if (after.errors > before.errors) throw new Error('the conversion added errors');
if (DRY) { await browser.close(); stop(); process.exit(0); }

// the app's Validate and Generate C/H buttons
const bodyText = () => page.evaluate(() => document.body.innerText);
await page.getByRole('button', { name: /^Validate$/ }).first().click();
await page.waitForTimeout(2000);
console.log('VALIDATE clicked; page errors so far:', errors.length);
await page.getByRole('button', { name: /Generate C\/H/ }).first().click();
await page.waitForTimeout(8000);
const generated = (await bodyText()).split('\n').filter(l => /generat|code|MISRA|\.c\b|\.h\b|structural/i.test(l)).slice(0, 25);
console.log('GENERATE C/H output lines:\n' + generated.join('\n'));
const dialog = page.locator('div.fixed.inset-0.z-50');
if (await dialog.count() > 0) {
  console.log('DIALOG after Generate C/H:\n' + (await dialog.first().innerText()).slice(0, 2500));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  if (await dialog.count() > 0) await dialog.first().getByRole('button', { name: /close|ok|done|cancel/i }).first().click().catch(() => {});
}
await page.waitForTimeout(500);

// save with the app's own Save
await page.locator('[role="tab"]').filter({ hasText: 'PKG 01' }).first().click().catch(() => {});
await page.waitForTimeout(1500);
const download = page.waitForEvent('download', { timeout: 120000 });
await page.getByRole('button', { name: /^Save$/ }).first().click();
await (await download).saveAs(FILE);
await page.close();
if (errors.length) throw new Error(`the app reported errors:\n${errors.join('\n')}`);
console.log(`saved by ADIA: ${FILE}`);

// reopen the saved file and confirm
const reopened = await openApp(FILE);
const flows = await reopened.page.evaluate(() => Object.values(window.__sysmlRepository.definitions).filter(d => d.kind === 'interface').flatMap(d => (d.properties ?? []).filter(p => p.kind === 'flow').map(p => `${d.name}.${p.name} ${p.direction} : ${window.__sysmlRepository.definitions[p.typeId]?.name}`)));
console.log('REOPENED flow properties:\n' + flows.join('\n'));
console.log('REOPENED validation', JSON.stringify(await validate(reopened.page)));
console.log('REOPENED page errors:', reopened.errors.length, reopened.errors.join('\n'));
await browser.close();
stop();
