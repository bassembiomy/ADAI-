# Reference run in real Stateflow

`scripts/matlab/adia_stateflow_reference.m`, run by the user on 2026-12-25 in MATLAB Online, 26.2.0.3468271 (R2026b) Update 2.
Tick 10 ms, C action language. The expected values were written before the run.

| Result | Charts |
|---|---|
| Same as expected (30) | before_early, before_late, after_ticks, after_msec, after_sec, every_period, every_restart_other_state, every_as_trigger, temporal_count, temporal_count_msec, elapsed_sec, time_after_a_junction, in_state_same_tick, has_changed_input, has_changed_own_data, action_order, failed_path_keeps_effect, backtracking, terminal_junction, junction_loop, default_path, inner_flow_chart, inner_to_active_child, parallel_substate_to_parent, history, integer_division, store_real_in_integer, saturation, unsigned_difference, functions |
| Different (4) | every_restarts_on_entry, every_restart_long, every_flow_restart, on_after_restart |
| Did not parse (1) | every_condition_restart (`if` in a C state action) |

The four differences are not a finding about the operators: in `every_restart_long` the entry counter stays 1, so the
external self-transition of the script never ran (it was drawn without a midpoint outside the state; in `every_flow_restart`
the execution order was also wrong). The restart itself is confirmed by `every_restart_other_state`. **Open: the restart by an
external self-transition; the script is corrected (closed by the second run, below).**

## Fixed point (input for WP-7)

| Operation | Operands | Stateflow | Rule it shows |
|---|---|---|---|
| a + b, a - b (all Q8) | 3.30078125, -1.69921875 | 1.6015625, 5 | exact |
| a * b (Q8) | same | -5.609375 | consistent with floor (exact value -5.60874...) |
| a / b (Q8) | same | **-1** | quotient of the stored integers truncated toward zero (845 / -435), not -1.9425 |
| a + b, Q4 + Q10 -> Q6 | -5.1875, 2.7177734375 | -2.484375 | floor (nearest would be -2.46875) |
| a * b -> Q12 in 32 bit | same | -14.0986328125 | floor |
| b -> Q3 | 2.7177734375 | 2.625 | floor (nearest would be 2.75) |
| a -> int16 | -5.1875 | -6 | floor, unlike double -> int32, where -2.7 gives -2 |
| overflow of + and * | 120.5, 100.25 (Q8) | 127.99609375 | saturates at the top |
| negative into unsigned Q8 | -100 - 120.5 | 0 | saturates at zero |
| a < b, Q4 against Q12 | 1.5, 1.500244140625 | true | compared without loss of the finer scaling |

One sample per rule; the second run below adds more operands (71 values).

## Second run (2026-12-26)

The script with 57 charts, run by the user in the same release (26.2.0.3468271, R2026b Update 2):
**53 same, 0 different, 4 for information, 0 not run.** The results are the output of the Command Window sent by the user.

- The four charts that differed in the first run are the same now that the script draws the external self-transition correctly
  (`every_restarts_on_entry`, `every_restart_long`, `every_flow_restart`, `on_after_restart`). The open point of the first run, the
  restart by an external self-transition, is closed: it restarts the counts, as in ADIA.
- `every_condition_restart` (did not parse in the first run) is not in the script any more.
- The 19 new charts are all the same: scope_constant, enumeration, function_loop, function_saturates, truth_table, array_elements,
  array_copy, send_is_immediate, receiver_runs_twice, on_event_after_during, fix_add, fix_sub, fix_mul, fix_div, fix_convert,
  fix_from_double, fix_mixed, fix_functions, fix_order (71 fixed-point values).
- The four charts for information (`fixpt_q8`, `fixpt_mixed_scaling`, `fixpt_saturation`, `fixpt_compare`) gave the values of the
  table above again. The script compares nothing in them; ADIA gives the same values in simulation and C (`stateflowFixedPoint` FP-1).
  `enumeration`, the one new chart that had not been compared with ADIA before, is now a test too (`stateflowDataScope` DS-3).
- `every_flow_restart` carries the note "transition 4 has order 1, wanted 2". That is the inner transition of `P`;
  the script numbered it after the outer one, and Stateflow seems to number the two kinds apart. The result is the same, so the
  note is not a finding.

