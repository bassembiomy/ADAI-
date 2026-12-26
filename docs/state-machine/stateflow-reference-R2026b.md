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
external self-transition; the script is corrected and has not been run again.**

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

One sample per rule: WP-7 needs more operands (signs, ties, 32 bit) before the rules count as proven.

## Second run (pending)

The script now has 57 charts: the 38 above (with corrections) and 19 for scope, enumerations, functions, truth tables, arrays, events with
`send` and fixed point (71 fixed-point values with exact expected results). ADIA gives the expected value in all of the new charts that
were compared with it (all but `enumeration`). **Not yet run in Stateflow; until then these rules rest on the documentation and on the
samples of the first run.**
