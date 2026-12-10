// @vitest-environment jsdom
// Acceptance tests (planner-owned): the Generate Report dialog lets the user pick a Full report or a Requirements report.
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReportDialog } from './ReportDialog';

afterEach(cleanup);

describe('ReportDialog', () => {
  it('offers Full report and Requirements report, Full report selected by default', () => {
    render(<ReportDialog onClose={vi.fn()} onGenerate={vi.fn()} />);
    const full = screen.getByRole('radio', { name: /Full report/i }) as HTMLInputElement;
    const reqs = screen.getByRole('radio', { name: /Requirements report/i }) as HTMLInputElement;
    expect(full.checked).toBe(true);
    expect(reqs.checked).toBe(false);
  });

  it('generates a full report by default', () => {
    const onGenerate = vi.fn();
    render(<ReportDialog onClose={vi.fn()} onGenerate={onGenerate} />);
    fireEvent.click(screen.getByRole('button', { name: /Generate Report/i }));
    expect(onGenerate).toHaveBeenCalledWith('My Project', 'Author', 'full');
  });

  it('generates a requirements report when it is selected', () => {
    const onGenerate = vi.fn();
    render(<ReportDialog onClose={vi.fn()} onGenerate={onGenerate} />);
    fireEvent.change(screen.getByLabelText(/Project Name/i), { target: { value: 'Truck' } });
    fireEvent.click(screen.getByRole('radio', { name: /Requirements report/i }));
    fireEvent.click(screen.getByRole('button', { name: /Generate Report/i }));
    expect(onGenerate).toHaveBeenCalledWith('Truck', 'Author', 'requirements');
  });
});
