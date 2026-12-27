/**
 * Acceptance suite (Opus, 2026-12-11) for workstreams W3, W4 and W6 of
 * docs/superpowers/plans/2026-12-11-close-remaining-issues.md — benchmark Cameo Systems Modeler / CATIA Magic,
 * OMG SysML 1.6 and UML 2.5.1. Expected values come from the spec and Cameo practice, never from the current code.
 *
 * Every case drives what the editor does: gateway commands through executeSysmlCommand (results merged into the
 * state), model-explorer factories, the canvas planners / builders, and the pure view functions the canvas uses.
 * APIs that do not exist yet are reached through namespace imports, so each case fails on its own
 * (`expect(typeof m.fn).toBe('function')`), and new fields through loose casts, so `tsc --noEmit` stays clean.
 *
 * ===========================================================================================================
 * API CONTRACT the implementation must provide
 * ===========================================================================================================
 * W3 (a) Use Case diagram owned by a Block (UML 2.5.1 §18.1.3 Classifier::ownedUseCase, Cameo: a Use Case diagram
 *        may be created under a Block — the subject that owns its use cases)
 *  - createDiagram { diagramKind: 'useCase', ownerId: <Block> } is committed (today: INVALID_DIAGRAM_OWNER).
 *    Legal owners of a Use Case diagram: Model, Package, Block (and a UseCase); a Requirement stays illegal
 *    (INVALID_DIAGRAM_OWNER / DISALLOWED_OWNERSHIP) for createDiagram and moveElements alike.
 *  - `diagramKindsFor(repo, blockId)` (src/features/modelExplorer/modelExplorerCapabilities.ts, the tree's
 *    "New Diagram" menu) includes 'useCase'.
 *
 * W3 (b) Several subjects per use case (UML 2.5.1 §18.2.5 UseCase::subject : Classifier [0..*], {unique})
 *  - `UseCaseDefinition.subjectIds?: string[]` is the stored field (ids of Subject elements, unique, each must
 *    resolve). The legacy single `subjectId` is migrated on load (loadRepository and loadCanonicalSysmlProject):
 *    `subjectIds = [subjectId]`, and `subjectId` is no longer stored (absent after load and after every command).
 *  - updateElement { elementId: useCase, patch: { subjectIds: string[] } } (the property panel edit): committed when
 *    every id is a Subject; an unknown id → refused (error); a repeated id → refused (error, UML {unique}).
 *  - NEW in src/services/sysmlUseCaseCommands.ts:
 *      `buildAddUseCaseSubjectCommand(repo, useCaseId, subjectId): SysmlEditorCommand | undefined`
 *      `buildRemoveUseCaseSubjectCommand(repo, useCaseId, subjectId): SysmlEditorCommand | undefined`
 *    each one undoable updateElement of `subjectIds` (add appends, keeps the others; remove keeps the others;
 *    adding an id already present → undefined, removing an absent id → undefined).
 *  - `buildAssignSubjectsCommand(proposals)` (geometry proposals) replaces `fromSubjectId` by `toSubjectId` in
 *    `subjectIds` and keeps the other subjects (from undefined → add, to undefined → remove).
 *  - deleteElements [subject] removes that id from every use case's `subjectIds` (other subjects stay); undo
 *    restores it.
 *  - validateSysmlRepository: an entry of `subjectIds` that names no Subject → MISSING_USE_CASE_SUBJECT (error).
 *
 * W3 (c) Mutual composition (UML 2.5.1 §11.5.3.1 / §9.5.3: a part instance has at most one composite owner and
 *        composition is acyclic at instance level — so a type-level cycle is illegal only when every part end in it
 *        is mandatory, lower ≥ 1, which would require an infinite instance tree; Cameo accepts A◆B / B◆A[0..1])
 *  - createElement composition B◆A with existing A◆B: committed when at least one part end in the cycle has
 *    lower 0; refused with `COMPOSITE_CONTAINMENT_CYCLE` (error) when every part end has lower ≥ 1 (today the
 *    gateway refuses every such cycle with RELATIONSHIP_CYCLE). Same for a 3-cycle A◆B◆C◆A.
 *  - validateSysmlRepository reports `COMPOSITE_CONTAINMENT_CYCLE` (error) for a cycle of Block part properties
 *    (definitions[*].properties kind 'part') all with lower ≥ 1 — e.g. built with createOwnedFeature, or by raising
 *    the optional end to 1 with the property panel — and nothing for a cycle with an optional end.
 *  - `getCanvasRelationshipKinds(ui, 'b', 'a', 'bdd')` still offers 'composition' when A◆B exists (the
 *    multiplicity is chosen after drawing, as in Cameo).
 *
 * W3 (d) «interfaceBlock» keyword (SysML 1.6 §9.3.2.11 InterfaceBlock, Cameo shows «interfaceBlock»)
 *  - NEW `blockKeyword(block: Pick<BlockData, 'stereotype'>): string` in src/components/sysml/blockLayout.ts, the
 *    BDD header keyword App.tsx renders (and computeBlockDisplayBounds measures): '«interfaceBlock»' for stereotype
 *    'interface', '«block»' for 'block', '«valueType»' for 'valueType' (others unchanged `«${stereotype}»`).
 *  - Model tree / creation menus: `getElementKindLabel('interface')` and `ELEMENT_KIND_LABELS.interface` read
 *    'Interface Block' (Cameo's element name); the tree node of an InterfaceBlock never says «interface».
 *
 * W3 (e) Binding Connector tool in the IBD palette (SysML 1.6 §8.3.2.3, Cameo IBD palette "Binding Connector")
 *  - NEW src/features/sysml/ibdConnectorTools.ts:
 *      `IBD_CONNECTOR_TOOLS: ReadonlyArray<{ id: 'connector' | 'bindingConnector'; label: string;
 *         kind?: ConnectorUsage['kind'] }>` = [{ id: 'connector', label: 'Connect' },
 *         { id: 'bindingConnector', label: 'Binding Connector', kind: 'binding' }] — App.tsx renders one IBD palette
 *         button per entry (button text = label).
 *      `ibdConnectorKindFor(toolId, source: IbdEndpointSpec, target: IbdEndpointSpec):
 *         ConnectorUsage['kind'] | undefined` — 'bindingConnector' → 'binding' always; 'connector' → 'binding' when
 *         both ends are value properties, otherwise undefined (the planner's assembly / delegation default).
 *  - `buildCreateIbdConnectorCommand(repo, { contextId, kind: 'binding', source, target })` creates a binding
 *    (never an assembly) between two value properties, a value property and a port of a part (port typed by a
 *    ValueType), or two parts. Type rule (§8.3.2.3 constraint [1]): same type or a specialization; otherwise
 *    `INCOMPATIBLE_BINDING_TYPE` — refused by the planner, or for part ends at least flagged by
 *    validateSysmlRepository (error).
 *
 * W4 (f) Value-property boxes of nested parts are drawn whatever the "Nested parts" toggle
 *  - NEW in src/features/sysml/ibdNestedParts.ts:
 *      `valueSymbolOwnerPaths(repo, contextId, presentedIds: readonly string[]): string[][]` — the part paths that
 *        own a presented value-property symbol (`motor/rotor/rpm` → ['motor','rotor']; context values and unknown
 *        ids contribute nothing; top-level owners ['motor'] are included).
 *      `NestedPartOptions.requiredPaths?: readonly string[][]` — `layoutIbdNestedParts` draws every part on each
 *        required path (with its ancestors), also when `enabled` is false and below `depth`; with enabled false
 *        no other nested part is drawn.
 *    App.tsx passes `requiredPaths: valueSymbolOwnerPaths(...)` so `partsById` holds the owner of every box.
 *
 * W4 (g) A large IBD opens fitted (Cameo "Fit in Window" when the diagram does not fit)
 *  - NEW in src/utils/canvasNavigation.ts:
 *      `viewForOpenedDiagram(bounds, width, height, minScale, maxScale, padding = 40): NavView`
 *        bounds fit at scale 1 (inside [padding, size - padding]) → { scale: 1, offsetX: 0, offsetY: 0 } (as today);
 *        otherwise `fitViewToBounds(bounds, width, height, minScale, maxScale, padding)` — scale < 1, bounds
 *        centred and fully visible. Opening never zooms in.
 *    App.tsx applies it when an IBD is opened (enterBlock / open), with the frame ∪ part bounds.
 *
 * W6 (h) Item flows conveying an InterfaceBlock (SysML 1.6 §9.3.2.9 ItemFlow, §9.3.2.7 an InterfaceBlock is a Block
 *        and may type a flow property)
 *  - createOwnedFeature { propertyKind: 'flow', typeId: <InterfaceBlock> } is committed; validateSysmlRepository
 *    accepts it (legal flow property types: ValueType, Enumeration, Signal, Block, InterfaceBlock).
 *  - An item flow conveying an InterfaceBlock X is checked like any classifier: legal when a flow property out of
 *    the source end and into the target end is typed by X or a supertype of X; none →
 *    `ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY` (error, refused) when the ends' InterfaceBlocks have flow properties,
 *    (warning, committed) when they have none. `INCOMPATIBLE_INTERFACE` is no longer raised for item flows.
 *    NOTE: this supersedes src/engine/sysml/review/ibd.review.test.ts "an item flow conveying an InterfaceBlock
 *    incompatible with both port types is rejected" (IFData over IFPower ports without flow properties → warning).
 *
 * W6 (i) Free-text interface lines (MR_PLD_ECU.adia conversion)
 *  - NEW src/engine/sysml/interfaceFeatureLines.ts:
 *      `parseInterfaceFeatureLine(line: string): { direction: 'in' | 'out' | 'inout'; name: string;
 *         typeName: string } | null` — accepts `<in|out|inout> <name> : <Type>` (surrounding / repeated blanks
 *         allowed, name and type identifiers); rejects nested-port lines (`port` keyword, `~` conjugation,
 *         pin lists in parentheses, multiplicities), lines without a direction, and empty lines.
 *
 * W6 (j) Double-click on a Block without an IBD (Cameo opens the element's Specification; no diagram is created)
 *  - `DrillDownDecision` gains `{ kind: 'openSpecification'; elementId: string }` and loses 'createIbd' from
 *    resolveSymbolDrillDown: a BDD Block (or Requirements-diagram Block, or tree row) with no IBD →
 *    { kind: 'openSpecification', elementId: <blockId> }; an IBD part whose type has no IBD →
 *    { kind: 'openSpecification', elementId: <the part symbol id / path key> }. Blocks with one IBD → 'open',
 *    several → 'choose' (unchanged). App.tsx selects the element and shows the property panel.
 *  - Explicit creation stays: `planBlockIbd` (unchanged), the tree's New Diagram → IBD, and the "Open Diagram"
 *    chooser offers a "Create IBD" button for a Block (e2e).
 *    NOTE: supersedes the createIbd expectations in diagramDrillDown.test.ts, ibd.review.test.ts (§ drill-down)
 *    and tests/e2e/sysml-double-click-drilldown.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  buildCanonicalSysmlProjectPayload,
  computeImpactHash,
  createSysmlGatewayState,
  executeSysmlCommand,
  loadCanonicalSysmlProject,
  projectLegacyDiagram,
  type SysmlCommandResult,
  type SysmlGatewayState,
} from '../../../services/sysmlCommandGateway';
import { buildCreateIbdConnectorCommand, type IbdEndpointSpec } from '../../../services/sysmlIbdConnectorCommands';
import { buildPartUpdateCommand } from '../../../services/sysmlPropertyCommands';
import * as ucCommands from '../../../services/sysmlUseCaseCommands';
import { getCanvasRelationshipKinds } from '../../../services/sysmlConnectionUi';
import * as F from '../../../features/modelExplorer/adapters/modelExplorerFactories';
import * as capabilities from '../../../features/modelExplorer/modelExplorerCapabilities';
import { buildUnifiedModelProjection } from '../../../features/modelExplorer/unifiedModelExplorerProjection';
import * as blockLayout from '../../../components/sysml/blockLayout';
import * as nested from '../../../features/sysml/ibdNestedParts';
import * as nav from '../../../utils/canvasNavigation';
import * as drill from '../diagramDrillDown';
import * as ibd from '../ibd';
import { loadRepository, serializeRepository } from '../persistence';
import { validateSysmlRepository } from '../validation';
import type { SysmlRepository } from '../model';

// Modules that do not exist yet are loaded by a computed path (no static import), so each case fails on its own.
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const optionalModule = (path: string): Promise<Loose> => import(/* @vite-ignore */ path).catch(() => ({}));
const connectorTools = await optionalModule(new URL('../../../features/sysml/ibdConnectorTools.ts', import.meta.url).href);
const interfaceLines = await optionalModule(new URL('../interfaceFeatureLines.ts', import.meta.url).href);