What the run does not show: the C that Embedded Coder generates was not compared, only the simulation; and the charts are small
samples of each rule, not a proof for every chart.

## The 500-state chart (2026-12-26)

`SM500_Showcase.adia` has 500 states in 39 parallel modules and uses every state machine capability of ADIA: hierarchy over five
levels, parallel states, shallow and deep history, flow charts with loops and backtracking, all temporal operators, inner, self and
internal transitions, local events with `send()`, change detection, all data types, scopes, ranges and enumerations, arrays,
graphical functions, truth tables, fixed point and eight X-Bridges states. `scripts/build_sm500_showcase.ts` makes it from
`scripts/lib/sm500Spec.ts`, together with `scripts/matlab/adia_sm500_compare.m`, which draws the same chart in Stateflow and compares
167 outputs in 400 ticks (66,800 values). Every entry, during and exit action changes a hash of its module, so that a different
execution order shows as a different value.

Checked in ADIA: every state becomes active and every transition is taken or evaluated as true; the simulation and the compiled C
are equal in every tick (`sm500Showcase.acceptance.test.ts`); the app validates it, generates its code and saved the file.

What Stateflow cannot take over as it is, and what the script does instead:

| ADIA | MATLAB script |
|---|---|
| X-Bridges state (block diagram, forward Euler) | the difference equations of the diagram in the during action; compared to 1e-5 because ADIA stores single |
| Deep history junction | a history junction in every level |
| Change trigger `when(go > 0)` | `hasChangedTo(go, 1)` on an input of 0 and 1 |
| Range of a data item saturates | `min(max(...))` |
| `a % b` | `a - a / b * b` |
| Parameter | constant |
| External signal between two ticks | not in the chart: a Stateflow chart with a sample time has no input events |

**History, changed 2026-12-26 by decision of the user.** A state with its own history junction that is entered through its parent (a
default transition, the history of the parent, or as a region of a parallel state) started with its default substate. It now uses its
history, as Stateflow documents it; a transition to a substate still names that substate. This changes the behaviour of older charts
that have the case, and only of those (test HI-1). Measured with modules 36 and 37 of the chart: same.

**First run in MATLAB (R2026b Update 2): 4 modules same, 31 different, 3 not run.** What was found, from the hashes:

- 24 of the 31 differences are the drawing of the script, not the chart: Stateflow placed the arrow outside the state that holds both
  ends, so it left that state and entered it again. Adding exactly one exit and one entry of that state to ADIA's order gives the
  value of Stateflow in all 24. The script now draws every arrow between the facing sides, inside that state.
- 4 modules (events 8, 21, 34 and parallel 28) and module 15 fit the same cause where parallel siblings are left as well; to be confirmed.
- The 3 fixed-point modules (12, 25, 33) are a **real difference**: `temp + duty / 16` (Q8 and Q1) is computed by Stateflow at Q1, by ADIA
  at Q8. The documentation gives the coarser of the two scalings for a sum; the charts of the second run (16-bit operands stored
  directly) gave the finer one. The next run measures 300 expressions to settle the rule before the engine is changed.
- The 3 flow chart modules (5, 18, 35) did not parse. The suspected reason is the transition action on a loop at a junction; the next run
  asks Stateflow and holds the text of the error.

**Second run in MATLAB: 29 modules same, 6 different, 3 not run.** Every difference of the drawing is gone. What was left, and what
was done:

- **Fixed point (12, 25, 33): the engine now has Stateflow's rule**, in simulation and C. One rule gives every measured expression
  (`tests/fixtures/stateflow/fixed-point-R2026b.json`, test FP-7). An operation is 32 bit and saturates; it is signed unless an operand
  is an unsigned 32-bit value.
  - `*` and `/` work on the stored integers: the fractions are added or subtracted, a quotient is truncated toward zero.
  - `+ - min max` and comparisons use the finer fraction of the two, unless the operand with the coarser fraction may then not fit 32
    bits. In that case they use the finest fraction at which that operand always fits, with its own sign; the other operand is rounded
    down. (This wording is from the fourth run; for 32-bit operands it is the coarser fraction.)
  - A whole literal counts as a signed value of 8 bits or as many more as it needs. A store rounds down and saturates.
  - A zero divisor latches a fault in ADIA, as before. An expression is no longer refused for needing more than 64 bits.
