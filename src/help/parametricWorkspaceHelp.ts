import type { HelpFeature } from './helpFeatures';
import type { HelpTopic } from './helpTypes';

/**
 * Help for the controls of the Parametric Diagram workspace (src/components/sysml/ParametricWorkspace.tsx).
 * Each control carries `data-help-feature="ui:sysml/ParametricWorkspace:<key>"`; the key is the first entry below.
 */
const SOURCE = 'src/components/sysml/ParametricWorkspace.tsx';
const entries: Array<{ key: string; label: string; kind: 'action' | 'property'; body: string }> = [
  { key: 'toolbar', label: 'Parametric diagram toolbar', kind: 'action',
    body: 'The toolbar above the Parametric Diagram canvas holds the tools (Select, Binding Connector), the pickers that add constraint properties and value properties, the zoom buttons and the grid snap switch. Scroll it sideways with the mouse wheel when the window is narrow. Nothing on the toolbar changes the model until you choose an item or click the canvas.' },
  { key: 'tool', label: 'Parametric diagram tool', kind: 'action',
    body: 'Select moves symbols (drag), selects them (click, Shift-click adds) and pans the canvas (drag the background). Binding Connector draws a binding: click a value property or a constraint parameter (the small square on the border of a constraint symbol), then click the second end. The binding is created by the model gateway, which checks that the two ends have compatible types, are not the same end and are not already bound; a refusal is shown under the diagram and nothing is created. Escape returns to Select.' },
  { key: 'addConstraintProperty', label: 'Add a constraint property', kind: 'property',
    body: 'Choose a ConstraintBlock of the model to add a new constraint property of the context Block, typed by it, and show it on the diagram as a «constraint» symbol with its expression and parameters. The property is named after the ConstraintBlock (for example newton) and can be renamed in the Model Explorer. Creating the property and showing it is one undoable step. A constraint property can only be typed by a ConstraintBlock (SysML 1.6 Clause 10).' },
  { key: 'showConstraintProperty', label: 'Show an existing constraint property', kind: 'property',
    body: 'Choose a constraint property that the context Block already owns (or inherits) but this diagram does not show yet, to draw it. Bindings whose two ends are then visible are drawn at the same time. The property itself is not changed.' },
  { key: 'showValueProperty', label: 'Show a value property', kind: 'property',
    body: 'Choose a value property of the context Block, or a nested one reached through its parts (listed with its dotted path, for example engine.engineMass), to draw it as a rectangle name : Type. Nested value properties are bound with the path through the parts (SysML 1.6 NestedConnectorEnd). Bindings whose two ends are then visible are drawn at the same time. The property itself is not changed.' },
  { key: 'zoom', label: 'Parametric diagram zoom and fit', kind: 'action',
    body: 'The minus and plus buttons zoom the canvas out and in around its centre; Fit scales and centres the frame so that every symbol is visible. The wheel zooms around the pointer, and the middle button or Space with the left button pans. Zoom is a view setting and is not stored in the model.' },
  { key: 'snapToggle', label: 'Parametric diagram grid snap', kind: 'action',
    body: 'Snap On makes dragged symbols land on a 10 pixel grid; Off moves them smoothly. It affects only subsequent moves and the stored symbol positions, never the model.' },
  { key: 'canvas', label: 'Parametric diagram canvas keyboard', kind: 'action',
    body: 'With the canvas focused, Delete or Backspace removes the selected symbols from this diagram only (the constraint properties, value properties and bindings stay in the model), and Escape returns to the Select tool and cancels a binding in progress. Use Delete from model to remove the selected elements from the model.' },
  { key: 'canvasGesture', label: 'Parametric diagram background gesture', kind: 'action',
    body: 'Dragging the empty canvas pans the view; a click on it clears the selection. While the Binding Connector tool has a first end picked, a click on the empty canvas cancels the binding.' },
  { key: 'constraintSymbol', label: 'Constraint property symbol', kind: 'action',
    body: 'A constraint property is drawn as a rounded rectangle «constraint» name : ConstraintBlock with the constraint expression in braces and its parameters as small squares on the border. Click selects it, Shift-click adds it to the selection, and dragging moves it (one undoable layout change). Moving a symbol changes only its position on this diagram.' },
  { key: 'valueSymbol', label: 'Value property symbol', kind: 'action',
    body: 'A value property is drawn as a rectangle name : Type; a nested one carries its dotted path. Click selects it, dragging moves it on this diagram, and with the Binding Connector tool a click picks it as an end of a binding.' },
  { key: 'parameterEnd', label: 'Constraint parameter', kind: 'action',
    body: 'The small square on the border of a constraint symbol is one parameter of its ConstraintBlock, labelled with the parameter name. With the Binding Connector tool, click it to pick it as an end of a binding, then click a value property or another parameter. The side of the border follows the symbol it is bound to.' },
  { key: 'bindingLine', label: 'Binding connector line', kind: 'action',
    body: 'A binding connector is the solid line between two ends: it says the value property and the parameter always carry the same value (SysML 1.6 BindingConnector). Click it to select it; Delete removes it from this diagram, and Delete from model removes the binding itself.' },
  { key: 'removeFromDiagram', label: 'Remove from the parametric diagram', kind: 'action',
    body: 'Remove the selected symbols from this diagram only. The constraint properties, value properties and bindings stay in the model and can be shown again with the pickers. It is one undoable step.' },
  { key: 'deleteFromModel', label: 'Delete from the model (parametric diagram)', kind: 'action',
    body: 'Delete the selected constraint property, value property or binding from the model. Deleting a constraint property also deletes the bindings on its parameters, and a bound value property takes its bindings with it. When the deletion has consequences you are shown them and asked to confirm; one undo restores everything.' },
  { key: 'confirmDelete', label: 'Confirm deletion (parametric diagram)', kind: 'action',
    body: 'Carry out the deletion described above it: the listed elements, the bindings that end on them and their diagram symbols are removed in one undoable step. The button is disabled when a protected baseline would be changed without authorization.' },
  { key: 'cancelDelete', label: 'Cancel deletion (parametric diagram)', kind: 'action',
    body: 'Close the deletion confirmation without changing the model.' },
  { key: 'removeStale', label: 'Remove stale parametric symbols', kind: 'action',
    body: 'Remove from this diagram the symbols whose element no longer exists or is no longer a constraint property, value property or binding of the context. The model is not changed.' },
];

