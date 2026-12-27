#!/usr/bin/env node
/*
 * Prepares what the packaged application needs for SysML v2, from the JDK of the build machine (no downloads):
 *   resources/sysmlv2-runtime  a jlink Java runtime with only the modules the kernel uses, with its legal folder
 *   resources/sysmlv2-kernel   the kernel jar, library/ (with licence and NOTICE) and library-adia/
 * and checks that the bundled java starts the kernel. The runtime fits the platform it is built on only.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const resources = path.join(root, 'resources');
const runtimeDir = path.join(resources, 'sysmlv2-runtime');
const kernelDir = path.join(resources, 'sysmlv2-kernel');
const marker = path.join(runtimeDir, 'adia-runtime.json');
const exe = name => (process.platform === 'win32' ? `${name}.exe` : name);
const MINIMUM_JAVA = 17;

function fail(message) {
  console.error(`sysmlv2 runtime: ${message}`);
  process.exit(1);
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) fail(`${path.basename(command)} failed: ${result.error?.message || result.stderr || result.stdout}`);
  return result.stdout;
}

/** The JDK of ADIA_JAVA_HOME, JAVA_HOME or the one whose jlink is on PATH. */
function findJdk() {
  const homes = [process.env.ADIA_JAVA_HOME, process.env.JAVA_HOME].filter(Boolean);
  for (const dir of (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean)) {
    const jlink = path.join(dir, exe('jlink'));
    if (fs.existsSync(jlink)) homes.push(path.dirname(path.dirname(fs.realpathSync(jlink))));
  }
  const home = homes.find(h => ['jlink', 'jdeps', 'javac'].every(tool => fs.existsSync(path.join(h, 'bin', exe(tool))))
    && fs.existsSync(path.join(h, 'jmods')));
  const needed = `Install a JDK ${MINIMUM_JAVA} or newer with jlink and jmods (not only a JRE) and set JAVA_HOME.`;
  if (!home) fail(`no JDK was found. ${needed}`);
  const release = fs.readFileSync(path.join(home, 'release'), 'utf8');
  const version = /JAVA_VERSION="([^"]+)"/.exec(release)?.[1] ?? '';
  if (!(parseInt(version, 10) >= MINIMUM_JAVA)) fail(`${home} is Java ${version || 'unknown'}. ${needed}`);
  return { home, version };
}

/** Throws unless the runtime and kernel for this platform and architecture are in place. */
function assertProvisioned(platform = process.platform, arch = process.arch) {
  const hint = 'Run "npm run provision:sysmlv2" on the platform you package for.';
  const required = [marker, path.join(kernelDir, 'adia-sysmlv2-kernel.jar'), path.join(kernelDir, 'library'),
    path.join(kernelDir, 'library-adia')];
  const missing = required.find(file => !fs.existsSync(file));
  if (missing) throw new Error(`SysML v2 runtime is not provisioned (${missing}). ${hint}`);
  const built = JSON.parse(fs.readFileSync(marker, 'utf8'));
  if (built.platform !== platform || built.arch !== arch) {
    throw new Error(`SysML v2 runtime was built for ${built.platform}-${built.arch}, not ${platform}-${arch}. ${hint}`);
  }
}

function provision() {
  const jdk = findJdk();
  const bin = name => path.join(jdk.home, 'bin', exe(name));

  const build = spawnSync(process.execPath, [path.join(__dirname, 'build_sysmlv2_kernel.cjs')],
    { stdio: 'inherit', env: { ...process.env, JAVA_HOME: jdk.home } });
  if (build.status !== 0) fail('the kernel build failed');
  const jar = path.join(root, 'sysmlv2-kernel/build/adia-sysmlv2-kernel.jar');

  const modules = run(bin('jdeps'), ['--ignore-missing-deps', '--print-module-deps', jar])
    .split('\n').map(line => line.trim()).filter(line => /^[a-z][\w.]*(,[a-z][\w.]*)*$/.test(line)).pop();
  if (!modules) fail('jdeps reported no modules');

  fs.rmSync(runtimeDir, { recursive: true, force: true });
  fs.rmSync(kernelDir, { recursive: true, force: true });
  fs.mkdirSync(kernelDir, { recursive: true });
  run(bin('jlink'), ['--add-modules', modules, '--strip-debug', '--no-man-pages', '--no-header-files', '--compress=2',
    '--output', runtimeDir]);
  if (!fs.existsSync(path.join(runtimeDir, 'legal', 'java.base'))) fail('the runtime has no legal folder');

  fs.copyFileSync(jar, path.join(kernelDir, 'adia-sysmlv2-kernel.jar'));
  for (const name of ['library', 'library-adia']) {
    fs.cpSync(path.join(root, 'sysmlv2-kernel', name), path.join(kernelDir, name), { recursive: true });
  }
  for (const name of ['NOTICE.md', 'LICENSE-EPL-2.0.txt']) {
    fs.copyFileSync(path.join(root, 'sysmlv2-kernel/library', name), path.join(kernelDir, name));
  }
  fs.writeFileSync(marker, `${JSON.stringify({ platform: process.platform, arch: process.arch, javaVersion: jdk.version, modules }, null, 2)}\n`);
  console.log(`sysmlv2 runtime: Java ${jdk.version}, modules ${modules}`);
}

/** Starts the provisioned kernel with no Java on PATH or in JAVA_HOME and asks for /health. */
async function verify() {
  const childProcess = require('node:child_process');
  const { createKernelHost } = require('../src/sysmlv2Kernel/kernelProcess.cjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adia-sysmlv2-verify-'));
  let used = '';
  const host = createKernelHost({
    appRoot: path.join(dataDir, 'no-app'),
    resourcesPath: resources,
    dataDir,
    env: { ...process.env, PATH: '', Path: '', JAVA_HOME: '', ADIA_JAVA_HOME: '' },
    spawn: (command, args, options) => { used = command; return childProcess.spawn(command, args, options); },
  });
  const reply = await host.request({ method: 'GET', path: '/adia/v1/health' });
  const exited = new Promise(resolve => setTimeout(resolve, 500));
  host.stop();
  await exited;
  fs.rmSync(dataDir, { recursive: true, force: true });
  if (used !== path.join(runtimeDir, 'bin', exe('java'))) fail(`verification used ${used || 'no java'}, not the bundled runtime`);
  if (reply.body?.status !== 'ok' || !(reply.body.libraryElements > 0)) {
    fail(`the bundled kernel did not answer /health: ${JSON.stringify(reply)}`);
  }
  console.log(`sysmlv2 runtime: verified, ${reply.body.libraryElements} library elements, Java ${reply.body.java}`);
}

module.exports = { assertProvisioned };

if (require.main === module) {
  provision();
  verify().catch(error => fail(error.stack || error.message));
}
