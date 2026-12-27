/**
 * Block <-> InterfaceBlock conversion (Cameo "Refactor > Convert To"), pure planner.
 * The element keeps its id, name, owner, namespace and every feature; only its metaclass changes.
 * SysML 1.6 §9.3.2.10 InterfaceBlock: no composite parts, ports are ProxyPorts only.
 * §9.3.2.8 FullPort: not typed by an InterfaceBlock. §9.3.2.12 ProxyPort: typed by an InterfaceBlock.
 */
import type { BlockDefinition, InterfaceDefinition, SysmlRepository } from '../engine/sysml/model';

export type ConvertibleKind = 'interface' | 'block';

export interface KindConversionPlan {
  ok: boolean;
  /** Fields merged into the definition by `updateElement` (undefined removes a field). */
  patch?: Record<string, unknown>;
  /** One message per blocker; empty when ok. */
  blockers: string[];
}

function portsOf(definition: BlockDefinition | InterfaceDefinition) {
  return (definition as { ports?: BlockDefinition['ports'] }).ports ?? [];
}

export function planDefinitionKindConversion(
  repo: SysmlRepository,
  elementId: string,
  targetKind: ConvertibleKind,
): KindConversionPlan {
  const definition = repo.definitions[elementId];
  if (!definition) return { ok: false, blockers: [`Element "${elementId}" does not exist.`] };
  if (definition.kind !== 'block' && definition.kind !== 'interface') {
    return { ok: false, blockers: [`"${definition.name}" is a ${definition.kind}; only a Block and an InterfaceBlock convert into each other.`] };
  }
  if (definition.kind === targetKind) {
    return { ok: false, blockers: [`"${definition.name}" already is ${targetKind === 'interface' ? 'an InterfaceBlock' : 'a Block'}.`] };
  }

  const blockers: string[] = [];
  const typedBy = (portKinds: Array<'proxy' | 'full'>) =>
    Object.values(repo.definitions).flatMap(owner =>
      portsOf(owner as BlockDefinition | InterfaceDefinition)
        .filter(port => port.typeId === elementId && portKinds.includes(port.kind as 'proxy' | 'full'))
        .map(port => ({ owner, port })));

  if (definition.kind === 'block' && targetKind === 'interface') {
    for (const property of definition.properties ?? []) {
      if (property.kind !== 'flow') {
        blockers.push(`it owns the ${property.kind} property "${property.name}"; an InterfaceBlock owns flow properties only and no composite parts (SysML 1.6 Clause 9.3.2.10)`);
      }
    }
    for (const port of definition.ports ?? []) {
      if (port.kind !== 'proxy') {
        blockers.push(`it owns the ${port.kind} port "${port.name}"; an InterfaceBlock owns ProxyPorts only (SysML 1.6 Clause 9.3.2.10)`);
      }
    }
    if ((definition.receptions ?? []).length > 0) {
      blockers.push(`it lists received Signals (${(definition.receptions ?? []).join(', ')}); an InterfaceBlock does not own behavioral features in ADIA, remove the receptions first`);
    }
    for (const { owner, port } of typedBy(['full'])) {
      blockers.push(`the FullPort "${port.name}" of "${owner.name}" is typed by it; a FullPort cannot be typed by an InterfaceBlock (SysML 1.6 Clause 9.3.2.8)`);
    }
    if (blockers.length) return { ok: false, blockers };
    return {
      ok: true,
      blockers,
      patch: {
        kind: 'interface',
        features: [],
        properties: definition.properties ?? [],
        ports: definition.ports ?? [],
        operations: definition.operations ?? [],
        constraints: definition.constraints ?? [],
        supertypeIds: definition.supertypeIds ?? [],
        isAbstract: definition.isAbstract,
        isLeaf: undefined,
        receptions: undefined,
      },
    };
  }

  // InterfaceBlock -> Block
  for (const { owner, port } of typedBy(['proxy'])) {
    blockers.push(`the ProxyPort "${port.name}" of "${owner.name}" is typed by it; a ProxyPort must be typed by an InterfaceBlock (SysML 1.6 Clause 9.3.2.12)`);
  }
  const textFeatures = (definition as InterfaceDefinition).features ?? [];
  if (textFeatures.length > 0) {
    blockers.push(`it has free-text interface features (${textFeatures.join(', ')}) that a Block cannot hold; remove them first`);
  }
  if (blockers.length) return { ok: false, blockers };
  return {
    ok: true,
    blockers,
    patch: {
      kind: 'block',
      features: undefined,
      properties: definition.properties ?? [],
      ports: definition.ports ?? [],
      operations: definition.operations ?? [],
      constraints: definition.constraints ?? [],
      supertypeIds: definition.supertypeIds ?? [],
      isAbstract: definition.isAbstract ?? false,
      isLeaf: false,
    },
  };
}
