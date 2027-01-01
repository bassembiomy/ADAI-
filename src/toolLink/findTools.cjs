/** Where the design tools are on this machine. Nothing is started to find a tool (except `reg query` on Windows). */
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');

const BUILT_IN = {
  // `registered`: the Windows registry of the tool says where it is; no path can be set.
  SolidWorks: { key: 'solidworks', fileTypes: ['.sldprt', '.sldasm'], canChange: true, registered: 'SldWorks.Application' },
  'CATIA V5': { key: 'catia', fileTypes: ['.catpart', '.catproduct'], canChange: true, registered: 'CATIA.Application' },
  Altium: { key: 'altium', fileTypes: ['.pcbdoc'], canChange: false },
  // Read by ADIA itself: nothing is installed or started.
  'C source code': { key: 'csource', fileTypes: ['.c', '.h'], canChange: false, internal: true },
  MATLAB: { key: 'matlab', fileTypes: ['.m', '.slx', '.mdl'], canChange: false },
  'GNU Octave': { key: 'octave', fileTypes: ['.m'], canChange: false },
  FreeCAD: { key: 'freecad', fileTypes: ['.fcstd'], canChange: true },
  // A web page: `path` is the browser that opens it. Its files have no place for requirement results.
  BasicCAD: { key: 'basiccad', fileTypes: ['.cadjson'], canChange: true, keepsResults: false },
};

const paths = platform => (platform === 'win32' ? path.win32 : path.posix);
const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };

