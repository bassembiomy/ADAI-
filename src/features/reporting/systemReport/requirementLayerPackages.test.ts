/**
 * Acceptance (Opus): on a model the size of the user's (≈180 requirements in nested packages, 40 blocks, connectors
 * satisfying interface requirements) the requirement layers are split by requirement package, and every figure is
 * readable on an A4 page: no figure wider than 1100 or taller than 1500 diagram units (≥ 70 % scale on the page),
 * with no overlapping boxes, lines or labels. Connectors are named by their ends, not «element» Assembly.
 */
import { describe, expect, it } from 'vitest';
import { createEmptyRepository } from '../../../engine/sysml/model';
import { buildTraceabilityMatrix, computeCoverageMetrics } from '../../../engine/sysml/rtm';
import type { BlockData } from '../../../types/sysml_types';
import { buildSystemReport, type SystemReportInput } from './buildSystemReport';
import { edgeNodeCollisions, figuresOf, labelCollisions, outsideViewBox, parseFigure, type FigureGeometry } from '../figureGeometry.testutil';
import { boxesIntersect, type Pt } from '../reportSvgGeometry';

const MAX_W = 1100;
const MAX_H = 1500;

// ---------------------------------------------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------------------------------------------
const LEAVES: [string, string, string, number][] = [
  // [package id, parent group, leaf name, requirement count]
  // Created first, but "9 …" and "10 …" sort after "07 …" in the model tree (names compared with numbers as numbers).
  ['p1001', 'g10', '10.1 Extra leaf', 3],
  ['p0901', 'g09', '9.1 Misc leaf', 3],
  ['p0101', 'g01', '01.01 Cooking Functions', 25],
  ['p0102', 'g01', '01.02 User Operation', 15],
  ['p0103', 'g01', '01.03 Performance', 9],
  ['p0104', 'g01', '01.04 Physical Architecture', 14],
  ['p0201', 'g02', '02.01 Power Board', 25],
  ['p0202', 'g02', '02.02 Controller', 7],
  ['p0203', 'g02', '02.03 Touch Panel Board', 13],
  ['p0701', 'g07', '07.01 Power Board and Controller', 40],
  ['p0702', 'g07', '07.02 Door and Handle', 32],
];
const GROUPS: Record<string, string> = { g10: '10 Extra', g09: '9 Misc', g01: '01 System', g02: '02 Hardware', g07: '07 Interface' };
/** Requirements placed directly in a parent package (next to its sub-packages). */
const DIRECT: [string, number][] = [['g02', 4]];
const PKG_NAME: Record<string, string> = { ...GROUPS, ...Object.fromEntries(LEAVES.map(l => [l[0], l[2]])) };
/** The package outline as the model tree shows it, with the section numbers each requirement section must use. */
const OUTLINE: [string, string, number][] = [
  // [relative number, package name, heading level]
  ['1', '01 System', 4], ['1.1', '01.01 Cooking Functions', 5], ['1.2', '01.02 User Operation', 5], ['1.3', '01.03 Performance', 5], ['1.4', '01.04 Physical Architecture', 5],
  ['2', '02 Hardware', 4], ['2.1', '02.01 Power Board', 5], ['2.2', '02.02 Controller', 5], ['2.3', '02.03 Touch Panel Board', 5],
  ['3', '07 Interface', 4], ['3.1', '07.01 Power Board and Controller', 5], ['3.2', '07.02 Door and Handle', 5],
  ['4', '9 Misc', 4], ['4.1', '9.1 Misc leaf', 5],
  ['5', '10 Extra', 4], ['5.1', '10.1 Extra leaf', 5],
];
const BLOCKS = 40;

interface Built { input: SystemReportInput; reqPkg: Map<string, string>; assignments: [string, string][]; containment: [string, string][]; connectorIds: string[] }

