import type { SysmlRepository, SysmlRelationship } from '../../../engine/sysml/model';
import type { DiagramPresentation } from '../../../engine/sysml/presentationState';
import {
  buildViewContent, stakeholdersOf, viewpointOf, presentationDiagramKinds, type ViewContent,
} from '../../../engine/sysml/views';
import { escapeHtml, measureNode, wrapFigure, type DiagramRect } from '../reportDiagramModel';
import { renderActivityDiagrams, renderPackageDiagrams, renderSequenceDiagrams, renderUseCaseDiagrams } from '../reportDiagrams.sysml';
import { renderBddDiagram, renderIbdDiagram } from '../reportDiagrams';
import { renderRequirementDiagramViews } from '../reportRequirementDiagrams';
import { projectLegacyDiagram } from '../../../services/sysmlCommandGateway';
import { SYSTEM_REPORT_CSS } from '../systemReport/reportStyles';

/**
 * SysML 1.6 §7.3.2 / Cameo + MagicGrid practice: a View is made for the Stakeholders of its Viewpoint, and the document
 * generated from it holds the Viewpoint framing and exactly the model content the View exposes - nothing else.
 */
/** An element a View can expose that is not in the SysML repository (a state of the state machine). */
export interface ViewExternalElement { id: string; name: string; kind: string; details?: string[] }

export interface ViewReportInput {
  repository: SysmlRepository;
  viewIds: string[];
  projectName: string;
  generatedAt: Date;
  /** When given the report is a Stakeholder report: titled after the Stakeholder, one chapter per View. */
  stakeholderId?: string;
  author?: string;
  diagramPresentations?: Record<string, DiagramPresentation>;
  /** Exposed ids that are not SysML elements (state machine states), listed with their kind and details. */
  externalElements?: ViewExternalElement[];
}

const esc = escapeHtml;

type AnyRecord = Record<string, any>;

interface FeatureRef { kind: 'property' | 'port'; feature: AnyRecord; blockId: string }

function featureIndex(repo: SysmlRepository): Map<string, FeatureRef> {
  const index = new Map<string, FeatureRef>();
  for (const definition of Object.values(repo.definitions ?? {}) as AnyRecord[]) {
    for (const property of definition.properties ?? []) if (property?.id) index.set(property.id, { kind: 'property', feature: property, blockId: definition.id });
    for (const port of definition.ports ?? []) if (port?.id) index.set(port.id, { kind: 'port', feature: port, blockId: definition.id });
  }
  return index;
}

function lookup(repo: SysmlRepository, id: string): AnyRecord | undefined {
  return (repo.packages?.[id] ?? repo.definitions?.[id] ?? repo.requirements?.[id] ?? repo.usages?.[id] ?? repo.actors?.[id]
    ?? repo.useCases?.[id] ?? repo.subjects?.[id] ?? repo.verificationCases?.[id] ?? repo.diagrams?.[id]) as AnyRecord | undefined;
}

function metaclassOf(item: AnyRecord): string {
  if (item.kind === 'diagram') return `${item.diagramKind ?? ''} diagram`.trim();
  return String(item.kind ?? 'element');
}

function multiplicityText(m: AnyRecord | undefined): string {
  if (!m) return '';
  const lower = m.lower ?? 1;
  const upper = m.upper ?? 1;
  return lower === upper ? String(lower) : `${lower}..${upper}`;
}

function nameOf(repo: SysmlRepository, features: Map<string, FeatureRef>, id: string | undefined): string {
  if (!id) return '';
  const item = lookup(repo, id);
  if (item) return String(item.name || id);
  const feature = features.get(id);
  return feature ? String(feature.feature.name || id) : id;
}

function textBlock(label: string, value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return text ? `<p><strong>${esc(label)}:</strong> ${esc(text)}</p>` : '';
}

function listOrDash(items: string[]): string {
  return items.length === 0 ? '<p class="muted">-</p>' : `<ul>${items.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`;
}

