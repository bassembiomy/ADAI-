# SysML editor — Cameo / SysML 1.6 alignment of panel, tree, ports, stereotypes, views, sequence and use cases

Date: 2026-12-16. Planner, acceptance author and verifier: Opus. Executors: Sonnet (code), Haiku (regression runs).
References: OMG SysML 1.6 (ISO/IEC 19514), UML 2.5.1, Cameo Systems Modeler / MagicGrid practice, INCOSE SE Handbook
(views and viewpoints per ISO/IEC/IEEE 42010).

## User request (summary)

1. BDD: the type of a block cannot be changed from the property panel (e.g. Block → InterfaceBlock).
2. A proxy port can be added where it must not be; every port must only be addable on the right element, else an
   error message.
3. The tree, the property panel and the diagram must agree; every property-panel field must work and reach the tree and
   the diagram ("golden rule").
4. View and Viewpoint must do their job (as in Cameo / MagicGrid), not only sit on a diagram.
5. A sequence diagram must be creatable on a use case, connected to it, and open from it (Cameo behaviour).
6. Sequence diagram: loop / opt / alt cannot be added; text on a self message and on an execution specification does
   not appear and they cannot be moved where the user wants.
7. Requirements diagram: a use case placed on it does not open its use case diagram or its sequence diagram.
8. Stereotypes cannot be applied anywhere in the app.

## Findings (code read on 2026-12-16, before any change)

| # | Finding | Where |
|---|---------|-------|
| F1 | No kind-conversion command. The right-panel "Stereotype" select writes a stray `stereotype` field that nothing reads; `kind` never changes, the BDD hard-codes «block». Inspector Metaclass is read-only. | `App.tsx` ~17821, gateway `updateElement`, `inspectorSchema.ts` 166 |
| F2 | An InterfaceBlock cannot own any port (model has no `ports`), yet the ownership matrix offers it; the gateway answers ELEMENT_NOT_FOUND. A proxy port can be created untyped; a typed standard port can be switched to proxy while typed by a Block; FullPort typing is not validated on update or on load; a stray `stereotype:'interfaceBlock'` passes the proxy check. | gateway `createOwnedFeature` ~2262, `portRules.ts`, `sysmlOwnedFeatureCommands.ts` 206 |
| F3 | No stereotype model, command or UI. `customStereotypes` only round-trips from files. | `profile.ts` is a capability list |
| F4 | View/Viewpoint: data and shapes only; `viewpointOf` / `exposedElementIds` unused; Viewpoint and Exposes read-only in the panel; no "view has no viewpoint" check; Views show Block controls (ports, operations…) whose edits never show. | `views.ts`, `inspectorSchema.ts` 322-337, `App.tsx` 18089-18270 |
| F5 | Panel: `field.validate` never called; a refused edit keeps the rejected text; end-role fields never render (`roleId` vs `role`); V4 root id not mapped for `elementId`; legacy inputs commit per keystroke; requirement Status/Description edited twice; port Type is free text; clearing a part type does nothing. | `SysmlPropertyPanel.tsx`, `sysmlCommandAdapter.ts`, `App.tsx` |
| F6 | Combined fragment = a header `<select>` disabled until messages are selected, often scrolled out of view; no frame drawing, no empty fragment. | `SequenceWorkspace.tsx` 651 |
| F7 | Execution bars are derived, not elements: no name, no selection, no move. Messages only reorder into fixed slots. | `sequenceDiagramView.ts` 310-332 |
| F8 | Use case: no "Sequence Diagram" on a use case (`allowedDiagramKinds` → []); gateway refuses a sequence diagram owned by a use case; double-click opens only when exactly one scenario exists; on a requirements diagram a use case does nothing. | `modelExplorerCapabilities.ts`, `diagramDrillDown.ts` 83 |

## Work packages and acceptance

Every package: no change to toolbar/menu layout beyond the controls named here (UI-invariance tests must stay green),
all diagnostics shown through `addError` (modal for errors) with the SysML clause in the message, one undo step per user
action, `npx tsc --noEmit` clean, and the existing tests of the touched areas green (update an existing test only where
it asserts the old, non-conformant behaviour, and say which in the report).

