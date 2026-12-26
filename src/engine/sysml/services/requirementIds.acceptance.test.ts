/**
 * Acceptance tests (planner-owned): a new requirement gets the next unused requirement Id of its model.
 *
 * SysML 1.6 §16.3.2.4: a requirement has an id; validation warns when two requirements share one. The Id used to
 * be a random number from 100 to 999 (or the last four digits of the clock), so new requirements could collide.
 */
import { describe, expect, it } from 'vitest';
import { collectRequirementIds, nextRequirementId } from './requirementIds';
import { createSemanticElement } from './elementFactory';
import { createEmptyRepository, type RequirementDefinition, type SysmlRepository } from '../model';
import { addSemanticElementV4, createEmptyRepositoryV4, type Requirement } from '../domain';
import { validateSysmlRepository } from '../validation';
import { buildDiagramCreationCommand } from '../../../services/sysmlDiagramCreation';
import { createSysmlGatewayState, executeSysmlCommand, type SysmlGatewayState } from '../../../services/sysmlCommandGateway';
import { createSysmlExplorerAdapter } from '../../../features/modelExplorer/adapters/sysmlExplorerAdapter';
import { createModelExplorerCommandBus } from '../../../features/modelExplorer/modelExplorerCommandBus';
import { planContextualCreation } from '../../../features/sysml/contextualCreation';

const requirement = (id: string, requirementId: string): RequirementDefinition => ({
  id, requirementId, name: id, text: 't', status: 'draft', version: '1.0', kind: 'requirement', ownerId: 'model', namespace: [],
});
const repoWith = (...ids: string[]): SysmlRepository => ({
  ...createEmptyRepository(),
  requirements: Object.fromEntries(ids.map((rid, i) => [`r${i}`, requirement(`r${i}`, rid)])),
});

