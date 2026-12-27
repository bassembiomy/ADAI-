/**
 * Design link adapter for BasicCAD (https://basiccad.xyz), a CAD program that is a web page and has no command line.
 * The variables of a part stand in its .cadjson file. Mass, volume, area, centre of mass and size do not: BasicCAD
 * computes them when it opens the part. For these a hidden browser opens BasicCAD, is given the part, and the numbers of
 * its Mass Properties panel are read. The page is cut off from the network before it is given the part.
 *
 * Usage: node basiccad.cjs <request.json> <response.json>; ADIA_BROWSER: the browser, ADIA_BROWSER_DATA: its folder.
 */
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');

const SITE = 'https://basiccad.xyz';
const LOAD_MS = 120_000;
const REBUILD_MS = 240_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class Failure extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new Failure(code, message); };

// ---- the file ----------------------------------------------------------------------------------------

const LENGTHS = { m: 1, mm: 1e-3, cm: 1e-2, km: 1e3, 'µm': 1e-6, um: 1e-6, in: 0.0254, ft: 0.3048 };
const ANGLES = { deg: 1, '°': 1, rad: 180 / Math.PI };
const GEOMETRY = {
  Mass: 'kg', Volume: 'm³', SurfaceArea: 'm²', Density: 'kg/m³', CenterOfMassX: 'm', CenterOfMassY: 'm', CenterOfMassZ: 'm', SizeX: 'm', SizeY: 'm', SizeZ: 'm',
};
const NEEDS_MATERIAL = ['Mass', 'Density'];
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function parse(text, file) {
  let data;
  try { data = JSON.parse(text); } catch { fail('TOOL_ERROR', `${path.basename(file)} is not a readable BasicCAD file`); }
  if (data?.magic === 'BROWSER-CAD-ASSEMBLY' || data?.assembly) fail('NO_VALUE', 'BasicCAD gives no mass properties for assemblies. Link the parts one by one.');
  if (data?.magic !== 'BROWSER-CAD' || !data.document || !Array.isArray(data.document.featureTree)) fail('TOOL_ERROR', `${path.basename(file)} is not a BasicCAD part`);
  if (!has(LENGTHS, data.document.units)) fail('TOOL_ERROR', `Unknown unit of the part: ${data.document.units}`);
  return data;
}

/** The variables with the values of a preset ("configuration") in place of their own. */
function variablesOf(document, configuration) {
  const own = (Array.isArray(document.variables) ? document.variables : []).filter(v => v && typeof v.name === 'string');
  if (!configuration) return own;
  const preset = (Array.isArray(document.configurations) ? document.configurations : []).find(c => c?.name === configuration);
  if (!preset) fail('NO_VALUE', `The part has no preset "${configuration}"`);
  return own.map(v => (has(preset.values ?? {}, v.name) ? { ...v, expression: String(preset.values[v.name]) } : v));
}

/**
 * Value of a formula: numbers, variables, + - * / and brackets, and the functions tried in BasicCAD (sin is of degrees).
 * Anything else has no value here rather than a guessed one.
 */
