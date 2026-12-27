/**
 * Draft of SM250_Scenario.adia: a 250-state hybrid city-bus supervisory controller (plan
 * docs/superpowers/plans/2026-12-13-sm250-scenario.md). Everything is built with the editor's own operations
 * (scripts/lib/adiaEditorSession.ts): State Machine model-explorer adapter, State / Transition panel fields, the
 * Variables panel, the X-Bridges canvas (palette drop, wire, Inport / Outport mapping, Save), and the Model Explorer
 * factories + gateway commands for the Signals. The draft is then opened and saved by the app itself
 * (scripts/build_sm250_scenario_in_app.mjs).
 *
 * Run: npx tsx scripts/build_sm250_scenario_adia.ts [out.adia]
 */
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEmptyRepository } from '../src/engine/sysml/model';
import { serializeSysmlProjectState } from '../src/engine/sysml/persistence';
import { createPackage, createSignal } from '../src/features/modelExplorer/adapters/modelExplorerFactories';
import { createSysmlGatewayState, executeSysmlCommand, type SysmlGatewayState } from '../src/services/sysmlCommandGateway';
import { validateSysmlRepository } from '../src/engine/sysml/validation';
import { createUnifiedProjectPayload } from '../src/utils/adiaProjectPersistence';
import { createAppSimulationSession } from '../src/utils/stateMachine/smAppAdapter';
import { transitionConflictKey } from '../src/utils/stateMachine/smTransitionConflictKey';
import { generateMISRACCode } from '../src/utils/stateMachineCodeGenerator';
import type { TransitionTrigger, VariableType } from '../src/types/sm_types';
import { createStateMachineEditor, createVariablesPanel, createXBridgesCanvas } from './lib/adiaEditorSession';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(process.argv[2] ?? resolve(ROOT, 'SM250_Scenario.draft.adia'));
const TICK_MS = 10;

// ------------------------------------------------------------------------------------------------ signals
let sysml: SysmlGatewayState = createSysmlGatewayState(createEmptyRepository(), {}, {}, undefined, { externalEndpoints: new Map() } as never);
const run = (command: Parameters<typeof executeSysmlCommand>[1]) => {
  const result = executeSysmlCommand(sysml, command, undefined, { externalEndpoints: new Map() } as never);
  if (!result.committed) throw new Error(`${command.type} rejected: ${JSON.stringify(result.diagnostics.slice(0, 3))}`);
  sysml = { ...sysml, ...result } as SysmlGatewayState;
};
const SIGNALS = ['IgnitionOn', 'IgnitionOff', 'DriveRequest', 'ParkRequest', 'ChargerPlugged', 'ChargerUnplugged', 'FaultDetected',
  'FaultCleared', 'DoorButton', 'HornPressed'];
run({ type: 'createElement', element: createPackage({ id: 'pkg_SM250_Signals', name: 'SM250_Signals', ownerId: 'model' }) });
for (const name of SIGNALS) run({ type: 'createElement', element: createSignal({ id: `sig_${name}`, name, ownerId: 'pkg_SM250_Signals' }) });
const signalNames = new Map(SIGNALS.map(name => [`sig_${name}`, name] as [string, string]));

// ------------------------------------------------------------------------------------------------ variables
const MONITORS = ['CellOv', 'CellUv', 'PackOt', 'PackUt', 'IsoLow', 'ContWeld', 'PrechgTo', 'MotOt', 'InvOt', 'InvOc', 'Resolver', 'CanBusOff',
  'CanTimeout', 'Hvil', 'CoolFlow', 'PumpStall', 'FanStall', 'BrakeWear', 'Steering', 'DoorObst', 'LampOut', 'ChgComm', 'Dcdc', 'Lv12V', 'Imu', 'Gnss'];