### WP-A — Block ↔ InterfaceBlock conversion and port rules (Sonnet)

Acceptance: `npx vitest run src/services/sysmlBlockKindAndPorts.acceptance.test.ts`
+ regressions `npx vitest run src/services/sysmlOwnedFeatureCommands.test.ts src/engine/sysml/validation src/engine/sysml/ports.test.ts src/engine/sysml/diagramInteractionCorrections.test.ts src/services/sysmlCommandGateway.test.ts src/components/sysml/BlockFeatureEditor.test.tsx src/components/sysml/PortKindActions.test.tsx src/features/sysml`

Brief:
- Model: `InterfaceDefinition` gains optional `ports?`, `operations?`, `constraints?`, `supertypeIds?`, `isAbstract?`
  (additive; old files load unchanged). Persistence, V4 migration, explorer projection and BDD projection carry them.
- Gateway command `{ type: 'convertDefinitionKind', elementId, targetKind: 'interface' | 'block' }` (pure planner in
  `src/services/sysmlKindConversion.ts`). Keeps id, name, owner, namespace, properties, ports, operations, constraints,
  supertypes, presentations, relationships. Refuses with `INVALID_KIND_CONVERSION` (message names every blocker):
  Block→InterfaceBlock when it owns a part property or a non-proxy port, or a FullPort elsewhere is typed by it;
  InterfaceBlock→Block when a ProxyPort is typed by it or it has legacy text `features`; any other kind pair. One undo step.
- Ports: an InterfaceBlock may own ProxyPorts only (`PORT_KIND_NOT_ALLOWED_ON_INTERFACE_BLOCK`, SysML 1.6 §9.3.2.10); a
  port on anything other than a Block / InterfaceBlock → `PORT_OWNER_NOT_ALLOWED`; a ProxyPort without a type →
  `PROXY_PORT_TYPE_REQUIRED` ("…must be typed by an InterfaceBlock…"); proxy typed by non-InterfaceBlock →
  `INVALID_PROXY_PORT_TYPE` on create and on update (kind or type change); FullPort typed by an InterfaceBlock →
  `INVALID_FULL_PORT_TYPE` on create, update and in `validateRepositoryPorts` (loaded data); remove the stray
  `stereotype === 'interfaceBlock'` shortcut everywhere (`isInterfaceBlockDefinition`, gateway).
- UI: "+Proxy" (BDD toolbar, IBD toolbar, block panel, part panel, tree) opens the type chooser restricted to
  InterfaceBlocks (with "Create new InterfaceBlock"); cancelling creates nothing. On an InterfaceBlock the Std/Flow/Full
  buttons are disabled with a tooltip giving the rule; any refused creation shows the gateway message. The right-panel
  port "Type" becomes a select of compatible types for the port kind. Replace the dead "Stereotype" select with the
  inspector Metaclass select (Block / InterfaceBlock; other metaclasses read-only) mapped to `convertDefinitionKind`
  through a V4 command `ConvertElementKind { elementId, targetMetaclass }` in `sysmlCommandAdapter`. Fix
  `contextualCreation.ts` `case 'InterfaceBlock'` creating `kind:'block'`. Align `ownershipPolicy.ts` with the rules.
- Existing tests that expect an untyped ProxyPort to be created must change to the new rule; list them.

### WP-D — Sequence diagram editing (Sonnet)

Acceptance: `npx vitest run src/services/sysmlSequenceEditing.acceptance.test.ts`
+ regressions `npx vitest run src/components/sysml/SequenceWorkspace.test.tsx src/components/sysml/InteractionElementInspector.test.tsx src/features/sysml/sequenceDiagramView.test.ts src/engine/sysml/interaction.test.ts src/services/sysmlInteraction*.test.ts src/features/modelExplorer/unifiedModelExplorerProjection.interaction.test.ts`

Brief:
- Model (additive): `CombinedFragment.afterMessageId?` (position of a fragment with no messages);
  `InteractionDefinition.executionSpecifications?: ExecutionSpecification[]` with
  `{ id, name, lifelineId, startMessageId, finishMessageId? }` (UML 2.5.1 §17.12.10). Persist, migrate (V4), tree lists
  them under the Interaction ("Execution specifications"), rename/delete through the interaction commands, inspector edits
  name, start and finish.
