import type { SysmlRepository, StakeholderDefinition, ViewDefinition, ViewpointDefinition } from './model';
import type { DiagramPresentation } from './presentationState';

/**
 * SysML 1.6 §7.3.2 View / Viewpoint queries. The Viewpoint a View conforms to is
 * not stored on the View: it is derived from its «conform» relationship so there
 * is a single source of truth.
 */

export function conformRelationshipsOf(repo: SysmlRepository, viewId: string) {
  return Object.values(repo.relationships)
    .filter(relationship => relationship.kind === 'conform' && relationship.sourceId === viewId)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** The Viewpoint `viewId` conforms to (the first, by id, if the model wrongly has several). */
export function viewpointOf(repo: SysmlRepository, viewId: string): ViewpointDefinition | undefined {
  if (repo.definitions[viewId]?.kind !== 'view') return undefined;
  for (const relationship of conformRelationshipsOf(repo, viewId)) {
    const target = repo.definitions[relationship.targetId];
    if (target?.kind === 'viewpoint') return target;
  }
  return undefined;
}

/** Views that conform to `viewpointId`, sorted by name. */
export function viewsConformingTo(repo: SysmlRepository, viewpointId: string): ViewDefinition[] {
  const views: ViewDefinition[] = [];
  for (const relationship of Object.values(repo.relationships)) {
    if (relationship.kind !== 'conform' || relationship.targetId !== viewpointId) continue;
    const source = repo.definitions[relationship.sourceId];
    if (source?.kind === 'view') views.push(source);
  }
  return views.sort((a, b) => a.name.localeCompare(b.name));
}

/** Ids of the elements `viewId` exposes, in relationship-id order. */
export function exposedElementIds(repo: SysmlRepository, viewId: string): string[] {
  return Object.values(repo.relationships)
    .filter(relationship => relationship.kind === 'expose' && relationship.sourceId === viewId)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(relationship => relationship.targetId);
}

/** Stakeholders of a Viewpoint that resolve, in declared order. */
export function stakeholdersOf(repo: SysmlRepository, viewpointId: string): StakeholderDefinition[] {
  const viewpoint = repo.definitions[viewpointId];
  if (viewpoint?.kind !== 'viewpoint') return [];
  return viewpoint.stakeholderIds
    .map(id => repo.definitions[id])
    .filter((definition): definition is StakeholderDefinition => definition?.kind === 'stakeholder');
}

/** All concerns a Viewpoint frames as display text: its own, its Requirements' names, and its Stakeholders'. */
export function viewpointConcernTexts(repo: SysmlRepository, viewpointId: string): string[] {
  const viewpoint = repo.definitions[viewpointId];
  if (viewpoint?.kind !== 'viewpoint') return [];
  const texts: string[] = [];
  for (const concern of viewpoint.concerns ?? []) if (concern.trim()) texts.push(concern.trim());
  for (const id of viewpoint.concernIds) {
    const requirement = repo.requirements[id];
    if (requirement) texts.push(requirement.name);
  }
  for (const stakeholder of stakeholdersOf(repo, viewpointId)) {
    for (const concern of stakeholder.concerns) if (concern.trim() && !texts.includes(concern.trim())) texts.push(concern.trim());
  }
  return texts;
}

const PRESENTATION_KIND_ALIASES: Record<string, string> = {
  bdd: 'bdd', blockdefinitiondiagram: 'bdd', blockdefinition: 'bdd',
  ibd: 'ibd', internalblockdiagram: 'ibd', internalblock: 'ibd',
  requirements: 'requirements', requirement: 'requirements', requirementdiagram: 'requirements', requirementsdiagram: 'requirements', req: 'requirements',
  usecase: 'useCase', usecasediagram: 'useCase',
  sequence: 'sequence', sequencediagram: 'sequence',
  activity: 'activity', activitydiagram: 'activity',
  statemachine: 'stateMachine', statemachinediagram: 'stateMachine', state: 'stateMachine',
  package: 'package', packagediagram: 'package',
};

/** The diagram kinds a Viewpoint's `presentation` entries name (bdd, ibd, requirements, useCase, ...); friendly names accepted. */
export function presentationDiagramKinds(presentation: readonly string[]): string[] {
  const kinds = new Set<string>();
  for (const entry of presentation) {
    const kind = PRESENTATION_KIND_ALIASES[entry.toLowerCase().replace(/[^a-z]/g, '')];
    if (kind) kinds.add(kind);
  }
  return [...kinds];
}

export interface ViewContent {
  viewpointId?: string;
  purpose: string;
  stakeholders: string[];
  concerns: string[];
  elementIds: string[];
  diagramIds: string[];
}

/**
 * SysML 1.6 §7.3.2: what a View shows. The exposed elements plus everything they own (recursively), and the diagrams
 * owned by or about those elements, narrowed to the diagram kinds the Viewpoint's `presentation` names (if it names any).
 */
export function buildViewContent(repo: SysmlRepository, viewId: string, presentations?: Record<string, DiagramPresentation>): ViewContent {
  const viewpoint = viewpointOf(repo, viewId);
  const owned = new Map<string, string[]>();
  const ownedBy = (ownerId: string | undefined, id: string) => {
    if (!ownerId) return;
    const list = owned.get(ownerId);
    if (list) list.push(id); else owned.set(ownerId, [id]);
  };
  const collections: Array<Record<string, { id: string; ownerId?: string }>> = [
    repo.packages, repo.definitions, repo.requirements, repo.usages, repo.actors, repo.useCases, repo.verificationCases,
  ] as any;
  for (const collection of collections) for (const item of Object.values(collection ?? {})) ownedBy(item.ownerId, item.id);

  const elementIds: string[] = [];
  const seen = new Set<string>();
  const exposedDiagramIds: string[] = [];
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    if (repo.diagrams[id]) { exposedDiagramIds.push(id); return; }
    elementIds.push(id);
    for (const child of owned.get(id) ?? []) visit(child);
  };
  for (const id of exposedElementIds(repo, viewId)) visit(id);

  const kinds = viewpoint ? presentationDiagramKinds(viewpoint.presentation ?? []) : [];
  // A diagram the View exposes itself is always shown; the presentation filter only narrows the diagrams found through the content.
  // A diagram is found through the content when an exposed element owns it, is its context, or is drawn on it (Cameo: the
  // diagrams the exposed elements appear on).
  const contentIds = new Set(elementIds);
  const found = new Set<string>(exposedDiagramIds);
  for (const diagram of Object.values(repo.diagrams)) {
    if (found.has(diagram.id)) continue;
    const related = (diagram.ownerId && seen.has(diagram.ownerId)) || (diagram.contextElementId && seen.has(diagram.contextElementId))
      || (presentations?.[diagram.id]?.elementIds ?? []).some(id => contentIds.has(id));
    if (related && (kinds.length === 0 || kinds.includes(diagram.diagramKind))) found.add(diagram.id);
  }
  const diagramIds = Object.keys(repo.diagrams).filter(id => found.has(id));

  return {
    viewpointId: viewpoint?.id,
    purpose: viewpoint?.purpose ?? '',
    stakeholders: viewpoint ? stakeholdersOf(repo, viewpoint.id).map(stakeholder => stakeholder.name) : [],
    concerns: viewpoint ? viewpointConcernTexts(repo, viewpoint.id) : [],
    elementIds,
    diagramIds,
  };
}

