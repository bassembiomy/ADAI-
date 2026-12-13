import { describe, expect, it } from 'vitest';
import { allowedDiagramKinds, SYSML_DIAGRAM_KINDS } from './modelExplorerCapabilities';

/**
 * Acceptance (Opus, 2026-12-13): as in Cameo, a Requirement can own a Requirements diagram (and a requirement
 * table), created from the Model Explorer's New Diagram menu on the Requirement, so that a double-click on the
 * Requirement opens that next layer (SysML 1.6: Requirement extends Class, a Namespace that owns diagrams; the
 * gateway already accepts a Requirement as owner of 'requirements' / 'rtm').
 */
describe('Model Explorer: a Requirement can own a Requirements diagram', () => {
  it('allowedDiagramKinds offers Requirements Diagram and the requirement table on a Requirement, nothing else', () => {
    expect([...allowedDiagramKinds({ metaclass: 'Requirement' } as never)].sort()).toEqual(['requirements', 'rtm']);
  });
  it('the explorer diagram-kind table lists the same for requirement rows', () => {
    expect([...(SYSML_DIAGRAM_KINDS.requirement ?? [])].sort()).toEqual(['requirements', 'rtm']);
  });
  it('Packages and Blocks are unchanged', () => {
    expect(allowedDiagramKinds({ metaclass: 'Package' } as never)).toEqual(['bdd', 'requirements', 'rtm', 'package', 'useCase']);
    expect(allowedDiagramKinds({ metaclass: 'Block' } as never)).toEqual(['ibd', 'parametric', 'bdd', 'stateMachine', 'sequence', 'useCase']);
  });
});