function onPath(names, { env, platform }) {
  const p = paths(platform);
  for (const dir of (env.PATH || env.Path || '').split(p.delimiter)) {
    // Relative entries would resolve against the working directory.
    if (!dir || !p.isAbsolute(dir)) continue;
    for (const name of names) {
      const candidate = p.join(dir, platform === 'win32' ? `${name}.exe` : name);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

/** Sub-folders of `root` that match, newest version first. */
function versions(root, pattern) {
  try {
    return fs.readdirSync(root).filter(name => pattern.test(name)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map(name => path.join(root, name));
  } catch {
    return [];
  }
}

function queryRegistry(key, env) {
  const exe = path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'reg.exe');
  try {
    const out = childProcess.execFileSync(exe, ['query', key, '/ve'], { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const match = /REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(out);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/** The builds the Altium installers record: `[{ProgramsInstallPath, Version, Installed}]`. */
function queryAltiumBuilds(env) {
  const exe = path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'reg.exe');
  let out;
  try {
    out = childProcess.execFileSync(exe, ['query', 'HKLM\\SOFTWARE\\Altium\\Builds', '/s', '/reg:64'], { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return [];
  }
  const builds = [];
  for (const line of out.split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) builds.push({});
    const match = /^\s+(ProgramsInstallPath|Version|Installed)\s+REG_\w+\s+(.*?)\s*$/.exec(line);
    if (match && builds.length) builds[builds.length - 1][match[1]] = match[1] === 'Installed' ? !/^(false|0|0x0)$/i.test(match[2]) : match[2];
  }
  return builds.filter(build => build.ProgramsInstallPath);
}

/** X2.EXE of the installed builds (newest first), else of the usual folders (newest first). */
function altiumPrograms(env, registryValues) {
  const newer = (a, b) => b.localeCompare(a, 'en', { numeric: true });
  const builds = registryValues(env).filter(build => build.Installed !== false && build.ProgramsInstallPath)
    .sort((a, b) => newer(String(a.Version || ''), String(b.Version || '')))
    .map(build => path.join(build.ProgramsInstallPath, 'X2.EXE'));
  const root = path.join(env.ProgramFiles || 'C:\\Program Files', 'Altium');
  const release = folder => (/\d[\d.]*/.exec(path.basename(folder)) || [''])[0];
  const folders = versions(root, /./).sort((a, b) => newer(release(a), release(b))).map(folder => path.join(folder, 'X2.EXE'));
  return [...builds, ...folders];
}

function powershell(env) {
  const exe = path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return isFile(exe) ? exe : null;
}

const missing = reason => ({ path: null, reason });
const found = file => ({ path: file, reason: null });

/** `{path, reason}` of a built-in tool; a path set by the user wins. */
function findTool(name, { env = process.env, platform = process.platform, userPath, registry = queryRegistry, registryValues = queryAltiumBuilds } = {}) {
  const builtIn = Object.prototype.hasOwnProperty.call(BUILT_IN, name) ? BUILT_IN[name] : {};
  if (builtIn.internal) return found('part of ADIA');
  const progId = builtIn.registered;
  if (progId) {
    if (platform !== 'win32') return missing(`${name} runs on Windows only.`);
    const clsid = registry(`HKCR\\${progId}\\CLSID`, env);
    if (!clsid || !/^\{[0-9A-Fa-f-]{36}\}$/.test(clsid)) return missing(`${name} is not installed (no "${progId}" in the Windows registry).`);
    if (!powershell(env)) return missing('Windows PowerShell was not found.');
    const server = registry(`HKCR\\CLSID\\${clsid}\\LocalServer32`, env);
    return found(server ? server.replace(/^"([^"]+)".*$/, '$1').replace(/\s+\/.*$/, '') : progId);
  }
  if (name === 'Altium') {
    if (platform !== 'win32') return missing('Altium Designer runs on Windows only.');
    let program;
    if (userPath) {
      if (!isFile(userPath)) return missing(`The program set for ${name} does not exist: ${userPath}`);
      program = userPath;
    } else program = altiumPrograms(env, registryValues).find(isFile);
    if (!program) return missing('Altium Designer was not found. Install it, or set the path of its program (X2.EXE).');
    return powershell(env) ? found(program) : missing('Windows PowerShell was not found.');
  }
  if (userPath) return isFile(userPath) ? found(userPath) : missing(`The program set for ${name} does not exist: ${userPath}`);
  const programFiles = env.ProgramFiles || 'C:\\Program Files';
  const candidates = [];
  if (name === 'MATLAB') {
    candidates.push(onPath(['matlab'], { env, platform }));
    if (platform === 'win32') candidates.push(...versions(path.join(programFiles, 'MATLAB'), /^R\d{4}[ab]$/).map(d => path.join(d, 'bin', 'matlab.exe')));
    else if (platform === 'darwin') candidates.push(...versions('/Applications', /^MATLAB_R\d{4}[ab]\.app$/).map(d => path.join(d, 'bin', 'matlab')));
    else candidates.push(...versions('/usr/local/MATLAB', /^R\d{4}[ab]$/).map(d => path.join(d, 'bin', 'matlab')));
  } else if (name === 'GNU Octave') {
    candidates.push(onPath(['octave-cli'], { env, platform }));
    if (platform === 'win32') candidates.push(...versions(path.join(programFiles, 'GNU Octave'), /^Octave-/).map(d => path.join(d, 'mingw64', 'bin', 'octave-cli.exe')));
    else if (platform === 'darwin') candidates.push('/opt/homebrew/bin/octave-cli', '/usr/local/bin/octave-cli');
  } else if (name === 'FreeCAD') {
    candidates.push(onPath(['freecadcmd', 'FreeCADCmd'], { env, platform }));
    if (platform === 'win32') candidates.push(...versions(programFiles, /^FreeCAD/).map(d => path.join(d, 'bin', 'freecadcmd.exe')));
    else if (platform === 'darwin') candidates.push('/Applications/FreeCAD.app/Contents/Resources/bin/freecadcmd');
  } else if (name === 'BasicCAD') {
    if (platform === 'win32') {
      for (const root of [programFiles, env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', env.LOCALAPPDATA]) {
        if (root) candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      }
    } else if (platform === 'darwin') {
      candidates.push(...['Google Chrome', 'Microsoft Edge', 'Chromium'].map(app => `/Applications/${app}.app/Contents/MacOS/${app}`));
    } else candidates.push(onPath(['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'], { env, platform }));
    const browser = candidates.find(candidate => candidate && isFile(candidate));
    return browser ? found(browser) : missing('BasicCAD runs in a browser, and neither Chrome nor Edge was found. Install one, or set the path of its program.');
  } else return missing(`Unknown tool ${name}`);
  const file = candidates.find(candidate => candidate && isFile(candidate));
  return file ? found(file) : missing(`${name} was not found. Install it, or set the path of its program.`);
}

module.exports = { BUILT_IN, findTool, powershell };
