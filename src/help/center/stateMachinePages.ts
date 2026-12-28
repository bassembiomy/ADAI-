import type { HelpTopic } from '../helpTypes';
import { page, sec, table } from './page';

const SM = 'State Machine';
const EXPR = ['src/utils/stateMachine/smExpressions.ts', 'src/utils/stateMachine/smSemanticBuilder.ts'];

export const STATE_MACHINE_PAGES: Record<string, HelpTopic> = {
  'sm-get-started': page('Create Your First Chart', SM, 'Get Started',
    'Draw a two-state chart, simulate it and generate its C code.',
    [
      sec('goal', 'What you build', 'A heater that switches on below 20 degrees and off above 23 degrees. The chart has one input, one output and two states.', {
        diagram: { kind: 'blocks', caption: 'Idle is the start state', nodes: [{ id: 'idle', label: 'Idle\nentry: heat = false;', x: 130, y: 100 }, { id: 'heat', label: 'Heating\nentry: heat = true;', x: 470, y: 100 }], edges: [{ from: 'idle', to: 'heat', label: '[temp < 20]' }] },
      }),
      sec('steps', 'Steps', 'Work in the State Machine module.', {
        steps: [
          'In the Variables panel add `temp` (type double, scope input) and `heat` (type bool, scope output).',
          'Add two states, `Idle` and `Heating`, and make `Idle` the initial state.',
          'Give `Idle` the entry action `heat = false;` and `Heating` the entry action `heat = true;`.',
          'Draw a transition from `Idle` to `Heating` with the condition `temp < 20`, and one back with the condition `temp > 23`.',
          'Choose **Validate**. Correct what it reports.',
          'Choose **Reset**, set the live value of `temp` to 18 and choose **Step**: `Heating` becomes active and `heat` is true. Set `temp` to 24 and step again: `Idle` is active.',
          'Choose **Generate C/H**. The files in the folder `production` are the code for your microcontroller.',
        ],
      }),
      sec('check', 'Check the result', 'Between 20 and 23 degrees the active state does not change. If the chart switches at every step, compare the two limits.'),
      sec('next', 'Next steps', 'Add a time limit with `after(5, sec)` (see Temporal Logic), give the input a range so that a broken sensor stops the chart (see Data Properties), and link the code with your drivers (see Integrate Generated Code with Your Drivers).'),
    ], ['state-machine-fundamentals', 'sm-temporal-logic', 'sm-data', 'codegen-integrate', 'sm-expression-reference'],
    ['src/App.tsx', 'src/utils/stateMachine/smInterpreter.ts']),

  'sm-expression-reference': page('Chart Action Language', SM, 'Reference',
    'Operators, functions and statements that conditions and actions accept.',
    [
      sec('syntax', 'Where text is written', 'A transition reads `trigger[condition]{condition action}/transition action`. A state has entry, during, exit and On event actions. Actions are statements that end with a semicolon.', {
        code: 'count = count + 1;\nduty = min(max(error * kp, 0), 100);\ntotal += samples[i];',
      }),
      sec('operators', 'Operators', 'Listed from the lowest to the highest precedence.', {
        table: table(['Operator', 'Meaning'], [
          ['||', 'Or. The right side is read only when the left side is false'],
          ['&&', 'And. The right side is read only when the left side is true'],
          ['== !=', 'Equal, not equal'],
          ['< <= > >=', 'Comparison'],
          ['+ -', 'Sum, difference'],
          ['* / %', 'Product, quotient, remainder. The quotient of two integers is truncated toward zero: `7 / 2` is 3'],
          ['! + -', 'Not, plus sign, minus sign (one operand)'],
        ]),
      }),
      sec('functions', 'Math functions', 'Angles are in radians.', {
        table: table(['Function', 'Result'], [
          ['min(a, b)', 'The smaller value'], ['max(a, b)', 'The larger value'], ['abs(x)', 'Absolute value'],
          ['floor(x)', 'Rounded toward minus infinity'], ['ceil(x)', 'Rounded toward plus infinity'],
          ['round(x)', 'Nearest whole number; a half is rounded away from zero'],
          ['sqrt(x)', 'Square root'], ['pow(a, b)', 'a to the power of b'], ['exp(x)', 'e to the power of x'], ['log(x)', 'Natural logarithm'],
          ['sin(x)', 'Sine'], ['cos(x)', 'Cosine'], ['tan(x)', 'Tangent'], ['atan2(y, x)', 'Angle of the point (x, y)'],
        ]),
      }),
      sec('state', 'Time, states and changes', 'These read the chart instead of its data.', {
        table: table(['Text', 'See'], [
          ['after, before, every, temporalCount, elapsed', 'Temporal Logic'],
          ['in(State)', 'State Activity and Change Detection'],
          ['hasChanged, hasChangedFrom, hasChangedTo', 'State Activity and Change Detection'],
          ['send(Event, State);', 'Event Actions and Directed Send'],
        ]),
      }),
      sec('literals', 'Values', '`2` is a whole number and `2.0` a real one, which matters for `/`. Truth values are `true` and `false`. A value of an enumeration is written `Type.Literal`.'),
      sec('errors', 'Results that are not finite', 'A division by zero, or a result that is NaN or infinite, latches `SM_ERR_ARITHMETIC` in the simulation and in the generated C. The chart stops until Reset.'),
    ], ['sm-temporal-logic', 'sm-state-queries', 'sm-data', 'sm-arrays', 'sm-fixed-point', 'codegen-errors'], EXPR),

  'sm-temporal-logic': page('Temporal Logic', SM, 'Reference',
    'Let a chart react to time with after, before, every, temporalCount and elapsed.',
    [
      sec('syntax', 'Syntax', 'The unit is `tick`, `msec` or `sec`.', {
        code: 'after(n, unit)\nbefore(n, unit)\nevery(n, unit)\ntemporalCount(unit)\nelapsed(sec)',
      }),
      sec('description', 'Description', 'Each operator reads the time since the state became active. Entering the state again, also by an external self-transition, starts the time from zero.', {
        table: table(['Operator', 'Result'], [
          ['after(n, unit)', 'True once at least n units have passed since the state was entered'],
          ['before(n, unit)', 'True while fewer than n units have passed'],
          ['every(n, unit)', 'True at each n-th unit'],
          ['temporalCount(unit)', 'The number of units that have passed'],
          ['elapsed(sec)', 'The time in the state in seconds'],
        ]),
      }),
      sec('where', 'Where you can use it', 'In the condition of a transition, in actions of states and in internal transitions. A transition also has a timer of its own in the properties: choose the operator, the number and the unit, and combine it with the condition by **And** or **Or**.', {
        note: 'Temporal operators are refused in transition actions, in default paths, in change triggers and inside chart functions, because no active state gives them a time.',
      }),
      sec('example', 'Example: traffic light', 'Open `samples/stateflow/temporal.adia` (tick 10 ms). A pedestrian waits (`waiting = 1`) from the start.', {
        table: table(['From', 'To', 'Condition', 'Result'], [
          ['Green', 'Yellow', 'timer after 200 msec and `waiting > 0`', 'Yellow at 200 ms'],
          ['Yellow', 'Walk', '`after(100, msec)`', 'Walk at 300 ms'],
          ['Walk', 'Flashing', '`after(300, msec)`', 'Flashing at 600 ms'],
          ['Flashing', 'Walk', '`before(100, msec) && hasChanged(waiting) && waiting > 0`', 'Back to Walk when somebody arrives in the first 100 ms'],
          ['Flashing', 'Green', '`after(200, msec)`', 'Green again'],
        ]),
      }),
      sec('events', 'Time and events', 'Time advances only with the tick. A wake-up by an event does not advance it. `after(n, tick)` and `before(n, tick)` as the trigger of a transition, and `every` as a trigger or in a state action, wait for the tick while a sent event is being handled. Written in a condition, `[after(n, tick)]`, they count in every wake-up. This is the behavior measured in Stateflow R2026b.'),
      sec('limits', 'Limitations', 'A time must be a whole number of ticks. With a tick of 10 ms, `after(15, msec)` is refused.'),
      sec('history', 'Version history', 'Changes to the time operators.', { table: table(['Date', 'Change'], [['2026-12-25', 'before, every, temporalCount, elapsed and the units msec and sec added'], ['2026-12-26', 'Tick triggers wait for the tick while a sent event is handled']]) }),
    ], ['sm-expression-reference', 'sm-events', 'sm-state-queries', 'state-machine-execution'], EXPR),

  'sm-state-queries': page('State Activity and Change Detection', SM, 'Reference',
    'Ask whether a state is active, or whether a variable has changed since the last wake-up.',
    [
      sec('syntax', 'Syntax', 'Write the queries in a guard, an action or an expression.', { code: 'in(State)\nhasChanged(x)\nhasChangedFrom(x, value)\nhasChangedTo(x, value)' }),
      sec('description', 'Description', '`in(State)` is true while the state is active. Use a path such as `in(A.Run)` when the name occurs more than once. The change operators compare the value at the start of the previous wake-up with the value at the start of this one.'),
      sec('example', 'Example', 'Leave for the fault state when `mode` becomes 2, or after 1.5 seconds unless the chart is in service:', { code: 'hasChangedTo(mode, 2) || after(1.5, sec) && !in(Service)' }),
      sec('tips', 'Tips', 'A change that a chart makes itself is seen in the next wake-up, not in the same one. To react to the rising edge of a whole expression use a change trigger, `when(temp > 80)`; see Events and Triggers.'),
      sec('limits', 'Limitations', 'Both are refused inside chart functions.'),
    ], ['sm-expression-reference', 'sm-temporal-logic', 'sm-events'], EXPR),

  'sm-events': page('Events and Triggers', SM, 'Concept',
    'Let transitions wait for a signal, a call, a change or a time.',
    [
      sec('kinds', 'Kinds of triggers', 'Select a transition and choose the kind under **Event Trigger** in its properties. A transition needs its trigger and its condition.', {
        table: table(['Kind', 'Fires', 'Example'], [
          ['Signal event', 'In the wake-up by this signal', '`Start`'],
          ['Call event', 'In the wake-up by this operation call', '`reset`'],
          ['Change event', 'When the expression goes from false to true', '`when(temp > 80)`'],
          ['Time event', 'Some time after the state was entered', '`after(100 ms)`, `at(5 ticks)`'],
          ['None', 'When the condition is true', ''],
        ]),
      }),
      sec('raise', 'Raise an event in the simulation', 'The signals and calls of the chart are listed in the toolbar. Choose one and press **Raise**. The chart handles it at once; the time does not advance.'),
      sec('code', 'Generated code', 'A chart with signals or calls gets the type `SM_Event_t` and the function `SM_Dispatch`. An interrupt must not call it directly: store the event and dispatch it from the task that runs the chart.', {
        code: 'static volatile SM_Event_t pending = SM_EVT_NONE;\n\nvoid Button_IRQHandler(void) { pending = SM_EVT_SIG_START; }\n\nvoid App_Tick(uint32_t elapsed_ms)\n{\n    SM_Event_t event = pending;\n    if (event != SM_EVT_NONE) {\n        pending = SM_EVT_NONE;\n        (void)SM_Dispatch(&sm, event);\n    }\n    (void)SM_Step(&sm, elapsed_ms);\n}',
        note: 'One variable holds one event, and an event that arrives while it is read can be lost. Use a queue when events can follow each other within a tick.',
      }),
      sec('order', 'What happens in an event wake-up', 'Active states are visited as in a tick: transitions of the state, during action, On event actions, inner transitions, substates. A plain tick never fires a transition that waits for a signal or a call. Block diagrams inside X-Bridges states run only in ticks.'),
      sec('limits', 'Limitations', 'A trigger belongs to the first segment of a path, so a transition that starts at a junction has none. An edge that no transition uses in its wake-up is lost. AUTOSAR output refuses charts with signal or call triggers.'),
    ], ['sm-event-actions', 'sm-temporal-logic', 'codegen-functions', 'state-machine-execution'],
    ['src/utils/stateMachine/smEventTriggers.ts', 'src/components/statemachine/SimulationEventControls.tsx']),

  'sm-event-actions': page('Event Actions and Directed Send', SM, 'Reference',
    'Run an action of a state when an event arrives, and send an event to a parallel state.',
    [
      sec('on', 'On event actions', 'In the properties of a state choose **Add event action**, then name the event and the action. The action runs after the during action, in the wake-up by that event, while the state stays active. A state that is left in this wake-up does not run it.'),
      sec('send', 'send', 'The receiver handles the event at once, as a wake-up by that event would. Then the sender goes on with its next statement. An inactive receiver does nothing. The time does not advance.', { code: 'send(Event, State);\nsend(Passed, Counter);\nsend(Stop, Motor.Drive);' }),
      sec('example', 'Example: turnstile', 'Open `samples/stateflow/events-and-send.adia`. `Gate` and `Counter` are parallel states.', {
        table: table(['State', 'Action'], [
          ['Locked', 'on Coin: `credit = credit + 1; coins = coins + 1;`'],
          ['Open', 'on Push: `send(Passed, Counter); credit = max(credit - 1, 0);`'],
          ['Counter', 'on Passed: `people = people + 1;`'],
        ]),
        steps: ['Raise `Coin`, then step: the gate is open.', 'Raise `Push`: `people` is 1 at once and `credit` is 0.', 'Step: the gate is locked.'],
      }),
      sec('limits', 'Limitations', 'The receiver must be a state of a parallel layer in another branch than the sender, react to the event, and have no transition that leaves it. Sends that would call each other in a circle are refused. AUTOSAR output refuses event actions and send.'),
    ], ['sm-events', 'sm-expression-reference', 'sm-examples'], ['src/utils/stateMachine/smSends.ts', 'src/components/statemachine/EventActionSettings.tsx']),

  'sm-flow-charts': page('Condition Actions and Flow Charts', SM, 'Concept',
    'Use junctions and condition actions for decisions and loops within one step.',
    [
      sec('syntax', 'Two kinds of actions', 'A condition action runs as soon as its segment is true, even if the path does not complete. A transition action runs only when the whole path to a state is taken.', { code: '[condition]{condition action}/transition action\n\n[i < count]{i = i + 1; total = total + weight;}' }),
      sec('behavior', 'How a path is searched', 'The segments of a junction are tried in their order. When a path fails, the next segment of that junction is tried, then the next one of the junction before. The effects of condition actions stay, and later conditions see them. A junction without outgoing transitions ends the search: no state changes.'),
      sec('example', 'Example: weigh parcels', 'Open `samples/stateflow/condition-actions.adia` (`LIMIT` is 50).', {
        table: table(['From', 'To', 'Text'], [
          ['Waiting', 'junction Weigh', '`[count > 0]{i = 0; total = 0;}`'],
          ['Weigh', 'second junction, and straight back', '`[i < count]{i = i + 1; total = total + weight;}`'],
          ['Weigh', 'Heavy (order 2)', '`[total > LIMIT]`'],
          ['Weigh', 'Light (order 3)', ''],
        ]),
        note: 'With count = 3 and weight = 20 the total is 60 and Heavy is active. With count = 2 the total is 40 and Light is active.',
      }),
      sec('loops', 'Loops', 'A loop between junctions runs within one step. More than 1000 segments in one search stop the chart with `SM_ERR_FLOW_LIMIT`.', {
        warning: 'Stateflow refuses a loop that has a transition action on it or leading to it, and a loop without an unconditional way out. ADIA accepts them; Validate warns with `LOOP_TRANSITION_ACTION` and `LOOP_WITHOUT_ESCAPE`. Correct them if the chart must also run in Stateflow.',
      }),
    ], ['state-machine-transitions', 'sm-functions', 'behavior-element-state:junction'], ['src/utils/stateMachine/smFlow.ts', 'src/utils/stateMachine/smLoopValidator.ts']),

  'sm-data': page('Data Properties', SM, 'Reference',
    'Scope, type, range, overflow and enumeration types of the variables of a chart.',
    [
      sec('scope', 'Scope', 'Choose the scope of each variable in the Variables panel.', {
        table: table(['Scope', 'Written by', 'In the generated C'], [
          ['local', 'the chart', 'member of `instance.data`'],
          ['input', 'your application; the chart never writes it', 'member of `instance.data`'],
          ['output', 'the chart', 'member of `instance.data`'],
          ['constant', 'nobody', 'const data in `SM_Constants`'],
          ['parameter', 'nobody', 'const data in `SM_Parameters`'],
        ]),
      }),
      sec('range', 'Range', 'Give a minimum and a maximum under **Details**. A stored value outside the range latches `SM_ERR_RANGE` and the variable keeps its previous value. An input is checked at the start of every wake-up; if it is outside, nothing runs.', {
        note: 'Give every sensor input a range. Then a driver can report a failed measurement as a value far outside it, and the chart stops instead of acting on a wrong value.',
      }),
      sec('overflow', 'Overflow of integers', 'The overflow policy decides what happens when a result does not fit its type: saturate at the limit, or latch a fault.'),
      sec('enum', 'Enumeration types', 'Make a type on the **Types** tab and give each literal a value. Literals are written `Type.Literal`. Values of one type can be assigned and compared with `==` and `!=`, nothing else.', { code: 'want == Mode.Heat && temp < low\ncommand = Mode.Off;' }),
      sec('example', 'Example: thermostat', 'Open `samples/stateflow/data-and-enumerations.adia`. `want` is of type Mode (Off, Heat, Cool), `temp` has the range -20 to 60, `low` = 20 and `high` = 23 are parameters. With `want = Mode.Heat` and `temp = 18` the chart is in Heating and one step later `power` is 50. With `temp = 24` it returns to Standby.'),
      sec('limits', 'Limitations', 'Hardware channels and X-Bridges mappings do not accept enumerations, constants or parameters.'),
    ], ['sm-arrays', 'sm-fixed-point', 'sm-expression-reference', 'codegen-errors'], ['src/utils/stateMachine/smData.ts', 'src/components/statemachine/VariableSettings.tsx', 'src/components/statemachine/EnumTypesPanel.tsx']),

  'sm-arrays': page('Arrays', SM, 'Reference',
    'Vectors and matrices in charts.',
    [
      sec('make', 'Make an array', 'Under **Details** of a variable enter its **Size**: `4` for a vector, `2, 3` for two rows and three columns. Empty means a scalar. An array has at most 1024 elements. Enter the initial values in the grid, or as text such as `[1 2; 3 4]`. One value sets every element.'),
      sec('syntax', 'Syntax', 'Indices start at 0, as in C.', { code: 'x = a[i];\nm[r][c] = 0;\na = b;      // copies an array of the same size\na = 0;      // sets every element' }),
      sec('example', 'Example: moving average', 'Open `samples/stateflow/arrays.adia`. `buffer` is an int16 array of 4 and `limit` is `[40 60]`.', {
        code: 'total = total - buffer[at] + sample;\nbuffer[at] = sample;\nat = (at + 1) % 4;\naverage = total / 4.0;',
        note: 'With sample = 80 in every step, the fifth step enters Normal with average = 80 and the sixth enters High.',
      }),
      sec('errors', 'Index outside the array', 'An index that is not a constant is truncated and checked. Outside the array it latches `SM_ERR_INDEX` and nothing is stored. A wrong constant index is found by Validate.'),
      sec('limits', 'Limitations', 'Whole arrays can only be copied and set. Enumeration values, and the inputs, outputs and locals of functions, cannot be arrays. A mapping to a channel or an HMI component takes one value. AUTOSAR output refuses charts with arrays.'),
    ], ['sm-data', 'sm-expression-reference', 'codegen-errors'], ['src/utils/stateMachine/smArrays.ts', 'src/components/statemachine/ArraySettings.tsx']),

  'sm-fixed-point': page('Fixed-Point Data', SM, 'Reference',
    'Store fractions in integers for microcontrollers without a floating-point unit.',
    [
      sec('make', 'Make a fixed-point variable', 'Choose an integer type of 8, 16 or 32 bits and enter a **Fraction length** of 1 to 31 under **Details**. ADIA shows the type in the notation of Fixed-Point Designer, with its resolution and range.', {
        table: table(['Type', 'Integer', 'Fraction length', 'Resolution', 'Range'], [
          ['fixdt(1,16,8)', 'int16', '8', '0.00390625', '-128 to 127.99609375'],
          ['fixdt(0,8,1)', 'uint8', '1', '0.5', '0 to 127.5'],
        ]),
      }),
      sec('values', 'Real-world and stored values', 'The chart, the live values and the scope show real-world values. The C code holds the stored integer, which is the value times 2 to the power of the fraction length: 20.5 in `fixdt(1,16,8)` is stored as 5248. Your drivers read and write stored integers.'),
      sec('rules', 'Rules of the arithmetic', 'Simulation and C follow one rule set, measured in Stateflow R2026b with 1060 expressions and confirmed with 460 more.', {
        list: [
          'An operation has 32 bits and saturates. It is signed unless an operand is an unsigned 32-bit value.',
          '`*` and `/` work on the stored integers. The fraction lengths are added or subtracted. A quotient is truncated toward zero.',
          '`+`, `-`, `min`, `max` and comparisons use the finer fraction of the two operands. If the operand with the coarser fraction might then not fit in 32 bits, they use the finest fraction at which it always fits, and the other operand is rounded down.',
          'A whole literal counts as a signed value of 8 bits, or of as many more as it needs.',
          'A decimal literal or a floating-point variable makes the operation double.',
          'Storing an integer or fixed-point value rounds down; storing a double truncates toward zero. Then the value saturates, or latches a fault, as the overflow policy says.',
        ],
      }),
      sec('example', 'Example: heater', 'Open `samples/stateflow/fixed-point.adia`. `temp` and `target` = 37.5 are `fixdt(1,16,8)`, `duty` is `fixdt(0,8,1)`.', {
        code: 'error = target - temp;\nsum = sum + error / 8;\nduty = min(max(error * kp + sum * ki, 0), 100);',
        note: 'With temp = 20, error is 17.5, sum is 2.1875 and duty is 70: the exact 70.11 is rounded down to a step of 0.5.',
      }),
      sec('tips', 'Tips', 'A quotient loses fraction bits: the quotient of two values with 8 fraction bits is a whole number. Multiply first, or divide by a literal. Validate warns about comparisons that the types already decide.'),
      sec('limits', 'Limitations', 'Hardware channels, X-Bridges mappings and AUTOSAR output refuse fixed-point data.'),
      sec('history', 'Version history', 'Changes that can alter a result.', { table: table(['Date', 'Change'], [['2026-12-26', 'Added; the same day changed to the operation types measured in Stateflow. Before, results were exact and an expression that needed more than 64 bits was refused']]) }),
    ], ['sm-data', 'codegen-integrate', 'matlab-comparison'], ['src/utils/stateMachine/smFixedPoint.ts', 'tests/fixtures/stateflow/fixed-point-R2026b.json']),

  'sm-functions': page('Graphical Functions and Truth Tables', SM, 'How To',
    'Write logic once and call it from conditions and actions.',
    [
      sec('make', 'Make a function', 'You make functions in the Functions panel.', {
        steps: ['Open the **Functions** tab of the Variables panel.', 'Add a graphical function or a truth table and give it a name.', 'Add its inputs, its output and its local variables.', 'Open it: it has a workspace tab of its own.', 'Call it by name, for example `valve = clamp(level * 4);`.'],
      }),
      sec('graphical', 'Graphical function', 'A flow chart of junctions that begins at the start junction. Each transition has a condition, a condition action and an order. This one limits `u` to 0 to 100:', { code: '1: {y = 100;}   [u > 100]\n2: {y = 0;}     [u < 0]\n3: {y = u;}' }),
      sec('truth', 'Truth table', 'Rows are conditions and columns are decisions of T, F or - (does not matter). The first decision that matches runs. The keys T, F, - and the arrows edit the grid. The table is refused while a combination is missing or a decision can never run.', {
        table: table(['Condition', 'D1', 'D2', 'D3', 'D4'], [['ok', 'F', 'T', 'T', 'T'], ['now < 20', '-', 'T', 'F', 'F'], ['now > 80', '-', '-', 'T', 'F'], ['Returns', '0 (hold)', '1 (fill)', '2 (drain)', '0 (hold)']]),
      }),
      sec('example', 'Example: tank', 'Open `samples/stateflow/functions.adia`. With level = 10 and ready = true, Filling is active and valve is 100. With level = 60 the chart returns to Holding.', { code: 'request = choose(level, ready);\nvalve = clamp((60 - level) * 4);' }),
      sec('limits', 'Limitations', 'A function reads chart data but writes only its output and locals. Recursion, temporal operators, `in()` and `hasChanged` are refused inside a function. In C each called function is a static function.'),
    ], ['sm-flow-charts', 'sm-expression-reference', 'sm-data'], ['src/utils/stateMachine/smFunctions.ts', 'src/utils/stateMachine/smTruthTable.ts', 'src/components/statemachine/FunctionsPanel.tsx']),

  'sm-history': page('History Junctions', SM, 'Concept',
    'Return to the substate that was active when a state was left.',
    [
      sec('kinds', 'Shallow and deep', 'A shallow history junction remembers the substate of its own level. A deep one remembers the substates of all levels below. The first time a state is entered there is no history, so its default substate is used.'),
      sec('use', 'When history is used', 'Every entry of the state uses its history: a transition to the state, a default transition, the history of its parent, or its entry as a region of a parallel state. A transition that names a substate goes to that substate.'),
      sec('history', 'Version history', 'Changes to history junctions.', { table: table(['Date', 'Change'], [['2026-12-26', 'A state entered through its parent also uses its own history, as in Stateflow. Before, it started with its default substate. Charts that contain this case behave differently'], ['2026-12-27', 'Deep history needs less memory and code in the generated C']]) }),
    ], ['state-machine-execution', 'state-machine-transitions'], ['src/utils/stateMachine/smHistoryRegion.ts']),

  'sm-xbridges-states': page('Block Diagrams Inside States', SM, 'How To',
    'Run an X-Bridges controller while a state is active, like a Simulink based state.',
    [
      sec('make', 'Make an X-Bridges state', 'An X-Bridges state holds a block diagram in place of substates.', {
        steps: ['Select a state and tick **X-Bridges Sub-Model** in its properties.', 'Open the state and build the diagram with library blocks.', 'Under **Variable Mappings** connect chart variables to the inputs and outputs of the diagram.', 'Choose **Block states on entry**.', 'Validate, then simulate the chart.'],
      }),
      sec('memory', 'Block states on entry', 'Decides what integrators, delays and controllers do when the state is entered again.', {
        table: table(['Setting', 'Behavior', 'Use it for'], [
          ['Reset', 'Start from the initial values', 'A controller that must start clean, such as a speed controller at every start'],
          ['Held', 'Continue from the last values, as Stateflow does', 'A counter or an energy meter that adds up over several runs'],
        ]),
        note: 'In a Held state the source blocks Step, Clock and WaveformGen follow the time of the whole chart.',
      }),
      sec('time', 'Time', 'The diagram runs once in the tick in which the state is entered, and then in every tick while the state is active. Its step must divide the tick exactly. Events do not run it.'),
      sec('solver', 'Solvers for generated C', 'Euler, RK4 and Discrete. See Solver kinds in X-Bridges Embedded Code Generation.'),
      sec('example', 'Example', '`XB_Showcase.adia` has 18 states with diagrams and was compared with Simulink. `BLDC_Fan_Inverter.adia` uses a Reset state for the speed controller and a Held state for metering.'),
    ], ['xbridges-code-generation', 'sm-examples', 'matlab-comparison', 'behavior-element-state:xbridges'], ['src/utils/stateMachine/xbInterpreter.ts', 'src/utils/stateMachine/xbSemanticBuilder.ts', 'src/App.tsx']),

  'sm-examples': page('State Machine Examples', SM, 'Example',
    'Projects you can open, run and take apart.',
    [
      sec('features', 'One feature each', 'These small projects are in the folder `samples/stateflow`.', {
        table: table(['File', 'Shows', 'Read'], [
          ['temporal.adia', 'Traffic light with after, before and hasChanged', 'Temporal Logic'],
          ['condition-actions.adia', 'A counted loop in a flow chart', 'Condition Actions and Flow Charts'],
          ['data-and-enumerations.adia', 'Thermostat with ranges, parameters and an enumeration', 'Data Properties'],
          ['functions.adia', 'A truth table and a graphical function', 'Graphical Functions and Truth Tables'],
          ['arrays.adia', 'Moving average over an array', 'Arrays'],
          ['events-and-send.adia', 'Turnstile with event actions and send', 'Event Actions and Directed Send'],
          ['fixed-point.adia', 'Heater controller in fixed point', 'Fixed-Point Data'],
        ]),
      }),
      sec('large', 'Complete models', 'Each file is a complete model that you can open, simulate and generate code from.', {
        table: table(['File', 'Content'], [
          ['BLDC_Fan_Inverter.adia', 'Sensorless drive of a BLDC fan: supervisor, commutation, six gate signals, metering and a motor with a back-EMF model. Its script builds the same drive in Simulink'],
          ['SM500_Showcase.adia', '500 states in 39 parallel modules that use every capability of the module'],
          ['XB_Showcase.adia', '18 states with X-Bridges diagrams'],
        ]),
      }),
      sec('bldc', 'Run the BLDC fan', 'The model holds the motor, the inverter and the control chart in one project.', {
        steps: ['Open `BLDC_Fan_Inverter.adia`.', 'Choose Tools > HMI > **Run controls**.', 'Tick **Run** on the panel, then press **Start**.', 'Move the sliders for speed, DC link voltage and load. `mode` shows standby (0), align (1), ramp (2), run (3), coast (4) or fault (5).'],
        note: 'The motor values are assumptions, not a data sheet. Change them before you use the results for a real motor.',
      }),
    ], ['sm-get-started', 'matlab-comparison', 'codegen-integrate'], ['samples/stateflow/temporal.adia', 'docs/state-machine/BLDC-FAN-MODEL.md']),
};