function viewpointSection(repo: SysmlRepository, viewId: string, content: ViewContent): string {
  const viewpoint = viewpointOf(repo, viewId);
  if (!viewpoint) return '<h3>Viewpoint</h3><p class="not-modelled">This View has no Viewpoint.</p>';
  const stakeholders = stakeholdersOf(repo, viewpoint.id);
  const stakeholderRows = stakeholders.length === 0
    ? '<p class="muted">-</p>'
    : `<table class="data"><thead><tr><th>Stakeholder</th><th>Concerns</th></tr></thead><tbody>${stakeholders.map(s => `<tr><td>${esc(s.name)}</td><td>${(s.concerns ?? []).map(c => esc(c)).join('<br/>') || '-'}</td></tr>`).join('')}</tbody></table>`;
  return `<h3>Viewpoint: ${esc(viewpoint.name)}</h3>
${textBlock('Purpose', viewpoint.purpose)}
<h4>Stakeholders</h4>${stakeholderRows}
<h4>Concerns framed</h4>${listOrDash(content.concerns)}
${textBlock('Languages', (viewpoint.languages ?? []).join(', '))}
${textBlock('Presentation', (viewpoint.presentation ?? []).join(', '))}
${textBlock('Method', viewpoint.methodText)}`;
}

function relationsOf(repo: SysmlRepository, features: Map<string, FeatureRef>, id: string): string[] {
  return Object.values(repo.relationships ?? {})
    .filter(r => r.kind !== 'expose' && r.kind !== 'conform' && (r.sourceId === id || r.targetId === id))
    .map(r => (r.sourceId === id
      ? `${r.kind} → ${nameOf(repo, features, r.targetId)}`
      : `${nameOf(repo, features, r.sourceId)} → ${r.kind}`));
}

const REQUIREMENT_LINKS: Array<{ label: string; kinds: string[]; side: 'target' | 'source' | 'either' }> = [
  { label: 'Satisfied by', kinds: ['satisfy'], side: 'target' },
  { label: 'Verified by', kinds: ['verify'], side: 'target' },
  { label: 'Derived from', kinds: ['deriveReqt', 'derive'], side: 'source' },
  { label: 'Derives', kinds: ['deriveReqt', 'derive'], side: 'target' },
  { label: 'Refined by', kinds: ['refine'], side: 'target' },
  { label: 'Traced to', kinds: ['trace'], side: 'either' },
];

/** A requirement as Cameo's specification shows it: Id, Text and the properties of the panel, then its links to other elements. */
function requirementSpecification(repo: SysmlRepository, features: Map<string, FeatureRef>, item: AnyRecord): string {
  const rows: Array<[string, string]> = [];
  const row = (label: string, value: unknown) => {
    const text = value === undefined || value === null ? '' : String(value).trim();
    if (text) rows.push([label, text]);
  };
  row('Id', item.requirementId ?? item.reqId ?? item.id);
  row('Text', item.text);
  row('Status', item.status);
  row('Priority', item.priority);
  row('Risk', item.risk);
  row('Source', item.source);
  row('Rationale', item.rationale);
  row('Version', item.version);
  row('Baseline', item.baselineId ? nameOf(repo, features, item.baselineId) || item.baselineId : '');
  row('Owner', item.owner);
  const relationships = Object.values(repo.relationships ?? {}) as SysmlRelationship[];
  for (const link of REQUIREMENT_LINKS) {
    const names: string[] = [];
    for (const relationship of relationships) {
      if (!link.kinds.includes(relationship.kind)) continue;
      // deriveReqt: the derived requirement is the source ("Derived from" lists the targets); the others point at the requirement.
      const other = link.side === 'target' ? (relationship.targetId === item.id ? relationship.sourceId : undefined)
        : link.side === 'source' ? (relationship.sourceId === item.id ? relationship.targetId : undefined)
        : (relationship.sourceId === item.id ? relationship.targetId : relationship.targetId === item.id ? relationship.sourceId : undefined);
      if (other) names.push(nameOf(repo, features, other));
    }
    if (names.length > 0) rows.push([link.label, [...new Set(names)].join(', ')]);
  }
  return `<table class="data requirement-spec"><caption>Specification of ${esc(String(item.name ?? item.id))}</caption><tbody>${rows.map(([label, value]) => `<tr><th scope="row">${esc(label)}</th><td>${esc(value)}</td></tr>`).join('')}</tbody></table>`;
}

