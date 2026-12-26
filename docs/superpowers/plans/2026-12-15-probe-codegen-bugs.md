# State machine C/H code generation: probe bugs P1–P3 (and decision on item 4)

Date: 2026-12-15 · Branch: `automative` · Baseline commit: `4622359` ("Release gate acceptance tests (MPG-1..9)")
Source: the user's bug report on `SM_CodeGen_Probe.adia` (items 1–4). The probe is the user's own model, built with the
app's UI; it is now a test fixture: `src/utils/stateMachine/__fixtures__/SM_CodeGen_Probe.adia`.
Owner of plan and acceptance tests: Opus (planner). Executors: Sonnet (P2, P3) / Haiku (P1, regression runs).

**Executors must not edit:** the three acceptance test files below, `src/utils/stateMachine/probeCodegenTestkit.ts`,
`src/utils/stateMachine/__fixtures__/SM_CodeGen_Probe.adia`, `MR_PLD_ECU.adia`, the triggerless golden
(`__fixtures__/smEventTriggers.triggerless-golden.json`) and `src/utils/__snapshots__/stateMachineCodeGenerator.golden.test.ts.snap`.
Golden fixtures are re-baselined **only by Opus** after reviewing the diff.

## Decision on item 4 (history on border entry) — user, 2026-12-15

Keep the current Stateflow-like behaviour: entering a state that owns a history pseudostate (H or H*) **through its
border** resumes history, in the simulator and in the generated C. This is the user's deliberate choice and is
deliberately unlike UML 2.5.1 / SysML v1.6 / Cameo, where only a transition that targets the history pseudostate
resumes it and a border entry goes to the default initial state. Do not change it. It is pinned by a GREEN regression
test (`probeCodegenParity.acceptance.test.ts`, "Item 4"): on the probe, after GoProbe, StepA, Hold, 40 ticks
(`at(300 ms)` moves NF_Hold_1 → NF_Hold_2), Resume, then `pauseRun` (border of NF_Hold) the active leaf is NF_Hold_2,
in both the simulator and the generated C.

## Acceptance tests (red at baseline)

| File | Covers | At baseline |
|---|---|---|
| `src/utils/stateMachine/smGeneratedCodeAudit.acceptance.test.ts` | P1 | 1 green (precondition), 4 red |
| `src/utils/stateMachine/probeCodegenParity.acceptance.test.ts` | P2 + item 4 | 2 red (P2), 1 green (item 4 pin) |
| `src/utils/stateMachine/smGeneratedUnitTests.acceptance.test.ts` | P3 | 5 green (suite compiles+passes ×2, TRUE/FALSE per transition ×2, corpus N/A baseline), 10 red |

Shared support: `src/utils/stateMachine/probeCodegenTestkit.ts` (loads `.adia` as Generate C/H sees it, writes the
package, runs gcc harness vs `createAppSimulationSession`, builds/runs `tests/`).

## P1 — Generate C/H audit flags only the real dangling-target marker (Haiku)

Bug: `src/App.tsx` `generateCode` (≈13282–13286) fails generation for any `#error` in any file; the X-Bridges float32
guard (`#if FLT_EVAL_METHOD != 0` / `#error ...`, `xbCGenerator.ts` FLOAT32_GUARD) is legitimate.
Real marker: `#error "Dangling transition target detected in generated code"` (`src/utils/stateMachineCodeGenerator.ts` ≈1783).

Brief:
- New pure helper `src/utils/stateMachine/smGeneratedCodeAudit.ts`:
  `export const auditGeneratedFiles = (files: readonly { name: string; content: string }[]): string[]` returning
  `Dangling transition target in <file name>` for each file containing the marker text
  `Dangling transition target detected in generated code`, nothing else.
- `App.tsx` `generateCode` calls `auditGeneratedFiles(files)` and pushes its results into `auditErrors` (replacing the
  `f.content.includes('#error')` loop). No UI change.

