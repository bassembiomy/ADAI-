# SysML v2: views list and smart values (user request, 2026-12-30)

The user: a new viewpoint and view do not appear in the views list of the workspace; in requirements, verification cases, constraints and all other
elements, giving an attribute a type, a value and a unit is hard because nothing is predicted. Wanted: values, units, enumerations and constraints predicted.

Rules: English only; a project never changes the UI layout; what is offered must be accepted by the kernel at that place; Enter in an emptied field clears it;
nothing opens by itself right behind `{` or on a new line (Enter must stay a line break). The acceptance tests are the planner's and are not changed.

## A. Views list (`ui/diagrams/DiagramView.tsx`, `v2-view-select`)
1. The list has the overview, then the group **Views** (view usages, as now), then the group **Viewpoints and view definitions** with every own `ViewpointUsage`,
   `ViewpointDefinition` and `ViewDefinition` (not read-only): `Name (viewpoint)`, `Name (viewpoint definition)`, `Name (view definition)`.
   When no view shows it yet the text ends with `: make a view`.
2. Choosing one opens the view that satisfies it (viewpoint; for a viewpoint definition a view that satisfies a usage of it) or is defined by it (view
   definition). When there is none, one view is made in one undoable step beside it and opened: `view <name>View : StandardViewDefinitions::GeneralView
   { satisfy <viewpoint>; }`, for a viewpoint definition `satisfy requirement : <definition>;`, for a view definition `view <name>View : <definition>;`.
   The first letter of the name is made small, and the name is made unique. Look at `ui/diagrams/ownedDiagrams.ts` for how a view is written in one step.
3. A view made in any dialog (tree menu, palette, diagram menu) is opened.

## B. Kernel
1. `GET /adia/v1/quantities` (computed once from the loaded standard library, cached): `[{ id, name, qualifiedName, features: string[], units: [{ id, symbol, name }] }]`
   for every `...Value` attribute definition of the ISQ packages that has at least one unit in `SI`. `id` is the id of the definition; `features` are the ids of the ISQ features defined by it
   (`ISQ::mass`). Its units are the `SI` attributes typed by the unit definition that its `mRef` is typed by, directly or through specialization. `symbol` is the
   short name, or the name where it has none, as it is written in `[SI::symbol]` (quoted only where the notation needs it). Common ones first, in the order
   of `ChoicesExpression.UNITS`, then plain ones, then those with superscripts.
   Client: `client.quantities(): Promise<Quantity[]>`, type `Quantity` in `client/types.ts`, `quantities: Quantity[]` in the store state, read with `kinds`
   (an old or fake kernel without the route gives `[]` and no error).
2. `GET /library/search` ranks before it cuts at `limit`: equal, begins with, begins with after removing nothing else but case, contains; shorter names first, then library order.
3. `/choices` for the value of a quantity feature: the `units` group begins with the units of that quantity and is titled `Units of MassValue`.

## C. Predictions and fields (`ui/editor/`, `ui/form/`)
`CompletionModel` gets `quantities?: Quantity[]`. `enumValues.ts` grows to "what a place expects" (`expected.ts`): an enumeration, a truth value, a number, a text or a quantity, found as the
enumeration is found now (typed text first, then redefined or subset features, comparisons, `assign`), through `:> ISQ::mass` as well. `+` and `-` expect what the comparison or
assignment before them expects. `Completion.expected` marks what fits.
1. Types behind `:` for attributes: scalars, own definitions, then common quantities (Mass, Length, Duration, Speed, Acceleration, Force, Torque, Pressure, Energy,
   Power, ThermodynamicTemperature, ElectricPotential, ElectricCurrent, Resistance, Frequency, Volume, Area, AngularMeasure), written `ISQ::MassValue`, or `MassValue` where ISQ is imported.
   A typed word finds every quantity, best match first: `Mas` gives `MassValue` first. Library search still adds the rest.
2. Value of a quantity (`=`, `:=`, `default`, comparison, `+`, `-`): fitting features first, also one level inside parts and subjects (`c.mass`), then the units
   as `0 [kg]` (insert `0 [SI::kg]`, or `0 [kg]` where SI is imported; the `0` is selected). Opens by itself after a space.
3. Behind a number where a quantity is expected (`5`, or `5 `): the units as `5 [kg]`; the number stays as typed and ` [SI::kg]` is added.
   Behind `5 [`: the units of the quantity first; all others only for a typed word.
4. Truth value: `true`, `false`, then truth-valued features. Text: `""` with the caret inside. Number: number-valued features first.
5. In an expression a typed word also finds `true`, `false` and the functions of `ChoicesExpression.FUNCTIONS`, written with their package and `()`, caret inside.
6. Behind a complete operand and a space in a condition (constraint body, `if` of a transition) the signs, with their words as detail: `<= ` "is at most" …, comparisons first;
   after a complete comparison `and `, `or `. Elsewhere in an expression the calculating signs, with Ctrl+Space only. After a sign is accepted the next list opens by itself (editor and field).
7. A constraint body that is still empty offers the features and one level inside (`c.mass`) once there is a space behind `{`.
8. The fields of the panel and the creation dialog follow, because they use the same predictions. **Choose** beside Value lists what is expected: enumeration values, `true`/`false`, or units
   (`kg  kilogram`, title `Units of MassValue`). Choosing a unit keeps a typed number (`5` → `5 [SI::kg]`, `5 [SI::g]` → `5 [SI::kg]`); without a number it writes `0 [SI::kg]`,
   selects the 0 and does not send it yet. Where the field holds more than a number and a unit there is no Choose for units. "Set a value" steps and the creation dialog work the same.
   In the builder the unit list starts with the fitting units and has the first one chosen.

## Tests (planner)
`kernel/kernelSmartValues.acceptance.test.ts`, `tests/e2e/sysmlv2/viewsList.acceptance.spec.ts`, `tests/e2e/sysmlv2/smartValues.acceptance.spec.ts`; all older tests stay green.

## D. Conditions that are still to be made, and rows of members
1. Every `ExpressionInput` without a `place` gets one that stands for it: the text the element would have at the end of the owner's body (`require constraint { … }`,
   `constraint { … }`, `transition first a if … then b;` and so on, by kind and field), so that the dialog predicts, chooses and builds as the panel does. `check` stays off as now.
   The same for the condition of a trigger, list entries (filters) and "Require constraint" in the dialog of a requirement.
2. The quick condition in the row of a member (`v2-quick-<id>`) is predicted at the member's own place.
3. A member row whose quick value is a reference (the subject) shows the definition as its panel does, not JSON; it can be changed there.
