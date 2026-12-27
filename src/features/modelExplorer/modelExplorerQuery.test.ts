import { describe, it, expect } from 'vitest';
import { generateScalabilityFixture } from '../../engine/sysml/largeModelGenerator';
import { createEmptyRepository } from '../../engine/sysml/model';
import { fromRepository, targetedUpdateEntity } from '../../engine/sysml/normalizedStore';
import { queryExplorerChildren, searchExplorer } from './modelExplorerQuery';

describe('Paged Model Explorer Queries (50,000 entities)', () => {
  // Generate 50,000 element model
  const fixture = generateScalabilityFixture({ semanticCount: 50_000, seed: 42, topology: 'distributed' });
  const store = fromRepository(fixture.repository, fixture.coordinates, fixture.diagramPresentations);

  it('queries root children in under 5ms without materializing 50,000 tree nodes', () => {
    // Warm-up query once
    queryExplorerChildren(store, null, { offset: 0, limit: 50 });

    const t0 = performance.now();
    const result = queryExplorerChildren(store, null, { offset: 0, limit: 50 });
    const duration = performance.now() - t0;

    expect(duration).toBeLessThan(5);
    expect(result.nodes.length).toBeGreaterThan(0);
    expect(result.nodes.length).toBeLessThanOrEqual(50);
    expect(result.totalCount).toBeGreaterThanOrEqual(result.nodes.length);
  });

  it('queries children of an expanded package in under 5ms', () => {
    // Find a package with children
    const pkgIds = Array.from(store.packages.keys()).filter(id => id !== 'model');
    const targetPkgId = pkgIds.find(id => (store.indexes.ownerId.get(id)?.size ?? 0) > 0) ?? pkgIds[0];

    // Warm-up
    queryExplorerChildren(store, targetPkgId, { offset: 0, limit: 50 });

    const t0 = performance.now();
    const result = queryExplorerChildren(store, targetPkgId, { offset: 0, limit: 50 });
    const duration = performance.now() - t0;

    expect(duration).toBeLessThan(5);
    expect(result.nodes.length).toBeLessThanOrEqual(50);
    for (const node of result.nodes) {
      expect(node.ownerSemanticId).toBe(targetPkgId);
    }
  });

  it('searches by prefix across 50,000 entities in under 15ms', () => {
    // Warm-up
    searchExplorer(store, 'block_1', { offset: 0, limit: 20 });

    const t0 = performance.now();
    const result = searchExplorer(store, 'block_1', { offset: 0, limit: 20 });
    const duration = performance.now() - t0;

    expect(duration).toBeLessThan(15);
    expect(result.nodes.length).toBeGreaterThan(0);
    for (const node of result.nodes) {
      expect(node.label.toLowerCase()).toContain('block_1');
    }
  });

  it('invalidates only affected queries when an element name is updated', () => {
    const searchBefore = searchExplorer(store, 'unique_test_term', { offset: 0, limit: 10 });
    expect(searchBefore.totalCount).toBe(0);

    // Rename an element in the store using targetedUpdateEntity
    const firstDefId = Array.from(store.definitions.keys())[0];
    const def = store.definitions.get(firstDefId)!;
    const oldName = def.name;

    targetedUpdateEntity(store, firstDefId, { name: 'Unique_Test_Term_Block' });

    // Cache should invalidate and find the new name
    const searchAfter = searchExplorer(store, 'unique_test_term', { offset: 0, limit: 10 });
    expect(searchAfter.totalCount).toBeGreaterThan(0);
    expect(searchAfter.nodes[0].label).toBe('Unique_Test_Term_Block');

    // Restore name
    targetedUpdateEntity(store, firstDefId, { name: oldName });
  });
});

describe('Model Explorer quick filter (Cameo: case-insensitive substring, owned features included)', () => {
  const repo = createEmptyRepository();
  repo.packages.pkgA = { id: 'pkgA', name: 'RenamedPackage', kind: 'package', namespace: [], ownerId: 'model' } as any;
  repo.packages.pkgB = { id: 'pkgB', name: 'Test Package', kind: 'package', namespace: [], ownerId: 'model' } as any;
  repo.diagrams['bdd-a'] = { id: 'bdd-a', name: 'BDD-A', kind: 'diagram', diagramKind: 'bdd', namespace: [], ownerId: 'pkgB' } as any;
  repo.definitions.vehicle = {
    id: 'vehicle', name: 'Vehicle', namespace: [], kind: 'block', isAbstract: false, isLeaf: false, ownerId: 'model',
    properties: [{ id: 'veh-prop1', name: 'prop1', kind: 'part', typeId: 'vehicle' }],
    ports: [{ id: 'veh-p1', name: 'PowerIn', kind: 'standard', direction: 'in' }],
    operations: [], constraints: [],
  } as any;
  repo.verificationCases.vc = { id: 'vc', name: 'VerificationCase', kind: 'verificationCase', namespace: [], method: 'test', verifiesRequirementIds: [] } as any;
  const store = fromRepository(repo, {}, {});
  const ids = (q: string) => searchExplorer(store, q, { limit: 50 }).nodes.map(n => n.semanticId).sort();

  it('matches inside a name, ignoring case', () => {
    expect(ids('package')).toEqual(['pkgA', 'pkgB']);
    expect(ids('CASE')).toEqual(['vc']);
  });

  it('matches names with spaces and hyphens', () => {
    expect(ids('Test Package')).toEqual(['pkgB']);
    expect(ids('bdd-a')).toEqual(['bdd-a']);
  });

  it('finds Block-owned parts and ports and keeps their kind', () => {
    const [part] = searchExplorer(store, 'prop1').nodes;
    expect(part.semanticId).toBe('veh-prop1');
    expect(part.kind).toBe('PartProperty');
    expect(part.parentNodeId).toBe('sysml:element:vehicle');
    expect(searchExplorer(store, 'powerin').nodes[0].kind).toBe('port');
  });

  it('keeps the diagram kind badge on filtered rows', () => {
    const [diagram] = searchExplorer(store, 'bdd-a').nodes;
    expect(diagram.secondaryLabel).toBe('[BDD]');
  });
});
