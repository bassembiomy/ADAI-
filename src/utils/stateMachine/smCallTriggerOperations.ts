import { blockOperations, operationName } from '../../engine/sysml/interaction';
import type { BlockDefinition, SysmlRepository } from '../../engine/sysml/model';

/**
 * Call trigger operations (Cameo / SysML 1.6: CallEvent.operation is an Operation of the context classifier).
 * An Operation has no id in ADIA: its signature text on the Block is its id.
 * See docs/superpowers/plans/2026-12-13-sm-event-triggers.md section 9.
 */

export interface CallTriggerContext {
  blockId: string;
  blockName: string;
  operations: string[];
}

export type CallTriggerOperationResolution =
  | { status: 'exact'; signature: string }
  | { status: 'by-name'; signature: string }
  | { status: 'unknown' };

const contextOf = (repo: SysmlRepository, block: BlockDefinition): CallTriggerContext => ({
  blockId: block.id,
  blockName: block.name,
  operations: blockOperations(repo, block),
});

const owningBlock = (repo: SysmlRepository, machineId: string | undefined): BlockDefinition | undefined => {
  if (machineId === undefined) return undefined;
  const machine = repo.definitions[machineId];
  if (machine?.kind !== 'stateMachine') return undefined;
  const owner = machine.ownerId === undefined ? undefined : repo.definitions[machine.ownerId];
  return owner?.kind === 'block' ? owner : undefined;
};

/** The Block that owns the state machine whose diagram is open, with its operations (inherited included). */
export const resolveCallTriggerContext = (
  repo: SysmlRepository,
  stateMachineDiagramId?: string,
): CallTriggerContext | undefined => {
  const diagram = stateMachineDiagramId === undefined ? undefined : repo.diagrams[stateMachineDiagramId];
  if (diagram !== undefined) {
    const block = owningBlock(repo, diagram.contextElementId ?? diagram.ownerId);
    if (block !== undefined) return contextOf(repo, block);
  }
  const owners = new Map<string, BlockDefinition>();
  for (const definition of Object.values(repo.definitions)) {
    if (definition.kind !== 'stateMachine') continue;
    const block = owningBlock(repo, definition.id);
    if (block !== undefined) owners.set(definition.id, block);
  }
  if (owners.size !== 1) return undefined;
  return contextOf(repo, [...owners.values()][0]);
};

/** Exact signature text first, then operation-name equality (legacy free-text names). */
export const resolveCallTriggerOperation = (
  operationId: string,
  operations: readonly string[],
): CallTriggerOperationResolution => {
  const text = operationId.trim();
  if (text.length === 0) return { status: 'unknown' };
  const exact = operations.find((operation) => operation === text);
  if (exact !== undefined) return { status: 'exact', signature: exact };
  const wanted = operationName(text);
  const byName = operations.find((operation) => operationName(operation) === wanted);
  return byName !== undefined ? { status: 'by-name', signature: byName } : { status: 'unknown' };
};
