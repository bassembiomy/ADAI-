/**
 * XB_Showcase.adia (a state machine whose states hold X-Bridges diagrams) as the app saved it: accepted, simulation =
 * compiled C, the values the MATLAB script compares are the ones of this file, and they follow the equations that the
 * Simulink documentation gives for the blocks (written here a second time, in double, without the engine).
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ranAt } from '../../../scripts/lib/xbShowcaseMatlab';
import { diagrams, inputs, STEP as T } from '../../../scripts/lib/xbShowcaseSpec';
import { createGeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { execute, front, simulate } from './smChartTestKit';

const ROOT = resolve(__dirname, '../../..');
const project = JSON.parse(readFileSync(join(ROOT, 'XB_Showcase.adia'), 'utf8'));
const script = readFileSync(join(ROOT, 'scripts/matlab/adia_xb_compare.m'), 'utf8');
const model = { schemaVersion: 5, ...Object.fromEntries(['tickMs', 'safetyMode', 'states', 'junctions', 'transitions', 'variables', 'layers', 'functions', 'enumTypes'].map((key) => [key, project[key]])) };
const ops = inputs.slice(1);
const frames = simulate(model, ops);
const workspace = createGeneratedCodeTestWorkspace('xb-showcase');
afterAll(() => workspace.cleanup());

type Step = (u: number, v: number) => number[];
/** One activation of a diagram: called once at entry, the result once per step. */
type Reference = () => Step;
const transfer = (b: number[], a: number[]) => { const us = b.map(() => 0); const ys = a.map(() => 0); return (u: number) => {
  us.unshift(u); us.pop(); const y = b.reduce((s, k, i) => s + k * us[i], 0) - a.slice(1).reduce((s, k, i) => s + k * ys[i], 0); ys.unshift(y); ys.pop(); return y; }; };
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x));
const references: Record<string, Reference> = {
  Delays: () => { const line = [0.5, 0.5, 0.5]; let one = 1; let memory = -1; return (u) => { const out = [line.shift()!, one, memory]; line.push(u); one = u; memory = u; return out; }; },
  DiscreteIntegrals: () => { let f = 0.25; let b = -0.5; let x = 1; return (u) => { const forward = f; f += T * u; b += T * u; const y = x + T / 2 * u; x = y + T / 2 * u; return [forward, b, y]; }; },
  DiscretePid: () => {
    let fi = 0; let fd = 0; let bi = 0; let bd = 0; let ti = 0; let td = 0;
    return (u, v) => {
      const e = v - u;
      const d1 = 40 * (0.05 * (0.5 * v - u) - fd); const raw = 2 * (0.8 * v - u) + fi + d1; const y1 = clamp(raw, -2.5, 2);
      if (!(raw !== y1 && Math.sign(raw) === Math.sign(5 * e))) fi += T * 5 * e;
      fd += T * d1;
      bi += T * 4 * e; const d2 = 50 * (0.04 * (v - u) - bd) / (1 + 50 * T); bd += T * d2;
      const i3 = ti + T / 2 * 3 * e; ti = i3 + T / 2 * 3 * e; const d3 = 30 * (0.02 * (0 - u) - td) / (1 + 30 * T / 2); td += T * d3;
      return [y1, 1.5 * e + bi + d2, 0.7 * (0.6 * v - u) + i3 + d3];
    };
  },
  DiscreteFilters: () => {
    const t1 = 1 / (2 * Math.PI * 4); const t2 = 1 / (2 * Math.PI * 3); const a = T / (t1 + T); const h = t2 / (t2 + T);
    const low = transfer([a], [1, a - 1]); const high = transfer([h, -h], [1, -h]); const mean = transfer([0.2, 0.2, 0.2, 0.2, 0.2], [1]);
    return (u) => [low(u), high(u), mean(u)];
  },
  ContinuousBlocks: () => {
    const w1 = 4 * Math.PI; const w2 = 3 * Math.PI; let i = 0.75; let l = 0; let h = 0; let p = 0.2; let q = 0;
    return (u) => { const out = [i, l, u - h, p]; i += T * u; l += T * w1 * (u - l); h += T * w2 * (u - h); [p, q] = [p + T * q, q + T * (-25 * p - 4 * q + 25 * u)]; return out; };
  },
  // Limits with clamping: whether the integrator stands still is decided from the step before (the Memory block in Simulink).
  ContinuousPid: () => { let i = 0; let d = 0; let clamped = false; let x = [0, 0]; return (u, v) => {
    const y = 2 * x[0]; const e = v - y; const rate = 25 * (0.1 * (0.3 * v - y) - d); const raw = 3 * (0.9 * v - y) + i + rate; const out = clamp(raw, -3, 3.5); const load = out + 0.1 * u;
    i += clamped ? 0 : T * 7 * e; d += T * rate; clamped = raw !== out && Math.sign(raw) === Math.sign(e); x = [x[0] + T * (x[1] - 2 * x[0]), x[1] + T * 5 * (load - x[1])];
    return [y, out, load]; }; },
  // Entered after the start of the chart: the first step already moves by rate * T.
  RateInherited: () => { let previous = 0; return (u) => { previous += clamp(u - previous, -0.06, 0.09); return [previous]; }; },
  RateSampled: () => { let previous = 0; let held = 0; return (u) => { const y = previous + clamp(held - previous, -0.05, 0.08); previous = y; held = u; return [y]; }; },
  TransferZ: () => { const one = transfer([0, 0.2], [1, -0.8]); const two = transfer([0.1, 0.05, 0.02], [1, -1.2, 0.45]); let x = [0.5, -0.25];
    return (u) => { const y = x[0] + 0.5 * x[1] + 0.25 * u; x = [0.9 * x[0] + 0.1 * x[1] + 0.1 * u, -0.2 * x[0] + 0.8 * x[1] + 0.05 * u]; return [one(u), two(u), y]; }; },
};

