# The SysML v2 report

One button, **Report** in the toolbar (unchanged). In a SysML v2 project it opens the v2 report dialog and makes the
report from the model text, the views and the kernel's results. A v1 project keeps its own dialog and report.

## Views and viewpoints lead the report
A *viewpoint* says who (stakeholder) wants to know what (concern). A *view* answers it: it states `satisfy` of the
viewpoint and `expose`s elements. The report follows that:

- A view belongs to a viewpoint when the view, or a definition it is typed by or specializes (at any depth), states
  `satisfy <viewpoint usage or definition>` or `satisfy requirement x : <viewpoint definition>`, or when the model states
  `satisfy <viewpoint> by <view>`.
- `sv : SafetyVp` and `SafetyVp` are one viewpoint in the report: stakeholders, concerns and purpose of the definition count
  for the usage.
- A concern stated as `frame concern l : Leak` takes its text and stakeholders from `Leak`.
- What is missing is said, never filled in: a viewpoint without a view, a view without a viewpoint, without content.

## Contents
| Scope | Chapters |
|---|---|
| Full | Summary, Views and viewpoints, one chapter per viewpoint, Views without a viewpoint, Requirements, Structure, Behavior, Analysis, Verification, Open points, Appendix |
| By viewpoint | Summary, one chapter per viewpoint of the chosen views, then the same chapters with **only what these views expose** |
| Requirements | Summary, Requirements (diagrams, table, requirements only, assigned elements, by element, specifications), Verification, Open points (of requirements), Appendix |

- A chapter with no content is left out; the chapter numbers have no gap.
- An element is specified in one place. Every other place names it and links there. In the scope "By viewpoint" a name
  whose element is not in the report is plain text.
- An element with nothing to say besides its name and kind is a row of a table, not a card.
- A message that occurs several times is explained once, with all its places. A message is not repeated under the model gaps.
- A concern that no viewpoint frames is listed in Views and viewpoints.
- In print a heading stays with what follows it, and a table head with its first row.
- Library elements are named, never specified.
- Order: by package, then as written in the model. Requirements keep their containment (a nested requirement is indented).

## Requirements report
Of the whole model, or **through chosen views** (`viewIds`). Through a view it holds the requirements the view exposes with those they
contain, and the requirements that an exposed element, or a part inside it, satisfies or verifies. The table says why each one is there ("Exposed by …", "Satisfied by …").
Sections of its Requirements chapter, as in the SysML v1 requirements report (`section[data-section]`):
- `diagrams`: the figures of the chosen views; without a choice, of every view that exposes a requirement.
- `table`: every requirement once, nested by containment.
- `only`: a figure per package of the requirements and the relations between them, nothing else.
- `assigned`: a figure per package of the requirements and the elements that satisfy, verify, refine or are allocated to them.
- `by-element`: the requirements grouped by the element that satisfies them, with links to the parent and child elements; then those not satisfied.
- `specifications`: one card per requirement.
Sections without content are left out. The full report keeps its overview table and cards.

## Navigation (as in the SysML v1 report)
- The same bar and script (`reporting/systemReport/reportNavigation.ts`): Back, Forward, Contents, Top, Alt+Left, Alt+Right; not printed.
- A symbol in a figure links to the specification of its element; a usage without one links to its definition; a view symbol to the view.
- A specification has a line `.path-line` with its package and owners, links to the views that show it ("Shown in"), to where a
  definition is used ("Used in") and, for a requirement, to its parent and child requirements. A view links to its viewpoint.
- The Properties panel of a view, a viewpoint and a stakeholder has "Generate … report": the dialog opens with those views chosen.

## The numbers and verdicts
- Verdicts are those of the Verification Matrix, from the same function (`verification/judgement.ts`), so the two never differ:
  PASS (`true`), FAIL (`false`), UNDETERMINED, STALE (a result older than the model). Never colour alone.
- UNDETERMINED and STALE always have their reason. A requirement that no case verifies is counted "Not verified".
- Every requirement usage is counted once in exactly one group; the groups add up to the total. Framed concerns and
  viewpoints are not requirements.
- The report cannot be made while the model is being checked or the kernel is not ready. Text that is typed but not applied is
  not in the report; the dialog and the summary say so.
- A model with errors gives a report whose summary starts with them.
- A `filter` of a view, of its view definition, and the condition in the brackets of an `expose` are applied, and the filter is printed. A condition ADIA cannot
  evaluate (one that reads values, as `Safety::isMandatory`) hides nothing, and the view says so.

## Figures
Drawn from the same projection and saved arrangement as the diagram on screen (`ui/diagrams/viewContent.ts`), as SVG with all styling in
attributes (the Word export renders each SVG alone). Without a saved arrangement symbols are as wide as their text needs (up to
360). A text that still does not fit is shortened with "…" and printed in full below the figure. A figure whose text would print
below 6 pt on a portrait page gets a landscape page (`figure-wide`). A diagram too large even
for that is printed whole as an overview and then in parts at a readable size. Geometry, Grid and Browser views are tables.

## HTML contract (tests rely on it)
- `section[data-chapter]`: `summary, viewpoints, viewpoint, views-unframed, requirements, structure, behavior, analysis, verification, issues, appendix`.
- `[data-view="<qualified name>"]` one view; `figure.report-figure` its figure.
- `[data-element="<qualified name>"]` the one specification of an element.
- `.verdict[data-verdict="pass|fail|undetermined|stale|not-verified"]` with the word as text.
- `[data-count="total|pass|fail|undetermined|stale|not-verified"]` the summary numbers.
