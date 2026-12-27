import type { ConnectorUsage } from '../../engine/sysml/model';
import type { IbdEndpointSpec } from '../../services/sysmlIbdConnectorCommands';

export type IbdConnectorToolId = 'connector' | 'bindingConnector';

/**
 * The connector tools of the IBD palette (SysML 1.6 §8.3.2.2 / §8.3.2.3; Cameo palette "Connector" and "Binding
 * Connector"). A tool without `kind` lets the planner choose between assembly and delegation from the ends.
 */
export const IBD_CONNECTOR_TOOLS: ReadonlyArray<{ id: IbdConnectorToolId; label: string; kind?: ConnectorUsage['kind'] }> = [
  { id: 'connector', label: 'Connect' },
  { id: 'bindingConnector', label: 'Binding Connector', kind: 'binding' },
];

/**
 * The connector kind the picked tool creates between two ends: the Binding tool always makes a binding; the Connect
 * tool makes one only between two value properties (a connector never joins them otherwise), else the planner's
 * assembly / delegation default applies (undefined).
 */
export function ibdConnectorKindFor(
  toolId: IbdConnectorToolId | string,
  source: IbdEndpointSpec,
  target: IbdEndpointSpec,
): ConnectorUsage['kind'] | undefined {
  if (toolId === 'bindingConnector') return 'binding';
  if (source.propertyId && target.propertyId) return 'binding';
  return undefined;
}