- **Events (8, 21, 34): the engine now follows Stateflow.** `after(n, tick)` and `before(n, tick)` as the trigger of a transition are true
  only while the chart handles the tick, not while a sent event is handled
  ([trigger notation](https://www.mathworks.com/help/stateflow/ug/using-temporal-logic-in-state-actions-and-transitions.html)). As a
  condition (`[after(n, tick)]`, or with `||`) they are values that count in every wake-up. With this ADIA gives the hashes of Stateflow in
  the three modules (test EV-7). Open: whether a trigger in `msec` or `sec` behaves the same; the next run measures it, the engine
  is unchanged there.
- **Flow charts (5, 18, 35) did not parse.** Stateflow refuses a loop at a junction that has a transition action in it, or that has no
  unconditional way to a state or to a junction without outgoing arrows. The chart now has such a way out. ADIA accepts both kinds
  of loop: it limits their number of passes at run time.

**Third run in MATLAB: the whole chart is the same.** All 38 modules and the order of all 500 states: 39 same, 0 different, 0 not run,
66,000 values. The measurements next to the chart:

- 300 new fixed-point expressions: 298 same, 2 different, both `min` / `max` with a 16-bit operand at the coarser fraction. There
  Stateflow keeps the finer fraction. The engine now does the same for every coarser operand of 8 or 16 bit; this agrees with all 600
  expressions (FP-7), but only two of them tell the two rules apart, so the next run has 160 expressions around that point.
- `[every(n, tick)]` as a condition of a transition is also true while a sent event is handled in that tick; ADIA was changed. As a
  trigger, and as an action of a state, `every` waits for the tick as before (EV-7).
- `after` and `before` in `msec` or `sec` are true while a sent event is handled, also as a trigger: ADIA already did that.
- Loops at a junction: Stateflow refuses a transition action on the loop **and** on a transition that leads to it; after the loop it is
  accepted. It also refuses a loop without an unconditional way out. ADIA accepts all of them.
  Validate now gives a warning for each (`LOOP_TRANSITION_ACTION`, `LOOP_WITHOUT_ESCAPE`, test HI-2); the code is generated as before.

**Fourth run in MATLAB: the whole chart is the same, with the two history modules.** 40 same, 0 different, 66,800 values. All 17 temporal
triggers are the same. Of 460 new fixed-point expressions 418 were the same and 42 different, all where a coarse operand of 8 or 16
bit meets a fine fraction: the separate rule for `min` and `max` from the third run was wrong. One rule without exceptions, for all
operations, now gives all 1060 measured expressions (FP-7). The script has 460 new ones for it.

**Fifth run in MATLAB (2026-12-26): everything is the same.** 40 same, 0 different, 66,800 values; 460 of 460 new fixed-point expressions
and all 17 temporal triggers the same. The one fixed-point rule is confirmed with expressions it was not derived from.

## X-Bridges diagrams in states, against Simulink (2026-12-26)

`XB_Showcase.adia` is a state machine with four parallel regions, a history junction and 18 states that hold an X-Bridges diagram:
90 blocks of 53 kinds (delays, discrete and continuous integrators, transfer functions in z, state space, filters, PID, limits, relay, rate limiter,
arithmetic, trigonometry, logic, bits, Clarke and Park, vectors, two closed loops). `scripts/build_xb_showcase.ts` makes it from
`scripts/lib/xbShowcaseSpec.ts`, together with `scripts/matlab/adia_xb_compare.m`, which builds every diagram from Simulink blocks in an
enabled subsystem (0.01 s, `ode1`, states reset at each activation) and compares every output of every step.

Checked in ADIA: every diagram runs in at least two activations; simulation and compiled C are equal up to the last digit of single;
the values of 9 diagrams follow the equations of the Simulink documentation, written independently (`xbShowcase.acceptance.test.ts`); the
app validates the file, generates its code and saved it. The runs in Simulink are below.

What the chart cannot hold, because ADIA has no code generation for it in a state: a lookup table and a continuous transfer function in
s (a continuous state space or filter is used instead). Points seen while building it:

- The output of a transfer function or a state space is a vector of one element and cannot be wired to a scalar input or an Outport;
  Simulink accepts that. The chart uses a SumElements block after it.
- A chart variable of type `double` cannot be mapped to a diagram in a state; the inputs are `single`.
- The simulation of a continuous PID differs from the C in the last digit of single (at most 4.8e-7).
- The last part of the script measures in which ticks a Simulink based state runs.

**First run in Simulink (R2026b Update 2, 2026-12-26): 14 diagrams same, 1 different, 3 not run; 5,682 values compared.**

- Not run (TransferZ, ContinuousBlocks, ContinuousPid): a fault of the script, which set the matrices of a block one after the other. It
  now sets them together.
- **Different: RATE_LIMITER with inherited sample time.** ADIA gives the initial condition in the first step of every activation (decision
  D12: no time has elapsed); Simulink limits by one step of 0.01 s when the activation is not at time 0. 87 of 186 steps differ, at most
  0.06 (one step of the falling rate). With an explicit sample time the block is the same.
- **Different: the first step of a diagram.** Stateflow runs a Simulink based state already in the tick in which it is entered; ADIA starts
  one tick later. In 5 active ticks Stateflow makes 5 steps, ADIA 4.
- Not a difference: Stateflow kept the block states at the second activation. That is the setting of the action port (held or reset);
  ADIA has the same choice in the memory policy of the state, and the application writes reset. The next run measures both settings.

**Second run (the same day): 16 diagrams same, 2 different, 0 not run; 7,563 values compared.**

- RateInherited: the difference above.
- **ContinuousPid** (limits with clamping): 4 steps differ after the output leaves its limit. Simulink's continuous PID passes the clamping
  decision through a Memory block, so the integrator stands still one step longer. The equations with that delay give Simulink's values
  exactly (3.425256, 3.041408, 2.750528, 2.465799). The discrete PID has no such delay and is the same.
- Simulink based state: the steps are `0 1 2 3 4`, the first one in the entry tick. The states of its blocks are always held; Simulink refuses to
  set the action port inside such a state to reset.

**Changed in ADIA after the decision of the user ("as Stateflow"), in the simulation and in the generated C:**

1. A diagram makes its first step in the tick that enters its state, the default entry in `SM_Init` and `SM_Reset` included. The results of
   every existing chart with an X-Bridges diagram move by one tick and its `sm_core.c` changes; charts without one generate the same files,
   byte by byte.
2. RATE_LIMITER with inherited sample time: its first step moves by rate times step; D12 holds on the canvas only.
3. Continuous PID with clamping: the decision of the step before.

Reset or held is a choice of the state: State panel, "Block states on entry". **Reset** (the default, and what every older file has) starts the
diagram again at every entry; **Held** continues from the last values, as Stateflow always does in a Simulink based state; its Step, Clock and
WaveformGen follow the time since the start of the chart, as measured with `scripts/matlab/adia_xb_held_time.m`. With Held the steps
of the small chart are the ones measured in Stateflow.

`SM500_Showcase.adia`, `XB_Showcase.adia` and both scripts are made again with the new timing.

**Third run (the same day): 18 diagrams same, 0 different, 0 not run; 7,831 values compared.** The small chart gives the same step count as
Stateflow, both when Run is entered later and when it is the first state. Its Rate Limiter differed in one case: with Run as the first
state Stateflow starts with 0.5 (one step of the rate), ADIA with 0, because D12 was still kept for the start of the chart. That exception is
now removed (item 2), and the values of Stateflow are a test (`xbStateMachineAlignment.test.ts`, 3b). The 500-state script was also run
again: 40 modules same, 66,800 values; its output does not show which version of the script ran.

## The C of Embedded Coder (2026-12-27, not compared yet)

`scripts/matlab/adia_embedded_coder_compare.m` draws the 500-state chart again, generates C from it with Embedded Coder (`ert.tlc`, once
for the computer and once for an ARM Cortex-M with portable word sizes), compiles it and the C of ADIA with the same compiler, and
compares 167 outputs in 400 ticks. It also lists lines, data bytes, time per step on that computer and the entry functions, and packs
the generated C, so that both can be compiled for a Cortex-M and their size compared. The C of ADIA is stored in the script;
`scripts/build_embedded_coder_compare.ts` makes it, `embeddedCoderCompare.acceptance.test.ts` fails when it is out of date.

Checked here: the C of ADIA in the script gives the stored values (167 of 167), and the script runs to its end in Octave with a stand-in
for the steps of Simulink and Embedded Coder, where it finds a difference that was put in. Drawing between root ports, the options of
Embedded Coder and the code it generates can only be checked in MATLAB.

Measured on the way, for the C of ADIA (Cortex-M4, `arm-none-eabi-gcc`): the instance of this chart takes 84,752 bytes of RAM, of which
80,160 are `deep_history[160][501]`, one byte per layer and state. The array existed in every chart with a history junction
(`BLDC_Fan_Inverter` has none: 5,492 bytes; `SM250_Scenario`: 17,688 bytes, 15,060 of them this array). Corrected, see the end of this
section.

**First run in MATLAB (R2026b Update 2, MATLAB Online):** the C of ADIA, compiled there with gcc, gives the stored values: 167 same, 0
different. Embedded Coder has no license there, so nothing was compared with it. The script now takes the code of Simulink Coder
(`grt.tlc`) when only Embedded Coder is missing: the same chart code with less optimization, run on the computer and generated for
the Cortex-M without running it.

**Second run in MATLAB:** Simulink Coder generated C for the whole chart in about two minutes, but it was not run. The script worked in
MATLAB Drive, where a file that was just written read as empty: `sm_config.h` is missing from the line count of the same C of ADIA
(51,959 instead of 53,421), and no function was found in the header of the generated code. The line counts of that run are therefore not
valid. The script now works in a local temporary folder and reads an empty file again.

**Third run in MATLAB: C against C, the same.** The C of ADIA against the C that Simulink Coder generated from the Stateflow chart
(`grt.tlc`), both compiled by gcc: 167 same, 0 different, 66,800 values. Embedded Coder itself is still not compared.

| | ADIA | Simulink Coder |
|---|---|---|
| Lines of code (all files, no comments) | 53,421 | 16,447 |
| Data | 85,352 bytes | 1,296 bytes |
| Time of a step on that computer | 46.0 us | 2.2 us |

Where the difference comes from (profile here, gcc -O2): 84 % of the time is `SM_Validate_State_Consistency`, the check of the active
states in every step; without it a step takes 10.5 instead of 48.6 us. For every layer the check reads the whole row of
`deep_history[160][501]`, the array that is also 80,160 bytes of the data. Both exist only in charts with a deep history junction. The
code of Simulink Coder has no such check, no latched errors and no measured time. `BLDC_Fan_Inverter` (32 states, no deep history) takes
0.67 us per step, about half of it in the motor simulation of its `Plant` state.

**Corrected: compact deep history.** The instance now has one entry for each state below a layer with a deep history junction
(`deep_history[SM_NUM_DEEP_HISTORY]`), because only such a junction ever reads them. A state that is not below the layer has no place in
the memory, so the check of every step that searched for such entries is gone together with them; the test function
`SM_Test_SetDeepHistory` refuses such a state. The other checks are unchanged. Charts with shallow history only no longer have the array.

| `arm-none-eabi-gcc -O2`, Cortex-M4 | Deep history before | after | Instance before | after |
|---|---|---|---|---|
| `SM500_Showcase` | 80,160 bytes | 30 bytes | 84,752 bytes | 4,624 bytes |
| `SM250_Scenario` | 15,060 bytes | 24 bytes | 17,688 bytes | 2,656 bytes |
| `XB_Showcase` (shallow only) | 203 bytes | none | 4,712 bytes | 4,504 bytes |

SM500: code 198,382 -> 176,494 bytes; a step on the computer here takes about 56 -> 15 us (three runs each). Behavior: old and new C give the same active
states, timers, history slots, data and errors in 36,000 steps with random inputs. Production C of charts without a history junction is
byte-identical. The table of the third run above shows the C before this correction; the script now holds the new C.
