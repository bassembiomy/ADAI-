'use strict';
const assert = require('assert');
const { resolveTargetExecutable } = require('./register_file_association.cjs');

console.log('Running register_file_association tests...');

// 1. Packaged or specified executable override
assert.strictEqual(
  resolveTargetExecutable({ execPath: 'C:\\Program Files\\ADIA\\ADIA.exe', isPackaged: true }),
  'C:\\Program Files\\ADIA\\ADIA.exe'
);

// 2. Fallback to electron or local executable in dev
const devTarget = resolveTargetExecutable({
  execPath: 'C:\\Node\\node.exe',
  electronPath: 'C:\\Project\\node_modules\\electron\\dist\\electron.exe',
  projectDir: 'C:\\Project',
  isPackaged: false,
});
// The dev fallback returns the first executable that really exists: the built ADIA.exe, the given electronPath,
// the installed electron binary (`require('electron')`, named `electron` without `.exe` off Windows), else execPath.
// The Windows paths above do not exist on Linux/macOS, so the expected value is derived from the same prerequisites.
const fs = require('fs');
const path = require('path');
let installedElectron = null;
try {
  const e = require('electron');
  if (typeof e === 'string' && fs.existsSync(e)) installedElectron = e;
} catch {}
const builtApp = path.resolve(__dirname, '../out/ADIA-win32-x64/ADIA.exe');
const expectedDevTarget = fs.existsSync(builtApp)
  ? builtApp
  : fs.existsSync('C:\\Project\\node_modules\\electron\\dist\\electron.exe')
    ? 'C:\\Project\\node_modules\\electron\\dist\\electron.exe'
    : installedElectron || 'C:\\Node\\node.exe';
assert.strictEqual(devTarget, expectedDevTarget, `Expected ${expectedDevTarget}, got: ${devTarget}`);

console.log('All register_file_association tests PASSED.');
