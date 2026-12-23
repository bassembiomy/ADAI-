/**
 * The library shelf (docs/sysmlv2/LIBRARIES.md): a folder of `.kpar` files (OMG project archives, KerML 10.3) on this
 * machine or on a share. Every request is answered; a file that cannot be read is listed as a problem, never guessed.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');

const MAX_FILES = 1000;
const MAX_BYTES = 32 * 1024 * 1024;
/** Control and direction characters could hide what a name says. */
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/;
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const METAMODEL = 'https://www.omg.org/spec/SysML/20250201';
const USAGE = 'urn:kpar:';
const HASHES = { SHA1: 'sha1', SHA224: 'sha224', SHA256: 'sha256', SHA384: 'sha384', SHA512: 'sha512', MD5: 'md5' };

class Refusal extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new Refusal(code, message); };
const bad = message => fail('BAD_REQUEST', message);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isName = value => typeof value === 'string' && value.trim() !== '' && value.length <= 200 && !UNPRINTABLE.test(value);
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');

/** "1.0" of another tool is 1.0.0; anything else than numbers is refused. */
function versionOf(value) {
  const text = typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? `${value}${value.includes('.') ? '.0' : '.0.0'}` : value;
  return typeof text === 'string' && VERSION.test(text) ? text : null;
}
function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/** A path inside a library: forward slashes, no way out, a text file of the language. */
function isFilePath(value) {
  return typeof value === 'string' && value.length <= 400 && !UNPRINTABLE.test(value) && !/[\\:]/.test(value)
    && value.split('/').every(part => part !== '' && part !== '.' && part !== '..') && /\.(sysml|kerml)$/i.test(value);
}

