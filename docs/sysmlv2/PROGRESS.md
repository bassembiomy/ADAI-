# SysML v2 progress

| Package | Scope | State |
|---|---|---|
| K1 | Kernel: lexer, parser, model, resolver, validator, library conformance | done: 52 acceptance tests, 94 OMG library files parse and resolve with 0 errors |
| K2 | Kernel: edit, evaluate, matrix, thread, CM, OMG API | done: 34 acceptance tests plus planner probes; unit errata and merge conflicts fixed |
| U1 | Language choice, project persistence, kernel host (Electron + dev) | done |
| U2 | v2 tree, diagrams, symbols, inspector, text editor | done |
| U3 | Verification matrix, X-Bridges/V-Lab binding, native state machine, CM and thread panels | done |
| R1 | Packaging with a Java runtime, e2e, help, release checks | done on Linux; Windows installer to be built and tried by the user |

## Notes
- The OMG Pilot Implementation jar was considered as the engine. Running it was blocked in the build environment, so the
  kernel is ADIA's own Java code, checked against the OMG standard libraries.
- Errors found in the published OMG library (0.64.0): `SI::tonne` conversionFactor is 1.0e-3 (must be 1.0e3), `SI::'astronomical unit'`
  is 149597870691e11 (exponent must go). Library files stay unmodified; the kernel applies a published errata list.
- Comparisons use a relative tolerance of 1e-12 (floating-point rounding only).
- 2026-12-22: opt-in external OMG API access and Help section done. Five help tests (helpCoverage x2, moduleTopics, notationReference,
  referenceTopics) fail identically on f5aa47d, before SysML v2. Baseline for the final regression comparison: f5aa47d.
- Regression vs f5aa47d (18,155 baseline tests): one new failure, ResizablePanel.test.tsx (`shell.properties` id), sent to U5. Seven tests fail on both.
- 2026-12-22: independent review found 12 defects (4 false-TRUE paths, data loss, slow resolution). Kernel part fixed and gated by
  `kernelReview.acceptance.test.ts` and `kernelVerdictOracle.acceptance.test.ts` (random models against an independent oracle).
  App part (U5: canvas ids, stale verdicts, edit races, drafts, history bundle, chart restore, elkjs routing) in progress.
- Rule: a verdict is `true` only if every check was made on resolved, measured data. Anything missing, truncated, unused or failed is `undetermined`.
- App part of the review (U5) and lossless history join (K5) done. Open: second review, full v1 e2e comparison, release checks, Windows build by the user.
- Second independent review: 11 of the 12 earlier fixes hold, verdict "do not ship yet". The earlier claim that every false-TRUE path was closed was
  wrong. Open blockers: simulation sampled at the state-machine tick; merge undone by the next commit. Also: unset values, unmeasured
  requirements, temperature differences, framed concerns / objective constraints / returned verdicts. Packages K6 and U6, gated by
  `kernelReview2.acceptance.test.ts` and `sampling.acceptance.test.ts`. A third review follows.
- K6/K7: `true` is built at one place from a complete evidence record; unevaluated content blocks it (`Unevaluated.java`). `kernelUsable.acceptance.test.ts` guards the opposite error: ordinary models must still be decided. Kernel suites 148/148.
- U6: solver step and sampling check, merge loads its result, commits checked against the branch head, better creation defaults, Retry.
- CmPanel: repository work is serialised (a background refresh could write back the previous branch). Being confirmed by repeated runs of
  `panels.test.tsx`, which failed about 1 in 11 under load before.
- Browser run of 3f060e8 against f5aa47d: 10 failures on both; the two new ones do not reproduce (300-block drag 4/4, sysmlv2-ui 27/27 on 5dbf0f4).
- Third independent review: "do not ship yet". Blocker: a pulse between two samples (40 ms in a 10 s run) still gave TRUE from X-Bridges and V-Lab.
  Also: undo past a merge then commit drops the merged content silently; `:=` start values count although an action assigns the feature;
  unconnected symbols laid out in one row; help gaps. Packages K8 (`kernelReview3.acceptance.test.ts`) and U7
  (`shortEvents.acceptance.test.ts`) done.
