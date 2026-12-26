/**
 * Writes samples/stateflow/*.adia, one SysML v2 project per Stateflow feature, so that every file is exactly what ADIA
 * writes: the running web app creates an empty project with one state def and saves it; the chart below (only data the
 * editor can make) is put into that file; the app opens it and saves it with its own Save.
 *
 *   npx vite --port 3000                                            # the app
 *   node scripts/make_stateflow_samples.mjs [url] [--shots dir] [name ...]
 *
 * Chromium comes from Playwright (PLAYWRIGHT_BROWSERS_PATH / CHROMIUM_PATH).
 */
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUTPUT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'samples', 'stateflow');

const args = process.argv.slice(2);
const shotsAt = args.indexOf('--shots');
const shots = shotsAt < 0 ? null : args.splice(shotsAt, 2)[1];
const url = args[0]?.startsWith('http') ? args.shift() : 'http://127.0.0.1:3000/';

// ---- the parts of a chart, with the fields the editor writes ----------------------------------------------------------

const state = (name, x, y, extra = {}) => ({
  id: name, name, x, y, width: 160, height: 100, entry: '', during: '', exit: '', isActive: false, color: '#c96c8a',
  parentId: 'root', children: [], priority: 10, isParallel: false, regionId: null, autostart: false,
  historyType: 'none', internalTransitions: '', ...extra,
});
const junction = (name, x, y) => ({ id: name, x, y, name, color: '#c96c8a', parentId: 'root', type: 'junction' });
const go = (sourceId, targetId, extra = {}) => ({
  id: `${sourceId}-${targetId}-${extra.order ?? 1}`, sourceId, targetId, condition: '', action: '', afterTicks: null,
  type: 'condition', hasControlPoint: false, order: 1, ...extra,
});
const data = (name, type, initialValue, description, extra = {}) => ({
  id: name, name, type, initialValue,
  currentValue: type === 'bool' ? initialValue === 'true' : Number(initialValue) || 0,
  visibleInScope: true, description, ...extra,
});
const input = { scope: 'input' };
const output = { scope: 'output' };
const parameter = { scope: 'parameter' };
const constant = { scope: 'constant' };

/** One layer for the root and one for every state with substates. */
const layersOf = (states, junctions, transitions) => ['root', ...states.map((item) => item.id)]
  .filter((id) => id === 'root' || states.some((item) => item.parentId === id))
  .map((id) => {
    const vertices = [...states, ...junctions].filter((item) => item.parentId === id).map((item) => item.id);
    return {
      id, name: id === 'root' ? 'Root' : id, parentStateId: id === 'root' ? null : id,
      stateIds: states.filter((item) => item.parentId === id).map((item) => item.id),
      junctionIds: junctions.filter((item) => item.parentId === id).map((item) => item.id),
      transitionIds: transitions.filter((item) => vertices.includes(item.sourceId)).map((item) => item.id),
    };
  });

// ---- the samples ------------------------------------------------------------------------------------------------------

