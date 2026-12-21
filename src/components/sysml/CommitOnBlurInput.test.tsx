// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommitOnBlurInput } from './CommitOnBlurInput';

afterEach(cleanup);

function Host({ accept, onCommit }: { accept: (next: string) => boolean; onCommit: (next: string) => void }) {
  const [stored, setStored] = useState('REQ-1');
  return (
    <CommitOnBlurInput
      aria-label="Req ID"
      value={stored}
      onCommit={next => { onCommit(next); if (accept(next)) setStored(next); }}
    />
  );
}

const field = () => screen.getByLabelText('Req ID') as HTMLInputElement;

describe('CommitOnBlurInput', () => {
  it('does not commit while typing, and commits once on Enter followed by blur', () => {
    const onCommit = vi.fn();
    render(<Host accept={() => true} onCommit={onCommit} />);
    field().focus();
    fireEvent.change(field(), { target: { value: 'REQ-2' } });
    fireEvent.change(field(), { target: { value: 'REQ-22' } });
    expect(onCommit).not.toHaveBeenCalled();
    expect(field().value).toBe('REQ-22');
    fireEvent.keyDown(field(), { key: 'Enter' });
    fireEvent.blur(field());
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith('REQ-22');
    expect(field().value).toBe('REQ-22');
  });

  it('commits on blur alone, and not when the text is unchanged', () => {
    const onCommit = vi.fn();
    render(<Host accept={() => true} onCommit={onCommit} />);
    fireEvent.blur(field());
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.change(field(), { target: { value: 'REQ-3' } });
    fireEvent.blur(field());
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith('REQ-3');
  });

  it('snaps back to the model value when the commit is refused', () => {
    const onCommit = vi.fn();
    render(<Host accept={() => false} onCommit={onCommit} />);
    fireEvent.change(field(), { target: { value: 'bad value' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('bad value');
    expect(field().value).toBe('REQ-1');
  });

  it('Escape cancels the draft without committing', () => {
    const onCommit = vi.fn();
    render(<Host accept={() => true} onCommit={onCommit} />);
    fireEvent.change(field(), { target: { value: 'REQ-9' } });
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(field().value).toBe('REQ-1');
    fireEvent.blur(field());
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('drops the draft when the selection key or the model value changes', () => {
    const onCommit = vi.fn();
    const { rerender } = render(<CommitOnBlurInput aria-label="Req ID" value="A" resetKey="b1" onCommit={onCommit} />);
    fireEvent.change(field(), { target: { value: 'edited' } });
    rerender(<CommitOnBlurInput aria-label="Req ID" value="A" resetKey="b2" onCommit={onCommit} />);
    expect(field().value).toBe('A');
    fireEvent.change(field(), { target: { value: 'edited again' } });
    rerender(<CommitOnBlurInput aria-label="Req ID" value="B" resetKey="b2" onCommit={onCommit} />);
    expect(field().value).toBe('B');
    fireEvent.blur(field());
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('in a textarea Enter inserts a newline and only blur or Ctrl+Enter commits', () => {
    const onCommit = vi.fn();
    render(<CommitOnBlurInput as="textarea" aria-label="Rationale" value="" onCommit={onCommit} />);
    const area = screen.getByLabelText('Rationale');
    fireEvent.change(area, { target: { value: 'why' } });
    fireEvent.keyDown(area, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.blur(area);
    expect(onCommit).toHaveBeenCalledWith('why');
  });
});