- `buildAddFragmentCommand` accepts `coveredLifelineIds` and `afterMessageId`: with no messages it needs ≥1 covered
  lifeline and creates an empty fragment there. `buildAddInteractionMessageCommand` accepts `intoFragmentId`: the message
  goes right after the fragment's last message (or its anchor) and joins operand 0 (the operand under the drop point
  when the canvas knows it).
- `buildAddExecutionSpecificationCommand`, `buildUpdateExecutionSpecificationCommand` (start/finish must be messages
  that touch the lifeline; finish after start; else refused). A synchCall added with its reply also creates the
  ExecutionSpecification on the receiver (same undo step). Deleting a message clears/removes specs anchored to it.
- View: `selectFragmentRegion(view, rect)` → `{ messageIds, coveredLifelineIds, afterMessageId }`. Empty fragments make
  room between messages. Stored ExecutionSpecifications draw instead of the derived bar for the same call, with
  `executionSpecificationId` and `label` on `ActivationView`; uncovered calls keep the derived bar (old files).
  `SequenceViewOptions.messageOffsets: Record<messageId, number>` pushes a message and all later ones down.
- Canvas: palette (inside `role=toolbar "Sequence palette"`, not the scrolling header) gets a "Combined Fragment" tool
  and an always-enabled operator select ("New fragment operator", default loop); with the tool, drag a rectangle →
  fragment from `selectFragmentRegion`; the old header select stays for selected messages. A fragment's bottom edge has a
  resize handle (drag = set operand-0 messages to the contiguous run it now encloses). "Execution Specification" tool:
  click a lifeline between two messages. Bars are selectable (`data-testid="sequence-activation"`,
  `data-label`), show their name beside the bar, have top/bottom handles snapping to messages on that lifeline. Dragging
  a message into empty space below the next slot stores a per-diagram offset (`updatePresentation` on the sequence
  diagram, element = message id; one undo step); dropping between messages still reorders. Self-message text: reproduce
  "what I write does not appear" (rename from footer and from right panel, then check the visible `<text>`), fix the
  cause, and keep the label clear of the activation bar and loop.

### WP-E — Use case scenarios and navigation (Sonnet)

Acceptance: `npx vitest run src/services/sysmlUseCaseNavigation.acceptance.test.ts`
+ regressions `npx vitest run src/engine/sysml/diagramDrillDown.test.ts src/services/sysmlInteractionScenarios.test.ts src/features/modelExplorer src/services/sysmlDiagramNavigation.test.ts src/engine/sysml/requirementsDiagramScope.test.ts src/components/sysml/UseCaseWorkspace.test.tsx`

Brief:
- `SYSML_DIAGRAM_KINDS.useCase = ['sequence', 'activity']` and `allowedDiagramKinds` for UseCase. Explorer
  `createDiagram { ownerId: useCaseId, diagramKind: 'sequence' }` → one batch: Interaction owned by the use case (name
  = diagram name or "<UseCase> scenario") with a lifeline per associated actor and per subject Block, plus its sequence
  diagram (owner/context = Interaction). Same for 'activity' (Activity owned by the use case + activity diagram).
  The App opens the new diagram right after creation (as for a Block's sequence diagram). Use Case diagram canvas:
  context action "New Sequence Diagram" on a selected use case (same command).
- `resolveSymbolDrillDown` for a use case (request gains optional `currentDiagramId`, `diagramPresentations`):
  candidates = explicit diagram references, then diagrams owned by the use case's Interactions/Activities (scenario
  diagrams, by name), then diagrams owned by the use case, then — except on a Use Case diagram — Use Case diagrams that
  present it; never `currentDiagramId`. One → open, several → choose, none → openSpecification. `diagramKind: 'tree'`
  behaves like a canvas. Wire App: use case double-click on Use Case, Requirements, Package and BDD diagrams and the
  model tree use `drillDownSymbol`; the chooser works in every diagram mode.

