/**
 * Planner-owned acceptance test - executors must not edit.
 * Random hierarchical charts run in the simulator and as compiled C and must agree in every wake-up.
 * More charts: SM_RANDOM_CHARTS=300 SM_RANDOM_SEED=7 npx vitest run src/utils/stateMachine/smRandomCharts
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { F, J, L, M, S, T, TT, V, comparable, execute, front, misraFindings, runGeneratedTests, simulate, type Op } from './smChartTestKit';

const COUNT = Number(process.env.SM_RANDOM_CHARTS ?? 25);
const SEED = Number(process.env.SM_RANDOM_SEED ?? 20261225);
let workspace: GeneratedCodeTestWorkspace;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('sm-random'); });
afterAll(() => workspace.cleanup());

const START = J('p', 'junction', { autostart: true });
const DATA = {
  enumTypes: [{ name: 'Mode', literals: [{ name: 'Off', value: 0 }, { name: 'On', value: 3 }] }],
  functions: [
    F('inverse', [['u', 'int32']], ['r', 'int32'], [START, J('q')], [T('1', 'p', 'q', { conditionAction: 'r = 20 / u;' })]),
    F('total', [['u', 'int32']], ['r', 'int32'], [START, J('q')],
      [T('0', 'p', 'p', { condition: 'i < u', conditionAction: 'r = r + a[i]; i = i + 1;' }), T('1', 'p', 'q', { order: 2 })], [['i', 'int32', '0']]),
    TT('pick', [['u', 'int32'], ['k', 'int32']], ['r', 'int32'], ['u > 9', 'k == 1'], [['TT', 'r = 1;'], ['F-', 'r = total(k);'], ['--', 'r = 3;']]),
  ],
};
interface Chart { model: ReturnType<typeof M>; ops: Op[] }
type Any = Record<string, any>;

const randomChart = (seed: number, temporal: boolean, faulting = false, flow = false, data = false, sends = false, fixed = false): Chart => {
  let state = seed;
  const r = (n: number): number => { state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff; return (state >> 8) % n; };
  const states: Any[] = []; const layers: Any[] = []; const junctions: Any[] = []; const transitions: Any[] = [];
  const fill = (parentId: string | null, depth: number): void => {
    const and = depth > 0 && r(3) === 0;
    const layer = L(`l${layers.length}`, parentId, and ? 'AND' : 'OR', []) as Any;
    layers.push(layer);
    for (let i = 0, n = 2 + r(2); i < n; i += 1) {
      const id = `s${states.length}`;
      layer.stateIds.push(id);
      states.push(S(id, {
        parentId, priority: i + 1, autostart: !and && i === 0, entry: 'x = x + 1;', exit: 'x = x + 1;',
        during: temporal && r(3) === 0 ? 'x = x + min(temporalCount(tick), 3);' : 'x = x + 1;',
        ...(temporal && r(3) === 0 ? { internalTransitions: `[every(${2 + r(3)}, tick)] / z = z + 1` } : {}),
      }));
      if (depth < 2 && r(2) === 0) fill(id, depth + 1);
    }
    if (parentId !== null && r(3) === 0) {
      const id = `h${junctions.length}`;
      junctions.push(J(id, r(2) ? 'history' : 'deep-history', { parentId }));
      layer.junctionIds.push(id);
    } else if (!and && r(3) === 0) {
      const id = `j${junctions.length}`;
      junctions.push(J(id));
      layer.junctionIds.push(id);
    }
  };
  fill(null, 0);
  // Actions that can latch the arithmetic fault, at a random place: every fault test they need must still be there.
  const risky = (): string => ['w = v + 1;', 'z = min(v, 100);', `z = 12 / (x % ${7 + r(9)});`, 'w = log(v);', 'w = pow(v, 400);',
    'z = round(v);', 'w = max(v, 0);', 'w = v;',
    // With arrays, functions, ranges and enumerations.
    `a[x % ${5 + r(5)}] = z;`, `z = a[(x + 1) % ${5 + r(5)}];`, 'a[v] = x;', 'm[x % 2][y] = z + 1;', 'z = m[1][y % 3];', 'b = a;', 'a = x;',
    `z = inverse(x % ${6 + r(9)});`, 'z = total(y) + pick(x, y);', 'bounded = x;', 'mode = Mode.On;', 'z = total(a[y % 5]);'][data && r(4) > 0 ? 8 + r(12) : r(8)];
  if (faulting) {
    for (const item of states) {
      for (const field of ['entry', 'during', 'exit']) if (r(5) === 0) item[field] = `${item[field]} ${risky()} x = x + 1;`;
    }
  }
  const layerOf = (id: string) => layers.find((layer) => layer.stateIds.includes(id))!;
  const ancestors = (id: string): string[] => { const p = layerOf(id).parentStateId; return p ? [p, ...ancestors(p)] : []; };
  const crossesParallel = (a: string, b: string): boolean => {
    const from = [a, ...ancestors(a)]; const to = [b, ...ancestors(b)];
    const common = from.find((id) => to.includes(id));
    const left = common ? from[from.indexOf(common) - 1] : from.at(-1);
    const right = common ? to[to.indexOf(common) - 1] : to.at(-1);
    return Boolean(left && right && left !== right && layerOf(left) === layerOf(right) && layerOf(left).decomposition === 'AND');
  };
  if (fixed) {
    for (const item of states) {
      if (r(2) === 0) continue;
      const field = ['entry', 'during', 'exit'][r(3)];
      item[field] = `${item[field]} ${['q = q + x / 4 - p;', 'p = q * 0.25;', 'p = p + 3; q = q - p;', 'big = q * p + big / 2;', 'q = abs(big) - y;', 'z = q / 3;',
        faulting ? 'q = v;' : 'q = -p;', faulting ? 'q = p / (x % 9);' : 'q = p / 7;'][r(8)]}`;
    }
  }
  const old = ['x % 3 == 0', 'x % 5 < 2', 'y > 1', 'true', 'x % 7 == y'];
  const fresh = () => [`before(${1 + r(4)}, tick)`, `every(${1 + r(3)}, tick) && x % 2 == 0`, `in(s${r(states.length)})`,
    'hasChanged(y)', `hasChangedTo(y, ${r(4)})`, `max(x, y) % ${2 + r(3)} == 0`, 'temporalCount(msec) == 20'][r(7)];
  const guard = () => (fixed && r(4) === 0 ? ['q > p', 'q * 2 < 1.5', 'big + q >= x', 'p != 2'][r(4)] : faulting && r(5) === 0 ? ['v > 2', `x / (x % ${5 + r(9)}) > 1`, 'log(v) > 1', 'min(v, 3) > 1',
    `a[x % ${5 + r(4)}] > 3`, 'inverse(x % 9) > 2', 'mode == Mode.On', 'x > 4 && a[y] < 3 || total(y) > 2'][data && r(3) > 0 ? 4 + r(4) : r(4)]
    : temporal && r(2) === 0 ? fresh() : old[r(5)]);
  for (let i = 0, n = 4 + r(6); i < n; i += 1) {
    const a = states[r(states.length)].id as string;
    const inner = r(4) === 0;
    const targets = inner
      ? [a, ...states.filter((s) => ancestors(s.id).includes(a)).map((s) => s.id)]
      : [...states.map((s) => s.id), ...junctions.map((j) => j.id)];
    const b = targets[r(targets.length)] as string;
    const parent = b.startsWith('s') ? b : layers.find((layer) => layer.junctionIds.includes(b))!.parentStateId;
    if (parent && crossesParallel(a, parent)) continue;
    const kind = r(4);
    transitions.push(T(`t${i}`, a, b, {
      order: 1 + r(4), isInternal: inner, condition: guard(), action: faulting && r(4) === 0 ? `${risky()} y = x % 4;` : r(2) ? `y = (x + ${i}) % 4;` : '',
      ...(kind === 0 ? {
        type: ['after', 'and', 'or'][r(3)], afterTicks: 1 + r(3),
        ...(temporal && r(2) ? { temporalOperator: ['before', 'every'][r(2)] } : {}),
      } : kind === 1 ? { trigger: { kind: 'signal', signalId: `E${r(2)}` } }
        : kind === 2 && r(2) ? { trigger: { kind: 'change', expression: 'when(x % 2 == 0)' } } : {}),
    }));
  }
  for (const junction of junctions.filter((j) => j.type === 'junction')) {
    const layer = layers.find((l) => l.junctionIds.includes(junction.id))!;
    for (let i = 0; i < 2; i += 1) {
      transitions.push(T(`${junction.id}o${i}`, junction.id, layer.stateIds[r(layer.stateIds.length)],
        { order: i, condition: i ? 'x % 2 == 0' : guard(), action: 'y = (y + 1) % 5;' }));
    }
  }
  if (flow) {
    // Flow charts: condition actions, chains of junctions, loops that end or not, and junctions that go nowhere.
    const plain = junctions.filter((j) => j.type === 'junction');
    for (const junction of [...plain]) {
      const layer = layers.find((l) => l.junctionIds.includes(junction.id))!;
      const next = `${junction.id}n`;
      junctions.push(J(next, 'junction', { parentId: layer.parentStateId }));
      layer.junctionIds.push(next);
      transitions.push(T(`${next}i`, junction.id, next, { order: -1, condition: guard() }));
      if (r(4) > 0) transitions.push(T(`${next}o`, next, layer.stateIds[r(layer.stateIds.length)], { condition: guard(), action: 'y = (y + 1) % 5;' }));
      if (r(2)) transitions.push(T(`${next}b`, next, junction.id, { order: 5, condition: ['x % 4 != 0', 'z < 6', 'y != 3'][r(3)] }));
    }
    for (const transition of transitions) {
      if (r(3) > 0) transition.conditionAction = ['x = x + 1;', 'z = z + 1;', 'y = (y + 1) % 4; x = x + 2;', 'z = 0;'][r(4)];
    }
  }
  if (sends) {
    // Every branch of a parallel layer may tell a later one; the receiver keeps no way out.
    for (const layer of layers.filter((item) => item.decomposition === 'AND')) {
      layer.stateIds.slice(1).forEach((receiver: string, at: number) => {
        const inside = (id: string): boolean => id !== '' && (id === receiver || ancestors(id).includes(receiver));
        const home = (id: string): string => (id.startsWith('s') ? id : layers.find((item) => item.junctionIds.includes(id))!.parentStateId ?? '');
        for (let k = transitions.length - 1; k >= 0; k -= 1) {
          const { sourceId, targetId, isInternal } = transitions[k];
          if (inside(home(sourceId)) && (!inside(home(targetId)) || (sourceId === receiver && !isInternal))) transitions.splice(k, 1);
        }
        const target = states.find((item) => item.id === receiver)!;
        target.eventActions = [{ signalId: `E${at % 2}`, action: faulting && r(4) === 0 ? 'z = 9 / (x % 7);' : 'z = z + 1;' }];
        const from = layer.stateIds[r(at + 1)];
        const senders = states.filter((item) => item.id === from || ancestors(item.id).includes(from));
        const sender = senders[r(senders.length)];
        const field = ['entry', 'during', 'exit'][r(3)];
        sender[field] = `${sender[field]} send(E${at % 2}, ${receiver}); x = x + 1;`;
        const taken = transitions.find((item) => senders.some((state) => state.id === item.sourceId));
        if (taken && r(2)) taken.action = `${taken.action} send(E${at % 2}, ${receiver});`;
      });
    }
  }
  const events = [...new Set(transitions.filter((t) => t.trigger?.kind === 'signal').map((t) => t.trigger.signalId as string))];
  const ops: Op[] = Array.from({ length: 25 }, () => (events.length > 0 && r(3) === 0 ? { event: events[r(events.length)] } : 'tick'));
  if (faulting) {
    for (const [at, value] of [[1, 3.5], [6 + r(6), [NaN, Infinity, -Infinity, 0, -2, 1e300][r(6)]], [16, 2]]) ops[at] = { v: value };
  }
  return { model: M(states, transitions, [V('x'), V('y'), V('z'), ...(faulting ? [V('v', 'double', '1'), V('w', 'double')] : []),
    ...(data ? [V('a', 'int16', '[1 2 3 4 5]', { size: [5] }), V('b', 'uint8', '0', { size: [5] }), V('m', 'int32', '0', { size: [2, 3] }),
      V('bounded', 'int32', '0', { maximum: 60 }), V('mode', 'int32', 'Mode.Off', { enumType: 'Mode' })] : []),
    ...(fixed ? [V('q', 'int16', '1.5', { fractionLength: 8 }), V('p', 'uint8', '0.25', { fractionLength: 4, ...(faulting ? { overflowPolicy: 'error' } : {}) }),
      V('big', 'int32', '-2.75', { fractionLength: 12 })] : [])], layers, junctions, data ? DATA : {}), ops };
};

describe.each([['without new features', false, false, false, false, false, false], ['with temporal operators, queries and functions', true, false, false, false, false, false],
  ['with new operators, faulting arithmetic and non-finite inputs', true, true, false, false, false, false],
  ['with condition actions and flow charts', false, false, true, false, false, false],
  ['with condition actions, new operators and faults', true, true, true, false, false, false],
  ['with arrays, functions, ranges, enumerations and faults', true, true, true, true, false, false],
  ['with event actions, send and new operators', true, false, false, false, true, false], ['with fixed point', false, false, false, false, false, true],
  ['with everything', true, true, true, true, true, true]] as const)('random charts %s', (_name, temporal, faulting, flow, data, sends, fixed) => {
  it(`${COUNT} accepted charts give the same result in simulation and C`, () => {
    let accepted = 0;
    let refused = 0;
    let faulted = 0;
    // A few charts more when the first ones reach too few faults.
    const enough = (): boolean => accepted >= COUNT && (!faulting || faulted > COUNT / 4 || accepted >= 2 * COUNT);
    for (let k = 0; !enough(); k += 1) {
      const { model, ops } = randomChart(SEED + k * 7919, temporal, faulting, flow, data, sends, fixed);
      if (front(model).ir === undefined) {
        refused += 1; if (process.env.SM_DEBUG) console.log(front(model).errors.slice(0, 2).map((e) => e.message).join(' | '));
        expect(refused, 'too many refused charts: the generator makes invalid ones').toBeLessThan(COUNT + 20);
        continue;
      }
      accepted += 1;
      const label = `seed ${SEED + k * 7919}`;
      const directory = join(workspace.directory, `${fixed ? 'x' : ''}${sends ? 's' : ''}${data ? 'd' : ''}${flow ? 'c' : ''}${faulting ? 'f' : temporal ? 't' : 'p'}${k}`);
      const simulated = comparable(simulate(model, ops));
      if (simulated.some((frame) => frame.fault)) faulted += 1;
      expect(comparable(execute(directory, model, ops)), label).toEqual(simulated);
    }
    if (faulting) expect(faulted, 'charts that reached a fault').toBeGreaterThan(COUNT / 4);
  }, 60_000 + COUNT * 4_000);
});

/** SM_EXPORT_CHARTS=25 for more. */
describe('all features in one chart', () => {
  const EXPORTS = Number(process.env.SM_EXPORT_CHARTS ?? 4);
  it('the generated unit tests pass and there is no mandatory or required MISRA finding', () => {
    for (let k = 0, exported = 0; exported < EXPORTS; k += 1) {
      const { model } = randomChart(31337 + k * 7919, true, k % 2 === 0, true, true, true, true);
      if (front(model).ir === undefined) continue;
      exported += 1;
      const directory = join(workspace.directory, `export${k}`);
      expect(runGeneratedTests(directory, model), `chart ${k}`).toMatch(/Summary: [1-9]\d* passed, 0 failed/);
      expect(misraFindings(directory), `chart ${k}`).toEqual([]);
    }
  }, 60_000 + EXPORTS * 30_000);
});