const SAMPLES = {
  temporal: {
    machine: 'PedestrianCrossing', project: 'Stateflow temporal operators',
    states: [
      state('Green', 5, 90, { autostart: true, width: 160, entry: 'light = 1; walk = false; waited = 0;', priority: 10 }),
      state('Yellow', 375, 90, { width: 160, entry: 'light = 2;', priority: 20 }),
      state('Walk', 375, 400, { width: 160, entry: 'light = 3; walk = true;', during: 'waited = elapsed(sec);', priority: 30 }),
      state('Flashing', 5, 400, { width: 160, internalTransitions: '[every(4, tick)] / walk = !walk', priority: 40 }),
    ],
    // The times are short so that a simulation run shows the whole cycle.
    transitions: [
      go('Green', 'Yellow', { type: 'and', afterTicks: 200, temporalUnit: 'msec', condition: 'waiting > 0' }),
      go('Yellow', 'Walk', { type: 'after', afterTicks: 100, temporalUnit: 'msec', labelOffset: { x: -60, y: 0 } }),
      go('Walk', 'Flashing', { type: 'after', afterTicks: 300, temporalUnit: 'msec' }),
      go('Flashing', 'Green', { type: 'after', afterTicks: 200, temporalUnit: 'msec', labelOffset: { x: 60, y: 0 } }),
      // A late pedestrian gets the walk phase again, but only shortly after the blinking began.
      go('Flashing', 'Walk', { type: 'and', afterTicks: 100, temporalOperator: 'before', temporalUnit: 'msec', condition: 'hasChanged(waiting) && waiting > 0', order: 2, labelOffset: { x: 0, y: -55 } }),
    ],
    variables: [
      data('waiting', 'int32', '0', 'Pedestrians who pressed the button.', { ...input, minimum: 0, maximum: 8 }),
      data('light', 'int32', '1', 'Car signal: 1 green, 2 yellow, 3 red.', output),
      data('walk', 'bool', 'false', 'Walk lamp; blinks before it goes out.', output),
      data('waited', 'double', '0', 'How long the walk phase has lasted.', { ...output, unit: 's' }),
    ],
  },

  'condition-actions': {
    machine: 'ParcelSorter', project: 'Stateflow condition actions',
    states: [
      state('Waiting', 10, 260, { autostart: true, entry: 'lane = 0;', priority: 10 }),
      state('Light', 360, 80, { entry: 'lane = 1;', priority: 20 }),
      state('Heavy', 360, 440, { entry: 'lane = 2;', priority: 30 }),
    ],
    junctions: [junction('Weigh', 270, 310), junction('Added', 460, 310)],
    transitions: [
      go('Waiting', 'Weigh', { condition: 'count > 0', conditionAction: 'i = 0; total = 0;', labelOffset: { x: -45, y: -50 } }),
      // The counted loop: one item of the parcel is added each time round.
      go('Weigh', 'Added', { condition: 'i < count', conditionAction: 'i = i + 1; total = total + weight;', labelOffset: { x: 30, y: -28 } }),
      go('Added', 'Weigh'),
      go('Weigh', 'Heavy', { condition: 'total > LIMIT', order: 2 }),
      go('Weigh', 'Light', { order: 3 }),
      go('Light', 'Waiting', { condition: 'count == 0', labelOffset: { x: -80, y: -40 } }),
      go('Heavy', 'Waiting', { condition: 'count == 0' }),
    ],
    variables: [
      data('count', 'int32', '0', 'Items in the parcel on the scale; 0 when it is empty.', { ...input, minimum: 0, maximum: 8 }),
      data('weight', 'int32', '0', 'Weight of one item.', { ...input, minimum: 0, maximum: 20, unit: 'kg' }),
      data('lane', 'int32', '0', 'Output lane: 0 none, 1 light, 2 heavy.', output),
      data('i', 'int32', '0', 'Item counter of the loop.'),
      data('total', 'int32', '0', 'Sum of the item weights.', { unit: 'kg' }),
      data('LIMIT', 'int32', '50', 'A parcel above this weight is heavy.', { ...constant, unit: 'kg' }),
    ],
  },

  'data-and-enumerations': {
    machine: 'Thermostat', project: 'Stateflow data and enumerations',
    enumTypes: [{ name: 'Mode', literals: [{ name: 'Off', value: 0 }, { name: 'Heat', value: 1 }, { name: 'Cool', value: 2 }] }],
    states: [
      state('Heating', 190, 75, { entry: 'command = Mode.Heat;', during: 'power = max(min((high - temp) * 10, FULL), 0);', exit: 'power = 0;', priority: 20 }),
      state('Standby', 190, 255, { autostart: true, entry: 'command = Mode.Off;', priority: 10 }),
      state('Cooling', 190, 435, { entry: 'command = Mode.Cool;', during: 'power = max(min((temp - low) * 10, FULL), 0);', exit: 'power = 0;', priority: 30 }),
    ],
    transitions: [
      go('Standby', 'Heating', { condition: 'want == Mode.Heat && temp < low', labelOffset: { x: -108, y: 0 } }),
      go('Heating', 'Standby', { condition: 'want != Mode.Heat || temp > high', labelOffset: { x: 108, y: 0 } }),
      go('Standby', 'Cooling', { condition: 'want == Mode.Cool && temp > high', order: 2, labelOffset: { x: -138, y: 0 } }),
      go('Cooling', 'Standby', { condition: 'want != Mode.Cool || temp < low', labelOffset: { x: 138, y: 0 } }),
    ],
    variables: [
      data('want', 'int32', 'Mode.Off', 'Mode chosen on the panel.', { ...input, enumType: 'Mode' }),
      data('temp', 'double', '20', 'Room temperature.', { ...input, minimum: -20, maximum: 60, unit: 'degC' }),
      data('command', 'int32', 'Mode.Off', 'Mode sent to the unit.', { ...output, enumType: 'Mode' }),
      data('power', 'int16', '0', 'Power demand.', { ...output, minimum: 0, maximum: 100, unit: '%' }),
      data('low', 'double', '20', 'Heat below this temperature (calibration).', { ...parameter, unit: 'degC' }),
      data('high', 'double', '23', 'Cool above this temperature (calibration).', { ...parameter, unit: 'degC' }),
      data('FULL', 'double', '100', 'Largest power demand.', { ...constant, unit: '%' }),
    ],
  },

  functions: {
    machine: 'TankControl', project: 'Stateflow functions and truth tables',
    states: [
      state('Holding', 190, 255, { autostart: true, entry: 'valve = 0; request = 0;', during: 'request = choose(level, ready);', priority: 10 }),
      state('Filling', 190, 75, { during: 'request = choose(level, ready); valve = clamp((60 - level) * 4);', priority: 20 }),
      state('Draining', 190, 435, { during: 'request = choose(level, ready); valve = clamp((level - 40) * 4);', priority: 30 }),
    ],
    transitions: [
      go('Holding', 'Filling', { condition: 'request == 1', labelOffset: { x: -110, y: 0 } }),
      go('Filling', 'Holding', { condition: 'level >= 50 || request == 0', labelOffset: { x: 100, y: 0 } }),
      go('Holding', 'Draining', { condition: 'request == 2', order: 2, labelOffset: { x: -110, y: 0 } }),
      go('Draining', 'Holding', { condition: 'level <= 50 || request == 0', labelOffset: { x: 100, y: 0 } }),
    ],
    variables: [
      data('level', 'int32', '50', 'Measured fill level.', { ...input, minimum: 0, maximum: 100, unit: '%' }),
      data('ready', 'bool', 'false', 'Pump and sensor are ready.', input),
      data('valve', 'int32', '0', 'Valve opening.', { ...output, unit: '%' }),
      data('request', 'int32', '0', 'Result of the truth table: 0 hold, 1 fill, 2 drain.'),
    ],
    functions: [
      {
        id: 'choose', name: 'choose', kind: 'truthTable', inputs: [{ name: 'now', type: 'int32' }, { name: 'ok', type: 'bool' }],
        output: { name: 'what', type: 'int32' },
        conditions: [{ expression: 'ok', description: 'ready' }, { expression: 'now < 20', description: 'low' }, { expression: 'now > 80', description: 'high' }],
        decisions: [
          { entries: ['F', '-', '-'], action: 'what = 0;', description: 'not ready: hold' },
          { entries: ['T', 'T', '-'], action: 'what = 1;', description: 'fill' },
          { entries: ['T', 'F', 'T'], action: 'what = 2;', description: 'drain' },
          { entries: ['T', 'F', 'F'], action: 'what = 0;', description: 'hold' },
        ],
      },
      {
        id: 'clamp', name: 'clamp', kind: 'graphical', inputs: [{ name: 'u', type: 'int32' }], output: { name: 'y', type: 'int32' },
        junctions: [{ ...junction('Begin', 60, 120), parentId: null, autostart: true }, { ...junction('End', 420, 120), parentId: null }],
        transitions: [
          go('Begin', 'End', { condition: 'u > 100', conditionAction: 'y = 100;' }),
          go('Begin', 'End', { condition: 'u < 0', conditionAction: 'y = 0;', order: 2 }),
          go('Begin', 'End', { conditionAction: 'y = u;', order: 3 }),
        ],
      },
    ],
  },

  arrays: {
    machine: 'MovingAverage', project: 'Stateflow arrays',
    states: [
      state('Collecting', 190, 75, { autostart: true, entry: 'buffer = 0; total = 0; at = 0;', during: 'buffer[at] = sample; total = total + sample; at = at + 1;', priority: 10 }),
      state('Normal', 190, 255, {
        entry: 'alarm = false; average = total / 4.0;', during: 'total = total - buffer[at] + sample; buffer[at] = sample; at = (at + 1) % 4; average = total / 4.0;', priority: 20,
      }),
      state('High', 190, 435, {
        entry: 'alarm = true;', during: 'total = total - buffer[at] + sample; buffer[at] = sample; at = (at + 1) % 4; average = total / 4.0;', priority: 30,
      }),
    ],
    transitions: [
      go('Collecting', 'Normal', { condition: 'at >= 4', action: 'at = 0;', labelOffset: { x: 90, y: 0 } }),
      go('Normal', 'High', { condition: 'average > limit[1]', labelOffset: { x: -100, y: 0 } }),
      go('High', 'Normal', { condition: 'average < limit[0]', labelOffset: { x: 100, y: 0 } }),
      go('Normal', 'Collecting', { condition: 'sample == 0', order: 2, labelOffset: { x: -80, y: 0 } }),
    ],
    variables: [
      data('sample', 'int32', '0', 'Measured value; 0 restarts the average.', { ...input, minimum: 0, maximum: 100 }),
      data('average', 'double', '0', 'Mean of the last four samples.', output),
      data('alarm', 'bool', 'false', 'The mean is too high.', output),
      data('buffer', 'int16', '0', 'The last four samples.', { size: [4] }),
      data('at', 'int32', '0', 'Next element to write.'),
      data('total', 'int32', '0', 'Sum of the buffer.'),
      data('limit', 'double', '[40 60]', 'Alarm off below the first, on above the second value.', { ...constant, size: [2] }),
    ],
  },

  'events-and-send': {
    machine: 'Turnstile', project: 'Stateflow events and directed send',
    states: [
      state('Gate', 60, 90, { isParallel: true, autostart: true, width: 420, height: 150, priority: 10 }),
      state('Counter', 60, 330, {
        isParallel: true, autostart: true, width: 420, height: 130, priority: 20,
        eventActions: [{ signalId: 'Passed', action: 'people = people + 1;' }],
      }),
      state('Locked', 40, 100, {
        parentId: 'Gate', autostart: true, width: 180, priority: 10,
        eventActions: [{ signalId: 'Coin', action: 'credit = credit + 1; coins = coins + 1;' }],
      }),
      state('Open', 340, 100, {
        parentId: 'Gate', width: 180, priority: 20,
        eventActions: [{ signalId: 'Push', action: 'send(Passed, Counter); credit = max(credit - 1, 0);' }],
      }),
    ],
    transitions: [
      go('Locked', 'Open', { condition: 'credit > 0' }),
      go('Open', 'Locked', { condition: 'credit == 0' }),
    ],
    variables: [
      data('credit', 'int32', '0', 'Coins inserted and not yet used.'),
      data('coins', 'int32', '0', 'Coins taken.', output),
      data('people', 'int32', '0', 'People who passed the gate.', output),
    ],
  },

  'fixed-point': {
    machine: 'HeaterControl', project: 'Stateflow fixed point',
    states: [
      state('Off', 10, 90, { autostart: true, entry: 'duty = 0; sum = 0;', during: 'error = target - temp;', priority: 10 }),
      state('Heating', 320, 90, {
        during: 'error = target - temp; sum = sum + error / 8; duty = min(max(error * kp + sum * ki, 0), 100);', priority: 20,
      }),
      state('Holding', 320, 430, { during: 'error = target - temp; duty = min(max(sum * ki, 0), 100);', priority: 30 }),
    ],
    transitions: [
      go('Off', 'Heating', { condition: 'error > BAND' }),
      go('Heating', 'Holding', { condition: 'error <= BAND', labelOffset: { x: 55, y: 0 } }),
      go('Holding', 'Heating', { condition: 'error > BAND', labelOffset: { x: -50, y: 0 } }),
      go('Holding', 'Off', { condition: 'error < -BAND', order: 2 }),
    ],
    variables: [
      data('temp', 'int16', '20', 'Measured temperature, fixdt(1,16,8).', { ...input, minimum: 0, maximum: 100, unit: 'degC', fractionLength: 8 }),
      data('target', 'int16', '37.5', 'Set point.', { ...parameter, unit: 'degC', fractionLength: 8 }),
      data('duty', 'uint8', '0', 'Heater duty cycle.', { ...output, unit: '%', fractionLength: 1 }),
      data('error', 'int16', '0', 'Set point minus temperature.', { unit: 'degC', fractionLength: 7 }),
      data('sum', 'int32', '0', 'Integral of the error.', { fractionLength: 12 }),
      data('kp', 'uint16', '4', 'Proportional gain.', { ...parameter, fractionLength: 10 }),
      data('ki', 'uint16', '0.05', 'Integral gain.', { ...parameter, fractionLength: 14 }),
      data('BAND', 'uint8', '0.5', 'Allowed deviation.', { ...constant, unit: 'degC', fractionLength: 4 }),
    ],
  },
};

