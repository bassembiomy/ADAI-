/**
 * Writes a generated package into a review folder of its project and opens that folder in Visual Studio Code.
 * The folder is a git repository that ADIA never commits to: the reviewer commits what was reviewed, so Source Control
 * shows what the next generation changed. What ADIA wrote (names and hashes) is remembered outside that folder, so that
 * a file the reviewer edited is never overwritten without being told to. No shell is used.
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const MAX_FILES = 400;
const MAX_BYTES = 128 * 1024 * 1024;
const GIT_TIMEOUT_MS = 15000;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

const refuse = (code, message, more = {}) => ({ ok: false, code, message, ...more });
const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };
// Line endings do not count: git may convert them when a file is restored.
const hashOf = content => crypto.createHash('sha256').update(String(content).replace(/\r\n/g, '\n'), 'utf8').digest('hex');

/** A part of a file name that stays inside the folder and that neither Visual Studio Code nor git acts on. */
const safePart = part => part.length > 0 && part.length <= 120 && !part.startsWith('.') && !/[<>:"|?*\\\x00-\x1f]/.test(part)
  && !/[. ]$/.test(part) && !/~\d/.test(part) && !RESERVED.test(part);
const safeName = name => name.length <= 240 && name.split('/').every(safePart);

function check(body) {
  if (!body || typeof body !== 'object' || body.action !== 'open') return 'unknown request';
  if (typeof body.project !== 'string') return 'the project has no name';
  if (!Array.isArray(body.files) || body.files.length === 0 || body.files.length > MAX_FILES) return 'wrong number of files';
  const names = new Set();
  const folders = new Set();
  let bytes = 0;
  for (const file of body.files) {
    if (!file || typeof file.name !== 'string' || typeof file.content !== 'string') return 'a file has no name or content';
    if (!safeName(file.name)) return `file name not allowed: ${file.name.slice(0, 100)}`;
    const key = file.name.toLowerCase();
    if (names.has(key)) return `file twice: ${file.name}`;
    names.add(key);
    const parts = key.split('/');
    for (let i = 1; i < parts.length; i += 1) folders.add(parts.slice(0, i).join('/'));
    bytes += Buffer.byteLength(file.content, 'utf8');
  }
  if ([...folders].some(folder => names.has(folder))) return 'a name is both a file and a folder';
  if (bytes > MAX_BYTES) return 'the package is too large';
  return null;
}

/** The folder name of a project: any text becomes one name that every system accepts. */
function folderName(project) {
  const name = project.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80).replace(/^[. ]+|[. ]+$/g, '');
  if (!name) return 'Project';
  return RESERVED.test(name) ? `_${name}` : name;
}

/**
 * The state of `root/name` without following links: `{exists, hash}`, or `{blocked}` when a link or something that is
 * not a folder or file is in the way.
 */
function look(root, name) {
  const parts = name.split('/');
  let current = root;
  for (let i = -1; i < parts.length; i += 1) {
    if (i >= 0) current = path.join(current, parts[i]);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') return { exists: false };
      throw error;
    }
    if (stat.isSymbolicLink() || (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())) return { blocked: current };
  }
  return { exists: true, hash: hashOf(fs.readFileSync(current, 'utf8')) };
}

function findVsCode({ env = process.env, platform = process.platform } = {}) {
  const candidates = [];
  if (platform === 'win32') {
    const roots = [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles, env['ProgramFiles(x86)']];
    candidates.push(...roots.filter(Boolean).map(root => path.join(root, 'Microsoft VS Code', 'Code.exe')));
  } else if (platform === 'darwin') {
    const app = ['Visual Studio Code.app', 'Contents', 'Resources', 'app', 'bin', 'code'];
    candidates.push(path.join('/Applications', ...app), ...(env.HOME ? [path.join(env.HOME, 'Applications', ...app)] : []));
  } else {
    // Relative entries would resolve against the working directory.
    candidates.push(...(env.PATH || '').split(':').filter(dir => path.posix.isAbsolute(dir)).map(dir => path.join(dir, 'code')));
  }
  const file = candidates.find(isFile);
  return file ? { path: file, reason: null }
    : { path: null, reason: 'Visual Studio Code was not found on this computer. Install it from code.visualstudio.com.' };
}

