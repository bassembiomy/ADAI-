# SysML v1.6 final review — BDD, IBD, Requirements, Use Case, Sequence, Package diagrams, relationships, inheritance, model tree

Date: 2026-12-10. Planner, acceptance authors, verifier: Opus. Executors: Sonnet (fixes), Haiku (regression runs).

## Request

> Make a full test on the BDD, IBD, requirements diagram, use cases, sequence diagram and package diagram, their rules
> and connections between each block and another, inheritance and the tree; make sure it all fulfils SysML v1.6 rules
> and behaviour, as a SysML expert and UI and back-end expert. Final review for the tool.

## Method

1. **Acceptance (Opus, 5 parallel authors).** One behavioural suite per area in `src/engine/sysml/review/`. Every case
   drives the command gateway the editor uses (`executeSysmlCommand`, results merged into the state) or the pure rule
   functions the canvas uses to offer tools (`getCanvasRelationshipKinds`, `getLegalRelationshipKinds`,
   `evaluateSysmlConnection`, `evaluateOwnership`). The expected outcome of every case comes from SysML 1.6 / UML 2.5
   (clause cited in the test name or a comment) and Cameo practice — never from what the code currently does.
   Positive cases (legal → committed, model as the spec says) and negative cases (illegal → rejected with a diagnostic,
   model unchanged).
2. **Triage (Opus).** Each red case is classified: product defect (spec clause, evidence) or test defect (wrong command
   shape / API use — fixed in the test; the expected SysML semantics are never weakened to match the code).
3. **Fix (Sonnet).** One work package per defect group, against the red tests, scoped to SysML 1.6 / Cameo semantics.
4. **Regression (Haiku).** Full vitest + SysML e2e before/after, compared by test title.
5. **Verification (Opus).** Re-run acceptance, review diffs, check the running app on the user's projects.

## Areas and suites

| Suite | Area | Scope |
|-------|------|-------|
| `structure.review.test.ts` | BDD, inheritance, model tree | Blocks, value types, enumerations, interface/constraint blocks; part / reference / value properties; association, composition, shared aggregation (ends ⇔ properties, multiplicity, navigability); generalization (block↔block legal, cross-metaclass illegal, self / cycle illegal, `isLeaf` not specializable, inherited features and redefinition); ownership matrix and `moveElements` (legal owners, cycles); diagram ownership per diagram kind |
| `ibd.review.test.ts` | IBD | Parts / references typed by Blocks, part typed by its owner; ports (standard, proxy, full, flow) on Blocks and on parts; connectors: assembly (part↔part), delegation (frame↔part), binding, ownership by the context Block, end paths, port direction / conjugation compatibility, inherited parts and ports usable in a subtype's IBD, item flows |
| `requirements.review.test.ts` | Requirements diagram | Requirement properties (id, text) and uniqueness; containment (requirement → requirement only, no cycles); deriveReqt, satisfy, verify, refine, trace, copy — legal client / supplier kinds and direction; test case; suspect links on change |
| `behavior.review.test.ts` | Use Case and Sequence diagrams | Actors, use cases, subject; association actor↔use case; include / extend (use case ↔ use case, extension points), generalization actor↔actor / UC↔UC, illegal pairs; Interaction owned diagram; lifelines represent properties of the context; synchronous / asynchronous / reply messages, operations and signal receptions |
| `package.review.test.ts` | Package diagram and cross-cutting | Package containment and namespaces, package import / element import / merge (visibility, self, cycles), dependency and allocate, diagram shortcuts, show contents; deletion impact and cascade; undo / redo of each mutation; save → load round trip preserves the model |

Acceptance command: `npx vitest run src/engine/sysml/review`

## Status

| Step | Status | Notes |
|------|--------|-------|
| Acceptance | done | 5 suites, 497 cases + 2 follow-ups |
| Triage | done | see below |
| Fixes | done | G1–G4, R7; I8 / I10 implemented as features (plan 2026-12-11) |
| Regression | done | SysML unit suites green except pre-existing helpCoverage; SysML e2e 58 pass / 34 fail before and after, 0 new failures |
| Verification | done | the four user projects opened in the app: every diagram kind renders, no page errors, Validate clean, Generate C/H passes its structural check |

