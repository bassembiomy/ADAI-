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
| Acceptance | in progress | 5 Opus authors |
| Triage | open | |
| Fixes | open | |
| Regression | open | |
| Verification | open | |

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
| I4 | BDD composition and part property are separate elements (a part property is the composite end, UML §11.5) | Fix with the structure group | gateway createElement / createOwnedFeature |
| I5 | Delegation to a port of a nested part is rejected (§8.3.2.2 NestedConnectorEnd; Cameo allows) | Fix | `connectorEnds.ts:291` |
| I6 | Frame-port ↔ frame-port pass-through connector rejected (Cameo allows) | Fix | `sysmlIbdConnectorCommands.ts:105`, `connectorEnds.ts:285` |
| I7 | Binding to a property the part type does not have is accepted | Fix | `ibd.ts:276` |
| I8 | Binding with value properties — value properties are not IBD symbols | Gap (no parametric/value-property symbols on the IBD canvas) | — |
| I9 | Item flow conveying a Block or Signal rejected (§9.3.2.9) | Fix, incl. the connector editor's list | `ibd.ts:364`, `IbdConnectorEditor.tsx:66` |
| I10 | Item flow vs. InterfaceBlock flow properties not checked | Gap (no FlowProperty on InterfaceBlock, `SYSML_V1_6_GAP_ANALYSIS.md:24`) | — |
