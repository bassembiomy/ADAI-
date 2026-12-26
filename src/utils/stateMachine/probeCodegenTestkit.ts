/**
 * Planner-owned acceptance test support (plan 2026-12-15-probe-codegen-bugs) — executors must not edit.
 *
 * Loads a user's `.adia` project the way Generate C/H sees it (chart + SysML signal names), writes the generated
 * package to a temporary directory, and runs it against the app's simulator (smAppAdapter) with gcc. Used by the
 * P1/P2/P3 acceptance tests and the history-entry regression (item 4).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import {
  createAppSimulationSession,
  dispatchAppSimulationEvent,
  stepAppSimulationSession,
  type AppSimulationSession,
} from './smAppAdapter';

export const REPO_ROOT = join(__dirname, '..', '..', '..');
export const PROBE_PATH = join(__dirname, '__fixtures__', 'SM_CodeGen_Probe.adia');
export const MR_PLD_PATH = join(REPO_ROOT, 'MR_PLD_ECU.adia');

export interface LoadedProject {
  readonly chart: Record<string, unknown>;
  readonly signalNames: Map<string, string>;
  readonly raw: Record<string, any>;
}

export const loadProject = (path: string): LoadedProject => {
  const p = JSON.parse(readFileSync(path, 'utf8'));
  const repo = typeof p.sysmlRepository === 'string'
    ? JSON.parse(p.sysmlRepository).repository
    : (p.sysmlRepository?.repository ?? p.sysmlRepository);
  const signalNames = new Map<string, string>(
    Object.values<any>(repo?.definitions ?? {}).filter((d) => d.kind === 'signal').map((d) => [d.id, d.name]),
  );
  const chart = {
    tickMs: p.tickMs, states: p.states, junctions: p.junctions, transitions: p.transitions,
    variables: p.variables, layers: p.layers, safetyMode: p.safetyMode, hilConfig: p.hilConfig,
  };
  return { chart, signalNames, raw: p };
};

export const generateProject = (project: LoadedProject) =>
  generateMISRACCode(JSON.parse(JSON.stringify(project.chart)) as never, { signalNames: project.signalNames });

export const generateChart = (chart: Record<string, unknown>, signalNames = new Map<string, string>()) =>
  generateMISRACCode(JSON.parse(JSON.stringify(chart)) as never, { signalNames });

/** Writes the generated files to a fresh temporary directory and returns it. */
export const writePackage = (files: readonly { name: string; content: string }[], label: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `adia-${label}-`));
  for (const f of files) {
    const full = join(dir, f.name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, f.content);
  }
  return dir;
};

export const removePackage = (dir: string) => rmSync(dir, { recursive: true, force: true });

export const newSession = (project: LoadedProject | { chart: Record<string, unknown>; signalNames?: Map<string, string> }) =>
  createAppSimulationSession(JSON.parse(JSON.stringify(project.chart)) as never, undefined, {
    signalNames: project.signalNames ?? new Map(),
  });

export type ScenarioOp = { kind: 'step' } | { kind: 'dispatch'; event: string };

export interface Row {
  readonly active: string;
  readonly values: Record<string, number>;
}

const stateEnum = (id: string) => `SM_ST_${id.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}`;

/** Simulator rows: row 0 after init, then one row per operation. */
export const runSimulator = (session: AppSimulationSession, tickMs: number, ops: readonly ScenarioOp[]): Row[] => {
  const states = Object.keys(session.ir.states);
  const vars = Object.values<any>(session.ir.variables);
  const row = (frame: { activeStateIds: string[]; data: Record<string, unknown> }): Row => ({
    active: frame.activeStateIds.filter((id) => states.includes(id)).sort().join(','),
    values: Object.fromEntries(vars.map((v) => [v.name, Number(frame.data[v.id])])),
  });
  const rows = [row(session.initialFrame)];
  for (const op of ops) {
    rows.push(row(op.kind === 'step' ? stepAppSimulationSession(session, tickMs) : dispatchAppSimulationEvent(session, op.event)));
  }
  return rows;
};

/**
 * Generated C rows for the same operations: a harness calls SM_Init, then SM_Step / SM_Dispatch per operation and
 * prints every state-machine variable present in sm_config.h and the active states.
 */
