#!/usr/bin/env node
/* Builds sysmlv2-kernel/build/adia-sysmlv2-kernel.jar with the JDK's javac and jar; no third-party dependency. */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const kernel = path.join(root, 'sysmlv2-kernel');
const sources = path.join(kernel, 'src/main/java');
const build = path.join(kernel, 'build');
const classes = path.join(build, 'classes');
const jarFile = path.join(build, 'adia-sysmlv2-kernel.jar');
const MAIN_CLASS = 'com.adia.sysmlv2.Main';
const RELEASE = '17';

function fail(message) {
  console.error(`sysmlv2 kernel build: ${message}`);
  process.exit(1);
}

/** JDK tool from JAVA_HOME when set, otherwise from PATH. */
function tool(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const home = process.env.JAVA_HOME;
  const command = home && fs.existsSync(path.join(home, 'bin', exe)) ? path.join(home, 'bin', exe) : exe;
  if (spawnSync(command, [name === 'jar' ? '--version' : '-version'], { stdio: 'ignore' }).status !== 0) {
    fail(`"${name}" was not found. Install a JDK ${RELEASE} or newer (not only a JRE) and set JAVA_HOME or PATH.`);
  }
  return command;
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.status !== 0) fail(`${path.basename(command)} failed`);
}

function javaFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) return javaFiles(child);
    return entry.name.endsWith('.java') ? [child] : [];
  });
}

/** True when the jar is newer than every source, this script and the source folders (catches deletions). */
function upToDate(files) {
  if (!fs.existsSync(jarFile)) return false;
  const built = fs.statSync(jarFile).mtimeMs;
  const inputs = [__filename, ...files, ...new Set(files.map((f) => path.dirname(f)))];
  return inputs.every((input) => fs.statSync(input).mtimeMs <= built);
}

if (!fs.existsSync(sources)) fail(`no sources at ${sources}`);
const files = javaFiles(sources);
if (upToDate(files)) {
  console.log('sysmlv2 kernel: up to date');
  process.exit(0);
}

const javac = tool('javac');
const jar = tool('jar');
fs.rmSync(classes, { recursive: true, force: true });
fs.mkdirSync(classes, { recursive: true });
// An argument file keeps the command line short on Windows.
const argFile = path.join(build, 'sources.txt');
fs.writeFileSync(argFile, files.map((f) => `"${f.split(path.sep).join('/')}"`).join('\n'));
run(javac, ['--release', RELEASE, '-encoding', 'UTF-8', '-Xlint:all,-serial', '-Werror', '-d', classes, `@${argFile}`]);
run(jar, ['--create', '--file', jarFile, '--main-class', MAIN_CLASS, '-C', classes, '.']);
console.log(`sysmlv2 kernel: built ${path.relative(root, jarFile)} from ${files.length} sources`);
