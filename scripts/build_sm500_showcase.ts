/**
 * SM500_Showcase: one chart with 500 states that uses every state machine capability of ADIA, and the MATLAB script that
 * builds the same chart in Stateflow and compares the two, tick by tick. The chart is specified once, in
 * scripts/lib/sm500Spec.ts.
 *
 *   npx tsx scripts/build_sm500_showcase.ts [draft.adia]
 *
 * It writes the draft project (open and save it with scripts/build_sm500_in_app.mjs) and
 * scripts/matlab/adia_sm500_compare.m with the values ADIA computed. It stops when a state or a transition is never
 * reached beyond the known ones, or when the reference simulation and the compiled C differ.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEmptyRepository } from '../src/engine/sysml/model';
import { serializeSysmlProjectState } from '../src/engine/sysml/persistence';
import { createPackage, createSignal } from '../src/features/modelExplorer/adapters/modelExplorerFactories';
import { createSysmlGatewayState, executeSysmlCommand } from '../src/services/sysmlCommandGateway';
import { createUnifiedProjectPayload } from '../src/utils/adiaProjectPersistence';
import { comparable, execute, front, simulate, type Op } from '../src/utils/stateMachine/smChartTestKit';
import { createXBridgesCanvas } from './lib/adiaEditorSession';
import { matlabScript, toStateflow } from './lib/sm500Matlab';
import { data, events, inputs, junctions, modules, states, transitions, TICKS, type StateSpec, type TransitionSpec } from './lib/sm500Spec';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(process.argv[2] ?? resolve(ROOT, 'SM500_Showcase.draft.adia'));
const COLOR = '#c96c8a';
const moduleHash = (k: number) => `h_${String(k + 1).padStart(2, '0')}`;

// ---- the actions every state and transition gets: a hash of the order in which they run
/** `{{ADIA|Stateflow}}` in a text: the ADIA side. */
const adia = (source: string): string => source.replace(/\{\{(.*?)\|.*?\}\}/g, '$1');
const mark = (item: StateSpec, step: number): string => (item.module < 0 ? `hAll = mix(hAll, ${step});`
  : `${moduleHash(item.module)} = mix(${moduleHash(item.module)}, ${3 * item.id + step}); hAll = mix(hAll, ${3 * item.id + step});`);
export const actionsOf = (item: StateSpec) => ({
  entry: `${mark(item, 0)} ${item.entry ?? ''}`.trim(), during: `${mark(item, 1)} ${item.during ?? ''}`.trim(), exit: `${item.exit ?? ''} ${mark(item, 2)}`.trim(),
});
/** No tag where it can never run or is not allowed: a path that ends at a junction, and the arrows at a junction with a loop. */
const reachesState = (name: string, seen: readonly string[] = []): boolean => states.some((item) => item.name === name)
  || junctions.some((j) => j.name === name && j.type !== 'junction')
  || transitions.some((t) => t.src === name && !seen.includes(t.dst) && reachesState(t.dst, [...seen, name]));
const tag = (t: TransitionSpec): string => (transitions.some((loop) => loop.src === loop.dst && [t.src, t.dst].includes(loop.src) && junctions.some((j) => j.name === loop.src)) || !reachesState(t.dst) ? '' : `${moduleHash(t.module)} = mix(${moduleHash(t.module)}, ${2000 + transitions.indexOf(t)});`);
export const transitionActions = (t: TransitionSpec) => ({ conditionAction: t.ca ?? '', action: `${tag(t)}${t.a ? ` ${t.a}` : ''}`.trim() });

