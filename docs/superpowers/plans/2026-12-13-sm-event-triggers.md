# Executable transition triggers in Generate C/H (Stateflow-like events)

Date: 2026-12-13 · Branch: `automative` · Baseline commit: `56fb110f4f959508b084d6b63a50725d5a09986c`
Owner of plan and acceptance tests: Opus (planner). Executors: Sonnet / Haiku. **Executors must not edit**
`src/utils/stateMachine/smEventTriggers.acceptance.test.ts`, `src/utils/stateMachine/smEventTriggersAcceptanceCorpus.ts`
or `src/utils/stateMachine/__fixtures__/smEventTriggers.triggerless-golden.json` (never regenerate the golden).

## 1. Goal

`TransitionData.trigger` (UML 2.5.1 §14.2.3.8; kinds `signal` / `call` / `change` / `time`) is edited in the transition
panel (App.tsx "Event Trigger") and saved, but Generate C/H ignores it (warning `TRIGGER_NOT_EXECUTED`). Make the
generated C code execute triggers with MATLAB Stateflow event semantics, without changing anything for charts that
have no trigger.

Hard constraints:
- every existing test keeps passing (baseline below);
- generated output for trigger-less charts is byte-identical (golden test, 37 charts × 4 generator variants);
- parallel (AND) states, internal transitions, shallow / deep history, hierarchical states and X-Bridges states work
  with triggers.

## 2. Baseline (2026-12-13, before any change)

| Command | Result |
|---|---|
| `npx vitest run src/utils/stateMachine` | 79 files, **3237 passed, 6 skipped** (125 s) |
| `npx vitest run src/utils/stateMachineCodeGenerator.repositoryIsolation.test.ts src/utils/stateMachineCodeGenerator.phase2.test.ts src/utils/stateMachineCodeGenerator.golden.test.ts src/utils/stateMachineCodeGenerator.behavior.test.ts src/utils/stateMachineCodeGenerator.test.ts src/engine/hil src/engine/trmSim/smRequirementLinks.test.ts src/engine/trmSim/trmSimLoop.e2e.test.ts src/engine/opm/__tests__/generatorBoundary.test.ts src/engine/xbridges/verification/xbUniversalB.test.ts src/services/mrPldA5414465340Project.test.ts` | 23 files, **200 passed, 7 skipped** |
| `npx vitest run src/utils/stateMachine/smEventTriggers.acceptance.test.ts` | 43 tests: **5 green** (golden, 2 "no event API" guards, 2 history controls), **38 red** |

Pre-existing finding (not part of this work, do not fix here): with `verification.cStandard = 'c90'` the generated
`sm_core.c` does not compile under `gcc -std=c90` (`UINT32_MAX` used in `SM_Step`; `stdint.h` is not included in C90
mode). The acceptance tests therefore compile under C99 and C11 only.

## 3. Semantics specification

Terms: a **wake-up** is one execution of the chart. `SM_Step(instance, delta_ms)` is the *tick* wake-up (unchanged:
it advances the state timers by `SM_TICK_MS`, then executes). `SM_Dispatch(instance, event)` is an *event* wake-up.

### 3.1 Events and API (only when at least one transition has a `signal` or `call` trigger)
- `sm_config.h`:
  ```
  typedef enum {
      SM_EVT_NONE = 0,
      SM_EVT_SIG_<NAME>,  ...   /* signal triggers, sorted by C name */
      SM_EVT_CALL_<NAME>, ...   /* call triggers, sorted by C name */
  } SM_Event_t;
  #define SM_NUM_EVENTS <count including SM_EVT_NONE>U
  ```
  `<NAME>` = `toCIdentifier(name).toUpperCase()` (respect `smCIdentifierPolicy` length limits). Signal name = the
  repository Signal's name: `signalNames.get(signalId)` when the caller passes a `signalNames` map; when no map is
  passed, the `signalId` itself if it is a C identifier. Call name = `operationId` (free text in the UI, must be a C
  identifier). One enumerator per distinct name.
- `struct ADIA_Instance` gets `SM_Event_t current_event;`.
- `sm_core.h`: `SM_Error_t SM_Dispatch(ADIA_Instance_t *instance, SM_Event_t event);`
- `SM_Dispatch`: `NULL` → `SM_ERR_NULL_INSTANCE`; `event == SM_EVT_NONE` or `event >= SM_NUM_EVENTS` →
  `SM_ERR_INVALID_ARGUMENT` with no state change and no fault latch; latched fault / error → same handling as
  `SM_Step` (enter fault, return the error); state consistency check as `SM_Step`; **no timer advance**; sets
  `current_event = event`, samples change triggers (3.3), executes the root layer, resets `current_event` to
  `SM_EVT_NONE`, fault handling as `SM_Step`. `SM_Step`, `SM_Init`, `SM_Reset` keep `current_event == SM_EVT_NONE`.

