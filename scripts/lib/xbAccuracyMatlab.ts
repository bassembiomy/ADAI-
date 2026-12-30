/** Runs the cases of xbAccuracySpec.ts in the X-Bridges engine and writes scripts/matlab/adia_xb_accuracy.m with the values. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildModel, runModel } from '../../src/engine/xbridges/testkit/model';
import { cases, type Case } from './xbAccuracySpec';
import { list, quote, rowsOf, table } from './xbShowcaseMatlab';

export interface Values { /** Elements of the signal; a matrix row by row. */ width: number; samples: number[][] }

/** ADIA's values of the outputs, at every n-th step. */
export const runCase = (item: Case): Map<string, Values> => {
  const toOutput = item.wires.filter(([, to]) => !to.includes('.'));
  const model = buildModel({
    blocks: item.blocks.map(({ id, type, params }) => ({ id, type, params: { ...params } })),
    wires: item.wires.filter(([, to]) => to.includes('.')).map(([from, to]) => `${from} -> ${to}`),
  });
  const result = runModel(model, { solver: item.solver, dt: item.dt, stopTime: item.stop, probes: [...new Set(toOutput.map(([from]) => from))],
    ...(item.relTol === undefined ? {} : { relTol: item.relTol, absTol: item.relTol * 1e-3 }),
    ...(item.implicit === undefined ? {} : { extrapolationOrder: item.implicit[0], newtonIterations: item.implicit[1] }) });
  const errors = result.diagnostics.filter((entry) => entry.severity === 'error');
  if (errors.length > 0) throw new Error(`${item.name}: ${errors.map((entry) => entry.message).join('; ')}`);
  const steps = Math.round(item.stop / item.dt);
  if (result.t.length !== steps + 1) throw new Error(`${item.name}: ${result.t.length} samples, wanted ${steps + 1}`);
  return new Map(toOutput.map(([from, name]) => {
    const samples = result.signals[from].filter((_, k) => k % item.every === 0).map((value) => [value].flat(3).map(Number));
    const width = samples[0].length;
    if (samples.some((sample) => sample.length !== width || !(item.group === 'Special values' || sample.every(Number.isFinite)))) throw new Error(`${item.name}: ${name} is not finite, or changes its size`);
    return [name, { width, samples }];
  }));
};

const SOLVERS: Record<Case['solver'], string> = { euler: 'ode1', ode2: 'ode2', ode3: 'ode3', rk4: 'ode4', ode5: 'ode5', ode14x: 'ode14x', ode23: 'ode23', ode45: 'ode45', ode23tb: 'ode23tb' };
/** The functions of xb_template.m that draw a diagram; both scripts use the same ones. */
const SHARED = ['close_model', 'build_diagram', 'set_together', 'set_one', 'full_message'];

export const accuracyScript = (): string => {
  const here = dirname(fileURLToPath(import.meta.url));
  const shared = readFileSync(join(here, 'xb_template.m'), 'utf8');
  const functions = SHARED.map((name) => {
    const found = new RegExp(`^function (?:\\w+ = )?${name}\\(.*?^end$`, 'ms').exec(shared);
    if (found === null) throw new Error(`xb_template.m has no function ${name}`);
    return found[0];
  });
  // Tables and breakpoints belong together as well: one after the other, their sizes do not fit.
  const together = "contains(lib, 'Transfer Fcn')"; const drawing = SHARED.indexOf('build_diagram');
  if (!functions[drawing].includes(together)) throw new Error('build_diagram of xb_template.m has changed');
  functions[drawing] = functions[drawing].replace(together, `${together} || contains(lib, 'Zero-Pole') || contains(lib, 'Lookup Tables')`);
  const parts = cases.map((item) => rowsOf({ ...item, parent: '', ins: [] }));
  const data = cases.flatMap((item) => [...runCase(item)].map(([name, { width, samples }]) => `${quote(item.name)}, ${quote(name)}, ${width}, [${samples.flat().join(' ').replaceAll('Infinity', 'Inf')}]`));
  return readFileSync(join(here, 'xb_accuracy_template.m'), 'utf8').replace('%%DATA%%', () => [
    ...functions.flatMap((text) => [text, '']),
    ...table('case_rows', cases.map((item) => [quote(item.name), quote(item.group), quote(item.title), quote(item.reference), quote(SOLVERS[item.solver]), item.dt, item.stop, item.every, item.tol, item.relTol ?? 0,
      ...(item.implicit ?? [4, 1]), list(item.outs)].join(', '))),
    ...table('block_rows', parts.flatMap((part) => part.blocks)), ...table('line_rows', parts.flatMap((part) => part.lines)), ...table('value_rows', data),
  ].join('\n'));
};
