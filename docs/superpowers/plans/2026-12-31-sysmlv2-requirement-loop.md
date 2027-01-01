# SysML v2: the requirement loop (user request, 2026-12-31)

The user could not get through requirement def -> requirement -> require/assume constraint -> satisfy -> verification def -> verification, in the text or the UI.
Wanted: every step offered in both, correct SysML v2. The loop, as it has to come out:

```
requirement def <r1> PowerCheck { subject heater : S::Heater; attribute required : ISQ::PowerValue; require constraint { heater.power <= required } }
requirement <r10> power : PowerCheck { attribute :>> required = 2000 [SI::W]; }
satisfy R::power by S::heater;
verification def PowerTest { subject heater : S::Heater; objective { verify R::power; } }
verification powerTest : PowerTest { subject heater = S::heater; }
```

What was found (probed 2026-12-31; the evaluation of a finished loop is right):
the prediction `require constraint name { true }` marks `name`, so the condition is typed as a name (`require constraint heater.power { true }`, a syntax error);
behind `require`, `assume`, `require constraint`, `satisfy r` nothing is offered; `satisfy r by` offers requirements and no part of another package; a `}` too many
closes the model early and is reported at the end of the file; the Verify dialog offers parts and attributes as the requirement; a requirement usage shows
neither the conditions nor the attributes it gets from its definition; nothing leads from a requirement to its satisfier or verification;
an attribute typed by an own `attribute def` gets no units although its value has one.

Rules: English only; a project never changes the UI layout; the UI writes only what the kernel accepts; one user action is one undo step; nothing opens by itself right behind `{` or on a
new line. Acceptance tests are the planner's and are not changed. Existing tests are not weakened. Match the surrounding code: small files, short comments that say why.

Acceptance: `kernelRequirementLoop.acceptance.test.ts` (parts K and T), `tests/e2e/sysmlv2/requirementLoop.acceptance.spec.ts` (T and U).

## K. Kernel (Java, `client/types.ts`, `docs/sysmlv2/API.md`)
1. `require|assume|assert constraint a.b… { true }` or `{ }`, and any expression between `constraint` and `{`: one SYNTAX diagnostic "the condition of a constraint stands between the braces", with the
   repair `Put the condition into the braces` -> `require constraint { heater.power }`. No follow-up diagnostics from the misread name.
2. A `}` that closes nothing: when an earlier `}` stands at another indentation than the line that opened its body, the message names it:
   "this '}' closes nothing: 'Model' was already closed on line 12", repairs `Remove the '}' on line 12` (first) and `Remove this '}'`. A repair that closes the syntax error
   is kept also when it uncovers as many other errors as it removes (`SyntaxRepairs`), only for these two.
3. Warning `CONDITION_NOT_BOOLEAN` where the result of a constraint is nothing but a feature chain that is known to hold a number, quantity, text or part, not a truth value:
   "'heater.power' is not true or false", fix: compare it, such as `heater.power <= limit`. Unknown types give no warning.
4. Form: members group `attributes` ("Attributes", add `attribute`) for requirements, concerns, viewpoints and cases.
5. Form of a requirement, concern or case usage: field `inherited` ("From the definition"), kind `inherited`, value a list of
   `{ id, label, from, field, editable, value, expects? }` for each attribute and the subject got from its types and what it specializes, and for each inherited assume/require condition.
   `id`: the inherited feature; `label`: `required : PowerValue`, `heater : S::Heater`, `require: heater.power <= required`; `from`: the name of the definition;
   `field`: `inherited:<id>`; `value`: the value it has here, else the one of the definition, else ''; `editable: false` for conditions.
   `set` with that field writes `attribute :>> required = 2000 [SI::W];` or `subject heater = S::heater;`, changes the own redefinition when there is one, and with '' takes the value away (the
   whole redefinition when it holds nothing else). `/choices` answers for that field as for the value of the feature (units of its quantity; for a subject the usages that fit it).
