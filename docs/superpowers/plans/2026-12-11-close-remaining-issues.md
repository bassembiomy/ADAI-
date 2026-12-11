# Close the remaining issues — Cameo / CATIA Magic as the benchmark

## Request

The user (2026-12-11): "close all those remaining issues and use opus for planning and testing and sonnet and haiku as
executors and cameo and catia magic are our benchmark".

The remaining issues are the ones listed after the final review (`2026-12-10-sysml-final-review.md`) and the IBD
features (`2026-12-11-ibd-value-ends-flow-properties.md`).

## Workstreams

| Id | Issue | Opus step | Then |
|----|-------|-----------|------|
| W1 | 34 SysML e2e tests fail before and after the review | Run each, classify: outdated test (UI changed on purpose) / app bug / harness or timing; root cause per test | Sonnet fixes app bugs; outdated tests are rewritten by Opus to test the current Cameo-conformant behaviour |
| W2 | Unit failures outside SysML: help coverage, HIL, OPM, state machine generator, script / project-file `.cjs` files that exit on load | Classify: environment (missing compiler, node-only script run by vitest) / outdated expectation / real bug | Sonnet fixes; environment cases get the correct runner or a documented skip condition that checks the real prerequisite, never a blind skip |
| W3 | Cameo differences: Use Case diagram owned by a Block refused; one subject per use case (UML 0..*); mutual composition with an optional end refused; InterfaceBlock labelled «interface» (Cameo «interfaceBlock»); no Binding Connector tool | Acceptance tests | Sonnet |
| W4 | IBD gaps: value-property boxes of nested parts only with "Nested parts" on; connectors following a dragged value box untested in a browser; large IBDs not fitted to the view | Acceptance tests (unit + e2e) | Sonnet |
| W5 | Not yet reviewed: activity diagrams, state machines, parametric | Review suite against SysML 1.6 / UML 2.5 and Cameo, as for the other diagrams | Sonnet per defect group |
| W6 | Decisions, settled by the benchmark (below) | Acceptance tests | Sonnet; the MR_PLD_ECU conversion is done in the app and saved with the app's Save |

## W6 decisions (Cameo / CATIA Magic behaviour)

- Item flows conveying an InterfaceBlock are checked like any other conveyed classifier: an InterfaceBlock is a Block
  and may type a flow property (SysML 1.6 §9.3.2.7). No matching flow property → the same error / warning rule as F2.
- The free-text interface lines of `MR_PLD_ECU.adia` of the form `<in|out|inout> <name> : <Type>` whose type exists in
  the model become real flow properties, created with the app's own commands and saved with the app's Save. Lines that
  ADIA cannot express (nested ports with pin lists, e.g. `in port KL30 : ~PowerPort (X1-5, X1-6)`) stay as text and are
  reported, per CLAUDE.md.
- Double-click on a Block that owns no IBD does not create a diagram (Cameo opens the element's Specification). It
  selects the Block and opens its properties panel; an IBD is created explicitly (the existing "New IBD" action, or
  the chooser's "Create IBD").
- Namespace fields rewritten on the next save: derived data, no action.

## Order

Opus W1–W6 analysis and acceptance run in parallel (no production edits). Sonnet fix groups run one after another
because App.tsx and the gateway are shared. Haiku runs the full unit suite and all e2e before / after. Opus verifies in
the running app on the user's projects.

## Status

| Step | Status |
|------|--------|
| Analysis and acceptance (Opus) | running |
| Fixes (Sonnet) | open |
| Regression (Haiku) | open |
| Verification (Opus) | open |