### WP-B — Stereotypes (Sonnet, after WP-A)

Acceptance: `npx vitest run src/services/sysmlStereotypesAndViews.acceptance.test.ts -t "WP-B"` and
`npx vitest run src/components/sysml/SysmlPropertyPanel.acceptance.test.tsx -t "stereotypes"`
+ regressions `npx vitest run src/features/modelExplorer src/features/sysml src/engine/sysml/persistence src/components/sysml/blockLayout.test.ts`

Brief:
- Model: `PackageDefinition.stereotype?: 'modelLibrary' | 'profile'`; new definition kind
  `StereotypeDefinition { kind: 'stereotype'; extendedMetaclasses: string[] }` (add to `DEFINITION_KINDS`), owned only
  by a profile package. `appliedStereotypeIds?: string[]` on packages, definitions, requirements, use cases, actors,
  relationships (ports keep their kind stereotypes separately). Explorer: "Profile" under Model/Package, "Stereotype"
  under a Profile. Persistence + V4 migration (`metaclass: 'Stereotype' | 'Profile'`).
- Gateway: `updateElement { appliedStereotypeIds }` refused with `STEREOTYPE_NOT_FOUND` / `STEREOTYPE_NOT_APPLICABLE`
  unless each id is a stereotype whose `extendedMetaclasses` contains the element's metaclass or a generalization of it
  (`Element` ⊇ all, `Class` ⊇ Block/InterfaceBlock, `Classifier` ⊇ Block/Requirement/UseCase/Actor…). Deleting a
  stereotype lists and removes its applications in the same step. Validation flags dangling applications.
- Notation: `BlockData.appliedStereotypes` (names); `blockKeyword` → «block, Hardware» (Cameo comma form), same for
  packages, requirements, use cases, actors, relationship labels; tree secondary label «Hardware».
- Panel: "Applied stereotypes" checkbox list (only applicable ones, fixed-height scroll list) on every element panel;
  Stereotype panel edits name and "Extended metaclasses". Remove the dead App "Stereotype" select (WP-A replaces it)
  and migrate file `customStereotypes` on load into a "Legacy stereotypes" profile with `extendedMetaclasses:['Element']`
  (report the migration in the upgrade report).

### WP-C — Views / Viewpoints and property-panel sync (Sonnet, after WP-A)

Acceptance: `npx vitest run src/services/sysmlStereotypesAndViews.acceptance.test.ts -t "WP-C"` and
`npx vitest run src/components/sysml/SysmlPropertyPanel.acceptance.test.tsx`
+ regressions `npx vitest run src/components/sysml src/features/sysml src/engine/sysml/views.test.ts src/components/modelExplorer`

Brief:
- Gateway commands `setViewViewpoint { viewId, viewpointId | null }` (replaces the «conform», one step) and
  `setViewExposes { viewId, elementIds }` (adds/removes «expose»). V4 commands `SetViewViewpoint` / `SetViewExposes`
  mapped in the adapter; inspector View fields become editable (select / checkbox list).
- Validation warnings `VIEW_WITHOUT_VIEWPOINT`, `VIEW_EXPOSES_NOTHING`. `buildViewContent(repo, viewId)` in `views.ts`
  → `{ viewpointId, purpose, stakeholders, concerns, elementIds, diagramIds }`: exposed elements plus their owned
  elements (recursive), diagrams owned by or presenting them, filtered by the Viewpoint `presentation` entries when they
  name diagram kinds (bdd, ibd, requirements, useCase, sequence, activity, stateMachine, package; case-insensitive,
  friendly names accepted). The View panel shows "View content" (purpose, stakeholders, concerns, element and diagram
  lists; click a diagram to open it); double-click on a View (tree or canvas) opens its single diagram or a chooser.
- Hide Block-only controls (ports, operations, constraints, properties, satisfied requirements, port buttons) for View,
  Viewpoint, Stakeholder, ValueType, Enumeration, Signal, Unit, QuantityKind and Requirement panels.
