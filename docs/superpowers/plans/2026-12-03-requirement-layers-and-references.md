# Requirement layers and requirement references in the System Report

User request (2026-12-03): (1) a requirements layer on its own, and another layer of requirements grouped by the
blocks they are assigned to, for easier reading; (2) a requirement can reference another requirement in its text;
in the report the reference is a link that opens the other requirement, with a way back to the original one.

Roles: Opus plans, writes the acceptance tests and verifies; Sonnet / Haiku execute.

## Design

- Reference syntax in requirement text: `[[<Requirement Id>]]` (the requirement's Id field, e.g. `[[REQ-002]]`).
  Shared helper `src/features/reporting/requirementReferences.ts`:
  `parseRequirementReferences(text)` and `insertRequirementReference(text, id, at?)`.
- Report section 3 (`src/features/reporting/systemReport/buildSystemReport.ts`), existing numbers kept:
  - 3.4 **Requirements only** — flat table (`req-only`): Id, Name, Text. No relationships, no status.
  - 3.5 **Requirements by block** — one table (`req-by-block`): a group row (`tr.req-group`) per block that has a
    satisfy / refine / trace / allocate / verify relationship with a requirement (from the hierarchy and the
    repository, deduplicated), followed by its requirements (Id, Name, Text, `«kind»`); a last group
    (`tr.req-group.req-group-none`, "Not assigned to any block") lists the rest. A block is a non-requirement
    hierarchy block (not a value type, interface, …) or a repository definition of kind `block`.
  - In every requirement text (3.2, 3.3, 3.4, 3.5) `[[Id]]` becomes `<a class="req-ref" href="#req-…">Id Name</a>`;
    unknown Id → `span.req-ref-missing`; own Id → `span.req-ref-self`.
  - Specification gets a "Referenced by" row (static, works on paper).
  - Report script: following a `.req-ref` adds a `button.req-return` ("Back to <Id Name>") to the target
    specification; it returns to the exact place and is removed afterwards.
- App: `src/components/sysml/RequirementReferencePicker.tsx` under the requirement Description field inserts
  `[[Id]]` of another requirement.

## Work packages

| WP | Executor | Scope | Acceptance |
|----|----------|-------|------------|
| WP1 | Sonnet | helper + report (3.4, 3.5, refs, Referenced by, return button, styles) | `requirementReferences.test.ts`, `requirementLayers.test.ts`, `requirementReferenceNavigation.test.ts` + existing `systemReport/*.test.ts` |
| WP2 | Haiku | picker component + App wiring | `RequirementReferencePicker.test.tsx`, `tsc` |

## Iteration 2 (user, 2026-12-03): generated diagrams per layer

- 3.4 Requirements only: a generated diagram (requirements and requirement-to-requirement links only) before the table.
- 3.5 renamed **Requirements and assigned elements**: a generated diagram of the requirements and every element
  assigned to them (satisfy / verify / refine / trace / allocate; blocks, activities, test cases, use cases, …,
  each with its kind keyword) before the table; the table (`req-by-element`) groups by any such element, and the
  last group is "Not assigned to any element". Requirement-to-requirement and derive links are not on it.
- WP3 (Sonnet): acceptance `requirementLayers.test.ts` (updated) + all reporting tests.

## Iteration 3 (user, 2026-12-03): layout quality

Acceptance `requirementLayerLayout.test.ts` (example + 12-requirement model): no box overlaps (≥4px gap), no line
through a box, no collinear line overlaps, no label over a box or label, nothing cut off, 3.4 top-down by
containment/derivation, 3.5 elements tier above requirements tier, zero crossings in the example model and at most
edges/4 in the larger one (result: 0 in all four). WP3 (Sonnet) verified by Opus: 264 tests pass, diagrams inspected.

## Iteration 4 (user review of My_Project_Report.html, 2026-12-03): split by package

Review of the user's report (179 requirements, 75 assigned elements): 3.4 was one 16,656-unit-wide figure and 3.5 one
33,918-unit-wide figure (unreadable at page width, ~21x / ~43x shrink); 31 connector groups were shown as «element»
Assembly / Delegation. Fix: 3.4.N and 3.5.N per requirement package (package path title, package order), each split
into views that fit A4 at ≥70 % (≤1100 × 1500 units), connectors shown as «connector» a.port → b.port.
Acceptance: `requirementLayerPackages.test.ts` (180-requirement model) + all earlier layer tests.

## Log
- WP4 (split by package, page-sized views, connector names) — verified, committed.
- WP5 (3.5 two bands; 3.4 tree layout; no ids in connector names) — verified, committed.
- WP6 (wide containment groups stacked under the owner) — verified, committed; render showed a "comb" of lines.
- WP7 (containment drawn organisation-chart style: one trunk from the owner, bus per row, branches) — verified:
  278 tests (reporting + picker), large model 77 figures, max 964 × 954, ≤1 crossing, build ≈0.2 s; renders inspected.
- Open: requirement-to-requirement links to other packages are not drawn in 3.4 (they are in the specifications).

## Iteration 5 (user, 2026-12-03): report follows the model's package tree

3.2, 3.3, 3.4 and 3.5 are all organised like the model explorer: nested numbered headings per package (top package
h4, sub-package h5, deeper h6), titled with the package name, ordered like the model tree (Intl.Collator numeric,
sensitivity base, tie by id; see `flattenVisibleTree` in src/features/modelExplorer/modelExplorerProjection.ts);
requirements directly in a parent package go under that package's heading before its sub-packages; requirement
parent = requirementContainment source, else ownerId (as `getRequirementContainmentParents` in sysmlExplorerAdapter).
Within a package, requirements in model-tree order (name, numeric collator), contained ones nested under their owner.
Acceptance: `requirementLayerPackages.test.ts` (outline, 3.2 tables per package and order, 3.3 specs per package).
- WP8 (3.2/3.3/3.4/3.5 nested by the model's package tree, model-tree order) — verified: 283 tests, renders of
  contents and 3.2 tables inspected; Opus added no-wrap CSS for Id / Priority / Assigned-to columns.
