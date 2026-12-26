# Diagram drill-down (double-click → next layer) and BDD/IBD SysML v1.6 conformance — plan

Date: 2026-12-10. Planner / acceptance author / verifier: Opus. Executors: Sonnet (code), Haiku (regression runs).

## User request

> On the BDD, IBD and requirements diagram make sure that any block I double click on will open the next layer
> (BDD block → IBD); when I open an IBD sometimes I see nothing; ports, parts and connections between BDD and IBD
> follow SysML v1.6 like Cameo exactly; create test cases proving it, so the tool is completely ready.

## Findings (reproduced in the running app on MR_PLD_A5414465340.adia, before any change)

| # | Where | Finding |
|---|-------|---------|
| F1 | BDD | Double-click on a Block opens something only when the Block already owns exactly one diagram. Every other Block (all leaf components, `EngineConfiguration` with 2 parts) does nothing: `App.tsx` calls `enterBlock` only when `diagramMode === 'ibd'`. |
| F2 | IBD | Double-click on a part does nothing (it only follows a diagram owned by the *property*, which never exists). Nested parts are excluded explicitly. Cameo opens the part type's IBD. |
| F3 | Requirements diagram | Same as F1 for Blocks (`resolveBlockDoubleClickAction` returns `none` in requirements mode). |
| F4 | IBD "sees nothing" | (a) Entering a Block that has no stored IBD (model-tree double-click → `enterBlock`) shows the *legacy pseudo-diagram* keyed by the Block id, whose presentation is empty: the frame without any part. (b) A Block with no parts (e.g. TRUCK_v2 `EBS`, `SRS air bag`) shows a bare frame with no explanation. |
| F5 | Block owning several diagrams | Ambiguous → nothing happens outside the Package diagram (the chooser is only used there). |
| OK | Model data | `bddIbdConformance.models.test.ts` (32 checks over the 4 projects) passes before any change: IBDs owned by their context Block, every symbol a part path of the context, every connector owned by the context and valid, assembly = part↔part, delegation = frame↔part, every composition is a part property with role and multiplicity. |

## Target behaviour (Cameo practice, SysML 1.6 §8.3.1.2)

- **Block** (on BDD, Requirements, Package diagram, or as the type of an IBD part): explicit diagram reference → open it
  (several → choose); else the IBD(s) whose context is the Block → open (several → choose); none → create an IBD owned
  by the Block (`IBD - <Block name>`, context = Block) showing the frame, every part/reference property (own and
  inherited, typed by a Block) and every connector the Block owns, laid out inside the frame without overlap; one
  gateway `batch` → one undo step. Then open it with the layer breadcrumb (as `enterBlock`).
- **IBD part / nested part** (`a/b`): apply the Block rule to the Block that types it. The frame, ports, a part typed
  by the context Block itself, and unknown symbols do nothing.
- **Package / Requirement**: the diagram(s) it owns or references (one → open, several → choose, none → nothing,
  the symbol stays selected).
- **Model tree** double-click on a Block: same as a Block on a BDD (no more pseudo-diagram IBD).
- **Empty IBD**: when the context Block has no part/reference property, the canvas shows a hint
  (`data-testid="ibd-empty-hint"`, text contains "no parts") inside the frame; ports stay on the frame.

## Work packages

### WP1 — pure resolver and IBD planner (Sonnet)

Acceptance: `npx vitest run src/engine/sysml/diagramDrillDown.test.ts src/engine/sysml/bddIbdConformance.models.test.ts`

Brief:
- Create `src/engine/sysml/diagramDrillDown.ts` exporting:
  - `type DrillDownDecision = { kind: 'open'; diagramId: string } | { kind: 'choose'; diagramIds: string[] } | { kind: 'createIbd'; blockId: string } | { kind: 'none'; reason: string }`
  - `resolveSymbolDrillDown(repo, { diagramKind, symbolId, contextElementId? }): DrillDownDecision` with the rules above.
    Explicit references: `repo.diagramReferences` entries with `sourceElementId === symbolId` whose diagram exists.
    IBD part type resolution: walk the `/`-separated property path from `contextElementId` with
    `findBlockProperty` (own + inherited); every step must be a part/reference property typed by a Block.
  - `blockIbdDiagramIds(repo, blockId): string[]` — IBDs with `contextElementId === blockId` (or, with no context,
    `ownerId === blockId`), sorted by name then id; the `choose` list uses this order.
  - `planBlockIbd(repo, diagramPresentations, blockId): { ok: true; diagramId; command } | { ok: false; reason }` —
    `command = { type: 'batch', commands: [createDiagram, addToDiagram(elementIds, coordinates)] }`; id
    `ibd-<blockId>` with `-2`, `-3`… if taken (any semantic id or diagram presentation key); frame at (40,40), at least
    660×360; parts 200×120 on a grid with ≥ 40 gaps and ≥ 60 padding (header ≥ 70); reuse bounds from a legacy
    pseudo-presentation keyed by the Block id when present; connectors owned by the Block (not bindings) whose end
    paths start at a shown part or at the frame.
