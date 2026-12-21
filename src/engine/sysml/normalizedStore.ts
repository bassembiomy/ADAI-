import type {
  SysmlRepository,
  SysmlDefinition,
  SysmlUsage,
  ConnectorUsage,
  SysmlRelationship,
  RequirementDefinition,
  VerificationCase,
  VerificationEvidence,
  ModelBaseline,
  TraceArtifact,
  ModelChangeRecord,
  Multiplicity,
  BlockDefinition,
  PartUsage,
  SysmlEntity,
  SysmlEntityCollection,
  PackageDefinition,
  ModelDiagramDefinition,
  ActorDefinition,
  SubjectDefinition,
  UseCaseDefinition,
  ExtensionPoint,
  DiagramReference,
} from './model';
import type { LegacySysmlView } from '../../services/sysmlCommandGateway';
import {
  normalizeDiagramPresentations,
  type DiagramPresentation,
  type DiagramPresentationInput,
  type PresentationCoordinates,
} from './presentationState';
import type {
  BlockData,
  ConnectorData,
  PackageData,
  PartData,
  RelationshipData,
  PortData,
} from '../../types/sysml_types';
import type { WorkerStoreSnapshot } from './workerProtocol';
import { createEmptyRepository } from './model';
import { isPathConnector } from './connectorEnds';
import { collectDerivedParts, pathEndpointOf } from '../../features/sysml/pathConnectorProjection';

export interface StoreIndexes {
  ownerId: Map<string, Set<string>>;
  typeId: Map<string, Set<string>>;
  sourceId: Map<string, Set<string>>;
  targetId: Map<string, Set<string>>;
  diagramId: Map<string, Set<string>>;
  requirementId: Map<string, Set<string>>;
  subjectId: Map<string, Set<string>>;
  useCaseId: Map<string, Set<string>>;
  kind: Map<string, Set<string>>;
  byId: Map<string, { collection: SysmlEntityCollection; id: string }>;
  searchTokens: Map<string, Set<string>>;
}

export function tokenizeForSearch(name: string): string[] {
  return name.toLowerCase().split(/[^a-z0-9_]+/g).filter(t => t.length > 0);
}

export interface NormalizedSysmlStore {
  schemaVersion: 2 | 3 | 4;
  profileId: 'OMG-SysML-1.6-ADIA';
  revision: number;
  packages: Map<string, PackageDefinition>;
  diagrams: Map<string, ModelDiagramDefinition>;
  definitions: Map<string, SysmlDefinition>;
  usages: Map<string, SysmlUsage>;
  connectors: Map<string, ConnectorUsage>;
  relationships: Map<string, SysmlRelationship>;
  requirements: Map<string, RequirementDefinition>;
  verificationCases: Map<string, VerificationCase>;
  evidence: Map<string, VerificationEvidence>;
  baselines: Map<string, ModelBaseline>;
  artifacts: Map<string, TraceArtifact>;
  actors: Map<string, ActorDefinition>;
  subjects: Map<string, SubjectDefinition>;
  useCases: Map<string, UseCaseDefinition>;
  extensionPoints: Map<string, ExtensionPoint>;
  diagramReferences: Map<string, DiagramReference>;
  auditTrail: ModelChangeRecord[];
  coordinates: Map<string, PresentationCoordinates>;
  diagramPresentations: Map<string, DiagramPresentation>;
  readonly diagramElementIdsByDiagramId: Readonly<Record<string, readonly string[]>>;
  indexes: StoreIndexes;
  readonly entities: { has(id: string): boolean; get(id: string): SysmlEntity | undefined };
}

function createEmptyIndexes(): StoreIndexes {
  return {
    ownerId: new Map(),
    typeId: new Map(),
    sourceId: new Map(),
    targetId: new Map(),
    diagramId: new Map(),
    requirementId: new Map(),
    subjectId: new Map(),
    useCaseId: new Map(),
    kind: new Map(),
    byId: new Map(),
    searchTokens: new Map(),
  };
}

function addToIndex(map: Map<string, Set<string>>, key: string, id: string): void {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(id);
}

function removeFromIndex(map: Map<string, Set<string>>, key: string, id: string): void {
  const set = map.get(key);
  if (set) {
    set.delete(id);
    if (set.size === 0) {
      map.delete(key);
    }
  }
}

export function createEmptyNormalizedStore(): NormalizedSysmlStore {
  const indexes = createEmptyIndexes();
  const store: NormalizedSysmlStore = {
    schemaVersion: 2,
    profileId: 'OMG-SysML-1.6-ADIA',
    revision: 0,
    packages: new Map(),
    diagrams: new Map(),
    definitions: new Map(),
    usages: new Map(),
    connectors: new Map(),
    relationships: new Map(),
    requirements: new Map(),
    verificationCases: new Map(),
    evidence: new Map(),
    baselines: new Map(),
    artifacts: new Map(),
    actors: new Map(),
    subjects: new Map(),
    useCases: new Map(),
    extensionPoints: new Map(),
    diagramReferences: new Map(),
    auditTrail: [],
    coordinates: new Map(),
    diagramPresentations: new Map(),
    get diagramElementIdsByDiagramId(): Readonly<Record<string, readonly string[]>> {
      const record: Record<string, readonly string[]> = {};
      for (const [dId, diag] of store.diagrams.entries()) {
        const pres = store.diagramPresentations.get(dId);
        record[dId] = pres?.elementIds ?? (diag as any).elementIds ?? [];
      }
      for (const [dId, pres] of store.diagramPresentations.entries()) {
        if (!(dId in record)) {
          record[dId] = pres.elementIds ?? [];
        }
      }
      return record;
    },
    indexes,
    get entities() {
      return {
        has: (id: string) => indexes.byId.has(id),
        get: (id: string) => {
          const entry = indexes.byId.get(id);
          if (!entry) return undefined;
          const col = (store as any)[entry.collection] as Map<string, any>;
          return col?.get(id);
        },
      };
    },
  };
  return store;
}

/**
 * Remove an entity from all secondary indexes.
 */
function unindexEntity(store: NormalizedSysmlStore, id: string, entity: SysmlEntity): void {
  const indexes = store.indexes;
  indexes.byId.delete(id);

  if ('kind' in entity && typeof entity.kind === 'string') {
    removeFromIndex(indexes.kind, entity.kind, id);
  }

  // ownerId
  if ('ownerId' in entity && typeof entity.ownerId === 'string') {
    removeFromIndex(indexes.ownerId, entity.ownerId, id);
  }

  // typeId
  if ('typeId' in entity && typeof entity.typeId === 'string') {
    removeFromIndex(indexes.typeId, entity.typeId, id);
  }

  // sourceId / targetId
  if ('sourceId' in entity && typeof entity.sourceId === 'string') {
    removeFromIndex(indexes.sourceId, entity.sourceId, id);
  }
  if ('targetId' in entity && typeof entity.targetId === 'string') {
    removeFromIndex(indexes.targetId, entity.targetId, id);
  }

  // requirementId
  if ('requirementId' in entity && typeof entity.requirementId === 'string') {
    removeFromIndex(indexes.requirementId, entity.requirementId, id);
  }
  if ('verifiesRequirementIds' in entity && Array.isArray(entity.verifiesRequirementIds)) {
    for (const reqId of entity.verifiesRequirementIds) {
      removeFromIndex(indexes.requirementId, reqId, id);
    }
  }

  // subjectId
  if ('subjectId' in entity && typeof entity.subjectId === 'string') {
    removeFromIndex(indexes.subjectId, entity.subjectId, id);
  }
  if ('subjectIds' in entity && Array.isArray(entity.subjectIds)) {
    for (const subjectId of entity.subjectIds) removeFromIndex(indexes.subjectId, subjectId, id);
  }

  // useCaseId
  if ('useCaseId' in entity && typeof entity.useCaseId === 'string') {
    removeFromIndex(indexes.useCaseId, entity.useCaseId, id);
  }

  // realizedByBlockId
  if ('realizedByBlockId' in entity && typeof entity.realizedByBlockId === 'string') {
    removeFromIndex(indexes.typeId, entity.realizedByBlockId, id);
  }

  // searchTokens
  if ('name' in entity && typeof (entity as any).name === 'string') {
    for (const token of tokenizeForSearch((entity as any).name)) {
      removeFromIndex(indexes.searchTokens, token, id);
    }
  }
}