/** Views whose Viewpoint lists `stakeholderId` as a Stakeholder, sorted by name. */
export function viewsForStakeholder(repo: SysmlRepository, stakeholderId: string): ViewDefinition[] {
  const views: ViewDefinition[] = [];
  for (const definition of Object.values(repo.definitions)) {
    if (definition.kind !== 'view') continue;
    const viewpoint = viewpointOf(repo, definition.id);
    if (viewpoint?.stakeholderIds.includes(stakeholderId)) views.push(definition);
  }
  return views.sort((a, b) => a.name.localeCompare(b.name));
}

export interface ExposeNode {
  id: string;
  label: string;
  metaclass: string;
  children: ExposeNode[];
  /** false: a folder that only groups (not exposable itself). Default true. */
  tickable?: boolean;
  /** Ticking this node ticks these ids instead of its own (e.g. a state machine stands for its states). */
  selectIds?: string[];
  /** Shown open when the picker opens. */
  expanded?: boolean;
}

/**
 * The whole model as a containment tree for picking what a View exposes (SysML 1.6 §7.3.2: a View may expose any model
 * element): packages, every definition, the properties and ports nested under their block, requirements (nested by
 * ownership), actors, use cases, verification cases and diagrams under their owner.
 * `excludeId` is the View being edited (it cannot expose itself); when omitted every View is left out.
 */
export function buildExposeTree(repo: SysmlRepository, excludeId?: string): ExposeNode[] {
  const nodes = new Map<string, ExposeNode & { ownerId?: string }>();
  const add = (id: string, label: string, metaclass: string, ownerId?: string) => {
    if (!nodes.has(id)) nodes.set(id, { id, label: label || id, metaclass, children: [], ownerId });
  };
  for (const item of Object.values(repo.packages ?? {})) add(item.id, item.name, 'package', item.ownerId);
  for (const item of Object.values(repo.definitions ?? {})) {
    if (item.kind === 'view' && (excludeId === undefined || item.id === excludeId)) continue;
    add(item.id, item.name, item.kind, item.ownerId);
    for (const property of (item as { properties?: Array<{ id: string; name: string }> }).properties ?? []) add(property.id, property.name, 'property', item.id);
    for (const port of (item as { ports?: Array<{ id: string; name: string }> }).ports ?? []) add(port.id, port.name, 'port', item.id);
  }
  for (const item of Object.values(repo.requirements ?? {})) add(item.id, item.name, 'requirement', item.ownerId);
  for (const item of Object.values(repo.usages ?? {})) add(item.id, item.name, (item as { kind?: string }).kind ?? 'usage', item.ownerId);
  for (const item of Object.values(repo.actors ?? {})) add(item.id, item.name, 'actor', (item as { ownerId?: string }).ownerId);
  for (const item of Object.values(repo.useCases ?? {})) add(item.id, item.name, 'useCase', (item as { ownerId?: string }).ownerId);
  for (const item of Object.values(repo.verificationCases ?? {})) add(item.id, item.name, 'verificationCase', (item as { ownerId?: string }).ownerId);
  for (const item of Object.values(repo.diagrams ?? {})) add(item.id, item.name, `${item.diagramKind ?? ''} diagram`.trim(), item.ownerId);
  const roots: ExposeNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.ownerId ? nodes.get(node.ownerId) : undefined;
    if (parent && parent !== node) parent.children.push(node); else roots.push(node);
  }
  const strip = (node: ExposeNode & { ownerId?: string }): ExposeNode => ({ id: node.id, label: node.label, metaclass: node.metaclass, children: node.children.map(strip) });
  return roots.map(strip);
}
