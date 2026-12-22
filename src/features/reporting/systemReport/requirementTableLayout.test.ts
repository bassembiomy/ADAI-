/**
 * Acceptance tests (planner-owned): requirement tables read as lines, and show who each requirement is assigned to.
 *
 * User report (2026-12-09): in "Requirements and assigned elements" a long element name in a group row (e.g.
 * «connector» blk-SAF.bottomZone.pump → blk-SAF.waterPath.pumpSupply) widened the first column, and the
 * requirement name, text and link were squeezed to one character per line. The table also did not show who the
 * requirement is assigned to.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { buildSystemReport, type SystemReportInput } from './buildSystemReport';
import { sectionId } from './numbering';
import { richReportInput } from './systemReport.fixture';
import type { BlockData } from '../../../types/sysml_types';

const LONG_TEXT = 'Electrical connection, mounting and rating of each pump shall follow the supplier datasheet, with a protected supply line, a fuse sized to the stall current and a connector rated for the bottom zone humidity and temperature.';

/** The rich fixture plus a connector with long part and port names that refines a requirement with a long text. */
function longInput(scope: 'full' | 'requirements' = 'full'): SystemReportInput {
  const input = richReportInput();
  const R = input.repository as any;
  R.usages.u_bottom = { id: 'u_bottom', kind: 'part', name: 'bottomZoneHeatingAssemblyWithCirculationPump', namespace: [], ownerId: 'blk_veh', typeId: 'blk_pt' };
  R.usages.u_water = { id: 'u_water', kind: 'part', name: 'waterPathDistributionManifoldAssembly', namespace: [], ownerId: 'blk_veh', typeId: 'blk_ch' };
  R.connectors.con_long = {
    id: 'con_long', kind: 'connector', ownerId: 'blk_veh', sourcePortId: 'pp_pump', targetPortId: 'pp_supply',
    sourceEnd: { path: ['u_bottom'], portId: 'pp_pump' }, targetEnd: { path: ['u_water'], portId: 'pp_supply' },
  };
  R.relationships.rel_long = { id: 'rel_long', kind: 'refine', sourceId: 'con_long', targetId: 'req_noise' };
  R.requirements.req_noise = { ...R.requirements.req_noise, text: LONG_TEXT, owner: 'Electrical team', priority: 'critical' };
  input.hierarchy.blocks = input.hierarchy.blocks.map(b => (b.id === 'req_noise'
    ? { ...b, description: LONG_TEXT, assignedTo: 'Electrical team', priority: 'Critical' } as BlockData
    : b.id === 'req_range' ? { ...b, assignedTo: 'Powertrain team' } as BlockData : b));
  return { ...input, scope };
}

function sectionBody(html: string, id: string): string {
  const start = html.indexOf(`id="${id}"`);
  const next = html.slice(start + 1).search(/<h[23] id="sec-/);
  return html.slice(start, next < 0 ? undefined : start + 1 + next);
}
const tableOf = (body: string) => /<table class="data req-by-element"[\s\S]*?<\/table>/.exec(body)![0];

describe('Requirements and assigned elements: table content', () => {
  const full = buildSystemReport(longInput());
  const table = tableOf(sectionBody(full, sectionId('3.5')));

  it('shows priority and assignee for every requirement row', () => {
    expect(table).toMatch(/<thead><tr><th>Id<\/th><th>Name<\/th><th>Text<\/th><th>Priority<\/th><th>Assigned to<\/th><th>Link<\/th><\/tr><\/thead>/);
    const noise = /<tr>(?:(?!<\/tr>)[\s\S])*href="#req-req_noise"(?:(?!<\/tr>)[\s\S])*<\/tr>/.exec(table)![0];
    expect(noise).toContain('Critical');
    expect(noise).toContain('Electrical team');
    expect(noise).toContain('&laquo;refine&raquo;');
    const range = /<tr>(?:(?!<\/tr>)[\s\S])*href="#req-req_range"(?:(?!<\/tr>)[\s\S])*<\/tr>/.exec(table)![0];
    expect(range).toContain('Powertrain team');
  });

  it('writes each element group row across the whole table width', () => {
    const groupRows = [...table.matchAll(/<tr class="req-group[^"]*">([\s\S]*?)<\/tr>/g)].map(m => m[1]);
    expect(groupRows.length).toBeGreaterThan(0);
    for (const row of groupRows) expect(row).toMatch(/^<td colspan="6">(?:(?!<td)[\s\S])*<\/td>$/);
    expect(table).toMatch(/<tr class="req-group"><td colspan="6">&laquo;connector&raquo; (?:(?!<\/tr>)[\s\S])*bottomZoneHeatingAssemblyWithCirculationPump/);
  });

  it('does the same in the requirements report (2.5)', () => {
    const req = buildSystemReport(longInput('requirements'));
    const t = tableOf(sectionBody(req, sectionId('2.5')));
    expect(t).toContain('<th>Assigned to</th>');
    expect(t).toMatch(/<tr class="req-group"><td colspan="6">/);
  });
});

// ---------------------------------------------------------------------------
// Layout in a real browser, at the report's page width.
// ---------------------------------------------------------------------------

let browser: Browser | undefined;
let page: Page;

interface CellBox { table: string; col: number; width: number; height: number; text: string }

async function cellBoxes(html: string): Promise<{ cells: CellBox[]; overflow: { table: string; by: number }[] }> {
  await page.setContent(html, { waitUntil: 'load' });
  return page.evaluate(() => {
    const report = document.querySelector('.report') as HTMLElement;
    const content = report.getBoundingClientRect();
    const padR = parseFloat(getComputedStyle(report).paddingRight) || 0;
    const tables = [...document.querySelectorAll('.report table.data')] as HTMLTableElement[];
    const cells: CellBox[] = [];
    const overflow: { table: string; by: number }[] = [];
    for (const t of tables) {
      const name = t.className;
      const by = Math.round(t.getBoundingClientRect().right - (content.right - padR));
      if (by > 1) overflow.push({ table: name, by });
      for (const tr of t.querySelectorAll('tbody tr')) {
        [...tr.children].forEach((td, col) => {
          const r = td.getBoundingClientRect();
          cells.push({ table: name, col, width: Math.round(r.width), height: Math.round(r.height), text: (td.textContent || '').trim() });
        });
      }
    }
    return { cells, overflow };
  });
}

beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
}, 60_000);
afterAll(async () => { await browser?.close(); });

describe.each(['full', 'requirements'] as const)('requirement tables in the %s report read as lines', scope => {
  it('never squeezes a requirement cell to a sliver, never runs off the page', async () => {
    const { cells, overflow } = await cellBoxes(buildSystemReport(longInput(scope)));
    const reqTables = cells.filter(c => /req-(by-element|by-block|table|only)/.test(c.table));
    expect(reqTables.length).toBeGreaterThan(0);
    // A cell with real text is at least ~4 characters wide, so words are written along a line.
    const slivers = reqTables.filter(c => c.text.length >= 4 && c.width < 40);
    expect(slivers, JSON.stringify(slivers.slice(0, 5))).toEqual([]);
    // The long requirement text wraps into a few lines, not a column of letters.
    const tall = reqTables.filter(c => c.height > 260);
    expect(tall, JSON.stringify(tall.slice(0, 3).map(c => ({ ...c, text: c.text.slice(0, 40) })))).toEqual([]);
    expect(overflow.filter(o => /req-/.test(o.table))).toEqual([]);
  }, 60_000);
});
