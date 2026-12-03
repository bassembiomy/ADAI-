/**
 * Acceptance (Opus): requirement layers (3.4 Requirements only, 3.5 Requirements by block) and `[[Id]]`
 * references between requirements in the System Report.
 */
import { describe, expect, it } from 'vitest';
import { buildSystemReport } from './buildSystemReport';
import { richReportInput } from './systemReport.fixture';
import type { SystemReportInput } from './buildSystemReport';

/** Html of the section whose heading carries `id`, up to the next heading of the same or a higher level. */
function sectionBody(html: string, id: string): string {
  const open = new RegExp(`<h([2-6]) id="${id}"`).exec(html);
  expect(open, `heading ${id}`).not.toBeNull();
  const level = Number(open![1]);
  const rest = html.slice(open!.index + 10);
  const next = new RegExp(`<h[2-${level}] id="`).exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

function spec(html: string, anchor: string): string {
  const start = html.indexOf(`<div class="req-spec" id="${anchor}">`);
  expect(start, `spec ${anchor}`).toBeGreaterThanOrEqual(0);
  const end = html.indexOf('<div class="req-spec" id="', start + 10);
  const sectionEnd = html.indexOf('<h', start);
  const stops = [end, sectionEnd].filter(i => i > start);
  return html.slice(start, stops.length ? Math.min(...stops) : undefined);
}

/** Splits the 3.5 table into groups: group label (text of the group row) -> html of the rows under it. */
function groups(body: string): { label: string; html: string; none: boolean }[] {
  const parts = body.split(/<tr class="(req-group[^"]*)">/);
  const out: { label: string; html: string; none: boolean }[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    const cls = parts[i];
    const chunk = parts[i + 1];
    const rowEnd = chunk.indexOf('</tr>');
    out.push({ label: chunk.slice(0, rowEnd).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), html: chunk.slice(rowEnd + 5), none: cls.includes('req-group-none') });
  }
  return out;
}

const withText = (texts: Record<string, string>, base: SystemReportInput = richReportInput()): SystemReportInput => {
  for (const [id, text] of Object.entries(texts)) {
    const b = base.hierarchy.blocks.find(x => x.id === id);
    if (b) (b as any).description = text;
    if (base.repository.requirements[id]) (base.repository.requirements[id] as any).text = text;
  }
  return base;
};

const plain = buildSystemReport(richReportInput());

/** «keyword» as it may be written in html or svg text. */
const kw = (k: string) => new RegExp(`«${k}»|&laquo;${k}&raquo;|&#171;${k}&#187;`);
/** Html of the drawn figures (diagrams) in a section body. */
const figuresOf = (body: string) => [...body.matchAll(/<figure class="report-figure(?![^"]*report-figure-empty)[\s\S]*?<\/figure>/g)].map(m => m[0]).join('\n');

