import type { SysmlRepository } from '../../../engine/sysml/model';
import { diagramFrameLabel } from '../../sysml/diagramFrame';
import { actorGeneralizationIds } from '../../../engine/sysml/useCases';
import type { CoverageMetrics, TraceabilityMatrix } from '../../../engine/sysml/rtm';
import type { ReportModelDiagnostics } from '../../../services/reportModelConsistency';
import type { BlockData, ConnectorData, PartData, RelationshipData } from '../../../types/sysml_types';
import type { Layer, StateData } from '../../../types/sm_types';
import { hasSysmlReference, resolveSysmlReferenceLabel, sysmlObjectLabel, friendlySysmlKind } from '../../sysml/sysmlDisplayLabel';
import { escapeHtml } from '../reportDiagramModel';
import { parseRequirementReferences, renderRequirementText } from '../requirementReferences';
import {
  renderBddDiagram, renderIbdDiagram, renderRequirementLayerDiagram, renderRequirementsDiagram, renderStateMachineDiagrams,
} from '../reportDiagrams';
import {
  renderActivityDiagrams, renderPackageDiagrams, renderParametricDiagrams, renderSequenceDiagrams, renderUseCaseDiagrams,
} from '../reportDiagrams.sysml';
import type { HierarchySourceModel } from '../reportHierarchyEngine';
import { renderRequirementDiagramViews } from '../reportRequirementDiagrams';
import type { DiagramPresentation } from '../../../engine/sysml/presentationState';
import { buildScenarioEntries } from '../scenariosSection';
import { ReportNumbering, notModelled, sectionId } from './numbering';
import { SYSTEM_REPORT_CSS } from './reportStyles';
import { renderRtmSection } from './rtmSection';
import { attachmentHref } from './attachmentLinks';

export interface SystemReportInput {
  projectName: string; author: string; engineVersion: string; generatedAt: Date;
  repository: SysmlRepository;            // canonical
  hierarchy: HierarchySourceModel;         // legacy projection (blocks/parts/connectors/relationships + SM)
  diagnostics?: ReportModelDiagnostics; revision?: string;
  traceability: { matrix: TraceabilityMatrix; metrics: CoverageMetrics; modelHash?: string; repositoryRevision?: number; diagnostics?: { code: string; message: string }[] };
  extraSections?: { id: string; title: string; html: string }[];   // App-supplied (SM analysis, scenarios, HMI, prototype)
  /** Per-diagram presentations saved by the editor; requirement diagrams are drawn from them as the user drew them. */
  diagramPresentations?: Record<string, DiagramPresentation>;
  /** Saved project file; requirement attachments (PDF/Word next to it) are linked from the report when it is known. */
  projectFilePath?: string | null;
  /** `full` (default) is the whole system report; `requirements` holds the requirements, their block view, the RTM and the appendices. */
  scope?: 'full' | 'requirements';
}

interface ReqRow { elementId: string; id: string; name: string; status: string; priority: string; owner: string; text: string; level: number }

/** Anchor of a requirement's specification entry. */
function reqAnchor(elementId: string): string {
  return `req-${elementId.replace(/[^A-Za-z0-9_-]/g, ch => `_${ch.charCodeAt(0).toString(16)}`)}`;
}

function statusBadge(status: string): string {
  const s = status.trim().toLowerCase();
  const cls = s === 'verified' || s === 'implemented' ? 'ok' : s === 'approved' ? 'info' : s === 'failed' ? 'bad' : s === 'stale' ? 'warn' : 'muted';
  return `<span class="badge badge-${cls}">${escapeHtml(status)}</span>`;
}

const REQUIREMENT_LEGEND = `<div class="req-legend"><strong>Reading the requirement diagrams</strong>
<span><svg width="34" height="12" aria-hidden="true"><line x1="9" y1="6" x2="34" y2="6" stroke="#546e7a"/><circle cx="6" cy="6" r="5" fill="#fff" stroke="#546e7a"/><line x1="6" y1="1" x2="6" y2="11" stroke="#546e7a"/><line x1="1" y1="6" x2="11" y2="6" stroke="#546e7a"/></svg> containment: the requirement at the crosshair owns the other one</span>
<span><svg width="34" height="12" aria-hidden="true"><line x1="0" y1="6" x2="32" y2="6" stroke="#546e7a" stroke-dasharray="4 3"/><path d="M 26 2 L 33 6 L 26 10" fill="none" stroke="#546e7a"/></svg> &laquo;deriveReqt&raquo;, &laquo;satisfy&raquo;, &laquo;verify&raquo;, &laquo;refine&raquo;, &laquo;trace&raquo;, &laquo;copy&raquo;: dependency, arrow points to the supplier (the requirement it depends on)</span>
<span><span class="req-swatch"></span> requirement: Id and Text compartments; the dot is its status. Select it to open its specification.</span></div>`;

const esc = escapeHtml;

/**
 * Page behaviour of the report: HMI panels (`.hmi-fit`) are scaled to the page width so they never run past the
 * paper border, on screen and in print (in print also kept within one page); figures shrunk to fit the page get a "View at full size" toggle on screen.
 */
const REPORT_SCRIPT = `<script>(function(){
function fitHmi(){document.querySelectorAll('.hmi-fit').forEach(function(box){var c=box.firstElementChild;if(!c)return;var w=parseFloat(box.getAttribute('data-w'))||c.offsetWidth,h=parseFloat(box.getAttribute('data-h'))||c.offsetHeight;box.style.width='';var avail=box.clientWidth;if(!w||!avail)return;var printing=window.matchMedia&&window.matchMedia('print').matches;var s=Math.min(1,avail/w,printing?760/h:Infinity);c.style.transform=s<1?'scale('+s+')':'';box.style.height=Math.ceil(h*s)+'px';box.style.width=Math.ceil(w*s)<avail?Math.ceil(w*s)+'px':'';});}
function zoomers(){document.querySelectorAll('figure.report-figure > svg').forEach(function(svg){if(svg.getAttribute('data-zoom'))return;var vb=svg.viewBox&&svg.viewBox.baseVal;var shown=svg.getBoundingClientRect().width;if(!vb||!vb.width||!shown||vb.width<=shown*1.15)return;svg.setAttribute('data-zoom','1');var fit=svg.getAttribute('width');var b=document.createElement('button');b.type='button';b.className='fig-zoom';b.textContent='View at full size';b.onclick=function(){var on=svg.parentNode.classList.toggle('fig-full');svg.setAttribute('width',on?String(Math.ceil(vb.width)):fit);svg.style.width=on?Math.ceil(vb.width)+'px':'';b.textContent=on?'Fit to page':'View at full size';};svg.parentNode.insertBefore(b,svg.nextSibling);});}
function all(){fitHmi();zoomers();}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',all);else all();
window.addEventListener('load',all);window.addEventListener('resize',fitHmi);window.addEventListener('beforeprint',fitHmi);window.addEventListener('afterprint',fitHmi);
if(window.matchMedia){var m=window.matchMedia('print');if(m.addEventListener)m.addEventListener('change',fitHmi);else if(m.addListener)m.addListener(fitHmi);}
window.ADIA_REPORT_FIT=fitHmi;})();
(function(){
var back=[],fwd=[],bar=null,hlTimer=null;
function btn(a){return bar&&bar.querySelector('[data-nav="'+a+'"]');}
function barH(){return bar?bar.getBoundingClientRect().height:0;}
function labelHere(){var limit=barH()+16,best=null,hs=document.querySelectorAll('.report h1,.report h2,.report h3,.report h4,.report h5,.report h6');for(var i=0;i<hs.length;i++){if(hs[i].getBoundingClientRect().top<=limit)best=hs[i];else break;}var t=best&&(best.textContent||'').replace(/\\s+/g,' ').trim();return t||'start of report';}
function cur(){return{x:window.scrollX,y:window.scrollY,label:labelHere()};}
function here(){return cur();}
function refresh(){var b=btn('back'),f=btn('forward');if(b){b.disabled=!back.length;b.title=back.length?'Back to: '+back[back.length-1].label:'Back';}if(f){f.disabled=!fwd.length;f.title=fwd.length?'Forward to: '+fwd[fwd.length-1].label:'Forward';}}
function highlight(el){if(hlTimer){clearTimeout(hlTimer);hlTimer=null;}var old=document.querySelectorAll('.nav-target');for(var i=0;i<old.length;i++)old[i].classList.remove('nav-target');if(!el||!el.classList)return;el.classList.add('nav-target');hlTimer=setTimeout(function(){el.classList.remove('nav-target');hlTimer=null;},1800);}
function goTo(el){var top=el.getBoundingClientRect().top+window.scrollY-barH()-8;window.scrollTo(window.scrollX,Math.max(0,top));highlight(el);}
function follow(id){var el=document.getElementById(id);if(!el)return false;clearRet();back.push(here());fwd.length=0;goTo(el);refresh();return true;}
function go(from,to){if(!from.length)return;to.push(here());var p=from.pop();window.scrollTo(p.x,p.y);refresh();}
function clearRet(){var o=document.querySelectorAll('.req-return');for(var i=0;i<o.length;i++)o[i].parentNode.removeChild(o[i]);}
function doBack(){clearRet();go(back,fwd);}
function doFwd(){clearRet();go(fwd,back);}
document.addEventListener('click',function(e){
if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
var t=e.target;if(!t||!t.closest)return;
var rb=t.closest('.req-return');
if(rb){e.preventDefault();doBack();return;}
var nb=t.closest('[data-nav]');
if(nb&&bar&&bar.contains(nb)){if(nb.disabled)return;var k=nb.getAttribute('data-nav');
if(k==='back')doBack();else if(k==='forward')doFwd();else if(k==='contents')follow('contents');else if(k==='top'){back.push(here());fwd.length=0;window.scrollTo(0,0);refresh();}
return;}
var a=t.closest('a');if(!a)return;
var h=a.getAttribute('href')||a.getAttribute('xlink:href')||'';
if(h.charAt(0)!=='#'||h.length<2)return;
var id=h.slice(1);try{id=decodeURIComponent(id);}catch(_){}
if(!document.getElementById(id))return;
e.preventDefault();follow(id);
if(a.classList&&a.classList.contains('req-ref')){var src=a.closest('.req-spec'),dst=document.getElementById(id),spec=dst&&dst.closest('.req-spec');
if(src&&spec){var hd=src.querySelector('.req-spec-head'),b=document.createElement('button');b.type='button';b.className='req-return';b.textContent='\u21a9 Back to '+((hd&&hd.textContent)||'').replace(/\\s+/g,' ').trim();spec.appendChild(b);}}
});
document.addEventListener('keydown',function(e){
if(!e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return;
if(e.key==='ArrowLeft'){e.preventDefault();doBack();}else if(e.key==='ArrowRight'){e.preventDefault();doFwd();}
});
function init(){bar=document.querySelector('.report-nav');refresh();}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();</script>`;
const SEP = ' &#8250; ';
const dash = '<span class="muted">&#8212;</span>';
const NON_BLOCK_STEREOTYPES = new Set([
  'requirement', 'valueType', 'interface', 'view', 'viewpoint', 'stakeholder', 'stereotype', 'testCase', 'constraintBlock', 'enumeration', 'signal',
]);

