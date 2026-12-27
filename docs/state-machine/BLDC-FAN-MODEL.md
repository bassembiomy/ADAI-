# Sensorless BLDC fan inverter with a back-EMF model

The same drive exists twice:

| Tool | File |
| --- | --- |
| ADIA, state machine with X-Bridges states | `BLDC_Fan_Inverter.adia` |
| Simulink with a Stateflow chart | `scripts/matlab/adia_bldc_fan.m`, builds `bldc_fan_inverter.slx`, runs it and compares it with ADIA |

## Run it in ADIA

1. Open `BLDC_Fan_Inverter.adia`.
2. Tools > HMI > Run controls. Tick **Run**, then press **Start**.
3. Move the sliders: speed set point, DC link voltage, extra load.

`mode`: 0 standby, 1 align, 2 ramp, 3 run, 4 coast, 5 fault.
`fault`: 1 overcurrent (above 6 A), 2 undervoltage (below 18 V), 3 stall (more than 200 ms in one sector).

## Structure

`Fan_Drive` has six parallel states and a tick of 1 ms.

| State | Content |
| --- | --- |
| Sensing | X-Bridges: back-EMF of the open phase, speed estimate, peak current |
| Supervisor | Standby, Drive (Align, Ramp, Run), Coast, Fault. Run holds the speed controller in X-Bridges; its block states are **Reset** on entry |
| Commutation | Off, Active (Hold, Forced, Sensorless). Sensorless waits for the zero crossing, then integrates the back-EMF up to the commutation point |
| Bridge | Open, Switching (S1 to S6): the six gate signals |
| Metering | Stopped, Measuring. Measuring sums energy and running time in X-Bridges; its block states are **Held** |
| Plant | X-Bridges: `Back_EMF`, `Inverter`, `Motor`, `Rotor_and_Fan` |

The back-EMF of each phase is a trapezoid, flat for 120 electrical degrees, 120 degrees apart, `ke` times the speed high.

## Assumptions

- The motor and controller values are assumed, not taken from a data sheet. Change them before you use the results
  for a real motor: 1.2 ohm, 2 mH, 0.13 V s/rad per phase, 2 pole pairs, 0.004 kg m2, 24 V.
- The inverter voltage is the average over a PWM period. There is no switching ripple and no dead time.
- ADIA gives the diagram of a state the step of the chart, here 1 ms. The winding gain (1/L) is corrected so that one
  step gives the exact current for a constant voltage. The controller sees the plant one tick later.
- A diode of the bridge is a straight 2 ohm resistance.
- At 1 ms, commutation is only good at the speeds of this fan (up to about 600 rpm). A real drive commutates in a
  faster interrupt.

## Generated code

Generate C/H exports the whole chart, with the plant. For a microcontroller, remove the `Plant` state and connect its
outputs (phase voltages, currents) to the ADC driver and the gate outputs to the PWM driver. See
`MCU-INTEGRATION-GUIDE.md`.

## Run it in MATLAB

Put `adia_bldc_fan.m` in a folder you can write to and type `adia_bldc_fan`. It needs MATLAB, Simulink and Stateflow.
It writes `bldc_fan_inverter.slx`, `adia_bldc_fan.png` and `adia_bldc_fan_results.txt`.

## What was checked

Test run of 18.5 s: start, speed step 400 to 550 rpm, load gust, undervoltage, coast, second start, blocked fan.

- The ADIA simulation, the compiled C and an independent set of plain equations agree within the tolerances
  (`src/utils/stateMachine/bldcFan.acceptance.test.ts`). All three faults occur.
- Validate and Save succeed in the unmodified app. Generate C/H did not: an earlier version of this page said so, but
  the check only waited 30 s and did not look for the files; the button was still working after 26 minutes. Since
  2026-12-27 it finishes in the built app: 29 s with the unit tests, 1.4 s for the C code only (4-core Linux
  machine).
- The generated unit tests compile with gcc and pass. They fire 25 of the 28 transitions; Drive to Fault (T02), Wait to
  Integrate and Integrate to Blank have no test of their own, because the work limit was reached first
  ([MCU-INTEGRATION-GUIDE.md](MCU-INTEGRATION-GUIDE.md), section 1).
- MATLAB R2026b Update 2, run by the user on 2026-12-26: 24 signals same, 0 different. The 17 mode changes, 6 fault
  changes and 456 sector changes come in the same order, at most 1 ms apart. Simulink and the plain equations in double
  agree to the digits printed (speed: 5e-5 rpm). ADIA computes in single; its largest speed difference is 1.75 rpm.
  The run compares simulation results, not the C code of Embedded Coder.

The "blocked fan" of the test is an extra load of 3 N m that keeps its sign, so it turns the fan backwards for a moment
(down to -51 rpm). A fan that is really blocked would stay at rest.

Rebuild after a change: `npx tsx scripts/build_bldc_fan.ts`, then `node scripts/build_xb_in_app.mjs BLDC_Fan_Inverter`.
