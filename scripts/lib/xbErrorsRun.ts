/** What the X-Bridges engine reports for a diagram of xbErrorsSpec.ts, through the checks and the solver loop of the canvas. */
import { buildModel, runModel } from '../../src/engine/xbridges/testkit/model';
import { parseFixedStepInput, parseTimeInput, resolveSimulationConfig, solverOptionDiagnostics, solverOptionsForRun, solverOptionTextsFrom } from '../../src/engine/xbridges/simulationConfig';
import type { ModelDiagnostic } from '../../src/engine/xbridges/types';
import type { Diagram } from './xbErrorsSpec';

export type Level = 'error' | 'warning' | 'nothing';
export interface Report { level: Level; diagnostics: ModelDiagnostic[] }

const refused = (what: string, text: string): ModelDiagnostic => ({ severity: 'error', code: 'SOLVER_FIELD_INVALID', message: `The canvas does not start: ${what} "${text}" is not a number.` });

const STATE_OUTPUT = new Set(['STATE_SPACE', 'TRANSFER_FUNCTION', 'ZERO_POLE_GAIN', 'DISCRETE_TRANSFER_FUNCTION']);

export const runDiagram = ({ blocks, wires, setup = {}, openState = false }: Diagram): Report => {
  const { solver = 'rk4', start = '0', stop = '1', step = '0.25', options = {} } = setup;
  const report = (diagnostics: ModelDiagnostic[]): Report => ({ diagnostics, level: diagnostics.some((entry) => entry.severity === 'error') ? 'error' : diagnostics.some((entry) => entry.severity === 'warning') ? 'warning' : 'nothing' });
  const times = { startTime: parseTimeInput(start), stopTime: parseTimeInput(stop), fixedStep: parseFixedStepInput(step) };
  if (times.startTime === null) return report([refused('start time', start)]);
  if (times.stopTime === null) return report([refused('stop time', stop)]);
  if (times.fixedStep === null) return report([refused('fixed step', step)]);
  // The state output that only the X-Bridges block has gets a terminator, so that it does not report on its own.
  const states = openState ? [] : blocks.filter(({ type }) => STATE_OUTPUT.has(type));
  const model = buildModel({
    blocks: [...blocks.map(({ id, type, params }) => ({ id, type, params: { ...params } })), ...states.map(({ id }) => ({ id: `state_${id}`, type: 'TERMINATOR' }))],
    wires: [...wires.map(([from, to]) => `${from} -> ${to}`), ...states.map(({ id }) => `${id}.x -> state_${id}.u`)],
  });
  const texts = { ...solverOptionTextsFrom(null), ...options };
  const config = resolveSimulationConfig({ solver, startTime: times.startTime, stopTime: times.stopTime, fixedStep: times.fixedStep }, model.blocks);
  const before = [...config.diagnostics, ...solverOptionDiagnostics(solver, texts)];
  if (before.some((entry) => entry.severity === 'error')) return report(before);
  return report(runModel(model, { solver, dt: config.fixedStep, startTime: config.startTime, stopTime: config.stopTime, probes: [], ...solverOptionsForRun(solver, texts) }).diagnostics);
};
