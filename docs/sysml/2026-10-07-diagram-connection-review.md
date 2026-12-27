# Review of diagrams, ports and connections — 7 October 2026

The editing paths of the application and the semantic model were reviewed, with browser tests that use the real tools for connecting and for editing ports. This is a review of existing behaviour, not a certificate of full conformance to Cameo or to all of SysML 1.6.

## Fixes

| Place | Cause of the problem | Behaviour after the fix |
| --- | --- | --- |
| IBD: part ports | The type of a part was looked up only among the drawn elements; the Block definition is usually outside the IBD | The type definition is loaded by ID, and its ports appear on every part that uses it, without drawing the Block definition in the diagram |
| IBD: properties panel | Presentation data of the port were sent as if they were semantic data; multiplicity was a text | A port can be created and its name, type and direction edited, while multiplicity, conjugation and the definition data are kept |
| IBD: part and connection | The diagram ID was mixed up with the ID of the Block that owns it | The Block keeps the ownership of the connection; its presentation and the positions of parts and ports are saved in the active diagram; creating a part and showing it is one step that supports Undo/Redo |
| IBD: Block frame | The frame was not visible in an empty IBD, and the saved position of a frame port was not applied when drawing | The frame and its ports appear, and the port position of the diagram is applied to the symbol and to the end of the connection |
| IBD: dragging a connected port | The transparent hit area of the connection covered the frame port | The frame is drawn behind the connection and its ports in front of it; a connected port can be dragged, and the end of the line moves with it |
| IBD: retyping | Local validation only checked that the new type exists | Changing the type of a connected part is refused if the new type does not have the port where the connection ends |
| Package | Some relationship types were projected to Trace | The original Import/Merge/Conform/Expose types are saved and shown |
| Requirements and Use Case elements | Actors/Subjects/UseCases were dropped from the active projection, and Satisfy/Refine of a Use Case was not converted | The projection restores these elements; the browser check confirmed that Use Case and Satisfy appear in Requirements; showing every mixed element type stays within the limits of the interface |
| Activity | Object Flow refused decision/merge/fork/join as ends | Object Flow can pass through them, and it is inferred between two routing nodes when one of them is connected to a data flow; the direction of input/output pins is still validated |
| Sequence and shared validation | A partial scoped report cleared the old model errors after a rename | Old diagnostics stay visible; the default mode refuses new errors, and strict mode refuses old ones too; a series of renames does not repeat the full scan each time |

In an IBD a port is defined on the Block that types the part, so adding it shows on all parts that use the same type. This agrees with the [Cameo guide to displaying parts and ports](https://docs.nomagic.com/MT/2026x-refresh1/magic-cyber-systems-engineer---cameo-systems-modeler/displaying-parts-and-ports-in-sysml-v1-303991203.html). Separating the definition of an element from its presentation in the diagram is the basis of the fix, and the connection path was compared with the [Cameo guide to the IBD](https://docs.nomagic.com/MT/2026x/magic-systems-of-systems-architect---cameo-enterprise-architecture/connecting-blocks-in-sysml-internal-block-diagram-272731190.html).

## Scope of the review of the other diagrams and limits of conformance

| Diagram | What was reviewed | What the review still considers missing |
| --- | --- | --- |
| BDD | typing/association/generalization relationships, conversion of the port fields, positions separate for each diagram, and movement tests | Named compartments for parts, values and operations are incomplete; some classifiers have no complete symbol and editor |
| IBD | Standard/Flow/Proxy/Full Ports, Assembly and Delegation, isolation between diagrams, moving a port, saving and reopening | Inherited parts/ports are not fully drawn; nested parts have an automatic layout; Allocate lines are not drawn on an IBD |
| Requirements | Satisfy/Verify/Refine/Trace and the direction rules, displayed Use Case elements, and State references across diagrams | Not a complete review of all requirement management functions of Cameo |
| Package | The relationship policy and its projection, and the Import tool in the browser | A View does not generate the content it exposes automatically; Concerns are not UML Comments |
| Use Case | The Include/Extend/Association/Generalization policy and component tests, and an Include connection in the browser | Editing and deleting Extension Points in the interface and the Allocate tool are incomplete |
| Activity | Rules for endpoints, guards, pins and routing, and a pin → decision → pin connection in the browser | Type propagation through routing nodes is not fully validated; structured/interruptible/expansion regions and execution are not available |
| Sequence | Rules for lifelines/messages/replies/fragments, interface tests, and a synchronous call/reply connection in the browser | gates/coregions, execution and the conversion back from PlantUML are not available |
| State Machine | The connection of a State to requirements across diagrams and the direction rules, in model and browser tests | There is no claim of conformance to every semantic variation point of UML/Cameo |
| Parametric | The semantic model of ConstraintBlocks and binding, its rules and saving | There is no production Parametric canvas, no complete editor for parameters/expressions, and no constraint solver |

The original details of the limits are also documented in `src/engine/sysml/profile.ts`. The workers, the computation protocols and the solvers were not changed. The type data of parts are obtained by the existing IDs instead of projecting the whole model on every render; the full validation for typing edits is deliberate until equivalence tests prove its local rules.

## Verification

Commands used:

```powershell
npx tsc --noEmit
npx vitest run src/engine/sysml src/components/sysml src/features/sysml src/services/sysml src/services/reportModelConsistency.test.ts --no-file-parallelism
npx playwright test tests/e2e/sysml-ibd-part-ports.spec.ts tests/e2e/sysml-diagram-connections-review.spec.ts tests/e2e/sysml-state-requirement-cross-diagram.spec.ts tests/e2e/smooth-block-movement.spec.ts --project=chromium --workers=1
```

Final result: **1834 tests passed in 186 files**, **20 browser scenarios passed on regular Chromium**, and the TypeScript check passed. The whitespace check of the changes passed. The browser scenarios include the earlier movement tests, saving and reopening, the four kinds of ports, Assembly/Delegation, Use Case Include, Sequence call/reply, Activity routing, Package Import, Requirements Satisfy and State traceability.

The connection tests use the real buttons and handles of the interface; only the model is prepared through the command gateway. The save test downloads an `.adia` file and opens it again through the real file input. The test that drags a connected frame port compares the position of the symbol with the start of the connection path on the screen; it does not only check that the line exists.
