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
  injection to the simulator. **Superseded by §8 (user requirement 2026-12-13: simulator parity).** The differential gate of the verification pipeline is not asserted for triggered charts.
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

## 8. Simulator parity (user requirement 2026-12-13)

> "Make the simulator use the triggers — the simulation and code generation must have the same behaviour."

Planner-owned (executors must not edit): `src/utils/stateMachine/smSimulatorTriggerParity.acceptance.test.ts`,
`src/components/statemachine/SimulationEventControls.acceptance.test.tsx`,
`src/utils/stateMachine/__fixtures__/smSimulator.triggerless-baseline.json` (never regenerate).

### 8.1 Where the simulator is
- Engine: `src/utils/stateMachine/smInterpreter.ts` (`createRuntime`, `initializeRuntime`, `stepRuntime`,
  `resetRuntime`; eligibility in `transitionIsEnabled`, order in `executeState` / `executeLayer`).
- App boundary: `src/utils/stateMachine/smAppAdapter.ts` (`createAppSimulationSession`, `stepAppSimulationSession`,
  `runAppSimulationTick`, `resetAppSimulationSession`, `traceFrameToAppUpdate`).
- UI: `src/App.tsx` simulation toolbar (Tick input, Start/Pause `app-simulation-run`, Step `app-simulation-step`,
  Reset `app-simulation-reset`, ~line 15330), callbacks `createSimulationSession` / `simulationStep` /
  `startSimulation` / `resetSimulation` / `stepSimulation` (~8285–8600), lifecycle `createAppSimulationLifecycle`.
- `smReferenceInterpreter.ts` is the differential oracle of the verification pipeline; it is not the in-app simulator
  and is out of scope for SIM1 (do not change it unless a test forces it).

Baseline (2026-12-13, generator WP1–WP4 in the working tree): the simulator suites
`npx vitest run src/utils/stateMachine/smInterpreter.test.ts src/utils/stateMachine/smInterpreter.parallel-history.test.ts src/utils/stateMachine/smAppAdapter.test.ts src/utils/stateMachine/smReferenceInterpreter.test.ts src/utils/stateMachine/smXBridgesAppIntegration.test.ts src/utils/stateMachine/smDifferential.test.ts src/utils/stateMachine/smDifferentialEngine.test.ts src/features/hmi/hmiInputQueue.test.ts`
→ 8 files, **136 passed**. `smEventTriggers.acceptance.test.ts` → 47 passed.

Mismatches found at baseline (what the user sees today in the simulator for a chart with triggers):
- the builder already resolves triggers into the IR (`eventEnum`, `changeIndex`, `temporalComparison`, `events`,
  `changeTriggers`) but `transitionIsEnabled` ignores them: a signal/call-triggered transition with an empty guard
  fires on the **first tick**; a change-triggered transition fires whenever its guard holds (empty guard → at once);
  `at(n)` behaves like `after(n)` (`>=` instead of `==`). `after(n)` already matches the C code.
- `createAppSimulationSession` builds the IR without `signalNames`, so repository signals (uuid ids) are not resolved
  and their transitions behave as trigger-less; it also does not run the trigger validator (§3.5).
- there is no way to raise an event in the simulator.
- Tick period: the simulator's logical tick is `ir.tickMs` (toolbar "Tick"), the same `tickMs` the generator uses for
  `SM_TICK_MS` and time-trigger thresholds; no mismatch. Wall-clock pacing of the run loop does not affect semantics.

### 8.2 Semantics (identical to §3; the generated C code is the reference)
- **Tick wake-up** (`stepRuntime`, unchanged entry point): advance the timers of active states by the logical tick,
  sample change triggers, execute the root layer with event `NONE`.
- **Event wake-up** (new): no timer advance; sample change triggers; execute the root layer with the current event
  set to E; reset the current event to `NONE` afterwards (also on exceptions). The trace frame has `elapsedMs = 0`
  and the same `actions` format (`transition:<id>`, `during:…`, …) as a tick.
- **Eligibility**: on a wake-up with event E (NONE for a tick) a transition is eligible iff its `eventEnum === E`, or
  it has no `eventEnum`. A tick never fires a transition that has an `eventEnum`. The guard must hold in addition.
  Junction routes: only the first segment carries the trigger and gates the whole route (routes already evaluate
  every segment with `transitionIsEnabled`; segments after a junction have no trigger).