describe('nextRequirementId', () => {
  it.each([
    ['an empty model starts at 001', [], 'REQ-001'],
    ['one above the highest number', ['REQ-001', 'REQ-007', 'REQ-003'], 'REQ-008'],
    ['a gap is not filled, so a deleted Id is not given to another requirement', ['REQ-001', 'REQ-003'], 'REQ-004'],
    ['keeps the width the model uses', ['REQ-00041'], 'REQ-00042'],
    ['keeps unpadded numbers unpadded', ['REQ-1', 'REQ-2'], 'REQ-3'],
    ['grows past the width', ['REQ-999'], 'REQ-1000'],
    ['ignores case and spaces, as validation does', [' req-012 '], 'REQ-013'],
    ['ignores other schemes and hierarchical ids', ['SYS-900', 'REQ-4.2', 'REQ-PWR-500', '', 'REQ-005'], 'REQ-006'],
    ['only other schemes: starts at 001', ['SYS-900', '4.2'], 'REQ-001'],
    ['does not lose precision on very long numbers', ['REQ-90071992547409930001'], 'REQ-90071992547409930002'],
  ])('%s', (_name, ids, expected) => {
    expect(nextRequirementId(ids)).toBe(expected);
  });

  it('never returns an Id already in use, over a long run of creations', () => {
    const ids: string[] = ['REQ-009', 'REQ-9'];
    for (let i = 0; i < 1500; i++) ids.push(nextRequirementId(ids));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('collectRequirementIds', () => {
  it('reads the canonical repository and the V4 repository, and tolerates missing collections', () => {
    expect([...collectRequirementIds(repoWith('REQ-1', 'SYS-2'))].sort()).toEqual(['REQ-1', 'SYS-2']);
    const v4 = createEmptyRepositoryV4();
    addSemanticElementV4(v4, {
      id: 'a', name: 'A', metaclass: 'Requirement', namespace: [], ownerId: 'pkg-root', requirementId: 'REQ-010',
      text: 't', status: 'draft', version: '1.0',
    } as Requirement);
    expect([...collectRequirementIds(v4)]).toEqual(['REQ-010']);
    expect([...collectRequirementIds({} as never)]).toEqual([]);
  });
});

describe('createSemanticElement', () => {
  it('numbers a requirement after those of the repository it is given', () => {
    const made = createSemanticElement({ metaclass: 'Requirement', ownerId: 'model' }, repoWith('REQ-041'));
    expect(made.ok && (made.element as Requirement).requirementId).toBe('REQ-042');
  });
  it('keeps an Id the caller chose', () => {
    const made = createSemanticElement({ metaclass: 'Requirement', ownerId: 'model', requirementId: 'SYS-7' }, repoWith('REQ-041'));
    expect(made.ok && (made.element as Requirement).requirementId).toBe('SYS-7');
  });
});

// ---------------------------------------------------------------------------
// Every way the app creates a requirement.
// ---------------------------------------------------------------------------

function harness(repository: SysmlRepository = createEmptyRepository()) {
  let state: SysmlGatewayState = { ...createSysmlGatewayState(), repository };
  const executeCommand = (command: any) => {
    const result = executeSysmlCommand(state, command);
    if (result.committed) {
      state = {
        repository: result.repository, history: result.history, store: result.store, patchHistory: result.patchHistory,
        coordinates: result.coordinates, diagramPresentations: result.diagramPresentations,
        presentationHistory: result.presentationHistory, actionStack: result.actionStack, redoStack: result.redoStack,
      };
    }
    return result;
  };
  return { getState: () => state, executeCommand };
}
const idsOf = (h: ReturnType<typeof harness>) => Object.values(h.getState().repository.requirements).map(r => r.requirementId);

const ways: Record<string, (h: ReturnType<typeof harness>) => void> = {
  'model tree': h => {
    const bus = createModelExplorerCommandBus(createSysmlExplorerAdapter(h));
    expect(bus.dispatch({ type: 'createElement', ownerId: 'model', elementKind: 'requirement' } as never).committed).toBe(true);
  },
  'diagram canvas': h => {
    const built = buildDiagramCreationCommand({
      repository: h.getState().repository, kind: 'Requirement', ownerId: 'model', diagramId: 'requirements', position: { x: 0, y: 0 },
    });
    if (!built.ok) throw new Error(built.diagnostic.message);
    expect(h.executeCommand(built.command).committed).toBe(true);
  },
  'contextual creation': h => {
    const plan = planContextualCreation({
      repository: h.getState().repository, source: 'tree', selectedId: 'pkg', intent: { metaclass: 'Requirement' },
    });
    if (plan.kind !== 'command') throw new Error(JSON.stringify(plan));
    expect(h.executeCommand(plan.command).committed).toBe(true);
  },
};
const startRepo = (): SysmlRepository => {
  const repo = repoWith('REQ-019', 'SYS-500');
  repo.packages = { ...repo.packages, pkg: { id: 'pkg', kind: 'package', name: 'Pkg', ownerId: 'model', namespace: [] } as never };
  return repo;
};

describe.each(Object.keys(ways))('creating requirements from the %s', way => {
  it('gives each the next unused Id, leaves existing Ids alone, and validation reports no duplicate', () => {
    const h = harness(startRepo());
    for (let i = 0; i < 60; i++) ways[way](h);
    const ids = idsOf(h);
    expect(ids.slice(0, 2)).toEqual(['REQ-019', 'SYS-500']);
    expect(ids.slice(2).sort()).toEqual(Array.from({ length: 60 }, (_, i) => `REQ-0${20 + i}`));
    expect(validateSysmlRepository(h.getState().repository).diagnostics.map(d => d.code)).not.toContain('DUPLICATE_REQUIREMENT_ID');
  });
});

it('mixing the ways still gives distinct Ids', () => {
  const h = harness(startRepo());
  for (let i = 0; i < 10; i++) for (const way of Object.values(ways)) way(h);
  expect(new Set(idsOf(h)).size).toBe(32);
});

describe('nextRequirementId with the numbering style of another Id', () => {
  it.each([
    ['SYS-7', ['SYS-7', 'REQ-040'], 'SYS-8'],
    ['REQ-4.2', ['REQ-4.2', 'REQ-4.9', 'REQ-5.30'], 'REQ-4.10'],
    ['sys-007', ['SYS-007', 'SYS-012'], 'sys-013'],
    ['A+(1', ['A+(1'], 'A+(2'],
    ['no number: the default style', ['no number: the default style', 'REQ-040'], 'REQ-041'],
  ])('%s', (like, ids, expected) => {
    expect(nextRequirementId(ids, like)).toBe(expected);
  });
});

describe('copying requirements in the model tree', () => {
  const tree = () => {
    const repo = repoWith('REQ-019', 'SYS-7');
    repo.requirements.child = { ...requirement('child', 'REQ-020'), ownerId: 'r0' };
    const h = harness(repo);
    return { h, bus: createModelExplorerCommandBus(createSysmlExplorerAdapter(h)) };
  };
  const noDuplicates = (h: ReturnType<typeof harness>) => {
    expect(new Set(idsOf(h)).size).toBe(idsOf(h).length);
    expect(validateSysmlRepository(h.getState().repository).diagnostics.map(d => d.code)).not.toContain('DUPLICATE_REQUIREMENT_ID');
  };

  it('duplicate: every copy, contained requirements included, gets an unused Id; the originals keep theirs', () => {
    const { h, bus } = tree();
    for (let i = 0; i < 2; i++) {
      expect(bus.dispatch({ type: 'duplicate', elementIds: ['r0', 'r1'], targetOwnerId: 'model' } as never).committed).toBe(true);
    }
    const reqs = h.getState().repository.requirements;
    expect([reqs.r0.requirementId, reqs.r1.requirementId, reqs.child.requirementId]).toEqual(['REQ-019', 'SYS-7', 'REQ-020']);
    expect(idsOf(h).slice().sort()).toEqual(['REQ-019', 'REQ-020', 'REQ-021', 'REQ-022', 'REQ-023', 'REQ-024', 'SYS-7', 'SYS-8', 'SYS-9']);
    noDuplicates(h);
  });

  it('paste twice: every copy gets an unused Id and the clipboard is not changed', () => {
    const { h, bus } = tree();
    const payload = bus.dispatch({ type: 'copy', elementIds: ['r0'] } as never).clipboard!;
    const before = structuredClone(payload);
    for (let i = 0; i < 2; i++) {
      expect(bus.dispatch({ type: 'paste', payload, targetOwnerId: 'model', mode: 'copy' } as never).committed).toBe(true);
    }
    expect(payload).toEqual(before);
    expect(idsOf(h)).toHaveLength(7);
    noDuplicates(h);
  });

  it('paste keeps an Id that the model does not use', () => {
    const { bus } = tree();
    const payload = bus.dispatch({ type: 'copy', elementIds: ['r1'] } as never).clipboard!;
    const other = harness();
    const otherBus = createModelExplorerCommandBus(createSysmlExplorerAdapter(other));
    expect(otherBus.dispatch({ type: 'paste', payload, targetOwnerId: 'model', mode: 'copy' } as never).committed).toBe(true);
    expect(idsOf(other)).toEqual(['SYS-7']);
  });
});