function build(): Built {
  const repo = createEmptyRepository();
  const R = repo as any;
  R.revision = 968;
  for (const [id, name] of Object.entries(GROUPS)) R.packages[id] = { id, kind: 'package', name, namespace: [], ownerId: 'model' };
  for (const [id, parent, name] of LEAVES) R.packages[id] = { id, kind: 'package', name, namespace: [], ownerId: parent };
  R.packages.pkg_arch = { id: 'pkg_arch', kind: 'package', name: 'Architecture', namespace: [], ownerId: 'model' };

  const hierarchyBlocks: BlockData[] = [];
  for (let b = 0; b < BLOCKS; b++) {
    const id = `blk${b}`;
    R.definitions[id] = {
      id, kind: 'block', name: `Component ${b}`, namespace: [], ownerId: 'pkg_arch', isAbstract: false, isLeaf: false,
      properties: [], operations: [], constraints: [],
      ports: [{ id: `${id}_in`, name: `in${b}`, direction: 'in' }, { id: `${id}_out`, name: `out${b}`, direction: 'out' }],
    };
    hierarchyBlocks.push({ id, name: `Component ${b}`, stereotype: 'block', x: 0, y: 0, width: 160, height: 100, properties: [], operations: [], constraints: [], classes: [], ports: [] } as BlockData);
  }
  // A system block with parts, owning the interface connectors.
  R.definitions.sys = { id: 'sys', kind: 'block', name: 'Product', namespace: [], ownerId: 'pkg_arch', isAbstract: false, isLeaf: false, properties: [], operations: [], constraints: [], ports: [] };
  for (let b = 0; b < 10; b++) R.usages[`pu${b}`] = { id: `pu${b}`, kind: 'part', name: `unit${b}`, ownerId: 'sys', typeId: `blk${b}`, multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } };
  const connectorIds: string[] = [];
  for (let c = 0; c < 20; c++) {
    const a = c % 10; const b = (c + 3) % 10;
    const id = `conn${c}`;
    connectorIds.push(id);
    R.connectors[id] = {
      id, kind: c % 3 === 0 ? 'delegation' : 'assembly', ownerId: 'sys',
      sourcePortId: `blk${a}_out`, targetPortId: `blk${b}_in`,
      sourceEnd: { path: [`pu${a}`], portId: `blk${a}_out` }, targetEnd: { path: [`pu${b}`], portId: `blk${b}_in` },
    };
  }

  const reqPkg = new Map<string, string>();
  const assignments: [string, string][] = [];
  const containment: [string, string][] = [];
  let n = 0; let relN = 0;
  const rel = (kind: string, s: string, t: string) => { const id = `rel${relN++}`; R.relationships[id] = { id, kind, sourceId: s, targetId: t }; };
  for (const [pkg, count] of [...LEAVES.map(l => [l[0], l[3]] as [string, number]), ...DIRECT]) {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = `rq${n}`; n++;
      // Every fifth requirement starts a small containment tree (owner = a requirement), like grouped requirements.
      // In 07.02 one group requirement owns 20 requirements: too many for one row under it.
      const wide = pkg === 'p0702' && i >= 1 && i <= 20;
      const owner = wide ? ids[0] : (pkg === 'p0702' && i > 20 ? ((i - 21) % 5 !== 0 ? ids[i - ((i - 21) % 5)] : pkg) : (i % 5 !== 0 && ids.length ? ids[i - (i % 5)] : pkg));
      R.requirements[id] = {
        id, kind: 'requirement', name: `Requirement ${n} of ${pkg}`, namespace: [], ownerId: owner,
        requirementId: `REQ-${String(n).padStart(3, '0')}`, text: `Requirement ${n} shall hold.`, status: 'approved', version: '1', priority: 'medium',
      };
      if (owner !== pkg) containment.push([owner, id]);
      reqPkg.set(id, pkg);
      ids.push(id);
      if (i % 7 === 3 && i > 0) rel('deriveReqt', id, ids[i - 2]);
      if (pkg.startsWith('p07')) {
        const conn = connectorIds[(n * 7) % connectorIds.length];
        rel('satisfy', conn, id); assignments.push([conn, id]);
      } else {
        const b1 = `blk${(n * 3) % BLOCKS}`;
        rel('satisfy', b1, id); assignments.push([b1, id]);
        if (i % 4 === 0) { const b2 = `blk${(n * 3 + 11) % BLOCKS}`; rel(i % 8 === 0 ? 'refine' : 'trace', b2, id); assignments.push([b2, id]); }
      }
    }
  }
  // A few derivations across packages.
  rel('deriveReqt', 'rq30', 'rq2'); rel('deriveReqt', 'rq120', 'rq60');

  const matrix = buildTraceabilityMatrix(repo);
  const input: SystemReportInput = {
    projectName: 'Large', author: 'A', engineVersion: '1', generatedAt: new Date('2026-12-03T00:00:00Z'), repository: repo,
    hierarchy: { blocks: hierarchyBlocks, parts: [], connectors: [], relationships: [], states: [], layers: [], transitions: [], junctions: [] },
    diagnostics: { errors: [], removedRelationshipIds: [], removedConnectorIds: [] },
    traceability: { matrix, metrics: computeCoverageMetrics(matrix), repositoryRevision: repo.revision, diagnostics: [] },
  };
  return { input, reqPkg, assignments, containment, connectorIds };
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------
function sectionBody(html: string, id: string): string {
  const open = new RegExp(`<h([2-6]) id="${id}"`).exec(html);
  expect(open, `heading ${id}`).not.toBeNull();
  const level = Number(open![1]);
  const rest = html.slice(open!.index + 10);
  const next = new RegExp(`<h[2-${level}] id="`).exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

interface Sub { number: string; title: string; level: number; id: string; body: string }
/** Every h4-h6 heading inside a section, with the html up to the next heading of any level. */
function outline(html: string, parent: string): Sub[] {
  const body = sectionBody(html, `sec-${parent.replace(/\./g, '-')}`);
  const re = /<h([4-6]) id="([^"]+)"[^>]*><span class="sec-no">([^<]+)<\/span> ([^<]*)<\/h[4-6]>/g;
  const heads = [...body.matchAll(re)];
  return heads.map((m, i) => ({ level: Number(m[1]), id: m[2], number: m[3], title: m[4], body: body.slice(m.index! + m[0].length, i + 1 < heads.length ? heads[i + 1].index : undefined) }));
}

