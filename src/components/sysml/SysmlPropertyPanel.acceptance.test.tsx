// @vitest-environment jsdom
/**
 * Acceptance (Opus, 2026-12-16) — WP-C/WP-B property panel: every field reaches the model and the panel always shows
 * the model (a refused edit snaps back and says why); Block <-> InterfaceBlock is changed from the panel; applied
 * stereotypes and a View's Viewpoint / exposed elements are edited from the panel.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyRepositoryV4 } from '../../engine/sysml/domain';
import { createEmptyRepository } from '../../engine/sysml/model';
import { SysmlPropertyPanel } from './SysmlPropertyPanel';
import { sysmlCommandToEditorCommand } from './sysmlCommandAdapter';

function repoWithBlock() {
  const repo = createEmptyRepositoryV4();
  repo.elements['block-1'] = { id: 'block-1', name: 'Engine', metaclass: 'Block', namespace: [], ownerId: 'pkg-root' };
  return repo;
}

describe('SysmlPropertyPanel acceptance', () => {
  afterEach(cleanup);

  it('a refused edit snaps back to the model value and shows the reason inline', () => {
    const repo = repoWithBlock();
    const onExecuteCommand = vi.fn(() => ({ committed: false, message: 'A Block named Pump already exists.' }));
    render(<SysmlPropertyPanel selection={{ repository: repo, elementId: 'block-1' }} onExecuteCommand={onExecuteCommand} />);
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Pump' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    fireEvent.blur(name);
    expect(onExecuteCommand).toHaveBeenCalledTimes(1);
    expect(name.value).toBe('Engine');
    expect(screen.getByRole('alert').textContent).toContain('A Block named Pump already exists.');
  });

  it('a field validator stops the commit and explains', () => {
    const repo = createEmptyRepositoryV4();
    repo.elements['u-1'] = { id: 'u-1', name: 'metre', metaclass: 'Unit', namespace: [], ownerId: 'pkg-root', symbol: 'm' } as any;
    const onExecuteCommand = vi.fn();
    render(<SysmlPropertyPanel selection={{ repository: repo, elementId: 'u-1' }} onExecuteCommand={onExecuteCommand} />);
    const symbol = screen.getByLabelText('Symbol') as HTMLInputElement;
    fireEvent.change(symbol, { target: { value: '' } });
    fireEvent.blur(symbol);
    expect(onExecuteCommand).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/symbol/i);
  });

  it('the Metaclass of a Block can be changed to InterfaceBlock from the panel', () => {
    const repo = repoWithBlock();
    const onExecuteCommand = vi.fn(() => ({ committed: true }));
    render(<SysmlPropertyPanel selection={{ repository: repo, elementId: 'block-1' }} onExecuteCommand={onExecuteCommand} />);
    const metaclass = screen.getByLabelText('Metaclass') as HTMLSelectElement;
    expect([...metaclass.options].map(o => o.value)).toEqual(expect.arrayContaining(['Block', 'InterfaceBlock']));
    fireEvent.change(metaclass, { target: { value: 'InterfaceBlock' } });
    const command = (onExecuteCommand.mock.calls as unknown as Array<[any]>)[0][0];
    expect(sysmlCommandToEditorCommand(command)).toEqual({ type: 'convertDefinitionKind', elementId: 'block-1', targetKind: 'interface' });
  });

  it('applied stereotypes are listed and set from the panel, filtered by metaclass', () => {
    const repo = repoWithBlock();
    repo.elements['st-hw'] = { id: 'st-hw', name: 'Hardware', metaclass: 'Stereotype', namespace: [], ownerId: 'pkg-root', extendedMetaclasses: ['Block'] } as any;
    repo.elements['st-req'] = { id: 'st-req', name: 'Legal', metaclass: 'Stereotype', namespace: [], ownerId: 'pkg-root', extendedMetaclasses: ['Requirement'] } as any;
    const onExecuteCommand = vi.fn(() => ({ committed: true }));
    render(<SysmlPropertyPanel selection={{ repository: repo, elementId: 'block-1' }} onExecuteCommand={onExecuteCommand} />);
    const field = screen.getByLabelText('Applied stereotypes');
    expect(field.textContent).toContain('Hardware');
    expect(field.textContent).not.toContain('Legal');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hardware' }));
    const command = (onExecuteCommand.mock.calls as unknown as Array<[any]>)[0][0];
    expect(sysmlCommandToEditorCommand(command)).toEqual(expect.objectContaining({ type: 'updateElement', elementId: 'block-1', patch: { appliedStereotypeIds: ['st-hw'] } }));
  });

  it('a View edits its Viewpoint and exposed elements from the panel', () => {
    const repo = createEmptyRepositoryV4();
    repo.elements['vp-1'] = { id: 'vp-1', name: 'Structure', metaclass: 'Viewpoint', namespace: [], ownerId: 'pkg-root', stakeholderIds: [], concernIds: [], purpose: '', languages: [], presentation: [] } as any;
    repo.elements['v-1'] = { id: 'v-1', name: 'Structure view', metaclass: 'View', namespace: [], ownerId: 'pkg-root' } as any;
    repo.elements['pkg-a'] = { id: 'pkg-a', name: 'Architecture', metaclass: 'Package', namespace: [], ownerId: 'pkg-root' } as any;
    const onExecuteCommand = vi.fn(() => ({ committed: true }));
    const canonical = createEmptyRepository();
    canonical.packages['pkg-a'] = { id: 'pkg-a', kind: 'package', name: 'Architecture', namespace: ['model'], ownerId: 'model' };
    render(<SysmlPropertyPanel selection={{ repository: repo, elementId: 'v-1' }} onExecuteCommand={onExecuteCommand} canonicalRepository={canonical} />);
    const viewpoint = screen.getByLabelText('Viewpoint') as HTMLSelectElement;
    expect(viewpoint.disabled).toBe(false);
    fireEvent.change(viewpoint, { target: { value: 'vp-1' } });
    const first = (onExecuteCommand.mock.calls as unknown as Array<[any]>)[0][0];
    expect(sysmlCommandToEditorCommand(first)).toEqual({ type: 'setViewViewpoint', viewId: 'v-1', viewpointId: 'vp-1' });
    // The exposed elements are picked from the whole model in a dialog and applied in one step.
    fireEvent.click(screen.getByRole('button', { name: /Choose exposed elements/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Architecture' }));
    expect(onExecuteCommand).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const second = (onExecuteCommand.mock.calls as unknown as Array<[any]>)[1][0];
    expect(sysmlCommandToEditorCommand(second)).toEqual({ type: 'setViewExposes', viewId: 'v-1', elementIds: ['pkg-a'] });
  });

  it('the root package panel resolves (V4 root id maps to the gateway root on every command)', () => {
    const repo = createEmptyRepositoryV4();
    const onExecuteCommand = vi.fn(() => ({ committed: true }));
    render(<SysmlPropertyPanel selection={{ repository: repo, elementId: 'pkg-root' }} onExecuteCommand={onExecuteCommand} />);
    expect(screen.queryByText('No SysML element selected.')).toBeNull();
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Car' } });
    fireEvent.blur(name);
    const command = (onExecuteCommand.mock.calls as unknown as Array<[any]>)[0][0];
    expect(sysmlCommandToEditorCommand(command)).toEqual(expect.objectContaining({ type: 'updateElement', elementId: 'model' }));
  });
});
