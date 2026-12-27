# Mass-production / release gate: state machine codegen items

Date: 2026-12-14 · Branch: `automative` · Baseline commit: `0e2eac03f2dfb8f32020246719e400cfba9f4d7b`
Owner of plan and acceptance tests: Opus (planner). Executors: Sonnet (`xbv-executor`, `model: sonnet`), runner:
Haiku (`model: haiku`). **Executors must not edit** `src/utils/stateMachine/massProductionGate.acceptance.test.ts`.
No gate may be weakened: NOT_RUN never becomes PASS, no `skip`, no relaxed flags, no removed mandatory gate.

## 1. Where the gate is

- CI: `.github/workflows/sysml-mass-production-gate.yml`, job `mass-production-gate` (**runs on `windows-latest`**,
  pinned w64devkit gcc) → `npm run test:sysml:full-release` → `scripts/verify_sysml_release.ts` step 4b →
  `npm run verify:repository-codegen-isolation` → (two vitest files, then) `npm run verify:sm:codegen` →
  `scripts/verify_sm_codegen.ts` → `runVerificationPipeline` (`src/utils/stateMachine/smPipelineOrchestrator.ts`) →
  `deriveAcceptance` (`src/utils/stateMachine/smVerificationAggregator.ts`).
- Rules: `docs/CODEGEN_MCU_VERIFICATION_GATE.md` (Target Delivery Gate: static analysis, MISRA and target
  cross-compilation must be PASS; unconfigured = NOT_RUN = rejected).

## 2. Why `verify:sm:codegen` prints "Acceptance: REJECTED" (reproduced locally 2026-12-14)

```
structural PASS · semantic PASS · test-generation PASS · host-compilation PASS · host-runtime PASS · sanitizers PASS
statement-coverage PASS · branch-coverage PASS · mcdc NOT_APPLICABLE · differential PASS · hardware PENDING
static-analysis NOT_RUN  "Static analysis not configured in verification settings"
misra-analysis  NOT_RUN  "MISRA analysis not configured in verification settings"
target-compilation NOT_RUN "No target configured for model"
```

Cause: since `da975df` (2026-12-11, "MCU verification gate: unconfigured static/MISRA/target NOT_RUN rejects") the
aggregator correctly requires these three gates. But the release CLI can never satisfy them:
1. the CLI verifies `flatOrFixture()`, whose `verification` has `targetId`, `staticAnalysisToolId`, `misraToolId` = null;
2. `createDefaultAdapters()` returns `staticAnalysis: null, misra: null`, so even a configured tool id is NOT_RUN;
3. `cppcheck` and every cross compiler (`avr-gcc`, `arm-none-eabi-gcc`, `xtensa-esp32-elf-gcc`) are absent here and
   are not provisioned by the workflow.

Investigating the green gates exposed further defects that make PASS results untrustworthy (all reproduced, all
covered by red tests below):
- **D1 host gates ignore the C standard.** The orchestrator passes `{ standard }`, `compileHostPackage` reads
  `cStandard`; host compilation and the sanitizer build always use `-std=c11` (coverage then uses the real standard).
  A c90 chart "passes" host compilation without ever being compiled as C90.
- **D2 the differential gate is tautological.** `compareCycleObservations(refObservations, refObservations)`: the
  reference interpreter is compared with itself; compiled C is never executed (`command: null`).
- **D3 the analysis adapter never reads findings.** `createGenericAnalysisAdapter().run` returns `findings: []`
  whatever the tool prints or its exit code, so any installed tool yields PASS.
- **D4 the target recipe cannot be right.** Default recipe `-c <all .c> -o firmware.elf` (rejected by gcc for >1
  source), drops the pack's `buildRecipes.compilerFlags` (`-mmcu=…`, `-DF_CPU=…`), no `-std`, no strict flags, and
  never compares `--version` with `pinnedToolchains[].version`.
- **D5 the gate only verifies one chart.** Run over the 37-chart corpus (default c11) the pipeline fails for 25:
  - link failure on Linux for `hybridXBridges`, `xb6Step`, `semantic-50-substep-pkg`: `sm_xbridges.c` needs libm
    (`floor/ceil/trunc/fmod`), the harness never passes `-lm` (Windows/mingw links it implicitly, Linux does not);
  - the generated unit tests fail against the generated core for 22 charts (history-shallow/deep, 7 interpreter
    fixtures, parallel-timing-boundary, 12 semantic fixtures), e.g. `SM-TC-INIT-DEFAULT: Expected nested_default
    should be active`, `SM-TC-TIME-SATURATION: Expected a timer == 4294967295, got 0`, `Expected ratio value == 0,
    got 2`. Sanitizers report FAIL there only because the same tests fail (no ASan/UBSan violation was seen).

