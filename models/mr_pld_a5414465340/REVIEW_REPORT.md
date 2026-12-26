# Data review report — Mercedes-Benz MR-PLD A 541 446 53 40

**Scope:** full review of the Workstation file (71 pins, calibration tables, FMEA, BOM, simulators, SysML code) for internal consistency and physics.
**Result:** 61 places were fixed in the corrected HTML version, and a complete, validated SysML v2 model (1282 lines) was added, with an executable simulation that passed 39/39 checks and 12/12 requirements.

> Data marked **TBV** are reverse-engineering assumptions that still have to be confirmed on the bench or with Star Diagnosis for the same ZGS. Any number not officially published by Mercedes was treated as an assumption.

---

## 1. Errors fixed (contradictions within the file itself)

| # | Place | Before | After | Reason |
|---|---|---|---|---|
| 1 | Curve of turbo sensor B111-P | **3 different equations**: 1.143 V/bar in the main table, 1.333 in the calibration lab, and 1.418 in the harness simulator | One equation: **V = 0.50 + 1.4286·(P_abs − 0.60)**, range 0.60–3.40 bar abs | The only equation that matches the table points (2.0 bar = 2.50 V, and 3.2 bar = 4.21 V) and pin X2-29 |
| 2 | Row 0.50 bar in the pressure table | 0.50 V | Now **0.60 bar → 0.50 V** | On the correct curve 0.5 bar gives 0.36 V, below the operating limit |
| 3 | ADC codes of the turbo table | 221 / 366 / 657 / 802 / 860 | 219 / 365 / 658 / 804 / 862 | Recalculated with the unified equation |
| 4 | NTC model in the calibration | Beta = 3890 K, which gives **262 Ω at 80 °C** | Interpolation on the reference table, so **322 Ω** | The reference table itself is 100% correct: all 13 rows match the divider and the ADC |
| 5 | Harness simulator: ECT resistance | Step function, so 85 °C = 240 Ω | The NTC function, so 85 °C = **280 Ω** | — |
| 6 | Pin X2-34 (ECT) | 20 °C = 3.4 V and 80 °C = 1.2 V | **2.50 V and 0.57 V** | Contradicts the 2.49 kΩ divider and the table |
| 7 | Shunt resistance in the injection decision, the drawing and the CPL file | 0.01 Ω | **0.033 Ω (R033F)** | 16 A × 0.033 = 528 mV |
| 8 | Fault codes | Duplicates and conflicts: turbo code 1315/1316 was the same as the IAT code, the FMEA gave the crank as 0110 while the pin table gave 0308, diesel 1115 was the oil temperature code, and bank code 51xx/52xx collided with the codes of cylinders 1 and 2 | One unified table: ECT 1515/16, diesel 1215/16, oil temperature 1115/16, IAT 1315/16, turbo 1415/16, oil pressure 1615/16, oil level 2515/16, crank 0110/11/12, cam 0210/11/12, bank 1 = 51xx..53xx, bank 2 = 54xx..56xx | — |
| 9 | BARO code | 1415/1416 (the same as the turbo code) | **TBV** | Code collision |
| 10 | BARO curve | The equation in the text and the one in the lab differ (3.92 V against 3.66 V at 1.013 bar) | **V = 0.50 + 6.154·(P − 0.50)**, that is 3.66 V at 1.013 bar | — |
| 11 | Accuracy of the TLE4275 regulator | ±1% | **±2%** (4.90 to 5.10 V) | According to the datasheet; also changed in REQ-PWR-01 |
| 12 | Number of sensors | "10 External + 3 Internal / All 13" | **9 external + 3 internal = 12** | The table itself has only 12 rows |
| 13 | Number of BOM groups | 32 | **43** | The database has 43 groups |
| 14 | Flash in the chip table | AM29F200BB / 29F400BB | **AM29F400BB (512 KB)** | The 29F200 holds only 256 KB and does not fit the 0x7FFFF map |
| 15 | Meaning of ZGS | "Software version" | **Zeichnungs-Geometrie-Stand**, the revision index of the drawing and hardware | — |
| 16 | Immobilizer path | "The board reads the transponder" | The board receives the authorization code from the FR over IES-CAN | To match the Sequence Diagram in the same file |
| 17 | Derate limit in the SysML simulator | 100 °C | **103 °C** | Matches the table and the FMEA |
| 18 | Short-to-ground limit in the NTC table | <0.20 V | **<0.18 V** | Matches the main table and the FMEA |
| 19 | Fixed values in the HTML before the JS runs | 118 mg, 14.2°, 2.82 V and 2.95 V | 126 mg, 14.8°, 2.79 V and 3.22 V | Unified with the simulator outputs |
| 20 | `<svg height="auto">` × 4 | 4 errors in the Console | Removed | — |
| 21 | SysML code embedded in the file | **12 Unresolved reference errors** (undefined types) | Replaced by the complete model, with a download button | — |

