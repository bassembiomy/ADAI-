/** Writes scripts/matlab/adia_xb_compare.m: the diagrams of xbShowcaseSpec.ts as Simulink blocks, with ADIA's values. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Frame } from '../../src/utils/stateMachine/smChartTestKit';
import { data, diagrams, inputs, type Diagram, type XbBlock } from './xbShowcaseSpec';

/** The ticks in which the diagram of a state makes a step: its during ticks (active before and after the tick). */
export const ranAt = (frames: readonly Frame[], state: string): boolean[] => {
  const active = frames.map((frame) => frame.active.split(',').includes(state));
  return active.map((on, k) => on && k > 0 && active[k - 1]);
};

const quote = (value: string): string => `'${value.replace(/'/g, "''")}'`;
const list = (values: readonly string[]): string => `{${values.map(quote).join(', ')}}`;
const numbers = (values: ReadonlyArray<number | boolean>): string => `[${values.map(Number).join(' ')}]`;

/** Left to right in the order of the signal flow; a loop stays where it starts. */
const boxes = (names: readonly string[], lines: ReadonlyArray<readonly [string, string]>): Map<string, string> => {
  const depth = new Map(names.map((name) => [name, 1]));
  for (let round = 0; round < names.length; round += 1) {
    for (const [from, to] of lines) if (depth.has(from) && depth.has(to) && names.indexOf(from) < names.indexOf(to)) depth.set(to, Math.max(depth.get(to)!, depth.get(from)! + 1));
  }
  const rows = new Map<number, number>();
  return new Map(names.map((name) => {
    const column = depth.get(name)!; const row = rows.get(column) ?? 0; rows.set(column, row + 1);
    const x = 40 + column * 130; const y = 40 + row * 80;
    return [name, `[${x} ${y} ${x + 60} ${y + 44}]`];
  }));
};

const head = (port: string): string => port.split(/[./]/)[0];

const rowsOf = (diagram: Diagram): { blocks: string[]; lines: string[] } => {
  const D = quote(diagram.name);
  const byId = new Map(diagram.blocks.map((block) => [block.id, block]));
  const port = (text: string, side: 'ins' | 'outs'): string => {
    if (!text.includes('.')) return `${text}/1`;
    const [id, name] = text.split('.'); const at = byId.get(id)![side].indexOf(name);
    if (at < 0) throw new Error(`${diagram.name}: ${text} has no Simulink port`);
    return `${id}/${at + 1}`;
  };
  const place = boxes(diagram.blocks.map((block) => block.id), diagram.wires.map(([a, b]) => [head(a), head(b)] as const));
  const row = (where: string, lib: string, box: string, params: Record<string, string> = {}) => `${D}, ${quote(where)}, ${quote(lib)}, ${box}, ${list(Object.entries(params).flat())}`;
  const blocks: string[] = []; const lines: string[] = [];
  const nested = (block: XbBlock) => {
    if (!('parts' in block.sl)) return;
    const { parts } = block.sl;
    const inner = boxes(parts.map((part) => part.id), block.sl.lines.map(([a, b]) => [head(a), head(b)] as const));
    block.ins.forEach((name, at) => blocks.push(row(`${block.id}/i_${name}`, 'simulink/Sources/In1', `[30 ${40 + at * 60} 60 ${54 + at * 60}]`)));
    block.outs.forEach((name, at) => blocks.push(row(`${block.id}/o_${name}`, 'simulink/Sinks/Out1', `[900 ${40 + at * 60} 930 ${54 + at * 60}]`)));
    for (const part of parts) blocks.push(row(`${block.id}/${part.id}`, part.lib, inner.get(part.id)!, part.params));
    const at = (text: string) => { const [id, n] = text.split('/'); return id === 'in' ? `i_${block.ins[Number(n) - 1]}/1` : id === 'out' ? `o_${block.outs[Number(n) - 1]}/1` : text; };
    for (const [from, to] of block.sl.lines) lines.push(`${D}, ${quote(block.id)}, ${quote(at(from))}, ${quote(at(to))}`);
  };
  for (const block of diagram.blocks) {
    blocks.push('parts' in block.sl ? row(block.id, 'built-in/Subsystem', place.get(block.id)!) : row(block.id, block.sl.lib, place.get(block.id)!, block.sl.params));
    nested(block);
  }
  for (const [from, to] of diagram.wires) lines.push(`${D}, '', ${quote(port(from, 'outs'))}, ${quote(port(to, 'ins'))}`);
  return { blocks, lines };
};

/** `timing`: ADIA's values for the three charts of timing_chart. */
export const matlabScript = (frames: readonly Frame[], timing: ReadonlyArray<readonly number[]>): string => {
  const template = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'xb_template.m'), 'utf8');
  const table = (name: string, rows: string[]) => [`function r = ${name}()`, 'r = {', ...rows.map((text) => `    ${text}`), '    };', 'end', ''];
  const width = Math.max(...diagrams.map((diagram) => diagram.outs.length));
  const parts = diagrams.map(rowsOf);
  return template.replace('%%DATA%%', () => [
    ...table('diagram_rows', diagrams.map((diagram) => {
      const ran = ranAt(frames, diagram.name);
      const values = diagram.outs.map((name) => numbers(frames.filter((_, k) => ran[k]).map((frame) => frame.values[name])));
      return [quote(diagram.name), quote(diagram.title), list(diagram.ins), list(diagram.outs), numbers(ran), ...values, ...Array<string>(width - values.length).fill('[]')].join(', ');
    })),
    ...table('block_rows', parts.flatMap((part) => part.blocks)), ...table('line_rows', parts.flatMap((part) => part.lines)),
    'function v = input_values()', ...data.filter((item) => item.scope === 'input').map(({ name, type }) =>
      `v.${name} = struct('type', ${quote(type === 'bool' ? 'boolean' : type === 'single' ? 'double' : type)}, 'data', ${numbers(inputs.map((entry) => entry[name as keyof typeof entry]))});`), 'end', '',
    'function text = timing_text()', `text = ${list(timing.map((values) => `[${values.join(' ')}]`))};`, 'end',
  ].join('\n'));
};
