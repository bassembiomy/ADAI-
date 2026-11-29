# DOE module and V-Lab / X-Bridges export: review findings

Review of HEAD 8829735 (branch `automative`), 2026-11-29.

Roles: the Sonnet executor did the review sweep. The Opus advisor gives each finding a verdict and writes the acceptance tests. The Sonnet executor then fixes the code, and the Opus tester verifies the fixes.

Baseline before the review: 11 DOE test files, 114 tests, all passing.

The reproduction tests are in `scratch/doe-review/*.review.test.ts(x)`. That folder is gitignored, so they are a local working copy only. The acceptance tests that the advisor writes go under `src/`.

## Status

| Step | State |
|---|---|
| 1. Review sweep (Sonnet) | done: 22 findings; 40 of 54 reproduction tests fail as expected |
| 2. Verdicts and acceptance tests (Opus advisor) | done: 20 findings kept (4 downgraded, 1 upgraded), R21/R22 cosmetic, 1 new (R23); 3 acceptance files, 94 tests: 73 fail as required, 21 pass (parity and other regressions) |
| 3. Fixes (Sonnet), split into work packages | WP-A done. WP-B, WP-C, WP-D done (WIP commits 1d1bfd1, 58b22c1). Open: one WP-B fix (live-predict fallback condition, see Log) |
| 4. Verification (Opus tester) | WP-A: PASS (db88872). WP-B: FAIL on one item. WP-C: PASS. WP-D: PASS (2026-11-29) |
| Deferred | R15, R16, R20, R21, R22, R23: see "Deferred findings" |

## Findings and verdicts

