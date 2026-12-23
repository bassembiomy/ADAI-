/**
 * Hosts the ADIA SysML v2 Java kernel (docs/sysmlv2/PLAN.md, "Process and security"). Used by the Electron main
 * process and by the Vite development plugin. The access token stays inside this module.
 */
const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const MAX_BODY_BYTES = 32 * 1024 * 1024;
const METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH']);

/** An error text when the request must not be forwarded, otherwise null. */
function requestError(method, requestPath) {
  if (!METHODS.has(method)) return 'Method not allowed';
  if (typeof requestPath !== 'string' || requestPath.length > 2048) return 'Invalid path';
  // Printable ASCII only: no spaces, control characters, backslashes or fragments.
  if (!/^[\x21-\x7e]+$/.test(requestPath) || /[\\#]/.test(requestPath)) return 'Invalid path';
  const pathname = requestPath.split('?')[0];
  if (pathname.includes('//') || /%2f|%5c|%2e/i.test(pathname) || pathname.split('/').some(s => s === '.' || s === '..')) {
    return 'Invalid path';
  }
  if (!(pathname.startsWith('/adia/v1/') || pathname === '/projects' || pathname.startsWith('/projects/'))) {
    return 'Path not allowed';
  }
  return null;
}

/** Java executables, best first: ADIA's own runtime, then ADIA_JAVA_HOME, JAVA_HOME and PATH. */
function findJavas({ resourcesPath, env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const exe = platform === 'win32' ? 'java.exe' : 'java';
  const candidates = [];
  if (resourcesPath) candidates.push(p.join(resourcesPath, 'sysmlv2-runtime', 'bin', exe));
  for (const home of [env.ADIA_JAVA_HOME, env.JAVA_HOME]) {
    if (home) candidates.push(p.join(home, 'bin', exe));
  }
  const pathValue = env.PATH || env.Path || '';
  for (const dir of pathValue.split(p.delimiter)) {
    // Relative entries would resolve against the working directory.
    if (dir && p.isAbsolute(dir)) candidates.push(p.join(dir, exe));
  }
  return [...new Set(candidates)].filter(candidate => exists(candidate));
}

const findJava = options => findJavas(options)[0] || null;

/** Jar and libraries: `resources/sysmlv2-kernel` when packaged, the repository folder in development. */
function kernelLayout({ resourcesPath, appRoot, exists = fs.existsSync }) {
  if (resourcesPath) {
    const base = path.join(resourcesPath, 'sysmlv2-kernel');
    if (exists(path.join(base, 'adia-sysmlv2-kernel.jar'))) {
      return { jar: path.join(base, 'adia-sysmlv2-kernel.jar'), library: path.join(base, 'library'), adiaLibrary: path.join(base, 'library-adia') };
    }
  }
  const base = path.join(appRoot, 'sysmlv2-kernel');
  return { jar: path.join(base, 'build', 'adia-sysmlv2-kernel.jar'), library: path.join(base, 'library'), adiaLibrary: path.join(base, 'library-adia') };
}

/** Why no Java started the kernel: too old when all were, otherwise what the first other one said. */
function startFailure(failures) {
  const other = failures.find(({ errors }) => !/UnsupportedClassVersionError/.test(errors));
  if (!other) {
    return `ADIA needs Java 17 or newer, and the Java found is older: ${failures.map(f => f.java).join(', ')}. Install a newer Java and set JAVA_HOME.`;
  }
  const said = other.errors.trim().split(/\r?\n/).slice(0, 3).join(' ').slice(0, 500);
  return `The SysML v2 kernel failed to start (${other.detail}) with ${other.java}.${said ? ` ${said}` : ''}`;
}

function createKernelHost({
  appRoot, resourcesPath, dataDir, env = process.env, platform = process.platform, spawn = childProcess.spawn, exists = fs.existsSync,
  readyTimeoutMs = 60000, maxRestarts = 3, backoffMs = 500, requestTimeoutMs = 120000, log = () => {},
}) {
  let child = null;
  let port = null;
  let token = null;
  let starting = null;
  let restarts = 0;
  let attempts = 0; // automatic restarts since the last start by hand: sets the backoff and the limit
  let lastCrash;
  let retryTimer = null;
  let stopped = false;
  let current = { state: 'starting' };

  const unavailable = (reason, message) => {
    current = { state: 'unavailable', reason, message };
    return current;
  };

  function launch() {
    const layout = kernelLayout({ resourcesPath, appRoot, exists });
    if (!exists(layout.jar)) {
      return Promise.resolve(unavailable('kernel-missing', `The SysML v2 kernel is not installed (${layout.jar}).`));
    }
    // Not packaged: the runtime that `npm run provision:sysmlv2` made, when there is one.
    const javas = findJavas({ resourcesPath: resourcesPath || path.join(appRoot, 'resources'), env, platform, exists });
    if (!javas.length) {
      return Promise.resolve(unavailable('java-missing', 'Java 17 or newer was not found. Install it or set ADIA_JAVA_HOME.'));
    }
    return launchWith(layout, javas, []);
  }

  /** Starts the kernel with the first Java; one that ends before the kernel is ready is followed by the next. */
  function launchWith(layout, [java, ...others], failures) {
    current = { state: 'starting' };
    const launchToken = crypto.randomBytes(32).toString('hex');
    return new Promise(resolve => {
      let proc;
      try {
        fs.mkdirSync(dataDir, { recursive: true });
        proc = spawn(java, ['-Xmx512m', '-jar', layout.jar, '--port', '0', '--library', layout.library,
          '--adia-library', layout.adiaLibrary, '--data', dataDir],
        { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, ADIA_KERNEL_TOKEN: launchToken } });
      } catch (error) {
        resolve(unavailable('start-failed', `The SysML v2 kernel could not be started: ${error.message}`));
        return;
      }
      child = proc;
      let out = '';
      let errors = '';
      let ready = false;
      let done = false;
      const finish = value => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => {
        if (child !== proc) { finish(current); return; } // replaced by Retry
        finish(unavailable('start-failed', 'The SysML v2 kernel did not become ready in time.'));
        proc.kill('SIGKILL');
      }, readyTimeoutMs);
      proc.stderr.on('data', data => { errors = (errors + data).slice(-2000); });
      proc.stdout.on('data', data => {
        if (ready) return; // keep draining
        out = (out + data).slice(-65536);
        const lines = out.split('\n');
        for (const line of lines.slice(0, -1)) {
          let event;
          try { event = JSON.parse(line); } catch { continue; }
          if (event && event.event === 'ready' && Number.isInteger(event.port)) {
            ready = true;
            port = event.port;
            token = launchToken;
            current = { state: 'ready', version: event.version };
            finish(current);
          }
        }
      });
      proc.stdin.on('error', () => {});
      const gone = detail => {
        if (child !== proc) { finish(current); return; }
        child = null;
        port = null;
        token = null;
        log(`[sysmlv2] kernel stopped: ${detail} ${errors}`);
        if (stopped) { finish(current); return; }
        lastCrash = detail;
        if (!ready) {
          if (current.state === 'unavailable') { finish(current); return; } // timed out
          const seen = [...failures, { java, detail, errors }];
          finish(others.length ? launchWith(layout, others, seen) : unavailable('start-failed', startFailure(seen)));
          return;
        }
        if (attempts >= maxRestarts) {
          unavailable('crashed', `The SysML v2 kernel stopped ${attempts + 1} times. Press Retry to start it again.`);
          return;
        }
        const delay = backoffMs * 2 ** attempts;
        attempts += 1;
        restarts += 1;
        current = { state: 'starting' };
        starting = new Promise(next => {
          retryTimer = setTimeout(() => next(stopped ? current : launch()), delay);
          if (retryTimer.unref) retryTimer.unref();
        });
      };
      proc.on('error', error => gone(error.message));
      proc.on('exit', (code, signal) => gone(signal ? `signal ${signal}` : `exit code ${code}`));
    });
  }

  function start() {
    if (stopped) return Promise.resolve(unavailable('no-host', 'The application is closing.'));
    if (current.state === 'ready' && child) return Promise.resolve(current);
    // Final until Retry, or the screen, which asks every second, would never show the failure. A missing kernel or Java is looked for again.
    if (current.state === 'unavailable' && ['crashed', 'start-failed'].includes(current.reason)) return Promise.resolve(current);
    if (!starting || current.state === 'unavailable') starting = launch();
    return starting;
  }

  /** Retry by hand: whatever state the kernel is in, a new one is started and the backoff begins again. */
  function restart() {
    if (stopped) return;
    clearTimeout(retryTimer);
    const old = child;
    child = null;
    port = null;
    token = null;
    if (old) old.kill('SIGKILL');
    attempts = 0;
    restarts += 1;
    current = { state: 'starting' };
    starting = launch();
  }

  function send(method, requestPath, payload) {
    return new Promise((resolve, reject) => {
      const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
      if (payload !== null) {
        headers['content-type'] = 'application/json; charset=utf-8';
        headers['content-length'] = Buffer.byteLength(payload);
      }
      const req = http.request({ host: '127.0.0.1', port, method, path: requestPath, headers }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body = null;
          if (text) {
            try { body = JSON.parse(text); } catch { reject(new Error('The kernel answered with invalid JSON')); return; }
          }
          resolve({ status: res.statusCode, body, link: res.headers.link || null });
        });
      });
      // A limit for the whole exchange, not only for silence on the socket.
      const timer = setTimeout(() => {
        req.destroy(Object.assign(new Error('The kernel did not answer in time'), { code: 'KERNEL_TIMEOUT' }));
      }, requestTimeoutMs);
      req.on('close', () => clearTimeout(timer));
      req.on('error', reject);
      req.end(payload === null ? undefined : payload);
    });
  }

  const refuse = (status, code, message) => ({ status, body: { error: { code, message } } });

  async function request({ method, path: requestPath, body } = {}) {
    const problem = requestError(method, requestPath);
    if (problem) return refuse(400, 'BAD_REQUEST', problem);
    const payload = body === undefined || body === null ? null : JSON.stringify(body);
    if (payload !== null && Buffer.byteLength(payload) > MAX_BODY_BYTES) return refuse(413, 'TOO_LARGE', 'The request is larger than 32 MB');
    const status = await start();
    if (status.state !== 'ready') {
      const reason = status.state === 'unavailable' ? status.reason : 'start-failed';
      const message = status.message || 'The SysML v2 kernel is restarting.';
      return { status: 0, body: null, unavailable: { reason, message } };
    }
    try {
      return await send(method, requestPath, payload);
    } catch (error) {
      if (error.code === 'KERNEL_TIMEOUT') return refuse(504, 'TIMEOUT', error.message);
      return { status: 0, body: null, unavailable: { reason: 'crashed', message: error.message } };
    }
  }

  function stop() {
    stopped = true;
    clearTimeout(retryTimer);
    const proc = child;
    if (!proc) return;
    proc.stdin.end(); // contract: the kernel exits when stdin closes
    const timer = setTimeout(() => proc.kill('SIGKILL'), 3000);
    if (timer.unref) timer.unref();
    proc.once('exit', () => clearTimeout(timer));
  }

  return {
    start,
    request,
    stop,
    /** Starts the kernel if needed and reports without waiting for it. */
    status({ retry = false } = {}) {
      if (retry) restart();
      else void start();
      // Crashes stay visible after a successful restart.
      return restarts > 0 ? { ...current, restarts, lastCrash } : current;
    },
  };
}

module.exports = { createKernelHost, findJava, kernelLayout, requestError, MAX_BODY_BYTES };
