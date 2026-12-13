import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FlowPropertiesEditor, visibleFreeTextFeatures } from './FlowPropertiesEditor';
import { BlockPropertiesEditor } from './BlockPropertiesEditor';

const types = [
  { id: 'Torque', name: 'Torque', stereotype: 'valueType' },
  { id: 'R1', name: 'R1', stereotype: 'requirement' },
];

describe('FlowPropertiesEditor (InterfaceBlock panel, SysML 1.6 §9.3.2.7)', () => {
  it('lists each flow property with name, type and direction, offers only legal types, and shows features read-only', () => {
    const html = renderToStaticMarkup(
      <FlowPropertiesEditor
        flowProperties={[{ id: 'f', name: 'tq', type: 'Torque', typeId: 'Torque', kind: 'flow', direction: 'out' }]}
        typeOptions={types}
        features={['voltage : Real']}
        onAdd={() => {}} onEdit={() => {}} onDelete={() => {}}
      />,
    );
    expect(html).toContain('value="tq"');
    expect(html).toMatch(/<option[^>]*value="out"[^>]*selected|<option[^>]*selected[^>]*value="out"/);
    expect(html).toContain('Torque');
    expect(html).not.toContain('«requirement»');
    expect(html).toContain('Add flow property');
    expect(html).toContain('Delete flow property');
    expect(html).toContain('voltage : Real');
  });

  it('a Block panel lets the direction of a flow property be set', () => {
    const html = renderToStaticMarkup(
      <BlockPropertiesEditor
        properties={[{ id: 'rx', name: 'rx', type: 'Torque', typeId: 'Torque', kind: 'flow', direction: 'in' }]}
        typeOptions={[{ id: 'Torque', name: 'Torque', stereotype: 'valueType' }]}
        inheritedProperties={[]} onChange={() => {}}
      />,
    );
    expect(html).toContain('aria-label="Property 1 direction"');
  });

  it('hides a free-text line that is already a flow property (same name, direction and type); the rest stays listed', () => {
    const flow = [{ id: 'f', name: 'tq', type: 'Torque', typeId: 'Torque', kind: 'flow' as const, direction: 'out' as const }];
    expect(visibleFreeTextFeatures(['out tq : Torque', 'in tq : Torque', 'out tq : Speed', 'out other : Torque', 'port p : X', 'voltage : Real'], flow, types))
      .toEqual(['in tq : Torque', 'out tq : Speed', 'out other : Torque', 'port p : X', 'voltage : Real']);
    const html = renderToStaticMarkup(
      <FlowPropertiesEditor flowProperties={flow} typeOptions={types} features={['out tq : Torque']} onAdd={() => {}} onEdit={() => {}} onDelete={() => {}} />,
    );
    expect(html).not.toContain('interface-features-readonly');
  });
});
