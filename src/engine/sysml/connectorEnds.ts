import type { ConnectorUsage, PortDefinition, PropertyDefinition, SysmlRepository } from './model';
import type { SysmlDiagnostic } from './validation';
import { effectiveSupertypeIds } from './services/supertypes';
import { typesBindable } from './parametric';

/**
 * Path-based connector ends (OMG SysML 1.6 §8.3.2.2 «nestedConnectorEnd»).
 *
 * A connector end is identified by a property path starting under the context
 * Block, for example `['vehicle.engine', 'engine.crankshaft']`, plus an optional
 * port id on the type of the last property:
 *  - `path: []` + `portId`  -> a port on the context Block itself (boundary port)
 *  - `path: [...]`          -> the part the path leads to (part end)
 *  - `path: [...]` + `portId` -> a port of that part
 *
 * This is an additional, accepted representation next to the usage-id ends that
 * `ConnectorUsage.sourcePortId/targetPortId` carry today; nothing here changes
 * how usage-id ends are stored or validated.
 */
export interface ConnectorEnd {
  path: string[];
  portId?: string;
  /**
   * The end's role is a value property (SysML 1.6 §8.3.2.3, UML 2.5.1 §11.8 ConnectableElement): a value property of
   * the context Block (`path: []`) or of the type of the last path part, inherited ones included.
   * Mutually exclusive with `portId`.
   */
  propertyId?: string;
}

export type ConnectorSide = 'source' | 'target';

export function isConnectorEnd(value: unknown): value is ConnectorEnd {
  return typeof value === 'object' && value !== null && Array.isArray((value as ConnectorEnd).path);
}

/** The path-based end of a connector side, or undefined for usage-id (and parametric) ends. */
export function connectorEndOf(connector: ConnectorUsage, side: ConnectorSide): ConnectorEnd | undefined {
  const end = side === 'source' ? connector.sourceEnd : connector.targetEnd;
  return isConnectorEnd(end) ? end : undefined;
}

export function isPathConnector(connector: ConnectorUsage): boolean {
  return Boolean(connectorEndOf(connector, 'source') || connectorEndOf(connector, 'target'));
}

/**
 * Stable string identity of an end: `a/b/c` for a part, `a/b/c#portId` for a port, `#portId` for a boundary port,
 * `a/b/propertyId` (the presentation id of the value property symbol) for a value property.
 */
export function connectorEndKey(end: ConnectorEnd): string {
  if (end.propertyId) return [...end.path, end.propertyId].join('/');
  return `${end.path.join('/')}${end.portId ? `#${end.portId}` : ''}`;
}

export const connectorPathKey = (path: readonly string[]): string => path.join('/');

export type PortDirection = PortDefinition['direction'];

export function conjugateDirection(direction: PortDirection): PortDirection {
  return direction === 'in' ? 'out' : direction === 'out' ? 'in' : 'inout';
}

/**
 * The flow properties (SysML 1.6 §9.3.2.7) of the InterfaceBlock typing a port, each direction seen from the port's
 * owner: flipped when the port is conjugated (§9.3.2.12). Empty for a port not typed by an InterfaceBlock.
 */
export function portFlowProperties(repo: SysmlRepository | undefined, port: PortDefinition): Array<PropertyDefinition & { direction: PortDirection }> {
  if (!repo || !port.typeId) return [];
  return allFlowPropertiesOf(repo, port.typeId)
    .map(property => {
      const direction = property.direction ?? 'inout';
      return { ...property, direction: port.isConjugated ? conjugateDirection(direction) : direction };
    });
}

/** Supertypes of an InterfaceBlock (drawn Generalizations, UML 2.5.1 §9.9.7) or of a Block (effective supertypes). */
function flowSupertypeIds(repo: SysmlRepository, id: string): string[] {
  const definition = repo.definitions[id];
  if (definition?.kind === 'block') return effectiveSupertypeIds(repo, id);
  if (definition?.kind !== 'interface') return [];
  const result: string[] = [];
  for (const relationship of Object.values(repo.relationships)) {
    if (relationship.kind === 'generalization' && relationship.sourceId === id && repo.definitions[relationship.targetId]?.kind === 'interface' && !result.includes(relationship.targetId)) {
      result.push(relationship.targetId);
    }
  }
  return result;
}

/**
 * The flow properties (SysML 1.6 §9.3.2.7) of a Block or InterfaceBlock: its own, then those inherited through
 * generalization (UML 2.5.1 §9.9.7), nearest first. An inherited one carries `inheritedFromId`. A property of the
 * same name, or the one it redefines, hides the inherited one (UML §9.2.3.3). Cycle-safe; empty for other kinds.
 */
