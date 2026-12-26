# State machine code generation: Stateflow parity and certification readiness

Branch `automative`. Asked by the user on 2026-12-25: review the state machine code generation engine against MATLAB
(Stateflow / Embedded Coder) and make the code and its evidence ready for assessment (MISRA, ISO 26262, IEC 61508,
DO-178C, IEEE). Opus plans, writes the acceptance tests and verifies; Sonnet executes.

A certificate comes from an independent assessor for a tool version and a project. ADIA can deliver conforming code and
honest evidence; no text may say "certified" or "compliant" without a tool result.

## Findings (2026-12-25, measured on 38 charts incl. MR_PLD_A5414465340, MR_PLD_ECU, TRUCK_v2)

| # | Finding | WP |
|---|---|---|
| B1 | Overflow policy, division by zero and range checks only in the AUTOSAR output; Generate C/H had SIGFPE / undefined behaviour | A |
| B2 | Guards depend on C signedness/promotion and differ from the simulation | A |
| B3 | Accepted models whose C does not compile (`2.5U`, `%` on real, `1e+30.0`, missing `<math.h>`, `bool`/`NULL` names) | A |
| B4 | Inner transition to the active child has no exit action; to history restores a stale child | A |
| B5 | Transition across parallel siblings accepted, then latches a fault | A |
| B6 | Enabled internal transition stops the children | A |
| B7 | No enabled default path: `SM_Init` returns no error | A |
| B8 | `after` on a default path crashes the generator | A |
| B9 | `fork` / `join` / `terminate` treated as plain junctions | A |
| B10 | `after` above UINT32_MAX ms never fires | A |
| M1 | MISRA C:2012 Required: 17.2, 15.7, 16.3, 5.5, 5.6, 10.8; Advisory 15.5, 12.1, 8.7, 8.9, 2.5 | B |
| M2 | History code without a history junction, functions kept by `(void)f;`, empty action functions, no file banner | B |
| E1 | MISRA gate drops every finding (no `--enable=style`) and passes | C |
| E2 | Coverage gate passes with 0 of 0 lines | C |
| E3 | Fixed "100% Passed" standards panel (HIL), invented verification report (agent) | C |
| E4 | `modelHash` always zero; timestamp in every exported file; requirement links not passed | C |
| E5 | No MISRA Compliance:2020 documents, no traceability matrix, no certification summary, MC/DC never measured | C, D |

## Work packages

- **WP-A** behaviour: `stateflowConformance.acceptance.test.ts`, CR-4 of `certificationReadiness.acceptance.test.ts`.
- **WP-B** structure of the C: CR-1, CR-2, CR-3, CR-5.
- **WP-C** honest gates: EV-1..EV-4 of `certificationEvidence.acceptance.test.ts`.
- **WP-D** work products in the export: EV-5.
- **WP-E** generated unit tests reach the coverage targets on the corpus; gaps are justified by name.

Numeric rule: see the header of `stateflowConformance.acceptance.test.ts`.

## Log

- 2026-12-25 WP-A, WP-B, WP-C done and verified by Opus. Conformance 40/40, CR 13/13, EV-1..EV-4 11/11. About 180 random
  hierarchical charts: simulation and compiled C identical in every tick (one new defect found and fixed: a transition from
  a parallel substate to its containing state left its siblings active, SF-6). cppcheck MISRA: no finding on the corpus,
  three projects and SM250; no deviation needed. Evidence of a non-qualified checker: an assessor will ask for a qualified one.
- Real coverage of the release fixture (before WP-B): statement 64.7 %, branch 47.4 %, MC/DC 11.3 %. Open: WP-D, WP-E,
  re-baseline of the C goldens after them.
- 2026-12-25 WP-D and WP-E done and verified by Opus. Raw coverage by the generated unit tests (statement / branch / MC/DC):
  release fixture 98.1 / 95.5 / 86.7 %, MR_PLD_ECU 99.2 / 97.4 / 90.5 %. The statement and branch gaps are all in
  `SM_Validate_Mapping_Configuration` (one written justification); the open MC/DC conditions are not justified one by one.
- Mutation check (CV-4). Independent sample on MR_PLD_ECU: before, 122 of 160 injected defects detected; now 153 of 160.
  Of the 7 left, 3 are in ADIA_TESTING helpers and 4 have no effect on the behaviour of this chart.
- Found by a new random run and fixed: an inner transition whose guard is always false left an undeclared
  `sm_stay` (SF-7). After the fix 206 accepted charts run identically in simulation and C.
- C90 with X-Bridges did not compile (declarations after statements). The HIL hoisting pass is now used for the state
  machine sources too; SM250_Scenario compiles as strict C90 and its unit tests pass.
- C goldens re-baselined after review. avr-gcc tests pass. The release gate pins arm-none-eabi-gcc 10.3.1: only CI has it.
- Known limits, not implemented: condition actions, before / every / temporalCount, send, in(), arrays, enumerations, fixed
  point, graphical functions, truth tables. ADIA is not a qualified tool (ISO 26262-8, DO-330); an assessor decides.
- 2026-12-26 Verification command (`npm run verify:sm:codegen`) for the charts of a project, not only the release fixture:
  - A chart with a parallel root is accepted.
  - `smDirectedTests.ts` adds cases for the command only: wake-ups from every state with chosen data, action functions by
    themselves, faults injected through the trace sink, loops that do not advance. An export does not contain them.
  - Result: the seven Stateflow samples, inductance_heater, MR_PLD_ECU, MR_PLD_A5414465340 and TRUCK_v2 reach the statement and
    branch targets. SM250_Scenario (250 states, X-Bridges) does not: 92.3 % / 68.4 %, with 841 / 773 open gaps.
  - Two kinds of gaps are justified by proof on the chart: a test for a latched fault that nothing before it can latch
    (`settledFaultTestRows`), and an elapsed time not longer than one tick. Everything else needs a reviewed file
    (`--justifications`), which is void when the model or the quoted code changes. Justified code never counts as covered.
  - clang-tidy and cppcheck MISRA always run; `--mcdc` and `--target` add the other two. Excluded from clang-tidy, with the
    reason in `smAnalysisRunner.ts`: `bugprone-branch-clone` and the Annex K `memset_s` check.
  - `INTEGRATION_GUIDE.md` (names, data, example for the drivers) is in the export. The export golden was re-baselined at the request of
    the user: 102 entries got this file, no other hash changed. General guide in Arabic: `docs/state-machine/MCU-INTEGRATION-GUIDE.ar.md`.
