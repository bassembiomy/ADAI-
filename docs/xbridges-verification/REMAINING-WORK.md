# X-Bridges verification — remaining work

**State on 2026-11-29.** Branch `automative`. Every item that can be done without MATLAB is done.

- **Work packages:** 28 of 29 done. Only WP-15 (Simulink goldens) is left; it is `waiting_matlab`.
- **Findings:** 2 open, XBV-419 and XBV-420. Both need a Simulink run to settle the expected behaviour.
- **Decisions:** D1–D28 recorded. None is open.
- **Tests:** full `test:xbridges` has 0 failures and 0 deliberate failures. The known environment-only failures
  (avr-gcc ×3, the c90/c99/c11 strict gate, the CLI gate and one host-compile e2e) are outside `test:xbridges`.

Related documents:

| Document | Use it for |
| --- | --- |
| `docs/xbridges-verification/CHANGES-2026-11-24.md` | what changed on 2026-11-24 and how to test it |
| `docs/xbridges-verification/PROGRESS-open-findings.md` | step-by-step state and log, including 2026-11-28/29; start here in a new session |
| `docs/superpowers/plans/2026-11-25-xbv434-xbv439-implementation.md` | the plan; Part 3 covers the MATLAB follow-ups (WP-M1 to WP-M3) |
| `docs/xbridges-verification/goldens/README.md` | the single MATLAB command and the files to commit |
| `docs/xbridges-verification/ledger.json` → `report.md` | the findings and decisions of record (`npm run -s xbv:report`) |

How the work is run (the user's standing instruction, also in `CLAUDE.md`): Opus plans, writes the acceptance tests
and verifies; Sonnet and Haiku (`xbv-executor`) execute and run the tests; the Opus verifier must PASS a change before
it counts as done.

---

## Done on 2026-11-28 and 2026-11-29

| Item | Result |
| --- | --- |
| PR #25 (XBV-439, author mohamedalgohary380-creator) | reviewed and merged; the loop warm-up no longer accepts a false root (D25) |
| XBV-434 (S2), float32 per operation | fixed: the embedded interpreter and the generated C compute and round every float32 operation, as Simulink `single` (D20 implemented, D23 addendum, D26 rules 1–6); help updated |
| XBV-440 (S2) | fixed: blocks between two loops of one cycle set are solved inside the loop |
| XBV-441 (S2) | fixed: blocks behind a loop run in dependency order |
| XBV-446 (S2, found on the way) | fixed: discrete blocks are no longer re-run in the interpreter's continuous passes |
| XBV-442 (S2), XBV-443, XBV-444, XBV-447, XBV-448 | fixed: PID derivative filter = Simulink on both embedded sides; strict compiles; shared Kalman pivot rule; PID `trapezoidal` refused consistently |
| XBV-445 | closed by decision D27 (EKF expressions stay double, documented) |
| WP-M0 | MATLAB scripts extended: single-precision filter (discriminating ≥ 1339 ULP), division loop |

## What is left (all need MATLAB R2024b on the user's machine)

1. **WP-M1 — the user's MATLAB run (about 30 minutes).** Run the single command in
   `docs/xbridges-verification/goldens/README.md` from the repository root, then commit the CSV and `.meta.json` files it
   writes under `docs/xbridges-verification/goldens/`.
2. **WP-M2 — XBV-419 and XBV-420 (½ day after the run).** The tangent-touch goldens decide whether a signal that only
   touches a Relay or Dead Zone threshold is an event. Fix live or batch to match Simulink, then remove "provisional"
   from the Relay / Dead Zone help (plan Part 3).
3. **WP-M3 — the other goldens (1–2 hours).** The far-root loop, the division loop and the single-precision filter
   (D26 rule 2 and the DTF realisation) are compared; any difference becomes a finding or a documented difference.
4. **WP-15 close.** Gate G becomes `pass` for every block with a golden; the report is regenerated.

Until MATLAB is available nothing else is outstanding.
