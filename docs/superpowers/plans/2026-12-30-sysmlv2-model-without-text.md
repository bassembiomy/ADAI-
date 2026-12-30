# Build a full SysML v2 model without text

User request (2026-12-30): everything the language can say about an element is visible and editable in the Properties panel, everything an element can
own can be added by right-click in the tree, and an engineer who does not know the syntax reaches the same model as one who types it. No crash, no
silent failure. Opus plans, writes the acceptance tests and verifies; Sonnet executes.

Tests (planner-owned, do not change them to make them pass): `kernel/formCorpus.ts` (the language by example), `kernel/formTestKit.ts`,
`kernel/kernelForm.acceptance.test.ts`, `kernel/kernelFormCoverage.acceptance.test.ts`, `ui/__tests__/fakeForm.ts`,
`ui/__tests__/formView.acceptance.test.tsx`, `tests/e2e/sysmlv2/modelWithoutText.acceptance.spec.ts`.

## Principles
1. The kernel owns the knowledge: which fields an element has, what they mean, what may be chosen, what the text becomes. The UI renders; it writes no notation.
2. The text stays the only model. Every change is a kernel edit with minimal splices; all other bytes stay.
3. A field is defined once in the kernel (reader + writer + help). A new field appears in the panel without a UI change.
4. Two ways to say the same are one field. A short form (`perform a;`, `connect a to b;`, `then x;`) is read like the long form. It is lengthened only when a new
   value needs it, and never shortened again. Set and set back is byte-identical, except after lengthening (then the meaning is identical).

## 1. Coverage
Today: P = in the panel, K = the kernel can write it (`set`, `create`, `setMetadata`) but the panel cannot, T = only by text. Field names are those of the contract.

| Clause of the grammar | Elements | Field | Today |
|---|---|---|---|
| name, `<short>` | all named; connectors, transitions and short forms too | `name`, `shortName` | P; T for short forms and unnamed connectors |
| `doc`, body and `locale` of doc/comment, `about` | all / Documentation, Comment | `doc`; `body`, `locale`, `about` | P; T |
| `rep`, `language` | TextualRepresentation | `language`, `body` | K (create, fixed language) |
| public, private, protected | every member | `visibility` (`''` = not written) | P |
| `library`, `standard library` | packages | `packageKind` | K (library), T (standard) |
| import, `all`, `::*`, `::**`, `[filter]` | imports, exposes | `target`, `importAll`, `importScope`, `recursive`, `filters` | K (target), T |
| `alias … for` | Membership | `target` | K (create) |
| `dependency from a, b to c, d` | Dependency | `clients`, `suppliers` | K (one each), T |
| `filter` | packages, views | `condition` | T, no kind |
| `:` several, `~` | usages | `typedBy` | P (`~` typed by hand) |
| `:>` | definitions, usages | `specializes` | P |
| `:>>`, `::>`, `=>` | usages (`=>` on ends) | `redefines`, `references`, `crosses` | P, T, T |
| `[n..m]`, `ordered`, `nonunique` | usages | `multiplicity`, `ordered`, `nonunique` | P, T, T |
| `=`, `:=`, `default`, `default :=` | usages | `value`, `valueKind` | P (always `=`), T |
| `in`, `out`, `inout`, `return` | usages | `direction`, `return` | P, T (`return` only in cases) |
| abstract, `ref` | definitions / usages | `abstract`, `reference` | P |
| variation, variant, derived, constant, end, individual | as the grammar allows | same names | K at creation only |
| `snapshot`, `timeslice` | occurrence usages | `portion` | T |
| `end [m]` before the end feature | end features | `crossMultiplicity` | T |
| `#Keyword` | all | `keywords` | T |
| `metadata`/`@` type, `about`, feature values | MetadataUsage | `typedBy`, `about`, `feature:<name>` | K (`setMetadata`), T |
| risk, verification method | requirements, cases | `risk`, `verificationMethod` | P |
| `connect`, `to`, `bind =`, `allocate`, `from … to`, `first … then`, n ends, end names and multiplicities | connection, interface, allocation, binding, flow, message, succession, transition | `ends` | K at creation (two plain ends), T |
| `of [n] x : T` | flows, messages | `payload` | K at creation (type) |
| `perform/exhibit/include/event/assert/assume/require/frame/verify/render/satisfy` of an existing element | those usages | `references` | T (some through "New relationship") |
| `by`, `not` | satisfy / satisfy, assert | `by`, `negated` | K at creation, T |
| `accept x : T via p`, `at`, `after`, `when` | accept action, transition | `trigger` | P as raw text (transition), T |
| `send e via p to q` | send action | `sends`, `via`, `to` | T |
| `assign a := e`; `terminate e` | those actions | `assigned`, `newValue`; `terminates` | T |
| `if`, `else {}`, `else if` | if action | `condition`, `else` | K (condition), T |
| `while`, `loop`, `until`; `for v in e` | loops | `condition`, `until`; `loopVariable`, `loopOver` | K, T |
| `if g then x`, `else x` | successions, transitions | `guard`, `otherwise` | P (transition), T |
| `do …` | transition | `effect` | P as raw text |
| `entry`, `do`, `exit` new or existing | states | `entry`, `do`, `exit`; on the action itself `step` | K (new only) |
| `entry; then s;` | states | `initialState` | menu "Start here" |
| `parallel` | states, exhibit | `parallel` | T |
| result expression | calculations, constraints, cases | `expression` | P |
| subject, actors, stakeholders, objective, assume/require, frames, verifies, returns, parameters, enumeration values, variants, exposes, renders, filters, metadata, comments | owners of these | `members` fields (below) | partly P |