export const runGeneratedC = (pkgDir: string, session: AppSimulationSession, tickMs: number, ops: readonly ScenarioOp[]): Row[] => {
  const hdr = readFileSync(join(pkgDir, 'production', 'sm_config.h'), 'utf8');
  const vars = Object.values<any>(session.ir.variables).filter((v) => new RegExp(`\\b${v.name}\\s*;`).test(hdr));
  const states = Object.keys(session.ir.states).filter((id) => hdr.includes(stateEnum(id)));
  const pr = `static void pr(ADIA_Instance_t *in){${vars.map((v) => `printf("%.17g|",(double)in->data.${v.name});`).join('')}`
    + `${states.map((id) => `if(SM_IsStateActive(in,${stateEnum(id)}))printf("${id},");`).join('')}printf("\\n");}`;
  const body = ops.map((op) => (op.kind === 'step'
    ? `(void)SM_Step(&in,${tickMs});pr(&in);`
    : `(void)SM_Dispatch(&in,${op.event});pr(&in);`)).join('\n');
  const harness = `#include "sm_core.h"\n#include <stdio.h>\n${pr}\nint main(void){ADIA_Instance_t in;(void)SM_Init(&in);pr(&in);\n${body}\nreturn 0;}\n`;
  writeFileSync(join(pkgDir, 'probe_harness.c'), harness);
  const sources = readdirSync(join(pkgDir, 'production')).filter((n) => n.endsWith('.c')).map((n) => join(pkgDir, 'production', n));
  const exe = join(pkgDir, 'probe_harness');
  execFileSync('gcc', ['-std=c11', '-O0', `-I${join(pkgDir, 'production')}`, ...sources, join(pkgDir, 'probe_harness.c'), '-lm', '-o', exe]);
  const lines = execFileSync(exe, { maxBuffer: 1 << 28 }).toString().trim().split(/\r?\n/); // a Windows C runtime writes CRLF
  return lines.map((line) => {
    const f = line.split('|');
    return {
      active: f[f.length - 1].split(',').filter(Boolean).sort().join(','),
      values: Object.fromEntries(vars.map((v, i) => [v.name, Number(f[i])])),
    };
  });
};

/** Row-by-row comparison; variables compared only where both sides have them. */
export const compareRows = (sim: readonly Row[], c: readonly Row[], tol = 1e-5) => {
  let stateMismatches = 0;
  const variableMismatches: Record<string, number> = {};
  const examples: string[] = [];
  for (let i = 0; i < Math.min(sim.length, c.length); i += 1) {
    if (sim[i].active !== c[i].active) {
      stateMismatches += 1;
      if (examples.length < 8) examples.push(`row ${i}: states sim=${sim[i].active} C=${c[i].active}`);
    }
    for (const [name, cv] of Object.entries(c[i].values)) {
      const sv = sim[i].values[name];
      if (sv === undefined) continue;
      if (!(Math.abs(cv - sv) <= tol * Math.max(1, Math.abs(sv)))) {
        variableMismatches[name] = (variableMismatches[name] ?? 0) + 1;
        if (examples.length < 8) examples.push(`row ${i}: ${name} sim=${sv} C=${cv} active=${c[i].active}`);
      }
    }
  }
  return { rows: Math.min(sim.length, c.length), stateMismatches, variableMismatches, examples };
};

export interface UnitSuiteResult {
  readonly compiled: boolean;
  readonly compileOutput: string;
  readonly exitCode: number | null;
  readonly output: string;
  readonly passed: number;
  readonly failed: number;
}

/** Builds and runs the generated tests/ suite against production/, as the bug report does. */
export const runGeneratedUnitSuite = (pkgDir: string): UnitSuiteResult => {
  const prod = readdirSync(join(pkgDir, 'production')).filter((n) => n.endsWith('.c')).map((n) => join(pkgDir, 'production', n));
  const tests = readdirSync(join(pkgDir, 'tests')).filter((n) => n.endsWith('.c')).map((n) => join(pkgDir, 'tests', n));
  const exe = join(pkgDir, 'unit_tests');
  const cc = spawnSync('gcc', ['-std=c11', `-I${join(pkgDir, 'production')}`, `-I${join(pkgDir, 'tests')}`, ...prod, ...tests, '-lm', '-o', exe], { encoding: 'utf8' });
  if (cc.status !== 0) {
    return { compiled: false, compileOutput: `${cc.stdout}${cc.stderr}`, exitCode: null, output: '', passed: 0, failed: 0 };
  }
  const run = spawnSync(exe, [], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 120_000 });
  const output = `${run.stdout}${run.stderr}`;
  let passed = 0;
  let failed = 0;
  for (const m of output.matchAll(/Summary: (\d+) passed, (\d+) failed/g)) {
    passed += Number(m[1]);
    failed += Number(m[2]);
  }
  return { compiled: true, compileOutput: `${cc.stdout}${cc.stderr}`, exitCode: run.status, output, passed, failed };
};