/** X-Bridges states: [state, input rate variable, output integral variable, gain] */
const XB: Array<[string, string, string, number | null]> = [
  ['EM_Soc_Count', 'packCurrentA', 'chargeAs', null], ['VS_Drv_Regen', 'regenPowerKw', 'regenEnergyKj', 1], ['VS_Spt_Boost', 'boostPowerKw', 'boostEnergyKj', 1],
  ['VS_Chg_Bulk', 'chargePowerKw', 'chargedKj', 1], ['PT_Precharge', 'prechargeCurrentA', 'dcLinkChargeAs', null],
  ['PT_Trq_Ramp', 'torqueRateNmps', 'torqueCmdNm', null], ['EM_Bal_Passive', 'bleedPowerW', 'bleedEnergyJ', null],
  ['TM_Cool_Pump', 'heatRemovedW', 'heatRemovedJ', 1], ['TM_Cool_Chiller', 'chillerPowerW', 'chillerEnergyJ', 1],
  ['TM_Heat_Ptc', 'ptcPowerW', 'ptcEnergyJ', 1], ['CB_Door_Opening', 'doorSpeedMps', 'doorPosM', null],
];
const VARIABLES: Array<[string, VariableType, string]> = [
  ['speedKph', 'double', '0'], ['throttlePct', 'double', '50'], ['brakePct', 'double', '0'], ['motorTempC', 'double', '25'],
  ['coolantC', 'double', '25'], ['cellTempC', 'double', '25'], ['cabinTempC', 'double', '22'], ['socPct', 'double', '60'],
  ['isoKohm', 'double', '1000'], ['cellDeltaMv', 'double', '0'], ['ambientLux', 'double', '500'],
  ['vsFaultLevel', 'uint8', '0'], ['gearReverse', 'uint8', '0'], ['highBeamReq', 'uint8', '0'], ['hazardReq', 'uint8', '0'],
  ['hvacEnable', 'uint8', '1'], ['doorFault', 'uint8', '0'],
  ['odoM', 'double', '0'], ['hornCount', 'uint32', '0'], ['tmSamples', 'uint32', '0'], ['lowSocWarn', 'uint8', '0'], ['derateReq', 'uint8', '0'],
  ['torqueHoldCount', 'uint32', '0'], ['powerLimitPct', 'double', '100'], ['fanTicks', 'uint32', '0'], ['blinkCount', 'uint32', '0'],
  ['dtcCount', 'uint32', '0'],
  ...XB.flatMap(([, input, output]) => [[input, 'float', '0'], [output, 'float', '0']] as Array<[string, VariableType, string]>),
  ...MONITORS.map(m => [`flt_${m}`, 'uint8', '0'] as [string, VariableType, string]),
];
const panel = createVariablesPanel();
for (const [name, type, value] of VARIABLES) panel.add(name, type, value);

// ------------------------------------------------------------------------------------------------ states
const editor = createStateMachineEditor();
const stateId: Record<string, string> = {};
const regionOf: Record<string, string> = {}; // state name -> the region it opens
const priority: Record<string, number> = {};
const countIn: Record<string, number> = {};

interface Node {
  n: string; a?: boolean; xb?: boolean; safe?: boolean; term?: boolean; and?: boolean; h?: 'shallow' | 'deep'; line?: string; ch?: Node[];
}
const N = (n: string, o: Omit<Node, 'n'> = {}, ch?: Node[]): Node => ({ n, ...o, ...(ch ? { ch } : {}) });
const A = { a: true };
/** a state of an AND decomposition: all its children are parallel */
const mon = (m: string): Node => N(`DM_${m}`, { line: `[flt_${m} > 200] / flt_${m} = 200;` }, [
  N(`DM_${m}_Pass`, A), N(`DM_${m}_Pending`), N(`DM_${m}_Confirmed`, { line: `[flt_${m} > 0] / dtcCount = dtcCount + 1;` }), N(`DM_${m}_Healing`),
]);

