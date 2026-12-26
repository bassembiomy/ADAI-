import type { SysmlRepository, SysmlRelationship } from '../engine/sysml/model';
import { conformRelationshipsOf } from '../engine/sysml/views';
import type { SysmlEditorCommand, SysmlMutationCommand } from './sysmlCommandGateway';

type BatchCommand = Extract<SysmlEditorCommand, { type: 'batch' }>;

function freshRelationshipId(repository: SysmlRepository, baseId: string, taken: Set<string>): string {
  let id = baseId;
  let suffix = 2;
  while (taken.has(id) || repository.relationships[id] || repository.definitions[id] || repository.requirements[id]) id = `${baseId}-${suffix++}`;
  taken.add(id);
  return id;
}

/** SysML 1.6 §7.3.2: the Viewpoint of a View is its single «conform»; setting it replaces the old one (one undo step). */
export function buildSetViewViewpointCommand(repository: SysmlRepository, viewId: string, viewpointId: string | null): BatchCommand {
  const commands: SysmlMutationCommand[] = [];
  const existing = conformRelationshipsOf(repository, viewId);
  let keep = false;
  for (const relationship of existing) {
    if (viewpointId && !keep && relationship.targetId === viewpointId) { keep = true; continue; }
    commands.push({ type: 'deleteElements', elementIds: [relationship.id] });
  }
  if (viewpointId && !keep) {
    const relationship: SysmlRelationship = { id: freshRelationshipId(repository, `conform-${viewId}-${viewpointId}`, new Set()), kind: 'conform', sourceId: viewId, targetId: viewpointId };
    commands.push({ type: 'createElement', element: relationship });
  }
  return { type: 'batch', commands };
}

/** The «expose» relationships of a View are made to match `elementIds` exactly (one undo step). */
export function buildSetViewExposesCommand(repository: SysmlRepository, viewId: string, elementIds: string[]): BatchCommand {
  const commands: SysmlMutationCommand[] = [];
  const wanted = new Set(elementIds);
  const have = new Set<string>();
  const taken = new Set<string>();
  const exposes = Object.values(repository.relationships)
    .filter(relationship => relationship.kind === 'expose' && relationship.sourceId === viewId)
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const relationship of exposes) {
    if (wanted.has(relationship.targetId) && !have.has(relationship.targetId)) have.add(relationship.targetId);
    else commands.push({ type: 'deleteElements', elementIds: [relationship.id] });
  }
  for (const id of elementIds) {
    if (have.has(id)) continue;
    have.add(id);
    const relationship: SysmlRelationship = { id: freshRelationshipId(repository, `expose-${viewId}-${id}`, taken), kind: 'expose', sourceId: viewId, targetId: id };
    commands.push({ type: 'createElement', element: relationship });
  }
  return { type: 'batch', commands };
}
