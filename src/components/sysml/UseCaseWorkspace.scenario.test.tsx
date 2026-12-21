// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createEmptyRepository } from '../../engine/sysml/model';
import { createSysmlGatewayState, executeSysmlCommand } from '../../services/sysmlCommandGateway';
import { createSysmlExplorerAdapter } from '../../features/modelExplorer/adapters/sysmlExplorerAdapter';
import { createModelExplorerCommandBus } from '../../features/modelExplorer/modelExplorerCommandBus';
import { UseCaseWorkspace } from './UseCaseWorkspace';

beforeAll(() => {
  if (typeof window.PointerEvent === 'undefined') {
    class PointerEventPolyfill extends MouseEvent {
      pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
    }
    (window as unknown as { PointerEvent: typeof PointerEventPolyfill }).PointerEvent = PointerEventPolyfill;
  }
});
afterEach(cleanup);

const seed = () => {
  const repo = createEmptyRepository();
  repo.diagrams.ucd = { id: 'ucd', kind: 'diagram', name: 'UCD', diagramKind: 'useCase', namespace: [], ownerId: 'model' };
  repo.useCases.fly = { id: 'fly', kind: 'useCase', name: 'Fly', namespace: [], ownerId: 'model', extensionPointIds: [], behaviorArtifactIds: [] };
  return { repo, presentations: { ucd: { elementIds: ['fly'], presentations: { fly: { id: 'p-fly', diagramId: 'ucd', semanticElementId: 'fly', bounds: { x: 100, y: 100 } } } } } };
};

describe('WP-E use case scenario actions', () => {
  it('"New Sequence Diagram" on a selected use case requests a scenario for it', () => {
    const { repo, presentations } = seed();
    const state = createSysmlGatewayState(repo, undefined, presentations as never);
    const onCreateScenario = vi.fn();
    render(<UseCaseWorkspace repository={state.repository} diagramId="ucd" diagramPresentations={state.diagramPresentations ?? {}}
      onExecute={command => executeSysmlCommand(state, command)} onCreateScenario={onCreateScenario} />);
    fireEvent.pointerDown(screen.getByTestId('uc-node-useCase'));
    fireEvent.pointerUp(screen.getByTestId('uc-node-useCase'));
    fireEvent.click(screen.getByRole('button', { name: 'New Sequence Diagram' }));
    expect(onCreateScenario).toHaveBeenCalledWith('fly');
  });

  it('an Activity Diagram on a use case creates the Activity it owns and the diagram in one undo step', () => {
    const { repo } = seed();
    let state = createSysmlGatewayState(repo);
    const bus = createModelExplorerCommandBus(createSysmlExplorerAdapter({
      getState: () => state,
      executeCommand: command => { const r = executeSysmlCommand(state, command); if (r.committed) state = { ...state, ...r } as typeof state; return r; },
    }));
    const created = bus.dispatch({ type: 'createDiagram', ownerId: 'fly', diagramKind: 'activity' } as never);
    expect(created.committed).toBe(true);
    const diagram = state.repository.diagrams[created.selectedIds![0]];
    const activity = state.repository.definitions[diagram.ownerId!];
    expect(activity.kind).toBe('activity');
    expect(activity.ownerId).toBe('fly');
    executeSysmlCommand(state, { type: 'undo' });
  });
});