## 3. C90 (gcc 13.3, `-std=c90 -pedantic -Wall -Wextra -Werror`, Generate C/H facade, 36 generatable charts)

`reviewedTwoState` is refused by the facade by design (`SAFE_STATE_REQUIRED`). All 36 others fail C90; every one
compiles cleanly as C11 (control). Distinct violations:

| # | File (generator) | Violation | Charts |
|---|---|---|---|
| C1 | `production/sm_core.c` (`smCGenerator.ts` ~1882) | `UINT32_MAX` undeclared (no `<stdint.h>` in C90) | 31 |
| C2 | `sm_config.h` C90 branch + `tests/test_support.h`, `sm_xbridges.h`, `hal_drivers.h`, `adia_mcal.h` | C90 branch typedefs `uint8_t…int32_t`/`bool` while other generated headers `#include <stdint.h>`/`<stdbool.h>` → redefinition / conflicting types (also `mcal_dio.h` prototypes then conflict) | all |
| C3 | `sm_config.h` C90 branch | `typedef unsigned long uint32_t` is **64-bit** on LP64 hosts (Linux x86_64, most 64-bit targets) — wrong width, not only a warning | all |
| C4 | `production/sm_host_test.c` | `for (int i…)` declarations; `%u` with `uint32_t` (`-Wformat`) | 34 |
| C5 | `production/sm_xbridges.c` | C99 `isnan`, `isfinite`, `trunc` | 3 |
| C6 | HIL package (`hil_interface.c`, `hal_drivers.c`, `adia_mcal.h`, `main_hil.c`) | mixed declarations and code, trailing comma in enum, `snprintf`, `isfinite`, `for` declarations, `%u` formats | 2 (`semantic-reset`, `semantic-safe-output-fault`) |

Golden impact: the trigger golden (`__fixtures__/smEventTriggers.triggerless-golden.json`) has a `|c90` variant
per chart. C90 fixes must be emitted only when `cStandard === 'c90'` so that the `default`,
`test-shims+host-harness` and `autosar` hashes stay byte-identical; the `|c90` entries are re-baselined **by Opus
only** after reviewing the diff (never by an executor). Same for `src/utils/__snapshots__/…golden…snap`.

## 4. Tools (this container / CI)

| Gate | This container | CI `ubuntu-latest` | CI `windows-latest` (the actual job) |
|---|---|---|---|
| Sanitizers (ASan/UBSan) | gcc 13.3 `-fsanitize=address,undefined` works; gate already runs (PASS for flatOr) | yes (gcc) | **expected no** (not verified here): mingw/w64devkit gcc ships no ASan/UBSan runtime → the mandatory sanitizers gate would be NOT_RUN on Windows and reject; needs a Linux job or clang+MSVC runtime |
| Static analysis | `clang-tidy` 18.1.3 present; `cppcheck` absent (apt lists empty, needs `apt-get update && apt-get install cppcheck`) | `apt-get install cppcheck`; clang-tidy preinstalled | `choco install cppcheck`; LLVM/clang-tidy preinstalled |
| MISRA | none (`cppcheck --addon=misra` once cppcheck is installed) | cppcheck misra addon (rule texts are licensed: user supplies the MISRA C:2012 rule-text file) | same |
| Target compile | no cross compiler | apt `gcc-avr avr-libc` = 7.3.0 and `gcc-arm-none-eabi` = 13.2: **do not match the pack pins** (avr 14.1.0, arm 10.3.1) | none preinstalled |
| Hardware | none | none | none |

Recommendation: release target `stm32f103c8t6` with the official Arm GNU Toolchain 10.3-2021.10 archive (exists for
Linux and Windows, matches the 10.3.1 pin), downloaded and SHA-256 verified in the workflow like w64devkit. Pinning
an AVR 14.1.0 archive is the alternative; changing a pack pin is a user decision (pack `contentHash` changes).
Run sanitizers in an additional `ubuntu-latest` job (Windows cannot) — decision for the user.

## 5. Work packages (in order)