// ---------------------------------------------------------------------------
// Harness (same style as the other review suites)
// ---------------------------------------------------------------------------

function run(state: SysmlGatewayState, command: unknown): SysmlCommandResult {
  const r = executeSysmlCommand(state, command as never);
  if (r.committed) Object.assign(state, r);
  return r;
}

function ok(state: SysmlGatewayState, command: unknown): SysmlCommandResult {
  const r = run(state, command);
  expect(r.committed, `${(command as Loose).type}: ${JSON.stringify(r.diagnostics)}`).toBe(true);
  return r;
}

/** Illegal command: not committed, an error diagnostic, repository untouched. */
function refused(state: SysmlGatewayState, command: unknown): SysmlCommandResult {
  const before = JSON.stringify(state.repository);
  const r = run(state, command);
  expect(r.committed, `expected refusal of ${(command as Loose).type}`).toBe(false);
  expect(r.diagnostics.filter(d => d.severity === 'error').length).toBeGreaterThan(0);
  expect(JSON.stringify(state.repository)).toBe(before);
  return r;
}

function deleteConfirmed(state: SysmlGatewayState, elementIds: string[]): SysmlCommandResult {
  const first = run(state, { type: 'deleteElements', elementIds });
  if (first.committed || !first.impact) return first;
  return run(state, { type: 'deleteElements', elementIds, confirmedImpactHash: computeImpactHash(first.impact) });
}

const codes = (o: { diagnostics: Array<{ code: string }> }) => o.diagnostics.map(d => d.code);
const errorsOf = (repo: SysmlRepository) => validateSysmlRepository(repo).diagnostics.filter(d => d.severity === 'error');
const errorCodes = (repo: SysmlRepository) => errorsOf(repo).map(d => d.code);
const mult = (lower: number, upper: number | '*') => ({ lower, upper, ordered: false, unique: true });

const addBlock = (s: SysmlGatewayState, id: string, ownerId = 'model') => ok(s, { type: 'createElement', element: F.createBlock({ id, name: id, ownerId }) });
const addPackage = (s: SysmlGatewayState, id: string) => ok(s, { type: 'createElement', element: F.createPackage({ id, name: id, ownerId: 'model' }) });
const addValueType = (s: SysmlGatewayState, id: string) => ok(s, { type: 'createElement', element: F.createValueType({ id, name: id, ownerId: 'model' }) });
const addInterface = (s: SysmlGatewayState, id: string) => ok(s, { type: 'createElement', element: F.createInterface({ id, name: id, ownerId: 'model' }) });
const addGeneralization = (s: SysmlGatewayState, sub: string, base: string) =>
  ok(s, { type: 'createElement', element: { id: `gen-${sub}-${base}`, kind: 'generalization', sourceId: sub, targetId: base } });

