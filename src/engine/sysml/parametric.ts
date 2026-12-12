import type { ConnectorUsage, ParametricEnd, PropertyDefinition, SysmlRepository } from './model';
import type { SysmlDiagnostic } from './validation';
import { isSameOrSubtype } from './policy';
import { effectiveSupertypeIds } from './services/supertypes';

/**
 * Parametric diagram semantics (OMG SysML 1.6 Clause 10). The context is a
 * Block; its constraint properties are usages of ConstraintBlocks, and binding
 * connectors equate a value property with a constraint parameter (or two value
 * properties). The ends of such a binding are `ParametricEnd`s.
 */
export function isParametricEnd(end: unknown): end is ParametricEnd {
  // A path-based connector end (ConnectorEnd) may carry a propertyId too (a value-property end of an IBD connector);
  // a parametric end has no path.
  return typeof end === 'object' && end !== null && 'propertyId' in end && !('path' in end);
}

export function isParametricBinding(connector: ConnectorUsage): boolean {
  return connector.kind === 'binding' && (isParametricEnd(connector.sourceEnd) || isParametricEnd(connector.targetEnd));
}

export interface ResolvedParametricEnd {
  property: PropertyDefinition;
  /** Type of the value this end carries: the property's type, or the bound parameter's type. */
  typeId: string;
  parameterName?: string;
}

const diag = (code: string, elementId: string, propertyPath: string | undefined, message: string): SysmlDiagnostic =>
  ({ code, severity: 'error', elementId, propertyPath, message });

/** A property of a Block, own or inherited. */
function findBlockProperty(repo: SysmlRepository, blockId: string, propertyId: string): PropertyDefinition | undefined {
  for (const id of [blockId, ...effectiveSupertypeIds(repo, blockId)]) {
    const block = repo.definitions[id];
    if (block?.kind !== 'block') continue;
    const property = block.properties.find(candidate => candidate.id === propertyId);
    if (property) return property;
  }
  return undefined;
}

export function resolveParametricEnd(
  repo: SysmlRepository, contextId: string, end: ParametricEnd | undefined, which: 'sourceEnd' | 'targetEnd', connectorId: string,
): { resolved?: ResolvedParametricEnd; diagnostics: SysmlDiagnostic[] } {
  if (!end) return { diagnostics: [diag('MISSING_CONNECTOR_ENDPOINT', connectorId, which, 'A parametric binding needs both ends')] };
  const context = repo.definitions[contextId];
  if (context?.kind === 'constraintBlock') {
    // SysML 1.6 §10.3.2.1: inside a ConstraintBlock the ends are its own parameters (composite constraint context).
    const parameter = context.parameters.find(candidate => candidate.id === end.propertyId);
    if (!parameter || (end.propertyPath?.length ?? 0) > 0) {
      return { diagnostics: [diag('MISSING_CONNECTOR_ENDPOINT', connectorId, which, `${end.propertyId} is not a parameter of ${context.name}`)] };
    }
    const property: PropertyDefinition = { id: parameter.id, name: parameter.name, kind: 'value', typeId: parameter.typeId, multiplicity: parameter.multiplicity ?? { lower: 1, upper: 1, ordered: false, unique: true } };
    return { resolved: { property, typeId: parameter.typeId, parameterName: parameter.name }, diagnostics: [] };
  }
  if (context?.kind !== 'block') {
    return { diagnostics: [diag('INVALID_PARAMETRIC_CONTEXT', connectorId, 'ownerId', 'A parametric diagram belongs to a Block or a ConstraintBlock')] };
  }
  // SysML 1.6 §8.3.2.4 NestedConnectorEnd: `propertyPath` is the chain of part properties from the context to the owner of the end's property.
  let holderId = context.id;
  for (const stepId of end.propertyPath ?? []) {
    const step = findBlockProperty(repo, holderId, stepId);
    if (!step || step.kind !== 'part' || repo.definitions[step.typeId]?.kind !== 'block') {
      return { diagnostics: [diag('INVALID_CONNECTOR_PATH', connectorId, which, `${stepId} is not a part of ${repo.definitions[holderId]?.name ?? holderId}`)] };
    }
    holderId = step.typeId;
  }
  const holder = repo.definitions[holderId];
  const property = findBlockProperty(repo, holderId, end.propertyId);
  if (!property) {
    return { diagnostics: [diag('MISSING_CONNECTOR_ENDPOINT', connectorId, which, `Property ${end.propertyId} is not a property of ${holder?.name ?? holderId}`)] };
  }
  if (property.kind === 'constraint') {
    const constraintBlock = repo.definitions[property.typeId];
    if (constraintBlock?.kind !== 'constraintBlock') {
      return { diagnostics: [diag('MISSING_PROPERTY_TYPE', property.id, 'typeId', `Constraint property ${property.name} is not typed by a ConstraintBlock`)] };
    }
    if (!end.parameterId) {
      return { diagnostics: [diag('PARAMETRIC_END_REQUIRES_PARAMETER', connectorId, which, `Bind a parameter of ${constraintBlock.name}, not the constraint property itself`)] };
    }
    const parameter = constraintBlock.parameters.find(candidate => candidate.id === end.parameterId);
    if (!parameter) {
      return { diagnostics: [diag('UNKNOWN_CONSTRAINT_PARAMETER', connectorId, which, `${constraintBlock.name} has no parameter ${end.parameterId}`)] };
    }
    return { resolved: { property, typeId: parameter.typeId, parameterName: parameter.name }, diagnostics: [] };
  }
  if (property.kind !== 'value') {
    return { diagnostics: [diag('INVALID_PARAMETRIC_END', connectorId, which, `${property.name} is a ${property.kind} property; only value and constraint properties can be bound`)] };
  }
  if (end.parameterId) {
    return { diagnostics: [diag('UNKNOWN_CONSTRAINT_PARAMETER', connectorId, which, `${property.name} is a value property and has no parameters`)] };
  }
  return { resolved: { property, typeId: property.typeId }, diagnostics: [] };
}