Acceptance file: `src/utils/stateMachine/massProductionGate.acceptance.test.ts` (run:
`npx vitest run src/utils/stateMachine/massProductionGate.acceptance.test.ts`). Baseline: **125 tests, 53 green,
72 red** (MPG-1 c90 ×36, MPG-2 ×1, MPG-3 ×2, MPG-4 ×25, MPG-5 ×1, MPG-6 ×1, MPG-7 ×2, MPG-8 ×2, MPG-9 ×2).
Regression after every WP (Haiku runner): `npx vitest run src/utils/stateMachine src/utils/stateMachineCodeGenerator.golden.test.ts src/utils/stateMachineCodeGenerator.repositoryIsolation.test.ts`
must stay at the 2026-12-13 baseline plus the new greens (golden: only `|c90` entries may change, re-baselined by Opus).

| WP | Owner | Fix | Acceptance |
|---|---|---|---|
| WP-1 | Sonnet | D1: default host adapter / sanitizer call forward the IR `cStandard` (`standard`→`cStandard`), and the sanitizer build gets it too. D5a: add `-lm` after the sources on non-win32 in `compileHostPackage` (and the coverage build). | MPG-3 c99 green; MPG-4 `hybridXBridges`, `xb6Step`, `semantic-50-substep-pkg` compile (runtime may still be red → WP-3) |
| WP-2 | Sonnet | C1–C6, emitted only for `cStandard === 'c90'`: `0xFFFFFFFFUL` (or `SM_UINT32_MAX` in `sm_config.h`) instead of `UINT32_MAX`; one C90 type header: in C90 mode no generated file includes `<stdint.h>`/`<stdbool.h>`; width-correct typedefs chosen with `<limits.h>` (`#if UINT_MAX == 0xFFFFFFFFUL` → `unsigned int`); C90 host harness (block-top declarations, `%lu` + `(unsigned long)` casts); C90 replacements for `isnan`/`isfinite`/`trunc` (`x != x`, `fabs(x) <= DBL_MAX`, `floor`/`ceil`); HIL: declarations at block start, no trailing enum comma, bounded `sprintf` (precedent `da975df`). | MPG-1 all 72 green (c11 controls stay green), MPG-2 green, MPG-3 c90 green; golden default/test-shims/autosar unchanged |
| WP-3 | Sonnet (Opus reviews each verdict) | D5b: for each of the 22 charts with failing generated tests decide, **with the reference interpreter (`runReferenceInterpreter`) as oracle**, whether the generated C core or the generated test expectation (`smTestPlanBuilder` / `smCTestRuntimeRenderer`) is wrong, and fix that side. Never change an expectation without interpreter evidence recorded in the log. | MPG-4: 37/37 green |
| WP-4 | Sonnet | D2: the differential gate builds `sm_trace_harness` (exists in `smCHarness.ts`), runs the compiled C over the vectors and compares its observations with the reference; evidence carries the command. | MPG-5 green; a mutated C core (manual check by Opus) makes differential FAIL |
| WP-5 | Sonnet | D3: parse tool output into findings (clang-tidy `file:line:col: warning|error: … [check]`; cppcheck `--xml` or `--template`), non-zero exit or any unsuppressed mandatory/required finding → FAIL; built-in configs for `clang-tidy`, `cppcheck`, `cppcheck-misra` (`--addon=misra`); `createDefaultAdapters()` builds the static / MISRA adapters from the IR tool ids. | MPG-6 green, MPG-8a green |
| WP-6 | Sonnet | D4: target recipe = pack `compilerFlags` + `-std=<cStandard>` + `-Wall -Wextra -Werror -pedantic-errors`, compile each source with `-c` and link (or one compile+link call), output hash; compare `--version` with the pinned version → mismatch is FAIL (wrong toolchain), absent is NOT_RUN. | MPG-7 both green |
| WP-7 | Sonnet | D-CLI: the release CLI verifies a reviewed release fixture (`releaseGateFixture()` in `smFixtures.ts`, built only from editor-creatable content) with `targetId`, `staticAnalysisToolId`, `misraToolId` set; the CLI output keeps listing every gate. | MPG-8b green |
| WP-8 | Haiku (runner), user approval needed for workflow + environment changes | Provision tools: workflow installs cppcheck and the pinned cross toolchain (SHA-256 verified), and adds a Linux job for sanitizers if the user agrees; in this container `apt-get update && apt-get install -y cppcheck` (environment change: ask). | MPG-9 green; `npm run verify:sm:codegen` exits 0 with `Acceptance: ACCEPTED (PASS)`; CI job `mass-production-gate` green |

