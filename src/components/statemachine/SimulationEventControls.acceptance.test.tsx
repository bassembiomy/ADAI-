// @vitest-environment jsdom
/**
 * Planner-owned acceptance tests — executors must not edit.
 *
 * Plan: docs/superpowers/plans/2026-12-13-sm-event-triggers.md, §8 "Simulator parity" (work package SIM2).
 *
 * The simulator toolbar offers one button per signal / call event of the chart (the SM_EVT_* events of the
 * generated sm_config.h); pressing it raises the event in the running or paused simulation (one event wake-up,
 * no time advance). A chart without signal / call events shows no event controls.
 *
 * The component is loaded dynamically so that a missing module fails these tests, not the whole file.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { StateData, TransitionData, VariableDef } from '../../types/sm_types';
import * as adapter from '../../utils/stateMachine/smAppAdapter';
import { snapshotRuntime } from '../../utils/stateMachine/smInterpreter';
import { CURRENT_SM_SCHEMA_VERSION, defaultSMVerificationConfig, type StateMachineModelV5 } from '../../utils/stateMachine/smModel';

afterEach(cleanup);

type SimEvent = { enumName: string; kind: 'signal' | 'call'; sourceName: string };
type ControlsProps = { events: readonly SimEvent[]; disabled?: boolean; onRaise: (enumName: string) => void };

const CONTROLS_MODULE = './SimulationEventControls';
const loadControls = async (): Promise<React.ComponentType<ControlsProps>> => {
  const module = await import(/* @vite-ignore */ CONTROLS_MODULE) as unknown as { SimulationEventControls?: React.ComponentType<ControlsProps> };
  if (typeof module.SimulationEventControls !== 'function') throw new Error('SIM2 missing: SimulationEventControls export');
  return module.SimulationEventControls;
};

const api = adapter as unknown as Record<string, unknown>;
const listEvents = (session: adapter.AppSimulationSession): SimEvent[] => {
  const fn = api.listAppSimulationEvents as ((s: adapter.AppSimulationSession) => SimEvent[]) | undefined;
  if (typeof fn !== 'function') throw new Error('SIM1 missing: listAppSimulationEvents');
  return [...fn(session)];
};
const dispatch = (session: adapter.AppSimulationSession, event: string) => {
  const fn = api.dispatchAppSimulationEvent as ((s: adapter.AppSimulationSession, e: string) => { activeStateIds: string[] }) | undefined;
  if (typeof fn !== 'function') throw new Error('SIM1 missing: dispatchAppSimulationEvent');
  return fn(session, event);
};

const st = (id: string, overrides: Partial<StateData> = {}): StateData => ({
  id, name: id, x: 0, y: 0, width: 100, height: 60, entry: '', during: '', exit: '', isActive: false,
  color: '#000000', parentId: null, children: [], priority: 1, isParallel: false, regionId: null, autostart: false,
  ...overrides,
});
const tr = (id: string, sourceId: string, targetId: string, overrides: Partial<TransitionData> = {}): TransitionData => ({
  id, sourceId, targetId, condition: '', action: '', afterTicks: null, type: 'condition', hasControlPoint: false, order: 1,
  ...overrides,
});
const variables = (): VariableDef[] => [{ id: 'go', name: 'go', type: 'bool', initialValue: 'false', currentValue: false, visibleInScope: true }];

const flatChart = (transitions: TransitionData[]): StateMachineModelV5 => ({
  schemaVersion: CURRENT_SM_SCHEMA_VERSION,
  tickMs: 10,
  states: [st('A', { autostart: true }), st('B', { priority: 2 }), st('C', { priority: 3 })],
  junctions: [],
  transitions,
  variables: variables(),
  layers: [{ id: 'root', name: 'root', parentStateId: null, decomposition: 'OR', stateIds: ['A', 'B', 'C'], transitionIds: transitions.map((t) => t.id), junctionIds: [] }],
  safetyMode: false,
  verification: defaultSMVerificationConfig(),
});

