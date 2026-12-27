/** Writes scripts/matlab/adia_bldc_fan.m: the drive of bldcFanSpec.ts in Simulink with a Stateflow chart, and ADIA's values. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arrows, cellOf, data, inputs, metering, plant, sensing, speedLoop, states, TICKS, type Arrow, type Diagram, type State } from './bldcFanSpec';
import { columnsOf } from './bldcFanChart';
import { referenceRun } from './bldcFanReference';

type Values = Record<string, number>;
const quote = (value: string): string => `'${value.replace(/'/g, "''").replace(/\n/g, '\\n')}'`;
const list = (values: readonly string[]): string => `{${values.map(quote).join(', ')}}`;
const numbers = (values: readonly number[], digits = 7): string => `[${values.map((value) => String(Number(value.toPrecision(digits)))).join(' ')}]`;
const table = (name: string, rows: string[]): string[] => [`function r = ${name}()`, 'r = {', ...rows.map((text) => `    ${text}`), '    };', 'end', ''];

// ---- the diagrams, level by level
const blockRows: string[] = []; const lineRows: string[] = [];
const draw = (diagram: Diagram, path: string) => {
  const columns = columnsOf(diagram); const rows = new Map<number, number>(); const last = Math.max(...columns.values()) + 1;
  const box = (column: number, high: number): string => {
    const top = rows.get(column) ?? 30; const height = Math.max(30, high * 26); rows.set(column, top + height + 34);
    return `[${40 + column * 150} ${top} ${100 + column * 150} ${top + height}]`;
  };
  const row = (id: string, lib: string, place: string, params: Record<string, string> = {}) => blockRows.push(`${quote(path)}, ${quote(id)}, ${quote(lib)}, ${place}, ${list(Object.entries(params).flat())}`);
  diagram.ins.forEach((name) => row(name, 'simulink/Sources/In1', box(0, 0)));
  for (const block of diagram.blocks) {
    row(block.id, block.sl.lib, box(columns.get(block.id)!, Math.max(block.ins.length, block.outs.length)), block.sl.params);
    if (block.inside) draw(block.inside, `${path}/${block.id}`);
  }
  diagram.outs.forEach((name) => row(name, 'simulink/Sinks/Out1', box(last, 0)));
  const end = (text: string, side: 'ins' | 'outs'): string => {
    if (!text.includes('.')) return `${text}/1`;
    const [id, port] = text.split('.'); return `${id}/${diagram.blocks.find((block) => block.id === id)![side].indexOf(port) + 1}`;
  };
  for (const [from, to] of diagram.wires) lineRows.push(`${quote(path)}, ${quote(end(from, 'outs'))}, ${quote(end(to, 'ins'))}`);
};
/** Names on one level differ in more than upper and lower case. */
const unique = (diagram: Diagram) => {
  const names = [...diagram.ins, ...diagram.outs, ...diagram.blocks.map((block) => block.id)].map((name) => name.toLowerCase());
  const twice = names.filter((name, at) => names.indexOf(name) !== at);
  if (twice.length > 0) throw new Error(`${diagram.title}: ${twice.join(', ')} is used twice`);
  for (const block of diagram.blocks) if (block.inside) unique(block.inside);
};