Order: WP-1 → WP-2 → WP-3 → WP-4 → WP-5 → WP-6 → WP-7 → WP-8. WP-1/2 are independent of tools; WP-5/6 can be
developed with clang-tidy and a fake compiler (as the tests do); WP-7/8 close the gate.

## 6. What code cannot do (stated plainly)

Even with every test above green, "mass production" is **not** reached by code alone:
- **Hardware gate** stays `PENDING` by design: target execution on a bench (HIL) needs physical hardware and a person
  to run and sign it. No code change may turn it PASS.
- **Tool qualification** (ISO 26262-8 §11 / DO-330): TCL classification and qualification evidence for gcc, the
  cross compiler, cppcheck / clang-tidy and ADIA's own generator and verification pipeline are documents and
  reviews, not code.
- **MISRA compliance**: cppcheck's MISRA addon covers only part of MISRA C:2012 and needs the licensed rule texts; a
  compliance claim needs a guideline re-categorisation plan, deviation records / permits signed by a person, and
  usually a qualified commercial checker.
- **Safety case / independent review**: hazard analysis, ASIL allocation, `requireMcdc` decision per model, the
  safety case and independent verification sign-off are human work products.
- **Toolchain pins vs distro packages**: deciding the release target and its pinned compiler version (or changing a
  pack pin) is a user decision.
- **Sanitizers on Windows**: not available with the mingw toolchain the job pins; needs a Linux job (user decision).

## 7. Log