- Dependencies: http-cache-semantics 4.3.0 and parse5 8.1.1 clear both high findings (`npm audit fix` itself crashes in npm).
- Re-check of K8/U7: sampling, undo and grid hold (96 random pulses, none TRUE). New blocker: a `bind` is ignored when the attribute has a value of
  its own (false TRUE). Package K9 (`kernelBindings.acceptance.test.ts`, fails until it lands) with an audit of every way a feature gets a value.
  Step budget raised to 1,000,000 so that 0.1 ms controllers over 10 s are decided. U8: overview opens on an empty area.
- K9 done (`eval/Bindings.java`; every value source audited in `kernelValueSources.test.ts`), U8 done.
- Release run on 8376e4b: theme, security, project-files pass; vitest 18,387 passed, 7 failed, the same 7 as f5aa47d (5 help tests, `cppcheck` and
  `avr-gcc` not installed here). `npm run build` passes up to `build:electron`, which refuses to run as root in the container.
- Re-check of 8376e4b: "do not ship". A satisfier or subject named by a path loses its context (false TRUE); assertions the value breaks do not count;
  the properties panel is missing on return from X-Bridges/V-Lab. Outside the path form: 1,500 random models, no false verdict.
  Packages K10 (`kernelSatisfier.acceptance.test.ts`, fails until it lands) and U9 in progress.
- K10, K11 and U9 done (`Occurrences.java`, `Reach.java`; oracle over 2,000 random models: 0 wrong, 0 needlessly undetermined).
  Known, conservative: assignments and assertions read through calls count per feature, so a sibling usage may also become undetermined.
- Check of c82d41d: one blocker, a typed subject that nothing claims to satisfy was judged on the type's defaults. K12/K13 fix it, with a sweep of
  every fallback to a default, a definition or an empty set (`kernelUnclaimed.acceptance.test.ts`); U10: undo keys, "not claimed", reasons shown.
- Check of d97058e: no blocker, 0 false TRUE in 1,800 models. To fix before release: evidence of another requirement in the matrix detail panel (U11);
  variant choice by `part redefines engine = engine::six`, claims by a part of the wrong type, clearer messages (K14).
- Browser runs in a git worktree with a linked `node_modules` fail two v2 diagram tests: Vite serves the ELK worker from outside the folder and its
  address is lost. Run them in the real checkout. The built and the packaged Linux app load the worker (checked). `elkLayout.ts` now falls back to the
  in-page layout when the worker cannot load.
- K14, U11 done. Full browser run of c82d41d: 10 v1 failures, exactly those of f5aa47d. Vitest 18,441 passed, the same 7 failures as f5aa47d.
- Regression check of 6e1960b: "do not ship". A part given a whole-part value (`part redefines engine = g`, `= engine::four`) drops what other levels
  state about it. Read directly it was FALSE, through the subject TRUE: two evaluation routes disagreed. Package K15
  (`kernelWholePart.acceptance.test.ts`, fails until it lands) makes them one; the oracle then judges every model both ways.
- On 6e1960b in the real checkout: sysmlv2 browser tests 17/17, theme, security, project-files and `npm audit --audit-level=high` pass.
- K15 done (`eval/WholePart.java`). On 20a66cf: browser v2, build, provision, theme, security, project-files and npm audit pass; vitest stopped.
- Check of 20a66cf by comparing up to 31 equivalent questions per value: an older false TRUE, `Evaluator.effective` stops its search before other
  inheritance branches. K15 also made family limits beside a chosen part undetermined. Package K16 (`kernelInheritedOverride.acceptance.test.ts`,
  fails until it lands) with a route-comparison test over random models.
- K16 (one effective-value lookup over all inheritance branches) and K17 (`eval/SameFeatures.java`, a feature that redefines several) done.
  `kernelRoutes.test.ts` asks each value of random models in 13 equivalent forms; four generators at 3,000 models each: 0 wrong, 0 needless.
