# Full SysML v2 test model

A delivery drone that uses every element class ADIA offers for SysML v2 and KerML, and a review of the unmodified app with it.

| File | What it is |
|---|---|
| `SysMLv2_Full_Test.adia` | The project, saved by the app's own Save. Open this one. |
| `DroneLibrary.sysml` | Library package: enumerations, items, ports, connection, interface, allocation, flow and metadata definitions. |
| `DeliveryDrone.sysml` | Requirements, context, structure, behavior, use cases, allocations, analysis, verification, viewpoints and views, remaining notation. |
| `KernelForms.kerml` | The element kinds that exist only in KerML. |

The project also holds a chart (`FlightControllerControl`), an X-Bridges model (Constant 1, Gain 1.75, Scope) and a V-Lab model (PS Constant 24),
drawn in the app with the mouse and attached to requirements.

468 elements in the three files, 0 errors, 0 warnings, 13 notes. `src/features/sysmlv2/kernel/fullModel.acceptance.test.ts` keeps it that way.

## Expected verdicts

| Requirement | Calculation | Decided by | Verdict |
|---|---|---|---|
| R-1 takeOffMass | 1.4 + 2 + 4 x 0.2 + 0.1 + 0.3 + 2 = 6.6 kg <= 8 kg | kernel | TRUE |
| R-2 endurance | 1.8 MJ / 1000 W = 30 min >= 20 min | kernel | TRUE |
| R-3 noise | 64 <= 60 | kernel | FALSE, on purpose |
| R-4 controllerReady | variable `ready` of the chart | state machine | TRUE |
| R-5 thrustMargin | 1 x 1.75 >= 1.5 | X-Bridges | TRUE |
| R-6 startMode | mode == grounded | kernel | TRUE |
| R-7 supplyVoltage | 24 >= 22 | V-Lab | TRUE |

## Review of 2026-12-31: 70 of 70 checks pass

The first review, of the app as it was, passed 59 checks. The 11 others came from the 10 defects below. All are repaired; every one has an acceptance test.

| # | Defect | Repair |
|---|---|---|
| 1 | Simulating a chart, which changes nothing in it, marked the verdicts of tools as stale. | A layer without `decomposition` counts as `OR`, the default the chart editor writes. |
| 2 | Running X-Bridges with a Scope marked the verdicts of tools as stale. | What a run records in a block is not part of the model that was verified. Verdicts saved by older versions stay current. |
| 3 | An activity diagram with a lane drew parallel steps on each other. | Steps of one row and lane stand side by side; the lane is as wide as its widest row. |
| 4 | An activity diagram left out a flow between parameters of steps (`film.picture` to `store.picture`). | The flow ends at the step that has the parameter, and says what flows. |
| 5 | A view showed more than its `filter` or `expose ...[@Mark]` lets through. | The kernel applies them, also those of the view definition. A condition it cannot evaluate hides nothing, and the diagram and the report say so. |
| 6 | One wrong type name (`part motor : Motr`) was announced as "cannot resolve 'motor.mass'", without a repair. | The cause is announced first, with its repair. |
| 7 | The matrix listed concerns and viewpoints as requirements, always UNDETERMINED. | They are no rows, unless a verification case verifies one. |
| 8 | "Search Logic..." above the X-Bridges library did nothing to the library. | It lists the matching blocks of every category. |
| 9 | The Requirements card of X-Bridges and V-Lab blocks said "No requirements exist in the repository yet" in a SysML v2 project. | In a v2 project the card lists what is verified with signals of the block or state, and opens the verification matrix. |
| 10 | Unnamed actions were titled `(ActionUsage)`; the state highlighted by a simulation was saved in the project. | They read "unnamed action"; the highlight is not saved. |

The view `structureView` now exposes `Structure::Drone::*`: with its filter applied, the former `drone::**` left a single symbol.

Not tried here: a design program of its own (Link to a design, live parameters), the desktop version, Windows. They have tests of their own.

### All checks

