import type { HelpTopic } from '../helpTypes';
import { page, sec, table } from './page';

const CG = 'Code Generation';
const GEN = ['src/utils/stateMachine/smCGenerator.ts', 'src/utils/stateMachine/smIntegrationGuide.ts', 'docs/state-machine/MCU-INTEGRATION-GUIDE.md'];

const APP_CODE = `#include "sm_core.h"

/* Your drivers. */
extern int16_t BSP_Read_temp(void);
extern void BSP_Write_duty(uint8_t value);
extern void BSP_SafeOutputs(void);

static ADIA_Instance_t sm;

void App_Init(void)
{
    if (SM_Init(&sm) != SM_ERR_NONE) {
        BSP_SafeOutputs();
    }
}

/* Every 10 ms; elapsed_ms is measured. */
void App_Tick(uint32_t elapsed_ms)
{
    sm.data.temp = BSP_Read_temp();
    if (SM_Step(&sm, elapsed_ms) == SM_ERR_NONE) {
        BSP_Write_duty(sm.data.duty);
    } else {
        /* Latched until SM_Reset(&sm). */
        BSP_SafeOutputs();
    }
}`;

export const CODE_GENERATION_PAGES: Record<string, HelpTopic> = {
  'codegen-generate': page('Generate C Code from a Chart', CG, 'How To',
    'Turn a validated chart into C files, with or without its unit tests.',
    [
      sec('steps', 'Steps', 'Generate from the open chart.', {
        steps: ['Open the chart and choose **Validate**. Correct every error; code is not generated while one is left.', 'Choose **Generate C/H**. The button shows the percent that is done. Click it again to cancel.', 'Read the files in the dialog, press **Run tests**, and export the package.', 'Add only the folder `production` to your IDE project.'],
      }),
      sec('review', 'Review the generated code in Visual Studio Code', 'Read the package in your editor and see what each new generation changed.', {
        steps: ['Press **Review in VS Code** in the dialog of the generated code.', 'Read the code in the window that opens. The folder is `ADIA/Code Review/<project>` in your Documents.', 'Commit what you have reviewed in **Source Control**. ADIA never commits: a commit marks code as reviewed.', 'Generate again and press the button again. Source Control shows only what changed since your commit.'],
        note: 'It needs Visual Studio Code and the ADIA desktop application or the local development server; git is needed for Source Control. ADIA asks before it replaces a file that you edited.',
      }),
      sec('modes', 'Three outputs', 'Choose what the code is for.', {
        table: table(['Command', 'Gives', 'Use it when'], [
          ['Generate C/H', 'C code, unit tests, verification documents and `INTEGRATION_GUIDE.md`', 'You want evidence with the code'],
          ['Code > Generate C/H (code only)', 'The same C code, in the top folder of the export', 'You want the code in seconds'],
          ['Code > Generate AUTOSAR', 'A Classic Platform software component with RTE ports and ARXML', 'The code goes into an AUTOSAR project'],
        ]),
      }),
      sec('time', 'How long it takes', 'The C code is ready in seconds. Almost all of the time goes into planning unit tests: about half a minute for a chart with X-Bridges states and a little over a minute for one with 500 states. In a chart with X-Bridges states the planning stops at a fixed amount of work; a warning says how many transitions have no test, and `verification/test_manifest.json` names them.'),
      sec('limits', 'Limitations', 'The code is C. AUTOSAR output refuses arrays, fixed-point data, signal and call triggers, event actions and send.'),
    ], ['codegen-files', 'codegen-integrate', 'codegen-run-tests', 'code-generation'], ['src/App.tsx', 'src/utils/stateMachine/smCodegenWorker.ts']),

  'codegen-files': page('Generated Files', CG, 'Reference',
    'What each file of the export contains and which ones go on the microcontroller.',
    [
      sec('production', 'production: for the microcontroller', 'Do not edit these files. The next Generate overwrites them.', {
        table: table(['File', 'Compile', 'Content'], [
          ['sm_config.h', 'no', 'Tick, state numbers, errors `SM_Error_t`, events `SM_Event_t`, chart data `SM_Data_t`'],
          ['sm_core.h', 'no', 'The functions you call; the only header your application needs'],
          ['sm_core.c', 'yes', 'Order of the transitions, state times, entry and exit, reaction to a fault'],
          ['sm_user_logic.c / .h', 'yes', 'Actions and functions of the chart'],
          ['sm_mapping.c / .h', 'yes', 'Constant tables of states and channels, checked by `SM_Init`'],
          ['sm_safety.c / .h', 'yes', 'Check of the active states before every step, and the safe outputs'],
          ['sm_xbridges.c / .h', 'yes', 'Only when states contain X-Bridges diagrams'],
          ['mcal_dio.h', 'no', 'Driver functions; used only with a HIL mapping or Safety mode'],
        ]),
        warning: 'Add one copy of the production files. Two copies give duplicate functions when linking.',
      }),
      sec('pc', 'tests and verification: for the computer', 'These files are never part of the firmware.', {
        table: table(['File', 'Content'], [
          ['INTEGRATION_GUIDE.md', 'How to link this chart: its states, data, events and a ready example'],
          ['tests/', 'Unit tests that run on the computer'],
          ['verification/unit_test_results.md', 'Results of **Run tests**'],
          ['verification/sm_testing_report.md', 'Test report'],
          ['verification/test_manifest.json', 'Every test, and every transition without one with the reason'],
          ['verification/traceability_matrix.csv', 'States and transitions linked to requirements, code lines and tests'],
          ['verification/misra_compliance_report.md', 'Enforcement plan and status of the MISRA rules'],
          ['verification/certification_workproducts.md', 'Work products by standard, design facts and limitations'],
          ['verification/static_metrics_report.md', 'Size and complexity of the functions'],
        ]),
      }),
    ], ['codegen-generate', 'codegen-functions', 'codegen-certification'], GEN),

  'codegen-functions': page('Functions of the Generated Code', CG, 'Reference',
    'The interface between your application and the chart.',
    [
      sec('call', 'Functions you call', '`sm` is an `ADIA_Instance_t`. Call all of them from the same task.', {
        table: table(['Function', 'Call it', 'What it does'], [
          ['SM_Init(&sm)', 'once at the start', 'Checks the tables, sets the initial data, enters the start states'],
          ['SM_Step(&sm, elapsed_ms)', 'every tick', 'Advances the time and runs the chart once'],
          ['SM_Dispatch(&sm, event)', 'when an event has happened', 'Runs the chart once with this event; the time does not advance. Only in charts with events'],
          ['SM_Reset(&sm)', 'to leave a fault', 'Clears the error and starts the chart again'],
          ['SM_GetError(&sm)', 'any time', 'The latched error, or `SM_ERR_NONE`'],
          ['SM_IsStateActive(&sm, SM_ST_HEATING)', 'any time', 'Whether the state is active'],
          ['SM_GetActive(&sm, 0U)', 'any time', 'The active state of slot 0'],
          ['SM_ReadInputs, SM_WriteOutputs, SM_Sync_IO', 'with a HIL mapping only', 'Read and write the mapped channels'],
        ]),
      }),
      sec('internal', 'Functions the code calls itself', 'Do not call these functions from your code.', {
        table: table(['Name', 'Meaning'], [
          ['SM_ST_<STATE>_Entry, _During, _Exit', 'Actions of a state'], ['SM_ST_<STATE>_On_1', 'Action of a state for an event'], ['SM_CA_...', 'Condition action of a transition'],
          ['SM_Fn_...', 'Function or truth table of the chart'], ['SM_Send_<STATE>_<EVENT>', 'Event sent to a state'], ['SM_Test_...', 'For tests on the computer; not in the firmware'],
        ]),
      }),
      sec('data', 'Data', 'Inputs and outputs are members of `sm.data`. Write the inputs before `SM_Step` and read the outputs after it. Fixed-point variables hold the stored integer; `sm_config.h` gives the fraction length beside each.'),
      sec('instances', 'More than one copy', 'Use one `ADIA_Instance_t` for each machine. They share no data that changes.'),
    ], ['codegen-integrate', 'codegen-errors', 'codegen-files', 'sm-events'], GEN),

  'codegen-integrate': page('Integrate Generated Code with Your Drivers', CG, 'How To',
    'Link a chart with your own microcontroller drivers, without the HIL module.',
    [
      sec('steps', 'Steps', 'Do these steps once for each chart.', {
        steps: ['Generate the code and add the folder `production` to your IDE project.', 'Write one file of your own, for example `app_sm.c`, that links the drivers with the chart. `INTEGRATION_GUIDE.md` of the export holds a ready one for your chart.', 'Call `App_Init` once, after the clocks and drivers are set up.', 'Call `App_Tick` every tick (`SM_TICK_MS`) with the measured time.', 'Test without a real load. Make a tick late on purpose and check that the outputs go to their safe state.'],
      }),
      sec('code', 'Example', 'The heater chart `samples/stateflow/fixed-point.adia`. The `BSP_` functions are yours; the names are free.', { code: APP_CODE }),
      sec('loop', 'Call it from the main loop', 'Call the step function once per period.', {
        code: 'App_Init();\nuint32_t last = HAL_GetTick();\nfor (;;) {\n    uint32_t now = HAL_GetTick();\n    if ((now - last) >= SM_TICK_MS) {\n        App_Tick(now - last);\n        last = now;\n    }\n}',
        note: 'With FreeRTOS use one task with `vTaskDelayUntil` that measures the time and calls `App_Tick`.',
      }),
      sec('rules', 'Rules', 'The generated code is correct only while these rules hold.', {
        list: [
          '**Time.** `elapsed_ms` must lie between `SM_TICK_MIN_MS` and `SM_TICK_MAX_MS`. Otherwise the chart stops with `SM_ERR_TIMING`.',
          '**Interrupts.** The code has no lock. Never call `SM_Step` or `SM_Dispatch` from an interrupt; store the event and dispatch it from the task.',
          '**Failed measurements.** Return a value outside the declared range of the input, not zero, so that the chart stops with `SM_ERR_RANGE`.',
          '**Reset.** Make `SM_Reset` a deliberate decision, not an automatic retry.',
        ],
      }),
      sec('compiler', 'Compiler settings', 'Use the same settings for the tests on the computer and for the firmware, where the compiler allows it.', {
        list: ['Do not define `ADIA_TESTING` or `SM_TRACE_ENABLED` in the firmware.', 'Do not use `-ffast-math`. On Cortex-M4F and M7 add `-ffp-contract=off`.', 'Add `-lm` when the chart uses math functions.'],
      }),
      sec('mcal', 'When MCAL functions are needed', 'Without a HIL mapping and with Safety mode off, the code calls none. With Safety mode on, write `MCAL_ApplySafeOutputs`. With a HIL mapping, write those the chart calls. If the linker reports an undefined `MCAL_` function, write it with the prototype in `mcal_dio.h`.'),
      sec('checklist', 'Checklist on the board', 'Check these points before you trust the outputs.', {
        list: ['The tick is measured on a pin with an oscilloscope.', 'Every input and output is tested alone, with the right unit and scaling.', 'A late tick and an input outside its range bring the outputs to their safe state.', 'The watchdog resets the controller when the loop stops.', 'The stack has room after the longest scenario.'],
      }),
    ], ['codegen-functions', 'codegen-errors', 'sm-fixed-point', 'hil-fundamentals'], GEN),

  'codegen-errors': page('Error Codes of the Generated Code', CG, 'Reference',
    'What each value of SM_Error_t means and what to do.',
    [
      sec('behavior', 'Errors are latched', 'After the first error the chart stops. `SM_Step` returns that error until `SM_Reset`. Bringing the outputs into a safe state is the task of your application.'),
      sec('codes', 'Codes', 'A call returns one of these codes; `SM_GetError` gives the latched one.', {
        table: table(['Code', 'Cause', 'What to do'], [
          ['SM_ERR_NONE', 'No error', ''],
          ['SM_ERR_TIMING', 'The tick was late or early', 'Look for a slow driver or a blocked task'],
          ['SM_ERR_CONFIGURATION', 'The constant tables are inconsistent', 'Generate and compile all files again'],
          ['SM_ERR_SAFETY_VIOLATION', 'The active states are inconsistent', 'Look for overwritten memory, such as a stack overflow'],
          ['SM_ERR_ARITHMETIC', 'Division by zero, or a result that is not a finite number', 'Guard the divisor in the chart'],
          ['SM_ERR_RANGE', 'A value was outside its declared range', 'Check the sensor and its scaling'],
          ['SM_ERR_INDEX', 'An array index was outside the array', 'Limit the index'],
          ['SM_ERR_FLOW_LIMIT', 'A loop in a flow chart did not end', 'Check the condition of the loop'],
          ['SM_ERR_INVALID_ARGUMENT', 'An invalid value, such as an unknown event. This one is returned and not latched by `SM_Dispatch`', 'Pass a value of `SM_Event_t`'],
          ['SM_ERR_XBRIDGES_NUMERIC', 'A numeric fault in an X-Bridges block', 'Simulate with the same inputs and read the diagnostics'],
          ['SM_ERR_NULL_INSTANCE', 'The function got a null pointer', 'Pass the address of the instance'],
        ]),
      }),
    ], ['codegen-functions', 'codegen-integrate', 'sm-data'], ['src/utils/stateMachine/smCGenerator.ts']),

  'codegen-run-tests': page('Test Generated Code on Your Computer', CG, 'How To',
    'Compile the generated C with its unit tests, run them and measure coverage.',
    [
      sec('button', 'Run tests', 'The Run tests button is in the window that shows the generated code.', {
        steps: ['Generate the code with **Generate C/H**, not the code-only command.', 'Press **Run tests** in the dialog of the generated code.', 'Read how many tests passed, or which failed and why. The result is added to the package as `verification/unit_test_results.md`.'],
        note: 'It needs the ADIA desktop application or the local development server, and a C compiler: gcc or clang, or on Windows the one that comes with ADIA.',
      }),
      sec('meaning', 'What a pass means', 'The tests really compile and run the generated C. The expected values come from the simulation of the chart. A pass shows that the code behaves like the simulated chart, not that the chart is right, and nothing about timing or drivers on the microcontroller.'),
      sec('full', 'Full check from the command line', 'Adds coverage, sanitizers, clang-tidy and MISRA checks. It needs `gcc`, `clang-tidy` and `cppcheck`.', {
        code: 'npm run verify:sm:codegen -- --model my_project.adia --output verify_out',
        table: table(['Option', 'What it does'], [
          ['--target <id>', 'Compiles for a microcontroller too, for example `stm32f103c8t6`. Without it the final result stays REJECTED, because that step is missing'],
          ['--mcdc', 'Requires full MC/DC coverage (clang 18 or later)'],
          ['--write-justifications <file>', 'Writes the code that no test reached, for review'],
          ['--justifications <file>', 'Accepts the reviewed reasons. The file is void when the chart changes'],
          ['--help', 'Lists the options and targets'],
        ]),
      }),
    ], ['codegen-generate', 'codegen-certification', 'matlab-comparison'], ['src/components/GeneratedTestsPanel.tsx', 'scripts/verify_sm_codegen.ts']),

  'codegen-certification': page('MISRA and Certification Evidence', CG, 'Concept',
    'What ADIA delivers for an assessment, and what it does not.',
    [
      sec('delivers', 'What ADIA delivers', 'ADIA delivers evidence. It does not deliver a certificate.', {
        table: table(['Topic', 'Evidence', 'Where'], [
          ['MISRA C:2012', 'Code written to the rules; cppcheck and clang-tidy results of the full check', '`misra_compliance_report.md`'],
          ['Traceability', 'Requirement, model element, code line and test', '`traceability_matrix.csv`, `traceability_report.md`'],
          ['Tests', 'Unit tests with expected values from the simulation', '`tests/`, `unit_test_results.md`'],
          ['Coverage', 'Statement and branch coverage, and MC/DC with `--mcdc`', 'full check'],
          ['Work products', 'Documents an assessor asks for under ISO 26262, IEC 61508 and DO-178C', '`certification_workproducts.md`'],
        ]),
      }),
      sec('not', 'What it does not deliver', 'A certificate comes from an independent assessor, for one tool version and one project. ADIA is not a qualified tool, and cppcheck is not a qualified MISRA checker. Passing checks are evidence, not a certificate.', {
        warning: 'A right MISRA status needs a run of the checker. In a fresh export the report says that the analysis was not run.',
      }),
      sec('todo', 'What is left for you', 'This work stays with your project and your assessor.', { list: ['Review of the requirements', 'Tests on the board: timing, stack, drivers and fault reactions', 'Qualification of the tools, or a qualified checker and compiler', 'Assessment of the project'] }),
    ], ['codegen-run-tests', 'codegen-files', 'reports-guide'], ['src/utils/stateMachine/smWorkProducts.ts', 'src/utils/stateMachine/smMisraCompliance.ts']),

  'matlab-comparison': page('Compare ADIA with MATLAB', CG, 'How To',
    'Run the comparison scripts in MATLAB and see which results have been confirmed.',
    [
      sec('steps', 'Run a script', 'You need MATLAB with the products that the script names.', {
        steps: ['Take the script from the folder `scripts/matlab` and put it in a folder you can write to.', 'Make that folder the current folder in MATLAB and type the name of the script.', 'Read the lines between the two `=====` marks. The script also writes them to a text file.'],
        note: 'The scripts work in MATLAB Online. No other file is needed: each script draws its own models and holds the values ADIA computed.',
      }),
      sec('scripts', 'Scripts and results', 'All runs in MATLAB R2026b Update 2, December 2026.', {
        table: table(['Script', 'Compares', 'Last result'], [
          ['adia_stateflow_reference', 'Small charts, one rule each', '53 same, 0 different, 4 for information'],
          ['adia_sm500_compare', 'A chart with 500 states, 66,800 values', '40 parts same, 0 different'],
          ['adia_xb_compare', 'Block diagrams inside states', '18 diagrams same, 0 different, 7,831 values'],
          ['adia_bldc_fan', 'The BLDC fan drive', '24 signals same, 0 different'],
          ['adia_embedded_coder_compare', 'Generated C against generated C', '167 outputs same as Simulink Coder; not compared with Embedded Coder, which had no license'],
          ['adia_xb_accuracy', 'The hardest X-Bridges blocks, all solvers and special values', '59 cases same, 0 different, 10,145 values'],
          ['adia_xb_errors', 'Error and warning messages, 143 mistakes', '125 same, 4 missing (added since), 14 stricter (7 changed since)'],
          ['adia_xb_held_time', 'Time in a Held state', 'ADIA changed to agree'],
        ]),
      }),
      sec('options', 'Run a part', 'Two scripts take the name of a case or a group:', { code: "adia_xb_accuracy('Special values')\nadia_xb_accuracy('LightlyDamped')\nadia_xb_errors('SumSizes')" }),
      sec('limits', 'What the results do not show', 'The scripts compare samples, not every possible model. They compare results in MATLAB and ADIA, not timing on a microcontroller.'),
    ], ['sm-examples', 'xb-simulink-differences', 'codegen-run-tests'], ['scripts/matlab/adia_xb_accuracy.m', 'docs/state-machine/stateflow-reference-R2026b.md']),
};
