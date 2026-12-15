// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

afterEach(cleanup);
import { ToolbarMenu } from './ToolbarMenu';

describe('ToolbarMenu', () => {
  const setup = () => {
    const onItem = vi.fn();
    render(
      <div>
        <ToolbarMenu label="File"><button onClick={onItem}>Item A</button></ToolbarMenu>
        <ToolbarMenu label="Tools"><button>Item B</button></ToolbarMenu>
        <span data-testid="outside">x</span>
      </div>,
    );
    return onItem;
  };

  it('renders the panel only while open, with menu semantics', () => {
    setup();
    const trigger = screen.getByRole('button', { name: /File/ });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });

  it('runs the item handler and closes', () => {
    const onItem = setup();
    fireEvent.click(screen.getByRole('button', { name: /File/ }));
    fireEvent.click(screen.getByText('Item A'));
    expect(onItem).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes on Escape and on an outside click', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /File/ }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /File/ }));
    fireEvent.mouseDown(screen.getByTestId('outside'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keeps one menu open at a time', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /File/ }));
    fireEvent.click(screen.getByRole('button', { name: /Tools/ }));
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    expect(screen.getByText('Item B')).toBeTruthy();
  });
});
