/**
 * Planner-owned acceptance test - executors must not edit.
 * Plan: docs/superpowers/plans/2026-12-25-stateflow-remaining-features.md, WP-8 (release).
 *
 * RE-1 The safety manual says what is really not supported, for every chart.
 * RE-2 Help: every feature has a worked example, and its chart text is accepted by ADIA.
 * RE-3 samples/stateflow/<name>.adia: one project per feature, written by the app's own Save; no diagnostics; every
 *      state is reached; simulation = compiled C; the generated unit tests pass; no MISRA finding.
 * RE-4 SysML v2 text: chart data with new settings, enumerations and functions are documentation; older charts unchanged.
 * RE-5 The system report lists chart data and functions of a chart that uses new data features; other reports unchanged.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGeneratedCodeTestWorkspace, type GeneratedCodeTestWorkspace } from '../generatedCodeTestWorkspace';
import { chartLines } from '../../features/sysmlv2/ui/chartText';
import { buildSystemReport } from '../../features/reporting/systemReport/buildSystemReport';
import { richReportInput } from '../../features/reporting/systemReport/systemReport.fixture';
import { HELP_DATA } from '../../HelpData';
import { requiredFeaturesOf } from './smFeatures';
import {
  L, M, S, T, V, arrayChart, comparable, dataChart, eventChart, execute, fixedChart, flowChart, front, functionChart,
  generate, misraFindings, runGeneratedTests, simulate, temporalChart, type Op,
} from './smChartTestKit';

let workspace: GeneratedCodeTestWorkspace;
beforeAll(() => { workspace = createGeneratedCodeTestWorkspace('sm-release'); });
afterAll(() => workspace.cleanup());

const plain = () => M([S('A', { autostart: true, during: 'x = x + 1;' }), S('B', { priority: 2 })],
  [T('t', 'A', 'B', { condition: 'x > 3' })], [V('x')], [L('root', null, 'OR', ['A', 'B'])]);
const CHARTS = { plain, temporalChart, flowChart, dataChart, functionChart, arrayChart, eventChart, fixedChart };

describe('RE-1 safety manual', () => {
  it.each(Object.entries(CHARTS))('%s', (_name, chart) => {
    const { files } = generate(chart(), { includeVerificationPackage: true });
    const manual = files.find((file) => file.content.includes('## 5. Known limitations'))!.content;
    const limits = manual.slice(manual.indexOf('## 5. Known limitations'), manual.indexOf('## 6.'));
    const unsupported = /not supported:([\s\S]*?)\n- /.exec(limits)![1];
    expect(unsupported).not.toMatch(/temporalCount|`before`|`every`|`in\(\)`|condition actions|enumerations|fixed point|graphical functions|truth tables/);
    expect(unsupported).not.toMatch(/\barrays\b(?! of)/);
    for (const text of [/MATLAB functions/, /Simulink functions/, /atomic subcharts/i, /custom C/, /broadcast/, /Moore/, /continuous/i, /variable-size/i]) expect(unsupported).toMatch(text);
  });
});

/** The help page of each feature and the chart that shows it. */
const PAGES: Record<string, string> = {
  'sm-temporal-logic': 'temporal', 'sm-flow-charts': 'condition-actions', 'sm-data': 'data-and-enumerations', 'sm-functions': 'functions',
  'sm-arrays': 'arrays', 'sm-event-actions': 'events-and-send', 'sm-fixed-point': 'fixed-point',
};
describe('RE-2 help', () => {
  const text = JSON.stringify(HELP_DATA);
  it.each(Object.entries(PAGES))('%s has an example and names its chart', (id, sample) => {
    const page = JSON.stringify(HELP_DATA[id].sections);
    expect(page).toMatch(/"title":"(Worked e|E)xample/);
    expect(page).toContain(`samples/stateflow/${sample}.adia`);
    expect(existsSync(join('samples/stateflow', `${sample}.adia`))).toBe(true);
  });
  it('explains condition actions', () => {
    expect(JSON.stringify(HELP_DATA['state-machine-transitions'])).toMatch(/condition action/i);
  });
  it('says how a fixed-point store rounds: down for integers and fixed point, toward zero from a double', () => {
    expect(JSON.stringify(HELP_DATA['sm-fixed-point'])).toMatch(/round(s|ed) down/);
    expect(text).not.toMatch(/A stored value is truncated toward zero/);
  });
});

const SAMPLES: Record<string, string> = {
  temporal: 'temporal-operators', 'condition-actions': 'condition-actions', 'data-and-enumerations': 'enumerations',
  functions: 'truth-tables', arrays: 'arrays', 'events-and-send': 'send', 'fixed-point': 'fixed-point',
};
type Any = Record<string, any>;
const project = (name: string): Any => {
  const file = join(process.cwd(), 'samples', 'stateflow', `${name}.adia`);
  expect(existsSync(file), file).toBe(true);
  return JSON.parse(readFileSync(file, 'utf8')) as Any;
};
const chartOf = (name: string): Any => {
  const charts = Object.values(project(name).sysmlV2.stateMachines) as Any[];
  expect(charts).toHaveLength(1);
  return charts[0];
};

describe('RE-3 samples', () => {
  it.each(Object.entries(SAMPLES))('%s', (name, feature) => {
    const saved = project(name);
    expect(saved.requiredFeatures).toContain(feature);
    expect(saved.projectName).not.toBe('');
    const chart = { ...chartOf(name), tickMs: saved.tickMs } as Any;
    expect([...requiredFeaturesOf(chart as never)].sort()).toEqual([...saved.requiredFeatures].sort());
    // Names a reader understands, and a description at every datum.
    for (const state of chart.states) expect(state.name).toMatch(/^[A-Z][A-Za-z]{2,}$/);
    for (const variable of chart.variables) expect(variable.description ?? '', variable.name).not.toBe('');
    const built = front(chart);
    expect(built.errors).toEqual([]);
    expect(((built as Any).warnings ?? []).map((item: Any) => item.message)).toEqual([]);
    const outputs = generate(chart);
    expect(outputs.errors).toEqual([]);

    // Drive every writable scalar and every event; all states must be seen and both sides agree.
    const events = [...new Set([...chart.transitions, ...chart.states.flatMap((s: Any) => s.eventActions ?? [])]
      .map((item: Any) => item.trigger?.signalId ?? item.signalId).filter(Boolean))] as string[];
    const inputs = chart.variables.filter((v: Any) => v.scope === 'input' && v.size === undefined) as Any[];
    let state = 11; const next = (n: number): number => { state = (state * 48271) % 2147483647; return state % n; };
    const valueFor = (v: Any): number | boolean => {
      if (v.type === 'bool') return next(2) === 1;
      if (v.enumType) { const list = chart.enumTypes.find((t: Any) => t.name === v.enumType).literals; return list[next(list.length)].value; }
      const low = v.minimum ?? 0; const high = v.maximum ?? 100;
      return low + (next(5) * (high - low)) / 4;
    };
    const ops: Op[] = Array.from({ length: 400 }, () => {
      const kind = next(3);
      if (kind === 0 && events.length > 0) return { event: events[next(events.length)] };
      if (kind === 1 && inputs.length > 0) { const v = inputs[next(inputs.length)]; return { [v.id]: valueFor(v) } as Record<string, number | boolean>; }
      return 'tick';
    });
    const frames = simulate(chart, ops);
    expect(frames.some((frame) => frame.fault), 'a sample never faults').toBe(false);
    const seen = frames.map((frame) => frame.active).join(' ');
    for (const item of chart.states) expect(seen, item.name).toContain(item.id);
    expect(comparable(execute(join(workspace.directory, `${name}-run`), chart, ops))).toEqual(comparable(frames));
    const directory = join(workspace.directory, name);
    expect(runGeneratedTests(directory, chart)).toMatch(/Summary: [1-9]\d* passed, 0 failed/);
    expect(misraFindings(directory)).toEqual([]);
  }, 180_000);
});

describe('RE-4 SysML v2 text', () => {
  const lines = (chart: unknown) => chartLines(chart as never).join('\n');
  it('writes data settings, enumerations and functions as documentation', () => {
    const data = lines(dataChart());
    expect(data).toMatch(/doc \/\*[\s\S]*input double u[\s\S]*0 \.\. 100[\s\S]*degC[\s\S]*\*\//);
    expect(data).toMatch(/Mode[\s\S]*Off = 0[\s\S]*Heat = 5[\s\S]*Cool = -2/);
    expect(lines(arrayChart())).toMatch(/int32 m\[2\]\[2\]/);
    expect(lines(fixedChart())).toMatch(/fixdt\(1, ?16, ?8\) temp/);
    const functions = lines(functionChart());
    expect(functions).toMatch(/int32 filter\(int32 u, int32 old\)/);
    expect(functions).toMatch(/truth table int32 choose\(int32 now, int32 u\)/);
    // The body too: a reader can follow it without ADIA.
    expect(functions).toContain('r = old + 5;');
    expect(functions).toContain('now >= 10');
  });
  it('charts without them keep their text', () => {
    const { variables: _variables, ...rest } = plain() as Any;
    expect(lines(plain())).toBe(lines(rest));
    expect(lines(temporalChart())).not.toMatch(/int32|double/);
  });
});

describe('RE-5 system report', () => {
  const report = (chart: Any): string => buildSystemReport({
    ...richReportInput(), chartData: { variables: chart.variables, enumTypes: chart.enumTypes, functions: chart.functions },
  } as never);
  it('has a table of the chart data and of the functions', () => {
    const data = report(dataChart());
    expect(data).toContain('Chart data');
    for (const text of ['threshold', 'parameter', 'degC', 'Mode', 'Heat = 5']) expect(data).toContain(text);
    expect(report(fixedChart())).toMatch(/fixdt\(1, ?16, ?8\)/);
    const functions = report(functionChart());
    expect(functions).toContain('choose');
    expect(functions).toMatch(/now &gt;= 10/);
  });
  it('is unchanged for other charts', () => {
    expect(report(plain())).toBe(buildSystemReport(richReportInput()));
  });
});