Kinds missing from the catalogue: `filter`, `membership-expose`, `variant-ref` (`variant x;`), `else-branch`, `input` (`in x;`), `output` (`out x;`); `return` must also be offered in
calculations and constraints; `verify` in a verification case goes into its objective, which is made when it is missing.

## 2. Contract
### `POST /adia/v1/form {files, id}` (id null: the top level) or `{files, ownerId, kind}` (an element still to be made)
```ts
interface ElementForm {
  id: string | null; metaclass: string;
  kind: string | null;                       // the catalogue kind that makes such an element
  label: string; summary: string;            // "Transition"; one plain sentence what it is
  readOnly: boolean;
  partOf: { id: string; field: string } | null;   // written by a field of its owner
  sections: { id: string; title: string; open: boolean; fields: FormField[] }[];
  add: { kind: string; reason: string | null }[]; // what it can own; reason: what is missing first
}
interface FormField {
  name: string; label: string; help: string; // help: one or two plain sentences, no jargon without explanation
  kind: 'text'|'multiline'|'bool'|'choice'|'multiplicity'|'references'|'expression'|'expressions'|'ends'|'payload'|'trigger'|'action'|'members';
  value: unknown; enabled: boolean; reason?: string;       // reason when not enabled
  open?: string;                             // nothing useful is stated yet, and what that means ("Accepts anything. Choose what is received.")
  required?: boolean;                        // the notation cannot be written without it (creation asks for it)
  ask?: boolean;                             // shown in the creation dialog too
  choices?: { value: string; label: string; help?: string }[];
  refers?: { metaclasses: string[]; conjugable?: boolean };
  min?: number; max?: number | null;         // references and ends; null = any number
  roles?: string[];                          // ends: labels such as "From", "To"
  expects?: 'boolean' | 'number' | 'any' | 'feature';
  place?: { file; start; end; prefix; suffix };  // expression: text[start,end) becomes prefix + typed + suffix
  add?: string[];                            // members: kinds that can be added
}
```
Unknown id 404 `NOT_FOUND`; malformed request 400. A field the metaclass can never have is absent; one that is impossible in the present state is there, disabled, with the reason.
All values are present and typed; "not stated" is `''`, `[]`, `null` or `false`.

| kind | value (the same shape is accepted by `set`) |
|---|---|
| text, multiline, multiplicity, choice, expression | string; multiplicity without brackets; expression as written |
| bool | boolean |
| expressions | string[] |
| references | `[{name, targetId, conjugated?}]`. `set` takes `name` (written as given), or `targetId`/an id string (written as the shortest name that resolves) |
| ends | `[{role, feature: Ref \| null, name?, multiplicity?, implicit?}]` in written order. `implicit`: taken from the step before (`then x`) |
| payload | `{name?, type: Ref, multiplicity?} \| null` |
| trigger | `{on:'receive', name?, type?, multiplicity?, via?} \| {on:'after'\|'at'\|'when', expression, via?} \| null` |
| action | `{do:'nothing'} \| {do:'perform', action: Ref} \| {do:'send', sends?, via?, to?} \| {do:'assign', target, value} \| {do:'accept', …trigger} \| {do:'action', name?, type?} \| null` |
| members | `[{id, label, quick?: {field, kind, value, expects?}}]`; read-only here: changed through `create`, `delete` and `set` on the member |