- Check of e9ccab3: 1,600 fresh models without a disagreement, 38 customer models and the GUI pass are clean; one blocker: when two parents each redefine
  the same part, only the first parent's statements count (false TRUE). Package K18 (`kernelTwoParents.acceptance.test.ts`, fails until it lands).
  Final run on e9ccab3: browser v2 17/17, build, provision, theme, security, project-files, npm audit pass; vitest stopped for K18.
- K18 done: one definition of a usage's members in its context; warning INHERITED_TWICE. Limit: a new member declared in only one of two such parents
  resolves only if that parent is listed first (otherwise an UNRESOLVED error, never a true verdict).
- Final run on 8bbc8b4 in the real checkout: browser v2 17/17, build, provision, theme, security, project-files, npm audit (high) pass;
  vitest 18,536 passed, the same 7 failures as f5aa47d.
- Re-check of 8bbc8b4: **ship** for the browser build; about 13,000 new models without a route disagreement, 38 customer models unchanged. Limits named:
  (a) a part renamed while redefined (`part motor :>> eng`) and its old name redefined again can give a silent false TRUE; (b) a usage that subsets two
  contradictory parts. Package K19 (`kernelRenamed.acceptance.test.ts`, fails until it lands) fixes (a).
- K19 done: (a) and (b) fixed, warning RENAMED.
- Closing check of 6a103f3: **ship** for the browser build, no blocker, no false TRUE in about 7,200 models; 38 customer models unchanged.
  On 6a103f3: sysmlv2 code tests 456/456, v2 browser tests 17/17, provision pass. Last full v1 + v2 run: 8bbc8b4 (only kernel changes since).
- Limits, never a false TRUE: a whole-part value beside another statement about the part; a usage of two parts that differ; a new member declared in
  only one of two parents (may be unresolved, with an error). Wish: a model warning when one owner redefines a single-valued part twice.
- 2026-12-23, user report from Windows: the app stayed at "Starting the SysML v2 kernel" for ever. A kernel that could not start was started again
  by every status check, which hid the reason. Now the failure stays on screen until Retry with its reason, a Java that cannot run the kernel is
  followed by the next one, and `npm start` uses the runtime made by `provision:sysmlv2`. The user confirms "Kernel ready" on Windows
  after the update; the original cause there was not seen (old Java likely).
- Same day: undo pressed right after an edit could empty the undo history (the late host state was taken for another project). Fixed.
- 2026-12-23, user requests: double-click on the diagram searches and creates an element there; the tree menu lists what an element can own at
  once with a search; the palette is a foldable column with categories and search; "No thread node with that id" fixed. Acceptance:
  tests/e2e/sysmlv2/createElements.acceptance.spec.ts. The canvas-share check now counts canvas + palette, and the canvas alone when folded.
- 2026-12-23, user request: every message says what, why and how to fix (validate/Advice.java, syntax/Hints.java, NameSuggestions; GET /adia/v1/rules).
  21 model rules after the kinds of checks in Cameo's published suites, MagicGrid checks on request (`checks: ["method"]`, saved per project), follow-up
  remarks of a syntax error or unresolved name are held back. UI: Problems tab, alert for new errors, marks in tree and diagram.
  Acceptance: kernelAdvice, kernelRepair, problems.acceptance.spec. v2 code tests 538/538, v2 browser tests 30/30 (Chromium).
  Benchmark limits: Cameo's rule pages were read as lists of names (no public list of SysML v2 rules found); no other tool compared.
  Known: one weak requirement gives up to six remarks; `part car { mass = 5; }` is valid and gets no remark. No "ignore".
- 2026-12-23: repairs with one click (`repairs` of a diagnostic; validate/SyntaxRepairs.java, NameSuggestions, RequirementIds; buttons in the alert,
  Problems and Inspector, one undo step). Acceptance: kernelFixes, problems.acceptance.spec. About 1,250 random mistakes in the two MR PLD models:
  about 1,100 repairs applied, each removed an error (or warning) and none added one. v2 browser tests 32/32.
  Limits: syntax repairs are tried on the changed text, 5 per analysis up to 40,000 characters, 1 up to 200,000, none above (+26 % analysis time for a
  94,000-character text with a syntax error). Name repairs are checked by lookup only: with several similar names a later button can name a feature of
  the wrong kind, which gives another message.