export function allFlowPropertiesOf(repo: SysmlRepository, ownerId: string): PropertyDefinition[] {
  const result: PropertyDefinition[] = [];
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const definition = repo.definitions[id];
    if (definition?.kind !== 'block' && definition?.kind !== 'interface') return;
    const inherited = id !== ownerId;
    for (const property of definition.properties ?? []) {
      if (property.kind !== 'flow') continue;
      if (inherited && result.some(existing => existing.name === property.name || existing.redefinesId === property.id)) continue;
      result.push(inherited ? { ...property, inheritedFromId: id } : property);
    }
    for (const supertypeId of flowSupertypeIds(repo, id)) visit(supertypeId);
  };
  visit(ownerId);
  return result;
}

/**
 * Port direction. With `repo`, a port typed by an InterfaceBlock that has flow properties takes it from them (all in
 * -> in, all out -> out, otherwise inout), conjugation flipping each; the port's own direction field is then not used.
 */
export function effectivePortDirection(definition: PortDefinition, repo?: SysmlRepository): PortDirection {
  const flows = portFlowProperties(repo, definition);
  if (flows.length > 0) {
    if (flows.every(flow => flow.direction === 'in')) return 'in';
    if (flows.every(flow => flow.direction === 'out')) return 'out';
    return 'inout';
  }
  return definition.isConjugated ? conjugateDirection(definition.direction) : definition.direction;
}

/**
 * Assembly compatibility by flow properties (SysML 1.6 §9.3.2.7): when both ports' InterfaceBlocks have flow
 * properties, every out flow property of one end needs an in (or inout) flow property of the same name and a
 * bindable type on the other, after conjugation. `applies` is false when either end has no flow property.
 */
export function flowPropertyCompatibility(
  repo: SysmlRepository, a: PortDefinition, b: PortDefinition,
): { applies: boolean; problems: string[] } {
  const aFlows = portFlowProperties(repo, a);
  const bFlows = portFlowProperties(repo, b);
  if (aFlows.length === 0 || bFlows.length === 0) return { applies: false, problems: [] };
  const problems: string[] = [];
  const check = (outs: typeof aFlows, others: typeof bFlows, label: string): void => {
    for (const out of outs.filter(flow => flow.direction === 'out')) {
      const match = others.some(other => other.name === out.name && other.direction !== 'out' && typesBindable(repo, out.typeId, other.typeId));
      if (!match) problems.push(`out flow property ${out.name} : ${out.typeId} of ${label} has no in flow property of the same name and a compatible type on the other end`);
    }
  };
  check(aFlows, bFlows, 'the source end');
  check(bFlows, aFlows, 'the target end');
  return { applies: true, problems };
}

/**
 * SysML 1.6 §9.3.2.9: the conveyed classifier must be bindable to a flow property flowing out of the source end and
 * into the target end (a delegation passes the same direction through, so it matches equal directions).
 * 'unverifiable' when an end has no flow property (old models): the caller reports a warning.
 */
export function itemFlowFlowPropertyMatch(
  repo: SysmlRepository, conveyedId: string, source: PortDefinition, target: PortDefinition, kind: ConnectorUsage['kind'],
): 'match' | 'none' | 'unverifiable' {
  const sourceFlows = portFlowProperties(repo, source);
  const targetFlows = portFlowProperties(repo, target);
  if (sourceFlows.length === 0 || targetFlows.length === 0) return 'unverifiable';
  const matches = sourceFlows.some(s => targetFlows.some(t => {
    const directionOk = kind === 'delegation'
      ? s.direction === t.direction || s.direction === 'inout' || t.direction === 'inout'
      : s.direction !== 'in' && t.direction !== 'out';
    return directionOk && typesBindable(repo, conveyedId, s.typeId) && typesBindable(repo, conveyedId, t.typeId);
  }));
  return matches ? 'match' : 'none';
}

/** Assembly joins opposite directions (out to in); `inout` joins anything. */
export function directionsCompatible(source: PortDirection, target: PortDirection): boolean {
  return source === 'inout' || target === 'inout' || source !== target;
}

/** A delegation passes the same direction through the boundary. */
export function delegationDirectionsCompatible(source: PortDirection, target: PortDirection): boolean {
  return source === 'inout' || target === 'inout' || source === target;
}