function nodeOverlaps(g: FigureGeometry): string[] {
  const out: string[] = [];
  for (let i = 0; i < g.nodes.length; i++) for (let j = i + 1; j < g.nodes.length; j++) {
    if (boxesIntersect(g.nodes[i], g.nodes[j], -4)) out.push(`${g.nodes[i].id} / ${g.nodes[j].id}`);
  }
  return out;
}

const segs = (pts: Pt[]) => pts.slice(1).map((p, i) => [pts[i], p] as const);

/** `edge-rl<n>-<source>-<target>-<kind>` (generated layer diagrams): source and kind of a drawn edge. */
const edgeEnds = (id: string) => { const m = /edge-rl\d+-([^-]+)-([^-]+)-(\w+)$/.exec(id); return m ? { source: m[1], target: m[2], kind: m[3] } : undefined; };
/** Two «contains» lines of the same owner may share a trunk (one tree, organisation-chart style). */
const sameTrunk = (a: string, b: string) => { const x = edgeEnds(a); const y = edgeEnds(b); return !!x && !!y && x.kind === 'contains' && y.kind === 'contains' && x.source === y.source; };

function edgeOverlaps(g: FigureGeometry): string[] {
  const out: string[] = [];
  for (let i = 0; i < g.edges.length; i++) for (let j = i + 1; j < g.edges.length; j++) {
    if (sameTrunk(g.edges[i].id, g.edges[j].id)) continue;
    let hit = false;
    for (const [a, b] of segs(g.edges[i].points)) {
      for (const [c, d] of segs(g.edges[j].points)) {
        const v = Math.abs(a.x - b.x) < 0.5 && Math.abs(c.x - d.x) < 0.5 && Math.abs(a.x - c.x) < 1.5;
        const h = Math.abs(a.y - b.y) < 0.5 && Math.abs(c.y - d.y) < 0.5 && Math.abs(a.y - c.y) < 1.5;
        let shared = 0;
        if (v) shared = Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
        if (h) shared = Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x));
        if (shared > 6) { hit = true; break; }
      }
      if (hit) break;
    }
    if (hit) out.push(`${g.edges[i].id} / ${g.edges[j].id}`);
  }
  return out;
}