function evaluate(variables, name, open = []) {
  const variable = variables.find(v => v.name === name);
  if (!variable) fail('NO_VALUE', `The part has no variable "${name}"`);
  if (open.includes(name)) fail('NO_VALUE', `The variable "${name}" depends on itself`);
  const text = String(variable.expression ?? '').trim();
  const cannot = () => fail('NO_VALUE', `ADIA cannot compute the formula of the variable "${name}": ${text || '(empty)'}`);
  const tokens = text.match(/\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|[\p{L}_][\p{L}\p{N}_]*|[-+*/(),]|\S/gu) ?? [];
  let at = 0;
  const degrees = f => angle => f(angle * Math.PI / 180);
  const functions = { sin: degrees(Math.sin), cos: degrees(Math.cos), tan: degrees(Math.tan), sqrt: Math.sqrt, abs: Math.abs, floor: Math.floor, ceil: Math.ceil, min: Math.min, max: Math.max, pow: Math.pow };
  const primary = () => {
    const token = tokens[at++];
    if (token === undefined) return cannot();
    if (token === '-') return -primary();
    if (token === '+') return primary();
    if (token === '(') { const value = sum(); if (tokens[at++] !== ')') cannot(); return value; }
    if (/^[\d.]/.test(token)) return Number(token);
    if (!/^[\p{L}_]/u.test(token)) return cannot();
    if (tokens[at] === '(') {
      if (!has(functions, token)) cannot();
      at++;
      const args = [sum()];
      while (tokens[at] === ',') { at++; args.push(sum()); }
      if (tokens[at++] !== ')') cannot();
      return functions[token](...args);
    }
    if (variables.some(v => v.name === token)) return evaluate(variables, token, [...open, name]);
    return token === 'pi' ? Math.PI : token === 'e' ? Math.E : cannot();
  };
  const product = () => {
    let value = primary();
    while (tokens[at] === '*' || tokens[at] === '/') value = tokens[at++] === '*' ? value * primary() : value / primary();
    return value;
  };
  function sum() {
    let value = product();
    while (tokens[at] === '+' || tokens[at] === '-') value = tokens[at++] === '+' ? value + product() : value - product();
    return value;
  }
  const value = sum();
  if (at !== tokens.length || !Number.isFinite(value)) cannot();
  return value;
}

const isNumber = variable => /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(String(variable.expression ?? '').trim());
const plainName = name => (name.startsWith('variable:') ? name.slice(9) : name);
/** Only a published variable says what it is; another one is a number whose unit the model has to state. */
const kindOf = variable => variable.pub?.type;
const unitOf = (variable, units) => ({ length: units, angle: 'deg' })[kindOf(variable)] ?? '';

/** The value of the model as the number that has to stand in the file. */
function wanted({ name, value, unit }, variable, units) {
  const kind = kindOf(variable);
  if (!unit || unit === '1') {
    if (kind === 'length' || kind === 'angle') fail('TOOL_ERROR', `"${name}" is a ${kind} in the design but the value of the model has no unit`);
    return value;
  }
  // Rounded: 0.012 m is 12 mm, not 12.000000000000002.
  const converted = has(LENGTHS, unit) && kind !== 'angle' ? value * LENGTHS[unit] / LENGTHS[units]
    : has(ANGLES, unit) && kind !== 'length' ? value * ANGLES[unit] : fail('TOOL_ERROR', `The unit "${unit}" does not fit the variable "${name}"`);
  if (kind === 'number' || kind === 'count' || kind === 'bool' || kind === 'choice') fail('TOOL_ERROR', `"${name}" is a plain number in the design; the value of the model has the unit "${unit}"`);
  return Number(converted.toPrecision(12));
}

const same = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));

/** Puts the inputs into `document.variables`; what differs from the design is returned as texts. */
function apply(document, inputs, configuration) {
  const differences = [];
  for (const input of inputs) {
    const name = plainName(input.name);
    const variables = variablesOf(document, configuration);
    const now = evaluate(variables, name);
    const next = wanted({ ...input, name }, variables.find(v => v.name === name), document.units);
    if (same(now, next)) continue;
    if (configuration) fail('TOOL_ERROR', `"${name}" is ${now} in the preset "${configuration}"; ADIA does not write into presets`);
    const variable = document.variables.find(v => v.name === name);
    if (!isNumber(variable)) fail('TOOL_ERROR', `"${name}" is computed by a formula in the design (${variable.expression}) and cannot be set`);
    const { min, max } = variable.pub ?? {};
    if (Number.isFinite(min) && next < min || Number.isFinite(max) && next > max) fail('TOOL_ERROR', `${next} is outside the range the design allows for "${name}" (${min ?? '…'} to ${max ?? '…'})`);
    variable.expression = String(next);
    differences.push(`${name} is ${now} in the design and ${next} in the model (${document.units} for a length)`);
  }
  return differences;
}

