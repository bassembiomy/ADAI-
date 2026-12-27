import type { NormalizedSysmlStore } from '../../engine/sysml/normalizedStore';
import type { ModelTreeNode } from './modelExplorerTypes';
import { sysmlObjectLabel } from '../sysml/sysmlDisplayLabel';
import type { SysmlEntity } from '../../engine/sysml/model';

export interface PageOptions {
  offset?: number;
  limit?: number;
}

export interface PagedExplorerResult {
  nodes: ModelTreeNode[];
  totalCount: number;
  hasMore: boolean;
  offset: number;
  limit: number;
}

interface CacheEntry<T> {
  revision: number;
  data: T;
}

const sortedChildrenCache = new WeakMap<NormalizedSysmlStore, Map<string, CacheEntry<string[]>>>();
const childrenQueryCache = new WeakMap<NormalizedSysmlStore, Map<string, CacheEntry<PagedExplorerResult>>>();
const searchQueryCache = new WeakMap<NormalizedSysmlStore, Map<string, CacheEntry<PagedExplorerResult>>>();

function getEntityName(entity: SysmlEntity): string {
  if ('name' in entity && typeof (entity as any).name === 'string') {
    return (entity as any).name;
  }
  return '';
}

function entityToTreeNode(
  store: NormalizedSysmlStore,
  id: string,
  entity: SysmlEntity,
  parentNodeId: string | null,
): ModelTreeNode {
  const kind = 'kind' in entity && typeof (entity as any).kind === 'string' ? (entity as any).kind : 'element';
  const label = sysmlObjectLabel(entity, 'Element');
  const ownerId = 'ownerId' in entity && typeof (entity as any).ownerId === 'string'
    ? (entity as any).ownerId
    : (parentNodeId?.startsWith('sysml:element:') ? parentNodeId.replace('sysml:element:', '') : undefined);
  const childIds = store.indexes.ownerId.get(id);
  const hasChildren = (childIds?.size ?? 0) > 0;

  const diagramKind = kind === 'diagram' && typeof (entity as any).diagramKind === 'string'
    ? (entity as any).diagramKind as string
    : undefined;

  return {
    nodeId: `sysml:element:${id}`,
    semanticId: id,
    domain: 'sysml',
    kind,
    label,
    secondaryLabel: diagramKind ? `[${diagramKind.toUpperCase()}]` : undefined,
    diagramId: diagramKind ? id : undefined,
    parentNodeId,
    ownerSemanticId: ownerId,
    childNodeIds: [],
    hasChildren,
  };
}


interface OwnedFeatureEntry {
  id: string;
  name: string;
  ownerId: string;
  metaclass: string;
  typeId?: string;
  direction?: string;
}

const ownedFeatureCache = new WeakMap<NormalizedSysmlStore, CacheEntry<OwnedFeatureEntry[]>>();

/** Block-owned features live inside their BlockDefinition, not in the entity collections. */
function ownedFeatureEntries(store: NormalizedSysmlStore): OwnedFeatureEntry[] {
  const cached = ownedFeatureCache.get(store);
  if (cached && cached.revision === store.revision) return cached.data;
  const entries: OwnedFeatureEntry[] = [];
  for (const def of store.definitions.values()) {
    if (def.kind !== 'block') continue;
    for (const port of def.ports ?? []) {
      entries.push({
        id: port.id, name: port.name ?? '', ownerId: def.id,
        metaclass: port.kind === 'standard' ? 'port' : `${port.kind}Port`, typeId: port.typeId, direction: port.direction,
      });
    }
    for (const prop of def.properties ?? []) {
      const metaclass = prop.kind === 'part' ? 'PartProperty' : prop.kind === 'reference' ? 'ReferenceProperty' : prop.kind === 'flow' ? 'FlowProperty' : 'ValueProperty';
      entries.push({ id: prop.id, name: prop.name ?? '', ownerId: def.id, metaclass, typeId: prop.typeId });
    }
    for (const op of def.operations ?? []) {
      const opId = typeof op === 'string' ? op : (op as any).id;
      const opName = typeof op === 'string' ? op : (op as any).name;
      if (typeof opId === 'string') entries.push({ id: opId, name: opName ?? '', ownerId: def.id, metaclass: 'Operation' });
    }
  }
  ownedFeatureCache.set(store, { revision: store.revision, data: entries });
  return entries;
}

