# IBD value-property connector ends and flow properties on InterfaceBlocks

## Request

The user (2026-12-11): "value properties as connector ends on an IBD, and flow properties on interface blocks; ADIA must support both of them".
These were the two documented gaps I8 and I10 of the final review (`2026-12-10-sysml-final-review.md`).

## Method

Opus writes the acceptance tests (engine and canvas level), Sonnet implements, Haiku runs the regression, Opus verifies in the running app.
Work happens in the worktree `/home/user/ADAI-wt` (branch `ibd-features`) and is merged into `automative` when verified.

## Design (SysML 1.6 / UML 2.5 / Cameo)

### F1 — Value properties as connector ends (SysML §8.3.2.3, UML §11.8 ConnectableElement)

- `ConnectorEnd` gains `propertyId?: string`: the end's role is a value property. `path` gives the part chain
  (`[]` = a value property of the context Block; `['motor']` = a value property of motor's type, inherited ones included).
  `propertyId` and `portId` are mutually exclusive.
- Binding connectors between value properties are the main use: types must be bindable (same type, a subtype,
  or same QuantityKind/unit where set — `parametric.ts typesBindable`). A value-property end may also be used by other
  connector kinds (Cameo allows it); port direction rules do not apply to it.
- A missing property, or a property that is not a value property, is rejected (`UNKNOWN_CONNECTOR_PROPERTY`).
- Legacy binding connectors that end on parts and name `sourceParameterId` / `targetParameterId` are read as
  value-property ends (load migration; no user file has any today).
- Deleting a value property deletes the connectors that end on it, with the usual impact confirmation; undo restores.
- IBD canvas (Cameo notation): a value property symbol is a rectangle `name : Type` inside the frame (context value
  property) or inside a part symbol (value property of the part's type). Presentation ids: `sysSpeed`,
  `motor/speed` (part path + property id joined by `/`). Value properties are shown when presented: a new IBD shows
  those that are ends of the context's connectors; the frame and part symbols get a "Show value properties" action
  (Cameo "Display Parts/Ports"); the IBD palette gets a Value Property tool that creates one on the context Block.
- The Connector and Binding tools start and end on value property symbols. The connector editor's bound-property
  pickers write the end's `propertyId`.

### F2 — Flow properties (SysML §9.3.2.7 FlowProperty) on InterfaceBlocks and Blocks

- A flow property has `name`, `typeId` (ValueType, Enumeration, Signal or Block), `direction` in / out / inout and
  multiplicity. InterfaceBlocks own them (new `properties` with kind `flow` on the interface definition); Block
  flow properties (`PropertyDefinition.kind === 'flow'`) get the `direction` field too.
- Created and edited the way the user does it: `createOwnedFeature` with a flow-property intent on an InterfaceBlock
  or Block; `updateElement` from the property panel. The InterfaceBlock property panel lists flow properties
  (add / edit / delete); the BDD InterfaceBlock and Block symbols show a `flow properties` compartment
  (`in rx : TorqueRequest`).
- A proxy port typed by an InterfaceBlock with flow properties takes its effective direction from them
  (all in → in, all out → out, mixed → inout); conjugation flips each flow property's direction. With no flow
  properties the port's own direction is used, as today.
- Assembly between two ports: every out flow property on one end needs a compatible in flow property on the
  other (same name and bindable type, after conjugation); otherwise `INCOMPATIBLE_FLOW_PROPERTIES` (error).
- Item flow: the conveyed classifier must be bindable to a flow property that flows out of the source end and into
  the target end. None matches → `ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY` (error). The ports' interface has no flow
  properties at all → the same code as a warning (old models stay valid).
- The existing free-text `features` of an interface are kept as they are (no automatic conversion); the panel shows
  them read-only beside the flow properties so nothing is lost.

### Both

- Undo / redo of every mutation; save → load round trip; repository, IBD and BDD validators; Generate C/H still works.
- The user files (MR_PLD_A5414465340, MR_PLD_ECU, TRUCK, TRUCK_v2) load with no new errors.

## Status

| Step | Status |
|------|--------|
| Acceptance (Opus) | done (71 cases) |
| Implementation (Sonnet) | done, merged into automative |
| Regression (Haiku) | done, 0 new e2e failures |
| Verification (Opus) | done; inherited flow properties added (d10f9fc) |