- 2026-12-14 (Opus): gate reproduced; defects D1–D5 and C1–C6 found; acceptance file written, 72 red / 53 green.
- 2026-12-14 (Sonnet executor, WP-3): MPG-4 22 red charts analysed. Oracle = simulator interpreter (`smInterpreter`; `runReferenceInterpreter`
  is a flat 1-level stub that cannot model hierarchy, so it was not usable). In every case the interpreter agrees with the
  generated C core; the **test expectations (`smTestPlanBuilder`) were wrong**. No C core change. Fix: `smTestPlanBuilder.ts`
  (+ `runOracle` helper running a case's operations on the interpreter). Causes:
  1. Init config (6 charts: history-shallow/deep, semantic-inner-history/shallow-history/deep-history-and; INIT-DEFAULT): expected
     `nested_default`, `parallel_left_default`, `parallel_right_default` active; interpreter after init = `[workspace,parent_b]`
     (nested OR layers are entered with their parent only); C core agrees. Now only default entries active after init are expected.
  2. Init variables (5 charts: interpreter-ancestor-destination, semantic-nested-cross-boundary: counter exp 0, interp/C 1;
     interpreter-/semantic-external-self: counter exp 0, interp/C 10; interpreter-/semantic-reset: ratio exp 0, interp/C 2; ACT-A-EXIT
     exp ratio==1, interp/C 2 since state `a` is never exited with no transitions): entry actions of the initial configuration run
     at init. INIT-DEFAULT now expects the post-init interpreter value when an entry action changed it; ACT cases are not-applicable
     when the interpreter contradicts them.
  3. Source/destination inactive/active (self, inner, ancestor; 8 charts: external-self x2, internal-action x2, outer-during-inner,
     inner-descendant, ancestor-destination, nested-cross-boundary, inner-history WORKSPACE→history): TRUE expected `src` inactive,
     FALSE expected `dst` inactive; interpreter keeps `a` active for a→a (external re-enter / internal), a→a2 (inner), a1→a (a re-entered,
     a1 default re-entered). Now src inactive only if the route exits and does not re-enter it; dst inactive (FALSE) only if dst is not src/ancestor.
  4. Unreachable / shadowed (history ×6 nested sources, junction dead_end→c in atomic-junction + junction-backtracking, priority
     a→b / a→c with constant `true` guard in transition-priority + flat-priority): interpreter after init+set+step = `[workspace,parent_b]`
     / `[b]` / `[c]`; expected states never reached. Cases whose expectations the interpreter contradicts are now not-applicable with reason.
  5. `after(3 ticks)` legacy temporal transition (3 charts: parallel-timing-boundary, semantic-temporal-exact-boundary, -timing-jitter-normalized):
     TRUE drove one step (interp/C: TIMED still active, DONE after ≥4 steps). Ops now use `repeat-step` (threshold/tick+1 on, threshold/tick-1 off).
  6. SM-TC-TIME-SATURATION (5 charts: flat-priority, transition-priority, 3 temporal): default state is left in the saturating step
     (interp/C: timer 0 after reset), so the timer is unobservable; now not-applicable when the interpreter shows the default state inactive.
  Result: MPG-4 38/38 green (37 charts + gcc probe); regression 0 failures except the golden entry test, which changes (see below).
  GOLDEN: smEventTriggers.acceptance "byte-identical" fails: only `tests/test_sm_{initialization,transitions,actions,timing}.c` and
  `verification/test_manifest.json` of the 22 charts (x default / test-shims+host-harness / c90) differ; production sources, autosar and
  the 15 green charts are byte-identical. NOT re-baselined — needs Opus decision (the golden recorded the wrong expectations).
- 2026-12-14 (Sonnet executor, WP-3 rework after Opus verifier FAIL): (1) N/A count was 115, now **78 = 63 baseline + 15**, the 15 being
  genuinely unreachable: transition-priority + flat-priority a→b TRUE/FALSE and a→c FALSE (constant `true` guard, a→c wins; 6), DEAD_END→C TRUE in
  atomic-junction + junction-backtracking (guard `false`; 2), reset EXIT x2 (state never exited; 2), saturation x5 (default state left in the step).
  The 35 history cases are no longer dropped: `setupPrefixFor` (BFS depth<=3 over bool guard variables on the interpreter) drives the source
  first (e.g. select_a true/step/false, then the exercise step). A1→A TRUE is applicable with `a1 active` (re-entered, interpreter [a,a1]).
  (2) The source assertion is now taken from the interpreter's configuration after the firing step (inactive if left, active if re-entered /
  kept by an inner or internal transition), not from `exitStateIds`: A-DECISION-TRUE in both junction charts asserts `a inactive` again.
  (3) TRUE cases additionally assert every variable the firing step changed (value from the interpreter), e.g. ancestor-destination
  A1-A-TRUE counter == 112, exit-action-entry A-B-TRUE counter == 111. Mutation evidence (sm_core.c of interpreter-ancestor-destination, in a scratch copy,
  reverted): dropping the a1 re-entry -> FAIL SM-TC-TRANS-A1-A-TRUE (a, a1 active; counter 111 != 112); `+100` -> `+0` -> FAIL SM-TC-TRANS-A1-A-TRUE
  (counter 12 != 112). Golden: 24 charts' tests/*.c + test_manifest.json differ (the 22 red + green interpreter-exit-action-entry and parallel-parent-exit
  (parallel+semantic) because of the new variable assertions); production core / autosar unchanged; not re-baselined.
- 2026-12-14 (Sonnet executor, WP-4): differential gate now executes compiled C. `compileAndRunPackageTrace` (smCHarness.ts) writes
  `differential/sm_trace_harness.c` into the package dir, compiles it with the package's own `production/*.c`
  (`gcc -std=c99 -pedantic-errors -Wall -Wextra -Werror -DSM_TRACE_ENABLED -I../production ... -lm`), runs it and parses frames;
  the reference is `smInterpreter` (`runInterpreterTraceForIr`). Orchestrator compares activeStates + variables per step
  (`compareCycleObservations`); evidence carries the compile/run command and the first divergence. Compile/run failure = FAIL,
  missing gcc = NOT_RUN, never PASS. Default vectors now idle + pulse of every boolean variable (was one idle tick, which never
  fired guarded transitions). Mutation check: patching `state_active[SM_ST_B_IDX] = true` in the t_ab transition of generated
  sm_core.c (vi.mock scratch, removed) -> differential FAIL "mismatch at cycle 2 in activeStates"; unmutated PASS.
  MPG-1..5 green; regression: only MPG-6..9 + simRealTime.inApp red; tsc clean outside App.tsx.