function addProperty(s: SysmlGatewayState, owner: string, id: string, propertyKind: 'part' | 'reference' | 'value', typeId: string): SysmlCommandResult {
  return run(s, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: owner, propertyKind, typeId, name: id, featureId: id } });
}
function mustProperty(s: SysmlGatewayState, owner: string, id: string, propertyKind: 'part' | 'reference' | 'value', typeId: string): void {
  const r = addProperty(s, owner, id, propertyKind, typeId);
  expect(r.committed, `${owner}.${id}: ${JSON.stringify(r.diagnostics)}`).toBe(true);
}
function addPort(s: SysmlGatewayState, owner: string, id: string, portKind: 'proxyPort' | 'fullPort', typeId: string, isConjugated?: boolean): void {
  ok(s, { type: 'createOwnedFeature', intent: { featureKind: 'port', ownerBlockId: owner, portKind, typeId, name: id, featureId: id } });
  if (isConjugated !== undefined) ok(s, buildPartUpdateCommand(s.repository, id, { isConjugated }));
}
function addFlow(s: SysmlGatewayState, owner: string, id: string, typeId: string, direction: 'in' | 'out' | 'inout'): SysmlCommandResult {
  return run(s, { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: owner, propertyKind: 'flow', typeId, name: id, featureId: id, direction } });
}
function connect(s: SysmlGatewayState, intent: Parameters<typeof buildCreateIbdConnectorCommand>[1]): { committed: boolean; codes: string[] } {
  const plan = buildCreateIbdConnectorCommand(s.repository, intent);
  if (!plan.ok || !plan.command) return { committed: false, codes: codes(plan) };
  const r = run(s, plan.command);
  return { committed: r.committed, codes: codes(r) };
}

const uc = (repo: SysmlRepository, id: string) => repo.useCases[id] as unknown as Loose;

// ===========================================================================
// W3 (a) Use Case diagram owned by a Block
// ===========================================================================

describe('W3a Use Case diagram owned by a Block (UML 2.5.1 §18.1.3 Classifier::ownedUseCase, Cameo)', () => {
  function model(): SysmlGatewayState {
    const s = createSysmlGatewayState();
    addPackage(s, 'pkg');
    addBlock(s, 'Vehicle', 'pkg');
    ok(s, { type: 'createElement', element: F.createRequirement({ id: 'R1', name: 'R1', ownerId: 'pkg', text: 'shall' }) });
    return s;
  }

  it('createDiagram of a Use Case diagram owned by a Block is committed and owned by the Block', () => {
    const s = model();
    const r = run(s, { type: 'createDiagram', diagram: F.createDiagramDefinition({ id: 'ucdV', name: 'Vehicle UC', ownerId: 'Vehicle', diagramKind: 'useCase' }) });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect(s.repository.diagrams.ucdV).toMatchObject({ diagramKind: 'useCase', ownerId: 'Vehicle' });
    expect(errorsOf(s.repository)).toEqual([]);
  });

  it('a use case created on the Block\'s Use Case diagram can be owned by that Block', () => {
    const s = model();
    ok(s, { type: 'createDiagram', diagram: F.createDiagramDefinition({ id: 'ucdV', name: 'Vehicle UC', ownerId: 'Vehicle', diagramKind: 'useCase' }) });
    ok(s, { type: 'createAndPresent', element: F.createUseCase({ id: 'drive', name: 'Drive', ownerId: 'Vehicle' }), diagramId: 'ucdV', presentation: { x: 100, y: 100, width: 140, height: 60 } });
    expect(s.repository.useCases.drive.ownerId).toBe('Vehicle');
    expect(s.diagramPresentations?.ucdV?.elementIds).toContain('drive');
  });

  it('moveElements of a Use Case diagram from a Package into a Block is committed', () => {
    const s = model();
    ok(s, { type: 'createDiagram', diagram: F.createDiagramDefinition({ id: 'ucdP', name: 'Ops UC', ownerId: 'pkg', diagramKind: 'useCase' }) });
    const r = run(s, { type: 'moveElements', elementIds: ['ucdP'], targetOwnerId: 'Vehicle' });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect(s.repository.diagrams.ucdP.ownerId).toBe('Vehicle');
  });

  it('a Use Case diagram owned by a Requirement stays illegal (create and move)', () => {
    const s = model();
    refused(s, { type: 'createDiagram', diagram: F.createDiagramDefinition({ id: 'ucdR', name: 'R UC', ownerId: 'R1', diagramKind: 'useCase' }) });
    ok(s, { type: 'createDiagram', diagram: F.createDiagramDefinition({ id: 'ucdP', name: 'Ops UC', ownerId: 'pkg', diagramKind: 'useCase' }) });
    refused(s, { type: 'moveElements', elementIds: ['ucdP'], targetOwnerId: 'R1' });
  });

  it('the model tree offers a Use Case diagram under a Block (diagramKindsFor)', () => {
    const s = model();
    expect(capabilities.diagramKindsFor(s.repository, 'Vehicle')).toContain('useCase');
  });

  it('a Use Case diagram owned by a Block survives Save → Open', () => {
    const s = model();
    ok(s, { type: 'createDiagram', diagram: F.createDiagramDefinition({ id: 'ucdV', name: 'Vehicle UC', ownerId: 'Vehicle', diagramKind: 'useCase' }) });
    const loaded = loadCanonicalSysmlProject(JSON.parse(JSON.stringify(buildCanonicalSysmlProjectPayload(s, { version: '1', projectName: 'W3a' }))));
    expect(loaded.repository.diagrams.ucdV).toMatchObject({ diagramKind: 'useCase', ownerId: 'Vehicle' });
    expect(errorsOf(loaded.repository)).toEqual([]);
  });
});

// ===========================================================================
// W3 (b) Several subjects per use case
// ===========================================================================