- 2026-12-23, user request: requirements decided by the real design, both ways and by themselves (contract DESIGN-LINK.md, user guide TOOLS.md).
  Kernel (`design` in /matrix, eval/DesignLinks.java; oracle 2,500 models, 0 wrong), tool host src/toolLink (SolidWorks, MATLAB, Octave, FreeCAD, own
  programs; approval per tool and file on the machine), UI src/features/sysmlv2/design. Whole loop tried with real FreeCAD 26.3: 195 kg TRUE, length
  written from the model, 234 kg FALSE, result written into the file. SolidWorks only against a mock, MATLAB/Simulink not run, nothing tried on Windows.
  Limits: a DesignValue belongs to the part that carries the DesignSource (an inner part needs its own link); no adapters for CATIA or ANSYS.
  A deleted or no longer judged requirement is marked "NOT CHECKED" in the design; undoing a new link or editing it away by hand does not mark it.
  Code tests 612/612 (v2, kernel host, tool host with FreeCAD and Octave), v2 browser tests 39/39 (Chromium).
- Same day, found by changing the design in FreeCAD during the loop: a write of ADIA could replace work the designer saved at the same moment (lost
  update). A write now goes over the opened state only (`DESIGN_CHANGED`, tried again by the host); deterministic test with FreeCAD, SolidWorks with
  the mock. Loop from the design side: 1300 mm in FreeCAD, FALSE at 253.5 kg after 2.6 s. While a file is open in the FreeCAD window, a save there
  still replaces what ADIA wrote (FreeCAD has no lock); see TOOLS.md.
- 2026-12-23, the user tried the link with real SOLIDWORKS on Windows (one part): 8 mm 0.15552 kg TRUE, 12 mm 0.23328 kg FALSE, back to 8 mm TRUE, a save
  noticed in about two seconds, link kept in the project file. Found by the user: a read while SolidWorks closes ended in an error for ever. Now the
  code TOOL_BUSY (COM errors of a starting or ending program, or its process gone): state "waiting for SolidWorks", asked again by itself with growing
  pauses, 30 times; results are written later too. Tested with the mock, not yet with the real program.
  Still to be tried with SOLIDWORKS: assemblies, configurations, writing into the design, the desktop version.
- 2026-12-23, user request: a permanent place for parameters, in the style of the Factory I/O gateway. New tab Parameters (design/ParametersPanel.tsx):
  "mine = theirs" chosen from two lists, new parameters of the designer appear by themselves (listed again only when the file changed and the tab is
  shown), my own are created with a form. A file can be linked before any value is chosen (kernel lists such a design; kernel rebuilt).
  SolidWorks and FreeCAD now list named dimensions. Acceptance: parameters.acceptance.spec. v2 and tool host code tests 598/598, design link and
  parameter browser tests 8/8 (all v2 browser tests 80/80 by the executor). SolidWorks dimensions tried with the mock only. In-app help has no page for it.
- 2026-12-23, user request: own libraries, saved and used in other models, and the standard libraries to choose from (contract LIBRARIES.md, guide
  LIBRARIES-GUIDE.md). Kernel: `/library/extract`, read-only files below `@libraries/`; host src/libraryShelf (folder of `.kpar` files); UI tab Libraries.
  The vendored OMG libraries (94 files, package 0.64.0) are the newest published on conda-forge on this date. Acceptance: kernelLibraries, libraries.acceptance.spec.
  Limits: desktop version (native folder dialog, network share) not tried; the OMG interchange schema could not be downloaded, so `.kpar` follows
  KerML 10.3 as known and was not exchanged with another tool; `satisfy` and `about` written outside a package do not go into its library.
