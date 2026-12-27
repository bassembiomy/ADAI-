'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('./requirementAttachments.cjs');

console.log('Running requirementAttachments tests...');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adia-att-'));
const proj = path.join(dir, 'p', 'm.adia');
fs.mkdirSync(path.dirname(proj), { recursive: true });
const pdf = path.join(dir, 'spec.pdf'); fs.writeFileSync(pdf, '%PDF-1.4\nbody');
const docx = path.join(dir, 'spec.docx'); fs.writeFileSync(docx, Buffer.from([0x50, 0x4b, 3, 4, 0, 0]));
const doc = path.join(dir, 'old.doc'); fs.writeFileSync(doc, Buffer.from('d0cf11e0a1b11ae100', 'hex'));
const fake = path.join(dir, 'fake.pdf'); fs.writeFileSync(fake, 'MZ not a pdf');
const exe = path.join(dir, 'evil.exe'); fs.writeFileSync(exe, '%PDF-1.4');

// accepts real files and records a project-relative path
for (const [file, kind] of [[pdf, 'pdf'], [docx, 'docx'], [doc, 'doc']]) {
  const r = A.copyIntoProject({ projectFilePath: proj, reqId: 'REQ-1', sourcePath: file });
  assert.strictEqual(r.kind, kind);
  assert.ok(r.relPath.startsWith('attachments/REQ-1/'));
  assert.ok(fs.existsSync(A.resolveAttachment(proj, r.relPath)));
}
// rejects wrong content, wrong extension, unsaved project, oversize
assert.throws(() => A.copyIntoProject({ projectFilePath: proj, reqId: 'R', sourcePath: fake }), /does not match/);
assert.throws(() => A.copyIntoProject({ projectFilePath: proj, reqId: 'R', sourcePath: exe }), /Only PDF/);
assert.throws(() => A.copyIntoProject({ projectFilePath: '', reqId: 'R', sourcePath: pdf }), /Save the project/);
const big = path.join(dir, 'big.pdf'); fs.writeFileSync(big, '%PDF'); fs.truncateSync(big, A.MAX_ATTACHMENT_BYTES + 1);
assert.throws(() => A.copyIntoProject({ projectFilePath: proj, reqId: 'R', sourcePath: big }), /25 MB/);
// a hostile requirement id cannot leave the attachments folder
const hostile = A.copyIntoProject({ projectFilePath: proj, reqId: '../../x', sourcePath: pdf });
assert.ok(A.resolveAttachment(proj, hostile.relPath));
assert.ok(!hostile.relPath.includes('..'));
// path validation
for (const bad of ['../a.pdf', 'attachments/../../a.pdf', '/etc/a.pdf', 'C:/a.pdf', 'attachments/r/a.exe', 'other/r/a.pdf', 'attachments/a.pdf', '', null]) {
  assert.strictEqual(A.validateRelPath(bad), false, String(bad));
  assert.strictEqual(A.resolveAttachment(proj, bad), null, String(bad));
}
assert.strictEqual(A.validateRelPath('attachments/REQ-1/a.PDF'), true);
// load-time sanitizer
const kept = A.sanitizeAttachments([
  { id: '1', name: 'ok.pdf', relPath: 'attachments/R/ok.pdf', kind: 'pdf', sizeBytes: 3 },
  { id: '2', name: 'x', relPath: '../x.pdf' }, { id: '3', name: 'x', relPath: 'attachments/R/x.exe' }, null, 'junk',
]);
assert.deepStrictEqual(kept.map(k => k.id), ['1']);
// file url
const url = A.attachmentFileUrl(proj, 'attachments/REQ-1/spec.pdf');
assert.ok(/^file:\/\/\//.test(url) && url.endsWith('/attachments/REQ-1/spec.pdf'), url);
assert.strictEqual(A.attachmentFileUrl(proj, '../x.pdf'), null);
assert.strictEqual(A.sanitizeFileName('../../a b.pdf'), 'a_b.pdf');
// unsaved project: reference in place, copy nothing
{
  const r = A.pickAttachment({ projectFilePath: '', reqId: 'REQ-9', sourcePath: pdf });
  assert.strictEqual(r.absPath, path.resolve(pdf));
  assert.strictEqual(r.relPath, undefined);
  assert.strictEqual(r.kind, 'pdf');
  assert.ok(!fs.existsSync(path.join(dir, 'attachments')));
  assert.throws(() => A.pickAttachment({ projectFilePath: null, reqId: 'R', sourcePath: fake }), /does not match/);
  assert.throws(() => A.pickAttachment({ projectFilePath: null, reqId: 'R', sourcePath: exe }), /Only PDF/);
  const saved = A.pickAttachment({ projectFilePath: proj, reqId: 'REQ-9', sourcePath: pdf });
  assert.ok(saved.relPath.startsWith('attachments/REQ-9/') && saved.absPath === undefined);
  assert.ok(fs.existsSync(A.resolveAttachment(proj, saved.relPath)));
  // open targets
  assert.strictEqual(A.resolveOpenTarget({ absPath: pdf }), path.resolve(pdf));
  assert.strictEqual(A.resolveOpenTarget({ projectFilePath: proj, relPath: saved.relPath }), A.resolveAttachment(proj, saved.relPath));
  assert.strictEqual(A.resolveOpenTarget({ absPath: 'rel/spec.pdf' }), null);
  assert.strictEqual(A.resolveOpenTarget({ absPath: exe }), null);
  assert.strictEqual(A.resolveOpenTarget({ absPath: path.join(dir, 'missing.pdf') }), null);
  assert.strictEqual(A.resolveOpenTarget({ absPath: fake }), null);
  assert.strictEqual(A.resolveOpenTarget({}), null);
  const abs = A.sanitizeAttachments([
    { id: '1', name: 'a.pdf', absPath: pdf, kind: 'pdf', sizeBytes: 3 },
    { id: '2', name: 'b.pdf', absPath: 'rel/x.pdf' },
    { id: '3', name: 'c.exe', absPath: path.join(dir, 'c.exe') },
  ]);
  assert.deepStrictEqual(abs.map(k => k.id), ['1']);
  assert.strictEqual(abs[0].absPath, pdf);
}
// a link at attachments/ or attachments/<req> never leads out of the project (junctions need no rights on Windows)
for (const at of [['attachments'], ['attachments', 'REQ-L']]) {
  const root = fs.mkdtempSync(path.join(dir, 'link-'));
  const outside = path.join(root, 'outside'); fs.mkdirSync(path.join(outside, 'REQ-L'), { recursive: true });
  const linkProject = path.join(root, 'p', 'm.adia');
  const link = path.join(root, 'p', ...at);
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(outside, link, 'junction');
  assert.throws(() => A.copyIntoProject({ projectFilePath: linkProject, reqId: 'REQ-L', sourcePath: pdf }), /Invalid attachment location/);
  assert.deepStrictEqual(fs.readdirSync(outside), ['REQ-L']);
  assert.deepStrictEqual(fs.readdirSync(path.join(outside, 'REQ-L')), []);
  fs.copyFileSync(pdf, path.join(outside, 'REQ-L', 'spec.pdf')); fs.copyFileSync(pdf, path.join(outside, 'spec.pdf'));
  assert.strictEqual(A.resolveOpenTarget({ projectFilePath: linkProject, relPath: 'attachments/REQ-L/spec.pdf' }), null);
}
// a project folder that is itself reached through a link still works
{
  const root = fs.mkdtempSync(path.join(dir, 'linked-project-'));
  fs.mkdirSync(path.join(root, 'real')); fs.symlinkSync(path.join(root, 'real'), path.join(root, 'alias'), 'junction');
  const aliasProject = path.join(root, 'alias', 'm.adia');
  const r = A.copyIntoProject({ projectFilePath: aliasProject, reqId: 'R', sourcePath: pdf });
  assert.ok(A.resolveOpenTarget({ projectFilePath: aliasProject, relPath: r.relPath }));
}
// Save As to another folder takes the referenced attachments along
{
  const root = fs.mkdtempSync(path.join(dir, 'save-as-'));
  const from = path.join(root, 'a', 'm.adia'); const to = path.join(root, 'b', 'n.adia');
  const kept1 = A.copyIntoProject({ projectFilePath: from, reqId: 'R1', sourcePath: pdf });
  const kept2 = A.copyIntoProject({ projectFilePath: from, reqId: 'R2', sourcePath: docx });
  const unused = A.copyIntoProject({ projectFilePath: from, reqId: 'R3', sourcePath: pdf });
  const data = { repo: [{ attachments: [kept1] }], blocks: [{ attachedFiles: [kept2, { relPath: '../../x.pdf' }] }] };
  const copy = () => A.copyAttachmentsToProject({ fromProjectFile: from, toProjectFile: to, data });
  assert.deepStrictEqual(copy(), []);
  assert.ok(A.resolveOpenTarget({ projectFilePath: to, relPath: kept1.relPath }));
  assert.ok(fs.existsSync(path.join(root, 'b', kept1.relPath)) && fs.existsSync(path.join(root, 'b', kept2.relPath)));
  assert.ok(!fs.existsSync(path.join(root, 'b', unused.relPath)));
  assert.deepStrictEqual(copy(), []);
  // a different file at the destination stays as it is and is reported
  fs.writeFileSync(path.join(root, 'b', kept1.relPath), '%PDF other');
  assert.deepStrictEqual(copy().map(p => p.relPath), [kept1.relPath]);
  assert.strictEqual(fs.readFileSync(path.join(root, 'b', kept1.relPath), 'utf8'), '%PDF other');
  // a missing source is reported, the others are still copied
  fs.rmSync(path.join(root, 'a', kept1.relPath)); fs.rmSync(path.join(root, 'b'), { recursive: true });
  assert.deepStrictEqual(copy().map(p => p.relPath), [kept1.relPath]);
  assert.ok(fs.existsSync(path.join(root, 'b', kept2.relPath)));
  // same folder or first save: nothing to do
  assert.deepStrictEqual(A.copyAttachmentsToProject({ fromProjectFile: from, toProjectFile: path.join(root, 'a', 'z.adia'), data }), []);
  assert.deepStrictEqual(A.copyAttachmentsToProject({ fromProjectFile: null, toProjectFile: to, data }), []);
}
fs.rmSync(dir, { recursive: true, force: true });
// network (UNC) paths are never opened or kept
assert.strictEqual(A.resolveOpenTarget({ absPath: '\\\\evil\\share\\a.pdf' }), null);
assert.strictEqual(A.resolveOpenTarget({ absPath: '//evil/share/a.pdf' }), null);
assert.deepStrictEqual(A.sanitizeAttachments([{ id: 'u', name: 'a.pdf', absPath: '\\\\evil\\share\\a.pdf' }]), []);
console.log('requirementAttachments tests passed');
