/**
 * IPC of the design link: one tool host for all windows. Questions to the user are native dialogs of the main process,
 * so no page can answer them.
 */
const path = require('path');
const { createToolLink } = require('./toolLink.cjs');
const { isTrustedPage } = require('../sysmlv2Kernel/ipc.cjs');

const FILE_TYPE_NAMES = { '.sldprt': 'SolidWorks', '.sldasm': 'SolidWorks', '.m': 'MATLAB', '.slx': 'MATLAB', '.mdl': 'MATLAB', '.fcstd': 'FreeCAD', '.cadjson': 'BasicCAD' };

/** `appDir` is the folder of the main process (`src` or `dist-electron`). */
function registerToolLinkIpc({ ipcMain, app, appDir, dialog, BrowserWindow, env = process.env, createLink = createToolLink }) {
  let link = null;
  let sender = null;
  let questions = Promise.resolve();
  const windowOf = () => (sender && BrowserWindow ? BrowserWindow.fromWebContents(sender) : null);
  const show = (method, options) => {
    const window = windowOf();
    return window ? dialog[method](window, options) : dialog[method](options);
  };

  /** One question at a time; the default button and Escape are the safe answer. */
  const confirm = ({ title, message, detail }) => {
    const answer = questions.then(async () => {
      const { response } = await show('showMessageBox', {
        type: 'warning', buttons: ['Cancel', 'Allow'], defaultId: 0, cancelId: 0, noLink: true, title, message, detail,
      });
      return response === 1;
    });
    questions = answer.catch(() => {});
    return answer;
  };

  const pick = async ({ title, fileTypes }) => {
    const filters = fileTypes.length
      ? [{ name: FILE_TYPE_NAMES[fileTypes[0]] ?? 'Design files', extensions: fileTypes.map(t => t.slice(1)) }]
      : [{ name: 'All files', extensions: ['*'] }];
    const result = await show('showOpenDialog', { title, properties: ['openFile'], filters });
    return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
  };

  ipcMain.handle('sysmlv2:tools', (event, payload) => {
    const url = event.senderFrame ? event.senderFrame.url : '';
    if (!isTrustedPage(url, { appDir, isPackaged: app.isPackaged, devServerUrl: env.ADIA_DEV_SERVER_URL })) {
      throw new Error('Design tool access is not allowed from this page');
    }
    sender = event.sender;
    link ??= createLink({
      dataDir: path.join(app.getPath('userData'), 'sysmlv2'),
      // Outside the asar when packaged (forge.config.cjs): another program has to read the scripts.
      scriptsDir: app.isPackaged ? path.join(process.resourcesPath, 'adapters') : path.join(appDir, '..', 'src', 'toolLink', 'adapters'),
      env,
      platform: process.platform,
      confirm,
      pick,
      log: message => console.warn(message),
    });
    return link.request(payload);
  });
  app.on('will-quit', () => { link?.stop(); });
}

module.exports = { registerToolLinkIpc };