/** A file name Windows accepts, different for different names. */
function safeName(name) {
  let safe = name.replace(/[<>:"/\\|?*%]/g, c => `%${c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()}`).replace(/[. ]+$/, '_');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe)) safe = `_${safe}`;
  if (Buffer.byteLength(safe) > 120) safe = `${[...safe].slice(0, 30).join('')}~${sha256(name).slice(0, 12)}`;
  return safe || '_';
}

function usesOf(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200) bad('"uses" must be a list');
  return value.map(item => {
    if (!isObject(item) || !isName(item.name) || !versionOf(item.version)) bad('A used library needs a name and a version');
    return { name: item.name, version: versionOf(item.version) };
  });
}

function libraryOf(value) {
  if (!isObject(value)) bad('No library given');
  if (!isName(value.name)) bad('A library needs a name');
  if (!VERSION.test(value.version)) bad('A version is written as numbers, such as 1.0.0');
  const description = value.description ?? '';
  if (typeof description !== 'string' || description.length > 20000) bad('The description must be a text');
  if (!Array.isArray(value.files) || !value.files.length) bad('A library needs at least one file');
  if (value.files.length > MAX_FILES) fail('TOO_LARGE', `A library has at most ${MAX_FILES} files`);
  const seen = new Set();
  let size = 0;
  const files = value.files.map(file => {
    if (!isObject(file) || !isFilePath(file.path) || typeof file.text !== 'string') bad('A library file needs a path inside the library (.sysml or .kerml) and its text');
    if (seen.has(file.path.toLowerCase())) bad(`Two files are called ${file.path}`);
    seen.add(file.path.toLowerCase());
    size += Buffer.byteLength(file.text);
    return { path: file.path, text: file.text };
  });
  if (size > MAX_BYTES) fail('TOO_LARGE', 'A library is at most 32 MB');
  return { name: value.name, version: value.version, description, uses: usesOf(value.uses), files };
}

// ---- archives ----------------------------------------------------------------------------------------

async function pack(library) {
  const zip = new JSZip();
  const json = value => `${JSON.stringify(value, null, 2)}\n`;
  zip.file('.project.json', json({
    name: library.name, version: library.version, description: library.description,
    usage: library.uses.map(use => ({ resource: `${USAGE}${encodeURIComponent(use.name)}`, versionConstraint: use.version })),
  }));
  zip.file('.meta.json', json({
    index: { [library.name]: library.files[0].path },
    created: new Date().toISOString(), metamodel: METAMODEL, includesDerived: false, includesImplied: false,
    checksum: Object.fromEntries(library.files.map(file => [file.path, { value: sha256(Buffer.from(file.text, 'utf8')), algorithm: 'SHA256' }])),
  }));
  for (const file of library.files) zip.file(file.path, Buffer.from(file.text, 'utf8'), { createFolders: false });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** The bytes of an entry, counted while they are unpacked: the sizes an archive states are not believed. */
function inflate(entry, budget) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const stream = entry.nodeStream('nodebuffer');
    stream.on('data', chunk => {
      budget.left -= chunk.length;
      if (budget.left < 0) {
        stream.pause();
        reject(new Refusal('TOO_LARGE', 'The archive unpacks to more than 32 MB'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('error', () => reject(new Refusal('BAD_ARCHIVE', 'The archive is damaged')));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.resume();
  });
}

function usageName(resource) {
  if (typeof resource !== 'string' || /omg\.org\/spec/i.test(resource)) return null;
  const last = resource.startsWith(USAGE) ? resource.slice(USAGE.length) : resource.split(/[/\\]/).pop().replace(/\.kpar$/i, '');
  try { return decodeURIComponent(last); } catch { return last; }
}

async function unpackArchive(bytes) {
  const refuse = message => fail('BAD_ARCHIVE', message);
  if (bytes.length > MAX_BYTES) fail('TOO_LARGE', 'The archive is larger than 32 MB');
  let zip;
  try { zip = await JSZip.loadAsync(bytes); } catch { refuse('This is not a .kpar file (a ZIP archive)'); }
  const entries = Object.values(zip.files);
  if (entries.length > MAX_FILES + 100) fail('TOO_LARGE', `The archive has more than ${MAX_FILES} files`);
  for (const entry of entries) {
    if (entry.unsafeOriginalName !== undefined && entry.unsafeOriginalName !== entry.name) refuse(`The archive has a path that leaves it: ${entry.unsafeOriginalName.slice(0, 200)}`);
  }
  const budget = { left: MAX_BYTES };
  const content = new Map();
  for (const entry of entries) {
    if (entry.dir) continue;
    if (entry.name === '.project.json' || entry.name === '.meta.json' || /\.(sysml|kerml)$/i.test(entry.name)) {
      content.set(entry.name, await inflate(entry, budget));
    }
  }
  const read = name => {
    if (!content.has(name)) refuse(`The archive has no ${name}`);
    try {
      const value = JSON.parse(content.get(name).toString('utf8').replace(/^\uFEFF/, ''));
      if (isObject(value)) return value;
    } catch { /* refused below */ }
    return refuse(`${name} is not readable`);
  };
  const project = read('.project.json');
  const meta = read('.meta.json');
  const paths = [...content.keys()].filter(name => !name.startsWith('.'));
  if (!paths.length) refuse('The archive has no .sysml or .kerml file');
  if (paths.length > MAX_FILES) fail('TOO_LARGE', `The archive has more than ${MAX_FILES} files`);
  if (!paths.every(isFilePath)) refuse('The archive has a file name that is not allowed');
  for (const [file, sum] of Object.entries(isObject(meta.checksum) ? meta.checksum : {})) {
    if (!content.has(file)) refuse(`The archive states a checksum for ${file.slice(0, 200)}, which is not in it`);
    const algorithm = String(sum?.algorithm ?? '').toUpperCase().replace(/-/g, '');
    if (own(HASHES, algorithm) && crypto.createHash(HASHES[algorithm]).update(content.get(file)).digest('hex') !== String(sum.value).toLowerCase()) {
      refuse(`The checksum of ${file.slice(0, 200)} is wrong: the file was changed after it was packed`);
    }
  }
  // A library is called like its root package; an archive of several roots is called like the project.
  const roots = isObject(meta.index) ? Object.keys(meta.index) : [];
  const name = roots.length === 1 ? roots[0] : project.name;
  const version = versionOf(project.version);
  if (!isName(name)) refuse('The archive states no name');
  if (!version) refuse(`The version "${String(project.version).slice(0, 50)}" is not written as numbers, such as 1.0.0`);
  const uses = (Array.isArray(project.usage) ? project.usage : []).flatMap(item => {
    const used = usageName(item?.resource);
    const constraint = versionOf(item?.versionConstraint);
    return used && isName(used) && constraint ? [{ name: used, version: constraint }] : [];
  });
  const first = isObject(meta.index) && typeof meta.index[name] === 'string' ? meta.index[name] : null;
  paths.sort((a, b) => Number(b === first) - Number(a === first) || (a < b ? -1 : 1));
  return libraryOf({
    name, version, description: typeof project.description === 'string' ? project.description : '', uses,
    files: paths.map(file => ({ path: file, text: content.get(file).toString('utf8').replace(/^\uFEFF/, '') })),
  });
}

// ---- a single text file ------------------------------------------------------------------------------

/** Words, names and braces of the notation; comments and strings are kept apart so that nothing in them counts. */
function tokens(text) {
  const pattern = /\/\/\*[\s\S]*?\*\/|\/\/[^\n]*|\/\*([\s\S]*?)\*\/|"(?:[^"\\]|\\.)*"|'((?:[^'\\]|\\.)*)'|[\p{L}_][\p{L}\p{N}_]*|[^\s]/gu;
  const out = [];
  for (const match of text.matchAll(pattern)) {
    if (match[0].startsWith('//')) continue;
    if (match[1] !== undefined) out.push({ comment: match[1] });
    else if (match[2] !== undefined) out.push({ name: match[2].replace(/\\(.)/g, '$1') });
    else if (/^[\p{L}_]/u.test(match[0])) out.push({ word: match[0], name: match[0] });
    else out.push({ sign: match[0] });
  }
  return out;
}

function unpackText(fileName, text) {
  const list = tokens(text);
  const roots = [];
  let depth = 0;
  let open = null;
  for (let i = 0; i < list.length; i++) {
    const token = list[i];
    if (token.sign === '{') depth++;
    else if (token.sign === '}') { depth--; if (depth <= 0) open = null; }
    else if (depth === 0 && (token.word === 'package' || token.word === 'namespace')) {
      let at = i + 1;
      if (list[at]?.sign === '<') at += 3;
      if (list[at]?.name === undefined) fail('BAD_REQUEST', 'The root package of the file needs a name');
      open = { name: list[at].name, description: '' };
      roots.push(open);
      i = at;
    } else if (depth === 1 && open && !open.description && token.word === 'doc') {
      const comment = list.slice(i + 1, i + 4).find(item => item.comment !== undefined);
      if (comment) open.description = comment.comment.split('\n').map(line => line.replace(/^\s*\*? ?/, '').trimEnd()).join('\n').trim();
    }
  }
  if (roots.length !== 1) {
    fail('BAD_REQUEST', `${fileName} has ${roots.length ? `${roots.length} root packages` : 'no root package'}: a library file has exactly one, for example "library package Name { … }"`);
  }
  const extension = /\.kerml$/i.test(fileName) ? 'kerml' : 'sysml';
  return libraryOf({ name: roots[0].name, version: '1.0.0', description: roots[0].description, uses: [], files: [{ path: `${safeName(roots[0].name)}.${extension}`, text }] });
}

// ---- the shelf ---------------------------------------------------------------------------------------

/**
 * `defaultFolder` is made when the first library is saved; a chosen folder is never made (a share that is away must be
 * said, not replaced by an empty folder). `pick`: the native folder dialog; without it `folder` takes a path.
 */
function createLibraryShelf({ dataDir, defaultFolder, pick = null, log = () => {} }) {
  const settingsFile = path.join(dataDir, 'library-shelf.json');
  const cache = new Map();
  let queue = Promise.resolve();

  const chosen = () => {
    try {
      const { folder } = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      return typeof folder === 'string' && path.isAbsolute(folder) ? folder : null;
    } catch {
      return null;
    }
  };
  const folderNow = () => chosen() ?? defaultFolder;

  /** Written beside the target and renamed, so that nobody reads half a file. */
  function writeAtomic(file, bytes) {
    const temporary = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temporary, bytes);
      fs.renameSync(temporary, file);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      throw error;
    }
  }

  const unreachable = (folder, error) => fail('IO_ERROR', `The library folder ${folder} cannot be reached (${error.code ?? error.message}). Connect the drive or share, or choose another folder.`);

  async function scan() {
    const folder = folderNow();
    let names;
    try {
      names = fs.readdirSync(folder);
    } catch (error) {
      if (error.code === 'ENOENT' && !chosen()) return { folder, found: [], problems: [] };
      return unreachable(folder, error);
    }
    const found = [];
    const problems = [];
    for (const file of names.filter(name => /\.kpar$/i.test(name)).sort()) {
      const full = path.join(folder, file);
      try {
        const stat = fs.statSync(full);
        const key = `${stat.mtimeMs}:${stat.size}`;
        let entry = cache.get(full);
        if (entry?.key !== key) {
          if (stat.size > MAX_BYTES) fail('TOO_LARGE', 'The archive is larger than 32 MB');
          const { files, ...about } = await unpackArchive(fs.readFileSync(full));
          entry = { key, about: { ...about, saved: stat.mtime.toISOString() } };
          cache.set(full, entry);
        }
        const twice = found.find(item => item.about.name === entry.about.name && item.about.version === entry.about.version);
        if (twice) problems.push({ file, message: `The same version of ${entry.about.name} is already in ${path.basename(twice.file)}` });
        else found.push({ file: full, about: entry.about });
      } catch (error) {
        problems.push({ file, message: error.message });
      }
    }
    found.sort((a, b) => a.about.name.localeCompare(b.about.name) || compareVersions(b.about.version, a.about.version));
    return { folder, found, problems };
  }

  async function entryOf(name, version) {
    const { found } = await scan();
    const entry = found.find(item => item.about.name === name && item.about.version === version);
    if (!entry) fail('NOT_FOUND', `The shelf has no ${name} ${version}`);
    return entry;
  }

  const actions = {
    async list() {
      const { folder, found, problems } = await scan();
      return { folder, libraries: found.map(item => item.about), problems };
    },
    async read({ name, version }) {
      const { file } = await entryOf(name, version);
      return { library: await unpackArchive(fs.readFileSync(file)) };
    },
    async save({ library, replace }) {
      const wanted = libraryOf(library);
      const bytes = await pack(wanted);
      const { folder, found } = await scan();
      const present = found.find(item => item.about.name === wanted.name && item.about.version === wanted.version);
      if (present && replace !== true) fail('EXISTS', `${wanted.name} ${wanted.version} is already on the shelf`);
      if (!chosen()) fs.mkdirSync(folder, { recursive: true });
      let file = present?.file;
      if (!file) {
        // Names that differ only in case, or a foreign file of this name, must not be overwritten.
        const taken = new Set(fs.readdirSync(folder).map(item => item.toLowerCase()));
        const stem = `${safeName(wanted.name)}-${wanted.version}`;
        let candidate = `${stem}.kpar`;
        for (let i = 2; taken.has(candidate.toLowerCase()); i++) candidate = `${stem}~${i}.kpar`;
        file = path.join(folder, candidate);
      }
      writeAtomic(file, bytes);
      cache.delete(file);
      return {};
    },
    async remove({ name, version }) {
      const { file } = await entryOf(name, version);
      fs.rmSync(file);
      cache.delete(file);
      return {};
    },
    async pack({ library }) {
      const wanted = libraryOf(library);
      return { fileName: `${safeName(wanted.name)}-${wanted.version}.kpar`, base64: (await pack(wanted)).toString('base64') };
    },
    async unpack({ fileName, base64 }) {
      if (typeof fileName !== 'string' || typeof base64 !== 'string') bad('No file given');
      if (base64.length > MAX_BYTES * 1.4) fail('TOO_LARGE', 'The file is larger than 32 MB');
      const bytes = Buffer.from(base64, 'base64');
      if (/\.kpar$/i.test(fileName)) return { library: await unpackArchive(bytes) };
      if (!/\.(sysml|kerml)$/i.test(fileName)) bad('Only .kpar, .sysml and .kerml files are libraries');
      return { library: unpackText(path.basename(fileName), bytes.toString('utf8').replace(/^\uFEFF/, '')) };
    },
    async folder({ path: wanted }) {
      let next = wanted;
      if (pick) {
        next = await pick(folderNow());
        if (!next) fail('CANCELLED', 'No folder was chosen');
      }
      if (typeof next !== 'string' || next.length > 4000 || UNPRINTABLE.test(next) || !path.isAbsolute(next)) bad('Give the full path of a folder');
      if (path.resolve(next) !== path.resolve(defaultFolder)) {
        let stat;
        try { stat = fs.statSync(next); } catch (error) { unreachable(next, error); }
        if (!stat.isDirectory()) bad(`${next} is not a folder`);
      }
      fs.mkdirSync(dataDir, { recursive: true });
      writeAtomic(settingsFile, JSON.stringify(path.resolve(next) === path.resolve(defaultFolder) ? {} : { folder: path.resolve(next) }));
      cache.clear();
      return { folder: folderNow() };
    },
  };

  async function answer(payload) {
    try {
      const action = isObject(payload) && own(actions, payload.action) ? actions[payload.action] : null;
      if (!action) bad('Unknown action');
      return { ok: true, ...await action(payload) };
    } catch (error) {
      if (error instanceof Refusal) return { ok: false, code: error.code, message: error.message, folder: folderNow() };
      log(`Library shelf: ${error.stack ?? error}`);
      return { ok: false, code: 'IO_ERROR', message: `The library folder cannot be used: ${error.message}`, folder: folderNow() };
    }
  }

  return {
    /** One request after the other: two saves must not both see that a version is free. */
    request(payload) {
      const next = queue.then(() => answer(payload));
      queue = next;
      return next;
    },
  };
}

module.exports = { createLibraryShelf };