// ---- the chart: the regions Sensing and Plant are blocks beside it
const inside = states.filter((item) => !item.outside);
type Box = [number, number, number, number];
const place = new Map<string, Box>();
const childrenOf = (name: string) => inside.filter((item) => item.parent === name);
const lineCount = (item: State): number => 1 + ['entry', 'during', 'exit'].filter((key) => item[key as 'entry'] || (item.flag && key !== 'during')).length;
const PAD = 40; const HEAD = 90; const GAP: [number, number] = [150, 110];
const cells = (name: string): Array<[State, [number, number]]> => childrenOf(name).map((item, at) => [item, name === 'Fan_Drive' ? [at % 2, Math.floor(at / 2)] : cellOf(item)]);
const measure = (item: State): { size: [number, number]; widths: number[]; heights: number[] } => {
  const widths: number[] = []; const heights: number[] = [];
  for (const [child, [column, row]] of cells(item.name)) {
    const [w, h] = measure(child).size;
    widths[column] = Math.max(widths[column] ?? 0, w); heights[row] = Math.max(heights[row] ?? 0, h);
  }
  const text = Math.max(...[item.entry, item.during].map((line) => (line ?? '').length));
  if (widths.length === 0) return { size: [Math.min(430, Math.max(220, 90 + text * 5)), Math.max(90, 40 + lineCount(item) * 18 + Math.ceil(text / 60) * 18)], widths, heights };
  const total = (values: number[], gap: number) => values.reduce((a, b) => a + b + gap, -gap);
  return { size: [2 * PAD + total(widths, GAP[0]), HEAD + PAD + total(heights, GAP[1])], widths, heights };
};
const put = (item: State, x: number, y: number) => {
  const { size, widths, heights } = measure(item); place.set(item.name, [x, y, ...size]);
  for (const [child, [column, row]] of cells(item.name)) {
    put(child, x + PAD + widths.slice(0, column).reduce((a, b) => a + b + GAP[0], 0), y + HEAD + heights.slice(0, row).reduce((a, b) => a + b + GAP[1], 0));
  }
};
const stateLabel = (item: State): string => {
  const entry = [item.entry ?? '', item.flag ? `${item.flag} = true;` : ''].filter(Boolean).join(' '); const exit = [item.exit ?? '', item.flag ? `${item.flag} = false;` : ''].filter(Boolean).join(' ');
  const wrap = (text: string) => text.replace(/((?:[^;]*; ){4})/g, '$1\n');
  return [item.name, entry && `entry: ${wrap(entry)}`, item.during && `during: ${wrap(item.during)}`, exit && `exit: ${exit}`].filter(Boolean).join('\n');
};
const arrowLabel = (arrow: Arrow): string => `${arrow.after === undefined ? '' : `after(${arrow.after}, tick)`}${arrow.when ? `[${arrow.when}]` : ''}${arrow.act ? `/{${arrow.act}}` : ''}`;

// ---- what is compared
export const SLOW: ReadonlyArray<readonly [string, number]> = [['duty', 0.01], ['ref', 0.1], ['rpm_forced', 0.05], ['speed_est', 8], ['rpm', 4], ['energy', 0.2], ['run_time', 0.005]];
/** Alternating or switched quantities: the RMS value over 100 ms, so that a commutation one tick later does not matter. */
export const FAST: ReadonlyArray<readonly [string, number]> = [...['ia', 'ib', 'ic'].map((name) => [name, 0.08] as const), ...['va', 'vb', 'vc'].map((name) => [name, 0.2] as const), ...['ea', 'eb', 'ec'].map((name) => [name, 0.05] as const),
  ['idc', 0.05], ['i_peak', 0.08], ['torque', 0.12], ['bemf', 0.25]];
export const EVENTS = ['mode', 'fault', 'retries', 'sector'];
export const SAMPLE = 20; export const WINDOW = 100;
export const rms = (frames: readonly Values[], name: string): number[] => Array.from({ length: Math.floor(frames.length / WINDOW) }, (_, n) =>
  Math.sqrt(frames.slice(n * WINDOW, (n + 1) * WINDOW).reduce((sum, frame) => sum + frame[name] ** 2, 0) / WINDOW));
export const changes = (frames: readonly Values[], name: string): Array<[number, number]> =>
  frames.flatMap((frame, k): Array<[number, number]> => (k > 0 && frame[name] !== frames[k - 1][name] ? [[k, frame[name]]] : []));

