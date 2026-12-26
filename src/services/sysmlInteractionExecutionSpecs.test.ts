import { describe, expect, it } from 'vitest';
import { createEmptyRepository, type InteractionDefinition } from '../engine/sysml/model';
import { deserializeSysmlRepository, serializeRepository } from '../engine/sysml/persistence';
import { findInteractionElement, validateInteraction } from '../engine/sysml/interaction';
import { createSysmlGatewayState, executeSysmlCommand } from './sysmlCommandGateway';
import {
  buildAddExecutionSpecificationCommand, buildAddFragmentCommand, buildRemoveExecutionSpecificationCommand, buildRemoveInteractionMessageCommand,
  buildRemoveLifelineCommand, buildSetOperandMessagesCommand,
} from './sysmlInteractionCommands';

function seed() {
  const repo = createEmptyRepository();
  repo.definitions.int = {
    id: 'int', kind: 'interaction', name: 'Start', namespace: [], ownerId: 'model',
    lifelines: [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }],
    messages: [
      { id: 'm1', name: '', sort: 'asynchCall', sourceLifelineId: 'a', targetLifelineId: 'b', order: 1 },
      { id: 'm2', name: '', sort: 'asynchCall', sourceLifelineId: 'b', targetLifelineId: 'a', order: 2 },
      { id: 'm3', name: '', sort: 'asynchCall', sourceLifelineId: 'a', targetLifelineId: 'b', order: 3 },
    ],
    fragments: [],
  } as InteractionDefinition;
  return repo;
}
const run = (repo: ReturnType<typeof seed>, plan: ReturnType<typeof buildAddFragmentCommand>) => {
  expect(plan.ok).toBe(true);
  if (!plan.ok) throw new Error('refused');
  const result = executeSysmlCommand(createSysmlGatewayState(repo), plan.command);
  expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
  return { repo: result.repository as ReturnType<typeof seed>, createdIds: plan.createdIds };
};
const interactionOf = (repo: ReturnType<typeof seed>) => repo.definitions.int as InteractionDefinition;

describe('execution specifications and empty fragments persist and stay consistent', () => {
  it('survive a save / load round trip and are found as nested interaction elements', () => {
    let { repo, createdIds } = run(seed(), buildAddExecutionSpecificationCommand(seed(), { interactionId: 'int', lifelineId: 'b', startMessageId: 'm1', finishMessageId: 'm2', name: 'busy' }));
    const specId = createdIds[0];
    ({ repo } = run(repo, buildAddFragmentCommand(repo, { interactionId: 'int', operator: 'opt', messageIds: [], coveredLifelineIds: ['a'], afterMessageId: 'm2' })));
    const loaded = deserializeSysmlRepository(serializeRepository(repo));
    const interaction = loaded.definitions.int as InteractionDefinition;
    expect(interaction.executionSpecifications).toEqual([{ id: specId, name: 'busy', lifelineId: 'b', startMessageId: 'm1', finishMessageId: 'm2' }]);
    expect(interaction.fragments[0]).toMatchObject({ operator: 'opt', afterMessageId: 'm2' });
    expect(findInteractionElement(loaded, specId)).toMatchObject({ elementKind: 'executionSpecification', name: 'busy' });
    expect(validateInteraction(loaded, interaction).filter(d => d.severity === 'error')).toEqual([]);
  });

  it('deleting a message clears or removes the specifications anchored to it, and the lifeline removes its own', () => {
    const base = run(seed(), buildAddExecutionSpecificationCommand(seed(), { interactionId: 'int', lifelineId: 'b', startMessageId: 'm1', finishMessageId: 'm2' })).repo;
    const noFinish = run(base, buildRemoveInteractionMessageCommand(base, { interactionId: 'int', messageId: 'm2' })).repo;
    expect(interactionOf(noFinish).executionSpecifications![0].finishMessageId).toBeUndefined();
    const noStart = run(base, buildRemoveInteractionMessageCommand(base, { interactionId: 'int', messageId: 'm1' })).repo;
    expect(interactionOf(noStart).executionSpecifications).toEqual([]);
    const noLifeline = run(base, buildRemoveLifelineCommand(base, { interactionId: 'int', lifelineId: 'b' })).repo;
    expect(interactionOf(noLifeline).executionSpecifications).toEqual([]);
    const removed = run(base, buildRemoveExecutionSpecificationCommand(base, { interactionId: 'int', executionSpecificationId: interactionOf(base).executionSpecifications![0].id })).repo;
    expect(interactionOf(removed).executionSpecifications).toEqual([]);
  });

  it('an operand that is emptied keeps the frame where it was; deleting its messages does the same', () => {
    let { repo, createdIds } = run(seed(), buildAddFragmentCommand(seed(), { interactionId: 'int', operator: 'loop', messageIds: ['m2', 'm3'] }));
    const fragmentId = createdIds[0];
    ({ repo } = run(repo, buildSetOperandMessagesCommand(repo, { interactionId: 'int', fragmentId, operandIndex: 0, messageIds: [] })));
    expect(interactionOf(repo).fragments[0]).toMatchObject({ afterMessageId: 'm1' });
    let second = run(seed(), buildAddFragmentCommand(seed(), { interactionId: 'int', operator: 'loop', messageIds: ['m2'] })).repo;
    second = run(second, buildRemoveInteractionMessageCommand(second, { interactionId: 'int', messageId: 'm2' })).repo;
    expect(interactionOf(second).fragments[0]).toMatchObject({ afterMessageId: 'm1' });
    expect(interactionOf(second).fragments[0].operands[0].messageIds).toEqual([]);
  });

  it('a message offset can be stored on the sequence diagram and undone in one step', () => {
    const repo = seed();
    repo.diagrams.sd = { id: 'sd', kind: 'diagram', name: 'Start', namespace: [], ownerId: 'int', contextElementId: 'int', diagramKind: 'sequence' };
    const state = createSysmlGatewayState(repo);
    const stored = executeSysmlCommand(state, { type: 'updatePresentation', diagramId: 'sd', elementId: 'm2', presentation: { y: 40 } });
    expect(stored.committed, JSON.stringify(stored.diagnostics)).toBe(true);
    expect(stored.diagramPresentations['sd'].presentations.m2.bounds.y).toBe(40);
    const refused = executeSysmlCommand(state, { type: 'updatePresentation', diagramId: 'sd', elementId: 'nope', presentation: { y: 40 } });
    expect(refused.committed).toBe(false);
    const undone = executeSysmlCommand({ ...state, ...stored } as typeof state, { type: 'undo' });
    expect(undone.diagramPresentations['sd']?.presentations?.m2?.bounds?.y).toBeUndefined();
  });
});