const triggeredChart = () => flatChart([
  tr('t_go', 'A', 'B', { trigger: { kind: 'signal', signalId: 'sig-go' } }),
  tr('t_back', 'B', 'A', { trigger: { kind: 'signal', signalId: 'sig-back' } }),
  tr('t_start', 'A', 'C', { trigger: { kind: 'call', operationId: 'start' }, order: 2 }),
]);
const SIGNALS = new Map([['sig-go', 'Go'], ['sig-back', 'Back']]);

const createSession = (model: StateMachineModelV5, signalNames?: ReadonlyMap<string, string>) =>
  (adapter.createAppSimulationSession as unknown as (m: unknown, mappings?: unknown, options?: unknown) => adapter.AppSimulationSession)(
    model, undefined, signalNames === undefined ? undefined : { signalNames });

/**
 * SIM3 (plan docs/superpowers/plans/2026-12-13-sm250-scenario.md §7 brief A): the controls are ONE compact control of
 * fixed size, whatever the number of events — either a select listing the events plus one "Raise" button, or one
 * "Events" menu button whose menu lists the events. Never one toolbar button per event (12 events pushed Validate,
 * Generate C/H, Save and Open off-screen).
 */
const controlsOf = (group: HTMLElement) => ({
  select: within(group).queryByRole('combobox'),
  buttons: within(group).queryAllByRole('button'),
});
/** Raise the event whose visible label is `label`, through whichever compact form the controls use. */
const raiseByLabel = async (group: HTMLElement, label: string) => {
  const { select } = controlsOf(group);
  if (select) {
    const option = within(select).getByRole('option', { name: label }) as HTMLOptionElement;
    await act(async () => { fireEvent.change(select, { target: { value: option.value } }); });
    await act(async () => { fireEvent.click(within(group).getByRole('button', { name: /raise/i })); });
    return;
  }
  await act(async () => { fireEvent.click(within(group).getByRole('button', { name: /events/i })); });
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: label })); });
};
/** The labels of the events offered (options of the select, or menu items once the menu is open). */
const offeredLabels = async (group: HTMLElement): Promise<string[]> => {
  const { select } = controlsOf(group);
  // a placeholder option (empty value or disabled) is not an event
  if (select) return (within(select).getAllByRole('option') as HTMLOptionElement[])
    .filter((o) => o.value !== '' && !o.disabled).map((o) => o.textContent?.trim() ?? '');
  await act(async () => { fireEvent.click(within(group).getByRole('button', { name: /events/i })); });
  const labels = screen.getAllByRole('menuitem').map((m) => m.textContent?.trim() ?? '');
  await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }); });
  return labels;
};
/** The element offering one event carries its C enumerator (option value, or menu item title). */
const offeredElement = async (group: HTMLElement, label: string): Promise<HTMLElement> => {
  const { select } = controlsOf(group);
  if (select) return within(select).getByRole('option', { name: label });
  await act(async () => { fireEvent.click(within(group).getByRole('button', { name: /events/i })); });
  return screen.getByRole('menuitem', { name: label });
};

