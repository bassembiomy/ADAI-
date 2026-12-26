import { describe, expect, it, vi } from 'vitest';
import { createSysmlExplorerAdapter, diagramKindsFor } from './sysmlExplorerAdapter';
import type { ModelExplorerCommand } from '../modelExplorerTypes';
import { createSysmlGatewayState, executeSysmlCommand, projectLegacyDiagram, type SysmlGatewayState } from '../../../services/sysmlCommandGateway';
import { createEmptyRepository, type BlockDefinition, type InterfaceDefinition, type PartUsage, type RequirementDefinition, type SysmlRelationship } from '../../../engine/sysml/model';
import { buildCreateOwnedPortCommand, type CanonicalPortKind } from '../../../services/sysmlOwnedFeatureCommands';
import { createModelExplorerCommandBus } from '../modelExplorerCommandBus';
import { createInitialNavigationState, openExactDiagram } from '../../../services/sysmlDiagramNavigation';

function createTestHarness(initialState?: SysmlGatewayState) {
  let state = initialState ?? createSysmlGatewayState();
  return {
    get state() {
      return state;
    },
    set state(next) {
      state = next;
    },
    getState: () => state,
    executeCommand: (cmd: any) => {
      const result = executeSysmlCommand(state, cmd);
      if (result.committed) {
        state = {
          repository: result.repository,
          history: result.history,
          store: result.store,
          patchHistory: result.patchHistory,
          coordinates: result.coordinates,
          diagramPresentations: result.diagramPresentations,
          presentationHistory: result.presentationHistory,
          actionStack: result.actionStack,
          redoStack: result.redoStack,
        };
      }
      return result;
    },
  };
}

