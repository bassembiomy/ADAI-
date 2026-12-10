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