function featureToTreeNode(store: NormalizedSysmlStore, feature: OwnedFeatureEntry): ModelTreeNode {
  let secondaryLabel: string | undefined;
  if (feature.typeId) {
    const type = store.entities.get(feature.typeId);
    secondaryLabel = `: ${type ? sysmlObjectLabel(type, 'Type') : feature.typeId}${feature.direction ? ` · ${feature.direction}` : ''}`;
  } else if (feature.direction) {
    secondaryLabel = `· ${feature.direction}`;
  }
  return {
    nodeId: `sysml:element:${feature.id}`,
    semanticId: feature.id,
    domain: 'sysml',
    kind: feature.metaclass,
    label: feature.name || feature.id,
    secondaryLabel,
    parentNodeId: `sysml:element:${feature.ownerId}`,
    ownerSemanticId: feature.ownerId,
    childNodeIds: [],
    hasChildren: false,
  };
}

function getSortedChildIds(store: NormalizedSysmlStore, semanticParentId: string): string[] {
  let cache = sortedChildrenCache.get(store);
  if (!cache) {
    cache = new Map();
    sortedChildrenCache.set(store, cache);
  }
  const entry = cache.get(semanticParentId);
  if (entry && entry.revision === store.revision) {
    return entry.data;
  }

  let rawChildIds: string[] = [];
  const fromOwnerIndex = store.indexes.ownerId.get(semanticParentId);
  if (fromOwnerIndex && fromOwnerIndex.size > 0) {
    rawChildIds = Array.from(fromOwnerIndex);
  } else if (semanticParentId === 'model') {
    rawChildIds = Array.from(store.packages.keys()).filter(id => id !== 'model');
  }

  // Fast mapped sort (avoids repeated Map lookups and localeCompare in sort comparator)
  const mapped = new Array<{ id: string; name: string }>(rawChildIds.length);
  for (let i = 0; i < rawChildIds.length; i++) {
    const id = rawChildIds[i];
    const ent = store.entities.get(id);
    mapped[i] = { id, name: ent ? getEntityName(ent) : id };
  }
  mapped.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const sorted = new Array<string>(mapped.length);
  for (let i = 0; i < mapped.length; i++) {
    sorted[i] = mapped[i].id;
  }

  cache.set(semanticParentId, { revision: store.revision, data: sorted });
  return sorted;
}

/**
 * Query children of a given parent node with paging.
 * When parentId is null, returns top-level model roots.
 */
export function queryExplorerChildren(
  store: NormalizedSysmlStore,
  parentId: string | null,
  options?: PageOptions,
): PagedExplorerResult {
  const offset = Math.max(0, options?.offset ?? 0);
  const limit = Math.max(1, Math.min(500, options?.limit ?? 50));
  const cacheKey = `${parentId ?? '__root__'}:${offset}:${limit}`;

  let storeCache = childrenQueryCache.get(store);
  if (!storeCache) {
    storeCache = new Map();
    childrenQueryCache.set(store, storeCache);
  }

  const cached = storeCache.get(cacheKey);
  if (cached && cached.revision === store.revision) {
    return cached.data;
  }

  const semanticParentId = parentId
    ? (parentId.startsWith('sysml:element:') ? parentId.replace('sysml:element:', '') : parentId)
    : 'model';

  const sortedChildIds = getSortedChildIds(store, semanticParentId);
  const totalCount = sortedChildIds.length;
  const pagedIds = sortedChildIds.slice(offset, offset + limit);

  const parentNodeId = parentId
    ? (parentId.startsWith('sysml:element:') ? parentId : `sysml:element:${parentId}`)
    : null;

  const nodes: ModelTreeNode[] = [];
  for (const id of pagedIds) {
    const entity = store.entities.get(id);
    if (entity) {
      nodes.push(entityToTreeNode(store, id, entity, parentNodeId));
    }
  }

  const result: PagedExplorerResult = {
    nodes,
    totalCount,
    hasMore: offset + nodes.length < totalCount,
    offset,
    limit,
  };

  storeCache.set(cacheKey, { revision: store.revision, data: result });
  return result;
}

