# Remaining Stateflow features: semantics, C code and UI

Branch `automative`. Asked by the user on 2026-12-25: a plan for the Stateflow features ADIA does not have, with code
generation for each, as safe and effective as MATLAB, with no effect on the rest of the program and a professional UI.
**Status: approved by the user on 2026-12-25 ("start"); order as in section 3.** Fixed point (WP-7) is required.
Reference runs in real Stateflow: see section 6.
Opus plans, writes the acceptance tests and verifies; Sonnet and Haiku execute and may not edit the acceptance tests.

## 1. Rules for every work package

1. **Nothing changes for a chart that does not use the feature.** Generated files byte-identical (sha256 golden,
   `smEventTriggers.triggerless-golden.json` + C snapshot), same simulation, same saved project file. New model fields are
   optional and absent by default; nothing is written to a project when it is only opened and saved.
2. **One definition.** Parser -> semantic model -> interpreter and C generator. No feature exists only in the simulation or
   only in the C code. Until all of them support it, the validator refuses it with a clear error; it is never ignored.
3. **Safe C.** No heap, no recursion (MISRA C:2012 17.2), every loop bounded, one return, no cppcheck MISRA mandatory or
   required finding, no deviation. A run-time violation latches a named `SM_ERR_*` and enters the fault reaction.
4. **Old ADIA versions.** `requiredFeatures` is stored only with a chart that uses a new feature; from WP-0 on ADIA refuses
   a chart that needs a feature it does not know. Versions released before WP-0 cannot do this (known limit).
5. **UI.** No new toolbar button, no moved or resized fixed control (CLAUDE.md, UI-invariance tests). New controls are in the
   existing Properties and Variables panels and the canvas context menu, the same for every project, light and dark theme.

## 2. Findings in the current code

| # | Finding | Consequence |
|---|---|---|
| N1 | `smSemanticBuilder` flattens junction paths into `SemanticTransitionRoute[]`: one combined guard per route | Correct only while guards have no side effects. Condition actions and loops need a real path evaluation (WP-2) |
| N2 | Actions are only `target = expression`; functions only `sin cos exp sqrt abs` with one argument | Needs statement kinds and an n-ary call node (WP-0) |
| N3 | Temporal logic is one integer `afterTicks` plus time triggers `after(...)` / `at(...)`, on transitions | `before`, `every`, `temporalCount` belong in the expression grammar (WP-1) |
| N4 | Variables have no scope and only scalar types | Scope, enumerations, arrays and fixed point extend `VariableDef` (WP-3, 5, 6) |
| N5 | Many consumers read the chart: AUTOSAR output, HIL, HMI runtime bundle, V-Lab, TRM simulation, SysML v2 text, reports, scope | Each work package states the result for each consumer: supported, or refused with a message |
| N6 | Transition and variable panels are inline in `App.tsx` (over 19,000 lines) | New panels are own components in `src/components/statemachine/`; existing controls are not rewritten |

## 3. Work packages, in order

### WP-0 Foundation (no visible feature)
- Expression / statement tree: n-ary calls, statement lists, type information; the old forms parse to the old nodes.
- `requiredFeatures` and the refusal in rule 4; a table feature x consumer checked by a test (N5).
- Random chart comparison (simulation against compiled C with UBSan) becomes a repository test with fixed seeds and a
  switch per feature. Generated unit tests, coverage and the injected-defect check cover new statement kinds.
- Done when: goldens byte-identical, all suites green, random comparison of 300 accepted charts without a difference.

### WP-1 Temporal operators and queries
`before(n,U)`, `every(n,U)`, `temporalCount(U)`, `elapsed(sec)`, `after(n,U)` inside expressions (the state forms
`on after(..):` / `on every(..):` come with the "On event" list of WP-6); U = `tick`, `msec`, `sec`. `in(State)`, `hasChanged(x)`, `hasChangedFrom`,
`hasChangedTo`. Functions `min max floor ceil round pow atan2 tan log`.
- C: the existing state timer; a saturating tick counter only for a state that needs one. `every` never divides by zero.
- Refused: a time that is not a whole number of ticks, a time above the counter range, a temporal operator without a state.
- UI: Trigger Logic gets the same list with Before and Every, and a unit selector beside the number. Conditions accept the
  operators as text. Existing `after` transitions look and behave as before.