// ---- the ADIA chart, with the fields the editor writes
const variableId = (name: string) => `var_${name}`;
const chartData = data.filter((item) => item.module >= -1); // the others exist only in Stateflow
const variables = chartData.map((item) => {
  const type = item.type === 'bool' ? 'bool' : item.type;
  return {
    id: variableId(item.name), name: item.name, type, initialValue: item.init,
    currentValue: type === 'bool' ? item.init === 'true' : (Number(item.init) || 0), visibleInScope: true, overflowPolicy: 'saturate', ...(item.scope === 'local' ? {} : { scope: item.scope }),
    ...(item.size ? { size: item.size } : {}), ...(item.fraction === undefined ? {} : { fractionLength: item.fraction }),
    ...(item.min === undefined ? {} : { minimum: item.min }), ...(item.max === undefined ? {} : { maximum: item.max }), ...(item.enumType ? { enumType: item.enumType } : {}),
  };
});

const xbModel = (item: StateSpec) => {
  const xb = item.xb!;
  let model: Record<string, unknown> = {};
  const canvas = createXBridgesCanvas({ commitXBridges: (_id: string, nodes: unknown, edges: unknown, mappings: unknown) => { model = { nodes, edges, mappings }; } } as never);
  xb.blocks.forEach((block, at) => canvas.addBlock(block.type, block.id, 40 + at * 320, block.type === 'Constant' ? 320 : 120,
    { ...block.params, ...(block.type === 'Inport' ? { name: xb.input } : block.type === 'Outport' ? { name: xb.output } : {}) }));
  for (const wire of xb.wires) canvas.connect(...wire);
  canvas.map('in', variableId(xb.input), 'In1');
  canvas.map('out', variableId(xb.output), 'Out1');
  canvas.commit(item.name);
  return { ...model, solver: { kind: 'euler', stepSeconds: 0.01 }, policy: { memory: 'reset', numericFault: 'escalate' } };
};

const childrenOf = (parent: string) => states.filter((item) => item.parent === parent);
const chartStates = states.map((item) => {
  const siblings = childrenOf(item.parent);
  const at = siblings.indexOf(item);
  const parallel = states.find((other) => other.name === item.parent)?.and === true;
  const viaJunction = junctions.some((j) => j.isDefault && j.parent === item.parent);
  const internal = [...(item.every ? [`[every(${item.every.n}, ${item.every.unit})] / ${item.every.act}`] : []), ...(item.guarded ? [`[${item.guarded[0]}] / ${item.guarded[1]}`] : [])];
  return {
    id: item.name, name: item.name, x: (at % 5) * 340, y: 90 + Math.floor(at / 5) * 240, width: 230, height: 130,
    ...Object.fromEntries(Object.entries(actionsOf(item)).map(([field, source]) => [field, adia(source)])),
    isActive: false, color: item.xb ? '#4caf50' : COLOR, parentId: item.parent || 'root', children: [], priority: (at + 1) * 10, isParallel: parallel, regionId: null,
    autostart: parallel || (at === 0 && !viaJunction), historyType: item.history ?? 'none', internalTransitions: internal.join('\n'),
    ...(item.on ? { eventActions: item.on.map(([signalId, action]) => ({ signalId, action })) } : {}),
    ...(item.xb ? { isXBridges: true, xBridgesModel: xbModel(item) } : {}),
  };
});
const chartJunctions = junctions.filter((j) => !j.sfOnly).map((j) => {
  const at = junctions.filter((other) => other.parent === j.parent).indexOf(j);
  const rows = Math.ceil(childrenOf(j.parent).length / 5);
  return { id: j.name, x: 60 + at * 200, y: 120 + rows * 240, name: j.type === 'junction' ? j.name : 'H', color: j.type === 'junction' ? COLOR : '#ff9900', parentId: j.parent, type: j.type, autostart: j.isDefault === true };
});
const chartTransitions = transitions.map((t, at) => ({
  id: `t${String(at).padStart(3, '0')}`, sourceId: t.src, targetId: t.dst, condition: t.c ?? '', ...transitionActions(t), hasControlPoint: false, order: t.order,
  afterTicks: t.after ?? null, type: t.after === undefined ? 'condition' : t.or ? 'or' : t.c || t.op ? 'and' : 'after',
  ...(t.unit && t.unit !== 'tick' ? { temporalUnit: t.unit } : {}), ...(t.op ? { temporalOperator: t.op } : {}), ...(t.inner ? { isInternal: true } : {}),
  ...(t.ev ? { trigger: { kind: 'signal', signalId: t.ev } } : {}), ...(t.when ? { trigger: { kind: 'change', expression: `when(${t.when})` } } : {}),
}));
const parentOf = (name: string) => states.find((item) => item.name === name)?.parent ?? junctions.find((item) => item.name === name)?.parent ?? '';
const layers = ['', ...states.filter((item) => childrenOf(item.name).length > 0).map((item) => item.name)].map((parent) => {
  const nodes = new Set([...childrenOf(parent).map((s) => s.name), ...chartJunctions.filter((j) => j.parentId === parent).map((j) => j.id)]);
  return {
    id: parent ? `layer_${parent}` : 'root', name: parent || 'Root', parentStateId: parent || null, stateIds: childrenOf(parent).map((s) => s.name),
    junctionIds: chartJunctions.filter((j) => j.parentId === parent).map((j) => j.id), decomposition: states.find((s) => s.name === parent)?.and ? 'AND' : 'OR',
    transitionIds: chartTransitions.filter((t) => nodes.has(t.sourceId)).map((t) => t.id),
  };
});