describe('3.4 Requirements only', () => {
  const body = sectionBody(plain, 'sec-3-4');
  const table = /<table class="data req-only"[\s\S]*?<\/table>/.exec(body)?.[0] ?? '';
  const fig = figuresOf(body);

  it('is numbered 3.4 and listed in the contents', () => {
    expect(plain).toMatch(/<h3 id="sec-3-4"[^>]*><span class="sec-no">3\.4<\/span> Requirements only<\/h3>/);
    expect(plain).toMatch(/<a href="#sec-3-4">/);
  });

  it('has a numbered requirements-only diagram before the table, listed in the list of figures', () => {
    expect(fig, 'diagram').not.toBe('');
    expect(fig).toMatch(/<figure class="report-figure[^"]*" id="fig-\d+"/);
    expect(fig).toMatch(/<figcaption class="report-figure-caption"><strong>Figure \d+ &#8212;<\/strong>[^<]*Requirements only/);
    expect(body.indexOf('<figure')).toBeLessThan(body.indexOf('<table'));
    const n = /id="fig-(\d+)"/.exec(fig)![1];
    expect(plain).toMatch(new RegExp(`<a href="#fig-${n}">Figure ${n} &#8212;[^<]*Requirements only`));
  });

  it('draws every requirement, linked to its specification, and no other element', () => {
    for (const [anchor, rid, name] of [['req-req_range', 'REQ-001', 'Range'], ['req-req_top', 'REQ-002', 'Top speed'], ['req-req_noise', 'REQ-003', 'Noise'], ['req-req_safe', 'REQ-004', 'Safe stop']]) {
      expect(fig, anchor).toMatch(new RegExp(`href="#${anchor}"`));
      expect(fig).toContain(rid);
      expect(fig).toContain(name);
    }
    for (const other of ['Vehicle', 'Engine', 'Gearbox', 'Chassis', 'Drive Vehicle', 'Range test']) expect(fig, other).not.toContain(other);
  });

  it('draws the relationships between requirements and none to other elements', () => {
    expect(fig).toMatch(kw('deriveReqt'));
    for (const k of ['satisfy', 'verify', 'refine']) expect(fig, k).not.toMatch(kw(k));
  });

  it('lists every requirement once with Id, name and text, linked to its specification', () => {
    expect(table).not.toBe('');
    for (const [anchor, rid, name] of [['req-req_range', 'REQ-001', 'Range'], ['req-req_top', 'REQ-002', 'Top speed'], ['req-req_noise', 'REQ-003', 'Noise'], ['req-req_safe', 'REQ-004', 'Safe stop']]) {
      expect(table.split(`href="#${anchor}"`).length - 1, anchor).toBeGreaterThanOrEqual(1);
      expect(table).toContain(rid);
      expect(table).toContain(name);
    }
    expect(table).toContain('The system shall reach 180 km/h.');
    expect(table.match(/<tbody>[\s\S]*<\/tbody>/)![0].match(/<tr[ >]/g)).toHaveLength(4);
  });

  it('table shows no relationships and no status', () => {
    expect(table).not.toMatch(/&laquo;|«/);
    expect(table).not.toContain('class="badge');
    expect(table).not.toMatch(/<th>(Status|Priority|Satisfied by)<\/th>/);
  });
});

describe('3.5 Requirements and assigned elements', () => {
  const body = sectionBody(plain, 'sec-3-5');
  const fig = figuresOf(body);
  const g = groups(body);
  const group = (label: string) => g.find(x => !x.none && x.label.includes(label));

  it('is numbered 3.5 and listed in the contents', () => {
    expect(plain).toMatch(/<h3 id="sec-3-5"[^>]*><span class="sec-no">3\.5<\/span> Requirements and assigned elements<\/h3>/);
    expect(plain).toMatch(/<a href="#sec-3-5">/);
    expect(body).toContain('class="data req-by-element"');
  });

  it('has a numbered diagram of the requirements and the elements assigned to them, before the table', () => {
    expect(fig, 'diagram').not.toBe('');
    expect(fig).toMatch(/<figcaption class="report-figure-caption"><strong>Figure \d+ &#8212;<\/strong>[^<]*Requirements and assigned elements/);
    expect(body.indexOf('<figure')).toBeLessThan(body.indexOf('<table'));
  });

  it('draws every element assigned to a requirement, whatever its kind, with its kind keyword', () => {
    for (const name of ['Vehicle', 'Engine', 'Gearbox', 'Drive Vehicle', 'Range test', 'Top speed test']) expect(fig, name).toContain(name);
    expect(fig).toMatch(kw('block'));
    expect(fig).toMatch(kw('activity'));
    expect(fig).toMatch(kw('testCase'));
    for (const k of ['satisfy', 'trace', 'refine', 'verify']) expect(fig, k).toMatch(kw(k));
    for (const a of ['req-req_range', 'req-req_top', 'req-req_noise']) expect(fig, a).toContain(`href="#${a}"`);
  });

  it('leaves out requirement-to-requirement links, non-assignment links and unassigned requirements', () => {
    expect(fig).not.toMatch(kw('deriveReqt'));
    expect(fig).not.toContain('Chassis');
    expect(fig).not.toContain('Safe stop');
  });

  it('groups each requirement under every element assigned to it, with the link kind', () => {
    const veh = group('Vehicle');
    expect(veh, 'Vehicle group').toBeDefined();
    expect(veh!.label).toMatch(kw('block'));
    expect(veh!.html).toContain('href="#req-req_range"');
    expect(veh!.html).toMatch(kw('satisfy'));
    expect(veh!.html).not.toContain('href="#req-req_top"');
    // Satisfy is in both the hierarchy and the repository: listed once.
    expect(veh!.html.split('href="#req-req_range"').length - 1).toBe(1);

    expect(group('Engine')?.html ?? '').toContain('href="#req-req_top"');
    expect(group('Gearbox')?.html ?? '').toMatch(kw('trace'));

    const act = group('Drive Vehicle');
    expect(act, 'activity group').toBeDefined();
    expect(act!.label).toMatch(kw('activity'));
    expect(act!.html).toContain('href="#req-req_noise"');
    expect(act!.html).toMatch(kw('refine'));

    const vc = group('Range test');
    expect(vc, 'test case group').toBeDefined();
    expect(vc!.label).toMatch(kw('testCase'));
    expect(vc!.html).toContain('href="#req-req_range"');
    expect(vc!.html).toMatch(kw('verify'));
  });

  it('links each element group to the element in the report when it has a section', () => {
    const rowOf = (label: string) => new RegExp(`<tr class="req-group">(?:(?!</tr>)[\\s\\S])*${label}`).exec(body)?.[0] ?? '';
    expect(rowOf('Vehicle')).toMatch(/<a href="#sec-[^"]+">/);
  });

  it('does not make groups for non-assignment relationships', () => {
    expect(group('Chassis'), 'deriveReqt is not an assignment').toBeUndefined();
  });

  it('ends with the requirements not assigned to any element', () => {
    const none = g.find(x => x.none);
    expect(none, 'unassigned group').toBeDefined();
    expect(g[g.length - 1].none).toBe(true);
    expect(none!.label).toMatch(/Not assigned to any element/);
    expect(none!.html).toContain('href="#req-req_safe"');
    for (const a of ['req-req_range', 'req-req_top', 'req-req_noise']) expect(none!.html, a).not.toContain(`href="#${a}"`);
  });

  it('keeps the earlier requirement sections where they were', () => {
    for (const [id, t] of [['sec-3-1', 'Requirement diagrams'], ['sec-3-2', 'Requirement table'], ['sec-3-3', 'Requirement specifications']]) {
      expect(plain).toMatch(new RegExp(`<h3 id="${id}"[^>]*><span class="sec-no">[^<]+</span> ${t}</h3>`));
    }
    expect(plain.indexOf('id="sec-3-3"')).toBeLessThan(plain.indexOf('id="sec-3-4"'));
    expect(plain.indexOf('id="sec-3-4"')).toBeLessThan(plain.indexOf('id="sec-3-5"'));
    expect(plain.indexOf('id="sec-3-5"')).toBeLessThan(plain.indexOf('id="sec-4"'));
  });
});

describe('[[Id]] references between requirements', () => {
  const html = buildSystemReport(withText({
    req_range: 'Travel 400 km, see [[REQ-002]], [[REQ-999]] and [[REQ-001]].',
    req_noise: 'Below 65 dB <b>loud</b> & quiet, as [[ REQ-002 ]].',
  }));

  it('turns a reference in the specification text into a link to the other specification', () => {
    const text = /<div class="req-spec-text">([\s\S]*?)<\/div>/.exec(spec(html, 'req-req_range'))![1];
    expect(text).toMatch(/<a class="req-ref" href="#req-req_top"[^>]*>[^<]*REQ-002[^<]*<\/a>/);
    expect(text).toMatch(/<a class="req-ref" href="#req-req_top"[^>]*>[^<]*Top speed[^<]*<\/a>/);
    expect(text).not.toContain('[[REQ-002]]');
  });

  it('marks unknown Ids and references to the requirement itself, without a link', () => {
    const text = /<div class="req-spec-text">([\s\S]*?)<\/div>/.exec(spec(html, 'req-req_range'))![1];
    expect(text).toMatch(/<span class="req-ref-missing"[^>]*>[^<]*REQ-999[^<]*<\/span>/);
    expect(text).toMatch(/<span class="req-ref-self"[^>]*>[^<]*REQ-001[^<]*<\/span>/);
    expect(text).not.toContain('href="#req-req_range"');
  });

  it('escapes the text around the references', () => {
    const text = /<div class="req-spec-text">([\s\S]*?)<\/div>/.exec(spec(html, 'req-req_noise'))![1];
    expect(text).toContain('&lt;b&gt;loud&lt;/b&gt; &amp; quiet');
    expect(text).toMatch(/<a class="req-ref" href="#req-req_top"/);
    expect(text).not.toContain('<b>');
  });

  it('lists the referencing requirements in the referenced specification ("Referenced by")', () => {
    const top = spec(html, 'req-req_top');
    const row = /<tr><th>Referenced by<\/th><td>([\s\S]*?)<\/td><\/tr>/.exec(top);
    expect(row, 'Referenced by row').not.toBeNull();
    expect(row![1]).toContain('href="#req-req_range"');
    expect(row![1]).toContain('href="#req-req_noise"');
    expect(spec(html, 'req-req_safe')).not.toContain('Referenced by');
  });

  it('links references in the requirement table and in both layers too', () => {
    for (const id of ['sec-3-2', 'sec-3-4', 'sec-3-5']) {
      expect(sectionBody(html, id), id).toMatch(/<a class="req-ref" href="#req-req_top"/);
    }
  });

  it('works when requirements exist only in the repository', () => {
    const input = withText({ req_range: 'See [[REQ-002]].' });
    input.hierarchy.blocks = input.hierarchy.blocks.filter(b => b.stereotype !== 'requirement');
    input.hierarchy.relationships = input.hierarchy.relationships.filter(r => !r.targetId.startsWith('req_') && !r.sourceId.startsWith('req_'));
    const out = buildSystemReport(input);
    expect(spec(out, 'req-req_range')).toMatch(/<a class="req-ref" href="#req-req_top"/);
    expect(spec(out, 'req-req_top')).toMatch(/<th>Referenced by<\/th>/);
    const g = groups(sectionBody(out, 'sec-3-5'));
    expect(g.find(x => x.label.includes('Vehicle'))?.html ?? '').toContain('href="#req-req_range"');
  });
});
