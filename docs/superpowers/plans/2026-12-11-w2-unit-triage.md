# W2 — Unit failures outside SysML: triage (2026-12-11)

Workstream W2 of `2026-12-11-close-remaining-issues.md`. Opus analysis; only test files and the vitest config were
edited, nothing is committed. Production code is untouched; real bugs are briefed for a Sonnet executor below.

## Baseline (before W2 edits)

`npx vitest run` (full suite, this container, Linux, Node 22): 17 249 tests, **21 failed**, 72 skipped;
**55 failed files** (34 of them "No test suite found" / file-level errors of Node scripts and Playwright specs).

## Classification

| File | Test(s) | Class | Root cause | Fix done / brief |
|------|---------|-------|------------|------------------|
| `scripts/adiaLayoutTransformer.test.mjs` | file | RUNNER/CONFIG | `node:test` script collected by vitest ("No test suite found") | Excluded from vitest (`**/*.test.mjs`). `node --test scripts/adiaLayoutTransformer.test.mjs`: 5/5 pass. No npm script runs it (see Follow-ups). |
| `scripts/security_sast_scan.test.cjs` | file | RUNNER/CONFIG | Node assert script collected by vitest | Excluded (`**/*.test.cjs`). `node scripts/security_sast_scan.test.cjs`: passes. No npm script runs it. |
| `scripts/package_scripts.test.cjs` | file | RUNNER/CONFIG + OUTDATED EXPECTATION | Collected by vitest; and it pinned `provision:hil` / `test:hil:bundle` to their old values. `4fa01c43` (2026-10-12, HIL runtime) appended `provision_hil_runtime.cjs` / `verify_hil_runtime.cjs` on purpose (also added `provision:hil:runtime`, `scripts/provision_hil_runtime.cjs`, `scripts/verify_hil_runtime.cjs`). | Expectations updated to the current scripts (+ `provision:hil:runtime`). `node scripts/package_scripts.test.cjs`: passes. No npm script runs it. |
| `scripts/register_file_association.test.cjs` | file | RUNNER/CONFIG + ENVIRONMENT (host OS) | Dev fallback returns the installed electron binary (`require('electron')`), which off Windows is `.../electron/dist/electron` (no `.exe`); the test only accepted `electron.exe` / `ADIA.exe` / `node.exe`. | Expected value now derived from the same real prerequisites in the same order (built `ADIA.exe`, given `electronPath`, installed electron, `execPath`), exact `strictEqual`. Passes with node. No npm script runs it. |
| `src/projectFiles/*.test.cjs` (6 files) | file | RUNNER/CONFIG | Node assert scripts (`process.exit`) collected by vitest | Excluded. All six are in `npm run test:project-files`; all pass with node after the three fixes below. |
| `src/projectFiles/projectFileController.test.cjs` | snapshot save/reload, path-traversal cases | ENVIRONMENT (host OS) | Windows literals `C:\work\…`: the controller uses the host `path`; on Linux `path.resolve('C:\\work\\x')` is `<cwd>/C:\work\x`, so receipt paths differed and the traversal cases (`C:\other`, `C:\work-evil`) were not exercised. | Paths built with `hostPath(...)` = `path.join(TEST_ROOT, ...)` (`C:\` on win32, `/` elsewhere — identical strings on Windows). Passes, including traversal rejections. |
| `src/projectFiles/projectFileUpgradeBackup.test.cjs` | `upgradeBackupPathFor` basename | ENVIRONMENT (host OS) | `path.basename('C:\\work\\Pump.v3-backup.adia')` does not split on `\` off Windows | Uses a host path under `os.tmpdir()`. Passes. |
| `src/projectFiles/windowsFileAssociation.test.cjs` | Test 7 `shellNotified` | ENVIRONMENT (host OS) | `registerAdiaAssociation` sends SHChangeNotify only when `process.platform === 'win32'` (by design) | Expects `shellNotified === (process.platform === 'win32')`. Passes. |
| `src/security/*.test.cjs` (21 files) | file | RUNNER/CONFIG | Node assert scripts collected by vitest | Excluded. 16 run in `npm run test:security`; `opmCodeVerifier` in `test:opm:release`; **not in any script**: `asarGuard`, `electronCertificatePolicy`, `hilHostSimulation`, `toolchainManager`. All 21 pass with node after the fix below. |
| `src/security/toolchainManager.test.cjs` | Test 2–9 install detection | ENVIRONMENT (host OS) | `installationMarker` uses `checkFile` (`avr-g++.exe`) on win32 and the bare `cmd` (`avr-g++`, `esptool.py`) elsewhere; fake installs wrote the `.exe` names, and the missing-toolchain message check looked for `arm-none-eabi-gcc.exe`. | Fixtures write `hostMarker(spec)` (same rule); message check uses the host marker. Passes. |
| `tests/performance/no-renderer-blocking.spec.ts`, `sysml-scalability.spec.ts` | file | RUNNER/CONFIG | Playwright specs collected by vitest (`tests/e2e` was excluded, `tests/performance` not) | Excluded (`**/tests/performance/**`). `npm run test:freeze-gate`: 6/6 pass; `npm run test:sysml:scalability` (`--project=chromium`): 1/1 pass (size 1000, 10 workflows). Run while other Playwright sessions were active, so timings are pessimistic. |
| `src/engine/hil/hilCompilation.test.ts` | Arduino_Uno, Arduino_Mega, STM32F4, STM32F1 | ENVIRONMENT | Hard-coded bundled **Windows** toolchains (`avr-g++.exe`, `arm-none-eabi-gcc.exe`) from `npm run provision:hil`; absent (and not runnable) on Linux | Compiler resolved from `ADIA_AVR_GPP`/`ADIA_ARM_GCC`, the bundled exe (if it exists and runs), else `avr-g++` / `arm-none-eabi-gcc` on PATH; `it.skipIf(!compiler)` with the reason in the test title. Installed Ubuntu `gcc-avr avr-libc gcc-arm-none-eabi libnewlib-arm-none-eabi binutils-avr` in this container: **7/7 pass**. Without them: 4 skipped with reason, 3 pass. |
| `src/engine/hil/hilCompilation.test.ts` | "links mapped ADC input through Read → Step → Write" | hidden false pass (found during triage) | Ran `.\harness.exe` (Windows shell only) inside a catch-all: off Windows the run always failed and the catch hid it, the assertion never ran. | Runs the harness by absolute path, no catch; `skipIf(!HOST_GCC)` with reason. Passes (`321 321`). |
| `src/engine/hil/hilOverrideBehavior.test.ts` | serial overrides | ENVIRONMENT | Hard-coded `toolchains/w64devkit/.../gcc.exe` | Uses bundled w64devkit gcc if present, else host `gcc`; `skipIf` with reason if neither. Passes (`7 321 321 7`). |
| `src/utils/stateMachineCodeGenerator.behavior.test.ts` | 3 avr-gcc compile gates | ENVIRONMENT | Hard-coded bundled `avr-gcc.exe` (`expect(existsSync).toBe(true)`) | Resolved from `ADIA_AVR_GCC`, bundled exe, or `avr-gcc` on PATH (bundled `-I` only when it exists); `skipIf` with reason. With Ubuntu avr-gcc 7.3: 18/18 pass. |
| `src/engine/opm/__tests__/goldenExecution.test.ts` (3), `hostCompilation.test.ts` (2) | differential parity, mandatory compiler | ENVIRONMENT (documented prerequisite) | `resolveRequiredOpmCompiler` (`src/engine/opm/cHostHarness.ts:36`) is fail-closed by contract: off Windows it needs `ADIA_OPM_CC`; it is not set here. | **No test edit** (the contract says these must fail, never skip). `ADIA_OPM_CC=/usr/bin/gcc`: **5/5 pass**. Environment action: set `ADIA_OPM_CC` in CI / dev shells off Windows. Optional brief B5. |
| `src/components/modelExplorer/AppModelExplorer.test.tsx` | renders State Machine explorer | OUTDATED EXPECTATION | `6a98a152` (2026-10-05, explorer scalability) moved expansion of State Machine / Region rows into an effect over the lazily projected `nodesById`; `renderToStaticMarkup` runs no effects, so static markup stops at the "State Machine" row. The test dates from `49b2c85e` (2026-09-24). In a mounted tree `Idle` is shown. | Test mounts with `@testing-library/react` (jsdom) and asserts the `sm:state:state-idle` row shows `Idle`. Passes. |
| `src/components/modelExplorer/AppModelExplorer.actions.test.tsx` | 3 diagram-context creation tests | **REAL BUG** | `resolveCreationContext` returns the V4 root id `pkg-root` to a gateway that names the root `model` | Brief B1 |
| `src/utils/stateMachine/smCTestRuntimeRenderer.test.ts` | strict c90/c99/c11 compile | **REAL BUG** | Generated `test_support.c` calls `snprintf` (C99) in the C90 variant; glibc does not declare it under `-std=c90` (`-Werror=implicit-function-declaration`). Passed on Windows only because MinGW declares `snprintf` anyway. | Brief B2 |
| `src/utils/stateMachine/smGeneratedVerification.e2e.test.ts` (1), `src/utils/stateMachineCodeGenerator.test.ts` "CLI exits 1 …" (1) | fail-closed acceptance | **REAL BUG** | `deriveAcceptance` accepts a bundle whose static analysis / MISRA are `NOT_RUN` because not configured (and target compile `NOT_RUN`). Masked on Windows, where the sanitizer gate is `NOT_RUN`; on Linux ASan/UBSan pass, so `acceptance` becomes `true` and the CLI exits 0. | Brief B3 |
| `src/help/helpCoverage.test.ts` | requires fresh live UI evidence | **REAL defect (help coverage gap)** | The live-UI fingerprint differs from `docs/help/2026-10-06-live-ui-reconciliation.json`: 30 new / 7 removed control sites, **19 unreviewed** (no help). The gate works as designed. | Brief B4 |

## Defect briefs (Sonnet executor)

### B1 — Model tree: creating from a model-level diagram row uses the V4 root id

- Where: `src/components/modelExplorer/AppModelExplorer.tsx:150-166` (`resolveCreationContext`).
- Cause: for a V3 / gateway repository (`definitions`, root package `model` — what `App.tsx:4975` passes) the function
  migrates to V4 (`migrateV3ToV4` names the root `pkg-root`, `persistence/migrateV3ToV4.ts:63`) and returns
  `resolveInteractionContext(...).ownerId` unchanged, i.e. `pkg-root`. The gateway does not know `pkg-root`, so
  "Block" / "Requirement" from the context menu of a model-owned BDD / requirements diagram row dispatches nothing.
- Expected: the owner returned to the gateway is in gateway ids — `pkg-root` → `model` when the input repository is
  not V4 (the same mapping as `toGatewayId` in `src/components/sysml/sysmlCommandAdapter.ts:5-8`; reuse it, don't
  duplicate). V4 input keeps V4 ids.
- Tests that show it: `AppModelExplorer.actions.test.tsx` "resolves diagram rows to a legal semantic owner plus the
  initiating diagram" (gets `{ownerId:'pkg-root'}`), "creates a model-owned Block from a BDD diagram row…" and
  "…Requirement from a requirements diagram row…" (`calls` is `[]`). Verified by a temporary probe (reverted): with
  that mapping all 38 tests of the file pass.
- Acceptance: the three tests pass unchanged; add a case that a V4 repository input still returns `pkg-root`.
  In the app: right-click a model-level BDD row → Block creates a Block owned by `model` and shows it on that BDD.

### B2 — C90 test runtime uses `snprintf`

- Where: `src/utils/stateMachine/smCTestRuntimeRenderer.ts:119, 131, 144` (`ADIA_AssertBool`, `ADIA_AssertU32`,
  `ADIA_AssertDouble` in the rendered `test_support.c`).
- Cause: `snprintf` is C99; the renderer offers `c90` (`renderStandardHeaders`, l.15-35) but the body is the same for
  all standards. glibc hides `snprintf` under `-std=c90`.
- Expected: the C90 variant compiles with `gcc -std=c90 -Wall -Wextra -Werror -Wpedantic -Wconversion
  -Wsign-conversion -Wshadow -Wvla` (the test's flags) and prints the same failure messages. E.g. for `c90` write the
  message directly with `fprintf(stderr, ...)` from the assert helpers (or `sprintf` with bounded `%.*s` field widths
  that provably fit the buffer); keep `snprintf` for c99/c11. No behaviour change for c99/c11.
- Test that shows it: `smCTestRuntimeRenderer.test.ts` "compiles test_support and mcal_test_stub with strict host
  flags under c90, c99, and c11" (`test_support.c:36:15: error: implicit declaration of function 'snprintf'`).
- Acceptance: that test passes on Linux gcc; update the golden snapshot(s) of the c90 runtime if any.

### B3 — Verification acceptance is not fail-closed for unconfigured static / MISRA / target gates

- Where: `src/utils/stateMachine/smVerificationAggregator.ts:91-118` (`deriveAcceptance`, steps 4 and 5);
  `src/utils/stateMachine/smPipelineOrchestrator.ts:125-128` passes `requireTargetCompile` only when a target is set.
- Cause: static analysis / MISRA `NOT_RUN` rejects only when `act.details !== null`; the "not configured" activity
  (`createNotRunActivity`, `smVerificationEvidence.ts:116`, `details: null`) is therefore accepted. Target
  compilation `NOT_RUN` is accepted unless a target is configured.
- Expected (documented policy): `docs/CODEGEN_MCU_VERIFICATION_GATE.md:83` — `NOT_RUN` "Mandatory tool or
  verification gate is not configured or not installed … Strictly rejects acceptance"; l.101 "Static analysis and
  MISRA compliance analysis must achieve PASS"; l.103 "If target cross-compilation is missing or unconfigured, the gate
  is marked NOT_RUN and delivery is rejected". `overallStatus` must not be `PASS` then.
- Tests that show it: `smGeneratedVerification.e2e.test.ts:117` (`acceptance` true; observed statuses: all host gates
  PASS incl. sanitizers, static/MISRA/target `NOT_RUN`, hardware `PENDING`, overall `PASS`) and
  `stateMachineCodeGenerator.test.ts:221` (CLI `scripts/verify_sm_codegen.ts:166` returns 0).
- Note: `smPipelineOrchestrator.test.ts:102/118` expects `acceptance === true` with `flatOrFixture()` whose
  verification config leaves `staticAnalysisToolId` / `misraToolId` / `targetId` null, so its mock static/MISRA/target
  adapters are never called. After the fix, configure those ids in that test's model (the mocks already return PASS)
  — that is the intent of the test, not a weakening.
- Acceptance: both failing tests pass on Linux; aggregator unit tests cover "not configured → rejected" for static,
  MISRA and target; `smPipelineOrchestrator.test.ts` passes with tool ids configured.

### B4 — Help coverage: 19 new UI controls without help

- Where: `src/help/helpCoverage.test.ts:15`; evidence `docs/help/2026-10-06-live-ui-reconciliation.json`.
- Unreviewed sites (from `npx tsx scripts/help/generateLiveUiCoverage.ts`, output restored afterwards):
  `src/App.tsx` — requirement attachment iframe `onLoad`, IBD block `rect` click/context menu, IBD symbol menu `div`
  and its "show value properties" button, `RequirementReferencePicker` on the block description, attachment
  add/open/remove buttons (×3), `FlowPropertiesEditor` on the block panel;
  `src/components/reporting/ReportDialog.tsx` — dialog `div` mousedown, report scope radio;
  `src/components/sysml/BlockPropertiesEditor.tsx` — value-property direction select;
  `src/components/sysml/FlowPropertiesEditor.tsx` — name input, type select, direction select, delete, add;
  `src/components/sysml/IbdConnectorEditor.tsx` — connector end select;
  `src/components/sysml/RequirementReferencePicker.tsx` — requirement select.
- Expected: each control reviewed and documented (or excluded with a reason > 20 chars) per the existing process:
  add entries to `AUTHORED` in `scripts/help/reviewLiveUi.ts`, run it (it rewrites `src/help/liveUiTopics.ts`,
  `docs/help/audit/live-ui-additional-review.json` and may add help bindings to the TSX sources — review that diff),
  then `npx tsx scripts/help/generateLiveUiCoverage.ts` must report `unreviewed: 0`; help text describes what the
  control really does (verify in the app). Do not regenerate the fingerprint without the review.
- Acceptance: `npm run test:help` passes.

### B5 (optional, test-support code) — OPM qualification compiler not found on PATH off Windows

- Where: `src/engine/opm/cHostHarness.ts:36-66` (`resolveRequiredOpmCompiler`, used only by OPM tests).
- On win32 it falls back to `where gcc`; elsewhere only `ADIA_OPM_CC`. Either set `ADIA_OPM_CC` in CI/dev (no code
  change), or add the symmetric fallback (`gcc`, then `cc` on PATH, checked with `--version`) and keep failing closed
  when none is found. Decide with the user; tests pass today with `ADIA_OPM_CC=/usr/bin/gcc`.

## Follow-ups (not done: package.json is outside the allowed edit set)

- Node test scripts collected by no npm script: `scripts/adiaLayoutTransformer.test.mjs` (`node --test`),
  `scripts/package_scripts.test.cjs`, `scripts/register_file_association.test.cjs`,
  `scripts/security_sast_scan.test.cjs`, `src/security/asarGuard.test.cjs`,
  `src/security/electronCertificatePolicy.test.cjs`, `src/security/hilHostSimulation.test.cjs`,
  `src/security/toolchainManager.test.cjs`. Suggest a `test:node` script that runs every `*.test.cjs` with `node`
  and every `*.test.mjs` with `node --test`, and adding it next to `vitest run` in CI, so excluding them from vitest
  does not leave them unrun.
- Cross compilers for CI on Linux: `apt-get install gcc-avr avr-libc binutils-avr gcc-arm-none-eabi
  libnewlib-arm-none-eabi` (installed in this container), plus `ADIA_OPM_CC=gcc`.

## Suite after W2 edits

Full `npx vitest run` after the edits (`resources/engineering-patterns/manifest.json` reverted after each run):
0 file-level errors from Node scripts / Playwright specs (34 before). Failures in the W2 scope: **12 tests, all
classified above and expected**:

- B1: `AppModelExplorer.actions.test.tsx` (3)
- B2: `smCTestRuntimeRenderer.test.ts` (1)
- B3: `smGeneratedVerification.e2e.test.ts` (1), `stateMachineCodeGenerator.test.ts` CLI (1)
- B4: `helpCoverage.test.ts` (1)
- environment `ADIA_OPM_CC` unset: `goldenExecution.test.ts` (3), `hostCompilation.test.ts` (2) — 5/5 pass with
  `ADIA_OPM_CC=/usr/bin/gcc`.

The same run also collected the other workstreams' new acceptance tests (`src/engine/sysml/review/behavior2`,
`parametric`, `remaining` `.review.test.ts`, 95 failing by design, untracked at the time); they are not W2.
All Node test scripts pass with `node` / `node --test`; both Playwright performance specs pass with Playwright.