describe('W3b UseCase::subject [0..*] (UML 2.5.1 §18.2.5)', () => {
  function model(): SysmlGatewayState {
    const s = createSysmlGatewayState();
    addPackage(s, 'pkg');
    ok(s, { type: 'createDiagram', diagram: F.createDiagramDefinition({ id: 'ucd', name: 'UC', ownerId: 'pkg', diagramKind: 'useCase' }) });
    addBlock(s, 'Car', 'pkg');
    addBlock(s, 'Phone', 'pkg');
    ok(s, { type: 'createAndPresent', element: F.createSubject({ id: 'S1', name: 'Car', ownerId: 'pkg' }), diagramId: 'ucd', presentation: { x: 0, y: 0, width: 400, height: 300 } });
    ok(s, { type: 'createAndPresent', element: F.createSubject({ id: 'S2', name: 'Phone', ownerId: 'pkg' }), diagramId: 'ucd', presentation: { x: 500, y: 0, width: 400, height: 300 } });
    ok(s, { type: 'createAndPresent', element: F.createUseCase({ id: 'unlock', name: 'Unlock car', ownerId: 'pkg' }), diagramId: 'ucd', presentation: { x: 420, y: 100, width: 140, height: 60 } });
    return s;
  }

  it('updateElement { subjectIds: [S1, S2] } (property panel) stores both subjects', () => {
    const s = model();
    const r = run(s, { type: 'updateElement', elementId: 'unlock', patch: { subjectIds: ['S1', 'S2'] } });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect(uc(s.repository, 'unlock').subjectIds).toEqual(['S1', 'S2']);
    expect(uc(s.repository, 'unlock').subjectId).toBeUndefined();
    expect(errorsOf(s.repository)).toEqual([]);
  });

  it('a subject id that does not exist is refused', () => {
    const s = model();
    refused(s, { type: 'updateElement', elementId: 'unlock', patch: { subjectIds: ['S1', 'nowhere'] } });
  });

  it('UML {unique}: the same subject twice is refused', () => {
    const s = model();
    refused(s, { type: 'updateElement', elementId: 'unlock', patch: { subjectIds: ['S1', 'S1'] } });
  });

  it('buildAddUseCaseSubjectCommand adds a second subject and keeps the first; undo removes it', () => {
    const s = model();
    const m = ucCommands as unknown as Loose;
    expect(typeof m.buildAddUseCaseSubjectCommand).toBe('function');
    ok(s, m.buildAddUseCaseSubjectCommand(s.repository, 'unlock', 'S1'));
    ok(s, m.buildAddUseCaseSubjectCommand(s.repository, 'unlock', 'S2'));
    expect(uc(s.repository, 'unlock').subjectIds).toEqual(['S1', 'S2']);
    expect(m.buildAddUseCaseSubjectCommand(s.repository, 'unlock', 'S2')).toBeUndefined();
    ok(s, { type: 'undo' });
    expect(uc(s.repository, 'unlock').subjectIds).toEqual(['S1']);
  });

  it('buildRemoveUseCaseSubjectCommand removes one subject and keeps the other', () => {
    const s = model();
    const m = ucCommands as unknown as Loose;
    expect(typeof m.buildRemoveUseCaseSubjectCommand).toBe('function');
    ok(s, { type: 'updateElement', elementId: 'unlock', patch: { subjectIds: ['S1', 'S2'] } });
    ok(s, m.buildRemoveUseCaseSubjectCommand(s.repository, 'unlock', 'S1'));
    expect(uc(s.repository, 'unlock').subjectIds).toEqual(['S2']);
    expect(m.buildRemoveUseCaseSubjectCommand(s.repository, 'unlock', 'S1')).toBeUndefined();
  });

  it('a geometry proposal (buildAssignSubjectsCommand) moves the use case from S1 to S2 without dropping other subjects', () => {
    const s = model();
    ok(s, { type: 'createAndPresent', element: F.createSubject({ id: 'S3', name: 'Cloud', ownerId: 'pkg' }), diagramId: 'ucd', presentation: { x: 0, y: 400, width: 400, height: 200 } });
    ok(s, { type: 'updateElement', elementId: 'unlock', patch: { subjectIds: ['S1', 'S3'] } });
    const command = ucCommands.buildAssignSubjectsCommand([{ useCaseId: 'unlock', fromSubjectId: 'S1', toSubjectId: 'S2' }]);
    ok(s, command);
    expect([...(uc(s.repository, 'unlock').subjectIds ?? [])].sort()).toEqual(['S2', 'S3']);
  });

  it('deleting one subject removes only that id from subjectIds; undo restores it', () => {
    const s = model();
    ok(s, { type: 'updateElement', elementId: 'unlock', patch: { subjectIds: ['S1', 'S2'] } });
    expect(deleteConfirmed(s, ['S1']).committed).toBe(true);
    expect(s.repository.subjects.S1).toBeUndefined();
    expect(uc(s.repository, 'unlock').subjectIds).toEqual(['S2']);
    expect(errorsOf(s.repository)).toEqual([]);
    ok(s, { type: 'undo' });
    expect(uc(s.repository, 'unlock').subjectIds).toEqual(['S1', 'S2']);
  });

  it('Save → Open keeps both subjects (project payload and repository file)', () => {
    const s = model();
    ok(s, { type: 'updateElement', elementId: 'unlock', patch: { subjectIds: ['S1', 'S2'] } });
    const loaded = loadCanonicalSysmlProject(JSON.parse(JSON.stringify(buildCanonicalSysmlProjectPayload(s, { version: '1', projectName: 'W3b' }))));
    expect(uc(loaded.repository, 'unlock').subjectIds).toEqual(['S1', 'S2']);
    const reloaded = loadRepository(serializeRepository(s.repository));
    expect(uc(reloaded.repository, 'unlock').subjectIds).toEqual(['S1', 'S2']);
  });

  it('a legacy file with subjectId loads as subjectIds [subjectId] (project payload)', () => {
    const s = model();
    const legacy = JSON.parse(JSON.stringify(s.repository)) as SysmlRepository;
    const useCase = legacy.useCases.unlock as unknown as Loose;
    delete useCase.subjectIds;
    useCase.subjectId = 'S1';
    const payload = JSON.parse(JSON.stringify(buildCanonicalSysmlProjectPayload({ ...s, repository: legacy }, { version: '1', projectName: 'Legacy' })));
    const loaded = loadCanonicalSysmlProject(payload);
    expect(uc(loaded.repository, 'unlock').subjectIds).toEqual(['S1']);
    expect(uc(loaded.repository, 'unlock').subjectId).toBeUndefined();
  });

  it('a legacy repository file with subjectId loads as subjectIds [subjectId] (loadRepository)', () => {
    const s = model();
    const file = JSON.parse(serializeRepository(s.repository));
    const repo = file.repository ?? file;
    delete repo.useCases.unlock.subjectIds;
    repo.useCases.unlock.subjectId = 'S2';
    const loaded = loadRepository(JSON.stringify(file));
    expect(uc(loaded.repository, 'unlock').subjectIds).toEqual(['S2']);
    expect(uc(loaded.repository, 'unlock').subjectId).toBeUndefined();
  });

  it('the validator flags a subjectIds entry that names no Subject (MISSING_USE_CASE_SUBJECT)', () => {
    const s = model();
    const repo = JSON.parse(JSON.stringify(s.repository)) as SysmlRepository;
    (repo.useCases.unlock as unknown as Loose).subjectIds = ['S1', 'ghost'];
    const found = validateSysmlRepository(repo).diagnostics.find(d => d.code === 'MISSING_USE_CASE_SUBJECT' && d.elementId === 'unlock');
    expect(found?.severity).toBe('error');
  });
});

// ===========================================================================
// W3 (c) Mutual composition
// ===========================================================================