export function findPortDefinition(repo: SysmlRepository, blockId: string, portId: string, visited = new Set<string>()): PortDefinition | undefined {
  if (visited.has(blockId)) return undefined;
  visited.add(blockId);
  const block = repo.definitions[blockId];
  if (!block || block.kind !== 'block') return undefined;
  const direct = block.ports.find(port => port.id === portId);
  if (direct) return direct;
  for (const supertypeId of effectiveSupertypeIds(repo, blockId)) {
    const inherited = findPortDefinition(repo, supertypeId, portId, visited);
    if (inherited) return inherited;
  }
  return undefined;
}

/** A property of a Block, own or inherited through its effective supertypes. */
export function findBlockProperty(repo: SysmlRepository, blockId: string, propertyId: string, visited = new Set<string>()): PropertyDefinition | undefined {
  if (visited.has(blockId)) return undefined;
  visited.add(blockId);
  const block = repo.definitions[blockId];
  if (!block || block.kind !== 'block') return undefined;
  const direct = block.properties.find(property => property.id === propertyId);
  if (direct) return direct;
  for (const supertypeId of effectiveSupertypeIds(repo, blockId)) {
    const inherited = findBlockProperty(repo, supertypeId, propertyId, visited);
    if (inherited) return inherited;
  }
  return undefined;
}

/** The value properties of a Block, own first and then inherited through its effective supertypes (nearest first). */
export function valuePropertiesOfBlock(repo: SysmlRepository, blockId: string): PropertyDefinition[] {
  const result: PropertyDefinition[] = [];
  const seenBlocks = new Set<string>();
  const seenIds = new Set<string>();
  const visit = (id: string) => {
    if (seenBlocks.has(id)) return;
    seenBlocks.add(id);
    const block = repo.definitions[id];
    if (!block || block.kind !== 'block') return;
    for (const property of block.properties) {
      if (property.kind === 'value' && !seenIds.has(property.id)) { seenIds.add(property.id); result.push(property); }
    }
    for (const supertypeId of effectiveSupertypeIds(repo, id)) visit(supertypeId);
  };
  visit(blockId);
  return result;
}

/**
 * The value property an IBD symbol id stands for under a context Block: `sysSpeed` (context value property) or
 * `motor/speed` / `motor/rotor/rpm` (the part path, then the value property of the last part's type).
 */
export function valuePropertyOfSymbolId(
  repo: SysmlRepository,
  contextId: string,
  symbolId: string,
): { end: ConnectorEnd; property: PropertyDefinition; ownerTypeId: string } | undefined {
  const segments = symbolId.split('/');
  const propertyId = segments[segments.length - 1];
  const end: ConnectorEnd = { path: segments.slice(0, -1), propertyId };
  const resolved = resolveConnectorEnd(repo, contextId, end).resolved;
  return resolved?.valueProperty ? { end, property: resolved.valueProperty, ownerTypeId: resolved.ownerTypeId } : undefined;
}

export interface ResolvedConnectorEnd {
  end: ConnectorEnd;
  key: string;
  /** True for a port on the context Block itself (never for a value property end). */
  isBoundary: boolean;
  /** The properties the path walks through, outermost first. */
  properties: PropertyDefinition[];
  /** Number of properties in the path; 0 for a boundary port. */
  depth: number;
  /** The Block that owns the port or stands for the part: the context, or the type of the last property. */
  ownerTypeId: string;
  /** The last property of the path (the part this end is or belongs to). */
  part?: PropertyDefinition;
  port?: PortDefinition;
  /** The value property of a value-property end (own or inherited); undefined for part and port ends. */
  valueProperty?: PropertyDefinition;
  /** Port direction after its own conjugation; undefined for a part end. */
  effectiveDirection?: PortDirection;
}

export interface EndResolution {
  resolved?: ResolvedConnectorEnd;
  diagnostics: SysmlDiagnostic[];
}

const diag = (code: string, elementId: string, propertyPath: string | undefined, message: string): SysmlDiagnostic =>
  ({ code, severity: 'error', elementId, propertyPath, message });

const END_PROPERTY: Record<ConnectorSide, 'sourceEnd' | 'targetEnd'> = { source: 'sourceEnd', target: 'targetEnd' };

/**
 * Resolves a path-based end against the context Block. Each segment is looked
 * up on the (effective) properties of the previous segment's type, so an
 * inherited part property is a valid segment; the port is looked up on the type
 * of the last property with `findPortDefinition`, which also sees inherited ports.
 */