/** A bound value must have the same type at both ends, or a subtype at one (SysML 1.6 §10.3.2.3). */
export function typesBindable(repo: SysmlRepository, a: string, b: string): boolean {
  return isSameOrSubtype(repo, a, b) || isSameOrSubtype(repo, b, a)
    || isValueTypeSubtype(repo, a, b) || isValueTypeSubtype(repo, b, a);
}

/** A ValueType specializing another through drawn Generalizations (UML 2.5.1 §9.9.7; Blocks are handled by isSameOrSubtype). */
function isValueTypeSubtype(repo: SysmlRepository, candidateId: string, originalId: string): boolean {
  const visited = new Set<string>();
  const queue = [candidateId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const relationship of Object.values(repo.relationships)) {
      if (relationship.kind !== 'generalization' || relationship.sourceId !== current) continue;
      if (relationship.targetId === originalId) return true;
      queue.push(relationship.targetId);
    }
  }
  return false;
}

/** `candidateId` is the same type as `originalId` or specializes it (Blocks, InterfaceBlocks and ValueTypes alike). */
export function typeConformsTo(repo: SysmlRepository, candidateId: string, originalId: string): boolean {
  return isSameOrSubtype(repo, candidateId, originalId) || isValueTypeSubtype(repo, candidateId, originalId);
}

export function validateParametricBinding(repo: SysmlRepository, connector: ConnectorUsage): SysmlDiagnostic[] {
  const sourceEnd = isParametricEnd(connector.sourceEnd) ? connector.sourceEnd : undefined;
  const targetEnd = isParametricEnd(connector.targetEnd) ? connector.targetEnd : undefined;
  const source = resolveParametricEnd(repo, connector.ownerId, sourceEnd, 'sourceEnd', connector.id);
  const target = resolveParametricEnd(repo, connector.ownerId, targetEnd, 'targetEnd', connector.id);
  const diagnostics = [...source.diagnostics, ...target.diagnostics];
  if (!source.resolved || !target.resolved) return diagnostics;

  const pathKey = (end: ParametricEnd) => (end.propertyPath ?? []).join('/');
  const sameEnd = sourceEnd!.propertyId === targetEnd!.propertyId
    && sourceEnd!.parameterId === targetEnd!.parameterId && pathKey(sourceEnd!) === pathKey(targetEnd!);
  if (sameEnd) diagnostics.push(diag('SELF_CONNECTOR', connector.id, 'targetEnd', 'A binding cannot bind a value to itself'));
  if (!typesBindable(repo, source.resolved.typeId, target.resolved.typeId)) {
    diagnostics.push(diag('INCOMPATIBLE_BINDING_TYPE', connector.id, 'targetEnd',
      `Binding connector cannot bind incompatible types ${source.resolved.typeId} and ${target.resolved.typeId}`));
  }
  const key = (end: ParametricEnd) => `${pathKey(end)}>${end.propertyId}#${end.parameterId ?? ''}`;
  const here = [key(sourceEnd!), key(targetEnd!)].sort().join('|');
  const duplicate = Object.values(repo.connectors).find(other => other.id !== connector.id && isParametricBinding(other)
    && other.ownerId === connector.ownerId && isParametricEnd(other.sourceEnd) && isParametricEnd(other.targetEnd)
    && [key(other.sourceEnd), key(other.targetEnd)].sort().join('|') === here);
  if (duplicate) diagnostics.push(diag('DUPLICATE_CONNECTOR', connector.id, undefined, `Binding duplicates ${duplicate.id}`));
  return diagnostics;
}

/** The constraint properties a Block owns or inherits: the ones its parametric diagram can show (SysML 1.6 §10.2). */
export function constraintPropertiesOf(repo: SysmlRepository, blockId: string): PropertyDefinition[] {
  const result: PropertyDefinition[] = [];
  const seen = new Set<string>();
  for (const id of [blockId, ...effectiveSupertypeIds(repo, blockId)]) {
    const block = repo.definitions[id];
    if (block?.kind !== 'block') continue;
    for (const property of block.properties) {
      if (property.kind === 'constraint' && !seen.has(property.id)) { seen.add(property.id); result.push(property); }
    }
  }
  return result;
}
