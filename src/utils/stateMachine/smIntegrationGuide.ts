/**
 * INTEGRATION_GUIDE.md: how the generated code of one chart is linked with the drivers of a microcontroller, with the
 * names of this chart. Everything in it is read from the generated files, so it cannot differ from them.
 */
import { cDataMemberName } from './smCIdentifierPolicy';
import type { SemanticModel, SemanticVariable } from './smSemanticModel';

export interface GuideFile { readonly name: string; readonly content: string }

interface Member {
  readonly type: string;
  readonly name: string;
  readonly dimensions: string;
  readonly note: string;
  readonly variable: SemanticVariable | undefined;
  readonly role: 'input' | 'output' | 'internal';
}

const row = (...cells: string[]): string => `| ${cells.map((cell) => cell.replace(/\|/g, '\\|')).join(' | ')} |`;
const table = (head: string[], rows: string[][]): string[] => [row(...head), row(...head.map(() => '---')), ...rows.map((cells) => row(...cells))];
const code = (text: string): string => `\`${text}\``;

const withoutFunctions = (source: string, names: readonly string[]): string => names.reduce(
  (text, name) => text.replace(new RegExp(`^[^\\n]*\\b${name}\\([^\\n]*\\)\\n\\{[\\s\\S]*?^\\}$`, 'm'), ''), source);

const membersOf = (ir: SemanticModel, sources: (name: string) => string): { members: Member[]; declared: boolean } => {
  const body = /typedef struct \{\n((?:(?!typedef struct)[\s\S])*?)\} SM_Data_t;/.exec(sources('sm_config.h'))?.[1] ?? '';
  const logic = [withoutFunctions(sources('sm_core.c'), ['SM_Init', 'SM_Reset', 'SM_ReadInputs']), sources('sm_user_logic.c'), sources('sm_xbridges.c')].join('\n');
  const variables = new Map(Object.values(ir.variables).map((variable) => [cDataMemberName(variable.name), variable]));
  const declared = Object.values(ir.variables).some((variable) => variable.scope === 'input' || variable.scope === 'output');
  const members = [...body.matchAll(/^ {4}(\w+) (\w+)((?:\[\d+U?\])*);(?: \/\* (.*) \*\/)?$/gm)].map(([, type, name, dimensions, note]): Member => {
    const variable = variables.get(name);
    const written = new RegExp(`\\binstance->data\\.${name}\\b(?:\\[[^=\\n]*\\])* [-+*/]?=(?!=)`).test(logic);
    const role = declared
      ? (variable?.scope === 'input' || variable?.scope === 'output' ? variable.scope : 'internal')
      : (written ? 'output' : 'input');
    return { type, name, dimensions, note: (note ?? '').trim(), variable, role };
  });
  return { members, declared };
};

const rangeOf = (variable: SemanticVariable | undefined): string => (
  variable === undefined || (variable.minimum === undefined && variable.maximum === undefined)
    ? '' : `${variable.minimum ?? '…'} … ${variable.maximum ?? '…'}`);

const scalingOf = (variable: SemanticVariable | undefined): string => {
  const fraction = variable?.fractionLength ?? 0;
  return fraction === 0 ? '' : `value × ${2 ** fraction}`;
};