- Open: Windows installer built and tried by the user.
- 2026-12-23, user request (with the drone drawing of a SysML v2 studio as reference): parts, ref parts and items with their lines are made from the
  tree or a selected symbol. General view and overview draw owned usages as symbols: filled or hollow diamond to the owner, "defined by" to the
  definition; also perform, exhibit and include. New kinds `ref-part` and `ref-item`, edit field `reference`; the creation dialog asks the multiplicity
  and makes a missing definition along. "New relationship…" (toolbar, tree menu, symbol menu), drag between symbols and drop from the tree offer only what
  the language allows (`diagrams/relations.ts`); the menu of a line deletes it or changes composite/ref. "Parts as symbols" is a setting of the user,
  not of the project. Acceptance: usages.acceptance.test.ts, usages.acceptance.spec.ts.
  Found on the way: after two quick changes React Flow could leave out every line of a symbol (`LineEnds` in Canvas.tsx), and several names in
  "Defined by" or "Specializes" were refused. Both fixed. Subsetting is drawn with the hollow triangle.
  Limits: a usage and its new definition are two undo steps, as are a usage and its appearance on a saved view.
  Checks: v2 and kernel host code tests 608 passed, 18 skipped (tool host tests that need a tool not installed here), v2 browser tests 44/44 (Chromium), tsc and theme pass; help tests: the same 5
  failures as before. Windows not tried.
- 2026-12-24, user request: lines of a diagram formed by hand, as in Cameo. Drag a segment (Shift: half of it), a bend, an end along the border of its
  symbol, or the label; menu of a line: rectilinear, oblique, curved, remove bends, reset label, reset to the automatic route. Pure geometry in
  `diagrams/lineShape.ts`, gestures in `LineEdge.tsx`. Stored per view in `layouts` under `line:<edge id>` (bends relative to the innermost symbol that
  holds both ends), so versions and renames carry it. Forming a line fixes the place of its two symbols. Moving a symbol no longer reroutes the lines
  of the others. Limits: a port cannot be moved along its symbol, an end cannot be dragged to another element, and (as with moved symbols) Undo did
  not take a formed line back (it does since the last entry below). Acceptance: lineShape.test.ts, sysmlv2-ui/lines.spec.ts.
- 2026-12-24, user request: BasicCAD (https://basiccad.xyz) as a design tool. Adapter `src/toolLink/adapters/basiccad.cjs`, run by ADIA itself as Node.js:
  variables from the `.cadjson` file, geometry from the Mass Properties panel of the page in a hidden Chrome or Edge (DevTools over a pipe, no port).
  Found on the way: the offline switch of the page does not reach its service worker, so both are cut off and that is checked before the part is
  given; cut off too early BasicCAD lacks a part of itself (1 run in 10 with a new profile), so it waits longer and tries once more. New code NO_RESULTS.
  Tests: adapters.test.ts (file and panel always; the real page with ADIA_BASICCAD_BROWSER), sysmlv2-ui/basicCad.spec.ts (same variable).
  Limits: Windows and the desktop version not tried; depends on the look of the page; no assemblies, no results in the file. See TOOLS.md.
- 2026-12-24, user request: Undo and Redo also cover moved symbols and formed lines, in one history with the text edits (`arrange` in ui/store.ts: a step
  keeps the arrangement of its view, the text is not touched or analyzed). They open the view they change. Every drag counts among the 100 steps kept.
  Acceptance: layoutUndo.test.ts, sysmlv2-ui/lines.spec.ts.
- 2026-12-24, user request: use case, sequence, activity and state machine diagrams on the elements that own them, as in v1 and Cameo (contract
  BEHAVIOR-DIAGRAMS.md). "New diagram" in the tree menu, symbol menu and toolbar; double-click opens; State Transition and Sequence views are editable.
  Two kinds of state machine on any part: SysML states (systems engineer) and a chart of the state machine module (simulation, code).
  Changed on purpose: opening a state def no longer links it to a chart; linked ones open as before. Two older tests follow this.
  Acceptance: behaviourDiagrams.acceptance.test.ts, behaviourDiagrams.acceptance.spec.ts. Limits: messages to oneself are not drawn; a second "Start here"
  adds a start instead of moving it. Windows not tried.
- 2026-12-24, user request: state machine variables in the verification matrix like X-Bridges and V-Lab signals. Numbers of state def charts worked; fixed:
  a Boolean requirement was always undetermined (1/0 of a simulation is now true/false, in the kernel), charts drawn in the module itself were not
  offered, and a name shared by several variables or states measured the first one (now refused, the wizard offers a path or id).
  Acceptance: stateMachineSignals.acceptance.test.ts, stateMachineMatrix.acceptance.spec.ts. Limits: SysML states drawn in the v2 workspace are not
  simulated, only charts are; a chart runs from its initial values, inputs cannot be stimulated from the matrix; a renamed variable must be attached again.
- 2026-12-25, user request: a report for SysML v2 projects (contract REPORT.md). The toolbar's Report button opens a dialog (full model, by viewpoint,
  requirements); the report is HTML in the existing preview. Verdicts come from `verification/judgement.ts`, shared with the Verification Matrix, and
  figures from `ui/diagrams/viewContent.ts`, shared with the diagrams. Code in `src/features/sysmlv2/report/`. Acceptance: report.acceptance.test.ts,
  tests/e2e/sysmlv2/report.acceptance.spec.ts. Limits: view filters are not applied to figures; Geometry, Grid and Browser views are tables. Windows not tried.