export function resolveConnectorEnd(
  repo: SysmlRepository,
  contextId: string,
  end: ConnectorEnd,
  side: ConnectorSide = 'source',
  connectorId: string = contextId,
): EndResolution {
  const where = END_PROPERTY[side];
  const key = connectorEndKey(end);
  const context = repo.definitions[contextId];
  if (context?.kind !== 'block') {
    return { diagnostics: [diag('ENDPOINT_OUTSIDE_IBD_CONTEXT', connectorId, where, `Context ${contextId} is not a Block`)] };
  }
  if (end.propertyId && end.portId) {
    return { diagnostics: [diag('CONNECTOR_END_PORT_AND_PROPERTY', connectorId, where, `End ${key} names both a port (${end.portId}) and a value property (${end.propertyId}); an end is one or the other`)] };
  }
  if (end.path.length === 0 && !end.portId && !end.propertyId) {
    return { diagnostics: [diag('MISSING_CONNECTOR_ENDPOINT', connectorId, where, 'A connector end needs a property path, a port, or both')] };
  }

  const properties: PropertyDefinition[] = [];
  let typeId = contextId;
  for (const segment of end.path) {
    const property = findBlockProperty(repo, typeId, segment, new Set());
    if (!property) {
      return { diagnostics: [diag('MISSING_CONNECTOR_ENDPOINT', connectorId, where, `Property ${segment} of path ${key} does not exist on ${typeId}`)] };
    }
    if (property.kind !== 'part' && property.kind !== 'reference') {
      return { diagnostics: [diag('INVALID_CONNECTOR_PATH', connectorId, where, `Property ${segment} of path ${key} is a ${property.kind} property; a connector path runs through part or reference properties`)] };
    }
    properties.push(property);
    typeId = property.typeId;
  }

  const last = properties[properties.length - 1];
  const base = { end, key, isBoundary: end.path.length === 0 && !end.propertyId, properties, depth: properties.length, ownerTypeId: typeId, part: last };
  if (end.propertyId) {
    const valueProperty = repo.definitions[typeId]?.kind === 'block' ? findBlockProperty(repo, typeId, end.propertyId) : undefined;
    if (!valueProperty || valueProperty.kind !== 'value') {
      const found = valueProperty ? `a ${valueProperty.kind} property` : 'not a property';
      return { diagnostics: [diag('UNKNOWN_CONNECTOR_PROPERTY', connectorId, where, `${end.propertyId} is ${found} of ${typeId}; a value-property end needs a value property`)] };
    }
    return { resolved: { ...base, valueProperty }, diagnostics: [] };
  }
  if (!end.portId) return { resolved: base, diagnostics: [] };

  if (repo.definitions[typeId]?.kind !== 'block') {
    return { diagnostics: [diag('MISSING_CONNECTOR_ENDPOINT', connectorId, where, `Port ${end.portId} cannot be resolved: ${typeId} is not a Block`)] };
  }
  const port = findPortDefinition(repo, typeId, end.portId);
  if (!port) {
    return { diagnostics: [diag('MISSING_CONNECTOR_ENDPOINT', connectorId, where, `Port ${end.portId} not found on ${typeId}`)] };
  }
  return { resolved: { ...base, port, effectiveDirection: effectivePortDirection(port, repo) }, diagnostics: [] };
}

/**
 * Rewrites a usage-id end (part usage or port usage owned by the context or by
 * a chain of part usages that each carry a `propertyId`) as a path-based end.
 * Used to compare and validate mixed connectors; returns undefined when the
 * usage cannot be expressed as a path.
 */
export function legacyEndToPath(repo: SysmlRepository, contextId: string, usageId: string): ConnectorEnd | undefined {
  const usage = repo.usages[usageId];
  if (!usage) return undefined;
  let portId: string | undefined;
  let partUsage = usage;
  if (usage.kind === 'port') {
    portId = usage.definitionId;
    if (usage.ownerId === contextId) return { path: [], portId };
    const owner = repo.usages[usage.ownerId];
    if (owner?.kind !== 'part') return undefined;
    partUsage = owner;
  }
  const path: string[] = [];
  const seen = new Set<string>();
  let current: typeof usage | undefined = partUsage;
  while (current && current.kind === 'part' && !seen.has(current.id)) {
    seen.add(current.id);
    if (!current.propertyId) return undefined;
    path.unshift(current.propertyId);
    if (current.ownerId === contextId) return { path, ...(portId ? { portId } : {}) };
    current = repo.usages[current.ownerId];
  }
  return undefined;
}