/** The names of the functions of `apiSource` that are there in every build. */
const prototypesOf = (header: string): string[] => [...header.replace(/#ifdef (?:ADIA_TESTING|SM_TRACE_ENABLED)\n[\s\S]*?#endif/g, '')
  .matchAll(/^[A-Za-z]\w*(?: \w+)*[ *]+(SM_\w+|MCAL_\w+)\(.*\);$/gm)].map((match) => match[1]);

const API: Record<string, [when: string, what: string]> = {
  SM_Init: ['Once, after the clocks and the drivers', 'Checks the generated tables, sets the initial data, enters the default states and runs their entry actions.'],
  SM_Step: ['Every tick, from one task or the main loop', 'One wake-up of the chart. `delta_ms` is the measured time since the last call.'],
  SM_Dispatch: ['When an event has happened, from the same task as SM_Step', 'One wake-up of the chart with this event. It does not advance the state times.'],
  SM_Reset: ['To leave a fault, after your own decision to restart', 'Clears the latched error, sets the initial data and enters the default states again.'],
  SM_GetError: ['Any time in the same task', 'The latched error; SM_ERR_NONE while the chart runs.'],
  SM_IsStateActive: ['Any time in the same task', 'Whether this state is active.'],
  SM_GetActive: ['Any time in the same task', 'The active state of a slot.'],
  SM_GetActiveSlot: ['Any time in the same task', 'The active state of a slot, by its index.'],
  SM_GetLayerActive: ['Any time in the same task', 'The active state of a layer; SM_NODE_INVALID for a layer of parallel states.'],
  SM_ReadInputs: ['With a HIL mapping only', 'Reads every mapped channel into the data. Moves nothing without a mapping.'],
  SM_WriteOutputs: ['With a HIL mapping only', 'Writes every mapped output to its channel. Moves nothing without a mapping.'],
  SM_Sync_IO: ['With a HIL mapping only', 'SM_ReadInputs, then SM_WriteOutputs.'],
};

const FILES: Record<string, [compile: string, what: string]> = {
  'sm_config.h': ['', 'Tick, state numbers, SM_Error_t, SM_Event_t, the data of the chart (SM_Data_t) and ADIA_Instance_t.'],
  'sm_core.h': ['', 'The functions you call. The only header your application needs.'],
  'sm_core.c': ['yes', 'Order of the transitions, state times, entry and exit, the fault reaction.'],
  'sm_user_logic.h': ['', 'Prototypes of the action functions.'],
  'sm_user_logic.c': ['yes', 'The actions of the states and transitions, and the functions of the chart. Called by sm_core.c; not by you.'],
  'sm_mapping.h': ['', 'Prototypes of the configuration tables.'],
  'sm_mapping.c': ['yes', 'Constant tables of the states and channels, checked by SM_Init.'],
  'sm_safety.h': ['', 'Prototypes of the checks below.'],
  'sm_safety.c': ['yes', 'Check of the active states before every wake-up, and the safe outputs of the fault reaction.'],
  'mcal_dio.h': ['', 'The driver functions a HIL mapping calls. You implement them; no .c file is generated for them.'],
  'sm_xbridges.h': ['', 'Data of the X-Bridges blocks in the states.'],
  'sm_xbridges.c': ['yes', 'The X-Bridges blocks in the states.'],
};

/** The driver functions that the generated code really calls. */
export const calledDrivers = (files: readonly GuideFile[]): string[] => [...new Set(files.filter((file) => file.name.endsWith('.c'))
  .flatMap((file) => [...file.content.matchAll(/\b(MCAL_\w+)\(/g)].map((match) => match[1])))].sort();

const exampleOf = (ir: SemanticModel, members: readonly Member[], declared: boolean, drivers: readonly string[], events: boolean): string => {
  const inputs = members.filter((member) => member.role === 'input');
  const outputs = members.filter((member) => member.role === 'output');
  const mapped = ir.ioMappings.length > 0;
  const read = (member: Member): string => (member.dimensions === '' ? `extern ${member.type} BSP_Read_${member.name}(void);`
    : `extern void BSP_Read_${member.name}(${member.type} value${member.dimensions});`);
  const write = (member: Member): string => `extern void BSP_Write_${member.name}(${member.dimensions === '' ? '' : 'const '}${member.type} value${member.dimensions});`;
  return [
    '#include "sm_core.h"',
    '',
    '/* Your drivers. */',
    ...(mapped ? [] : [...inputs.map(read), ...outputs.map(write)]),
    'extern void BSP_SafeOutputs(void);',
    'extern void BSP_KickWatchdog(void);',
    '',
    'void App_Init(void);',
    'void App_Tick(uint32_t elapsed_ms);',
    ...(events ? ['void App_OnEvent(SM_Event_t event);'] : []),
    '',
    'static ADIA_Instance_t sm;',
    '',
    'void App_Init(void)',
    '{',
    '    if (SM_Init(&sm) != SM_ERR_NONE) {',
    '        BSP_SafeOutputs();',
    '    }',
    '}',
    '',
    `/* Every ${ir.tickMs} ms; elapsed_ms is measured, ${'SM_TICK_MIN_MS .. SM_TICK_MAX_MS'}. */`,
    'void App_Tick(uint32_t elapsed_ms)',
    '{',
    ...(mapped ? ['    (void)SM_ReadInputs(&sm);'] : [
      ...(declared ? [] : ['    /* The chart declares no inputs and outputs: check this choice of the data. */']),
      ...inputs.map((member) => (member.dimensions === '' ? `    sm.data.${member.name} = BSP_Read_${member.name}();` : `    BSP_Read_${member.name}(sm.data.${member.name});`)),
    ]),
    '    if (SM_Step(&sm, elapsed_ms) == SM_ERR_NONE) {',
    ...(mapped ? ['        (void)SM_WriteOutputs(&sm);'] : outputs.map((member) => `        BSP_Write_${member.name}(sm.data.${member.name});`)),
    ...(drivers.includes('MCAL_Watchdog_Kick') ? [] : ['        BSP_KickWatchdog();']),
    '    } else {',
    '        /* Latched until SM_Reset(&sm). */',
    '        BSP_SafeOutputs();',
    '    }',
    '}',
    ...(events ? [
      '',
      '/* From the task of App_Tick, never from an interrupt: queue the event there. */',
      'void App_OnEvent(SM_Event_t event)',
      '{',
      '    if (SM_Dispatch(&sm, event) != SM_ERR_NONE) {',
      '        BSP_SafeOutputs();',
      '    }',
      '}',
    ] : []),
    '',
  ].join('\n');
};

export const renderIntegrationGuide = (ir: SemanticModel, production: readonly GuideFile[]): string => {
  const base = (name: string): string => name.slice(name.lastIndexOf('/') + 1);
  const sources = (name: string): string => production.find((file) => base(file.name) === name)?.content ?? '';
  const { members, declared } = membersOf(ir, sources);
  const core = sources('sm_core.h');
  const config = sources('sm_config.h');
  const constant = (name: string): string => new RegExp(`#define ${name} (\\d+)U`).exec(config)?.[1] ?? '?';
  const events = ir.events ?? [];
  const drivers = calledDrivers(production);
  const mapped = ir.ioMappings.length > 0;
  const functions = prototypesOf(core).filter((name) => API[name] !== undefined);
  const sends = prototypesOf(core).filter((name) => name.startsWith('SM_Send_'));
  const states = Object.values(ir.states).sort((a, b) => a.activityIndex - b.activityIndex);
  const errors = /typedef enum \{\n([\s\S]*?)\} SM_Error_t;/.exec(config.slice(config.lastIndexOf('typedef enum {', config.indexOf('} SM_Error_t;'))))?.[1] ?? '';
  const reasons: Record<string, string> = {
    SM_ERR_NONE: 'No error.', SM_ERR_NULL_INSTANCE: 'A function was called without an instance.',
    SM_ERR_TIMING: `delta_ms was outside ${constant('SM_TICK_MIN_MS')} … ${constant('SM_TICK_MAX_MS')} ms.`,
    SM_ERR_CONFIGURATION: 'The generated tables are inconsistent, for example a damaged flash.',
    SM_ERR_SAFETY_VIOLATION: 'The active states are inconsistent, for example overwritten memory.',
    SM_ERR_XBRIDGES_NUMERIC: 'An X-Bridges block of a state had a numeric fault.',
    SM_ERR_INVALID_ARGUMENT: 'An argument is not valid, for example an unknown event.',
    SM_ERR_ARITHMETIC: 'A division by zero, or a result that is not a finite number.',
    SM_ERR_FLOW_LIMIT: 'A loop in the flow chart did not end.', SM_ERR_RANGE: 'An input was outside its declared range.',
    SM_ERR_INDEX: 'An array index was outside the array.',
  };
  return [
    '# Integration guide', '',
    `How the code of this chart is linked with the drivers of your microcontroller. Model hash \`${ir.modelHash ?? 'not computed'}\`; tick ${ir.tickMs} ms.`, '',
    '## 1. Files', '',
    'Add the folder `production` to your project. Do not add `tests` and `verification`: they are for the PC.', '',
    ...table(['File', 'Compile it', 'What it is for'], production.map((file) => base(file.name)).filter((name) => FILES[name] !== undefined)
      .map((name) => [code(name), FILES[name][0], FILES[name][1]])), '',
    '## 2. Functions you call', '',
    ...table(['Function', 'When', 'What it does'], functions.map((name) => [code(name), ...API[name]])), '',
    ...(sends.length === 0 ? [] : [`${sends.map(code).join(', ')}: called by the chart itself to send an event to one state. You do not need them.`, '']),
    'Functions named `SM_ST_…`, `SM_CA_…` and `SM_Fn_…` are the actions and functions of the chart. The generated code calls them; do not call them.', '',
    '## 3. Data', '',
    declared
      ? 'Write the inputs before `SM_Step`; read the outputs after it. The rest belongs to the chart.'
      : 'The chart declares no inputs and outputs. Below, what the chart never writes is shown as input and what it writes as output: check this. Set the scope of the data in the chart to have it exact.', '',
    ...table(['Member', 'C type', 'Role', 'Stored as', 'Range', 'Unit', 'Description'], members.map((member) => [
      code(`sm.data.${member.name}${member.dimensions}`), code(member.type), member.role, scalingOf(member.variable), rangeOf(member.variable),
      member.variable?.unit ?? '', member.variable?.description ?? member.note,
    ])), '',
    ...(members.some((member) => scalingOf(member.variable) !== '')
      ? ['Fixed point: the member holds the value times the factor in "Stored as". For a factor of 256, 20.5 is stored as 5248.', ''] : []),
    '## 4. States', '',
    ...table(['State', 'Name in C'], states.map((state) => [state.name, code(state.enumName)])), '',
    ...(events.length === 0 ? [] : ['## 5. Events', '',
      ...table(['Event', 'Name in C'], events.map((event) => [event.sourceName, code(event.enumName)])), '',
      'The chart has no lock and no queue. In an interrupt only store the event; call `SM_Dispatch` from the task that calls `SM_Step`.', '']),
    `## ${events.length === 0 ? 5 : 6}. Example`, '',
    'The `BSP_…` functions are your drivers. Rename them as you like: the generated code does not know them.', '',
    '```c', exampleOf(ir, members, declared, drivers, events.length > 0).trimEnd(), '```', '',
    `## ${events.length === 0 ? 6 : 7}. Driver functions the generated code calls`, '',
    drivers.length === 0
      ? 'None. All data go through your own code, as in the example. The declarations in `mcal_dio.h` need no implementation.'
      : `Implement these with the prototypes of \`mcal_dio.h\`, or the linker reports them as undefined: ${drivers.map(code).join(', ')}.`, '',
    ...(mapped ? [
      ...table(['Channel in mcal_dio.h', 'Direction', 'Data'], ir.ioMappings.map((mapping) => [
        mapping.channelId, mapping.direction, code(`sm.data.${cDataMemberName(ir.variables[mapping.variableId]?.name ?? mapping.variableId)}`)])), '',
    ] : []),
    `## ${events.length === 0 ? 7 : 8}. Errors`, '',
    'After an error the chart leaves its states and stays stopped: `SM_Step` returns the first error until `SM_Reset`. Bring the outputs into their safe state in your own code.', '',
    ...table(['Error', 'Cause'], [...errors.matchAll(/^\s*(SM_ERR_\w+)/gm)].map((match) => [code(match[1]), reasons[match[1]] ?? ''])), '',
    `## ${events.length === 0 ? 8 : 9}. Build settings`, '',
    `- C standard: ${ir.verification.cStandard.toUpperCase()}. No dynamic memory and no operating system is needed.`,
    '- Do not define `ADIA_TESTING` or `SM_TRACE_ENABLED` in the firmware.',
    '- Do not use `-ffast-math`. On a core with fused multiply-add use `-ffp-contract=off`, so that results equal those of the tests on the PC.',
    '- One `ADIA_Instance_t` per copy of the chart; make it `static` or global, not a local variable of a task with a small stack.', '',
  ].join('\n');
};
