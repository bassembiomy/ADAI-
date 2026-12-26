/** IPC of the library shelf. The folder is chosen with the native dialog only: a page cannot name one. */
const path = require('path');
const { createLibraryShelf } = require('./shelf.cjs');
const { isTrustedPage } = require('../sysmlv2Kernel/ipc.cjs');

/** `appDir` is the folder of the main process (`src` or `dist-electron`). */
function registerLibraryShelfIpc({ ipcMain, app, appDir, dialog, BrowserWindow, env = process.env, createShelf = createLibraryShelf }) {
  let shelf = null;
  let sender = null;
  const pick = async current => {
    const window = sender && BrowserWindow ? BrowserWindow.fromWebContents(sender) : null;
    const options = { title: 'Choose the folder of your libraries', defaultPath: current, properties: ['openDirectory', 'createDirectory'] };
    const result = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
    return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
  };
  ipcMain.handle('sysmlv2:libraries', (event, payload) => {
    const url = event.senderFrame ? event.senderFrame.url : '';
    if (!isTrustedPage(url, { appDir, isPackaged: app.isPackaged, devServerUrl: env.ADIA_DEV_SERVER_URL })) {
      throw new Error('Library access is not allowed from this page');
    }
    sender = event.sender;
    shelf ??= createShelf({
      dataDir: path.join(app.getPath('userData'), 'sysmlv2'),
      defaultFolder: path.join(app.getPath('documents'), 'ADIA Libraries'),
      pick,
      log: message => console.warn(message),
    });
    return shelf.request(payload);
  });
}

module.exports = { registerLibraryShelfIpc };