/** The end of a connector side as a path, whichever representation it is stored in. */
export function connectorEndAsPath(repo: SysmlRepository, connector: ConnectorUsage, side: ConnectorSide): ConnectorEnd | undefined {
  return connectorEndOf(connector, side)
    ?? legacyEndToPath(repo, connector.ownerId, side === 'source' ? connector.sourcePortId : connector.targetPortId);
}

/** Port (definition plus effective direction) at one side of a path-based connector, for item-flow checks. */
export function resolveConnectorPortEnd(
  repo: SysmlRepository,
  connector: ConnectorUsage,
  side: ConnectorSide,
): { definition: PortDefinition; effectiveDirection: PortDirection } | undefined {
  const end = connectorEndAsPath(repo, connector, side);
  if (!end) return undefined;
  const resolved = resolveConnectorEnd(repo, connector.ownerId, end, side, connector.id).resolved;
  if (!resolved?.port || !resolved.effectiveDirection) return undefined;
  return { definition: resolved.port, effectiveDirection: resolved.effectiveDirection };
}

/**
 * Port typing for connector ends (OMG SysML 1.6): proxy ports must be typed by
 * an interface definition, full ports by a block or valueType (as the createOwnedFeature gate).
 * Unresolvable types are reported explicitly as UNRESOLVED_IMPORT.
 */
export function validatePortDefinitionTyping(
  repo: SysmlRepository,
  connectorId: string,
  definition: PortDefinition,
  label: string,
  propertyPath: string,
): SysmlDiagnostic[] {
  const diagnostics: SysmlDiagnostic[] = [];
  if (!definition.typeId) {
    if (definition.kind === 'proxy' || definition.kind === 'full') {
      diagnostics.push(diag('MISSING_PORT_TYPE', connectorId, propertyPath, `Port ${label} requires a type`));
    }
    return diagnostics;
  }
  const type = repo.definitions[definition.typeId];
  if (!type) {
    diagnostics.push(diag('UNRESOLVED_IMPORT', connectorId, propertyPath, `Port type ${definition.typeId} cannot be resolved`));
    return diagnostics;
  }
  const typeKind: string = type.kind;
  if (definition.kind === 'proxy' && typeKind !== 'interface') {
    diagnostics.push(diag('MISSING_PORT_TYPE', connectorId, propertyPath, `Proxy port ${label} must be typed by an InterfaceDefinition, found ${typeKind} ${type.id}`));
  } else if (definition.kind === 'full' && typeKind !== 'block' && typeKind !== 'valueType') {
    diagnostics.push(diag('MISSING_PORT_TYPE', connectorId, propertyPath, `Full port ${label} must be typed by a block or valueType, found ${typeKind} ${type.id}`));
  }
  return diagnostics;
}

/**
 * Validation of a connector whose ends are (or can be expressed as) paths:
 * context membership, end kinds, direction and conjugation, port typing and
 * interface compatibility, duplicates and the delegation rules.
 *
 * - assembly and binding may use ends at any depth;
 * - delegation needs a boundary port and a port of a part of the context, at any
 *   depth (NestedConnectorEnd); two boundary ports are a pass-through.
 */
