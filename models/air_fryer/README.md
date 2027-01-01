# Air fryer reference model (SysML v2)

The air fryer with a large drawer and a movable divider, as designed in 3D Builds (version of 2026-12-26), as a SysML v2 project.
Every number comes from that design; its texts are translated to English.

| File | What it is |
|---|---|
| `Air_Fryer_Reference.adia` | The project, saved by the app's own Save. Open this one. |
| `AirFryerLibrary.sysml` | Materials, items, ports, interfaces, joints, and the mark `Source`. |
| `AirFryer.sysml` | Requirements, context, structure, parts, behavior, use cases, allocations, analysis, verification, viewpoints and views. |

The project also holds the chart `ControlBoardControl` of the control board, for simulation and code: DrawerOpen, Ready, Cooking, Finished.

## What is in it

- **Parts:** one definition for each of the 37 part files of the design, and four items of its shopping list (power cord, rating plate, wire, weld nut).
- **Product tree:** `AirFryer` owns `Housing`, `HeatBox` and `Drawer`. The design has no such groups by name; they follow its build steps, which build
  around the base and body, the liner, and the pan. Zone 1 is left, zone 2 right.
- **Joints:** screwed, welded, glued, pressed, resting and sliding, from the assembly and the build steps.
- **Behavior:** both cooking scenes, the path of the air, the operating states, and the 35 build and test steps.
- **Requirements:** 20, in three groups. Each has the mark `Source` with its basis: `stated` in the design, `calculated` from its values, or `assumed`.
- **Views:** 17, for the user, safety and the factory.

## Expected verdicts

| Requirement | Calculation | Verdict |
|---|---|---|
| F-1 drawerTravel | 240 mm >= 235 mm | TRUE |
| F-2 panSize | 336 mm >= 320 mm and 118 mm >= 110 mm | TRUE |
| F-3 dividerMoves | 2.2 mm < 2.8 mm | TRUE |
| F-4 airUnderFood | 5 mm <= 7 mm <= 9 mm | TRUE |
| F-5 drawerLoad | test with 5 kg | UNDETERMINED |
| F-6 foodWithinTestedLoad | 4 x 110 g + 16 x 9 g = 584 g, and 1.2 kg, <= 5 kg | TRUE |
| F-7 zoneTemperature | test of each zone | UNDETERMINED |
| S-1 drawerInterlock | chart variable `heatersOn` is false, drawer open and start pressed | TRUE, by the state machine |
| S-2 switchRating | 1750 W / 230 V = 7.61 A <= 16 A; 230 V <= 250 V | TRUE |
| S-3 fuseRating | 850 W / 230 V = 3.70 A <= 16 A | TRUE |
| S-4 fuseAboveSetting | 240 C > 200 C | TRUE |
| S-5 sensorRange | 300 C >= 240 C | TRUE |
| S-6 fingerGuard | 6 mm <= 6 mm | TRUE |
| S-7 flameClass | body and tray of PC/ABS FR V-0 | TRUE |
| S-8 routineElectricalTest | test of every unit, IEC 60335-1 | UNDETERMINED |
| S-9 plasticTemperature | measurement; the limits are not in the design | UNDETERMINED |
| S-10 wireTemperature | 180 C >= 180 C | TRUE |
| E-1 relayRating | 850 W >= 850 W | TRUE, without margin |
| E-2 panAirGap | 3 mm >= 3 mm | TRUE |
| E-3 fanVoltage | 230 V = 230 V | TRUE |

TRUE means that the values written in the design agree with each other. It does not replace a measurement or a certificate.
Mass of the bought parts that have one in the design: 1.571 kg.

## Assumed, because the design does not say

- **Wiring.** The design has no circuit drawing. It says that the drawer switch is in series with heaters and fans, and one fuse with the heater of each zone.
  The model puts the switch between the power board and its outputs, and the sensors and the command on the control board. These links have `Source` with `assumed`.
- **Fuses.** The build steps and the name of the part ask for one per zone; the 3D assembly holds one. The model has two.
- **Shown setting.** The panel is drawn with 200 C and 15:00, the scenes show 180 C and 20:00. The model takes 200 C for S-4 and 20 min for the states.

## Not in the model

- The mass of the made parts and of the whole unit: the design gives materials, not masses.
- Shapes, positions, draft angles and radii: they stay in the 3D design.
- Consumables without a quantity: coating, glue, crimp terminals, ties, sleeves, aluminium tape.
- Production of the single parts (moulding, laser, stamping): only the process is kept, as an attribute.
- A thermal or airflow simulation: the design has no values for it.

## Known warnings

The project shows 0 errors and 2 warnings (`TRANSITION_CONFLICT`). ADIA writes the guards of a chart into the SysML text as documentation, so the kernel does
not see that they exclude each other. In the chart they do: `!drawerClosed` against `drawerClosed && ...`.

## Build it again

```bash
npx vite --port 3000
```

```bash
node scripts/build_air_fryer_reference_in_app.mjs
```

The script uses only the app's own controls: import, chart editor, matrix, report, Validate, Generate C/H, Save. It checks 29 points, among them that
opening the drawer in the running chart switches heaters and fans off. `src/features/sysmlv2/kernel/airFryerModel.acceptance.test.ts` keeps the model free of errors.
