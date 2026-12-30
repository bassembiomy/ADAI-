import type { HelpTopic } from '../helpTypes';
import { page, sec, table } from './page';

const XB = 'X-Bridges';

export const XBRIDGES_PAGES: Record<string, HelpTopic> = {
  'xb-get-started': page('Create and Simulate Your First Diagram', XB, 'Get Started',
    'Connect a source, a gain and a scope, then turn the diagram into a closed loop.',
    [
      sec('steps', 'Steps', 'Build a small loop and look at its output.', {
        steps: ['Open X-Bridges and place **Constant**, **Gain** and **Scope** from the palette.', 'Set the value of the Constant to `3` and the gain to `2`.', 'Drag from the output of each block to the input of the next.', 'Set **Stop Time** to `10` and leave **Fixed Step** at `auto`.', 'Press **Run Engine** and open the Scope: the signal is 6.'],
        diagram: { kind: 'flow', caption: 'The scope shows 6', nodes: [{ id: 'c', label: 'Constant 3' }, { id: 'g', label: 'Gain 2' }, { id: 's', label: 'Scope' }], edges: [{ from: 'c', to: 'g' }, { from: 'g', to: 's' }] },
      }),
      sec('loop', 'Close a loop', 'Replace the Constant by a **Step**, add a **Sum** with the signs `+-`, a **PID** and a **Transfer Function**, and connect the output of the Transfer Function to the second input of the Sum. The loop has no algebraic loop as long as one block in it has no direct feedthrough, such as a Transfer Function with more poles than zeros.'),
      sec('problems', 'When it does not run', 'The status bar counts the problems. Open **Problems**: each row has **Show block**, which brings the block into view, and **Help**, which explains the message.'),
    ], ['xbridges-ref', 'xbridges-simulation', 'xb-simulink-differences', 'xbridges-code-generation'], ['src/components/xbridges/diagnostics/XbridgesStatusBar.tsx']),

  'xb-data-types': page('Data Types and Integer Overflow', XB, 'Concept',
    'How types follow the signals, and what happens when a value does not fit.',
    [
      sec('types', 'Where a type comes from', 'A signal is double unless a block gives it another type: a **Constant** with an Output data type, or a **Data Type Conversion**. Sum, Switch, Mux and Unit Delay pass the type on, through loops too.'),
      sec('sum', 'Sums of integers', 'When all inputs of a Sum have the same integer type, the result has it too and wraps on overflow, as in Simulink. The canvas, the chart interpreter and the generated C give the same value. The canvas also warns with `INTEGER_OVERFLOW`.', {
        table: table(['Type', 'Sum', 'Result'], [['int8', '100 + 100', '-56'], ['uint8', '200 + 100', '44'], ['int16', '30000 + 10000', '-25536']]),
      }),
      sec('conversion', 'Data Type Conversion', 'You choose the rounding, and whether overflow saturates or wraps.', {
        table: table(['Input', 'Saturate', 'Wrap'], [['300 to uint8', '255', '44'], ['Inf to int8', '127', '0'], ['-Inf to int8', '-128', '0'], ['NaN to an integer type', '0', '0'], ['NaN to boolean', 'true', 'true']]),
      }),
      sec('checks', 'Mistakes found before the run', '`DATA_TYPE_MISMATCH` is reported for a signal that is not double into a block with continuous states, for a floating-point signal into a Bitwise block, and for a Mux with two types. Only types that are certain are checked.'),
      sec('limits', 'Limitations', 'Gain, Product and the other arithmetic blocks calculate integers without wrapping, and so does a sum inside an algebraic loop. A chart gives no warning when a sum overflows.'),
      sec('history', 'Version history', 'Changes that can alter a result.', { table: table(['Date', 'Change'], [['2026-12-28', 'Sums of integers wrap. Before, the canvas kept the exact value, and a chart saturated or kept it. Models in which such a sum overflows give other results']]) }),
    ], ['xb-special-values', 'xb-simulink-differences', 'xbridges-code-generation'], ['src/utils/stateMachine/xbIntegerSums.ts', 'src/engine/xbridges/signalTypes.ts']),

  'xb-special-values': page('NaN, Inf and Singular Cases', XB, 'Concept',
    'What blocks do with values that are not finite and with coefficients that lose their meaning.',
    [
      sec('run-on', 'Cases that run on with a warning', 'X-Bridges behaves here as Simulink was measured to behave.', {
        table: table(['Case', 'Result', 'Warning'], [
          ['NaN or Inf into Data Type Conversion', 'See Data Types and Integer Overflow', 'CONVERSION_NOT_FINITE'],
          ['NaN into a logic block, or as the condition of IF_ELSE', 'Counts as true, because it is not equal to 0', 'LOGIC_NAN_INPUT'],
          ['Leading zeros in the denominator of a continuous transfer function', 'They are ignored; the order is lower', 'TF_DENOMINATOR_REDUCED'],
          ['PID filter coefficient of 0', 'The derivative term is 0', 'PID_FILTER_COEFFICIENT_INVALID'],
          ['Negative PID filter coefficient', 'The derivative filter is unstable', 'PID_FILTER_COEFFICIENT_INVALID'],
          ['Inverse of a singular matrix', 'Inf or NaN in the output', 'MATRIX_SINGULAR'],
          ['Bus into Gain, Sum or another block that calculates', 'Read as the vector of its elements', 'BUS_TREATED_AS_VECTOR'],
        ]),
      }),
      sec('stop', 'Cases that end the run', 'A derivative that becomes NaN or infinite ends the run with `DERIVATIVE_NOT_FINITE`, at the same time as in Simulink. The solution may have a singularity there.'),
      sec('code', 'In charts and generated C', 'NaN counts as true in logic blocks there too. A conversion of NaN or Inf to an integer raises the numeric fault `SM_ERR_XBRIDGES_NUMERIC` instead of running on, so that a controller does not act on a value without meaning.'),
      sec('tips', 'Find the source', 'Follow the first warning in **Problems** upstream. Usual sources are a division by zero, a function outside its domain and a loop that diverges.'),
    ], ['xb-data-types', 'xbridges-simulation', 'xb-simulink-differences'], ['src/engine/xbridges/XbridgesEngine.ts']),

  'xb-simulink-differences': page('X-Bridges for Simulink Users', XB, 'Concept',
    'What is the same as in Simulink, what is different and how it was checked.',
    [
      sec('names', 'Where to find it', 'The tools have the same purpose under another name.', {
        table: table(['Simulink', 'X-Bridges'], [
          ['Solver ode1, ode2, ode3, ode4, ode5', 'Same names in Solver Method; fixed step'],
          ['ode45, ode23, ode23tb, ode14x', 'Same names; ode14x is fixed step'],
          ['Simulink based state', 'X-Bridges state of a chart'],
          ['Diagnostic Viewer', 'Problems'],
          ['Right-drag to copy a block', 'Right-drag, or Ctrl and drag'],
          ['MATLAB expression in a parameter', 'Numbers, expressions and arrays; no variables of a workspace'],
        ]),
      }),
      sec('checked', 'How it was checked', 'The script `adia_xb_accuracy` compares 59 hard cases with Simulink R2026b: blocks of every group, all solvers, events inside a step, algebraic loops, integers and special values. All 59 agree. The errors, as a part of the signal, are at most 3e-12 with fixed-step solvers, 1.3e-11 with ode45, 2.4e-8 in the algebraic loop and 4.5e-7 with ode23tb. `adia_xb_errors` compares the messages for 143 mistakes.'),
      sec('differences', 'Known differences', 'These points still differ from Simulink.', {
        list: [
          'There is no Rate Transition block. Use a Unit Delay with the slower sample time; X-Bridges warns with `RATE_TRANSITION_REQUIRED`.',
          'X-Bridges gives a warning in 7 cases where Simulink says nothing, among them open ports and two connected blocks with different rates.',
          'Integer arithmetic wraps in Sum only.',
          'The checks of signal sizes and types belong to the canvas. A diagram inside a chart has checks of its own.',
          'An X-Bridges state in a chart computes in single precision when its signals are float32; the canvas computes in double.',
        ],
      }),
    ], ['matlab-comparison', 'xb-data-types', 'xb-special-values', 'xbridges-simulation'], ['scripts/matlab/adia_xb_accuracy.m', 'scripts/matlab/adia_xb_errors.m']),
};
