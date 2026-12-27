/** IPC of the SysML v2 kernel: one host (one Java process) shared by all windows of the application. */
const path = require('path');
const { fileURLToPath } = require('url');
const { createKernelHost } = require('./kernelProcess.cjs');

/** Only ADIA's own pages: the built `dist` folder, or the development server when not packaged. */
function isTrustedPage(url, { appDir, isPackaged, devServerUrl }) {
  try {
    const page = new URL(url);
    if (page.protocol === 'file:') {
      const relative = path.relative(path.join(appDir, '..', 'dist'), fileURLToPath(page));
      return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
    }
    if (isPackaged) return false;
    const allowed = ['http://localhost:3000', 'http://127.0.0.1:3000'];
    if (devServerUrl) allowed.push(new URL(devServerUrl).origin);
    return allowed.includes(page.origin);
  } catch {
    return false;
  }
}

/** `appDir` is the folder of the main process (`src` or `dist-electron`). */
function registerSysmlv2Ipc({ ipcMain, app, appDir, env = process.env, createHost = createKernelHost }) {
  let host = null;
  const kernel = event => {
    const url = event.senderFrame ? event.senderFrame.url : '';
    if (!isTrustedPage(url, { appDir, isPackaged: app.isPackaged, devServerUrl: env.ADIA_DEV_SERVER_URL })) {
      throw new Error('SysML v2 kernel access is not allowed from this page');
    }
    host ??= createHost({
      appRoot: path.join(appDir, '..'),
      resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
      dataDir: path.join(app.getPath('userData'), 'sysmlv2'),
      log: message => console.warn(message),
    });
    return host;
  };
  ipcMain.handle('sysmlv2:request', (event, payload) => kernel(event).request(payload || {}));
  ipcMain.handle('sysmlv2:status', (event, options) => kernel(event).status({ retry: options?.retry === true }));
  app.on('will-quit', () => host?.stop());
}

module.exports = { registerSysmlv2Ipc, isTrustedPage };
