#!/usr/bin/env node
/**
 * Runs the Node test scripts that vitest does not collect:
 *  - every *.test.cjs under scripts/ and src/ is a plain assert script, run with `node <file>`
 *    (it exits non-zero on failure);
 *  - every *.test.mjs under scripts/ and src/ uses node:test, run with `node --test <file>`.
 * Exits non-zero when any file fails.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const found = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.test\.(cjs|mjs)$/.test(entry.name)) found.push(full);
  }
}
for (const sub of ['scripts', 'src']) walk(path.join(root, sub));
found.sort();

const failed = [];
for (const file of found) {
  const rel = path.relative(root, file);
  const args = file.endsWith('.mjs') ? ['--test', file] : [file];
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'pipe', encoding: 'utf8' });
  const ok = result.status === 0;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${rel}`);
  if (!ok) {
    failed.push(rel);
    process.stdout.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
  }
}
console.log(`\n${found.length - failed.length}/${found.length} Node test files passed`);
if (failed.length > 0) {
  console.error(`Failed: ${failed.join(', ')}`);
  process.exit(1);
}