### WP-2 Condition actions and true path evaluation
`[guard]{condition action}/transition action` on every transition, junction and default path.
- Semantics: segments are tried in order; `{}` runs as soon as its segment is true, before the destination is known, and is
  **not** undone when the path fails further on and the next segment is tried. `/` runs only for a complete path, after
  the exit actions and before the entry actions.
- A chart with condition actions uses the new evaluation; every other chart keeps the present code (rule 1).
- Junction loops: a run-time iteration limit latches `SM_ERR_FLOW_LIMIT` in simulation and C.
- C: static functions of nested `if`, single exit, no `goto`.
- UI: a "Condition action" field between Condition and Action, each with a one-line hint of when it runs. Label on the canvas
  in Stateflow notation. No warning when a condition action writes a variable of a guard: counted loops always do.
- A junction without outgoing transitions ends the evaluation without a state change and without trying other transitions.

### WP-3 Data scope and enumerations
Scope Local (default), Input, Output, Constant, Parameter; unit and description; range check. Enumeration types.
- C: constants `const`, parameters in one `const` calibration structure, inputs read only for the chart, enumerations as
  `typedef enum` with an explicit value for each literal and a checked conversion at the inputs.
- Refused: a write to Input, Constant or Parameter; arithmetic on enumerations; duplicate values.
- UI: Variables panel gets fixed tabs **Data | Types | Functions**. In a data row scope and type stay visible; the rest is in
  an expandable detail, so a long list stays compact.

### WP-4 Graphical functions and truth tables
- Graphical function: name, typed inputs and one output, a flow chart of junctions (WP-2 evaluation), no states.
- Truth table: conditions x decisions (T / F / -), an action per decision. Checked for missing and overlapping decisions.
- C: one static function each, inputs by value; call graph checked to have no cycle. Truth table as an if / else-if chain with
  a final `else`, one traceable branch per decision, so MC/DC and requirement links work per column.
- UI: created in the Functions tab or the canvas context menu; opens in its own workspace tab like an X-Bridges state.
  Truth table editor: keyboard grid, live check of missing / overlapping decisions, conversion to CSV for reviews.

### WP-5 Arrays
Fixed size, 1-D and 2-D, element read and write, whole-array assignment, `for` pattern in graphical functions.
- C: every index is checked unless it is proven in range; out of range latches `SM_ERR_INDEX`. No variable-length array.
- UI: size field in the data detail, initial value grid, element selection in the scope.

### WP-6 Events: state event actions and `send`
- `on Event:` actions in states; `send(event, State)` to a parallel sibling.
- **Safety restriction, deliberate difference:** Stateflow runs a local broadcast at once and re-entrantly, which gives
  recursive C code. ADIA accepts only sends whose static call graph has no cycle and whose receiver cannot leave the
  sender's state; the others are refused with the path that would recurse. Undirected broadcast is not offered.
- UI: `entry / during / exit` stay; an "On event" list is added below them with an event selector.

### WP-7 Fixed point
`fixdt(sign, word, fraction)`, binary scaling only, 8 / 16 / 32 bit.
- C: integer code with a 64-bit intermediate, floor rounding as in the R2026b run (division: truncated quotient of the stored
  integers), saturation or fault as today; helper
  functions, no implementation-defined shift of negative numbers.
- Oracle: exact rational arithmetic in the test, never the ADIA code. Last, because every operator is affected.

### WP-8 Release
Full certification run on charts with all features, MATLAB comparison, Help chapters with a worked example per feature, SysML
v2 text and reports, "Known limits" updated, a sample chart per feature.

## 4. Acceptance of each work package

