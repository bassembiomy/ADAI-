# Diagrams of an element (SysML v2): contract

Behaviours and their diagrams are made on the element they belong to, from the tree or from the diagram, and opened by a
double-click, as in ADIA's v1 projects and in Cameo. Only the planner changes this file.

## What can own which diagram
"Makes" is the text written into the owner, in **one** undoable edit (`replaceBody` of the owner). A diagram is a `view`
owned by the behaviour it shows, so it is renamed, moved and deleted with it. The internal structure and use case diagrams
have no behaviour of their own and are owned by the element itself.

| Owner | Offers, in this order |
|---|---|
| model (nothing selected), package | useCase, activity, sequence, stateMachine, chart |
| part, item (def and usage, without a role such as `actor`) | interconnection, useCase, activity, sequence, stateMachine, chart |
| occurrence (def, usage) | sequence (of itself) |
| action, calculation excluded (def, usage, `perform`) | activity (of itself) |
| state (def, usage, `exhibit`) | stateMachine (of itself); also chart when the state def has no states of its own. None when linked to a chart |
| use case (def, usage) | activity, sequence (a scenario it owns), useCase |
| anything else, read-only elements, elements that cannot be named in the text | none |

A usage of a behaviour that is defined elsewhere (`action a : Drive`, `exhibit state s : Modes`, `perform drive`, `include u`) offers
and opens the diagrams of that definition.

| Id | Label | Makes in a package | Makes in a part, item or use case |
|---|---|---|---|
| interconnection | Internal structure diagram | - | `view structure : StandardViewDefinitions::InterconnectionView { expose <owner>; }` |
| useCase | Use case diagram | `view useCases : StandardViewDefinitions::GeneralView;` | the same; on a use case with `{ expose <use case>; }` |
| activity | Activity diagram | `action def Activity { view … }` | part, item: `perform action activity { view … }`; use case: `action activity { view … }` |
| sequence | Sequence diagram | `occurrence def Sequence { view … }` | `occurrence sequence { view … }` |
| stateMachine | State machine diagram | `state def StateMachine { view … }` | `exhibit state stateMachine { view … }` |
| chart | State machine for simulation and code | `state def Control { metadata ADIA::NativeStateMachine { id = "<uuid>"; } }` | the same state def, named `<Owner>Control`, and `exhibit state control : <Owner>Control;` |

The view inside a behaviour is `view diagram : StandardViewDefinitions::<ActionFlowView|SequenceView|StateTransitionView> { expose <behaviour>; }`.
On a behaviour itself only that view is made; a chart on a state def is `setMetadata` on it. Names are made free among the owner's
members by a number (`stateMachine2`). For the model the owner is `defaultOwner` of the definition's kind; without any package
the text is appended to the file.

## Two kinds of state machine
- **State machine diagram**: SysML states of the model, drawn and edited in the State Transition View. For the systems engineer.
- **State machine for simulation and code**: a chart of ADIA's state machine module (simulation, C code), for the model-based
  designer. It is linked by `ADIA::NativeStateMachine`; its text is written from the chart, and its view stays read-only.
A part may own any number of both. A state def is **never** linked to a chart by opening it, only by choosing "chart".
State defs that are linked already keep opening in the module.

## Opening
Double-click (tree and diagram) and Enter in the tree, first match:
1. a view opens; an element of a linked chart opens the state machine module;
2. views owned by the element that is meant (see "defined elsewhere"), then, for a usage, those of its definition;
3. views of the behaviours it owns directly (action, state, occurrence, use case), linked charts included (a package: views only).
The diagram that was double-clicked on is never a target. One opens at once, several are listed to choose from. With none, a behaviour (not a step or
state inside another one of its kind) shows its "New diagram" list; anything else does what it did before. Nothing is created by a double-click.

## Where to add
- Tree menu and symbol menu: group "New diagram" (`v2-menu-diagram-<id>`), and "Open <name>" (`v2-menu-open-diagram`) for each diagram that rules 2 and 3 find together.
- Diagram toolbar: button "New diagram…" (`v2-new-diagram`), always there, for the selected element, else its nearest owner with an offer,
  else the model; its list names the owner and has `v2-new-diagram-<id>`. The list to choose from is `v2-choose-diagram`.
A new diagram opens at once, empty, with its behaviour selected; a chart opens the state machine module.

## Working in them
- An own view of an empty behaviour is an empty canvas with a hint, not "nothing can be shown". Double-click, palette and menus create inside
  the shown behaviour (palette: unless the selection is inside it). On a general view elements are created in the owner of the view,
  except when that is a package named `Views` or a diagram of the overview.
- State machine diagram: states, nested states, entry/do/exit; a drag from state to state makes a transition at once; symbol menu "Make initial
  state" (`v2-menu-initial`); "Accept", "Guard", "Effect" of a transition in the properties (`v2-field-accept|guard|effect`); delete by menu.
- Activity diagram: actions and nodes; drag for successions and flows; symbol menu "Start here" (`v2-menu-start`), "End after this" (`v2-menu-end`).
- Sequence diagram: lifelines by double-click, palette or by dropping a part, item, actor or definition from the tree (`ref part x :> <usage>` /
  `ref part x : <Def>`, `ref item` for items); a drag from lifeline to lifeline makes the next `message`; symbol and message menus as elsewhere.
  New kernel kind `message` (`message {name} from {source} to {target};`), offered in occurrences, items and parts, not for drags outside sequence diagrams.

## Pure functions (ui/diagrams/ownedDiagrams.ts and ui/diagrams/behaviourEdits.ts)
```ts
type DiagramId = 'interconnection' | 'useCase' | 'activity' | 'sequence' | 'stateMachine' | 'chart';
diagramOffers(owner: KernelElement | null, byId): { id: DiagramId; label: string }[]
// chartId: the id to link when id is 'chart'. `model` is ModelState or a part of it.
newDiagram(id, owner: KernelElement | null, model: { elements, byId, files, kinds }, chartId: string): EditOp | null
diagramsOf(element, byId, all?): KernelElement[]      // views to open; a linked chart is listed as its StateDefinition
linkedChart(element, byId): KernelElement | null // the linked StateDefinition an element belongs to
initialStateOp(state, files, byId): EditOp | null       // null: it already is
transitionClauses(transition, files): { accept: string; guard: string; effect: string }
transitionOp(transition, files, clause: 'accept' | 'guard' | 'effect', value: string): EditOp  // '' removes; all else byte-identical
startOp(action, files, byId) / endOp(action, files, byId): EditOp | null  // null: already stated
lifelineOp(dropped, context, files, byId): EditOp | null
```
