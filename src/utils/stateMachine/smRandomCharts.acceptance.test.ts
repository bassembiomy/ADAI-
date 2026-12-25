/**
 * Planner-owned acceptance test - executors must not edit.
 * Random hierarchical charts run in the simulator and as compiled C and must agree in every wake-up.
 * More charts: SM_RANDOM_CHARTS=300 SM_RANDOM_SEED=7 npx vitest run src/utils/stateMachine/smRandomCharts
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { J, L, M, S, T, V, comparable, execute, front, simulate, type Op } from './smChartTestKit';

const COUNT = Number(process.env.SM_RANDOM_CHARTS ?? 25);
const SEED = Number(process.env.SM_RANDOM_SEED ?? 20261225);
let workspace: GeneratedCodeTestWorkspace;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('sm-random'); });
afterAll(() => workspace.cleanup());

interface Chart { model: ReturnType<typeof M>; ops: Op[] }
type Any = Record<string, any>;

const randomChart = (seed: number, temporal: boolean): Chart => {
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
  const layerOf = (id: string) => layers.find((layer) => layer.stateIds.includes(id))!;
  const ancestors = (id: string): string[] => { const p = layerOf(id).parentStateId; return p ? [p, ...ancestors(p)] : []; };
  const crossesParallel = (a: string, b: string): boolean => {
    const from = [a, ...ancestors(a)]; const to = [b, ...ancestors(b)];
    const common = from.find((id) => to.includes(id));
    const left = common ? from[from.indexOf(common) - 1] : from.at(-1);
    const right = common ? to[to.indexOf(common) - 1] : to.at(-1);
    return Boolean(left && right && left !== right && layerOf(left) === layerOf(right) && layerOf(left).decomposition === 'AND');
  };
  const old = ['x % 3 == 0', 'x % 5 < 2', 'y > 1', 'true', 'x % 7 == y'];
  const fresh = () => [`before(${1 + r(4)}, tick)`, `every(${1 + r(3)}, tick) && x % 2 == 0`, `in(s${r(states.length)})`,
    'hasChanged(y)', `hasChangedTo(y, ${r(4)})`, `max(x, y) % ${2 + r(3)} == 0`, 'temporalCount(msec) == 20'][r(7)];
  const guard = () => (temporal && r(2) === 0 ? fresh() : old[r(5)]);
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
      order: 1 + r(4), isInternal: inner, condition: guard(), action: r(2) ? `y = (x + ${i}) % 4;` : '',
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
  const events = [...new Set(transitions.filter((t) => t.trigger?.kind === 'signal').map((t) => t.trigger.signalId as string))];
  const ops: Op[] = Array.from({ length: 25 }, () => (events.length > 0 && r(3) === 0 ? { event: events[r(events.length)] } : 'tick'));
  return { model: M(states, transitions, [V('x'), V('y'), V('z')], layers, junctions), ops };
};

describe.each([['without new features', false], ['with temporal operators, queries and functions', true]] as const)('random charts %s', (_name, temporal) => {
  it(`${COUNT} accepted charts give the same result in simulation and C`, () => {
    let accepted = 0;
    let refused = 0;
    for (let k = 0; accepted < COUNT; k += 1) {
      const { model, ops } = randomChart(SEED + k * 7919, temporal);
      if (front(model).ir === undefined) {
        refused += 1;
        expect(refused, 'too many refused charts: the generator makes invalid ones').toBeLessThan(COUNT + 20);
        continue;
      }
      accepted += 1;
      const label = `seed ${SEED + k * 7919}`;
      const directory = join(workspace.directory, `${temporal ? 't' : 'p'}${k}`);
      expect(comparable(execute(directory, model, ops)), label).toEqual(comparable(simulate(model, ops)));
    }
  }, 60_000 + COUNT * 4_000);
});
