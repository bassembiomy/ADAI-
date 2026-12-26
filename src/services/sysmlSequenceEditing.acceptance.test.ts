/**
 * Acceptance (Opus, 2026-12-16) — WP-D: sequence diagram editing (UML 2.5.1 §17 / SysML 1.6 Clause 12, Cameo practice).
 *  - D1 a combined fragment (loop/opt/alt/…) can be drawn as a frame, empty or around messages, anywhere in the order;
 *  - D2 an execution specification is a model element: named, shown, re-anchored, created with each synchronous call;
 *  - D3 messages (self messages included) can be placed lower than their slot: per-diagram vertical offsets.
 */
import { describe, expect, it } from 'vitest';
import { createEmptyRepository, type InteractionDefinition, type SysmlRepository } from '../engine/sysml/model';
import { validateInteraction } from '../engine/sysml/interaction';
import { createSysmlGatewayState, executeSysmlCommand, type SysmlGatewayState } from './sysmlCommandGateway';
import {
  buildAddExecutionSpecificationCommand,
  buildAddFragmentCommand,
  buildAddInteractionMessageCommand,
  buildRenameInteractionElementCommand,
  buildUpdateExecutionSpecificationCommand,
  type InteractionCommandPlan,
} from './sysmlInteractionCommands';
import { buildSequenceDiagramView, messageY, selectFragmentRegion } from '../features/sysml/sequenceDiagramView';

const DIAGRAM = 'sd';
const INTERACTION = 'int';

function repo(): SysmlRepository {
  const r = createEmptyRepository();
  r.definitions.Vehicle = { id: 'Vehicle', kind: 'block', name: 'Vehicle', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false, properties: [], ports: [], operations: ['start()'], constraints: [] };
  r.definitions.Driver = { id: 'Driver', kind: 'block', name: 'Driver', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false, properties: [], ports: [], operations: [], constraints: [] };
  r.definitions[INTERACTION] = {
    id: INTERACTION, kind: 'interaction', name: 'Start', namespace: [], ownerId: 'model',
    lifelines: [{ id: 'a', name: 'driver', representsId: 'Driver' }, { id: 'b', name: 'car', representsId: 'Vehicle' }],
    messages: [
      { id: 'm1', name: '', sort: 'synchCall', sourceLifelineId: 'a', targetLifelineId: 'b', order: 1, signatureId: 'start()' },
      { id: 'm2', name: 'ok', sort: 'reply', sourceLifelineId: 'b', targetLifelineId: 'a', order: 2 },
      { id: 'm3', name: 'tick', sort: 'asynchCall', sourceLifelineId: 'b', targetLifelineId: 'b', order: 3 },
    ],
    fragments: [],
  } as InteractionDefinition;
  r.diagrams[DIAGRAM] = { id: DIAGRAM, kind: 'diagram', name: 'Start', namespace: [], ownerId: INTERACTION, contextElementId: INTERACTION, diagramKind: 'sequence' };
  return r;
}

interface Ctx { state: SysmlGatewayState }
const ctxOf = (r = repo()): Ctx => ({ state: createSysmlGatewayState(r) });
function apply(ctx: Ctx, plan: InteractionCommandPlan) {
  expect(plan.ok, plan.ok ? "" : JSON.stringify(plan.diagnostics)).toBe(true);
  if (!plan.ok) throw new Error("plan refused");
  const result = executeSysmlCommand(ctx.state, plan.command);
  expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
  ctx.state = { ...ctx.state, ...result } as SysmlGatewayState;
  return plan;
}
const interaction = (ctx: Ctx) => ctx.state.repository.definitions[INTERACTION] as InteractionDefinition;
const errors = (ctx: Ctx) => validateInteraction(ctx.state.repository, interaction(ctx)).filter(d => d.severity === 'error').map(d => d.code);