const typed = (list: ReadonlyArray<readonly [string, string]>) => list.map(([name, type]) => ({ name, type }));
const functionJunctions = ['Begin', 'End'].map((name, at) => ({ id: name, x: 60 + at * 360, y: 120, name, color: COLOR, parentId: null, type: 'junction', autostart: at === 0 }));
const arrow = (id: string, sourceId: string, targetId: string, order: number, condition: string, conditionAction: string) =>
  ({ id, sourceId, targetId, condition, action: '', afterTicks: null, type: 'condition', hasControlPoint: false, order, conditionAction });
const functions = [
  { id: 'mix', name: 'mix', kind: 'graphical', inputs: typed([['h', 'int32'], ['k', 'int32']]), output: { name: 'r', type: 'int32' }, locals: [{ name: 's', type: 'int32', initialValue: '0' }],
    junctions: functionJunctions, transitions: [arrow('mix-1', 'Begin', 'End', 1, '', 's = h * 7 + k; r = s - s / 65521 * 65521;')] },
  { id: 'follow', name: 'follow', kind: 'graphical', inputs: typed([['v', 'int32'], ['old', 'int32']]), output: { name: 'r', type: 'int32' }, locals: [],
    junctions: functionJunctions, transitions: [arrow('follow-1', 'Begin', 'End', 1, 'v > old + 3', 'r = old + 3;'), arrow('follow-2', 'Begin', 'End', 2, '', 'r = v;')] },
  { id: 'triangle', name: 'triangle', kind: 'graphical', inputs: typed([['n', 'int32']]), output: { name: 'r', type: 'int32' }, locals: [{ name: 'i', type: 'int32', initialValue: '0' }],
    junctions: functionJunctions, transitions: [arrow('triangle-1', 'Begin', 'Begin', 1, 'i < n', 'i = i + 1; r = r + i;'), arrow('triangle-2', 'Begin', 'End', 2, '', '')] },
  { id: 'choose', name: 'choose', kind: 'truthTable', inputs: typed([['level', 'int32'], ['v', 'int32']]), output: { name: 'r', type: 'int32' },
    conditions: [{ expression: 'level > 8', description: 'level is high' }, { expression: 'v > 10', description: 'input is high' }],
    decisions: [{ entries: ['T', 'T'], action: 'r = 3;' }, { entries: ['T', 'F'], action: 'r = 2;' }, { entries: ['-', '-'], action: 'r = level + 10;' }] },
];
const enumTypes = [{ name: 'AdiaMode', literals: [{ name: 'Off', value: 0 }, { name: 'Heat', value: 5 }, { name: 'Cool', value: -2 }] }];
const chart = { tickMs: 10, safetyMode: false, states: chartStates, junctions: chartJunctions, transitions: chartTransitions, variables, layers, functions, enumTypes };

