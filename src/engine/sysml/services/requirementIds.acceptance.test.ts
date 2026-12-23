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
