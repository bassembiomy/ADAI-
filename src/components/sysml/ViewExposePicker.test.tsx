// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyRepositoryV4 } from '../../engine/sysml/domain';
import { createEmptyRepository } from '../../engine/sysml/model';
import type { ExposeNode } from '../../engine/sysml/views';
import { ViewExposePicker } from './ViewExposePicker';
import { SysmlPropertyPanel } from './SysmlPropertyPanel';

const tree: ExposeNode[] = [
  { id: 'arch', label: 'Architecture', metaclass: 'package', children: [
    { id: 'pump', label: 'PumpUnit', metaclass: 'block', children: [{ id: 'pump-rate', label: 'rate', metaclass: 'property', children: [] }] },
    { id: 'valve', label: 'ValveUnit', metaclass: 'block', children: [] },
  ] },
  { id: 'r1', label: 'Flow', metaclass: 'requirement', children: [] },
];

describe('ViewExposePicker', () => {
  afterEach(cleanup);

  it('filters the whole model tree, checks elements and applies once with the ids', () => {
    const onApply = vi.fn();
    render(<ViewExposePicker tree={tree} selected={['r1']} onApply={onApply} onCancel={() => undefined} />);
    expect(screen.getByRole('dialog', { name: 'Expose elements' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Filter elements'), { target: { value: 'pumpunit' } });
    expect(screen.queryByRole('checkbox', { name: 'ValveUnit' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'PumpUnit' }));
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith(['r1', 'pump']);
  });

  it('expands nested features, selects all shown, clears and cancels without applying', () => {
    const onApply = vi.fn();
    const onCancel = vi.fn();
    render(<ViewExposePicker tree={tree} selected={[]} onApply={onApply} onCancel={onCancel} />);
    expect(screen.queryByRole('checkbox', { name: 'rate' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand PumpUnit' }));
    expect(screen.getByRole('checkbox', { name: 'rate' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }));
    expect((screen.getByRole('checkbox', { name: 'rate' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect((screen.getByRole('checkbox', { name: 'PumpUnit' }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
  });
});

describe('report buttons on the property panel', () => {
  afterEach(cleanup);

  function setup() {
    const repo = createEmptyRepositoryV4();
    repo.elements['v-1'] = { id: 'v-1', name: 'Hydraulic view', metaclass: 'View', namespace: [], ownerId: 'pkg-root' } as any;
    repo.elements.sh = { id: 'sh', name: 'Engineer', metaclass: 'Stakeholder', namespace: [], ownerId: 'pkg-root', concerns: [] } as any;
    const canonical = createEmptyRepository();
    canonical.definitions.sh = { id: 'sh', kind: 'stakeholder', name: 'Engineer', namespace: ['model'], ownerId: 'model', concerns: [] } as any;
    canonical.definitions.vp = { id: 'vp', kind: 'viewpoint', name: 'VP', namespace: ['model'], ownerId: 'model', stakeholderIds: ['sh'], concernIds: [], purpose: '', languages: [], presentation: [] } as any;
    canonical.definitions['v-1'] = { id: 'v-1', kind: 'view', name: 'Hydraulic view', namespace: ['model'], ownerId: 'model' } as any;
    canonical.relationships.c1 = { id: 'c1', kind: 'conform', sourceId: 'v-1', targetId: 'vp' } as any;
    return { repo, canonical };
  }

  it('a View generates its own report', () => {
    const { repo, canonical } = setup();
    const onGenerateReport = vi.fn();
    render(<SysmlPropertyPanel selection={{ repository: repo, elementId: 'v-1' }} canonicalRepository={canonical} onGenerateReport={onGenerateReport} />);
    fireEvent.click(screen.getByRole('button', { name: /Generate view report/ }));
    expect(onGenerateReport).toHaveBeenCalledWith(['v-1'], undefined);
  });

  it('a Stakeholder generates the report of every View framing it', () => {
    const { repo, canonical } = setup();
    const onGenerateReport = vi.fn();
    render(<SysmlPropertyPanel selection={{ repository: repo, elementId: 'sh' }} canonicalRepository={canonical} onGenerateReport={onGenerateReport} />);
    fireEvent.click(screen.getByRole('button', { name: /Generate stakeholder report/ }));
    expect(onGenerateReport).toHaveBeenCalledWith(['v-1'], 'sh');
  });
});