describe('sysmlExplorerAdapter', () => {
  it('projects named and unnamed relationships with resolved endpoints and structural ownership', () => {
    const harness = createTestHarness();
    const repo = harness.state.repository;
    for (const [id, name] of [['source-block', 'Source Block'], ['target-block', 'Target Block']]) {
      repo.definitions[id] = {
        id, name, kind: 'block', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false,
        properties: [], ports: [], operations: [], constraints: [],
      };
    }
    repo.relationships['rel-owned'] = {
      id: 'rel-owned', name: '', kind: 'association', sourceId: 'source-block', targetId: 'target-block', ownerId: 'source-block',
    } as any;
    repo.relationships['rel-root'] = {
      id: 'rel-root', name: '  Supply Link  ', kind: 'dependency', sourceId: 'source-block', targetId: 'missing-target',
    };

    const nodes = createSysmlExplorerAdapter(harness).project('containment').nodes;
    expect(nodes['sysml:element:rel-owned']).toMatchObject({
      nodeId: 'sysml:element:rel-owned', semanticId: 'rel-owned', domain: 'sysml', kind: 'association',
      label: 'Association', secondaryLabel: 'Source Block -> Target Block',
      parentNodeId: 'sysml:element:source-block',
    });
    expect(nodes['sysml:element:rel-owned'].badges).toBeUndefined();
    expect(nodes['sysml:element:source-block'].childNodeIds).toContain('sysml:element:rel-owned');
    expect(nodes['sysml:element:rel-root']).toMatchObject({
      nodeId: 'sysml:element:rel-root', semanticId: 'rel-root', domain: 'sysml', kind: 'dependency',
      label: 'Supply Link', secondaryLabel: 'Source Block -> Element', parentNodeId: 'sysml:element:model',
      badges: [{ kind: 'warning', label: 'Unresolved endpoint' }],
    });
    expect(nodes['sysml:element:model'].childNodeIds).toContain('sysml:element:rel-root');
    expect(`${nodes['sysml:element:rel-root'].label} ${nodes['sysml:element:rel-root'].secondaryLabel}`)
      .not.toContain('missing-target');
  });

  it('projects names, friendly kinds, and resolved types without visible ID fallbacks', () => {
    const harness = createTestHarness();
    const repo = harness.state.repository;
    repo.packages['pkg-empty'] = { id: 'pkg-empty', name: ' ', kind: 'package', ownerId: 'model', namespace: [] };
    repo.definitions['block-a'] = {
      id: 'block-a', name: ' Source Block ', kind: 'block', namespace: [], ownerId: 'model',
      isAbstract: false, isLeaf: false, properties: [
        { id: 'property-a', name: '', kind: 'part', typeId: 'missing-type', multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } },
      ], ports: [
        { id: 'port-a', name: '', kind: 'proxy', typeId: 'type-a', direction: 'in', isConjugated: false, multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } },
        { id: 'port-b', name: '  Named Port  ', kind: 'standard', typeId: 'missing-type', direction: 'out', isConjugated: false, multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } },
      ], operations: [], constraints: [],
    };
    repo.definitions['type-a'] = { id: 'type-a', name: 'Signal Type', kind: 'interface', namespace: [], ownerId: 'model', features: [] };
    repo.usages['part-a'] = { id: 'part-a', name: '', kind: 'part', ownerId: 'block-a', typeId: 'type-a', aggregation: 'composite', multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } };
    repo.requirements['req-a'] = { id: 'req-a', name: '', kind: 'requirement', namespace: [], ownerId: 'model', requirementId: 'REQ-1', text: '', status: 'draft', version: '1' };
    repo.verificationCases['case-a'] = { id: 'case-a', name: '', kind: 'verificationCase', namespace: [], ownerId: 'model' } as any;
    repo.diagrams['diagram-a'] = { id: 'diagram-a', name: '', kind: 'diagram', diagramKind: 'bdd', namespace: [], ownerId: 'model' };

    const nodes = createSysmlExplorerAdapter(harness).project('containment').nodes;
    expect(nodes['sysml:element:pkg-empty'].label).toBe('Package');
    expect(nodes['sysml:element:block-a'].label).toBe('Source Block');
    expect(nodes['sysml:element:part-a']).toMatchObject({ label: 'Part', secondaryLabel: ': Signal Type' });
    expect(nodes['sysml:element:port-a']).toMatchObject({ label: 'Proxy', secondaryLabel: ': Signal Type · in' });
    expect(nodes['sysml:element:port-a'].badges).toBeUndefined();
    expect(nodes['sysml:element:port-b']).toMatchObject({
      label: 'Named Port', secondaryLabel: ': Type · out', badges: [{ kind: 'warning', label: 'Unresolved type' }],
    });
    expect(nodes['sysml:element:property-a']).toMatchObject({
      label: 'Part', secondaryLabel: ': Type', badges: [{ kind: 'warning', label: 'Unresolved type' }],
    });
    expect(nodes['sysml:element:req-a']).toMatchObject({ label: 'Requirement', secondaryLabel: '[REQ-1]' });
    expect(nodes['sysml:element:case-a'].label).toBe('Verification Case');
    expect(nodes['sysml:element:diagram-a'].label).toBe('Diagram');
    for (const id of ['pkg-empty', 'block-a', 'part-a', 'port-a', 'port-b', 'property-a', 'req-a', 'case-a', 'diagram-a', 'missing-type']) {
      for (const node of Object.values(nodes)) {
        expect(`${node.label} ${node.secondaryLabel ?? ''}`).not.toContain(id);
      }
    }
  });

  it('a ProxyPort from the tree is created at once, untyped, with no type-selection request', () => {
    const harness = createTestHarness();
    const owner: BlockDefinition = { id: 'owner', name: 'Owner', kind: 'block', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [] };
    harness.executeCommand({ type: 'createElement', element: owner });
    const result = createModelExplorerCommandBus(createSysmlExplorerAdapter(harness)).dispatch({ type: 'createElement', ownerId: owner.id, elementKind: 'ProxyPort', name: 'newPort' });
    expect(result.committed).toBe(true);
    expect(result.typeSelection).toBeUndefined();
    expect((harness.state.repository.definitions[owner.id] as BlockDefinition).ports).toHaveLength(1);
  });

  it.each([
    ['FullPort', 'fullPort'],
    ['FlowPort', 'flowPort'],
  ])('creates an untyped %s directly on the owner without a type-selection request', (elementKind, portKind) => {
    const harness = createTestHarness();
    const owner: BlockDefinition = { id: 'owner', name: 'Owner', kind: 'block', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [] };
    harness.executeCommand({ type: 'createElement', element: owner });
    const definitionCount = Object.keys(harness.state.repository.definitions).length;
    const result = createModelExplorerCommandBus(createSysmlExplorerAdapter(harness)).dispatch({ type: 'createElement', ownerId: owner.id, elementKind, name: 'newPort' });
    expect(result.committed).toBe(true);
    expect(result.typeSelection).toBeUndefined();
    expect((harness.state.repository.definitions[owner.id] as BlockDefinition).ports).toContainEqual(
      expect.objectContaining({ name: 'newPort', portKind, typeId: '' }),
    );
    expect(Object.keys(harness.state.repository.definitions)).toHaveLength(definitionCount);
  });

  it.each([
    ['PartProperty', 'part'],
    ['ReferenceProperty', 'reference'],
  ])('creates an untyped %s with a new Block type in one command', (elementKind, propertyKind) => {
    const harness = createTestHarness();
    const owner: BlockDefinition = { id: 'owner', name: 'Owner', kind: 'block', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [] };
    harness.executeCommand({ type: 'createElement', element: owner });
    const revision = harness.state.repository.revision;
    const result = createModelExplorerCommandBus(createSysmlExplorerAdapter(harness)).dispatch({ type: 'createElement', ownerId: owner.id, elementKind, name: 'engine' });
    expect(result.committed).toBe(true);
    expect(result.typeSelection).toBeUndefined();
    expect(harness.state.repository.revision).toBe(revision + 1);
    const property = (harness.state.repository.definitions[owner.id] as BlockDefinition).properties[0];
    expect(property).toMatchObject({ name: 'engine', kind: propertyKind });
    expect(harness.state.repository.definitions[property.typeId]).toMatchObject({ kind: 'block', name: 'Engine' });
  });

  it('creates an untyped ValueProperty directly', () => {
    const harness = createTestHarness();
    const owner: BlockDefinition = { id: 'owner', name: 'Owner', kind: 'block', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [] };
    harness.executeCommand({ type: 'createElement', element: owner });
    const result = createModelExplorerCommandBus(createSysmlExplorerAdapter(harness)).dispatch({ type: 'createElement', ownerId: owner.id, elementKind: 'ValueProperty', name: 'mass' });
    expect(result.committed).toBe(true);
    expect((harness.state.repository.definitions[owner.id] as BlockDefinition).properties).toContainEqual(
      expect.objectContaining({ name: 'mass', kind: 'value', typeId: '' }),
    );
  });

  it('creates an untyped Standard UML Port without a type-selection request', () => {
    const harness = createTestHarness();
    const owner: BlockDefinition = { id: 'owner', name: 'Owner', kind: 'block', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [] };
    harness.executeCommand({ type: 'createElement', element: owner });
    const result = createModelExplorerCommandBus(createSysmlExplorerAdapter(harness)).dispatch({ type: 'createElement', ownerId: owner.id, elementKind: 'Port', name: 'standard' });
    expect(result.committed).toBe(true);
    expect(result.typeSelection).toBeUndefined();
    expect((harness.state.repository.definitions[owner.id] as BlockDefinition).ports[0]).toMatchObject({ kind: 'standard', typeId: '' });
  });
  it('offers only legal children and creates no presentation from the tree', () => {
    const harness = createTestHarness();
    const block: BlockDefinition = {
      id: 'block-1',
      name: 'Block1',
      kind: 'block',
      namespace: [],
      ownerId: 'model',
      isAbstract: false,
      isLeaf: false,
      properties: [],
      ports: [],
      operations: [],
      constraints: [],
    };
    harness.executeCommand({
      type: 'createElement',
      element: block,
    });
    // A part typed by its own owner with lower bound 1 would contain itself forever (UML §11.2), so the part is typed by another Block.
    const controllerType: BlockDefinition = { ...block, id: 'block-2', name: 'Block2' };
    harness.executeCommand({ type: 'createElement', element: controllerType });
    // Set up a diagram presentation with elementIds
    harness.state.diagramPresentations = {
      'bdd-1': { elementIds: [], presentations: {} },
    };

    const adapter = createSysmlExplorerAdapter(harness);
    const labels = adapter.capabilities(['block-1'], 'bdd-1').filter(x => x.enabled).map(x => x.label);
    expect(labels).toContain('Part Property');
    expect(labels).toContain('Proxy Port');
    expect(labels).not.toContain('Region');

    const result = adapter.execute({ type: 'createElement', ownerId: 'block-1', elementKind: 'part', name: 'controller', typeId: controllerType.id });
    expect(result.committed).toBe(true);
    expect(harness.state.diagramPresentations?.['bdd-1']?.elementIds).not.toContain(result.selectedIds?.[0]);
  });

  it('shows legal Block children and disabled illegal All Types entries', () => {
    const harness = createTestHarness();
    const block: BlockDefinition = {
      id: 'block-1',
      name: 'Block1',
      kind: 'block',
      namespace: [],
      ownerId: 'model',
      isAbstract: false,
      isLeaf: false,
      properties: [],
      ports: [],
      operations: [],
      constraints: [],
    };
    harness.executeCommand({
      type: 'createElement',
      element: block,
    });
    const adapter = createSysmlExplorerAdapter(harness);
    const capabilities = adapter.capabilities(['block-1'], 'bdd-1', { includeAllTypes: true });
    expect(capabilities).toContainEqual(expect.objectContaining({ elementKind: 'PartProperty', enabled: true }));
    expect(capabilities).toContainEqual(
      expect.objectContaining({
        elementKind: 'Requirement',
        enabled: false,
        diagnosticCode: 'ILLEGAL_OWNERSHIP',
      })
    );
  });

  it('lists each creatable type once in a Package New menu', () => {
    const harness = createTestHarness();
    harness.executeCommand({ type: 'createElement', element: { id: 'pkg-1', name: 'P', kind: 'package', namespace: [], ownerId: 'model' } });
    const adapter = createSysmlExplorerAdapter(harness);
    const labels = adapter.capabilities(['pkg-1'], undefined)
      .filter(c => c.kind === 'createElement' && c.enabled)
      .map(c => c.label.toLowerCase());
    expect(labels.length).toBeGreaterThan(0);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('does not offer an enabled Port on an Interface Block (no repository storage for it)', () => {
    const harness = createTestHarness();
    harness.executeCommand({ type: 'createElement', element: { id: 'if-1', name: 'I', kind: 'interface', namespace: [], ownerId: 'model', features: [] } });
    const adapter = createSysmlExplorerAdapter(harness);
    expect(adapter.capabilities(['if-1'], undefined).some(c => c.elementKind === 'Port' && c.enabled)).toBe(false);
    expect(adapter.capabilities(['if-1'], undefined, { includeAllTypes: true })).toContainEqual(
      expect.objectContaining({ elementKind: 'Port', enabled: false, diagnosticCode: 'UNSUPPORTED_ELEMENT_KIND', reason: expect.any(String) }),
    );
  });

  it('executes the canonical PartProperty capability exposed by the menu', () => {
    const harness = createTestHarness();
    const owner: BlockDefinition = {
      id: 'block-owner', name: 'Owner', kind: 'block', namespace: [], ownerId: 'model',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    const type: BlockDefinition = {
      id: 'block-type', name: 'Type', kind: 'block', namespace: [], ownerId: 'model',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    harness.executeCommand({ type: 'createElement', element: owner });
    harness.executeCommand({ type: 'createElement', element: type });

    const adapter = createSysmlExplorerAdapter(harness);
    const result = adapter.execute({
      type: 'createElement', ownerId: owner.id, elementKind: 'PartProperty', name: 'part1', typeId: type.id,
    });

    expect(result.committed).toBe(true);
    // Format 5: the part is the Block property; no usage record exists and the selection is the property id.
    const propertyId = result.selectedIds![0];
    expect(harness.state.repository.usages).toEqual({});
    expect(harness.state.repository.definitions[owner.id].kind).toBe('block');
    expect((harness.state.repository.definitions[owner.id] as BlockDefinition).properties).toContainEqual(expect.objectContaining({
      id: propertyId,
      name: 'part1',
      kind: 'part',
      typeId: type.id,
    }));

    const undone = harness.executeCommand({ type: 'undo' });
    expect(undone.committed).toBe(true);
    expect(undone.repository.usages).toEqual({});
    expect((undone.repository.definitions[owner.id] as BlockDefinition).properties).toEqual([]);
  });

  it('pastes a standalone PartProperty through the atomic owner-property command', () => {
    const harness = createTestHarness();
    const adapter = createSysmlExplorerAdapter(harness);
    const ownerId = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'block', name: 'Vehicle' }).selectedIds![0];
    const motorId = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'block', name: 'Motor' }).selectedIds![0];
    const targetId = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'block', name: 'Fleet' }).selectedIds![0];
    const originalId = adapter.execute({ type: 'createElement', ownerId, elementKind: 'PartProperty', name: 'leftMotor', typeId: motorId }).selectedIds![0];
    const copied = adapter.execute({ type: 'copy', elementIds: [originalId] }).clipboard!;

    const pasted = adapter.execute({ type: 'paste', payload: copied, targetOwnerId: targetId, mode: 'copy' });

    expect(pasted.committed).toBe(true);
    const pastedId = pasted.selectedIds![0];
    expect(pastedId).not.toBe(originalId);
    expect(harness.state.repository.usages).toEqual({});
    expect((harness.state.repository.definitions[targetId] as BlockDefinition).properties).toContainEqual(expect.objectContaining({
      id: pastedId,
      name: expect.stringContaining('leftMotor'),
      kind: 'part',
      typeId: motorId,
    }));
    expect((harness.state.repository.definitions[ownerId] as BlockDefinition).properties.map(property => property.id)).toEqual([originalId]);
  });

  it('creates and projects normative TestCase and UML UseCase entities', () => {
    const harness = createTestHarness();
    const adapter = createSysmlExplorerAdapter(harness);

    const testCaseResult = adapter.execute({
      type: 'createElement', ownerId: 'model', elementKind: 'TestCase', name: 'Brake verification',
    });
    const useCaseResult = adapter.execute({
      type: 'createElement', ownerId: 'model', elementKind: 'UseCase', name: 'Stop vehicle',
    });

    expect(testCaseResult.committed).toBe(true);
    expect(useCaseResult.committed).toBe(true);
    expect(harness.state.repository.verificationCases[testCaseResult.selectedIds![0]]).toBeDefined();
    expect(harness.state.repository.useCases[useCaseResult.selectedIds![0]]).toMatchObject({
      kind: 'useCase',
      name: 'Stop vehicle',
    });

    const projection = adapter.project('containment');
    expect(projection.nodes[`sysml:element:${testCaseResult.selectedIds![0]}`]?.kind).toBe('testCase');
    expect(projection.nodes[`sysml:element:${useCaseResult.selectedIds![0]}`]?.kind).toBe('useCase');
  });

  it('persists distinct standard, full, proxy, and legacy flow port kinds', () => {
    const harness = createTestHarness();
    const owner: BlockDefinition = {
      id: 'port-owner', name: 'PortOwner', kind: 'block', namespace: [], ownerId: 'model',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    const interfaceType: InterfaceDefinition = {
      id: 'if-control', name: 'ControlIF', kind: 'interface', namespace: [], ownerId: 'model', features: [],
    };
    harness.executeCommand({ type: 'createElement', element: owner });
    harness.executeCommand({ type: 'createElement', element: interfaceType });
    const adapter = createSysmlExplorerAdapter(harness);

    for (const [elementKind, name] of [
      ['Port', 'standardPort'],
      ['fullPort', 'fullPort'],
      ['proxyPort', 'proxyPort'],
      ['flowPort', 'flowPort'],
    ] as const) {
      const result = adapter.execute({ type: 'createElement', ownerId: owner.id, elementKind, name,
        typeId: elementKind === 'proxyPort' ? interfaceType.id : elementKind === 'Port' ? undefined : owner.id });
      expect(result.committed, `${elementKind} should commit`).toBe(true);
    }

    expect(harness.state.repository.definitions[owner.id]).toMatchObject({
      ports: [
        expect.objectContaining({ name: 'standardPort', kind: 'standard' }),
        expect.objectContaining({ name: 'fullPort', kind: 'full' }),
        expect.objectContaining({ name: 'proxyPort', kind: 'proxy', typeId: interfaceType.id }),
        expect.objectContaining({ name: 'flowPort', kind: 'flow' }),
      ],
    });
  });

  it('commits every enabled repository creation capability exposed by the tree', () => {
    const harness = createTestHarness();
    const owner: BlockDefinition = {
      id: 'capability-owner', name: 'CapabilityOwner', kind: 'block', namespace: [], ownerId: 'model',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    const type: BlockDefinition = {
      id: 'capability-type', name: 'CapabilityType', kind: 'block', namespace: [], ownerId: 'model',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    const interfaceType: InterfaceDefinition = {
      id: 'capability-if', name: 'CapabilityIF', kind: 'interface', namespace: [], ownerId: 'model', features: [],
    };
    harness.executeCommand({ type: 'createElement', element: owner });
    harness.executeCommand({ type: 'createElement', element: type });
    harness.executeCommand({ type: 'createElement', element: interfaceType });
    harness.executeCommand({ type: 'createElement', element: { id: 'capability-value', name: 'Voltage', kind: 'valueType', namespace: [], ownerId: 'model' } });
    harness.executeCommand({ type: 'createElement', element: { id: 'capability-constraint', name: 'Ohm', kind: 'constraintBlock', namespace: [], ownerId: 'model', parameters: [], constraints: [] } });
    const adapter = createSysmlExplorerAdapter(harness);

    for (const ownerId of ['model', owner.id]) {
      const capabilities = adapter.capabilities([ownerId], undefined, { includeAllTypes: true })
        .filter(capability => capability.enabled)
        .filter(capability => capability.kind === 'createElement' || capability.kind === 'createOwnedFeature');

      for (const capability of capabilities) {
        const result = adapter.execute({
          type: 'createElement',
          ownerId,
          elementKind: capability.elementKind!,
          name: `Created ${capability.elementKind}`,
          typeId: ['ProxyPort', 'proxyPort'].includes(capability.elementKind ?? '') ? interfaceType.id
            : ['ValueProperty', 'valueProperty'].includes(capability.elementKind ?? '') ? 'capability-value'
              : ['ConstraintProperty', 'constraintProperty'].includes(capability.elementKind ?? '') ? 'capability-constraint'
              : ['PartProperty', 'part', 'sharedPart', 'ReferenceProperty', 'reference', 'FullPort', 'fullPort', 'FlowPort', 'flowPort'].includes(capability.elementKind ?? '') ? type.id : undefined,
        });
        expect(result.committed, `${ownerId}:${capability.elementKind} should commit ${JSON.stringify(result)}`).toBe(true);
      }
    }
  });

  it('filters relationship targets by canonical policy', () => {
    const harness = createTestHarness();
    const req: RequirementDefinition = {
      id: 'req-1',
      name: 'Requirement1',
      kind: 'requirement',
      namespace: [],
      requirementId: 'REQ-1',
      text: 'Must work',
      status: 'approved',
      version: '1',
      priority: 'high',
      risk: 'medium',
    };
    const blk: BlockDefinition = {
      id: 'block-1',
      name: 'Block1',
      kind: 'block',
      namespace: [],
      ownerId: 'model',
      isAbstract: false,
      isLeaf: false,
      properties: [],
      ports: [],
      operations: [],
      constraints: [],
    };
    const req2: RequirementDefinition = {
      id: 'req-2',
      name: 'Requirement2',
      kind: 'requirement',
      namespace: [],
      requirementId: 'REQ-2',
      text: 'Must be safe',
      status: 'approved',
      version: '1',
      priority: 'high',
      risk: 'critical',
    };
    harness.executeCommand({ type: 'createElement', element: req });
    harness.executeCommand({ type: 'createElement', element: blk });
    harness.executeCommand({ type: 'createElement', element: req2 });

    const adapter = createSysmlExplorerAdapter(harness);
    const targets = adapter.relationshipTargets('req-1', 'satisfy', 'incoming');
    expect(targets.map(node => node.kind)).toContain('block');
    expect(targets.map(node => node.kind)).not.toContain('requirement');
  });

  it('offers allocate targets for a part-usage source id', () => {
    const harness = createTestHarness();
    const vehicle: BlockDefinition = {
      id: 'vehicle', name: 'Vehicle', kind: 'block', namespace: [], ownerId: 'model',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    const battery: BlockDefinition = {
      id: 'battery', name: 'Battery', kind: 'block', namespace: [], ownerId: 'model',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    harness.executeCommand({ type: 'createElement', element: vehicle });
    harness.executeCommand({ type: 'createElement', element: battery });
    harness.state.repository.usages['usage-motor'] = {
      id: 'usage-motor', kind: 'part', name: 'motor', ownerId: 'vehicle', typeId: 'vehicle',
      aggregation: 'composite', multiplicity: { lower: 1, upper: 1, ordered: false, unique: true },
    };

    const adapter = createSysmlExplorerAdapter(harness);
    const targets = adapter.relationshipTargets('usage-motor', 'allocation', 'outgoing');
    expect(targets.map(node => node.semanticId)).toContain('battery');
    const satisfyTargets = adapter.relationshipTargets('usage-motor', 'satisfy', 'outgoing');
    expect(Array.isArray(satisfyTargets)).toBe(true);
  });

  it('projects canonical containment tree with packages and blocks', () => {
    const harness = createTestHarness();
    const blk: BlockDefinition = {
      id: 'block-1',
      name: 'AlphaBlock',
      kind: 'block',
      namespace: [],
      ownerId: 'model',
      isAbstract: false,
      isLeaf: false,
      properties: [],
      ports: [],
      operations: [],
      constraints: [],
    };
    harness.executeCommand({ type: 'createElement', element: blk });

    const adapter = createSysmlExplorerAdapter(harness);
    const projection = adapter.project('containment');
    expect(projection.roots).toContain('sysml:element:model');
    expect(projection.nodes['sysml:element:model']).toBeDefined();
    expect(projection.nodes['sysml:element:block-1']).toBeDefined();
    expect(projection.nodes['sysml:element:block-1'].label).toBe('AlphaBlock');
  });

  it('fails part creation when no block type is available', () => {
    const harness = createTestHarness();
    // Harness has no blocks in definitions
    const adapter = createSysmlExplorerAdapter(harness);
    const preflight = adapter.preflight({
      type: 'createElement',
      ownerId: 'model',
      elementKind: 'part',
    });
    // part cannot be created under model anyway, but under a block if no block exists:
    expect(preflight.diagnostics.length).toBeGreaterThan(0);

    const execResult = adapter.execute({
      type: 'createElement',
      ownerId: 'model',
      elementKind: 'part',
    });
    expect(execResult.committed).toBe(false);
  });

  it('creates a diagram without creating semantic elements or presentations', () => {
    const harness = createTestHarness();
    const adapter = createSysmlExplorerAdapter(harness);
    const result = adapter.execute({
      type: 'createDiagram',
      ownerId: 'model',
      diagramKind: 'bdd',
      name: 'Main BDD',
    });
    expect(result.committed).toBe(true);
    const diagId = result.selectedIds?.[0]!;
    expect(harness.state.repository.diagrams[diagId]).toBeDefined();
    expect(harness.state.repository.diagrams[diagId].name).toBe('Main BDD');
    // Does not create diagram presentations or semantic blocks
    expect(harness.state.diagramPresentations?.[diagId]?.elementIds ?? []).toEqual([]);
    expect(Object.keys(harness.state.repository.definitions)).toHaveLength(0);
  });

  it('creates a repository-backed Package Diagram under Model', () => {
    const harness = createTestHarness();
    const adapter = createSysmlExplorerAdapter(harness);
    const result = adapter.execute({ type: 'createDiagram', ownerId: 'model', diagramKind: 'package', name: 'Package Map' });
    expect(result.committed).toBe(true);
    const id = result.selectedIds?.[0]!;
    expect(harness.state.repository.diagrams[id]).toMatchObject({ id, diagramKind: 'package', ownerId: 'model', name: 'Package Map' });
    expect(harness.state.diagramPresentations?.[id]?.elementIds).toEqual([]);
  });

  it('offers and creates a repository-backed Use Case Diagram under Model, Package and Block owners (UML Classifier::ownedUseCase)', () => {
    const harness = createTestHarness();
    const adapter = createSysmlExplorerAdapter(harness);
    expect(adapter.capabilities(['model'])).toContainEqual(expect.objectContaining({ kind: 'createDiagram', elementKind: 'useCase' }));
    const packageId = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'package', name: 'Flight' }).selectedIds![0];
    expect(adapter.capabilities([packageId])).toContainEqual(expect.objectContaining({ kind: 'createDiagram', elementKind: 'useCase' }));
    const blockId = adapter.execute({ type: 'createElement', ownerId: packageId, elementKind: 'block', name: 'Aircraft' }).selectedIds![0];
    expect(adapter.capabilities([blockId]).some(c => c.kind === 'createDiagram' && c.elementKind === 'useCase')).toBe(true);

    const result = adapter.execute({ type: 'createDiagram', ownerId: packageId, diagramKind: 'useCase', name: 'Flight use cases' });
    expect(result.committed).toBe(true);
    const id = result.selectedIds![0];
    expect(harness.state.repository.diagrams[id]).toMatchObject({ id, diagramKind: 'useCase', ownerId: packageId, name: 'Flight use cases' });

    const blockOwned = adapter.execute({ type: 'createDiagram', ownerId: blockId, diagramKind: 'useCase' });
    expect(blockOwned.committed).toBe(true);
    const requirementId = adapter.execute({ type: 'createElement', ownerId: packageId, elementKind: 'requirement', name: 'R' }).selectedIds![0];
    expect(adapter.execute({ type: 'createDiagram', ownerId: requirementId, diagramKind: 'useCase' }).committed).toBe(false);
  });

  it('offers Show Contents for a Package on a Package Diagram and presents owned members', () => {
    const harness = createTestHarness();
    const adapter = createSysmlExplorerAdapter(harness);
    const packageId = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'package', name: 'Vehicle' }).selectedIds![0];
    const blockId = adapter.execute({ type: 'createElement', ownerId: packageId, elementKind: 'block', name: 'Motor' }).selectedIds![0];
    const diagramId = adapter.execute({ type: 'createDiagram', ownerId: packageId, diagramKind: 'package', name: 'Structure' }).selectedIds![0];
    expect(adapter.capabilities([packageId], diagramId)).toContainEqual(expect.objectContaining({ kind: 'showPackageContents', enabled: true }));
    const result = adapter.execute({ type: 'showPackageContents', diagramId, packageId, mode: 'direct' });
    expect(result.committed).toBe(true);
    expect(harness.state.diagramPresentations?.[diagramId].elementIds).toContain(blockId);
    expect(harness.state.repository.definitions[blockId].ownerId).toBe(packageId);
  });

  it('moves an element atomically to another owner', () => {
    const harness = createTestHarness();
    const adapter = createSysmlExplorerAdapter(harness);
    // Create package
    const pkgRes = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'package', name: 'Powertrain' });
    const pkgId = pkgRes.selectedIds?.[0]!;
    // Create block under model
    const blkRes = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'block', name: 'Motor' });
    const blkId = blkRes.selectedIds?.[0]!;

    expect(harness.state.repository.definitions[blkId].ownerId).toBe('model');

    // Move block to package
    const moveRes = adapter.execute({ type: 'move', elementIds: [blkId], targetOwnerId: pkgId });
    expect(moveRes.committed).toBe(true);
    expect(harness.state.repository.definitions[blkId].ownerId).toBe(pkgId);
  });

  it('rejects adding to diagram if presentation already exists', () => {
    const harness = createTestHarness();
    harness.state.diagramPresentations = {
      'bdd-1': { elementIds: ['block-1'], presentations: {} },
    };
    const adapter = createSysmlExplorerAdapter(harness);
    const pre = adapter.preflight({
      type: 'addToDiagram',
      diagramId: 'bdd-1',
      elementIds: ['block-1'],
    });
    expect(pre.diagnostics[0]?.code).toBe('PRESENTATION_ALREADY_EXISTS');
  });

  it('executes every enabled editing capability or returns a diagnostic', () => {
    const harness = createTestHarness();
    const adapter = createSysmlExplorerAdapter(harness);
    const blk = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'block', name: 'TestBlock' });
    const blockId = blk.selectedIds?.[0]!;
    harness.state.diagramPresentations = {
      requirements: { elementIds: [blockId], presentations: {} },
    };

    const commands: ModelExplorerCommand[] = [
      { type: 'copy', elementIds: [blockId] },
      { type: 'duplicate', elementIds: [blockId], targetOwnerId: 'model' },
      { type: 'removeFromDiagram', elementIds: [blockId], diagramId: 'requirements' },
      { type: 'delete', elementIds: [blockId] },
    ];
    for (const command of commands) {
      const result = adapter.execute(command);
      expect(result.committed || result.diagnostics.length > 0 || result.clipboard).toBeTruthy();
    }
  });

  it('returns material gateway impact when deleting a Block with owned features and presentations', () => {
    const repository = createEmptyRepository();
    const vehicle: BlockDefinition = {
      id: 'block-vehicle', name: 'Vehicle', kind: 'block', namespace: [], ownerId: 'model',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    const motor: BlockDefinition = {
      id: 'block-motor', name: 'Motor', kind: 'block', namespace: [], ownerId: 'model',
      isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [],
    };
    const leftMotor: PartUsage = {
      id: 'part-left-motor', name: 'leftMotor', kind: 'part', ownerId: motor.id, typeId: vehicle.id,
      aggregation: 'composite', multiplicity: { lower: 1, upper: 1, ordered: false, unique: true },
    };
    const requirement: RequirementDefinition = {
      id: 'req-001', name: 'REQ-001', kind: 'requirement', namespace: [], requirementId: 'REQ-001',
      text: 'Motor shall run', status: 'approved', version: '1', priority: 'high', risk: 'medium',
    };
    const satisfy: SysmlRelationship = {
      id: 'satisfy-motor-req', kind: 'satisfy', sourceId: motor.id, targetId: requirement.id,
    };
    repository.definitions[vehicle.id] = vehicle;
    repository.definitions[motor.id] = motor;
    repository.usages[leftMotor.id] = leftMotor;
    repository.requirements[requirement.id] = requirement;
    repository.relationships[satisfy.id] = satisfy;
    const initial = createSysmlGatewayState(repository, {
      [motor.id]: { x: 10, y: 20 },
      [leftMotor.id]: { x: 30, y: 40 },
    }, {
      bdd: { elementIds: [vehicle.id, motor.id, leftMotor.id] },
      requirements: { elementIds: [motor.id, requirement.id, satisfy.id] },
    });
    const harness = createTestHarness(initial);
    const adapter = createSysmlExplorerAdapter(harness);

    const result = adapter.execute({ type: 'delete', elementIds: [motor.id] });

    expect(result.committed).toBe(false);
    expect(result.impact).toMatchObject({
      descendants: [leftMotor.id],
      relationships: [satisfy.id],
      presentations: expect.arrayContaining([`bdd:${motor.id}`, `bdd:${leftMotor.id}`, `requirements:${motor.id}`, `requirements:${satisfy.id}`]),
    });
    expect(result.impact?.invalidated).toEqual([]);
    expect(result.impactHash).toEqual(expect.any(String));
  });

  it('lists the Part Properties and Ports deleted with a Block in the delete confirmation (Cameo)', () => {
    const repository = createEmptyRepository();
    repository.definitions.vehicle = {
      id: 'vehicle', name: 'Vehicle', kind: 'block', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false,
      properties: [{ id: 'vehicle-prop1', name: 'prop1', kind: 'part', multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } }],
      ports: [{ id: 'vehicle-p1', name: 'p1', kind: 'standard', direction: 'inout', isConjugated: false, multiplicity: { lower: 1, upper: 1, ordered: false, unique: true } }],
      operations: [], constraints: [],
    } as any;
    repository.requirements.req = {
      id: 'req', name: 'Req', kind: 'requirement', namespace: [], ownerId: 'model', requirementId: 'REQ-1', text: 't', status: 'draft', version: '1.0',
    } as RequirementDefinition;
    repository.relationships.sat = { id: 'sat', kind: 'satisfy', sourceId: 'vehicle', targetId: 'req' } as SysmlRelationship;
    const adapter = createSysmlExplorerAdapter(createTestHarness(createSysmlGatewayState(repository)));

    const result = adapter.execute({ type: 'delete', elementIds: ['vehicle'] });

    expect(result.committed).toBe(false);
    expect(result.impact?.descendants).toEqual(['vehicle-p1', 'vehicle-prop1']);
    expect(result.impact?.relationships).toEqual(['sat']);
  });

  it('copies and pastes a Block with owned PartProperty, preserving internal references', () => {
    const harness = createTestHarness();
    const adapter = createSysmlExplorerAdapter(harness);
    const blkRes = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'block', name: 'Car' });
    const blockId = blkRes.selectedIds?.[0]!;
    const wheelRes = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'block', name: 'Wheel' });
    const wheelId = wheelRes.selectedIds?.[0]!;
    const partRes = adapter.execute({ type: 'createElement', ownerId: blockId, elementKind: 'part', name: 'leftWheel', typeId: wheelId });
    const partId = partRes.selectedIds?.[0]!;

    const copyRes = adapter.execute({ type: 'copy', elementIds: [blockId] });
    expect(copyRes.clipboard).toBeDefined();
    expect(copyRes.clipboard!.rootIds).toEqual([blockId]);
    expect(Object.keys(copyRes.clipboard!.snapshots)).toContain(blockId);
    // The part travels inside the Block snapshot as its property.
    expect((copyRes.clipboard!.snapshots[blockId] as BlockDefinition).properties.map(property => property.id)).toContain(partId);

    const pasteRes = adapter.execute({
      type: 'paste',
      payload: copyRes.clipboard!,
      targetOwnerId: 'model',
      mode: 'copy',
    });
    expect(pasteRes.committed).toBe(true);
    const newBlockId = pasteRes.selectedIds?.[0]!;
    expect(newBlockId).not.toBe(blockId);
    const newBlock = harness.state.repository.definitions[newBlockId];
    expect(newBlock).toBeDefined();

    // Check remapped part: a new property id on the new Block, same type, and no usage record.
    const pastedPart = (newBlock as BlockDefinition).properties.find(property => property.name === 'leftWheel');
    expect(pastedPart).toBeDefined();
    expect(pastedPart!.id).not.toBe(partId);
    expect(pastedPart!.typeId).toBe(wheelId);
    expect(harness.state.repository.usages).toEqual({});
  });

  it('guarantees tree and canvas commands produce equivalent Port semantic definitions', () => {
    const harness = createTestHarness();
    const adapter = createSysmlExplorerAdapter(harness);

    const ownerRes = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'block', name: 'Robot' });
    const ownerId = ownerRes.selectedIds![0];
    const typeBlockRes = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'block', name: 'Actuator' });
    const typeBlockId = typeBlockRes.selectedIds![0];
    const ifaceRes = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'interface', name: 'IControl' });
    const ifaceId = ifaceRes.selectedIds![0];

    const testCases: Array<{
      explorerKind: string;
      canonicalKind: CanonicalPortKind;
      typeId?: string;
      expectedKind: string;
      expectedStereotypes: string[];
    }> = [
      {
        explorerKind: 'Port',
        canonicalKind: 'umlPort',
        typeId: undefined,
        expectedKind: 'standard',
        expectedStereotypes: [],
      },
      {
        explorerKind: 'proxyPort',
        canonicalKind: 'proxyPort',
        typeId: ifaceId,
        expectedKind: 'proxy',
        expectedStereotypes: ['ProxyPort'],
      },
      {
        explorerKind: 'fullPort',
        canonicalKind: 'fullPort',
        typeId: typeBlockId,
        expectedKind: 'full',
        expectedStereotypes: ['FullPort'],
      },
      {
        explorerKind: 'flowPort',
        canonicalKind: 'flowPort',
        typeId: typeBlockId,
        expectedKind: 'flow',
        expectedStereotypes: ['FlowPort'],
      },
    ];

    for (const tc of testCases) {
      // Tree execution with selected type
      const treeRes = adapter.execute({
        type: 'createElement',
        ownerId,
        elementKind: tc.explorerKind,
        name: `tree_${tc.explorerKind}`,
        ...({ typeId: tc.typeId } as any),
      });
      expect(treeRes.committed).toBe(true);

      // Canvas command builder execution
      const canvasPlan = buildCreateOwnedPortCommand(harness.state.repository, {
        ownerBlockId: ownerId,
        portKind: tc.canonicalKind,
        name: `canvas_${tc.canonicalKind}`,
        typeId: tc.typeId,
      });
      expect(canvasPlan.ok).toBe(true);
      const canvasRes = harness.executeCommand(canvasPlan.command as any);
      expect(canvasRes.committed).toBe(true);

      const block = harness.state.repository.definitions[ownerId] as BlockDefinition;
      const treePort = block.ports?.find(p => p.name === `tree_${tc.explorerKind}`);
      const canvasPort = block.ports?.find(p => p.name === `canvas_${tc.canonicalKind}`);

      expect(treePort).toBeDefined();
      expect(canvasPort).toBeDefined();
      expect(treePort?.kind).toBe(tc.expectedKind);
      expect(canvasPort?.kind).toBe(tc.expectedKind);
      expect(treePort?.portKind).toBe(tc.canonicalKind);
      expect(canvasPort?.portKind).toBe(tc.canonicalKind);
      expect(treePort?.typeId).toBe(tc.typeId || '');
      expect(canvasPort?.typeId).toBe(tc.typeId || '');
      expect(treePort?.appliedStereotypeIds).toEqual(tc.expectedStereotypes);
      expect(canvasPort?.appliedStereotypeIds).toEqual(tc.expectedStereotypes);
    }
  });

  it('creates TestCase from tree and adds to Requirement Diagram with matching counts and no Block surrogate', () => {
    const harness = createTestHarness();
    const adapter = createSysmlExplorerAdapter(harness);

    harness.state.diagramPresentations = {
      requirements: { elementIds: [], presentations: {} },
    };

    // 1. Create TestCase from tree
    const createRes = adapter.execute({
      type: 'createElement',
      ownerId: 'model',
      elementKind: 'testCase',
      name: 'TC_Safety_Check',
    });
    expect(createRes.committed).toBe(true);

    const tc = Object.values(harness.state.repository.verificationCases).find(v => v.name === 'TC_Safety_Check');
    expect(tc).toBeDefined();
    expect(Object.keys(harness.state.repository.verificationCases)).toHaveLength(1);

    // Assert no surrogate Block in definitions
    expect(harness.state.repository.definitions[tc!.id]).toBeUndefined();
    expect(Object.keys(harness.state.repository.definitions)).toHaveLength(0);

    // 2. Add to Requirement diagram
    const addRes = adapter.execute({
      type: 'addToDiagram',
      diagramId: 'requirements',
      elementIds: [tc!.id],
    });
    expect(addRes.committed).toBe(true);
    expect(harness.state.diagramPresentations.requirements.elementIds).toContain(tc!.id);

    // 3. Verify projection in view
    const view = projectLegacyDiagram(
      harness.state.repository,
      harness.state.coordinates,
      harness.state.diagramPresentations,
      'requirements',
    );
    const projectedBlock = view.blocks.find(b => b.id === tc!.id);
    expect(projectedBlock).toBeDefined();
    expect(projectedBlock?.stereotype).toBe('testCase');

    // 4. Remove from diagram preserves TestCase in repository
    const removeRes = adapter.execute({
      type: 'removeFromDiagram',
      diagramId: 'requirements',
      elementIds: [tc!.id],
    });
    expect(removeRes.committed).toBe(true);
    expect(harness.state.diagramPresentations.requirements.elementIds).not.toContain(tc!.id);
    expect(harness.state.repository.verificationCases[tc!.id]).toBeDefined();
  });

  it('adds Blocks and TestCases to a concrete owned Requirements diagram', () => {
    const harness = createTestHarness();
    harness.state.repository.diagrams['req-owned'] = {
      id: 'req-owned', kind: 'diagram', diagramKind: 'requirements',
      name: 'Owned Requirements', namespace: ['model'], ownerId: 'model',
    };
    harness.state.diagramPresentations = {
      'req-owned': { elementIds: [], presentations: {} },
    };
    const adapter = createSysmlExplorerAdapter(harness);
    const blockId = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'block', name: 'Controller' }).selectedIds![0];
    const testCaseId = adapter.execute({ type: 'createElement', ownerId: 'model', elementKind: 'testCase', name: 'Controller verification' }).selectedIds![0];

    expect(adapter.capabilities([blockId], 'req-owned')).toContainEqual(expect.objectContaining({ kind: 'addToDiagram', enabled: true }));
    expect(adapter.capabilities([testCaseId], 'req-owned')).toContainEqual(expect.objectContaining({ kind: 'addToDiagram', enabled: true }));

    expect(adapter.execute({ type: 'addToDiagram', diagramId: 'req-owned', elementIds: [blockId, testCaseId] }).committed).toBe(true);
    expect(harness.state.diagramPresentations['req-owned'].elementIds).toEqual(expect.arrayContaining([blockId, testCaseId]));
  });

  it('dispatches createOwnedFeature for Part and Value Property creation with selected existing types', () => {
    const harness = createTestHarness();
    const block: BlockDefinition = {
      id: 'block-1',
      name: 'Block1',
      kind: 'block',
      namespace: [],
      ownerId: 'model',
      isAbstract: false,
      isLeaf: false,
      properties: [],
      ports: [],
      operations: [],
      constraints: [],
    };
    const engine: BlockDefinition = {
      id: 'block-engine',
      name: 'Engine',
      kind: 'block',
      namespace: [],
      ownerId: 'model',
      isAbstract: false,
      isLeaf: false,
      properties: [],
      ports: [],
      operations: [],
      constraints: [],
    };
    const voltage = {
      id: 'type-voltage',
      name: 'Voltage',
      kind: 'valueType' as const,
      namespace: [],
      unit: 'V',
    };
    harness.executeCommand({ type: 'createElement', element: block });
    harness.executeCommand({ type: 'createElement', element: engine });
    harness.executeCommand({ type: 'createElement', element: voltage });

    const adapter = createSysmlExplorerAdapter(harness);
    const spy = vi.spyOn(harness, 'executeCommand');

    // 1. Create Part Property
    const partResult = adapter.execute({
      type: 'createElement',
      ownerId: 'block-1',
      elementKind: 'part',
      name: 'myEngine',
      typeId: engine.id,
    });
    expect(partResult.committed).toBe(true);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'createOwnedFeature',
        intent: expect.objectContaining({
          featureKind: 'property',
          ownerBlockId: 'block-1',
          propertyKind: 'part',
          typeId: 'block-engine',
        }),
      })
    );

    // 2. Create Value Property
    const valueResult = adapter.execute({
      type: 'createElement',
      ownerId: 'block-1',
      elementKind: 'valueProperty',
      name: 'sensorVoltage',
      typeId: voltage.id,
    });
    expect(valueResult.committed).toBe(true);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'createOwnedFeature',
        intent: expect.objectContaining({
          featureKind: 'property',
          ownerBlockId: 'block-1',
          propertyKind: 'value',
          typeId: 'type-voltage',
        }),
      })
    );
  });

  it('returns TYPE_NOT_FOUND and does not commit when an explicit property type does not exist', () => {
    const harness = createTestHarness();
    const block: BlockDefinition = {
      id: 'block-isolated',
      name: 'IsolatedBlock',
      kind: 'block',
      namespace: [],
      ownerId: 'model',
      isAbstract: false,
      isLeaf: false,
      properties: [],
      ports: [],
      operations: [],
      constraints: [],
    };
    harness.executeCommand({ type: 'createElement', element: block });

    const adapter = createSysmlExplorerAdapter(harness);

    // Part property creation with non-existent typeId
    const partResult = adapter.execute({
      type: 'createElement',
      ownerId: 'block-isolated',
      elementKind: 'part',
      name: 'noTypePart',
      typeId: 'non-existent-type',
    } as any);

    expect(partResult.committed).toBe(false);
    expect(partResult.diagnostics.some(d => d.code === 'TYPE_NOT_FOUND')).toBe(true);
    expect((harness.state.repository.definitions['block-isolated'] as BlockDefinition).properties).toHaveLength(0);
  });

  it('dispatches createOwnedFeature with the selected owner for every port kind', () => {
    const harness = createTestHarness();
    const block: BlockDefinition = {
      id: 'block-owner',
      name: 'VehicleBlock',
      kind: 'block',
      namespace: [],
      ownerId: 'model',
      isAbstract: false,
      isLeaf: false,
      properties: [],
      ports: [],
      operations: [],
      constraints: [],
    };
    harness.executeCommand({ type: 'createElement', element: block });

    const adapter = createSysmlExplorerAdapter(harness);
    const spy = vi.spyOn(harness, 'executeCommand');

    // 1. Standard UML port creates directly with selected owner
    const standardResult = adapter.execute({
      type: 'createElement',
      ownerId: 'block-owner',
      elementKind: 'port',
      name: 'stdPort',
    });
    expect(standardResult.committed).toBe(true);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'createOwnedFeature',
        intent: expect.objectContaining({
          featureKind: 'port',
          ownerBlockId: 'block-owner',
          portKind: 'umlPort',
        }),
      })
    );

    // 2. ProxyPort without typeId is created at once, untyped (validation flags it until typed)
    const proxyResult = adapter.execute({
      type: 'createElement',
      ownerId: 'block-owner',
      elementKind: 'proxyPort',
      name: 'proxyPort1',
    });
    expect(proxyResult.committed).toBe(true);
    expect(proxyResult.typeSelection).toBeUndefined();
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ intent: expect.objectContaining({ portKind: 'proxyPort' }) })
    );
  });

  it('offers Package Diagram only on Model and Package owners', () => {
    const repository = {
      ...createEmptyRepository(),
      packages: {
        'pkg-1': { id: 'pkg-1', name: 'Powertrain', kind: 'package', ownerId: 'model', namespace: [] },
      },
      definitions: {
        'block-1': { id: 'block-1', name: 'Motor', kind: 'block', ownerId: 'pkg-1', namespace: [], isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [] },
      },
    };
    expect(diagramKindsFor(repository, 'model')).toContain('package');
    expect(diagramKindsFor(repository, 'pkg-1')).toContain('package');
    expect(diagramKindsFor(repository, 'block-1')).not.toContain('package');
  });

  it('creates and opens the exact repository diagram', () => {
    const harness = createTestHarness();
    harness.executeCommand({
      type: 'createElement',
      element: { id: 'pkg-1', name: 'Architecture', kind: 'package', ownerId: 'model', namespace: [] },
    });
    const adapter = createSysmlExplorerAdapter(harness);
    const initial = createInitialNavigationState();
    const result = adapter.execute({ type: 'createDiagram', ownerId: 'pkg-1', diagramKind: 'package', name: 'Interfaces' });
    expect(result.committed).toBe(true);
    expect(harness.state.repository.diagrams[result.selectedIds![0]]).toMatchObject({ ownerId: 'pkg-1', diagramKind: 'package' });
    expect(openExactDiagram(initial, result.selectedIds![0], harness.state.repository).activeDiagramId)
      .toBe(result.selectedIds![0]);
  });
});
