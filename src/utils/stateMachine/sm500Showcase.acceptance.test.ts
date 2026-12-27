/**
 * SM500_Showcase.adia (500 states, every state machine capability) as the app saved it: accepted, simulation = compiled C
 * in every tick, every state active at some time, and the values the MATLAB script compares are the ones of this file.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { comparable, execute, front, simulate, type Op } from './smChartTestKit';

const ROOT = resolve(__dirname, '../../..');
const project = JSON.parse(readFileSync(join(ROOT, 'SM500_Showcase.adia'), 'utf8'));
const script = readFileSync(join(ROOT, 'scripts/matlab/adia_sm500_compare.m'), 'utf8');
const model = { schemaVersion: 5, ...Object.fromEntries(['tickMs', 'safetyMode', 'states', 'junctions', 'transitions', 'variables', 'layers', 'functions', 'enumTypes'].map((key) => [key, project[key]])) };

const numbers = (text: string): number[] => text.trim().split(/\s+/).map(Number);
const input = (name: string): number[] => numbers(new RegExp(`^${name} = \\[(.*)\\];$`, 'm').exec(script)![1]);
const [x, u, go] = ['x', 'u', 'go'].map(input);
const ops: Op[] = x.slice(1).map((value, at) => ({ x: value, u: u[at + 1], go: go[at + 1] }));
const frames = simulate(model, ops);
const workspace = createGeneratedCodeTestWorkspace('sm500-showcase');
afterAll(() => workspace.cleanup());

describe('SM500_Showcase.adia', () => {
  it('has 500 states and is accepted without an error', () => {
    expect(project.states).toHaveLength(500);
    expect(front(model).errors).toEqual([]);
  });

  it('uses the capabilities it is made for', () => {
    const count = (list: Array<Record<string, unknown>>, test: (item: any) => boolean) => list.filter(test).length;
    expect(count(project.states, (s) => s.isXBridges)).toBe(8);
    expect(new Set(project.junctions.map((j: { type: string }) => j.type))).toEqual(new Set(['junction', 'history', 'deep-history']));
    expect(count(project.states, (s) => Boolean(s.internalTransitions))).toBeGreaterThan(5);
    expect(count(project.states, (s) => (s.eventActions ?? []).length > 0)).toBeGreaterThan(5);
    expect(count(project.transitions, (t) => t.isInternal)).toBeGreaterThan(5);
    expect(count(project.transitions, (t) => t.trigger?.kind === 'change')).toBeGreaterThan(0);
    expect(count(project.variables, (v) => v.fractionLength !== undefined)).toBeGreaterThan(20);
    expect(count(project.variables, (v) => v.size !== undefined)).toBeGreaterThan(5);
    expect(project.functions.map((f: { kind: string }) => f.kind).sort()).toEqual(['graphical', 'graphical', 'graphical', 'truthTable']);
  });

  it('reaches every state without a fault', () => {
    expect(frames.some((frame) => frame.fault)).toBe(false);
    const reached = new Set(frames.flatMap((frame) => frame.active.split(',')));
    expect(project.states.filter((s: { id: string }) => !reached.has(s.id)).map((s: { id: string }) => s.id)).toEqual([]);
  });

  it('gives the values that the MATLAB script expects from Stateflow', () => {
    const rows = [...script.matchAll(/^ {4}\d+, '(\w+)', (?:0|1e-9|1e-5), \[(.*)\]$/gm)];
    expect(rows).toHaveLength(project.variables.filter((v: { scope?: string }) => v.scope === 'output').length);
    for (const [, name, values] of rows) expect(numbers(values), name).toEqual(frames.map((frame) => frame.values[name]));
  });

  it('simulation = compiled C in every tick', () => {
    expect(comparable(execute(join(workspace.directory, 'c'), model, ops))).toEqual(comparable(frames));
  }, 120_000);
});