- Panel sync (F5): `onExecuteCommand` returns `{ committed, message? }`; refused → field snaps back and shows
  `role="alert"` text; `field.validate` runs first; Enter+blur commit once; map `elementId` and `relationshipId` through
  `toGatewayId`; end-role fields read `role`; legacy App inputs commit on blur/Enter with a coalesceKey; remove the
  duplicated legacy requirement Status/Description (inspector is the one editor); clearing a part type works (untyped
  part, warning only).

## Verification (Opus)

1. All five acceptance files green; `npm run test:sysml`; `npx vitest run src/features/modelExplorer src/features/sysml`;
   `npx tsc --noEmit`; UI-invariance acceptance tests.
2. Real app (browser pane, dev server): convert a Block to an InterfaceBlock from the panel and see the tree icon and
   «interfaceBlock» change; +Proxy on a Block asks for an InterfaceBlock; +Full on an InterfaceBlock is refused with a
   message; apply a stereotype and see it on the BDD and tree; View content lists the exposed package; draw loop/opt/alt
   frames; name an execution specification and a self message and see the text; drag a message lower; create a
   sequence diagram from a use case and double-click the use case on the use case and requirements diagrams.

## Log

- 2026-12-16 Opus: findings, plan, acceptance tests written (all red, as expected).
- 2026-12-16 Sonnet WP-A/WP-D/WP-E done. Opus verification: the three acceptance files pass (WP-A 20/20, WP-D 11/11 + 8 new
  canvas tests, WP-E 8/8 + 2). Notes: Block→InterfaceBlock also refuses reference/value properties (the existing validator
  allows only flow properties on an InterfaceBlock) and, added by Opus, receptions (they would have been dropped);
  untyped ProxyPorts in loaded files stay a warning; an empty fragment without an anchor now draws before the first
  message (no project file in the repo has one); the "self-message text not shown" cause was a draft lost when a canvas
  pointer-down re-targeted the field before blur (fixed by blurring first; to confirm in the app). Tests changed to the
  new proxy rule: sysmlExplorerAdapter, sysmlCommandGateway, sysmlOwnedFeatureCommands, ports, BlockFeatureEditor;
  largeModelGenerator and representative-profile fixture no longer type a FullPort by an InterfaceBlock.
  Vitest path filters also match the untracked ADAI-cowork/ copy: its failures are not this work.
- 2026-12-16 Sonnet WP-B/WP-C + follow-up done; Opus verification: both acceptance files 17/17. In the real app (new
  e2e `tests/e2e/sysml-cameo-alignment.spec.ts`, 5/5) Opus found and fixed two bugs the unit tests missed: the BDD
  canvas uses the normalized-store projection, which did not carry applied stereotypes (fixed in
  `normalizedStore.ts`); a ProxyPort typed through the chooser on an IBD part failed with OWNER_CONTEXT_MISMATCH
  (fixed: `portCreationDiagramId` in App.tsx). Older e2e specs updated to the typed-proxy rule (Sonnet). Use case /
  actor shapes draw «stereotypes»; legacy panel text inputs commit on blur/Enter (`CommitOnBlurInput`).
- 2026-12-16 Haiku regression: `npm run test:sysml` 0 real failures; features/modelExplorer, features/sysml,
  features/reporting, components/modelExplorer, services 0 real failures; 6 e2e specs 46/46; UI-invariance suites
  98/98 (run alone: under load their 180 s page-load timeout expires); `tsc --noEmit` clean. All other failures seen
  are in the untracked ADAI-cowork/ copy (React hook resolution there), not this tree.
- Not verified by eye in the app: the sequence execution-specification handles, message offset drag and fragment
  resize handle (covered by jsdom tests only); the View content panel.

---

## Round 2 (2026-12-17) — user feedback after round 1

User report: (1) sequence: cannot add if/else behaviour to a fragment, cannot add execution time everywhere on the diagram;
(2) BDD: a ProxyPort can still be added to a plain Block — check against Cameo; adding one opens a dialog, wanted only on
error; (3) View / Viewpoint: full control to pick any model element for a View, and generate the View's report for the
stakeholder it addresses (Cameo / MagicGrid).

