# SysML v2 progress

| Package | Scope | State |
|---|---|---|
| K1 | Kernel: lexer, parser, model, resolver, validator, library conformance | done: 52 acceptance tests, 94 OMG library files parse and resolve with 0 errors |
| K2 | Kernel: edit, evaluate, matrix, thread, CM, OMG API | done: 34 acceptance tests plus planner probes; unit errata and merge conflicts fixed |
| U1 | Language choice, project persistence, kernel host (Electron + dev) | done |
| U2 | v2 tree, diagrams, symbols, inspector, text editor | done |
| U3 | Verification matrix, X-Bridges/V-Lab binding, native state machine, CM and thread panels | done |
| R1 | Packaging with a Java runtime, e2e, help, release checks | Linux runtime and Electron smoke done; Windows build, help, release checks open |

## Notes
- The OMG Pilot Implementation jar was considered as the engine. Running it was blocked in the build environment, so the
  kernel is ADIA's own Java code, checked against the OMG standard libraries.
- Errors found in the published OMG library (0.64.0): `SI::tonne` conversionFactor is 1.0e-3 (must be 1.0e3), `SI::'astronomical unit'`
  is 149597870691e11 (exponent must go). Library files stay unmodified; the kernel applies a published errata list.
- Comparisons use a relative tolerance of 1e-12 (floating-point rounding only).
- 2026-12-22: opt-in external OMG API access and Help section done. Five help tests (helpCoverage x2, moduleTopics, notationReference,
  referenceTopics) fail identically on f5aa47d, before SysML v2. Baseline for the final regression comparison: f5aa47d.
- Regression vs f5aa47d (18,155 baseline tests): one new failure, ResizablePanel.test.tsx (`shell.properties` id), sent to U5. Seven tests fail on both.
- 2026-12-22: independent review found 12 defects (4 false-TRUE paths, data loss, slow resolution). Kernel part fixed and gated by
  `kernelReview.acceptance.test.ts` and `kernelVerdictOracle.acceptance.test.ts` (random models against an independent oracle).
  App part (U5: canvas ids, stale verdicts, edit races, drafts, history bundle, chart restore, elkjs routing) in progress.
- Rule: a verdict is `true` only if every check was made on resolved, measured data. Anything missing, truncated, unused or failed is `undetermined`.
- App part of the review (U5) and lossless history join (K5) done. Open: second review, full v1 e2e comparison, release checks, Windows build by the user.
- Second independent review: 11 of the 12 earlier fixes hold, verdict "do not ship yet". The earlier claim that every false-TRUE path was closed was
  wrong. Open blockers: simulation sampled at the state-machine tick; merge undone by the next commit. Also: unset values, unmeasured
  requirements, temperature differences, framed concerns / objective constraints / returned verdicts. Packages K6 and U6, gated by
  `kernelReview2.acceptance.test.ts` and `sampling.acceptance.test.ts`. A third review follows.
- K6/K7: `true` is built at one place from a complete evidence record; unevaluated content blocks it (`Unevaluated.java`). `kernelUsable.acceptance.test.ts` guards the opposite error: ordinary models must still be decided. Kernel suites 148/148.
- U6: solver step and sampling check, merge loads its result, commits checked against the branch head, better creation defaults, Retry.
- CmPanel: repository work is serialised (a background refresh could write back the previous branch). Being confirmed by repeated runs of
  `panels.test.tsx`, which failed about 1 in 11 under load before.
- Browser run of 3f060e8 against f5aa47d: 10 failures on both; the two new ones do not reproduce (300-block drag 4/4, sysmlv2-ui 27/27 on 5dbf0f4).
- Third independent review: "do not ship yet". Blocker: a pulse between two samples (40 ms in a 10 s run) still gave TRUE from X-Bridges and V-Lab.
  Also: undo past a merge then commit drops the merged content silently; `:=` start values count although an action assigns the feature;
  unconnected symbols laid out in one row; help gaps. Packages K8 (`kernelReview3.acceptance.test.ts`) and U7
  (`shortEvents.acceptance.test.ts`) done.
- Dependencies: http-cache-semantics 4.3.0 and parse5 8.1.1 clear both high findings (`npm audit fix` itself crashes in npm).
- Re-check of K8/U7: sampling, undo and grid hold (96 random pulses, none TRUE). New blocker: a `bind` is ignored when the attribute has a value of
  its own (false TRUE). Package K9 (`kernelBindings.acceptance.test.ts`, fails until it lands) with an audit of every way a feature gets a value.
  Step budget raised to 1,000,000 so that 0.1 ms controllers over 10 s are decided. U8: overview opens on an empty area.
- Release run on e2cd87f stopped on purpose (theme, security, project-files passed): repeat it after K9/U8.
- Open: K9, U8, re-check, final release checks, Windows build by the user.