- **Change trigger** (`changeIndex` k, expression `ir.changeTriggers[k].expression`): runtime arrays
  `changePrev[K]`, `changeEdge[K]`. After `initializeRuntime` / `resetRuntime` default entry: `changePrev[k] = expr_k`,
  `changeEdge[k] = false`. At the start of every wake-up (tick: after the timer update; event: first), for every k
  whatever state is active: `cur = expr_k; changeEdge[k] = cur && !changePrev[k]; changePrev[k] = cur`. Transition k is
  enabled iff `changeEdge[k] && guard`. Unconsumed edges are lost.
- **Time trigger**: `triggerMode`/`temporalThresholdMs` as built; `temporalComparison === 'eq'` (`at`) compares with
  `===`, otherwise `>=`. Timers advance on ticks only.
- **Order** (unchanged, already Stateflow's): per active state outer transitions → during → X-Bridges step → inner
  (incl. internal) → child layers; parent before child; transitions of one state by `order`; AND regions by
  `priority` (event broadcast to every active region); at most one transition per active OR chain per wake-up.
  During actions run on every wake-up (tick or event) in which the state takes no outer transition.
- **X-Bridges**: `stepXBState` runs on tick wake-ups only (skip it when the current event is not NONE, together with
  its `xbridges:` trace action); X-Bridges memory reset on entry is unchanged (any entry, also by an event).
- **Internal / self / history / multi-level**: unchanged machinery (internal: action only, timer kept; external
  self: exit, action, entry, timer reset; shallow/deep history restored the same whatever triggered the transition;
  exits innermost-first, entries outermost-first).
- **Errors**: unknown event or `SM_EVT_NONE` → throw (`RangeError`), no state change, no error latched (C:
  `SM_ERR_INVALID_ARGUMENT`). Latched runtime error → return a frame carrying the error, no execution.
- **Trigger-less charts**: no observable change at all (trace hash per step equals the baseline fixture).

### 8.3 API (names fixed by the acceptance tests)
- `smAppAdapter.createAppSimulationSession(model, mappings?, options?: { signalNames?: ReadonlyMap<string,string> })`:
  passes `signalNames` to `buildSemanticModel`; runs the trigger checks of `validatePseudostates(ir/model,
  { signalNames })` (the same function the front end uses) and throws `SemanticModelError` whose message contains the
  diagnostic codes (e.g. `TRIGGER_SIGNAL_UNRESOLVED`, `TRIGGER_TIME_NOT_TICK_MULTIPLE`) when any trigger error exists.
- `smAppAdapter.dispatchAppSimulationEvent(session, enumName: string): SemanticTraceFrame`.
- `smAppAdapter.listAppSimulationEvents(session): readonly { enumName; kind: 'signal'|'call'; sourceName }[]` —
  `ir.events` in `sm_config.h` order (signals, then calls, each by enumerator), `[]` when none.
- `smInterpreter.dispatchRuntime(runtime, enumName)` (engine entry point used by the adapter); `SemanticRuntime` gets
  `currentEvent: string | null`, `changePrev: boolean[]`, `changeEdge: boolean[]`.

### 8.4 Work packages

#### SIM1 — simulator engine (Sonnet)
Brief: read §3 and §8.2–8.3. In `smInterpreter.ts`: add `currentEvent`, `changePrev`, `changeEdge` to the runtime
(empty arrays when the IR has no `changeTriggers`); `transitionIsEnabled` gates on `eventEnum` against
`runtime.currentEvent`, on `changeEdge[changeIndex]` for change triggers, and uses `===` for
`temporalComparison === 'eq'`; add the change sampling helper, called in `stepRuntime` after `incrementActiveTimers`
and in the new `dispatchRuntime`, and initialised at the end of `initializeRuntime` / `resetRuntime`; skip
`stepXBState` (and its trace action) when `currentEvent !== null`; `dispatchRuntime` validates the event against
`ir.events`, does not advance timers, sets/clears `currentEvent` in `try/finally`, handles X-Bridges numeric faults
like `stepRuntime`. In `smAppAdapter.ts`: `createAppSimulationSession` third parameter `{ signalNames }`, the
trigger validation, `dispatchAppSimulationEvent`, `listAppSimulationEvents`. Every code path must be a no-op for IRs
without triggers (the baseline fixture test proves it). Do not touch `smCGenerator.ts`, the builder or the
validator (if one looks wrong, stop and report). Do not touch `smTestPlanBuilder.ts`.
Done when: `npx vitest run src/utils/stateMachine/smSimulatorTriggerParity.acceptance.test.ts` is fully green, the
baseline simulator suites (§8.1, 136) and `smEventTriggers.acceptance.test.ts` (47) stay green, `npx tsc --noEmit`.

#### SIM2 — simulator UI (Sonnet, after SIM1)
Brief: new `src/components/statemachine/SimulationEventControls.tsx` exporting
`SimulationEventControls({ events, disabled?, onRaise })`: renders nothing when `events` is empty; otherwise a
`role="group"` `aria-label="Simulation events"` with one `<button type="button">` per event in the given order, text
= `sourceName` for signals and `sourceName()` for calls, `title` containing the `enumName`, `disabled` honoured,
`onClick` → `onRaise(enumName)`. Same compact styling as the Step / Reset buttons (`h-7 px-2 text-xs`, ghost). In
`App.tsx`: pass `{ signalNames }` as third argument of `createAppSimulationSession` in `createSimulationSession`
(exact form `createAppSimulationSession({ … }, simulationIOMappings, { signalNames })`) and add `signalNames` to its
deps and to the inputs of `simulationModelKey` (a renamed signal invalidates the session); keep
`simulationEvents` state = `listAppSimulationEvents(session)` whenever a session is created and `[]` when it is
invalidated; render `<SimulationEventControls>` in the simulation toolbar after Reset (state-machine mode only,
hidden for trigger-less charts because the list is empty). Raising an event: when paused/stopped, run one
lifecycle operation (`begin` / `isCurrent` / `finish`, creating the session as `simulationStep` does) that calls
`dispatchAppSimulationEvent`, applies the frame with `applySimulationFrameToReact(session, frame, simulationTime,
false)` (no time advance, no scope sample) and logs the trace; while running, queue the event in a ref and dispatch
the queued events (each its own wake-up, in click order) at the start of the next `simulationStep`, before
`runAppSimulationTick`. Frame errors are reported like tick errors. Factory I/O / HMI inputs are not read on event
wake-ups. Add a help topic entry only if the help-coverage test requires one for the new `data-help-feature`.
Done when: `npx vitest run src/components/statemachine/SimulationEventControls.acceptance.test.tsx` is green, SIM1's
commands stay green, the help / toolbar tests (`npx vitest run src/help src/components`) stay green, and
`npx tsc --noEmit`; then Opus checks in the running app that a chart with Signal triggers shows the event buttons and
a press moves the active state.

### 8.5 Acceptance commands
```
npx vitest run src/utils/stateMachine/smSimulatorTriggerParity.acceptance.test.ts       # 33 tests
npx vitest run src/components/statemachine/SimulationEventControls.acceptance.test.tsx  # 4 tests
```
State at writing: 33 + 4 = 37 tests, **28 red / 9 green**. Green now (must stay green): the 4 `after()` parity
cases, guarded `after()`, the 3 trigger-less parity controls and the trigger-less baseline. Red for the expected
reasons: `dispatchAppSimulationEvent` / `listAppSimulationEvents` not exported, change triggers firing without an
edge, `at()` firing as `after()`, no `signalNames` / trigger validation in the session, component and App wiring
missing.

## 7. Log
- 2026-12-13 (Opus): plan, golden fixture (captured at baseline commit, deterministic over two runs), 43 acceptance
  tests written; 5 green / 38 red for the expected reasons (missing `SM_Dispatch`/event enum, triggers ignored on
  ticks, missing validator codes, AUTOSAR and test-suite support missing). Expectations for hierarchy, parallel,
  internal, history and X-Bridges cross-checked against the current runtime with guard-triggered equivalents.
- 2026-12-13 (Opus): user requirement "simulator and code generation must behave the same" → §8 (SIM1 engine, SIM2
  UI), differential acceptance tests simulator vs generated C (gcc, C99) over 26 charts (23 triggered, 3 trigger-less controls),
  simulator trigger-less baseline fixture captured from the unmodified interpreter, UI acceptance tests. 28 red /
  9 green as expected.

## 9. CALL-OP — call trigger operation dropdown (user request 2026-12-14)

> Transition properties: a `call` trigger takes a free-text "Operation name"; make it a dropdown of the operations of
> the Block that owns the state machine (Cameo / SysML 1.6: CallEvent.operation references an Operation of the
> context classifier), like the Signal dropdown.

Planner-owned (executors must not edit): `src/utils/stateMachine/smCallTriggerOperations.acceptance.test.ts`,
`src/components/statemachine/CallTriggerOperationSelect.acceptance.test.tsx`.

### 9.1 Findings
- Editor: `src/App.tsx` ~18670, transition panel "Event Trigger", `<Input … placeholder="Operation name">` writing
  `trigger.operationId`.
- Operations have **no id** in ADIA: `BlockDefinition.operations: string[]` holds signature text
  (`myOperation(arg: Type): ReturnType`, edited in the Block panel textarea "Operations (one per line)" or created by
  the model explorer's `Operation` contextual creation = `updateElement { operations }`; `createOwnedFeature` has no
  operation kind). The signature text is the operation's id: the model explorer projects it as the Operation node
  id, and `InteractionMessage.signatureId` references call operations the same way. Helpers exist in
  `src/engine/sysml/interaction.ts`: `operationName`, `blockOperations` (inherited included), `operationMatches`.
- Context block: the SM editor content (states/transitions) is project-level; "New State Machine Diagram" on a Block
  creates `StateMachineDefinition { ownerId: block }` + diagram `{ ownerId/contextElementId: machine }`
  (`sysmlExplorerAdapter` createDiagram). The open SM tab is `diagramWorkspace.activeTab` with
  `kind === 'stateMachineDiagram'` and `diagramId`.
- SM250_Scenario.adia: 3 call triggers stored as free-text names (`requestShutdown` ×2, `requestRecalibration`); its
  repository has **no Block and no StateMachine** (only 10 Signals), so it has no context block and the dropdown
  shows the "no owning block" state with the legacy name kept. Not fixed here (adding blocks to it is a model
  change, not part of this request).

### 9.2 Decisions
- Stored value: `TransitionTrigger.operationId` = the operation signature exactly as on the Block (its id). No type
  change.
- Name resolution (codegen + simulator, one place): `resolveEventName` for `call` uses `operationName(operationId)`
  (text before `(`), which must be a C identifier, else `TRIGGER_OPERATION_INVALID` as today. Legacy bare names are
  their own operation name, so old files resolve to the same `SM_EVT_CALL_<NAME>`. The builder's `sourceName` is the
  name (`start`, not `start()`), so `SimulationEventControls` still labels `start()`.
- `TRIGGER_EVENT_NAME_CLASH` keys call triggers by operation name, so `start` and `start()` are one event.
- Validator: new `TRIGGER_CALL_UNKNOWN_OPERATION`, **warning** (generation still runs; legacy charts keep generating —
  the event name is well defined; Cameo reports it in validation rather than blocking): emitted only when
  `operationSignatures` (the context block's operations, inherited included) is given and the trigger matches none
  of them by exact text or operation name. Absent option = no context known = no diagnostic (goldens unchanged).
  `TRIGGER_OPERATION_INVALID` / `TRIGGER_INCOMPLETE` / pseudostate cases take precedence (no second diagnostic).
- The simulator needs no new option: only trigger *errors* stop a session; `createAppSimulationSession(…, { signalNames })`
  keeps its exact form (the SIM2 wiring test matches it).

### 9.3 Brief (one Sonnet executor)
1. New `src/utils/stateMachine/smCallTriggerOperations.ts` (pure):
   `resolveCallTriggerContext(repo, stateMachineDiagramId?) → { blockId, blockName, operations } | undefined` —
   diagram (`repo.diagrams[id]`, kind stateMachine) → `contextElementId ?? ownerId` → StateMachine → its owner Block;
   if the id does not resolve (or is absent), the only StateMachine owned by a Block, else `undefined`;
   `operations = blockOperations(repo, block)`.
   `resolveCallTriggerOperation(operationId, operations) → {status:'exact'|'by-name', signature} | {status:'unknown'}`
   (trimmed; exact text first, then `operationName` equality).
2. `smEventTriggers.ts` `resolveEventName` (call branch) as 9.2. `smSemanticValidator.validatePseudostates` option
   `operationSignatures?: readonly string[]`, the warning above (message names the operation), clash key by name.
   `FrontEndOptions.operationSignatures` → validator; `generateMISRACCode` option `operationSignatures` forwarded.
3. New `src/components/statemachine/CallTriggerOperationSelect.tsx`: `CallTriggerOperationSelect({ value, context,
   disabled?, onChange })`, one `<select aria-label="Call event operation">` with the same classes in every state
   (`w-full h-8 …` as the Signal select): prompt option "Choose an operation" (value ''), one option per signature;
   legacy by-name → that signature shown selected, no `onChange`; unknown legacy text → extra selected option
   "`<text>` (not an operation of `<Block>`)"; block with no operations → disabled, "`<Block>` has no operations" +
   a one-line hint "Add an operation to `<Block>` in its Operations list (Block properties)"; no context → option
   "No owning block" + hint "Create the State Machine Diagram on a Block to choose its operations", legacy value kept
   as an extra selected option.
4. `App.tsx`: `import { CallTriggerOperationSelect }`; replace the "Operation name" `<Input>` with it
   (`onChange` → `updateTransition(id, { trigger: { kind: 'call', operationId: signature } })`);
   `callTriggerContext = useMemo(() => resolveCallTriggerContext(canonicalSysmlRepository, activeTab?.kind ===
   'stateMachineDiagram' ? activeTab.diagramId : undefined))`, `operationSignatures = callTriggerContext?.operations`;
   pass `{ signalNames, operationSignatures }` to both `generateMISRACCode` calls (Validate ~8196, Generate ~13230)
   and add it to their deps; in `performValidation` also push the `TRIGGER_CALL_UNKNOWN_OPERATION` diagnostics as
   `ErrorItem { type: 'warning', source: 'Validation', elementId: transition id }` so the transition panel shows them.
   Do not change `createAppSimulationSession(…, { signalNames })` nor any toolbar control.
Done when the acceptance and regression commands below pass and `npx tsc --noEmit` is clean; then Opus checks in the
app: Block with operations → New State Machine Diagram → call trigger dropdown lists them, Validate, Generate C/H;
SM250_Scenario.adia opens with its 3 legacy names shown and generates as before.

### 9.4 Acceptance commands
```
npx vitest run src/utils/stateMachine/smCallTriggerOperations.acceptance.test.ts        # 19 tests
npx vitest run src/components/statemachine/CallTriggerOperationSelect.acceptance.test.tsx  # 10 tests
```
State at writing: 29 tests, **26 red / 3 green**. Green (must stay green): no diagnostic without a context block,
invalid name gives only `TRIGGER_OPERATION_INVALID`, SM250 call events unchanged in Generate C/H and the simulator
list. Red for the expected reasons: module `smCallTriggerOperations` / component missing, `start()` rejected as not a
C identifier, no `operationSignatures` option / `TRIGGER_CALL_UNKNOWN_OPERATION`, App wiring missing.

### 9.5 Regression commands (must stay green, files unchanged)
```
npx vitest run src/utils/stateMachine/smEventTriggers.acceptance.test.ts      # incl. trigger-less golden (37 charts x 4 variants)
npx vitest run src/utils/stateMachine/smSimulatorTriggerParity.acceptance.test.ts   # incl. simulator trigger-less baseline fixture
npx vitest run src/components/statemachine/SimulationEventControls.acceptance.test.tsx src/components/statemachine/SimulationEventQueue.acceptance.test.ts
npx vitest run src/utils/stateMachine/sm250Scenario.acceptance.test.ts
npx vitest run src/app/projectUiInvariance.acceptance.test.ts
npx vitest run src/utils/stateMachine
npx vitest run src/utils/stateMachineCodeGenerator.golden.test.ts src/utils/stateMachineCodeGenerator.test.ts src/engine/sysml src/help
npx tsc --noEmit
```

- 2026-12-14 (Opus): CALL-OP findings, decisions, brief and 29 acceptance tests (26 red / 3 green as expected).
