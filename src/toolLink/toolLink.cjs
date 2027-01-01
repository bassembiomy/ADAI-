/**
 * The tool host of the design link (docs/sysmlv2/DESIGN-LINK.md): runs design tools for requirements. A project names a tool
 * and a file only; which program runs, and on which files it may run or write, is decided and kept on this machine.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { fileURLToPath, pathToFileURL } = require('url');
const { BUILT_IN, findTool, powershell } = require('./findTools.cjs');
const { runAdapter, ToolFailure, tail } = require('./toolProcess.cjs');

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const READ_ATTEMPTS = 3;
const MAX_ITEMS = 1000;
const MAX_FILES = 20000;
const ADAPTER_CODES = new Set(['UNSAVED', 'NO_VALUE', 'CHANGE_NOT_APPROVED', 'FILE_MISSING', 'BAD_REQUEST', 'TOOL_MISSING', 'TOOL_ERROR', 'DESIGN_CHANGED', 'TOOL_BUSY', 'NO_RESULTS']);
/** Control and direction characters could rewrite the text of a question to the user. */
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/;

const fail = (code, message) => { throw new ToolFailure(code, message); };
const bad = message => fail('BAD_REQUEST', message);
const isText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && !UNPRINTABLE.test(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const list = (value, what) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ITEMS) bad(`"${what}" must be a list`);
  return value;
};
const unitOf = unit => {
  if (unit === undefined || unit === null) return '';
  if (typeof unit !== 'string' || unit.length > 100) bad('A unit must be a text');
  return unit;
};

