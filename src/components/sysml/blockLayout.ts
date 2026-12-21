import type { BlockData } from '../../types/sysml_types';
import { formatLegacyProperty } from '../../services/sysmlPropertyRules';
import { formatAllocationCompartment } from '../../engine/sysml/allocation';

export interface BlockDisplayBounds {
  width: number;
  height: number;
}

/** Text lines of the «allocatedFrom» / «allocatedTo» compartments; empty when the block has no allocations. */
export function allocationCompartmentLines(block: Pick<BlockData, 'allocatedFrom' | 'allocatedTo'>): string[] {
  return [
    ...formatAllocationCompartment('allocatedFrom', block.allocatedFrom ?? []),
    ...formatAllocationCompartment('allocatedTo', block.allocatedTo ?? []),
  ];
}

/** Vertical space the allocation compartments occupy at the bottom of the block (0 when empty). */
export function allocationCompartmentHeight(block: Pick<BlockData, 'allocatedFrom' | 'allocatedTo'>): number {
  const lines = allocationCompartmentLines(block).length;
  return lines === 0 ? 0 : 8 + lines * 12;
}

/**
 * Rows of the `flow properties` compartment (SysML 1.6 §9.3.1.1, Cameo notation) of a Block or InterfaceBlock:
 * `direction name : Type`. Empty when it owns no flow property.
 */
export function flowPropertyCompartmentLines(block: Pick<BlockData, 'properties'> & Partial<Pick<BlockData, 'inheritedFlowProperties'>>): string[] {
  const row = (property: NonNullable<BlockData['properties']>[number], prefix: string) =>
    `${prefix}${property.direction ?? 'inout'} ${property.name} : ${property.type || property.typeId || ''}`.trimEnd();
  return [
    ...(block.properties ?? []).filter(property => property.kind === 'flow').map(property => row(property, '')),
    // Cameo marks inherited features with a leading '^'.
    ...(block.inheritedFlowProperties ?? []).map(property => row(property, '^')),
  ];
}

/** Vertical space of the flow properties compartment: a header row plus one row per flow property (0 when empty). */
export function flowPropertyCompartmentHeight(block: Pick<BlockData, 'properties'> & Partial<Pick<BlockData, 'inheritedFlowProperties'>>): number {
  const lines = flowPropertyCompartmentLines(block).length;
  return lines === 0 ? 0 : 8 + (lines + 1) * 12;
}

/** The properties listed in the property compartment: flow properties have their own compartment. */
export function listedProperties(block: Pick<BlockData, 'properties'>): BlockData['properties'] {
  return (block.properties ?? []).filter(property => property.kind !== 'flow');
}

const MAX_COMPARTMENT_LINE = 44;
const clip = (text: string): string => {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length > MAX_COMPARTMENT_LINE ? `${single.slice(0, MAX_COMPARTMENT_LINE - 1)}…` : single;
};

/**
 * Text lines of a Viewpoint's compartments (SysML 1.6 §7.3.2.2): purpose,
 * stakeholders and concerns. Each section is drawn only when it has content;
 * a header line starts with « so the renderer can italicise it.
 */
export function viewpointCompartmentLines(
  block: Pick<BlockData, 'stereotype' | 'viewpointPurpose' | 'viewpointStakeholders' | 'viewpointConcerns'>,
): string[] {
  if (block.stereotype !== 'viewpoint') return [];  const lines: string[] = [];
  if (block.viewpointPurpose?.trim()) lines.push('«purpose»', clip(block.viewpointPurpose));
  const stakeholders = block.viewpointStakeholders ?? [];
  if (stakeholders.length > 0) lines.push('«stakeholders»', ...stakeholders.slice(0, 4).map(clip), ...(stakeholders.length > 4 ? [`… +${stakeholders.length - 4} more`] : []));
  const concerns = block.viewpointConcerns ?? [];
  if (concerns.length > 0) lines.push('«concerns»', ...concerns.slice(0, 4).map(clip), ...(concerns.length > 4 ? [`… +${concerns.length - 4} more`] : []));
  return lines;
}

type CompartmentSource = Pick<BlockData, 'stereotype' | 'allocatedFrom' | 'allocatedTo' | 'viewpointPurpose' | 'viewpointStakeholders' | 'viewpointConcerns'>;

/** Every text line of the bottom compartments (allocation, then Viewpoint). */
export function blockCompartmentLines(block: CompartmentSource): string[] {
  return [...allocationCompartmentLines(block), ...viewpointCompartmentLines(block)];
}

/** Vertical space all bottom compartments occupy (0 when empty). */
export function blockCompartmentHeight(block: CompartmentSource & Partial<Pick<BlockData, 'properties'>>): number {
  const lines = blockCompartmentLines(block).length;
  return (lines === 0 ? 0 : 8 + lines * 12) + flowPropertyCompartmentHeight({ properties: block.properties ?? [] });
}

/** Vertical space of an operations / constraints compartment with `lineCount` rows (0 when empty); every row is drawn. */
export function featureCompartmentHeight(lineCount: number): number {
  return lineCount <= 0 ? 0 : 13 + lineCount * 12;
}

/**
 * The keyword of a BDD block header. An InterfaceBlock is «interfaceBlock» (SysML 1.6 §9.3.2.11, as Cameo shows it);
 * the stored stereotype stays 'interface'.
 */
export function blockKeyword(block: Pick<BlockData, 'stereotype'> & Partial<Pick<BlockData, 'appliedStereotypes'>>): string {
  return keywordWithApplied(block.stereotype === 'interface' ? 'interfaceBlock' : block.stereotype, block.appliedStereotypes);
}

/** Cameo comma form: «block, Hardware» — the kind keyword first, then the applied stereotypes. */
export function keywordWithApplied(keyword: string, applied: readonly string[] | undefined): string {
  return `«${[keyword, ...(applied ?? [])].join(', ')}»`;
}

/**
 * Computes a safe minimum SVG frame for a legacy SysML block. The renderer
 * uses fixed-size text rows, so the frame must grow with the longest visible
 * row and with the number of rows that can be rendered.
 */
export function computeBlockDisplayBounds(block: BlockData): BlockDisplayBounds {
  const propertyLines = listedProperties(block).map(property =>
    `${formatLegacyProperty(property)}${property.defaultValue ? ` = ${property.defaultValue}` : ''}`,
  );
  const operationLines = block.operations;
  const constraintLines = (block.constraints ?? []).map(constraint => `{${constraint}}`);
  const visibleLines = [
    block.isAbstract ? `${block.name} {abstract}` : block.name,
    blockKeyword(block),
    ...propertyLines,
    ...operationLines,
    ...constraintLines,
    ...blockCompartmentLines(block),
    ...flowPropertyCompartmentLines(block),
  ];
  const longestLine = visibleLines.reduce((max, line) => Math.max(max, line.length), 0);
  const width = Math.max(block.width || 150, Math.ceil(longestLine * 6.2 + 20));

  const ownedFeatureRows = Math.max(1, propertyLines.length);
  const heightFromContent = 45 + ownedFeatureRows * 12 + 10 +
    featureCompartmentHeight(operationLines.length) + featureCompartmentHeight(constraintLines.length) + blockCompartmentHeight(block);
  const heightFromPorts = 35 + block.ports.length * 15;
  return { width, height: Math.max(block.height || 100, heightFromContent, heightFromPorts) };
}