### 3.2 Eligibility and order
- On a wake-up with event E (E = `SM_EVT_NONE` for a tick) a transition is eligible iff its trigger is `signal`/`call`
  with event E, or it has no signal/call trigger (no trigger, change trigger, time trigger). A plain tick never fires
  a signal/call-triggered transition. The guard must hold in addition (`trigger && guard`); time triggers combine with
  the guard as the legacy `and` mode.
- Order is the existing runtime order, which is Stateflow's: per active state *outer transitions → during action →
  (X-Bridges step) → inner transitions (incl. internal) → child layers*; parent before child; transitions of one state by
  `order`; AND regions in execution order (`priority`) — an event is broadcast to every active region; at most one
  transition per active OR chain per wake-up.
- During actions run on every wake-up (tick or event) in which the state takes no outer transition (Stateflow).
- **X-Bridges dataflow (`SM_XB_<S>_Step`) runs on tick wake-ups only** (it is sample-time driven; stepping it on events
  would integrate extra time). Gate the existing call with `if (instance->current_event == SM_EVT_NONE)` — only when
  the event API exists, so trigger-less output stays identical. X-Bridges `Enter` (memory `reset`) runs on any entry,
  including entries caused by events.
- Junction routes: only the first segment (state → junction) may carry a trigger; it gates the whole route.
- Internal transition with trigger: action only, no exit / entry, state timer kept. External self-transition: exit,
  action, entry, timer reset. History: entering a history junction through an event-triggered transition restores
  exactly as a guard-triggered one does.

### 3.3 Change trigger `when(expr)` (bare `expr` also accepted)
- Rising edge of a Boolean expression (UML ChangeEvent). Per change-triggered transition k:
  `bool change_prev[K]; bool change_edge[K];` in the instance (only when K > 0).
- `SM_Init` / `SM_Reset`: after variables are initialised and the default entry ran, `change_prev[k] = expr_k`,
  `change_edge[k] = false` (an expression already true at initialisation is not an edge).
- At the start of every wake-up (tick after the timer update, and dispatch), before executing:
  `cur = expr_k; change_edge[k] = cur && !change_prev[k]; change_prev[k] = cur;` for every k, whatever state is active.
- Transition k is enabled iff `change_edge[k] && guard`. An edge not consumed in that wake-up is lost (not deferred).

### 3.4 Time trigger `after(n unit)` / `at(n unit)`
- Units: `ms`; `s` or `sec` (×1000); `tick` or `ticks` (×`tickMs`). n is a positive decimal; threshold_ms =
  n×unit must be a positive integer multiple of `tickMs` (round to ms with `Math.round` after scaling, then check).
- `after`: reuses `temporalThresholdMs` (`state_timers[src] >= threshold`), i.e. exactly the legacy `after` machinery.
- `at`: fires only when `state_timers[src] == threshold` (needs a comparison flag in the IR, e.g.
  `temporalComparison: 'ge' | 'eq'`, default `'ge'`).
- Timers advance only in `SM_Step`, so a time trigger counts ticks, never events.

### 3.5 Validator (replaces `TRIGGER_NOT_EXECUTED`; all are `severity: 'error'`, `elementId` = transition id)
| Code | When |
|---|---|
| `TRIGGER_INCOMPLETE` | unchanged |
| `TRIGGER_SIGNAL_UNRESOLVED` | signal name cannot be resolved (map given and id absent, or no map and id not a C identifier) |
| `TRIGGER_OPERATION_INVALID` | `operationId` is not a C identifier |
| `TRIGGER_CHANGE_MALFORMED` | `when(...)` unbalanced / empty, parse error, unknown variable |
| `TRIGGER_TIME_MALFORMED` | not `after(<n> <unit>)` / `at(<n> <unit>)`, n not a positive number, unknown unit |
| `TRIGGER_TIME_NOT_TICK_MULTIPLE` | threshold not a whole number of ticks |
| `TRIGGER_TIME_CONFLICT` | time trigger on a transition whose `type` is `after`/`and`/`or` or has `afterTicks` |
| `TRIGGER_ON_PSEUDOSTATE` | trigger on a transition whose source is a junction / pseudostate (UML 2.5.1 §14.5.11) |
| `TRIGGER_EVENT_NAME_CLASH` | two distinct signals (or operations) map to the same enumerator |

