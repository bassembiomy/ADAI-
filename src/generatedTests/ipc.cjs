/** IPC of the generated unit tests: ADIA's own pages only, for a role that may verify generated code. */
const path = require('path');
const { createGeneratedTestRunner } = require('./runner.cjs');
const { isTrustedPage } = require('../sysmlv2Kernel/ipc.cjs');

/** `appDir` is the folder of the main process (`src` or `dist-electron`). `authorize` answers null, or the reason of a refusal. */
function registerGeneratedTestsIpc({ ipcMain, app, appDir, authorize, env = process.env, createRunner = createGeneratedTestRunner }) {
  let runner = null;
  ipcMain.handle('generated-tests', async (event, payload) => {
    const url = event.senderFrame ? event.senderFrame.url : '';
    if (!isTrustedPage(url, { appDir, isPackaged: app.isPackaged, devServerUrl: env.ADIA_DEV_SERVER_URL })) {
      throw new Error('Running tests is not allowed from this page');
    }
    if (!payload || payload.action !== 'cancel') {
      const reason = await authorize();
      if (reason) return { ok: false, code: 'NOT_ALLOWED', message: reason };
    }
    runner ??= createRunner({
      repoRoot: app.isPackaged ? undefined : path.join(appDir, '..'),
      resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
      log: message => console.warn(message),
    });
    return runner.request(payload);
  });
  app.on('will-quit', () => runner?.stop());
}

module.exports = { registerGeneratedTestsIpc };
