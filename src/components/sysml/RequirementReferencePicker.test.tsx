/** Acceptance (Opus): inserting a `[[Id]]` reference to another requirement from the requirement properties. */
// @vitest-environment jsdom
import React from 'react';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RequirementReferencePicker } from './RequirementReferencePicker';

afterEach(cleanup);

const requirements = [
  { id: 'r1', requirementId: 'REQ-001', name: 'Range' },
  { id: 'r2', requirementId: 'REQ-002', name: 'Top speed' },
  { id: 'r3', requirementId: '', name: 'No id yet' },
];

describe('RequirementReferencePicker', () => {
  it('offers the other requirements that have an Id, not the current one', () => {
    render(<RequirementReferencePicker requirements={requirements} currentId="r1" text="" onChange={() => {}} />);
    const select = screen.getByLabelText('Reference requirement') as HTMLSelectElement;
    const values = [...select.options].map(o => o.value).filter(Boolean);
    expect(values).toEqual(['REQ-002']);
    expect(select.textContent).toContain('Top speed');
  });

  it('appends the reference to the text when one is chosen and resets the choice', () => {
    const onChange = vi.fn();
    render(<RequirementReferencePicker requirements={requirements} currentId="r1" text="The car shall" onChange={onChange} />);
    const select = screen.getByLabelText('Reference requirement') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'REQ-002' } });
    expect(onChange).toHaveBeenCalledWith('The car shall [[REQ-002]]');
    expect(select.value).toBe('');
  });

  it('shows the references already in the text and flags unknown ones', () => {
    render(<RequirementReferencePicker requirements={requirements} currentId="r1" text="see [[REQ-002]] and [[REQ-404]]" onChange={() => {}} />);
    const list = screen.getByLabelText('Referenced requirements');
    expect(list.textContent).toContain('REQ-002');
    expect(list.textContent).toContain('REQ-404');
    expect(screen.getByTitle(/No requirement with Id REQ-404/)).toBeTruthy();
  });

  it('is disabled when there is no other requirement to reference', () => {
    render(<RequirementReferencePicker requirements={requirements.slice(0, 1)} currentId="r1" text="" onChange={() => {}} />);
    expect((screen.getByLabelText('Reference requirement') as HTMLSelectElement).disabled).toBe(true);
  });
});