`TRIGGER_NOT_EXECUTED` disappears. Any trigger error blocks generation (files = []), through the shared
`runSmFrontEnd`, so Generate C/H and AUTOSAR both see it.

### 3.6 AUTOSAR
AUTOSAR components have no RTE event ports: `generateAutosarSwc` / `generateAutosarCore` return error
`AUTOSAR_EVENT_TRIGGERS_UNSUPPORTED` (no files) when a chart has a signal/call trigger. Change and time triggers are
supported (they run in the periodic runnable).

### 3.7 Byte-identity
No trigger anywhere → no new enum, member, function, include, comment or blank line in any file of any generator
(production, tests/, verification/, flat aliases, AUTOSAR). Change/time-only charts get no `SM_Event_t` /
`SM_Dispatch` either.

### 3.8 Out of scope (report to the user, do not implement)
- The TypeScript interpreter / in-app simulation (`smInterpreter`, `smReferenceInterpreter`, `smAppAdapter`) still
  ignores triggers, so simulation and generated code differ for charts with triggers until a follow-up adds event
  injection to the simulator. The differential gate of the verification pipeline is not asserted for triggered charts.
- C90 compilation of the core (pre-existing).

## 4. Files to change

- `src/types/sm_types.ts` — none (model is already there).
- `src/utils/stateMachine/smSemanticModel.ts` — IR: per transition resolved event (`eventEnum?: string`), change-trigger
  index / parsed expression, `temporalComparison`; per model `events: {enumName, kind, sourceName}[]`,
  `changeTriggers: {transitionId, expression}[]`. Keep `cloneSemanticModel`/serialisation in step.
- `src/utils/stateMachine/smSemanticBuilder.ts` — resolve triggers (option `signalNames`), map time triggers onto
  `triggerMode`/`temporalThresholdMs`, parse change expressions with the chart symbols.
- New `src/utils/stateMachine/smEventTriggers.ts` — trigger parsing/resolution shared by builder and validator
  (time grammar, `when(...)` unwrapping, C-name derivation, clash detection).
- `src/utils/stateMachine/smSemanticValidator.ts` — `validatePseudostates(model, options?)` new codes (3.5).
- `src/utils/stateMachine/smFrontEnd.ts` — `FrontEndOptions.signalNames`, passed to builder and validator.
- `src/utils/stateMachineCodeGenerator.ts` — `generateMISRACCode` option `signalNames` forwarded to the front end.
- `src/App.tsx` — pass `signalNames` (Signal definitions of `canonicalSysmlRepository`: id → name) to both
  `generateMISRACCode` calls (Validate at ~8174 and Generate at ~13113). No UI change.
- `src/utils/stateMachine/smCGenerator.ts` — config enum/member, core header prototype (`renderCoreHeader` needs the IR:
  add an optional second parameter, keep `renderCoreHeader()` output unchanged for callers without events), enabling
  condition in `renderTransitionEnabled`, change sampling, `SM_Dispatch`, X-Bridges step gate.
- `src/utils/stateMachine/xbCGenerator.ts` — only if the gate needs a helper; the X-Bridges sources themselves must not
  change.
- `src/utils/stateMachine/smTestPlanBuilder.ts`, `smCTestSuiteRenderer.ts`, `smCTestRuntimeRenderer.ts`,
  `smTestManifest.ts` (WP4) — drive event-triggered transitions with `SM_Dispatch`.
- `src/utils/stateMachine/autosar/autosarPackage.ts` (WP3) — `AUTOSAR_EVENT_TRIGGERS_UNSUPPORTED`.

## 5. Work packages

Each executor: read sections 3 and 4, implement only its WP, run its WP command and the full regression commands
(section 6) before handing back. Never edit the planner-owned files. If an acceptance test looks wrong, stop and
report; do not work around it.

### WP1 — model, front end, validator (Sonnet)
Brief: create `smEventTriggers.ts` with pure functions: `parseTimeTrigger(expr, tickMs)` →
`{kind:'after'|'at', thresholdMs} | {error code}`; `unwrapChangeExpression(expr)`; `resolveEventName(trigger,
signalNames)`; `eventEnumName(kind, name)`. Extend `validatePseudostates(model, { signalNames })` with the codes of 3.5
(drop `TRIGGER_NOT_EXECUTED`); change expressions are parsed with the same symbol table the builder uses
(`parseCondition`). Add `signalNames` to `FrontEndOptions`, `buildSemanticModel` options and `generateMISRACCode`
options. Extend the IR (section 4) and fill it in the builder; time triggers set `triggerMode` (`after` without guard,
`and` with guard) and `temporalThresholdMs`. Wire `signalNames` in App.tsx.
Done when: `npx vitest run src/utils/stateMachine/smEventTriggers.acceptance.test.ts -t "validator"` is green and the
golden test stays green.