function createToolLink({ dataDir, scriptsDir, env = process.env, platform = process.platform, confirm, pick, log = () => {}, timeoutMs = DEFAULT_TIMEOUT_MS, registry }) {
  const settingsFile = path.join(dataDir, 'tool-link.json');
  const hashCache = new Map();
  const queues = new Map();
  const jobs = new Set();
  const found = new Map();
  let stopped = false;
  let settings = load();

  function load() {
    const empty = { tools: {}, approvals: [] };
    let text;
    try { text = fs.readFileSync(settingsFile, 'utf8'); } catch { return empty; }
    try {
      const data = JSON.parse(text);
      return { tools: data.tools && typeof data.tools === 'object' ? data.tools : {}, approvals: Array.isArray(data.approvals) ? data.approvals : [] };
    } catch {
      log(`The tool settings ${settingsFile} cannot be read; every tool must be allowed again`);
      return empty;
    }
  }

  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    const temporary = `${settingsFile}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), { encoding: 'utf8', mode: 0o600 });
    try {
      fs.renameSync(temporary, settingsFile);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      throw error;
    }
  }

  // ---- tools -------------------------------------------------------------------------------------

  function location(name, userPath) {
    const key = JSON.stringify([name, userPath || null]);
    const known = found.get(key);
    // What was found is looked for again after a short while (installed or removed meanwhile).
    if (known && Date.now() - known.at < 30_000) return known.value;
    const value = findTool(name, { env, platform, userPath, ...(registry ? { registry } : {}) });
    found.set(key, { at: Date.now(), value });
    return value;
  }

  /** How to start the tool named by a request. */
  function toolSpec(name) {
    if (typeof name !== 'string') bad('No tool named');
    if (own(BUILT_IN, name)) {
      const builtIn = BUILT_IN[name];
      const where = location(name, settings.tools[name]?.path);
      if (!where.path) fail('TOOL_MISSING', where.reason);
      const script = file => path.join(scriptsDir, file);
      let program = where.path;
      let args;
      let extraEnv = {};
      if (['solidworks', 'catia', 'altium'].includes(builtIn.key)) {
        program = powershell(env);
        args = (q, r) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script(`${builtIn.key}.ps1`), q, r];
        if (builtIn.key === 'altium') extraEnv = { ADIA_ALTIUM: where.path };
      } else if (builtIn.key === 'freecad') {
        // Run from a copy in the run's private folder: FreeCAD imports the script and would write its cache next to it.
        args = q => {
          const copy = path.join(path.dirname(q), 'adia_freecad.py');
          fs.copyFileSync(script('adia_freecad.py'), copy);
          return [copy];
        };
        extraEnv = { QT_QPA_PLATFORM: env.QT_QPA_PLATFORM || 'offscreen', PYTHONIOENCODING: 'utf-8' };
      } else if (builtIn.internal) {
        program = process.execPath;
        args = (q, r) => [script(`${builtIn.key}.cjs`), q, r];
        extraEnv = { ELECTRON_RUN_AS_NODE: '1' };
      } else if (builtIn.key === 'basiccad') {
        // The adapter is run by this program itself (as Node.js) and starts the browser.
        program = process.execPath;
        args = (q, r) => [script('basiccad.cjs'), q, r];
        extraEnv = { ELECTRON_RUN_AS_NODE: '1', ADIA_BROWSER: where.path, ADIA_BROWSER_DATA: path.join(dataDir, 'basiccad-browser') };
      } else {
        // The command is a fixed text: the folder and the files are handed over in environment variables.
        const code = 'addpath(getenv(\'ADIA_ADAPTERS\')); adia_run();';
        args = builtIn.key === 'matlab'
          ? () => [...(platform === 'win32' ? ['-wait'] : []), '-batch', code]
          : () => ['--norc', '--no-gui', '--no-history', '--quiet', '--eval', code];
        extraEnv = { ADIA_ADAPTERS: scriptsDir };
      }
      // The person is shown the design tool itself, not the program that runs its adapter.
      return { name, builtIn, program, shown: builtIn.internal || ['basiccad', 'catia', 'altium'].includes(builtIn.key) ? where.path : program, args, extraEnv, identity: [name, where.path, []] };
    }
    if (!own(settings.tools, name)) fail('UNKNOWN_TOOL', `No tool "${name.slice(0, 100)}" is set up on this computer`);
    const tool = settings.tools[name];
    if (!fs.existsSync(tool.path)) fail('TOOL_MISSING', `The program of "${name}" does not exist: ${tool.path}`);
    return { name, builtIn: null, program: tool.path, shown: tool.path, args: (q, r) => [...tool.args, q, r], extraEnv: {}, identity: [name, tool.path, tool.args] };
  }

  function listTools() {
    const tools = Object.entries(BUILT_IN).map(([name, builtIn]) => {
      const where = location(name, settings.tools[name]?.path);
      return { name, kind: 'builtin', available: !!where.path, path: where.path, reason: where.reason, fileTypes: builtIn.fileTypes, canChange: builtIn.canChange };
    });
    for (const [name, tool] of Object.entries(settings.tools)) {
      if (own(BUILT_IN, name)) continue;
      const available = fs.existsSync(tool.path);
      tools.push({ name, kind: 'program', available, path: tool.path, reason: available ? null : 'The program does not exist.', fileTypes: [], canChange: true });
    }
    return { ok: true, tools };
  }

  async function setTool({ name, path: program, args }) {
    if (!isText(name, 100) || name !== name.trim() || name === '__proto__') bad('A tool needs a name');
    if (own(BUILT_IN, name) && BUILT_IN[name].registered) bad(`${name} is found through its Windows registration; there is no path to set`);
    if (own(BUILT_IN, name) && BUILT_IN[name].internal) bad(`${name} is read by ADIA itself; there is no path to set`);
    const builtIn = own(BUILT_IN, name);
    if (!builtIn && Object.keys(BUILT_IN).some(k => k.toLowerCase() === name.toLowerCase())) bad(`The built-in tool is written "${Object.keys(BUILT_IN).find(k => k.toLowerCase() === name.toLowerCase())}"`);
    const extra = list(args, 'args');
    if (builtIn && extra.length) bad('A built-in tool takes no own arguments');
    if (!extra.every(a => typeof a === 'string' && a.length <= 4000 && !UNPRINTABLE.test(a))) bad('Arguments must be texts');
    if (!isText(program, 4000) || !path.isAbsolute(program)) bad('The path of the program must be a full path');
    if (platform === 'win32' && /^[\\/]{2}/.test(program)) bad('A program on a network share is not started');
    if (platform === 'win32' && /\.(bat|cmd)$/i.test(program)) bad('A .bat or .cmd file cannot be started without a shell; give the program it calls (for example python.exe and the script)');
    let stat;
    try { stat = fs.statSync(program); } catch { fail('FILE_MISSING', `There is no program at ${program}`); }
    if (!stat.isFile()) bad(`Not a program file: ${program}`);
    const allowed = await confirm({
      title: 'Allow a design tool',
      message: `Let ADIA use this program as "${name}"?`,
      detail: `Program: ${program}\n${extra.length ? `Arguments:\n${extra.map(a => `  ${a}`).join('\n')}\n` : ''}\nADIA starts it with your rights when a design you allow is checked. Allow it only if you know this program.`,
    });
    if (!allowed) fail('NOT_APPROVED', 'The program was not allowed');
    settings.tools[name] = { path: program, args: [...extra] };
    found.clear();
    save();
    return { ok: true };
  }

  async function removeTool({ name }) {
    if (typeof name !== 'string' || !own(settings.tools, name)) fail('UNKNOWN_TOOL', 'No such tool is set up');
    if (!await confirm({ title: 'Remove a design tool', message: `Remove the settings of "${name}"?`, detail: `Program: ${settings.tools[name].path}\nThe files you allowed for it are forgotten.` })) {
      fail('CANCELLED', 'Not removed');
    }
    delete settings.tools[name];
    settings.approvals = settings.approvals.filter(a => a.tool !== name);
    found.clear();
    save();
    return { ok: true };
  }

  // ---- files and approvals -------------------------------------------------------------------------

  /** The path of a `file:` URI of this computer; no network or device path is touched here. */
  function fileOf(uri) {
    if (typeof uri !== 'string' || uri.length > 4000 || !/^file:/i.test(uri)) bad('The design must be a file: address');
    let file;
    try { file = path.resolve(fileURLToPath(uri)); } catch { bad('The design must be a file of this computer'); }
    if (UNPRINTABLE.test(file)) bad('The file name has control characters');
    if (platform === 'win32' && /^\\\\[.?]\\/.test(file)) bad('Device paths are not design files');
    if (!path.basename(file)) bad('The address names no file');
    return file;
  }

  const isShare = file => platform === 'win32' && /^[\\/]{2}/.test(file);
  const fold = file => (platform === 'win32' ? file.toLowerCase() : file);
  const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const approvalOf = (spec, file) => settings.approvals.find(a => a.tool === spec.name && fold(a.file) === fold(file) && sameList(a.identity, spec.identity));

  function checkType(spec, file) {
    if (spec.builtIn && !spec.builtIn.fileTypes.includes(path.extname(file).toLowerCase())) {
      bad(`${spec.name} takes ${spec.builtIn.fileTypes.join(', ')} files, not ${path.basename(file)}`);
    }
  }

  function approved(spec, file) {
    const approval = approvalOf(spec, file);
    if (!approval) fail('NOT_APPROVED', `${spec.name} has not been allowed to open ${file} on this computer`);
    return approval;
  }

  function mustExist(file) {
    let stat;
    try { stat = fs.statSync(file); } catch { fail('FILE_MISSING', `The design file does not exist: ${file}`); }
    if (!stat.isFile()) fail('FILE_MISSING', `Not a file: ${file}`);
  }

  async function approve({ tool, uri, change }) {
    const spec = toolSpec(tool);
    const file = fileOf(uri);
    checkType(spec, file);
    const wants = change === true;
    const current = approvalOf(spec, file);
    // Taking a permission back needs no question.
    if (current && current.change && change === false) {
      current.change = false;
      save();
    }
    if (current && (current.change || !wants)) return { ok: true, change: current.change };
    // A network path is only looked at after the person has allowed it: looking already sends the Windows sign-in.
    if (!isShare(file)) mustExist(file);
    const runs = /\.(m|slx|mdl)$/i.test(file)
      ? 'This file is a program: running it can do anything your user account can do. Allow it only if you trust whoever can change it.\n'
      : '';
    const online = spec.builtIn?.key === 'basiccad'
      ? 'BasicCAD is a web page: for mass, volume and size a hidden browser loads the program from basiccad.xyz and opens the design in it on this computer.\n'
      : '';
    const results = spec.builtIn?.keepsResults === false ? '' : ', write results into it,';
    const allowed = await confirm({
      title: wants ? 'Allow reading and changing a design' : 'Allow reading a design',
      message: wants ? `Let ADIA open AND CHANGE this file with ${spec.name}?\n${file}` : `Let ADIA open this file with ${spec.name}?\n${file}`,
      detail: `${isShare(file) ? `This file is on a network share: ${file}\n` : ''}${runs}${online}${wants
        ? 'ADIA may change values in the design to those of the model' + results + ' and save it.'
        : 'ADIA reads values from the design and does not change it.'}\nProgram: ${spec.shown}\nThis is remembered on this computer.`,
    });
    if (!allowed) fail('NOT_APPROVED', 'The file was not allowed');
    settings.approvals = settings.approvals.filter(a => !(a.tool === spec.name && fold(a.file) === fold(file)));
    settings.approvals.push({ tool: spec.name, identity: spec.identity, file, change: wants, known: current?.known ?? [], last: current?.last ?? [] });
    save();
    return { ok: true, change: wants };
  }

  /** Forgets that a tool may open a file; a run that is under way is stopped. */
  function revoke({ tool, uri }) {
    const file = fold(fileOf(uri));
    settings.approvals = settings.approvals.filter(a => !(a.tool === tool && fold(a.file) === file));
    save();
    return cancel({ tool, uri });
  }

  // ---- hashes ---------------------------------------------------------------------------------------

  function fileHash(file) {
    let stat;
    try { stat = fs.statSync(file, { bigint: true }); } catch { return 'missing'; }
    if (!stat.isFile()) return 'missing';
    const stamp = `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`;
    const known = hashCache.get(file);
    if (known && known.stamp === stamp) return known.hash;
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.alloc(1024 * 1024);
    let descriptor;
    try {
      descriptor = fs.openSync(file, 'r');
      for (let read = fs.readSync(descriptor, buffer); read > 0; read = fs.readSync(descriptor, buffer)) hash.update(buffer.subarray(0, read));
    } catch {
      return 'unreadable';
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
    }
    const value = hash.digest('hex');
    hashCache.set(file, { stamp, hash: value });
    return value;
  }

  const hashOf = files => crypto.createHash('sha256')
    .update(JSON.stringify([...new Set(files)].sort().map(f => [f, fileHash(f)]))).digest('hex');

  /** The files a tool reported: local, absolute, and always with the design itself. */
  function dependencies(reported, file) {
    if (reported === undefined || reported === null) return [file];
    if (!Array.isArray(reported) || reported.length > MAX_FILES) fail('TOOL_ERROR', 'The tool reported an unusable list of files');
    const files = new Set([file]);
    for (const entry of reported) {
      if (typeof entry !== 'string' || !path.isAbsolute(entry) || UNPRINTABLE.test(entry)) fail('TOOL_ERROR', `The tool reported a file without a full path: ${String(entry).slice(0, 200)}`);
      const resolved = path.resolve(entry);
      if (fold(resolved) !== fold(file)) files.add(resolved);
    }
    return [...files];
  }

  function remember(approval, files) {
    approval.last = files;
    approval.known = [...new Set([...approval.known, ...files])].slice(-MAX_FILES);
    save();
  }

  function state({ tool, uri, files }) {
    const spec = toolSpec(tool);
    const file = fileOf(uri);
    const approval = approvalOf(spec, file);
    if (files !== undefined && !Array.isArray(files)) bad('"files" must be a list');
    // Nothing is looked at on a network share before it was allowed.
    const exists = approval || !isShare(file) ? fs.existsSync(file) : false;
    if (!approval) return { ok: true, exists, approved: false, change: false, hash: '' };
    // Only files the tool itself has reported for this design are read.
    const known = new Set([file, ...approval.known]);
    let wanted = files ? files.filter(f => known.has(f)) : [];
    if (!wanted.length) wanted = approval.last.length ? approval.last : [file];
    return { ok: true, exists, approved: true, change: approval.change, hash: hashOf(wanted) };
  }

  /** Without a UTF-8 locale a tool cannot open a file whose name has letters outside ASCII. */
  function utf8() {
    if (platform === 'win32' || /utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '')) return {};
    return { LC_ALL: platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' };
  }

  // ---- runs ----------------------------------------------------------------------------------------

  /** One run at a time per tool; `cancel` also reaches the runs that still wait. */
  function queued(spec, file, work) {
    const job = { tool: spec.name, file: fold(file), controller: new AbortController() };
    jobs.add(job);
    const before = queues.get(spec.name) ?? Promise.resolve();
    const result = before.then(() => {
      if (stopped || job.controller.signal.aborted) fail('CANCELLED', 'Cancelled');
      return work(job.controller.signal);
    }).finally(() => jobs.delete(job));
    job.done = result.catch(() => {});
    queues.set(spec.name, job.done);
    return result;
  }

  async function call(spec, request, signal) {
    const response = await runAdapter({
      program: spec.program, args: spec.args, request: { protocol: 1, ...request }, env: { ...env, ...utf8(), ...spec.extraEnv }, platform, timeoutMs, signal, label: spec.name,
    });
    if (!response.ok) {
      fail(ADAPTER_CODES.has(response.code) ? response.code : 'TOOL_ERROR', tail(String(response.message || `${spec.name} gave no reason`)));
    }
    return response;
  }

  /** A write that found the design saved by someone else in the meantime wrote nothing: it starts again from the new state. */
  async function write(spec, request, signal) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await call(spec, request, signal);
      } catch (error) {
        if (error.code !== 'DESIGN_CHANGED' || attempt >= READ_ATTEMPTS) throw error;
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    }
  }

  const messagesOf = response => (Array.isArray(response.messages) ? response.messages.filter(m => typeof m === 'string').slice(0, 100).map(tail) : []);

  /** Exactly the asked outputs with finite numbers, or an error that names what is missing. */
  function valuesOf(response, outputs) {
    const given = new Map((Array.isArray(response.values) ? response.values : []).filter(v => v && typeof v === 'object').map(v => [v.name, v]));
    const missing = outputs.filter(o => !Number.isFinite(given.get(o.name)?.value));
    if (missing.length) fail('NO_VALUE', `No value for ${missing.map(o => o.name).join(', ')}`);
    return outputs.map(o => ({ name: o.name, value: given.get(o.name).value, unit: typeof given.get(o.name).unit === 'string' ? given.get(o.name).unit : '' }));
  }

  function parseRun(payload) {
    const inputs = list(payload.inputs, 'inputs').map(i => {
      if (!i || !isText(i.name, 500) || typeof i.value !== 'number' || !Number.isFinite(i.value)) bad('An input needs a name and a finite number');
      return { name: i.name, value: i.value, unit: unitOf(i.unit) };
    });
    const outputs = list(payload.outputs, 'outputs').map(o => {
      if (!o || !isText(o.name, 500)) bad('An output needs a name');
      return { name: o.name, unit: unitOf(o.unit) };
    });
    return { inputs, outputs };
  }

  function configurationOf(configuration) {
    if (configuration === undefined || configuration === null || configuration === '') return null;
    if (!isText(configuration, 500)) bad('The configuration must be a text');
    return configuration;
  }

  /** Everything of a request that can be refused before anything is started. */
  function target(payload) {
    const spec = toolSpec(payload.tool);
    const file = fileOf(payload.uri);
    checkType(spec, file);
    approved(spec, file);
    return { spec, file };
  }

  async function run(payload) {
    const { inputs, outputs } = parseRun(payload);
    const configuration = configurationOf(payload.configuration);
    const { spec, file } = target(payload);
    return queued(spec, file, async signal => {
      let wrote = false;
      for (let attempt = 1; ; attempt++) {
        const approval = approved(spec, file);
        mustExist(file);
        const change = approval.change && (!spec.builtIn || spec.builtIn.canChange);
        const before = new Map(dependencies(approval.last.filter(f => approval.known.includes(f)), file).map(f => [f, fileHash(f)]));
        const started = Date.now();
        const response = await write(spec, { action: 'run', file, configuration, inputs, outputs, items: [], change }, signal);
        const files = dependencies(response.files, file);
        const changed = response.changed === true;
        if (changed && !change) fail('TOOL_ERROR', `${spec.name} changed the design although that was not allowed`);
        wrote ||= changed;
        // A value read while the design was being saved belongs to neither state of it.
        const moved = !changed && (
          [...before].some(([f, hash]) => fileHash(f) !== hash)
          || files.some(f => !before.has(f) && (() => { try { return fs.statSync(f).mtimeMs > started - 20; } catch { return false; } })()));
        const values = moved ? null : valuesOf(response, outputs);
        remember(approval, files);
        if (!moved) {
          return { ok: true, values, hash: hashOf(files), files, toolVersion: typeof response.toolVersion === 'string' ? response.toolVersion : '', messages: messagesOf(response), changed: wrote };
        }
        if (attempt >= READ_ATTEMPTS) fail('TOOL_ERROR', `The design kept changing while ${spec.name} read it; try again when it is saved`);
      }
    });
  }

  async function names(payload) {
    const configuration = configurationOf(payload.configuration);
    const { spec, file } = target(payload);
    return queued(spec, file, async signal => {
      approved(spec, file);
      mustExist(file);
      const response = await call(spec, { action: 'names', file, configuration, inputs: [], outputs: [], items: [], change: false }, signal);
      if (!Array.isArray(response.names)) fail('TOOL_ERROR', `${spec.name} gave no list of names`);
      return {
        ok: true,
        names: response.names.filter(n => n && typeof n.name === 'string').slice(0, 5000).map(n => ({
          name: n.name, label: typeof n.label === 'string' ? n.label : n.name,
          value: Number.isFinite(n.value) || typeof n.value === 'string' ? n.value : null,
          unit: typeof n.unit === 'string' ? n.unit : '', canSet: n.canSet === true,
        })),
      };
    });
  }

  async function feedback(payload) {
    const items = list(payload.items, 'items').map(i => {
      if (!i || !isText(i.name, 200) || typeof i.text !== 'string' || i.text.length > 4000) bad('A result needs a name and a text');
      return { name: i.name, text: i.text };
    });
    const { spec, file } = target(payload);
    if (spec.builtIn && !spec.builtIn.canChange) bad(`Results cannot be written into files of ${spec.name}`);
    if (spec.builtIn?.keepsResults === false) fail('NO_RESULTS', `A ${spec.name} file has no place for requirement results`);
    return queued(spec, file, async signal => {
      const approval = approved(spec, file);
      mustExist(file);
      if (!approval.change) fail('CHANGE_NOT_APPROVED', `${spec.name} has not been allowed to change ${file}`);
      const response = await write(spec, { action: 'feedback', file, configuration: null, inputs: [], outputs: [], items, change: true }, signal);
      const files = response.files === undefined ? dependencies(approval.last, file) : dependencies(response.files, file);
      remember(approval, files);
      return { ok: true, hash: hashOf(files), changed: response.changed === true };
    });
  }

  function cancel({ tool, uri }) {
    const file = fold(fileOf(uri));
    for (const job of jobs) if (job.tool === tool && job.file === file) job.controller.abort();
    return { ok: true };
  }

  async function choose({ tool }) {
    const spec = toolSpec(tool);
    const picked = await pick({ tool: spec.name, title: `Design file for ${spec.name}`, fileTypes: spec.builtIn?.fileTypes ?? [] });
    if (picked && typeof picked === 'object') return picked;
    return picked ? { ok: true, uri: pathToFileURL(picked).href } : { ok: false, code: 'CANCELLED', message: 'No file chosen' };
  }

  const actions = { tools: listTools, setTool, removeTool, pick: choose, approve, revoke, state, run, names, feedback, cancel };

  return {
    /** Never throws: `{ok:false, code, message}`. */
    async request(payload) {
      try {
        if (!payload || typeof payload !== 'object' || !own(actions, payload.action)) bad('Unknown request');
        if (stopped) fail('CANCELLED', 'ADIA is closing');
        return await actions[payload.action](payload);
      } catch (error) {
        if (error instanceof ToolFailure) return { ok: false, code: error.code, message: error.message };
        log(`Design link: ${error && error.stack ? error.stack : error}`);
        return { ok: false, code: 'TOOL_ERROR', message: tail(String(error?.message ?? error)) };
      }
    },
    /** Stops every running tool. */
    stop() {
      stopped = true;
      for (const job of jobs) job.controller.abort();
      return Promise.all([...jobs].map(job => job.done)).then(() => {});
    },
  };
}

module.exports = { createToolLink, DEFAULT_TIMEOUT_MS };