function crossings(g: FigureGeometry): number {
  let n = 0;
  for (let i = 0; i < g.edges.length; i++) for (let j = i + 1; j < g.edges.length; j++) {
    for (const [a, b] of segs(g.edges[i].points)) for (const [c, d] of segs(g.edges[j].points)) {
      const h1 = Math.abs(a.y - b.y) < 0.5; const h2 = Math.abs(c.y - d.y) < 0.5;
      if (h1 === h2) continue;
      const [p, q, u, v] = h1 ? [a, b, c, d] : [c, d, a, b];
      if (u.x > Math.min(p.x, q.x) + 1 && u.x < Math.max(p.x, q.x) - 1 && p.y > Math.min(u.y, v.y) + 1 && p.y < Math.max(u.y, v.y) - 1) n++;
    }
  }
  return n;
}

const nodeIdsOf = (figure: string) => new Set(parseFigure(figure).nodes.map(x => x.id));
const caption = (f: string) => /aria-label="([^"]*)"/.exec(f)?.[1] ?? '';

// ---------------------------------------------------------------------------------------------------------------
const model = build();
const started = Date.now();
const html = buildSystemReport(model.input);
const buildMs = Date.now() - started;
const only = outline(html, '3.4');
const assigned = outline(html, '3.5');
const ALL_PKGS = [...LEAVES.map(l => l[0]), ...DIRECT.map(d => d[0])];
/** The section of a package inside 3.x (the heading titled with the package name). */
const pkgSection = (subs: Sub[], pkg: string): Sub => {
  const s = subs.find(x => x.title === PKG_NAME[pkg]);
  expect(s, `section for ${PKG_NAME[pkg]}`).toBeDefined();
  return s!;
};
const expectOutline = (section: string) => {
  const subs = outline(html, section);
  expect(subs.map(x => `${x.number} ${x.title}`)).toEqual(OUTLINE.map(([n, t]) => `${section}.${n} ${t}`));
  expect(subs.map(x => x.level)).toEqual(OUTLINE.map(o => o[2]));
  for (const x of subs) expect(html, `contents entry ${x.number}`).toContain(`<a href="#${x.id}">`);
};