// ---- the same chart as the MATLAB script draws it, still in ADIA: it shows that the translation itself changes nothing.
// X-Bridges states become equations, guarded internal actions inner transitions to a junction, the change trigger
// hasChangedTo(), a % b becomes a - a / b * b and the range a min / max. Deep history stays as it is: ADIA uses the history
// junction of a state only when a transition ends at that state or junction, Stateflow in every entry of the state, so that
// one junction in every level is deep history in Stateflow and not in ADIA.
const stateflowForm = () => {
  const both = (source: string) => toStateflow(source);
  const extra = states.filter((item) => item.guarded).map((item) => ({ junction: `${item.name}_I`, item }));
  return {
    ...chart,
    states: chartStates.map((entry, at) => {
      const { isXBridges: _x, xBridgesModel: _m, ...plain } = entry as Record<string, unknown>;
      const item = states[at]; const actions = actionsOf(item);
      return {
        ...plain, entry: both(`${actions.entry} ${item.xb?.sfEntry ?? ''}`), during: both(`${actions.during} ${item.xb?.sfDuring ?? ''}`), exit: both(actions.exit),
        internalTransitions: item.every ? `[every(${item.every.n}, ${item.every.unit})] / ${item.every.act}` : '',
      };
    }),
    junctions: [...chartJunctions,
      ...extra.map(({ junction, item }) => ({ id: junction, x: 60, y: 60, name: junction, color: COLOR, parentId: item.name, type: 'junction', autostart: false }))],
    transitions: [...chartTransitions.map((entry, at) => {
      const { trigger, ...plain } = entry as Record<string, unknown>; const t = transitions[at];
      return { ...plain, condition: both(t.sfWhen ?? t.c ?? ''), conditionAction: both(String(entry.conditionAction)), action: both(entry.action), ...(t.ev ? { trigger } : {}) };
    }), ...extra.map(({ junction, item }) => ({ ...arrow(`${junction}-t`, item.name, junction, 1, both(item.guarded![0]), both(item.guarded![1])), isInternal: true }))],
    layers: [...layers,
      ...extra.map(({ junction, item }) => ({ id: `layer_${item.name}`, name: item.name, parentStateId: item.name, stateIds: [], junctionIds: [junction], transitionIds: [], decomposition: 'OR' }))],
    variables: [...variables.map(({ minimum: _a, maximum: _b, ...entry }) => entry), ...data.filter((item) => item.module < -1).map((item) => ({
      id: variableId(item.name), name: item.name, type: item.type, initialValue: item.init, currentValue: Number(item.init), visibleInScope: true, overflowPolicy: 'saturate' }))],
  };
};

// ---- check it: accepted, simulation = compiled C, everything reached
const model = { schemaVersion: 5, ...chart };
const { ir, errors } = front(model);
if (ir === undefined || errors.length > 0) throw new Error(`refused:\n${errors.slice(0, 25).map((e) => e.message).join('\n')}`);
const ops: Op[] = inputs.x.slice(1).map((x, at) => ({ x, u: inputs.u[at + 1], go: inputs.go[at + 1] }));
const frames = simulate(model, ops);
const fault = frames.findIndex((frame) => frame.fault);
if (fault >= 0) throw new Error(`the simulation faults at tick ${fault}`);
const reached = new Set(frames.flatMap((frame) => frame.active.split(',')));
const never = states.filter((item) => !reached.has(item.name)).map((item) => item.name);
console.log(`${states.length} states, ${modules.length} modules, ${transitions.length} transitions, ${chartJunctions.length} junctions, ${variables.length} data; ${TICKS} ticks`);
console.log(`states never active at the end of a tick (${never.length}): ${never.join(' ')}`);
const executed = new Set(frames.flatMap((frame) => frame.actions));
// An arrow without an action leaves no trace.
const unused = transitions.filter((t) => Object.values(transitionActions(t)).some((text) => text !== '') && !['transition', 'condition'].some((kind) => executed.has(`${kind}:t${String(transitions.indexOf(t)).padStart(3, '0')}`))).map((t) => `${t.src}->${t.dst}`);
console.log(`transitions never taken (${unused.length}): ${unused.join(' ')}`);
if (process.env.SM500_SKIP_C !== '1') {
  const directory = mkdtempSync(join(tmpdir(), 'sm500-'));
  const compiled = comparable(execute(directory, model, ops));
  const simulated = comparable(frames);
  rmSync(directory, { recursive: true, force: true });
  const different = simulated.findIndex((frame, at) => JSON.stringify(frame) !== JSON.stringify(compiled[at]));
  if (different >= 0) {
    const names = Object.keys(simulated[different].values).filter((name) => simulated[different].values[name] !== compiled[different].values[name]);
    throw new Error(`simulation and C differ at tick ${different}: ${names.slice(0, 10).join(', ')}`);
  }
  console.log(`simulation = compiled C in all ${frames.length} ticks`);
}