describe('W3c mutual composition is illegal only when every part end is mandatory (UML 2.5.1 §11.5.3.1, §9.5.3; Cameo)', () => {
  const comp = (id: string, whole: string, part: string, role: string, lower: number) =>
    ({ id, kind: 'composition', sourceId: whole, targetId: part, name: '', targetRole: role, sourceMultiplicity: mult(0, 1), targetMultiplicity: mult(lower, 1) });

  function blocks(...ids: string[]): SysmlGatewayState {
    const s = createSysmlGatewayState();
    for (const id of ids) addBlock(s, id);
    return s;
  }

  it('A◆B [1] then B◆A [0..1] is committed and validates clean', () => {
    const s = blocks('A', 'B');
    ok(s, { type: 'createElement', element: comp('c1', 'A', 'B', 'b', 1) });
    const r = run(s, { type: 'createElement', element: comp('c2', 'B', 'A', 'a', 0) });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect(errorCodes(s.repository)).not.toContain('COMPOSITE_CONTAINMENT_CYCLE');
    expect(errorsOf(s.repository)).toEqual([]);
  });

  it('A◆B [0..1] then B◆A [1] is committed (the optional end may be either one)', () => {
    const s = blocks('A', 'B');
    ok(s, { type: 'createElement', element: comp('c1', 'A', 'B', 'b', 0) });
    const r = run(s, { type: 'createElement', element: comp('c2', 'B', 'A', 'a', 1) });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
  });

  it('A◆B [1] then B◆A [1] is refused with COMPOSITE_CONTAINMENT_CYCLE', () => {
    const s = blocks('A', 'B');
    ok(s, { type: 'createElement', element: comp('c1', 'A', 'B', 'b', 1) });
    const r = refused(s, { type: 'createElement', element: comp('c2', 'B', 'A', 'a', 1) });
    expect(codes(r)).toContain('COMPOSITE_CONTAINMENT_CYCLE');
  });

  it('a three-Block cycle A◆B◆C◆A is legal with one optional end, refused when all are mandatory', () => {
    const legal = blocks('A', 'B', 'C');
    ok(legal, { type: 'createElement', element: comp('c1', 'A', 'B', 'b', 1) });
    ok(legal, { type: 'createElement', element: comp('c2', 'B', 'C', 'c', 1) });
    const r = run(legal, { type: 'createElement', element: comp('c3', 'C', 'A', 'a', 0) });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);

    const illegal = blocks('A', 'B', 'C');
    ok(illegal, { type: 'createElement', element: comp('c1', 'A', 'B', 'b', 1) });
    ok(illegal, { type: 'createElement', element: comp('c2', 'B', 'C', 'c', 1) });
    expect(codes(refused(illegal, { type: 'createElement', element: comp('c3', 'C', 'A', 'a', 1) }))).toContain('COMPOSITE_CONTAINMENT_CYCLE');
  });

  it('part properties A.b : B [1] and B.a : A [1] (createOwnedFeature) are refused or flagged COMPOSITE_CONTAINMENT_CYCLE', () => {
    const s = blocks('A', 'B');
    mustProperty(s, 'A', 'b', 'part', 'B');
    const r = addProperty(s, 'B', 'a', 'part', 'A');
    const flagged = !r.committed ? codes(r) : errorCodes(s.repository);
    expect(flagged).toContain('COMPOSITE_CONTAINMENT_CYCLE');
  });

  it('part properties A.b : B [1] and B.a : A [0..1] validate clean', () => {
    const s = blocks('A', 'B');
    mustProperty(s, 'A', 'b', 'part', 'B');
    mustProperty(s, 'B', 'a', 'part', 'A');
    ok(s, buildPartUpdateCommand(s.repository, 'a', { multiplicity: '0..1' }));
    expect(errorCodes(s.repository)).not.toContain('COMPOSITE_CONTAINMENT_CYCLE');
    expect(errorsOf(s.repository)).toEqual([]);
  });

  it('raising the optional end of a legal cycle to [1] (property panel) is refused or flagged', () => {
    const s = blocks('A', 'B');
    ok(s, { type: 'createElement', element: comp('c1', 'A', 'B', 'b', 1) });
    ok(s, { type: 'createElement', element: comp('c2', 'B', 'A', 'a', 0) });
    const endId = (s.repository.definitions.B as unknown as Loose).properties.find((p: Loose) => p.typeId === 'A')?.id;
    expect(endId).toBeTruthy();
    const r = run(s, buildPartUpdateCommand(s.repository, endId, { multiplicity: '1' }));
    const flagged = !r.committed ? codes(r) : errorCodes(s.repository);
    expect(flagged).toContain('COMPOSITE_CONTAINMENT_CYCLE');
  });

  it('the BDD canvas still offers composition B→A when A◆B exists (multiplicity is chosen after drawing)', () => {
    const s = blocks('A', 'B');
    ok(s, { type: 'createElement', element: comp('c1', 'A', 'B', 'b', 1) });
    const view = projectLegacyDiagram(s.repository);
    const kinds = getCanvasRelationshipKinds({ blocks: view.blocks, parts: view.parts, relationships: view.relationships }, 'B', 'A', 'bdd');
    expect(kinds).toContain('composition');
  });

  it('a reflexive composition with a mandatory end stays illegal (COMPOSITE_SELF_CONTAINMENT, unchanged)', () => {
    const s = blocks('A');
    const r = run(s, { type: 'createElement', element: comp('c1', 'A', 'A', 'child', 1) });
    const flagged = !r.committed ? codes(r) : errorCodes(s.repository);
    expect(flagged.some(c => c === 'COMPOSITE_SELF_CONTAINMENT' || c === 'COMPOSITE_CONTAINMENT_CYCLE')).toBe(true);
  });
});

// ===========================================================================
// W3 (d) «interfaceBlock»
// ===========================================================================

describe('W3d an InterfaceBlock is labelled «interfaceBlock» (SysML 1.6 §9.3.2.11, Cameo)', () => {
  function model(): SysmlGatewayState {
    const s = createSysmlGatewayState();
    addBlock(s, 'Engine');
    addValueType(s, 'Real');
    addInterface(s, 'CanBus');
    return s;
  }

  it('blockKeyword gives the BDD header «interfaceBlock» for an InterfaceBlock projected on the BDD', () => {
    const s = model();
    const m = blockLayout as unknown as Loose;
    expect(typeof m.blockKeyword).toBe('function');
    const bddBlock = projectLegacyDiagram(s.repository).blocks.find(b => b.id === 'CanBus');
    expect(bddBlock).toBeDefined();
    expect(m.blockKeyword(bddBlock)).toBe('«interfaceBlock»');
  });

  it('blockKeyword keeps «block» and «valueType»', () => {
    const s = model();
    const m = blockLayout as unknown as Loose;
    expect(typeof m.blockKeyword).toBe('function');
    const blocks = projectLegacyDiagram(s.repository).blocks;
    expect(m.blockKeyword(blocks.find(b => b.id === 'Engine'))).toBe('«block»');
    expect(m.blockKeyword(blocks.find(b => b.id === 'Real'))).toBe('«valueType»');
  });

  it('the element kind label of an InterfaceBlock (tree, New menus) is "Interface Block"', () => {
    expect(capabilities.getElementKindLabel('interface')).toBe('Interface Block');
    expect(capabilities.ELEMENT_KIND_LABELS.interface).toBe('Interface Block');
  });

  it('the model-tree node of an InterfaceBlock never shows «interface»', () => {
    const s = model();
    const projection = buildUnifiedModelProjection({
      sysml: s.repository,
      stateMachine: { states: [], layers: [], transitions: [], junctions: [], diagrams: [], revision: 1 } as never,
      externalModels: [],
      revision: 1,
    });
    const node = projection.nodes['sysml:element:CanBus'] as unknown as Loose;
    expect(node).toBeDefined();
    const text = JSON.stringify([node.label, node.secondaryLabel, node.badges]);
    expect(text).not.toContain('«interface»');
    if (text.includes('«')) expect(text).toContain('«interfaceBlock»');
  });
});

// ===========================================================================
// W3 (e) Binding Connector tool
// ===========================================================================

