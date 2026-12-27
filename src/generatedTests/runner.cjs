/**
 * Compiles the generated C with its generated unit tests on this computer, runs them and tells what really happened.
 * One run at a time, in a new temporary folder that is removed afterwards. No shell is used.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const FILE_NAME = /^(production|tests)\/[A-Za-z0-9_]{1,80}\.[ch]$/;
const MAX_FILES = 200;
const MAX_BYTES = 128 * 1024 * 1024;
const MAX_OUTPUT = 64 * 1024 * 1024;
const MAX_FAILURES = 200;
const STANDARDS = new Set(['c90', 'c99', 'c11']);
const TIMEOUT_MS = 10 * 60 * 1000;

const refuse = (code, message, more = {}) => ({ ok: false, code, message, ...more });

function check(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.files)) return 'files are missing';
  if (!STANDARDS.has(body.standard)) return 'unknown C standard';
  if (body.files.length === 0 || body.files.length > MAX_FILES) return 'wrong number of files';
  const seen = new Set();
  let bytes = 0;
  for (const file of body.files) {
    if (!file || typeof file.name !== 'string' || typeof file.content !== 'string') return 'a file has no name or content';
    if (!FILE_NAME.test(file.name)) return `file name not allowed: ${file.name.slice(0, 100)}`;
    if (seen.has(file.name.toLowerCase())) return `file twice: ${file.name}`;
    seen.add(file.name.toLowerCase());
    bytes += Buffer.byteLength(file.content, 'utf8');
  }
  if (bytes > MAX_BYTES) return 'the package is too large';
  if (!seen.has('tests/test_main.c')) return 'the package has no unit tests';
  return null;
}

/** What the output of the generated test program (test_support.c) says. `complete` is false when a test never finished. */
function readResults(stdout, stderr) {
  const lines = text => text.split(/\r?\n/);
  const messages = new Map();
  for (const line of lines(stderr)) {
    const found = /^\[ADIA_TEST\] FAIL: (\S+) \((.*)\)$/.exec(line);
    if (found && !messages.has(found[1])) messages.set(found[1], found[2].slice(0, 500));
  }
  let planned = 0;
  let passed = 0;
  let failed = 0;
  let running = null;
  const failures = [];
  for (const line of lines(stdout)) {
    const suite = /^\[ADIA_TEST\] Starting test suite with (\d+) test cases$/.exec(line);
    if (suite) planned += Number(suite[1]);
    const run = /^\[ADIA_TEST\] RUN: (\S+)$/.exec(line);
    if (run) running = run[1];
    const result = /^\[ADIA_TEST\] RESULT: (\S+) (PASS|FAIL)$/.exec(line);
    if (!result) continue;
    running = null;
    if (result[2] === 'PASS') passed += 1;
    else {
      failed += 1;
      if (failures.length < MAX_FAILURES) failures.push({ id: result[1], message: messages.get(result[1]) || 'assertion failed' });
    }
  }
  return { passed, failed, planned, failures, running, complete: running === null && planned > 0 && passed + failed === planned };
}

/** The compiler that comes with ADIA (Windows), else the one of the computer. */
function compilerCandidates({ repoRoot, resourcesPath }) {
  const list = [];
  try {
    const { resolveInstalledToolchain } = require('../security/toolchainManager.cjs');
    const base = resourcesPath || repoRoot;
    const found = base ? resolveInstalledToolchain('Generic', { toolchainsDir: path.join(base, 'toolchains'), repoRoot, resourcesPath: resourcesPath || null }) : null;
    if (found && found.executable) list.push({ command: found.executable, bin: found.binPath });
  } catch { /* the computer may have its own compiler */ }
  return [...list, { command: 'gcc' }, { command: 'clang' }];
}

