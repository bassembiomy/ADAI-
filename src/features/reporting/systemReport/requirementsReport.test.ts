/**
 * Acceptance tests (planner-owned): report scope selection, "Requirements report".
 *
 * The report dialog offers a Full report (unchanged) or a Requirements report. The Requirements report holds
 * the requirements (text, priority, assigned to), the requirements grouped by the block they are assigned to
 * in the block hierarchy (parent / child blocks, parent / child requirements), their attachments, the RTM and
 * the appendices. Every in-report link resolves, so Back / Forward work as in the full report.
 */
import { describe, expect, it } from 'vitest';
import { buildSystemReport, type SystemReportInput } from './buildSystemReport';
import { sectionId } from './numbering';
import { richReportInput } from './systemReport.fixture';
import type { BlockData } from '../../../types/sysml_types';

const attachment = { id: 'a1', name: 'Range study.pdf', relPath: 'attachments/REQ-001/Range_study.pdf', kind: 'pdf' as const, sizeBytes: 10 };

function requirementsInput(): SystemReportInput {
  const input = richReportInput({ projectFilePath: '/home/u/proj/model.adia' });
  input.repository.requirements.req_range = { ...input.repository.requirements.req_range, attachments: [attachment] };
  input.hierarchy.blocks = input.hierarchy.blocks.map(b => (b.id === 'req_range' ? { ...b, assignedTo: 'Powertrain team', priority: 'Critical' } as BlockData : b));
  return { ...input, scope: 'requirements' };
}

const reqHtml = buildSystemReport(requirementsInput());

