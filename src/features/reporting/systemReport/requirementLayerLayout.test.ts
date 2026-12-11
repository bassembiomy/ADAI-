/**
 * Acceptance (Opus): layout quality of the generated requirement-layer diagrams (3.4 Requirements only,
 * 3.5 Requirements and assigned elements). For easy reading: no box overlaps another box, no line runs through a
 * box or on top of another line, no label overlaps a box or another label, nothing is cut off, and the diagram reads
 * in one direction (owner above owned requirement; assigned elements on one tier, requirements on another).
 */
import { describe, expect, it } from 'vitest';
import { buildSystemReport } from './buildSystemReport';
import { richReportInput } from './systemReport.fixture';
import type { SystemReportInput } from './buildSystemReport';
import { edgeNodeCollisions, figuresOf, labelCollisions, outsideViewBox, parseFigure, type FigureGeometry } from '../figureGeometry.testutil';
import { boxesIntersect, type Pt } from '../reportSvgGeometry';

function sectionBody(html: string, id: string): string {
  const open = new RegExp(`<h([2-6]) id="${id}"`).exec(html);
  expect(open, `heading ${id}`).not.toBeNull();
  const level = Number(open![1]);
  const rest = html.slice(open!.index + 10);
  const next = new RegExp(`<h[2-${level}] id="`).exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

function nodeOverlaps(g: FigureGeometry): string[] {
  const out: string[] = [];
  for (let i = 0; i < g.nodes.length; i++) {
    for (let j = i + 1; j < g.nodes.length; j++) {
      if (boxesIntersect(g.nodes[i], g.nodes[j], -4)) out.push(`node ${g.nodes[i].id} overlaps node ${g.nodes[j].id} (or is closer than 4px)`);
    }
  }
  return out;
}

/** `edge-rl<n>-<source>-<target>-<kind>` (generated layer diagrams): source and kind of a drawn edge. */
const edgeEnds = (id: string) => { const m = /edge-rl\d+-([^-]+)-([^-]+)-(\w+)$/.exec(id); return m ? { source: m[1], target: m[2], kind: m[3] } : undefined; };
/** Two «contains» lines of the same owner may share a trunk (one tree, organisation-chart style). */
const sameTrunk = (a: string, b: string) => { const x = edgeEnds(a); const y = edgeEnds(b); return !!x && !!y && x.kind === 'contains' && y.kind === 'contains' && x.source === y.source; };

/** Two different connections drawn on top of each other: collinear horizontal / vertical runs sharing more than 6px. */
function edgeOverlaps(g: FigureGeometry): string[] {
  const segs = (pts: Pt[]) => pts.slice(1).map((p, i) => [pts[i], p] as const);
  const out: string[] = [];
  for (let i = 0; i < g.edges.length; i++) {
    for (let j = i + 1; j < g.edges.length; j++) {
      if (sameTrunk(g.edges[i].id, g.edges[j].id)) continue;
      let hit = false;
      for (const [a, b] of segs(g.edges[i].points)) {
        for (const [c, d] of segs(g.edges[j].points)) {
          const vertical = Math.abs(a.x - b.x) < 0.5 && Math.abs(c.x - d.x) < 0.5 && Math.abs(a.x - c.x) < 1.5;
          const horizontal = Math.abs(a.y - b.y) < 0.5 && Math.abs(c.y - d.y) < 0.5 && Math.abs(a.y - c.y) < 1.5;
          let shared = 0;
          if (vertical) shared = Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
          if (horizontal) shared = Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x));
          if (shared > 6) { hit = true; break; }
        }
        if (hit) break;
      }
      if (hit) out.push(`${g.edges[i].id} runs on top of ${g.edges[j].id}`);
    }
  }
  return out;
}