| Area | Check | Result |
|---|---|---|
| Load | New SysML v2 project, kernel ready | PASS |
| Load | Import of the three model files (Text > Import) | PASS |
| Tree | All packages of the model are in the tree | PASS |
| Diagrams | Overview of the whole model | PASS |
| Diagrams | View droneInside (Interconnection View) | PASS |
| Diagrams | View deliverFlow (Action Flow View) | PASS |
| Diagrams | View superviseFlow (Action Flow View) | PASS |
| Diagrams | View flightStates (State Transition View) | PASS |
| Diagrams | View radioTalk (Sequence View) | PASS |
| Diagrams | View useCaseOverview (General View) | PASS |
| Diagrams | View requirementTable (Grid View) | PASS |
| Diagrams | View modelTree (Browser View) | PASS |
| Diagrams | View shape (Geometry View) | PASS |
| Diagrams | View structureView (own view definition) | PASS |
| Diagrams | View requirementsView (own view definition) | PASS |
| Diagrams | View safetyView (own view definition) | PASS |
| Layout | View droneInside: no symbol lies on another | PASS |
| Layout | View deliverFlow: no symbol lies on another | PASS |
| Layout | View superviseFlow: no symbol lies on another | PASS |
| Layout | View flightStates: no symbol lies on another | PASS |
| Layout | View useCaseOverview: no symbol lies on another | PASS |
| Layout | View structureView: no symbol lies on another | PASS |
| Layout | View requirementsView: no symbol lies on another | PASS |
| Layout | View safetyView: no symbol lies on another | PASS |
| Diagrams | The activity diagram shows the object flow keepPicture and both guards | PASS |
| Diagrams | Unnamed actions are not shown with the internal name of their class | PASS |
| Diagrams | safetyView shows only what its filter @SafetyRelevant lets through | PASS |
| Diagrams | Every element symbol can be opened from the tree by a double-click | PASS |
| Properties | The property form of every element of the model | PASS |
| Properties | The result of the analysis case: 1.8 MJ / 1000 W | PASS |
| Editing | A value with a unit is set in the property panel and undone | PASS |
| Editing | Rename follows into every use, and is undone | PASS |
| Editing | Redo brings an undone change back | PASS |
| Text editor | A wrong name gets a zigzag line, a message and a repair | PASS |
| Text editor | Predictions while typing: types, units, enum values | PASS |
| Problems | A new error is announced, listed, repaired | PASS |
| Problems | Of one wrong type name, the message announces the cause and its repair | PASS |
| Problems | The list with filter, MagicGrid checks and CSV | PASS |
| Diagram editing | New diagram of every kind from the tree, opened and undone | PASS |
| Creation | Every kind the tree menu offers for a part definition is created and undone (1 of 2) | PASS |
| Creation | Every kind the tree menu offers for a part definition is created and undone (2 of 2) | PASS |
| Tools | Chart of the flight controller, drawn in the state machine module | PASS |
| Tools | X-Bridges model: Constant 1 through GAIN 1.75, drawn by hand | PASS |
| Tools | X-Bridges library: the search box above it finds a block | PASS |
| Tools | V-Lab model: PS Constant 24, drawn by hand | PASS |
| Matrix | Requirement R-4 attached to the variable of the chart | PASS |
| Matrix | Requirement R-5 attached to the X-Bridges signal | PASS |
| Matrix | Requirement R-7 attached to the V-Lab signal | PASS |
| Matrix | Run verification: every verdict is as calculated by hand | PASS |
| Matrix | Only requirements are rows, not concerns and viewpoints | PASS |
| Tools | The Requirements card of an X-Bridges block knows the requirements of the model | PASS |
| Tools | X-Bridges runs to its stop time without a problem | PASS |
| Matrix | Only running X-Bridges keeps the verdicts valid | PASS |
| Tools | The chart runs: Start leads from State_1 to State_2, Reset leads back | PASS |
| Matrix | Only simulating the chart keeps the verdicts valid | PASS |
| Matrix | Details, filter and CSV | PASS |
| Thread | Digital thread and the impact of the battery | PASS |
| Report | Report, scope full | PASS |
| Report | Report, scope views | PASS |
| Report | Report, scope requirements | PASS |
| Code | Validate | PASS |
| Code | Generate C/H | PASS |
| Save | Save, reopen, save again: the same model | PASS |
| Save | After reopening, the verification run gives the same verdicts | PASS |
| Libraries | The library package is saved on the shelf, exported, and removed from it | PASS |
| Libraries | A standard library is found and imported | PASS |
| Parameters | The tab opens and explains itself without a design | PASS |
| Configuration | Repository, branch, commit, compare, tag, merge | PASS |
| Configuration | External access: the API answers with the token only, until switched off | PASS |
| Shell | Light and dark theme, help, switch to SysML v1.6 and back | PASS |

## Repeat the review

```bash
npx vite --port 3000
```

```bash
node scripts/review_sysmlv2_full_model_in_app.mjs
```

The script uses only the app's own controls. Pictures, `results.json` and the saved project go to a folder of the system's temporary directory,
or to the folder given as argument.
Another address of the app is given as `APP=http://127.0.0.1:3001/`.
