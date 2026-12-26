/** Writes scripts/matlab/adia_sm500_compare.m: the chart of sm500Spec.ts as Stateflow API calls, with ADIA's values. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Frame } from '../../src/utils/stateMachine/smChartTestKit';
import { probes, probeValues } from './sm500Probes';
import { data, events, inputs, junctions, modules, states, transitions, type DataSpec, type StateSpec, type TransitionSpec } from './sm500Spec';

const quote = (value: string): string => `'${value.replace(/'/g, "''").replace(/\n/g, '\\n')}'`;

/** ADIA text to Stateflow text; `a % b` becomes a - a / b * b, because `%` starts a comment in a Stateflow label. */
export const toStateflow = (source: string): string => source.replace(/\{\{.*?\|(.*?)\}\}/g, '$1')
  .replace(/(\([^()]*\)|\w+) % (\w+)/g, '($1 - $1 / $2 * $2)');

const inner = (item: StateSpec): string => `${item.name}_I`;

const stateLabel = (item: StateSpec, actions: { entry: string; during: string; exit: string }): string => {
  const during = `${actions.during}${item.xb ? ` ${item.xb.sfDuring}` : ''}`;
  return [item.name, `entry: ${actions.entry}${item.xb?.sfEntry ? ` ${item.xb.sfEntry}` : ''}`, `during: ${during}`,
    ...(item.every ? [`on every(${item.every.n}, ${item.every.unit}): ${item.every.act}`] : []),
    ...(item.on ?? []).map(([event, action]) => `on ${event}: ${action}`), `exit: ${actions.exit}`].map(toStateflow).join('\n');
};

const transitionLabel = (t: TransitionSpec, actions: { conditionAction: string; action: string }): string => {
  const condition = t.sfWhen ?? t.c ?? '';
  const time = t.after === undefined ? '' : `${t.op ?? 'after'}(${t.after}, ${t.unit})`;
  const head = t.or ? `[${time} || ${condition}]` : `${t.ev ?? time}${condition ? `[${condition}]` : ''}`;
  return toStateflow(`${head}${actions.conditionAction ? `{${actions.conditionAction}}` : ''}${actions.action ? `/{${actions.action}}` : ''}`);
};

// ---- positions: every state holds its substates; junctions stand in a strip at the left
type Box = [number, number, number, number];
const LEAF: [number, number] = [220, 110];
const HEADER = 100; const STRIP = 150; const GAP_X = 110; const GAP_Y = 90;
const layout = () => {
  const size = new Map<string, [number, number]>();
  const place = new Map<string, Box>();
  const children = (name: string) => states.filter((item) => item.parent === name);
  const strip = (name: string) => junctions.filter((item) => item.parent === name).length;
  const columnsOf = (name: string) => (name === 'Plant' ? 7 : Math.max(1, Math.ceil(Math.sqrt(children(name).length))));
  const grid = (name: string) => {
    const list = children(name); const columns = columnsOf(name);
    const widths = Array<number>(columns).fill(0); const heights = Array<number>(Math.ceil(list.length / columns)).fill(0);
    list.forEach((item, at) => {
      const [w, h] = measure(item.name); const c = at % columns; const r = Math.floor(at / columns);
      widths[c] = Math.max(widths[c], w); heights[r] = Math.max(heights[r], h);
    });
    return { list, columns, widths, heights };
  };
  const measure = (name: string): [number, number] => {
    const known = size.get(name);
    if (known) return known;
    const sum = (values: number[], gap: number) => values.reduce((a, b) => a + b + gap, 0);
    const { list, widths, heights } = grid(name);
    const result: [number, number] = list.length === 0 ? LEAF
      : [STRIP + sum(widths, GAP_X), Math.max(HEADER + sum(heights, GAP_Y), HEADER + strip(name) * 90 + 40)];
    size.set(name, result);
    return result;
  };
  const put = (name: string, x: number, y: number) => {
    const [w, h] = measure(name);
    place.set(name, [x, y, w, h]);
    junctions.filter((item) => item.parent === name).forEach((item, at) => place.set(item.name, [x + 35, y + HEADER + at * 90, 20, 20]));
    const { list, columns, widths, heights } = grid(name);
    list.forEach((item, at) => put(item.name, x + STRIP + widths.slice(0, at % columns).reduce((a, b) => a + b + GAP_X, 0),
      y + HEADER + heights.slice(0, Math.floor(at / columns)).reduce((a, b) => a + b + GAP_Y, 0)));
  };
  put('Plant', 50, 100);
  for (const item of states) if (item.guarded) { const [x, y, w, h] = place.get(item.name)!; place.set(inner(item), [x + w / 2, y + h - 35, 20, 20]); }
  return place;
};

/** The innermost state that holds both ends: the arrow must stay inside it, or Stateflow leaves and enters it again. */
const holder = (t: TransitionSpec): string => {
  const parentOf = (name: string): string => states.find((item) => item.name === name)?.parent ?? junctions.find((item) => item.name === name)?.parent ?? '';
  const above = (name: string): string[] => { const parent = parentOf(name); return parent ? [parent, ...above(parent)] : []; };
  return above(t.src).find((name) => above(t.dst).includes(name)) ?? '';
};