describe('XB_Showcase.adia', () => {
  it('holds the diagrams of the specification and is accepted without an error', () => {
    expect(project.states.filter((s: { isXBridges?: boolean }) => s.isXBridges).map((s: { name: string }) => s.name).sort()).toEqual(diagrams.map((d) => d.name).sort());
    expect(front(model).errors).toEqual([]);
    expect(frames.some((frame) => frame.fault)).toBe(false);
  });

  it('runs every diagram in at least two activations, and the script holds the values of this file', () => {
    for (const diagram of diagrams) {
      const ran = ranAt(frames, diagram.name);
      expect(ran.filter((on, k) => on && !ran[k - 1]).length, diagram.name).toBeGreaterThan(1);
      const line = script.split('\n').find((text) => text.startsWith(`    '${diagram.name}', `) && text.includes(diagram.title.slice(0, 20)))!;
      const lists = [...line.matchAll(/\[([-\d.e ]+)\]/g)].map((match) => match[1].split(' ').map(Number));
      expect(lists[0]).toEqual(ran.map(Number));
      diagram.outs.forEach((name, at) => expect(lists[at + 1], name).toEqual(frames.filter((_, k) => ran[k]).map((frame) => frame.values[name])));
    }
  });

  it.each(Object.keys(references))('%s follows the equations of the Simulink blocks', (name) => {
    const diagram = diagrams.find((item) => item.name === name)!;
    const ran = ranAt(frames, name); let step: Step | undefined; let count = 0;
    ran.forEach((on, k) => {
      if (!on) { step = undefined; return; }
      step ??= references[name](); count += 1;
      step(inputs[k].u, inputs[k].v).forEach((wanted, at) => {
        const actual = frames[k].values[diagram.outs[at]];
        expect(Math.abs(actual - wanted), `${diagram.outs[at]} in tick ${k}: ADIA ${actual}, equations ${wanted}`).toBeLessThanOrEqual(2e-5 * Math.max(1, Math.abs(wanted)));
      });
    });
    expect(count).toBeGreaterThan(20);
  });

  it('a diagram makes its first step in the tick that enters its state, as measured in Stateflow', () => {
    // Discrete integrals: the outputs of the entry tick are the initial values of the blocks.
    const ran = ranAt(frames, 'DiscreteIntegrals'); const outs = diagrams.find((item) => item.name === 'DiscreteIntegrals')!.outs;
    const entries = ran.map((on, k) => (on && !ran[k - 1] ? k : -1)).filter((k) => k > 0);
    expect(entries.length).toBeGreaterThan(1);
    for (const k of entries) expect(frames[k].values[outs[0]]).toBe(0.25);
  });

  it('simulation = compiled C in every tick, up to the last digit of single', () => {
    const compiled = execute(join(workspace.directory, 'c'), model, ops);
    expect(compiled.map((frame) => frame.active)).toEqual(frames.map((frame) => frame.active));
    frames.forEach((frame, k) => Object.entries(frame.values).forEach(([name, value]) => {
      expect(Math.abs(compiled[k].values[name] - value), `${name} in tick ${k}`).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(value)));
    }));
  }, 120_000);
});