`type` and `action` inside composite values are single Refs. Clauses of a payload, effect or subaction that the composite cannot say are kept as written while they still fit, and
are edited in the form of that child element. Changing the `do` of an action that has something inside its block is refused.

**partOf** (tree and rebuild rely on it): payload child → `payload` or `trigger`; effect → `effect`; entry/do/exit → those fields; the succession after `entry;` → `initialState`; first
Documentation → `doc`; `#Keyword` → `keywords`; crossing feature → `crossMultiplicity`; loop variable → `loopVariable`; block of if/while/loop → `condition`, of for → `loopOver`, else block or `else if`
→ `else`; risk and method metadata → `risk`, `verificationMethod`; a value in a metadata body → `feature:<name>`.

**feature:<name>**: one field per feature of the metadata definition (inherited ones too): bool, choice (enumeration, value = literal name), text for String (the kernel writes the quotes) or expression.

**Sections** (id, open): `general` name, shortName, doc, then what the kind is about (ends/trigger/guard/effect, condition, sends, references + by, target, entry/do/exit/initialState …) · `definition` typedBy, specializes, multiplicity,
value, valueKind, direction (open for usages) · `members`, one section per group (open when not empty or usual for the kind) · `modifiers` "Characteristics" abstract, reference, derived, constant, ordered, nonunique, variation, variant, end,
individual, portion, return, visibility (closed) · `relations` "More relationships" redefines, references, crosses, crossMultiplicity (closed) · `metadata` keywords, metadata, comments (closed). Labels in plain
words: "Defined by", "Specializes"/"Subsets", "Refers to", "From", "To", "Waits for", "Only if", "Then does", "Starts in", "How many", "Part of its owner / reference". At most 8 fields in an open section.

