import type { HelpTopic } from './helpTypes';

export const SYSML_V2_HELP_TOPICS: Record<string, HelpTopic> = {
  'sysml-v2': {
    title: 'SysML v2 Modeling', category: 'SysML v2',
    description: 'Start a SysML v2 project, write requirements, verify them by simulation and share the model.',
    content: 'ADIA can model in SysML v1.6 or SysML v2. A SysML v2 project is checked and evaluated by ADIA\'s own Java kernel, which runs on your computer.',
    related: ['modeling-philosophy'],
    sections: [
      {
        id: 'start', title: 'Choosing the language',
        body: 'ADIA asks which SysML version to use when it starts. Tick "Remember my choice" to skip the question next time. Closing the dialog keeps SysML v1. While the project is empty and unsaved you can choose again with New ADIA Project.',
        sources: ['src/features/sysmlv2/LanguageDialog.tsx'],
      },
      {
        id: 'switch', title: 'Changing between SysML v1.6 and SysML v2',
        body: 'The SysML switch in the toolbar (v1.6 | v2) shows the other interface at any time, also in a saved project. One project holds a SysML v1.6 model and a SysML v2 model side by side: each keeps its elements, diagrams and state machines, and Save writes both into the same file. The file opens in the interface it was saved in. Switching does not convert anything: a block of the v1.6 model does not appear in the v2 model, or the other way round. State Machine, X-Bridges, V-Lab, HMI and the other ADIA modules are shared.',
        sources: ['src/features/sysmlv2/LanguageSwitch.tsx', 'src/App.tsx'],
      },
      {
        id: 'tree', title: 'The model tree',
        body: 'A SysML v2 project opens in the SysML v2 Model tab. The tree groups elements into Structure, Behavior, Requirements, Analysis, Verification, Views & Viewpoints and Digital Thread, plus Containment and Libraries. The workspace has the tabs Diagrams, Text, Problems, Parameters, Libraries, Verification Matrix, Digital Thread and Configuration.',
        sources: ['src/features/sysmlv2/ui/SysmlV2Explorer.tsx', 'src/features/sysmlv2/ui/SysmlV2Workspace.tsx'],
      },
      {
        id: 'create', title: 'Adding elements',
        body: 'Add elements in three ways. Right-click an element in the tree: the menu lists what it can contain, the usual ones first under "Common", with a search box above and Rename, Delete, Open in diagram, Go to text and Impact below. Double-click empty space on a diagram to search for an element by name; on the general view and the overview the new element is placed where you double-clicked, and a view that does not show it yet exposes it. On a diagram of an element, new elements go into that element. Or use the palette, the column left of the diagram: choose a group, search, open or close categories, or fold the palette away. KerML elements can only be created in a .kerml file.',
        sources: ['src/features/sysmlv2/ui/ElementPicker.tsx', 'src/features/sysmlv2/ui/Palette.tsx', 'src/features/sysmlv2/ui/diagrams/DiagramView.tsx'],
      },
      {
        id: 'diagrams', title: 'Diagrams of an element',
        body: 'Right-click an element in the tree or on a diagram and choose under "New diagram", or select it and use "New diagram…" above the diagram. A package or the model offers use case, activity, sequence and state machine diagrams and a state machine for simulation and code; a part or item offers these and the internal structure diagram. An occurrence offers a sequence diagram, an action an activity diagram, a state a state machine diagram, and a use case an activity, sequence or use case diagram. Double-click an element, or press Enter in the tree, to open its diagram; when it has several you choose one, and a behaviour without one lists what can be added. On a state machine diagram, drag from state to state for a transition, choose "Make initial state" in a state\'s menu and edit Accept, Guard and Effect in the properties. On an activity diagram use "Start here" and "End after this". On a sequence diagram drop parts and actors from the tree to make lifelines and drag between lifelines for a message. There are two kinds of state machine. A "State machine diagram" holds SysML states of the model, for systems engineering. A "State machine for simulation and code" is a chart of ADIA\'s state machine module, for simulation and C code; its text is written from the chart and its SysML view is read only. A part may own any number of both. Opening a state definition never links it to a chart.',
        sources: ['src/features/sysmlv2/ui/diagrams/ownedDiagrams.ts', 'src/features/sysmlv2/ui/diagrams/useDiagrams.tsx', 'src/features/sysmlv2/ui/diagrams/DiagramView.tsx'],
      },
      {
        id: 'relationships', title: 'Parts, references and relationships',
        body: 'Right-click an element in the tree or on a diagram and choose Part Usage, Ref Part Usage, Item Usage or another feature. Give it a name, the definition it is defined by and a multiplicity such as 4 or 0..1; if the model has no such definition, ADIA can create it at the same time. On the general view and the overview the usage hangs on its owner by a filled diamond (composite) or a hollow diamond (ref) and points at its definition with the "defined by" triangle. To join elements that exist, select one and choose "New relationship…" above the diagram or in its menu: the list holds only what SysML v2 allows from that element, such as own, define by, specialize, subset, connect, allocate, satisfy, verify, perform or depend, and the elements each can reach. Drawing a line between two symbols, or dropping an element of the tree on a symbol, offers the same choices. Right-click a line to delete the relationship or to change a part between composite and ref. "Parts as symbols" switches the overview between symbols and a list inside the owner; "Show related elements" adds the owner, definitions and parts of an element to the open general view.',
        sources: ['src/features/sysmlv2/ui/RelateDialog.tsx', 'src/features/sysmlv2/ui/ElementMenu.tsx', 'src/features/sysmlv2/ui/diagrams/relations.ts'],
      },
      {
        id: 'lines', title: 'Forming the lines of a diagram',
        body: 'Lines are routed automatically until you form them. Drag a segment to move it sideways; at a symbol the line slides along the border and then gets a new bend. Hold Shift while you drag to move only the half of the segment you grabbed. Drag a segment level with its neighbour to remove a bend. Click a line to see its handles: drag a round handle at an end along the border of the symbol, to another side too. An end at a port stays at the port. Drag the text of a line to move it. Right-click a line to draw it rectilinear, oblique (straight) or curved. An oblique or curved line gets a bend where you drag it; drag a bend to move it and double-click a bend, or choose "Remove all bends", to remove it. "Reset line to automatic route" gives the line back to ADIA. Escape gives up a drag. A formed line follows its symbols when you move them, and it is saved for each view in the project. Undo and Redo (Ctrl+Z, Ctrl+Y) also cover moved symbols and formed lines, one step for each drag, and open the diagram they change. The model text does not change.',
        sources: ['src/features/sysmlv2/ui/diagrams/LineEdge.tsx', 'src/features/sysmlv2/ui/diagrams/lineShape.ts'],
      },
      {
        id: 'problems', title: 'Problems and how to fix them',
        body: 'The Problems tab lists every message of the model, errors first, with the element and the place. Select a message to read why it matters and how to fix it, then use "Show in diagram" or "Go to text". Where a mistake has a clear repair, such as a misspelled name, a missing semicolon or a requirement without an id, a button says what it will change: in the alert, in the detail of a message and in the properties panel. One click changes the text, and Undo takes it back. The button is off while the model is busy or the file has text that is not applied. Messages that need your decision have no button. Filter by severity or category, search, or export the list as CSV. The count of errors and warnings above the workspace opens the tab. When a change of yours brings a new error, an alert explains it; warnings and information do not interrupt. Elements with an error or warning are marked in the tree and on diagrams. Tick "MagicGrid checks" to add the checks of the modelling method, which are information only and are saved with the project.',
        sources: ['src/features/sysmlv2/ui/panels/ProblemsPanel.tsx', 'src/features/sysmlv2/ui/Problems.tsx'],
      },
      {
        id: 'parameters', title: 'Parameters shared with a design',
        body: 'The Parameters tab says which of your values equals which value of a linked design. Choose "Link to a design…" first. Then pick one of your parameters under "Mine", one under "In the design" and a direction, and choose "Add". "design → model" reads the value from the design; "model → design" gives yours to the design, which needs a value in the model and your permission. When the design tool gives a plain number, state its unit. "New parameter…" adds an attribute to the part. "Delete" removes a pair. The list on the right shows everything the design offers.',
        sources: ['src/features/sysmlv2/design/ParametersPanel.tsx'],
      },
      {
        id: 'libraries', title: 'Libraries',
        body: 'The Libraries tab has three parts. "Used in this model" lists your libraries in this model, with Update and Remove. "My libraries" is a folder of .kpar files on this computer or a shared drive: "Save a package as library…" (also in the menu of a package in the tree) saves a package with a version, "Use" puts it into the model, "Open for editing" lets you change it and save a new version, and "Export" and "Import" exchange files with other people and tools. "Standard libraries" lists the SysML v2 libraries; search them and choose "Import into model". A used library stands under Libraries in the tree and cannot be changed there; you can still use its elements as types and in relationships. Update and Remove first tell you what the model would lose. A library that refers to something outside its package is not saved until you move that element into the package or into another library. Undo takes back Use, Update and Remove in the model; it does not change the folder.',
        sources: ['src/features/sysmlv2/libraries/LibrariesPanel.tsx', 'src/features/sysmlv2/libraries/actions.ts'],
      },
      {
        id: 'requirements', title: 'Requirements and constraints',
        body: 'A requirement has an Id, a statement (use the word "shall") and optional assume and require constraints. A constraint is an expression over attributes, such as a limit on a temperature. State a temperature on an absolute scale, such as °C_abs, °F_abs or K; °C and °F on their own are temperature differences. Edit them when you create the requirement or later in the properties panel.',
        sources: ['src/features/sysmlv2/ui/Inspector.tsx', 'src/features/sysmlv2/ui/CreateDialog.tsx'],
      },
      {
        id: 'attach', title: 'Attaching X-Bridges, V-Lab or a state machine',
        body: 'In Verification Matrix, choose "Attach to simulation…". Pick the requirement, its attribute, the tool (X-Bridges, V-Lab or ADIA State Machine), the model, the signal, the measure (final, max, min, mean or rms), the stop time and the verification case. Then choose "Run verification". For ADIA State Machine the models are the charts of state defs and those drawn in the State Machine module, and the signals are all their variables and states; a Boolean attribute takes a bool variable or a state (true while active). If the model or the simulation model changes afterwards, the result is marked stale and must be run again. X-Bridges and V-Lab runs use the model\'s solver settings, with the step refined until the measures no longer change. A step you fixed that is too coarse, because a finer step gives a different result or a scheduled switching would fall between samples, gives undetermined; the same applies to a switching too short to resolve before the stop time.',
        sources: ['src/features/sysmlv2/ui/panels/AttachWizard.tsx', 'src/features/sysmlv2/ui/panels/MatrixPanel.tsx'],
      },
      {
        id: 'design-link', title: 'Checking requirements against the real design',
        body: 'Link a part of the model to its design once, and every requirement on that part is judged on the values the design tool reports, again by itself after each change of the file or of the model. Choose "Link to a design…" in Verification Matrix, in the tree menu of a part or in its properties. Pick the tool and the file, choose "Read", and say for each attribute which value of the design it stands for. "design → model" reads the value; "model → design" gives the model\'s value to the design. Without "Let ADIA change the design" the file is only read; with it, ADIA writes those values and each requirement\'s id, text, result and measured values into the file. A value is never typed in the model. When a value cannot be read, the verdict is undetermined and the line under the toolbar says why: not allowed on this machine, tool not found, file missing, unsaved in the tool or an error, with what to do. A project cannot start a program or change a file by itself: the person at this computer allows each file. Untick "Let ADIA change the design" to take that permission back. "Remove link" marks the results ADIA wrote as no longer checked (when it may change the file) and takes back the permission for the file unless another part uses it; Undo brings the link back, and "Allow…" allows the file again. A requirement that is deleted, or no longer judged on the part, is marked the same way in the design. Add your own programs, or set where a tool is installed, in Configuration under "Design tools on this machine". BasicCAD is a web page: download the part (.cadjson) from it, choose its material there first, and link that file; ADIA loads BasicCAD in a hidden Chrome or Edge, cuts it off from the network and lets it compute mass, volume and size. After a change, download again over the same file. BasicCAD files cannot hold requirement results, and its assemblies cannot be read.',
        sources: ['src/features/sysmlv2/design/DesignDialog.tsx', 'src/features/sysmlv2/design/link.ts'],
      },
      {
        id: 'verdicts', title: 'What the verdicts mean',
        body: 'Missing information never counts as a pass. Equality between numbers allows a relative difference of 1e-12.',
        table: {
          columns: ['Verdict', 'Meaning'],
          rows: [
            ['true', 'The constraints were evaluated and hold. After a simulation this means they hold for the sampled run, not for every instant or every input; the evidence shows how short an event can be missed.'],
            ['false', 'The constraints were evaluated and do not hold.'],
            ['undetermined', 'They could not be evaluated, for example because a value is missing or a simulation did not run.'],
          ],
        },
        sources: ['sysmlv2-kernel/src/main/java/com/adia/sysmlv2/eval/Operators.java'],
      },
      {
        id: 'report', title: 'The report',
        body: 'In a SysML v2 project the Report button of the toolbar makes a report from the model text, the views and the kernel\'s results. Choose the contents and "Generate". "Full model" starts with a summary of what needs attention, then views and viewpoints, a chapter for each viewpoint, the views without one, requirements, structure, behavior, analysis, verification, open points and an appendix. "By viewpoint" holds the chosen views and only what they expose. "Requirements" holds the requirements report: the diagrams of the views, a requirement table, figures of the requirements alone and with the elements assigned to them, the requirements by element, their specifications, verification and open points. "Requirements of chosen views" limits it to what those views expose and to the requirements that an exposed element, or a part inside it, satisfies or verifies; the table says why each is there. The properties of a view, a viewpoint and a stakeholder have "Generate … report", which opens the dialog with those views chosen. In the report a symbol of a figure and a name lead to the specification; Back, Forward, Contents and Top, or Alt+Left and Alt+Right, move through what was followed. A view belongs to a viewpoint when the view, or a definition it is typed by or specializes, states "satisfy" of it, or the model states "satisfy <viewpoint> by <view>". Figures use the arrangement you saved on the diagram. The preview saves the report as HTML or Word. The verdicts are those of the Verification Matrix: PASS the checks hold, FAIL a check does not hold, UNDETERMINED it cannot be decided (the reason is given), STALE the result is older than the model, NOT VERIFIED no case verifies the requirement. Run the verification before you make the report. Text that is typed but not applied is not in the report. A filter of a view is printed but not applied to its figure, and Geometry, Grid and Browser views are tables. A text too long for its symbol is shortened in the figure and printed in full below it.',
        sources: ['src/features/sysmlv2/report/SysmlV2ReportDialog.tsx', 'src/features/sysmlv2/report/buildReport.ts'],
      },
      {
        id: 'state-def', title: 'State definitions',
        body: 'A state definition is linked to the ADIA State Machine editor when you choose "State machine for simulation and code" for it; from then on a double-click opens it there. Design, simulate and generate C code as for any ADIA state machine. It is saved with the project.',
        sources: ['src/features/sysmlv2/ui/stateMachine.ts'],
      },
      {
        id: 'versions', title: 'Versions, branches and merge',
        body: 'In Configuration you can create a repository, commit, restore an earlier commit, create and tag branches, compare and merge. A merge with conflicts lists them and changes nothing. The history is saved in the project file.',
        sources: ['src/features/sysmlv2/ui/panels/CmPanel.tsx'],
      },
      {
        id: 'api', title: 'API for external tools',
        body: 'Other tools on this computer can read the committed model through paths of the OMG Systems Modeling API. This external access is off by default. When you switch it on in Configuration it gets its own token, shown once, and is read-only unless you clear that option. It listens on this computer only.',
        sources: ['src/features/sysmlv2/client/ExternalAccessCard.tsx'],
      },
      {
        id: 'limits', title: 'Limits',
        body: 'ADIA uses its own SysML v2 kernel. It is not certified by the OMG and does not cover the whole SysML v2, KerML or API standards. Check important results with the tool your project requires.',
      },
    ],
  },
};