function group(html: string, blockId: string): string {
  const m = new RegExp(`<section class="req-block-group" id="reqblk-${blockId}">([\\s\\S]*?)</section>`).exec(html);
  expect(m, `group of ${blockId}`).not.toBeNull();
  return m![1];
}
function rowOf(groupHtml: string, reqId: string): string {
  const m = new RegExp(`<tr[^>]*>(?:(?!</tr>)[\\s\\S])*?<code>${reqId}</code>(?:(?!</tr>)[\\s\\S])*</tr>`).exec(groupHtml);
  expect(m, `row of ${reqId}`).not.toBeNull();
  return m![0];
}
function danglingLinks(html: string): string[] {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
  return [...new Set([...html.matchAll(/href="#([^"]+)"/g)].map(m => m[1]).filter(h => !ids.has(h)))];
}
const headingTitles = (html: string) => [...html.matchAll(/<h[2-6][^>]*><span class="sec-no">([^<]*)<\/span> ([^<]*)<\/h[2-6]>/g)].map(m => `${m[1]} ${m[2]}`);

describe('report scope: full report', () => {
  it('is the default and is unchanged by scope "full"', () => {
    const input = richReportInput();
    expect(buildSystemReport({ ...input, scope: 'full' })).toBe(buildSystemReport(input));
  });

  it('keeps every chapter and has no requirements-by-block section', () => {
    const titles = headingTitles(buildSystemReport(richReportInput()));
    for (const t of ['2 Package structure', '3 Requirements', '4 Use cases', '5 Structure', '6 Parametrics', '7 Behaviour', '8 Requirements Traceability Matrix', '9 State Machine Analysis']) {
      expect(titles).toContain(t);
    }
    expect(titles.some(t => /Requirements by block/.test(t))).toBe(false);
  });
});

describe('report scope: requirements report', () => {
  it('is titled as a requirements report', () => {
    expect(reqHtml).toMatch(/<title>Electric Car - Requirements Report<\/title>/);
    expect(reqHtml).toMatch(/<section class="cover">[\s\S]*?<h1>Requirements Report<\/h1>/);
    expect(reqHtml).not.toContain('System Architecture &amp; Design Report');
    expect(reqHtml).toContain('Electric-Car-REQ-7');
  });

  it('holds only the introduction and the requirements: no traceability matrix, no appendices (user, 2026-12-09)', () => {
    const top = headingTitles(reqHtml).filter(t => /^([0-9]+|Appendix [A-Z]) /.test(t));
    expect(top).toEqual(['1 Introduction', '2 Requirements']);
    expect(reqHtml).not.toMatch(/Traceability Matrix|Traceability matrix|Glossary of SysML notation|>Diagnostics</);
    // the report ends with the requirements: the last section is Requirements by block
    expect(reqHtml.lastIndexOf('class="req-block-group"')).toBeGreaterThan(reqHtml.lastIndexOf('<h3 '));
    for (const t of ['Package structure', 'Use cases', 'Structure', 'Parametrics', 'Behaviour', 'State Machine Analysis']) {
      expect(reqHtml).not.toMatch(new RegExp(`<h2[^>]*><span class="sec-no">[^<]*</span> ${t}</h2>`));
    }
  });

  it('numbers the requirement subsections under chapter 2 and adds Requirements by block', () => {
    const titles = headingTitles(reqHtml);
    for (const t of ['2.1 Requirement diagrams', '2.2 Requirement table', '2.3 Requirement specifications', '2.4 Requirements only', '2.5 Requirements and assigned elements', '2.6 Requirements by block']) {
      expect(titles).toContain(t);
    }
  });

  it('shows the requirement text, priority and assignee in the requirement table', () => {
    const table = /<table class="data req-table"[\s\S]*?<\/table>/.exec(reqHtml)![0];
    expect(table).toContain('<th>Priority</th>');
    expect(table).toContain('<th>Assigned to</th>');
    expect(table).toContain('The system shall travel 400 km on one charge.');
    expect(table).toContain('Critical');
    expect(table).toContain('Powertrain team');
  });

  it('groups the requirements by block, following the block hierarchy (parent before child)', () => {
    const titles = headingTitles(reqHtml).filter(t => t.startsWith('2.6'));
    expect(titles).toEqual([
      '2.6 Requirements by block',
      '2.6.1 Vehicle',
      '2.6.1.1 Powertrain',
      '2.6.1.1.1 Engine',
      '2.6.1.1.2 Gearbox',
      '2.6.2 Requirements not assigned to a block',
    ]);
    // Blocks with no requirement on themselves or below them are left out.
    for (const id of ['blk_ch', 'blk_pis', 'blk_val']) expect(reqHtml).not.toContain(`id="reqblk-${id}"`);
  });

  it('links each block group to its parent and child blocks', () => {
    const engine = group(reqHtml, 'blk_eng');
    expect(engine).toContain('href="#reqblk-blk_veh"');
    expect(engine).toMatch(/Parent block:[\s\S]*?<a href="#reqblk-blk_pt">Powertrain<\/a>/);
    const pt = group(reqHtml, 'blk_pt');
    expect(pt).toMatch(/Parent block:[\s\S]*?<a href="#reqblk-blk_veh">Vehicle<\/a>/);
    expect(pt).toMatch(/Child blocks:[\s\S]*?<a href="#reqblk-blk_eng">Engine<\/a>[\s\S]*?<a href="#reqblk-blk_gb">Gearbox<\/a>/);
    expect(pt).toContain('No requirements are assigned to this block directly.');
    const vehicle = group(reqHtml, 'blk_veh');
    expect(vehicle).not.toContain('Parent block:');
  });

  it('lists each requirement of a block with text, priority, assignee, link kind, parent / child requirements and attachments', () => {
    const vehicle = group(reqHtml, 'blk_veh');
    for (const th of ['Id', 'Name', 'Text', 'Priority', 'Assigned to', 'Link', 'Parent requirement', 'Child requirements', 'Attachments']) {
      expect(vehicle).toContain(`<th>${th}</th>`);
    }
    const range = rowOf(vehicle, 'REQ-001');
    expect(range).toContain('href="#req-req_range"');
    expect(range).toContain('The system shall travel 400 km on one charge.');
    expect(range).toContain('Critical');
    expect(range).toContain('Powertrain team');
    expect(range).toContain('&laquo;satisfy&raquo;');
    expect(range).toMatch(/<a href="#req-req_top">[^<]*REQ-002[^<]*<\/a>/); // child requirement
    expect(range).toContain('href="file:///home/u/proj/attachments/REQ-001/Range_study.pdf"');
    expect(range).toContain('Range study.pdf');

    const top = rowOf(group(reqHtml, 'blk_eng'), 'REQ-002');
    expect(top).toContain('&laquo;satisfy&raquo;');
    expect(top).toMatch(/<a href="#req-req_range">[^<]*REQ-001[^<]*<\/a>/); // parent requirement
    expect(rowOf(group(reqHtml, 'blk_gb'), 'REQ-002')).toContain('&laquo;trace&raquo;');
  });

  it('collects the requirements no block is assigned to', () => {
    const none = group(reqHtml, 'none');
    rowOf(none, 'REQ-003');
    rowOf(none, 'REQ-004');
    expect(none).not.toContain('<code>REQ-001</code>');
    expect(none).not.toContain('<code>REQ-002</code>');
  });

  it('links a specification back to the block groups and the table of this report', () => {
    const spec = /<div class="req-spec" id="req-req_range">[\s\S]*?<div class="req-spec-nav">[\s\S]*?<\/div>/.exec(reqHtml)![0];
    expect(spec).toMatch(/Satisfied by<\/th><td>[\s\S]*?href="#reqblk-blk_veh"/);
    expect(spec).toContain(`href="#${sectionId('2.2')}"`);
    expect(spec).not.toContain('Traceability matrix');
    expect(spec).toContain('Range study.pdf');
  });

  it('has the Back / Forward navigation bar and no link without a target', () => {
    const nav = /<nav class="report-nav"[^>]*>([\s\S]*?)<\/nav>/.exec(reqHtml);
    expect(nav).not.toBeNull();
    for (const action of ['back', 'forward', 'contents', 'top']) expect(nav![1]).toMatch(new RegExp(`data-nav="${action}"`));
    expect(danglingLinks(reqHtml)).toEqual([]);
  });

  it('works without a saved project file and with a repository-only model', () => {
    const input = requirementsInput();
    const html = buildSystemReport({ ...input, projectFilePath: null });
    expect(html).toContain('Range study.pdf');
    expect(html).not.toContain('file://');
    const repoOnly = buildSystemReport({ ...input, hierarchy: { ...input.hierarchy, blocks: input.hierarchy.blocks.filter(b => b.stereotype !== 'requirement') } });
    expect(headingTitles(repoOnly)).toContain('2.6 Requirements by block');
    expect(danglingLinks(repoOnly)).toEqual([]);
  });
});
