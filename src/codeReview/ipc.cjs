/** IPC of the code review in Visual Studio Code: ADIA's own pages only, for a role that may verify generated code. */
const path = require('path');
const { createCodeReview } = require('./host.cjs');
const { isTrustedPage } = require('../sysmlv2Kernel/ipc.cjs');

/** `appDir` is the folder of the main process (`src` or `dist-electron`). `authorize` answers null, or the reason of a refusal. */
function registerCodeReviewIpc({ ipcMain, app, appDir, authorize, env = process.env, createReview = createCodeReview }) {
  let review = null;
  ipcMain.handle('code-review', async (event, payload) => {
    const url = event.senderFrame ? event.senderFrame.url : '';
    if (!isTrustedPage(url, { appDir, isPackaged: app.isPackaged, devServerUrl: env.ADIA_DEV_SERVER_URL })) {
      throw new Error('Reviewing code is not allowed from this page');
    }
    const reason = await authorize();
    if (reason) return { ok: false, code: 'NOT_ALLOWED', message: reason };
    review ??= createReview({ folder: path.join(app.getPath('documents'), 'ADIA', 'Code Review'), dataDir: app.getPath('userData') });
    return review.request(payload);
  });
}

module.exports = { registerCodeReviewIpc };