/**
 * Search explorer entities matching the query prefix/tokens with paging.
 */
export function searchExplorer(
  store: NormalizedSysmlStore,
  query: string,
  options?: PageOptions,
): PagedExplorerResult {
  const trimmed = query.trim().toLowerCase();
  const offset = Math.max(0, options?.offset ?? 0);
  const limit = Math.max(1, Math.min(500, options?.limit ?? 50));
  const cacheKey = `${trimmed}:${offset}:${limit}`;

  let storeCache = searchQueryCache.get(store);
  if (!storeCache) {
    storeCache = new Map();
    searchQueryCache.set(store, storeCache);
  }

  const cached = storeCache.get(cacheKey);
  if (cached && cached.revision === store.revision) {
    return cached.data;
  }

  if (!trimmed) {
    const emptyResult: PagedExplorerResult = { nodes: [], totalCount: 0, hasMore: false, offset, limit };
    storeCache.set(cacheKey, { revision: store.revision, data: emptyResult });
    return emptyResult;
  }

  // Cameo quick filter: case-insensitive SUBSTRING match on the displayed name of every named element,
  // Block-owned features (parts, ports, value properties, operations) included.
  // Candidates come from the token index: a substring without separators lies inside one token, so the
  // longest query token narrows the scan; the full name is then verified.
  const candidateIds = new Set<string>();
  const queryTokens = trimmed.split(/[^a-z0-9_]+/g).filter(t => t.length > 0).sort((x, y) => y.length - x.length);
  if (queryTokens.length > 0) {
    const needle = queryTokens[0];
    for (const [token, ids] of store.indexes.searchTokens.entries()) {
      if (!token.includes(needle)) continue;
      for (const id of ids) candidateIds.add(id);
    }
  } else {
    for (const id of store.indexes.byId.keys()) candidateIds.add(id);
  }

  const matchedIds = new Set<string>();
  for (const id of candidateIds) {
    const ent = store.entities.get(id);
    if (ent && getEntityName(ent).toLowerCase().includes(trimmed)) matchedIds.add(id);
  }
  const matchedFeatures = ownedFeatureEntries(store).filter(feature => feature.name.toLowerCase().includes(trimmed));
  const featureById = new Map(matchedFeatures.map(feature => [feature.id, feature]));
  for (const feature of matchedFeatures) matchedIds.add(feature.id);

  // Fast mapped sort for matched items
  const mapped = new Array<{ id: string; name: string }>(matchedIds.size);
  let idx = 0;
  for (const id of matchedIds) {
    const ent = store.entities.get(id);
    mapped[idx++] = { id, name: ent ? getEntityName(ent).toLowerCase() : (featureById.get(id)?.name.toLowerCase() ?? id) };
  }

  mapped.sort((a, b) => {
    const aExact = a.name === trimmed;
    const bExact = b.name === trimmed;
    if (aExact && !bExact) return -1;
    if (!aExact && bExact) return 1;

    const aStarts = a.name.startsWith(trimmed);
    const bStarts = b.name.startsWith(trimmed);
    if (aStarts && !bStarts) return -1;
    if (!aStarts && bStarts) return 1;

    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  const totalCount = mapped.length;
  const pagedSlice = mapped.slice(offset, offset + limit);

  const nodes: ModelTreeNode[] = [];
  for (const item of pagedSlice) {
    const feature = featureById.get(item.id);
    if (feature) {
      nodes.push(featureToTreeNode(store, feature));
      continue;
    }
    const entity = store.entities.get(item.id);
    if (entity) {
      const ownerId = 'ownerId' in entity && typeof (entity as any).ownerId === 'string'
        ? (entity as any).ownerId
        : null;
      const parentNodeId = ownerId && ownerId !== 'model' ? `sysml:element:${ownerId}` : null;
      nodes.push(entityToTreeNode(store, item.id, entity, parentNodeId));
    }
  }

  const result: PagedExplorerResult = {
    nodes,
    totalCount,
    hasMore: offset + nodes.length < totalCount,
    offset,
    limit,
  };

  storeCache.set(cacheKey, { revision: store.revision, data: result });
  return result;
}
