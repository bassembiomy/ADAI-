'use strict';

/**
 * Requirement attachments: a PDF or Word file copied next to the project and referenced by a path
 * relative to the project folder. Everything the main process does with a user-chosen path goes
 * through these validators (extension, magic bytes, size, containment) - no shell, no openExternal.
 */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const ATTACHMENTS_DIR = 'attachments';
const KIND_BY_EXT = { '.pdf': 'pdf', '.docx': 'docx', '.doc': 'doc' };

function kindOfName(name) {
  return KIND_BY_EXT[path.extname(String(name ?? '')).toLowerCase()] ?? null;
}

/** True when the leading bytes match the declared kind (%PDF, ZIP "PK\3\4", OLE D0CF11E0). */
function magicMatches(kind, head) {
  const b = Buffer.from(head);
  if (kind === 'pdf') return b.length >= 4 && b.subarray(0, 4).toString('latin1') === '%PDF';
  if (kind === 'docx') return b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
  if (kind === 'doc') return b.length >= 8 && b.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1';
  return false;
}

function safeSegment(text, fallback) {
  const cleaned = String(text ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/\.{2,}/g, '.').replace(/^\.+/, '').slice(0, 80);
  return cleaned || fallback;
}

/** A file name that cannot escape its folder and keeps the original extension. */
function sanitizeFileName(name) {
  const ext = path.extname(String(name ?? '')).toLowerCase();
  const base = safeSegment(path.basename(String(name ?? ''), path.extname(String(name ?? ''))), 'attachment');
  return `${base}${ext}`;
}

/** True when `target` is inside `root` (after resolving), never `root` itself. */
function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Validates a stored relative path: no absolute path, no "..", under attachments/, allowed extension. */
function validateRelPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > 300) return false;
  if (path.isAbsolute(relPath) || /^[A-Za-z]:/.test(relPath) || relPath.includes('\0')) return false;
  const parts = relPath.split(/[\\/]/);
  if (parts.some(p => p === '..' || p === '' || p === '.')) return false;
  if (parts[0] !== ATTACHMENTS_DIR || parts.length < 3) return false;
  return kindOfName(relPath) !== null;
}

/** Absolute path of an attachment inside the project folder, or null when anything is off. */
function resolveAttachment(projectFilePath, relPath) {
  if (typeof projectFilePath !== 'string' || !projectFilePath || !validateRelPath(relPath)) return null;
  const projectDir = path.dirname(path.resolve(projectFilePath));
  const full = path.resolve(projectDir, relPath);
  return isInside(path.join(projectDir, ATTACHMENTS_DIR), full) ? full : null;
}

/** Keeps only well-formed attachments (used when a project is loaded). */
function sanitizeAttachments(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const a of list) {
    if (!a || typeof a !== 'object') continue;
    const kind = kindOfName(a.relPath);
    if (!kind || !validateRelPath(a.relPath) || typeof a.name !== 'string' || typeof a.id !== 'string') continue;
    out.push({ id: a.id, name: a.name.slice(0, 200), relPath: a.relPath.replace(/\\/g, '/'), kind, sizeBytes: Number(a.sizeBytes) || 0 });
  }
  return out;
}

/** Checks a picked file and copies it to <projectDir>/attachments/<reqId>/<name>. Returns the metadata. */
function copyIntoProject({ projectFilePath, reqId, sourcePath }) {
  if (typeof projectFilePath !== 'string' || !projectFilePath) throw new Error('Save the project first');
  const kind = kindOfName(sourcePath);
  if (!kind) throw new Error('Only PDF and Word (.docx, .doc) files can be attached');
  const stat = fs.statSync(sourcePath);
  if (!stat.isFile()) throw new Error('Not a file');
  if (stat.size > MAX_ATTACHMENT_BYTES) throw new Error('File is larger than 25 MB');
  const fd = fs.openSync(sourcePath, 'r');
  const head = Buffer.alloc(8);
  try { fs.readSync(fd, head, 0, 8, 0); } finally { fs.closeSync(fd); }
  if (!magicMatches(kind, head)) throw new Error('The file content does not match its extension');
  const projectDir = path.dirname(path.resolve(projectFilePath));
  const id = crypto.randomUUID();
  const cleanName = sanitizeFileName(path.basename(sourcePath));
  const folder = path.join(projectDir, ATTACHMENTS_DIR, safeSegment(reqId, 'req'));
  const targetName = fs.existsSync(path.join(folder, cleanName)) ? `${id.slice(0, 8)}_${cleanName}` : cleanName;
  const target = path.join(folder, targetName);
  if (!isInside(path.join(projectDir, ATTACHMENTS_DIR), target)) throw new Error('Invalid attachment location');
  fs.mkdirSync(folder, { recursive: true });
  fs.copyFileSync(sourcePath, target);
  return { id, name: path.basename(sourcePath), relPath: `${ATTACHMENTS_DIR}/${safeSegment(reqId, 'req')}/${targetName}`, kind, sizeBytes: stat.size };
}

/** file:// URI of an attachment for the report. Null when the path is invalid. */
function attachmentFileUrl(projectFilePath, relPath) {
  const full = resolveAttachment(projectFilePath, relPath);
  if (!full) return null;
  const norm = full.replace(/\\/g, '/');
  return 'file://' + (norm.startsWith('/') ? '' : '/') + norm.split('/').map(encodeURIComponent).join('/').replace(/^%2F/, '/').replace(/^([A-Za-z])%3A/, '$1:');
}

module.exports = {
  MAX_ATTACHMENT_BYTES, ATTACHMENTS_DIR, kindOfName, magicMatches, sanitizeFileName, validateRelPath,
  resolveAttachment, sanitizeAttachments, copyIntoProject, attachmentFileUrl,
};