const TREE: Node[] = [
  N('VehicleSupervisor', { line: '[speedKph > 250] / speedKph = 250;' }, [
    N('VS_Off', A), N('VS_Standby'),
    N('VS_Ready', { h: 'shallow' }, [N('VS_Ready_SelfTest', A), N('VS_Ready_Idle'), N('VS_Ready_Precond')]),
    N('VS_Driving', { h: 'deep' }, [
      N('VS_Drv_Launch', A),
      N('VS_Drv_Cruise', {}, [
        N('VS_Cru_Eco', A, [N('VS_Eco_Accel', A), N('VS_Eco_Steady', { line: '[speedKph > 0] / odoM = odoM + speedKph * 0.0028;' }), N('VS_Eco_Glide')]),
        N('VS_Cru_Normal', {}, [N('VS_Nrm_Accel', A), N('VS_Nrm_Steady'), N('VS_Nrm_Decel')]),
        N('VS_Cru_Sport', {}, [N('VS_Spt_Accel', A), N('VS_Spt_Steady'), N('VS_Spt_Boost', { xb: true })]),
      ]),
      N('VS_Drv_Coast', { line: '[speedKph > 0] / odoM = odoM + speedKph * 0.0028;' }), N('VS_Drv_Regen', { xb: true }), N('VS_Drv_Stop'),
    ]),
    N('VS_Charging', {}, [N('VS_Chg_Handshake', A), N('VS_Chg_Bulk', { xb: true }), N('VS_Chg_Absorb'), N('VS_Chg_Done')]),
    N('VS_Fault', {}, [N('VS_Flt_Assess', A), N('VS_Flt_Limp'), N('VS_Flt_SafeStop', { safe: true })]),
    N('VS_Shutdown', {}, [N('VS_Sd_SaveNvm', A), N('VS_Sd_Wait'), N('VS_Sd_PowerOff', { term: true })]),
  ]),
  N('PowertrainCtrl', { line: '[motorTempC > 200] / motorTempC = 200;' }, [
    N('PT_Disabled', A), N('PT_Precharge', { xb: true }),
    N('PT_Enabled', { and: true }, [
      N('PT_TorqueLoop', { line: '[throttlePct > 100] / throttlePct = 100;' }, [
        N('PT_Trq_Idle', A), N('PT_Trq_Ramp', { xb: true }), N('PT_Trq_Hold', { line: '[speedKph > 0] / torqueHoldCount = torqueHoldCount + 1;' }), N('PT_Trq_Reverse')]),
      N('PT_SpeedLimiter', { line: '[speedKph > 300] / speedKph = 300;' }, [N('PT_Spd_Normal', A), N('PT_Spd_Approach'), N('PT_Spd_Limit'), N('PT_Spd_Overspeed')]),
      N('PT_DerateMonitor', { line: '[motorTempC > 250] / motorTempC = 250;' }, [N('PT_Drt_Ok', A), N('PT_Drt_Warm'), N('PT_Drt_Hot'), N('PT_Drt_Critical')]),
    ]),
    N('PT_Derate', { h: 'shallow' }, [N('PT_Der_Level1', A), N('PT_Der_Level2'), N('PT_Der_Level3')]),
    N('PT_Fault'),
  ]),
  N('EnergyMgmt', { line: '[socPct > 100] / socPct = 100;' }, [
    N('EM_Init', A),
    N('EM_Active', { and: true }, [
      N('EM_SocEstimator', { line: '[socPct < 0] / socPct = 0;' }, [N('EM_Soc_Count', { xb: true, a: true }), N('EM_Soc_Recal'), N('EM_Soc_Rest')]),
      N('EM_Balancing', { line: '[cellDeltaMv > 500] / cellDeltaMv = 500;' }, [N('EM_Bal_Idle', A), N('EM_Bal_Passive', { xb: true }), N('EM_Bal_Done')]),
      N('EM_PowerLimits', { line: '[powerLimitPct > 100] / powerLimitPct = 100;' }, [
        N('EM_Lim_Normal', A), N('EM_Lim_Cold'), N('EM_Lim_Hot', { line: '[cellTempC > 45] / powerLimitPct = 60;' }), N('EM_Lim_LowSoc')]),
    ]),
    N('EM_Isolation', {}, [N('EM_Iso_Measure', A), N('EM_Iso_Ok'), N('EM_Iso_Warn')]),
    N('EM_Fault'),
  ]),
  N('ThermalMgmt', { line: '[coolantC > 120] / coolantC = 120;' }, [
    N('TM_Off', A), N('TM_Monitor'),
    N('TM_Cooling', { h: 'deep' }, [
      N('TM_Cool_Pump', { xb: true, a: true }),
      N('TM_Cool_Fan', {}, [N('TM_Fan_Low', A), N('TM_Fan_Mid'), N('TM_Fan_High', { line: '[coolantC > 0] / fanTicks = fanTicks + 1;' }), N('TM_Fan_Boost')]),
      N('TM_Cool_Chiller', { xb: true }),
    ]),
    N('TM_Heating', {}, [N('TM_Heat_Ptc', { xb: true, a: true }), N('TM_Heat_HeatPump'), N('TM_Heat_Done')]),
    N('TM_Overtemp'),
  ]),
  N('ChassisBody', { line: '[cabinTempC > 60] / cabinTempC = 60;' }, [
    N('CB_Sleep', A),
    N('CB_Awake', { and: true }, [
      N('CB_Doors', { line: '[doorFault > 0] / doorFault = 0;' }, [N('CB_Door_Closed', A), N('CB_Door_Opening', { xb: true }), N('CB_Door_Open'), N('CB_Door_Closing')]),
      N('CB_Lights', { line: '[ambientLux < 0] / ambientLux = 0;' }, [
        N('CB_Lgt_Off', A), N('CB_Lgt_Low'), N('CB_Lgt_High'), N('CB_Lgt_Hazard', { line: '[hazardReq > 0] / blinkCount = blinkCount + 1;' })]),
      N('CB_Hvac', { line: '[cabinTempC < -40] / cabinTempC = -40;' }, [N('CB_Hvac_Off', A), N('CB_Hvac_Vent'), N('CB_Hvac_Cool'), N('CB_Hvac_Heat')]),
    ]),
  ]),
  N('DiagnosticsMonitor', { line: '[dtcCount > 60000] / dtcCount = 60000;' }, [
    N('DM_Init', A),
    N('DM_Running', { and: true, line: '[dtcCount > 60000] / dtcCount = 60000;' }, MONITORS.map(mon)),
  ]),
];

const xbRegions: string[] = [];
/** "New State" / "New X-Bridges State" in a region, then the State panel (and the canvas position / size). */
function build(node: Node, region: string, index: number, columns: number, parallel: boolean) {
  const id = node.xb ? editor.createXBridgesState(region, node.n) : editor.createState(region, node.n);
  stateId[node.n] = id;
  priority[region] = (priority[region] ?? 0) + 10;
  const composite = !!node.ch;
  editor.editState(id, {
    x: (index % columns) * 260, y: Math.floor(index / columns) * 190, width: composite ? 220 : 190, height: composite ? 130 : 110,
    priority: priority[region],
    ...(node.a || parallel ? { autostart: true } : {}), ...(parallel ? { isParallel: true } : {}),
    ...(node.safe ? { isSafeState: true } : {}), ...(node.term ? { isTerminalState: true } : {}),
    ...(node.line ? { internalTransitions: node.line } : {}),
  });
  if (node.xb) xbRegions.push(node.n);
  if (node.ch) {
    const layer = editor.createRegion(id, node.n);
    regionOf[node.n] = layer;
    node.ch.forEach((child, i) => build(child, layer, i, node.and ? 5 : 4, !!node.and));
    if (node.h) editor.setHistory(id, node.h);
  }
}
TREE.forEach((node, i) => build(node, 'root', i, 3, true));
const total = editor.snapshot.states.length;
if (total !== 250) throw new Error(`expected 250 states, built ${total}`);