function externalEntry(element: ViewExternalElement): string {
  const details = element.details && element.details.length > 0 ? `<h6>Details</h6>${listOrDash(element.details)}` : '';
  return `<section class="spec"><h5>${esc(element.name)} <span class="muted">(${esc(element.kind)})</span></h5>${details}</section>`;
}

function specEntry(repo: SysmlRepository, features: Map<string, FeatureRef>, id: string, external?: Map<string, ViewExternalElement>): string {
  const outside = external?.get(id);
  if (outside && !lookup(repo, id) && !features.get(id)) return externalEntry(outside);
  const feature = features.get(id);
  if (feature) {
    const block = lookup(repo, feature.blockId);
    const f = feature.feature;
    const typeName = nameOf(repo, features, f.typeId);
    const detail = feature.kind === 'port'
      ? `${esc(String(f.portKind ?? f.kind ?? 'port'))}${f.direction ? `, ${esc(String(f.direction))}` : ''}${typeName ? ` : ${esc(typeName)}` : ''}`
      : `${esc(String(f.kind ?? 'property'))}${typeName ? ` : ${esc(typeName)}` : ''}${f.multiplicity ? ` [${esc(multiplicityText(f.multiplicity))}]` : ''}`;
    return `<section class="spec"><h5>${esc(String(f.name || id))} <span class="muted">(${feature.kind})</span></h5>
<p class="path-line">Owner: ${esc(String(block?.name ?? feature.blockId))}</p><p>${detail}</p></section>`;
  }
  const item = lookup(repo, id);
  if (!item) return '';
  const owner = item.ownerId ? lookup(repo, item.ownerId) : undefined;
  const parts: string[] = [`<h5>${esc(String(item.name || id))} <span class="muted">(${esc(metaclassOf(item))})</span></h5>`];
  if (owner) parts.push(`<p class="path-line">Owner: ${esc(String(owner.name || item.ownerId))}</p>`);
  const documentation = item.documentation ?? item.description;
  parts.push(textBlock('Documentation', documentation));
  if (Array.isArray(item.properties) || Array.isArray(item.ports) || Array.isArray(item.operations)) {
    const properties: AnyRecord[] = item.properties ?? [];
    const ports: AnyRecord[] = item.ports ?? [];
    const operations: unknown[] = item.operations ?? [];
    if (properties.length > 0) {
      parts.push(`<table class="data"><caption>Properties of ${esc(String(item.name))}</caption><thead><tr><th>Name</th><th>Kind</th><th>Type</th><th>Multiplicity</th></tr></thead><tbody>${properties.map(p => `<tr><td>${esc(String(p.name ?? ''))}</td><td>${esc(String(p.kind ?? ''))}</td><td>${esc(nameOf(repo, features, p.typeId))}</td><td>${esc(multiplicityText(p.multiplicity))}</td></tr>`).join('')}</tbody></table>`);
    }
    if (ports.length > 0) {
      parts.push(`<table class="data"><caption>Ports of ${esc(String(item.name))}</caption><thead><tr><th>Name</th><th>Kind</th><th>Direction</th><th>Type</th></tr></thead><tbody>${ports.map(p => `<tr><td>${esc(String(p.name ?? ''))}</td><td>${esc(String(p.portKind ?? p.kind ?? ''))}</td><td>${esc(String(p.direction ?? ''))}</td><td>${esc(nameOf(repo, features, p.typeId))}</td></tr>`).join('')}</tbody></table>`);
    }
    if (operations.length > 0) parts.push(`<p><strong>Operations:</strong> ${operations.map(o => esc(typeof o === 'string' ? o : String((o as AnyRecord)?.name ?? ''))).join(', ')}</p>`);
  }
  if (item.kind === 'requirement') parts.push(requirementSpecification(repo, features, item));
  if (Array.isArray(item.concerns) && item.kind === 'stakeholder') parts.push(`<h6>Concerns</h6>${listOrDash(item.concerns.map(String))}`);
  if (item.kind === 'useCase' || item.kind === 'actor') {
    const relations = relationsOf(repo, features, id);
    if (relations.length > 0) parts.push(`<h6>Relations</h6>${listOrDash(relations)}`);
  }
  return `<section class="spec">${parts.join('\n')}</section>`;
}

