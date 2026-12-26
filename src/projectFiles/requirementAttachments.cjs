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

/** Real path of the deepest part of `target` that exists (a dangling link counts as existing and throws). */
function realExistingPart(target) {
  let current = path.resolve(target);
  while (!fs.lstatSync(current, { throwIfNoEntry: false })) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.join(fs.realpathSync(current), path.relative(current, path.resolve(target)));
}

/** True when `target` stays under <projectDir>/attachments after symlinks and junctions are followed. */
function staysInAttachments(projectDir, target) {
  try {
    return isInside(path.join(realExistingPart(projectDir), ATTACHMENTS_DIR), realExistingPart(target));
  } catch { return false; }
}

/** Absolute on this platform, or a POSIX / Windows drive path stored by another platform. */
function isAbsoluteAnyPlatform(p) {
  return path.isAbsolute(p) || /^\/(?!\/)/.test(p) || /^[A-Za-z]:[\\/]/.test(p);
}

/** Keeps only well-formed attachments (used when a project is loaded). */
function sanitizeAttachments(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const a of list) {
    if (!a || typeof a !== 'object') continue;
    if (typeof a.name !== 'string' || typeof a.id !== 'string') continue;
    const base = { id: a.id, name: a.name.slice(0, 200), sizeBytes: Number(a.sizeBytes) || 0 };
    if (typeof a.relPath === 'string' && a.relPath) {
      const kind = kindOfName(a.relPath);
      if (!kind || !validateRelPath(a.relPath)) continue;
      out.push({ ...base, relPath: a.relPath.replace(/\\/g, '/'), kind });
    } else if (typeof a.absPath === 'string' && a.absPath) {
      const kind = kindOfName(a.absPath);
      if (!kind || /^[\\/]{2}/.test(a.absPath) || a.absPath.length > 1000 || a.absPath.includes('\0') || !isAbsoluteAnyPlatform(a.absPath)) continue;
      out.push({ ...base, absPath: a.absPath, kind });
    }
  }
  return out;
}

/** Checks a picked file and copies it to <projectDir>/attachments/<reqId>/<name>. Returns the metadata. */
function copyIntoProject({ projectFilePath, reqId, sourcePath }) {
  if (typeof projectFilePath !== 'string' || !projectFilePath) throw new Error('Save the project first');
  const { kind, size } = inspectSource(sourcePath);
  const projectDir = path.dirname(path.resolve(projectFilePath));
  const id = crypto.randomUUID();
  const cleanName = sanitizeFileName(path.basename(sourcePath));
  const folder = path.join(projectDir, ATTACHMENTS_DIR, safeSegment(reqId, 'req'));
  const targetName = fs.existsSync(path.join(folder, cleanName)) ? `${id.slice(0, 8)}_${cleanName}` : cleanName;
  const target = path.join(folder, targetName);
  if (!isInside(path.join(projectDir, ATTACHMENTS_DIR), target) || !staysInAttachments(projectDir, target)) throw new Error('Invalid attachment location');
  fs.mkdirSync(folder, { recursive: true });
  fs.copyFileSync(sourcePath, target, fs.constants.COPYFILE_EXCL);
  return { id, name: path.basename(sourcePath), relPath: `${ATTACHMENTS_DIR}/${safeSegment(reqId, 'req')}/${targetName}`, kind, sizeBytes: size };
}

/** Every well-formed relative attachment path a project payload refers to. */
function referencedRelPaths(data) {
  const found = new Set();
  const pending = [data];
  while (pending.length > 0) {
    const value = pending.pop();
    if (value === null || typeof value !== 'object') continue;
    if (!Array.isArray(value) && validateRelPath(value.relPath)) found.add(value.relPath.replace(/\\/g, '/'));
    for (const item of Object.values(value)) if (item !== null && typeof item === 'object') pending.push(item);
  }
  return [...found].sort();
}

/**
 * Save As to another folder: copies the attachments the project refers to next to the new project file.
 * A different file that is already there is never overwritten. Returns the attachments that could not be copied.
 */
function copyAttachmentsToProject({ fromProjectFile, toProjectFile, data }) {
  if (!fromProjectFile || !toProjectFile) return [];
  const fromDir = path.dirname(path.resolve(fromProjectFile));
  const toDir = path.dirname(path.resolve(toProjectFile));
  if (fromDir === toDir) return [];
  const problems = [];
  for (const relPath of referencedRelPaths(data)) {
    try {
      const source = resolveAttachment(fromProjectFile, relPath);
      const target = resolveAttachment(toProjectFile, relPath);
      if (!source || !target || !staysInAttachments(fromDir, source) || !staysInAttachments(toDir, target)) throw new Error('invalid attachment location');
      if (!fs.existsSync(source)) throw new Error('the file was not found');
      inspectSource(source);
      if (fs.existsSync(target)) {
        if (!fs.readFileSync(source).equals(fs.readFileSync(target))) throw new Error('a different file with this name is already there');
        continue;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    } catch (error) {
      problems.push({ relPath, message: error instanceof Error ? error.message : 'could not be copied' });
    }
  }
  return problems;
}

/** Validates a picked file (extension, regular file, size, magic bytes). Returns { kind, size }. */
function inspectSource(sourcePath) {
  const kind = kindOfName(sourcePath);
  if (!kind) throw new Error('Only PDF and Word (.docx, .doc) files can be attached');
  const stat = fs.statSync(sourcePath);
  if (!stat.isFile()) throw new Error('Not a file');
  if (stat.size > MAX_ATTACHMENT_BYTES) throw new Error('File is larger than 25 MB');
  const fd = fs.openSync(sourcePath, 'r');
  const head = Buffer.alloc(8);
  try { fs.readSync(fd, head, 0, 8, 0); } finally { fs.closeSync(fd); }
  if (!magicMatches(kind, head)) throw new Error('The file content does not match its extension');
  return { kind, size: stat.size };
}

/** Saved project: copy into the project folder (relPath). Unsaved project: reference the file in place (absPath). */
function pickAttachment({ projectFilePath, reqId, sourcePath }) {
  if (typeof projectFilePath === 'string' && projectFilePath) return copyIntoProject({ projectFilePath, reqId, sourcePath });
  const { kind, size } = inspectSource(sourcePath);
  return { id: crypto.randomUUID(), name: path.basename(sourcePath), kind, sizeBytes: size, absPath: path.resolve(sourcePath) };
}

/** Absolute path to open for an attachment ({ relPath } inside the project or a validated { absPath }), else null. */
function resolveOpenTarget({ projectFilePath, relPath, absPath } = {}) {
  if (typeof relPath === 'string' && relPath) {
    const full = resolveAttachment(projectFilePath, relPath);
    return full && staysInAttachments(path.dirname(path.resolve(projectFilePath)), full) ? full : null;
  }
  if (typeof absPath !== 'string' || !absPath || absPath.includes('\0') || !path.isAbsolute(absPath)) return null;
  // UNC / network paths (\\server\share, //server/share) are refused: touching them can leak Windows credentials.
  if (/^[\\/]{2}/.test(absPath)) return null;
  try {
    inspectSource(absPath);
    return path.resolve(absPath);
  } catch { return null; }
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
  resolveAttachment, sanitizeAttachments, copyIntoProject, copyAttachmentsToProject, pickAttachment, resolveOpenTarget, attachmentFileUrl,
};