// ------------------------------------------------------------------------------------------------ X-Bridges canvases
for (const [state, input, output, gain] of XB) {
  const canvas = createXBridgesCanvas(editor);
  const inport = canvas.addBlock('Inport', 'Inport-1', 40, 120, { name: input });
  let last = inport; let lastHandle = 'out'; let x = 360;
  if (gain !== null) {
    const g = canvas.addBlock('GAIN', 'GAIN-1', x, 120, { gain });
    canvas.connect(last, lastHandle, g, 'u'); last = g; lastHandle = 'y'; x += 320;
  }
  const integrator = canvas.addBlock('Integrator', 'Integrator-1', x, 120, { initialCondition: 0 });
  canvas.connect(last, lastHandle, integrator, 'in');
  const outport = canvas.addBlock('Outport', 'Outport-1', x + 320, 120, { name: output });
  canvas.connect(integrator, 'out', outport, 'in');
  canvas.map('in', panel.idOf(input), inport);
  canvas.map('out', panel.idOf(output), outport);
  canvas.commit(stateId[state]);
}

// ------------------------------------------------------------------------------------------------ transitions
interface T { sig?: string; call?: string; when?: string; after?: string; at?: string; guard?: string; action?: string; internal?: boolean }
const trigger = (t: T): TransitionTrigger | undefined =>
  t.sig ? { kind: 'signal', signalId: `sig_${t.sig}` } : t.call ? { kind: 'call', operationId: t.call }
    : t.when ? { kind: 'change', expression: `when(${t.when})` } : t.after ? { kind: 'time', expression: `after(${t.after})` }
      : t.at ? { kind: 'time', expression: `at(${t.at})` } : undefined;
const must = (name: string) => { const id = stateId[name]; if (!id) throw new Error(`no state ${name}`); return id; };
/** "Transition" from a state to a state (or to the history junction of a state), then the Transition panel. */
function tr(source: string, target: string, t: T = {}, targetId?: string) {
  const id = editor.createTransition(must(source), targetId ?? must(target));
  countIn[source] = (countIn[source] ?? 0) + 1;
  const trg = trigger(t);
  editor.editTransition(id, {
    type: 'condition', condition: t.guard ?? t.when ?? '', action: t.action ?? '', afterTicks: null, order: countIn[source],
    ...(trg ? { trigger: trg } : {}), ...(t.internal ? { isInternal: true } : {}),
  });
}
const historyOf = (state: string) => {
  const layer = editor.snapshot.layers.find(l => l.parentStateId === must(state));
  const junction = editor.snapshot.junctions.find(j => layer?.junctionIds.includes(j.id) && (j.type === 'history' || j.type === 'deep-history'));
  if (!junction) throw new Error(`no history junction in ${state}`);
  return junction.id;
};

// ------------------------------------------------------------------------------------------------ plant / driver behaviour
// State-panel entry / during / exit actions only (editor fields). From Start with no input the chart drives itself:
// the coolant heat-soaks (TM), the cell imbalance grows and is bled (EM), and the X-Bridges integrators see their rates.
// The test-owned inputs speedKph and packCurrentA are written only in states a free run / the coulomb test never enters
// (VS_Driving, VS_Charging); brakePct, gearReverse, highBeamReq, hazardReq, hvacEnable are external driver commands.
const ACTIONS: Record<string, { entry?: string; during?: string; exit?: string }> = {
  TM_Monitor: { during: 'coolantC = coolantC + 0.5;' },
  TM_Cooling: { during: 'coolantC = coolantC + 0.1;' },
  ThermalMgmt: { during: 'cellTempC = coolantC + 3;' },
  TM_Cool_Pump: { entry: 'heatRemovedW = 800;' },
  TM_Cool_Chiller: { entry: 'chillerPowerW = 1500;' },
  TM_Heat_Ptc: { entry: 'ptcPowerW = 2000;' },
  EM_Bal_Idle: { during: 'cellDeltaMv = cellDeltaMv + 1;' },
  EM_Bal_Passive: { entry: 'bleedPowerW = 5;', during: 'cellDeltaMv = cellDeltaMv - 0.5;', exit: 'bleedPowerW = 0;' },
  EM_Iso_Measure: { entry: 'isoKohm = 800;' },
  PT_Precharge: { entry: 'prechargeCurrentA = 12;' },
  PT_Trq_Ramp: { entry: 'torqueRateNmps = throttlePct * 4;' },
  VS_Drv_Cruise: { during: 'packCurrentA = throttlePct * 0.8;' },
  VS_Drv_Regen: { entry: 'regenPowerKw = speedKph * 0.5;', during: 'packCurrentA = 0 - speedKph * 0.4;' },
  VS_Spt_Boost: { entry: 'boostPowerKw = 60;' },
  VS_Chg_Bulk: { entry: 'chargePowerKw = 40; packCurrentA = -30;' },
  VS_Flt_Assess: { entry: 'vsFaultLevel = 1;' },
  VS_Flt_Limp: { entry: 'vsFaultLevel = 2;' },
  CB_Door_Opening: { entry: 'doorSpeedMps = 0.3;' },
};
for (const [name, fields] of Object.entries(ACTIONS)) editor.editState(must(name), fields);

