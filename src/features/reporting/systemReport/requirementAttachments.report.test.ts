import { describe, expect, it } from 'vitest';
import { buildSystemReport } from './buildSystemReport';
import { attachmentFileUrl, attachmentHref, isValidAttachmentRelPath } from './attachmentLinks';
import { richReportInput } from './systemReport.fixture';

const attachment = { id: 'a1', name: 'Range study <v2>.pdf', relPath: 'attachments/REQ-001/Range_study.pdf', kind: 'pdf' as const, sizeBytes: 10 };

function reportWith(projectFilePath: string | null) {
  const input = richReportInput();
  input.repository.requirements.req_range = { ...input.repository.requirements.req_range, attachments: [attachment, { ...attachment, id: 'a2', name: 'Spec.docx', relPath: 'attachments/REQ-001/Spec.docx', kind: 'docx' }] };
  return buildSystemReport({ ...input, projectFilePath });
}
function specOf(html: string): string {
  const m = /<div class="req-spec" id="req-req_range">[\s\S]*?<div class="req-spec-nav">/.exec(html);
  expect(m).not.toBeNull();
  return m![0];
}

describe('requirement attachments in the system report', () => {
  it('links each attachment to its file next to the saved project', () => {
    const spec = specOf(reportWith('/home/u/proj/model.adia'));
    expect(spec).toContain('<em>Attachments:</em>');
    expect(spec).toContain('href="file:///home/u/proj/attachments/REQ-001/Range_study.pdf"');
    expect(spec).toContain('href="file:///home/u/proj/attachments/REQ-001/Spec.docx"');
    expect(spec).toContain('data-rel="attachments/REQ-001/Spec.docx"');
    // the display name is escaped
    expect(spec).toContain('Range study &lt;v2&gt;.pdf');
    expect(spec).not.toContain('<v2>');
  });
  it('shows the names without links when the project has no file path', () => {
    const spec = specOf(reportWith(null));
    expect(spec).toContain('Spec.docx');
    expect(spec).not.toContain('file://');
  });
  it('has no attachments line for a requirement without attachments', () => {
    const html = reportWith('/p/m.adia');
    const other = /<div class="req-spec" id="req-req_top">[\s\S]*?<div class="req-spec-nav">/.exec(html)![0];
    expect(other).not.toContain('Attachments:');
  });
});

describe('absPath attachments in the report', () => {
  function withAbs(absPaths: string[], projectFilePath: string | null = null) {
    const input = richReportInput();
    input.repository.requirements.req_range = { ...input.repository.requirements.req_range, attachments: absPaths.map((absPath, i) => ({ id: `x${i}`, name: `Doc${i}.pdf`, absPath, kind: 'pdf' as const, sizeBytes: 1 })) };
    return specOf(buildSystemReport({ ...input, projectFilePath }));
  }
  it('links a POSIX absPath without a saved project', () => {
    const spec = withAbs(['/home/u/My Docs/a.pdf']);
    expect(spec).toContain('href="file:///home/u/My%20Docs/a.pdf"');
    expect(spec).toContain('data-abs="/home/u/My Docs/a.pdf"');
    expect(spec).not.toContain('data-rel');
  });
  it('links a Windows absPath', () => {
    expect(attachmentHref(null, { absPath: 'C:\\Docs\\a b.pdf' })).toBe('file:///C:/Docs/a%20b.pdf');
    expect(withAbs(['C:\\Docs\\a b.pdf'])).toContain('href="file:///C:/Docs/a%20b.pdf"');
  });
  it('shows invalid absPaths as plain names', () => {
    const spec = withAbs(['../x.pdf', '/x.exe']);
    expect(spec).toContain('Doc0.pdf');
    expect(spec).toContain('Doc1.pdf');
    expect(spec).not.toContain('file://');
    expect(spec).not.toContain('<a class="req-attachment"');
  });
});

describe('attachmentFileUrl', () => {
  it('builds POSIX and Windows file URLs', () => {
    expect(attachmentFileUrl('/a b/m.adia', 'attachments/R/x y.pdf')).toBe('file:///a%20b/attachments/R/x%20y.pdf');
    expect(attachmentFileUrl('C:\\Work\\m.adia', 'attachments/R/x.docx')).toBe('file:///C:/Work/attachments/R/x.docx');
  });
  it('refuses unsafe paths and unsaved projects', () => {
    for (const bad of ['../x.pdf', 'attachments/../x.pdf', '/etc/x.pdf', 'C:/x.pdf', 'attachments/R/x.exe', 'other/R/x.pdf', 'attachments/x.pdf']) {
      expect(isValidAttachmentRelPath(bad), bad).toBe(false);
      expect(attachmentFileUrl('/p/m.adia', bad), bad).toBeNull();
    }
    expect(attachmentFileUrl(null, 'attachments/R/x.pdf')).toBeNull();
  });
});