// ---------------------------------------------------------------------------
// Layer plans (numbers and anchors are known before any body is rendered, so diagrams can link forward).
// ---------------------------------------------------------------------------

interface IbdNode {
  block: BlockData;
  number: string;
  depth: number;
  parent?: IbdNode;
  /** Block names from the top-level context down to this one. */
  path: string[];
  ancestors: IbdNode[];
}

interface SmNode {
  layer: Layer;
  number: string;
  depth: number;
  parent?: SmNode;
  ancestors: SmNode[];
}

const layerLabel = (layer: Layer): string => layer.name?.trim() || (layer.parentStateId ? 'Sub-region' : 'Root region');

function planIbd(h: HierarchySourceModel, base: string): IbdNode[] {
  const blocksById = new Map(h.blocks.map(b => [b.id, b as BlockData]));
  const partsByBlock = new Map<string, PartData[]>();
  for (const p of h.parts) {
    if (!p.blockId) continue;
    const list = partsByBlock.get(p.blockId) ?? [];
    list.push(p as PartData);
    partsByBlock.set(p.blockId, list);
  }
  const contexts = h.blocks.filter(b => b.stereotype !== 'requirement' && (partsByBlock.get(b.id)?.length ?? 0) > 0) as BlockData[];
  const isContext = new Set(contexts.map(b => b.id));
  const typeIds = new Set(h.parts.map(p => p.typeId).filter((id): id is string => Boolean(id)));
  const roots = contexts.filter(b => !typeIds.has(b.id));
  const nodes: IbdNode[] = [];
  const visited = new Set<string>();

  const visit = (block: BlockData, number: string, parent?: IbdNode): void => {
    visited.add(block.id);
    const node: IbdNode = {
      block, number, depth: parent ? parent.depth + 1 : 0, parent,
      path: [...(parent?.path ?? []), block.name?.trim() || 'Unnamed block'],
      ancestors: parent ? [...parent.ancestors, parent] : [],
    };
    nodes.push(node);
    let child = 0;
    for (const part of partsByBlock.get(block.id) ?? []) {
      const typeBlock = part.typeId ? blocksById.get(part.typeId) : undefined;
      if (!typeBlock || !isContext.has(typeBlock.id) || visited.has(typeBlock.id)) continue;
      visit(typeBlock, `${number}.${++child}`, node);
    }
  };
  let top = 0;
  roots.forEach(b => { if (!visited.has(b.id)) visit(b, `${base}.${++top}`); });
  // Contexts only reachable through a cycle are never roots; they still get their own subsection.
  contexts.forEach(b => { if (!visited.has(b.id)) visit(b, `${base}.${++top}`); });
  return nodes;
}