export function validatePathConnector(repo: SysmlRepository, connector: ConnectorUsage): SysmlDiagnostic[] {
  const diagnostics: SysmlDiagnostic[] = [];
  const sourceEnd = connectorEndAsPath(repo, connector, 'source');
  const targetEnd = connectorEndAsPath(repo, connector, 'target');
  if (!sourceEnd) diagnostics.push(diag('MISSING_CONNECTOR_ENDPOINT', connector.id, 'sourcePortId', `Source port ${connector.sourcePortId} cannot be resolved`));
  if (!targetEnd) diagnostics.push(diag('MISSING_CONNECTOR_ENDPOINT', connector.id, 'targetPortId', `Target port ${connector.targetPortId} cannot be resolved`));
  if (!sourceEnd || !targetEnd) return diagnostics;

  const source = resolveConnectorEnd(repo, connector.ownerId, sourceEnd, 'source', connector.id);
  const target = resolveConnectorEnd(repo, connector.ownerId, targetEnd, 'target', connector.id);
  diagnostics.push(...source.diagnostics, ...target.diagnostics);
  if (!source.resolved || !target.resolved) return diagnostics;
  const s = source.resolved;
  const t = target.resolved;

  if (s.key === t.key) diagnostics.push(diag('SELF_CONNECTOR', connector.id, 'targetPortId', 'A connector cannot connect a port to itself'));

  // Value-property ends (SysML 1.6 §8.3.2.3): a binding equates the two ends, so their types must be bindable
  // (same type or one a subtype of the other). The other end may be a value property, a part (its type) or a port
  // (its type). No port direction rules apply to a value property.
  if (connector.kind === 'binding' && (s.valueProperty || t.valueProperty)) {
    const typeOfEnd = (end: ResolvedConnectorEnd): string | undefined => end.valueProperty?.typeId ?? end.port?.typeId ?? (end.port ? undefined : end.part?.typeId);
    const sourceType = typeOfEnd(s);
    const targetType = typeOfEnd(t);
    if (sourceType && targetType && !typesBindable(repo, sourceType, targetType)) {
      diagnostics.push(diag('INCOMPATIBLE_BINDING_TYPE', connector.id, 'targetEnd',
        `Binding connector cannot bind incompatible types ${sourceType} and ${targetType}`));
    }
  }

  // Two ports on the frame of the same context (pass-through, UML 2.5 §11.8.1): the boundary ports are seen from
  // inside the context, so opposite directions join (in -> out) whatever the connector kind.
  const passThrough = s.isBoundary && t.isBoundary && Boolean(s.port && t.port);
  if (connector.kind === 'assembly') {
    if ((s.isBoundary || t.isBoundary) && !passThrough) {
      diagnostics.push(diag('INVALID_CONNECTOR_CONTEXT', connector.id, 'ownerId', 'Assembly endpoints must be roles in the connector owning context'));
    }
  } else if (connector.kind === 'delegation') {
    if (!s.port || !t.port) {
      diagnostics.push(diag('INVALID_PART_END_CONNECTOR_KIND', connector.id, 'kind', 'A delegation connects ports; a part can only be an end of an assembly or binding connector'));
    } else if (!(s.isBoundary || t.isBoundary)) {
      // SysML 1.6 §8.3.2.2 NestedConnectorEnd: the inner end may be a port of a nested part (path of any depth).
      diagnostics.push(diag('INVALID_DELEGATION_ENDPOINTS', connector.id, 'kind', 'Delegation requires one port on the boundary of the context Block'));
    }
  }

  if (s.port && t.port && s.effectiveDirection && t.effectiveDirection) {
    const ok = connector.kind === 'delegation' && !passThrough
      ? delegationDirectionsCompatible(s.effectiveDirection, t.effectiveDirection)
      : directionsCompatible(s.effectiveDirection, t.effectiveDirection);
    if (!ok) {
      const message = `${s.effectiveDirection} cannot connect to ${t.effectiveDirection}`;
      diagnostics.push(diag('INCOMPATIBLE_DIRECTION', connector.id, 'targetPortId', message));
      diagnostics.push(diag('INCOMPATIBLE_PORT_DIRECTION', connector.id, 'targetPortId', message));
    }
    diagnostics.push(...validatePortDefinitionTyping(repo, connector.id, s.port, s.key, 'sourcePortId'));
    diagnostics.push(...validatePortDefinitionTyping(repo, connector.id, t.port, t.key, 'targetPortId'));
    const flowCompatibility = connector.kind === 'assembly' ? flowPropertyCompatibility(repo, s.port, t.port) : { applies: false, problems: [] };
    for (const problem of flowCompatibility.problems) diagnostics.push(diag('INCOMPATIBLE_FLOW_PROPERTIES', connector.id, 'targetPortId', problem));
    // Different InterfaceBlocks are still a legal assembly when their flow properties match.
    const interfacesRelaxed = flowCompatibility.applies && flowCompatibility.problems.length === 0;
    if (!interfacesRelaxed && s.port.typeId && t.port.typeId && s.port.typeId !== t.port.typeId) {
      diagnostics.push(diag('INCOMPATIBLE_INTERFACE', connector.id, 'targetPortId', `Port interfaces ${s.port.typeId} and ${t.port.typeId} differ`));
    }
  }

  const keys = [s.key, t.key].sort().join('|');
  const duplicate = Object.values(repo.connectors).find(other => {
    if (other.id === connector.id || other.ownerId !== connector.ownerId) return false;
    const a = connectorEndAsPath(repo, other, 'source');
    const b = connectorEndAsPath(repo, other, 'target');
    return Boolean(a && b) && [connectorEndKey(a!), connectorEndKey(b!)].sort().join('|') === keys;
  });
  if (duplicate) diagnostics.push(diag('DUPLICATE_CONNECTOR', connector.id, undefined, `Connector duplicates ${duplicate.id}`));
  return diagnostics;
}