// ---- the app ----------------------------------------------------------------------------------------------------------

const welcomeAway = async (page) => {
  await page.goto(url, { timeout: 180000 });
  await page.locator('#root > *').first().waitFor({ state: 'attached', timeout: 60000 });
  const overlay = page.getByTestId('welcome-overlay');
  for (let i = 0; i < 20 && await overlay.isVisible(); i++) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
  }
};

const save = async (page, path) => {
  const download = page.waitForEvent('download', { timeout: 120000 });
  await page.getByTitle(/^Save/).first().click();
  await (await download).saveAs(path);
};

/** An empty SysML v2 project with one state def and its simulation-and-code chart, saved by the app. */
const emptyProject = async (page, machine, path) => {
  await welcomeAway(page);
  await page.getByTestId('choose-sysml-v2').click();
  await page.getByTestId('v2-kernel-status').filter({ hasText: /ready/i }).waitFor({ timeout: 120000 });
  await page.getByTestId('v2-create-stateDef').click();
  await page.getByTestId('v2-create-name').fill(machine);
  await page.getByTestId('v2-create-confirm').click();
  await page.getByTestId('v2-explorer').getByText(machine, { exact: true }).dblclick();
  await page.getByTestId('v2-choose-diagram').getByRole('menuitem', { name: /simulation and code/i }).click();
  await page.getByTestId('statemachine-canvas').waitFor();
  const box = await page.getByTestId('statemachine-canvas').boundingBox();
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(3000);
  await save(page, path);
};