const TRACE_KINDS = new Set(['satisfy', 'verify', 'deriveReqt', 'refine', 'trace', 'copy']);

function traceabilitySection(repo: SysmlRepository, features: Map<string, FeatureRef>, content: ViewContent): string {
  const inView = new Set(content.elementIds);
  const rels = (Object.values(repo.relationships ?? {}) as SysmlRelationship[])
    .filter(r => TRACE_KINDS.has(r.kind) && inView.has(r.sourceId) && inView.has(r.targetId))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (rels.length === 0) return '<h3>Traceability</h3><p class="not-modelled">No traceability relationship between the elements of this View.</p>';
  return `<h3>Traceability</h3><table class="data"><thead><tr><th>Source</th><th>Relationship</th><th>Target</th></tr></thead><tbody>${rels.map(r => `<tr><td>${esc(nameOf(repo, features, r.sourceId))}</td><td>&laquo;${esc(r.kind === 'deriveReqt' ? 'deriveReqt' : r.kind)}&raquo;</td><td>${esc(nameOf(repo, features, r.targetId))}</td></tr>`).join('')}</tbody></table>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Diagrams
// ---------------------------------------------------------------------------------------------------------------------

function diagramNodeIds(repo: SysmlRepository, diagramId: string, presentations?: Record<string, DiagramPresentation>): string[] {
  const diagram = repo.diagrams[diagramId] as AnyRecord;
  const known = (id: string) => Boolean(lookup(repo, id)) && !repo.diagrams[id];
  const drawn = presentations?.[diagramId]?.elementIds ?? [];
  const fromPresentation = drawn.filter(known);
  if (fromPresentation.length > 0) return fromPresentation;
  const ids: string[] = [];
  const ownerId = diagram.ownerId as string | undefined;
  if (ownerId) {
    for (const collection of [repo.packages, repo.definitions, repo.requirements, repo.usages, repo.actors, repo.useCases, repo.verificationCases] as Array<Record<string, AnyRecord> | undefined>) {
      for (const item of Object.values(collection ?? {})) if (item.ownerId === ownerId && item.id !== diagramId && item.kind !== 'view') ids.push(item.id);
    }
  }
  return ids;
}

interface BoxNode { id: string; lines: string[]; width: number; height: number; x: number; y: number; accent: string }

function genericDiagram(repo: SysmlRepository, features: Map<string, FeatureRef>, diagram: AnyRecord, nodeIds: string[], contextBlock?: AnyRecord): string {
  const requirementKind = diagram.diagramKind === 'requirements';
  const nodes: BoxNode[] = [];
  const addNode = (id: string, lines: string[], accent: string) => {
    const sized = measureNode(id, lines, 'bdd', 110);
    nodes.push({ id, lines: sized.lines, width: Math.max(sized.width, 130), height: sized.height, x: 0, y: 0, accent });
  };
  for (const id of nodeIds) {
    const item = lookup(repo, id);
    if (!item) continue;
    if (item.kind === 'requirement') {
      addNode(id, [`«requirement»`, String(item.requirementId ?? item.reqId ?? ''), String(item.name ?? '')], '#b45309');
      continue;
    }
    if (requirementKind && item.kind !== 'requirement') continue;
    const lines = [`«${item.kind === 'package' ? 'package' : item.kind}»`, String(item.name ?? id)];
    for (const property of ((item.properties ?? []) as AnyRecord[]).slice(0, 5)) lines.push(`${property.name}${property.typeId ? `: ${nameOf(repo, features, property.typeId)}` : ''}`);
    for (const port of ((item.ports ?? []) as AnyRecord[]).slice(0, 4)) lines.push(`port ${port.name}`);
    addNode(id, lines, '#0b3445');
  }
  if (contextBlock) {
    for (const property of ((contextBlock.properties ?? []) as AnyRecord[]).filter(p => p.kind === 'part')) {
      addNode(property.id, [`${property.name} : ${nameOf(repo, features, property.typeId)}`], '#0b3445');
    }
  }
  if (nodes.length === 0) return `<figure class="report-figure report-figure-empty"><p>${esc(String(diagram.name))}: nothing to draw.</p></figure>`;
  const columns = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(nodes.length))));
  const gapX = 50;
  const gapY = 44;
  const colWidth = Math.max(...nodes.map(n => n.width));
  let y = 10;
  for (let row = 0; row * columns < nodes.length; row++) {
    const rowNodes = nodes.slice(row * columns, row * columns + columns);
    const rowHeight = Math.max(...rowNodes.map(n => n.height));
    rowNodes.forEach((node, column) => { node.x = 10 + column * (colWidth + gapX) + (colWidth - node.width) / 2; node.y = y; });
    y += rowHeight + gapY;
  }
  const byId = new Map(nodes.map(n => [n.id, n]));
  const centre = (n: BoxNode) => ({ x: n.x + n.width / 2, y: n.y + n.height / 2 });
  const edges = (Object.values(repo.relationships ?? {}) as SysmlRelationship[])
    .filter(r => r.kind !== 'expose' && r.kind !== 'conform' && byId.has(r.sourceId) && byId.has(r.targetId) && r.sourceId !== r.targetId);
  const edgeSvg = edges.map(r => {
    const a = centre(byId.get(r.sourceId)!); const b = centre(byId.get(r.targetId)!);
    const mx = (a.x + b.x) / 2; const my = (a.y + b.y) / 2;
    return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#546e7a" stroke-width="1.3" marker-end="url(#rf-arrow)"${['dependency', 'satisfy', 'verify', 'refine', 'trace', 'deriveReqt'].includes(r.kind) ? ' stroke-dasharray="5,4"' : ''}/><text x="${mx}" y="${my - 3}" font-size="10" text-anchor="middle" fill="#334155" stroke="#fff" stroke-width="3" paint-order="stroke">«${esc(r.kind)}»</text>`;
  }).join('');
  const nodeSvg = nodes.map(n => `<g data-node="${esc(n.id)}"><rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="3" fill="#ffffff" stroke="${n.accent}" stroke-width="1.5"/>${n.lines.map((line, i) => `<text x="${n.x + n.width / 2}" y="${n.y + 8 + (i + 1) * 15 - 3}" font-size="11" text-anchor="middle" fill="#1f2933"${i === 1 ? ' font-weight="600"' : ''}>${esc(line)}</text>`).join('')}</g>`).join('');
  const width = 20 + columns * colWidth + (columns - 1) * gapX;
  const viewBox: DiagramRect = { x: 0, y: 0, width, height: Math.max(y, 40) };
  return wrapFigure(edgeSvg + nodeSvg, `${diagram.name} (${diagram.diagramKind} diagram)`, viewBox);
}

