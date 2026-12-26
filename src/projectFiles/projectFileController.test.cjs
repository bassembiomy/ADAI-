'use strict';

const assert = require('assert');
const { createProjectFileController } = require('./projectFileController.cjs');
const path = require('path');

// The controller resolves paths with the host's `path` module. The test used Windows literals (C:\\work\\...),
// which only resolve as absolute paths on Windows; on Linux/macOS path.resolve made them relative to the cwd, so
// the receipt paths differed and the path-traversal cases were not exercised. Build absolute host paths (identical
// strings on Windows).
const TEST_ROOT = process.platform === 'win32' ? 'C:\\' : '/';
const hostPath = (...segments) => path.join(TEST_ROOT, ...segments);

console.log('Running projectFileController tests...');

(async () => {
  const handlers = {};
  const mockIpcMain = {
    handle: (channel, handler) => {
      handlers[channel] = handler;
    },
  };

  let dialogOpenResult = { canceled: true, filePaths: [] };
  let dialogSaveResult = { canceled: true, filePath: '' };

  const mockDialog = {
    showOpenDialog: async () => dialogOpenResult,
    showSaveDialog: async () => dialogSaveResult,
  };

  const fileStore = new Map();
  const mockReadProjectFile = (filePath, options) => {
    if (!fileStore.has(filePath)) {
      throw new Error(`File not found: ${filePath}`);
    }
    return { filePath, data: fileStore.get(filePath) };
  };

  const mockWriteProjectFile = (filePath, data) => {
    const norm = filePath.endsWith('.adia') ? filePath : `${filePath}.adia`;
    fileStore.set(norm, data);
    return norm;
  };

  let tokenCount = 0;
  const mockRandomUUID = () => `token-${++tokenCount}`;

  const sentMessages = [];
  const mockWindow = {
    webContents: {
      send: (channel, payload) => {
        sentMessages.push([channel, payload]);
      },
    },
  };

  const mockDisk = new Map();
  const mockFs = {
    writeFileSync: (p, content) => mockDisk.set(p, content),
    readFileSync: (p) => {
      if (!mockDisk.has(p)) throw new Error(`File not found: ${p}`);
      return mockDisk.get(p);
    },
    existsSync: (p) => mockDisk.has(p),
    renameSync: (oldP, newP) => {
      if (!mockDisk.has(oldP)) throw new Error(`File not found: ${oldP}`);
      mockDisk.set(newP, mockDisk.get(oldP));
      mockDisk.delete(oldP);
    },
    statSync: (p) => {
      if (!mockDisk.has(p)) throw new Error(`File not found: ${p}`);
      return { size: Buffer.byteLength(mockDisk.get(p)) };
    },
  };

  const controller = createProjectFileController({
    ipcMain: mockIpcMain,
    dialog: mockDialog,
    readProjectFile: mockReadProjectFile,
    writeProjectFile: mockWriteProjectFile,
    randomUUID: mockRandomUUID,
    fsImpl: mockFs,
    snapshotBaseDir: hostPath('work'),
  });

  controller.registerIpc();
  controller.setWindow(mockWindow);

  // 1. Initial state
  assert.strictEqual(controller.getActivePath(), null);

  // 2. Open dialog cancellation
  dialogOpenResult = { canceled: true, filePaths: [] };
  assert.deepStrictEqual(await handlers['project-open-dialog'](), { status: 'cancelled' });

  // 3. Open dialog success
  fileStore.set(hostPath('work', 'Pump.adia'), { version: '1.0' });
  dialogOpenResult = { canceled: false, filePaths: [hostPath('work', 'Pump.adia')] };
  const openRes = await handlers['project-open-dialog']();
  assert.strictEqual(openRes.status, 'opened');
  assert.strictEqual(openRes.filePath, hostPath('work', 'Pump.adia'));
  assert.strictEqual(openRes.token, 'token-1');

  // Active path is NOT set on read, only on accept-open or save
  assert.strictEqual(controller.getActivePath(), null);

  // 4. Accept open token handshake
  const acceptRes1 = await handlers['project-accept-open']({}, { token: 'token-1' });
  assert.deepStrictEqual(acceptRes1, { accepted: true });
  assert.strictEqual(controller.getActivePath(), hostPath('work', 'Pump.adia'));

  // Stale token reject
  const acceptRes2 = await handlers['project-accept-open']({}, { token: 'token-1' });
  assert.deepStrictEqual(acceptRes2, { accepted: false });

  // 5. Save with active path (skips dialog)
  const saveRes1 = await handlers['project-save']({}, { version: '1.0', name: 'Saved' });
  assert.strictEqual(saveRes1.status, 'saved');
  assert.strictEqual(saveRes1.filePath, hostPath('work', 'Pump.adia'));

  // 6. Save As (triggers dialog)
  dialogSaveResult = { canceled: false, filePath: hostPath('work', 'PumpNew.adia') };
  const saveAsRes = await handlers['project-save-as']({}, { version: '1.0', name: 'SaveAs' });
  assert.strictEqual(saveAsRes.status, 'saved');
  assert.strictEqual(saveAsRes.filePath, hostPath('work', 'PumpNew.adia'));
  assert.strictEqual(controller.getActivePath(), hostPath('work', 'PumpNew.adia'));

  // 6b. Save As to another folder takes the attachments along; a problem is reported and the project is saved
  {
    const fs = require('fs');
    const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'adia-save-as-'));
    const attachment = path.join(root, 'a', 'attachments', 'R', 'x.pdf');
    fs.mkdirSync(path.dirname(attachment), { recursive: true }); fs.writeFileSync(attachment, '%PDF-1.4');
    const own = createProjectFileController({
      ipcMain: mockIpcMain, dialog: mockDialog, readProjectFile: mockReadProjectFile, writeProjectFile: mockWriteProjectFile,
    });
    const data = { requirements: [{ attachments: [{ relPath: 'attachments/R/x.pdf' }] }] };
    dialogSaveResult = { canceled: false, filePath: path.join(root, 'a', 'm.adia') };
    assert.strictEqual((await own.save(data, true)).attachmentProblems, undefined);
    dialogSaveResult = { canceled: false, filePath: path.join(root, 'b', 'm.adia') };
    assert.strictEqual((await own.save(data, true)).attachmentProblems, undefined);
    assert.ok(fs.existsSync(path.join(root, 'b', 'attachments', 'R', 'x.pdf')));
    fs.rmSync(path.join(root, 'b', 'attachments'), { recursive: true });
    dialogSaveResult = { canceled: false, filePath: path.join(root, 'c', 'm.adia') };
    const missing = await own.save(data, true);
    assert.strictEqual(missing.status, 'saved');
    assert.deepStrictEqual(missing.attachmentProblems.map((p) => p.relPath), ['attachments/R/x.pdf']);
    fs.rmSync(root, { recursive: true, force: true });
  }

  // 7. Save As cancellation preserves active path
  dialogSaveResult = { canceled: true, filePath: '' };
  const saveAsCancelRes = await handlers['project-save-as']({}, { version: '1.0', name: 'Cancel' });
  assert.strictEqual(saveAsCancelRes.status, 'cancelled');
  assert.strictEqual(controller.getActivePath(), hostPath('work', 'PumpNew.adia'));

  // 8. openExternal sends project-open-requested
  fileStore.set(hostPath('work', 'External.adia'), { version: '1.0', name: 'Ext' });
  controller.openExternal(hostPath('work', 'External.adia'), mockWindow);

  const request = sentMessages.find(([ch]) => ch === 'project-open-requested')[1];
  assert.strictEqual(request.token, 'token-2');
  assert.strictEqual(request.filePath, hostPath('work', 'External.adia'));
  assert.deepStrictEqual(request.data, { version: '1.0', name: 'Ext' });

  // Accept external open token
  const acceptExt = await handlers['project-accept-open']({}, { token: 'token-2' });
  assert.deepStrictEqual(acceptExt, { accepted: true });
  assert.strictEqual(controller.getActivePath(), hostPath('work', 'External.adia'));

  // 9. Snapshot save and reload via IPC
  assert(typeof handlers['project-save-snapshot'] === 'function', 'project-save-snapshot handler must be registered');
  assert(typeof handlers['project-reload-snapshot'] === 'function', 'project-reload-snapshot handler must be registered');

  const sampleSnapshot = {
    projectId: 'test_p1',
    revision: 3,
    nodes: [{ id: 'n1', type: 'block', position: { x: 0, y: 0 }, data: { blockId: 'STEP' } }],
    edges: []
  };

  const receipt = await handlers['project-save-snapshot']({}, sampleSnapshot, {
    targetPath: hostPath('work', 'snapshot_test.adia'),
    allowedBaseDir: hostPath('work')
  });

  assert.strictEqual(receipt.filePath, hostPath('work', 'snapshot_test.adia'));
  assert(receipt.contentHash && receipt.contentHash.length === 64, 'contentHash must be a 64-char sha256 hex string');
  assert(receipt.modelFingerprint && receipt.modelFingerprint.length === 64, 'modelFingerprint must be a 64-char sha256 hex string');
  assert.strictEqual(receipt.revision, 3);

  const legacyReceipt = await controller.saveSnapshot(sampleSnapshot, {
    targetPath: hostPath('work', 'legacy_snapshot.json')
  });
  assert.strictEqual(legacyReceipt.filePath, hostPath('work', 'legacy_snapshot.adia'));
  assert.strictEqual((await controller.reloadSnapshot(legacyReceipt)).revision, 3);

  // Reload snapshot
  const reloaded = await handlers['project-reload-snapshot']({}, receipt, {
    allowedBaseDir: hostPath('work')
  });
  assert.strictEqual(reloaded.projectId, 'test_p1');
  assert.strictEqual(reloaded.revision, 3);
  assert.strictEqual(reloaded.nodes.length, 1);
  assert.strictEqual(reloaded.stateHash, receipt.modelFingerprint);

  // Path traversal detection on save
  await assert.rejects(
    async () => {
      await handlers['project-save-snapshot']({}, sampleSnapshot, {
        targetPath: hostPath('other', 'forbidden.adia'),
        allowedBaseDir: hostPath('work')
      });
    },
    /PATH_TRAVERSAL_DETECTED/
  );

  // Renderer cannot enlarge the trusted main-process snapshot boundary.
  await assert.rejects(
    async () => {
      await handlers['project-save-snapshot']({}, sampleSnapshot, {
        targetPath: hostPath('other', 'renderer_escape.adia'),
        allowedBaseDir: TEST_ROOT
      });
    },
    /PATH_TRAVERSAL_DETECTED/
  );

  // Prefix siblings are not children (C:\\work-evil must not pass C:\\work).
  await assert.rejects(
    async () => {
      await handlers['project-save-snapshot']({}, sampleSnapshot, {
        targetPath: hostPath('work-evil', 'prefix_escape.adia')
      });
    },
    /PATH_TRAVERSAL_DETECTED/
  );

  console.log('All projectFileController tests PASSED successfully.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