## Triage

Each red case was read against the spec clause it cites and against the code. "Fix" means the tool is changed to follow SysML 1.6 / Cameo, with the acceptance case as its test. "Gap" means ADIA does not have the feature; it is recorded, not invented.

### Requirements (86 cases, 15 red)

| Id | Defect | Decision | Where |
|----|--------|----------|-------|
| R1 | Four endpoint tables disagree; verify/refine from any NamedElement and satisfy from a Package are rejected (§16.3.2) | Fix: one table used by connectionPolicy, policy, validation, requirements | `connectionPolicy.ts:46`, `policy.ts:233`, `validation.ts:330`, `requirements.ts` validDirection |
| R2 | «copy» does not set `copiedFromId` or keep the copy's text read-only (§16.3.2.2) | Fix | `requirements.ts:162`, gateway updateElement |
| R3 | Duplicate requirement Id not reported by repository validation | Fix | `validation.ts:89` |
| R4 | Changing requirement text does not mark linked relations suspect | Fix: call `markSuspectLinks` | gateway updateElement |
| R5 | createElement skips the ownership check that move uses | Fix | gateway `gateCreateElement` |
| R6 | `toRequirementPatch` rules not applied by updateElement | Fix | `requirementUpdateRules.ts` |
| R7 | Requirements diagram scope adds unpresented endpoints | Fix, after checking the user's diagrams keep their content | `requirementsDiagramScope.ts:41` |

### Package and cross-cutting (92 cases, 11 red)

| Id | Defect | Decision | Where |
|----|--------|----------|-------|
| P1 | createElement never derives `namespace` from the owner, so qualified names are wrong and Block / Requirement names are treated as globally unique (137 of 147 definitions in MR_PLD have an empty namespace) | Fix: derive on create; recompute on load (derived data, not model content) | gateway createElement; `validation.ts:88` |
| P2 | Two packages with the same name in one namespace are not reported (UML §7.4.3 distinguishable members) | Fix | `validation.ts:88` |
| P3 | Package import of itself, an ancestor or a descendant, and element import of an owned element, are accepted | Fix | `packagePolicy.ts:20-46` |

### IBD (85 cases, 11 red)

| Id | Defect | Decision | Where |
|----|--------|----------|-------|
| I1 | createDiagram does not check that an IBD's context element is a Block (§8.3.1.2) | Fix | gateway createDiagram |
| I2 | createOwnedFeature on a real IBD id does not check owner = context Block | Fix | gateway `isBlockIbdContext` |
| I3 | A Block composing itself with lower bound ≥ 1 is not reported (infinite composite) | Fix: diagnostic | `validation.ts:162` |
| I4 | The case expected a part created on an IBD to appear as a composition line on the BDD | Test corrected: Cameo creates no association for an IBD part; the BDD shows it in the parts compartment. The BDD→property direction is S1 | — |
| I5 | Delegation to a port of a nested part is rejected (§8.3.2.2 NestedConnectorEnd; Cameo allows) | Fix | `connectorEnds.ts:291` |
| I6 | Frame-port ↔ frame-port pass-through connector rejected (Cameo allows) | Fix | `sysmlIbdConnectorCommands.ts:105`, `connectorEnds.ts:285` |
| I7 | Binding to a property the part type does not have is accepted | Fix | `ibd.ts:276` |
| I8 | Binding with value properties — value properties are not IBD symbols | Gap (no parametric/value-property symbols on the IBD canvas) | — |
| I9 | Item flow conveying a Block or Signal rejected (§9.3.2.9) | Fix, incl. the connector editor's list | `ibd.ts:364`, `IbdConnectorEditor.tsx:66` |
| I10 | Item flow vs. InterfaceBlock flow properties not checked | Gap (no FlowProperty on InterfaceBlock, `SYSML_V1_6_GAP_ANALYSIS.md:24`) | — |