### WP2 — C generator and runtime (Sonnet)
Brief: in `smCGenerator.ts` emit, only when the IR has events / change triggers, the declarations of 3.1 and 3.3;
`renderTransitionEnabled` prefixes `(instance->current_event == SM_EVT_...)` for signal/call and uses
`instance->change_edge[k]` for change triggers and `==` for `at`; add the change sampling helper (static function, called
from `SM_Step` after the timer loop and from `SM_Dispatch`), its initialisation at the end of `SM_Init`/`SM_Reset`
default entry; `SM_Dispatch` as in 3.1; for X-Bridges states gate the `SM_XB_*_Step` + its error check + trace with
`current_event == SM_EVT_NONE` when events exist. Keep MISRA style (braces, `U` suffixes, no VLAs, C99/C11 clean
under `-Wall -Wextra -Werror`). Byte-identity: write every new line through conditionals that yield `null` for
trigger-less IRs.
Done when: all acceptance tests except the AUTOSAR and verification-package ones are green.

### WP3 — X-Bridges and AUTOSAR paths (Sonnet)
Brief: confirm the X-Bridges tests (`-t "X-Bridges"`) are green with WP2 and that no `sm_xbridges.c/h` content
changes for triggered charts compared with the same chart without triggers (diff by hand). In
`autosar/autosarPackage.ts` (`generateAutosarCore`) fail with `AUTOSAR_EVENT_TRIGGERS_UNSUPPORTED` when any transition
has a `signal`/`call` trigger (message: AUTOSAR components have no RTE event port for UML signal/call events; use a
guard on an input or a change trigger). Run `npm run test:xbridges` and `npx vitest run src/utils/stateMachine/autosar`.
Done when: `-t "X-Bridges"` and `-t "AUTOSAR generation"` are green.

### WP4 — generated verification package (Sonnet)
Brief: the generated host test suite (`tests/test_sm_transitions.c` etc., built by `smTestPlanBuilder` →
`smCTestSuiteRenderer`) must cover triggered transitions: add a test-plan operation `dispatch-event` (rendered as
`SM_Dispatch(&inst, SM_EVT_...)`) used for signal/call-triggered transitions (set the guard variables first, as today);
time triggers use the existing step loop with the trigger's threshold; change triggers: if the expression is
`<bool var>` or `<var> <cmp> <const>`, set it false, step, set it true, step; otherwise mark the transition
"not automatically covered" in the manifest (no failing test). Event names in the test runtime must come from the IR.
Done when: `-t "verification package"` is green and `npm run test:sm:verification` is green.

### WP5 — final verification (Opus)
Run section 6, review the diff (byte-identity reasoning, Stateflow order), Validate + Generate C/H in the app on a
chart with triggers, update this plan's log.

## 6. Acceptance commands

```
# acceptance (all 43 must pass)
npx vitest run src/utils/stateMachine/smEventTriggers.acceptance.test.ts

# regression — counts must be baseline + nothing failing
npx vitest run src/utils/stateMachine            # expect 3237 + 43 new passed, 6 skipped, 0 failed
npx vitest run src/utils/stateMachineCodeGenerator.repositoryIsolation.test.ts src/utils/stateMachineCodeGenerator.phase2.test.ts src/utils/stateMachineCodeGenerator.golden.test.ts src/utils/stateMachineCodeGenerator.behavior.test.ts src/utils/stateMachineCodeGenerator.test.ts src/engine/hil src/engine/trmSim/smRequirementLinks.test.ts src/engine/trmSim/trmSimLoop.e2e.test.ts src/engine/opm/__tests__/generatorBoundary.test.ts src/engine/xbridges/verification/xbUniversalB.test.ts src/services/mrPldA5414465340Project.test.ts   # expect 200 passed, 7 skipped
npm run test:xbridges
npm run test:sm:verification
npx tsc --noEmit
```

## 7. Log
- 2026-12-13 (Opus): plan, golden fixture (captured at baseline commit, deterministic over two runs), 43 acceptance
  tests written; 5 green / 38 red for the expected reasons (missing `SM_Dispatch`/event enum, triggers ignored on
  ticks, missing validator codes, AUTOSAR and test-suite support missing). Expectations for hierarchy, parallel,
  internal, history and X-Bridges cross-checked against the current runtime with guard-triggered equivalents.