function delegatedFigures(repo: SysmlRepository, diagram: AnyRecord, nodeIds: string[]): string[] | undefined {
  const idSet = new Set(nodeIds);
  const context = diagram.contextElementId ? repo.definitions?.[diagram.contextElementId] as AnyRecord | undefined : undefined;
  const pick = <T extends AnyRecord>(collection: Record<string, T> | undefined, ids: Set<string>): Record<string, T> =>
    Object.fromEntries(Object.entries(collection ?? {}).filter(([id]) => ids.has(id)));
  try {
    switch (diagram.diagramKind) {
      case 'sequence':
        if (context?.kind !== 'interaction') return undefined;
        return renderSequenceDiagrams({ ...repo, definitions: { [context.id]: context } as any });
      case 'activity':
        if (context?.kind !== 'activity') return undefined;
        return renderActivityDiagrams({ ...repo, definitions: { [context.id]: context } as any });
      case 'useCase': {
        const useCases = pick(repo.useCases, idSet);
        const actors = pick(repo.actors, idSet);
        if (Object.keys(useCases).length + Object.keys(actors).length === 0) return undefined;
        const within = new Set([...Object.keys(useCases), ...Object.keys(actors)]);
        const relationships = Object.fromEntries(Object.entries(repo.relationships ?? {}).filter(([, r]) => within.has(r.sourceId) && within.has(r.targetId)));
        return renderUseCaseDiagrams({ ...repo, useCases, actors, subjects: pick(repo.subjects, idSet), relationships });
      }
      case 'package': {
        const packages = pick(repo.packages, idSet);
        if (Object.keys(packages).length === 0) return undefined;
        const within = new Set(Object.keys(packages));
        const relationships = Object.fromEntries(Object.entries(repo.relationships ?? {}).filter(([, r]) => within.has(r.sourceId) && within.has(r.targetId)));
        return renderPackageDiagrams({ ...repo, packages, relationships });
      }
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
}

/** Puts the diagram's name in the caption of every figure so the figure reads on its own. */
function captioned(html: string, name: string): string {
  return html.replace(/<figure\b[^>]*>[\s\S]*?<\/figure>/g, figure => {
    if (figure.includes(`>${esc(name)}`) || figure.includes(`${esc(name)} &middot;`)) return figure;
    if (/<figcaption[^>]*>/.test(figure)) return figure.replace(/(<figcaption[^>]*>)/, `$1${esc(name)} &middot; `);
    return figure.replace('</figure>', `<figcaption class="report-figure-caption">${esc(name)}</figcaption></figure>`);
  });
}

/** The diagram as the user laid it out, drawn by the renderers of the system report; undefined when none applies. */
function laidOutFigures(repo: SysmlRepository, diagram: AnyRecord, nodeIds: string[], presentations?: Record<string, DiagramPresentation>): string[] | undefined {
  const presentation = presentations?.[diagram.id];
  if (!presentation || (presentation.elementIds ?? []).length === 0) return undefined;
  const legacy = projectLegacyDiagram(repo, {}, presentations ?? {});
  const within = new Set(nodeIds);
  try {
    switch (diagram.diagramKind) {
      case 'requirements': {
        const only = { ...repo, diagrams: { [diagram.id]: repo.diagrams[diagram.id] } } as SysmlRepository;
        const views = renderRequirementDiagramViews({ repository: only, blocks: legacy.blocks, relationships: legacy.relationships, presentations });
        return views.length > 0 ? views.map(view => view.html) : undefined;
      }
      case 'bdd': {
        const blocks = legacy.blocks.filter(block => within.has(block.id));
        if (blocks.length === 0) return undefined;
        const ids = new Set(blocks.map(block => block.id));
        return [renderBddDiagram({ blocks, relationships: legacy.relationships.filter(r => ids.has(r.sourceId) && ids.has(r.targetId)), parts: [] })];
      }
      case 'ibd': {
        const context = diagram.contextElementId ? legacy.blocks.find(block => block.id === diagram.contextElementId) : undefined;
        if (!context) return undefined;
        const drawn = new Set(presentation.elementIds);
        const ownParts = legacy.parts.filter(part => part.blockId === context.id);
        const parts = ownParts.some(part => drawn.has(part.id)) ? ownParts.filter(part => drawn.has(part.id)) : ownParts;
        return [renderIbdDiagram({ contextBlock: context, parts, connectors: legacy.connectors, blocks: legacy.blocks, allParts: legacy.parts, linkFor: () => undefined })];
      }
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
}

function diagramSection(repo: SysmlRepository, features: Map<string, FeatureRef>, diagramId: string, presentations?: Record<string, DiagramPresentation>): string {
  const diagram = repo.diagrams[diagramId] as AnyRecord | undefined;
  if (!diagram) return '';
  const nodeIds = diagramNodeIds(repo, diagramId, presentations);
  const laidOut = laidOutFigures(repo, diagram, nodeIds, presentations);
  const delegated = laidOut ?? delegatedFigures(repo, diagram, nodeIds);
  const figures = delegated && delegated.length > 0
    ? delegated.join('\n')
    : genericDiagram(repo, features, diagram, nodeIds, diagram.diagramKind === 'ibd' && diagram.contextElementId ? repo.definitions?.[diagram.contextElementId] as AnyRecord : undefined);
  return `<section class="view-diagram"><h5>${esc(String(diagram.name))}</h5>${captioned(figures, String(diagram.name))}</section>`;
}

// ---------------------------------------------------------------------------------------------------------------------

function viewChapter(input: ViewReportInput, features: Map<string, FeatureRef>, viewId: string): string {
  const repo = input.repository;
  const view = repo.definitions[viewId] as AnyRecord | undefined;
  if (!view || view.kind !== 'view') return '';
  const content = buildViewContent(repo, viewId, input.diagramPresentations);
  const external = new Map((input.externalElements ?? []).map(element => [element.id, element] as const));
  const presentationKinds = viewpointOf(repo, viewId) ? presentationDiagramKinds(viewpointOf(repo, viewId)!.presentation ?? []) : [];
  const elementEntries = content.elementIds.map(id => specEntry(repo, features, id, external)).filter(Boolean);
  const diagrams = content.diagramIds.map(id => diagramSection(repo, features, id, input.diagramPresentations)).filter(Boolean);
  return `<section class="view-chapter" id="view-${esc(viewId)}">
<h2>${esc(String(view.name))}</h2>
<p class="path-line">View${presentationKinds.length > 0 ? ` &middot; presents ${esc(presentationKinds.join(', '))}` : ''}</p>
${viewpointSection(repo, viewId, content)}
<h3>Exposed elements</h3>
${elementEntries.length > 0 ? elementEntries.join('\n') : '<p class="not-modelled">This View exposes no element.</p>'}
<h3>Diagrams</h3>
${diagrams.length > 0 ? diagrams.join('\n') : '<p class="not-modelled">No diagram to show.</p>'}
${traceabilitySection(repo, features, content)}
</section>`;
}

/** Complete HTML document of the report for the given Views (a Stakeholder report when `stakeholderId` is given). */
export function buildViewReport(input: ViewReportInput): string {
  const repo = input.repository;
  const features = featureIndex(repo);
  const stakeholder = input.stakeholderId ? repo.definitions[input.stakeholderId] as AnyRecord | undefined : undefined;
  const views = input.viewIds.map(id => repo.definitions[id]).filter(item => item?.kind === 'view');
  const title = stakeholder
    ? `${stakeholder.name} — Stakeholder report`
    : `${views.length === 1 ? views[0]!.name : input.projectName} — View report`;
  const stakeholderIntro = stakeholder
    ? `<section class="stakeholder-intro"><h2 class="first">${esc(String(stakeholder.name))}</h2>
<h3>Concerns</h3>${listOrDash(((stakeholder.concerns ?? []) as unknown[]).map(String))}
<h3>Views for this Stakeholder</h3>${listOrDash(views.map(view => String(view!.name)))}</section>`
    : '';
  const chapters = input.viewIds.map(id => viewChapter(input, features, id)).filter(Boolean);
  const date = input.generatedAt.toISOString().slice(0, 10);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>${esc(title)}</title><style>${SYSTEM_REPORT_CSS}
.spec { margin:6px 0 14px; padding:6px 10px; border-left:3px solid var(--rule); }
.spec h5 { margin:4px 0; }
</style></head>
<body><div class="report">
<header class="cover-lite"><div class="kicker">${stakeholder ? 'Stakeholder report' : 'View report'}</div><h1>${esc(title)}</h1>
<p class="muted">Project: ${esc(input.projectName)} &middot; Generated ${esc(date)}${input.author ? ` &middot; Author: ${esc(input.author)}` : ''}</p></header>
${stakeholderIntro}
${chapters.length > 0 ? chapters.join('\n') : '<p class="not-modelled">No View to report.</p>'}
</div></body></html>`;
}