describe('requirement layers on a large model: split by package', () => {
  it('builds the report in reasonable time', () => {
    expect(buildMs).toBeLessThan(20_000);
  });

  for (const section of ['3.2', '3.3', '3.4', '3.5']) {
    it(`${section} follows the model's package tree: nested numbered headings, in the model tree's order`, () => expectOutline(section));
  }

  it('3.4 draws every requirement in its own package section and in no other', () => {
    for (const pkg of ALL_PKGS) {
      const sec = pkgSection(only, pkg);
      const drawn = new Set(figuresOf(sec.body).flatMap(f => [...nodeIdsOf(f)]));
      for (const [req, p] of model.reqPkg) {
        if (p === pkg) expect(drawn.has(req), `${req} in ${pkg}`).toBe(true);
        else expect(drawn.has(req), `${req} (of ${p}) not in ${pkg}`).toBe(false);
      }
      expect(sec.body, `${pkg} table`).toContain('class="data req-only"');
    }
  });

  it('3.2 gives each package its own requirement table with exactly its requirements', () => {
    const subs = outline(html, '3.2');
    for (const pkg of ALL_PKGS) {
      const sec = pkgSection(subs, pkg);
      expect(sec.body, `${pkg} table`).toContain('class="data req-table"');
      const linked = new Set([...sec.body.matchAll(/href="#req-([^"]+)"/g)].map(m => m[1]));
      for (const [req, p] of model.reqPkg) expect(linked.has(req), `${req} (of ${p}) in 3.2 ${PKG_NAME[pkg]}`).toBe(p === pkg);
    }
  });

  it('3.2 lists a package\'s requirements in the model tree\'s order (names compared with numbers as numbers), contained ones under their owner', () => {
    const sec = pkgSection(outline(html, '3.2'), 'p0101');
    const rows = [...sec.body.matchAll(/<div style="padding-left:(\d+)px">[^<]*<a href="#req-[^"]+"><strong>([^<]+)<\/strong>/g)].map(m => ({ level: Number(m[1]), name: m[2] }));
    const top = rows.filter(r => r.level === 0).map(r => r.name);
    expect(top.length).toBe(5);
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    expect(top).toEqual([...top].sort(collator.compare));
    expect(top[0]).toBe('Requirement 7 of p0101'); // numeric order: 7 before 12 (plain string order would put 12 first)
  });

  it('3.3 puts every requirement specification under its own package heading', () => {
    const subs = outline(html, '3.3');
    for (const pkg of ALL_PKGS) {
      const sec = pkgSection(subs, pkg);
      const specs = new Set([...sec.body.matchAll(/<div class="req-spec" id="req-([^"]+)"/g)].map(m => m[1]));
      for (const [req, p] of model.reqPkg) expect(specs.has(req), `${req} (of ${p}) in 3.3 ${PKG_NAME[pkg]}`).toBe(p === pkg);
    }
  });

  it('3.4 keeps a contained requirement in the same figure as its owner, owner above', () => {
    for (const [owner, owned] of model.containment) {
      const s = pkgSection(only, model.reqPkg.get(owner)!);
      const fig = figuresOf(s.body).find(f => nodeIdsOf(f).has(owned));
      expect(fig, `figure with ${owned}`).toBeDefined();
      const g = parseFigure(fig!);
      const a = g.nodes.find(x => x.id === owner); const b = g.nodes.find(x => x.id === owned)!;
      expect(a, `${owner} drawn with ${owned}`).toBeDefined();
      expect(a!.y + a!.height, `${owner} above ${owned}`).toBeLessThanOrEqual(b.y);
    }
  });

  it('3.5 draws every assignment (element and requirement together) in the requirement\'s package subsection', () => {
    for (const [element, req] of model.assignments) {
      const s = pkgSection(assigned, model.reqPkg.get(req)!);
      const together = figuresOf(s.body).some(f => { const ids = nodeIdsOf(f); return ids.has(element) && ids.has(req); });
      expect(together, `${element} -> ${req}`).toBe(true);
    }
  });

  it('3.5 puts the elements on the tier above the requirements in every figure', () => {
    const reqIds = new Set(model.reqPkg.keys());
    for (const s of assigned) for (const f of figuresOf(s.body)) {
      const g = parseFigure(f);
      const reqs = g.nodes.filter(x => reqIds.has(x.id)); const others = g.nodes.filter(x => !reqIds.has(x.id));
      if (!reqs.length || !others.length) continue;
      expect(Math.max(...others.map(x => x.y + x.height)), caption(f)).toBeLessThanOrEqual(Math.min(...reqs.map(x => x.y)));
    }
  });

  it('every requirement-layer figure fits an A4 page at 70 % scale or more', () => {
    const figs = [...only, ...assigned].flatMap(s => figuresOf(s.body));
    expect(figs.length).toBeGreaterThanOrEqual(LEAVES.length * 2);
    for (const f of figs) {
      const { viewBox } = parseFigure(f);
      expect(viewBox.width, `${caption(f)} width`).toBeLessThanOrEqual(MAX_W);
      expect(viewBox.height, `${caption(f)} height`).toBeLessThanOrEqual(MAX_H);
    }
  });

  it('every requirement-layer figure has no overlapping boxes, lines or labels, nothing cut off, few crossings', () => {
    for (const s of [...only, ...assigned]) for (const f of figuresOf(s.body)) {
      const g = parseFigure(f); const c = caption(f);
      expect(nodeOverlaps(g), `${c}: boxes`).toEqual([]);
      expect(edgeNodeCollisions(g), `${c}: lines through boxes`).toEqual([]);
      expect(edgeOverlaps(g), `${c}: lines over lines`).toEqual([]);
      expect(labelCollisions(g), `${c}: labels`).toEqual([]);
      expect(outsideViewBox(g), `${c}: cut off`).toEqual([]);
      expect(crossings(g), `${c}: crossings`).toBeLessThanOrEqual(Math.floor(g.edges.length / 4));
    }
  });

  it('names connectors by their ends («connector» unit0.out0 → unit3.in3), never «element» Assembly / Delegation', () => {
    const sec = sectionBody(html, 'sec-3-5');
    expect(sec).not.toMatch(/(«|&laquo;)element(»|&raquo;)\s*(<[^>]+>\s*)*(Assembly|Delegation)/);
    expect(sec).toMatch(/(«|&laquo;)connector(»|&raquo;)/);
    // conn0 joins unit0.out0 to unit3.in3
    expect(sec).toMatch(/unit0\.out0\s*(→|&#8594;|&rarr;|-&gt;)\s*unit3\.in3/);
    for (const s of assigned) {
      const groupLabels = [...s.body.matchAll(/<tr class="req-group"><td>([\s\S]*?)<\/td>/g)].map(m => m[1].replace(/<[^>]+>/g, '').trim());
      const connectorLabels = groupLabels.filter(l => /connector/.test(l));
      expect(new Set(connectorLabels).size, `${s.title}: connector groups are distinguishable`).toBe(connectorLabels.length);
    }
  });
});

describe('requirement layers on a large model: reading order inside each view', () => {
  const reqIds = new Set(model.reqPkg.keys());
  const rowsOf = (nodes: { y: number }[]) => new Set(nodes.map(n => Math.round(n.y))).size;

  it('3.5 shows each view as two bands: elements in one row above, requirements in ONE row below (no staggered rows)', () => {
    for (const s of assigned) for (const f of figuresOf(s.body)) {
      const g = parseFigure(f);
      const reqs = g.nodes.filter(x => reqIds.has(x.id));
      expect(rowsOf(reqs), `${caption(f)}: requirement rows`).toBe(1);
      const elements = g.nodes.filter(x => !reqIds.has(x.id));
      // Elements may wrap only when one requirement alone has more elements than fit on one row.
      expect(rowsOf(elements), `${caption(f)}: element rows`).toBe(1);
    }
  });

  it('3.4 keeps every containment tree in its own columns: the requirements contained by different owners do not interleave', () => {
    const ownerOf = new Map(model.containment.map(([o, c]) => [c, o]));
    for (const s of only) for (const f of figuresOf(s.body)) {
      const g = parseFigure(f);
      const byOwner = new Map<string, { lo: number; hi: number; y: number }[]>();
      for (const n of g.nodes) {
        const o = ownerOf.get(n.id);
        if (!o || !g.nodes.some(x => x.id === o)) continue;
        byOwner.set(o, [...(byOwner.get(o) ?? []), { lo: n.x, hi: n.x + n.width, y: Math.round(n.y) }]);
      }
      const spans = [...byOwner.entries()].map(([o, cs]) => ({ o, ys: new Set(cs.map(c => c.y)), lo: Math.min(...cs.map(c => c.lo)), hi: Math.max(...cs.map(c => c.hi)) }));
      for (let i = 0; i < spans.length; i++) for (let j = i + 1; j < spans.length; j++) {
        const a = spans[i]; const b = spans[j];
        if (![...a.ys].some(y => b.ys.has(y))) continue; // different rows
        expect(a.hi <= b.lo || b.hi <= a.lo, `${caption(f)}: children of ${a.o} and ${b.o} interleave`).toBe(true);
      }
    }
  });

  it('3.4 draws an owner\'s «contains» lines as one tree: they all leave the owner from one point (a shared trunk, no comb of parallel lines)', () => {
    let owners = 0;
    for (const s of only) for (const f of figuresOf(s.body)) {
      const g = parseFigure(f);
      const starts = new Map<string, Set<string>>();
      for (const e of g.edges) {
        const ends = edgeEnds(e.id);
        if (!ends || ends.kind !== 'contains' || e.points.length < 2) continue;
        const p = e.points[0];
        starts.set(ends.source, new Set([...(starts.get(ends.source) ?? []), `${Math.round(p.x)},${Math.round(p.y)}`]));
      }
      for (const [owner, pts] of starts) { owners++; expect(pts.size, `${caption(f)}: «contains» lines of ${owner} start at ${[...pts].join(' | ')}`).toBe(1); }
    }
    expect(owners).toBeGreaterThan(10);
  });

  it('shows no internal ids in the visible text (connectors with the same ends are told apart without ids)', () => {
    const visible = html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ');
    expect(visible).not.toMatch(/\bconn\d+\b/);
    expect(visible).not.toMatch(/\b(pu|rq|rel)\d+\b/);
  });
});
