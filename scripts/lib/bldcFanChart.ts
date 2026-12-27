/** The chart of bldcFanSpec.ts as the ADIA editor writes it. */
import { createHmiDashboard, createXBridgesCanvas, type HmiPanelEdit } from './adiaEditorSession';
import { withXBMemoryPolicy } from '../../src/utils/stateMachine/xbModel';
import { arrows, cellOf, data, states, TICK, type Diagram, type State } from './bldcFanSpec';

export const variableId = (name: string): string => `var_${name}`;
const portName = (text: string): [string, string] => { const [block, port] = text.split('.'); return [block, port]; };

/** Column of every block: inputs at the left, then in the direction of the signals. */
export const columnsOf = (diagram: Diagram): Map<string, number> => {
  if (diagram.order) return new Map(diagram.order.map((name, at) => [name, at + 1]));
  const names = diagram.blocks.map((block) => block.id);
  const stateful = new Set(diagram.blocks.filter((block) => ['Integrator', 'INTEGRATOR_DISCRETE'].includes(block.type)).map((block) => block.id));
  const column = new Map(names.map((name) => [name, 1]));
  for (let round = 0; round < names.length; round += 1) {
    for (const [from, to] of diagram.wires) {
      const [a] = portName(from); const [b] = portName(to);
      if (column.has(a) && column.has(b) && !stateful.has(a) && a !== b) column.set(b, Math.min(names.length, Math.max(column.get(b)!, column.get(a)! + 1)));
    }
  }
  const used = [...new Set(column.values())].sort((a, b) => a - b);
  return new Map([...column].map(([name, value]) => [name, used.indexOf(value) + 1]));
};

export const xbModel = (state: State) => {
  let model: { nodes: unknown[]; edges: unknown[]; mappings: unknown[] } = { nodes: [], edges: [], mappings: [] };
  const canvas = createXBridgesCanvas({ commitXBridges: (_id: string, nodes: unknown[], edges: unknown[], mappings: unknown[]) => { model = { nodes, edges, mappings }; } } as never);
  // Every diagram is drawn on its own level; the id of a block is its path.
  const wires: Array<() => void> = [];
  const draw = (diagram: Diagram, path: string, parent?: string) => {
    const columns = columnsOf(diagram); const last = Math.max(...columns.values()) + 1; const rows = new Map<number, number>();
    // a block is as high as its longer side of ports
    const at = (column: number, ports = 1): [number, number] => { const y = rows.get(column) ?? 60; rows.set(column, y + 130 + Math.max(1, ports) * 40); return [40 + column * 340, y]; };
    const portId = (kind: 'In' | 'Out', where: string, name: string) => `${where}${kind}_${name}`;
    diagram.ins.forEach((name, n) => canvas.addBlock('Inport', portId('In', path, name), ...at(0), { name, port_index: n + 1 }, parent));
    for (const block of diagram.blocks) canvas.addBlock(block.type, path + block.id, ...at(columns.get(block.id)!, Math.max(block.ins.length, block.outs.length)), { ...block.params }, parent);
    diagram.outs.forEach((name, n) => canvas.addBlock('Outport', portId('Out', path, name), ...at(last), { name, port_index: n + 1 }, parent));
    for (const block of diagram.blocks) if (block.inside) draw(block.inside, `${path}${block.id}_`, path + block.id);
    const end = (text: string, side: 'from' | 'to'): [string, string] => {
      if (!text.includes('.')) return side === 'from' ? [portId('In', path, text), 'out'] : [portId('Out', path, text), 'in'];
      const [id, port] = portName(text); const block = diagram.blocks.find((item) => item.id === id);
      if (!block || !(side === 'from' ? block.outs : block.ins).includes(port)) throw new Error(`${diagram.title}: no port ${text}`);
      return [path + id, block.inside ? portId(side === 'from' ? 'Out' : 'In', `${path}${id}_`, port) : port];
    };
    wires.push(() => { for (const [from, to] of diagram.wires) canvas.connect(...end(from, 'from'), ...end(to, 'to')); });
  };
  draw(state.diagram!, '');
  canvas.syncSubsystemPorts();
  for (const wire of wires) wire();
  state.diagram!.ins.forEach((name) => canvas.map('in', variableId(name), `In_${name}`));
  state.diagram!.outs.forEach((name) => canvas.map('out', variableId(name), `Out_${name}`));
  canvas.commit(state.name);
  return { ...withXBMemoryPolicy(model as never, state.held ? 'retain' : 'reset'), solver: { kind: 'euler' as const, stepSeconds: state.step! } };
};