- 2026-12-25: report navigation as in v1 (shared `reportNavigation.ts`, v1 output byte-identical), linked figure symbols and path lines; requirements report with the v1 sections, of all requirements or of chosen views; "Generate … report" in the properties of views, viewpoints and stakeholders.
- 2026-12-27, user request: move between the v1.6 and v2 interfaces inside the program. A switch in the toolbar (SysML v1.6 | v2), the same in every
  project. A project holds both models; switching converts and removes nothing, Save writes both, the file opens in the interface it was saved in. Tabs of
  state def charts close with v2 (their charts stay in the v2 model); while such a chart is simulated the change is refused. Text typed in v2 and not applied
  is announced from v1 too. A v1 project without v2 content is saved as before. Acceptance: sysmlv2/languageSwitch.acceptance.spec.ts,
  projectLanguage.test.ts. Limits: no conversion between the models; an older ADIA version refuses a file saved in v1 that has a v2 model.
- 2026-12-27: the Windows gate failed on one light-mode screenshot (Requirements, 6 % different, limit 5 %): its reference image still
  showed the header from before its redesign, and the language switch took the difference over the limit. The reference is now the
  image of the Windows runner; the limit is unchanged.
- 2026-12-29, user request: a live text editor (plan docs/superpowers/plans/2026-12-29-sysmlv2-live-text-editor.md). The text is checked while it is typed,
  mistakes get a zigzag line with a card and the kernel's repairs, and predictions offer what fits at the caret. The model changes on Apply only.
  Code in `src/features/sysmlv2/ui/editor/`. Fixed in the kernel: an unfinished `import ;` beside another import ended the analysis with an error 500.
  Acceptance: language.acceptance.test.ts, codeEditor.acceptance.test.tsx, kernelEditor.acceptance.test.ts, tests/e2e/sysmlv2/textEditor.acceptance.spec.ts.
  Limits: part definitions of the standard library are not predicted behind `:`; following words such as `by` and `to` are not predicted.
- 2026-12-29, user request: imported and own libraries are shown where a definition is assigned (plan docs/superpowers/plans/2026-12-29-sysmlv2-definition-chooser.md).
  `TypePicker` opens a list with one folding group for each library; `typeChoices.ts` finds the choices and how each is written. Libraries of the shelf can be
  taken into the model from the list. Acceptance: kernelTypeChoices.acceptance.test.ts, tests/e2e/sysmlv2/definitionChooser.acceptance.spec.ts.
  Limits: packages nested in a standard library are found by search only; Specializes offers definitions of the same kind.
- 2026-12-30, user request: every feature, selection and connection of every element in the Properties panel, and everything an element can own in its menu, so
  that a whole model is built without typing notation (plan and contract docs/superpowers/plans/2026-12-30-sysmlv2-model-without-text.md). The kernel describes
  the form of an element (`/form`), what fits in a field (`/choices`) and what can be added; the UI in `ui/form/` knows no field by itself. `set` writes every
  field at its place and leaves the text around it; `create` takes all fields in one step; new `copy`, `reorder`, `definitionFrom`. The menu of a diagram is the
  one of the tree. A change that would break another element is refused with the reason at the field.
  Acceptance: kernelForm.acceptance.test.ts, kernelFormCoverage.acceptance.test.ts (every construct read, written, taken back, and rebuilt from nothing),
  formView.acceptance.test.tsx, tests/e2e/sysmlv2/modelWithoutText.acceptance.spec.ts (a model built with the mouse equals the one an expert types).
  Limits: a body expression in braces is typed; "New diagram" still writes its text in the UI; copy, order and definition need a file without syntax errors.
