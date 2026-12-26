# X-Bridges Embedded C Code Generation

## Purpose and assurance boundary

ADIA generates a statically allocated C99 state-machine package for validated
X-Bridges models owned by ordinary states. The simulator and generated code use
the same semantic model and execution order. This is a behavioral-compatibility
target inspired by Stateflow and Simulink; it is not MathWorks-generated code,
MathWorks certification, MISRA certification, a safety case, WCET evidence, or
target-hardware qualification.

Always treat a successful generation as the start of MCU integration testing.
Compile with the target compiler, run SIL/PIL or HIL tests, measure timing and
stack usage, and complete the project's safety process before release.

## Embedded capability matrix

`src/utils/stateMachine/xbCapabilities.ts` is the authoritative registry.
Generation is opt-in: a type is embedded-capable only when its entry has
`codegen: true`. Unknown types and explicit host-only types stop generation with
`XB_BLOCK_NOT_CODEGEN_CAPABLE`; they are never silently omitted or converted to
pass-through behavior.

| Family | Embedded-capable block types |
|---|---|
| Sources and mappings | `Constant`, `Inport`, `Outport`, `Clock`, `WaveformGen`, `Step`, `WHITE_NOISE`, `BAND_LIMITED_NOISE` |
| Arithmetic | `Sum`, `SUM_JUNCTION`, `GAIN`, `PRODUCT`, `UnaryNeg`, `Abs`, `VectorAdd`, `VectorSub`, `VectorMul`, `VectorDiv`, `VectorPow` |
| Reductions | `SumElements`, `Mean`, `Max` |
| Matrix | `MatrixMul`, `Transpose`, `MatrixConcat`, `MatrixDiag`, `IdentityMatrix`, `SubMatrix`, `MatrixSolve` |
| Logic and bitwise | `AND`, `OR`, `NOT`, `NAND`, `NOR`, `XOR`, `BitwiseAND`, `BitwiseOR`, `BitwiseXOR`, `BitwiseNOT`, `ShiftLeft`, `ShiftRight` |
| Routing | `SWITCH`, `MUX`, `DEMUX`, `IF_ELSE`, `TERMINATOR`, `Subsystem` |
| Discontinuities | `SATURATION`, `DEADZONE`, `RATE_LIMITER`, `RELAY` |
| Sequential | `DFlipFlop`, `JKFlipFlop`, `Register`, `Counter` |
| Stateful | `DELAY`, `UNIT_DELAY`, `MEMORY`, `INTEGRATOR_DISCRETE`, `INTEGRATOR_CONTINUOUS`, `Integrator` |
| Filters | `LOW_PASS_FILTER`, `HIGH_PASS_FILTER`, `MOVING_AVERAGE` |
| Control and linear systems | `PID_BASIC`, `PID_CONTROLLER`, `DISCRETE_TRANSFER_FUNCTION`, `STATE_SPACE`, `KALMAN_FILTER`, `SIX_STEP_COMMUTATION` |
| Motor transforms | `CLARKE_TRANSFORM`, `PARK_TRANSFORM`, `INVERSE_PARK`, `INVERSE_CLARKE` |
| Trigonometric and hyperbolic | `SIN`, `COS`, `TAN`, `COT`, `SEC`, `COSEC`, `ASIN`, `ACOS`, `ATAN`, `ACOT`, `ASEC`, `ACOSEC`, `SINH`, `COSH`, `TANH`, `COTH`, `SECH`, `COSECH`, `ASINH`, `ACOSH`, `ATANH`, `ACOTH`, `ASECH`, `ACOSECH` |
| Numeric conversion | `DATA_TYPE_CONVERSION`, `NUMERIC_REPRESENTATION` |

