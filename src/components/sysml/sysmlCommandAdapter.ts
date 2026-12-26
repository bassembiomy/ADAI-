import type { SysmlCommand } from '../../engine/sysml/commands/types';
import type { SysmlEditorCommand } from '../../services/sysmlCommandGateway';

// The inspector reads a V4 view of the repository (migrateV3ToV4), which
// names the root package 'pkg-root'; the gateway it writes to calls it 'model'.
const V4_ROOT_ID = 'pkg-root';
const GATEWAY_ROOT_ID = 'model';
export const toGatewayId = (id: string) => (id === V4_ROOT_ID ? GATEWAY_ROOT_ID : id);

function toGatewayPatch(patch: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries((patch ?? {}) as Record<string, unknown>)
      .map(([key, value]) => [key, typeof value === 'string' ? toGatewayId(value) : value]),
  );
}

/**
 * Adapts domain SysmlCommand objects (emitted by SysmlPropertyPanel and inspectorSchema)
 * to canonical gateway SysmlEditorCommand objects (dispatched by handleExecuteSysmlCommand).
 */
export function sysmlCommandToEditorCommand(cmd: SysmlCommand): SysmlEditorCommand | null {
  switch (cmd.type) {
    case 'UpdateElement':
      return {
        type: 'updateElement',
        elementId: toGatewayId(cmd.elementId),
        patch: toGatewayPatch(cmd.patch),
        coalesceKey: `update-element-${cmd.elementId}`,
      };
    case 'RenameElement':
      return {
        type: 'updateElement',
        elementId: toGatewayId(cmd.elementId),
        patch: { name: cmd.newName },
        coalesceKey: `rename-element-${cmd.elementId}`,
      };
    case 'MoveElement':
      return {
        type: 'moveElements',
        elementIds: [toGatewayId(cmd.elementId)],
        targetOwnerId: toGatewayId(cmd.newOwnerId || GATEWAY_ROOT_ID),
      };
    case 'ConvertElementKind':
      return {
        type: 'convertDefinitionKind',
        elementId: toGatewayId(cmd.elementId),
        targetKind: cmd.targetMetaclass === 'InterfaceBlock' ? 'interface' : 'block',
      };
    case 'SetViewViewpoint':
      return { type: 'setViewViewpoint', viewId: cmd.viewId, viewpointId: cmd.viewpointId ? toGatewayId(cmd.viewpointId) : null };
    case 'SetViewExposes':
      return { type: 'setViewExposes', viewId: cmd.viewId, elementIds: cmd.elementIds.map(toGatewayId) };
    case 'DeleteElement':
      return {
        type: 'deleteElements',
        elementIds: [toGatewayId(cmd.elementId)],
      };
    case 'UpdateRelationship':
      return {
        type: 'updateElement',
        elementId: toGatewayId(cmd.relationshipId),
        patch: toGatewayPatch(cmd.patch),
        coalesceKey: `update-relationship-${cmd.relationshipId}`,
      };
    case 'DeleteRelationship':
      return {
        type: 'deleteElements',
        elementIds: [toGatewayId(cmd.relationshipId)],
      };
    case 'CreateElement':
      return {
        type: 'createElement',
        element: cmd.element as any,
      };
    default:
      return null;
  }
}
