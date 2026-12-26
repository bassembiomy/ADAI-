/** Where the design tools are on this machine. Nothing is started to find a tool (except `reg query` on Windows). */
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');

const BUILT_IN = {
  SolidWorks: { key: 'solidworks', fileTypes: ['.sldprt', '.sldasm'], canChange: true },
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

function powershell(env) {
  const exe = path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return isFile(exe) ? exe : null;
}

const missing = reason => ({ path: null, reason });
const found = file => ({ path: file, reason: null });

/** `{path, reason}` of a built-in tool; a path set by the user wins. */
function findTool(name, { env = process.env, platform = process.platform, userPath, registry = queryRegistry } = {}) {
  if (name === 'SolidWorks') {
    if (platform !== 'win32') return missing('SolidWorks runs on Windows only.');
    const clsid = registry('HKCR\\SldWorks.Application\\CLSID', env);
    if (!clsid || !/^\{[0-9A-Fa-f-]{36}\}$/.test(clsid)) return missing('SolidWorks is not installed (no "SldWorks.Application" in the Windows registry).');
    if (!powershell(env)) return missing('Windows PowerShell was not found.');
    const server = registry(`HKCR\\CLSID\\${clsid}\\LocalServer32`, env);
    return found(server ? server.replace(/^"([^"]+)".*$/, '$1').replace(/\s+\/.*$/, '') : 'SldWorks.Application');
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
