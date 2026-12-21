/**
 * Acceptance (Opus, 2026-12-17) — round 2 of docs/superpowers/plans/2026-12-16-sysml-editor-cameo-alignment.md.
 *  - WP-F sequence diagrams (UML 2.5.1 §17.6 CombinedFragment / InteractionOperand, §17.12.10 ExecutionSpecification):
 *    an `alt` is an if/else with two operands; a message can be put into any operand, the `else` one included, and an
 *    empty operand has room on the canvas; an execution specification can be put on any lifeline at any height.
 *  - WP-G ports (SysML 1.6 §9.3.2.12, Cameo): any Block may own a ProxyPort; only its TYPE must be an InterfaceBlock.
 *    Cameo creates the port untyped (a validation warning until it is typed), so creation asks nothing.
 *  - WP-H Views (SysML 1.6 §7.3.2, Cameo / MagicGrid): a View can expose any model element (diagrams, nested ports
 *    and properties included), picked from the whole model tree, and a View or a Stakeholder generates its report.
 */
import { describe, expect, it } from 'vitest';
import { createEmptyRepository, type BlockDefinition, type InteractionDefinition, type SysmlRepository } from '../engine/sysml/model';
import { validateInteraction } from '../engine/sysml/interaction';
import { validateSysmlRepository } from '../engine/sysml/validation';
import { createSysmlGatewayState, executeSysmlCommand, type SysmlEditorCommand, type SysmlGatewayState } from './sysmlCommandGateway';
import { planOwnedPortCreation } from './sysmlOwnedFeatureCommands';
import {
  buildAddExecutionSpecificationCommand,
  buildAddFragmentCommand,
  buildAddInteractionMessageCommand,
  type InteractionCommandPlan,
} from './sysmlInteractionCommands';
import { buildSequenceDiagramView, executionAnchorsAtY, operandAtPoint } from '../features/sysml/sequenceDiagramView';



// ---------------------------------------------------------------------------------------------------------------------
// WP-F sequence diagrams
// ---------------------------------------------------------------------------------------------------------------------
const DIAGRAM = 'sd';
const INTERACTION = 'int';

function sequenceRepo(): SysmlRepository {
  const r = createEmptyRepository();
  r.definitions.Vehicle = { id: 'Vehicle', kind: 'block', name: 'Vehicle', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false, properties: [], ports: [], operations: ['start()'], constraints: [] };
  r.definitions[INTERACTION] = {
    id: INTERACTION, kind: 'interaction', name: 'Start', namespace: [], ownerId: 'model',
    lifelines: [{ id: 'a', name: 'driver' }, { id: 'b', name: 'car', representsId: 'Vehicle' }, { id: 'c', name: 'logger' }],
    messages: [
      { id: 'm1', name: 'start', sort: 'asynchCall', sourceLifelineId: 'a', targetLifelineId: 'b', order: 1 },
      { id: 'm2', name: 'ok', sort: 'asynchCall', sourceLifelineId: 'b', targetLifelineId: 'a', order: 2 },
      { id: 'm3', name: 'tick', sort: 'asynchCall', sourceLifelineId: 'b', targetLifelineId: 'b', order: 3 },
    ],
    fragments: [],
  } as InteractionDefinition;
  r.diagrams[DIAGRAM] = { id: DIAGRAM, kind: 'diagram', name: 'Start', namespace: [], ownerId: INTERACTION, contextElementId: INTERACTION, diagramKind: 'sequence' };
  return r;
}

interface SeqCtx { state: SysmlGatewayState }
function apply(ctx: SeqCtx, plan: InteractionCommandPlan) {
  expect(plan.ok, plan.ok ? '' : JSON.stringify(plan.diagnostics)).toBe(true);
  if (!plan.ok) throw new Error('plan refused');
  const result = executeSysmlCommand(ctx.state, plan.command);
  expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
  ctx.state = { ...ctx.state, ...result } as SysmlGatewayState;
  return plan;
}
const interactionOf = (ctx: SeqCtx) => ctx.state.repository.definitions[INTERACTION] as InteractionDefinition;
const seqErrors = (ctx: SeqCtx) => validateInteraction(ctx.state.repository, interactionOf(ctx)).filter(d => d.severity === 'error').map(d => d.code);

