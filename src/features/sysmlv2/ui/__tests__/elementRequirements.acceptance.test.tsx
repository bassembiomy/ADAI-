// @vitest-environment jsdom
/** The Requirements card of a simulation block in a SysML v2 project. */
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { MatrixResult } from '../../client/types';
import { ElementRequirementsCard, requirementsOf } from '../ElementRequirements';

afterEach(cleanup);
const variable = (name: string) => ({ feature: 'f', name, measure: 'final' });
const testCase = (id: string, uri: string | null, names: string[]) => ({ id, name: id, qualifiedName: id, tool: uri ? { toolName: 'X-Bridges', uri } : null, variables: names.map(variable) });
const row = (reqId: string | null, name: string, caseIds: string[]) => ({
    requirementId: name, reqId, name, statement: null, satisfiedBy: [], verifiedBy: caseIds, derivedFrom: [], refinedBy: [], allocatedTo: [], verdict: 'undetermined',
    cells: caseIds.map(caseId => ({ caseId, verdict: 'undetermined', constraints: [] })),
});
const matrix = {
    cases: [testCase('heat', 'adia://xbridges/main', ['n1.y', 'n1.y', 'n2.y']), testCase('other', 'adia://xbridges/file-2', ['n1.y']), testCase('review', null, [])],
    rows: [row('R-1', 'warm', ['heat', 'review']), row(null, 'safe', ['heat']), row('R-3', 'far', ['other']), row('R-4', 'paper', ['review'])],
} as unknown as MatrixResult;

it('finds the requirements verified with a signal of the block in this model only', () => {
    const of = (id: string) => requirementsOf(matrix, 'adia://xbridges/main', signal => signal.startsWith(`${id}.`));
    expect(of('n1')).toEqual([
        { requirementId: 'warm', label: 'R-1 warm', caseId: 'heat', caseName: 'heat', signals: ['n1.y'] },
        { requirementId: 'safe', label: 'safe', caseId: 'heat', caseName: 'heat', signals: ['n1.y'] },
    ]);
    expect(of('n3')).toEqual([]);
    expect(requirementsOf(null, 'adia://xbridges/main', () => true)).toEqual([]);
});

it('lists them and leads to the verification matrix, where a signal is attached', () => {
    const onOpenMatrix = vi.fn();
    const links = requirementsOf(matrix, 'adia://xbridges/main', signal => signal === 'n1.y');
    const { rerender } = render(<ElementRequirementsCard elementName="Heater" links={links} total={4} onOpenMatrix={onOpenMatrix} />);
    const card = screen.getByRole('region', { name: 'Requirements of Heater' });
    const items = within(card).getAllByRole('listitem').map(item => item.textContent);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/R-1 warm.*heat.*n1\.y/);
    fireEvent.click(within(card).getByRole('button', { name: 'Open verification matrix' }));
    expect(onOpenMatrix).toHaveBeenCalledTimes(1);

    rerender(<ElementRequirementsCard elementName="Heater" links={[]} total={4} onOpenMatrix={onOpenMatrix} />);
    expect(card.textContent).toMatch(/4 requirements/);
    expect(card.textContent).toMatch(/Attach to simulation/);
    rerender(<ElementRequirementsCard elementName="Heater" links={[]} total={0} onOpenMatrix={onOpenMatrix} />);
    expect(card.textContent).toMatch(/model has no requirements yet/i);
});