export const matlabScript = (adia: readonly Values[], equations: readonly Values[]): string => {
  const parts: Array<[string, Diagram]> = [['Sensing', sensing], ['Speed_Controller', speedLoop], ['Metering', metering], ['Plant', plant]];
  blockRows.length = 0; lineRows.length = 0; place.clear();
  for (const [name, diagram] of parts) { unique(diagram); draw(diagram, name); }
  put(inside[0], 60, 60);
  const box = (name: string) => `[${place.get(name)!.map(Math.round).join(' ')}]`;
  const stateRows = inside.map((item) => {
    const parallel = inside.find((other) => other.name === item.parent)?.and === true;
    return `${quote(item.name)}, ${quote(item.parent)}, ${item.and ? 1 : 0}, ${parallel ? childrenOf(item.parent).indexOf(item) + 1 : 0}, ${box(item.name)}, ${quote(stateLabel(item))}`;
  });
  const starts = inside.filter((item) => inside.find((other) => other.name === item.parent)?.and !== true && childrenOf(item.parent)[0] === item);
  const transitionRows = [...starts.map((item) => `'', ${quote(item.name)}, 1, ''`),
    ...arrows.map((arrow, at) => `${quote(arrow.src)}, ${quote(arrow.dst)}, ${arrows.slice(0, at).filter((other) => other.src === arrow.src).length + 1}, ${quote(arrowLabel(arrow))}`)];
  // Chart inputs: the operator, the DC link and what Sensing computes. What Sensing, the controller, the meter and the plant write is no chart data.
  const fromOutside = ['run', 'vdc', 'speed_ref', 'speed_est', 'bemf', 'i_peak'];
  const elsewhere = new Set([...plant.outs, ...metering.outs, 'extra_load', ...fromOutside]);
  const typeOf = (type: string) => (type === 'bool' ? 'boolean' : type === 'single' ? 'double' : type);
  const dataRows = [
    ...fromOutside.map((name) => `${quote(name)}, 'Input', ${quote(name === 'run' ? 'boolean' : 'double')}, ''`),
    ...data.filter((item) => !elsewhere.has(item.name)).map((item) => `${quote(item.name)}, ${quote(item.scope === 'output' ? 'Output' : item.scope === 'parameter' ? 'Constant' : 'Local')}, ${quote(typeOf(item.type))}, ${quote(item.init)}`),
    ...inside.filter((item) => item.flag).map((item) => `${quote(item.flag!)}, 'Output', 'boolean', 'false'`),
  ];
  const sampled = (frames: readonly Values[], name: string) => numbers(frames.filter((_, k) => k % SAMPLE === 0).map((frame) => frame[name]));
  const input = (name: keyof typeof inputs[number]) => {
    const steps = inputs.flatMap((entry, k) => (k === 0 || entry[name] !== inputs[k - 1][name] ? [[k, Number(entry[name])]] : []));
    return `${quote(name)}, ${quote(name === 'run' ? 'boolean' : 'double')}, ${numbers(steps.map(([k]) => k))}, ${numbers(steps.map(([, value]) => value))}`;
  };
  const template = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'bldc_fan_template.m'), 'utf8');
  return template.replace('%%DATA%%', () => [
    `function n = tick_count()`, `n = ${TICKS + 1};`, 'end', '',
    ...table('input_rows', (['run', 'speed_ref', 'vdc', 'extra_load'] as const).map(input)),
    ...table('part_rows', parts.map(([name, diagram]) => `${quote(name)}, ${list(diagram.ins)}, ${list(diagram.outs)}`)),
    ...table('block_rows', blockRows), ...table('line_rows', lineRows), ...table('state_rows', stateRows), ...table('transition_rows', transitionRows), ...table('data_rows', dataRows),
    ...table('event_rows', EVENTS.map((name) => { const at = changes(adia, name); return `${quote(name)}, ${numbers(at.map(([k]) => k))}, ${numbers(at.map(([, value]) => value))}`; })),
    ...table('slow_rows', SLOW.map(([name, tolerance]) => `${quote(name)}, ${tolerance}, ${sampled(adia, name)}, ${sampled(equations, name)}`)),
    ...table('fast_rows', FAST.map(([name, tolerance]) => `${quote(name)}, ${tolerance}, ${numbers(rms(adia, name))}, ${numbers(rms(equations, name))}`)),
  ].join('\n'));
};

const MODES = ['Standby', 'Align', 'Ramp', 'Run', 'Coast', 'Fault'];
/** The equations of bldcFanReference.ts for the test run, with the names of the chart. */
export const equationsRun = (): Values[] => referenceRun(inputs).map(({ mode, bridge, commutation: _stage, ...rest }) =>
  ({ ...(rest as Values), mode: MODES.indexOf(mode), sector: Number(bridge) }));

/** The comparison of the MATLAB script, for two runs in TypeScript. */
export const compareRuns = (left: readonly Values[], right: readonly Values[]): { same: boolean; lines: string[] } => {
  let same = true; const lines: string[] = [];
  const note = (ok: boolean, text: string) => { same &&= ok; lines.push(`${ok ? 'same     ' : 'DIFFERENT'} ${text}`); };
  for (const name of EVENTS) {
    const a = changes(left, name); const b = changes(right, name);
    const shift = Math.max(0, ...a.map(([k], at) => Math.abs(k - (b[at]?.[0] ?? Infinity))));
    note(a.length === b.length && a.every(([, value], at) => value === b[at][1]) && shift <= 3, `${name}: ${a.length} changes, largest shift ${shift} ms`);
  }
  const distance = (a: number[], b: number[]) => Math.max(...a.map((value, at) => Math.abs(value - b[at])));
  for (const [name, tolerance] of SLOW) { const d = distance(left.filter((_, k) => k % SAMPLE === 0).map((f) => f[name]), right.filter((_, k) => k % SAMPLE === 0).map((f) => f[name])); note(d <= tolerance, `${name}: ${d.toPrecision(3)} of ${tolerance}`); }
  for (const [name, tolerance] of FAST) { const d = distance(rms(left, name), rms(right, name)); note(d <= tolerance, `${name} (RMS): ${d.toPrecision(3)} of ${tolerance}`); }
  return { same, lines };
};