6. Form of a requirement usage: fields `satisfiedBy` ("Satisfied by") and `verifiedBy` ("Verified by"), kind `links`, value `[{ id, label, targetId }]`: `id` the satisfy or verify
   usage, `targetId` and `label` the satisfier, or the verification case that holds it. Form of a requirement or verification definition: `usages` ("Requirements" / "Verification cases"), kind `links`, its usages.
7. `create` takes `subject: '<type name>'` for requirement, concern, viewpoint and case kinds, definitions and usages: `subject heater : S::Heater;` stands first in the new body, named after the type
   with a small first letter.

## T. Predictions in the text (`ui/editor/`)
1. `require constraint`, `assume constraint`, `assert constraint`: insert `require constraint {  }`, caret between the two blanks, and the predictions of the condition open at once.
   Behind `require `/`assume `: `constraint { }` (same behaviour), then constraints that can be referred to. Behind `require constraint `: `{ }`.
2. Behind a new name and a space in `subject`, `actor`, `stakeholder`, `requirement`, `concern`, `verification` and `objective` (usages without a type): `: Type` for each definition that fits, own ones first,
   and the list opens by itself.
3. A placeholder for an existing element (`verify target`, `satisfy source by target`) is chosen, not typed: accepting the statement selects the first one and opens its predictions; choosing fills it, selects the next and opens again.
4. `satisfy r ` -> `by`. Behind `by`: usages of the whole model that can meet it, those that conform to the subject of the requirement first and marked `expected`; no attributes, requirements or cases.
   `verify `/`satisfy `: requirement usages of the whole model.
5. `objective` in a verification case inserts an objective with a `verify` placeholder as in 3; elsewhere `objective { }` with the caret inside.
6. At the start of a statement in a usage of a requirement or case: `:>> required =` for each inherited attribute without a value (`attribute :>> required = `, opens the values); in a case with an unbound inherited
   subject `subject heater =` (then the usages that fit).
7. A feature whose type is no quantity but whose value has a unit (`power : Power = 1800 [W]`) counts as the first common quantity of that unit.

## U. UI (`ui/form/`, `ui/`)
1. Kinds `inherited` and `links` are drawn. `inherited`: label, "from PowerCheck", an `ExpressionInput` with the predictions and Choose (`v2-inherited-<name>`, Choose `…-open`), conditions as text.
   `links`: buttons that select the target, and an add button.
2. `Satisfied by…` (`v2-menu-satisfied-by`, `v2-links-satisfiedBy-add`): dialog `v2-satisfy-dialog` with a searchable list (`role="option"`), what fits the subject first under "Fits the subject", the rest under "Other
   elements"; confirm `v2-satisfy-confirm`. One `satisfy … by …;` in the nearest package that holds both, else in the package of the requirement; never outside a package when there is one.
3. `Verify with…` (`v2-menu-verify-with`, `v2-links-verifiedBy-add`): dialog `v2-verify-dialog`: an existing verification case (`role="option"`), or "New verification case" (first, chosen when there is none) with name
   (`v2-verify-name`, default `<name>Test`), owner (`v2-verify-owner`; default the package named like Verification, else that of the requirement) and what is tested (`v2-verify-subject`, default
   the satisfier, else what fits, else none). Confirm `v2-verify-confirm`. A new one writes definition and usage as above, in one undo step.
4. `New requirement…` (`v2-menu-new-requirement`, `v2-links-usages-add`) on a requirement definition and `New verification case…` (`v2-menu-new-verification`) on a verification definition: the creation dialog of the
   usage, typed by it, owned by its package, with the inherited attributes as value fields (`v2-inherited-<name>`).
5. Creation dialog of requirement and case kinds: `Subject` (`v2-create-subject`, a TypePicker) unless it is typed; the condition below predicts its features. Verify asks for requirement usages only; Satisfied by
   as in 2.
6. Help page "Requirements and verification" of the v2 help shows the loop in both ways; release note; `API.md`.