describe('W3e Binding Connector tool in the IBD palette (SysML 1.6 §8.3.2.3, Cameo IBD palette)', () => {
  // System { motor: Motor, motor2: Motor, pump: Pump, sysSpeed: Real, sysFlag: Bool }
  // Motor { speed: Real, shaftSpeed: fullPort : Real, flag: fullPort : Bool }, Pump { flowRate: Real }
  function model(): SysmlGatewayState {
    const s = createSysmlGatewayState();
    addValueType(s, 'Real');
    addValueType(s, 'Bool');
    for (const id of ['System', 'Motor', 'Pump']) addBlock(s, id);
    mustProperty(s, 'Motor', 'speed', 'value', 'Real');
    mustProperty(s, 'Pump', 'flowRate', 'value', 'Real');
    addPort(s, 'Motor', 'shaftSpeed', 'fullPort', 'Real');
    addPort(s, 'Motor', 'flag', 'fullPort', 'Bool');
    mustProperty(s, 'System', 'motor', 'part', 'Motor');
    mustProperty(s, 'System', 'motor2', 'part', 'Motor');
    mustProperty(s, 'System', 'pump', 'part', 'Pump');
    mustProperty(s, 'System', 'sysSpeed', 'value', 'Real');
    mustProperty(s, 'System', 'sysFlag', 'value', 'Bool');
    return s;
  }
  const V = (path: string[], propertyId: string) => ({ path, propertyId } as IbdEndpointSpec);
  const P = (path: string[], portId?: string) => ({ path, ...(portId ? { portId } : {}) } as IbdEndpointSpec);

  it('the IBD palette tool list has a "Binding Connector" tool that creates bindings', () => {
    expect(Array.isArray(connectorTools.IBD_CONNECTOR_TOOLS)).toBe(true);
    const tool = (connectorTools.IBD_CONNECTOR_TOOLS as Loose[]).find(t => t.id === 'bindingConnector');
    expect(tool).toMatchObject({ label: 'Binding Connector', kind: 'binding' });
    expect((connectorTools.IBD_CONNECTOR_TOOLS as Loose[]).find(t => t.id === 'connector')).toBeDefined();
  });

  it('ibdConnectorKindFor: the Binding tool always yields binding; the Connect tool yields binding only between two value properties', () => {
    expect(typeof connectorTools.ibdConnectorKindFor).toBe('function');
    const k = connectorTools.ibdConnectorKindFor as (tool: string, a: IbdEndpointSpec, b: IbdEndpointSpec) => string | undefined;
    expect(k('bindingConnector', P(['motor']), P(['motor2']))).toBe('binding');
    expect(k('bindingConnector', V([], 'sysSpeed'), P(['motor'], 'shaftSpeed'))).toBe('binding');
    expect(k('connector', V([], 'sysSpeed'), V(['motor'], 'speed'))).toBe('binding');
    expect(k('connector', P(['motor']), P(['pump']))).toBeUndefined();
  });

  it('the Binding tool between two value properties creates a binding', () => {
    const s = model();
    const kind = typeof connectorTools.ibdConnectorKindFor === 'function' ? connectorTools.ibdConnectorKindFor('bindingConnector', V([], 'sysSpeed'), V(['pump'], 'flowRate')) : undefined;
    expect(kind).toBe('binding');
    expect(connect(s, { contextId: 'System', connectorId: 'b1', kind, source: V([], 'sysSpeed'), target: V(['pump'], 'flowRate') }).committed).toBe(true);
    expect(s.repository.connectors.b1.kind).toBe('binding');
  });

  it('kind binding between a value property and a part\'s port of the same ValueType creates a binding', () => {
    const s = model();
    const o = connect(s, { contextId: 'System', connectorId: 'b2', kind: 'binding', source: V([], 'sysSpeed'), target: P(['motor'], 'shaftSpeed') });
    expect(o.committed, o.codes.join()).toBe(true);
    expect(s.repository.connectors.b2.kind).toBe('binding');
    expect(errorsOf(s.repository)).toEqual([]);
  });

  it('kind binding between a value property and a port of another ValueType is refused (INCOMPATIBLE_BINDING_TYPE)', () => {
    const s = model();
    const o = connect(s, { contextId: 'System', connectorId: 'b3', kind: 'binding', source: V([], 'sysSpeed'), target: P(['motor'], 'flag') });
    expect(o.committed).toBe(false);
    expect(o.codes).toContain('INCOMPATIBLE_BINDING_TYPE');
  });

  it('kind binding between two parts of the same type creates a binding (not an assembly)', () => {
    const s = model();
    const o = connect(s, { contextId: 'System', connectorId: 'b4', kind: 'binding', source: P(['motor']), target: P(['motor2']) });
    expect(o.committed, o.codes.join()).toBe(true);
    expect(s.repository.connectors.b4.kind).toBe('binding');
    expect(errorsOf(s.repository)).toEqual([]);
  });

  it('kind binding between two parts of unrelated types is refused or flagged INCOMPATIBLE_BINDING_TYPE (§8.3.2.3 constraint [1])', () => {
    const s = model();
    const o = connect(s, { contextId: 'System', connectorId: 'b5', kind: 'binding', source: P(['motor']), target: P(['pump']) });
    const flagged = o.committed ? errorCodes(s.repository) : o.codes;
    expect(flagged).toContain('INCOMPATIBLE_BINDING_TYPE');
  });
});

// ===========================================================================
// W4 (f) nested value-property boxes without "Nested parts"
// ===========================================================================

describe('W4f value-property boxes of nested parts are drawn whatever the "Nested parts" toggle (Cameo: a presented symbol is shown)', () => {
  // System { motor: Motor { rotor: Rotor { rpm: Real; bearing: Bearing { temp: Real } } }, pump: Pump }
  function model(): SysmlGatewayState {
    const s = createSysmlGatewayState();
    addValueType(s, 'Real');
    for (const id of ['System', 'Motor', 'Rotor', 'Bearing', 'Pump', 'Fan']) addBlock(s, id);
    mustProperty(s, 'Bearing', 'temp', 'value', 'Real');
    mustProperty(s, 'Rotor', 'rpm', 'value', 'Real');
    mustProperty(s, 'Rotor', 'bearing', 'part', 'Bearing');
    mustProperty(s, 'Motor', 'rotor', 'part', 'Rotor');
    mustProperty(s, 'Motor', 'fan', 'part', 'Fan');
    mustProperty(s, 'Motor', 'speed', 'value', 'Real');
    mustProperty(s, 'System', 'motor', 'part', 'Motor');
    mustProperty(s, 'System', 'pump', 'part', 'Pump');
    mustProperty(s, 'System', 'sysSpeed', 'value', 'Real');
    return s;
  }
  const topParts = (repo: SysmlRepository) => projectLegacyDiagram(repo).parts
    .filter(p => p.blockId === 'System' && !p.parentPartId)
    .map((p, index) => ({ ...p, x: 100 + index * 500, y: 100, width: 150, height: 100 }));
  const ids = (parts: readonly { id: string }[]) => parts.map(p => p.id).sort();
  const m = nested as unknown as Loose;

  it('valueSymbolOwnerPaths gives the part path of each presented value-property symbol', () => {
    const s = model();
    expect(typeof m.valueSymbolOwnerPaths).toBe('function');
    const paths = m.valueSymbolOwnerPaths(s.repository, 'System', ['System', 'motor', 'sysSpeed', 'motor/speed', 'motor/rotor/rpm', 'ghost/x']) as string[][];
    expect(paths.map(p => p.join('/')).sort()).toEqual(['motor', 'motor/rotor']);
  });

  it('with "Nested parts" off, the owner of motor/rotor/rpm (motor/rotor) is still drawn — and no other nested part', () => {
    const s = model();
    const drawn = nested.layoutIbdNestedParts(s.repository, 'System', topParts(s.repository), { enabled: false, requiredPaths: [['motor', 'rotor']] } as Parameters<typeof nested.layoutIbdNestedParts>[3]);
    expect(ids(drawn)).toEqual(['motor', 'motor/rotor', 'pump']);
    const rotor = drawn.find(p => p.id === 'motor/rotor')!;
    const motor = drawn.find(p => p.id === 'motor')!;
    expect(rotor.x >= motor.x && rotor.y >= motor.y && rotor.x + rotor.width <= motor.x + motor.width && rotor.y + rotor.height <= motor.y + motor.height).toBe(true);
  });

  it('a required path deeper than the chosen depth is drawn with its ancestors (motor/rotor/bearing at depth 1)', () => {
    const s = model();
    const drawn = nested.layoutIbdNestedParts(s.repository, 'System', topParts(s.repository), { enabled: true, depth: 1, requiredPaths: [['motor', 'rotor', 'bearing']] } as Parameters<typeof nested.layoutIbdNestedParts>[3]);
    expect(ids(drawn)).toEqual(expect.arrayContaining(['motor', 'motor/rotor', 'motor/rotor/bearing', 'motor/fan', 'pump']));
  });

  it('end to end: the boxes presented on the IBD all find their owner symbol with "Nested parts" off', () => {
    const s = model();
    expect(typeof m.valueSymbolOwnerPaths).toBe('function');
    const presented = ['System', 'motor', 'pump', 'sysSpeed', 'motor/speed', 'motor/rotor/rpm', 'motor/rotor/bearing/temp'];
    const required = m.valueSymbolOwnerPaths(s.repository, 'System', presented);
    const drawn = nested.layoutIbdNestedParts(s.repository, 'System', topParts(s.repository), { enabled: false, requiredPaths: required } as Parameters<typeof nested.layoutIbdNestedParts>[3]);
    const drawnIds = new Set(drawn.map(p => p.id));
    for (const owner of ['motor', 'motor/rotor', 'motor/rotor/bearing']) expect(drawnIds.has(owner), owner).toBe(true);
    expect(drawnIds.has('motor/fan')).toBe(false);
  });
});

// ===========================================================================
// W4 (g) large IBDs open fitted
// ===========================================================================