### Findings (Opus)
- F9 `alt` already gets `[else]` as a second operand, but the canvas never puts a drawn message into a chosen operand
  (`placeMessage` passes only `atIndex`; `intoFragmentId/intoOperandIndex` exist but are unused) and an empty operand is
  a 20 px band: the else branch cannot be filled.
- F10 An ExecutionSpecification must start at a message that touches its own lifeline (`checkExecutionAnchors`), so a
  click above any message, or on a lifeline no message touches, is refused. In UML 2.5.1 §17.12.10 start/finish are
  OccurrenceSpecifications on the lifeline; anchoring to *any* message (a time position) is the faithful simplification.
- F11 ProxyPort ownership: SysML 1.6 §9.3.2.12 constrains only the TYPE (an InterfaceBlock); any Block may own a
  ProxyPort and Cameo creates it untyped (validation warning). Round 1 refused untyped creation, which is what opens the
  type dialog. Owner rule stays; the creation-time refusal is reverted to the existing warning.
- F12 View «expose» is a flat multi-select; diagrams exposed are dropped from the content; no View / Stakeholder report.

### Acceptance
- `src/services/sysmlCameoRound2.acceptance.test.ts` (WP-F, WP-G), `src/services/sysmlViewsReport.acceptance.test.ts`
  (WP-H), e2e `tests/e2e/sysml-cameo-alignment.spec.ts` (round-2 tests; +Proxy test rewritten).
- Round-1 test "a ProxyPort cannot be created untyped" removed (superseded by WP-G).

### Work packages: WP-F sequence (Sonnet), WP-G proxy creation (Sonnet), WP-H Views + reports (Sonnet), run in parallel.

### Round 2 log (2026-12-17)
- WP-F (Sonnet): empty operands get their own slot (else band >= 40 px); `operandAtPoint`, `executionAnchorsAtY`;
  messages drawn in an operand join it; ExecutionSpecification anchors may be any message, start optional; tool works
  on any lifeline at any height. Round-1 acceptance test "start message must touch the lifeline" inverted (rule removed).
- WP-G (Sonnet): untyped ProxyPort created at once (gateway, owned-feature planner, explorer adapter, contextualCreation);
  warning until typed; real errors unchanged. Unit tests and two e2e specs updated to no dialog.
- WP-H (Sonnet): `buildExposeTree`, `viewsForStakeholder`, exposed diagrams in View content (new endpoint family
  'diagram' for expose targets); `ViewExposePicker` dialog; `buildViewReport` (View / Viewpoint / Stakeholder reports in
  the report preview with HTML / Word export). BDD/IBD/requirement figures in the View report use a simple grid renderer.
- Verification (Opus): tsc clean; vitest src/services, engine/sysml, features, components 497 files / 4852 tests pass
  (ADAI-cowork excluded); e2e cameo-alignment 8/8, ibd-part-ports + diagram-interaction-corrections pass (one first-test
  page.goto cold-compile timeout, fixed in the spec with a longer first-load timeout). View picker and report checked by
  eye in the app.

### Round 3 (2026-12-17) — View report content
User: the View report showed neither diagrams nor the requirement text from the panel; only requirements could be added.
Reproduced (Opus): the text reached the model; the View took no diagram unless exposed/owned; report diagrams were a grid
sketch without the Text compartment; the picker listed only SysML elements (no state machine / states).
- WP-I (Sonnet): `buildViewContent(repo, viewId, presentations)` adds diagrams an exposed element appears on (filtered
  by the Viewpoint kinds; exposed diagrams always kept); report figures use the system-report renderers (requirement
  diagrams at the saved positions with Id/Text; BDD/IBD auto-laid-out); full requirement specification with
  satisfy/verify/derive/refine/trace; exposed states listed with transitions (`externalElements`); picker rebuilt from
  the unified model tree (`exposeTreeFromProjection.ts`).
- Acceptance: `src/services/sysmlViewsReport2.acceptance.test.ts` 8/8; e2e cameo-alignment 9/9.
- Verification: tsc clean; vitest 499 files pass (4 timing/load files re-run alone: pass); checked by eye in the app.
- Open: BDD/IBD figures in the View report use the report's automatic layout, not the canvas positions.
