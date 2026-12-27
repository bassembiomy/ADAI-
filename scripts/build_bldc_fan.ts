/**
 * BLDC_Fan_Inverter: the sensorless drive of a BLDC fan motor (bldcFanSpec.ts) as an ADIA project and as a MATLAB script
 * that builds the same drive in Simulink with a Stateflow chart.
 *
 *   npx tsx scripts/build_bldc_fan.ts [draft.adia]
 *
 * It writes the draft project (open and save it with scripts/build_xb_in_app.mjs BLDC_Fan_Inverter) and
 * scripts/matlab/adia_bldc_fan.m. It stops when the chart is refused, when a run faults, when the reference simulation and
 * the compiled C differ, or when the C is not the drive that bldcFanReference.ts computes from the plain equations.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEmptyRepository } from '../src/engine/sysml/model';
import { serializeSysmlProjectState } from '../src/engine/sysml/persistence';
import { createUnifiedProjectPayload } from '../src/utils/adiaProjectPersistence';
import { execute, front, simulate } from '../src/utils/stateMachine/smChartTestKit';
import { buildChart, buildDashboard } from './lib/bldcFanChart';
import { compareRuns, equationsRun, matlabScript } from './lib/bldcFanMatlab';
import { inputs, TICKS } from './lib/bldcFanSpec';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(process.argv[2] ?? resolve(ROOT, 'BLDC_Fan_Inverter.draft.adia'));
const chart = buildChart();
const model = { schemaVersion: 5, ...chart };
const { ir, errors } = front(model);
if (ir === undefined || errors.length > 0) throw new Error(`refused:\n${errors.slice(0, 25).map((e) => e.message).join('\n')}`);

const directory = mkdtempSync(join(tmpdir(), 'bldc-'));
const frames = execute(directory, model, inputs.slice(1) as never);
rmSync(directory, { recursive: true, force: true });
if (frames.some((frame) => frame.fault)) throw new Error(`the C faults in tick ${frames.findIndex((frame) => frame.fault)}`);
// The simulation takes about 3 ms for a tick: the first 1000 ticks here, more in the acceptance test.
simulate(model, inputs.slice(1, 1001) as never).forEach((frame, k) => {
  for (const [name, value] of Object.entries(frame.values)) {
    if (!(Math.abs(value - frames[k].values[name]) <= 1e-5 * Math.max(1, Math.abs(value)))) throw new Error(`simulation and C differ in tick ${k}: ${name} ${value} / ${frames[k].values[name]}`);
  }
});
const values = frames.map((frame) => frame.values);
const equations = equationsRun();
const report = compareRuns(values, equations);
console.log(report.lines.join('\n'));
if (!report.same) throw new Error('the C is not the drive of the equations');
console.log(`${chart.states.length} states, ${TICKS + 1} ticks of 1 ms; simulation = compiled C = equations`);

const saved = serializeSysmlProjectState(createEmptyRepository(), {}, {});
writeFileSync(OUT, `${JSON.stringify(createUnifiedProjectPayload({
  version: 'v2.4 ENGINE', projectName: 'BLDC_Fan_Inverter', ...chart, view: { scale: 0.7, offsetX: 40, offsetY: 40 }, interfaceRealizations: [], customStereotypes: [], hmiComponents: buildDashboard(),
  vlabNodes: [], vlabEdges: [], globalXBridgesNodes: [], globalXBridgesEdges: [], entropyNodes: [], entropyEdges: [], openTabs: ['statemachine'], diagramNavigationStack: [],
  blocks: [], relationships: [], parts: [], connectors: [], sysmlRepository: saved.sysmlRepository, sysmlCoordinates: saved.sysmlCoordinates, diagramPresentations: saved.diagramPresentations,
} as never, () => new Date('2026-12-26T00:00:00Z')), null, 1)}\n`);
console.log(`wrote ${OUT}`);
const script = resolve(ROOT, 'scripts/matlab/adia_bldc_fan.m');
writeFileSync(script, matlabScript(values, equations));
console.log(`wrote ${script}`);