describe('W4g a large IBD opens fitted to the window (Cameo "Fit in Window")', () => {
  const m = nav as unknown as Loose;
  const MIN = 0.1;
  const MAX = 4;

  it('a frame larger than the viewport opens scaled down so that the whole frame is visible', () => {
    expect(typeof m.viewForOpenedDiagram).toBe('function');
    const bounds = { x: 40, y: 40, width: 2400, height: 1600 };
    const v = m.viewForOpenedDiagram(bounds, 1200, 700, MIN, MAX) as { scale: number; offsetX: number; offsetY: number };
    expect(v.scale).toBeCloseTo(Math.min((1200 - 80) / 2400, (700 - 80) / 1600), 5);
    expect(bounds.x * v.scale + v.offsetX).toBeGreaterThanOrEqual(0);
    expect(bounds.y * v.scale + v.offsetY).toBeGreaterThanOrEqual(0);
    expect((bounds.x + bounds.width) * v.scale + v.offsetX).toBeLessThanOrEqual(1200);
    expect((bounds.y + bounds.height) * v.scale + v.offsetY).toBeLessThanOrEqual(700);
  });

  it('a frame that fits at 100 % keeps the default view (no zoom-in on open)', () => {
    expect(typeof m.viewForOpenedDiagram).toBe('function');
    expect(m.viewForOpenedDiagram({ x: 40, y: 40, width: 660, height: 360 }, 1200, 700, MIN, MAX)).toEqual({ scale: 1, offsetX: 0, offsetY: 0 });
  });

  it('a frame only slightly larger than the window keeps 100 % (Cameo opens at 100 %; only large IBDs are fitted)', () => {
    expect(typeof m.viewForOpenedDiagram).toBe('function');
    // The default 1200x800 IBD frame in a ~1250x760 canvas would fit at ~0.9: open at 100 % and let the user scroll.
    expect(m.viewForOpenedDiagram({ x: 40, y: 40, width: 1200, height: 800 }, 1250, 760, MIN, MAX)).toEqual({ scale: 1, offsetX: 0, offsetY: 0 });
    // Below three quarters it is a large diagram and is fitted.
    const v = m.viewForOpenedDiagram({ x: 40, y: 40, width: 1800, height: 1200 }, 1250, 760, MIN, MAX) as { scale: number };
    expect(v.scale).toBeLessThan(0.75);
  });

  it('a frame only too wide is fitted on its width, and centred', () => {
    expect(typeof m.viewForOpenedDiagram).toBe('function');
    const bounds = { x: 40, y: 40, width: 3000, height: 400 };
    const v = m.viewForOpenedDiagram(bounds, 1200, 700, MIN, MAX) as { scale: number; offsetX: number; offsetY: number };
    expect(v.scale).toBeLessThan(1);
    expect(v.scale).toBeCloseTo((1200 - 80) / 3000, 5);
    const left = bounds.x * v.scale + v.offsetX;
    const right = 1200 - ((bounds.x + bounds.width) * v.scale + v.offsetX);
    expect(Math.abs(left - right)).toBeLessThan(1);
  });

  it('the fitted view agrees with fitViewToBounds (the zoom-to-fit command)', () => {
    expect(typeof m.viewForOpenedDiagram).toBe('function');
    const bounds = { x: 40, y: 40, width: 2400, height: 1600 };
    expect(m.viewForOpenedDiagram(bounds, 1200, 700, MIN, MAX)).toEqual(nav.fitViewToBounds(bounds, 1200, 700, MIN, MAX));
  });
});

// ===========================================================================
// W6 (h) item flows conveying an InterfaceBlock
// ===========================================================================

describe('W6h an item flow conveying an InterfaceBlock is checked against flow properties (SysML 1.6 §9.3.2.9, §9.3.2.7)', () => {
  // Msg ◁ TorqueMsg, OtherMsg: InterfaceBlocks conveyed as items.
  // IFBus { out msg : Msg }, IFTorque { out tq : TorqueMsg }, IFPlain { } (no flow properties)
  // Engine.eBus : IFBus, Engine.eTq : IFTorque, Engine.ePlain : IFPlain (all out)
  // Gearbox.gBus : ~IFBus, Gearbox.gTq : ~IFTorque, Gearbox.gPlain : ~IFPlain
  // Car { engine : Engine, gearbox : Gearbox }
  function model(): SysmlGatewayState {
    const s = createSysmlGatewayState();
    for (const id of ['Msg', 'TorqueMsg', 'OtherMsg', 'IFBus', 'IFTorque', 'IFPlain']) addInterface(s, id);
    addGeneralization(s, 'TorqueMsg', 'Msg');
    for (const id of ['Car', 'Engine', 'Gearbox']) addBlock(s, id);
    return s;
  }
  function withFlows(s: SysmlGatewayState): SysmlGatewayState {
    for (const [owner, id, type] of [['IFBus', 'msg', 'Msg'], ['IFTorque', 'tq', 'TorqueMsg']] as const) {
      const r = addFlow(s, owner, id, type, 'out');
      if (!r.committed) throw new Error(`flow property ${owner}.${id} : ${type} not created: ${JSON.stringify(r.diagnostics)}`);
    }
    addPort(s, 'Engine', 'eBus', 'proxyPort', 'IFBus');
    addPort(s, 'Engine', 'eTq', 'proxyPort', 'IFTorque');
    addPort(s, 'Engine', 'ePlain', 'proxyPort', 'IFPlain');
    ok(s, buildPartUpdateCommand(s.repository, 'ePlain', { direction: 'out' }));
    addPort(s, 'Gearbox', 'gBus', 'proxyPort', 'IFBus', true);
    addPort(s, 'Gearbox', 'gTq', 'proxyPort', 'IFTorque', true);
    addPort(s, 'Gearbox', 'gPlain', 'proxyPort', 'IFPlain', true);
    ok(s, buildPartUpdateCommand(s.repository, 'gPlain', { direction: 'out' }));
    mustProperty(s, 'Car', 'engine', 'part', 'Engine');
    mustProperty(s, 'Car', 'gearbox', 'part', 'Gearbox');
    for (const [id, a, b] of [['cBus', 'eBus', 'gBus'], ['cTq', 'eTq', 'gTq'], ['cPlain', 'ePlain', 'gPlain']] as const) {
      const o = connect(s, { contextId: 'Car', connectorId: id, kind: 'assembly', source: { path: ['engine'], portId: a }, target: { path: ['gearbox'], portId: b } });
      if (!o.committed) throw new Error(`connector ${id} not created: ${o.codes.join()}`);
    }
    return s;
  }
  const itemFlowCodes = (s: SysmlGatewayState, id: string) => (ibd.validateItemFlow(s.repository, id) as Array<{ code: string; severity: string }>);

  it('§9.3.2.7 a flow property may be typed by an InterfaceBlock (createOwnedFeature, validator)', () => {
    const s = model();
    const r = addFlow(s, 'IFBus', 'msg', 'Msg', 'out');
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect((s.repository.definitions.IFBus as unknown as Loose).properties).toEqual([expect.objectContaining({ id: 'msg', kind: 'flow', typeId: 'Msg', direction: 'out' })]);
    expect(errorsOf(s.repository)).toEqual([]);
  });

  it('conveying the InterfaceBlock that types the matching out → in flow property is committed with no flow-property diagnostic', () => {
    const s = withFlows(model());
    const r = run(s, { type: 'updateElement', elementId: 'cTq', patch: { itemFlowId: 'TorqueMsg' } });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect(itemFlowCodes(s, 'cTq').map(d => d.code)).not.toContain('ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY');
    expect(itemFlowCodes(s, 'cTq').map(d => d.code)).not.toContain('INCOMPATIBLE_INTERFACE');
  });

  it('conveying a specialization (TorqueMsg) over a flow property typed by its supertype (msg : Msg) is committed', () => {
    const s = withFlows(model());
    const r = run(s, { type: 'updateElement', elementId: 'cBus', patch: { itemFlowId: 'TorqueMsg' } });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    expect(itemFlowCodes(s, 'cBus').map(d => d.code)).not.toContain('ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY');
    expect(errorsOf(s.repository)).toEqual([]);
  });

  it('conveying a supertype (Msg) over a flow property typed by the subtype (tq : TorqueMsg) is refused with ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY', () => {
    const s = withFlows(model());
    const r = refused(s, { type: 'updateElement', elementId: 'cTq', patch: { itemFlowId: 'Msg' } });
    expect(r.diagnostics.find(d => d.code === 'ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY')?.severity).toBe('error');
  });

  it('conveying an unrelated InterfaceBlock over ports with flow properties is refused with ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY (error)', () => {
    const s = withFlows(model());
    const r = refused(s, { type: 'updateElement', elementId: 'cBus', patch: { itemFlowId: 'OtherMsg' } });
    expect(r.diagnostics.find(d => d.code === 'ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY')?.severity).toBe('error');
  });

  it('conveying the ports\' own InterfaceBlock (IFBus) that no flow property carries is refused like any classifier', () => {
    const s = withFlows(model());
    const r = refused(s, { type: 'updateElement', elementId: 'cBus', patch: { itemFlowId: 'IFBus' } });
    expect(codes(r)).toContain('ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY');
  });

  it('ports whose InterfaceBlock has no flow properties: conveying an InterfaceBlock is committed with an ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY warning', () => {
    const s = withFlows(model());
    const r = run(s, { type: 'updateElement', elementId: 'cPlain', patch: { itemFlowId: 'OtherMsg' } });
    expect(r.committed, JSON.stringify(r.diagnostics)).toBe(true);
    const found = itemFlowCodes(s, 'cPlain');
    expect(found.find(d => d.code === 'ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY')?.severity).toBe('warning');
    expect(found.map(d => d.code)).not.toContain('INCOMPATIBLE_INTERFACE');
    expect(errorsOf(s.repository)).toEqual([]);
  });

  it('the Connect tool with a conveyed InterfaceBlock no flow property carries is refused by the planner', () => {
    const s = withFlows(model());
    const o = connect(s, { contextId: 'Car', connectorId: 'cX', kind: 'assembly', source: { path: ['engine'], portId: 'eBus' }, target: { path: ['gearbox'], portId: 'gBus' }, itemFlowId: 'OtherMsg' });
    expect(o.committed).toBe(false);
    expect(o.codes).toContain('ITEM_FLOW_NO_MATCHING_FLOW_PROPERTY');
  });
});