/** Points where a horizontal run of one connection crosses a vertical run of another. */
function crossings(g: FigureGeometry): number {
  const segs = (pts: Pt[]) => pts.slice(1).map((p, i) => [pts[i], p] as const);
  let n = 0;
  for (let i = 0; i < g.edges.length; i++) {
    for (let j = i + 1; j < g.edges.length; j++) {
      for (const [a, b] of segs(g.edges[i].points)) {
        for (const [c, d] of segs(g.edges[j].points)) {
          const h1 = Math.abs(a.y - b.y) < 0.5; const h2 = Math.abs(c.y - d.y) < 0.5;
          if (h1 === h2) continue;
          const [p, q, u, v] = h1 ? [a, b, c, d] : [c, d, a, b];
          const x = u.x; const y = p.y;
          if (x > Math.min(p.x, q.x) + 1 && x < Math.max(p.x, q.x) - 1 && y > Math.min(u.y, v.y) + 1 && y < Math.max(u.y, v.y) - 1) n++;
        }
      }
    }
  }
  return n;
}

function expectReadable(figure: string, name: string): FigureGeometry {
  const g = parseFigure(figure);
  expect(g.nodes.length, `${name}: nodes`).toBeGreaterThan(0);
  expect(nodeOverlaps(g), `${name}: boxes over each other`).toEqual([]);
  expect(edgeNodeCollisions(g), `${name}: lines through boxes`).toEqual([]);
  expect(edgeOverlaps(g), `${name}: lines over each other`).toEqual([]);
  expect(labelCollisions(g), `${name}: labels over boxes or labels`).toEqual([]);
  expect(outsideViewBox(g), `${name}: cut off`).toEqual([]);
  return g;
}

/** A larger model: 12 requirements in a containment tree with derive links, 6 blocks, an activity, test cases. */
function denseInput(): SystemReportInput {
  const input = richReportInput();
  const R = input.repository as any;
  const blocks = input.hierarchy.blocks as any[];
  const rels = input.hierarchy.relationships as any[];
  const addReq = (id: string, rid: string, name: string, ownerReq?: string) => {
    R.requirements[id] = { id, kind: 'requirement', name, namespace: [], ownerId: ownerReq ?? 'pkg_struct', requirementId: rid, text: `${name} shall be met.`, status: 'draft', priority: 'medium' };
    blocks.push({ id, name, stereotype: 'requirement', reqId: rid, description: `${name} shall be met.`, status: 'draft', priority: 'medium', x: 0, y: 0, width: 160, height: 100, properties: [], operations: [], constraints: [], classes: [], ports: [] });
    if (ownerReq) rels.push({ id: `hc_${id}`, sourceId: ownerReq, targetId: id, type: 'requirementContainment', label: '' });
  };
  addReq('rq_perf', 'REQ-010', 'Performance requirements group');
  addReq('rq_acc', 'REQ-011', 'Acceleration 0-100 km/h within 7 seconds', 'rq_perf');
  addReq('rq_brk', 'REQ-012', 'Braking distance from 100 km/h', 'rq_perf');
  addReq('rq_eff', 'REQ-013', 'Energy efficiency', 'rq_perf');
  addReq('rq_therm', 'REQ-014', 'Battery thermal limits', 'rq_eff');
  addReq('rq_regen', 'REQ-015', 'Regenerative braking recovery', 'rq_eff');
  addReq('rq_safety', 'REQ-020', 'Functional safety group');
  addReq('rq_asil', 'REQ-021', 'ASIL-D torque monitoring', 'rq_safety');
  const rel = (id: string, kind: string, s: string, t: string) => { R.relationships[id] = { id, kind, sourceId: s, targetId: t }; };
  rel('d_a', 'deriveReqt', 'rq_regen', 'rq_brk');
  rel('d_b', 'deriveReqt', 'rq_asil', 'req_safe');
  rel('d_c', 'deriveReqt', 'rq_therm', 'req_range');
  // Many-to-many assignments: one requirement with three elements, one element with four requirements.
  for (const [i, [s, t, k]] of ([
    ['blk_eng', 'rq_acc', 'satisfy'], ['blk_gb', 'rq_acc', 'satisfy'], ['blk_pt', 'rq_acc', 'refine'],
    ['blk_ch', 'rq_brk', 'satisfy'], ['blk_veh', 'rq_brk', 'trace'], ['blk_veh', 'rq_eff', 'satisfy'],
    ['blk_veh', 'rq_asil', 'allocate'], ['blk_pt', 'rq_regen', 'satisfy'], ['blk_pt', 'rq_therm', 'satisfy'],
    ['blk_val', 'req_noise', 'satisfy'], ['act_drive', 'rq_regen', 'refine'],
  ] as const).entries()) rel(`a_${i}`, k, s, t);
  R.verificationCases.vc_brake = { id: 'vc_brake', kind: 'verificationCase', name: 'Brake distance test', namespace: [], method: 'test', verifiesRequirementIds: ['rq_brk', 'rq_regen'] };
  return input;
}