// ---- VehicleSupervisor (core: fixed by the acceptance scenario)
tr('VS_Off', 'VS_Ready', { sig: 'IgnitionOn' });
tr('VS_Off', 'VS_Standby', { sig: 'ParkRequest', guard: 'speedKph == 0' });
tr('VS_Standby', 'VS_Off', { sig: 'IgnitionOff' });
tr('VS_Standby', 'VS_Ready', { sig: 'IgnitionOn', guard: 'socPct > 5' });
tr('VS_Ready_SelfTest', 'VS_Ready_Idle', { after: '200 ms' });
tr('VS_Ready_Idle', 'VS_Ready_Precond', { when: 'coolantC < 5' });
tr('VS_Ready_Precond', 'VS_Ready_Idle', { when: 'coolantC > 10' });
tr('VS_Ready', 'VS_Charging', { sig: 'ChargerPlugged' });
tr('VS_Ready', 'VS_Driving', { sig: 'DriveRequest', guard: 'socPct > 5' });
tr('VS_Ready', 'VS_Off', { sig: 'IgnitionOff', guard: 'speedKph == 0' });
tr('VS_Charging', 'VS_Ready', { sig: 'ChargerUnplugged' }, historyOf('VS_Ready'));
tr('VS_Charging', 'VS_Fault', { sig: 'FaultDetected' });
tr('VS_Chg_Handshake', 'VS_Chg_Bulk', { at: '300 ms' });
tr('VS_Chg_Bulk', 'VS_Chg_Absorb', { when: 'socPct > 80' });
tr('VS_Chg_Absorb', 'VS_Chg_Done', { when: 'socPct >= 100' });
tr('VS_Chg_Done', 'VS_Chg_Handshake', { sig: 'ChargerPlugged' });
tr('VS_Drv_Launch', 'VS_Drv_Cruise', { when: 'speedKph > 30' });
tr('VS_Drv_Launch', 'VS_Drv_Stop', { sig: 'ParkRequest' });
tr('VS_Drv_Cruise', 'VS_Drv_Coast', { when: 'throttlePct < 2' });
tr('VS_Drv_Cruise', 'VS_Drv_Regen', { when: 'brakePct > 5' });
tr('VS_Drv_Cruise', 'VS_Drv_Stop', { when: 'speedKph < 1' });
tr('VS_Drv_Coast', 'VS_Drv_Cruise', { when: 'throttlePct > 10' });
tr('VS_Drv_Coast', 'VS_Drv_Stop', { when: 'speedKph < 1' });
tr('VS_Drv_Regen', 'VS_Drv_Cruise', { when: 'brakePct < 1' });
tr('VS_Drv_Regen', 'VS_Drv_Stop', { when: 'speedKph < 1' });
tr('VS_Drv_Stop', 'VS_Drv_Launch', { sig: 'DriveRequest' });
tr('VS_Cru_Eco', 'VS_Cru_Normal', { when: 'speedKph > 60' });
tr('VS_Cru_Normal', 'VS_Cru_Eco', { when: 'speedKph < 50' });
tr('VS_Cru_Normal', 'VS_Cru_Sport', { when: 'throttlePct > 90' });
tr('VS_Cru_Sport', 'VS_Cru_Normal', { when: 'throttlePct < 70' });
tr('VS_Eco_Accel', 'VS_Eco_Steady', { after: '500 ms' });
tr('VS_Eco_Steady', 'VS_Eco_Glide', { when: 'throttlePct < 5' });
tr('VS_Eco_Glide', 'VS_Eco_Accel', { when: 'throttlePct > 40' });
tr('VS_Nrm_Accel', 'VS_Nrm_Steady', { after: '500 ms' });
tr('VS_Nrm_Steady', 'VS_Nrm_Decel', { when: 'throttlePct < 10' });
tr('VS_Nrm_Decel', 'VS_Nrm_Accel', { when: 'throttlePct > 40' });
tr('VS_Spt_Accel', 'VS_Spt_Steady', { after: '400 ms' });
tr('VS_Spt_Steady', 'VS_Spt_Boost', { when: 'throttlePct > 95' });
tr('VS_Spt_Boost', 'VS_Spt_Steady', { when: 'throttlePct < 80' });
tr('VS_Driving', 'VS_Fault', { sig: 'FaultDetected' });
tr('VS_Driving', 'VS_Shutdown', { call: 'requestShutdown', guard: 'speedKph < 80' });
tr('VS_Driving', 'VS_Off', { sig: 'IgnitionOff', guard: 'speedKph < 5' });
tr('VS_Driving', 'VS_Driving', { sig: 'HornPressed', guard: 'hornCount < 60000', action: 'hornCount = hornCount + 1;', internal: true });
tr('VS_Fault', 'VS_Driving', { sig: 'FaultCleared' }, historyOf('VS_Driving'));
tr('VS_Fault', 'VS_Shutdown', { call: 'requestShutdown', guard: 'vsFaultLevel > 0' });
tr('VS_Flt_Assess', 'VS_Flt_Limp', { after: '1 s' });
tr('VS_Flt_Assess', 'VS_Flt_SafeStop', { when: 'vsFaultLevel > 1' });
tr('VS_Flt_Limp', 'VS_Flt_SafeStop', { after: '5 s' });
tr('VS_Shutdown', 'VS_Off', { sig: 'IgnitionOff' });
tr('VS_Sd_SaveNvm', 'VS_Sd_Wait', { after: '500 ms' });
tr('VS_Sd_Wait', 'VS_Sd_PowerOff', { after: '2 s' });

