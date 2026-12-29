# Choose a definition from the libraries

User request (2026-12-29): every library that was imported or created is shown where a definition is assigned, with what is
inside it as choices. Opus plans, writes the acceptance tests and verifies; Sonnet executes.

## Behaviour
`TypePicker` (Properties: Defined by, Specializes, Subsets, Redefines, Subject type; New … dialog: Defined by) stays a text field
with the same test id and commit rules, and gets a button (`<testId>-open`, "Show choices") and a popup instead of the `<datalist>`.

Groups, in this order; an empty one is left out unless said otherwise:
1. **This model**: one group per owning namespace of the user's files, title = its qualified name.
2. **Used libraries** (`@libraries/<Name>@<version>/…`): one group per library, title `Name`, badge = version.
3. **Imported standard libraries**: one group per library package imported anywhere in the user's files (a membership import counts
   for its package). Contents: its public fitting definitions, then those of the packages it imports publicly, each as a section with
   the name of that package (ISQ → ISQBase, ISQMechanics, …), followed recursively. A package already listed is not listed again.
   An imported library that offers nothing here stays visible with the note "Nothing here fits a part." (keyword of the usage).
   SI holds units: its note ends with "Its units go into Value, for example 5 [kg]."
4. **Basic types** (`ScalarValues`: Real, Integer, Boolean, String, Natural first), when attributes may be typed and it is not imported.
5. **On your shelf**: libraries kept on this computer (`createShelfClient`, action list; newest version of each) that the model does not
   use: title, version, and a button **Use in this model** (`useLibrary`); then the group becomes one of 2 and opens. No host: no group.
6. While something is typed: **Other standard libraries**, the hits of `searchLibrary` that are not listed above.

Only definitions that may type the element are offered (`TYPES` of `editor/completion.ts`; move it to its own module and use it in
both). `…Unit` definitions come after the others. For Subsets/Redefines the groups hold what `accepts` allows, as today (model and search).
Typed text is never refused because of this list.

A choice shows icon, name and the first sentence of its documentation; the tooltip is the qualified name. Choosing writes the simple name when
the place imports it and it means that element there, else the qualified name. The choice commits at once in Properties; in the dialog
it fills the field. With several types (comma) or `~` the part being typed is replaced, the rest stays.

Popup: opens with the button, ArrowDown, or typing; not on focus alone. Groups fold (`aria-expanded`); with nothing typed groups of up to 12 are open,
longer ones closed; a search opens all and hides groups without a hit. Matching: `match` of completion.ts (export it). The value that was there when it
opened does not filter. ArrowUp/Down move, Enter takes the marked choice (nothing marked: the typed text, as today), Escape closes only
the popup, not the dialog. The input keeps the focus. Placement like `editorPopups.tsx` (share `usePlacement`). At most 200 rows per group,
then "… n more, type to search". Loading of standard libraries is shown and cached per client. English only, theme variables only.

## Interface (fixed)
```ts
// src/features/sysmlv2/ui/typeChoices.ts
interface TypeChoice { element: KernelElement; name: string; section: string | null; insert: string; detail: string }
interface TypeGroup { id: string; title: string; badge?: string; source: 'model' | 'library' | 'standard' | 'basic' | 'shelf' | 'search'; choices: TypeChoice[]; note?: string }
/** `scope`: the namespace the name is written in. `metaclass`: of the element that gets the definition; null offers every definition. */
async function typeGroups(store: ModelStore, scope: KernelElement | null, metaclass: string | null, query?: string, shelf?: LibraryInfo[]): Promise<TypeGroup[]>
```
Test ids: `v2-types` (popup, role listbox), `v2-type-group` (header button, one per group), option role `option`, `v2-type-use` (Use in this model).