### BDD, inheritance, model tree (125 cases, 15 red)

| Id | Defect | Decision | Where |
|----|--------|----------|-------|
| S1 | Drawing a composition / shared aggregation on a BDD creates no part / reference property at the whole end (UML §11.5.3; Cameo creates it, named by the role, with the end multiplicity) | Fix: create the end property with the relationship, reuse a matching existing property, delete it with the association | gateway createElement relationship path |
| S2 | Reflexive composition (Folder ◆ Folder [0..*]) and reflexive association rejected | Fix (self-composition with lower ≥ 1 is flagged, I3) | `connectionPolicy.ts:91`, `sysmlCreationRules.ts:266` |
| S3 | An isLeaf Block can be specialized and is offered as a general | Fix in gateway, validator and canvas offering | `connectionPolicy.ts:117`, `policy.ts`, `sysmlCreationRules.ts` |
| S4 | Value property typed by an Enumeration rejected | Fix | `sysmlOwnedFeatureCommands.ts` isCompatiblePropertyType |
| S5 | Two features with the same name in one Block: only the BDD validator reports it | Fix: repository validation reports it | `validation.ts`, `bdd.ts:175` |
| S6 | createElement does not run definition rules (ValueType unit = Block accepted) | Fix | `validation/dependencyScope.ts:238` |
| S7 | Create with a missing or illegal owner accepted | Same fix as R5 / B2 | gateway `gateCreateElement` |
| S8 | Namespace not derived on create | Same as P1 | — |
| S9 | An owned property with an inherited property's name does not hide it | Fix (low) | `bdd.ts:105` |
| S10 | Duplicate qualified-name check ignores metaclass; NON_NAVIGABLE_ENDS is an error (UML allows it) | Fix (low): distinguishable by metaclass; warning | `dependencyScope.ts`, `bdd.ts` |

### Use case and sequence (109 cases, 11 red)

| Id | Defect | Decision | Where |
|----|--------|----------|-------|
| B1 | Deleting a subject leaves `subjectId` dangling | Fix: clear the reference (Cameo) | `policy.ts:528` |
| B2 | Actor / Interaction with a missing owner, Interaction owned by a Signal or Requirement, accepted | Same fix as R5 / S7 | gateway `:1021` |
| B3 | Moving a use case into its subject Block refused while create allows it | Fix: Block may own UseCase (Classifier::ownedUseCase) | `ownershipPolicy.ts:77` |
| B4 | Empty actor / use case name accepted | Fix: diagnostic | `useCases.ts:115` |
| B5 | «extend» condition stored as the relationship name | Fix: own `condition` field, shown where it is shown now | `sysmlUseCaseCommands.ts:68` |
| B6 | Deleting an extension point leaves the «extend» and the use case pointing at it | Fix: cascade with confirmation (high) | `policy.ts:529`, `mutations.ts` |
| B7 | Canvas offers an «include» that closes a cycle | Fix: pre-check uses the gateway rule | `useCaseDiagramView.ts:381` |
| B8 | Signal sent to a Block with no Receptions is not flagged | Fix as a warning (old models stay loadable) | `interaction.ts:638` |

## Fix groups

Gateway edits are shared, so groups run one after another.

| Group | Items | Status |
|-------|-------|--------|
| G1 Requirements | R1–R7 | R1–R6 done (e98b351). R7: the user chose Cameo behaviour (2026-12-11) — done: a diagram with placed elements shows exactly those. Checked against the user's files: the canvas already drew only placed elements (projectLegacyDiagram filters by presentation); the auto-added far ends (642 / 156 / 891 elements in MR_PLD_A5414465340 / TRUCK / TRUCK_v2) appeared only in report figures, so no model file was changed and the reports now match the canvas |
| G2 Structure and package | P1–P3, S1–S10, I3 | done |
| G3 IBD | I1, I2, I5, I6, I7, I9 | done |
| G4 Behavior and ownership on create | B1–B8 (B2 with R5 if G1 does not cover it) | done |