function createGeneratedTestRunner({
  repoRoot, resourcesPath, env = process.env, platform = process.platform, tmpDir = os.tmpdir(), timeoutMs = TIMEOUT_MS,
  candidates = compilerCandidates({ repoRoot, resourcesPath }), log = () => {},
} = {}) {
  let active = null;

  const run = (job, command, args, cwd, childEnv) => new Promise(resolve => {
    if (job.cancelled) return resolve({ code: null, stdout: '', stderr: '' });
    const out = { stdout: [], stderr: [] };
    let size = 0;
    let ended = null;
    let child;
    try {
      child = spawn(command, args, { cwd, env: childEnv, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      return resolve({ code: null, stdout: '', stderr: '', error });
    }
    job.child = child;
    const timer = setTimeout(() => { ended = 'TIMEOUT'; child.kill('SIGKILL'); }, timeoutMs);
    for (const name of ['stdout', 'stderr']) {
      child[name].on('data', chunk => {
        size += chunk.length;
        if (size <= MAX_OUTPUT) out[name].push(chunk);
        else if (!ended) { ended = 'TOO_MUCH_OUTPUT'; child.kill('SIGKILL'); }
      });
    }
    let failure = null;
    const finish = (code, signal) => {
      clearTimeout(timer);
      job.child = null;
      resolve({ code, signal, ended, error: failure, stdout: Buffer.concat(out.stdout).toString('utf8'), stderr: Buffer.concat(out.stderr).toString('utf8') });
    };
    child.on('error', error => { failure = error; finish(null, null); });
    child.on('close', finish);
  });

  const environmentOf = candidate => {
    if (!candidate.bin) return env;
    const key = Object.keys(env).find(name => name.toUpperCase() === 'PATH') || 'PATH';
    return { ...env, [key]: `${candidate.bin}${path.delimiter}${env[key] || ''}` };
  };

  const findCompiler = async (job, folder) => {
    for (const candidate of candidates) {
      const answer = await run(job, candidate.command, ['--version'], folder, environmentOf(candidate));
      if (job.cancelled) return null;
      if (answer.code === 0) return { ...candidate, version: answer.stdout.split(/\r?\n/)[0].trim() };
    }
    return null;
  };

  const work = async (job, body) => {
    const folder = fs.mkdtempSync(path.join(tmpDir, 'adia-tests-'));
    try {
      const compiler = await findCompiler(job, folder);
      if (job.cancelled) return refuse('CANCELLED', 'The test run was cancelled.');
      if (!compiler) return refuse('NO_COMPILER', 'No C compiler was found on this computer. Install gcc or clang and make sure that it is on the PATH.');
      for (const name of ['production', 'tests']) fs.mkdirSync(path.join(folder, name));
      for (const file of body.files) fs.writeFileSync(path.join(folder, ...file.name.split('/')), file.content, 'utf8');
      const sources = body.files.map(file => file.name).filter(name => name.endsWith('.c')).sort();
      const program = path.join(folder, platform === 'win32' ? 'unit_tests.exe' : 'unit_tests');
      const childEnv = environmentOf(compiler);
      const start = Date.now();
      // The rounding of the simulation: every operation on its own, no fused multiply-add.
      const args = [...(compiler.bin ? [`-B${compiler.bin}${path.sep}`] : []), `-std=${body.standard}`, '-ffp-contract=off', '-DADIA_TESTING', '-DSM_TRACE_ENABLED',
        '-Iproduction', '-Itests', ...sources, '-o', program, '-lm'];
      const build = await run(job, compiler.command, args, folder, childEnv);
      const compileMs = Date.now() - start;
      const about = { compiler: compiler.version, compileMs };
      if (job.cancelled) return refuse('CANCELLED', 'The test run was cancelled.');
      if (build.ended === 'TIMEOUT') return refuse('TIMEOUT', 'The compiler did not finish in time.', about);
      if (build.code !== 0) {
        return refuse('COMPILE_FAILED', 'The generated code did not compile.', { ...about, output: (build.stderr || (build.error && build.error.message) || '').slice(0, 20000) });
      }
      const begin = Date.now();
      const tests = await run(job, program, [], folder, childEnv);
      const runMs = Date.now() - begin;
      if (job.cancelled) return refuse('CANCELLED', 'The test run was cancelled.');
      if (tests.error) return refuse('NOT_STARTED', `The compiled tests could not be started: ${tests.error.message}`, about);
      const results = readResults(tests.stdout, tests.stderr);
      const more = { ...about, runMs, ...results };
      const where = results.running ? ` in test ${results.running}` : '';
      if (tests.ended === 'TIMEOUT') return refuse('TIMEOUT', `The tests did not finish in time${where}.`, more);
      if (tests.ended) return refuse('TOO_MUCH_OUTPUT', `The tests wrote too much output${where}.`, more);
      const expectedCode = results.failed === 0 ? 0 : 1;
      if (!results.complete || tests.code !== expectedCode) {
        return refuse('STOPPED', `The test program stopped${where} (${tests.signal || `exit code ${tests.code}`}).`, more);
      }
      return { ok: true, ...more };
    } finally {
      try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (error) { log(`Could not remove ${folder}: ${error.message}`); }
    }
  };

  const cancel = () => {
    if (!active) return;
    active.cancelled = true;
    if (active.child) active.child.kill('SIGKILL');
  };

  return {
    async request(body) {
      if (body && body.action === 'cancel') {
        cancel();
        return { ok: true };
      }
      if (!body || body.action !== 'run') return refuse('BAD_REQUEST', 'Unknown request');
      const problem = check(body);
      if (problem) return refuse('BAD_REQUEST', `The tests cannot run: ${problem}.`);
      if (active) return refuse('BUSY', 'Another test run is active. Wait until it ends.');
      const job = { cancelled: false, child: null };
      active = job;
      try {
        return await work(job, body);
      } catch (error) {
        return refuse('INTERNAL', `The tests could not run: ${error.message}`);
      } finally {
        active = null;
      }
    },
    stop: cancel,
  };
}

module.exports = { createGeneratedTestRunner, readResults };