/**
 * Add an entity to all relevant secondary indexes.
 */
function indexEntity(
  store: NormalizedSysmlStore,
  collection: SysmlEntityCollection,
  id: string,
  entity: SysmlEntity,
): void {
  const indexes = store.indexes;
  indexes.byId.set(id, { collection, id });

  if ('name' in entity && typeof (entity as any).name === 'string') {
    for (const token of tokenizeForSearch((entity as any).name)) {
      addToIndex(indexes.searchTokens, token, id);
    }
  }

  if ('kind' in entity && typeof entity.kind === 'string') {
    addToIndex(indexes.kind, entity.kind, id);
  }

  // ownerId
  if ('ownerId' in entity && typeof entity.ownerId === 'string') {
    addToIndex(indexes.ownerId, entity.ownerId, id);
  }

  // typeId
  if ('typeId' in entity && typeof entity.typeId === 'string') {
    addToIndex(indexes.typeId, entity.typeId, id);
  }

  // sourceId / targetId
  if ('sourceId' in entity && typeof entity.sourceId === 'string') {
    addToIndex(indexes.sourceId, entity.sourceId, id);
  }
  if ('targetId' in entity && typeof entity.targetId === 'string') {
    addToIndex(indexes.targetId, entity.targetId, id);
  }

  // requirementId
  if ('requirementId' in entity && typeof entity.requirementId === 'string') {
    addToIndex(indexes.requirementId, entity.requirementId, id);
    addToIndex(indexes.requirementId, entity.id, id);
  }
  if ('verifiesRequirementIds' in entity && Array.isArray(entity.verifiesRequirementIds)) {
    for (const reqId of entity.verifiesRequirementIds) {
      addToIndex(indexes.requirementId, reqId, id);
    }
  }

  // subjectId
  if ('subjectId' in entity && typeof entity.subjectId === 'string') {
    addToIndex(indexes.subjectId, entity.subjectId, id);
  }
  if ('subjectIds' in entity && Array.isArray(entity.subjectIds)) {
    for (const subjectId of entity.subjectIds) addToIndex(indexes.subjectId, subjectId, id);
  }

  // useCaseId
  if ('useCaseId' in entity && typeof entity.useCaseId === 'string') {
    addToIndex(indexes.useCaseId, entity.useCaseId, id);
  }

  // realizedByBlockId
  if ('realizedByBlockId' in entity && typeof entity.realizedByBlockId === 'string') {
    addToIndex(indexes.typeId, entity.realizedByBlockId, id);
  }
}

/**
 * Initialize a NormalizedSysmlStore from a SysmlRepository and optional presentations.
 */
/** Incremental construction only: do not publish the store until finish(). */
export function createStreamedNormalizedStore(metadata: SysmlRepository) {
  const store = fromRepository(metadata);
  return {
    appendEntities(collection: SysmlEntityCollection, entries: [string, SysmlEntity][]) {
      const target = store[collection] as Map<string, SysmlEntity>;
      for (const [id, entity] of entries) {
        target.set(id, entity);
        indexEntity(store, collection, id, entity);
      }
    },
    appendCoordinates(entries: [string, PresentationCoordinates][]) {
      for (const [id, coordinates] of entries) store.coordinates.set(id, coordinates);
    },
    finish(diagramPresentations?: Record<string, DiagramPresentationInput>) {
      const migrated = normalizeDiagramPresentations(diagramPresentations ?? {}, Object.fromEntries(store.coordinates));
      for (const [diagramId, presentation] of Object.entries(migrated)) {
        store.diagramPresentations.set(diagramId, presentation);
        for (const id of presentation.elementIds) addToIndex(store.indexes.diagramId, diagramId, id);
      }
      return store;
    },
  };
}

export function fromRepository(
  repo: SysmlRepository,
  coordinates?: Record<string, PresentationCoordinates>,
  diagramPresentations?: Record<string, DiagramPresentationInput>,
): NormalizedSysmlStore {
  const store = createEmptyNormalizedStore();
  store.schemaVersion = repo.schemaVersion ?? 2;
  store.profileId = repo.profileId ?? 'OMG-SysML-1.6-ADIA';
  store.revision = repo.revision ?? 0;
  store.auditTrail = [...(repo.auditTrail ?? [])];

  const addEntities = <T extends SysmlEntity>(collection: SysmlEntityCollection, record?: Record<string, T>, targetMap?: Map<string, T>) => {
    if (!record) return;
    for (const id in record) {
      const entity = record[id];
      if (targetMap) targetMap.set(id, entity);
      indexEntity(store, collection, id, entity);
    }
  };

  addEntities('packages', repo.packages, store.packages);
  addEntities('diagrams', repo.diagrams, store.diagrams);
  addEntities('definitions', repo.definitions, store.definitions);
  addEntities('usages', repo.usages, store.usages);
  addEntities('connectors', repo.connectors, store.connectors);
  addEntities('relationships', repo.relationships, store.relationships);
  addEntities('requirements', repo.requirements, store.requirements);
  addEntities('verificationCases', repo.verificationCases, store.verificationCases);
  addEntities('evidence', repo.evidence, store.evidence);
  addEntities('baselines', repo.baselines, store.baselines);
  addEntities('artifacts', repo.artifacts, store.artifacts);
  addEntities('actors', repo.actors, store.actors);
  addEntities('subjects', repo.subjects, store.subjects);
  addEntities('useCases', repo.useCases, store.useCases);
  addEntities('extensionPoints', repo.extensionPoints, store.extensionPoints);
  addEntities('diagramReferences', repo.diagramReferences, store.diagramReferences);

  if (coordinates) {
    for (const id in coordinates) {
      store.coordinates.set(id, coordinates[id]);
    }
  }

  if (diagramPresentations) {
    const migrated = normalizeDiagramPresentations(diagramPresentations, coordinates);
    for (const [dId, pres] of Object.entries(migrated)) {
      store.diagramPresentations.set(dId, pres);
      for (const elemId of pres.elementIds) {
        addToIndex(store.indexes.diagramId, dId, elemId);
      }
    }
  }

  return store;
}

/**
 * Export a NormalizedSysmlStore back to a canonical SysmlRepository (schemaVersion: 2).
 * Keys are emitted in deterministic sorted-id order so serialization is stable
 * across runs; semantic IDs themselves are never rewritten.
 */
const deterministicIdCollator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const byCode = (a: string, b: string): number => deterministicIdCollator.compare(a, b);

export function toRepository(store: NormalizedSysmlStore, options?: { preserveInsertionOrder?: boolean }): SysmlRepository {
  const toRecord = <T>(map: Map<string, T>): Record<string, T> => {
    const record: Record<string, T> = {};
    if (options?.preserveInsertionOrder) {
      map.forEach((value, key) => { record[key] = value; });
    } else {
      for (const key of [...map.keys()].sort(byCode)) {
        record[key] = map.get(key)!;
      }
    }
    return record;
  };
  return {
    schemaVersion: (store.schemaVersion ?? 3) as 2 | 3,
    profileId: store.profileId,
    revision: store.revision,
    packages: toRecord(store.packages),
    diagrams: toRecord(store.diagrams),
    definitions: toRecord(store.definitions),
    usages: toRecord(store.usages),
    connectors: toRecord(store.connectors),
    relationships: toRecord(store.relationships),
    requirements: toRecord(store.requirements),
    verificationCases: toRecord(store.verificationCases),
    evidence: toRecord(store.evidence),
    baselines: toRecord(store.baselines),
    artifacts: toRecord(store.artifacts),
    actors: toRecord(store.actors),
    subjects: toRecord(store.subjects),
    useCases: toRecord(store.useCases),
    extensionPoints: toRecord(store.extensionPoints),
    diagramReferences: toRecord(store.diagramReferences),
    auditTrail: [...store.auditTrail],
  };
}