Support is conditional on valid static dimensions, parameters, numeric types,
sample times, mappings, and target capabilities. Current target limits are a
maximum vector length of 16 and maximum matrix dimension of 8. `MatrixSolve`
also requires a configured maximum dimension from 1 through 8. `PID_BASIC`
requires a positive discrete `sampleTime`; `STATE_SPACE` requires the
`discrete` or `continuous` representation. A continuous-representation `STATE_SPACE` (whatever its `sampleTime` holds: Simulink's continuous State-Space has no sample time, XBV-174) and the continuous form of
`PID_CONTROLLER` (explicit sample time <= 0) are integrated by the solver stages of `euler` / `rk4` (the Discrete solver
refuses them).
`STATE_SPACE` / `DISCRETE_TRANSFER_FUNCTION` with D != 0 are direct feedthrough (output uses the input of the tick).

Block rules that follow the canvas and Simulink: `Mean` of a matrix gives one mean per column (a vector of the column
count), of a vector the scalar mean; its output shape is derived from the input, never from a declared shape.
`SubMatrix` indices are one-based and inclusive, every default 1. `ShiftLeft` / `ShiftRight` on int32: a count >= 32
shifts every bit out (0, or -1 for a negative value under the arithmetic right shift) and a negative count shifts the
other way. A non-finite operand (Inf, NaN) of a shift gives NaN and raises the numeric fault (D11, XBV-172) in the interpreter and in C, like the canvas block error; under the `escalate` policy the state machine faults with `XBRIDGES_NUMERIC`, as for `VectorDiv`. `RELAY` is direct feedthrough: the output of tick k follows the input of tick k and the state of tick k-1
(Simulink relay with hysteresis). `KALMAN_FILTER` updates first, then predicts (x[0|-1] = x0, P[0|-1] = P0). While
`reset` is high `PID_BASIC` / `PID_CONTROLLER` clear their states and keep the proportional action and the derivative of
a zero filter state. `STATE_SPACE` and `DISCRETE_TRANSFER_FUNCTION` derive the `y` and `x` port shapes from the matrices.
Under `rk4` the mode-held blocks hold their major-step mode during the minor stages: `Step` and `RELAY` their value,
`SWITCH` its side and `SATURATION` / `DEADZONE` their region (the data still follows the stage input).

## State-machine boundary mapping

Use canonical mappings to connect a state-machine scalar to an X-Bridges graph:

```text
SM x -> Inport input -> Sum(+ Constant 1) -> Outport output -> SM x
```

Scalar arithmetic uses `Sum`; `VectorAdd` requires vector signals. The input
mapping targets the Inport input and the output mapping originates from the
Outport output.

### Host-only and unsupported blocks

Every type that is not in the table above is rejected (`codegen: false` with a stated reason in the registry, or no
entry at all) because no paired canonical interpreter and strict-C99 embedded conformance case is registered. The
registry holds 100 embedded-capable types (the table above lists exactly them; a test compares the two) and the
rejected categories are:

- the `Scope` sink and the `Note` annotation, and the other digital/UI simulation helpers (inverse, determinant);
- PWM, inverter, motor, FOC/SVPWM, estimator, extended Kalman, MPC, transfer-function, derivative, impulse, Laplace,
  root-locus, and DOE variants not named in the supported table;
- neural, reinforcement-learning, adaptive-learning, and optimization blocks;
- robot-vacuum navigation, perception, mapping, planning, digital-twin, visualization, sensor, actuator, and supervisory
  blocks;
- fuzzy inference, membership, rule, controller, defuzzification, and surface visualization blocks;
- lookup-table, bus, and Powertrain Blockset blocks;
- DEM, CFD, fabric, co-simulation, and surrogate-learning blocks.

`Scope` is host visualization. `LMS_ADAPTIVE_FILTER` and the other learning blocks require online learning. The
generated testing report lists every registered unsupported type and its exact reason. A block may remain available in
normal application simulation while being rejected for embedded C.

## Numeric behavior

### Fixed point

A fixed type records signedness, a word length from 1 through 32, and an integer
fraction length. Values are stored as scaled integers. The current generated
operation path converts operands to C `double`, performs the operation, and
then explicitly rounds and applies the configured overflow policy while
quantizing to the destination stored integer. The interpreter follows the same
sequence.

This provides tested interpreter/C parity, but it is not bit-true
integer-domain arithmetic. Values beyond the exact-integer range of the
target's `double`, intermediate rounding, and target floating-point behavior
can affect results before quantization. Models must remain inside the validated
numeric bounds and require target compiler plus SIL/PIL qualification when
fixed-point bit exactness is a system requirement.

Supported rounding policies are:

| Policy | Rule |
|---|---|
| `floor` | toward negative infinity |
| `ceiling` | toward positive infinity |
| `zero` | toward zero |
| `nearest` | nearest, ties toward positive infinity |
| `round` | nearest, ties away from zero |
| `convergent` | nearest, ties to even |
| `simplest` | must be resolved to a concrete policy during semantic construction |

Overflow is `saturate`, two's-complement modular `wrap`, or `error`. Conversion
blocks use real-world-value conversion by default; stored-integer
reinterpretation occurs only when explicitly selected. Vector elements and
row-major matrix elements are converted in deterministic index order.

### Floating point and target requirements

The production target profile enables float32 and the math library. It disables
float16 and float64. Float32 conversion uses IEEE-style single-precision storage
semantics; float64 and float16 models fail target validation unless a future
target profile explicitly enables and qualifies them. Trigonometric and motor
transform blocks require target math-library support and normally require
linking the target equivalent of `libm` (for GCC-like host builds, `-lm`).

The application interpreter can evaluate additional floating formats for
analysis, but that does not override the embedded target profile.

## Timing and solver rules

- The model selects the fixed-step solver kind `euler`, `rk4` or `discrete`;
  variable-step generation is not supported. The `discrete` kind has no
  integration stage: each step evaluates the outputs and the discrete updates
  only, so a block with continuous states is rejected with
  `XB_DISCRETE_SOLVER_CONTINUOUS_STATE` (use `euler` or `rk4`, or the discrete
  block). It applies to a continuous `INTEGRATOR_CONTINUOUS`, `Integrator`,
  `TRANSFER_FUNCTION`, a `STATE_SPACE` whose representation is not `discrete`,
  and a `PID_CONTROLLER` without a positive sample time.
- The kind and step come from the X-Bridges workspace Solver settings and are
  saved with the model. Explicit Euler (ODE1) is stored as `euler`, Fixed-Step
  RK4 (ODE4) as `rk4`, and Discrete as `discrete`; the step is the resolved
  Fixed Step (`auto` is replaced by the greatest common divisor of the discrete
  sample times, otherwise by `(stop - start) / 50`, or 0.2 for an infinite stop
  time). Any other workspace solver (ode2, ode3, ode5, ode23, ode45, ode14x,
  ode23tb) is saved as chosen for simulation but is not an embedded kind: the
  model adapter reports `XB_MODEL_INVALID` (solver must be Euler, RK4 or
  Discrete with an explicit step). Start Time and Stop Time are simulation
  settings and are not part of the generated package.
- Solver step size must be finite, positive, and divide the state-machine base
  tick exactly. Substep count is fixed at generation time.
- A discrete sample time must be a positive integer multiple of the solver
  step. Scheduling uses integer counters, not accumulated floating time.
- Discrete outputs retain their last value between scheduled executions
  (zero-order hold).
- The simulator must run the same solver, step, schedule, numeric policy, and
  target capability assumptions when differential parity is required.

## Constant output data type

The `Constant` block property **Output data type** (`output_type`) is `auto`
(inherit), `float64`, `float32`, `boolean`, `int8`, `uint8`, `int16`, `uint16`,
`int32` or `uint32`. The simulation rounds a value to the nearest integer and
saturates it at the limits of an integer type. Code generation refuses what it
would have to change, for every element of a vector value:

| Diagnostic | Cause |
|---|---|
| `XB_CONSTANT_TYPE_INVALID` | `output_type` is not one of the listed types |
| `XB_CONSTANT_VALUE_NOT_REPRESENTABLE` | a non-integer value for an integer type |
| `XB_CONSTANT_VALUE_OUT_OF_RANGE` | a value outside the range of the integer type, for example 300 for `uint8` (0 to 255) |

Models saved before the property existed are read as `auto`. The target profile
still decides which numeric types can be generated (see Floating point above).

## Control-port defaults

The Enable and Reset inputs of `PID_BASIC` and `PID_CONTROLLER` are control
ports with defaults: Enable is 1 and Reset is 0. A scalar control port that is
left unconnected (and has no boundary mapping) is driven by a generated
`Constant` of its default before validation, so the validator, the semantic
model, the interpreter and the generated C use the same value, as the simulation
does. Data inputs have no default: every scalar data input needs exactly one
driver, otherwise generation stops with `XB_PORT_DANGLING`.

## Discrete integrator methods

`INTEGRATOR_DISCRETE` (parameters `sample_time` and `method`) follows the same
difference equations in the simulation, the interpreter and the generated C:

| Method | Equations | Direct feedthrough |
|---|---|---|
| `forward_euler` (default) | `y(k) = x(k)`, `x(k+1) = x(k) + Ts*u(k)` | no |
| `backward_euler` | `y(k) = x(k) + Ts*u(k)` | yes |
| `tustin` (Tustin, alias `trapezoidal`) | `y(k) = x(k) + Ts/2*(u(k) + u(k-1))`, `u(-1) = 0` | yes |

A feedback loop made only of blocks with direct feedthrough is an algebraic
loop. The simulation reports `ALGEBRAIC_LOOP` and solves it iteratively;
generation stops with `XB_ALGEBRAIC_LOOP_UNSUPPORTED`. Break the loop with
`forward_euler` or a `UNIT_DELAY`.

## Diagnostics

Every code-generation diagnostic is an error. The in-application Help chapter
"X-Bridges Embedded Code Generation" lists each `XB_*` code with its meaning and
corrective action; the codes added by the Discrete solver, the Constant output
type, control-port defaults and the integrator methods are
`XB_DISCRETE_SOLVER_CONTINUOUS_STATE`, `XB_CONSTANT_TYPE_INVALID`,
`XB_CONSTANT_VALUE_NOT_REPRESENTABLE`, `XB_CONSTANT_VALUE_OUT_OF_RANGE`,
`XB_PORT_DANGLING` and `XB_ALGEBRAIC_LOOP_UNSUPPORTED`.

## State ownership, history, and lifecycle

An X-Bridges model belongs to an ordinary state. Its default memory policy is
`reset`: state slots initialize on every ordinary state entry. `retain` keeps
the slots while the owner is inactive. The State panel sets the policy
("Block states on entry": Reset or Held). Under `retain` the discrete
sample-hit counter (the tick counter that decides on which ticks a discrete block runs) is
part of that memory: it is frozen while the owning state is inactive, it does
not advance during the ticks the owner is not executing, and it continues from
its frozen value on re-entry. The hits of a discrete block after a re-entry are
therefore shifted by the number of inactive ticks, relative to the free-running
tick count. The simulator, the runtime and the generated C agree on this. `SM_Reset()` initializes all X-Bridges
memory regardless of the entry policy.

Shallow and deep history restore state-machine configuration. They do not
silently change X-Bridges memory policy: history plus `reset` reinitializes the
re-entered owner's block memory, while history plus `retain` preserves it.

## Stateflow-style execution order

The tick that enters the owner already makes the first step of its diagram,
after the `entry` action, as Stateflow does for a Simulink based state (measured
in R2026b). This also holds for the default entry in `SM_Init()` and
`SM_Reset()`; under `escalate` a numeric fault in that step makes the call fail.
In the ticks that follow, for one active owner state, each tick executes:

1. outer transitions;
2. if no outer transition exits, the textual `during` action;
3. `SM_XB_<STATE>_Step(instance)`;
4. mapped X-Bridges outputs committed to state-machine variables;
5. inner transitions, which can observe those same-tick outputs;
6. active child states.

Parents execute before children. Parallel regions execute in deterministic
semantic priority order. This selected ordering is tested for simulator/C
parity, but it is not a claim that every MathWorks Stateflow option or Simulink
block semantic is implemented.

A `RATE_LIMITER` with inherited sample time runs at the tick of the chart: its
first step already moves by rate times step, at the start of the chart too, as
in Simulink (the initial condition as first output, decision D12, holds on the
X-Bridges canvas only). The clamping anti-windup of a continuous PID
uses the decision of the step before, like the Memory block in Simulink's PID.

## Time base of one tick

Within one state-machine tick every block sees the start-of-tick time t_k
(decision D9, Simulink output-then-update order). Clock, WaveformGen and Step
(compared with `t_k`, not `t_k + dt`) read t_k; Integrator, INTEGRATOR_CONTINUOUS
and the discrete state blocks publish their state at t_k and are advanced to
t_(k+1) after all outputs of the tick are computed. Under `rk4` the minor stages
evaluate time-driven blocks at t_k + h/2 and t_k + h and the published values are
restored to t_k before the state update. Bitwise and shift blocks work on int32
two's complement in the interpreter and in the generated C (decision D10; the C
performs the bit operations on `uint32_t` casts and converts back).