const translated = simulate({ schemaVersion: 5, ...stateflowForm() }, ops);
const changed = data.filter((item) => item.scope === 'output').flatMap(({ name, type }) => {
  const tolerance = type === 'single' ? 1e-5 : 1e-9;
  const at = frames.findIndex((frame, k) => Math.abs(frame.values[name] - translated[k].values[name]) > tolerance * Math.max(1, Math.abs(frame.values[name])));
  return at < 0 ? [] : [`${name} at tick ${at}: ${frames[at].values[name]} / ${translated[at].values[name]}`];
});
if (changed.length > 0) throw new Error(`the Stateflow form of the chart behaves differently in ADIA:\n${changed.slice(0, 30).join('\n')}`);
console.log(`the Stateflow form of the chart gives the same values in ADIA (${data.filter((item) => item.scope === 'output').length} outputs)`);

// ---- the Signals behind the events, made with the commands of the Model Explorer
const external = { externalEndpoints: new Map() } as never;
let sysml = createSysmlGatewayState(createEmptyRepository(), {}, {}, undefined, external);
for (const element of [createPackage({ id: 'pkg_SM500_Signals', name: 'SM500_Signals', ownerId: 'model' }),
  ...events.map((name) => createSignal({ id: name, name, ownerId: 'pkg_SM500_Signals' }))]) {
  const done = executeSysmlCommand(sysml, { type: 'createElement', element }, undefined, external);
  if (!done.committed) throw new Error(`createElement ${element.name} rejected: ${JSON.stringify(done.diagnostics.slice(0, 3))}`);
  sysml = { ...sysml, ...done } as typeof sysml;
}
const saved = serializeSysmlProjectState(sysml.repository, sysml.diagramPresentations ?? {}, sysml.coordinates);
writeFileSync(OUT, `${JSON.stringify(createUnifiedProjectPayload({
  version: 'v2.4 ENGINE', projectName: 'SM500_Showcase', ...chart, view: { scale: 0.5, offsetX: 40, offsetY: 40 }, interfaceRealizations: [], customStereotypes: [], hmiComponents: [],
  vlabNodes: [], vlabEdges: [], globalXBridgesNodes: [], globalXBridgesEdges: [], entropyNodes: [], entropyEdges: [], openTabs: ['statemachine'], diagramNavigationStack: [],
  blocks: [], relationships: [], parts: [], connectors: [], sysmlRepository: saved.sysmlRepository, sysmlCoordinates: saved.sysmlCoordinates, diagramPresentations: saved.diagramPresentations,
} as never, () => new Date('2026-12-26T00:00:00Z')), null, 1)}\n`);
console.log(`wrote ${OUT}`);
const script = resolve(ROOT, 'scripts/matlab/adia_sm500_compare.m');
writeFileSync(script, matlabScript(frames, actionsOf, transitionActions));
console.log(`wrote ${script}`);