describe.each([
  ['the example model', () => richReportInput()],
  ['a larger model', denseInput],
])('requirement layer diagrams of %s', (_name, make) => {
  const html = buildSystemReport(make());
  const only = figuresOf(sectionBody(html, 'sec-3-4'));
  const assigned = figuresOf(sectionBody(html, 'sec-3-5'));

  it('draws both diagrams', () => {
    expect(only.length).toBeGreaterThan(0);
    expect(assigned.length).toBeGreaterThan(0);
  });

  it('3.4 Requirements only: no overlaps of boxes, lines or labels; nothing cut off', () => {
    only.forEach((f, i) => expectReadable(f, `3.4 view ${i + 1}`));
  });

  it('3.5 Requirements and assigned elements: no overlaps of boxes, lines or labels; nothing cut off', () => {
    assigned.forEach((f, i) => expectReadable(f, `3.5 view ${i + 1}`));
  });

  it('keeps line crossings to a minimum (none in the example model, at most one per four lines in the larger one)', () => {
    const dense = _name !== 'the example model';
    for (const f of [...only, ...assigned]) {
      const g = parseFigure(f);
      const caption = /aria-label="([^"]*)"/.exec(f)?.[1] ?? '';
      expect(crossings(g), `${caption}: line crossings`).toBeLessThanOrEqual(dense ? Math.floor(g.edges.length / 4) : 0);
    }
  });

  it('3.4 reads top-down: an owning requirement is drawn above the requirements it contains', () => {
    const input = make();
    const pairs: [string, string][] = [
      ...input.hierarchy.relationships.filter(r => r.type === 'requirementContainment').map(r => [r.sourceId, r.targetId] as [string, string]),
    ];
    let checked = 0;
    for (const f of only) {
      const g = parseFigure(f);
      const at = new Map(g.nodes.map(n => [n.id, n]));
      for (const [owner, owned] of pairs) {
        const a = at.get(owner); const b = at.get(owned);
        if (!a || !b) continue;
        checked++;
        expect(a.y + a.height, `${owner} above ${owned}`).toBeLessThanOrEqual(b.y);
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('3.5 reads in tiers: every assigned element is on one side, every requirement on the other', () => {
    const input = make();
    const reqIds = new Set([...Object.keys(input.repository.requirements), ...input.hierarchy.blocks.filter(b => b.stereotype === 'requirement').map(b => b.id)]);
    for (const f of assigned) {
      const g = parseFigure(f);
      const reqs = g.nodes.filter(n => reqIds.has(n.id));
      const others = g.nodes.filter(n => !reqIds.has(n.id));
      expect(reqs.length).toBeGreaterThan(0);
      expect(others.length).toBeGreaterThan(0);
      const lowestElement = Math.max(...others.map(n => n.y + n.height));
      const highestRequirement = Math.min(...reqs.map(n => n.y));
      expect(lowestElement, 'elements above requirements').toBeLessThanOrEqual(highestRequirement);
    }
  });
});