## Numeric faults and safety behavior

Runtime faults include fixed overflow configured as `error`, non-finite
floating results, unsupported floating formats, division by zero, and bounded
matrix-solve pivot failure. An operation's fault flag is cleared at the start of
the next state tick and remains sticky across all substeps of the current tick.
Stateful operations update transactionally: a fault retains the previous output
and block state rather than committing a partial multi-element update.

Out-of-domain results of the math blocks (for example `ACOS`, `ASIN`, `ACOSH`,
`ATANH`, `ASEC`, `ACOSEC`, `ACOTH`, `ASECH`, `VectorPow`, `(-8)^(1/3)`) follow
Simulink and libm: the block publishes `NaN` (or the infinity of the result) and
raises the numeric fault on the interpreter and in the generated C. There is no
fallback `0` for these results (decision D11). Two boundaries keep the safe-zero
fallback: non-finite values mapped into the model from state-machine variables.
`VectorDiv` by zero publishes the IEEE result (`Inf`, `NaN`) element-wise and a singular `MatrixSolve` publishes `NaN`,
both with the numeric fault raised, under every fault policy (D11, XBV-160). Integer and fixed-point outputs cannot hold
a non-finite value and keep the default value with the fault raised; non-finite shift operands give 0.

With `signal-only`, the block publishes its error indication (and, for the
boundary case above, the deterministic fallback) while the
state machine continues. With `escalate`, generated code sets
`SM_ERR_XBRIDGES_NUMERIC`, latches the state-machine fault, applies configured
safe outputs, and suppresses the watchdog kick through the normal safety path.
Target integration must implement and verify the safe-output behavior.