### `set {type:'set', id, field, value}`
- Accepts exactly the fields of the form with the shapes above. The old names and plain text values stay valid (`typedBy: 'A'`, `['A','B']`, `expression` on a requirement, `true`/`'true'`).
- Reply as today plus `elementId` (the element after the edit) and `idMap` when ids change (`name` behaves as `rename`: references follow).
- Minimal splice at the clause; a new clause goes to its grammatical place, one space before it. Comments, spacing and line ends (CRLF) stay. A body opened for a member and empty again becomes `;`.
- Never text that does not parse. Refused (422, nothing changed) with `error.{code, message, reason, fix, field}` in plain words: value of a wrong shape or not offered (`INVALID_EDIT`), field not of this element, disabled field (its reason),
  clearing something required, loss of content, and any **new error** the validator reports for the change (`INVALID_MODEL`, with that diagnostic's reason and fix). Exception: a name that is not found is accepted and reported as `UNRESOLVED`, as in the text.
- Going from two ends to three writes `(a, b, c)`, back to two `a to b`; otherwise the written form stays. `guard` on a succession makes it a guarded one. `guard` on an `else` branch makes it `if g then x`;
  `otherwise` can be turned on only right after a decision and its branches.

### `POST /adia/v1/choices {files, id | ownerId + kind, field, path?: string[]}`
`field` of a part of a composite value is written with a dot: `trigger.type|via|expression`, `effect.action|sends|via|to|target|value|type` (the same for `entry`, `do`, `exit`, `step`), `payload.type`; the bare name asks for its first
reference (`trigger` = `trigger.via`, `effect` = `effect.action`); time or condition of an accept in an action is `effect.value`. `path` holds the names of the opened features, outermost first. An unknown part is 400.
`{groups: [{id, title, items: [{label, insert, targetId, detail, more, priority?, operands?}]}]}`. `insert` is accepted by `set` at that place without a new error. `path` opens a feature: its members with the whole chain (`engine.shaft`); inherited and library
members count. Ends offer only what the kind can join (ports for an interface; `start` and `done` for a succession in an action). Expression fields add the groups `values` (true, false, enumeration literals), `functions` (those the evaluator supports),
`units` (label `kg`, insert `SI::kg` or `kg`) and `operators`; `sends` adds item and attribute definitions as `On()`. Operators in plain words with priority and number of operands: is, is not, is less than, is greater than, is at most, is at least, plus, minus, times, divided by,
to the power of, and, or, either or, not, implies. References fields offer elements of `refers`, never the element itself or what would make a cycle.

### `create`
`{type:'create', ownerId, file?, kind, fields?: Record<field, value>, after?: siblingId, …today's keys}`. All fields or nothing; a refusal names `error.field`. An existing element for perform, satisfy, … gives the short form. Nothing is written for what is not given: no
`null`, no `StatusInfo`, no `{ true }`; only `accept` (anything) and `if`/`while` (`true`) need a stand-in, and their field says `open`. `if`, `while`, `loop`, `for` as owner: the member goes into the first block. The text editor templates in `/kinds` stay.

### New ops
- `copy {id, ownerId, after?}`: into its own owner = duplicate, right behind the original. A free name (`engine2`), no short name, comments inside kept, references keep their target (as `move`) or `NAME_CONFLICT`. Reply `createdId`.
- `reorder {id, before: siblingId | null}`: the element with the comment on its line; refused (`ORDER_MATTERS`) when a short form would then follow something else, or a subject would not be first. Reply `idMap`.
- `definitionFrom {id, name}`: `X def name` beside the outermost definition or usage around it, the members move into it, the usage is defined by it; every reference still resolves. Refused when the usage has a definition or no definition kind exists.
- Specialise into a new definition is `create` with `specializes`; move to another owner is the present `move`.

### `/kinds` gains
`title` ("Part", "Part Definition": the present labels where tests search by them) and `description` (one plain sentence).

### Kernel internals
The parser records the span of every clause (`Element.marks`: clause name → start, end, including keyword) so that no writer searches text with regular expressions. One class per group of fields holds label, help, reader, writer and choices. The
last parsed workspace is kept by content (one entry), because panel and choices ask for the same text many times. Target: form and choices under 50 ms on the demo model, 500 ms at 5,000 elements.

## 3. UI
New folder `src/features/sysmlv2/ui/form/`; types and client methods in `client/types.ts`, `client/kernelClient.ts`: `form(files, id)`, `draftForm(files, ownerId, kind)`, `choices(files, target, field, path)`.

```tsx
useForm(store, id): { form: ElementForm | null; stale: boolean; error: string | null }   // asked again for new files; the old form stays until the answer
<FormView form store onSet prefix? />     // onSet(field, value): Promise<KernelErrorBody | null>; null = done. prefix default 'v2-field', in the dialog 'v2-new'
<FeaturePicker>                            // text field + popup over /choices, shared placement and keys with TypePicker
expressionEdit.ts: SLOT = '…'; place(draft: {text,start,end}, item: {kind:'value'|'operator'|'function', insert}, operators): draft   // pure
<ExpressionField>, <ExpressionBuilder>
```
- `Inspector` = header (label, name, qualified name, `summary`), `FormView`, then today's extra parts: case result, design section, report button, Go to text, Impact, diagnostics. `typedBy` and `specializes` keep `TypePicker` (libraries, shelf).
- An unknown field kind is shown read-only with its value. A folded section names what is stated in it ("Characteristics: derived, constant"). State of folds is per section id for the session, not in the project.
- A refusal appears under the field (`role="alert"`: message, reason, fix); the typed text stays, Escape restores. Composite fields send only complete values and say what is missing.
- Widths: label above control under 300 px; buttons of a field directly behind the input, so that the agent tabs never cover them (right padding of the panel). Semantic theme variables only.

Test ids: `<prefix>-<field>` (`typedBy` → `type`, `reference` → `ref`, others as today's tests use them; requirement `shortName` → `reqid`, `doc` → `statement`), `v2-row-<field>` (row), `v2-check-<field>`, `v2-form-section` (section head, `aria-expanded`), `<prefix>-<field>-open` (chooser), `<prefix>-<field>-build`,
`<prefix>-type-conjugated`, `<prefix>-<field>-<i>` (expressions); `v2-choices` (popup; role `option`; "Show what is inside x" buttons); `v2-end-<i>-feature|name|multiplicity|remove`, `v2-ends-add`; `<prefix>-trigger-on|name|type|multiplicity|expression|via`;
`<prefix>-<effect|entry|do|exit|step>-do|action|sends|via|to|target|value|name|type`; `<prefix>-payload-name|type|multiplicity`; `v2-member-<id>`, `v2-quick-<id>`, `v2-members-<field>-add`; `v2-builder`, `v2-builder-text|search|number|unit|number-add|home|check|done`.

### Expression builder
An ordinary text field with prediction (`completionsAt` on the text spliced at `place`) and a live check, plus **Build**. Live check: 300 ms after the last key the same `set` is sent to `/edit` and its result thrown away; new errors of the element, or the refusal,
appear in words under the field. Nothing is changed before commit (Enter, leaving the field, Done).
The builder is a dialog (about 560 px): the expression on top, below it what can be put in: features as a tree with "inside" buttons, values, functions, a number with a unit, signs in words, one search over all. A gap `…` is where something is missing; the
first gap is marked, and a choice fills it. Rules of `place`: a value fills the marked text or an empty expression, else nothing changes and the hint "Choose a sign first, or mark what to replace" is shown; a sign or function takes what is marked, or the whole
expression, as its (left) operand and adds a gap; brackets are added exactly where the priorities need them. Done is off while a gap or an error is left. Undo is per step inside the dialog.
Text it cannot take apart (`{ in x; … }` bodies) stays editable as text.

### Tree
Menu: kinds from `form.add` (title; description as tooltip; a disabled one shows its reason and stays closed), "Common" first as today; while the form loads the last known offer is used. Then New relationship…, Duplicate `v2-menu-duplicate`, Copy `-copy`, Paste `-paste`
(disabled with reason when empty or not allowed), Move up `-up`, Move down `-down`, Move to… `-move` (dialog with owners), New specialization… `-specialize`, Make a definition… `-definition` (dialog `v2-definition-name`, `v2-definition-confirm`), Rename, Delete. Actions stand in two columns so that the menu
fits 900 px. Keys in the tree: Ctrl+C, Ctrl+V, Ctrl+D, Alt+Up, Alt+Down. The clipboard is the element id; it is empty again when the element is gone.
Blocks are named in the tree by the kernel's `label`: "Then", "Otherwise", "Repeat".
Creation dialog: `draftForm`; name, owner and every field with `required` or `ask`; existing test ids stay (`v2-create-name|type|multiplicity|reqid|statement|constraint|source|target`; the two ends stay selects, filled from `choices` with chains and
start/done), other fields have the prefix `v2-new`. A required field left empty: "Create" shows what is open and a second press creates it, if the kind can be written without it. One `create` with `fields`, so one undo step.
Palette and quick create use the same dialog. "New relationship" uses `create`/`set` instead of statements.

## 4. What stays out
- Clauses only KerML has (`chains`, `inverse of`, `disjoint from`, `unions`, …): in a `.kerml` file the form has the common fields; these are shown read-only.
- Bodies inside expressions (`x.?{ in y; y > 1 }`): editable as text in the field, not put together in the builder.
- Elements without a base keyword (`#Service x;`, bare `x;`): read and edited; made from the UI as `#Service ref x;`. The meaning is the same except for the written `ref`.
- `require requirement …` (not in the OMG grammar, accepted by the parser): edited, not offered.
- A succession to a step without a name: the choice asks for a name first, because the notation can only write it by position.
- `//` notes are not part of a model. They are kept, not shown.

## 5. Kernel gaps
Probed with 110 snippets of the notation: the parser accepts all correct ones. What it drops and has to record (K1): spans of the clauses; `default` against `default =` and `default :=`; `standard`; `message` against `flow` (the same metaclass);
which reference is a cross, an `about` or a conjugation (all in `otherRefs`); multiplicity of an end in the JSON; `isNegated`, `isParallel`, `importAll`, locale and language in the JSON.
The catalogue offers most kinds everywhere (`ANY`), also where a rule then reports an error: replaced by `form.add` (K5).

## 6. Work packages
Kernel agents that run at the same time need their own worktree (`sysmlv2-kernel/build` is shared). `T1 <file> …` means
`npm run kernel:build && npx vitest run --no-file-parallelism src/features/sysmlv2/kernel/<file> …` (`kernelForm` matches both new files; `kernelForm.acceptance` only the first). After each package all older v2 tests pass.

| WP | Content | Files owned | After | Acceptance |
|---|---|---|---|---|
| K1 | Clause marks, dropped facts, workspace cache | `syntax/*`, `model/Element.java`, `edit/EditContext.java` | – | the older kernel tests; a check over the corpus that each mark's text starts with its keyword |
| K2 | Form reading: all fields, sections, labels, help, reasons, `partOf`, `open`, `place` | new `form/*`, `api/FormRoutes.java` | K1 | `T1 kernelFormCoverage -t "reports what the text says"`; `kernelForm -t "the form of an element"` except the case with `create` and the one with `set` |
| K3 | `set` for names, types, references, modifiers, multiplicity, value, visibility, annotations, imports, metadata; refusals; `elementId` | `edit/SetOp.java`, `edit/RenameOp.java`, `edit/MetadataOp.java`, new `edit/fields/Head*.java` | K2 | `FORM_FIELDS=name,shortName,doc,typedBy,specializes,redefines,references,crosses,crossMultiplicity,multiplicity,ordered,nonunique,value,valueKind,visibility,direction,abstract,reference,derived,constant,variation,variant,end,individual,portion,return,expression,body,locale,language,about,packageKind,target,importScope,importAll,recursive,filters,clients,suppliers,keywords,feature,risk,verificationMethod T1 kernelForm.acceptance -t "every field"`; `-t "must not do"` for its rows; `-t "stays"` for its rows |
| K4 | `set` for ends, payload, trigger, actions, guards, blocks, states, by, negated | new `edit/fields/Behavior*.java`, `Connector*.java` | K2 | the same with its fields: `ends,payload,trigger,guard,otherwise,effect,entry,do,exit,step,initialState,condition,until,else,loopVariable,loopOver,sends,via,to,assigned,newValue,terminates,by,negated,parallel` |
| K5 | `choices`, `form.add` with reasons, titles, descriptions, new kinds | new `form/Choices*.java`, `form/Offers.java`, `api/KindCatalogue.java`, `api/Kind.java` | K2 | `T1 kernelForm -t "what may be chosen"`, `-t "describes every kind"`, `-t "missing first"` |
| K6 | `create` with fields, draft form, blocks as owners, verify/return, `copy`, `reorder`, `definitionFrom` | `edit/CreateOp.java`, `edit/EditEngine.java`, new `edit/CopyOp.java`, `ReorderOp.java`, `DefinitionFromOp.java` | K3, K4, K5 | `T1 kernelForm -t "what can be added"`, `-t "whole elements"` |
| K7 | Everything together: the gaps the generated tests find | all kernel | K6 | `T1 kernelForm` complete, without `FORM_FIELDS` |
| U1 | Client, `useForm`, `FormView` with text, multiline, bool, choice, multiplicity, references, members; `FeaturePicker`; `Inspector` on the form | `client/*`, `ui/form/{FormView,BasicFields,ReferenceField,MembersField,FeaturePicker,useForm}*`, `ui/Inspector.tsx`, `ui/sysmlv2.css` | contract only | `npx vitest run src/features/sysmlv2/ui/__tests__/formView.acceptance.test.tsx -t "a form\|the panel is the form"` without the composite cases |
| U2 | Ends, trigger, action, payload | `ui/form/{EndsField,TriggerField,ActionField,PayloadField}.tsx` | U1 | `-t "chooses an end\|a trigger"` |
| U3 | `expressionEdit`, `ExpressionField`, `ExpressionBuilder`, live check, prediction in a field | `ui/form/Expression*`, `ui/form/expressionEdit.ts`, `ui/editor/editorSuggest.ts` | U1 | `-t "expression"` |
| U4 | Tree menu, clipboard, order, definition dialog; creation dialog on the draft form | `ui/{SysmlV2Explorer,ElementMenu,ElementPicker,offers,CreateDialog}.tsx/ts`, new `ui/{MoveDialog,DefinitionDialog}.tsx` | U1; K6 to try it | `-t "the tree offers"`; e2e `createElements`, `usages`, `definitionChooser` |
| U5 | No notation in the UI: relations, start/end, lifelines, views, matrix and wizard use `create`/`set`; `transitionClauses`/`transitionOp` go, with their cases in `behaviourDiagrams.acceptance.test.ts` (planner agrees) | `ui/diagrams/{relations,behaviourEdits,ownedDiagrams,onView}.ts`, `ui/diagrams/DiagramView.tsx`, `ui/panels/{MatrixPanel,AttachWizard}.tsx`, `libraries/actions.ts` | K6, U1 | their tests and e2e `behaviourDiagrams`, `usages`, `libraries`; `appendedBody` is left only in `chartText`-like generators, if anywhere |
| E1 | Whole path, look in light and dark, help topics, `PLAN.md` contract, `PROGRESS.md` | `docs/`, help content, fixes | all | `npx playwright test tests/e2e/sysmlv2 tests/e2e/sysmlv2-ui --project=chromium`; `npm run test:sysmlv2`; `npx tsc --noEmit` |

U1 creates stub files for U2 and U3 (read-only text) so that both can start from it at the same time; likewise K2 creates the writer registry with one stub class per group for K3 and K4.
Order: K1 → K2 → {K3, K4, K5} → K6 → K7; U1 from the start beside K1/K2, then {U2, U3}, U4 (after U2 and K6 for its browser tests) → U5 → E1. The planner reviews after K2, K7 and U4.