describe('WP-D1 combined fragments can be drawn', () => {
  it.each(['loop', 'opt', 'alt'] as const)('an empty %s frame over chosen lifelines, anchored after a message, is valid', operator => {
    const ctx = ctxOf();
    const plan = apply(ctx, buildAddFragmentCommand(ctx.state.repository, {
      interactionId: INTERACTION, operator, messageIds: [], coveredLifelineIds: ['a', 'b'], afterMessageId: 'm2',
    } as any));
    const fragment = interaction(ctx).fragments.find(f => plan.ok && f.id === plan.createdIds[0])!;
    expect(fragment).toMatchObject({ operator, coveredLifelineIds: ['a', 'b'], afterMessageId: 'm2' });
    expect(errors(ctx)).toEqual([]);
    const view = buildSequenceDiagramView(ctx.state.repository, DIAGRAM);
    const frame = view.fragments.find(f => f.id === fragment.id)!;
    const y = (id: string) => view.messages.find(m => m.id === id)!.y;
    // The frame sits between the anchor message and the next one, which moves down to make room.
    expect(frame.bounds.y).toBeGreaterThan(y('m2'));
    expect(frame.bounds.y + frame.bounds.height).toBeLessThan(y('m3'));
    expect(frame.bounds.height).toBeGreaterThan(20);
  });

  it('an empty frame needs at least one covered lifeline', () => {
    const plan = buildAddFragmentCommand(repo(), { interactionId: INTERACTION, operator: 'loop', messageIds: [], coveredLifelineIds: [] } as any);
    expect(plan.ok).toBe(false);
  });

  it('a message added into an empty frame joins its first operand', () => {
    const ctx = ctxOf();
    const frag = apply(ctx, buildAddFragmentCommand(ctx.state.repository, {
      interactionId: INTERACTION, operator: 'loop', messageIds: [], coveredLifelineIds: ['a', 'b'], afterMessageId: 'm2',
    } as any));
    const fragmentId = frag.ok ? frag.createdIds[0] : '';
    const added = apply(ctx, buildAddInteractionMessageCommand(ctx.state.repository, {
      interactionId: INTERACTION, sort: 'asynchCall', sourceLifelineId: 'a', targetLifelineId: 'b', name: 'poll', intoFragmentId: fragmentId,
    } as any));
    const messageId = added.ok ? added.createdIds[0] : '';
    const fragment = interaction(ctx).fragments.find(f => f.id === fragmentId)!;
    expect(fragment.operands[0].messageIds).toEqual([messageId]);
    const ordered = [...interaction(ctx).messages].sort((x, y) => x.order - y.order).map(m => m.id);
    expect(ordered.indexOf(messageId)).toBe(ordered.indexOf('m2') + 1);
    expect(errors(ctx)).toEqual([]);
  });

  it('selectFragmentRegion turns a dragged rectangle into the messages and lifelines it encloses', () => {
    const view = buildSequenceDiagramView(repo(), DIAGRAM);
    const [a, b] = view.lifelines;
    const around = selectFragmentRegion(view, { x: a.centerX - 30, y: messageY(0) - 20, width: b.centerX - a.centerX + 60, height: messageY(1) - messageY(0) + 40 });
    expect(around).toMatchObject({ messageIds: ['m1', 'm2'], coveredLifelineIds: ['a', 'b'] });
    const empty = selectFragmentRegion(view, { x: a.centerX - 30, y: messageY(2) + 30, width: 60, height: 40 });
    expect(empty).toMatchObject({ messageIds: [], coveredLifelineIds: ['a'], afterMessageId: 'm3' });
  });
});