## Generated package and MCU integration

Every package contains `sm_config.h`, `sm_core.h/.c`, `sm_safety.h/.c`,
`sm_user_logic.h/.c`, `mcal_dio.h`, `sm_testing_report.md`, and
`static_metrics_report.md`. A model with at least one X-Bridges owner also
contains `sm_xbridges.h/.c`. Host-test stubs are generated only when explicitly
requested.

MCU integration procedure:

1. Add all generated `.c` files to the target build and expose their headers on
   the include path. Compile as C99 with warnings treated as errors.
2. Replace the MCAL boundary with target implementations of
   `MCAL_Dio_ReadChannel`, `MCAL_Dio_WriteChannel`, `MCAL_ApplySafeOutputs`, and
   `MCAL_Watchdog_Kick`; do not add target-register access to application or
   X-Bridges generated files.
3. Link the qualified math library when the report lists `math-library`.
4. Allocate one `ADIA_Instance_t` in caller-owned static memory. Call
   `SM_Init()` before use; it clears the full structure before entry or tracing.
5. Call `SM_Step(instance, elapsed_ms)` at the configured base tick. Do not call
   generated `SM_XB_*` functions independently from an ISR or second task.
6. Use `SM_GetError()` and the project's diagnostics path to handle latched
   faults. Verify safe outputs and watchdog behavior on the actual target.
7. Review both generated reports. `STATIC_ANALYSIS_ONLY` means host/runtime
   execution was not recorded; it is not an executable PASS.

Do not edit generated files as the long-term fix. Change the model, registry,
semantic builder, or generator template and regenerate the complete package.

## Release checklist

- Generation has no diagnostics and the capability report contains no used
  unsupported block.
- Simulator/generated-C differential scenarios cover the application's normal,
  transition, history, parallel, reset/retain, solver, and numeric-fault paths.
- The target compiler accepts the package with project warning settings.
- Stack, static memory, execution time, numeric tolerances, endianness, and math
  library behavior are measured on the selected MCU/toolchain.
- MCAL I/O, safe outputs, watchdog, reset behavior, and fault persistence pass
  HIL or target tests.
- Required coding-standard analysis, traceability, reviews, and safety
  certification remain completed by the integrating organization.

For detailed runtime contracts, bounded loop specifications, and verification evidence rules, see [CODEGEN_MCU_VERIFICATION_GATE.md](CODEGEN_MCU_VERIFICATION_GATE.md).

