/** Runs one adapter: no shell, a private folder for request and response, a time limit, and the whole process tree killed. */
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 4000;

class ToolFailure extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** The end of the program's output says what went wrong. */
const tail = text => (text.length > MAX_OUTPUT_CHARS ? `...${text.slice(-MAX_OUTPUT_CHARS)}` : text).trim();

function killTree(child, workDir, { platform, env }) {
  if (!child.pid) return;
  if (platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    return;
  }
  const taskkill = path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'taskkill.exe');
  const run = args => childProcess.spawnSync(taskkill, args, { windowsHide: true, timeout: 10_000, stdio: 'ignore' });
  run(['/PID', String(child.pid), '/T', '/F']);
  // A SolidWorks or CATIA started through COM is not a child of the adapter: the adapter names it in this file.
  let started = '';
  try { started = fs.readFileSync(path.join(workDir, 'started.pid'), 'utf8').trim(); } catch { /* none */ }
  if (!/^\d{1,10}$/.test(started)) return;
  for (const image of ['SLDWORKS.exe', 'CNEXT.exe']) run(['/PID', started, '/T', '/F', '/FI', `IMAGENAME eq ${image}`]);
}

/**
 * Starts `program` with `args(requestFile, responseFile)` and returns the parsed response object.
 * Throws ToolFailure: TOOL_ERROR, TOOL_MISSING, TIMEOUT or CANCELLED.
 */
async function runAdapter({ program, args, request, env, platform, timeoutMs, signal, label }) {
  if (signal.aborted) throw new ToolFailure('CANCELLED', 'Cancelled');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adia-tool-'));
  try {
    const requestFile = path.join(workDir, 'request.json');
    const responseFile = path.join(workDir, 'response.json');
    fs.writeFileSync(requestFile, JSON.stringify(request), { encoding: 'utf8', mode: 0o600 });
    const outcome = await new Promise(resolve => {
      let out = '';
      let done = false;
      const keep = chunk => { out = (out + chunk).slice(-2 * MAX_OUTPUT_CHARS); };
      let child;
      try {
        child = childProcess.spawn(program, args(requestFile, responseFile), {
          env: { ...env, ADIA_REQUEST: requestFile, ADIA_RESPONSE: responseFile },
          cwd: workDir, shell: false, windowsHide: true, detached: platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        resolve({ failed: error });
        return;
      }
      child.stdout.setEncoding('utf8').on('data', keep);
      child.stderr.setEncoding('utf8').on('data', keep);
      let stopped = null;
      const finish = result => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        child.stdout.destroy();
        child.stderr.destroy();
        resolve({ out, stopped, ...result });
      };
      const stop = why => {
        if (stopped) return;
        stopped = why;
        killTree(child, workDir, { platform, env });
      };
      const timer = setTimeout(() => stop('TIMEOUT'), timeoutMs);
      const onAbort = () => stop('CANCELLED');
      signal.addEventListener('abort', onAbort);
      child.on('error', error => finish({ failed: error }));
      // A grandchild can keep the pipes open: do not wait for 'close' longer than a moment.
      child.on('exit', (status, killedBy) => {
        const end = () => finish({ status, killedBy });
        const late = setTimeout(end, 500);
        child.once('close', () => { clearTimeout(late); end(); });
      });
    });
    if (outcome.failed) {
      throw new ToolFailure(outcome.failed.code === 'ENOENT' ? 'TOOL_MISSING' : 'TOOL_ERROR', `${label} could not be started: ${outcome.failed.message}`);
    }
    if (outcome.stopped === 'TIMEOUT') throw new ToolFailure('TIMEOUT', `${label} did not answer within ${Math.round(timeoutMs / 1000)} s and was stopped`);
    if (outcome.stopped === 'CANCELLED') throw new ToolFailure('CANCELLED', 'Cancelled');
    const said = tail(outcome.out) ? ` It said: ${tail(outcome.out)}` : '';
    let text;
    try {
      if (fs.statSync(responseFile).size > MAX_RESPONSE_BYTES) throw new ToolFailure('TOOL_ERROR', `The answer of ${label} is too large`);
      text = fs.readFileSync(responseFile, 'utf8');
    } catch (error) {
      if (error instanceof ToolFailure) throw error;
      throw new ToolFailure('TOOL_ERROR', `${label} ended without an answer (exit ${outcome.status ?? outcome.killedBy}).${said}`);
    }
    let response;
    try {
      response = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      throw new ToolFailure('TOOL_ERROR', `The answer of ${label} is not JSON.${said}`);
    }
    if (!response || typeof response !== 'object' || typeof response.ok !== 'boolean') {
      throw new ToolFailure('TOOL_ERROR', `The answer of ${label} is not an answer of protocol 1 (no "ok").${said}`);
    }
    return response;
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the system */ }
  }
}

module.exports = { runAdapter, ToolFailure, tail };