## 2. Reviewed and found correct

- NTC table (13 points): the resistances match the Bosch 2.5 kΩ curve, and the voltages and ADC codes are correct within ±1 LSB.
- The oil pressure table (0.5–4.5 V over 0–5 bar) and its ADC codes are correct.
- Shunt: 16 A = 528 mV, 8 A = 264 mV and 25 A = 825 mV.
- Battery divider: 1.8/11.8, that is 24 V = 3.66 V = ADC 749.
- CKP and CMP frequencies: f = 0.6·rpm and f = 0.1·rpm.
- Firing order 1-4-2-5-3-6 and the 120° interval.
- Conversion of the Gerätecode codes to Hex: 0x0425, 0x0417, 0x040A and 0x0402.
- 512 KB flash map; the first boot sector of 16 KB matches 0x00000–0x03FFF.
- Boot point (pin 24 = DQ4 = P0L.4 in the C167): plausible, because it matches how the C167 enters its BSL, but it has to be confirmed on the board (TBV).
- Pin numbering: X1 = 2×8 and X2 = 18+19+18 = 55.
- The J1939 SPN/FMI values are correct (636, 723, 102, 110, 100, 174, 98).

## 3. Notes that need confirmation (TBV)

1. **The MR code numbers themselves** (0110, 1415, 9964 …): unified so that they do not conflict with each other, but the original numbers must be confirmed with Star Diagnosis for ZGS 001.
2. **CAN 120 Ω between X1-1 and X1-2:** this reading is correct with the board disconnected if the termination is internal. On the complete harness it should read about 60 Ω.
3. **Storage format of the coding data in the 93C86:** it can be binary (BE or LE) or BCD (10 61 10 47 …), so search for all three formats.
4. **Fuel map, SOI angle and Smoke equation** (55 + 65·(P−1)): approximate equations for the simulation, not a real data set.
5. **Inductance of the unit pump coil** (0.30 → 0.45 mH): an assumption for the simulation. The resulting chopping frequency is ≈10 kHz, while the file stated ~20 kHz; the real value depends on L.
6. **ADC:** the file uses round(V/5×1023) throughout, while the C167 divides by 1024. The difference is ≤1 LSB, and it was left as it is for consistency.

## 4. What was added (SysML v2)

| File | Content |
|---|---|
| `MR_PLD_A5414465340.sysml` | 11 Packages: Identification · Signals · Interfaces (71 pins modelled as ports) · **Requirements** (12 requirements + satisfy) · **bdd** (HardwareStructure) · **ibd** (inside the ECU + the complete engine harness) · **par** (10 constraint defs) · **stm** (11 states and 24 transitions + Injection micro-cycle) · **act** · **sd** (3 Sequence) · Analysis/Verification + 14 simulation scenarios · Variants V6/V8 · Views |
| `mrpld_sim.py` | The simulation reads the State Machine and the scenarios **from the .sysml file itself** and executes them: S1 data consistency checks, S2 the 14 scenarios, S3 Peak & Hold current with an RL model and BIP, S4 720° cycle, S5 fault injection matrix, S6 60-second drive cycle |
| `diagrams/` | bdd ×2, ibd ×2, stm ×2, sd ×3 and req, all generated automatically from the model (SVG + PNG) |
| `sim_out/` | Plots, CSV tables and a results.json file |

**Validation:** `sysml-validate --strict`: 0 errors and 0 warnings; only notes about naming style remain (Style hints).
**Simulation:** 39/39 checks, and 12/12 requirements verified (REQ-PWR-01 … REQ-ADC-12).

### Running it again
```bash
pip install numpy matplotlib          # + graphviz to draw the diagrams
python3 gen_sysml.py                  # generates .sysml from the template + mrpld_data.py
python3 mrpld_sim.py                  # runs the simulation (exit 0 = all requirements OK)
python3 gen_diagrams.py               # draws bdd/ibd/stm/sd/req from the model
npx sysml-validate MR_PLD_A5414465340.sysml --strict
```