| Check | Requirement |
|---|---|
| Hand-written semantics tests | Expected traces written from the Stateflow documentation, not from ADIA |
| Simulation = compiled C | 300 accepted random charts using the feature, UBSan on, no difference |
| Real Stateflow | The reference script has a chart for the rule and the user's run agrees; a rule that was not run is listed as open |
| MISRA | No mandatory / required finding, no deviation; C90, C99 and C11 strict builds |
| Generated unit tests | 100 % statement and branch or named justification; CV-4 injected defects all detected |
| No side effect | sha256 golden and C snapshot byte-identical; stateMachine, codegen, HIL, X-Bridges, TRM, SysML suites green |
| **In the real app** | Browser test per feature: edit, save, reopen, simulate, Generate C/H opens its dialog; UI-invariance; both themes |

The browser test is mandatory before a push: on 2026-12-25 all unit tests passed while Generate C/H was blocked in the app.

Each work package is its own commit series and can be reverted alone. A package that fails its table is not enabled.

## 5. Not planned
MATLAB functions, Simulink functions and `ml.` calls (need the MATLAB language), custom C calls (cannot be simulated or proven),
atomic subcharts, variable-size data, undirected or recursive broadcasts, Moore / Mealy chart types, continuous-time charts.

## 6. Decisions of the user
1. Approve the order WP-0 -> WP-1 -> WP-2 -> WP-3 -> WP-4 -> WP-5 -> WP-6 -> WP-7 -> WP-8 (recommended: temporal operators and
   condition actions are the most used, and functions depend on WP-2).
2. MATLAB: the user runs `scripts/matlab/adia_stateflow_reference.m` in MATLAB Online (R2026b with Simulink, Stateflow and
   Fixed-Point Designer). First run 2026-12-25: `docs/state-machine/stateflow-reference-R2026b.md`. A last run after WP-7.
3. WP-7 fixed point: **required** (user, 2026-12-25).

## Log
- 2026-12-25 plan written.
- 2026-12-25 approved. Acceptance tests of WP-0 and WP-1 written: `smFeatures`, `smRandomCharts`, `stateflowTemporal`
  (`src/utils/stateMachine/*.acceptance.test.ts`), `tests/e2e/stateflow-features.spec.ts`, kit `smChartTestKit.ts`.
- Finding (WP-0): for some hierarchies `sm_core.c` keeps static functions nothing calls; `-Werror` builds fail.
- 2026-12-25 **WP-0 and WP-1 done.** Generated unit tests reach the coverage gate and detect every injected defect on the chart
  with all new operators. 300 random charts with faulting arithmetic and NaN / infinite inputs agree in simulation and C.
- Found in review and corrected before the push: a non-finite input must latch the arithmetic fault (TP-10).
- Older charts copied NaN in C with `y = x` (double/single) while the simulation faulted. The user approved the correction for
  every chart (2026-12-25): `stateflowNonFinite`. No golden or snapshot changed.
- 2026-12-25 **WP-2 done.** Condition actions, true path evaluation, counted loops. `SM_FLOW_LIMIT` is 1000 segments on a loop; a
  chart that must remember its path over a loop uses about 1 KB of C stack for it (noted for small ECUs).
- Acceptance tests of WP-3 to WP-7 are written; each is added to the repository when its package starts.
- 2026-12-26 **WP-3 done.** Scope, unit, description, range, enumerations; Variables panel with the tabs Data | Types and no
  horizontal overflow. The range check runs in simulation and C (Stateflow checks only in simulation). HIL, X-Bridges and AUTOSAR
  mappings of enumerations and calibration data are refused with a message. Open: the scope shows an enumeration as its number.
- 2026-12-26 **WP-4 done.** Graphical functions and truth tables, tab Functions, one workspace tab per function. A function writes
  only its own output and locals (stricter than Stateflow). Open: function tabs are not restored after reopening a project; SysML v2
  text omits functions; the safety manual text still lists supported features as unsupported (WP-8).
- 2026-12-26 **WP-5 done.** Arrays with 1 or 2 dimensions, at most 1024 elements, checked index, grid of initial values. Random charts
  now also use arrays, functions, truth tables, ranges and enumerations with faults. IO mappings of arrays are refused.
- Known before this plan and not caused by it: `smAnalysisEngine.test.ts` "race conditions and timer overflows" fails (also on
  `6617835a`); CI does not run it.