- Reuse existing helpers (`findBlockProperty`, `connectorEndOf`, `repositoryHasSemanticId` if exported). No App changes.
- If the gateway rejects the batch (e.g. connectors in `addToDiagram` on an IBD), report it with the diagnostic; fix
  the gateway only to accept what SysML/Cameo allow on an IBD, with a unit test.

### WP2 — wire it into the editor (Sonnet)

Acceptance: `npx playwright test tests/e2e/sysml-double-click-drilldown.spec.ts --project=chromium --trace off`
plus WP1 acceptance still green.

Brief:
- One `drillDownSymbol(symbolId)` callback in `App.tsx` used by the Block `onDoubleClick` (BDD, requirements,
  package), the IBD part `onDoubleClick` (top-level **and** nested), and the model-tree Block activation
  (`activateHierarchyNode` → instead of the bare `enterBlock`). It calls `resolveSymbolDrillDown` with the active
  diagram kind and `currentLayerId` as context on an IBD:
  - `open` an IBD → enter that Block's layer (layer stack + breadcrumb as `enterBlock` does, navigation stack origin
    pushed) and open that exact diagram id; `open` other kinds → `openCanvasSymbolDiagram` behaviour;
  - `choose` → the existing diagram chooser dialog (now in every diagram kind);
  - `createIbd` → `planBlockIbd` → `handleExecuteSysmlCommand(plan.command)` → on commit, enter the Block layer
    and open `plan.diagramId`; on rejection show the diagnostics with `addError`;
  - `none` → keep current behaviour (selection only, no mode change).
- The repository/presentations used must be the fresh gateway state after the command (see the existing
  "Review follow-up (Finding 2)" note about stale `canonicalSysmlRepository` in `commitIbdPartAt`).
- IBD empty state: when the context Block has no part/reference property typed by a Block, render
  `<g data-testid="ibd-empty-hint">` (SVG text: "<Block> has no parts — add parts with the Part tool or a
  composition on a BDD") inside the frame. Presentation only.
- Keep `resolveBlockDoubleClickAction` / `resolveExplicitBlockNavigation` exports working (existing tests).
- Do not change model data, element kinds or file format.

### WP3 — regression (Haiku) and verification (Opus)

- Haiku runs: `npx vitest run src/engine/sysml src/services src/features/sysml src/features/modelExplorer src/components/sysml`
  and `npx playwright test tests/e2e/sysml-*.spec.ts tests/e2e/model-explorer-sysml.spec.ts --project=chromium --trace off`,
  on the base commit and after WP2, and reports the difference.
- Opus re-runs the acceptance, reviews the diff against this plan, opens MR_PLD and TRUCK_v2 in the app and
  double-clicks through BDD → IBD → part IBD → back.

## Status

| WP | Status | Notes |
|----|--------|-------|
| Acceptance | done | 58 unit (drill-down + conformance over 4 projects), 11 e2e |
| WP1 | done (Sonnet), verified | `diagramDrillDown.ts`; executor found a test bug (gateway results not merged into the test state) — fixed by the planner |
| WP2 | done (Sonnet), verified | `App.tsx`; planner fixed model-tree double-click while inside an IBD (+ e2e), sweep test limited to BDDs listed in the tree, parity test 652 now expects the real Block-owned IBD |
| WP3 | done (Haiku runs, Opus check) | vitest 313 files / 2741 tests pass before and after. SysML e2e (`sysml-*.spec.ts`, `model-explorer-sysml.spec.ts`): before 46 pass / 45 fail, after 58 pass / 34 fail; **0 new failures**, 11 fixed, 34 fail on both (pre-existing, e.g. tests that look for a removed "SysML BDD" toolbar button) |

Manual check (Opus, running app): TRUCK_v2 BDD → `power train` IBD → part `mcm` → `IBD - MCM` → breadcrumb back to
`power train` → part `cpc` → `IBD - CPC` (no parts: frame, 4 boundary ports, empty-state hint). MR_PLD covered by e2e.

## Open follow-ups (not in scope)

- 34 pre-existing e2e failures in other SysML specs (stale selectors / older flows); they fail identically before this work.
- A large IBD opens at scale 1 from the top-left; a "fit frame to view" on entry would help on big frames (MCM 2500×2280).
