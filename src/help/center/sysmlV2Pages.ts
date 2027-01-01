import type { HelpTopic } from '../helpTypes';
import { page, sec, table } from './page';

const V2 = 'SysML v2';

/** Read by the kernel in helpExamples.acceptance.test.ts, so it stays valid. */
export const SYSML_V2_EXAMPLE = `package Heater {
	private import ScalarValues::*;
	private import ISQ::*;
	private import SI::*;

	part def Controller {
		attribute ratedPower :> ISQ::power = 1500 [W];
	}
	part heater {
		part controller : Controller;
	}

	requirement def <'REQ-1'> PowerLimit {
		doc /* The rated power shall not exceed 2000 W. */
		subject c : Controller;
		require constraint { c.ratedPower <= 2000 [W] }
	}
	requirement powerLimit : PowerLimit;
	satisfy powerLimit by heater.controller;

	verification def PowerCheck {
		subject c : Controller;
		objective { verify powerLimit; }
	}
}`;

/** Also read by the kernel in the test, together with the example above. */
export const SYSML_V2_VIEW_EXAMPLE = `package Views {
	concern def Overload { doc /* Can the heater be overloaded? */ }
	viewpoint def SafetyVp { frame concern overload : Overload; }
	view safety {
		satisfy requirement vp : SafetyVp;
		expose Heater::**;
	}
}`;

