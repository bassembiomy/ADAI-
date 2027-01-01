// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it } from 'vitest';
import { XBRIDGES_CATEGORIES } from '../../engine/xbridges/BlockDefinitions';
import { XbridgesWorkspace } from './XbridgesWorkspace';

beforeAll(() => {
  class RO { observe() {} unobserve() {} disconnect() {} }
  (globalThis as any).ResizeObserver ??= RO;
  (globalThis as any).DOMMatrixReadOnly ??= class { m22 = 1; };
  window.HTMLElement.prototype.scrollIntoView ??= (() => undefined);
});
afterEach(cleanup);
const NONE: any[] = [];
const labels = (root: HTMLElement) => [...root.querySelectorAll('[draggable="true"] span')].map(item => item.textContent).sort();

it('Search Logic lists the matching blocks of every category, and an empty search gives the library back', async () => {
  const { container } = render(<XbridgesWorkspace initialNodes={NONE} initialEdges={NONE} initialMappings={NONE} availableVariables={NONE} />);
  const type = async (value: string) => act(async () => { fireEvent.change(screen.getByPlaceholderText('Search Logic...'), { target: { value } }); });
  const before = labels(container);
  const categories = () => XBRIDGES_CATEGORIES.filter(cat => screen.queryAllByRole('button', { name: cat.name }).length).map(cat => cat.name);
  expect(categories()).toHaveLength(XBRIDGES_CATEGORIES.length);

  const term = ' sCope ';
  const matches = XBRIDGES_CATEGORIES.flatMap(cat => cat.blocks.filter(b => b.label.toLowerCase().includes('scope')).map(b => ({ cat: cat.name, label: b.label })));
  expect(matches.length).toBeGreaterThan(0);
  await type(term);
  expect(labels(container)).toEqual(matches.map(item => item.label).sort());
  expect(categories()).toEqual([...new Set(matches.map(item => item.cat))]);

  await type('no such block');
  expect(labels(container)).toEqual([]);
  expect(screen.getByText('No block matches "no such block".')).toBeTruthy();

  await type('');
  expect(labels(container)).toEqual(before);
  expect(categories()).toHaveLength(XBRIDGES_CATEGORIES.length);
});