describe('WP-D2 execution specifications are named model elements', () => {
  it('a synchronous call added with its reply also creates an execution specification on the receiver', () => {
    const ctx = ctxOf();
    const plan = apply(ctx, buildAddInteractionMessageCommand(ctx.state.repository, {
      interactionId: INTERACTION, sort: 'synchCall', sourceLifelineId: 'a', targetLifelineId: 'b', signatureId: 'start()', withReply: true,
    }));
    const callId = plan.ok ? plan.createdIds[0] : '';
    const specs = interaction(ctx).executionSpecifications ?? [];
    expect(specs).toHaveLength(1);
    expect(specs[0]).toMatchObject({ lifelineId: 'b', startMessageId: callId });
    expect(specs[0].finishMessageId).toBeTruthy();
  });

  it('a named execution specification is drawn once, with its name, in place of the derived bar', () => {
    const ctx = ctxOf();
    const plan = apply(ctx, buildAddExecutionSpecificationCommand(ctx.state.repository, {
      interactionId: INTERACTION, lifelineId: 'b', startMessageId: 'm1', finishMessageId: 'm2', name: 'ignition',
    }));
    const specId = plan.ok ? plan.createdIds[0] : '';
    const view = buildSequenceDiagramView(ctx.state.repository, DIAGRAM);
    const bars = view.activations.filter(bar => bar.lifelineId === 'b' && bar.callId === 'm1');
    expect(bars).toHaveLength(1);
    expect(bars[0]).toMatchObject({ executionSpecificationId: specId, label: 'ignition' });

    apply(ctx, buildRenameInteractionElementCommand(ctx.state.repository, { interactionId: INTERACTION, elementId: specId, name: 'engine on' } as any));
    expect(buildSequenceDiagramView(ctx.state.repository, DIAGRAM).activations.find(bar => bar.executionSpecificationId === specId)!.label).toBe('engine on');
  });

  it('re-anchoring the finish to a later message on the same lifeline lengthens the bar; an earlier one is refused', () => {
    const ctx = ctxOf();
    const plan = apply(ctx, buildAddExecutionSpecificationCommand(ctx.state.repository, {
      interactionId: INTERACTION, lifelineId: 'b', startMessageId: 'm1', finishMessageId: 'm2',
    }));
    const specId = plan.ok ? plan.createdIds[0] : '';
    const before = buildSequenceDiagramView(ctx.state.repository, DIAGRAM).activations.find(bar => bar.executionSpecificationId === specId)!.bounds.height;
    apply(ctx, buildUpdateExecutionSpecificationCommand(ctx.state.repository, { interactionId: INTERACTION, executionSpecificationId: specId, finishMessageId: 'm3' }));
    const after = buildSequenceDiagramView(ctx.state.repository, DIAGRAM).activations.find(bar => bar.executionSpecificationId === specId)!.bounds.height;
    expect(after).toBeGreaterThan(before);
    const backwards = buildUpdateExecutionSpecificationCommand(ctx.state.repository, { interactionId: INTERACTION, executionSpecificationId: specId, startMessageId: 'm3', finishMessageId: 'm1' });
    expect(backwards.ok).toBe(false);
  });

  it('an execution specification may sit on a lifeline the start message does not touch (anchors are time positions, round 2 WP-F)', () => {
    const r = repo();
    (r.definitions[INTERACTION] as InteractionDefinition).lifelines.push({ id: 'c', name: 'other' });
    const plan = buildAddExecutionSpecificationCommand(r, { interactionId: INTERACTION, lifelineId: 'c', startMessageId: 'm1' });
    expect(plan.ok).toBe(true);
  });
});

describe('WP-D3 messages can be placed lower than their slot', () => {
  it('a per-diagram offset moves a message, and everything after it, down', () => {
    const plain = buildSequenceDiagramView(repo(), DIAGRAM);
    const moved = buildSequenceDiagramView(repo(), DIAGRAM, undefined, { messageOffsets: { m2: 80 } } as any);
    const y = (view: typeof plain, id: string) => view.messages.find(m => m.id === id)!.y;
    expect(y(moved, 'm1')).toBe(y(plain, 'm1'));
    expect(y(moved, 'm2')).toBe(y(plain, 'm2') + 80);
    expect(y(moved, 'm3')).toBe(y(plain, 'm3') + 80);
    // The self message keeps its loop shape and label next to it.
    const self = moved.messages.find(m => m.id === 'm3')!;
    expect(self.isSelf).toBe(true);
    expect(self.labelAt.y).toBeGreaterThan(y(plain, 'm3'));
    expect(self.text).toContain('tick');
  });
});