// ===========================================================================
// W6 (i) free-text interface lines
// ===========================================================================

describe('W6i parseInterfaceFeatureLine (MR_PLD_ECU free-text interface lines → flow properties)', () => {
  const parse = (line: string) => {
    expect(typeof interfaceLines.parseInterfaceFeatureLine).toBe('function');
    return interfaceLines.parseInterfaceFeatureLine(line);
  };

  it.each([
    ['in rx : TorqueRequest', { direction: 'in', name: 'rx', typeName: 'TorqueRequest' }],
    ['out value : AnalogSignal', { direction: 'out', name: 'value', typeName: 'AnalogSignal' }],
    ['inout diag : DiagRequest', { direction: 'inout', name: 'diag', typeName: 'DiagRequest' }],
    ['  out   tx:EngineStatus  ', { direction: 'out', name: 'tx', typeName: 'EngineStatus' }],
  ])('accepts %j', (line, expected) => {
    expect(parse(line)).toEqual(expected);
  });

  it.each([
    'in port KL30 : ~PowerPort  (X1-5, X1-6)',
    'port can : ~CAN_Port  (X1-1 H, X1-2 L)',
    'port kLine : KLinePort  (X1-13)',
    'in port analog : ~AnalogPort[8]',
    'in ckp : ~VRSensorPort',
    'rx : TorqueRequest',
    'in rx',
    'in rx : ',
    'sideways rx : TorqueRequest',
    '',
  ])('rejects %j (not a flow property line)', line => {
    expect(parse(line)).toBeNull();
  });
});

// ===========================================================================
// W6 (j) double-click on a Block without an IBD
// ===========================================================================

describe('W6j double-click on a Block without an IBD opens its Specification, never creates a diagram (Cameo)', () => {
  // System { left: Component, right: Component }, Component (no IBD), Leaf (no IBD), Owned (one IBD), Multi (two IBDs)
  function model(): SysmlGatewayState {
    const s = createSysmlGatewayState();
    for (const id of ['System', 'Component', 'Leaf', 'Owned', 'Multi']) addBlock(s, id);
    mustProperty(s, 'System', 'left', 'part', 'Component');
    mustProperty(s, 'System', 'right', 'part', 'Component');
    mustProperty(s, 'System', 'owned', 'part', 'Owned');
    for (const blockId of ['System', 'Owned', 'Multi', 'Multi']) {
      const plan = drill.planBlockIbd(s.repository, (s.diagramPresentations ?? {}) as Parameters<typeof drill.planBlockIbd>[1], blockId);
      if (!plan.ok) throw new Error(plan.reason);
      ok(s, plan.command);
    }
    return s;
  }
  const decide = (s: SysmlGatewayState, request: Parameters<typeof drill.resolveSymbolDrillDown>[1]) =>
    drill.resolveSymbolDrillDown(s.repository, request) as unknown as Loose;

  it('a BDD Block without an IBD → { kind: openSpecification, elementId: blockId }', () => {
    const s = model();
    expect(decide(s, { diagramKind: 'bdd', symbolId: 'Leaf' })).toEqual({ kind: 'openSpecification', elementId: 'Leaf' });
  });

  it('a Block on a Requirements diagram without an IBD → openSpecification', () => {
    const s = model();
    expect(decide(s, { diagramKind: 'requirements', symbolId: 'Component' })).toEqual({ kind: 'openSpecification', elementId: 'Component' });
  });

  it('an IBD part whose type has no IBD → openSpecification of the part symbol', () => {
    const s = model();
    expect(decide(s, { diagramKind: 'ibd', symbolId: 'left', contextElementId: 'System' })).toEqual({ kind: 'openSpecification', elementId: 'left' });
  });

  it('no decision ever asks to create an IBD', () => {
    const s = model();
    const requests: Array<Parameters<typeof drill.resolveSymbolDrillDown>[1]> = [
      { diagramKind: 'bdd', symbolId: 'Leaf' }, { diagramKind: 'bdd', symbolId: 'Component' },
      { diagramKind: 'requirements', symbolId: 'Leaf' }, { diagramKind: 'ibd', symbolId: 'right', contextElementId: 'System' },
    ];
    for (const request of requests) expect(decide(s, request).kind, request.symbolId).not.toBe('createIbd');
  });

  it('a Block with one IBD still opens it; with several, the chooser is offered', () => {
    const s = model();
    const ownedIbd = Object.values(s.repository.diagrams).find(d => d.diagramKind === 'ibd' && d.ownerId === 'Owned')!.id;
    expect(decide(s, { diagramKind: 'bdd', symbolId: 'Owned' })).toEqual({ kind: 'open', diagramId: ownedIbd });
    expect(decide(s, { diagramKind: 'ibd', symbolId: 'owned', contextElementId: 'System' })).toEqual({ kind: 'open', diagramId: ownedIbd });
    const multi = decide(s, { diagramKind: 'bdd', symbolId: 'Multi' });
    expect(multi.kind).toBe('choose');
    expect(multi.diagramIds).toHaveLength(2);
  });

  it('explicit IBD creation stays available: planBlockIbd, and the tree\'s New Diagram menu offers an IBD on a Block', () => {
    const s = model();
    const plan = drill.planBlockIbd(s.repository, (s.diagramPresentations ?? {}) as Parameters<typeof drill.planBlockIbd>[1], 'Leaf');
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      ok(s, plan.command);
      expect(s.repository.diagrams[plan.diagramId]).toMatchObject({ diagramKind: 'ibd', ownerId: 'Leaf', contextElementId: 'Leaf' });
    }
    expect(capabilities.diagramKindsFor(s.repository, 'Leaf')).toContain('ibd');
  });
});
