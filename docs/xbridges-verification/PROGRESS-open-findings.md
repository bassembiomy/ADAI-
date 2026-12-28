# X-Bridges open findings — progress and resume sheet

**Read this file first when you continue in a new session.** A one-page summary of what is left is in
`docs/xbridges-verification/REMAINING-WORK.md`. It is updated after every step of this work, and the
updates are committed and pushed together with the work they describe. Detailed plans:
`docs/superpowers/plans/2026-11-24-xbridges-open-findings.md` (all findings) and
**`docs/superpowers/plans/2026-11-25-xbv434-xbv439-implementation.md`** (the current one: XBV-439, then XBV-434). Finding and decision records:
`docs/xbridges-verification/ledger.json`. The human-readable report is `report.md`; regenerate it with
`npm run -s xbv:report`.

- **Branch:** work now continues on `automative` (the user's session branch); `arena/87db4611-adai` and PR #25 are
  merged into it. Acceptance commits may be pushed red; everything else only when green.
- **Last updated:** 2026-11-29. Everything except the MATLAB-dependent items (XBV-419, XBV-420, WP-15) is done; see
  the log below and REMAINING-WORK.md.

## How to run the work (roles — the user's standing instruction)

| Role | Who | Does |
| --- | --- | --- |
| Planning, acceptance, verification | **Opus** (main session) | Writes the briefs and the acceptance tests first (committed alone, failing for the right reason). Reviews every diff and re-runs the claims itself. Updates the ledger and this file. Commits and pushes. |
| Algorithm, generator, engine work | **Sonnet** — `Agent` with `subagent_type: xbv-executor`, `model: sonnet` | Implements against the committed acceptance and reports. Never commits. |
| Mechanical work and test runs | **Haiku** — `Agent` with `subagent_type: xbv-executor`, `model: haiku` | Runs the gates, does inventories and repetitive edits. Never edits during a run-only task. |
| Independent check before a merge | `xbv-verifier` (Opus) | Re-runs the acceptance and audits the diff against the brief. Returns PASS or FAIL. |

Run two executors in parallel only when they touch different files. Give each executor the exact files it may edit.

## Gates (run by Haiku; all must pass before anything merges to `automative`)

```bash
npx tsc --noEmit -p .
npm run -s test:xbridges -- --exclude '.claude/**'
npm run -s test:help -- --exclude '.claude/**'
npm run -s help:coverage
npm run -s xbv:report && git diff --exit-code docs/xbridges-verification/report.md
```

The full `test:xbridges` takes about 8–20 minutes. The two host-compile suites in `src/utils/stateMachine`
(`xbCodeParity`, `xbLongIds`) need clang and gcc.

## Merge rule

The branch holds acceptance tests that fail **on purpose** until the fix lands. Today: none (XBV-434 merged 2026-11-29). Everything else is green (full `test:xbridges` after `95fbb387`:
5543 passed, 8 failed, 56 skipped). Do not merge the branch into `automative` until these pass.


## Log 2026-11-28

- **PR #25 merged** (`20f4a62a`), author mohamedalgohary380-creator, fixes XBV-439 (D25). Review: acceptance
  `xbLoopWarmup` 20/20, 16/20 fail on the old engine; full `test:xbridges` merged with `automative`: 5563 passed, the only
  8 failures the deliberate XBV-434 targets (the C-compiling suites the author could not run pass); probes of linear,
  alternating, Newton-only, vector, coupled and warm-started loops give bit-identical results to the old engine.
  Follow-up `f12e3878`: XBV-439 resolution moved to its `fix` field; REMAINING-WORK index rows restored.
- **D26 recorded** (float32 compute rules, plan Part 2).
- **Dispatched in parallel** (disjoint files): XBV-434 WP-A1b acceptance correction (Sonnet; xbFloat32Ops /
  xbCodeParityB tests only), XBV-440 acceptance then fix (Sonnet; new test file + XbridgesEngine.ts), WP-M0 MATLAB script
  extension (Haiku; scripts/xbridges-verification/goldens and a skipped harness).
- **WP-A1b merged** (`72c870f1`): 20 xbFloat32Ops targets fail on purpose (the 8 old ones plus 6 libm `*f(` call checks,
  SumElements, Mean, LOW_PASS_FILTER, trapezoid INTEGRATOR_DISCRETE, mixed int16 + float32 Sum, the FLT_EVAL_METHOD /
  FP_CONTRACT guard); xbCodeParityB uses the D23 per-function libm bound table. D26 rule 6 added (derived constants in
  double, rounded once). Next: WP-A2 (generator) and WP-A3 (interpreter) in parallel.
- **WP-M0 merged:** `filter_single.m` (Discrete Transfer Fcn, num 1e-4 / den [1 -0.9999], 200 s; all-single vs
  all-double differ by >= 1339 ULP, asserted without MATLAB) and the division loop `y = 2/y + 1` in `far_root_loop.m`;
  harnesses `xbGoldenFilter` / `xbGoldenDivision` skip until the CSVs exist. Note for WP-M3: ADIA's DTF uses a
  controllable-form state (about 8.6e6 here); against a synthetic single golden it differs by thousands of ULP, partly
  from the realisation. Decide with the real Simulink output, not before.
- **XBV-434 WP-A3 (interpreter) done** in its worktree (`6493ab49`, not merged: merges together with WP-A2). The DTF
  acceptance was corrected to ADIA's controllable-canonical realisation (`d68844e4`). Open for A4: KALMAN_FILTER / EKF
  (matrix helpers in xbStaticMatrix.ts) not converted; compare the A2 / A3 grouping tables (derived constants: rate*dt,
  (1 + N dt), sqrt(3)); STATE_SPACE / DTF hidden state declared float64 in xbSemanticBuilder.ts:936.
- **XBV-440 fixed and merged** (verifier PASS; errors <= 5.3e-8; test tolerances tightened to 1e-6). The verifier found
  **XBV-441 (S2, older):** blocks behind a loop run in model order; acceptance `xbDownstreamOrder.test.ts` (4 red).
- **XBV-441 fixed and merged** (`32ddb759`, Kahn order on feedthrough edges for the downstream blocks; 8/8).
- **XBV-434 integration** on branch `worktree-agent-a13002582a09dbd9c`: A2 + A3 merged, groupings aligned (RATE_LIMITER
  constant, STATE_SPACE / DTF one chain and float32 hidden state), Kalman / EKF float32 algebra, D23 addendum (sinh / acosh
  2 ULP, reciprocal blocks x2). Verifier FAIL on one regression (float32 RATE_LIMITER strict compile with the inherited
  sample time); the controller's new inherited-sample-time scenario also exposed an LPF / HPF / PID interpreter-vs-C
  difference in mixed-rate models. Final fix round dispatched (Sonnet). New pre-existing findings filed: XBV-442 (S2,
  PID_BASIC forward Euler with Kd), XBV-443 (S3), XBV-444 (S4), XBV-445 (S4).
- **XBV-434 FIXED and merged** (final `a60d6234`, verifier PASS). The final round also fixed XBV-446 (S2, older: discrete
  blocks re-evaluated in forced continuous passes, float64 too). `automative` has 0 deliberate failures again. New minor
  XBV-447 (noise blocks, clang strict). Next: XBV-442 / 443 (PID_BASIC), then XBV-444 / 445 / 447, then WP-M4 close-out.
- **2026-11-29:** float32 help merged (`3ddb7966`); D27 closes XBV-445; XBV-442 / 443 / 444 / 447 fixed and merged (verifier
  PASS; PID_BASIC derivative filter now Simulink's on both embedded sides); D28 recorded; XBV-448 (S4, 'trapezoidal' accepted
  only by the embedded PID_BASIC) filed. Next: XBV-448, then WP-M4 close-out.
- **2026-11-29 close-out (WP-M4 without MATLAB):** XBV-448 fixed and merged (`10ab9034`). Open findings: XBV-419 and
  XBV-420 only, both waiting for the MATLAB goldens (WP-15 `waiting_matlab`). REMAINING-WORK.md rewritten: the only
  steps left are WP-M1 (the user's MATLAB run), WP-M2 and WP-M3 (plan Part 3).
  Final gates on `10ab9034`: `test:xbridges` 5670 passed, 0 failed, 60 skipped; `test:help` 114/114; `help:coverage`
  exit 0; `tsc` only the 2 known `xlsx` errors.

---

## Status

| Finding | Work package | Status | Evidence / commit |
| --- | --- | --- | --- |
| XBV-417 review → XBV-438 | loop fields saved, engine refuses invalid values, help corrected | **done, merged** | `32c9d606`, `3dff1cba`, `aa527663`, merge `55ed35a5` |
| XBV-434 float32 | WP-A0 inventory | done | `53b7b64f`, `docs/xbridges-verification/float32-inventory.md` (51 of 99 codegen blocks: 19 multi-op, 32 libm) |
| | WP-A1 acceptance + D23 | done (8 failing by design) | `efb349a3`, SIN case corrected to the D23 contract in `9fef3ab2` |
| | WP-A2 C generator (`float` temporaries, float libm) | **to do** | — |
| | WP-A3 interpreter (`Math.fround` between operations) | **to do** | — |
| | WP-A4 remaining multi-op blocks | to do | — |
| | WP-A5 close-out | to do | — |
| XBV-436 far loop roots | WP-B1 acceptance | done (5 failing by design) | `6852e9a0`; resolution floor for root 3.16e8 in `ec9130e9` |
| | WP-B2 lab | **done: NLEQ-ERR green 12/12 from zero, worst 613 evaluations** | `ec9130e9`, D24 revised; the first verdict ("cannot work") was a lab defect |
| | WP-B3 port NLEQ-ERR into the engine | **done** | `6b5f2875` port; verifier FAIL on loops undefined on one side → acceptance `827e80ed`, fix `95fbb387` |
| XBV-439 Gauss-Seidel pre-pass false root | WP-439a acceptance, 439b fix, 439c verify | **done — fixed, D25 recorded** | acceptance `f8b6596d`, `1d6f4d23`; fix `2fc4ed13`; verifier PASS |
| XBV-440 stale feed-forward between two loops of one cycle set (S2) | new, found by the WP-439b verifier, older than XBV-439 | open, to plan | ledger XBV-440 |
| XBV-434 float32 (WP-A1b to A5) | running in a cloud session on branch `xbv434-float32` (this PC has no gcc/clang) | in progress | — |
| | WP-B4 close-out | **done — XBV-436 fixed, D21 closed** | ledger + report; the Simulink zero-start comparison still waits for MATLAB |
| | Simulink check of the zero start | script ready, waiting for MATLAB | `06becad6`, `901670c3`: `far_root_loop.m`, `xbGoldenLoop.test.ts` |
| XBV-419 / 420 tangent touch | WP-C1 script, WP-C3 harness | done | `c96efcfa`: `tangent_touch.m`, `xbGoldenTangent.test.ts` (24 named skips) |
| | WP-C2 MATLAB run | **waiting for the user's machine** | — |
| | WP-C4 decide and close | to do after WP-C2 | — |
| Accuracy against Simulink (double) | `scripts/matlab/adia_xb_accuracy.m`, 43 cases, 80 block types | first MATLAB run 2026-12-27 (34 cases): 30 same; second (40 cases): 36 same; third (42 cases): 41 same; every cause corrected (rows below); one new case, VanDerPol_newton2, not run in MATLAB yet | `xbSimulinkAccuracy.acceptance.test.ts` |
| Step during the solver stages | Simulink evaluates the Step block (sample time 0) at every solver stage; ADIA held the value of the major step (XBV-067, XBV-164) | done 2026-12-27: canvas engine, interpreter and generated C | `xbSimulinkAccuracy.acceptance.test.ts` (values printed by Simulink), `xbStepStages.acceptance.test.ts` |
| AC_INDUCTION_MOTOR phase currents | outputs `ib` and `ic` held i_beta and -i_alpha - i_beta, not the currents of the phases b and c | done 2026-12-27 | `xbSimulinkAccuracy.acceptance.test.ts` |
| SATURATION, DEADZONE, SWITCH during the solver stages | Simulink evaluates them at every ode4 stage; ADIA held the region or side of the major step. RELAY is held in both | done 2026-12-27: canvas engine, interpreter and generated C | `xbSimulinkAccuracy.acceptance.test.ts`, `xbStepStages.acceptance.test.ts` |
| ode14x substeps | Simulink: 4, 6, 8 and 12 substeps, inputs at the start of each substep; ADIA had 1, 2, 3 and 4, inputs at the end | done 2026-12-27; orders 4 and 2 and two Newton iterations measured | `xbSimulinkAccuracy.acceptance.test.ts` |
| Time of Step, Clock and WaveformGen in a state with Held block states | Stateflow: the time of the whole simulation; ADIA went on from the last exit (Step in the C: from the entry) | done 2026-12-27: time since the start of the chart, simulation and generated C | `xbHeldTime.acceptance.test.ts` (values printed by Stateflow) |

### Commands for the user (MATLAB R2024b)

```bash
matlab -batch "run('scripts/xbridges-verification/goldens/tangent_touch.m')"
```

```bash
matlab -batch "run('scripts/xbridges-verification/goldens/far_root_loop.m')"
```

Commit the CSV and `.meta.json` files they write to `docs/xbridges-verification/goldens/`. After that, the skipped
comparison tests run by themselves.

---

## Next steps in order (with the brief each one needs)

### 1. (done) WP-B3 / WP-B4 — XBV-436 fixed. See the log.

### 2. Current plan: `docs/superpowers/plans/2026-11-25-xbv434-xbv439-implementation.md`

Follow its "Order" table. Each step's brief, its files and its acceptance are in that document. In short:

1. **XBV-439** (Part 1). 439a acceptance (Opus) → 439b diagnose and fix (Sonnet) → 439c verify (Opus verifier).
   Probe: `npx tsx scripts/xbridges-verification/xbv439Probe.ts`; today `algMaxPasses` ≥ 2 gives the false root
   y = 3e-12. The accepting branch is **not yet located**: the rate-estimate branch was ruled out by measurement.
2. **XBV-434** (Part 2).
   - **Decisions and acceptance correction:** D26 (compute type, filters, operation order, `FLT_EVAL_METHOD` /
     FP-contract, libm bounds), then A1b. A1b corrects the acceptance first: the libm sweep's 0-ULP assertion and the
     V7B-1 libm bound would fail after a correct fix, because `tanhf` is 2 ULP from `Math.tanh`.
   - **Implementation:** A2 generator ‖ A3 interpreter (two Sonnet executors in parallel, disjoint files), merged
     together after the verifier's PASS.
   - **Close-out:** A4 remaining blocks (Haiku), then A5 close-out and merge into `automative`.

### 4. After MATLAB — WP-C2 to WP-C4 and the zero-start question for XBV-436

**Tangent touch (WP-C2 to WP-C4).** Once the tangent-touch output files exist:
- **If Simulink holds the mode on a touch:** fix live to match batch. The mutant-15 test in `xbMutationGaps.test.ts`
  stays.
- **If Simulink switches on a touch:** change `crossingBlock` and event location, and rewrite the mutant-15 test.
- **In both cases:** remove "provisional" from the Relay / Dead Zone help and from the solver selector topic. That
  topic's text is in the generator `scripts/help/buildUiHelpInventory.ts`.

**Zero-start loop (XBV-436).** Once the far-root loop output files exist:
- Where Simulink also fails from zero, record that XBV-436's target is stricter than Simulink.

---

## Log (newest first)

- 2026-12-19: Windows gcc (pinned w64devkit 14.1.0) triage of the code-generation suites. Cause of the 341
  `-Wfloat-conversion` failures (xbCodeParity, xbCodeParityB, xbParityFindings, autosarSwcGenerator): no double arithmetic
  reached a float; mingw-w64 expands the type-generic `isfinite` / `isnan` / `signbit` macros to a `float` call that takes
  the `double`. The generated C now uses comparisons (`smFloatTests.ts`: `SM_isfinite(x)` = `fabs(x) <= DBL_MAX`,
  `SM_F32_*` for float; C90 output unchanged). `4294967295` in the generated timing test gets `U` (C90 with 32-bit
  `long`). Test kits read CRLF from a Windows program (probeCodegenTestkit, smSimulatorTriggerParity). Hash golden
  re-baselined after a line diff. Left for the host, not the generator: clang, clang-tidy, avr-gcc, `-lasan` / `-lubsan`,
  `/dev/null`, a POSIX shebang (MPG-7), and WaveformGen float32 near sin(k pi), where mingw-w64 `sin` (x87 `fsin`) is
  wrong in the 5th digit while V8 and the exact value agree. Run these on Linux with gcc + clang.
- **2026-12-14 inventory regenerated.** `docs/xbridges-verification/inventory.json` was stale since 2026-11-24 (block-library changes by others: new blocks such as the Robot Vacuum Learning set, plus reordering), which failed the CI step `xbv:inventory` + `git diff --exit-code`. Regenerated with `npm run -s xbv:inventory`; `xbv:report` unchanged. No engine or block change.
- **2026-11-26 XBV-439 fixed (`2fc4ed13`), D25 recorded, XBV-440 filed.**
  - **Cause:** the rate estimate at pass 1 measured q across different loop values settling (pass 0 moves p and
    s2, pass 1 moves only s by 1e-12), so q = 1e-12 was an artefact; not the q ~ 1 case.
  - **First fix FAILED verification:** a max-norm rate is fooled when the drift sits next to a value that settles or
    contracts. Acceptance extended (`1d6f4d23`, 20 cases); the rate is now measured per loop value (D25).
  - **Results:** xbLoopWarmup 20/20; xbLoopDomain, xbEngineB, xbEngine, xbWp21Engine, xbLoopOptions, xbSolversB,
    xbDiagnostics, xbWp21Blocks + motor 726/726; tsc clean; probe 6/6 not converged. Verifier PASS, 100+ adversarial
    probes old vs new, no new false root or newly unsolved case. Cost about +9 % test time on algebraicLoops +
    wp31_evReference.
  - **Machine note:** this Windows PC has no gcc/clang, so every C-compiling suite fails here for that reason only.
    XBV-434 runs in a cloud session on branch `xbv434-float32`.
  - **New XBV-440 (S2, pre-existing):** two loops in one cycle set joined by a feed-forward path outside
    cycleBlocks; the second loop is solved with a stale 0 (5/3 instead of 168.33), no diagnostic.

- **2026-11-25 merged into `automative` at the user's request** (`dbac07b2`; its tree is identical to the arena
  branch at `701f3701`).
  - **Now on `automative`:** XBV-436 fixed, the XBV-434 acceptance, the Simulink golden scripts, and the plans.
  - **Not green:** `automative` now carries the **8 failing XBV-434 acceptance tests** in `xbFloat32Ops.test.ts`.
    Everything else passed in the last full run (5543 passed at `95fbb387`). They turn green with Part 2 of the
    2026-11-25 plan.

- **2026-11-25 implementation plan written** (`2026-11-25-xbv434-xbv439-implementation.md`).
  - **XBV-439 measured:** `algMaxPasses` 0 or 1 → correct not-converged; ≥ 2 → false root 3e-12 after 3 loop
    evaluations.
  - **Hypothesis refuted:** the controller's first guess (the rate estimate fooled by q ≈ 1) was ruled out with
    numbers: the estimated error is about 1. The ledger entry XBV-439 is corrected.
  - **Probe** committed as `scripts/xbridges-verification/xbv439Probe.ts`.
  - **XBV-434 read from the code:** float32 signals are stored as `float` in C but read as `(double)` (xbCGenerator
    ~594 / ~722), so every expression runs in double. The interpreter rounds only in `writeSignal`.
  - **Two acceptance flaws found** that would fail a correct fix (the libm 0-ULP sweep, the V7B-1 tanh bound). They
    are corrected in step A1b.

- **2026-11-24 `95fbb387` + ledger: XBV-436 fixed, D21 closed.**
  - **The fix:** a one-sided finite difference restored where the central stencil is non-finite.
  - **Tests:** xbLoopDomain 6 of 6, xbEngineB 264 of 264, the related files 436 of 436. Full suite: 5543 passed,
    8 failed (XBV-434, expected).
  - **Controller's check:** the controller diffed the full verifier probe. Only the four sqrt rows changed, and all four
    are valid roots; no new false root.
  - **Open findings now:** XBV-434, XBV-419, XBV-420 and XBV-439.

- **2026-11-24 WP-B3 verifier: FAIL, rework.**
  - **Passed:** the acceptance A and B re-runs, the scope check, the timing (+3 to +5 %), and the false-root probes:
    there are no false roots in the new engine.
  - **Regression (deviation 5):** y = sqrt(y) + c from a zero start (c = −0.001, −0.0031, −0.1, −0.2) is now
    `ALGEBRAIC_LOOP_NOT_CONVERGED`. F(−h) is NaN, so the Jacobian is null and the solve stops; the old engine solved
    all four.
  - **Acceptance:** `xbLoopDomain.test.ts`, hand oracle y = w² with w² − w − c = 0. It passes 6 of 6 on the engine
    before WP-B3 (checked by swapping the file in) and fails 4 of 6 on `6b5f2875`.
  - **Fix dispatched to Sonnet:** restore a one-sided difference where the central one is non-finite.
  - **New finding:** XBV-439 (S3, open, present before WP-B3). The Gauss-Seidel pre-pass accepts y = 3e-12 for
    y = y + 1e-12 (y² + 1), which has no root.
  - **Division loops:** y = a/y + b fails in both engines (F is infinite at 0). Not a regression; not filed.

- **2026-11-24 WP-B3 implemented, not yet committed.**
  - **Executor's results:**
    - `XbridgesEngine.ts`: +160 / −253 lines.
    - `xbEngineB`: 264 of 264 pass.
    - The 7 related test files: 436 of 436 pass.
    - `tsc`: clean.
    - Full `test:xbridges`: 5537 passed, 8 failed (all XBV-434, expected), 56 skipped.
    - Timings are within noise of the baseline.
  - **Controller's re-run:** 341 of 341 pass (xbEngineB, xbLoopOptions, xbEngine).
  - **Deviations from the lab, still being verified:**
    1. a rate-based error estimate for multiple roots;
    2. the Aitken limit, used only when the residual is unresolved;
    3. a correction at the rounding floor (≤ 1e-14) is accepted;
    4. a retry with the raw Jacobian when the denoised one is singular;
    5. the old one-sided finite-difference fallback for a non-finite F was dropped.
  - **Now:** the `xbv-verifier` (Opus) is checking for false roots, for loops whose F is non-finite on one side, and
    for timing.
  - **Committed as `6b5f2875`, marked PENDING VERIFICATION**, so the work survives a session end. If the session ended
    before the verifier's verdict, re-run the verifier brief (acceptance A–E plus the five deviations) against
    `git diff 6b5f2875~1 6b5f2875`. On FAIL, fix it in a new commit or revert `6b5f2875`. Do not merge into
    `automative` until it passes.

- **2026-11-24 WP-B3 started.**
  - **Dispatched:** to Sonnet (`xbv-executor`), editing only `XbridgesEngine.ts` `solveAlgebraicLoopCore`.
  - **Baseline timings, two runs each (wall seconds):**

    | Test files | Run 1 | Run 2 |
    | --- | --- | --- |
    | xbEngineB | 7.5 | 5.4 |
    | xbEngine + xbWp21Engine + xbLoopOptions | 8.1 | 8.3 |
    | xbWp21Blocks + xbEquations.motor | 8.2 | 8.1 |

  - **If the session ended here:** check `git status`. If `XbridgesEngine.ts` is modified but not committed, run
    acceptance A–E from section "Next steps 1" on it before trusting it, or discard it with
    `git checkout -- src/engine/xbridges/XbridgesEngine.ts` and dispatch WP-B3 again.

- **2026-11-24 `ec9130e9`.** The XBV-436 lab was corrected.
  - **Defects:** seven, LAB-1, DL-1 and NL-1 to NL-5, documented in the lab header.
  - **Result:** NLEQ-ERR converges on 12 of 12 from the engine's zero start (worst 613 evaluations, budget 2020).
    Dogleg and plain Newton each converge on 2 of 12. Re-run by the controller.
  - **D24 revised:** the loop's Jacobian has det = 2ks; it is not rank-deficient.
  - **Tolerance:** the acceptance for root 3.16e8 uses the derived resolution floor (every y from root − 6700 to
    root + 2650 is an exact fixed point in double).
- **2026-11-24 `06becad6`, `901670c3`.** Simulink golden for the far-root loop: script and harness, skipped until
  MATLAB runs. The setting names that could not be verified are listed in the script header.
- **2026-11-24 `9fef3ab2`.** The XBV-434 SIN acceptance now asserts within 1 ULP of the C `sinf` (D23), not glibc's
  exact value.
- **2026-11-24 `53b7b64f` … `77d8e6e6`.** Another session: WP-A0, A1, B1, B2 (first verdict, since revised), C1 and C3.
  Review findings: the D24 claim was wrong; the SIN test contradicted D23; whether Simulink converges from zero was
  not asked.
- **2026-11-24 `55ed35a5`.** The tested changes were merged into `automative`, and the plan was written.
- **2026-11-24 `32c9d606`, `3dff1cba`, `aa527663`.** XBV-417 review fixes (XBV-438). Full suite: 5493 passed,
  0 failed.
- 2026-11-29: DOE review WP-A (executor): xbEngineB section 4 updated for new DOE codes (INVALID_POLY_ORDER, INVALID_COEFFICIENT_COUNT, FACTOR_NAME_MISMATCH, DUPLICATE_FACTOR_LEVEL, INSUFFICIENT_FACTORS, GMDH_INSUFFICIENT_DATA, NON_FINITE_FIT, SNR_UNDEFINED): distinct codes 41 -> 49, statistics.ts 9 -> 13, SNR_UNDEFINED added to the warning set, 8 recipes added.
- 2026-11-29: DOE review WP-A round 2 (executor): fitGMDH now returns INVALID_POLY_ORDER for polynomialOrder other than 2 or 3 (xbEngineB recipe added; statistics.ts code count 13 -> 14, total stays 49 because the code already existed in integration.ts/modelEvaluator.ts).
- 2026-11-29: DOE review WP-C (executor): xbDiagnostics closure: new engine code DOE_LAPLACE_SYNC_FAILED (error, XbridgesEngine compile re-emits the LAPLACE pre-sync failure) added to EXPECTED and to testkit/diagnosticRecipes.ts; INVALID_DEPLOYMENT_PAYLOAD is only a typed DOE fault code (no code literal in xbridges/*.ts), so it needs no closure entry.
- 2026-11-29: DOE review WP-C (executor): xbEngineB section 4 gains recipes for INVALID_DEPLOYMENT_PAYLOAD and DOE_LAPLACE_SYNC_FAILED (integration.ts); distinct codes 49 -> 51.
- 2026-12-22: `inventory.json` regenerated (`npm run xbv:inventory`): new tests outside the X-Bridges folders name four existing blocks, so `namedInTests` gained "other". No block or count changed; the CI step "Inventory is up to date" had failed on `2e42635`.
- 2026-12-23: `inventory.json` regenerated (`npm run xbv:inventory`): a new SysML v2 test names the existing block `Note`, so its `namedInTests` gained "other". No block or count changed; the CI step "Inventory is up to date" had failed on `857b66d`.
- 2026-12-24: the `ode45` wall time limit of the stiff Van der Pol test (`xbSolversB`) went from 50 s to 75 s, decided by the user: slow CI machines took 51.3 to 54.1 s and turned the check red at random. The accuracy checks are unchanged.
- 2026-12-26: `XB_Showcase.adia` and `scripts/matlab/adia_xb_compare.m`: 18 state machine states with X-Bridges diagrams (90 blocks) to compare with Simulink itself; no engine change. Next step: the user runs the script in MATLAB; then fix or explain each output that differs. Details and points seen: `docs/state-machine/stateflow-reference-R2026b.md`, last section. `inventory.json` is unchanged.
- 2026-12-26: first run of `adia_xb_compare.m` in Simulink: 14 same, 1 different (RATE_LIMITER with inherited sample time, D12, in a state entered after time 0), 3 not run (script fixed). Also seen: Stateflow runs a Simulink based state in its entry tick, ADIA one tick later. Next steps: the user decides on both changes and runs the script again.
- 2026-12-26: second run of `adia_xb_compare.m`: 16 same, 2 different (RATE_LIMITER inherited, ContinuousPid clamping). The user decided to follow Stateflow. Engine changed in canvas, interpreter and generated C: first step in the entry tick; D12 only at the start of the chart; continuous PID clamping delayed by one step. Expectations that held the old timing were moved by one tick, always with interpreter = C; goldens changed for xb6Step only. Next step: the user runs `adia_xb_compare.m` again (expected 18 same) and `adia_sm500_compare.m` (its 8 X-Bridges states now also step at the entry).
- 2026-12-26: third run of `adia_xb_compare.m`: 18 same, 0 different, 7831 values. The information part showed that Stateflow's Rate Limiter moves in the first step also at the start of the chart: the last D12 exception in states was removed (interpreter and C), with Stateflow's values as a test. No open difference to Simulink in `XB_Showcase.adia`.
- 2026-12-26: State panel of an X-Bridges state: "Block states on entry", Reset or Held (`policy.memory`), asked for by the user. Default and old files unchanged (Reset). Tests: `xbModelAdapter.test.ts`, `tests/e2e/stateflow-features.spec.ts`. Next step: the BLDC fan inverter with a back-EMF model (`BLDC_Fan_Inverter.adia`) and the same model in Simulink with Stateflow.
- 2026-12-26: `BLDC_Fan_Inverter.adia` (32 states; speed control, sensing, metering and the motor with its back-EMF in X-Bridges) and `scripts/matlab/adia_bldc_fan.m` (the same drive in Simulink with Stateflow). ADIA simulation = compiled C = independent equations; the Simulink side is only checked for syntax. Description: `docs/state-machine/BLDC-FAN-MODEL.md`. No engine or app change. Learned: the canvas fixes the step of a state's diagram to the tick, so a plant cannot run faster than the chart; the parent of a nested state must be the id of the layer. `SM500_Showcase.adia` and `XB_Showcase.adia` had the id of the parent state there, so their inner layers looked empty in the app; both were rebuilt and saved again, their MATLAB scripts are unchanged. Next step: the user runs `adia_bldc_fan` in MATLAB and sends `adia_bldc_fan_results.txt`; then fix or explain each difference.
- 2026-12-26: first run of `adia_bldc_fan.m` in MATLAB R2026b Update 2: 24 signals same, 0 different (mode, fault and retries at the same tick, 456 sector changes at most 1 ms apart). No open difference to Simulink in `BLDC_Fan_Inverter.adia`. Next step: none open for this model; real motor values if the user sends a data sheet.
- 2026-12-27: Generate C/H of charts with X-Bridges states did not end (BLDC_Fan_Inverter: more than 26 minutes in the app; XB_Showcase 263 s; SM500_Showcase never seen to finish). Cause: planning the generated unit tests, not the C code. Now the planner simulates each stretch once and continues from stored states (`smPlanSimulation.ts`), and in charts with diagrams its work is limited, counted in evaluated blocks (never in seconds: same files on every computer). Measured with tests: BLDC 29 s in the built app, XB_Showcase 9 s, SM250 11 to 14 s, SM500 about 90 to 100 s. Production C is byte-identical for every `.adia` in the repository; packages of charts without diagrams are byte-identical. New in the app: percent and cancel on the button, Code > Generate C/H (code only), a warning with the number of transitions without a test. Left out by the limit: BLDC 3 of 28, SM250 9 of 379, SM500 149 of 494 transitions.
  Defect found on the way: the generated unit tests of BLDC_Fan_Inverter compared single values after about 1400 steps with 1e-6 and failed; the tolerance now grows with the rounding carried on per step (charts with diagrams only). Tests: `smPlanWorkLimit.acceptance.test.ts` (compiles and runs the generated tests), `generateCodeControl.acceptance.test.ts`. Corrected: the claim of 2026-12-26 that Generate C/H had succeeded in the app for the BLDC model; the `build_*_in_app.mjs` scripts now wait for the files.
  Open, not changed: the unit-test planner treats only `float` as single precision, not `single` (`smTestDrivePlanner.ts` boundary vectors, `smTestPlanBuilder.ts` input range vectors, `smOperatorWalk.ts`), so variables of type `single` get weaker boundary vectors. Next step: decide with the user whether to extend them (test packages of charts with `single` change).
- 2026-12-27: `scripts/matlab/adia_embedded_coder_compare.m`: the C of ADIA against the C of Embedded Coder for the 500-state chart (eight X-Bridges states included, in Stateflow as difference equations). No engine change. Checked with a stand-in for Embedded Coder only. Next step: the user runs it in MATLAB and sends the text and the zip; then explain or fix each difference and compare the size for a Cortex-M. Open, for the user to decide: `deep_history` takes one byte per layer and state (80 KB of RAM in this chart); a bit set or only the layers under a deep history junction would need far less. Details: `docs/state-machine/stateflow-reference-R2026b.md`, last section.
- 2026-12-27: asked by the user: **Run tests** in the dialog of the generated code. It compiles the generated C with its unit tests on the computer, runs them and shows the real result (`src/generatedTests/runner.cjs`; development server: `vite-plugins/generatedTests.ts`, desktop: `src/generatedTests/ipc.cjs`), and adds `verification/unit_test_results.md` to the package. A run that stops early is never shown as a pass. Tests: `runner.test.ts`, `run-generated-tests.acceptance.spec.ts`. No engine change; the generated files are the same. Not tried in the packaged desktop application.
- 2026-12-27: first MATLAB run of `adia_embedded_coder_compare.m`: the C of ADIA gives 167 of 167 stored values there; no license for Embedded Coder, so the script now falls back to Simulink Coder. Next step: the user runs the new version.
- 2026-12-27: second MATLAB run of `adia_embedded_coder_compare.m`: Simulink Coder generates the C, the comparison did not run because files on MATLAB Drive read as empty right after they were written. Corrected (local folder). Next step: the user runs it again, or sends `adia_embedded_coder_code.zip`.
- 2026-12-27: third MATLAB run of `adia_embedded_coder_compare.m`: C of ADIA = C of Simulink Coder, 167 same, 0 different. ADIA takes 21 times the time and 66 times the data in this chart; most of both is `deep_history` and its check in every step (measured, see `stateflow-reference-R2026b.md`). Next step: a compact deep history with the same behavior (done, next entry).
- 2026-12-27: asked by the user: compact deep history in the generated C. The instance keeps one entry for each state below a layer with a deep history junction (`deepHistoryEntries` in `smSemanticModel.ts`), instead of layers x states; the search for impossible entries in every step is gone because they have no place. SM500: instance 84,752 -> 4,624 bytes on a Cortex-M4, a step about 56 -> 15 us here; SM250: 17,688 -> 2,656 bytes. Same behavior: old and new C equal in 36,000 random steps, generated tests 702 (SM250), 2214 (SM500) and 135 (XB_Showcase) pass, the same lines uncovered as before. Charts without a history junction are byte-identical (128 golden entries unchanged, 20 entries of the five history charts re-baselined). Tests: `deepHistory.acceptance.test.ts`. The simulation is unchanged. `adia_embedded_coder_compare.m` holds the new C. Next step, optional: the user runs that script again; the check of parallel layers still loops over all states and is now the largest part of a step in SM500.
- 2026-12-27: asked by the user: `npm run verify:sm:codegen` of a chart in which no state and no transition has an action. Its directed tests called `SM_Trace_Emit`, which such a chart does not have, so they did not compile (`smDirectedTests.ts`). Only this command was affected: the package of the app and its **Run tests** button have no directed tests. Found by the new test: a chart whose only guarded arithmetic is a division declared `not_a_number` in its tests without using it, an error with `-Werror`; it is now declared only where it is used. Production C is unchanged. Tests: `noActionChart.acceptance.test.ts` (eight charts).
- 2026-12-27: asked by the user: `scripts/matlab/adia_xb_accuracy.m` compares the hardest blocks of every group with Simulink in double precision (`adia_xb_compare.m` compares in single, inside states). 34 cases, 79 block types, 16 groups: `scripts/lib/xbAccuracySpec.ts`; written by `npx tsx scripts/build_xb_accuracy.ts`. "native" cases use the Simulink block, "equations" cases run independent equations in Integrator / Unit Delay / Interpreted MATLAB Function blocks. No engine or app change. Not covered: Powertrain, robot, DEM and power electronics groups, noise sources, PWM carriers, EXTENDED_KALMAN_FILTER, IM_FOC_CONTROL and the fuzzy PID.
  Checked here only with a stand-in for Simulink in Octave (not in the repository; ode45 with a tight tolerance in place of ode14x, ode45 and ode23tb): 32 same with errors of 1e-12 or less for the fixed-step cases; the algebraic loop does not run there and is checked against its equation in the acceptance test.
  Finding: AC_INDUCTION_MOTOR gives i_beta at its output `ib`, and `ic = -ia - ib` from it. The currents of the phases are `ib = -i_alpha / 2 + sqrt(3) / 2 i_beta` and `ic = -i_alpha / 2 - sqrt(3) / 2 i_beta`; IM_FLUX_OBSERVER and CLARKE_TRANSFORM expect these, so the motor connected to them gives a wrong flux. Speed, torque, angle and `ia` are right. The case InductionMotorPhases shows this and is expected to be DIFFERENT until the block is changed.
  Next step: the user runs the script and sends `adia_xb_accuracy.txt`; the user decides on the motor block.
- 2026-12-27: first MATLAB run of `adia_xb_accuracy.m` (R2026b Update 2): 30 same, 4 different, 0 not run, 9152 values. Fixed-step cases agree to 3e-12 or better, FixedPointConversion included. The four: InductionMotorPhases (the known `ib` / `ic` defect) and LightlyDamped, PidContinuousLoop, InductionMotor, the three cases in which a Step drives a continuous part.
  Cause of the three: Simulink evaluates the Step at the solver stages, ADIA holds it from the major step. Proved without the engine: an rk4 written for the check gives Simulink's printed values in all digits with the Step at the stages, and ADIA's with the held Step. It appears in one integration step only, the one that ends at or contains the step time; largest error here 4e-3 of the peak. With ode1 there is no difference. This contradicts the assumption of XBV-067 / XBV-164 that Simulink holds the Step; the held mode of RELAY agrees with Simulink (RelayOscillator). SATURATION, DEADZONE and SWITCH did not drive a continuous part in this run, so nothing is proved for them (corrected; the first version of this entry named SATURATION and DEADZONE too).
  Next step: the user decides on both engine changes. Step: canvas engine, interpreter and C generator together, with the expectations of XBV-067 / XBV-164 corrected to Simulink's values.
- 2026-12-27: asked by the user: both defects of the first accuracy run are corrected.
  Step: the fixed-step solvers (ode2, ode3, ode4, ode5, ode14x) evaluate it at the time of every stage, in the canvas engine, the state-machine interpreter and the generated C. The last stage is taken at `k * h` like Simulink, not at `t + h` with its rounding (`stepEndTime.ts`). ode45, ode23 and ode23tb locate the step time and are unchanged; ode1 is unchanged. Generated C changes only for charts whose X-Bridges state uses ode4 with a Step; no `.adia` file of the repository has one.
  AC_INDUCTION_MOTOR: `ib` and `ic` are the currents of the phases b and c. Speed, torque, angle and `ia` are unchanged. The block has no generated C.
  Expectations changed because Simulink contradicts them: XBV-067 (`xbEquations.dynamics.test.ts`), XBV-186 / D15 with a Step (`xbWp21Round5.test.ts`, `xbEngine.test.ts`); the new numbers are derived by hand from the stage weights. The ledger entries XBV-067 and XBV-164 say so. Only ode4 is measured in Simulink; ode14x and ode45 are asked by the new cases.
  New cases in `adia_xb_accuracy.m` (now 40, 80 block types): StepInside_ode14x, StepInside_ode45, SaturationInside, DeadzoneInside, SwitchInside, RelayInside. They ask Simulink whether these blocks change inside a step; ADIA still holds the modes of SATURATION, DEADZONE, SWITCH and RELAY, so some of them may be different.
  Next step: the user runs the script again; expected: the 34 earlier cases are the same. Then decide on the held modes from the six new cases.
  Found on the way, not changed (it was there before): an X-Bridges state with the memory policy `retain` ("Held") and a Step. After the state is entered again the simulation continues the time of the Step, the generated C starts it again from the entry (step time 0.05 s, state active 0.03 s at a time: the simulation reaches the final value, the C never does). Next step: the user decides; Stateflow has to be asked which one is right, then the other is changed.
- 2026-12-27: second MATLAB run of `adia_xb_accuracy.m` (R2026b Update 2, sent by the user): 36 same, 4 different, 0 not run, 9418 values. All 34 earlier cases are the same, so both corrections are confirmed in Simulink. StepInside_ode45 and RelayInside are the same too.
  SaturationInside, DeadzoneInside, SwitchInside: an ode4 written outside the engine that evaluates the block at every stage gives every value Simulink printed, in all 12 digits. ADIA holds the mode; the error stays within the step in which the limit or threshold is reached (2.9e-4, 4.2e-4 and 4.3e-2 of the peak).
  StepInside_ode14x: an extrapolated implicit Euler with 4, 6, 8 and 12 substeps, whose inputs are taken at the start of each substep, gives the printed values to 1e-11. ADIA uses 1, 2, 3 and 4 substeps and the end of each. For smooth models this is an error of 1e-7 or less (VanDerPol_ode14x is the same within 1e-5); after a jump inside a step it is large (0.775 against 0.228). Measured only for extrapolation order 4 and one Newton iteration.
  No engine change yet. Next step: the user decides. The first change touches the canvas engine, the interpreter and the generated C of charts whose X-Bridges state uses ode4 with these blocks (all states of the `.adia` files here use ode1 and stay the same); ode14x is in the canvas engine only. XBV-186 / D15 with a Switch expects the held mode and has to be corrected with it.
- 2026-12-27: asked by the user: the four differences of the second accuracy run are corrected; the engine gives the values Simulink printed.
  SATURATION, DEADZONE, SWITCH: evaluated at every stage of the fixed-step solvers, in the canvas engine, the interpreter and the generated C (`xb_held_*` copies are gone from the C). Generated C changes only for charts whose X-Bridges state uses ode4 with one of these blocks; the `.adia` files here use ode1. RELAY and the limited INTEGRATOR keep the mode of the major step (RELAY measured, the limited INTEGRATOR not). The variable-step solvers are unchanged.
  ode14x: 4, 6, 8 and 12 substeps; the first Newton iteration of a substep takes the inputs at its start. Assumed, not measured: order n uses the n largest of these counts, and further Newton iterations take the inputs at the end of the substep. The new cases StepInside_order2 and StepInside_newton2 ask Simulink (script now 42 cases).
  Expectations changed because Simulink contradicts them: D15 in `xbEngineB.test.ts` and `xbWp21Round5.test.ts` (derived by hand from the stage weights), order 1 in `stiffSolvers.test.ts`; the steps of the ode14x order test in `xbSolvers.test.ts` are larger because the errors are now at round-off.
  Next step: the user runs the script a third time; expected: the 40 earlier cases are the same.
- 2026-12-27: third MATLAB run of `adia_xb_accuracy.m` (R2026b Update 2, sent by the user): 41 same, 1 different, 0 not run, 9480 values. The four corrections of the second run are confirmed: SATURATION, DEADZONE and SWITCH have no error at all, StepInside_ode14x 1e-12, and VanDerPol_ode14x went from 7e-7 to 2.4e-12. StepInside_order2 confirms that order n uses the n largest substep counts.
  StepInside_newton2 was different: Simulink takes the inputs of every Newton iteration at the start of the substep; the end of the substep for the second one was an assumption here. Corrected in `StiffSolver.ts`; the engine gives the printed values. Default settings (one iteration) are unchanged.
  New case VanDerPol_newton2 (order 3, two iterations, nonlinear), because the linear case cannot show whether the second iteration itself is the same. VanDerPol_ode14x is now accepted at 1e-9 instead of 1e-5. The script has 43 cases.
  Next step, optional: the user runs the script again for the new case.
- 2026-12-27: asked by the user: a Step in an X-Bridges state with the memory policy `retain` ("Held"). The generated C compared the state timer, which starts again at every entry; it now uses `sim_time`, which goes on from the last exit, like the simulation and like Clock and WaveformGen in the same C. Generated C changes only for charts with a Step in a Held state; Reset is unchanged and so are the `.adia` files here. Tests: `xbHeldTime.acceptance.test.ts` (Reset and Held, ode1 and ode4, one and two solver steps in a tick, with and without a Clock; simulation = compiled C = expected time).
  Not known: whether Stateflow gives such blocks the time since the last exit or the time of the whole simulation. `scripts/matlab/adia_xb_held_time.m` asks for Step, Clock, Digital Clock and Sine Wave. Checked here only for syntax and for its comparison, in Octave; the chart itself needs MATLAB.
  Next step: the user runs it. If it says "the whole simulation", decide with the user whether Held follows that, in the simulation and in the C together.
- 2026-12-27: MATLAB run of `adia_xb_held_time.m` (R2026b Update 2, sent by the user). In a Simulink based state that is left and entered again, Step, Digital Clock and Sine Wave follow the time of the whole simulation, also while the state is not active; the Discrete-Time Integrator goes on from the last exit. Clock did not run: a continuous sample time is refused in a chart with a discrete one.
  ADIA with Held: the values of the blocks go on from the last exit, the same as Stateflow; the time of Step, Clock and WaveformGen goes on from the last exit too, in the simulation and in the C, which is different from Stateflow. Reset has no counterpart in Stateflow.
  No engine change yet. Next step: the user decides. To follow Stateflow, these three blocks take the time since the start of the chart in a Held state, in the simulation and in the generated C together.
- 2026-12-27: asked by the user ("as Stateflow"): in a state with Held block states Step, Clock and WaveformGen take the time since the start of the chart, also over the ticks in which the state is not active. Interpreter: `chartTimeMs` of the chart runtime; generated C: `chart_time_ms` in the instance (double, exact for whole milliseconds, 0 at SM_Init and SM_Reset), only in charts that have such a block in a Held state. All other C is unchanged, Reset too. The simulation and the compiled C give the 24 values Stateflow printed for each of the four blocks; the generated unit tests of such a chart pass. This replaces the change of 2026-12-27 (time from the last exit).
  Next step: none; `adia_xb_accuracy.m` with its one new case remains optional.
- 2026-12-28: CI, `mass-production-gate` (Windows) on `5ece0614`: `designLink.spec.ts` "a saved project reads the design again only if it changed meanwhile" counted 3 reads instead of 2. Race in the test: it changed the design file while the old page was still open, and that page looks at the file every 3 s, so it could read it too. Reproduced with a pause of 3.5 s there. The test now closes the project before it changes the file; the count it asks for is the same. No application change.
  Next step: none.
- 2026-12-28: CI, `mass-production-gate` (Windows) on `5b954442`: `agent-approval-flow.spec.ts` "builds a three-phase inverter…" got no answer to Undo. A real defect of the application, older than this work and not in the engine: the canvas stores itself 300 ms after a change and for two frames took everything that came in for its own save, so a block or connection the agent made at that moment was skipped and the next save of the canvas deleted it ("Concurrent external topology change detected"). `XbridgesWorkspace.tsx` now skips only the items it stored itself and takes other edits before paint; the changes of the agent are rendered at once (`App.tsx`). With a slowed processor the browser test failed in most of 40 runs before, and passes 30 of 30 now; `xbridgesWorkspaceInputs.test.tsx` has two new cases, the first of which fails without the correction. 57 browser tests and 845 unit tests of the area pass.
  Next step: none.
- 2026-12-28: asked by the user: are all error messages of Simulink in X-Bridges? New comparison `scripts/matlab/adia_xb_errors.m` (`npx tsx scripts/build_xb_errors.ts`; spec `scripts/lib/xbErrorsSpec.ts`): 139 mistakes in 9 groups, each drawn the same way in both programs and with a twin without the mistake, which X-Bridges runs without a message. Compared is error, warning or nothing with Simulink's default diagnostics; the wording is only printed. The flow of the script was tried with a stand-in for Simulink in Octave (not in the repository); it has NOT run in MATLAB yet. No engine change.
  X-Bridges reports nothing today for, among others: SwitchSizes, DelaySizes, IntegerIntoIntegrator, BooleanIntoIntegrator, BitwiseOnDouble, OrderFive, SsStart, RelayLimits, IntegratorLimits, IntegratorStart. StateOutput: a Transfer Fcn warns about its open state output although nothing is wrong. Which of them Simulink reports is what the run decides.
  Not in the comparison, because X-Bridges has no such block or setting: enabled and triggered subsystems, Goto/From, Data Store, model references, vector gains and limits, the out-of-range diagnostic of the lookup tables, fixed-point overflow diagnostics.
  Next step: the user runs the script in MATLAB and sends the output; then add the MISSING messages (expectations from the printed Simulink results) and decide on the STRICTER ones.
- 2026-12-28: first run of `adia_xb_errors.m` by the user (R2026b Update 2): 90 same, 21 missing in X-Bridges, 28 stricter, 0 to check. The 21 missing ones are added: `DIMENSION_MISMATCH` for the data inputs of a Switch, the initial condition of Unit Delay and Memory, the input width of a State Space and a vector into Transfer Function / Zero-Pole-Gain; `DATA_TYPE_MISMATCH` (new `src/engine/xbridges/signalTypes.ts`, which propagates only types that are certain) for a signal that is not double into a block with continuous states, a floating-point signal into a Bitwise block and a Mux with two types; `LIMITS_INVALID` for Relay and Integrator; `PARAMETER_NOT_FINITE` for the Integrator start, Switch threshold, waveform frequency and Step time; the State Space initial condition; ode14x order 1 to 4 only; new warning `RELATIVE_TOLERANCE_RAISED` (128 eps); new error `DERIVATIVE_NOT_FINITE`, which ends the run at Simulink's time (1.1 s in `BlowUpFixed`). The open state output `x`, which Simulink's blocks do not have, is no longer reported. Acceptance: `xbSimulinkErrors.acceptance.test.ts`. All X-Bridges models in the `.adia` files of the repository compile without one of the new errors.
  The "stricter" results of that run are not reliable: Simulink's block reduction removes blocks that only feed a Terminator before it checks them. The script now switches block reduction off and ends the chains in an output port; 5 mistakes were added next to the fixed ones (143 in all).
  **Next:** the user runs the new script; expected 0 missing. Then decide with the user what to do with each result that is still stricter.
  **Open:** the new signal size and data type checks belong to the X-Bridges canvas. An X-Bridges model inside a state machine chart has its own checks (`xbSemanticValidator.ts`), and code generation still accepts, for example, doubles into a Bitwise block.
- 2026-12-28: second run of `adia_xb_errors.m` by the user, without block reduction: 125 same, 4 missing, 14 stricter, 0 to check; all 21 messages added before are the same. The 4 missing are warnings that block reduction had hidden and are added: `INTEGER_OVERFLOW` (Data Type Conversion that wraps or saturates; sum of integers of one type) and `SELECTOR_TRUNCATED` (Switch Case with a selector that is not whole). Expected of a third run: 0 missing.
  **Open (user decides):** (1) a sum of integers keeps the exact value in X-Bridges (int8 100 + 100 = 200) where Simulink wraps to -56; the warning says so. (2, decided: see the next entry) The 14 stricter ones: ADIA stops but Simulink runs without a message in ConvertNaN, TfLeadingZero, PidFilterNegative, PidFilterZero, SingularInverse, LogicNaN and BusIntoGain; ADIA only warns more in OpenInput, OpenOutput, TwoRates, TwoRatesDown, TwoRatesNoMultiple, ConstantNaN and UnstableDiscrete.
- 2026-12-28: the user decided to follow Simulink in the 7 cases where X-Bridges stopped and Simulink runs without a message. X-Bridges now runs them and warns: ConvertNaN (`CONVERSION_NOT_FINITE`: NaN gives 0, Inf the limit when it saturates and 0 when it wraps; floating-point types keep the value without a message), LogicNaN (`LOGIC_NAN_INPUT`: NaN counts as true, it was false), TfLeadingZero (`TF_DENOMINATOR_REDUCED`: the leading zeros lower the order; a denominator of zeros only and the discrete block stay errors), PidFilterZero and PidFilterNegative (`PID_FILTER_COEFFICIENT_INVALID`; N that is NaN or Inf is `PARAMETER_NOT_FINITE`), SingularInverse (`MATRIX_SINGULAR`: Inf or NaN from the division by the zero pivot), BusIntoGain (`BUS_TREATED_AS_VECTOR`: the bus is read as a vector, also by Sum and the other element-wise blocks).
  That Simulink runs them is measured; **the values X-Bridges now calculates are not yet confirmed in Simulink.** `adia_xb_accuracy.m` has the new group "Special values" for that (13 cases, 56 in all; Inf and NaN count as the same only where both programs have them); `adia_xb_accuracy('Special values')` runs it alone. Its comparison of Inf and NaN was tried in Octave, the script has not run in MATLAB.
  **Open:** in a state machine chart and in generated C, NaN still counts as false in the logic blocks (`SM_XB_Truth`) and a conversion of NaN is still a fault; decide after the MATLAB run.
  **Next:** the user runs `adia_xb_accuracy('Special values')`; correct the values that are different.
- 2026-12-28: CI, "Blocks, solvers, engine, worker, UI components" on `207e2c78` and `7fc95e7c`: every test passed; the last step found `inventory.json` out of date, because the new diagnostic codes were not in it. Regenerated with `npm run xbv:inventory`, which belongs to every change that adds a block or a diagnostic code. No engine change.
- 2026-12-28: fourth MATLAB run of `adia_xb_accuracy.m` (R2026b Update 2, sent by the user): 54 same, 2 different, 0 not run, 10057 values. 11 of the 13 special values are confirmed, NaN as true in the logic blocks and a bus as a vector among them. The two different ones are inverses of 2x2 matrices: SingularInverse has the opposite signs and ZeroInverse has Inf in its last element. Simulink uses the same elimination with row exchange for 2x2 as for 3x3; the closed form for 2x2 is removed and `singularInverse` gives the printed values of both (`xbSimulinkAccuracy.acceptance.test.ts`). `SingularInversePivot` and `SingularInverse3` keep their values.
  **Open (user decides):** in a state machine chart and in generated C, NaN counts as false in the logic blocks (`SM_XB_Truth`), where Simulink and the X-Bridges canvas now take it as true.
  Next step: none for the canvas; a further MATLAB run is optional.
- 2026-12-28: the user decided to follow Simulink in the C code too. `SM_XB_Truth` of the generated C and the interpreter of the state machine charts now take NaN as true: AND, OR, NOT, NAND, NOR, XOR. The interpreter had taken NaN as true in IF_ELSE and as false in the flip-flops, Register, Counter and Hall inputs, and the C code the other way round; both now say true everywhere, and so does the canvas. New tests: `xbTriParity.test.ts` (canvas = interpreter) and `xbCodeParity.test.ts` (interpreter = compiled C). The bundled runtime (`stateMachineRuntimeBundle.ts`) is built again.
  Measured in Simulink: the six logic blocks. IF_ELSE with a NaN condition is a new case in `adia_xb_accuracy.m` (IfElseNan, 14 special values, 57 cases) that has not run in MATLAB yet. The flip-flops follow the same rule without a measurement.
  **Open:** in charts and generated C a conversion of NaN or Inf still raises the numeric fault, which is the documented behaviour there (D11).
  Next step: none required; `adia_xb_accuracy('IfElseNan')` is optional.
- 2026-12-28: `smEventTriggers.triggerless-golden.json` updated for `SM_XB_Truth`: 9 hashes, `sm_xbridges.c` and the line counts of the metrics report of the three charts with X-Bridges. With the old line put back, every old hash matched, so nothing else in the generated C changed.
- 2026-12-28: fifth MATLAB run of `adia_xb_accuracy.m` (R2026b Update 2, sent by the user): **57 same, 0 different, 0 not run, 10068 values.** All 14 special values are confirmed, the corrected inverses of singular 2x2 matrices and IfElseNan included. The values of the 7 cases in which X-Bridges now runs on like Simulink are therefore all measured.
  **Open (user decides):** a sum of integers keeps its exact value where Simulink wraps it. In charts and generated C a conversion of NaN or Inf raises the numeric fault (D11), where Simulink and the canvas run on. NaN into the flip-flops, Register, Counter and Hall inputs is not measured.
  Next step: none.
- 2026-12-28: the user decided that sums of integers wrap on overflow as in Simulink. The type rule moved from `signalTypes.ts` to `src/utils/stateMachine/xbIntegerSums.ts`, which the canvas engine and the semantic builder of the charts share. It also follows loops now: the counter x = x + 1 with an int8 constant and a Unit Delay is int8 (before, the type of a loop stayed unknown, so such a sum was neither reported nor wrapped). Only the result of the sum is wrapped; the storage types of the generated C are unchanged. In a chart, a sum of converted int8 signals had saturated without a message (100 + 100 = 127) and a sum of int8 constants had given 200; both give -56 now.
  Tests: `xbCodeParity.test.ts` "a sum of integers wraps" (canvas = interpreter = compiled C, all types, a loop, a vector). New cases in `adia_xb_accuracy.m` (59 in all): IntegerSums and IntegerCounter, group "Special values".
  **Open:** Gain, Product and the other blocks still calculate integers without wrapping on the canvas; charts report no overflow warning.
  Next step: none.
- 2026-12-28: sixth MATLAB run of `adia_xb_accuracy.m` (R2026b Update 2, sent by the user): **59 same, 0 different, 0 not run, 10145 values.** IntegerSums and IntegerCounter have error 0, so the wrapped sums are confirmed.
- 2026-12-28: at the user's request the help is a Help Center now, with product pages, contents, breadcrumbs, page types and a search by product. X-Bridges has its own pages (first diagram, data types and integer overflow, special values, differences from Simulink), and the release notes list the changes of the last weeks that can alter a result. `src/help/helpCenter.acceptance.test.ts` checks the pages against the app. No engine change.
  Next step: none. A change that alters results also gets a row in `src/help/center/releaseNotes.ts`.
- 2026-12-28: CI, "Blocks, solvers, engine, worker, UI components" on `3c243063`: the check that `adia_xb_accuracy.m` holds the engine's values ran into the default limit of 5 s on a slow runner (1.5 s locally); no value was different. It simulates all 59 cases again and has a limit of 60 s now. No engine change.
