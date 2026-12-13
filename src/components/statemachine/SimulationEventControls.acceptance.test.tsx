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

describe('simulator event controls (SIM2)', () => {
  it('shows one button per signal / call event of a triggered chart; raising one changes the active state', async () => {
    const SimulationEventControls = await loadControls();
    const session = createSession(triggeredChart(), SIGNALS);
    const active = () => snapshotRuntime(session.runtime).activeStateIds.join(',');
    render(<SimulationEventControls events={listEvents(session)} onRaise={(enumName) => { dispatch(session, enumName); }} />);
    const group = screen.getByRole('group', { name: /simulation events/i });
    const buttons = within(group).getAllByRole('button');
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Back', 'Go', 'start()']);
    expect(within(group).getByRole('button', { name: 'Go' }).getAttribute('title')).toContain('SM_EVT_SIG_GO');
    await act(async () => { fireEvent.click(within(group).getByRole('button', { name: 'Go' })); });
    expect(active()).toBe('B');
    await act(async () => { fireEvent.click(within(group).getByRole('button', { name: 'Back' })); });
    await act(async () => { fireEvent.click(within(group).getByRole('button', { name: 'start()' })); });
    expect(active()).toBe('C');
  });

  it('passes the C enumerator to onRaise and honours disabled', async () => {
    const SimulationEventControls = await loadControls();
    const raised: string[] = [];
    const events: SimEvent[] = [{ enumName: 'SM_EVT_SIG_GO', kind: 'signal', sourceName: 'Go' }];
    const { rerender } = render(<SimulationEventControls events={events} onRaise={(e) => raised.push(e)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(raised).toEqual(['SM_EVT_SIG_GO']);
    rerender(<SimulationEventControls events={events} disabled onRaise={(e) => raised.push(e)} />);
    expect((screen.getByRole('button', { name: 'Go' }) as HTMLButtonElement).disabled).toBe(true);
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