describe('simulator event controls (SIM2, compact form SIM3)', () => {
  it('offers every signal / call event of a triggered chart in one compact control; raising one changes the active state', async () => {
    const SimulationEventControls = await loadControls();
    const session = createSession(triggeredChart(), SIGNALS);
    const active = () => snapshotRuntime(session.runtime).activeStateIds.join(',');
    render(<SimulationEventControls events={listEvents(session)} onRaise={(enumName) => { dispatch(session, enumName); }} />);
    const group = screen.getByRole('group', { name: /simulation events/i });
    expect(await offeredLabels(group)).toEqual(['Back', 'Go', 'start()']);
    const go = await offeredElement(group, 'Go');
    expect(`${(go as HTMLOptionElement).value ?? ''} ${go.getAttribute('title') ?? ''}`).toContain('SM_EVT_SIG_GO');
    cleanup();
    render(<SimulationEventControls events={listEvents(session)} onRaise={(enumName) => { dispatch(session, enumName); }} />);
    const fresh = screen.getByRole('group', { name: /simulation events/i });
    await raiseByLabel(fresh, 'Go');
    expect(active()).toBe('B');
    await raiseByLabel(fresh, 'Back');
    await raiseByLabel(fresh, 'start()');
    expect(active()).toBe('C');
  });

  it('passes the C enumerator to onRaise and honours disabled', async () => {
    const SimulationEventControls = await loadControls();
    const raised: string[] = [];
    const events: SimEvent[] = [{ enumName: 'SM_EVT_SIG_GO', kind: 'signal', sourceName: 'Go' }];
    const { rerender } = render(<SimulationEventControls events={events} onRaise={(e) => raised.push(e)} />);
    await raiseByLabel(screen.getByRole('group', { name: /simulation events/i }), 'Go');
    expect(raised).toEqual(['SM_EVT_SIG_GO']);
    rerender(<SimulationEventControls events={events} disabled onRaise={(e) => raised.push(e)} />);
    const group = screen.getByRole('group', { name: /simulation events/i });
    const { select, buttons } = controlsOf(group);
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) expect((button as HTMLButtonElement).disabled, button.textContent ?? '').toBe(true);
    if (select) expect((select as HTMLSelectElement).disabled).toBe(true);
  });

  it('with 12 events renders one compact control (at most one select and one button), not 12 buttons; each event is still raisable', async () => {
    const SimulationEventControls = await loadControls();
    const events: SimEvent[] = Array.from({ length: 12 }, (_, i) => i < 11
      ? { enumName: `SM_EVT_SIG_E${i}`, kind: 'signal' as const, sourceName: `Evt${i}` }
      : { enumName: 'SM_EVT_CALL_STOP', kind: 'call' as const, sourceName: 'stop' });
    const raised: string[] = [];
    render(<SimulationEventControls events={events} onRaise={(e) => raised.push(e)} />);
    const group = screen.getByRole('group', { name: /simulation events/i });
    const { select, buttons } = controlsOf(group);
    expect(buttons.length, `buttons: ${buttons.map((b) => b.textContent).join(' | ')}`).toBeLessThanOrEqual(1);
    expect(buttons.length + (select ? 1 : 0)).toBeLessThanOrEqual(2);
    expect(buttons.length + (select ? 1 : 0)).toBeGreaterThanOrEqual(1);
    // the visible text of the closed control does not grow with the events (no event label spelled out 12 times)
    const visibleText = (group.textContent ?? '').replace(select?.textContent ?? '', '');
    expect(events.filter((e) => visibleText.includes(e.sourceName)).length).toBeLessThanOrEqual(1);
    // accessible: every control has a name
    for (const el of [...buttons, ...(select ? [select] : [])]) {
      const name = el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.textContent ?? '';
      expect(name.trim(), el.outerHTML.slice(0, 120)).not.toBe('');
    }
    expect((await offeredLabels(group)).length).toBe(12);
    await raiseByLabel(group, 'Evt7');
    await raiseByLabel(group, 'stop()');
    expect(raised).toEqual(['SM_EVT_SIG_E7', 'SM_EVT_CALL_STOP']);
  });

  it('renders no event controls for a trigger-less chart', async () => {
    const SimulationEventControls = await loadControls();
    const session = createSession(flatChart([tr('t_go', 'A', 'B', { condition: 'go' })]));
    const events = listEvents(session);
    expect(events).toEqual([]);
    const { container } = render(<SimulationEventControls events={events} onRaise={() => undefined} />);
    expect(screen.queryByRole('group', { name: /simulation events/i })).toBeNull();
    expect(container.querySelectorAll('button')).toHaveLength(0);
  });

  it('is wired into the app simulator toolbar with the same signal names as Generate C/H', () => {
    const app = readFileSync(join(__dirname, '..', '..', 'App.tsx'), 'utf8');
    expect(app).toMatch(/import \{[^}]*\bSimulationEventControls\b[^}]*\} from '\.\/components\/statemachine\/SimulationEventControls'/);
    expect(app).toMatch(/<SimulationEventControls\b/);
    expect(app).toMatch(/\bdispatchAppSimulationEvent\(/);
    // the event list comes from the chart itself (D2: listChartSimulationEvents), or from the live session
    expect(app).toMatch(/\b(listChartSimulationEvents|listAppSimulationEvents)\(/);
    // the simulation session resolves signal triggers exactly as Validate / Generate C/H do
    expect(app).toMatch(/createAppSimulationSession\(\{[\s\S]{0,300}?\}, simulationIOMappings, \{ signalNames \}\)/);
  });
});