/** The Properties panel section of a ConstraintBlock (src/components/sysml/ConstraintBlockEditor.tsx). */
const EDITOR_SOURCE = 'src/components/sysml/ConstraintBlockEditor.tsx';
const editorEntries: typeof entries = [
  { key: 'expression', label: 'Constraint expression', kind: 'property',
    body: 'Write the constraint expression of the selected Constraint Block over its parameter names, one expression per line, for example F = m * a. It is stored with the Constraint Block, drawn in braces inside every constraint property typed by it, and committed when you leave the field (one undoable step). ADIA does not evaluate the expression; it documents the relation the bindings enforce.' },
  { key: 'parameterName', label: 'Constraint parameter name', kind: 'property',
    body: 'Rename a parameter of the Constraint Block. Names must be unique within the block and not empty; the model gateway refuses a duplicate. Bindings refer to the parameter, not its name, so renaming keeps them. The change is committed when you leave the field.' },
  { key: 'parameterType', label: 'Constraint parameter type', kind: 'property',
    body: 'Choose the type of the parameter: a Value Type, an Enumeration or a Block. A value property bound to the parameter must have the same type or a specialization of it, otherwise the Binding Connector tool refuses the binding (INCOMPATIBLE_BINDING_TYPE).' },
  { key: 'removeParameter', label: 'Delete a constraint parameter', kind: 'action',
    body: 'Remove this parameter from the Constraint Block. Bindings that end on it are removed in the same undoable step, and the square disappears from every constraint property of this type on the parametric diagrams.' },
  { key: 'addParameter', label: 'Add a constraint parameter', kind: 'action',
    body: 'Add a parameter to the Constraint Block, named p1, p2, ... and typed by the first Value Type of the model; rename it and choose its type afterwards. The button is disabled while the model has no Value Type, because a parameter must be typed.' },
];

const id = (prefix: string, key: string) => `ui:sysml/${prefix}:${key}`;
const featureOf = (prefix: string, source: string) => (entry: typeof entries[number]): HelpFeature => ({
  id: id(prefix, entry.key), label: entry.label, topicId: id(prefix, entry.key), sectionId: 'use', sourcePath: source, kind: entry.kind, module: 'sysml',
});
const topicOf = (prefix: string, source: string) => (entry: typeof entries[number]): [string, HelpTopic] => [id(prefix, entry.key), {
  title: entry.label, category: 'Workspace Controls', description: entry.body, content: entry.body,
  sections: [{ id: 'use', title: entry.label, body: entry.body, sources: [source] }], related: ['parametric-diagrams'], sources: [source],
}];
export const PARAMETRIC_HELP_FEATURES: HelpFeature[] = [
  ...entries.map(featureOf('ParametricWorkspace', SOURCE)),
  ...editorEntries.map(featureOf('ConstraintBlockEditor', EDITOR_SOURCE)),
];
export const PARAMETRIC_HELP_TOPICS: Record<string, HelpTopic> = Object.fromEntries([
  ...entries.map(topicOf('ParametricWorkspace', SOURCE)),
  ...editorEntries.map(topicOf('ConstraintBlockEditor', EDITOR_SOURCE)),
]);
