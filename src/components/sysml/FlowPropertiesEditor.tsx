import React from 'react';
import { blockKeyword } from './blockLayout';
import { parseInterfaceFeatureLine } from '../../engine/sysml/interfaceFeatureLines';
import type { BlockData, ValuePropertyData } from '../../types/sysml_types';

export type FlowDirection = NonNullable<ValuePropertyData['direction']>;
export const FLOW_DIRECTIONS: FlowDirection[] = ['in', 'out', 'inout'];

/** Classifiers a flow property may be typed by (SysML 1.6 §9.3.2.7). */
export const FLOW_TYPE_STEREOTYPES = ['valueType', 'enumeration', 'signal', 'block', 'interface'];

export interface FlowPropertiesEditorProps {
  /** The flow properties of the selected InterfaceBlock. */
  flowProperties: ValuePropertyData[];
  typeOptions: Pick<BlockData, 'id' | 'name' | 'stereotype'>[];
  /** The InterfaceBlock's free-text features: kept as saved, shown read-only. */
  features?: string[];
  onAdd: () => void;
  onEdit: (propertyId: string, patch: { name?: string; typeId?: string; direction?: FlowDirection }) => void;
  onDelete: (propertyId: string) => void;
}

/**
 * The free-text lines worth listing: a line that parses to a flow property which already exists on the InterfaceBlock
 * (same name, direction and type) is the same fact shown twice, so it is hidden here. The stored text is not changed.
 */
export function visibleFreeTextFeatures(
  features: readonly string[],
  flowProperties: readonly ValuePropertyData[],
  typeOptions: readonly Pick<BlockData, 'id' | 'name'>[] = [],
): string[] {
  return features.filter(line => {
    const parsed = parseInterfaceFeatureLine(line);
    if (!parsed) return true;
    return !flowProperties.some(property => {
      const typeName = (property.typeId ? typeOptions.find(option => option.id === property.typeId)?.name : undefined) ?? property.type;
      return property.name === parsed.name && (property.direction ?? 'inout') === parsed.direction && typeName === parsed.typeName;
    });
  });
}

const FIELD = 'box-border block h-8 w-full min-w-0 rounded border bg-transparent px-2 py-1 text-xs';

/** Property panel section of an InterfaceBlock: its flow properties (add / edit name, type, direction / delete). */
export function FlowPropertiesEditor({ flowProperties, typeOptions, features: allFeatures = [], onAdd, onEdit, onDelete }: FlowPropertiesEditorProps) {
  const features = visibleFreeTextFeatures(allFeatures, flowProperties, typeOptions);
  const legalTypes = typeOptions.filter(option => FLOW_TYPE_STEREOTYPES.includes(option.stereotype));
  return <div className="sysml-editor w-full min-w-0 space-y-3" aria-label="Flow properties" data-testid="flow-properties-editor">
    {flowProperties.map((property, index) => <fieldset key={property.id} className="w-full min-w-0 space-y-2 rounded border border-gray-700 p-3" data-flow-property-id={property.id}>
      <legend className="px-1 text-xs">Flow property {index + 1}</legend>
      <label className="block text-xs">Name
        <input data-help-feature="live:components/sysml/FlowPropertiesEditor:7fe5bc7ce6d7" aria-label={`Flow property ${index + 1} name`} defaultValue={property.name} key={`${property.id}:${property.name}`}
          onBlur={event => { if (event.target.value !== property.name) onEdit(property.id, { name: event.target.value }); }}
          onKeyDown={event => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur(); }}
          className={FIELD} />
      </label>
      <label className="block text-xs">Type
        <select data-help-feature="live:components/sysml/FlowPropertiesEditor:19d724921cca" aria-label={`Flow property ${index + 1} type`} value={property.typeId ?? ''} onChange={event => onEdit(property.id, { typeId: event.target.value })} className={FIELD}>
          {!property.typeId && <option value="">Select a type</option>}
          {legalTypes.map(option => <option key={option.id} value={option.id}>{option.name} {blockKeyword(option)}</option>)}
        </select>
      </label>
      <label className="block text-xs">Direction
        <select data-help-feature="live:components/sysml/FlowPropertiesEditor:8bd97a0cf3e7" aria-label={`Flow property ${index + 1} direction`} value={property.direction ?? 'inout'} onChange={event => onEdit(property.id, { direction: event.target.value as FlowDirection })} className={FIELD}>
          {FLOW_DIRECTIONS.map(direction => <option key={direction} value={direction}>{direction}</option>)}
        </select>
      </label>
      <button data-help-feature="live:components/sysml/FlowPropertiesEditor:0b75308c995a" type="button" aria-label={`Delete flow property ${index + 1}`} onClick={() => onDelete(property.id)} className="rounded border px-2 py-1 text-xs">Delete flow property</button>
    </fieldset>)}
    <button data-help-feature="live:components/sysml/FlowPropertiesEditor:502e6c3730b6" type="button" onClick={onAdd} className="rounded border px-2 py-1 text-xs">Add flow property</button>
    {features.length > 0 && <div className="space-y-1 rounded border border-gray-800 p-2 text-xs" aria-label="Free-text features (read-only)" data-testid="interface-features-readonly">
      <div className="font-semibold uppercase text-gray-400">Features (free text, read-only)</div>
      {features.map((feature, index) => <div key={`${feature}-${index}`} className="font-mono text-gray-300">{feature}</div>)}
    </div>}
  </div>;
}
