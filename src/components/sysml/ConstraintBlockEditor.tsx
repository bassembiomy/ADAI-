import React, { useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import type { ConstraintBlockDefinition, SysmlRepository } from '../../engine/sysml/model';
import type { SysmlCommandResult, SysmlEditorCommand } from '../../services/sysmlCommandGateway';
import { sysmlObjectLabel } from '../../features/sysml/sysmlDisplayLabel';

export interface ConstraintBlockEditorProps {
  repository: SysmlRepository;
  constraintBlockId: string;
  /** Runs one gateway command (one undo step); a refusal is reported by the caller. */
  onExecute: (command: SysmlEditorCommand) => SysmlCommandResult;
}

const FIELD = 'box-border block h-8 w-full min-w-0 rounded border border-gray-700 bg-transparent px-2 py-1 text-xs';

/**
 * Properties panel section of a ConstraintBlock (SysML 1.6 §10.3.2.1): its constraint expression(s) and its typed
 * parameters. A parameter is typed by a ValueType, Enumeration or Block; parametric diagrams bind value properties to them.
 */
export function ConstraintBlockEditor({ repository, constraintBlockId, onExecute }: ConstraintBlockEditorProps) {
  const block = repository.definitions[constraintBlockId];
  const [expressionDraft, setExpressionDraft] = useState<{ id: string; text: string } | null>(null);
  if (block?.kind !== 'constraintBlock') return null;
  const definition: ConstraintBlockDefinition = block;
  const typeOptions = Object.values(repository.definitions)
    .filter(candidate => candidate.kind === 'valueType' || candidate.kind === 'enumeration' || candidate.kind === 'block')
    .map(candidate => ({ id: candidate.id, label: `${sysmlObjectLabel(candidate, 'Type')} «${candidate.kind}»` }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const firstValueType = Object.values(repository.definitions).find(candidate => candidate.kind === 'valueType');

  const update = (patch: Partial<Pick<ConstraintBlockDefinition, 'parameters' | 'constraints'>>) =>
    onExecute({ type: 'updateElement', elementId: definition.id, patch });
  const expressionText = expressionDraft?.id === definition.id ? expressionDraft.text : definition.constraints.join('\n');
  const commitExpression = () => {
    if (!expressionDraft || expressionDraft.id !== definition.id) return;
    const constraints = expressionDraft.text.split('\n').map(line => line.trim()).filter(Boolean);
    setExpressionDraft(null);
    if (constraints.join('\n') !== definition.constraints.join('\n')) update({ constraints });
  };
  const patchParameter = (id: string, patch: Partial<ConstraintBlockDefinition['parameters'][number]>) =>
    update({ parameters: definition.parameters.map(parameter => (parameter.id === id ? { ...parameter, ...patch } : parameter)) });
  const addParameter = () => {
    if (!firstValueType) return;
    const taken = new Set(definition.parameters.map(parameter => parameter.name));
    let n = definition.parameters.length + 1;
    while (taken.has(`p${n}`)) n += 1;
    update({ parameters: [...definition.parameters, { id: `cparam-${uuidv4().slice(0, 8)}`, name: `p${n}`, typeId: firstValueType.id }] });
  };

  return (
    <div className="sysml-editor w-full min-w-0 space-y-3 text-xs" aria-label="Constraint Block" data-testid="constraint-block-editor">
      <label className="block">Constraint expression (one per line)
        <textarea data-help-feature="ui:sysml/ConstraintBlockEditor:expression" data-help-source="src/components/sysml/ConstraintBlockEditor.tsx"
          aria-label="Constraint expression" value={expressionText} placeholder="F = m * a"
          onChange={event => setExpressionDraft({ id: definition.id, text: event.target.value })} onBlur={commitExpression}
          className="mt-1 h-16 w-full resize-y rounded border border-gray-700 bg-transparent p-2 font-mono text-xs" />
      </label>
      <div className="space-y-2">
        <h4 className="text-xs font-semibold uppercase text-gray-400">Parameters</h4>
        {definition.parameters.map((parameter, index) => (
          <fieldset key={parameter.id} className="w-full min-w-0 space-y-2 rounded border border-gray-700 p-2" data-parameter-id={parameter.id}>
            <legend className="px-1 text-gray-400">Parameter {index + 1}</legend>
            <label className="block">Name
              <input data-help-feature="ui:sysml/ConstraintBlockEditor:parameterName" data-help-source="src/components/sysml/ConstraintBlockEditor.tsx"
                aria-label={`Parameter ${index + 1} name`} defaultValue={parameter.name} key={`${parameter.id}:${parameter.name}`}
                onBlur={event => { if (event.target.value.trim() !== parameter.name) patchParameter(parameter.id, { name: event.target.value.trim() }); }}
                onKeyDown={event => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur(); }}
                className={FIELD} />
            </label>
            <label className="block">Type
              <select data-help-feature="ui:sysml/ConstraintBlockEditor:parameterType" data-help-source="src/components/sysml/ConstraintBlockEditor.tsx"
                aria-label={`Parameter ${index + 1} type`} value={parameter.typeId} onChange={event => patchParameter(parameter.id, { typeId: event.target.value })}
                className={`${FIELD} bg-[var(--surface-sunken)]`}>
                {!typeOptions.some(option => option.id === parameter.typeId) && <option value="">Select a type</option>}
                {typeOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
            <button data-help-feature="ui:sysml/ConstraintBlockEditor:removeParameter" data-help-source="src/components/sysml/ConstraintBlockEditor.tsx"
              type="button" aria-label={`Delete parameter ${index + 1}`}
              onClick={() => update({ parameters: definition.parameters.filter(candidate => candidate.id !== parameter.id) })}
              className="rounded border border-gray-600 px-2 py-0.5">Delete parameter</button>
          </fieldset>
        ))}
        <button data-help-feature="ui:sysml/ConstraintBlockEditor:addParameter" data-help-source="src/components/sysml/ConstraintBlockEditor.tsx"
          type="button" disabled={!firstValueType} title={firstValueType ? undefined : 'Create a Value Type first: a parameter is typed'}
          onClick={addParameter} className="rounded border border-gray-600 px-2 py-0.5 disabled:opacity-40">+ Add Parameter</button>
      </div>
    </div>
  );
}
