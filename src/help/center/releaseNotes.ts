import type { HelpTopic } from '../helpTypes';
import { page, sec, table } from './page';

export const RELEASE_NOTES_PAGES: Record<string, HelpTopic> = {
  'help-center': page('Use the Help Center', 'Fundamentals', 'Get Started',
    'Find a page, open help for the control you are using, and read the page types.',
    [
      sec('find', 'Find a page', 'There are four ways to reach a page.', {
        table: table(['You want to', 'Do this'], [
          ['See all products', 'Choose **Help Center** at the top left'],
          ['Browse one product', 'Choose it, then a page in the contents on the left'],
          ['Search', 'Type in the search box. Narrow the results by product'],
          ['Ask about a control', 'Point at it or select it and press F1'],
          ['Look up a block', 'Choose **Block reference**'],
          ['Look up a SysML element', 'Choose **Element reference**'],
        ]),
      }),
      sec('types', 'Kinds of pages', 'The label under the title tells what kind of page you read.', {
        table: table(['Kind', 'Answers'], [
          ['Get Started', 'How do I make the first one?'], ['Concept', 'How does it work?'], ['How To', 'How do I do this task?'],
          ['Reference', 'What exactly does it accept and return?'], ['Example', 'Can I open a finished one?'], ['Release Notes', 'What has changed?'],
        ]),
      }),
    ], ['getting-started', 'release-notes'], ['src/components/help/HelpModal.tsx']),

  'release-notes': page('Release Notes', 'Fundamentals', 'Release Notes',
    'New features and changed behavior, by product. The newest are first.',
    [
      sec('compat', 'Changes that can affect existing models', 'Read these first when a model gives other results than before.', {
        table: table(['Date', 'Product', 'Change', 'What to do'], [
          ['2026-12-31', 'SysML v2', 'Views apply their filters', 'A view with a filter can show less than before'],
          ['2026-12-31', 'SysML v2', 'Concerns and viewpoints are no longer rows of the verification matrix', 'A concern that a verification case verifies stays'],
          ['2026-12-28', 'X-Bridges, charts, C code', 'A sum of integers of one type wraps on overflow', 'Use a wider type, or a Data Type Conversion that saturates'],
          ['2026-12-28', 'X-Bridges, charts, C code', 'NaN counts as true in logic blocks', 'Remove the source of the NaN'],
          ['2026-12-28', 'X-Bridges', '21 mistakes that ran before are errors now, among them signals of different sizes, wrong types and reversed limits', 'Correct what Problems lists'],
          ['2026-12-28', 'X-Bridges', 'A run ends when a derivative is NaN or infinite', 'Look for a division by zero in front of the named block'],
          ['2026-12-27', 'Charts', 'In a Held X-Bridges state, Step, Clock and WaveformGen follow the time of the chart', ''],
          ['2026-12-26', 'Charts', 'An X-Bridges state makes its first step in the tick in which it is entered', 'Results can be one tick earlier'],
          ['2026-12-26', 'Charts', 'A state that is entered through its parent uses its own history', ''],
          ['2026-12-26', 'Charts', 'Fixed-point operations have the types measured in Stateflow', 'Check quotients and mixed fraction lengths'],
        ]),
      }),
      sec('state-machine', 'State Machine', 'New in charts and in their simulation.', {
        table: table(['Date', 'New', 'Read'], [
          ['2026-12-26', 'A block diagram in a state can keep its values between entries (Held)', 'Block Diagrams Inside States'],
          ['2026-12-26', 'Fixed-point data', 'Fixed-Point Data'],
          ['2026-12-26', 'On event actions and `send`', 'Event Actions and Directed Send'],
          ['2026-12-26', 'Warnings for loops that Stateflow refuses', 'Condition Actions and Flow Charts'],
          ['2026-12-25', 'Arrays', 'Arrays'],
          ['2026-12-25', 'Graphical functions and truth tables', 'Graphical Functions and Truth Tables'],
          ['2026-12-25', 'Scope, ranges and enumeration types', 'Data Properties'],
          ['2026-12-25', 'Condition actions and flow charts', 'Condition Actions and Flow Charts'],
          ['2026-12-25', 'before, every, temporalCount, elapsed, in, hasChanged and more math functions', 'Temporal Logic'],
          ['2026-12-13', 'Signals, calls, changes and times as triggers, in the simulation and in C', 'Events and Triggers'],
        ]),
      }),
      sec('codegen', 'Code Generation', 'New in the generated C and its tests.', {
        table: table(['Date', 'New', 'Read'], [
          ['2027-01-01', '**Review in VS Code** opens the generated code in Visual Studio Code and keeps what you edited', 'Generate C Code from a Chart'],
          ['2026-12-27', '**Run tests** compiles and runs the generated unit tests', 'Test Generated Code on Your Computer'],
          ['2026-12-27', 'Percent, cancel, and a command for the C code only', 'Generate C Code from a Chart'],
          ['2026-12-27', 'Deep history takes far less memory: 30 instead of 80,160 bytes in a chart with 500 states', 'History Junctions'],
          ['2026-12-26', '`INTEGRATION_GUIDE.md` in every export', 'Integrate Generated Code with Your Drivers'],
          ['2026-12-25', 'Traceability matrix, MISRA report and list of certification work products', 'MISRA and Certification Evidence'],
        ]),
      }),
      sec('xbridges', 'X-Bridges', 'New in blocks, data types and checks.', {
        table: table(['Date', 'New', 'Read'], [
          ['2026-12-31', '**Search Logic** above the library lists the matching blocks of every category', 'Create and Simulate Your First Diagram'],
          ['2026-12-28', 'Messages compared with Simulink for 143 mistakes; new warnings for overflow, NaN, singular matrices and more', 'NaN, Inf and Singular Cases'],
          ['2026-12-27', 'Steps, limits and switches are followed inside each solver step, as in Simulink; ode14x corrected', 'X-Bridges for Simulink Users'],
        ]),
      }),
      sec('sysml-v2', 'SysML v2', 'New in the SysML v2 workspace.', {
        table: table(['Date', 'New', 'Read'], [
          ['2027-01-01', 'Requirements checked against the constants in C source code, followed while the engineer edits it', 'Check Requirements Against a Design'],
          ['2027-01-01', 'Requirements checked against CATIA V5 parts and assemblies and Altium boards (not yet tried with the real programs)', 'Check Requirements Against a Design'],
          ['2027-01-01', '**Problems** warns, with a repair, when a condition uses a quantity of the library (`power` of ISQ) instead of a value of the model, and when a value with a unit has a plain number type such as `Integer`', 'Verify Requirements'],
          ['2026-12-31', 'A view shows only what meets its `filter`, the filter of its view definition and the condition in the brackets of an `expose`', 'Generate a SysML v2 Report'],
          ['2026-12-31', 'The **Requirements** card of a block or a state lists what is verified with its signals and opens the verification matrix', 'Verify Requirements'],
          ['2026-12-31', 'The whole requirement loop in the text and with the mouse: conditions, **Satisfied by…**, **Verify with…**, new requirements with their inherited values, and links between them', 'Requirements and Verification'],
          ['2026-12-30', 'Quantities, values, units, truth values, functions and the signs of a condition are predicted in the text and the fields. New views and viewpoints are in the list of views on **Diagrams**', 'Write a Model as Text'],
          ['2026-12-30', 'The values of an enumeration are offered wherever one is given or compared: in the text, beside **Value**, and first in **Build**', 'Build a Model Without the Notation'],
          ['2026-12-30', 'A whole model without typing notation: every property in the panel, everything an element can own in its menu, expressions put together by choosing', 'Build a Model Without the Notation'],
          ['2026-12-29', 'Definitions chosen from a list of the libraries and what is inside them', 'Reuse Packages as Libraries'],
          ['2026-12-29', 'Text editor with a live check, zigzag lines under mistakes, and predictions', 'Write a Model as Text'],
          ['2026-12-27', 'Switch between SysML v1.6 and v2 in the toolbar', 'SysML v2 Modeling'],
          ['2026-12-25', 'Report led by views and viewpoints, and a requirements report', 'Generate a SysML v2 Report'],
          ['2026-12-24', 'Diagrams on the elements that own them; two kinds of state machine', 'Add Diagrams to Elements'],
          ['2026-12-24', 'Variables and states of a chart decide requirements', 'Verify Requirements'],
          ['2026-12-24', 'Lines formed by hand; undo for moved symbols', 'SysML v2 Modeling'],
          ['2026-12-23', 'Requirements checked against SolidWorks, MATLAB, FreeCAD and other tools', 'Check Requirements Against a Design'],
          ['2026-12-23', 'Libraries of your own and a list of the standard libraries', 'Reuse Packages as Libraries'],
          ['2026-12-23', 'Problems with reason and a repair in one click', 'SysML v2 Modeling'],
        ]),
      }),
      sec('matlab', 'Comparison with MATLAB', 'Scripts that run the same model in MATLAB and compare the values.', {
        table: table(['Date', 'New', 'Read'], [
          ['2026-12-28', '59 X-Bridges cases agree with Simulink R2026b', 'Compare ADIA with MATLAB'],
          ['2026-12-27', 'The generated C of a 500-state chart agrees with the C of Simulink Coder', 'Compare ADIA with MATLAB'],
          ['2026-12-26', 'The 500-state chart and the BLDC fan drive agree with Stateflow and Simulink', 'State Machine Examples'],
        ]),
      }),
      sec('help', 'Help', 'New in this Help Center.', { table: table(['Date', 'New', 'Read'], [['2026-12-28', 'Help Center with product pages, contents, search by product and these release notes', 'Use the Help Center']]) }),
    ], ['help-center', 'matlab-comparison', 'getting-started'], ['docs/xbridges-verification/PROGRESS-open-findings.md']),
};