const typeOf = (item: DataSpec): string => (item.enumType ? `Enum: ${item.enumType}`
  : item.fraction !== undefined ? `fixdt(${item.type.startsWith('u') ? 0 : 1},${item.type.replace(/\D/g, '')},${item.fraction})`
    : item.type === 'bool' ? 'boolean' : item.type);

const rows = (name: string, list: string[]): string[] => [`function r = ${name}()`, 'r = {', ...list.map((row) => `    ${row}`), '    };', 'end', ''];

export const matlabScript = (frames: readonly Frame[], actionsOf: (item: StateSpec) => { entry: string; during: string; exit: string },
  transitionActions: (t: TransitionSpec) => { conditionAction: string; action: string }): string => {
  const place = layout();
  const box = (name: string) => `[${place.get(name)!.map((v) => Math.round(v)).join(' ')}]`;
  const adia = probeValues();
  const template = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'sm500_template.m'), 'utf8');
  const guarded = states.filter((item) => item.guarded);
  const stateRows = states.map((item) => {
    const siblings = states.filter((other) => other.parent === item.parent);
    const order = states.find((other) => other.name === item.parent)?.and ? siblings.indexOf(item) + 1 : 0;
    return `${item.module + 1}, ${quote(item.name)}, ${quote(item.parent)}, ${item.and ? 1 : 0}, ${order}, ${box(item.name)}, ${quote(stateLabel(item, actionsOf(item)))}`;
  });
  const junctionRows = [...junctions.map((item) => `${item.module + 1}, ${quote(item.name)}, ${quote(item.parent)}, ${quote(item.type === 'junction' ? 'CONNECTIVE' : 'HISTORY')}, ${box(item.name)}`),
    ...guarded.map((item) => `${item.module + 1}, ${quote(inner(item))}, ${quote(item.name)}, 'CONNECTIVE', ${box(inner(item))}`)];
  const isDefault = (item: StateSpec) => {
    const parent = states.find((other) => other.name === item.parent);
    return parent?.and !== true && states.find((other) => other.parent === item.parent) === item && !junctions.some((j) => j.isDefault && j.parent === item.parent);
  };
  const starts = [...states.filter(isDefault).map((item) => [item.module, item.name] as const), ...junctions.filter((j) => j.isDefault).map((j) => [j.module, j.name] as const)];
  const transitionRows = [...starts.map(([module, name]) => `${module + 1}, '', ${quote(name)}, 1, 0, '', ''`),
    ...transitions.map((t) => `${t.module + 1}, ${quote(t.src)}, ${quote(t.dst)}, ${t.order}, ${t.inner ? 1 : 0}, ${quote(transitionLabel(t, transitionActions(t)))}, ${quote(t.inner ? t.src : holder(t))}`),
    ...guarded.map((item) => `${item.module + 1}, ${quote(item.name)}, ${quote(inner(item))}, 1, 1, ${quote(toStateflow(`[${item.guarded![0]}]{${item.guarded![1]}}`))}, ${quote(item.name)}`)];
  const dataRows = data.filter((item) => item.scope !== 'input').map((item) => {
    const scope = item.scope === 'output' ? 'Output' : item.scope === 'local' ? 'Local' : 'Constant';
    return `${(item.module < -1 ? -2 - item.module : item.module) + 1}, ${quote(item.name)}, ${quote(typeOf(item))}, ${quote(item.init)}, '${scope}', ${quote(item.size ? `[${item.size.join(' ')}]` : '')}`;
  });
  const outputs = data.filter((item) => item.scope === 'output');
  const expected = outputs.map((item) => {
    const tolerance = item.fraction === undefined && item.type === 'double' ? '1e-9' : item.type === 'single' ? '1e-5' : '0';
    return `${item.module + 1}, ${quote(item.name)}, ${tolerance}, [${frames.map((frame) => String(frame.values[item.name])).join(' ')}]`;
  });
  return template.replace('%%DATA%%', () => [
    ...rows('module_titles', modules.map(quote)), ...rows('state_rows', stateRows), ...rows('junction_rows', junctionRows), ...rows('transition_rows', transitionRows), ...rows('data_rows', dataRows),
    ...rows('event_rows', events.map((name) => `${Number(name.slice(-2))}, ${quote(name)}`)), ...rows('expected_rows', expected),
    ...rows('probe_rows', probes.map(({ a, b, c, text }, at) => `${[a, b, c].map(([t, v]) => `${quote(t)}, ${quote(String(v))}`).join(', ')}, ${quote(text)}, ${adia[at].join(', ')}`)),
    'function [x, u, go] = input_values()', `x = [${inputs.x.join(' ')}];`, `u = [${inputs.u.join(' ')}];`, `go = [${inputs.go.join(' ')}];`, 'end', '',
  ].join('\n'));
};
