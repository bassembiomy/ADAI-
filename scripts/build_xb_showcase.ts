/**
 * XB_Showcase: a state machine whose states hold X-Bridges block diagrams (all blocks of xbShowcaseSpec.ts), and the MATLAB
 * script that builds every diagram from Simulink blocks and compares the two, tick by tick.
 *
 *   npx tsx scripts/build_xb_showcase.ts [draft.adia]
 *
 * It writes the draft project (open and save it with scripts/build_xb_in_app.mjs) and scripts/matlab/adia_xb_compare.m
 * with the values ADIA computed. It stops when a diagram never runs, when a run faults, or when the reference simulation
 * and the compiled C differ.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEmptyRepository } from '../src/engine/sysml/model';
import { serializeSysmlProjectState } from '../src/engine/sysml/persistence';
import { createUnifiedProjectPayload } from '../src/utils/adiaProjectPersistence';
import { comparable, execute, front, simulate } from '../src/utils/stateMachine/smChartTestKit';
import { createXBridgesCanvas } from './lib/adiaEditorSession';
import { matlabScript, ranAt } from './lib/xbShowcaseMatlab';
import { arrows, data, diagrams, historyIn, inputs, plain, STEP, TICKS, type Diagram } from './lib/xbShowcaseSpec';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(process.argv[2] ?? resolve(ROOT, 'XB_Showcase.draft.adia'));
const variableId = (name: string) => `var_${name}`;

// ---- a diagram, drawn on the X-Bridges canvas: inputs at the left, outputs at the right
const xbModel = (diagram: Diagram) => {
  let model: Record<string, unknown> = {};
  const canvas = createXBridgesCanvas({ commitXBridges: (_id: string, nodes: unknown, edges: unknown, mappings: unknown) => { model = { nodes, edges, mappings }; } } as never);
  const depth = new Map<string, number>();
  const depthOf = (id: string, seen: string[] = []): number => {
    const known = depth.get(id); if (known !== undefined) return known;
    if (seen.includes(id)) return 0;
    const before = diagram.wires.filter(([, to]) => to.split('.')[0] === id).map(([from]) => from.split('.')[0]).filter((from) => !diagram.ins.includes(from));
    const value = before.length === 0 ? 1 : 1 + Math.max(...before.map((from) => depthOf(from, [...seen, id])));
    depth.set(id, value); return value;
  };
  const rows = new Map<number, number>();
  const last = 1 + Math.max(...diagram.blocks.map((block) => depthOf(block.id)));
  const at = (column: number): [number, number] => { const row = rows.get(column) ?? 0; rows.set(column, row + 1); return [40 + column * 300, 60 + row * 170]; };
  diagram.ins.forEach((name) => canvas.addBlock('Inport', `In_${name}`, ...at(0), { name }));
  diagram.blocks.forEach((block) => canvas.addBlock(block.type, block.id, ...at(depthOf(block.id)), { ...block.params }));
  diagram.outs.forEach((name) => canvas.addBlock('Outport', `Out_${name}`, ...at(last), { name }));
  for (const [from, to] of diagram.wires) {
    const source = diagram.ins.includes(from) ? [`In_${from}`, 'out'] : from.split('.');
    const target = diagram.outs.includes(to) ? [`Out_${to}`, 'in'] : to.split('.');
    canvas.connect(source[0], source[1], target[0], target[1]);
  }
  diagram.ins.forEach((name) => canvas.map('in', variableId(name), `In_${name}`));
  diagram.outs.forEach((name) => canvas.map('out', variableId(name), `Out_${name}`));
  canvas.commit(diagram.name);
  return { ...model, solver: { kind: 'euler', stepSeconds: STEP }, policy: { memory: 'reset', numericFault: 'escalate' } };
};

// ---- the chart, with the fields the editor writes
const all: Array<{ name: string; parent: string; entry?: string; and?: boolean; diagram?: Diagram }> = [...plain, ...diagrams.map((diagram) => ({ name: diagram.name, parent: diagram.parent, diagram }))];
const childrenOf = (parent: string) => all.filter((item) => item.parent === parent);
const states = all.map((item) => {
  const at = childrenOf(item.parent).indexOf(item); const parallel = all.find((other) => other.name === item.parent)?.and === true;
  return {
    id: item.name, name: item.name, x: 60 + (at % 3) * 360, y: 90 + Math.floor(at / 3) * 260, width: 240, height: 130, entry: item.entry ?? '', during: '', exit: '',
    isActive: false, color: item.diagram ? '#4caf50' : '#4a7fb5', parentId: item.parent ? `layer_${item.parent}` : 'root', children: [], priority: (at + 1) * 10, isParallel: parallel, regionId: null,
    autostart: parallel || at === 0, historyType: 'none', internalTransitions: '', ...(item.diagram ? { isXBridges: true, xBridgesModel: xbModel(item.diagram) } : {}),
  };
});
const junctions = [{ id: 'WorkHistory', x: 60, y: 640, name: 'H', color: '#ff9900', parentId: historyIn, type: 'history', autostart: false }];
const transitions = arrows.map((arrow, at) => ({
  id: `t${String(at + 1).padStart(2, '0')}`, sourceId: arrow.src, targetId: arrow.dst, condition: arrow.when ?? '', conditionAction: '', action: '', hasControlPoint: false,
  order: arrows.slice(0, at).filter((other) => other.src === arrow.src).length + 1, afterTicks: arrow.after ?? null, type: arrow.after === undefined ? 'condition' : arrow.when ? 'and' : 'after',
}));
const variables = data.map((item) => ({
  id: variableId(item.name), name: item.name, type: item.type, initialValue: item.init, currentValue: item.type === 'bool' ? false : Number(item.init),
  visibleInScope: true, overflowPolicy: 'saturate', scope: item.scope,
}));
const layers = ['', ...all.filter((item) => childrenOf(item.name).length > 0).map((item) => item.name)].map((parent) => {
  const names = childrenOf(parent).map((item) => item.name);
  return {
    id: parent ? `layer_${parent}` : 'root', name: parent || 'Root', parentStateId: parent || null, stateIds: names, junctionIds: parent === historyIn ? ['WorkHistory'] : [],
    decomposition: all.find((item) => item.name === parent)?.and ? 'AND' : 'OR', transitionIds: transitions.filter((t) => names.includes(t.sourceId)).map((t) => t.id),
  };
});
const chart = { tickMs: 10, safetyMode: false, states, junctions, transitions, variables, layers, functions: [], enumTypes: [] };

// ---- check it: accepted, every diagram runs more than once, simulation = compiled C
const model = { schemaVersion: 5, ...chart };
const { ir, errors } = front(model);
if (ir === undefined || errors.length > 0) throw new Error(`refused:\n${errors.slice(0, 25).map((e) => e.message).join('\n')}`);
const ops = inputs.slice(1);
const frames = simulate(model, ops);
const fault = frames.findIndex((frame) => frame.fault);
if (fault >= 0) throw new Error(`the simulation faults at tick ${fault}, active: ${frames[fault].active}`);
for (const diagram of diagrams) {
  const ran = ranAt(frames, diagram.name); const starts = ran.filter((on, k) => on && !ran[k - 1]).length;
  console.log(`${diagram.name}: ${ran.filter(Boolean).length} steps in ${starts} activations`);
  if (starts < 2) throw new Error(`${diagram.name} is not entered twice`);
}
const directory = mkdtempSync(join(tmpdir(), 'xb-'));
const compiled = comparable(execute(directory, model, ops));
rmSync(directory, { recursive: true, force: true });
// The C library rounds the last digit of sin, cos, asinh ... in its own way: a value may differ by single-precision rounding.
const rounding = new Map<string, number>();
comparable(frames).forEach((frame, k) => {
  if (frame.active !== compiled[k].active || frame.fault !== compiled[k].fault) throw new Error(`simulation and C differ at tick ${k}: ${frame.active} / ${compiled[k].active}`);
  for (const [name, value] of Object.entries(frame.values)) {
    const difference = Math.abs(value - compiled[k].values[name]);
    if (!(difference <= 1e-6 * Math.max(1, Math.abs(value)))) throw new Error(`simulation and C differ at tick ${k}: ${name} ${value} / ${compiled[k].values[name]}`);
    if (difference > 0) rounding.set(name, Math.max(rounding.get(name) ?? 0, difference));
  }
});
console.log(`last digit differs between simulation and C: ${[...rounding].map(([name, value]) => `${name} ${value.toExponential(1)}`).join(', ') || 'nowhere'}`);
console.log(`${states.length} states, ${diagrams.length} diagrams, ${diagrams.flatMap((d) => d.blocks).length} blocks; simulation = compiled C in all ${TICKS + 1} ticks`);

const saved = serializeSysmlProjectState(createEmptyRepository(), {}, {});
writeFileSync(OUT, `${JSON.stringify(createUnifiedProjectPayload({
  version: 'v2.4 ENGINE', projectName: 'XB_Showcase', ...chart, view: { scale: 0.6, offsetX: 40, offsetY: 40 }, interfaceRealizations: [], customStereotypes: [], hmiComponents: [],
  vlabNodes: [], vlabEdges: [], globalXBridgesNodes: [], globalXBridgesEdges: [], entropyNodes: [], entropyEdges: [], openTabs: ['statemachine'], diagramNavigationStack: [],
  blocks: [], relationships: [], parts: [], connectors: [], sysmlRepository: saved.sysmlRepository, sysmlCoordinates: saved.sysmlCoordinates, diagramPresentations: saved.diagramPresentations,
} as never, () => new Date('2026-12-26T00:00:00Z')), null, 1)}\n`);
console.log(`wrote ${OUT}`);
const script = resolve(ROOT, 'scripts/matlab/adia_xb_compare.m');
// The small chart of the last part of the script: in which ticks a diagram runs (Count), and the first step of a Rate Limiter.
const timing = [['retain', 0], ['retain', 1]].flatMap(([memory, first]) => {
  const state = (name: string, at: number, xb?: Diagram) => ({ ...states[0], id: name, name, parentId: 'root', isParallel: false, autostart: at === first, priority: at + 1, entry: '', ...(xb ? { isXBridges: true, xBridgesModel: { ...xbModel(xb), policy: { memory, numericFault: 'escalate' } } } : {}) });
  const count: Diagram = { name: 'Run', parent: '', title: '', ins: [], outs: ['tz_first', 'rl_inherit'], blocks: [
    { id: 'Hundred', type: 'Constant', params: { value: 100 }, ins: [], outs: ['out'], sl: { lib: '' } },
    { id: 'Count', type: 'INTEGRATOR_DISCRETE', params: { method: 'forward_euler', sample_time: STEP, initial_condition: 0 }, ins: ['u'], outs: ['y'], sl: { lib: '' } },
    { id: 'Rate', type: 'RATE_LIMITER', params: { risingSlewRate: 50, fallingSlewRate: -50, initialCondition: 0 }, ins: ['u'], outs: ['y'], sl: { lib: '' } }],
    wires: [['Hundred.out', 'Count.u'], ['Hundred.out', 'Rate.u'], ['Count.y', 'tz_first'], ['Rate.y', 'rl_inherit']] };
  const arrow = (id: string, sourceId: string, targetId: string, afterTicks: number) => ({ ...transitions[0], id, sourceId, targetId, afterTicks, order: 1 });
  const ran = simulate({ schemaVersion: 5, ...chart, states: [state('Rest', 0), state('Run', 1, count)], junctions: [], transitions: [arrow('a', 'Rest', 'Run', 3), arrow('b', 'Run', 'Rest', 5)],
    variables: variables.filter((item) => ['tz_first', 'rl_inherit'].includes(item.name)), layers: [{ id: 'root', name: 'Root', parentStateId: null, stateIds: ['Rest', 'Run'], junctionIds: [], transitionIds: ['a', 'b'], decomposition: 'OR' }] },
  Array(19).fill('tick'));
  return ['tz_first', 'rl_inherit'].map((name) => ran.map((frame) => Number(frame.values[name].toPrecision(6))));
});
writeFileSync(script, matlabScript(frames, timing));
console.log(`wrote ${script}`);
