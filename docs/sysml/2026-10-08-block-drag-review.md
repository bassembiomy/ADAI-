# Second review of block movement — 8 October 2026

The faults were reproduced with browser tests before they were fixed, instead of relying on the earlier simple drag tests.

| Proven problem | Fix |
| --- | --- |
| The movement of a selected block is lost if the drag ends before React updates | The gesture is created synchronously for selected and unselected blocks, and the elements that move are recorded when the button is pressed |
| An IBD Part dragged quickly does not move, or uses the old selection | Parts and the symbols of Requirements and Package share the same drag cycle |
| The drag ends when the pointer leaves the canvas although the button is still pressed | Movement and release are followed by constant window handlers; mouseleave does not count as a release during a drag |
| The movement continues after the window loses focus | On blur the gesture ends at the last mouse position, and port drags and deferred movement are cleaned up too |
| Two separate movements are merged into one Undo | Separate gestures no longer share a constant coalesce key |
| Undo of a group movement restores only one element | All positions of the group are saved in one batch on release |
| Snap changes the distances between the elements of a group | The position of the pressed element is snapped, and the same delta is applied to the rest of the group |
| The distances of an IBD group shrink when it hits the frame | The shared delta of the group is limited at the frame edges |
| The IBD frame jumps back after release with a "Presentation not found" error | A presentation with the full dimensions is created for the implicit frame, in the same batch that saves its movement and that of its Parts |

Position updates during a movement stay in presentation drafts, at the animation frame rate. No snapshot of the State Machine data is recorded when a SysML symbol is dragged. The workers, the solvers and the computation protocols were not changed.

Scope confirmed in this round: Blocks in BDD, Requirements and Package, and Parts and the frame in IBD. This round does not claim a full new verification of movement in State Machine, or in React Flow in X-Bridges/OPM.

## Verification

```powershell
npx playwright test tests/e2e/smooth-block-movement.spec.ts tests/e2e/sysml-ibd-part-ports.spec.ts tests/e2e/sysml-diagram-connections-review.spec.ts --project=chromium --workers=1
npx vitest run src/engine/sysml/patches.test.ts src/services/sysmlPresentationCommands.test.ts src/services/sysmlProjectionState.test.ts --no-file-parallelism
npx tsc --noEmit
```

Final results: 31 browser tests passed, 21 unit tests passed, and TypeScript without errors. The browser tests include saving and reopening, Assembly/Delegation, the position of the connection end after a port is moved, and the earlier review of connections in Use Case, Sequence, Activity, Package and Requirements. The changes were reviewed by an independent reviewer, and the diff check found no whitespace errors.
