// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HELP_DATA } from '../../HelpData';
import { HELP_PRODUCTS } from '../../help/helpCatalog';
import { HelpModal } from './HelpModal';

const open = (initialTopic = 'getting-started') => render(<HelpModal isOpen onClose={() => {}} topics={HELP_DATA} initialTopic={initialTopic} />);
const title = () => screen.getByRole('heading', { level: 1 }).textContent;
const click = (name: string | RegExp, within_: HTMLElement = document.body) => fireEvent.click(within(within_).getAllByRole('button', { name })[0]);
const writeText = vi.fn(async (_text: string) => {});
beforeEach(() => { vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); writeText.mockClear(); });

describe('Help Center', () => {
  it('goes from the home page to a product and to a page, and back by the breadcrumb', () => {
    open();
    click('Help Center');
    expect(title()).toBe('Help Center');
    for (const product of HELP_PRODUCTS) expect(within(screen.getByRole('article')).getByRole('button', { name: new RegExp(`^${product.title.replace(/[().]/g, '\\$&')}`) })).toBeTruthy();
    click(/^Code Generation/, screen.getByRole('article'));
    expect(title()).toBe('Code Generation');
    click('Error Codes of the Generated Code', screen.getByRole('article'));
    expect(title()).toBe('Error Codes of the Generated Code');
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(crumbs.textContent).toBe('Help CenterCode GenerationIntegration');
    click('Code Generation', crumbs);
    expect(title()).toBe('Code Generation');
  });
  it('shows the contents of the product beside a page and marks the open one', () => {
    open('sm-temporal-logic');
    const current = screen.getAllByRole('button').filter(button => button.getAttribute('aria-current') === 'page').map(button => button.textContent);
    expect(current).toEqual([HELP_DATA['sm-temporal-logic'].title]);
    expect(screen.getByRole('navigation', { name: 'Data' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Verification' })).toBeNull();
    expect(screen.getByText('Reference')).toBeTruthy();
  });
  it('continues to the next page of the product', () => {
    open('codegen-files');
    click(/^Next: /);
    expect(title()).toBe('Functions of the Generated Code');
  });
  it('shows steps, notes and code that can be copied', async () => {
    open('sysml-v2-verify');
    expect(screen.getAllByRole('list').some(list => list.tagName === 'OL')).toBe(true);
    expect(screen.getAllByRole('note').length).toBeGreaterThan(0);
    cleanup();
    open('codegen-integrate');
    click('Copy');
    expect(writeText.mock.calls[0][0]).toContain('SM_Step(&sm, elapsed_ms)');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy());
  });
  it('narrows a search to one product', () => {
    open();
    fireEvent.change(screen.getByLabelText('Search Help'), { target: { value: 'fixed-point' } });
    fireEvent.change(screen.getByLabelText('Refine by product'), { target: { value: 'state-machine' } });
    const results = within(screen.getByRole('complementary')).getAllByRole('button').map(button => button.textContent ?? '');
    expect(results[0]).toContain('Fixed-Point Data');
    expect(results.filter(text => /X-Bridges ·|Code Generation ·/.test(text))).toEqual([]);
    fireEvent.click(within(screen.getByRole('complementary')).getAllByRole('button')[0]);
    expect(title()).toBe('Fixed-Point Data');
  });
  it('opens the first and the last page of every product', () => {
    for (const product of HELP_PRODUCTS) for (const id of [product.groups[0].topics[0], product.groups.at(-1)!.topics.at(-1)!]) {
      open(id);
      expect(title()).toBe(HELP_DATA[id].title);
      cleanup();
    }
  });
});