function findGit({ env, platform }) {
  const program = platform === 'win32' ? 'git.exe' : 'git';
  const dirs = (env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':');
  if (platform === 'win32') dirs.push(...[env.ProgramFiles, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')].filter(Boolean).map(root => path.join(root, 'Git', 'cmd')));
  const paths = platform === 'win32' ? path.win32 : path.posix;
  return dirs.filter(dir => dir && paths.isAbsolute(dir)).map(dir => path.join(dir, program)).find(isFile) || null;
}

function start(program, args, { env }) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(program, args, { env, shell: false, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

/** Resolves with what to tell the user about git, or null. */
function initRepository(folder, git, env) {
  if (fs.existsSync(path.join(folder, '.git'))) return Promise.resolve(null);
  if (!git) return Promise.resolve('git was not found, so Source Control cannot show what changed. Install git and open the review again.');
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !/^GIT_/i.test(name)));
  return new Promise(resolve => {
    const done = error => resolve(error ? `git could not make the folder a repository: ${error.message}` : null);
    try {
      childProcess.execFile(git, ['init', '-q'], { cwd: folder, env: clean, timeout: GIT_TIMEOUT_MS, windowsHide: true }, done);
    } catch (error) {
      done(error);
    }
  });
}

/** `folder` holds one review folder for each project; `dataDir` is where ADIA remembers what it wrote. */
function createCodeReview({
  folder, dataDir, env = process.env, platform = process.platform,
  vscode = () => findVsCode({ env, platform }), git = () => findGit({ env, platform }), launch = start,
} = {}) {
  const recordOf = target => path.join(dataDir, 'code-review', `${hashOf(target)}.json`);
  const readRecord = target => {
    try {
      return new Map(Object.entries(JSON.parse(fs.readFileSync(recordOf(target), 'utf8')).files).filter(([name]) => safeName(name)));
    } catch {
      return new Map();
    }
  };
  const writeRecord = (target, written) => {
    const file = recordOf(target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ folder: target, files: Object.fromEntries(written) }), 'utf8');
    fs.renameSync(`${file}.tmp`, file);
  };

  /** Writes the package, or returns a refusal before anything is written. */
  const write = (target, files, replace) => {
    const record = readRecord(target);
    const plan = [];
    const edited = [];
    for (const { name, content } of files) {
      const disk = look(target, name);
      if (disk.blocked) return refuse('NOT_WRITTEN', `Nothing was written: ${disk.blocked} is a link, or a file where a folder is needed.`);
      const hash = hashOf(content);
      const before = record.get(name);
      // The same code as last time: what the reviewer did to the file stays.
      if (disk.exists && (disk.hash === hash || before === hash)) {
        plan.push({ name, hash });
        continue;
      }
      if (disk.exists && disk.hash !== before) edited.push(name);
      plan.push({ name, hash, content });
    }
    if (edited.length && !replace) {
      return refuse('EDITED', 'Files in the review folder were changed after ADIA wrote them.', { files: edited, folder: target });
    }
    const names = new Set(files.map(file => file.name.toLowerCase()));
    try {
      fs.mkdirSync(target, { recursive: true });
      for (const { name, hash, content } of plan) {
        if (content !== undefined) {
          const file = path.join(target, ...name.split('/'));
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, content, 'utf8');
        }
        record.set(name, hash);
      }
      for (const [name, hash] of [...record]) {
        if (plan.some(item => item.name === name)) continue;
        // A change of case only: on Windows and macOS this is the file just written.
        if (names.has(name.toLowerCase())) { record.delete(name); continue; }
        const disk = look(target, name);
        if (disk.blocked || (disk.exists && disk.hash !== hash)) continue;
        if (disk.exists) fs.unlinkSync(path.join(target, ...name.split('/')));
        record.delete(name);
        const parts = name.split('/').slice(0, -1);
        for (; parts.length; parts.pop()) {
          try { fs.rmdirSync(path.join(target, ...parts)); } catch { break; }
        }
      }
    } finally {
      writeRecord(target, record);
    }
    return null;
  };

  const open = async body => {
    const program = vscode();
    if (!program.path) return refuse('NOT_FOUND', program.reason);
    const target = path.join(folder, folderName(body.project));
    try {
      let link = false;
      try { link = fs.lstatSync(target).isSymbolicLink(); } catch { /* not there yet */ }
      if (link) return refuse('NOT_WRITTEN', `Nothing was written: ${target} is a link.`);
      const refusal = write(target, body.files, body.replace === true);
      if (refusal) return refusal;
    } catch (error) {
      return refuse('NOT_WRITTEN', `The review folder could not be written: ${error.message}`);
    }
    const message = await initRepository(target, git(), env);
    const childEnv = Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== 'ELECTRON_RUN_AS_NODE'));
    try {
      await launch(program.path, ['--new-window', target], { env: childEnv });
    } catch (error) {
      return refuse('NOT_STARTED', `Visual Studio Code could not be started: ${error.message}. The code is in ${target}.`, { folder: target });
    }
    return { ok: true, folder: target, ...(message ? { message } : {}) };
  };

  // One request at a time: two must not write the same folder together.
  let last = Promise.resolve();
  return {
    request(body) {
      const problem = check(body);
      if (problem) return Promise.resolve(refuse('BAD_REQUEST', `The code cannot be opened for review: ${problem}.`));
      const reply = last.then(() => open(body)).catch(error => refuse('INTERNAL', `The code could not be opened for review: ${error.message}`));
      last = reply;
      return reply;
    },
  };
}

module.exports = { createCodeReview, findVsCode };