function altAroundFirstTwo(ctx: SeqCtx): string {
  const plan = apply(ctx, buildAddFragmentCommand(ctx.state.repository, { interactionId: INTERACTION, operator: 'alt', messageIds: ['m1', 'm2'], coveredLifelineIds: ['a', 'b'] } as any));
  return plan.ok ? plan.createdIds[0] : '';
}

describe('WP-F1 an alt fragment is an if/else', () => {
  it('a new alt has two operands, the second guarded [else]; the messages framed go to the first', () => {
    const ctx: SeqCtx = { state: createSysmlGatewayState(sequenceRepo()) };
    const id = altAroundFirstTwo(ctx);
    const fragment = interactionOf(ctx).fragments.find(f => f.id === id)!;
    expect(fragment.operands).toHaveLength(2);
    expect(fragment.operands[0].messageIds).toEqual(['m1', 'm2']);
    expect(fragment.operands[1]).toMatchObject({ guard: 'else', messageIds: [] });
    expect(seqErrors(ctx)).toEqual([]);
  });

  it('an empty else operand has room on the canvas, and the message after the frame is below it', () => {
    const ctx: SeqCtx = { state: createSysmlGatewayState(sequenceRepo()) };
    const id = altAroundFirstTwo(ctx);
    const view = buildSequenceDiagramView(ctx.state.repository, DIAGRAM);
    const frame = view.fragments.find(f => f.id === id)!;
    const elseBand = frame.operands[1];
    expect(elseBand.guardLabel).toBe('[else]');
    expect(elseBand.bottom - elseBand.top).toBeGreaterThanOrEqual(40);
    const m3 = view.messages.find(m => m.id === 'm3')!;
    expect(frame.bounds.y + frame.bounds.height).toBeLessThan(m3.y);
  });

  it('a point inside the else band resolves to that operand; a point outside any frame to nothing', () => {
    const ctx: SeqCtx = { state: createSysmlGatewayState(sequenceRepo()) };
    const id = altAroundFirstTwo(ctx);
    const view = buildSequenceDiagramView(ctx.state.repository, DIAGRAM);
    const frame = view.fragments.find(f => f.id === id)!;
    const x = frame.bounds.x + frame.bounds.width / 2;
    const elseBand = frame.operands[1];
    expect(operandAtPoint(view, x, (elseBand.top + elseBand.bottom) / 2)).toEqual({ fragmentId: id, operandIndex: 1 });
    expect(operandAtPoint(view, x, (frame.operands[0].top + frame.operands[0].bottom) / 2)).toEqual({ fragmentId: id, operandIndex: 0 });
    const m3 = view.messages.find(m => m.id === 'm3')!;
    expect(operandAtPoint(view, x, m3.y)).toBeUndefined();
  });

  it('a message added into the else operand joins it, is drawn inside its band, and the model stays valid', () => {
    const ctx: SeqCtx = { state: createSysmlGatewayState(sequenceRepo()) };
    const id = altAroundFirstTwo(ctx);
    const plan = apply(ctx, buildAddInteractionMessageCommand(ctx.state.repository, {
      interactionId: INTERACTION, sort: 'asynchCall', name: 'refuse', sourceLifelineId: 'b', targetLifelineId: 'a', intoFragmentId: id, intoOperandIndex: 1,
    }));
    const messageId = plan.ok ? plan.createdIds[0] : '';
    const fragment = interactionOf(ctx).fragments.find(f => f.id === id)!;
    expect(fragment.operands[1].messageIds).toEqual([messageId]);
    expect(fragment.operands[0].messageIds).toEqual(['m1', 'm2']);
    expect(seqErrors(ctx)).toEqual([]);
    const view = buildSequenceDiagramView(ctx.state.repository, DIAGRAM);
    const band = view.fragments.find(f => f.id === id)!.operands[1];
    const y = view.messages.find(m => m.id === messageId)!.y;
    expect(y).toBeGreaterThan(band.top);
    expect(y).toBeLessThan(band.bottom);
    // In order: after the then-branch, before the message that follows the frame.
    expect(view.messages.map(m => m.id)).toEqual(['m1', 'm2', messageId, 'm3']);
  });
});

