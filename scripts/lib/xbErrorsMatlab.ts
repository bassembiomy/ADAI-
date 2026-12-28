/** Writes the mistakes of xbErrorsSpec.ts, with what the X-Bridges engine reports, as scripts/matlab/adia_xb_errors.m. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDiagram, type Report } from './xbErrorsRun';
import { mistakes, type Diagram, type Setup } from './xbErrorsSpec';
import { quote, table } from './xbShowcaseMatlab';

const SOLVERS: Record<NonNullable<Setup['solver']>, string> = { euler: 'ode1', rk4: 'ode4', ode14x: 'ode14x', ode45: 'ode45', ode23tb: 'ode23tb', discrete: 'FixedStepDiscrete' };
const OPTIONS: Record<string, string> = { relative: 'RelTol', absolute: 'AbsTol', maxStep: 'MaxStep', minStep: 'MinStep', extrapolationOrder: 'ExtrapolationOrder', newtonIterations: 'NumberNewtonIterations' };

/** Solver settings of the model, with the texts that are typed in ADIA. */
const settings = ({ solver = 'rk4', start = '0', stop = '1', step = '0.25', options = {} }: Setup = {}): string[] => {
  const steps = solver === 'ode45' || solver === 'ode23tb' ? 'Variable-step' : 'Fixed-step';
  // Without block reduction: Simulink would otherwise remove blocks before it runs, and with them their messages.
  return ['BlockReduction', 'off', 'SolverType', steps, 'Solver', SOLVERS[solver], ...(steps === 'Fixed-step' ? ['FixedStep', step] : []), 'StartTime', start, 'StopTime', stop,
    ...Object.entries(options).flatMap(([name, text]) => [OPTIONS[name], text])];
};

const cell = (values: readonly string[]): string => `{${values.map(quote).join(', ')}}`;
const drawing = ({ blocks, wires, setup }: Diagram): string => {
  const port = (text: string, side: 'ins' | 'outs'): string => {
    const [id, name] = text.split('.');
    return `${id}/${blocks.find((block) => block.id === id)![side].indexOf(name) + 1}`;
  };
  return [`{${blocks.map((block) => `${quote(block.id)}, ${quote(block.lib)}, ${cell(Object.entries(block.sl).flat())}`).join('; ')}}`,
    `{${wires.map(([from, to, name = '']) => [port(from, 'outs'), port(to, 'ins'), name].map(quote).join(', ')).join('; ')}}`, cell(settings(setup))].join(', ');
};

const line = ({ level, diagnostics }: Report): string => {
  const wanted = diagnostics.filter((entry) => entry.severity === level);
  return wanted.length === 0 ? 'nothing' : `${level}: ${wanted.slice(0, 2).map((entry) => `${entry.code}: ${entry.message}`).join(' // ')}`.replace(/\s+/g, ' ').slice(0, 400);
};

export const errorsScript = (): string => {
  const rows = mistakes.map((item) => {
    const right = runDiagram(item.good);
    if (right.level !== 'nothing') throw new Error(`${item.name}: ADIA reports the diagram without the mistake: ${line(right)}`);
    const wrong = runDiagram(item.bad);
    return [quote(item.name), quote(item.group), quote(item.title), quote(wrong.level), quote(line(wrong)), drawing(item.bad), drawing(item.good)].join(', ');
  });
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, 'xb_errors_template.m'), 'utf8').replace('%%DATA%%', () => table('case_rows', rows).join('\n'));
};
