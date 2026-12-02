import type { RequirementAttachment } from '../../../engine/sysml/model';

const KINDS: Record<string, RequirementAttachment['kind']> = { pdf: 'pdf', docx: 'docx', doc: 'doc' };

/** A stored attachment path is relative, under attachments/<req>/, free of "..", with a PDF/Word extension. */
export function isValidAttachmentRelPath(relPath: unknown): relPath is string {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > 300) return false;
  if (relPath.startsWith('/') || relPath.startsWith('\\') || /^[A-Za-z]:/.test(relPath) || relPath.includes('\0')) return false;
  const parts = relPath.split(/[\\/]/);
  if (parts.some(p => p === '' || p === '.' || p === '..')) return false;
  if (parts[0] !== 'attachments' || parts.length < 3) return false;
  return KINDS[relPath.slice(relPath.lastIndexOf('.') + 1).toLowerCase()] !== undefined;
}

/**
 * file:// URI of an attachment (next to the saved project file), so the link opens the PDF/Word file
 * from the exported report. Returns null when the project is unsaved or the path is not a valid attachment path.
 */
export function attachmentFileUrl(projectFilePath: string | null | undefined, relPath: string): string | null {
  if (!projectFilePath || !isValidAttachmentRelPath(relPath)) return null;
  const normalized = projectFilePath.replace(/\\/g, '/');
  const dir = normalized.slice(0, Math.max(normalized.lastIndexOf('/'), 0));
  const full = `${dir}/${relPath.replace(/\\/g, '/')}`;
  const drive = /^[A-Za-z]:/.test(full);
  const segments = full.split('/').map((seg, i) => (drive && i === 0 ? seg : encodeURIComponent(seg)));
  return `file://${drive ? '/' : ''}${segments.join('/')}`;
}