| ID | Sev | Finding | Sweep status | Advisor verdict (Opus) |
|---|---|---|---|---|
| DOE-R01 | high | `App.tsx:6008-6240`: when the target X-Bridges or V-Lab file exists but is not active, the exported node is lost. `openFileInTab` calls `switchActiveFile` with stale `workspaceFiles`, which overwrites the update that appended the node. The "Exported" toast still shows. | confirmed (React model) | CONFIRMED high. Read App.tsx 6080-6120 / 6190-6230 with 5813-5835 and 5955-5962: the handler queues `setWorkspaceFiles(prev => append)`, then `openFileInTab` -> `switchActiveFile` runs with the render-time `workspaceFiles`, queues `setWorkspaceFiles(updatedFiles)` (a value, applied after the updater, so it replaces it) and `loadStateForFile(stale target)`. The node is lost from the file and from the canvas. Same for a target that is only open in a tab. No App component test exists in the repo; acceptance is a pure helper plus a structural check of the handlers. |
| DOE-R02 | high | GMDH neuron coefficient count, finiteness and `polyOrder` are not validated. The evaluator uses `coeffs[c] \|\| 0` and `polyOrder \|\| 2`. | confirmed | CONFIRMED high (runtime evaluator, spec section 1). |
| DOE-R03 | high | Legacy-result synthesis (`integration.ts:243-345`) has five defects: `beta[0]\|\|0`; null or NaN coefficients pass; `cIdx` drift drops terms; it reads `polynomialOrder` instead of `config.polynomialOrder`, so an order-3 model exports as order 2; Taguchi uses `grandMean ?? 0`. The synthesized payload is never validated. | confirmed | CONFIRMED, DOWNGRADE to medium. Reach is legacy only: App and DOEManager export `results.canonicalResult \|\| results`, which carries `deployment`, and `fitGMDH` writes `gmdh.polyOrder = polynomialOrder`; the order-3 parity test passes. Synthesis runs only for results saved before the canonical deployment existed. |
| DOE-R04 | high | An invalid deployment, or one whose `schemaVersion` is not 1, makes `DOE_MODEL` and `doe_custom` fall back silently to the `toFixed(4)` display equation. | confirmed | CONFIRMED high. |
| DOE-R05 | high | The LAPLACE pre-sync builds its polynomial from the rounded display equation (3.5e-4 off). A factor name with parentheses gives an all-zero polynomial with no diagnostic. | confirmed | CONFIRMED high (the all-zero case silently gives G(s) = 1/1; the rounding gives about 5e-5 absolute coefficient error). |
| DOE-R06 | medium | `doeWorkerClient.ts:65`: a progress message resolves the promise with `undefined` when no `onProgress` callback is given, so the surface result is dropped. | confirmed | CONFIRMED medium. Effect in the App: the worker grid is dropped and PlotlyPlots falls back to its main-thread evaluator (R11). |
| DOE-R07 | medium | `PlotlyPlots` posts results that contain a GMDH `predict` function to the worker. This raises `DataCloneError`, which is swallowed. | confirmed | CONFIRMED, DOWNGRADE to low. Reachable only through the DOEManager fallback path (client.fitGMDH), which the App never uses (it passes calculateGMDH); App results hold a GMDHEngine whose methods are on the prototype and clone fine. Fixed anyway in WP-B (test ready, small). |
| DOE-R08 | medium | `App.tsx:4627-4701` `legacyCompatible` overwrites `residuals` with undefined (also `fits` and `Beta`), so the residual plot is empty. | confirmed | CONFIRMED medium (`details.Beta`, `details.predicted`, `details.residuals` do not exist; the residual plot always shows "No residuals calculated."). |
| DOE-R09 | medium | GMDH with one factor gives an empty network and no diagnostic. An underdetermined GMDH fit gets no degrees-of-freedom diagnostic. On solver failure the fit uses `return 0` or fills with zeros. | confirmed | CONFIRMED medium. Additional evidence: finite data whose squares overflow (1e160) makes `fitGMDH` throw a TypeError in `getEquation` (empty layer after NaN criteria). |
| DOE-R10 | medium | Taguchi SNR substitutes s²=1e-6 (about 80 dB) and stores -Infinity. The validator does not check `snr`. | confirmed | CONFIRMED medium. Also: larger-is-better adds 1e-12 to y^2 (y = 0 gives about -117 dB), target adds 1e-12 (zero deviation gives 120 dB), smaller-is-better with all zeros gives +Infinity; PlotlyPlots draws a missing SNR as 0 dB. |
| DOE-R11 | medium | The surface worker has a second lenient evaluator: `beta\|\|0`, `grandMean??0`, and hold values padded with 0. | confirmed | CONFIRMED medium. Extended: PlotlyPlots.preparePlotlyDataAndLayout (main-thread fallback) has a third copy with the same `beta \|\| 0`, `grandMean ?? 0` and 0-padded hold values; spec section 5 says unplotted factors are held at their midpoint. |
| DOE-R12 | medium | A stored deployment model is not re-validated on load; `deserializeDOEDeploymentModel` is unused. | confirmed | CONFIRMED medium. Resolved by the WP-A evaluator rules (every evaluation re-checks the payload), no separate load hook needed. |
| DOE-R13 | medium | Validator gaps: RSM without `terms` passes; Taguchi `snr`, duplicate levels and name mismatch are not checked; `null` input throws. | confirmed | CONFIRMED medium. |
| DOE-R14 | low-med | Evaluator: a power of 0 becomes 1; a term without `factors` throws `TypeError`; the empty string is accepted as 0. | confirmed | CONFIRMED, UPGRADE to medium: in V-Lab a stored term without `factors` makes `simulateStep` throw BlockEquationError (in X-Bridges it becomes EXECUTION_EXCEPTION). |
| DOE-R15 | low | The diagnostic code `RANK_DEFICIENT` does not match the spec's `RANK_DEFICIENT_DESIGN`, and no condition number is computed. | confirmed | CONFIRMED low, DEFERRED. Renaming the code breaks the xbEngineB recipe table; near-collinear data is already caught (scratch R15 passes). Align the spec or rename in a later pass. |
| DOE-R16 | low | Metrics: R2=1 when SST=0; RMSE uses n; t-critical is 1.96 for df<=0; GMDH ignores `validationSplit`. | confirmed (code reading) | PARTLY REJECTED, low, DEFERRED. RMSE with n is a legitimate definition (root mean square of the residuals), not a defect. R2 = 1 for SST = 0, t-critical 1.96 for df <= 0 and the unused `validationSplit` are real but low. |
| DOE-R17 | low-med | The V-Lab export id uses `Date.now()` with no sequence, and its position is fixed. The X-Bridges export does not de-duplicate ids. | confirmed | CONFIRMED low, included in WP-C/WP-D (cheap). |
| DOE-R18 | low | The X-Bridges node stores the model twice, and only the param copy runs. The deployment object is shared by reference. | confirmed | CONFIRMED low, included (copy only). The double storage in the X-Bridges node stays: both copies are equal at creation and no screen edits the JSON. |
| DOE-R19 | low | The new-file X-Bridges path copies the global X-Bridges nodes into the new file. | suspected | PLAUSIBLE low, fixed by the WP-D helper (a new file holds exactly the exported node). |
| DOE-R20 | low | The `DOEManager` fallback export path is dead code and would diverge from the App handlers. | confirmed (code reading) | CONFIRMED low, DEFERRED (dead in the App). |
| DOE-R21 | low | `cancelledRequestIds` leaks, and the fallback path cannot be cancelled. | suspected | DOWNGRADE to cosmetic, DEFERRED: request ids are unique per client, so a cancelled id is never reused; the Set leak is a few bytes per cancel. |
| DOE-R22 | low | The spec names ports `in_1..in_k`; the implementation uses `in1..inN`. | cosmetic | CONFIRMED cosmetic, DEFERRED (fix the spec text to `in1..inN`). |
| DOE-R23 | medium (gap) | NEW (advisor). The Pareto plot can never render: `fitRSM` produces no `coeffTable` (no SE or t of the coefficients), so PlotlyPlots always shows "Pareto chart requires coefficient table with t-statistics." Spec section 5 requires the Pareto of \|t_i\| = \|beta_i / SE(beta_i)\|. | - | NEW, DEFERRED to WP-E: a missing feature reported honestly in the UI, not a wrong number; needs SE from MSE * diag((X'X)^-1) in coded units with its own acceptance test. |

## Work-package plan (advisor, 2026-11-29)

Scope: every confirmed high and medium finding, plus the cheap lows R07, R17, R18, R19. Deferred: R15, R16, R20, R21, R22, R23 (WP-E).
Rules for the executor: do not change an expected value in any existing test. An existing fixture may be changed only where it is itself an invalid payload under the new rules (listed below). Every new diagnostic code must be a `code: '...'` literal next to its severity, in the style of `modelEvaluator.ts`.

Acceptance files (in the repo, tagged with the finding id):

| File | WP | Tests | Fail now | Pass now (regressions) |
|---|---|---|---|---|
| `src/engine/doe/doeReview.acceptance.test.ts` | WP-A | 44 | 38 | 6 |
| `src/services/doeWorkerClient.review.acceptance.test.ts` | WP-B | 17 | 13 | 4 |
| `src/engine/doe/doeExportReview.acceptance.test.ts` | WP-C (`-t "WP-C"`) and WP-D (`-t "WP-D"`) | 33 | 22 | 11 (8 parity, 3 others) |

Order: WP-A first, because WP-B and WP-C build on the strict evaluator and on `resolveDOEDeploymentModel`. WP-D is independent.

### WP-A: engine, validator, evaluator, legacy synthesis, fitters (R02, R03, R09, R10, R12, R13, R14)

Acceptance: `npx vitest run src/engine/doe/doeReview.acceptance.test.ts` (all 44 tests pass).

1. `evaluateDOEModelDetailed` (modelEvaluator.ts). Keep every existing code and check order (the xbEngineB recipes depend on them). Add:
   - Inputs: a string that is empty or only blanks gives `NON_NUMERIC_INPUT`.
   - RSM, for each term, in this order:
     - `factors` or `powers` is not an array, or their lengths differ: `MALFORMED_TERM_PAYLOAD`.
     - A factor index that is not an integer in [0, k): `INVALID_FACTOR_INDEX`.
     - A power that is not an integer >= 1: `INVALID_TERM_POWER`. There is no `\|\| 1`.
     - `coeff` that is not a finite number: `NON_FINITE_COEFFICIENT`.
     - The existing `NUMERICAL_OVERFLOW` stays for a non-finite result.
   - GMDH:
     - `polyOrder` must be the number 2 or 3; otherwise `INVALID_POLY_ORDER`. There is no `\|\| 2`.
     - Per neuron, after the existing structure and input-index checks: `coeffs` must be an array of exactly 6 (order 2) or 10 (order 3) entries, otherwise `INVALID_COEFFICIENT_COUNT`. Every entry must be `typeof number` and finite, otherwise `NON_FINITE_COEFFICIENT`. There is no `\|\| 0`.
   - Taguchi, after the existing count check:
     - `factorLevels[i].factorName !== factorOrder[i]`: `FACTOR_NAME_MISMATCH`.
     - A `level` that is not finite: `NON_FINITE_LEVEL_STATISTIC`.
     - Two equal `level` values in one factor: `DUPLICATE_FACTOR_LEVEL`.
     - `snr` is not used by the evaluator and is not checked there.
   - All failures return `{ value: NaN, success: false, diagnostic }`. The evaluator never throws.
2. `validateDOEModelResult` (integration.ts):
   - `null` or a non-object gives `[{ code: 'MISSING_MODEL_PAYLOAD', severity: 'error' }]` and does not throw. `deserializeDOEDeploymentModel('null')` then throws `Deserialization error: ...`.
   - RSM: a missing or non-array `rsm.terms` gives `MISSING_RSM_PAYLOAD`.
   - GMDH: `INVALID_POLY_ORDER` and `INVALID_COEFFICIENT_COUNT` as in the evaluator. A null coefficient is already `NON_FINITE_COEFFICIENT`.
   - Taguchi: `FACTOR_NAME_MISMATCH` and `DUPLICATE_FACTOR_LEVEL`. An `snr` that is a number but not finite gives `NON_FINITE_LEVEL_STATISTIC`. An `snr` that is `undefined` or `null` is absent and accepted (JSON stores non-finite numbers as null).
   - Invariant (tested): every payload the validator refuses for a field the evaluator uses, the evaluator refuses too.
3. Legacy synthesis: export `resolveDOEDeploymentModel(input): { deployment } | { diagnostics }`. It replaces the private `resolveDeploymentModel` and is used by both factories and by WP-B. The synthesized deployment is always run through `validateDOEModelResult`; on any error both factories return `{ success: false, diagnostics }`.
   - RSM: Beta must have exactly `1 + 2k + k(k-1)/2` entries, otherwise `INVALID_COEFFICIENT_COUNT`. No `beta[0] \|\| 0`. Interaction indices advance unconditionally. A null, NaN or undefined entry is carried into the payload, so the validator reports `NON_FINITE_COEFFICIENT`.
   - GMDH: `polyOrder = model.config?.polynomialOrder ?? model.polynomialOrder ?? model.polyOrder`. If none of these is present, infer 2 when every neuron has 6 coefficients and 3 when every neuron has 10; otherwise give `INVALID_POLY_ORDER`. Layers are copied as `{ inputs, coeffs }` only.
   - Taguchi: `grandMean = raw.grandMean ?? raw.details?.grandMeanY`, with no `?? 0`, so a missing value gives `NON_FINITE_COEFFICIENT`. `snr = m.meanSN ?? m.snr`, with no `?? 0`, so a missing value leaves `snr` undefined.
4. `fitGMDH` (statistics.ts): the function never throws.
   - k < 2: error `INSUFFICIENT_FACTORS`.
   - n < 6 (order 2) or n < 10 (order 3): error `GMDH_INSUFFICIENT_DATA`.
   - Any non-finite coefficient, prediction or metric, an empty layer, or an exception from the GMDH engine: error `NON_FINITE_FIT`.
   - On every one of these errors: no `deployment`, no `predictions`.
   - Remove `catch { return 0 }`.
   - In `gmdh_core/combi.ts`, `solveLeastSquares` returns an array of NaN instead of zeros when both solves fail. Its only callers are `GMDHEngine` and an unused import in App.tsx.
5. `fitTaguchi`: no epsilon and no 1e-6 variance. A trial SNR is `undefined` whenever its formula is undefined or not finite:
   - Nominal-is-best with a single response (s² undefined), s² = 0, or mean 0.
   - Larger-is-better with any y = 0.
   - Smaller-is-better with all y = 0.
   - Target with zero deviation.

   A level `snr` is the mean of its trials' SNRs only when all of them are defined; otherwise it is absent, both in `details.factorLevels[].means` and in the deployment. `grandMeanSN` and `delta` are undefined if any SNR they use is undefined. One warning `SNR_UNDEFINED` is emitted per fit. Predictions and `meanY` are unchanged.
6. Existing tests to update (approved fixture changes only):
   - `src/engine/doe/xbridgesIntegration.test.ts`: the `gmdh(2)` fixture keeps the first 6 coefficients of each neuron when `polyOrder === 2`.
   - The same file, in the legacy-synthesis fixtures: GMDH gets `layers: [[{ inputs: [0, 1], coeffs: [1, 0, 0, 0, 0, 0] }]]`, and Taguchi gets `grandMean: 1.5` and a second factor level for `B`.
   - `src/engine/xbridges/verification/xbEngineB.test.ts`, section 4: add one recipe per new code in `src/engine/doe`. Raise `found.size` from 41 to the new count and the `statistics.ts` count from 9 to 13. Add `SNR_UNDEFINED` to the warning set. Log one line in `docs/xbridges-verification/PROGRESS-open-findings.md`, because this changes an X-Bridges verification suite.

### WP-B: worker client, surface worker, PlotlyPlots fallback, App result mapping (R06, R07, R08, R10 plot, R11)

Acceptance: `npx vitest run src/services/doeWorkerClient.review.acceptance.test.ts` (all 17 tests pass).

1. `doeWorkerClient.ts` `onmessage`:
   - A message with `progress !== undefined` calls `onProgress` if one is given, and then always returns. It never deletes the pending task and never settles it.
   - `rehydrateGmdhModel` attaches `predict` with `Object.defineProperty(..., { enumerable: false })` on `details.model` and `model`, so the result stays structured-cloneable and `predict` stays callable.
   - Before `postMessage`, a `computeSurface` payload has its `results` reduced to cloneable data: functions are dropped.
2. `evaluateSurfaceGrid` (doeWorker.ts) and the synchronous branch of `preparePlotlyDataAndLayout` (PlotlyPlots.tsx) share one implementation, for example `evaluateSurfaceZ` in doeWorker.ts:
   - The deployment is `results.deployment ?? results.canonicalResult?.deployment ?? resolveDOEDeploymentModel(results)`. If none is available, the grid is all NaN.
   - z is `evaluateDOEModelDetailed(...)`, and NaN when that fails. There is no `\|\| 0`, no `grandMean ?? 0` and no raw-layer order-2 loop.
   - An unplotted factor whose `holdValues[f]` is not a finite number is held at `(min + max) / 2` of data column f (spec section 5).
3. PlotlyPlots `taguchi_main_sn`: an undefined level SNR is drawn as `null` (a gap), not as 0. Draw no grand-mean SN line when `grandMeanSN` is undefined.
4. New module `src/engine/doe/legacyCompatible.ts` exports `toLegacyCompatibleResult(res, actuals, extras?)`. It returns `{ ...res, canonicalResult: res, type: res.modelType, R2, R2Adj, F, P, fits: res.predictions, residuals: res.residuals, actuals }`, plus fields per model type:
   - RSM: `Beta = details.physicalCoefficients` and `Beta_coded = details.codedCoefficients`.
   - GMDH: `model = details.model`.
   - Taguchi: `snRatios`, `factorLevels` and `grandMean = details.grandMeanY` from `details`, and `objective` and `targetValue` from `extras`.

   App.tsx `calculateRSM`, `calculateGMDH` and `calculateTaguchi` use it. The strings `res.details?.residuals`, `res.details?.predicted` and `res.details?.Beta` disappear. The module must contain no ALL_CAPS_WITH_UNDERSCORE string literal, because the xbEngineB coverage scan reads `src/engine/doe`.

### WP-C: X-Bridges / V-Lab export, runtime payload handling, LAPLACE pre-sync (R04, R05, R12, R14 V-Lab, R17, R18)

Acceptance: `npx vitest run src/engine/doe/doeExportReview.acceptance.test.ts -t "WP-C"` (all WP-C tests pass, including the 8 parity regressions).

1. integration.ts exports `resolveDeploymentParam(raw)`:
   - It returns `{ status: 'absent' }` for `undefined`, `null`, `''`, or a `{ value }` wrapper holding one of these.
   - It returns `{ status: 'ok', deployment }` for an object, or for a string that parses to an object.
   - It returns `{ status: 'invalid', diagnostic: { code: 'INVALID_DEPLOYMENT_PAYLOAD', severity: 'error' } }` otherwise.
2. BlockDefinitions `DOE_MODEL.execute` and vlabEquations `doe_custom` use the helper:
   - `absent`: the legacy paths, unchanged.
   - `invalid`: NaN, with fault and diagnostic `INVALID_DEPLOYMENT_PAYLOAD`. In X-Bridges this is a typed diagnostic: add the code to `DOE_TYPED_FAULT_CODES`.
   - `ok`: always `evaluateDOEModelDetailed`, even when `schemaVersion !== 1` (it then gives `UNSUPPORTED_SCHEMA_VERSION`). Never fall back to the equation.
   - In the legacy Taguchi params branch, `snr: m.meanSN ?? m.snr`, with no `?? 0`.
3. integration.ts exports `deriveDOELaplacePolynomial(doeParams, maxDegree)`. It returns `{ ok: true, coefficients }`, with the coefficients ascending (c0..c_maxDegree) in the first factor and every other factor at 0, or `{ ok: false, diagnostic: { code: 'DOE_LAPLACE_SYNC_FAILED', severity: 'error' } }`.
   - With a deployment: it must resolve to `ok`, be an RSM model and pass the validator. Then c0 = intercept, and c_p sums the coefficients of the terms whose `factors` are all 0 with total power p. Terms that involve another factor vanish. Fail if p > maxDegree.
   - Without a deployment: the legacy equation is evaluated as today, but fail if any evaluation throws or is not finite. There is no `values.push(0)`.
   - Non-RSM sources stay ignored, as in the existing test "LAPLACE pre-sync ignores GMDH/Taguchi sources".
4. The XbridgesEngine constructor and the XbridgesWorkspace LAPLACE effect both call `deriveDOELaplacePolynomial`. On failure they leave the LAPLACE parameters unchanged.
   - The engine records the failure and `compile()` returns `{ severity: 'error', code: 'DOE_LAPLACE_SYNC_FAILED', blockIds: [laplaceId] }`. The constructor's diagnostics are lost at compile, so they must be re-emitted there.
   - Keep `src/engine/xbridges/verification/xbDiagnostics.test.ts` green: if the code literal appears in `src/engine/xbridges/*.ts`, add `EXPECTED.DOE_LAPLACE_SYNC_FAILED = 'error'` and a recipe in `testkit/diagnosticRecipes.ts`.
5. `createVLabDOEBlock` gives the default id `doe_vlab_${Date.now()}_${seq}` and a staggered position, as for X-Bridges. Both factories store `structuredClone(deployment)` (also in params), never the caller's object.

### WP-D: App export handlers (R01, R19, R17 in App)

Acceptance: `npx vitest run src/engine/doe/doeExportReview.acceptance.test.ts -t "WP-D"` (all 5 tests pass).

1. New pure module `src/engine/doe/workspaceExport.ts` exports `planDOEExportIntoWorkspace({ files, activeFileId, openTabIds, mode: 'xbridges' | 'vlab', node, newFileId })`. It returns `{ files, targetFile, isNew, openTabIds, node }` and does not mutate its inputs.
   - Target: the active file of the mode, else a file of the mode that is open in a tab, else the first file of the mode, else a new file.
   - A new file is `{ id: newFileId, name: 'Main X-Bridges' | 'Main V-Lab', type: mode, data: { globalXBridgesNodes: [node], globalXBridgesEdges: [] } | { vlabNodes: [node], vlabEdges: [] } }`, with exactly one node (R19).
   - Existing target: the id is de-duplicated against the target's nodes (`id`, then `id_2`, `id_3`, ...; `data.id` too). The position is offset by 40 * (number of `DOE_MODEL` or `doe_custom` nodes already in the target) on x and y.
   - `openTabIds` always contains the target.
2. In App.tsx `handleExportToVLab` and `handleExportToXBridges` (the not-state-sub-workspace branch):
   - `saved = activeFileId ? saveCurrentFileState(workspaceFiles, activeFileId) : workspaceFiles`, then `plan = planDOEExportIntoWorkspace({ files: saved, ... newFileId: \`file_${Date.now()}\` })`.
   - `setWorkspaceFiles(plan.files)` and `setOpenTabIds(plan.openTabIds)`.
   - If the target is the active file, set the live nodes from `plan.targetFile.data`. Otherwise call `setActiveFileId`, `setDiagramModeState(mode)`, `loadStateForFile(plan.targetFile)` and clear `diagramWorkspace.activeTab`.
   - Never call `openFileInTab` or `switchActiveFile` from these handlers.

### Final gate (Opus tester)

- `npx vitest run src/engine/doe src/components/doe src/services/doeWorkerClient.test.ts src/services/doeWorkerClient.review.acceptance.test.ts src/engine/vlab src/engine/xbridges/verification/xbEngineB.test.ts src/engine/xbridges/verification/xbDiagnostics.test.ts src/engine/xbridges/BlockDefinitions.test.ts src/engine/xbridges/powertrain/ec06_doe.test.ts`
- `npx tsc --noEmit`

The scratch reproductions also turn green, except W08 (R21, deferred) and the scratch R16 test (deferred).

## Deferred findings

These are not fixed in WP-A to WP-D. Each one is deferred for the reason given.

| ID | Reason it is deferred |
|---|---|
| DOE-R15 | Low. Renaming `RANK_DEFICIENT` to `RANK_DEFICIENT_DESIGN` breaks the xbEngineB recipe table, and near-collinear data is already caught. Align the spec text or rename in a later pass. Adding a condition number is WP-E. |
| DOE-R16 | Low, partly rejected. RMSE with n is a valid definition. R2 = 1 for SST = 0, t-critical 1.96 for df <= 0 and the unused GMDH `validationSplit` are real but low. WP-E. |
| DOE-R20 | Low. The `DOEManager` fallback export path is dead in the App. Remove it or route it through `planDOEExportIntoWorkspace` when it is next touched. |
| DOE-R21 | Cosmetic. Request ids are unique per client, so a cancelled id is never reused. The Set leak is a few bytes per cancel. |
| DOE-R22 | Cosmetic. Fix the spec text to `in1..inN`; the code is consistent. |
| DOE-R23 | A missing feature, not a wrong number: the UI says the Pareto chart needs a coefficient table. WP-E: SE from MSE * diag((X'X)^-1) in coded units, with its own acceptance test. |

## Checked and correct

- RSM design matrix, coded-to-physical back-transform, and rank handling for n<p, near-collinear data and a duplicated column.
- Taguchi level means and nearest-level lookup.
- Taguchi LTB and STB SNR.
- GMDH propagation is the same in the trainer, the evaluator and the client.
- Parity at 1e-9 between fitted predictions and the exported block, after a JSON round trip:
  - X-Bridges, via `BLOCK_LIBRARY` and `XbridgesEngine`: RSM, GMDH order 2 and order 3, and Taguchi.
  - V-Lab, via `VLabPhysicsEngine`: RSM, GMDH order 2 and order 3, and Taguchi.

## Log

- 2026-11-29: Baseline green (114 tests). Sonnet sweep complete: 22 findings.
- 2026-11-29: Opus advisor verdicts, plus R23 (new). Acceptance tests are written under `src/` (not yet committed): 94 tests; 73 fail for the reasons in the plan, and 21 regressions pass. Existing suites are green with the acceptance files excluded: 115 DOE tests in 11 files, and 544 tests in 14 files including xbEngineB, xbDiagnostics and BlockDefinitions.
- 2026-11-29: WP-A verified by the Opus tester: **FAIL** (returned to the executor). Acceptance 44/44 after one test-helper fix: `gmdhModel(layers, polyOrder = 2)` turned an explicit `undefined` into 2, so the "polyOrder missing" case now deletes the key (and asserts it is gone); no other test changed. Gate (doe, components/doe, doeWorkerClient, vlab, xbridges/verification, BlockDefinitions, ec06_doe; the WP-B/C/D acceptance files excluded): 145 files, 7422 passed, 0 failed; `tsc --noEmit` clean. The executor's extra fixture change in `integration.test.ts` (legacy RSM Beta padded to 6 entries for k=2) is legitimate: 3 entries is invalid under the exact-length rule and no expected value changed. The 8 xbEngineB recipes each produce their code (41 -> 49, statistics.ts 9 -> 13, SNR_UNDEFINED the only new warning). Adversarial cases found gaps in the brief's guarantees:
  1. The evaluator throws `levels is not iterable` when a Taguchi `levels` is a non-array object or number (the validator gives EMPTY_FACTOR_LEVELS).
  2. Invariant: GMDH neuron inputs `['0','1']` evaluate (value 2) though the validator refuses INVALID_NEURON_INPUT; `[0.5, 1]` gives NUMERICAL_OVERFLOW instead. The evaluator needs `Number.isInteger`.
  3. Invariant: a Taguchi level with `meanY` NaN that is not the nearest level evaluates, though the validator refuses it.
  4. `fitGMDH` / `fitTaguchi` throw on `null`, `undefined` or non-array `headers` (`input.headers.slice` in the invalid-dataset branch).
  5. `fitGMDH` with `polynomialOrder` 4 or `'3'` returns no error and a deployment the validator refuses (INVALID_POLY_ORDER).
  6. Legacy Taguchi synthesis throws in `resolveDOEDeploymentModel` and both factories when `factorLevels` holds `null` or `means` is not an array.
  7. A Symbol input throws (`Number(raw)` runs before the type guard).
  Nits, not blocking: the deployment keeps an `snr: undefined` key (absent after JSON); `fitTaguchi` with overflowing responses returns a deployment that the validator refuses, without an error (for WP-E).
- 2026-11-29: WP-A round 2 verified by the Opus tester: **FAIL on one item** (everything else passes).
  - The 7 round-1 defects are fixed. `doeReview.round2.acceptance.test.ts` is the round-1 scratch test plus the ruling below: 74 of 75 pass. Results:
    1. Taguchi `levels` that is a number, object or string gives EMPTY_FACTOR_LEVELS in both the validator and the evaluator.
    2. GMDH inputs `['0','1']` and `[0.5, 1]` give INVALID_NEURON_INPUT in both.
    3. A non-nearest level with `meanY` NaN gives NON_FINITE_LEVEL_STATISTIC in both.
    4. `fitGMDH`, `fitTaguchi` and `fitRSM` with null, undefined, number or non-array headers give INVALID_HEADERS and do not throw.
    5. `fitGMDH` with `polynomialOrder` 4 or `'3'` gives INVALID_POLY_ORDER, with no deployment.
    6. Legacy Taguchi with a `null` factorLevels entry or non-array `means` gives typed diagnostics in `resolveDOEDeploymentModel` and both factories.
    7. A Symbol input gives NON_NUMERIC_INPUT.
  - Ruling on the executor's extra validator rule (integration.ts, GMDH neuron: NUMERICAL_OVERFLOW when `sum(|coeffs|)` is not finite): **rejected; remove it.**
    - Overflow depends on the inputs. The brief keeps NUMERICAL_OVERFLOW as the evaluator's code for a non-finite result. The invariant is "validator refuses => evaluator refuses", not the converse for overflow.
    - The rule refuses valid models. Coefficients `[0,0,0,1e308,1e308,0]` evaluate to 2e306 at inputs (0.1, 0.1), but the rule refuses the payload and so blocks the export.
    - It does not guarantee anything either: `[0,0,0,1e308,0,0]` passes it and still overflows at (1e10, 1), which is the xbEngineB recipe.
    - It has no counterpart for RSM or Taguchi.
  - The round-2 test now asserts the correct invariant:
    - If the validator accepts a payload, the evaluator succeeds or returns NUMERICAL_OVERFLOW (value NaN, no throw).
    - A new test, "overflow is a runtime diagnostic, not a validator rule", requires that the validator accepts that payload, that (0.1, 0.1) evaluates to 2e306, that (1, 2) gives a typed NUMERICAL_OVERFLOW, and that `createXBridgesDOEBlock` does not refuse it.
    - That test is red until the rule is removed. With the rule removed in a scratch copy, `src/engine/doe` and xbEngineB give 470 of 470.
  - Gate (doe, components/doe, doeWorkerClient, vlab, xbridges/verification, BlockDefinitions, ec06_doe; the WP-B/C/D acceptance files excluded): 146 files, 7497 passed, 1 failed (the new red test above), 14 expected fail, 69 skipped. `tsc --noEmit` is clean.
  - Fresh probes found nothing blocking. They covered fitRSM headers, legacy Taguchi synthesis (18 cases) and Taguchi level checks (17 payloads x 3 inputs: duplicates including 0 / -0, strings, null, sparse arrays, -Infinity, grandMean string or null, frozen objects). Nits, not blocking:
    - A `means` getter that throws propagates from `resolveDOEDeploymentModel` (not reachable from JSON).
    - Non-string headers (`[1,2,3]`, `[null,'b','y']`) are accepted as factor names, and the validator accepts a numeric `factorOrder`.
    - The evaluator accepts numeric strings such as `'0x10'` (= 16).
- 2026-11-29: WP-B, WP-C and WP-D verified by the Opus tester. Results: **WP-B FAIL on one item; WP-C PASS; WP-D PASS.**
  - Ruling on the two red WP-C tests (V-Lab R12 "GMDH neuron with 2 coefficients" and R14/R12 "RSM term without factors"):
    - The executor's diagnosis is right. `doe_custom` returns NaN and publishes the fault (INVALID_COEFFICIENT_COUNT or MALFORMED_TERM_PAYLOAD). The solver then throws its typed, recoverable `NonFiniteResidualError` (F-045, DAEAssembler.ts:1834), which names block `d` (doe_custom) and the fault code.
    - The correct invariant is: the run never yields a number for the model. The two tests now assert exactly that through a helper, `expectVLabFault`:
      - No value is returned.
      - The error is a `NonFiniteResidualError` and not a `BlockEquationError`. A `BlockEquationError` was the old TypeError crash for a term without factors.
      - The diagnostic carries `blockId` `d`, `blockType` `doe_custom` and `faultCode` = the code, and the message names the block and the code.
    - Nothing else in the file changed. The file passes 33 of 33.
  - Ruling on the WP-B fallback (`createSurfaceZEvaluator` uses a live `predict` when no deployment resolves):
    - The fallback is acceptable in principle. It never takes precedence over a deployment: a deployment and `predict` returning 999 gave the deployment value, and an invalid explicit deployment gave NaN, not 999. It returns NaN when `predict` throws or returns a non-finite value, null or a string.
    - **Defect (WP-B):** the fallback also runs when `resolveDOEDeploymentModel` *refused* a payload that exists. Probe: GMDH `model.layers` with a 10-coefficient neuron, `config.polynomialOrder: 2` and a `predict` that returns 42. The resolver returns INVALID_COEFFICIENT_COUNT, and the surface still plots 42. That is a model the validator and both exporters refuse.
    - Fix: take `livePredict` only when the resolver's diagnostics are exactly `[MISSING_DEPLOYMENT_MODEL]`, that is, when there is no payload at all. For any other diagnostic, return `() => NaN`. The two PlotlyPlots tests that need the fallback (mocks without layers) resolve to MISSING_DEPLOYMENT_MODEL, so they stay green. Add one acceptance test for the refused-payload case (z all NaN).
  - Audit of WP-B against the brief: R06, R07, R08, R10 plot and R11 conform.
    - R06: a progress message never settles or deletes the request.
    - R07: `predict` is non-enumerable, and the `computeSurface` payload is stripped of functions.
    - R08: `legacyCompatible.ts` maps `predictions`, `residuals`, `physicalCoefficients`, `codedCoefficients`, `snRatios`, `factorLevels` and `grandMeanY`, all of which exist. The `details?.residuals`, `details?.predicted` and `details?.Beta` strings are gone from App.tsx.
    - R10 plot: an undefined level SNR is drawn as null, and there is no grand-mean line when `grandMeanSN` is undefined.
    - R11: the worker and the PlotlyPlots main-thread path share one evaluator, with deployment-first resolution and no `|| 0`. An unplotted factor is held at its data midpoint when its hold value is non-finite or missing: probe c in [2, 6] gave 4.
    - Nit: `stripFunctions` turns typed arrays and Dates into plain objects. This is harmless because the worker reads only the deployment.
  - Audit of WP-C: conforms. Details:
    - R04: `resolveDeploymentParam` gives absent, ok or invalid, and is used by `DOE_MODEL` and `doe_custom`. An invalid or ok payload never reaches the equation. INVALID_DEPLOYMENT_PAYLOAD is in `DOE_TYPED_FAULT_CODES`. The legacy Taguchi branch uses `snr: m.meanSN ?? m.snr`.
    - R05: `deriveDOELaplacePolynomial` is exact from the deployment and needs no factor names, so a name such as "Speed (rpm)" gives [4.2, 2.5, -0.75, 0]. Degree above maxDegree fails. The legacy path fails on a throw or a non-finite value.
    - The engine stores pre-sync failures and `compile()` re-emits them as `{error, DOE_LAPLACE_SYNC_FAILED, blockIds:[lap]}`. On failure, the canvas effect leaves the LAPLACE parameters unchanged and does not loop.
    - The `noSource` skip is sound. It is set only when there is no deployment at either level and no string equation, which is exactly the old `if (equationStr)` skip.
    - R17: the V-Lab id is `doe_vlab_<ms>_<seq>`, with a staggered position.
    - R18: both factories `structuredClone` the deployment.
    - xbEngineB recipes: INVALID_DEPLOYMENT_PAYLOAD (`resolveDeploymentParam('{corrupt')`) and DOE_LAPLACE_SYNC_FAILED (the "Speed (rpm)" legacy equation) each produce their code. The count goes 49 -> 51.
    - xbDiagnostics: `EXPECTED.DOE_LAPLACE_SYNC_FAILED = 'error'`. The live recipe in `diagnosticRecipes.ts` raises it at compile, and its clean variant does not.
  - Audit of WP-D: conforms. The handlers are plain functions, so they read the current render state. In both handlers, `saved = saveCurrentFileState(workspaceFiles, activeFileId)` writes the live canvas into the active file, and then the plan is taken from `saved`. Then:
    1. Target is the active file: `setWorkspaceFiles(plan.files)` and `setVlabNodes` / `setGlobalXBridgesNodes(plan.targetFile.data...)`. Both are plain values from one plan, and no updater or later set overwrites them.
    2. Target is open in another tab: `setWorkspaceFiles(plan.files)` (the active file is saved and the target holds the node), then `setActiveFileId`, `setDiagramModeState`, `loadStateForFile(plan.targetFile)` (the canvas shows the node) and `activeTab: null`. No `switchActiveFile` re-saves stale files. `setDiagramModeState` does not run `syncTabWithMode`, which runs only from the user mode switch.
    3. Target is only in the files list: same as case 2. `plan.openTabIds` adds the target.
    4. No target: the plan appends a new file that holds exactly the node (R19), and the steps are the same as case 2.

    There are no calls to `openFileInTab` or `switchActiveFile` in either handler.
  - Adversarial probes (`scratch/doe-review/zz_verify_bcd.test.ts`, local):
    1. Stored payload corrupt in 11 ways through both engines. The 11 cases are: invalid JSON, `'null'`, `'[]'`, `'42'`, `'{}'`, `rsm` missing, intercept null, schemaVersion 2, GMDH without `gmdh`, a raw object with `terms: 'x'`, and the payload only in `params.params`.
       - X-Bridges gives y NaN and an error-level BLOCK_RUNTIME_FAULT; INVALID_DEPLOYMENT_PAYLOAD is also a typed error for the JSON cases.
       - V-Lab throws `NonFiniteResidualError` with the specific fault code.
       - `deploymentModel.value = ''` counts as absent by the brief, so it runs the legacy (rounded) equation (8.7). Nit: this is reachable only by clearing the field.
    2. LAPLACE with a GMDH or Taguchi source: skipped, with no diagnostic and the parameters unchanged. RSM with 3 factors is exact.
       - Nit: a GMDH block with no `modelType` parameter (hand-edited file) defaults to 'RSM' and gives DOE_LAPLACE_SYNC_FAILED instead of being ignored. This is strict, not lenient. Better: take the model type from the resolved deployment when one exists.
       - Follow-up, not blocking (pre-existing, legacy path only): with no deployment, an equation of degree > maxDegree or a non-polynomial equation is interpolated silently. For example, `Y = X1^4` with maxDegree 3 gives [0, 6, -11, 6]. Fix: evaluate at one extra point (x = maxDegree + 1) and fail with DOE_LAPLACE_SYNC_FAILED if the polynomial does not reproduce it.
    3. Exporting twice into the same file de-duplicates the id (`_2`, `data.id` too) and offsets the position by 40. The inputs are frozen and not mutated.
    4. No file of the mode: a new "Main V-Lab" file is created holding 1 node and is added to the tabs. An empty workspace and a target with `data: null` are both handled.
  - Gate: `npx vitest run src/engine/doe src/components/doe src/services src/engine/vlab src/engine/xbridges src/components/xbridges src/components/vlab` gives 362 files, 9947 passed, 0 failed, 14 expected fail and 69 skipped. No load timeouts occurred in this run. `npx tsc --noEmit` is clean. The four acceptance files (WP-A, WP-A round 2, WP-B, WP-C/D) pass 169 of 169.


- 2026-11-29 (controller): WP-B round 2 - `createSurfaceZEvaluator` uses the live `predict` only when the resolver reports exactly `MISSING_DEPLOYMENT_MODEL`; any refused payload gives an all-NaN grid. New acceptance test added; `src/services src/engine/doe src/components/doe` 1504/1504, `tsc` clean. Opus gate before the fix: 362 files, 9947 passed, 0 failed. Status: WP-A, WP-B, WP-C, WP-D complete. Open follow-ups (non-blocking, from the Opus audit): legacy LAPLACE path with no deployment interpolates a degree above maxDegree without a warning; a GMDH block without a `modelType` param defaults to RSM in the Laplace sync.