- 2026-12-26 **WP-6 done.** Event actions of states and `send(Event, State)`. A send runs its receiver at once, also from an exit
  action in the fault reaction. Refused: cycles, receivers that a transition can leave, receivers that do not use the event. AUTOSAR
  refuses both features. An event that is only sent inside the chart still appears as an external input.
- 2026-12-26 **WP-7 done.** Fixed point: `fractionLength` 1..31 on integers of 8, 16 or 32 bit, `int64_t` arithmetic in C, exact
  arithmetic in the simulation, stores rounded down. Refused: expressions that may need more than 64 bits, `%`, int64 data, mappings
  to HIL and X-Bridges, AUTOSAR. FP-6 compares random expressions, `smRandomCharts` has two groups with fixed point.
- Found in review by the random charts and corrected before the push: C stored the result of a function call that had faulted.
- 2026-12-26 **WP-8 done.** The safety manual lists what is really unsupported (hash of `certification_workproducts.md` alone
  re-baselined for older charts; all code hashes unchanged). Help has a worked example per feature. `samples/stateflow/` holds one
  project per feature, written by the app's Save (`scripts/make_stateflow_samples.mjs`). SysML v2 text and the system report show
  chart data, enumerations and functions of charts that use them. `smRandomCharts` also exports charts with all features.
- 2026-12-26 the user approved the WP-8 re-baseline of `smEventTriggers.triggerless-golden.json` (102 of 5892 hashes, all of
  `verification/certification_workproducts.md`, whose list of unsupported features was wrong; no code hash changed).
- Found in WP-8 and corrected: Validate reported a syntax error for `elapsed(sec)` and `every(n, tick)`; a MISRA 10.8 finding in the
  index of a chart with arrays and fixed point.
- 2026-12-26 **the user ran the MATLAB script in R2026b: 57 charts, 53 same, 0 different, 4 for information** (their values equal ADIA's,
  tests FP-1 and DS-3). No finding. Details: `docs/state-machine/stateflow-reference-R2026b.md`, "Second run".
- 2026-12-26 **Engine corrected from the second MATLAB run of the 500-state chart:** fixed-point operations have the 32-bit types of
  Stateflow (replaces the exact arithmetic of WP-7 and its 64-bit refusal); a tick trigger is not true while a sent event is
  handled. Details in `docs/state-machine/stateflow-reference-R2026b.md`.
- **WP-0 to WP-8 are complete; nothing is open in this plan.**

### Known limits
- Not supported: see "Not planned", arrays of enumerations, enumerations or arrays as function inputs, outputs and locals.
- AUTOSAR refuses event actions, `send`, arrays and fixed point; HIL and X-Bridges mappings refuse arrays, enumerations, constants,
  parameters and fixed point. HMI components cannot write an array.
- Function tabs are not reopened with a project. The scope shows an enumeration as its number. Renaming a repository signal does not
  change event actions; renaming a state changes `send()` but not `in()`.
- SysML v2: transition order has no counterpart, so the model check warns about transitions of one state without exclusive guards;
  the SysML v2 report does not show chart content.
- Controls of the function editors are not in the live-UI help coverage.

### Design decisions of WP-0 / WP-1
- Expression nodes keep their shape: `call.argument` stays and further arguments go to an optional `extraArguments`; the
  model hash covers the tree, so a new shape would change the C of every existing chart.
- New nodes: `temporal` (operator, whole ticks or ms), `stateActive` (state id), `changed` (variable, from, to).
  A word is an operator only when `(` follows; as a variable name it keeps its meaning.
- `every` has its own phase counter per state and period (0 on entry, wraps at n). The state timer saturates after 49 days, so
  a remainder of it would stop or repeat. It is true only in a tick wake-up.
- Change detection keeps two samples per watched variable: start of the previous and of the current wake-up; equal after init.
- `round` rounds halves away from zero (C99 `round`), not like JavaScript. C90 has no `round`: own helper.
- `requiredFeatures` is computed when the project is saved, absent for charts without new features.
- Charts with new operators: fault tests nothing can reach are removed from the C (`smCSettledFaultTests.ts`); the faulting
  random charts are the independent check that no needed test is removed. Float variables are never assumed finite.