Acceptance: `npx vitest run src/utils/stateMachine/smGeneratedCodeAudit.acceptance.test.ts` → 5/5.
Regression: `npx tsc --noEmit -p .` (or the repo's usual tsc), and the UI-invariance tests
`npx vitest run src/utils/stateMachine/massProductionGate.acceptance.test.ts`.

## P2 — Outport of a direct-feedthrough block reads this step's output (Sonnet)

Bug: `src/utils/stateMachine/xbCGenerator.ts` ≈4958: `renderDirectEvaluation` (which includes the Outport copies to
state-machine variables) is emitted before the stateful direct-feedthrough block outputs (≈4959–4985, e.g.
`PID_BASIC` with `directFeedthrough: true`). On the first step after entering `State_6_copy` the C has
`xb10_pid_output = 0`, the simulator 100 (86 mismatches in 1300 ticks, all `xb10_pid_output`).

Brief: schedule the stateful direct-feedthrough outputs in execution order together with the direct evaluation
(or emit Outport copies / any consumer of such an output after the block's output on its sample hit), exactly as the
interpreter (`smInterpreter` X-Bridges step) orders them. Keep transactional snapshot / fault rollback semantics.
Do not change the simulator. No change for models without stateful direct-feedthrough blocks feeding direct blocks
(golden must stay byte-identical except charts that contain such a path — report which, Opus re-baselines).

Acceptance: `npx vitest run src/utils/stateMachine/probeCodegenParity.acceptance.test.ts` → 3/3 (probe 1300 ticks:
0 state, 0 variable mismatches; minimal Idle → Ctrl[Inport → PID_BASIC → Outport] same-step output equal to the
simulator; item 4 pin stays green).
Regression: `npx vitest run src/utils/stateMachine/xbTriParity.test.ts src/utils/stateMachine/xbCodeParity.test.ts src/utils/stateMachine/xbCodeParityB.test.ts src/utils/stateMachine/xbStateMachineAlignment.test.ts src/utils/stateMachine/xbSimEmbeddedParity.test.ts src/utils/stateMachine/xbParityFindings.test.ts`
(baseline: xbTri/xbCode/xbStateMachineAlignment 1457/1457 green), `npm run test:xbridges`,
`npx vitest run src/utils/stateMachine/smEventTriggers.acceptance.test.ts src/utils/stateMachineCodeGenerator.golden.test.ts`.

## P3 — Generated unit tests drive each case's own guard / trigger / state (Sonnet)

Bug: in the generated suites most transition / action cases are `not-applicable` (probe 40/48 transition, 5/10 action;
MR_PLD_ECU 42/44, 8/16). `findTriggerVar` (`src/utils/stateMachine/smTestPlanBuilder.ts` ≈240–247) falls back to the
first bool (`p1_active`, `derate`) instead of the transition's own guard variables; `triggeredTransitionCases` only
drives sources that are the initial state; `setupPrefixFor` only fires bool guards; entry / exit action cases run
`init + step` and are never driven into / out of the state; assertion messages print variable ids (UUIDs).

Allowed not-applicable (computed with the interpreter: BFS from SM_Init over step, after/at threshold steps, dispatch
of every event and writing instance.data to satisfy each guard / change condition; probe depth 6, 568
configurations; MR_PLD depth 14, 116 configurations):
- probe: **1** — TRUE of `trans-0f8c1d10` State_P2 → State_2 `[z == 1]` (shadowed: the orthogonal State_P1 → State_2
  `[z == 1]` is evaluated first and exits the parallel state). Everything else is reachable, State_2 included (the
  report's "never active" holds only without inputs; a unit test writes `x = 1`).
- MR_PLD_ECU: **0**.

Brief (smTestPlanBuilder.ts, smCTestSuiteRenderer.ts):
- Reach the source with the interpreter search (like `setupPrefixFor`) over all the operations listed above (not only
  bool guards; also events, time thresholds, numeric comparisons from the guard AST, `&&` / `||`), for triggered and
  untriggered transitions alike; then satisfy the transition's own guard (values from its AST), dispatch its event,
  step its after/at threshold, or produce the `when()` edge.
- Never write a variable that no transition guard / change condition reads (no `findTriggerVar` fallback).
- FALSE case: same prefix, trigger absent / guard false / one tick short; only the oracle decides applicability.
- Entry / exit action cases: prefix to the state (exit: to the state, then fire an outgoing transition); the last
  operation must be the one that runs the entry (`init` for init-entered states) / exit.
- Assertion messages use `ir.variables[id].name`.
Acceptance: `npx vitest run src/utils/stateMachine/smGeneratedUnitTests.acceptance.test.ts` → 15/15, including the
mutation cases (probe `x == 1` → `x == 2`, MR_PLD `pedal > 0.0` → `pedal >= 0.0` in `production/sm_core.c`: suite fails).
Regression: `npm run test:sm:verification`, `npx vitest run src/utils/stateMachine/smEventTriggers.acceptance.test.ts src/utils/stateMachine/massProductionGate.acceptance.test.ts src/utils/stateMachineCodeGenerator.golden.test.ts`;
corpus N/A baseline **78 / 974** (37 triggerless charts, buildSemanticModel + buildSMTestManifest) must not grow
(asserted in the P3 file). Golden: only generated `tests/test_sm_*.c` and `verification/test_manifest.json` may
change; production core and AUTOSAR stay byte-identical; Opus re-baselines after review.

## Final gate (Opus)

`npx vitest run src/utils/stateMachine` full, the three acceptance files green, then Validate + Generate C/H on the
probe and MR_PLD_ECU in the unmodified app (no "Dangling transition target" dialog).

## Observation (not in scope)

`compileAndRunPackageTrace` (`smCHarness.ts` parseFrame) rejects the probe's C trace (`invalid C trace line`, expects
15 `|` segments), so the release-gate differential check cannot run on this model. The P2 test uses its own harness.

## Log

- 2026-12-15 Opus: fixture copied; acceptance tests written and run red at `4622359` (P1 4 red, P2 2 red, P3 10 red;
  item 4 pin, P3 guards and corpus baseline green; xbTri/xbCode/xbStateMachineAlignment 1457/1457 green).
  Item 4 decision recorded.
