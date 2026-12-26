/**
 * Acceptance tests (planner-owned), user report 2026-12-09: the requirement table and the specifications must show
 * whom a requirement is assigned to AND what it is assigned to, read as lines, and keep the parent / child view.
 *
 * Specifications listed only the legacy diagram relationships, so links held in the repository (satisfy, trace,
 * refine, deriveReqt ... drawn in the editor) were missing: a requirement refined by a connector read "No relationships".
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { buildSystemReport, type SystemReportInput } from './buildSystemReport';
import { richReportInput } from './systemReport.fixture';
import type { BlockData } from '../../../types/sysml_types';

const LONG_TEXT = 'Electrical connection, mounting and rating of each pump shall follow the supplier datasheet, with a protected supply line, a fuse sized to the stall current and a connector rated for the bottom zone humidity and temperature.';

function input(scope: 'full' | 'requirements'): SystemReportInput {
  const inp = richReportInput();
  const R = inp.repository as any;
  R.usages.u_bottom = { id: 'u_bottom', kind: 'part', name: 'bottomZoneHeatingAssemblyWithCirculationPump', namespace: [], ownerId: 'blk_veh', typeId: 'blk_pt' };
  R.usages.u_water = { id: 'u_water', kind: 'part', name: 'waterPathDistributionManifoldAssembly', namespace: [], ownerId: 'blk_veh', typeId: 'blk_ch' };
  R.connectors.con_long = {
    id: 'con_long', kind: 'connector', ownerId: 'blk_veh', sourcePortId: 'pp_pump', targetPortId: 'pp_supply',
    sourceEnd: { path: ['u_bottom'], portId: 'pp_pump' }, targetEnd: { path: ['u_water'], portId: 'pp_supply' },
  };
  R.relationships.rel_long = { id: 'rel_long', kind: 'refine', sourceId: 'con_long', targetId: 'req_noise' };
  inp.hierarchy.blocks = inp.hierarchy.blocks.map(b => (b.id === 'req_noise'
    ? { ...b, description: LONG_TEXT, assignedTo: 'Electrical team' } as BlockData : b));
  return { ...inp, scope };
}

function spec(html: string, id: string): string {
  const m = new RegExp(`<div class="req-spec" id="req-${id}">[\\s\\S]*?<div class="req-spec-nav">`).exec(html);
  expect(m, id).not.toBeNull();
  return m![0];
}
function relRow(specHtml: string, label: string): string {
  return new RegExp(`<tr><th>${label}</th><td>([\\s\\S]*?)</td></tr>`).exec(specHtml)?.[1] ?? '';
}
const count = (s: string, sub: string) => s.split(sub).length - 1;

describe.each(['full', 'requirements'] as const)('%s report: specifications show what each requirement is assigned to', scope => {
  const html = buildSystemReport(input(scope));

  it('lists the repository relationships too (satisfy, trace, refine, deriveReqt)', () => {
    const top = spec(html, 'req_top');
    expect(relRow(top, 'Satisfied by')).toContain('Engine');
    expect(relRow(top, 'Traced from')).toContain('Gearbox');
    expect(relRow(top, 'Derived from')).toContain('REQ-001');
    const range = spec(html, 'req_range');
    expect(relRow(range, 'Derived requirements')).toContain('REQ-002');
    expect(relRow(range, 'Derived requirements')).toContain('Chassis');
    const noise = spec(html, 'req_noise');
    expect(noise).not.toContain('No relationships.');
    expect(relRow(noise, 'Refined by')).toContain('Drive Vehicle');
    expect(relRow(noise, 'Refined by')).toContain('bottomZoneHeatingAssemblyWithCirculationPump');
  });

  it('lists an element once even when the diagram and the repository both hold the link', () => {
    expect(count(relRow(spec(html, 'req_range'), 'Satisfied by'), 'Vehicle')).toBe(1);
  });

  it('keeps the parent / child requirement rows', () => {
    expect(relRow(spec(html, 'req_top'), 'Contained in')).toContain('REQ-001');
    expect(relRow(spec(html, 'req_range'), 'Contains')).toContain('REQ-002');
  });

  it('shows whom and what in the requirement table', () => {
    const table = /<table class="data req-table"[\s\S]*?<\/table>/.exec(html)![0];
    expect(table).toMatch(/<th>Assigned to<\/th><th>Assigned elements<\/th><\/tr><\/thead>/);
    const row = (reqId: string) => new RegExp(`<tr[^>]*>(?:(?!</tr>)[\\s\\S])*<code>${reqId}</code>(?:(?!</tr>)[\\s\\S])*</tr>`).exec(table)![0];
    const top = row('REQ-002');
    expect(top).toMatch(/&laquo;satisfy&raquo;[^<]*<a [^>]*>Engine<\/a>|<a [^>]*>Engine<\/a>[^<]*&laquo;satisfy&raquo;/);
    expect(top).toMatch(/&laquo;trace&raquo;[^<]*<a [^>]*>Gearbox<\/a>|<a [^>]*>Gearbox<\/a>[^<]*&laquo;trace&raquo;/);
    const noise = row('REQ-003');
    expect(noise).toContain('Electrical team');
    expect(noise).toContain('&laquo;refine&raquo;');
    expect(noise).toContain('bottomZoneHeatingAssemblyWithCirculationPump');
    expect(row('REQ-004')).toContain('&#8212;'); // nothing assigned: a dash
    // parent / child: the contained requirement stays indented under its parent
    expect(top).toMatch(/padding-left:14px[^>]*>&#8627;/);
  });
});

// ---------------------------------------------------------------------------
// Layout in a real browser: the requirement table and the specification relationship tables read as lines.
// ---------------------------------------------------------------------------

let browser: Browser | undefined;
let page: Page;
beforeAll(async () => { browser = await chromium.launch(); page = await browser.newPage({ viewport: { width: 1100, height: 900 } }); }, 60_000);
afterAll(async () => { await browser?.close(); });

describe.each(['full', 'requirements'] as const)('%s report: requirement table and specifications read as lines', scope => {
  it('never squeezes a cell to a sliver and never runs off the page', async () => {
    await page.setContent(buildSystemReport(input(scope)), { waitUntil: 'load' });
    const { slivers, tall, overflow } = await page.evaluate(() => {
      const report = document.querySelector('.report') as HTMLElement;
      const right = report.getBoundingClientRect().right - (parseFloat(getComputedStyle(report).paddingRight) || 0);
      const tables = [...document.querySelectorAll('table.req-table, table.req-spec-rel')] as HTMLTableElement[];
      const cells = tables.flatMap(t => [...t.querySelectorAll('td, th')].map(c => {
        const r = c.getBoundingClientRect();
        return { cls: t.className, w: Math.round(r.width), h: Math.round(r.height), text: (c.textContent || '').trim().slice(0, 30) };
      }));
      return {
        slivers: cells.filter(c => c.text.length >= 4 && c.w < 40),
        tall: cells.filter(c => c.h > 260),
        overflow: tables.map(t => ({ cls: t.className, by: Math.round(t.getBoundingClientRect().right - right) })).filter(o => o.by > 1),
      };
    });
    expect(slivers).toEqual([]);
    expect(tall).toEqual([]);
    expect(overflow).toEqual([]);
  }, 60_000);
});
