# Goldens produced by scripts/xbridges-verification/goldens/tangent_touch.m
# CSVs are evidence and are committed once the user runs the script (WP-C2).

## far_root_loop.m (XBV-436)

`scripts/xbridges-verification/goldens/far_root_loop.m` asks Simulink whether it solves the algebraic loop
`y = c + y -/+ k y^2` (roots 1e3 .. 1e10, the 12 cases of `xbEngineB.test.ts` describe 'e') from a zero start, with
`AlgebraicLoopSolver` `TrustRegion` and `LineSearch`, and what a start at 0.9 x root (IC block) does. Run from the
repository root:

    matlab -batch "run('scripts/xbridges-verification/goldens/far_root_loop.m')"

Output: `far_root_loop_TrustRegion.csv`, `far_root_loop_LineSearch.csv` (+ `.meta.json`). Columns are defined in the
script header (`case_id,root,c,k,wiring,start,guess,status,error_id,error_msg,y`; `#` lines are the settings header).
The test is `src/engine/xbridges/verification/xbGoldenLoop.test.ts`: absent CSVs skip each case by name; where Simulink
converges from zero ADIA must reach the same root; where Simulink fails from zero the XBV-436 target is stricter than
Simulink and the case is skipped by name (ADIA's outcome is only logged). `XB_GOLDEN_DIR` overrides the golden folder.

## filter_single.m (D26 rule 2) and the division case (REMAINING-WORK 5.1)

`scripts/xbridges-verification/goldens/filter_single.m` runs a Discrete Transfer Fcn 0.0001 / (z - 0.9999) (sample time 0.01 s,
200 s) on a single step 0 -> 1000 and a single 1000 + sin(2 pi 0.5 t), and records Simulink's output with two references (all
single, and double rounded at the output) so the golden says which arithmetic Simulink used. The parameters were chosen so the
two references differ by about 1000 float32 ULPs; the test checks that without a golden. Each CSV is about 2 MB. The division case is in `far_root_loop.m` and writes `far_root_division.csv`. Harnesses:
`src/engine/xbridges/verification/xbGoldenFilter.test.ts` and `xbGoldenDivision.test.ts`. Absent files are skipped by name.

### Run every golden script in one MATLAB session

From the repository root (the scripts find the output folder from their own location):

    matlab -batch "run('scripts/xbridges-verification/goldens/tangent_touch.m'); run('scripts/xbridges-verification/goldens/far_root_loop.m'); run('scripts/xbridges-verification/goldens/filter_single.m')"

MATLAB stops at the first script that errors and does not run the rest, so read the console output of each script. Each
script rewrites its own files, so re-running is safe.

### Files to commit after the run

Commit everything the run writes under `docs/xbridges-verification/goldens/` and nothing else:

- `tangent_touch_*.csv`, `tangent_touch_*.meta.json`, `tangent_touch_summary.txt` (24 CSVs and their metas, plus the summary)
- `far_root_loop_TrustRegion.csv`, `far_root_loop_LineSearch.csv`, `far_root_loop_*.meta.json`
- `far_root_division.csv`, `far_root_division.meta.json`
- `filter_single_step.csv`, `filter_single_sine.csv`, `filter_single_step.meta.json`, `filter_single_sine.meta.json`

No `.slx` or other MATLAB model file is written, and none may be committed (the scripts build models in memory and close them).
