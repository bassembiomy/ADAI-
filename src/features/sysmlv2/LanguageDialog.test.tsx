// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LanguageDialog } from './LanguageDialog';

afterEach(cleanup);
const open = () => {
  const onChoose = vi.fn();
  render(<><button>outside</button><LanguageDialog onChoose={onChoose} /></>);
  return onChoose;
};

describe('LanguageDialog', () => {
  it('is a focused modal dialog and returns the choice with the remember flag', () => {
    const onChoose = open();
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByTestId('choose-sysml-v1'));
    fireEvent.click(screen.getByLabelText('Remember my choice'));
    fireEvent.click(screen.getByTestId('choose-sysml-v2'));
    expect(onChoose).toHaveBeenCalledWith('sysml-v2', true);
  });

  it('takes the default on Escape or when the user works outside it', () => {
    const onChoose = open();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.pointerDown(screen.getByText('outside'));
    expect(onChoose.mock.calls).toEqual([['sysml-v1', false], ['sysml-v1', false]]);
  });

  it('keeps the current language when asked again, and says how to reopen the question', () => {
    const onChoose = vi.fn();
    render(<LanguageDialog onChoose={onChoose} fallback="sysml-v2" />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onChoose).toHaveBeenCalledWith('sysml-v2', false);
    expect(screen.getByRole('dialog').textContent).toMatch(/keeps SysML v2.*ask again.*New ADIA Project/s);
  });

  it('keeps Tab inside the dialog', () => {
    open();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole('checkbox'));
    fireEvent.keyDown(screen.getByRole('checkbox'), { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByTestId('choose-sysml-v1'));
  });
});
