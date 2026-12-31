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

## Review of 2026-12-31: 59 of 70 checks pass

The 11 failing checks come from the 10 defects below. None of them loses model content, and no verdict was calculated wrongly.

| # | Defect | Cause |
|---|---|---|
| 1 | Simulating a chart, which changes nothing in it, marks the verdicts of tools as stale. | The chart editor writes the default `decomposition: "OR"` into the chart; `verification/evidence.ts` counts it as a change. |
| 2 | Running X-Bridges with a Scope marks the verdicts of tools as stale. | The curve the Scope recorded (`data.state.history`, `stepCount`) is part of the signature. |
| 3 | An activity diagram with a lane draws parallel steps on each other (the fork on `backHome`). | `ui/diagrams/layout.ts` gives all steps of one row and lane the same place. |
| 4 | An activity diagram leaves out a flow between parameters of steps (`film.picture` to `store.picture`), without a message. | `actionFlowProjection` looks for the last name of the path among the steps. |
| 5 | A view shows more than its `filter` or `expose ...[@Mark]` lets through. | Filters are not evaluated. Known and written in the help; the report prints a note. |
| 6 | One wrong type name (`part motor : Motr`) is announced as "cannot resolve 'motor.mass'", without a repair. The cause and its repair are further down the list. | The first error in the text is announced, not the one the others follow from. |
| 7 | The matrix lists concerns and viewpoints as requirements, always UNDETERMINED. The report counts only requirements. | They are requirement usages for the kernel; the matrix does not leave them out. |
| 8 | "Search Logic..." above the X-Bridges library does nothing to the library. | The text filters only the quick menu of the canvas (`XbridgesWorkspace.tsx`, `filteredBlocks`). |
| 9 | The Requirements card of X-Bridges and V-Lab blocks says "No requirements exist in the repository yet" in a SysML v2 project. | The card reads the SysML v1 repository. |
| 10 | Small: unnamed actions are titled `(ActionUsage)`; the state highlighted by a simulation is saved in the project and is gone after reopening (this is the failing Save check; files and layouts are equal). | |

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
| Layout | View deliverFlow: no symbol lies on another | FAIL |
| Layout | View superviseFlow: no symbol lies on another | PASS |
| Layout | View flightStates: no symbol lies on another | PASS |
| Layout | View useCaseOverview: no symbol lies on another | PASS |
| Layout | View structureView: no symbol lies on another | PASS |
| Layout | View requirementsView: no symbol lies on another | PASS |
| Layout | View safetyView: no symbol lies on another | PASS |
| Diagrams | The activity diagram shows the object flow keepPicture and both guards | FAIL |
| Diagrams | Unnamed actions are not shown with the internal name of their class | FAIL |
| Diagrams | safetyView shows only what its filter @SafetyRelevant lets through | FAIL |
| Diagrams | Every element symbol can be opened from the tree by a double-click | PASS |
| Properties | The property form of every element of the model | PASS |
| Properties | The result of the analysis case: 1.8 MJ / 1000 W | PASS |
| Editing | A value with a unit is set in the property panel and undone | PASS |
| Editing | Rename follows into every use, and is undone | PASS |
| Editing | Redo brings an undone change back | PASS |
| Text editor | A wrong name gets a zigzag line, a message and a repair | PASS |
| Text editor | Predictions while typing: types, units, enum values | PASS |
| Problems | A new error is announced, listed, repaired | PASS |
| Problems | Of one wrong type name, the message announces the cause and its repair | FAIL |
| Problems | The list with filter, MagicGrid checks and CSV | PASS |
| Diagram editing | New diagram of every kind from the tree, opened and undone | PASS |
| Creation | Every kind the tree menu offers for a part definition is created and undone (1 of 2) | PASS |
| Creation | Every kind the tree menu offers for a part definition is created and undone (2 of 2) | PASS |
| Tools | Chart of the flight controller, drawn in the state machine module | PASS |
| Tools | X-Bridges model: Constant 1 through GAIN 1.75, drawn by hand | PASS |
| Tools | X-Bridges library: the search box above it finds a block | FAIL |
| Tools | V-Lab model: PS Constant 24, drawn by hand | PASS |
| Matrix | Requirement R-4 attached to the variable of the chart | PASS |
| Matrix | Requirement R-5 attached to the X-Bridges signal | PASS |
| Matrix | Requirement R-7 attached to the V-Lab signal | PASS |
| Matrix | Run verification: every verdict is as calculated by hand | PASS |
| Matrix | Only requirements are rows, not concerns and viewpoints | FAIL |
| Tools | The Requirements card of an X-Bridges block knows the requirements of the model | FAIL |
| Tools | X-Bridges runs to its stop time without a problem | PASS |
| Matrix | Only running X-Bridges keeps the verdicts valid | FAIL |
| Tools | The chart runs: Start leads from State_1 to State_2, Reset leads back | PASS |
| Matrix | Only simulating the chart keeps the verdicts valid | FAIL |
| Matrix | Details, filter and CSV | PASS |
| Thread | Digital thread and the impact of the battery | PASS |
| Report | Report, scope full | PASS |
| Report | Report, scope views | PASS |
| Report | Report, scope requirements | PASS |
| Code | Validate | PASS |
| Code | Generate C/H | PASS |
| Save | Save, reopen, save again: the same model | FAIL |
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
or to the folder given as argument. The checks of the defects above fail until the defects are repaired.
