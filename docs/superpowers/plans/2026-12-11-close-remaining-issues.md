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

| Step | Status | Commit |
|------|--------|--------|
| W2 unit failures (B1–B5, `npm run test:node`) | done | da975df2 |
| W1 e2e triage (26 of 34 outdated / harness; briefs B1–B6 in 2026-12-11-w1-e2e-triage.md) | done | a81e2e36 |
| W3 / W4 / W6 Cameo differences, IBD gaps, benchmark decisions | done | ee0b3744 |
| W1 app bugs B1–B6 | done | 25ac7482 |
| W5a Activity diagrams | done | b90c88de |
| W5b State machines (triggers, regions, pseudostates, Block context) | done | 50cb5aa6 |
| Parametrics: Clause 10 rules and parametric diagram canvas | done | dc05ebd9 |
| MR_PLD_ECU: 8 interface lines → flow properties, in the app, app Save | done | 77808eb2 |
| Haiku full regression; 9 e2e failures fixed (IBD open zoom, help id, outdated specs) | done | 5b0e9958 |
| Opus in-app verification of the user projects; 6 defects fixed (legacy load, per-diagram zoom, IBD fit on every open path, use case subject on create, duplicate free-text lines, value-box placement) | done | this commit |

### Open, for the user

- MR_PLD_ECU `CAN_Port` rx / tx stay text: converting them makes item flow `c_can` an error (it conveys the whole
  CAN_Port and runs FR_DriveController → ECU). Needs a modelling decision on `c_can`'s conveyed type and sender.
- 13 MR_PLD_ECU lines (nested ports with pin lists, conjugations, multiplicities) cannot be expressed in ADIA.
- `inductance_heater.adia` now loads; four duplicate names (HW, SW, DRIVERS, "Glass-Ceramic Top Panel") are renamed
  `"<name> (<id>)"` in memory with a `LEGACY_DUPLICATE_NAME_RENAMED` warning; the file is unchanged until saved.
- Known limits: state machine pseudostates are created from the tree only; the canvas shows the first region of an
  orthogonal state; triggers do not reach generated C (Validate warns); a ConstraintBlock-context parametric diagram
  shows a notice only; per-diagram zoom is kept for the session, not saved.
- CLAUDE.md still says "ADIA has no parametric canvas"; it now has one.