describe('WP-F2 an execution specification can go on any lifeline at any height', () => {
  it('a bar on a lifeline no message touches, between two messages of other lifelines, is valid and drawn there', () => {
    const ctx: SeqCtx = { state: createSysmlGatewayState(sequenceRepo()) };
    const plan = apply(ctx, buildAddExecutionSpecificationCommand(ctx.state.repository, { interactionId: INTERACTION, lifelineId: 'c', startMessageId: 'm1', finishMessageId: 'm3', name: 'log' }));
    expect(seqErrors(ctx)).toEqual([]);
    const view = buildSequenceDiagramView(ctx.state.repository, DIAGRAM);
    const bar = view.activations.find(entry => plan.ok && entry.executionSpecificationId === plan.createdIds[0])!;
    const y = (id: string) => view.messages.find(m => m.id === id)!.y;
    expect(bar.lifelineId).toBe('c');
    expect(bar.label).toBe('log');
    expect(bar.bounds.y).toBeCloseTo(y('m1'), 0);
    expect(bar.bounds.y + bar.bounds.height).toBeCloseTo(y('m3'), 0);
  });

  it('a bar may start before the first message (no start message) and on an interaction with no messages', () => {
    const repo = sequenceRepo();
    const ctx: SeqCtx = { state: createSysmlGatewayState(repo) };
    apply(ctx, buildAddExecutionSpecificationCommand(ctx.state.repository, { interactionId: INTERACTION, lifelineId: 'c', finishMessageId: 'm2' } as any));
    expect(seqErrors(ctx)).toEqual([]);

    const empty = sequenceRepo();
    (empty.definitions[INTERACTION] as InteractionDefinition).messages = [];
    const emptyCtx: SeqCtx = { state: createSysmlGatewayState(empty) };
    const plan = apply(emptyCtx, buildAddExecutionSpecificationCommand(emptyCtx.state.repository, { interactionId: INTERACTION, lifelineId: 'a' } as any));
    expect(seqErrors(emptyCtx)).toEqual([]);
    const bar = buildSequenceDiagramView(emptyCtx.state.repository, DIAGRAM).activations.find(entry => plan.ok && entry.executionSpecificationId === plan.createdIds[0]);
    expect(bar?.lifelineId).toBe('a');
    expect(bar!.bounds.height).toBeGreaterThan(0);
  });

  it('the finish still has to come after the start', () => {
    const plan = buildAddExecutionSpecificationCommand(sequenceRepo(), { interactionId: INTERACTION, lifelineId: 'c', startMessageId: 'm3', finishMessageId: 'm1' });
    expect(plan.ok).toBe(false);
  });

  it('a click height maps to the message above (start) and the one below (finish), whatever lifeline they touch', () => {
    const view = buildSequenceDiagramView(sequenceRepo(), DIAGRAM);
    const y = (id: string) => view.messages.find(m => m.id === id)!.y;
    expect(executionAnchorsAtY(view, (y('m1') + y('m2')) / 2)).toEqual({ startMessageId: 'm1', finishMessageId: 'm2' });
    expect(executionAnchorsAtY(view, y('m1') - 20)).toEqual({ finishMessageId: 'm1' });
    expect(executionAnchorsAtY(view, y('m3') + 40)).toEqual({ startMessageId: 'm3' });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// WP-G ports
// ---------------------------------------------------------------------------------------------------------------------
const one = { lower: 1, upper: 1 as const, ordered: false, unique: true };
const block = (id: string, extra: Partial<BlockDefinition> = {}): BlockDefinition => ({
  id, name: id, namespace: ['model'], ownerId: 'model', kind: 'block', isAbstract: false, isLeaf: false,
  supertypeIds: [], properties: [], ports: [], operations: [], constraints: [], ...extra,
});
function portRepo(): SysmlRepository {
  const repo = createEmptyRepository();
  repo.definitions.Vehicle = block('Vehicle');
  repo.definitions.Engine = block('Engine');
  repo.definitions.CanIf = { id: 'CanIf', name: 'CanIf', namespace: ['model'], ownerId: 'model', kind: 'interface', features: [], properties: [] };
  return repo;
}
interface Ctx { state: SysmlGatewayState }
function run(ctx: Ctx, command: SysmlEditorCommand) {
  const result = executeSysmlCommand(ctx.state, command);
  if (result.committed) ctx.state = { ...ctx.state, ...result } as SysmlGatewayState;
  return result;
}
const codes = (result: { diagnostics: Array<{ code: string }> }) => result.diagnostics.map(d => d.code);

describe('WP-G a ProxyPort is created at once, untyped, like Cameo', () => {
  it.each(['Vehicle', 'CanIf'])('an untyped ProxyPort on %s commits; validation only warns until it is typed', owner => {
    const ctx: Ctx = { state: createSysmlGatewayState(portRepo()) };
    const result = run(ctx, { type: 'createOwnedPort', ownerBlockId: owner, portKind: 'proxyPort', name: 'p' });
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
    const port = ((ctx.state.repository.definitions[owner] as any).ports as any[]).find(p => p.name === 'p');
    expect(port).toMatchObject({ portKind: 'proxyPort' });
    expect(port.typeId).toBeFalsy();
    const found = validateSysmlRepository(ctx.state.repository).diagnostics.filter(d => d.code === 'PROXY_PORT_TYPE_REQUIRED');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every(d => d.severity === 'warning')).toBe(true);
  });

  it('the panel / canvas plan for an untyped ProxyPort is a command, not a type-selection dialog', () => {
    const plan = planOwnedPortCreation(portRepo(), { ownerBlockId: 'Vehicle', portKind: 'proxyPort' });
    expect(plan.outcome).toBe('command');
  });

  it('typing it later by an InterfaceBlock clears the warning; typing it by a plain Block is refused', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(portRepo()) };
    run(ctx, { type: 'createOwnedPort', ownerBlockId: 'Vehicle', portKind: 'proxyPort', name: 'p' });
    const port = (ctx.state.repository.definitions.Vehicle as BlockDefinition).ports[0];
    const wrong = run(ctx, { type: 'updateElement', elementId: port.id, patch: { typeId: 'Engine' } });
    expect(wrong.committed).toBe(false);
    expect(codes(wrong)).toContain('INVALID_PROXY_PORT_TYPE');
    expect(run(ctx, { type: 'updateElement', elementId: port.id, patch: { typeId: 'CanIf' } }).committed).toBe(true);
    expect(validateSysmlRepository(ctx.state.repository).diagnostics.filter(d => d.code === 'PROXY_PORT_TYPE_REQUIRED')).toEqual([]);
  });

  it('the real errors stay errors: a FullPort on an InterfaceBlock, a ProxyPort typed by a Block', () => {
    expect(codes(run({ state: createSysmlGatewayState(portRepo()) }, { type: 'createOwnedPort', ownerBlockId: 'CanIf', portKind: 'fullPort', typeId: 'Engine', name: 'f' }))).toContain('PORT_KIND_NOT_ALLOWED_ON_INTERFACE_BLOCK');
    expect(codes(run({ state: createSysmlGatewayState(portRepo()) }, { type: 'createOwnedPort', ownerBlockId: 'Vehicle', portKind: 'proxyPort', typeId: 'Engine', name: 'p' }))).toContain('INVALID_PROXY_PORT_TYPE');
  });
});