- 2026-12-30: with a slow kernel (seen on the Windows gate) the creation dialog replaced the list of ends while it was used, and an Undo clicked during an
  edit was lost. The list is now shown once the kernel has answered, Undo and Redo wait for the edit under way, and a refused text is sent again by Enter only.
  Acceptance: slowKernel.acceptance.test.ts; modelWithoutText.acceptance.spec.ts also passes with random delays of up to 0.9 s on every answer.
- 2026-12-30, user request: a value of an enumeration could not be given to an attribute ("neither from the text nor the UI"). The kernel accepted
  `attribute mode : FlightMode := FlightMode::hover;` all along, but nothing offered the values. Now they come first behind `:=`, `=`, `default`, `==`, `!=`,
  `assign x :=` and in both branches of a condition; the Value field and the New value of a "Set a value" step have a Choose list, also in the creation dialog;
  `/choices` puts the values of the list first and writes them with its name (`FlightMode::hover`; it wrote `hover`). Code: `ui/editor/enumValues.ts`,
  `form/ChoicesExpression.java`. Fixed on the way: predictions were not asked for again when the live check learned what was missing, and a field paired new
  text with old positions while an edit was under way. Acceptance: kernelEnumValues.acceptance.test.ts, tests/e2e/sysmlv2/enumValues.acceptance.spec.ts.
- 2026-12-30, user request: a new view or viewpoint was missing from the list of views on the workspace, and attributes, values, units and conditions were hard
  to give in requirements, verification cases, constraints and all other elements (plan docs/superpowers/plans/2026-12-30-sysmlv2-smart-values.md).
  The list of views shows views, viewpoints and view definitions; a view just created is opened; choosing a viewpoint opens or makes its view.
  The kernel knows the quantities of ISQ with their SI units (`GET /adia/v1/quantities`, `form/QuantityCatalogue.java`), `/choices` puts the fitting units first
  and the library search is ranked. Text and fields predict quantities as types, `5 [kg]` behind a number, truth values, fitting features also inside parts and
  subjects, functions, and the signs of a condition; also in the dialog of an element still to be made and in the rows of what an element owns.
  Code: `ui/diagrams/viewsList.ts`, `ui/editor/{expected,candidates,valueOffers}.ts`, `ui/form/standInPlace.ts`.
  Acceptance: kernelSmartValues.acceptance.test.ts, tests/e2e/sysmlv2/viewsList.acceptance.spec.ts, tests/e2e/sysmlv2/smartValues.acceptance.spec.ts.
  Limits: the dialog of a new requirement does not predict features of its subject, which does not exist yet; predictions for filters and trigger conditions
  still to be made have no browser test.
- 2026-12-31, user request: the loop requirement def, requirement, require/assume constraint, satisfy, verification def and verification could not be built in the text
  or the UI (plan docs/superpowers/plans/2026-12-31-sysmlv2-requirement-loop.md). The evaluation was right; the way there was not. The prediction of
  `require constraint` led to a syntax error: it now stands between the braces. Every next step of the loop is predicted. The kernel explains and repairs a condition
  outside the braces, a `}` that closed the model early, and a name that lacks its outer package. The UI has Satisfied by…, Verify with… (definition and case in one undo
  step), New requirement… with the inherited values, a Subject in the creation dialogs, and in the properties the values and conditions from the definition and links to
  what satisfies and verifies. Fixed on the way: the Verify dialog had two fields for the requirement, of which "Target" offered parts and
  definitions and was never enough; one field, Requirement, is left.
  Code: `ui/editor/{loop,placeholders}.ts`, `ui/loop/`, `ui/form/{InheritedField,LinksField}.tsx`, kernel `form/{Inherited,LoopFields}.java`,
  `edit/fields/InheritedValues.java`, `syntax/StrayBrace.java`, `validate/ConditionRules.java`.
  Acceptance: kernelRequirementLoop.acceptance.test.ts, tests/e2e/sysmlv2/requirementLoop.acceptance.spec.ts.