// ---- the browser ---------------------------------------------------------------------------------------

/** Chrome DevTools protocol over a pipe: no network port is opened. */
function startBrowser() {
  const program = process.env.ADIA_BROWSER;
  const profile = process.env.ADIA_BROWSER_DATA;
  fs.mkdirSync(profile, { recursive: true });
  const child = childProcess.spawn(program, [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-sync', '--disable-background-networking', '--mute-audio', '--lang=en-US', '--window-size=1500,900', '--enable-unsafe-swiftshader',
    // For a machine that needs it, such as a proxy or a container; set by the person, never by a project.
    ...(process.env.ADIA_BROWSER_ARGS ?? '').split(/\s+/).filter(Boolean), 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });
  let said = '';
  let closed = null;
  let next = 1;
  let rest = Buffer.alloc(0);
  const waiting = new Map();
  const end = why => {
    closed ??= new Failure('TOOL_ERROR', `The browser ${path.basename(program)} ${why}. ${said.trim().split('\n').slice(-3).join(' ')}`.trim());
    for (const { reject } of waiting.values()) reject(closed);
    waiting.clear();
  };
  child.stderr.setEncoding('utf8').on('data', text => { said = (said + text).slice(-2000); });
  child.on('error', error => end(`could not be started: ${error.message}`));
  child.on('exit', () => end('ended'));
  child.stdio[3].on('error', () => {});
  child.stdio[4].on('data', chunk => {
    rest = Buffer.concat([rest, chunk]);
    for (let at = rest.indexOf(0); at >= 0; at = rest.indexOf(0)) {
      const message = JSON.parse(rest.subarray(0, at).toString('utf8'));
      rest = rest.subarray(at + 1);
      const asked = waiting.get(message.id);
      if (!asked) continue;
      waiting.delete(message.id);
      if (message.error) asked.reject(new Failure('TOOL_ERROR', `The browser refused ${asked.method}: ${message.error.message}`));
      else asked.resolve(message.result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (closed) return reject(closed);
    const id = next++;
    const late = setTimeout(() => { waiting.delete(id); reject(new Failure('TOOL_ERROR', `The browser did not answer ${method}`)); }, 120_000);
    const settle = f => value => { clearTimeout(late); f(value); };
    waiting.set(id, { resolve: settle(resolve), reject: settle(reject), method });
    child.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
  });
  const stop = async () => {
    const gone = new Promise(resolve => { child.once('exit', resolve); });
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    send('Browser.close').catch(() => {});
    await Promise.race([gone, sleep(5000)]);
    child.kill('SIGKILL');
  };
  return { send, stop };
}

/** Runs in the page. What a person would click, found by the words on it. */
const IN_PAGE = `(() => {
  const shown = e => !!(e.offsetParent || e.getClientRects().length);
  const buttons = () => [...document.querySelectorAll('button')].filter(shown);
  const press = (text, not) => { const b = buttons().find(e => e.innerText.trim() === text && !(not && e.matches(not))); b?.click(); return !!b; };
  const tab = () => { const t = [...document.querySelectorAll('*')].find(e => !e.children.length && shown(e) && e.textContent.trim() === 'File'); t?.click(); };
  return {
    ready: () => buttons().some(e => /New 3D Design/.test(e.innerText)),
    version: () => /[?&]v=([\\w.-]+)/.exec(document.querySelector('script[src*="app-boot.js"]')?.src ?? '')?.[1] ?? '',
    give(text) {
      const data = new DataTransfer();
      data.items.add(new File([text], 'adia.cadjson', { type: 'application/json' }));
      const at = document.elementFromPoint(innerWidth / 2, innerHeight / 2) ?? document.body;
      for (const type of ['dragenter', 'dragover', 'drop']) at.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: innerWidth / 2, clientY: innerHeight / 2 }));
    },
    whole: () => press('Open whole part'),
    save() { if (press('Download', '.rbtn')) return true; tab(); press('Download'); return false; },
    panel() {
      const panel = document.querySelector('.massprops-panel');
      if (!panel) { tab(); buttons().find(e => /^Mass Props$/.test(e.innerText.trim()))?.click(); return null; }
      return { material: panel.querySelector('.mp-material')?.value ?? null, text: panel.innerText };
    },
    refresh: () => press('Refresh'),
  };
})()`;

/**
 * Cut off too early, BasicCAD lacks a part of itself and stays at its start page. Then once more with a new browser and more
 * patience; what was loaded so far is in its cache, and the design is wiped from its storage before it is online again.
 */
async function measure(data, options) {
  return await attempt(data, { ...options, quietMs: 2500 }) ?? await attempt(data, { ...options, quietMs: 10_000 })
    ?? fail('TOOL_ERROR', 'BasicCAD did not open the part. Its page may have changed; ADIA has to be adapted to it.');
}

/** Null when BasicCAD did not take the part. */
async function attempt(data, { needsPanel, quietMs }) {
  const given = JSON.parse(JSON.stringify(data));
  // BasicCAD states anew whether each feature could be built: what the file says would hide that.
  for (const feature of given.document.featureTree) delete feature.status;
  const folder = fs.mkdtempSync(path.join(process.cwd(), 'saved-'));
  const browser = startBrowser();
  /** Only the program itself is kept from run to run, never a design. */
  let forget = async () => {};
  try {
    const { targetInfos } = await browser.send('Target.getTargets');
    const page = targetInfos.find(t => t.type === 'page') ?? { targetId: (await browser.send('Target.createTarget', { url: 'about:blank' })).targetId };
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    const send = (method, params) => browser.send(method, params, sessionId);
    forget = () => send('Storage.clearDataForOrigin', { origin: SITE, storageTypes: 'local_storage,indexeddb,cookies' });
    await browser.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: folder });
    await Promise.all([send('Page.enable'), send('Runtime.enable'), send('Network.enable')]);
    await send('Emulation.setLocaleOverride', { locale: 'en-US' });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: 'delete window.showSaveFilePicker; delete window.showOpenFilePicker;' });
    await forget();
    const { errorText } = await send('Page.navigate', { url: `${SITE}/` });
    if (errorText) fail('TOOL_ERROR', `BasicCAD could not be loaded from ${SITE} (${errorText}). It is needed for mass, volume and size.`);
    const inPage = async (call, argument) => {
      const reply = await send('Runtime.evaluate', { expression: `${IN_PAGE}.${call}(${argument === undefined ? '' : JSON.stringify(argument)})`, returnByValue: true });
      if (reply.exceptionDetails) fail('TOOL_ERROR', `BasicCAD could not be operated: ${reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text}`);
      return reply.result.value;
    };
    const until = async (what, limit, step, check) => {
      for (const end = Date.now() + limit; Date.now() < end; await sleep(step)) {
        const result = await check();
        if (result) return result;
      }
      return fail('TOOL_ERROR', what);
    };
    await until('BasicCAD did not start. Its page may have changed; ADIA has to be adapted to it.', LOAD_MS, 300, () => inPage('ready'));
    const version = await inPage('version');
    // The page has loaded what it needs once no request was made for a while.
    let requests = -1;
    let since = Date.now();
    await until('BasicCAD did not finish loading', LOAD_MS, 250, async () => {
      const { result } = await send('Runtime.evaluate', { expression: 'performance.getEntriesByType("resource").length', returnByValue: true });
      if (result.value !== requests) { requests = result.value; since = Date.now(); }
      return Date.now() - since >= quietMs;
    });
    // The service worker of the site fetches on its own, so it is cut off as well; the design is given only once nothing gets out.
    const cutOff = session => browser.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, session);
    for (const target of (await browser.send('Target.getTargets')).targetInfos.filter(t => /worker/.test(t.type) && t.url.startsWith(SITE))) {
      const worker = await browser.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
      await browser.send('Network.enable', {}, worker.sessionId);
      await cutOff(worker.sessionId);
    }
    await cutOff(sessionId);
    const { result: reached } = await send('Runtime.evaluate', {
      expression: `fetch('/robots.txt?adia=' + Math.random(), { cache: 'no-store' }).then(async r => r.ok && /user-agent/i.test(await r.text()), () => false)`, awaitPromise: true, returnByValue: true,
    });
    if (reached.value !== false) fail('TOOL_ERROR', 'BasicCAD could not be cut off from the network, so it was not given the design');
    await inPage('give', JSON.stringify(given));

    const saved = () => fs.readdirSync(folder).flatMap(name => {
      try { return [JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'))]; } catch { return []; }
    }).pop();
    let before = '';
    const patience = Date.now() + 25_000;
    const rebuilt = await until('BasicCAD did not finish building the part', REBUILD_MS, 700, async () => {
      if (Date.now() > patience && await inPage('ready')) return 'not opened';
      if (await inPage('whole')) return null;
      for (const name of fs.readdirSync(folder)) fs.rmSync(path.join(folder, name), { force: true });
      if (!await inPage('save')) return null;
      await sleep(500);
      const document = saved()?.document;
      if (document?.id !== given.document.id) return null;
      const states = document.featureTree.map(f => (f.suppressed ? 'off' : f.status ?? '')).join();
      const settled = states === before && document.featureTree.some(f => f.status);
      before = states;
      return settled || !document.featureTree.length ? document : null;
    });
    if (rebuilt === 'not opened') return null;
    const wrong = rebuilt.featureTree.filter(f => !f.suppressed && f.status === 'err');
    if (wrong.length) fail('NO_VALUE', `BasicCAD could not build ${wrong.map(f => f.name).join(', ')}. Repair the part.`);
    const messages = rebuilt.featureTree.filter(f => !f.suppressed && f.status === 'warn').map(f => `BasicCAD warns about ${f.name}`);
    if (!needsPanel) return { version, messages, panel: null };
    let text = '';
    const panel = await until('BasicCAD shows no mass properties', 30_000, 500, async () => {
      const now = await inPage('panel');
      if (!now) return null;
      if (/No solid geometry/i.test(now.text)) fail('NO_VALUE', 'The part has no solid body');
      const stable = now.text === text && /Volume/.test(text);
      text = now.text;
      if (!stable) await inPage('refresh');
      return stable ? now : null;
    });
    return { version, messages, panel };
  } finally {
    await Promise.race([forget().catch(() => {}), sleep(5000)]);
    await browser.stop();
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// ---- the panel --------------------------------------------------------------------------------------------

/**
 * A shown number and how far the exact one can be from it. BasicCAD rounds by size (1 decimal from 10,000, 2 from 100, 3 from 1,
 * 4 from 0.01, below that 3 digits and at most 6 decimals; measured) and drops zeros at the end, so "270" can stand for 270.00.
 */
function shownNumber(text) {
  const clean = text.replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(clean)) return fail('TOOL_ERROR', `BasicCAD shows a number ADIA cannot read: ${text}`);
  const value = Number(clean);
  const size = Math.abs(value);
  const decimals = size >= 10_000 ? 1 : size >= 100 ? 2 : size >= 1 ? 3 : size >= 0.01 ? 4 : size ? Math.min(6, 2 - Math.floor(Math.log10(size))) : 6;
  return { value, error: 0.5 * 10 ** -decimals };
}
const lengthOf = unit => (has(LENGTHS, unit) ? LENGTHS[unit] : fail('TOOL_ERROR', `BasicCAD shows an unknown unit: ${unit}`));
const SCALES = { g: 1e-3, kg: 1, mg: 1e-6, t: 1000, oz: 0.028349523125, lb: 0.45359237, 'g/cm³': 1000, 'kg/m³': 1 };
const scaleOf = unit => (has(SCALES, unit) ? SCALES[unit] : /[²³]$/.test(unit) ? lengthOf(unit.slice(0, -1)) ** (unit.endsWith('²') ? 2 : 3) : lengthOf(unit));

/** The geometry values in SI units from the text of the Mass Properties panel. */
function readPanel(text, material) {
  const rows = text.split('\n').map(line => line.split('\t').map(cell => cell.trim())).filter(row => row.length === 2);
  /** Of the rows that state one quantity in several units, the one in the unit of the part (the first), or a clearly more exact one. */
  const best = label => {
    const found = rows.filter(row => row[0] === label).map(row => {
      const match = /^(\S+)\s+(\S+)$/.exec(row[1]) ?? fail('TOOL_ERROR', `BasicCAD shows ${label} in a way ADIA cannot read: ${row[1]}`);
      const { value, error } = shownNumber(match[1]);
      return { value: value * scaleOf(match[2]), error: error * scaleOf(match[2]) };
    });
    if (!found.length) fail('TOOL_ERROR', `BasicCAD shows no "${label}"`);
    return found.reduce((chosen, other) => (other.error < chosen.error / 2 ? other : chosen));
  };
  /** Of a very small part BasicCAD shows few digits or none. */
  const messages = [];
  const exact = (name, { value, error }) => {
    if (!(value > 20 * error)) fail('NO_VALUE', `The part is so small that BasicCAD shows no usable ${name}`);
    if (error > 1e-3 * value) messages.push(`${name} is shown by BasicCAD only to about ${Number((100 * error / value).toPrecision(1))} %`);
    return value;
  };
  const three = (label, pattern) => {
    const match = pattern.exec(rows.find(row => row[0] === label)?.[1] ?? '') ?? fail('TOOL_ERROR', `BasicCAD shows no readable "${label}"`);
    return [1, 2, 3].map(i => shownNumber(match[i]).value * lengthOf(match[4]));
  };
  const volume = best('Volume');
  const [x, y, z] = three('Center of mass', /^\((\S+), (\S+), (\S+)\) (\S+)$/);
  const [sx, sy, sz] = three('Bounding box', /^(\S+) × (\S+) × (\S+) (\S+)$/);
  const values = { Volume: exact('Volume', volume), SurfaceArea: exact('SurfaceArea', best('Surface area')), CenterOfMassX: x, CenterOfMassY: y, CenterOfMassZ: z, SizeX: sx, SizeY: sy, SizeZ: sz };
  if (material) {
    const mass = best('Mass');
    const density = material.density === null ? best('Density') : { value: material.density, error: 0 };
    const product = volume.value * density.value;
    const slack = mass.error + volume.error * density.value + density.error * volume.value;
    if (Math.abs(product - mass.value) > 1.01 * slack + 1e-9 * product) fail('TOOL_ERROR', `BasicCAD shows a mass of ${mass.value} kg, which is not its volume times its density (${product} kg)`);
    values.Density = density.value;
    // The volume is shown with more digits than the mass.
    values.Mass = slack - mass.error < mass.error ? product : mass.value;
  }
  return { values, messages };
}

// ---- requests -----------------------------------------------------------------------------------------------

const materialOf = document => {
  const chosen = document.massProps;
  if (!chosen?.materialKey) return null;
  return { key: chosen.materialKey, density: chosen.materialKey === 'custom' && Number.isFinite(chosen.customDensity) ? chosen.customDensity * 1000 : null };
};

async function geometry(data, needed) {
  const material = materialOf(data.document);
  if (!material && needed.some(name => NEEDS_MATERIAL.includes(name))) {
    fail('NO_VALUE', 'The part has no material. Choose one in BasicCAD under File > Mass Props (choose it even if it is shown already) and save the part.');
  }
  const { version, messages, panel } = await measure(data, { needsPanel: needed.length > 0 });
  if (panel && material && panel.material !== material.key) fail('TOOL_ERROR', `BasicCAD shows the material "${panel.material}" and the file says "${material.key}"`);
  const shown = panel ? readPanel(panel.text, material) : { values: {}, messages: [] };
  return { version, messages: [...messages, ...shown.messages], values: shown.values };
}

/** Saves over the design unless somebody saved it since it was read. */
function write(file, data, text) {
  if (fs.readFileSync(file, 'utf8') !== text) fail('DESIGN_CHANGED', 'The design was saved by someone else in the meantime');
  const indent = /^\{\r?\n( +|\t)/.exec(text)?.[1];
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(data, null, indent), { encoding: 'utf8', mode: fs.statSync(file).mode });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

async function answer(request) {
  const { file, action, inputs = [], outputs = [], configuration = null, change } = request;
  if (action === 'feedback') fail('NO_RESULTS', 'A BasicCAD file has no place for requirement results');
  const text = fs.readFileSync(file, 'utf8');
  const data = parse(text, file);
  const { document } = data;

  if (action === 'names') {
    const variables = variablesOf(document, configuration);
    const names = variables.map(v => {
      let value = null;
      try { value = evaluate(variables, v.name); } catch { /* listed without a value */ }
      return {
        name: has(GEOMETRY, v.name) ? `variable:${v.name}` : v.name, label: v.pub?.label || v.name, value, unit: unitOf(v, document.units),
        canSet: isNumber(v) && !configuration,
      };
    });
    // Without the browser: a list is asked for after every change of the file.
    const offered = Object.keys(GEOMETRY).filter(name => materialOf(document) || !NEEDS_MATERIAL.includes(name));
    return { ok: true, names: [...offered.map(name => ({ name, label: name, value: null, unit: GEOMETRY[name], canSet: false })), ...names] };
  }

  const differences = apply(document, inputs, configuration);
  if (differences.length && !change) fail('CHANGE_NOT_APPROVED', differences.join('; '));
  const variables = variablesOf(document, configuration);
  const needed = outputs.map(o => o.name).filter(name => has(GEOMETRY, name));
  const read = new Map(outputs.filter(o => !has(GEOMETRY, o.name)).map(o => {
    const name = plainName(o.name);
    return [o.name, { value: evaluate(variables, name), unit: unitOf(variables.find(v => v.name === name), document.units) }];
  }));
  let built = { version: '', messages: [], values: {} };
  if (needed.length || differences.length) {
    // The preset is only laid over the copy the browser gets. A change is saved only when BasicCAD can build it.
    built = await geometry({ ...data, document: { ...document, variables } }, needed);
  }
  if (differences.length) write(file, data, text);
  return {
    ok: true, files: [file], changed: differences.length > 0, messages: built.messages, toolVersion: `BasicCAD ${built.version}`.trim(),
    values: outputs.map(o => (has(GEOMETRY, o.name) ? { name: o.name, value: built.values[o.name], unit: GEOMETRY[o.name] } : { name: o.name, ...read.get(o.name) })),
  };
}

async function main([requestFile, responseFile]) {
  let reply;
  try {
    reply = await answer(JSON.parse(fs.readFileSync(requestFile, 'utf8')));
  } catch (error) {
    reply = { ok: false, code: error instanceof Failure ? error.code : 'TOOL_ERROR', message: error?.message ?? String(error) };
  }
  fs.writeFileSync(responseFile, JSON.stringify(reply), 'utf8');
  process.exit(0);
}

if (require.main === module) void main(process.argv.slice(2));
module.exports = { evaluate, readPanel };