const childrenOf = (parent: string) => states.filter((item) => item.parent === parent);
export const buildChart = () => {
  const chartStates = states.map((item) => {
    const at = childrenOf(item.parent).indexOf(item); const parallel = states.find((other) => other.name === item.parent)?.and === true;
    return {
      id: item.name, name: item.name, x: 80 + cellOf(item, true)[0] * 450, y: 100 + cellOf(item, true)[1] * 300, width: 250, height: 140, entry: item.entry ?? '', during: item.during ?? '', exit: item.exit ?? '',
      isActive: false, color: item.diagram ? '#4caf50' : item.name === 'Fault' ? '#b5524a' : '#4a7fb5', parentId: item.parent ? `layer_${item.parent}` : 'root', children: [], priority: (at + 1) * 10, isParallel: parallel, regionId: null,
      autostart: parallel || at === 0, historyType: 'none', internalTransitions: '', ...(item.diagram ? { isXBridges: true, xBridgesModel: xbModel(item) } : {}),
    };
  });
  const transitions = arrows.map((arrow, at) => ({
    id: `t${String(at + 1).padStart(2, '0')}`, sourceId: arrow.src, targetId: arrow.dst, condition: arrow.when ?? '', conditionAction: '', action: arrow.act ?? '', hasControlPoint: arrow.via !== undefined, ...(arrow.via ? { controlPoint: { x: arrow.via[0], y: arrow.via[1] } } : {}),
    order: arrows.slice(0, at).filter((other) => other.src === arrow.src).length + 1, afterTicks: arrow.after ?? null, type: arrow.after === undefined ? 'condition' : arrow.when ? 'and' : 'after',
  }));
  const variables = data.map((item) => ({
    id: variableId(item.name), name: item.name, type: item.type, initialValue: item.init, currentValue: item.type === 'bool' ? item.init === 'true' : Number(item.init),
    visibleInScope: true, overflowPolicy: 'saturate', ...(item.scope ? { scope: item.scope } : {}), ...(item.unit ? { unit: item.unit } : {}), description: item.text,
  }));
  const layers = ['', ...states.filter((item) => childrenOf(item.name).length > 0).map((item) => item.name)].map((parent) => {
    const names = childrenOf(parent).map((item) => item.name);
    return {
      id: parent ? `layer_${parent}` : 'root', name: parent || 'Root', parentStateId: parent || null, stateIds: names, junctionIds: [],
      decomposition: states.find((item) => item.name === parent)?.and ? 'AND' : 'OR', transitionIds: transitions.filter((t) => names.includes(t.sourceId)).map((t) => t.id),
    };
  });
  return { tickMs: TICK * 1000, safetyMode: false, states: chartStates, junctions: [], transitions, variables, layers, functions: [], enumTypes: [] };
};

/** Operator panel of the simulation: palette widgets of the HMI Dashboard with the fields its Properties panel edits. */
export const buildDashboard = () => {
  const hmi = createHmiDashboard();
  const add = (type: Parameters<typeof hmi.add>[0], name: string, variable: string | null, box: [number, number, number, number], more: HmiPanelEdit = {}) =>
    hmi.add(type, { name, variableId: variable === null ? null : variableId(variable), x: box[0], y: box[1], width: box[2], height: box[3], ...more });
  add('label', 'Title', null, [20, 10, 500, 40], { text: 'Sensorless BLDC fan drive' });
  add('toggle', 'Run', 'run', [20, 60, 180, 90]);
  add('slider', 'Speed set point', 'speed_ref', [20, 165, 180, 90], { min: 200, max: 550, step: 10, unit: 'rpm' });
  add('slider', 'DC link', 'vdc', [20, 270, 180, 90], { min: 10, max: 30, step: 0.5, unit: 'V' });
  add('slider', 'Extra load', 'extra_load', [20, 375, 180, 90], { min: 0, max: 3, step: 0.01, unit: 'N*m' });
  add('gauge', 'Fan speed', 'rpm', [220, 60, 180, 160], { min: 0, max: 600, unit: 'rpm', precision: 0 });
  add('gauge', 'Speed estimate', 'speed_est', [420, 60, 180, 160], { min: 0, max: 600, unit: 'rpm', precision: 0 });
  add('gauge', 'Duty cycle', 'duty', [620, 60, 180, 160], { min: 0, max: 1, precision: 2 });
  add('gauge', 'Peak current', 'i_peak', [820, 60, 180, 160], { min: 0, max: 8, unit: 'A', precision: 2 });
  add('lcd', 'Mode', 'mode', [220, 240, 180, 90], { precision: 0 }); add('lcd', 'Fault', 'fault', [420, 240, 180, 90], { precision: 0 });
  add('lcd', 'Energy', 'energy', [620, 240, 180, 90], { unit: 'J', precision: 1 }); add('lcd', 'Running time', 'run_time', [820, 240, 180, 90], { unit: 's', precision: 1 });
  ['ah', 'al', 'bh', 'bl', 'ch', 'cl'].forEach((gate, at) => add('led', `Gate ${gate.toUpperCase()}`, `gate_${gate}`, [220 + at * 130, 350, 120, 70]));
  add('dashboard-scope', 'Speed', 'rpm', [220, 440, 380, 220], { variableIds: ['ref', 'rpm', 'speed_est'].map(variableId) });
  add('dashboard-scope', 'Phase currents', 'ia', [620, 440, 380, 220], { variableIds: ['ia', 'ib', 'ic'].map(variableId) });
  add('dashboard-scope', 'Back-EMF', 'ea', [220, 680, 380, 220], { variableIds: ['ea', 'eb', 'ec'].map(variableId) });
  add('dashboard-scope', 'Phase voltages', 'va', [620, 680, 380, 220], { variableIds: ['va', 'vb', 'vc'].map(variableId) });
  return hmi.components;
};