// ---- PowertrainCtrl
tr('PT_Disabled', 'PT_Precharge', { sig: 'IgnitionOn' });
tr('PT_Precharge', 'PT_Enabled', { after: '500 ms' });
tr('PT_Precharge', 'PT_Fault', { sig: 'FaultDetected' });
tr('PT_Enabled', 'PT_Derate', { when: 'motorTempC > 100' });
tr('PT_Enabled', 'PT_Disabled', { sig: 'IgnitionOff' });
tr('PT_Enabled', 'PT_Fault', { sig: 'FaultDetected' });
tr('PT_Enabled', 'PT_Enabled', { when: 'motorTempC > 120', action: 'derateReq = 1;', internal: true });
tr('PT_Derate', 'PT_Enabled', { when: 'motorTempC < 90' });
tr('PT_Derate', 'PT_Fault', { when: 'motorTempC > 150' });
tr('PT_Fault', 'PT_Derate', { sig: 'FaultCleared' }, historyOf('PT_Derate'));
tr('PT_Fault', 'PT_Disabled', { sig: 'IgnitionOff', guard: 'speedKph < 5' });
tr('PT_Der_Level1', 'PT_Der_Level2', { when: 'motorTempC > 110' });
tr('PT_Der_Level2', 'PT_Der_Level3', { when: 'motorTempC > 130' });
tr('PT_Der_Level2', 'PT_Der_Level1', { when: 'motorTempC < 100' });
tr('PT_Der_Level3', 'PT_Der_Level2', { when: 'motorTempC < 120' });
tr('PT_Trq_Idle', 'PT_Trq_Ramp', { when: 'throttlePct > 5' });
tr('PT_Trq_Ramp', 'PT_Trq_Hold', { after: '200 ms' });
tr('PT_Trq_Hold', 'PT_Trq_Idle', { when: 'throttlePct <= 5' });
tr('PT_Trq_Hold', 'PT_Trq_Reverse', { when: 'gearReverse > 0' });
tr('PT_Trq_Reverse', 'PT_Trq_Idle', { when: 'gearReverse == 0' });
tr('PT_Spd_Normal', 'PT_Spd_Approach', { when: 'speedKph > 80' });
tr('PT_Spd_Approach', 'PT_Spd_Limit', { when: 'speedKph > 90' });
tr('PT_Spd_Approach', 'PT_Spd_Normal', { when: 'speedKph < 75' });
tr('PT_Spd_Limit', 'PT_Spd_Overspeed', { when: 'speedKph > 105' });
tr('PT_Spd_Limit', 'PT_Spd_Approach', { when: 'speedKph < 85' });
tr('PT_Spd_Overspeed', 'PT_Spd_Limit', { when: 'speedKph < 100' });
tr('PT_Drt_Ok', 'PT_Drt_Warm', { when: 'motorTempC > 80' });
tr('PT_Drt_Warm', 'PT_Drt_Hot', { when: 'motorTempC > 100' });
tr('PT_Drt_Warm', 'PT_Drt_Ok', { when: 'motorTempC < 75' });
tr('PT_Drt_Hot', 'PT_Drt_Critical', { when: 'motorTempC > 120' });
tr('PT_Drt_Hot', 'PT_Drt_Warm', { when: 'motorTempC < 95' });
tr('PT_Drt_Critical', 'PT_Drt_Hot', { when: 'motorTempC < 115' });