- 2026-12-31, user request: a full SysML v2 model to test all features of the app, and a review with it. `models/sysmlv2_full_test` (468 elements, every element class of
  the catalogue, 0 errors, 7 requirements with verdicts calculated by hand), taken through the unmodified app by `scripts/review_sysmlv2_full_model_in_app.mjs`:
  59 of 70 checks pass. The 10 defects found are listed with their causes in `models/sysmlv2_full_test/README.md`; they were repaired next.
  Acceptance: kernel/fullModel.acceptance.test.ts.
- 2026-12-31, user request "Repair": the 10 defects of that review are repaired, 70 of 70 checks pass (table in the README of the model).
  View conditions are applied by the kernel (`resolve/ViewConditions.java`, `Filters.java`): each expose carries `hidden` and `undecidedFilters`; a metaclass test follows
  the metamodel, so a connection is a part. The matrix leaves out concerns and viewpoints. The signature of a verification leaves out what a run records; records signed
  by older versions are still recognised (`isSignedBy`). Code: `verification/evidence.ts`, `ui/diagrams/{layout,projection,onView}.ts`, `ui/problemList.ts` (`causeFirst`),
  `ui/ElementRequirements.tsx`, `XbridgesWorkspace.tsx`, `smAppAdapter.ts`.
  Acceptance: kernel/viewFilter, kernel/matrixRows, ui/__tests__/fullModelRepairs, ui/__tests__/elementRequirements, ui/__tests__/filteredView,
  xbridges/librarySearch, stateMachine/savedAtRest.
  Limits: conditions that read a value of a mark (`(as Safety).isMandatory`) are not evaluated; in views of one element (interconnection, action flow, states) the filter
  acts on what is exposed, not on the parts drawn inside; an import filter does not see marks given with `about`.
- 2027-01-01, user request: a SysML v2 reference project of the air fryer the user designed in 3D Builds. `models/air_fryer` (41 part definitions, 20 requirements,
  17 views, one chart), built and saved in the unmodified app by `scripts/build_air_fryer_reference_in_app.mjs`, 29 of 29 checks pass. 16 requirements TRUE, 4 wait for
  a physical test. Assumptions and what the design does not hold are in the README of the model. Acceptance: kernel/airFryerModel.acceptance.test.ts.
  Found, not repaired: the guards of a chart stand in the SysML text as documentation, so the kernel warns of a `TRANSITION_CONFLICT` for two guarded transitions of one
  state; and the dialog "Attach to simulation" writes a verification without a subject, which the kernel warns of (`CASE_NO_SUBJECT`).
- 2027-01-01, user request ("add the warnings"), after a heater model whose requirement stayed UNDETERMINED: two warnings with repairs, `LIBRARY_QUANTITY_AS_VALUE`
  and `NUMBER_FOR_QUANTITY` (see API.md), and plain reasons in the matrix. How verdicts are decided is unchanged. Tried in the app with the user's file: UNDETERMINED before;
  after the four offered repairs TRUE, and FALSE with a measured 1700 W. Code: `validate/{LibraryQuantityRules,NumberTypeRules}.java`, `eval/LibraryQuantity.java`.
  Acceptance: kernel/kernelSilentMistakes.acceptance.test.ts.
- 2027-01-01, user request (reach CATIA V5, Altium and VS Code): three more built-in design tools, `CATIA V5`, `Altium` and `C source code` (the values an embedded
  engineer writes are judged like the mass of a SolidWorks part), and **Review in VS Code** for generated code (`src/codeReview`). See TOOLS.md for the limits. CATIA and
  Altium were tested against stand-ins only. Acceptance: src/toolLink/{catiaAdapter,altiumAdapter,csourceAdapter}.test.ts, csourceLink.acceptance.test.ts,
  src/codeReview/host.acceptance.test.ts. The PowerShell tests need `pwsh` on the PATH or in `ADIA_PWSH`.