/** The project with the chart of the sample in every place the file holds the open chart. */
const withSample = (project, sample) => {
  const [chartId] = Object.keys(project.sysmlV2.stateMachines);
  const junctions = sample.junctions ?? [];
  const chart = {
    states: sample.states,
    junctions,
    transitions: sample.transitions,
    variables: sample.variables,
    layers: layersOf(sample.states, junctions, sample.transitions),
    ...(sample.enumTypes ? { enumTypes: sample.enumTypes } : {}),
    ...(sample.functions ? { functions: sample.functions } : {}),
    // The tick of the samples is 10 ms.
    tickMs: 10,
  };
  return {
    ...project,
    ...chart,
    projectName: sample.project,
    sysmlV2: { ...project.sysmlV2, stateMachines: { [chartId]: { ...project.sysmlV2.stateMachines[chartId], ...chart } } },
    workspaceFiles: project.workspaceFiles.map((file) => (file.id === `v2sm:${chartId}`
      ? { ...file, data: { ...file.data, ...chart } } : file)),
  };
};

const names = args.length > 0 ? args : Object.keys(SAMPLES);
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
mkdirSync(OUTPUT, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });
try {
  for (const name of names) {
    const sample = SAMPLES[name];
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    const scratch = join(tmpdir(), `stateflow-sample-${name}.adia`);
    await emptyProject(page, sample.machine, scratch);
    writeFileSync(scratch, JSON.stringify(withSample(JSON.parse(readFileSync(scratch, 'utf8')), sample)));

    await welcomeAway(page);
    await page.locator('input[type="file"][accept=".adia,.json"]').setInputFiles(scratch);
    // A SysML v2 project opens on its model; the chart is its tab.
    await page.getByTestId('diagram-workspace-tabs').getByText(sample.machine, { exact: true }).click({ timeout: 60000 });
    await page.getByTestId('statemachine-canvas').waitFor();
    // The model text of the state def follows the chart once the kernel has analysed the project.
    await page.waitForTimeout(8000);
    const file = join(OUTPUT, `${name}.adia`);
    await save(page, file);
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
    await context.close();
    if (errors.length) throw new Error(`the app reported errors for ${name}:\n${errors.join('\n')}`);
    console.log(`saved by ADIA: ${file}`);
  }
} finally {
  await browser.close();
}
