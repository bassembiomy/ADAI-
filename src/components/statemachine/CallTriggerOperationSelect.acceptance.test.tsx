// @vitest-environment jsdom
/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-13-sm-event-triggers.md, brief "CALL-OP".
 *
 * Transition properties › Event Trigger › Call event: the free-text "Operation name" input becomes a dropdown of
 * the operations of the Block that owns the state machine (Cameo: CallEvent.operation is chosen among the
 * operations of the context classifier), like the Signal event dropdown. The stored value is the operation's
 * signature text as written on the Block (the operation's id in ADIA). Legacy free-text names stay visible.
 *
 * Component under test (new): src/components/statemachine/CallTriggerOperationSelect.tsx
 *   CallTriggerOperationSelect({ value, context, disabled?, onChange })
 *     value:   TransitionTrigger.operationId ('' when none)
 *     context: { blockName: string; operations: readonly string[] } | undefined  (undefined = no owning Block)
 *     onChange(signature: string)
 * Loaded dynamically so that a missing module fails these tests, not the file.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

afterEach(cleanup);

type Context = { blockName: string; operations: readonly string[] };
type Props = { value: string; context: Context | undefined; disabled?: boolean; onChange: (signature: string) => void };

const MODULE = './CallTriggerOperationSelect';
const loadSelect = async (): Promise<React.ComponentType<Props>> => {
  const module = await import(/* @vite-ignore */ MODULE) as { CallTriggerOperationSelect?: React.ComponentType<Props> };
  if (typeof module.CallTriggerOperationSelect !== 'function') throw new Error('CALL-OP missing: CallTriggerOperationSelect export');
  return module.CallTriggerOperationSelect;
};

const CONTROLLER: Context = { blockName: 'Controller', operations: ['start()', 'stop()', 'setMode(m: Integer): Boolean'] };

const theSelect = (): HTMLSelectElement => screen.getByRole('combobox', { name: /operation/i }) as HTMLSelectElement;
const optionTexts = (select: HTMLSelectElement) => [...select.options].map((option) => option.textContent ?? '');
const selectedText = (select: HTMLSelectElement) => select.options[select.selectedIndex]?.textContent ?? '';

describe('CALL-OP — call trigger operation dropdown', () => {
  it('lists the operations of the context block (inherited ones included by the caller) and a "choose" prompt', async () => {
    const Select = await loadSelect();
    render(<Select value="" context={CONTROLLER} onChange={() => undefined} />);
    const select = theSelect();
    expect(select.tagName).toBe('SELECT');
    const texts = optionTexts(select);
    for (const signature of CONTROLLER.operations) expect(texts).toContain(signature);
    expect(select.value).toBe('');
    expect(selectedText(select)).toMatch(/choose an operation/i);
    expect(select.disabled).toBe(false);
  });

  it('selecting an operation stores its signature (the operation id)', async () => {
    const Select = await loadSelect();
    const stored: string[] = [];
    render(<Select value="" context={CONTROLLER} onChange={(signature) => stored.push(signature)} />);
    fireEvent.change(theSelect(), { target: { value: 'setMode(m: Integer): Boolean' } });
    expect(stored).toEqual(['setMode(m: Integer): Boolean']);
  });

  it('shows a stored signature as the selected operation', async () => {
    const Select = await loadSelect();
    render(<Select value="stop()" context={CONTROLLER} onChange={() => undefined} />);
    expect(theSelect().value).toBe('stop()');
  });

  it('resolves a legacy free-text name to the operation of that name, without rewriting the stored value', async () => {
    const Select = await loadSelect();
    const stored: string[] = [];
    render(<Select value="stop" context={CONTROLLER} onChange={(signature) => stored.push(signature)} />);
    expect(theSelect().value).toBe('stop()');
    expect(stored).toEqual([]);
  });

  it('keeps a legacy name that is no operation of the block visible and selected, marked as such', async () => {
    const Select = await loadSelect();
    const stored: string[] = [];
    render(<Select value="requestShutdown" context={CONTROLLER} onChange={(signature) => stored.push(signature)} />);
    const select = theSelect();
    expect(select.value).toBe('requestShutdown');
    expect(selectedText(select)).toContain('requestShutdown');
    expect(selectedText(select)).toMatch(/not an operation of Controller/i);
    expect(stored).toEqual([]);
    // choosing a real operation replaces it
    fireEvent.change(select, { target: { value: 'start()' } });
    expect(stored).toEqual(['start()']);
  });

  it('empty state: a block without operations says so and hints how to add one', async () => {
    const Select = await loadSelect();
    render(<Select value="" context={{ blockName: 'Controller', operations: [] }} onChange={() => undefined} />);
    const select = theSelect();
    expect(select.disabled).toBe(true);
    expect(selectedText(select)).toMatch(/Controller has no operations/i);
    expect(screen.getByText(/add an operation/i).textContent).toMatch(/Controller/);
  });

  it('no owning block: says the state machine has no context block, keeps a legacy value visible', async () => {
    const Select = await loadSelect();
    render(<Select value="requestShutdown" context={undefined} onChange={() => undefined} />);
    const select = theSelect();
    expect(optionTexts(select).some((text) => /no owning block/i.test(text))).toBe(true);
    expect(select.value).toBe('requestShutdown');
    expect(screen.getByText(/state machine diagram on a block/i)).toBeTruthy();
  });

  it('has a fixed size: the select keeps the same classes whatever the block offers (CLAUDE.md UI invariance)', async () => {
    const Select = await loadSelect();
    const classes: string[] = [];
    const cases: Array<[string, Context | undefined]> = [
      ['', CONTROLLER],
      ['requestShutdown', CONTROLLER],
      ['', { blockName: 'Controller', operations: Array.from({ length: 40 }, (_, i) => `aVeryLongOperationName_${i}(first: Integer, second: Real): Boolean`) }],
      ['', { blockName: 'Controller', operations: [] }],
      ['', undefined],
    ];
    for (const [value, context] of cases) {
      const { unmount } = render(<Select value={value} context={context} onChange={() => undefined} />);
      classes.push(theSelect().className);
      unmount();
    }
    expect(classes[0]).toMatch(/\bw-full\b/);
    expect(classes[0]).toMatch(/\bh-8\b/);
    expect(new Set(classes).size).toBe(1);
  });
});

describe('CALL-OP — transition properties wiring in App.tsx', () => {
  const app = () => readFileSync(join(__dirname, '..', '..', 'App.tsx'), 'utf8');

  it('the call trigger is edited with the dropdown, not a free-text "Operation name" input', () => {
    const source = app();
    expect(source).toMatch(/import \{[^}]*\bCallTriggerOperationSelect\b[^}]*\} from '\.\/components\/statemachine\/CallTriggerOperationSelect'/);
    expect(source).toMatch(/<CallTriggerOperationSelect\b/);
    expect(source).not.toContain('placeholder="Operation name"');
  });

  it('the context block comes from the repository, and Validate / Generate C/H receive its operations', () => {
    const source = app();
    expect(source).toMatch(/\bresolveCallTriggerContext\(/);
    // Validate (diagnostics only) and Generate C/H (in a web worker) both pass the signals and operations.
    expect(source).toMatch(/generateMISRACCode\([\s\S]{0,400}?\{ signalNames, operationSignatures, diagnosticsOnly: true \}\)/);
    expect(source).toMatch(/generateMISRACCodeOffThread\(chart, \{ signalNames, operationSignatures, requirementLinks \}\)/);
  });
});