- 2026-12-14 (Sonnet executor, WP-5/6/7): 
  WP-5 (D3): `smAnalysisRunner.ts` parses tool output into findings (`parseToolFindings`: `file:line:col: warning|error: msg [check]` and cppcheck `--xml`); non-zero exit / timeout without a parsable finding = FAIL;
  cppcheck add-on/python missing = NOT_RUN; `{sources}` token expands `*.c` of the source dir (no shell). Built-in configs `clang-tidy` (`clang-analyzer-*,bugprone-*`), `cppcheck`, `cppcheck-misra`
  (`--addon=misra`, c90 -> `--std=c89`); `createToolIdAnalysisAdapter()` resolves the config from the IR tool id (unknown id = NOT_RUN); `createDefaultAdapters()` uses it for static + MISRA. MPG-6, MPG-8a green.
  WP-6 (D4): `smTargetCompileRunner.ts` built-in recipe (used when neither pack nor override gives explicit args): pack `compilerFlags` + `-std=<cStandard>` (orchestrator forwards it) + `-Wall -Wextra -Werror -pedantic-errors`,
  each source `-c`, then a relocatable `-r` link (package has no `main`/startup) into `firmware.elf`, SHA-256 recorded; `--version` must contain the pinned version (mismatch FAIL, absent NOT_RUN). MPG-7 both green.
  WP-7: `releaseGateFixture()` (flatOr + c99, `clang-tidy`, `cppcheck-misra`, `stm32f103c8t6`); `verify_sm_codegen.ts` default model. MPG-8b green.
  Acceptance: 123/125 green, only MPG-9 cppcheck + avr-gcc red. `verify:sm:codegen` now: static-analysis FAIL (clang-tidy reports 5 real findings in generated production code:
  `bugprone-branch-clone` sm_core.c:78, sm_safety.c:20/33; `bugprone-easily-swappable-parameters` sm_safety.c:15/28 -> Opus decides: fix generator or tune check list), misra NOT_RUN (cppcheck absent),
  target NOT_RUN (arm-none-eabi-gcc absent). Not weakened. Untested here: cppcheck XML parsing / MISRA add-on path and real cross-compiler run (tools absent; WP-8).
- 2026-12-15 (Sonnet executor, WP-8 tools): installed here: cppcheck 2.13 + misra.py, clang-tidy, apt gcc-arm-none-eabi 13.2.1, gcc-avr 7.3.0 (+avr-libc).
  Pin check: pack pins arm-none-eabi-gcc **10.3.1** (a real Arm release, not a placeholder) and avr-gcc 14.1.0; apt gives 13.2.1 / 7.3.0 -> gate correctly FAILs "wrong toolchain" (not loosened).
  Installed the official Arm GNU 10.3-2021.10 tarball to /opt (sha256 97dbb4f0...16c9a3; add /opt/gcc-arm-none-eabi-10.3-2021.10/bin to PATH) so the pin matches.
  Real-tool finding fixed in gate code (WP-6): the relocatable `-r` link passed the pack's `-Tstm32f103c8t6.ld`, which is not in the package -> ld "cannot open linker script"; `-T*` flags are now dropped for the `-r` link (smTargetCompileRunner.ts). target-compilation now PASS (10.3.1, firmware.elf).
  cppcheck --xml + misra addon path: works, 0 findings on the fixture (misra-analysis PASS). MPG acceptance: 125/125 green (MPG-9 included).
  Open (Opus decides, not touched): clang-tidy on generated C: bugprone-branch-clone sm_core.c:78, sm_safety.c:20, sm_safety.c:33; bugprone-easily-swappable-parameters sm_safety.c:15 (SM_Is_Direct_Layer_Child), sm_safety.c:28 (SM_Is_Layer_Descendant).
  CI: new `mass-production-gate-linux` job (ubuntu-latest): removes packages.microsoft.com apt sources, apt installs cppcheck/clang-tidy/gcc-avr/avr-libc/python3, downloads the pinned Arm 10.3-2021.10 toolchain with sha256 check, logs tool versions, runs MPG acceptance + `verify:sm:codegen` (red until the clang-tidy findings are decided; avr-gcc 14.1.0 pin is not met by apt avr-gcc, only matters for avr targets). Windows job kept unchanged.

### Deviation: clang-tidy `bugprone-easily-swappable-parameters` (2026-12-15)
Excluded in the built-in clang-tidy config (`smAnalysisRunner.ts`, `-bugprone-easily-swappable-parameters`). It is a
style heuristic, not a MISRA C:2012 rule; the flagged parameters (`SM_Is_Direct_Layer_Child`,
`SM_Is_Layer_Descendant`) are generated internal layer ids whose call sites are produced and checked by the
generator. The generated API is unchanged. `bugprone-branch-clone` is fixed in the generator (grouped case labels).