function planSm(h: HierarchySourceModel, base: string): SmNode[] {
  let layers: readonly Layer[] = h.layers;
  if (layers.length === 0 && h.states.length > 0) {
    layers = [{
      id: '__all_states', name: 'State machine', parentStateId: null,
      stateIds: h.states.map(s => s.id), transitionIds: h.transitions.map(t => t.id), junctionIds: h.junctions.map(j => j.id),
    }];
  }
  const layerOfState = new Map<string, Layer>();
  for (const l of layers) for (const id of l.stateIds) if (!layerOfState.has(id)) layerOfState.set(id, l);
  const parentLayer = (l: Layer): Layer | undefined => {
    const p = l.parentStateId ? layerOfState.get(l.parentStateId) : undefined;
    return p && p !== l ? p : undefined;
  };
  const children = new Map<string, Layer[]>();
  const roots: Layer[] = [];
  for (const l of layers) {
    const p = parentLayer(l);
    if (!p) { roots.push(l); continue; }
    const list = children.get(p.id) ?? [];
    list.push(l);
    children.set(p.id, list);
  }
  const nodes: SmNode[] = [];
  const visited = new Set<string>();
  const visit = (layer: Layer, number: string, parent?: SmNode): void => {
    visited.add(layer.id);
    const node: SmNode = { layer, number, depth: parent ? parent.depth + 1 : 0, parent, ancestors: parent ? [...parent.ancestors, parent] : [] };
    nodes.push(node);
    let child = 0;
    for (const c of children.get(layer.id) ?? []) if (!visited.has(c.id)) visit(c, `${number}.${++child}`, node);
  };
  let top = 0;
  roots.forEach(l => { if (!visited.has(l.id)) visit(l, `${base}.${++top}`); });
  // Layers that only reach a root through a cycle of parent states.
  layers.forEach(l => { if (!visited.has(l.id)) visit(l, `${base}.${++top}`); });
  return nodes;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function slug(text: string): string {
  return text.trim().replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'Project';
}

function formatDate(date: Date): string {
  return Number.isNaN(date.getTime()) ? 'unknown' : `${date.toISOString().replace('T', ' ').slice(0, 16)} UTC`;
}

/** Replaces any model id found in a diagnostic message by the element's name. */
/** Annex A frame header of the Internal Block Diagram owned by the block, when the repository has one. */
function ibdFrameLabel(repo: SysmlRepository, blockId: string): string | undefined {
  const diagram = Object.values(repo.diagrams).find(d => d.diagramKind === 'ibd' && (d.contextElementId ?? d.ownerId) === blockId);
  return diagram ? diagramFrameLabel(repo, diagram.id) : undefined;
}

function makeHumanizer(repo: SysmlRepository, h: HierarchySourceModel): (message: string) => string {
  const labels = new Map<string, string>();
  for (const b of h.blocks) labels.set(b.id, b.name?.trim() || friendlySysmlKind(b.stereotype, 'Block'));
  for (const p of h.parts) labels.set(p.id, p.name?.trim() || 'Part');
  for (const c of h.connectors) labels.set(c.id, 'connector');
  for (const r of h.relationships) labels.set(r.id, `${friendlySysmlKind(r.type, 'Relationship')} relationship`);
  for (const s of h.states) labels.set(s.id, s.name?.trim() || 'State');
  return message => message.replace(/[A-Za-z0-9_:/-]+/g, token => {
    const known = labels.get(token);
    if (known) return known;
    if (token.length >= 3 && hasSysmlReference(repo, token)) return resolveSysmlReferenceLabel(repo, token, 'Element');
    return token;
  });
}

// ---------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------

export function buildSystemReport(input: SystemReportInput): string {
  const { repository: repo, hierarchy: h } = input;
  const num = new ReportNumbering();
  const humanize = makeHumanizer(repo, h);
  const blocksById = new Map(h.blocks.map(b => [b.id, b as BlockData]));
  const partsById = new Map(h.parts.map(p => [p.id, p as PartData]));
  const stateById = new Map(h.states.map(s => [s.id, s as StateData]));
  const revision = input.revision ?? String(repo.revision);
  const reqScope = input.scope === 'requirements';
  const docId = reqScope ? `${slug(input.projectName)}-REQ-${slug(revision)}` : `${slug(input.projectName)}-SAD-${slug(revision)}`;
  /** Chapter numbers that move with the scope: the requirements chapter and the traceability matrix. */
  const R = reqScope ? '2' : '3';
  const RTM = reqScope ? '3' : '8';

  const ibdNodes = planIbd(h, '5.2');
  const ibdByBlock = new Map(ibdNodes.map(n => [n.block.id, n]));
  const smNodes = planSm(h, '7.3');
  const smByParentState = new Map<string, SmNode>();
  for (const n of smNodes) if (n.layer.parentStateId && !smByParentState.has(n.layer.parentStateId)) smByParentState.set(n.layer.parentStateId, n);

  const linkFor = (layerId: string): string | undefined => {
    if (!layerId.startsWith('ibd-')) return undefined;
    const node = ibdByBlock.get(layerId.slice(4));
    return node ? `#${sectionId(node.number)}` : undefined;
  };
  const linkForState = (stateId: string): string | undefined => {
    const node = smByParentState.get(stateId);
    return node ? `#${sectionId(node.number)}` : undefined;
  };

  /** A reference to a raw type id or type name from the legacy projection, as a readable name. */
  const typeText = (raw: string | undefined | null): string => {
    if (!raw) return '';
    if (blocksById.has(raw)) return blocksById.get(raw)!.name;
    return hasSysmlReference(repo, raw) ? resolveSysmlReferenceLabel(repo, raw, 'Type') : raw;
  };

  // ---- Cross-references used by the requirement diagrams, tables and specifications ----
  const reqElementIds = new Set([
    ...h.blocks.filter(b => b.stereotype === 'requirement').map(b => b.id),
    ...Object.keys(repo.requirements),
  ]);
  const bddElementIds = new Set(h.blocks.filter(b => b.stereotype !== 'requirement').map(b => b.id));
  /** Requirements report: blocks that have a group in "Requirements by block" (filled once the requirement rows exist). */
  const reqBlockGroups = new Set<string>();
  const blockAnchor = (id: string): string => `reqblk-${id.replace(/[^A-Za-z0-9_-]/g, ch => `_${ch.charCodeAt(0).toString(16)}`)}`;
  /** In-document link of a model element: requirement specification, internal structure section or the block table. */
  const elementHref = (id: string): string | undefined => {
    if (reqElementIds.has(id)) return `#${reqAnchor(id)}`;
    const connector = repo.connectors[id];
    if (connector) return connector.ownerId && connector.ownerId !== id ? elementHref(connector.ownerId) : undefined;
    if (reqScope) return reqBlockGroups.has(id) ? `#${blockAnchor(id)}` : undefined;
    const node = ibdByBlock.get(id);
    if (node) return `#${sectionId(node.number)}`;
    return bddElementIds.has(id) ? `#${sectionId('5.1')}` : undefined;
  };
  // Connector name: "<part path>.<port> -> <part path>.<port>", made unique when two connectors would read alike.
  const portNames = new Map<string, string>();
  for (const d of Object.values(repo.definitions)) for (const port of ((d as any).ports ?? []) as { id: string; name?: string }[]) if (port.name) portNames.set(port.id, port.name);
  const endName = (end: any, fallbackPortId: string): string => {
    const parts = ((end?.path ?? []) as string[]).map(u => repo.usages[u]?.name || u);
    const portId = end?.portId || fallbackPortId;
    const port = portId ? portNames.get(portId) ?? portId : '';
    return [...parts, port].filter(Boolean).join('.');
  };
  const connectorBaseName = (c: any): string => `${endName(c.sourceEnd, c.sourcePortId)} \u2192 ${endName(c.targetEnd, c.targetPortId)}`;
  // Connectors with the same ends are told apart by their own name, else their kind, else an ordinal.
  const connectorNames = new Map<string, string>();
  {
    const groups = new Map<string, any[]>();
    for (const c of Object.values(repo.connectors)) groups.set(connectorBaseName(c), [...(groups.get(connectorBaseName(c)) ?? []), c]);
    for (const [base, members] of groups) {
      if (members.length < 2) { connectorNames.set(members[0].id, base); continue; }
      const suffixOf = (c: any) => String(c.name ?? '').trim() || String(c.kind ?? '');
      const sameSuffix = new Map<string, number>();
      for (const c of members) sameSuffix.set(suffixOf(c), (sameSuffix.get(suffixOf(c)) ?? 0) + 1);
      const seenSuffix = new Map<string, number>();
      for (const c of members) {
        const sfx = suffixOf(c);
        const k = (seenSuffix.get(sfx) ?? 0) + 1; seenSuffix.set(sfx, k);
        connectorNames.set(c.id, `${base} (${sfx}${(sameSuffix.get(sfx) ?? 0) > 1 ? ` #${k}` : ''})`);
      }
    }
  }
  const connectorName = (id: string): string => connectorNames.get(id) ?? connectorBaseName(repo.connectors[id]);
  const elementName = (id: string): string => {
    if (repo.connectors[id]) return connectorName(id);
    const b = blocksById.get(id);
    if (b) return b.stereotype === 'requirement' ? `${b.reqId ? `${b.reqId} ` : ''}${sysmlObjectLabel(b, 'Requirement')}` : sysmlObjectLabel(b, 'Element');
    const r = repo.requirements[id];
    if (r) return `${r.requirementId} ${sysmlObjectLabel(r, 'Requirement')}`.trim();
    return hasSysmlReference(repo, id) ? resolveSysmlReferenceLabel(repo, id, 'Element') : 'Unresolved element';
  };
  const elementLink = (id: string): string => {
    const href = elementHref(id);
    return href ? `<a href="${href}">${esc(elementName(id))}</a>` : esc(elementName(id));
  };
  /** Requirement diagram subsections each element is shown on. */
  const shownOn = new Map<string, { anchor: string; name: string }[]>();
  let reqRowsRendered = false;
  /** Filled once the requirement rows exist: Id -> row, and requirement -> requirements whose text references it. */
  const reqRowById = new Map<string, ReqRow>();
  const referencedBy = new Map<string, string[]>();
  const reqText = (r: ReqRow): string => renderRequirementText(r.text, refId => {
    const t = reqRowById.get(refId);
    if (!t) return undefined;
    return { href: `#${reqAnchor(t.elementId)}`, label: `${t.id} ${t.name}`.trim(), self: t.elementId === r.elementId };
  }, esc);

  // Relationships and owned requirements indexed once, so the specifications stay linear in the model size.
  const relsByEnd = new Map<string, RelationshipData[]>();
  for (const rel of h.relationships) {
    for (const end of new Set([rel.sourceId, rel.targetId])) relsByEnd.set(end, [...(relsByEnd.get(end) ?? []), rel]);
  }
  // Repository relationships (field `kind`) take part in the specifications too, mapped to the legacy `type` names.
  for (const rel of Object.values(repo.relationships)) {
    const kind = String(rel.kind);
    const type = kind === 'requirementContainment' || kind === 'composition' ? 'requirementContainment' : kind === 'deriveReqt' || kind === 'derive' ? 'deriveReqt' : kind === 'allocation' ? 'allocate' : kind;
    const mapped = { sourceId: rel.sourceId, targetId: rel.targetId, type } as unknown as RelationshipData;
    for (const end of new Set([rel.sourceId, rel.targetId])) relsByEnd.set(end, [...(relsByEnd.get(end) ?? []), mapped]);
  }
  const ownedRequirements = new Map<string, string[]>();
  for (const other of reqElementIds) {
    const ownerId = repo.requirements[other]?.ownerId;
    if (ownerId) ownedRequirements.set(ownerId, [...(ownedRequirements.get(ownerId) ?? []), other]);
  }
  const verifiersByRequirement = new Map<string, string[]>();
  for (const vc of Object.values(repo.verificationCases)) {
    for (const reqId of vc.verifiesRequirementIds ?? []) verifiersByRequirement.set(reqId, [...(verifiersByRequirement.get(reqId) ?? []), vc.id]);
  }

  function attachmentLinks(attachments: NonNullable<SysmlRepository['requirements'][string]['attachments']>): string {
    return attachments.map(a => {
      const url = attachmentHref(input.projectFilePath, a);
      const data = a.absPath !== undefined ? `data-abs="${esc(a.absPath)}"` : `data-rel="${esc(a.relPath ?? '')}"`;
      return url ? `<a class="req-attachment" href="${esc(url)}" ${data} target="_blank" rel="noopener">${esc(a.name)}</a>` : `<span class="req-attachment">${esc(a.name)}</span>`;
    }).join(', ');
  }

  function renderRequirementSpec(r: ReqRow): string {
    const id = r.elementId;
    const rels = relsByEnd.get(id) ?? [];
    const ends = (pick: (rel: RelationshipData) => string | undefined): string[] => [...new Set(rels.map(pick).filter((x): x is string => Boolean(x)))];
    const isContain = (t: string) => t === 'requirementContainment' || t === 'composition';
    const isDerive = (t: string) => t === 'derive' || t === 'deriveReqt';
    const owner = repo.requirements[id]?.ownerId;
    const parents = new Set(ends(rel => isContain(rel.type) && rel.targetId === id && reqElementIds.has(rel.sourceId) ? rel.sourceId : undefined));
    if (owner && reqElementIds.has(owner)) parents.add(owner);
    const children = new Set(ends(rel => isContain(rel.type) && rel.sourceId === id && reqElementIds.has(rel.targetId) ? rel.targetId : undefined));
    for (const other of ownedRequirements.get(id) ?? []) children.add(other);
    const verifiers = new Set(ends(rel => rel.type === 'verify' && rel.targetId === id ? rel.sourceId : undefined));
    for (const vc of verifiersByRequirement.get(id) ?? []) verifiers.add(vc);
    const rows: [string, string[]][] = [
      ['Contained in', [...parents]],
      ['Contains', [...children]],
      ['Derived from', ends(rel => isDerive(rel.type) && rel.sourceId === id ? rel.targetId : undefined)],
      ['Derived requirements', ends(rel => isDerive(rel.type) && rel.targetId === id ? rel.sourceId : undefined)],
      ['Satisfied by', ends(rel => rel.type === 'satisfy' && rel.targetId === id ? rel.sourceId : undefined)],
      ['Verified by', [...verifiers]],
      ['Refined by', ends(rel => rel.type === 'refine' && rel.targetId === id ? rel.sourceId : undefined)],
      ['Traced from', ends(rel => rel.type === 'trace' && rel.targetId === id ? rel.sourceId : undefined)],
      ['Traces to', ends(rel => rel.type === 'trace' && rel.sourceId === id ? rel.targetId : undefined)],
      ['Copied from', ends(rel => rel.type === 'copy' && rel.sourceId === id ? rel.targetId : undefined)],
      ['Referenced by', referencedBy.get(id) ?? []],
    ];
    const ownerPkg = owner && repo.packages[owner] ? sysmlObjectLabel(repo.packages[owner], 'Package') : undefined;
    const req = repo.requirements[id];
    const facts: [string, string][] = [
      ['Status', statusBadge(r.status)], ['Priority', esc(r.priority)], ['Assigned to', esc(r.owner)],
      ...(req?.risk ? [['Risk', esc(req.risk)] as [string, string]] : []),
      ...(ownerPkg ? [['Package', esc(ownerPkg)] as [string, string]] : []),
      ...(req?.version ? [['Version', esc(req.version)] as [string, string]] : []),
    ];
    const relRows = rows.filter(([, ids]) => ids.length > 0)
      .map(([label, ids]) => `<tr><th>${label}</th><td>${ids.map(elementLink).join(', ')}</td></tr>`).join('');
    const diagrams = shownOn.get(id) ?? [];
    return `<div class="req-spec" id="${reqAnchor(id)}">
<div class="req-spec-head"><code>${esc(r.id)}</code> <strong>${esc(r.name)}</strong></div>
<div class="req-spec-text">${r.text ? reqText(r) : '<span class="muted">No requirement text.</span>'}</div>
<div class="req-spec-facts">${facts.map(([k, v]) => `<span><em>${k}:</em> ${v}</span>`).join('')}</div>
${req?.rationale ? `<div class="req-spec-rationale"><em>Rationale:</em> ${esc(req.rationale)}</div>` : ''}
${req?.attachments?.length ? `<div class="req-spec-attachments"><em>Attachments:</em> ${attachmentLinks(req.attachments)}</div>` : ''}
<table class="req-spec-rel">${relRows || '<tr><td class="muted">No relationships.</td></tr>'}</table>
<div class="req-spec-nav">${diagrams.length ? `Shown on: ${diagrams.map(d => `<a href="#${d.anchor}">${esc(d.name)}</a>`).join(', ')} &middot; ` : ''}<a href="#${sectionId(`${R}.2`)}">Requirement table</a>${reqScope ? '' : ` &middot; <a href="#${sectionId(RTM)}">Traceability matrix</a>`}</div>
</div>`;
  }

  const body: string[] = [];

  // Document-control tables come first in the document, so they are numbered first.
  const control = [
    `<h2 class="first">Document control</h2>`,
    num.table({
      caption: 'Revision history',
      head: ['Revision', 'Date', 'Author', 'Description'],
      rows: [[esc(revision), esc(formatDate(input.generatedAt).slice(0, 10)), esc(input.author), `Generated from canonical model revision ${esc(String(repo.revision))}`]],
    }),
    num.table({
      caption: 'Approvals',
      className: 'doc-control',
      head: ['Role', 'Name', 'Signature', 'Date'],
      rows: ['Prepared by', 'Reviewed by', 'Approved by'].map((role, i) => [
        `<strong>${role}</strong>`, i === 0 ? esc(input.author) : '', '<div class="sig"></div>', '<div class="sig"></div>',
      ]),
    }),
  ].join('\n');

  // ---- 1 Introduction -----------------------------------------------------
  {
    body.push(num.heading(2, '1', 'Introduction'));
    body.push(num.heading(3, '1.1', 'Purpose'));
    body.push(reqScope ? `<p>This document is the requirements report of <strong>${esc(input.projectName)}</strong>. It presents the requirements of the SysML model with their text, priority and assignee, the requirements grouped by the block they are assigned to, and their attachments.</p>` : `<p>This document is the system architecture and design report of <strong>${esc(input.projectName)}</strong>. It presents the SysML model as numbered, printable diagrams and tables: package structure, requirements, use cases, block and internal block structure, parametrics, behaviour and the requirements traceability matrix.</p>`);
    body.push(num.heading(3, '1.2', 'Scope'));
    body.push(`<p>The report covers canonical model revision <strong>${esc(String(repo.revision))}</strong> as generated on ${esc(formatDate(input.generatedAt))}. ${reqScope ? 'The report ends with the requirements.' : 'Every diagram reports the connections it could not draw; they are collected in Appendix A.'}</p>`);

    const count = (n: number) => String(n);
    const defs = Object.values(repo.definitions);
    const repoBlocks = defs.filter(d => d.kind === 'block');
    const legacyBlocks = h.blocks.filter(b => !NON_BLOCK_STEREOTYPES.has(b.stereotype));
    const legacyReqs = h.blocks.filter(b => b.stereotype === 'requirement');
    const repoPartCount = Object.values(repo.usages).filter(u => u.kind === 'part').length;
    const repoPortCount = repoBlocks.reduce((sum, b) => sum + (b.kind === 'block' ? b.ports.length : 0), 0);
    const legacyPortCount = h.blocks.reduce((sum, b) => sum + (b.ports?.length ?? 0), 0);
    // The legacy projection and the repository describe the same model; when only one is populated, use it.
    const either = (a: number, b: number) => Math.max(a, b);
    const summary: [string, number][] = [
      ['Packages', Object.values(repo.packages).filter(p => p.id !== 'model').length],
      ['Blocks', either(repoBlocks.length, legacyBlocks.length)],
      ['Value types', either(defs.filter(d => d.kind === 'valueType').length, h.blocks.filter(b => b.stereotype === 'valueType').length)],
      ['Constraint blocks', defs.filter(d => d.kind === 'constraintBlock').length],
      ['Parts', either(repoPartCount, h.parts.length)],
      ['Ports', either(repoPortCount, legacyPortCount)],
      ['Connectors', either(Object.keys(repo.connectors).length, h.connectors.length)],
      ['Requirements', either(Object.keys(repo.requirements).length, legacyReqs.length)],
      ['Use cases', Object.keys(repo.useCases).length],
      ['Actors', Object.keys(repo.actors).length],
      ['Activities', defs.filter(d => d.kind === 'activity').length],
      ['Interactions', defs.filter(d => d.kind === 'interaction').length],
      ['State machine layers', h.layers.length],
      ['State machine states', h.states.length],
      ['State machine transitions', h.transitions.length],
      ['Verification cases', Object.keys(repo.verificationCases).length],
      ['Evidence records', Object.keys(repo.evidence).length],
    ];
    body.push(num.heading(3, '1.3', 'Model summary'));
    body.push(num.table({
      caption: 'Model summary: element counts by kind',
      className: 'summary',
      head: ['Element kind', 'Count'],
      rows: summary.map(([label, n]) => [esc(label), `<span class="num">${count(n)}</span>`]),
    }));

    body.push(num.heading(3, '1.4', 'Consistency summary'));
    if (input.diagnostics) {
      const rel = input.diagnostics.removedRelationshipIds?.length ?? 0;
      const conn = input.diagnostics.removedConnectorIds?.length ?? 0;
      const errors = input.diagnostics.errors?.length ?? 0;
      body.push(`<div class="consistency-summary"><strong>Model consistency:</strong> removed connections: ${rel + conn} (relationships: ${rel}, connectors: ${conn}) &bull; errors: ${errors}${(errors || rel + conn) && !reqScope ? ' &bull; details in Appendix A' : ''}</div>`);
    } else {
      body.push('<p class="muted">No consistency diagnostics were supplied for this report.</p>');
    }
  }

  // ---- 2 Package structure --------------------------------------------------
  if (!reqScope) {
    body.push(num.heading(2, '2', 'Package structure'));
    const figures = renderPackageDiagrams(repo);
    if (figures.length === 0) body.push(notModelled());
    else {
      body.push(num.numberFigures(figures.join('\n')));
      const owned = (id: string): number => [
        ...Object.values(repo.definitions), ...Object.values(repo.requirements), ...Object.values(repo.useCases),
        ...Object.values(repo.actors), ...Object.values(repo.verificationCases), ...Object.values(repo.packages),
      ].filter(e => e.ownerId === id && e.id !== id).length;
      body.push(num.table({
        caption: 'Packages and the number of elements each owns directly',
        head: ['Package', 'Owner', 'Kind', 'Owned elements'],
        rows: Object.values(repo.packages).filter(p => p.id !== 'model').map(p => [
          `<strong>${esc(sysmlObjectLabel(p, 'Package'))}</strong>`,
          p.ownerId && repo.packages[p.ownerId] ? esc(sysmlObjectLabel(repo.packages[p.ownerId], 'Package')) : dash,
          p.stereotype ? esc(`«${p.stereotype}»`) : 'Package',
          String(owned(p.id)),
        ]),
      }));
    }
  }

  // ---- 3 Requirements (2 in the requirements report) ------------------------
  {
    body.push(num.heading(2, R, 'Requirements'));
    const reqBlocks = h.blocks.filter(b => b.stereotype === 'requirement') as BlockData[];
    let reqRows: ReqRow[] = [];
    if (reqBlocks.length > 0) {
      const reqById = new Map(reqBlocks.map(r => [r.id, r]));
      const childrenMap = new Map<string, string[]>();
      const parentSet = new Set<string>();
      const addChild = (parentId: string, childId: string) => {
        if (parentId === childId || (childrenMap.get(parentId) ?? []).includes(childId)) return;
        childrenMap.set(parentId, [...(childrenMap.get(parentId) ?? []), childId]);
        parentSet.add(childId);
      };
      for (const rel of h.relationships) {
        if (!reqById.has(rel.sourceId) || !reqById.has(rel.targetId)) continue;
        if (rel.type === 'composition' || rel.type === 'derive' || rel.type === 'deriveReqt' || rel.type === 'requirementContainment') addChild(rel.sourceId, rel.targetId);
      }
      // Containment is ownership (SysML 1.6 §16.3.2.4): a requirement owned by another one is nested under it.
      for (const r of reqBlocks) {
        const ownerId = repo.requirements[r.id]?.ownerId;
        if (ownerId && reqById.has(ownerId)) addChild(ownerId, r.id);
      }
      const seen = new Set<string>();
      const walk = (r: BlockData, level: number): void => {
        if (seen.has(r.id)) return;
        seen.add(r.id);
        reqRows.push({ elementId: r.id, id: r.reqId || '', name: sysmlObjectLabel(r, 'Requirement'), status: r.status || 'Draft', priority: r.priority || 'Medium', owner: r.assignedTo || 'Unassigned', text: r.description || '', level });
        for (const childId of childrenMap.get(r.id) ?? []) { const c = reqById.get(childId); if (c) walk(c, level + 1); }
      };
      const roots = reqBlocks.filter(r => !parentSet.has(r.id));
      (roots.length > 0 ? roots : reqBlocks).forEach(r => walk(r, 0));
      reqBlocks.forEach(r => walk(r, 0)); // anything only reachable through a cycle
    } else {
      reqRows = Object.values(repo.requirements)
        .sort((a, b) => a.requirementId.localeCompare(b.requirementId))
        .map(r => ({ elementId: r.id, id: r.requirementId, name: sysmlObjectLabel(r, 'Requirement'), status: r.status, priority: r.priority ?? 'Medium', owner: r.owner ?? 'Unassigned', text: r.text, level: 0 }));
    }

    if (reqRows.length === 0) body.push(notModelled());
    else {
      reqRowsRendered = true;
      for (const r of reqRows) if (r.id && !reqRowById.has(r.id)) reqRowById.set(r.id, r);
      for (const r of reqRows) {
        for (const refId of parseRequirementReferences(r.text)) {
          const t = reqRowById.get(refId);
          if (t && t.elementId !== r.elementId) referencedBy.set(t.elementId, [...new Set([...(referencedBy.get(t.elementId) ?? []), r.elementId])]);
        }
      }
      body.push(`<p>Requirements are presented as in the model: first the requirement diagrams as drawn; then, package by package in the order of the model tree, the requirement table (nested by containment), one specification per requirement with every relationship it takes part in, then the requirements on their own (${R}.4: a generated diagram of the requirements and their links, then a table) and the requirements with the elements assigned to them (${R}.5: a generated diagram, then a table grouped by element). A <code>[[Id]]</code> in a requirement text is a link to the referenced requirement. Select a requirement in a diagram or a table to open its specification; the specification links back to the diagrams that show it and to the elements that satisfy, verify, refine or trace it.${reqScope ? ` Section ${R}.6 Requirements by block groups the requirements by the block they are assigned to, following the block hierarchy.` : ''}</p>`);

      const canonicalKind = (k: string): string => (k === 'derive' ? 'deriveReqt' : k === 'composition' || k === 'requirementContainment' ? 'contains' : k === 'allocation' ? 'allocate' : k);
      const ASSIGN = new Set(['satisfy', 'refine', 'trace', 'allocate', 'verify']);

      // Requirements report: the blocks that carry requirements, in their part hierarchy (planned early: diagrams and specifications link to the groups).
      interface BlockGroup { id: string; name: string; number: string; depth: number; parent?: BlockGroup; ancestors: BlockGroup[]; children: string[] }
      const blockGroups: BlockGroup[] = [];
      const blockReqKinds = new Map<string, Map<string, Set<string>>>();
      const assignedReqIds = new Set<string>();
      if (reqScope) {
        const reqIdSet = new Set(reqRows.map(r => r.elementId));
        const blockName = new Map<string, string>();
        for (const b of h.blocks) if (b.stereotype !== 'requirement') blockName.set(b.id, sysmlObjectLabel(b, 'Block'));
        for (const d of Object.values(repo.definitions)) if (d.kind === 'block' && !blockName.has(d.id)) blockName.set(d.id, sysmlObjectLabel(d, 'Block'));
        const addAssignment = (rawKind: string, a: string, b: string) => {
          const kind = canonicalKind(rawKind);
          if (!ASSIGN.has(kind)) return;
          for (const [blk, rq] of [[a, b], [b, a]]) {
            if (!blockName.has(blk) || !reqIdSet.has(rq)) continue;
            const perReq = blockReqKinds.get(blk) ?? new Map<string, Set<string>>();
            perReq.set(rq, new Set([...(perReq.get(rq) ?? []), kind]));
            blockReqKinds.set(blk, perReq);
            assignedReqIds.add(rq);
          }
        };
        for (const rel of h.relationships) addAssignment(rel.type, rel.sourceId, rel.targetId);
        for (const rel of Object.values(repo.relationships)) addAssignment(rel.kind, rel.sourceId, rel.targetId);
        const childBlocks = new Map<string, string[]>();
        const addChildBlock = (parentId: string | null | undefined, childId: string | null | undefined) => {
          if (!parentId || !childId || parentId === childId || !blockName.has(parentId) || !blockName.has(childId)) return;
          if (!(childBlocks.get(parentId) ?? []).includes(childId)) childBlocks.set(parentId, [...(childBlocks.get(parentId) ?? []), childId]);
        };
        for (const part of h.parts) addChildBlock(part.blockId, part.typeId);
        if (childBlocks.size === 0) for (const u of Object.values(repo.usages)) if (u.kind === 'part') addChildBlock(u.ownerId, u.typeId);
        const shownCache = new Map<string, boolean>();
        const isShown = (id: string): boolean => {
          if (!shownCache.has(id)) {
            const seenIds = new Set<string>(); const stack = [id]; let found = false;
            while (stack.length > 0 && !found) {
              const cur = stack.pop()!;
              if (seenIds.has(cur)) continue;
              seenIds.add(cur);
              if (blockReqKinds.has(cur)) found = true;
              else stack.push(...(childBlocks.get(cur) ?? []));
            }
            shownCache.set(id, found);
          }
          return shownCache.get(id)!;
        };
        const shownBlocks = [...blockName.keys()].filter(isShown);
        const hasShownParent = new Set<string>();
        for (const id of shownBlocks) for (const c of childBlocks.get(id) ?? []) if (isShown(c)) hasShownParent.add(c);
        const visitedBlocks = new Set<string>();
        const visitBlock = (id: string, number: string, parent?: BlockGroup): void => {
          visitedBlocks.add(id);
          const group: BlockGroup = {
            id, name: blockName.get(id)!, number, depth: parent ? parent.depth + 1 : 0, parent, ancestors: parent ? [...parent.ancestors, parent] : [],
            children: (childBlocks.get(id) ?? []).filter(isShown),
          };
          blockGroups.push(group); reqBlockGroups.add(id);
          let k = 0;
          for (const c of group.children) if (!visitedBlocks.has(c)) visitBlock(c, `${number}.${++k}`, group);
        };
        let top = 0;
        shownBlocks.filter(id => !hasShownParent.has(id)).forEach(id => { if (!visitedBlocks.has(id)) visitBlock(id, `${R}.6.${++top}`); });
        shownBlocks.forEach(id => { if (!visitedBlocks.has(id)) visitBlock(id, `${R}.6.${++top}`); }); // only reachable through a cycle
      }

      // 3.1 Diagrams: one figure per Requirement diagram of the model, as drawn in the editor.
      body.push(num.heading(3, `${R}.1`, 'Requirement diagrams'));
      const views = renderRequirementDiagramViews({
        repository: repo, blocks: h.blocks, relationships: h.relationships, presentations: input.diagramPresentations, hrefFor: elementHref,
      });
      body.push(REQUIREMENT_LEGEND);
      if (views.length > 0) {
        views.forEach((view, i) => {
          const number = `${R}.1.${i + 1}`;
          body.push(num.heading(4, number, view.name));
          body.push(`<p class="path-line">Diagram frame: <strong>${esc(view.frameLabel)}</strong></p>`);
          body.push(num.numberFigures(view.html));
          for (const id of view.elementIds) shownOn.set(id, [...(shownOn.get(id) ?? []), { anchor: sectionId(number), name: view.name }]);
        });
      } else if (reqBlocks.length > 0) {
        body.push(num.numberFigures(renderRequirementsDiagram({ blocks: h.blocks, relationships: h.relationships })));
      } else body.push('<p class="muted">The model has no requirement diagram.</p>');

      // The package outline shared by 3.2 - 3.5: the packages that contain requirements, ordered like the model tree.
      const reqRowByElement = new Map(reqRows.map(r => [r.elementId, r]));
      const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
      const containmentSource = new Map<string, string>();
      for (const [kind, from, to] of [
        ...h.relationships.map(r => [r.type, r.sourceId, r.targetId] as const),
        ...Object.values(repo.relationships).map(r => [r.kind, r.sourceId, r.targetId] as const),
      ]) {
        if ((kind === 'requirementContainment' || kind === 'composition') && from !== to && reqRowByElement.has(from) && reqRowByElement.has(to) && !containmentSource.has(to)) containmentSource.set(to, from);
      }
      /** Parent of a requirement: the requirement that contains it (containment source, else owner), if any. */
      const reqParentOf = (id: string): string | undefined => {
        const src = containmentSource.get(id);
        if (src) return src;
        const owner = repo.requirements[id]?.ownerId;
        return owner && owner !== id && reqRowByElement.has(owner) ? owner : undefined;
      };
      const packageOfReq = (id: string): string => {
        let cur = id;
        for (let guard = 0; guard < 200; guard++) { const up = reqParentOf(cur); if (!up) break; cur = up; }
        const owner = repo.requirements[cur]?.ownerId;
        return owner && owner !== 'model' && repo.packages[owner] ? owner : '';
      };
      const rowsByPkg = new Map<string, ReqRow[]>();
      for (const r of reqRows) { const k = packageOfReq(r.elementId); rowsByPkg.set(k, [...(rowsByPkg.get(k) ?? []), r]); }
      /** Requirements of one package in model-tree order (name, numbers as numbers), contained ones nested under their owner. */
      const orderRows = (rows: ReqRow[]): ReqRow[] => {
        const inSet = new Set(rows.map(r => r.elementId));
        const kids = new Map<string, ReqRow[]>(); const roots: ReqRow[] = [];
        for (const r of rows) {
          const up = reqParentOf(r.elementId);
          if (up && inSet.has(up)) kids.set(up, [...(kids.get(up) ?? []), r]); else roots.push(r);
        }
        const byName = (a: ReqRow, b: ReqRow) => collator.compare(a.name, b.name) || a.elementId.localeCompare(b.elementId);
        const out: ReqRow[] = []; const seenRow = new Set<string>();
        const walk = (r: ReqRow, level: number): void => {
          if (seenRow.has(r.elementId)) return;
          seenRow.add(r.elementId); out.push({ ...r, level });
          for (const c of (kids.get(r.elementId) ?? []).sort(byName)) walk(c, level + 1);
        };
        roots.sort(byName).forEach(r => walk(r, 0));
        rows.filter(r => !seenRow.has(r.elementId)).sort(byName).forEach(r => walk(r, 0));
        return out;
      };
      interface OutlineNode { pkgId: string; title: string; depth: number; path: string; rows: ReqRow[] }
      const outlineNodes: OutlineNode[] = [];
      {
        const pkgSet = new Set<string>();
        for (const k of rowsByPkg.keys()) for (let cur: string | undefined = k, g = 0; cur && cur !== 'model' && repo.packages[cur] && g < 50; cur = repo.packages[cur].ownerId, g++) pkgSet.add(cur);
        const childrenOf = new Map<string, string[]>();
        for (const id of pkgSet) {
          const owner = repo.packages[id].ownerId;
          const parentKey = owner && owner !== 'model' && pkgSet.has(owner) ? owner : '';
          childrenOf.set(parentKey, [...(childrenOf.get(parentKey) ?? []), id]);
        }
        const nameOfPkg = (id: string) => sysmlObjectLabel(repo.packages[id], 'Package');
        const sortedKids = (key: string) => (childrenOf.get(key) ?? []).sort((x, y) => collator.compare(nameOfPkg(x), nameOfPkg(y)) || x.localeCompare(y));
        const visit = (id: string, depth: number, path: string): void => {
          outlineNodes.push({ pkgId: id, title: nameOfPkg(id), depth, path, rows: orderRows(rowsByPkg.get(id) ?? []) });
          sortedKids(id).forEach((c, i) => visit(c, depth + 1, `${path}.${i + 1}`));
        };
        const tops = sortedKids('');
        tops.forEach((id, i) => visit(id, 0, String(i + 1)));
        if (rowsByPkg.has('')) outlineNodes.push({ pkgId: '', title: 'Requirements outside packages', depth: 0, path: String(tops.length + 1), rows: orderRows(rowsByPkg.get('')!) });
      }
      const pkgHeading = (base: string, node: OutlineNode) => num.heading(4 + node.depth, `${base}.${node.path}`, node.title);

      // Elements assigned to a requirement (satisfy, refine, trace, allocate, verify), for the requirement table.
      const assignedByReq = new Map<string, Map<string, Set<string>>>();
      {
        const addAssigned = (rawKind: string, a: string, b: string) => {
          const kind = canonicalKind(rawKind);
          if (!ASSIGN.has(kind)) return;
          for (const [elId, reqId] of [[a, b], [b, a]]) {
            if (!reqElementIds.has(reqId) || reqElementIds.has(elId)) continue;
            const perEl = assignedByReq.get(reqId) ?? new Map<string, Set<string>>();
            perEl.set(elId, new Set([...(perEl.get(elId) ?? []), kind]));
            assignedByReq.set(reqId, perEl);
          }
        };
        for (const rel of h.relationships) addAssigned(rel.type, rel.sourceId, rel.targetId);
        for (const rel of Object.values(repo.relationships)) addAssigned(rel.kind, rel.sourceId, rel.targetId);
        for (const v of Object.values(repo.verificationCases)) for (const reqId of v.verifiesRequirementIds ?? []) addAssigned('verify', v.id, reqId);
      }
      const assignedElementsCell = (reqId: string): string => {
        const items = [...(assignedByReq.get(reqId) ?? [])].flatMap(([elId, kinds]) => [...kinds].map(k => `&laquo;${esc(k)}&raquo; ${elementLink(elId)}`));
        return items.length ? items.join('<br/>') : dash;
      };

      // 3.2 Table, Cameo "Requirement Table" layout, one table per package.
      body.push(num.heading(3, `${R}.2`, 'Requirement table'));
      for (const node of outlineNodes) {
        body.push(pkgHeading(`${R}.2`, node));
        if (node.rows.length === 0) continue;
        body.push(num.table({
          caption: `Requirements (indented by containment) · ${node.title}`,
          className: 'req-table',
          head: ['#', 'Id', 'Name', 'Text', 'Status', 'Priority', 'Assigned to', 'Assigned elements'],
          rows: node.rows.map((r, i) => [
            String(i + 1),
            `<a href="#${reqAnchor(r.elementId)}"><code>${esc(r.id)}</code></a>`,
            `<div style="padding-left:${r.level * 14}px">${r.level > 0 ? '&#8627; ' : ''}<a href="#${reqAnchor(r.elementId)}"><strong>${esc(r.name)}</strong></a></div>`,
            r.text ? reqText(r) : dash, statusBadge(r.status), esc(r.priority), esc(r.owner), assignedElementsCell(r.elementId),
          ]),
        }));
      }

      // 3.3 Specifications: everything one requirement takes part in, linked both ways, under their package.
      body.push(num.heading(3, `${R}.3`, 'Requirement specifications'));
      for (const node of outlineNodes) {
        body.push(pkgHeading(`${R}.3`, node));
        if (node.rows.length > 0) body.push(node.rows.map(r => renderRequirementSpec(r)).join('\n'));
      }

      // 3.4 Requirements only: generated diagram of the requirements and their mutual links, then a flat table.
      const reqLinks = (r: ReqRow): [string, string] => [
        `<a href="#${reqAnchor(r.elementId)}"><code>${esc(r.id)}</code></a>`,
        `<a href="#${reqAnchor(r.elementId)}"><strong>${esc(r.name)}</strong></a>`,
      ];
      const REQ_TO_REQ = new Set(['contains', 'deriveReqt', 'copy', 'trace', 'refine']);
      const reqEdges: { sourceId: string; targetId: string; keyword: string }[] = [];
      const reqEdgeSeen = new Set<string>();
      const addReqEdge = (kind: string, sourceId: string, targetId: string) => {
        const keyword = canonicalKind(kind);
        if (!REQ_TO_REQ.has(keyword) || sourceId === targetId || !reqRowByElement.has(sourceId) || !reqRowByElement.has(targetId)) return;
        const key = `${sourceId}|${targetId}|${keyword}`;
        if (reqEdgeSeen.has(key)) return;
        reqEdgeSeen.add(key);
        reqEdges.push({ sourceId, targetId, keyword });
      };
      for (const rel of h.relationships) addReqEdge(rel.type, rel.sourceId, rel.targetId);
      for (const rel of Object.values(repo.relationships)) addReqEdge(rel.kind, rel.sourceId, rel.targetId);
      for (const r of reqRows) {
        const ownerId = repo.requirements[r.elementId]?.ownerId;
        if (ownerId) addReqEdge('requirementContainment', ownerId, r.elementId);
      }
      const reqNode = (r: ReqRow) => ({ id: r.elementId, lines: [r.id || 'REQ', r.name], isRequirement: true, href: `#${reqAnchor(r.elementId)}` });

      // 3.4 Requirements only: per package, generated views of the requirements and their mutual links, then a flat table.
      body.push(num.heading(3, `${R}.4`, 'Requirements only'));
      outlineNodes.forEach(node => {
        body.push(pkgHeading(`${R}.4`, node));
        if (node.rows.length === 0) return;
        const grp = { title: node.title, leaf: node.title, rows: node.rows };
        const inPkg = new Set(grp.rows.map(r => r.elementId));
        body.push(num.numberFigures(renderRequirementLayerDiagram({
          caption: `Requirements only · ${grp.leaf}`, nodes: grp.rows.map(reqNode),
          edges: reqEdges.filter(e => inPkg.has(e.sourceId) && inPkg.has(e.targetId)),
        })));
        body.push(num.table({
          caption: `Requirements without their relationships · ${grp.leaf}`,
          className: 'req-only',
          head: ['Id', 'Name', 'Text'],
          rows: grp.rows.map(r => [...reqLinks(r), r.text ? reqText(r) : dash]),
        }));
      });

      // 3.5 Requirements and assigned elements: every element that satisfies, verifies, refines, traces or is allocated to a requirement.
      body.push(num.heading(3, `${R}.5`, 'Requirements and assigned elements'));
      const REPO_KIND_KEYWORD: Record<string, string> = { verificationCase: 'testCase' };
      const elementOrder: string[] = [];
      const elementKind = new Map<string, string>();
      const registerElement = (id: string, kind: string) => {
        if (elementKind.has(id) || reqRowByElement.has(id)) return;
        elementOrder.push(id); elementKind.set(id, REPO_KIND_KEYWORD[kind] ?? (kind || 'element'));
      };
      for (const b of h.blocks) if (b.stereotype !== 'requirement') registerElement(b.id, b.stereotype || 'block');
      for (const d of Object.values(repo.definitions)) registerElement(d.id, d.kind);
      for (const v of Object.values(repo.verificationCases)) registerElement(v.id, 'testCase');
      for (const u of Object.values(repo.useCases)) registerElement(u.id, 'useCase');
      for (const a of Object.values(repo.actors)) registerElement(a.id, 'actor');
      for (const c of Object.values(repo.connectors)) registerElement(c.id, 'connector');
      const kindsByElement = new Map<string, Map<string, Set<string>>>();
      const addLink = (rawKind: string, a: string, b: string) => {
        const kind = canonicalKind(rawKind);
        if (!ASSIGN.has(kind)) return;
        for (const [elId, reqId] of [[a, b], [b, a]]) {
          if (!reqRowByElement.has(reqId) || reqRowByElement.has(elId)) continue;
          if (!elementKind.has(elId)) {
            if (!hasSysmlReference(repo, elId)) continue;
            registerElement(elId, 'element');
          }
          const perReq = kindsByElement.get(elId) ?? new Map<string, Set<string>>();
          perReq.set(reqId, new Set([...(perReq.get(reqId) ?? []), kind]));
          kindsByElement.set(elId, perReq);
        }
      };
      for (const rel of h.relationships) addLink(rel.type, rel.sourceId, rel.targetId);
      for (const rel of Object.values(repo.relationships)) addLink(rel.kind, rel.sourceId, rel.targetId);
      for (const v of Object.values(repo.verificationCases)) for (const reqId of v.verifiesRequirementIds ?? []) addLink('verify', v.id, reqId);

      outlineNodes.forEach(node => {
        body.push(pkgHeading(`${R}.5`, node));
        if (node.rows.length === 0) return;
        const grp = { title: node.title, leaf: node.title, rows: node.rows };
        const inPkg = new Set(grp.rows.map(r => r.elementId));
        const assigned = new Set<string>();
        const layerRows: { cells: string[]; className?: string; span?: boolean }[] = [];
        const layerNodes = new Map<string, { id: string; lines: string[]; isRequirement: boolean; href?: string }>();
        const layerEdges: { sourceId: string; targetId: string; keyword: string }[] = [];
        for (const elId of elementOrder) {
          const perReq = kindsByElement.get(elId);
          if (!perReq || ![...perReq.keys()].some(r => inPkg.has(r))) continue;
          const href = elementHref(elId);
          const name = elementName(elId);
          const kind = elementKind.get(elId)!;
          layerRows.push({
            cells: [`&laquo;${esc(kind)}&raquo; ${href ? `<a href="${href}"><strong>${esc(name)}</strong></a>` : `<strong>${esc(name)}</strong>`}`],
            className: 'req-group', span: true,
          });
          layerNodes.set(elId, { id: elId, lines: [`«${kind}»`, name], isRequirement: false, ...(href ? { href } : {}) });
          for (const r of grp.rows) {
            const kinds = perReq.get(r.elementId);
            if (!kinds) continue;
            assigned.add(r.elementId);
            layerRows.push({ cells: [`<code>${esc(r.id)}</code>`, reqLinks(r)[1], r.text ? reqText(r) : dash, esc(r.priority), esc(r.owner), [...kinds].map(k => `&laquo;${esc(k)}&raquo;`).join(', ')] });
            layerNodes.set(r.elementId, reqNode(r));
            for (const k of kinds) layerEdges.push({ sourceId: elId, targetId: r.elementId, keyword: k });
          }
        }
        if (layerNodes.size > 0) {
          body.push(num.numberFigures(renderRequirementLayerDiagram({ caption: `Requirements and assigned elements · ${grp.leaf}`, nodes: [...layerNodes.values()], edges: layerEdges, tiers: true })));
        }
        const unassigned = grp.rows.filter(r => !assigned.has(r.elementId));
        if (unassigned.length > 0) {
          layerRows.push({ cells: ['Not assigned to any element'], className: 'req-group req-group-none', span: true });
          for (const r of unassigned) layerRows.push({ cells: [`<code>${esc(r.id)}</code>`, reqLinks(r)[1], r.text ? reqText(r) : dash, esc(r.priority), esc(r.owner), dash] });
        }
        body.push(num.table({
          caption: `Requirements grouped by the element they are assigned to · ${grp.leaf}`,
          className: 'req-by-element',
          head: ['Id', 'Name', 'Text', 'Priority', 'Assigned to', 'Link'],
          rows: layerRows,
        }));
      });

      // 2.6 Requirements by block (requirements report): each block with the requirements assigned to it, following the block hierarchy.
      if (reqScope) {
        body.push(num.heading(3, `${R}.6`, 'Requirements by block'));
        body.push('<p>One subsection per block that carries requirements, nested like the part hierarchy of the model. Each lists the requirements assigned to the block (satisfy, refine, trace, allocate, verify) with their text, priority and assignee, the requirement containment and the attachments. Blocks without a requirement on or below them are left out.</p>');
        const outlineIndex = new Map<string, ReqRow>();
        for (const node of outlineNodes) for (const r of node.rows) if (!outlineIndex.has(r.elementId)) outlineIndex.set(r.elementId, r);
        const outlinePos = new Map([...outlineIndex.keys()].map((id, i) => [id, i] as const));
        const reqChildren = new Map<string, string[]>();
        for (const r of reqRows) { const up = reqParentOf(r.elementId); if (up) reqChildren.set(up, [...(reqChildren.get(up) ?? []), r.elementId]); }
        const reqLink = (id: string): string => { const t = reqRowByElement.get(id)!; return `<a href="#${reqAnchor(id)}">${esc(`${t.id} ${t.name}`.trim())}</a>`; };
        const groupTable = (caption: string, reqIds: string[], kindsOf?: Map<string, Set<string>>): string => { const inTable = new Set(reqIds); return num.table({
          caption,
          className: 'req-by-block',
          head: ['Id', 'Name', 'Text', 'Priority', 'Assigned to', 'Link', 'Parent requirement', 'Child requirements', 'Attachments'],
          rows: reqIds.map(id => {
            const r = outlineIndex.get(id) ?? reqRowByElement.get(id)!;
            const up = reqParentOf(id);
            let level = 0;
            for (let cur = up, guard = 0; cur && inTable.has(cur) && guard < 200; cur = reqParentOf(cur), guard++) level++;
            const kids = reqChildren.get(id) ?? [];
            const attachments = repo.requirements[id]?.attachments;
            return [
              `<a href="#${reqAnchor(id)}"><code>${esc(r.id)}</code></a>`,
              `<div style="padding-left:${level * 14}px">${level > 0 ? '&#8627; ' : ''}<a href="#${reqAnchor(id)}"><strong>${esc(r.name)}</strong></a></div>`,
              r.text ? reqText(r) : dash, esc(r.priority), esc(r.owner),
              kindsOf?.get(id) ? [...kindsOf.get(id)!].map(k => `&laquo;${esc(k)}&raquo;`).join(', ') : dash,
              up ? reqLink(up) : dash,
              kids.length ? kids.map(reqLink).join(', ') : dash,
              attachments?.length ? attachmentLinks(attachments) : dash,
            ];
          }),
        }); };
        const inOutlineOrder = (ids: Iterable<string>): string[] => [...ids].sort((a, b) => (outlinePos.get(a) ?? 0) - (outlinePos.get(b) ?? 0));
        for (const g of blockGroups) {
          const link = (id: string, name: string) => `<a href="#${blockAnchor(id)}">${esc(name)}</a>`;
          const direct = inOutlineOrder(blockReqKinds.get(g.id)?.keys() ?? []);
          body.push(`<section class="req-block-group" id="${blockAnchor(g.id)}">
${num.heading(Math.min(6, 4 + g.depth), g.number, g.name)}
<p class="path-line">Block path: ${[...g.ancestors.map(a => link(a.id, a.name)), `<strong>${esc(g.name)}</strong>`].join(SEP)}</p>
${g.parent ? `<p class="path-line">Parent block: ${link(g.parent.id, g.parent.name)}</p>\n` : ''}${g.children.length ? `<p class="path-line">Child blocks: ${g.children.map(c => link(c, blockGroups.find(x => x.id === c)!.name)).join(', ')}</p>\n` : ''}${direct.length ? groupTable(`Requirements assigned to ${g.name}`, direct, blockReqKinds.get(g.id)) : '<p class="muted">No requirements are assigned to this block directly.</p>'}
</section>`);
        }
        const unassigned = inOutlineOrder(reqRows.map(r => r.elementId).filter(id => !assignedReqIds.has(id)));
        if (unassigned.length > 0) {
          body.push(`<section class="req-block-group" id="reqblk-none">
${num.heading(4, `${R}.6.${blockGroups.filter(g => !g.parent).length + 1}`, 'Requirements not assigned to a block')}
${groupTable('Requirements not assigned to a block', unassigned)}
</section>`);
        }
      }
    }
  }

  // ---- 4 Use cases ----------------------------------------------------------
  if (!reqScope) {
    body.push(num.heading(2, '4', 'Use cases'));
    const figures = renderUseCaseDiagrams(repo);
    const useCases = Object.values(repo.useCases);
    const actors = Object.values(repo.actors);
    if (figures.length === 0 && useCases.length === 0 && actors.length === 0) body.push(notModelled());
    else {
      if (figures.length > 0) body.push(num.numberFigures(figures.join('\n')));
      if (useCases.length > 0) {
        body.push(num.table({
          caption: 'Use cases',
          head: ['Use case', 'Subject', 'Extension points', 'Description'],
          rows: useCases.map(u => [
            `<strong>${esc(sysmlObjectLabel(u, 'Use Case'))}</strong>`,
            (u.subjectIds?.length ?? 0) > 0 ? esc(u.subjectIds!.map(id => resolveSysmlReferenceLabel(repo, id, 'Subject')).join(', ')) : dash,
            u.extensionPointIds.length ? esc(u.extensionPointIds.map(id => resolveSysmlReferenceLabel(repo, id, 'Extension Point')).join(', ')) : dash,
            u.description ? esc(u.description) : dash,
          ]),
        }));
      }
      if (actors.length > 0) {
        body.push(num.table({
          caption: 'Actors',
          head: ['Actor', 'Kind', 'Specialises'],
          rows: actors.map(a => {
            const general = actorGeneralizationIds(repo, a.id);
            return [
              `<strong>${esc(sysmlObjectLabel(a, 'Actor'))}</strong>`,
              a.isExternal ? 'External system' : 'Human role',
              general.length ? esc(general.map(id => resolveSysmlReferenceLabel(repo, id, 'Actor')).join(', ')) : dash,
            ];
          }),
        }));
      }
    }
  }

  // ---- 5 Structure ----------------------------------------------------------
  if (!reqScope) {
    body.push(num.heading(2, '5', 'Structure'));
    body.push(num.heading(3, '5.1', 'Block definition diagram'));
    const bddBlocks = h.blocks.filter(b => b.stereotype !== 'requirement') as BlockData[];
    if (bddBlocks.length === 0) body.push(notModelled());
    else {
      body.push(num.numberFigures(renderBddDiagram({ blocks: h.blocks, relationships: h.relationships, parts: h.parts, linkFor })));
      body.push(num.table({
        caption: 'Blocks, their properties and ports',
        head: ['Element', 'Properties', 'Ports', 'Internal structure'],
        rows: bddBlocks.map(b => {
          const node = ibdByBlock.get(b.id);
          return [
            `<strong>${esc(sysmlObjectLabel(b, 'Block'))}</strong><div class="req-text">${esc(`«${b.stereotype}»`)}</div>`,
            b.properties?.length ? b.properties.map(p => `<div>${esc(p.name)} : ${esc(typeText(p.type))}${p.defaultValue ? ` = ${esc(p.defaultValue)}` : ''}</div>`).join('') : dash,
            b.ports?.length ? b.ports.map(p => `<div>${esc(p.name)} : ${esc(typeText(p.type))}${p.direction ? ` (${esc(p.direction)})` : ''}</div>`).join('') : dash,
            node ? `<a href="#${sectionId(node.number)}">Section ${esc(node.number)}</a>` : dash,
          ];
        }),
      }));
    }

    body.push(num.heading(3, '5.2', 'Internal structure'));
    if (ibdNodes.length === 0) body.push(notModelled());
    else {
      body.push('<p>One subsection per internal block diagram, nested to mirror the part hierarchy. A part whose type has its own internal structure links to that subsection in the diagram.</p>');
      for (const node of ibdNodes) body.push(renderIbdSection(node));
    }
  }

  function renderIbdSection(node: IbdNode): string {
    const block = node.block;
    const blockParts = h.parts.filter(p => p.blockId === block.id) as PartData[];
    const partIds = new Set(blockParts.map(p => p.id));
    const envPortIds = new Set((block.ports ?? []).map(p => p.id));
    const validEnd = (partId: string, portId: string): boolean =>
      partIds.has(partId) || ((!partId || partId === block.id) && envPortIds.has(portId));
    // Same scoping as renderInteractiveDiagramHierarchy: both ends in this context ...
    const scoped = h.connectors.filter(c => validEnd(c.sourcePartId, c.sourcePortId) && validEnd(c.targetPartId, c.targetPortId)) as ConnectorData[];
    // ... plus connectors with only one end here, so the figure reports them as "not drawn" instead of hiding them.
    const touching = h.connectors.filter(c => validEnd(c.sourcePartId, c.sourcePortId) || validEnd(c.targetPartId, c.targetPortId)) as ConnectorData[];

    const title = node.path.join(' › ');
    let html = num.heading(Math.min(6, 4 + node.depth), node.number, title);
    const crumbs = node.ancestors.map(a => `<a href="#${sectionId(a.number)}">${esc(a.block.name)}</a>`);
    html += `<p class="path-line">Context path: ${[...crumbs, `<strong>${esc(block.name)}</strong>`].join(SEP)}${node.parent ? '' : ' (top-level context)'}</p>`;
    html += num.numberFigures(renderIbdDiagram({
      contextBlock: block, parts: blockParts, connectors: touching, blocks: h.blocks, allParts: h.parts, linkFor,
      frameLabel: ibdFrameLabel(repo, block.id),
    }));

    html += num.table({
      caption: `Parts of ${block.name}`,
      head: ['Part', 'Type', 'Multiplicity'],
      rows: blockParts.map(p => {
        const typeBlock = p.typeId ? blocksById.get(p.typeId) : undefined;
        const target = typeBlock ? ibdByBlock.get(typeBlock.id) : undefined;
        const typeCell = !typeBlock
          ? '<span class="muted">Unresolved type</span>'
          : target ? `<a href="#${sectionId(target.number)}">${esc(typeBlock.name)}</a>` : esc(typeBlock.name);
        return [`<strong>${esc(p.name?.trim() || 'Unnamed part')}</strong>`, typeCell, p.multiplicity ? esc(p.multiplicity) : dash];
      }),
    });

    const endText = (partId: string, portId: string): string => {
      const part = partId ? partsById.get(partId) : undefined;
      const owner = part ? (part.typeId ? blocksById.get(part.typeId) : undefined) : block;
      const portSource = [owner, block, ...h.blocks].filter((b): b is BlockData => Boolean(b));
      const port = portId ? portSource.flatMap(b => b.ports ?? []).find(pt => pt.id === portId) : undefined;
      const partName = part ? (part.name?.trim() || 'Unnamed part') : block.name;
      return port ? `${partName}.${sysmlObjectLabel(port, 'Port')}` : partName;
    };
    if (scoped.length === 0) html += '<p class="muted">This context has no connectors between its parts.</p>';
    else {
      html += num.table({
        caption: `Connectors in ${block.name}`,
        head: ['Source (part.port)', 'Target (part.port)', 'Item flow'],
        rows: scoped.map(c => {
          const flowRaw = c.itemFlow ?? c.label ?? '';
          const flow = flowRaw && hasSysmlReference(repo, flowRaw) ? resolveSysmlReferenceLabel(repo, flowRaw, 'Item Flow') : flowRaw;
          return [esc(endText(c.sourcePartId, c.sourcePortId)), esc(endText(c.targetPartId, c.targetPortId)), flow ? esc(flow) : dash];
        }),
      });
    }
    return html;
  }

  // ---- 6 Parametrics --------------------------------------------------------
  if (!reqScope) {
    body.push(num.heading(2, '6', 'Parametrics'));
    const figures = renderParametricDiagrams(repo);
    body.push(figures.length === 0 ? notModelled() : num.numberFigures(figures.join('\n')));
  }

  // ---- 7 Behaviour ----------------------------------------------------------
  if (!reqScope) {
    body.push(num.heading(2, '7', 'Behaviour'));
    body.push(num.heading(3, '7.1', 'Activities'));
    const activities = renderActivityDiagrams(repo);
    body.push(activities.length === 0 ? notModelled() : num.numberFigures(activities.join('\n')));

    body.push(num.heading(3, '7.2', 'Sequences and scenarios'));
    const sequences = renderSequenceDiagrams(repo);
    const scenarios = buildScenarioEntries(repo);
    if (sequences.length === 0 && scenarios.length === 0) body.push(notModelled());
    else {
      if (sequences.length > 0) body.push(num.numberFigures(sequences.join('\n')));
      scenarios.forEach((entry, i) => {
        body.push(num.heading(4, `7.2.${i + 1}`, `Scenario: ${entry.title}`));
        if (entry.context) body.push(`<p class="path-line">Scenario of ${esc(entry.context)}</p>`);
        body.push(entry.messages.length === 0
          ? '<p class="muted">No messages.</p>'
          : num.table({ caption: `Messages of ${entry.title}`, head: ['#', 'Message'], rows: entry.messages.map(m => [String(m.position), esc(m.sentence)]) }));
        if (entry.links.length > 0) {
          body.push(num.table({
            caption: `Relationships of ${entry.title}`,
            head: ['Relationship', 'From', 'To'],
            rows: entry.links.map(l => [esc(l.kind), esc(l.from), esc(l.to)]),
          }));
        }
      });
    }

    body.push(num.heading(3, '7.3', 'State machines'));
    if (smNodes.length === 0) body.push(notModelled());
    else {
      body.push('<p>One subsection per state-machine layer, nested by the state that owns it. A state with sub-states links to its layer in the diagram.</p>');
      for (const node of smNodes) body.push(renderSmSection(node));
    }
  }

  function renderSmSection(node: SmNode): string {
    const layer = node.layer;
    const nameOf = (id: string): string => {
      const s = stateById.get(id);
      if (s) return s.name?.trim() || 'Unnamed state';
      const j = h.junctions.find(x => x.id === id);
      return j ? (j.name?.trim() || `${friendlySysmlKind(j.type, 'Junction')} junction`) : 'Unknown state';
    };
    let html = num.heading(Math.min(6, 4 + node.depth), node.number, layerLabel(layer));
    const parentState = layer.parentStateId ? stateById.get(layer.parentStateId) : undefined;
    const crumbs = node.ancestors.map(a => `<a href="#${sectionId(a.number)}">${esc(layerLabel(a.layer))}</a>`);
    html += `<p class="path-line">Region path: ${[...crumbs, `<strong>${esc(layerLabel(layer))}</strong>`].join(SEP)}${parentState ? ` &mdash; sub-states of ${esc(parentState.name?.trim() || 'a state')}` : ' (top-level region)'}</p>`;
    html += num.numberFigures(renderStateMachineDiagrams({
      layers: [layer], states: h.states, junctions: h.junctions, transitions: h.transitions, linkForState,
    }).join('\n'));

    const layerStates = h.states.filter(s => layer.stateIds.includes(s.id));
    if (layerStates.length === 0) html += '<p class="muted">This region has no states.</p>';
    else {
      html += num.table({
        caption: `States of ${layerLabel(layer)}`,
        head: ['State', 'Entry', 'During', 'Exit'],
        rows: layerStates.map(s => [
          `<strong>${esc(s.name?.trim() || 'Unnamed state')}</strong>${s.autostart ? ' <span class="tag">initial</span>' : ''}`,
          s.entry ? `<code>${esc(s.entry)}</code>` : dash,
          s.during ? `<code>${esc(s.during)}</code>` : dash,
          s.exit ? `<code>${esc(s.exit)}</code>` : dash,
        ]),
      });
    }
    const layerTransitions = h.transitions.filter(t => layer.transitionIds.includes(t.id));
    if (layerTransitions.length === 0) html += '<p class="muted">This region has no transitions.</p>';
    else {
      html += num.table({
        caption: `Transitions of ${layerLabel(layer)}`,
        head: ['Source &#8594; target', 'Guard', 'Action'],
        rows: layerTransitions.map(t => [
          `${esc(nameOf(t.sourceId))} &#8594; ${esc(nameOf(t.targetId))}`,
          t.condition ? `<code>[${esc(t.condition)}]</code>` : t.afterTicks != null ? `<code>after(${esc(String(t.afterTicks))})</code>` : dash,
          t.action ? `<code>${esc(t.action)}</code>` : dash,
        ]),
      });
    }
    return html;
  }

  // ---- 8 RTM ----------------------------------------------------------------
  if (!reqScope) {
    body.push(num.heading(2, RTM, 'Requirements Traceability Matrix'));
    body.push(renderRtmSection({
      repository: repo,
      matrix: input.traceability.matrix,
      metrics: input.traceability.metrics,
      modelHash: input.traceability.modelHash,
      repositoryRevision: input.traceability.repositoryRevision,
      requirementHref: id => (reqElementIds.has(id) && reqRowsRendered ? `#${reqAnchor(id)}` : undefined),
    }, num, RTM));
  }

  // ---- 9.. App-supplied sections -------------------------------------------
  (reqScope ? [] : input.extraSections ?? []).forEach((extra, i) => {
    const number = String(9 + i);
    body.push(`<section class="extra" data-extra="${esc(extra.id)}">${num.heading(2, number, extra.title)}${num.numberSubheadings(extra.html, number)}</section>`);
  });

  // ---- Appendix A -----------------------------------------------------------
  if (!reqScope) {
    body.push(num.heading(2, 'A', 'Diagnostics', 'appendix-h', 'Appendix A'));
    body.push(num.heading(3, 'A.1', 'Model consistency diagnostics'));
    const errors = input.diagnostics?.errors ?? [];
    const removed = [
      ...(input.diagnostics?.removedRelationshipIds ?? []).map(() => 'relationship'),
      ...(input.diagnostics?.removedConnectorIds ?? []).map(() => 'connector'),
    ];
    if (!input.diagnostics) body.push('<p class="muted">No consistency diagnostics were supplied.</p>');
    else if (errors.length === 0 && removed.length === 0) body.push('<p class="analysis-ok">&check; No consistency problems were found.</p>');
    else {
      if (removed.length > 0) body.push(`<p>${removed.length} dangling connection${removed.length === 1 ? ' was' : 's were'} removed before the report was built (${removed.filter(r => r === 'relationship').length} relationships, ${removed.filter(r => r === 'connector').length} connectors).</p>`);
      if (errors.length > 0) {
        body.push(num.table({
          caption: 'Model consistency errors',
          head: ['Code', 'Detail'],
          rows: errors.map(e => [`<code>${esc(e.code)}</code>`, esc(humanize(e.message))]),
        }));
      }
    }

    body.push(num.heading(3, 'A.2', 'Traceability diagnostics'));
    const traceDiagnostics = input.traceability.diagnostics ?? [];
    body.push(traceDiagnostics.length === 0
      ? '<p class="analysis-ok">&check; No traceability problems were found.</p>'
      : num.table({
        caption: 'Traceability diagnostics',
        head: ['Code', 'Detail'],
        rows: traceDiagnostics.map(d => [`<code>${esc(d.code)}</code>`, esc(humanize(d.message))]),
      }));

    body.push(num.heading(3, 'A.3', 'Connections not drawn'));
    if (num.accounting.length === 0) body.push('<p class="analysis-ok">&check; Every connection in scope is drawn in the figures of this report.</p>');
    else {
      const total = num.accounting.reduce((sum, a) => sum + a.omitted, 0);
      body.push(`<p>${total} connection${total === 1 ? '' : 's'} in scope of ${num.accounting.length} figure${num.accounting.length === 1 ? '' : 's'} could not be drawn in that view.</p>`);
      body.push(num.table({
        caption: 'Figures with connections that are not drawn',
        head: ['Figure', 'Diagram', 'Not drawn', 'Detail'],
        rows: num.accounting.map(a => [
          `<a href="#fig-${a.figure}">Figure ${a.figure}</a>`, a.caption, String(a.omitted), a.note || dash,
        ]),
      }));
    }

    // ---- Appendix B ---------------------------------------------------------
    body.push(num.heading(2, 'B', 'Glossary of SysML notation', 'appendix-h', 'Appendix B'));
    const glossary: [string, string, string][] = [
      ['&laquo;block&raquo;', 'Block', 'A modular unit of system structure; compartments list its properties, operations and ports.'],
      ['Part', 'Part property', 'A usage of a block inside another block, drawn as a box in an internal block diagram. Written name : Type [multiplicity].'],
      ['Small square', 'Port', 'An interaction point on a block or part. Position follows the flow direction where it is declared.'],
      ['Solid line with arrow', 'Connector / item flow', 'Links two ports or parts; the label names the item that flows along it.'],
      ['Filled diamond', 'Composition', 'The whole owns the part; the part cannot outlive the whole.'],
      ['Hollow diamond', 'Aggregation', 'The whole references shared parts.'],
      ['Hollow triangle', 'Generalization', 'Points from the specific element to the general one.'],
      ['Dashed arrow', 'Dependency', 'Labelled with its keyword, for example &laquo;satisfy&raquo;, &laquo;verify&raquo;, &laquo;refine&raquo;, &laquo;deriveReqt&raquo;, &laquo;trace&raquo;, &laquo;allocate&raquo;.'],
      ['Circle with cross', 'Containment', 'A requirement contains the requirements nested under it.'],
      ['Orange outline', 'Requirement', 'A statement of need with an identifier, text, status and priority.'],
      ['Ellipse / stick figure', 'Use case / actor', 'A use case lives inside its subject boundary; actors stand outside. &laquo;include&raquo; and &laquo;extend&raquo; are dashed.'],
      ['Rounded box, bars', 'Activity', 'Actions with control flow (solid) and object flow (dashed); decision/merge diamonds, fork/join bars; swimlanes are partitions.'],
      ['Lifeline, arrows', 'Sequence', 'Messages run top to bottom: filled head = synchronous call, open head = asynchronous, dashed = reply. Frames are combined fragments (alt, opt, loop, par).'],
      ['Rounded rectangle with squares', 'Constraint property', 'A parametric constraint; the small squares are its parameters, bound to value properties by binding connectors.'],
      ['Rounded state box', 'State', 'Shows entry / during / exit actions. A container box holds sub-states; a linked state has its own subsection.'],
      ['[guard] / action', 'Transition label', 'The transition fires when the guard holds and then runs the action; after(n) is a timed trigger.'],
      ['H, H*', 'History', 'Shallow and deep history pseudostates.'],
      ['S V R D T', 'Grid glyphs', 'Requirement to element grid: satisfy, verify, refine, derive, trace.'],
    ];
    body.push(num.table({
      caption: 'Notation used in this report',
      className: 'glossary',
      head: ['Symbol', 'Name', 'Meaning'],
      rows: glossary.map(([s, n, m]) => [s, `<strong>${n}</strong>`, m]),
    }));
  }

  // ---- Front matter (built last so the lists know every figure and table) ----


  const cover = `<section class="cover">
<div class="kicker">${esc(input.projectName)}</div>
<h1>${reqScope ? 'Requirements Report' : 'System Architecture &amp; Design Report'}</h1>
<div class="subtitle">${esc(input.projectName)}</div>
<table class="meta">
<tr><th>Document ID</th><td>${esc(docId)}</td></tr>
<tr><th>Revision</th><td>${esc(revision)}</td></tr>
<tr><th>Date</th><td>${esc(formatDate(input.generatedAt))}</td></tr>
<tr><th>Author</th><td>${esc(input.author)}</td></tr>
<tr><th>Engine</th><td>${esc(input.engineVersion)}</td></tr>
</table>
<div class="classification">COMPANY CONFIDENTIAL</div>
</section>`;

  const front = `<section class="front">${control}
<h2 class="first" id="contents">Contents</h2>
${num.tableOfContents()}
<h3>List of figures</h3>
${num.listOfFigures()}
<h3>List of tables</h3>
${num.listOfTables()}
</section>`;

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>${esc(input.projectName)} - ${reqScope ? 'Requirements Report' : 'System Architecture &amp; Design Report'}</title><style>${SYSTEM_REPORT_CSS}</style></head>
<body><nav class="report-nav" aria-label="Report navigation"><button type="button" data-nav="back" title="Back" disabled>&#8592; Back</button><button type="button" data-nav="forward" title="Forward" disabled>Forward &#8594;</button><button type="button" data-nav="contents" title="Go to the table of contents">Contents</button><button type="button" data-nav="top" title="Go to the top of the report">Top</button></nav><div class="report">
${cover}
${front}
${body.join('\n')}
</div><div class="print-footer">${esc(docId)} &middot; ${esc(input.projectName)}</div>${REPORT_SCRIPT}</body></html>`;
}
