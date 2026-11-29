# DOE module and V-Lab / X-Bridges export: review findings

Review of HEAD 8829735 (branch `automative`), 2026-11-29.

Roles: the Sonnet executor did the review sweep. The Opus advisor gives each finding a verdict and writes the acceptance tests. The Sonnet executor then fixes the code, and the Opus tester verifies the fixes.

Baseline before the review: 11 DOE test files, 114 tests, all passing.

The reproduction tests are in `scratch/doe-review/*.review.test.ts(x)`. That folder is gitignored, so they are a local working copy only. The acceptance tests that the advisor writes go under `src/`.

## Status

| Step | State |
|---|---|
| 1. Review sweep (Sonnet) | done: 22 findings; 40 of 54 reproduction tests fail as expected |
| 2. Verdicts and acceptance tests (Opus advisor) | pending. The first attempt stopped on an API rate limit and was relaunched. |
| 3. Fixes (Sonnet), split into work packages | pending |
| 4. Verification (Opus tester) | pending |

## Findings (from the sweep, before verdicts)

| ID | Sev | Finding | Status |
|---|---|---|---|
| DOE-R01 | high | `App.tsx:6008-6240`: when the target X-Bridges or V-Lab file exists but is not active, the exported node is lost. `openFileInTab` calls `switchActiveFile` with stale `workspaceFiles`, which overwrites the update that appended the node. The "Exported" toast still shows. | confirmed (React model) |
| DOE-R02 | high | GMDH neuron coefficient count, finiteness and `polyOrder` are not validated. The evaluator uses `coeffs[c] \|\| 0` and `polyOrder \|\| 2`. | confirmed |
| DOE-R03 | high | Legacy-result synthesis (`integration.ts:243-345`) has five defects: `beta[0]\|\|0`; null or NaN coefficients pass; `cIdx` drift drops terms; it reads `polynomialOrder` instead of `config.polynomialOrder`, so an order-3 model exports as order 2; Taguchi uses `grandMean ?? 0`. The synthesized payload is never validated. | confirmed |
| DOE-R04 | high | An invalid deployment, or one whose `schemaVersion` is not 1, makes `DOE_MODEL` and `doe_custom` fall back silently to the `toFixed(4)` display equation. | confirmed |
| DOE-R05 | high | The LAPLACE pre-sync builds its polynomial from the rounded display equation (3.5e-4 off). A factor name with parentheses gives an all-zero polynomial with no diagnostic. | confirmed |
| DOE-R06 | medium | `doeWorkerClient.ts:65`: a progress message resolves the promise with `undefined` when no `onProgress` callback is given, so the surface result is dropped. | confirmed |
| DOE-R07 | medium | `PlotlyPlots` posts results that contain a GMDH `predict` function to the worker. This raises `DataCloneError`, which is swallowed. | confirmed |
| DOE-R08 | medium | `App.tsx:4627-4701` `legacyCompatible` overwrites `residuals` with undefined (also `fits` and `Beta`), so the residual plot is empty. | confirmed |
| DOE-R09 | medium | GMDH with one factor gives an empty network and no diagnostic. An underdetermined GMDH fit gets no degrees-of-freedom diagnostic. On solver failure the fit uses `return 0` or fills with zeros. | confirmed |
| DOE-R10 | medium | Taguchi SNR substitutes s²=1e-6 (about 80 dB) and stores -Infinity. The validator does not check `snr`. | confirmed |
| DOE-R11 | medium | The surface worker has a second lenient evaluator: `beta\|\|0`, `grandMean??0`, and hold values padded with 0. | confirmed |
| DOE-R12 | medium | A stored deployment model is not re-validated on load; `deserializeDOEDeploymentModel` is unused. | confirmed |
| DOE-R13 | medium | Validator gaps: RSM without `terms` passes; Taguchi `snr`, duplicate levels and name mismatch are not checked; `null` input throws. | confirmed |
| DOE-R14 | low-med | Evaluator: a power of 0 becomes 1; a term without `factors` throws `TypeError`; the empty string is accepted as 0. | confirmed |
| DOE-R15 | low | The diagnostic code `RANK_DEFICIENT` does not match the spec's `RANK_DEFICIENT_DESIGN`, and no condition number is computed. | confirmed |
| DOE-R16 | low | Metrics: R2=1 when SST=0; RMSE uses n; t-critical is 1.96 for df<=0; GMDH ignores `validationSplit`. | confirmed (code reading) |
| DOE-R17 | low-med | The V-Lab export id uses `Date.now()` with no sequence, and its position is fixed. The X-Bridges export does not de-duplicate ids. | confirmed |
| DOE-R18 | low | The X-Bridges node stores the model twice, and only the param copy runs. The deployment object is shared by reference. | confirmed |
| DOE-R19 | low | The new-file X-Bridges path copies the global X-Bridges nodes into the new file. | suspected |
| DOE-R20 | low | The `DOEManager` fallback export path is dead code and would diverge from the App handlers. | confirmed (code reading) |
| DOE-R21 | low | `cancelledRequestIds` leaks, and the fallback path cannot be cancelled. | suspected |
| DOE-R22 | low | The spec names ports `in_1..in_k`; the implementation uses `in1..inN`. | cosmetic |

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