/**
 * Get an entity by ID from any collection in O(1) time.
 */
export function getById(store: NormalizedSysmlStore, id: string): SysmlEntity | undefined {
  const meta = store.indexes.byId.get(id);
  if (!meta) return undefined;
  switch (meta.collection) {
    case 'packages':
      return store.packages.get(id);
    case 'diagrams':
      return store.diagrams.get(id);
    case 'definitions':
      return store.definitions.get(id);
    case 'usages':
      return store.usages.get(id);
    case 'connectors':
      return store.connectors.get(id);
    case 'relationships':
      return store.relationships.get(id);
    case 'requirements':
      return store.requirements.get(id);
    case 'verificationCases':
      return store.verificationCases.get(id);
    case 'evidence':
      return store.evidence.get(id);
    case 'baselines':
      return store.baselines.get(id);
    case 'artifacts':
      return store.artifacts.get(id);
    case 'actors':
      return store.actors.get(id);
    case 'subjects':
      return store.subjects.get(id);
    case 'useCases':
      return store.useCases.get(id);
    case 'extensionPoints':
      return store.extensionPoints.get(id);
    case 'diagramReferences':
      return store.diagramReferences.get(id);
  }
}

/**
 * Get the collection name for a given entity ID.
 */
export function getCollectionForId(store: NormalizedSysmlStore, id: string): SysmlEntityCollection | undefined {
  return store.indexes.byId.get(id)?.collection;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

/**
 * Get entity IDs matching a secondary index key.
 */
export function idsByIndex(
  store: NormalizedSysmlStore,
  indexName: keyof StoreIndexes,
  key: string,
): ReadonlySet<string> {
  const indexMap = store.indexes[indexName];
  if (indexMap instanceof Map) {
    const entry = indexMap.get(key);
    if (entry instanceof Set) {
      return entry;
    }
  }
  return EMPTY_SET;
}

/**
 * Insert or update an entity in the store, automatically updating indexes.
 */
export function upsertEntity(
  store: NormalizedSysmlStore,
  collection: SysmlEntityCollection,
  entity: SysmlEntity,
): void {
  const existing = getById(store, entity.id);
  if (existing) {
    unindexEntity(store, entity.id, existing);
  }

  switch (collection) {
    case 'packages':
      store.packages.set(entity.id, entity as PackageDefinition);
      break;
    case 'diagrams':
      store.diagrams.set(entity.id, entity as ModelDiagramDefinition);
      break;
    case 'definitions':
      store.definitions.set(entity.id, entity as SysmlDefinition);
      break;
    case 'usages':
      store.usages.set(entity.id, entity as SysmlUsage);
      break;
    case 'connectors':
      store.connectors.set(entity.id, entity as ConnectorUsage);
      break;
    case 'relationships':
      store.relationships.set(entity.id, entity as SysmlRelationship);
      break;
    case 'requirements':
      store.requirements.set(entity.id, entity as RequirementDefinition);
      break;
    case 'verificationCases':
      store.verificationCases.set(entity.id, entity as VerificationCase);
      break;
    case 'evidence':
      store.evidence.set(entity.id, entity as VerificationEvidence);
      break;
    case 'baselines':
      store.baselines.set(entity.id, entity as ModelBaseline);
      break;
    case 'artifacts':
      store.artifacts.set(entity.id, entity as TraceArtifact);
      break;
    case 'actors':
      store.actors.set(entity.id, entity as ActorDefinition);
      break;
    case 'subjects':
      store.subjects.set(entity.id, entity as SubjectDefinition);
      break;
    case 'useCases':
      store.useCases.set(entity.id, entity as UseCaseDefinition);
      break;
    case 'extensionPoints':
      store.extensionPoints.set(entity.id, entity as ExtensionPoint);
      break;
    case 'diagramReferences':
      store.diagramReferences.set(entity.id, entity as DiagramReference);
      break;
  }

  indexEntity(store, collection, entity.id, entity);
  store.revision += 1;
}

/**
 * Remove an entity and clean up its secondary indexes.
 */
export function removeEntity(store: NormalizedSysmlStore, id: string): boolean {
  const existing = getById(store, id);
  if (!existing) return false;

  const collection = getCollectionForId(store, id);
  unindexEntity(store, id, existing);

  if (collection) {
    switch (collection) {
      case 'packages':
        store.packages.delete(id);
        break;
      case 'diagrams':
        store.diagrams.delete(id);
        break;
      case 'definitions':
        store.definitions.delete(id);
        break;
      case 'usages':
        store.usages.delete(id);
        break;
      case 'connectors':
        store.connectors.delete(id);
        break;
      case 'relationships':
        store.relationships.delete(id);
        break;
      case 'requirements':
        store.requirements.delete(id);
        break;
      case 'verificationCases':
        store.verificationCases.delete(id);
        break;
      case 'evidence':
        store.evidence.delete(id);
        break;
      case 'baselines':
        store.baselines.delete(id);
        break;
      case 'artifacts':
        store.artifacts.delete(id);
        break;
      case 'actors':
        store.actors.delete(id);
        break;
      case 'subjects':
        store.subjects.delete(id);
        break;
      case 'useCases':
        store.useCases.delete(id);
        break;
      case 'extensionPoints':
        store.extensionPoints.delete(id);
        break;
      case 'diagramReferences':
        store.diagramReferences.delete(id);
        break;
    }
  }

  store.coordinates.delete(id);
  store.revision += 1;
  const cache = entityProjectionCaches.get(store);
  if (cache) {
    cache.packages.delete(id);
    cache.blocks.delete(id);
    cache.parts.delete(id);
    cache.connectors.delete(id);
    cache.relationships.delete(id);
  }
  return true;
}

/**
 * Return the element IDs belonging to a diagram or the entire store.
 */
export function projectIds(store: NormalizedSysmlStore, diagramId?: string): string[] {
  if (diagramId && store.diagramPresentations.has(diagramId)) {
    return [...(store.diagramPresentations.get(diagramId)?.elementIds ?? [])];
  }
  return Array.from(store.indexes.byId.keys());
}

function formatMultiplicityText(m?: Multiplicity): string {
  if (!m) return '1';
  if (m.lower === m.upper) return String(m.lower);
  return `${m.lower}..${m.upper === Infinity ? '*' : m.upper}`;
}

interface EntityProjectionCache {
  packages: Map<string, { entity: PackageDefinition; coords?: PresentationCoordinates; result: PackageData }>;
  blocks: Map<string, { entity: SysmlEntity; coords?: PresentationCoordinates; dependencyKey?: string; result: BlockData }>;
  parts: Map<string, { entity: SysmlUsage; coords?: PresentationCoordinates; dependencyKey?: string; result: PartData }>;
  relationships: Map<string, { entity: SysmlRelationship; result: RelationshipData }>;
  connectors: Map<string, { entity: ConnectorUsage; result: ConnectorData }>;
}

const entityProjectionCaches = new WeakMap<NormalizedSysmlStore, EntityProjectionCache>();

function getEntityProjectionCache(store: NormalizedSysmlStore): EntityProjectionCache {
  let cache = entityProjectionCaches.get(store);
  if (!cache) {
    cache = {
      packages: new Map(),
      blocks: new Map(),
      parts: new Map(),
      relationships: new Map(),
      connectors: new Map(),
    };
    entityProjectionCaches.set(store, cache);
  }
  return cache;
}

/**
 * Project a diagram from the normalized store.
 * When a diagramId is given, only queries elements relevant to that diagram without scanning unrelated model entities.
 * Reuses stable object references for unedited entities across projections.
 */
export function projectNormalizedDiagram(
  store: NormalizedSysmlStore,
  diagramId?: string,
  semanticElementIds?: readonly string[],
): LegacySysmlView {
  const packages: PackageData[] = [];
  const blocks: BlockData[] = [];
  const parts: PartData[] = [];
  const relationships: RelationshipData[] = [];
  const connectors: ConnectorData[] = [];

  const entityCache = getEntityProjectionCache(store);
  const presentation = diagramId ? store.diagramPresentations.get(diagramId) : undefined;
  const rawElementIds: readonly string[] | string[] | undefined = presentation?.elementIds ?? (diagramId ? (store.diagrams.get(diagramId) as any)?.elementIds : undefined);
  // Semantic lookups (for example a Part's type) do not create diagram symbols.
  const visibleFilter: Set<string> | null = semanticElementIds
    ? new Set(semanticElementIds)
    : diagramId ? new Set<string>(rawElementIds ?? []) : null;
  const hiddenFilter = presentation ? new Set(presentation.hiddenElementIds ?? []) : null;
  const activeDiagram = diagramId ? store.diagrams.get(diagramId) : undefined;
  if (!semanticElementIds && activeDiagram?.diagramKind === 'ibd') {
    const contextId = activeDiagram.contextElementId ?? activeDiagram.ownerId;
    if (contextId && store.definitions.get(contextId)?.kind === 'block') visibleFilter?.add(contextId);
  }

  const satisfiedReqIdsBySource = new Map<string, string[]>();
  if (visibleFilter) {
    for (const elemId of visibleFilter) {
      const relIds = store.indexes.sourceId.get(elemId);
      if (relIds) {
        for (const relId of relIds) {
          const rel = store.relationships.get(relId);
          if (rel && rel.kind === 'satisfy') {
            const requirementIds = satisfiedReqIdsBySource.get(rel.sourceId) ?? [];
            requirementIds.push(rel.targetId);
            satisfiedReqIdsBySource.set(rel.sourceId, requirementIds);
          }
        }
      }
    }
  } else {
    for (const relationship of store.relationships.values()) {
      if (relationship.kind !== 'satisfy') continue;
      const requirementIds = satisfiedReqIdsBySource.get(relationship.sourceId) ?? [];
      requirementIds.push(relationship.targetId);
      satisfiedReqIdsBySource.set(relationship.sourceId, requirementIds);
    }
  }

  const isVisible = (id: string) => visibleFilter === null || visibleFilter.has(id);
  const coordinatesFor = (semanticElementId: string): PresentationCoordinates | undefined => {
    const scoped = presentation?.presentations?.[semanticElementId]?.bounds;
    return scoped ?? store.coordinates.get(semanticElementId);
  };

  const projectPackage = (pkg: PackageDefinition) => {
    if (pkg.id === 'model') return;
    const coords = coordinatesFor(pkg.id);
    const cached = entityCache.packages.get(pkg.id);
    if (cached && cached.entity === pkg && cached.coords === coords) {
      packages.push(cached.result);
      return;
    }
    const result: PackageData = {
      id: pkg.id,
      name: pkg.name,
      ownerId: pkg.ownerId,
      namespace: pkg.namespace,
      x: coords?.x ?? 0,
      y: coords?.y ?? 0,
      width: coords?.width ?? 220,
      height: coords?.height ?? 140,
    };
    entityCache.packages.set(pkg.id, { entity: pkg, coords, result });
    packages.push(result);
  };

  // Helper to project a definition
  const projectDef = (def: SysmlDefinition | ActorDefinition | SubjectDefinition | UseCaseDefinition) => {
    const coords = coordinatesFor(def.id);
    const dependencyKey = def.kind === 'block' || def.kind === 'interface'
      ? `${(def.properties ?? []).map(property => `${property.typeId}:${store.definitions.get(property.typeId)?.name ?? property.typeId}`).join('|')}::satisfies:${(satisfiedReqIdsBySource.get(def.id) ?? []).slice().sort().join('|')}`
      : undefined;
    const cached = entityCache.blocks.get(def.id);
    if (cached && cached.entity === def && cached.coords === coords && cached.dependencyKey === dependencyKey) {
      blocks.push(cached.result);
      return;
    }

    let result: BlockData;
    if (def.kind === 'block') {
      const b = def as BlockDefinition;
      const legacyPorts: PortData[] = (b.ports ?? []).map(p => ({
        id: p.id,
        name: p.name,
        direction: p.direction,
        type: p.typeId,
        kind: p.kind,
        isConjugated: p.isConjugated,
        multiplicity: formatMultiplicityText(p.multiplicity),
      }));

      result = {
        id: b.id,
        name: b.name,
        stereotype: 'block',
        isAbstract: b.isAbstract,
        isLeaf: b.isLeaf,
        x: coords?.x ?? 0,
        y: coords?.y ?? 0,
        width: coords?.width ?? 160,
        height: coords?.height ?? 100,
        properties: (b.properties ?? []).map(prop => ({
          id: prop.id,
          name: prop.name,
          kind: prop.kind,
          type: store.definitions.get(prop.typeId)?.name ?? prop.typeId,
          typeId: prop.typeId,
          ...(prop.kind === 'flow' ? { direction: prop.direction ?? 'inout' } : {}),
          multiplicity: formatMultiplicityText(prop.multiplicity),
          unit: (prop as any).unit,
          dimension: (prop as any).dimension,
          isDerived: prop.isDerived,
          redefinesId: prop.redefinesId,
          subsetsId: prop.subsetsId,
        })),
        operations: b.operations ?? [],
        constraints: b.constraints ?? [],
        ports: legacyPorts,
        satisfiedReqIds: satisfiedReqIdsBySource.get(b.id) ?? [],
      };
    } else {
      result = {
        id: def.id,
        name: def.name,
        stereotype: def.kind as 'valueType' | 'interface',
        x: coords?.x ?? 0,
        y: coords?.y ?? 0,
        width: coords?.width ?? 140,
        height: coords?.height ?? 80,
        // An InterfaceBlock's flow properties (SysML 1.6 §9.3.2.7).
        properties: def.kind === 'interface'
          ? (def.properties ?? []).map(prop => ({
              id: prop.id,
              name: prop.name,
              kind: prop.kind,
              direction: prop.direction ?? 'inout',
              type: store.definitions.get(prop.typeId)?.name ?? prop.typeId,
              typeId: prop.typeId,
              multiplicity: formatMultiplicityText(prop.multiplicity),
            }))
          : [],
        operations: def.kind === 'interface' ? def.operations ?? [] : [],
        constraints: def.kind === 'interface' ? def.constraints ?? [] : [],
        // The ProxyPorts of an InterfaceBlock (SysML 1.6 §9.3.2.10).
        ports: def.kind === 'interface'
          ? (def.ports ?? []).map(p => ({
              id: p.id, name: p.name, direction: p.direction, type: p.typeId, kind: p.kind, isConjugated: p.isConjugated,
              multiplicity: formatMultiplicityText(p.multiplicity),
            }))
          : [],
      };
    }
    entityCache.blocks.set(def.id, { entity: def, coords, dependencyKey, result });
    blocks.push(result);
  };

  const projectReq = (req: RequirementDefinition) => {
    const coords = coordinatesFor(req.id);
    const cached = entityCache.blocks.get(req.id);
    if (cached && cached.entity === req && cached.coords === coords) {
      blocks.push(cached.result);
      return;
    }

    const result: BlockData = {
      id: req.id,
      name: req.name,
      stereotype: 'requirement',
      reqId: req.requirementId,
      description: req.text,
      status: req.status,
      priority: req.priority,
      risk: req.risk,
      assignedTo: req.owner,
      source: req.source,
      rationale: req.rationale,
      attachedFiles: req.attachments,
      version: req.version,
      baselineId: req.baselineId,
      x: coords?.x ?? 0,
      y: coords?.y ?? 0,
      width: coords?.width ?? 180,
      height: coords?.height ?? 90,
      properties: [],
      operations: [],
      constraints: [],
      ports: [],
    };
    entityCache.blocks.set(req.id, { entity: req, coords, result });
    blocks.push(result);
  };

  const projectVc = (vc: VerificationCase) => {
    const coords = coordinatesFor(vc.id);
    const cached = entityCache.blocks.get(vc.id);
    if (cached && cached.entity === vc && cached.coords === coords) {
      blocks.push(cached.result);
      return;
    }

    const result: BlockData = {
      id: vc.id,
      name: vc.name,
      // SysML v1.6 normative stereotype is 'testCase' (ADIA_EXTENSION maps legacy repository verificationCases to testCase)
      stereotype: 'testCase',
      verificationMethod: vc.method,
      x: coords?.x ?? 0,
      y: coords?.y ?? 0,
      width: coords?.width ?? 160,
      height: coords?.height ?? 80,
      properties: [],
      operations: [],
      constraints: [],
      ports: [],
    };
    entityCache.blocks.set(vc.id, { entity: vc, coords, result });
    blocks.push(result);
  };

  const projectPart = (usage: SysmlUsage) => {
    if (usage.kind === 'part') {
      const pUsage = usage as PartUsage;
      const coords = coordinatesFor(pUsage.id);
      const satisfactionKey = (satisfiedReqIdsBySource.get(pUsage.id) ?? []).slice().sort().join('|');
      const cached = entityCache.parts.get(pUsage.id);
      if (cached && cached.entity === pUsage && cached.coords === coords && cached.dependencyKey === satisfactionKey) {
        parts.push(cached.result);
        return;
      }

      const result: PartData = {
        id: pUsage.id,
        propertyId: pUsage.propertyId,
        name: pUsage.name,
        blockId: pUsage.ownerId,
        parentBlockId: pUsage.ownerId,
        typeId: pUsage.typeId,
        typeBlockId: pUsage.typeId,
        multiplicity: formatMultiplicityText(pUsage.multiplicity),
        satisfiedReqIds: satisfiedReqIdsBySource.get(pUsage.id) ?? [],
        x: coords?.x ?? 0,
        y: coords?.y ?? 0,
        width: coords?.width ?? 150,
        height: coords?.height ?? 100,
        ...(diagramId && store.diagramPresentations.get(diagramId)?.presentations[pUsage.id]?.portLayouts
          ? { portLayouts: store.diagramPresentations.get(diagramId)!.presentations[pUsage.id].portLayouts }
          : {}),
      };
      entityCache.parts.set(pUsage.id, { entity: pUsage, coords, dependencyKey: satisfactionKey, result });
      parts.push(result);
    }
  };

  // Format 5: parts and path-based connector ends are derived from Block
  // properties. The repository form of the store is built once, and only when
  // a derived part or a path connector exists.
  let derivedRepository: SysmlRepository | undefined;
  // Derivation reads only definitions, usages, connectors and generalizations, so it gets a
  // cheap unsorted view of those instead of the full sorted export (which dominates on 10k+ models).
  const repositoryForDerivation = (): SysmlRepository => (derivedRepository ??= {
    ...createEmptyRepository(),
    definitions: Object.fromEntries(store.definitions),
    usages: Object.fromEntries(store.usages),
    connectors: Object.fromEntries(store.connectors),
    relationships: Object.fromEntries(store.relationships),
  });
  const parseEndpoint = (conn: ConnectorUsage, side: 'source' | 'target') => {
    if (isPathConnector(conn)) {
      const end = pathEndpointOf(repositoryForDerivation(), conn, side);
      if (end) return end;
    }
    const portUsageId = side === 'source' ? conn.sourcePortId : conn.targetPortId;
    if (portUsageId.includes('::')) {
      const [partId, portId] = portUsageId.split('::');
      return { partId, portId };
    }
    return { partId: conn.ownerId, portId: portUsageId };
  };

  const projectConn = (conn: ConnectorUsage) => {
    if (!isVisible(conn.id)) {
      const sp = isPathConnector(conn) ? parseEndpoint(conn, 'source').partId : conn.sourcePortId.split('::')[0];
      const tp = isPathConnector(conn) ? parseEndpoint(conn, 'target').partId : conn.targetPortId.split('::')[0];
      if (!isVisible(sp) || !isVisible(tp)) return;
    }

    const cached = entityCache.connectors.get(conn.id);
    if (cached && cached.entity === conn) {
      connectors.push(cached.result);
      return;
    }

    const src = parseEndpoint(conn, 'source');
    const tgt = parseEndpoint(conn, 'target');

    const result: ConnectorData = {
      id: conn.id,
      kind: conn.kind,
      sourcePartId: src.partId,
      targetPartId: tgt.partId,
      sourcePortId: src.portId,
      targetPortId: tgt.portId,
      itemFlow: conn.itemFlowId,
    };
    entityCache.connectors.set(conn.id, { entity: conn, result });
    connectors.push(result);
  };

  const projectRel = (rel: SysmlRelationship) => {
    if (hiddenFilter?.has(rel.id)) return;
    if (!isVisible(rel.id)) {
      if (!isVisible(rel.sourceId) || !isVisible(rel.targetId)) return;
    }

    const cached = entityCache.relationships.get(rel.id);
    if (cached && cached.entity === rel) {
      relationships.push(cached.result);
      return;
    }

    let legacyType: RelationshipData['type'] = 'trace';
    if (rel.kind === 'deriveReqt') legacyType = 'derive';
    else if (rel.kind === 'sharedAggregation') legacyType = 'aggregation';
    else if (rel.kind === 'useCaseSatisfy') legacyType = 'satisfy';
    else if (rel.kind === 'useCaseRefine') legacyType = 'refine';
    else if (rel.kind === 'useCaseGeneralization') legacyType = 'generalization';
    else if (rel.kind === 'useCaseAssociation') legacyType = 'association';
    else if (
      rel.kind === 'association' ||
      rel.kind === 'composition' ||
      rel.kind === 'generalization' ||
      rel.kind === 'dependency' ||
      rel.kind === 'allocation' ||
      rel.kind === 'satisfy' ||
      rel.kind === 'verify' ||
      rel.kind === 'refine' ||
      rel.kind === 'trace' ||
      rel.kind === 'copy' ||
      rel.kind === 'packageImport' ||
      rel.kind === 'elementImport' ||
      rel.kind === 'packageMerge' ||
      rel.kind === 'conform' ||
      rel.kind === 'expose' ||
      rel.kind === 'requirementContainment'
    ) {
      legacyType = rel.kind;
    }

    const result: RelationshipData = {
      id: rel.id,
      sourceId: rel.sourceId,
      targetId: rel.targetId,
      type: legacyType,
      label: rel.name ?? '',
      sourceMultiplicity: rel.sourceMultiplicity ? formatMultiplicityText(rel.sourceMultiplicity) : undefined,
      targetMultiplicity: rel.targetMultiplicity ? formatMultiplicityText(rel.targetMultiplicity) : undefined,
    };
    entityCache.relationships.set(rel.id, { entity: rel, result });
    relationships.push(result);
  };

  if (visibleFilter) {
    const seenRels = new Set<string>();
    const seenConns = new Set<string>();

    // DIAGRAM-SCOPED FAST PATH: Only project elements in the diagram!
    for (const elemId of visibleFilter) {
      const meta = store.indexes.byId.get(elemId);
      if (!meta) continue;
      switch (meta.collection) {
        case 'packages': {
          const pkg = store.packages.get(elemId);
          if (pkg) projectPackage(pkg);
          break;
        }
        case 'definitions': {
          const def = store.definitions.get(elemId);
          if (def) projectDef(def);
          break;
        }
        case 'actors': {
          const actor = store.actors.get(elemId);
          if (actor) projectDef(actor);
          break;
        }
        case 'subjects': {
          const subject = store.subjects.get(elemId);
          if (subject) projectDef(subject);
          break;
        }
        case 'useCases': {
          const useCase = store.useCases.get(elemId);
          if (useCase) projectDef(useCase);
          break;
        }
        case 'requirements': {
          const req = store.requirements.get(elemId);
          if (req) projectReq(req);
          break;
        }
        case 'verificationCases': {
          const vc = store.verificationCases.get(elemId);
          if (vc) projectVc(vc);
          break;
        }
        case 'usages': {
          const usage = store.usages.get(elemId);
          if (usage) projectPart(usage);
          break;
        }
        case 'connectors': {
          if (!seenConns.has(elemId)) {
            seenConns.add(elemId);
            const conn = store.connectors.get(elemId);
            if (conn) projectConn(conn);
          }
          break;
        }
        case 'relationships': {
          if (!seenRels.has(elemId)) {
            seenRels.add(elemId);
            const rel = store.relationships.get(elemId);
            if (rel) projectRel(rel);
          }
          break;
        }
      }
    }

    // Also project any relationships and connectors whose endpoints are both in the diagram
    for (const elemId of visibleFilter) {
      const outRels = store.indexes.sourceId.get(elemId);
      if (outRels) {
        for (const relId of outRels) {
          if (!seenRels.has(relId)) {
            const rel = store.relationships.get(relId);
            if (rel && visibleFilter.has(rel.targetId)) {
              seenRels.add(relId);
              projectRel(rel);
            }
          }
        }
      }
      const outConns = store.indexes.ownerId.get(elemId);
      if (outConns) {
        for (const connId of outConns) {
          if (!seenConns.has(connId)) {
            seenConns.add(connId);
            const conn = store.connectors.get(connId);
            if (conn) projectConn(conn);
          }
        }
      }
    }
  } else {
    // FULL MODEL PATH
    for (const pkg of store.packages.values()) projectPackage(pkg);
    for (const def of store.definitions.values()) projectDef(def);
    for (const actor of store.actors.values()) projectDef(actor);
    for (const subject of store.subjects.values()) projectDef(subject);
    for (const useCase of store.useCases.values()) projectDef(useCase);
    for (const req of store.requirements.values()) projectReq(req);
    for (const vc of store.verificationCases.values()) projectVc(vc);
    for (const usage of store.usages.values()) projectPart(usage);
    for (const conn of store.connectors.values()) projectConn(conn);
    for (const rel of store.relationships.values()) projectRel(rel);
  }

  // Parts that no PartUsage record represents are derived from Block properties.
  const hasDerivedParts = (): boolean => {
    const linked = new Set<string>();
    for (const usage of store.usages.values()) if (usage.kind === 'part' && usage.propertyId) linked.add(usage.propertyId);
    for (const definition of store.definitions.values()) {
      if (definition.kind !== 'block') continue;
      for (const property of definition.properties) {
        if ((property.kind === 'part' || property.kind === 'reference') && !linked.has(property.id)
          && store.definitions.get(property.typeId)?.kind === 'block') return true;
      }
    }
    for (const connector of store.connectors.values()) if (isPathConnector(connector)) return true;
    return false;
  };
  // A diagram-scoped projection needs derived parts only when it presents something that is not a
  // top-level element (a part shown by property id or path) or a path-based connector.
  const scopeNeedsDerivedParts = (): boolean => {
    if (!visibleFilter) return true;
    for (const id of visibleFilter) {
      const meta = store.indexes.byId.get(id);
      if (!meta) return true;
      if (meta.collection === 'connectors') {
        const connector = store.connectors.get(id);
        if (connector && isPathConnector(connector)) return true;
      }
    }
    return false;
  };
  if (scopeNeedsDerivedParts() && hasDerivedParts()) {
    const diagramContextId = diagramId
      ? (store.diagrams.get(diagramId)?.contextElementId ?? (store.definitions.get(diagramId) ? diagramId : undefined))
      : undefined;
    for (const { part, contextId } of collectDerivedParts(repositoryForDerivation(), { isVisible, visibleIds: visibleFilter, diagramContextId })) {
      const coords = coordinatesFor(part.id);
      parts.push({
        id: part.id,
        propertyId: part.propertyId,
        name: part.name,
        blockId: part.parentId,
        parentBlockId: part.parentId,
        ...(part.parentId !== contextId ? { parentPartId: part.parentId } : {}),
        typeId: part.typeId,
        typeBlockId: part.typeId,
        aggregation: part.aggregation,
        multiplicity: formatMultiplicityText(part.multiplicity),
        satisfiedReqIds: satisfiedReqIdsBySource.get(part.propertyId) ?? [],
        x: coords?.x ?? 0,
        y: coords?.y ?? 0,
        width: coords?.width ?? 150,
        height: coords?.height ?? 100,
      });
    }
  }

  // UML 2.5.1 §12.3: applied stereotypes ride along on every classifier-like symbol and package (names, in
  // application order), as in projectLegacyDiagram. Symbols may be cached entity projections, so the field is
  // set or cleared on every pass.
  const stereotypeNames = (ids: readonly string[] | undefined): string[] => (ids ?? []).flatMap(id => {
    const definition = store.definitions.get(id);
    return definition?.kind === 'stereotype' ? [definition.name] : [];
  });
  for (const block of blocks) {
    const element = (store.definitions.get(block.id) ?? store.requirements.get(block.id) ?? store.verificationCases?.get(block.id)) as { appliedStereotypeIds?: string[] } | undefined;
    const names = stereotypeNames(element?.appliedStereotypeIds);
    if (names.length) block.appliedStereotypes = names; else delete block.appliedStereotypes;
  }
  for (const pkg of packages) {
    const names = stereotypeNames((store.packages.get(pkg.id) as { appliedStereotypeIds?: string[] } | undefined)?.appliedStereotypeIds);
    if (names.length) pkg.appliedStereotypes = names; else delete pkg.appliedStereotypes;
  }

  return { packages, blocks, relationships, parts, connectors };
}

const legacyViewCache = new WeakMap<
  NormalizedSysmlStore,
  Map<string, { revision: number; view: LegacySysmlView }>
>();

/**
 * Get a cached legacy diagram projection keyed by store revision and diagramId.
 * Guarantees O(1) performance when no changes have occurred.
 */
export function getCachedLegacyView(
  store: NormalizedSysmlStore,
  diagramId?: string,
): LegacySysmlView {
  let storeCache = legacyViewCache.get(store);
  if (!storeCache) {
    storeCache = new Map();
    legacyViewCache.set(store, storeCache);
  }
  const key = diagramId ?? '__full__';
  const entry = storeCache.get(key);
  if (entry && entry.revision === store.revision) {
    return entry.view;
  }
  const view = projectNormalizedDiagram(store, diagramId);
  storeCache.set(key, { revision: store.revision, view });
  return view;
}

/**
 * Clear legacy view and entity projection caches.
 */
export function clearLegacyViewCache(store?: NormalizedSysmlStore): void {
  if (store) {
    legacyViewCache.delete(store);
    entityProjectionCaches.delete(store);
  }
}

/**
 * Select an entity by ID with O(1) performance.
 */
export function selectEntityById<T extends SysmlEntity = SysmlEntity>(
  store: NormalizedSysmlStore,
  id: string,
): T | undefined {
  return getById(store, id) as T | undefined;
}

/**
 * Select a block definition by ID.
 */
export function selectBlockById(
  store: NormalizedSysmlStore,
  id: string,
): BlockDefinition | undefined {
  const def = store.definitions.get(id);
  return def && def.kind === 'block' ? (def as BlockDefinition) : undefined;
}

/**
 * Select a definition by ID.
 */
export function selectDefinitionById(
  store: NormalizedSysmlStore,
  id: string,
): SysmlDefinition | undefined {
  return store.definitions.get(id);
}

/**
 * Select a requirement definition by ID.
 */
export function selectRequirementById(
  store: NormalizedSysmlStore,
  id: string,
): RequirementDefinition | undefined {
  return store.requirements.get(id);
}

/**
 * Select all usages owned by a parent element using secondary indexes.
 */
export function selectUsagesByOwner(
  store: NormalizedSysmlStore,
  ownerId: string,
): SysmlUsage[] {
  const ids = idsByIndex(store, 'ownerId', ownerId);
  const result: SysmlUsage[] = [];
  for (const id of ids) {
    const u = store.usages.get(id);
    if (u) result.push(u);
  }
  return result;
}

/**
 * Select all connectors owned by a parent element using secondary indexes.
 */
export function selectConnectorsByOwner(
  store: NormalizedSysmlStore,
  ownerId: string,
): ConnectorUsage[] {
  const ids = idsByIndex(store, 'ownerId', ownerId);
  const result: ConnectorUsage[] = [];
  for (const id of ids) {
    const c = store.connectors.get(id);
    if (c) result.push(c);
  }
  return result;
}

/**
 * Select all relationships where the element is source or target using secondary indexes.
 */
export function selectRelationshipsByEndpoint(
  store: NormalizedSysmlStore,
  endpointId: string,
): SysmlRelationship[] {
  const sourceIds = idsByIndex(store, 'sourceId', endpointId);
  const targetIds = idsByIndex(store, 'targetId', endpointId);
  const seen = new Set<string>();
  const result: SysmlRelationship[] = [];
  for (const id of sourceIds) {
    seen.add(id);
    const r = store.relationships.get(id);
    if (r) result.push(r);
  }
  for (const id of targetIds) {
    if (!seen.has(id)) {
      const r = store.relationships.get(id);
      if (r) result.push(r);
    }
  }
  return result;
}

/**
 * Select evidence records linked to a requirement using secondary indexes.
 */
export function selectEvidenceForRequirement(
  store: NormalizedSysmlStore,
  requirementId: string,
): VerificationEvidence[] {
  const ids = idsByIndex(store, 'requirementId', requirementId);
  const result: VerificationEvidence[] = [];
  for (const id of ids) {
    const e = store.evidence.get(id);
    if (e) result.push(e);
  }
  return result;
}

/**
 * Select suspect links for an entity or across the entire store.
 */
export function selectSuspectLinks(
  store: NormalizedSysmlStore,
  entityId?: string,
): SysmlRelationship[] {
  if (entityId) {
    return selectRelationshipsByEndpoint(store, entityId).filter(r => r.suspect);
  }
  const result: SysmlRelationship[] = [];
  for (const r of store.relationships.values()) {
    if (r.suspect) result.push(r);
  }
  return result;
}

/**
 * Select visible element IDs for a diagram or all IDs if no diagram specified.
 */
export function selectVisibleElementIds(
  store: NormalizedSysmlStore,
  diagramId?: string,
): ReadonlySet<string> {
  if (diagramId && store.diagramPresentations.has(diagramId)) {
    return new Set(store.diagramPresentations.get(diagramId)!.elementIds);
  }
  return new Set(store.indexes.byId.keys());
}

/**
 * Select the active diagram's element IDs as an array.
 */
export function selectActiveDiagramElementIds(
  store: NormalizedSysmlStore,
  diagramId?: string,
): string[] {
  return projectIds(store, diagramId);
}

/**
 * Select visible blocks for a given set of IDs or active diagram.
 */
export function selectVisibleBlocks(
  store: NormalizedSysmlStore,
  visibleIds?: ReadonlySet<string> | Set<string> | string[],
  activeDiagramId?: string,
): BlockData[] {
  const view = getCachedLegacyView(store, activeDiagramId);
  if (!visibleIds) return view.blocks;
  const set = visibleIds instanceof Set ? visibleIds : new Set(visibleIds);
  return view.blocks.filter(b => set.has(b.id));
}

/**
 * Select visible parts for a given set of IDs or active diagram.
 */
export function selectVisibleParts(
  store: NormalizedSysmlStore,
  visibleIds?: ReadonlySet<string> | Set<string> | string[],
  activeDiagramId?: string,
): PartData[] {
  const view = getCachedLegacyView(store, activeDiagramId);
  if (!visibleIds) return view.parts;
  const set = visibleIds instanceof Set ? visibleIds : new Set(visibleIds);
  return view.parts.filter(p => set.has(p.id));
}

/**
 * Select relationships whose endpoints are in the given visible node IDs using indexed endpoint lookups.
 */
export function selectRelationshipsForVisibleNodes(
  store: NormalizedSysmlStore,
  visibleNodeIds?: ReadonlySet<string> | Set<string> | string[],
  activeDiagramId?: string,
): RelationshipData[] {
  if (visibleNodeIds) {
    const set = visibleNodeIds instanceof Set ? visibleNodeIds : new Set(visibleNodeIds);
    const rels: RelationshipData[] = [];
    const seenRels = new Set<string>();
    const entityCache = getEntityProjectionCache(store);

    for (const nodeId of set) {
      const sourceRels = store.indexes.sourceId.get(nodeId);
      if (sourceRels) {
        for (const relId of sourceRels) {
          if (!seenRels.has(relId)) {
            const rel = store.relationships.get(relId);
            if (rel && set.has(rel.targetId)) {
              seenRels.add(relId);
              const cached = entityCache.relationships.get(rel.id);
              if (cached && cached.entity === rel) {
                rels.push(cached.result);
              } else {
                let legacyType: RelationshipData['type'] = 'trace';
                if (rel.kind === 'deriveReqt') legacyType = 'derive';
                else if (rel.kind === 'sharedAggregation') legacyType = 'aggregation';
                else if (
                  rel.kind === 'association' ||
                  rel.kind === 'composition' ||
                  rel.kind === 'generalization' ||
                  rel.kind === 'dependency' ||
                  rel.kind === 'allocation' ||
                  rel.kind === 'satisfy' ||
                  rel.kind === 'verify' ||
                  rel.kind === 'refine' ||
                  rel.kind === 'trace' ||
                  rel.kind === 'copy' ||
                  rel.kind === 'requirementContainment'
                ) {
                  legacyType = rel.kind;
                }
                const result: RelationshipData = {
                  id: rel.id,
                  sourceId: rel.sourceId,
                  targetId: rel.targetId,
                  type: legacyType,
                  label: rel.name ?? '',
                  sourceMultiplicity: rel.sourceMultiplicity ? formatMultiplicityText(rel.sourceMultiplicity) : undefined,
                  targetMultiplicity: rel.targetMultiplicity ? formatMultiplicityText(rel.targetMultiplicity) : undefined,
                };
                entityCache.relationships.set(rel.id, { entity: rel, result });
                rels.push(result);
              }
            }
          }
        }
      }
    }
    return rels;
  }
  const view = getCachedLegacyView(store, activeDiagramId);
  return view.relationships;
}

/**
 * Select connectors whose parts are in the given visible part IDs using owner/endpoint indexes.
 */
export function selectConnectorsForVisibleParts(
  store: NormalizedSysmlStore,
  visiblePartIds?: ReadonlySet<string> | Set<string> | string[],
  activeDiagramId?: string,
): ConnectorData[] {
  if (visiblePartIds) {
    const set = visiblePartIds instanceof Set ? visiblePartIds : new Set(visiblePartIds);
    const connectors: ConnectorData[] = [];
    const seenConns = new Set<string>();
    const entityCache = getEntityProjectionCache(store);

    const parseEndpoint = (portUsageId: string, ownerId: string) => {
      if (portUsageId.includes('::')) {
        const [partId, portId] = portUsageId.split('::');
        return { partId, portId };
      }
      return { partId: ownerId, portId: portUsageId };
    };

    for (const partId of set) {
      const ownerConns = store.indexes.ownerId.get(partId);
      if (ownerConns) {
        for (const connId of ownerConns) {
          if (!seenConns.has(connId)) {
            seenConns.add(connId);
            const conn = store.connectors.get(connId);
            if (conn) {
              const src = parseEndpoint(conn.sourcePortId, conn.ownerId);
              const tgt = parseEndpoint(conn.targetPortId, conn.ownerId);
              if (set.has(src.partId) && set.has(tgt.partId)) {
                const cached = entityCache.connectors.get(conn.id);
                if (cached && cached.entity === conn) {
                  connectors.push(cached.result);
                } else {
                  const result: ConnectorData = {
                    id: conn.id,
                    kind: conn.kind,
                    sourcePartId: src.partId,
                    targetPartId: tgt.partId,
                    sourcePortId: src.portId,
                    targetPortId: tgt.portId,
                    itemFlow: conn.itemFlowId,
                  };
                  entityCache.connectors.set(conn.id, { entity: conn, result });
                  connectors.push(result);
                }
              }
            }
          }
        }
      }
    }
    return connectors;
  }
  const view = getCachedLegacyView(store, activeDiagramId);
  return view.connectors;
}

/**
 * Targeted entity update in store. Replaces only the specified entity and updates indexes.
 */
export function targetedUpdateEntity<T extends SysmlEntity>(
  store: NormalizedSysmlStore,
  id: string,
  patch: Partial<T>,
): { success: boolean; entity?: T } {
  const existing = getById(store, id);
  if (!existing) return { success: false };
  const collection = getCollectionForId(store, id);
  if (!collection) return { success: false };
  const updated = { ...existing, ...patch } as T;
  upsertEntity(store, collection, updated);
  return { success: true, entity: updated };
}

/**
 * Targeted coordinate update in store.
 */
export function targetedUpdatePresentation(
  store: NormalizedSysmlStore,
  diagramId: string,
  id: string,
  coords: PresentationCoordinates,
): boolean {
  let diagram = store.diagramPresentations.get(diagramId);
  const isContextBlock = id === diagramId;
  if (!diagram && isContextBlock && store.definitions.has(diagramId)) {
    diagram = { elementIds: [id], presentations: {} };
    store.diagramPresentations.set(diagramId, diagram);
  }
  if (!diagram || (!diagram.elementIds.includes(id) && !isContextBlock)) return false;
  if (isContextBlock && !diagram.elementIds.includes(id)) {
    diagram = { ...diagram, elementIds: [...diagram.elementIds, id] };
  }
  const existing = diagram.presentations[id] ?? {
    id: `presentation:${encodeURIComponent(diagramId)}:${encodeURIComponent(id)}`,
    diagramId,
    semanticElementId: id,
    bounds: {},
  };
  store.diagramPresentations.set(diagramId, {
    ...diagram,
    presentations: {
      ...diagram.presentations,
      [id]: { ...existing, bounds: { ...existing.bounds, ...coords } },
    },
  });
  store.revision += 1;
  return true;
}

/**
 * Convert a NormalizedSysmlStore into a transferable WorkerStoreSnapshot.
 * Plain objects only, ensuring safe serialization across WebWorker postMessage boundaries.
 */
export function toWorkerSnapshot(
  store: NormalizedSysmlStore,
  targetDiagramId?: string,
  scopeOnlyToDiagram?: boolean
): WorkerStoreSnapshot {
  const activeDiagramElementIds = targetDiagramId
    ? store.diagramPresentations.get(targetDiagramId)?.elementIds ?? []
    : undefined;

  if (scopeOnlyToDiagram && targetDiagramId && activeDiagramElementIds && activeDiagramElementIds.length > 0) {
    const activeSet = new Set(activeDiagramElementIds);
    const defs: Record<string, SysmlDefinition> = {};
    const usages: Record<string, SysmlUsage> = {};
    const coords: Record<string, any> = {};

    for (const id of activeSet) {
      const def = store.definitions.get(id);
      if (def) defs[id] = def;
      const usage = store.usages.get(id);
      if (usage) usages[id] = usage;
      const c = store.coordinates.get(id);
      if (c) coords[id] = c;
    }

    const rels: Record<string, SysmlRelationship> = {};
    for (const [id, rel] of store.relationships.entries()) {
      if (activeSet.has(id) || (activeSet.has(rel.sourceId) && activeSet.has(rel.targetId))) {
        rels[id] = rel;
      }
    }

    const conns: Record<string, ConnectorUsage> = {};
    for (const [id, conn] of store.connectors.entries()) {
      if (activeSet.has(id) || activeSet.has(conn.ownerId) || activeSet.has(conn.sourcePortId) || activeSet.has(conn.targetPortId)) {
        conns[id] = conn;
      }
    }

    const reqs: Record<string, RequirementDefinition> = {};
    for (const id of activeSet) {
      const req = store.requirements.get(id);
      if (req) reqs[id] = req;
    }

    return {
      schemaVersion: 2,
      profileId: store.profileId,
      revision: store.revision,
      definitions: defs,
      usages,
      connectors: conns,
      relationships: rels,
      requirements: reqs,
      verificationCases: {},
      evidence: {},
      baselines: {},
      artifacts: {},
      auditTrail: [],
      coordinates: coords,
      diagramPresentations: {
        [targetDiagramId]: store.diagramPresentations.get(targetDiagramId)!,
      },
      activeDiagramId: targetDiagramId,
      activeDiagramElementIds,
    };
  }

  return {
    schemaVersion: 2,
    profileId: store.profileId,
    revision: store.revision,
    definitions: Object.fromEntries(store.definitions),
    usages: Object.fromEntries(store.usages),
    connectors: Object.fromEntries(store.connectors),
    relationships: Object.fromEntries(store.relationships),
    requirements: Object.fromEntries(store.requirements),
    verificationCases: Object.fromEntries(store.verificationCases),
    evidence: Object.fromEntries(store.evidence),
    baselines: Object.fromEntries(store.baselines),
    artifacts: Object.fromEntries(store.artifacts),
    auditTrail: [...store.auditTrail],
    coordinates: Object.fromEntries(store.coordinates),
    diagramPresentations: Object.fromEntries(store.diagramPresentations),
    activeDiagramId: targetDiagramId,
    activeDiagramElementIds,
  };
}

/**
 * Hydrate a NormalizedSysmlStore from a WorkerStoreSnapshot with schema and revision validation.
 */
export function fromWorkerSnapshot(snapshot: unknown): NormalizedSysmlStore {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new Error('Malformed worker snapshot: payload must be a non-null object');
  }

  const snap = snapshot as WorkerStoreSnapshot;
  if (snap.schemaVersion !== 2 && snap.schemaVersion !== 3) {
    throw new Error(`Unsupported worker snapshot schemaVersion: ${snap.schemaVersion} (expected 2 or 3)`);
  }

  if (typeof snap.revision !== 'number' || isNaN(snap.revision)) {
    throw new Error(`Invalid worker snapshot revision: ${snap.revision}`);
  }

  const repo: SysmlRepository = {
    schemaVersion: snap.schemaVersion,
    profileId: snap.profileId ?? 'OMG-SysML-1.6-ADIA',
    revision: snap.revision,
    packages: (snap as any).packages ?? { model: { id: 'model', kind: 'package', name: 'Model', namespace: [], ownerId: '' } },
    diagrams: (snap as any).diagrams ?? {},
    definitions: snap.definitions ?? {},
    usages: snap.usages ?? {},
    connectors: snap.connectors ?? {},
    relationships: snap.relationships ?? {},
    requirements: snap.requirements ?? {},
    verificationCases: snap.verificationCases ?? {},
    evidence: snap.evidence ?? {},
    baselines: snap.baselines ?? {},
    artifacts: snap.artifacts ?? {},
    auditTrail: snap.auditTrail ?? [],
    actors: (snap as any).actors ?? {},
    subjects: (snap as any).subjects ?? {},
    useCases: (snap as any).useCases ?? {},
    extensionPoints: (snap as any).extensionPoints ?? {},
    diagramReferences: (snap as any).diagramReferences ?? {},
  };

  return fromRepository(repo, snap.coordinates, snap.diagramPresentations);
}