// ---- EnergyMgmt
tr('EM_Init', 'EM_Active', { after: '50 ms' });
tr('EM_Active', 'EM_Isolation', { when: 'isoKohm < 500' });
tr('EM_Active', 'EM_Fault', { sig: 'FaultDetected' });
tr('EM_Active', 'EM_Active', { when: 'socPct < 20', action: 'lowSocWarn = 1;', internal: true });
tr('EM_Isolation', 'EM_Active', { when: 'isoKohm > 600' });
tr('EM_Isolation', 'EM_Fault', { sig: 'FaultDetected' });
tr('EM_Fault', 'EM_Init', { sig: 'FaultCleared' });
tr('EM_Soc_Count', 'EM_Soc_Recal', { call: 'requestRecalibration' });
tr('EM_Soc_Recal', 'EM_Soc_Rest', { after: '1 s' });
tr('EM_Soc_Rest', 'EM_Soc_Count', { after: '500 ms' });
tr('EM_Bal_Idle', 'EM_Bal_Passive', { when: 'cellDeltaMv > 20' });
tr('EM_Bal_Passive', 'EM_Bal_Done', { when: 'cellDeltaMv < 5' });
tr('EM_Bal_Done', 'EM_Bal_Idle', { after: '1 s' });
tr('EM_Lim_Normal', 'EM_Lim_Cold', { when: 'cellTempC < 0' });
tr('EM_Lim_Normal', 'EM_Lim_Hot', { when: 'cellTempC > 45' });
tr('EM_Lim_Normal', 'EM_Lim_LowSoc', { when: 'socPct < 15' });
tr('EM_Lim_Cold', 'EM_Lim_Normal', { when: 'cellTempC > 5' });
tr('EM_Lim_Hot', 'EM_Lim_Normal', { when: 'cellTempC < 40' });
tr('EM_Lim_LowSoc', 'EM_Lim_Normal', { when: 'socPct > 20' });
tr('EM_Iso_Measure', 'EM_Iso_Ok', { guard: 'isoKohm > 500' });
tr('EM_Iso_Measure', 'EM_Iso_Warn', { guard: 'isoKohm <= 500' });
tr('EM_Iso_Ok', 'EM_Iso_Measure', { after: '2 s' });
tr('EM_Iso_Warn', 'EM_Iso_Measure', { after: '1 s' });

// ---- ThermalMgmt
tr('TM_Off', 'TM_Monitor', { sig: 'IgnitionOn' });
tr('TM_Off', 'TM_Monitor', { after: '300 ms' });
tr('TM_Monitor', 'TM_Overtemp', { when: 'coolantC > 60' });
tr('TM_Monitor', 'TM_Cooling', { when: 'coolantC > 35' });
tr('TM_Monitor', 'TM_Heating', { when: 'coolantC < 5' });
tr('TM_Monitor', 'TM_Off', { sig: 'IgnitionOff' });
tr('TM_Monitor', 'TM_Monitor', { at: '1 s', guard: 'tmSamples < 60000', action: 'tmSamples = tmSamples + 1;', internal: true });
tr('TM_Cooling', 'TM_Overtemp', { when: 'coolantC > 60' });
tr('TM_Cooling', 'TM_Monitor', { when: 'coolantC < 30' });
tr('TM_Overtemp', 'TM_Cooling', { when: 'coolantC < 55' }, historyOf('TM_Cooling'));
tr('TM_Heating', 'TM_Monitor', { when: 'coolantC > 12' });
tr('TM_Cool_Pump', 'TM_Cool_Fan', { after: '500 ms' });
tr('TM_Cool_Fan', 'TM_Cool_Chiller', { when: 'coolantC > 45' });
tr('TM_Cool_Chiller', 'TM_Cool_Fan', { when: 'coolantC < 42' });
tr('TM_Fan_Low', 'TM_Fan_Mid', { when: 'coolantC > 38' });
tr('TM_Fan_Mid', 'TM_Fan_High', { when: 'coolantC > 42' });
tr('TM_Fan_Mid', 'TM_Fan_Low', { when: 'coolantC < 36' });
tr('TM_Fan_High', 'TM_Fan_Boost', { when: 'coolantC > 50' });
tr('TM_Fan_High', 'TM_Fan_Mid', { when: 'coolantC < 40' });
tr('TM_Fan_Boost', 'TM_Fan_High', { when: 'coolantC < 48' });
tr('TM_Heat_Ptc', 'TM_Heat_HeatPump', { after: '2 s' });
tr('TM_Heat_HeatPump', 'TM_Heat_Done', { when: 'coolantC > 10' });
tr('TM_Heat_Done', 'TM_Heat_Ptc', { when: 'coolantC < 3' });

