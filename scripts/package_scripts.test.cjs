'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const forge = fs.readFileSync(path.join(root, 'forge.config.cjs'), 'utf8');

assert.equal(pkg.scripts.start, 'npm run provision:sysmlv2 && npm run build:offline && electron-forge start');
assert.equal(pkg.scripts['build:offline'], 'npm run build:sm-runtime && tsc && vite build && npm run build:electron');
assert.equal(pkg.scripts['start:prebuilt'], 'electron-forge start');
// HIL runtime provisioning/verification added on purpose in 4fa01c43 (HIL runtime).
assert.equal(pkg.scripts['provision:hil'], 'node scripts/provision_hil_toolchains.cjs && node scripts/provision_hil_runtime.cjs');
assert.equal(pkg.scripts['provision:hil:runtime'], 'node scripts/provision_hil_runtime.cjs');
assert.equal(pkg.scripts['test:hil:bundle'], 'node scripts/verify_bundled_hil_toolchains.cjs && node scripts/verify_hil_runtime.cjs');
assert.match(pkg.scripts.package, /^npm run test:hil:bundle &&/);
assert.match(pkg.scripts.make, /^npm run test:hil:bundle &&/);
assert.match(pkg.scripts['test:hil:env'], /--strict/);
assert.match(pkg.scripts['test:security'], /offlineToolchainPolicy\.test\.cjs/);
assert.match(forge, /extraResource:[\s\S]*path\.resolve\(__dirname, 'toolchains'\)/);
assert.match(forge, /postPackage:[\s\S]*verify_bundled_hil_toolchains\.cjs[\s\S]*--resources-path/);

console.log('package script and bundled resource tests passed!');