export const SYSML_V2_PAGES: Record<string, HelpTopic> = {
  'sysml-v2-get-started': page('Create Your First SysML v2 Model', V2, 'Get Started',
    'Make a part, give it a value, write a requirement and get a verdict.',
    [
      sec('steps', 'Steps', 'Write a small model and look at its result.', {
        steps: ['Choose **New ADIA Project** and pick SysML v2, or choose **v2** at the SysML switch in the toolbar.', 'Right-click the model in the tree and add a package `Heater`.', 'Add a part definition `Controller` to it, and to that an attribute `ratedPower` with the value `1500 [W]`.', 'Add a part `heater` with a part `controller` defined by `Controller`.', 'Add a requirement with the Id `REQ-1`, a statement with "shall" and a constraint on the rated power.', 'Choose **New relationship…** and let the controller satisfy the requirement.', 'Add a verification definition `PowerCheck` whose objective verifies the requirement.', 'Open **Verification Matrix**: the verdict is true. Change the rated power to `2500 [W]` and it is false.'],
        note: 'Without a verification case the verdict stays undetermined.',
      }),
      sec('text', 'The same model as text', 'Every element you draw is written as SysML v2 text on the **Text** tab, and text you type appears in the tree after **Apply**.', { code: SYSML_V2_EXAMPLE }),
      sec('next', 'Next steps', 'Replace the typed value by one that is measured: a simulation signal (see Verify Requirements) or a value of the real design (see Check Requirements Against a Design).'),
    ], ['sysml-v2', 'sysml-v2-text', 'sysml-v2-diagrams', 'sysml-v2-verify', 'sysml-v2-design'], ['src/features/sysmlv2/ui/SysmlV2Workspace.tsx', 'src/features/sysmlv2/LanguageSwitch.tsx']),

  'sysml-v2-diagrams': page('Add Diagrams to Elements', V2, 'How To',
    'Make use case, activity, sequence, state machine and structure diagrams on the elements they describe.',
    [
      sec('add', 'Add a diagram', 'Add a diagram from the tree or from the canvas.', {
        steps: ['Right-click the element in the tree or on a diagram.', 'Choose the diagram under **New diagram**. Or select the element and use **New diagram…** above the open diagram.', 'The diagram opens at once and is empty. Double-click the canvas to add an element.'],
      }),
      sec('owners', 'Which element offers which diagram', 'The menu of an element offers only the diagrams it can own.', {
        table: table(['Element', 'Diagrams'], [
          ['Model, package', 'Use case, activity, sequence, state machine, state machine for simulation and code'],
          ['Part, item', 'Internal structure, and all of the above'],
          ['Action', 'Activity'], ['Occurrence', 'Sequence'],
          ['State', 'State machine; also for simulation and code while it has no states of its own'],
          ['Use case', 'Activity, sequence, use case'],
        ]),
      }),
      sec('open', 'Open a diagram', 'Double-click the element in the tree or on a diagram, or press Enter in the tree. When it has several diagrams, choose one. A double-click never creates anything.'),
      sec('work', 'Work in the diagrams', 'The diagrams change the text, and the text changes the diagrams.', {
        table: table(['Diagram', 'How'], [
          ['State machine', 'Drag from state to state for a transition. **Make initial state** is in the menu of a state. Edit Accept, Guard and Effect in the properties'],
          ['Activity', 'Drag for successions and flows. **Start here** and **End after this** are in the menu of an action'],
          ['Sequence', 'Drop parts or actors from the tree to make lifelines. Drag from lifeline to lifeline for the next message'],
          ['Internal structure', 'Add parts and ports, then drag between ports to connect them'],
        ]),
      }),
    ], ['sysml-v2-state-machines', 'sysml-v2', 'diagram-reference'], ['src/features/sysmlv2/ui/diagrams/ownedDiagrams.ts', 'docs/sysmlv2/BEHAVIOR-DIAGRAMS.md']),

  'sysml-v2-build': page('Build a Model Without the Notation', V2, 'How To',
    'Make every element, connection, transition and expression with the menu and the Properties panel, without typing SysML text.',
    [
      sec('add', 'Add an element', 'The menu of an element lists everything the element can own.', {
        steps: ['Right-click the element in the tree or on a diagram. For the top level of the model, right-click the empty part of the tree.', 'Choose the kind, or type a part of its name in the search box of the menu.', 'Fill in the dialog. It asks for what the kind needs, such as the two ends of a connection.', 'Choose **Create**.'],
        note: 'A kind that cannot be added yet is grey and says what is missing first. A transition, for example, needs two states.',
      }),
      sec('change', 'Change an element', 'Select an element. The Properties panel shows every property the element can have, in sections. A folded section names the properties that are set in it.', {
        table: table(['You want to', 'Use'], [
          ['Say what it is', '**Defined by**, **Subsets** or **Specializes**. **Choose** lists the definitions of the model and of the libraries'],
          ['Give an attribute a value of an enumeration', '**Choose** beside **Value**. It lists the values, such as `hover`, when the attribute is defined by an enumeration. The dialog that adds the attribute has the same list'],
          ['Give a value with a unit', 'Type the number and accept the unit, such as `5 [kg]`. Or choose **Choose** beside **Value**: it lists the units of the quantity and keeps the number. The dialog of a new element does the same'],
          ['Say true or false', '**Choose** beside **Value** lists `true` and `false` for a truth value'],
          ['Say how many there are', '**How many**, such as `4` or `1..*`'],
          ['Turn a port around', '**Conjugated**, under **Defined by**'],
          ['Change where a connection goes', 'The lists for its ends. They also show what is inside a part, such as `pump.outlet`'],
          ['Start a state machine', '**Starts in**, on the state that owns the states'],
          ['Say when a transition happens', '**Waits for** (something received, a time, a condition) and **Only if**'],
          ['Say what a transition does', 'The effect: perform an action, change a value or send something'],
          ['Say what is sent', '**Sends**, **Through** and **To**'],
          ['Add parameters, a subject or actors', 'The section of that name in the panel'],
        ]),
        note: 'A property that cannot be changed is grey, with the reason under it. A value that is refused stays in the field with the reason and what to do.',
      }),
      sec('expression', 'Put an expression together', 'Values, conditions and constraints can be built by choosing.', {
        steps: ['Choose **Build** beside the field.', 'Choose a feature. The arrow beside it opens what is inside, such as the mass of the pump.', 'Choose a sign by its name, such as **is at most**.', 'Type a number, choose its unit, and choose **Put number**.', 'Choose **Done**. It is available as soon as the expression is complete and correct.'],
        note: 'You can also type in the field. It predicts names, units, truth values, functions and, in a condition, the signs, and is checked while you type. In **Build** the unit that fits is chosen already. The condition of an element still to be made, in its dialog, and the condition in the row of a constraint are predicted in the same way. The row of a subject names its definition.',
      }),
      sec('arrange', 'Copy, move and order', 'These commands are in the same menu.', {
        table: table(['Command', 'What it does', 'Key in the tree'], [
          ['Copy, Paste', 'Copies an element with everything in it into another owner', 'Ctrl+C, Ctrl+V'],
          ['Duplicate', 'Makes a copy beside it', 'Ctrl+D'],
          ['Move up, Move down', 'Changes the order inside the owner', 'Alt+Up, Alt+Down'],
          ['Move to…', 'Gives it another owner', ''],
          ['Make a definition…', 'Makes a definition from a part or another usage, and uses it', ''],
          ['New specialization…', 'Makes a more special kind of a definition', ''],
        ]),
      }),
      sec('undo', 'Undo', 'Every step is one step for **Undo**. The **Text** tab always shows the same model as SysML v2 text.'),
      sec('limits', 'Limits', 'What still differs from working in the text.', {
        table: table(['Limit', 'Instead'], [
          ['An expression with a body in braces is not taken apart by **Build**', 'Type it in the field'],
          ['Copy, order and **Make a definition…** need a file without syntax errors', 'Correct what **Problems** lists first'],
        ]),
      }),
    ], ['sysml-v2-get-started', 'sysml-v2-text', 'sysml-v2-diagrams', 'sysml-v2-libraries'], ['src/features/sysmlv2/ui/form/FormView.tsx', 'src/features/sysmlv2/ui/ElementMenu.tsx']),

  'sysml-v2-text': page('Write a Model as Text', V2, 'How To',
    'Type SysML v2 with a live check, zigzag lines under mistakes, and predictions.',
    [
      sec('write', 'Write and apply', 'The check runs while you type. The model changes only when you apply the text.', {
        steps: ['Open the **Text** tab.', 'Type. The line above the text tells whether it has errors.', 'Accept a prediction with Enter or Tab, or go on typing.', 'Correct what has a zigzag line.', 'Choose **Apply**, or press Ctrl+S. The tree and the diagrams follow.'],
      }),
      sec('mistakes', 'Correct a mistake', 'A red zigzag line marks an error, an amber one a warning. The number of a line with an error is red.', {
        table: table(['You want to', 'Do this'], [
          ['Read the reason', 'Point at the zigzag line'],
          ['Correct it', 'Choose **Replace** or the other repair on the card. It changes the text, not yet the model'],
          ['Open the card by keyboard', 'Put the caret in the word and press Ctrl+.'],
          ['Go to the next or previous error', 'F8 or Shift+F8'],
        ]),
      }),
      sec('predictions', 'Use predictions', 'The list holds only what fits at the caret. It opens by itself while you type a word, and with Ctrl+Space.', {
        table: table(['Behind', 'You are offered'], [
          ['`{` or `;`', 'Elements the owner can hold, each as a ready statement'],
          ['`:`', 'Definitions that fit: part definitions for a part; for an attribute data types and quantities such as `ISQ::MassValue`'],
          ['`:>>`', 'Inherited features that are not redefined yet'],
          ['`.` or `::`', 'Members of the element in front of it'],
          ['`satisfy`, `verify`', 'Requirements'],
          ['`connect`, `to`, `by`', 'Parts and ports'],
          ['`import`', 'Packages of the model and of the standard library'],
          ['`=`, `:=`, `==` after an attribute defined by an enumeration', 'The values of the enumeration, such as `FlightMode::hover`'],
          ['A value of a quantity: behind `=`, a comparison, `+` or `-`', 'Features of the same quantity, also inside parts and subjects, then its units, such as `0 [kg]`'],
          ['A number where a quantity belongs', 'The number with its unit, such as `5 [kg]`'],
          ['A number and `[`', 'SI units, those of the quantity first'],
          ['A truth value, a text or a number', '`true` and `false`, `""`, or the features of that kind'],
          ['A value or condition, while you type a word', 'Also `true`, `false` and functions such as `RealFunctions::sqrt()`'],
          ['A space in a constraint', 'The features, also those inside parts and subjects'],
          ['A name or value and a space, in a condition', 'The signs, such as `<=` (is at most); behind a comparison `and` and `or`. Elsewhere Ctrl+Space offers the calculating signs'],
        ]),
        note: 'Nothing is predicted where you write a new name, in a comment or in a string.',
      }),
      sec('keys', 'Keys', 'Keys of the text editor.', {
        table: table(['Key', 'Effect'], [
          ['Ctrl+Space', 'Open the predictions'], ['Up, Down', 'Choose a prediction'], ['Enter, Tab', 'Accept it'], ['Escape', 'Close the list'],
          ['Tab, Shift+Tab', 'Indent or unindent the selected lines'], ['Ctrl+Z', 'Undo, also of an accepted prediction'],
        ]),
      }),
      sec('limits', 'Limitations', 'Text that is not applied is not in diagrams, matrices and reports. Files of the standard library are read only. Part definitions of the library are not predicted behind `:`; write the name with its package.'),
    ], ['sysml-v2', 'sysml-v2-get-started'], ['src/features/sysmlv2/ui/TextEditor.tsx', 'src/features/sysmlv2/ui/editor/CodeEditor.tsx']),

  'sysml-v2-state-machines': page('Choose a State Machine for a Part', V2, 'Concept',
    'A SysML state machine describes the behavior in the model. A chart simulates it and becomes C code.',
    [
      sec('compare', 'Two kinds', 'Choose by who works on it and what it is for.', {
        table: table(['', 'State machine diagram', 'State machine for simulation and code'], [
          ['For', 'The systems engineer', 'The model-based designer'],
          ['Drawn in', 'The SysML v2 workspace', 'The State Machine module'],
          ['Holds', 'SysML states, transitions, entry, do and exit actions', 'A chart with data, timers, fixed point and X-Bridges states'],
          ['Simulation and C code', 'No', 'Yes'],
          ['Text of the model', 'Edited directly', 'Written from the chart; its SysML view is read only'],
        ]),
      }),
      sec('assign', 'Give a part its chart', 'The chart stays in the State Machine module; the part refers to it.', {
        steps: ['Right-click the part and choose **State machine for simulation and code** under **New diagram**.', 'ADIA makes a state definition `<Part>Control`, lets the part exhibit it and opens the State Machine module.', 'Draw the chart. Save the project: the chart is saved with it.', 'Double-click the part or the state definition to open the chart again.'],
        note: 'A part may have any number of both kinds. Opening a state definition never links it to a chart; only this command does.',
      }),
      sec('verify', 'Use its signals for requirements', 'The variables and states of the chart can decide a requirement in the Verification Matrix. See Verify Requirements.'),
    ], ['sysml-v2-verify', 'state-machine-fundamentals', 'sysml-v2-diagrams'], ['src/features/sysmlv2/ui/stateMachine.ts']),

  'sysml-v2-requirements': page('Requirements and Verification', V2, 'How To',
    'Go from a requirement definition to a verdict: definition, requirement, satisfaction and verification, with the mouse or in the text.',
    [
      sec('mouse', 'With the mouse', 'Each step is in the menu of the element it starts from.', {
        steps: ['In the menu of a package choose **Requirement Definition**. Give it a name and a **Subject**, the definition of what it is about.', 'In the menu of the definition add an attribute for the limit and a **require constraint**. The features of the subject are predicted.', 'Choose **New requirement…** in the menu of the definition. Give the inherited attribute its value.', 'Choose **Satisfied by…** in the menu of the requirement. What fits the subject is listed first.', 'Choose **Verify with…** and take **New verification case**. The case definition, its usage and the tested element are written in one step, which one **Undo** takes back.', 'Open **Verification Matrix** for the verdict.'],
        note: 'The properties of a requirement show what it gets from its definition, where the values are changed, and lead to what satisfies and verifies it.',
      }),
      sec('text', 'In the text', 'The predictions offer every step: the condition between its braces, `by` behind `satisfy`, and the values a requirement is still to be given.', {
        code: `package Loop {
\tpackage S {
\t\tpart def Heater { attribute wattage : ISQ::PowerValue = 1800 [SI::W]; }
\t\tpart heater : Heater;
\t}
\tpackage R {
\t\trequirement def PowerCheck {
\t\t\tsubject heater : S::Heater;
\t\t\tattribute required : ISQ::PowerValue;
\t\t\trequire constraint { heater.wattage <= required }
\t\t}
\t\trequirement power : PowerCheck { attribute :>> required = 2000 [SI::W]; }
\t}
\tpackage Verification {
\t\tverification def PowerTest {
\t\t\tsubject heater : S::Heater;
\t\t\tobjective { verify R::power; }
\t\t}
\t\tverification powerTest : PowerTest { subject heater = S::heater; }
\t}
\tsatisfy R::power by S::heater;
}`,
      }),
    ], ['sysml-v2-verify', 'sysml-v2-text', 'sysml-v2-build'], ['src/features/sysmlv2/ui/loop/VerifyDialog.tsx', 'src/features/sysmlv2/ui/loop/SatisfyDialog.tsx']),

  'sysml-v2-verify': page('Verify Requirements', V2, 'How To',
    'Let a simulation decide a requirement, and read the verdict in the Verification Matrix.',
    [
      sec('attach', 'Attach a requirement to a simulation', 'The simulation then gives the value that decides the requirement.', {
        steps: ['Open **Verification Matrix** and choose **Attach to simulation…**.', 'Pick the requirement and the attribute its constraint uses.', 'Pick the tool: X-Bridges, V-Lab or ADIA State Machine.', 'Pick the model and the signal. A chart offers all its variables and states.', 'Pick the measure (final, max, min, mean or rms), the stop time and the verification case, and choose **Attach**.', 'Choose **Run verification**.'],
        note: 'A Boolean attribute takes a bool variable, or a state: true while it is active.',
      }),
      sec('card', 'From the block or the state', 'Select a block or a state. Its **Requirements** card lists the requirements verified with its signals; **Open verification matrix** leads to the matrix.'),
      sec('verdicts', 'Verdicts', 'Each requirement has one of these verdicts.', {
        table: table(['Verdict', 'Meaning', 'What to do'], [
          ['True', 'The constraints hold for the sampled run', 'Check that the run covers the case you mean'],
          ['False', 'A constraint does not hold', 'Correct the design or the requirement'],
          ['Undetermined', 'It cannot be decided; the reason is given', 'Supply the missing value or run the simulation'],
          ['Stale', 'The model changed after the run. Running a model or moving a block is no change', 'Run the verification again'],
        ]),
      }),
      sec('missing', 'Close the gaps', 'A cell that says "not claimed" has no design element that satisfies the requirement. Choose the cell to create the relationship. **Export CSV** saves the matrix.'),
      sec('steps-solver', 'How the simulation runs', 'X-Bridges and V-Lab use the solver settings of the model. ADIA refines the step until the measures no longer change. If a step you fixed is too coarse for that, the verdict is undetermined.'),
    ], ['sysml-v2-design', 'sysml-v2-state-machines', 'sysml-v2-report'], ['src/features/sysmlv2/ui/panels/AttachWizard.tsx', 'src/features/sysmlv2/ui/panels/MatrixPanel.tsx']),

  'sysml-v2-design': page('Check Requirements Against a Design', V2, 'How To',
    'Read mass, dimensions or results from SolidWorks, CATIA V5, Altium, C source code, MATLAB, FreeCAD and other tools, and judge requirements with them.',
    [
      sec('link', 'Link a part to its design', 'The part reads its values from the design file.', {
        steps: ['Choose **Link to a design…** in the Verification Matrix, the Parameters tab or the menu of a part.', 'Pick the part, the tool and the file. Allow the file when ADIA asks.', 'On the **Parameters** tab choose one of your parameters under **Mine** and one under **In the design**.', 'Choose the direction and then **Add**.', 'Read the verdict in the Verification Matrix. It is updated when the file or the model changes.'],
      }),
      sec('direction', 'Direction', 'Each linked value has one direction.', { table: table(['Direction', 'Meaning'], [['design → model', 'The design gives the value. You never type it'], ['model → design', 'Your value is written into the design. This needs your permission to change the file']]) }),
      sec('tools', 'Tools', 'What ADIA can read depends on the tool on your machine.', {
        table: table(['Tool', 'Values', 'Notes'], [
          ['SolidWorks', '`Mass`, `Volume`, `SurfaceArea`, global variables, dimensions such as `D1@Sketch1`', 'Windows. Save the document first. Each part needs a material'],
          ['CATIA V5', '`Mass`, `Volume`, `SurfaceArea`, `Density`, centre of mass, parameters such as `wheel`', 'Windows. Save the document first. Each body needs a material'],
          ['Altium', 'Board size, area and thickness, layer counts, components, nets, vias, holes, smallest track and hole, highest component', 'Windows. Reads `.PcbDoc` only, from a copy. Altium stays open'],
          ['C source code', 'Macros, constants, enumerations and initial values, such as `HEATER_POWER_W`', 'Reads `.c` and `.h`. State the unit: a number in C has none'],
          ['MATLAB', 'Variables of a script; logged signals of a Simulink model', 'Model values arrive in the struct `adia`'],
          ['GNU Octave', 'Variables of a script', 'No Simulink models'],
          ['FreeCAD', '`Mass`, object properties, spreadsheet aliases, sketch dimensions', 'Each body needs a material with a density'],
          ['BasicCAD', 'Mass, volume, size', 'Download the part as `.cadjson` and link that file; ADIA only reads it'],
          ['Your own program', 'What it reports', 'Add it in Configuration under Design tools on this machine'],
        ]),
      }),
      sec('code', 'Check a value in C code', 'The engineer writes the code in any editor, such as Visual Studio Code; ADIA reads the value from the file.', {
        steps: ['Give the part an attribute with the value of the model, and a requirement with the limit.', 'Choose **Link to a design…**, the tool **C source code** and the `.c` or `.h` file.', 'On the **Parameters** tab choose your parameter under **Mine** and the constant under **In the design**, and state its unit.', 'Read the verdict. It is updated when the engineer saves the file.'],
        note: 'The verdict says which value the code holds, not that the program uses it. When a value depends on a build option or on a file that was not found, no value is given and the reason is shown.',
      }),
      sec('units', 'Units', 'A plain number, such as a MATLAB variable, is read in the unit you state for it. State the unit when your script works in millimetres; otherwise the value is wrong by that factor.'),
      sec('permission', 'Permissions', 'A project can never start a program or change a file by itself. You allow each file on this computer, for reading or for reading and changing.', { warning: 'Allowing a MATLAB or Octave file means running a program with your rights. Allow only files you trust. Keep a backup of designs that ADIA may change.' }),
      sec('missing', 'When there is no value', 'ADIA never invents one. The verdict is undetermined and the reason is shown: not allowed, tool not found, file missing, unsaved changes, no material, or an error in the tool.'),
      sec('tested', 'What has been tried', 'With real SolidWorks: reading the mass of one part and following its changes. Assemblies, configurations and writing were tested against a stand-in only, and Simulink models not at all. CATIA V5 and Altium were tested against a stand-in only, never with the real programs. Check the first values against the tool itself.'),
    ], ['sysml-v2-verify', 'sysml-v2'], ['src/features/sysmlv2/design/DesignDialog.tsx', 'src/features/sysmlv2/design/ParametersPanel.tsx', 'docs/sysmlv2/TOOLS.md']),

  'sysml-v2-libraries': page('Reuse Packages as Libraries', V2, 'How To',
    'Save a package with a version, use it in other models and import the standard libraries.',
    [
      sec('save', 'Save a package as a library', 'A library is a package that other projects can use.', { steps: ['Right-click the package and choose **Save as library…**.', 'Give a version and a description, then choose **Save**.'], note: 'Nothing is saved when the package refers to something outside it. The message says what; move it into the package or into a library of its own.' }),
      sec('use', 'Use a library', 'On the **Libraries** tab choose **Use** under **My libraries**. The model holds a copy of that version, so it opens on any computer. **Update** appears when there is a newer one. **Remove** first tells you what the model would lose.'),
      sec('choose', 'Choose a definition from a library', 'Select an element and choose **Choose** beside **Defined by** in the properties. The list has one group for each library, with what is inside it. The dialog of a new element has the same list.', {
        table: table(['Group', 'Holds'], [
          ['A package of the model', 'Your own definitions'],
          ['A library you use, with its version', 'The definitions of that library'],
          ['An imported standard library, such as ISQ', 'Its definitions, in sections such as ISQBase and ISQMechanics'],
          ['Basic types', 'Real, Integer, Boolean, String and others, for attributes'],
          ['A library with **Use in this model**', 'A library kept on this computer that the model does not use yet'],
        ]),
        note: 'Only definitions that fit the element are offered. Type to search; standard libraries that are not imported are searched too. The name is written short where its library is imported, otherwise in full.',
      }),
      sec('change', 'Change a library', 'Choose **Open for editing**, change it and save it with a new version. Models keep the old version until you update them.'),
      sec('share', 'Share with your team', 'Your libraries are `.kpar` files in one folder. **Change folder…** can point to a shared drive. **Export** and **Import a file…** exchange single files; `.sysml` and `.kerml` files can be imported too.'),
      sec('standard', 'Standard libraries', 'Search by name or content, for example "watt hour". Pick a package under **Import into** and choose **Import into model**. ADIA adds the import statement:', { code: 'private import SI::*;' }),
    ], ['sysml-v2', 'sysml-v2-get-started'], ['src/features/sysmlv2/libraries/LibrariesPanel.tsx', 'docs/sysmlv2/LIBRARIES-GUIDE.md']),

  'sysml-v2-report': page('Generate a SysML v2 Report', V2, 'How To',
    'Make a report that is led by views and viewpoints, or one of the requirements alone.',
    [
      sec('steps', 'Steps', 'Make the report from the open project.', { steps: ['Run the verification, so that the report has current verdicts.', 'Choose **Report** in the toolbar.', 'Choose the contents and **Generate**.', 'Save the preview as HTML or Word.'] }),
      sec('contents', 'Contents', 'Each report has these parts.', {
        table: table(['Choice', 'Holds'], [
          ['Full model', 'Summary, views and viewpoints, a chapter for each viewpoint, requirements, structure, behavior, analysis, verification, open points and an appendix'],
          ['By viewpoint', 'The chosen views and only what they expose'],
          ['Requirements', 'Diagrams, a requirement table, figures of the requirements alone and with their assigned elements, requirements by element, specifications and verification. It can be limited to chosen views'],
        ]),
      }),
      sec('views', 'Views and viewpoints', 'A viewpoint says who wants to know what. A view answers it: it satisfies the viewpoint and exposes elements. The report says what is missing: a viewpoint without a view, or a view without a viewpoint.', { code: SYSML_V2_VIEW_EXAMPLE }),
      sec('navigate', 'Read the report', 'A symbol in a figure and a name in the text lead to the specification of the element. Move with Back, Forward, Contents and Top, or with Alt+Left and Alt+Right.'),
      sec('limits', 'Limitations', 'Text that is typed but not applied is not in the report. A filter that reads a value of a mark is printed but not applied to the figure; the view says so. Geometry, Grid and Browser views are tables.'),
    ], ['sysml-v2-verify', 'reports-guide'], ['src/features/sysmlv2/report/SysmlV2ReportDialog.tsx', 'docs/sysmlv2/REPORT.md']),

  'sysml-v2-versions': page('Versions, Branches and the API', V2, 'How To',
    'Keep the history of a model in its project file and let other tools read it.',
    [
      sec('history', 'Keep versions', 'ADIA keeps versions inside the project.', { steps: ['Open **Configuration** and choose **Create repository**.', 'After a change, write a message and choose **Commit**.', 'Use **Branch and tag** for a variant, **Compare** to see the differences and **Restore** to go back.'], note: 'The history is saved inside the project file.' }),
      sec('merge', 'Merge', 'A merge without conflicts makes a new version. A merge with conflicts lists them and changes nothing. Edit the model on one branch until it agrees with the other, commit and merge again.'),
      sec('api', 'Read the model from another tool', 'Switch on **External access to the API** in Configuration. ADIA shows an address and a token, once. Programs on this computer can then read committed versions through paths of the OMG Systems Modeling API.', {
        code: 'curl -s -H "Authorization: Bearer $T" $BASE/projects\ncurl -s -H "Authorization: Bearer $T" $BASE/projects/$P/commits\ncurl -s -H "Authorization: Bearer $T" "$BASE/projects/$P/commits/$C/elements?page%5Bsize%5D=100"',
        warning: 'The token opens all repository projects of this user. Treat it like a password.',
      }),
      sec('limits', 'Limitations', 'Access is off by default, only for this computer, and read-only unless you change it. Other tools cannot create commits. The interface has not been conformance tested and is not certified by the OMG.'),
    ], ['sysml-v2', 'project-files'], ['src/features/sysmlv2/ui/panels/CmPanel.tsx', 'docs/sysmlv2/API.md']),
};