// ---- ChassisBody
tr('CB_Sleep', 'CB_Awake', { sig: 'IgnitionOn' });
tr('CB_Awake', 'CB_Sleep', { sig: 'IgnitionOff' });
tr('CB_Door_Closed', 'CB_Door_Opening', { sig: 'DoorButton' });
tr('CB_Door_Opening', 'CB_Door_Open', { after: '1 s' });
tr('CB_Door_Open', 'CB_Door_Closing', { sig: 'DoorButton' });
tr('CB_Door_Closing', 'CB_Door_Closed', { after: '1 s' });
tr('CB_Lgt_Off', 'CB_Lgt_Low', { when: 'ambientLux < 50' });
tr('CB_Lgt_Off', 'CB_Lgt_Hazard', { when: 'hazardReq > 0' });
tr('CB_Lgt_Low', 'CB_Lgt_High', { when: 'highBeamReq > 0' });
tr('CB_Lgt_Low', 'CB_Lgt_Off', { when: 'ambientLux > 80' });
tr('CB_Lgt_High', 'CB_Lgt_Low', { when: 'highBeamReq == 0' });
tr('CB_Lgt_Hazard', 'CB_Lgt_Off', { when: 'hazardReq == 0' });
tr('CB_Hvac_Off', 'CB_Hvac_Vent', { after: '1 s' });
tr('CB_Hvac_Vent', 'CB_Hvac_Cool', { when: 'cabinTempC > 26' });
tr('CB_Hvac_Vent', 'CB_Hvac_Heat', { when: 'cabinTempC < 16' });
tr('CB_Hvac_Vent', 'CB_Hvac_Off', { when: 'hvacEnable == 0' });
tr('CB_Hvac_Cool', 'CB_Hvac_Vent', { when: 'cabinTempC < 24' });
tr('CB_Hvac_Heat', 'CB_Hvac_Vent', { when: 'cabinTempC > 20' });

// ---- DiagnosticsMonitor
tr('DM_Init', 'DM_Running', { after: '100 ms' });
tr('DM_Running', 'DM_Init', { sig: 'IgnitionOff' });
for (const m of MONITORS) {
  const f = `flt_${m}`;
  tr(`DM_${m}_Pass`, `DM_${m}_Pending`, { when: `${f} > 0` });
  tr(`DM_${m}_Pending`, `DM_${m}_Confirmed`, { after: '200 ms', guard: `${f} > 0` });
  tr(`DM_${m}_Pending`, `DM_${m}_Pass`, { guard: `${f} == 0` });
  tr(`DM_${m}_Confirmed`, `DM_${m}_Healing`, { when: `${f} == 0` });
  tr(`DM_${m}_Healing`, `DM_${m}_Pass`, { after: '1 s' });
  tr(`DM_${m}_Healing`, `DM_${m}_Pending`, { guard: `${f} > 0` });
}

// ------------------------------------------------------------------------------------------------ verify and write
// the app's Validate rejects two transitions of one source with the same type, guard, afterTicks and trigger
const appKeys = new Map<string, string[]>();
for (const t of editor.snapshot.transitions) {
  const key = `${t.sourceId}|${transitionConflictKey(t)}`;
  appKeys.set(key, [...(appKeys.get(key) ?? []), t.id]);
}
const clashes = [...appKeys.entries()].filter(([, ids]) => ids.length > 1);
if (clashes.length) {
  const nameOf = (id: string) => editor.snapshot.states.find(x => x.id === id)?.name ?? id;
  throw new Error(`Validate would report conflicting transitions from: ${[...new Set(clashes.map(([key]) => nameOf(key.split('|')[0])))].join(', ')}`);
}
const chart = {
  tickMs: TICK_MS, safetyMode: false, states: editor.snapshot.states, junctions: editor.snapshot.junctions,
  transitions: editor.snapshot.transitions, variables: panel.variables, layers: editor.snapshot.layers,
};
createAppSimulationSession(chart as never, [], { signalNames }); // throws unless the state machine passes the app's rules
const generated = generateMISRACCode(chart as never, { signalNames } as never) as { errors?: Array<{ type: string; message: string }> };
const codegenErrors = (generated.errors ?? []).filter(e => e.type === 'error');
if (codegenErrors.length) throw new Error(`Generate C/H reports:\n${codegenErrors.slice(0, 10).map(e => e.message).join('\n')}`);
const repoFindings = validateSysmlRepository(sysml.repository, { externalEndpoints: new Map() } as never).diagnostics;
if (repoFindings.length) throw new Error(`repository validator: ${JSON.stringify(repoFindings.slice(0, 5))}`);

const saved = serializeSysmlProjectState(sysml.repository, sysml.diagramPresentations ?? {}, sysml.coordinates);
const payload = createUnifiedProjectPayload({
  version: 'v2.4 ENGINE', projectName: 'SM250_Scenario', ...chart,
  view: { scale: 0.5, offsetX: 40, offsetY: 40 }, interfaceRealizations: [], customStereotypes: [], hmiComponents: [],
  vlabNodes: [], vlabEdges: [], globalXBridgesNodes: [], globalXBridgesEdges: [], entropyNodes: [], entropyEdges: [],
  openTabs: ['statemachine'], diagramNavigationStack: [],
  blocks: [], relationships: [], parts: [], connectors: [],
  sysmlRepository: saved.sysmlRepository, sysmlCoordinates: saved.sysmlCoordinates, diagramPresentations: saved.diagramPresentations,
} as never, () => new Date('2026-12-13T00:00:00Z'));
writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`);
const s = editor.snapshot;
console.log(`wrote ${OUT}: ${s.states.length} states, ${s.states.filter(x => x.isXBridges).length} X-Bridges, ${s.transitions.length} transitions, ` +
  `${s.junctions.length} history junctions, ${s.layers.length} regions, ${SIGNALS.length} signals, ${panel.variables.length} variables`);
